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
//   sincronizacion de la handheld con semaforo (utils/estadoHandheld; solo si fecha = hoy) y margen
//   ESTIMADO de los pedidos (MON_SIV vs ARTICULO.COSTO_PROM_LOC; ver conMargen).
//   Vendedores = los del equipo vigentes en `fecha`; rutas = las asignadas HOY (no hay historial).
//   Totales por vendedor y del alcance completo (cada handheld cuenta una vez en el semaforo).
//   Rutas por semana (SEM1..SEM4): FR_RUTA_SEMANA (utils/rutaSemana.js, Fase 3). Cada ruta trae
//   programadaEnSemana; los programados del TOTAL suman solo esas (cuentaProgramados). Si la tabla no
//   existe o esta vacia, sigue el interino: solo rutas con actividad del dia (conActividad).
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
  ventaNetaPedidos: 0,
  costoEstimado: 0,
  gananciaEstimada: 0,
  margenEstimado: null,
  lineasSinCosto: 0,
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
  "ventaNetaPedidos", "costoEstimado", "lineasSinCosto",
];
// Margen ESTIMADO de los pedidos del dia (aun no facturados): venta neta sin IVA (MON_SIV, ya sin
// bonificados) contra el costo promedio actual del ERP (CINCOH.ARTICULO.COSTO_PROM_LOC) de TODAS las
// lineas, bonificadas incluidas. lineasSinCosto = lineas cuyo articulo no tiene costo (> 0 = estimado bajo).
const conMargen = (o) => {
  o.ventaNetaPedidos = redondear(o.ventaNetaPedidos);
  o.costoEstimado = redondear(o.costoEstimado);
  o.gananciaEstimada = redondear(o.ventaNetaPedidos - o.costoEstimado);
  o.margenEstimado =
    o.ventaNetaPedidos > 0 ? Math.round((o.gananciaEstimada / o.ventaNetaPedidos) * 1000) / 10 : null;
  return o;
};
const redondear = (n) => Math.round((Number(n) || 0) * 100) / 100;

// Suma las rutas y cuenta el semaforo por handheld (una vez cada una).
// Las rutas son por semana (RCZ = SEM1 ... RCZ4 = SEM4): los `programados` del total solo suman las
// rutas con cuentaProgramados (programada en la semana de la fecha segun FR_RUTA_SEMANA; sin esa tabla,
// las rutas CON ACTIVIDAD ese dia). Cada ruta conserva su propio `programados`.
const sumarTotales = (rutas, conSemaforo) => {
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
  conMargen(t);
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

// GET /fr/supervisor/tablero?fecha=&equipoId=&vendedor=
const getTablero = async (req, res) => {
  try {
    const f = await resolverFecha(req.query.fecha);
    if (f.error) return fallo(res, f.error);

    const equipoId = txt(req.query.equipoId);
    if (equipoId && !/^\d+$/.test(equipoId)) return fallo(res, "equipoId debe ser un numero");
    const vendedorFiltro = txt(req.query.vendedor).toUpperCase();

    const alcance = await alcanceSupervisor(usuarioId(req), { desde: f.fecha });
    if (equipoId && !alcance.equipos.some((e) => String(e.ID) === equipoId)) {
      return fallo(res, `El equipo ${equipoId} no es de su supervision`);
    }

    const equiposPorId = new Map(alcance.equipos.map((e) => [e.ID, e.NOMBRE]));
    let vendedores = alcance.vendedores;
    if (equipoId) vendedores = vendedores.filter((v) => String(v.EQUIPO_ID) === equipoId);
    if (vendedorFiltro) {
      vendedores = vendedores.filter((v) => v.VENDEDOR.toUpperCase() === vendedorFiltro);
      if (!vendedores.length) return fallo(res, `El vendedor ${vendedorFiltro} no es de su equipo en esa fecha`);
    }
    const codigosVendedor = new Set(vendedores.map((v) => v.VENDEDOR));
    const rutas = alcance.rutas.filter((r) => codigosVendedor.has(r.VENDEDOR));
    const codigosRuta = [...new Set(rutas.map((r) => r.RUTA))];
    const handhelds = [...new Set(rutas.map((r) => r.HANDHELD).filter(Boolean))];

    const rep = { rutas: codigosRuta, dia: f.dia, f: f.fecha.replace(/-/g, "") };
    const vacio = Promise.resolve([]);
    const semanas = await semanasPorRuta();
    const [programados, visitas, documentos, estados, costos] = await Promise.all([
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
                    SUM(CASE WHEN P.TIP_DOC = 'F' THEN ISNULL(P.MON_SIV, 0) ELSE 0 END) AS VENTA_SIV,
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
            `SELECT LTRIM(RTRIM(P.COD_ZON)) AS RUTA,
                    SUM(D.CNT_MAX * ISNULL(A.COSTO_PROM_LOC, 0)) AS COSTO,
                    SUM(CASE WHEN ISNULL(A.COSTO_PROM_LOC, 0) = 0 THEN 1 ELSE 0 END) AS SIN_COSTO
               FROM COAGRO2.erpadmin.alFAC_ENC_PED P
               JOIN COAGRO2.erpadmin.alFAC_DET_PED D ON D.COD_CIA = P.COD_CIA AND D.NUM_PED = P.NUM_PED
               LEFT JOIN COAGRO2.CINCOH.ARTICULO A ON A.ARTICULO = D.COD_ART
              WHERE P.TIP_DOC = 'F' AND P.COD_ZON IN (:rutas)
                AND P.FEC_PED >= CAST(:f AS datetime) AND P.FEC_PED < DATEADD(day, 1, CAST(:f AS datetime))
              GROUP BY LTRIM(RTRIM(P.COD_ZON))`,
            { replacements: rep, type: QueryTypes.SELECT }
          )
        : vacio,
    ]);

    const costoPor = new Map(costos.map((c) => [c.RUTA, c]));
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
        ...conMargen({
          ventaNetaPedidos: d.VENTA_SIV || 0,
          costoEstimado: (costoPor.get(r.RUTA) || {}).COSTO || 0,
        }),
        lineasSinCosto: (costoPor.get(r.RUTA) || {}).SIN_COSTO || 0,
        conActividad: (v.VISITADOS || 0) + (d.PEDIDOS || 0) + (d.COTIZACIONES || 0) > 0,
        semanas: semanas.get(String(r.RUTA).toUpperCase()) || null,
        programadaEnSemana: rutaEnSemana(semanas, r.RUTA, f.fecha),
        sync: estado ? { ...estado, SEMAFORO: f.esHoy ? estado.SEMAFORO : null } : null,
      };
    });
    for (const r of filasRuta) r.cuentaProgramados = semanas.size ? r.programadaEnSemana : r.conActividad;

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
        totales: sumarTotales(suyas, f.esHoy),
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
        totales: sumarTotales(filasRuta, f.esHoy),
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

module.exports = { getAlcance, getTablero, getTableroRuta, resolverFecha };
