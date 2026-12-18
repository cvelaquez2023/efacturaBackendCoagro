//
// Ruteo Supervisor (app movil, perfil Supervisor, en linea). Todo filtrado por utils/equipoSupervisor
// alcanceSupervisor(usuario del token): solo sus equipos, vendedores (con vigencia) y sus rutas/handhelds.
//
// GET /fr/supervisor/alcance
//   Equipos, vendedores vigentes hoy y rutas (para filtros y cache de la app).
//
// GET /fr/supervisor/tablero?fecha=YYYY-MM-DD&equipoId=&vendedor=
//   Por vendedor -> ruta: clientes programados (RUTA_CLIENTE del dia de la semana de `fecha`, 1=lunes),
//   visitados (VISITA del dia, clientes distintos; separados programados / fuera de programacion),
//   pedidos y cotizaciones (alFAC_ENC_PED TIP_DOC F / C, monto MON_CIV con IVA) y la ultima
//   sincronizacion de la handheld con semaforo (utils/estadoHandheld; solo si fecha = hoy) y los
//   clientes distintos con pedido (clientesConPedido). Sin costo, ganancia ni margen: el supervisor no
//   ve utilidades (middleware/sinUtilidades).
//   Vendedores = los del equipo vigentes en `fecha`; rutas = las asignadas HOY (no hay historial).
//   Totales por vendedor y del alcance completo (cada handheld cuenta una vez en el semaforo).
//   Rutas por semana (SEM1..SEM4): FR_RUTA_SEMANA (utils/rutaSemana.js, Fase 3). Cada ruta trae
//   programadaEnSemana; los programados del TOTAL suman solo esas (cuentaProgramados). Si la tabla no
//   existe o esta vacia, sigue el interino: solo rutas con actividad del dia (conActividad).
//   En una ruta que NO cuenta (no toca esta semana) ninguna visita es "programada": todas van a
//   fueraProgramacion (igual que el mapa: programados = visitadosProgramados + pendientes).
//
// GET /fr/supervisor/fueraProgramacion?fecha=YYYY-MM-DD&equipoId=&vendedor=
//   Clientes visitados que no tocaban ese dia en su ruta (o cuya ruta no toca esta semana: FUERA_SEMANA),
//   con los dias en que si estan programados.
//
// GET /fr/supervisor/pedidos?fecha=YYYY-MM-DD&equipoId=&vendedor=
//   Pedidos (o con &tipo=C cotizaciones) del dia: las tarjetas "Pedidos" y "Cotizaciones" del tablero. Detalle y PDF de uno:
//   GET /fr/supervisor/pedidos/:cia/:pedido y .../pdf (controllers de la web, validado con pedidoDelEquipo).
//
// GET /fr/supervisor/tablero/:ruta?fecha=YYYY-MM-DD
//   Detalle de una ruta: clientes programados (en su ORDEN) y los visitados o con documentos fuera de
//   programacion, con su visita (razon) y sus pedidos/cotizaciones del dia.
//
// Fechas como texto (CONVERT 23 / 120). La fecha por defecto es la del servidor SQL.

const { QueryTypes } = require("sequelize");
const { sequelize } = require("../../config/mssql");
const { alcanceSupervisor } = require("../../utils/equipoSupervisor");
const { estadoHandhelds, peorSemaforo, MINUTOS_AL_DIA } = require("../../utils/estadoHandheld");
const { semanasPorRuta, rutaEnSemana, semanaDelMes } = require("../../utils/rutaSemana");

const txt = (v) => (v === undefined || v === null ? "" : String(v).trim());
const FECHA = /^\d{4}-\d{2}-\d{2}$/;
const AVISO_TABLERO = "Datos a la ultima sincronizacion de cada handheld, no en tiempo real";

const fallo = (res, errores, result = {}) =>
  res.send({ result, success: false, errors: Array.isArray(errores) ? errores : [errores] });

const usuarioId = (req) => req.mobile.usuario.usuario_id;

// Valida ?fecha= (opcional) y devuelve { fecha, dia, esHoy, ahora } segun el servidor SQL, o { error }.
const resolverFecha = async (fechaTxt) => {
  const f = txt(fechaTxt);
  if (f) {
    const d = new Date(`${f}T00:00:00Z`);
    if (!FECHA.test(f) || Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== f) {
      return { error: "La fecha debe tener formato YYYY-MM-DD" };
    }
  }
  const [r] = await sequelize.query(
    `SELECT CONVERT(varchar(10), F.F, 23) AS FECHA,
            (DATEPART(weekday, F.F) + @@DATEFIRST - 2) % 7 + 1 AS DIA,
            CASE WHEN F.F = CAST(GETDATE() AS date) THEN 1 ELSE 0 END AS ES_HOY,
            CONVERT(varchar(19), GETDATE(), 120) AS AHORA
       FROM (SELECT ISNULL(CAST(:f AS date), CAST(GETDATE() AS date)) AS F) F`,
    { replacements: { f: f ? f.replace(/-/g, "") : null }, type: QueryTypes.SELECT }
  );
  return { fecha: r.FECHA, dia: r.DIA, esHoy: r.ES_HOY === 1, ahora: r.AHORA };
};

// GET /fr/supervisor/alcance
const getAlcance = async (req, res) => {
  try {
    const { equipos, vendedores, rutas } = await alcanceSupervisor(usuarioId(req));
    const { usuario_id, email, nombres, rol } = req.mobile.usuario;
    res.send({
      result: { usuario: { usuario_id, email, nombres, rol }, equipos, vendedores, rutas },
      success: true,
      errors: [],
    });
  } catch (error) {
    console.log(error);
    fallo(res, "Error al consultar el alcance del supervisor");
  }
};

const totalesVacios = () => ({
  programados: 0,
  visitados: 0,
  visitadosProgramados: 0,
  fueraProgramacion: 0,
  pedidos: 0,
  montoPedidos: 0,
  cotizaciones: 0,
  montoCotizaciones: 0,
  clientesConPedido: 0,
  rutas: 0,
  rutasConActividad: 0,
  handhelds: 0,
  alDia: 0,
  atrasadas: 0,
  sinSincronizar: 0,
});
const CAMPOS_SUMA = [
  "programados", "visitados", "visitadosProgramados", "fueraProgramacion",
  "pedidos", "montoPedidos", "cotizaciones", "montoCotizaciones",
];
const redondear = (n) => Math.round((Number(n) || 0) * 100) / 100;

// Suma las rutas y cuenta el semaforo por handheld (una vez cada una).
// Las rutas son por semana (RCZ = SEM1 ... RCZ4 = SEM4): los `programados` del total solo suman las
// rutas con cuentaProgramados (programada en la semana de la fecha segun FR_RUTA_SEMANA; sin esa tabla,
// las rutas CON ACTIVIDAD ese dia). Cada ruta conserva su propio `programados`.
// clientesPor: Map RUTA -> Set de COD_CLT con pedido; clientesConPedido cuenta cada cliente una vez aunque
// compre en dos rutas.
const sumarTotales = (rutas, conSemaforo, clientesPor = new Map()) => {
  const t = totalesVacios();
  const semaforoPorHh = new Map();
  for (const r of rutas) {
    for (const c of CAMPOS_SUMA) {
      if (c === "programados" && !r.cuentaProgramados) continue;
      t[c] += Number(r[c]) || 0;
    }
    t.rutas += 1;
    if (r.conActividad) t.rutasConActividad += 1;
    if (r.HANDHELD && !semaforoPorHh.has(r.HANDHELD)) semaforoPorHh.set(r.HANDHELD, r.sync && r.sync.SEMAFORO);
  }
  t.montoPedidos = redondear(t.montoPedidos);
  t.montoCotizaciones = redondear(t.montoCotizaciones);
  const clientes = new Set();
  for (const r of rutas) for (const c of clientesPor.get(r.RUTA) || []) clientes.add(c);
  t.clientesConPedido = clientes.size;
  t.handhelds = semaforoPorHh.size;
  if (conSemaforo) {
    for (const s of semaforoPorHh.values()) {
      if (s === "AL_DIA") t.alDia += 1;
      else if (s === "ATRASADA") t.atrasadas += 1;
      else t.sinSincronizar += 1;
    }
  } else {
    t.alDia = t.atrasadas = t.sinSincronizar = null;
  }
  return t;
};

// Alcance del supervisor en la fecha, filtrado con ?equipoId= y ?vendedor= (tablero y fuera de
// programacion). Devuelve { alcance, equipoId, vendedores, rutas } o { error }.
const alcanceFiltrado = async (req, f) => {
  const equipoId = txt(req.query.equipoId);
  if (equipoId && !/^\d+$/.test(equipoId)) return { error: "equipoId debe ser un numero" };
  const vendedorFiltro = txt(req.query.vendedor).toUpperCase();

  const alcance = await alcanceSupervisor(usuarioId(req), { desde: f.fecha });
  if (equipoId && !alcance.equipos.some((e) => String(e.ID) === equipoId)) {
    return { error: `El equipo ${equipoId} no es de su supervision` };
  }

  let vendedores = alcance.vendedores;
  if (equipoId) vendedores = vendedores.filter((v) => String(v.EQUIPO_ID) === equipoId);
  if (vendedorFiltro) {
    vendedores = vendedores.filter((v) => v.VENDEDOR.toUpperCase() === vendedorFiltro);
    if (!vendedores.length) return { error: `El vendedor ${vendedorFiltro} no es de su equipo en esa fecha` };
  }
  const codigosVendedor = new Set(vendedores.map((v) => v.VENDEDOR));
  const rutas = alcance.rutas.filter((r) => codigosVendedor.has(r.VENDEDOR));
  return { alcance, equipoId, vendedores, rutas };
};

// GET /fr/supervisor/tablero?fecha=&equipoId=&vendedor=
const getTablero = async (req, res) => {
  try {
    const f = await resolverFecha(req.query.fecha);
    if (f.error) return fallo(res, f.error);

    const filtro = await alcanceFiltrado(req, f);
    if (filtro.error) return fallo(res, filtro.error);
    const { alcance, equipoId, vendedores, rutas } = filtro;

    const equiposPorId = new Map(alcance.equipos.map((e) => [e.ID, e.NOMBRE]));
    const codigosRuta = [...new Set(rutas.map((r) => r.RUTA))];
    const handhelds = [...new Set(rutas.map((r) => r.HANDHELD).filter(Boolean))];

    const rep = { rutas: codigosRuta, dia: f.dia, f: f.fecha.replace(/-/g, "") };
    const vacio = Promise.resolve([]);
    const semanas = await semanasPorRuta();
    const [programados, visitas, documentos, estados, clientesPedido] = await Promise.all([
      codigosRuta.length
        ? sequelize.query(
            `SELECT LTRIM(RTRIM(RUTA)) AS RUTA, COUNT(DISTINCT CLIENTE) AS N
               FROM COAGRO2.erpadmin.RUTA_CLIENTE
              WHERE RUTA IN (:rutas) AND DIA = :dia
              GROUP BY LTRIM(RTRIM(RUTA))`,
            { replacements: rep, type: QueryTypes.SELECT }
          )
        : vacio,
      codigosRuta.length
        ? sequelize.query(
            `SELECT LTRIM(RTRIM(V.RUTA)) AS RUTA, COUNT(DISTINCT V.CLIENTE) AS VISITADOS,
                    COUNT(DISTINCT CASE WHEN RC.CLIENTE IS NOT NULL THEN V.CLIENTE END) AS PROGRAMADOS
               FROM COAGRO2.erpadmin.VISITA V
               LEFT JOIN COAGRO2.erpadmin.RUTA_CLIENTE RC
                 ON RC.RUTA = V.RUTA AND RC.CLIENTE = V.CLIENTE AND RC.DIA = :dia
              WHERE V.RUTA IN (:rutas)
                AND V.INICIO >= CAST(:f AS datetime) AND V.INICIO < DATEADD(day, 1, CAST(:f AS datetime))
              GROUP BY LTRIM(RTRIM(V.RUTA))`,
            { replacements: rep, type: QueryTypes.SELECT }
          )
        : vacio,
      codigosRuta.length
        ? sequelize.query(
            `SELECT LTRIM(RTRIM(P.COD_ZON)) AS RUTA,
                    SUM(CASE WHEN P.TIP_DOC = 'F' THEN 1 ELSE 0 END) AS PEDIDOS,
                    SUM(CASE WHEN P.TIP_DOC = 'F' THEN ISNULL(P.MON_CIV, 0) ELSE 0 END) AS MONTO_PEDIDOS,
                    SUM(CASE WHEN P.TIP_DOC = 'C' THEN 1 ELSE 0 END) AS COTIZACIONES,
                    SUM(CASE WHEN P.TIP_DOC = 'C' THEN ISNULL(P.MON_CIV, 0) ELSE 0 END) AS MONTO_COTIZACIONES
               FROM COAGRO2.erpadmin.alFAC_ENC_PED P
              WHERE P.COD_ZON IN (:rutas)
                AND P.FEC_PED >= CAST(:f AS datetime) AND P.FEC_PED < DATEADD(day, 1, CAST(:f AS datetime))
              GROUP BY LTRIM(RTRIM(P.COD_ZON))`,
            { replacements: rep, type: QueryTypes.SELECT }
          )
        : vacio,
      estadoHandhelds(handhelds),
      codigosRuta.length
        ? sequelize.query(
            `SELECT DISTINCT LTRIM(RTRIM(P.COD_ZON)) AS RUTA, LTRIM(RTRIM(P.COD_CLT)) AS COD_CLT
               FROM COAGRO2.erpadmin.alFAC_ENC_PED P
              WHERE P.TIP_DOC = 'F' AND P.COD_ZON IN (:rutas)
                AND P.FEC_PED >= CAST(:f AS datetime) AND P.FEC_PED < DATEADD(day, 1, CAST(:f AS datetime))`,
            { replacements: rep, type: QueryTypes.SELECT }
          )
        : vacio,
    ]);

    const clientesPor = new Map();
    for (const c of clientesPedido) {
      if (!clientesPor.has(c.RUTA)) clientesPor.set(c.RUTA, new Set());
      clientesPor.get(c.RUTA).add(c.COD_CLT);
    }
    const progPor = new Map(programados.map((p) => [p.RUTA, p.N]));
    const visPor = new Map(visitas.map((v) => [v.RUTA, v]));
    const docPor = new Map(documentos.map((d) => [d.RUTA, d]));

    const filasRuta = rutas.map((r) => {
      const v = visPor.get(r.RUTA) || {};
      const d = docPor.get(r.RUTA) || {};
      const estado = r.HANDHELD ? estados.get(r.HANDHELD) : null;
      return {
        RUTA: r.RUTA,
        DESCRIPCION: r.DESCRIPCION,
        HANDHELD: r.HANDHELD,
        VENDEDOR: r.VENDEDOR,
        programados: progPor.get(r.RUTA) || 0,
        visitados: v.VISITADOS || 0,
        visitadosProgramados: v.PROGRAMADOS || 0,
        fueraProgramacion: (v.VISITADOS || 0) - (v.PROGRAMADOS || 0),
        pedidos: d.PEDIDOS || 0,
        montoPedidos: redondear(d.MONTO_PEDIDOS),
        cotizaciones: d.COTIZACIONES || 0,
        montoCotizaciones: redondear(d.MONTO_COTIZACIONES),
        clientesConPedido: (clientesPor.get(r.RUTA) || new Set()).size,
        conActividad: (v.VISITADOS || 0) + (d.PEDIDOS || 0) + (d.COTIZACIONES || 0) > 0,
        semanas: semanas.get(String(r.RUTA).toUpperCase()) || null,
        programadaEnSemana: rutaEnSemana(semanas, r.RUTA, f.fecha),
        sync: estado ? { ...estado, SEMAFORO: f.esHoy ? estado.SEMAFORO : null } : null,
      };
    });
    for (const r of filasRuta) {
      r.cuentaProgramados = semanas.size ? r.programadaEnSemana : r.conActividad;
      // Ruta que no toca esta semana: sus visitas no son de la programacion de hoy.
      if (!r.cuentaProgramados) {
        r.visitadosProgramados = 0;
        r.fueraProgramacion = r.visitados;
      }
    }

    const filasVendedor = vendedores.map((v) => {
      const suyas = filasRuta.filter((r) => r.VENDEDOR === v.VENDEDOR).map(({ VENDEDOR, ...r }) => r);
      return {
        VENDEDOR: v.VENDEDOR,
        NOMBRE: v.NOMBRE,
        EQUIPO_ID: v.EQUIPO_ID,
        EQUIPO: equiposPorId.get(v.EQUIPO_ID) || null,
        FECHA_DESDE: v.FECHA_DESDE,
        FECHA_HASTA: v.FECHA_HASTA,
        semaforo: f.esHoy ? peorSemaforo(suyas.map((r) => r.sync && r.sync.SEMAFORO)) : null,
        totales: sumarTotales(suyas, f.esHoy, clientesPor),
        rutas: suyas,
      };
    });

    res.send({
      result: {
        fecha: f.fecha,
        semanaDelMes: semanaDelMes(f.fecha),
        diaSemana: f.dia,
        esHoy: f.esHoy,
        generado: f.ahora,
        minutosAlDia: MINUTOS_AL_DIA,
        aviso: AVISO_TABLERO,
        equipos: equipoId ? alcance.equipos.filter((e) => String(e.ID) === equipoId) : alcance.equipos,
        totales: sumarTotales(filasRuta, f.esHoy, clientesPor),
        vendedores: filasVendedor,
      },
      success: true,
      errors: [],
    });
  } catch (error) {
    console.log(error);
    if (/fecha/i.test(error.message || "")) return fallo(res, error.message);
    fallo(res, "Error al consultar el tablero del dia");
  }
};

// GET /fr/supervisor/tablero/:ruta?fecha=
const getTableroRuta = async (req, res) => {
  try {
    const f = await resolverFecha(req.query.fecha);
    if (f.error) return fallo(res, f.error);

    const rutaParam = txt(req.params.ruta).toUpperCase();
    const alcance = await alcanceSupervisor(usuarioId(req), { desde: f.fecha });
    const ruta = alcance.rutas.find((r) => r.RUTA.toUpperCase() === rutaParam);
    if (!ruta) return fallo(res, `La ruta ${rutaParam} no es de su equipo en esa fecha`);

    const rep = { ruta: ruta.RUTA, dia: f.dia, f: f.fecha.replace(/-/g, "") };
    const [programados, visitas, documentos, estados] = await Promise.all([
      sequelize.query(
        `SELECT LTRIM(RTRIM(CLIENTE)) AS CLIENTE, MIN(ORDEN) AS ORDEN
           FROM COAGRO2.erpadmin.RUTA_CLIENTE
          WHERE RUTA = :ruta AND DIA = :dia
          GROUP BY LTRIM(RTRIM(CLIENTE))`,
        { replacements: rep, type: QueryTypes.SELECT }
      ),
      sequelize.query(
        `SELECT LTRIM(RTRIM(V.CLIENTE)) AS CLIENTE,
                CONVERT(varchar(19), V.INICIO, 120) AS INICIO, CONVERT(varchar(19), V.FIN, 120) AS FIN,
                LTRIM(RTRIM(V.RAZON)) AS RAZON, E.DESCRIPCION AS RAZON_DESCRIPCION,
                LTRIM(RTRIM(V.TIPO)) AS TIPO, V.NOTAS
           FROM COAGRO2.erpadmin.VISITA V
           LEFT JOIN COAGRO2.erpadmin.EFECT_VISITA_RT E ON E.EFECT_VISITA = V.RAZON
          WHERE V.RUTA = :ruta
            AND V.INICIO >= CAST(:f AS datetime) AND V.INICIO < DATEADD(day, 1, CAST(:f AS datetime))
          ORDER BY V.INICIO`,
        { replacements: rep, type: QueryTypes.SELECT }
      ),
      sequelize.query(
        `SELECT LTRIM(RTRIM(P.COD_CLT)) AS CLIENTE, LTRIM(RTRIM(P.COD_CIA)) AS COD_CIA,
                LTRIM(RTRIM(P.NUM_PED)) AS NUM_PED, LTRIM(RTRIM(P.TIP_DOC)) AS TIP_DOC,
                CONVERT(varchar(19), P.FEC_PED, 120) AS FEC_PED, ISNULL(P.MON_CIV, 0) AS MONTO,
                LTRIM(RTRIM(P.DOC_PRO)) AS DOC_PRO
           FROM COAGRO2.erpadmin.alFAC_ENC_PED P
          WHERE P.COD_ZON = :ruta
            AND P.FEC_PED >= CAST(:f AS datetime) AND P.FEC_PED < DATEADD(day, 1, CAST(:f AS datetime))
          ORDER BY P.FEC_PED, P.NUM_PED`,
        { replacements: rep, type: QueryTypes.SELECT }
      ),
      estadoHandhelds(ruta.HANDHELD ? [ruta.HANDHELD] : []),
    ]);

    // Clientes: programados en su orden; despues los visitados / con documentos fuera de programacion.
    const clientes = new Map();
    for (const p of programados.sort((a, b) => (a.ORDEN ?? 0) - (b.ORDEN ?? 0))) {
      clientes.set(p.CLIENTE, { CLIENTE: p.CLIENTE, ORDEN: p.ORDEN, programado: true, visitas: [], documentos: [] });
    }
    const asegurar = (c) => {
      if (!clientes.has(c)) clientes.set(c, { CLIENTE: c, ORDEN: null, programado: false, visitas: [], documentos: [] });
      return clientes.get(c);
    };
    for (const v of visitas) {
      const { CLIENTE, ...resto } = v;
      asegurar(CLIENTE).visitas.push(resto);
    }
    for (const d of documentos) {
      const { CLIENTE, ...resto } = d;
      asegurar(CLIENTE).documentos.push({ ...resto, MONTO: redondear(resto.MONTO) });
    }

    const codigos = [...clientes.keys()];
    const nombres = codigos.length
      ? await sequelize.query(
          `SELECT LTRIM(RTRIM(COD_CLT)) AS CLIENTE, MAX(NOM_CLT) AS NOMBRE
             FROM COAGRO2.erpadmin.cliente WHERE COD_CLT IN (:codigos)
            GROUP BY LTRIM(RTRIM(COD_CLT))`,
          { replacements: { codigos }, type: QueryTypes.SELECT }
        )
      : [];
    const nombrePor = new Map(nombres.map((n) => [n.CLIENTE, n.NOMBRE]));

    const lista = [...clientes.values()].map((c) => ({
      CLIENTE: c.CLIENTE,
      NOMBRE: nombrePor.get(c.CLIENTE) || null,
      ORDEN: c.ORDEN,
      programado: c.programado,
      visitado: c.visitas.length > 0,
      visitas: c.visitas,
      documentos: c.documentos,
    }));
    const estado = ruta.HANDHELD ? estados.get(ruta.HANDHELD) : null;

    res.send({
      result: {
        fecha: f.fecha,
        diaSemana: f.dia,
        esHoy: f.esHoy,
        generado: f.ahora,
        aviso: AVISO_TABLERO,
        ruta: {
          ...ruta,
          sync: estado ? { ...estado, SEMAFORO: f.esHoy ? estado.SEMAFORO : null } : null,
        },
        resumen: {
          programados: programados.length,
          visitados: lista.filter((c) => c.visitado).length,
          visitadosProgramados: lista.filter((c) => c.visitado && c.programado).length,
          fueraProgramacion: lista.filter((c) => c.visitado && !c.programado).length,
          pedidos: documentos.filter((d) => d.TIP_DOC === "F").length,
          montoPedidos: redondear(documentos.filter((d) => d.TIP_DOC === "F").reduce((s, d) => s + Number(d.MONTO), 0)),
          cotizaciones: documentos.filter((d) => d.TIP_DOC === "C").length,
          montoCotizaciones: redondear(documentos.filter((d) => d.TIP_DOC === "C").reduce((s, d) => s + Number(d.MONTO), 0)),
        },
        clientes: lista,
      },
      success: true,
      errors: [],
    });
  } catch (error) {
    console.log(error);
    fallo(res, "Error al consultar el detalle de la ruta");
  }
};

// GET /fr/supervisor/fueraProgramacion?fecha=&equipoId=&vendedor=
// Clientes visitados ese dia que NO estaban programados para ese dia de la semana en su ruta (el
// "+N fuera de programacion" del tablero; mismos filtros y mismo conteo: clientes distintos por ruta).
// Por cada uno: vendedor, ruta, cliente, primera visita del dia, cuantas visitas y DIAS = los dias
// (1 = lunes ... 7 = domingo) en que SI esta programado en esa ruta (RUTA_CLIENTE). DIAS vacio = el
// cliente no esta en la ruta.
const getFueraProgramacion = async (req, res) => {
  try {
    const f = await resolverFecha(req.query.fecha);
    if (f.error) return fallo(res, f.error);

    const filtro = await alcanceFiltrado(req, f);
    if (filtro.error) return fallo(res, filtro.error);
    const { vendedores, rutas } = filtro;
    const codigosRuta = [...new Set(rutas.map((r) => r.RUTA))];
    // Rutas que no tocan la semana de la fecha (FR_RUTA_SEMANA): todas sus visitas son fuera de programacion,
    // como en el tablero. Sin la tabla (interino) no hay ninguna.
    const semanas = await semanasPorRuta();
    const fueraSemana = semanas.size ? codigosRuta.filter((r) => !rutaEnSemana(semanas, r, f.fecha)) : [];
    const esFueraSemana = new Set(fueraSemana.map((r) => r.toUpperCase()));

    const filas = codigosRuta.length
      ? await sequelize.query(
          `SELECT LTRIM(RTRIM(V.RUTA)) AS RUTA, LTRIM(RTRIM(V.CLIENTE)) AS CLIENTE,
                  CONVERT(varchar(19), MIN(V.INICIO), 120) AS PRIMERA_VISITA, COUNT(*) AS VISITAS
             FROM COAGRO2.erpadmin.VISITA V
            WHERE V.RUTA IN (:rutas)
              AND V.INICIO >= CAST(:f AS datetime) AND V.INICIO < DATEADD(day, 1, CAST(:f AS datetime))
              AND (NOT EXISTS (SELECT 1 FROM COAGRO2.erpadmin.RUTA_CLIENTE RC
                                WHERE RC.RUTA = V.RUTA AND RC.CLIENTE = V.CLIENTE AND RC.DIA = :dia)
                   ${fueraSemana.length ? "OR V.RUTA IN (:fueraSemana)" : ""})
            GROUP BY LTRIM(RTRIM(V.RUTA)), LTRIM(RTRIM(V.CLIENTE))`,
          {
            replacements: { rutas: codigosRuta, fueraSemana, dia: f.dia, f: f.fecha.replace(/-/g, "") },
            type: QueryTypes.SELECT,
          }
        )
      : [];

    const clientes = [...new Set(filas.map((x) => x.CLIENTE))];
    const [dias, nombres] = clientes.length
      ? await Promise.all([
          sequelize.query(
            `SELECT DISTINCT LTRIM(RTRIM(RUTA)) AS RUTA, LTRIM(RTRIM(CLIENTE)) AS CLIENTE, DIA
               FROM COAGRO2.erpadmin.RUTA_CLIENTE
              WHERE RUTA IN (:rutas) AND CLIENTE IN (:clientes)`,
            { replacements: { rutas: codigosRuta, clientes }, type: QueryTypes.SELECT }
          ),
          sequelize.query(
            `SELECT LTRIM(RTRIM(COD_CLT)) AS CLIENTE, MAX(NOM_CLT) AS NOMBRE
               FROM COAGRO2.erpadmin.cliente WHERE COD_CLT IN (:clientes)
              GROUP BY LTRIM(RTRIM(COD_CLT))`,
            { replacements: { clientes }, type: QueryTypes.SELECT }
          ),
        ])
      : [[], []];

    const diasPor = new Map();
    for (const d of dias) {
      const k = `${d.RUTA}|${d.CLIENTE}`;
      if (!diasPor.has(k)) diasPor.set(k, new Set());
      diasPor.get(k).add(Number(d.DIA));
    }
    const nombrePor = new Map(nombres.map((n) => [n.CLIENTE, n.NOMBRE]));
    const rutaPor = new Map(rutas.map((r) => [r.RUTA, r]));
    const vendedorPor = new Map(vendedores.map((v) => [v.VENDEDOR, v.NOMBRE]));

    const lista = filas
      .map((x) => {
        const r = rutaPor.get(x.RUTA) || {};
        return {
          VENDEDOR: r.VENDEDOR || null,
          NOMBRE_VENDEDOR: vendedorPor.get(r.VENDEDOR) || null,
          RUTA: x.RUTA,
          DESCRIPCION_RUTA: r.DESCRIPCION || null,
          CLIENTE: x.CLIENTE,
          NOMBRE: nombrePor.get(x.CLIENTE) || null,
          PRIMERA_VISITA: x.PRIMERA_VISITA,
          VISITAS: x.VISITAS,
          DIAS: [...(diasPor.get(`${x.RUTA}|${x.CLIENTE}`) || [])].sort((a, b) => a - b),
          // La ruta no toca esta semana; SEMANAS_RUTA = las semanas del mes en que si toca.
          FUERA_SEMANA: esFueraSemana.has(x.RUTA.toUpperCase()),
          SEMANAS_RUTA: semanas.get(x.RUTA.toUpperCase()) || null,
        };
      })
      .sort((a, b) => String(a.PRIMERA_VISITA).localeCompare(String(b.PRIMERA_VISITA)));

    res.send({
      result: {
        fecha: f.fecha,
        diaSemana: f.dia,
        esHoy: f.esHoy,
        generado: f.ahora,
        aviso: AVISO_TABLERO,
        total: lista.length,
        clientes: lista,
      },
      success: true,
      errors: [],
    });
  } catch (error) {
    console.log(error);
    fallo(res, "Error al consultar las visitas fuera de programacion");
  }
};

// GET /fr/supervisor/pedidos?fecha=&equipoId=&vendedor=&tipo=F|C
// Pedidos (tipo F, por defecto) o cotizaciones (tipo C) de alFAC_ENC_PED del dia en las rutas del
// alcance filtrado: las tarjetas "Pedidos" y "Cotizaciones" del tablero (mismo conteo y monto MON_CIV).
// Una cotizacion aprobada pasa a TIP_DOC 'F' (conserva su NUM_PED): desde ahi sale en pedidos. Por pedido: vendedor, ruta, cliente, hora, montos,
// lineas y DOC_PRO. Ordenados por vendedor y hora. Los totales por vendedor se arman en la app.
const getPedidosDia = async (req, res) => {
  try {
    const f = await resolverFecha(req.query.fecha);
    if (f.error) return fallo(res, f.error);

    const tipo = txt(req.query.tipo || "F").toUpperCase();
    if (!["F", "C"].includes(tipo)) return fallo(res, "tipo debe ser F (pedidos) o C (cotizaciones)");

    const filtro = await alcanceFiltrado(req, f);
    if (filtro.error) return fallo(res, filtro.error);
    const { vendedores, rutas } = filtro;
    const codigosRuta = [...new Set(rutas.map((r) => r.RUTA))];

    const filas = codigosRuta.length
      ? await sequelize.query(
          `SELECT LTRIM(RTRIM(P.COD_CIA)) AS COD_CIA, LTRIM(RTRIM(P.TIP_DOC)) AS TIP_DOC, LTRIM(RTRIM(P.NUM_PED)) AS NUM_PED,
                  LTRIM(RTRIM(P.COD_ZON)) AS RUTA, LTRIM(RTRIM(P.COD_CLT)) AS COD_CLT, C.NOM_CLT,
                  CONVERT(varchar(19), P.FEC_PED, 120) AS FEC_PED,
                  CONVERT(varchar(8), P.HOR_INI, 108) AS HOR_INI, CONVERT(varchar(8), P.HOR_FIN, 108) AS HOR_FIN,
                  ISNULL(P.MON_CIV, 0) AS MON_CIV, ISNULL(P.MON_SIV, 0) AS MON_SIV, ISNULL(P.MON_DSC, 0) AS MON_DSC,
                  ISNULL(L.LINEAS, 0) AS LINEAS, ISNULL(LTRIM(RTRIM(P.DOC_PRO)), 'N') AS DOC_PRO,
                  LTRIM(RTRIM(P.OBS_PED)) AS OBS_PED
             FROM COAGRO2.erpadmin.alFAC_ENC_PED P
             OUTER APPLY (SELECT TOP 1 NOM_CLT FROM COAGRO2.erpadmin.cliente WHERE COD_CLT = P.COD_CLT) C
             OUTER APPLY (SELECT COUNT(*) AS LINEAS FROM COAGRO2.erpadmin.alFAC_DET_PED D
                           WHERE D.COD_CIA = P.COD_CIA AND D.NUM_PED = P.NUM_PED) L
            WHERE P.TIP_DOC = :tipo AND P.COD_ZON IN (:rutas)
              AND P.FEC_PED >= CAST(:f AS datetime) AND P.FEC_PED < DATEADD(day, 1, CAST(:f AS datetime))`,
          { replacements: { tipo, rutas: codigosRuta, f: f.fecha.replace(/-/g, "") }, type: QueryTypes.SELECT }
        )
      : [];

    const rutaPor = new Map(rutas.map((r) => [r.RUTA, r]));
    const vendedorPor = new Map(vendedores.map((v) => [v.VENDEDOR, v.NOMBRE]));
    const pedidos = filas
      .map((p) => {
        const r = rutaPor.get(p.RUTA) || {};
        return {
          ...p,
          VENDEDOR: r.VENDEDOR || null,
          NOMBRE_VENDEDOR: vendedorPor.get(r.VENDEDOR) || null,
          DESCRIPCION_RUTA: r.DESCRIPCION || null,
          MON_CIV: redondear(p.MON_CIV),
          MON_SIV: redondear(p.MON_SIV),
          MON_DSC: redondear(p.MON_DSC),
        };
      })
      .sort(
        (a, b) =>
          String(a.NOMBRE_VENDEDOR || a.VENDEDOR).localeCompare(String(b.NOMBRE_VENDEDOR || b.VENDEDOR)) ||
          String(a.HOR_INI || a.FEC_PED).localeCompare(String(b.HOR_INI || b.FEC_PED))
      );

    res.send({
      result: {
        fecha: f.fecha,
        tipo,
        esHoy: f.esHoy,
        generado: f.ahora,
        aviso: AVISO_TABLERO,
        total: pedidos.length,
        monto: montoComoTablero(filas),
        pedidos,
      },
      success: true,
      errors: [],
    });
  } catch (error) {
    console.log(error);
    if (/fecha/i.test(error.message || "")) return fallo(res, error.message);
    fallo(res, "Error al consultar los documentos del dia");
  }
};

// Total como montoPedidos del tablero (suma por ruta redondeada y despues el total), para que los dos
// muestren el mismo numero hasta el centavo.
const montoComoTablero = (filas) => {
  const porRuta = new Map();
  for (const p of filas) porRuta.set(p.RUTA, (porRuta.get(p.RUTA) || 0) + (Number(p.MON_CIV) || 0));
  return redondear([...porRuta.values()].reduce((s, m) => s + redondear(m), 0));
};

// /fr/supervisor/pedidos/:cia/:pedido... -> el pedido o cotizacion (TIP_DOC 'F' o 'C') debe ser de una ruta de su alcance
// (rutas asignadas hoy). Despues responden getPedido / getCotizacionPdf (los de la web).
const pedidoDelEquipo = async (req, res, next) => {
  try {
    const [[doc], alcance] = await Promise.all([
      sequelize.query(
        `SELECT LTRIM(RTRIM(COD_ZON)) AS COD_ZON, LTRIM(RTRIM(TIP_DOC)) AS TIP_DOC
           FROM COAGRO2.erpadmin.alFAC_ENC_PED WHERE COD_CIA = :cia AND NUM_PED = :pedido`,
        { replacements: { cia: txt(req.params.cia), pedido: txt(req.params.pedido) }, type: QueryTypes.SELECT }
      ),
      alcanceSupervisor(usuarioId(req)),
    ]);
    if (!doc || !["F", "C"].includes(doc.TIP_DOC)) return fallo(res, `No existe el documento ${txt(req.params.pedido)}`);
    const nombre = doc.TIP_DOC === "C" ? "La cotizacion" : "El pedido";
    if (!alcance.rutas.some((r) => txt(r.RUTA).toUpperCase() === txt(doc.COD_ZON).toUpperCase())) {
      return fallo(res, `${nombre} ${txt(req.params.pedido)} no es de su equipo`);
    }
    next();
  } catch (error) {
    console.log(error);
    fallo(res, "Error al validar el pedido");
  }
};

module.exports = {
  getAlcance,
  getTablero,
  getTableroRuta,
  getFueraProgramacion,
  getPedidosDia,
  pedidoDelEquipo,
  resolverFecha,
};
