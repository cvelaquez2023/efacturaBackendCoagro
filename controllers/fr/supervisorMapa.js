//
// Ruteo Supervisor - mapa y seguimiento de visitas (Fase 2, solo consulta).
//
// GET /fr/supervisor/mapa?fecha=YYYY-MM-DD&vendedor=&ruta=
//   Por vendedor: sus visitas del dia en orden de hora (el "recorrido": no hay rastreo GPS continuo,
//   solo el punto tomado al iniciar cada visita, VISITA_UBICACION) con la ubicacion guardada del cliente
//   (CLIENTE_UBICACION de esa ruta; si no, la de otra ruta) y la distancia en metros. Estado de cada visita:
//     OK | FUERA_UBICACION (> METROS_FUERA_UBICACION) | SIN_GPS | CLIENTE_SIN_UBICACION
//   pendientes = clientes programados ese dia (RUTA_CLIENTE) sin visita, SOLO de las rutas con actividad
//   (igual que el tablero: las rutas son por semana y aun no hay regla de que semana toca). Con ?ruta= la
//   ruta elegida cuenta siempre (sus programados del dia, toque o no esta semana).
//   Resumen: programados = clientes de las rutas que cuentan hoy; visitadosProgramados = de esos, los
//   visitados (programados = visitadosProgramados + pendientes); fueraProgramacion = clientes visitados que
//   no estan en esa lista (otro dia u otra ruta que no toca esta semana). clientesVisitados = ambos.
//   Vendedores = vigentes en `fecha`; sin filtros trae todo su alcance.
//
// GET /fr/supervisor/clientesDesatendidos?dias=&vendedor=&ruta=&page=&limit=
//   Clientes de RUTA_CLIENTE de sus rutas (hoy) cuya ultima visita (en cualquier ruta) tiene mas de `dias`
//   dias, o que nunca se han visitado. dias default = DIAS_CLIENTE_DESATENDIDO (1..365).
//   Orden: nunca visitados primero, luego los de mas dias. Paginado (utils/paginacion).
//
// Umbrales: utils/parametrosSupervisor (tabla FR_PARAMETRO_SUPERVISOR, con valores por defecto).

const { QueryTypes } = require("sequelize");
const { sequelize } = require("../../config/mssql");
const { alcanceSupervisor } = require("../../utils/equipoSupervisor");
const { parametrosSupervisor } = require("../../utils/parametrosSupervisor");
const { distanciaMetros, coordenadaValida } = require("../../utils/geo");
const { getPaginacion } = require("../../utils/paginacion");
const { resolverFecha } = require("./supervisor");
const { semanasPorRuta, rutaEnSemana, semanaDelMes } = require("../../utils/rutaSemana");

const txt = (v) => (v === undefined || v === null ? "" : String(v).trim());
const mismo = (a, b) => txt(a).toUpperCase() === txt(b).toUpperCase();
const fallo = (res, mensaje) => res.send({ result: {}, success: false, errors: [mensaje] });
const usuarioId = (req) => req.mobile.usuario.usuario_id;
const num = (v) => (v === null || v === undefined ? null : Number(v));
const DIAS_SEMANA = ["", "Lun", "Mar", "Mie", "Jue", "Vie", "Sab", "Dom"];

// Rutas del alcance filtradas por ?vendedor y ?ruta. { error } si el filtro no es de su equipo.
const filtrarRutas = (alcance, query) => {
  const vendedor = txt(query.vendedor).toUpperCase();
  const ruta = txt(query.ruta).toUpperCase();
  let vendedores = alcance.vendedores;
  if (vendedor) {
    vendedores = vendedores.filter((v) => mismo(v.VENDEDOR, vendedor));
    if (!vendedores.length) return { error: `El vendedor ${vendedor} no es de su equipo en esa fecha` };
  }
  const codigos = new Set(vendedores.map((v) => v.VENDEDOR));
  let rutas = alcance.rutas.filter((r) => codigos.has(r.VENDEDOR));
  if (ruta) {
    rutas = rutas.filter((r) => mismo(r.RUTA, ruta));
    if (!rutas.length) return { error: `La ruta ${ruta} no es de su equipo` };
  }
  return { vendedores, rutas };
};

// GET /fr/supervisor/mapa
// Calculo del mapa (lo usan GET /mapa y las alertas). { error } o { result }.
const datosMapa = async (uid, query = {}) => {
  const f = await resolverFecha(query.fecha);
  if (f.error) return { error: f.error };
  const [alcance, param] = await Promise.all([
    alcanceSupervisor(uid, { desde: f.fecha }),
    parametrosSupervisor(),
  ]);
  const filtro = filtrarRutas(alcance, query);
  if (filtro.error) return { error: filtro.error };
  const { rutas } = filtro;
  const codigosRuta = rutas.map((r) => r.RUTA);
  const umbral = param.METROS_FUERA_UBICACION;

  const rep = { rutas: codigosRuta, dia: f.dia, f: f.fecha.replace(/-/g, "") };
  const [visitas, programados] = codigosRuta.length
    ? await Promise.all([
        sequelize.query(
          `SELECT LTRIM(RTRIM(V.RUTA)) AS RUTA, LTRIM(RTRIM(V.CLIENTE)) AS CLIENTE, C.NOM_CLT AS NOMBRE,
                  CONVERT(varchar(19), V.INICIO, 120) AS INICIO, CONVERT(varchar(19), V.FIN, 120) AS FIN,
                  DATEDIFF(minute, V.INICIO, V.FIN) AS DURACION_MIN,
                  LTRIM(RTRIM(V.RAZON)) AS RAZON, E.DESCRIPCION AS RAZON_DESCRIPCION, V.NOTAS,
                  U.LATITUD, U.LONGITUD, U.PDOP,
                  CU.LATITUD AS CLIENTE_LATITUD, CU.LONGITUD AS CLIENTE_LONGITUD, CU.RUTA AS CLIENTE_UBIC_RUTA,
                  RC.ORDEN AS ORDEN_PROGRAMADO
             FROM COAGRO2.erpadmin.VISITA V
             OUTER APPLY (SELECT TOP 1 NOM_CLT FROM COAGRO2.erpadmin.cliente WHERE COD_CLT = V.CLIENTE) C
             OUTER APPLY (SELECT TOP 1 DESCRIPCION FROM COAGRO2.erpadmin.EFECT_VISITA_RT WHERE EFECT_VISITA = V.RAZON) E
             OUTER APPLY (SELECT TOP 1 LATITUD, LONGITUD, PDOP FROM COAGRO2.erpadmin.VISITA_UBICACION
                           WHERE CLIENTE = V.CLIENTE AND RUTA = V.RUTA AND INICIO = V.INICIO) U
             OUTER APPLY (SELECT TOP 1 X.LATITUD, X.LONGITUD, LTRIM(RTRIM(X.RUTA)) AS RUTA
                            FROM COAGRO2.erpadmin.CLIENTE_UBICACION X
                           WHERE X.CLIENTE = V.CLIENTE AND X.LATITUD IS NOT NULL AND X.LATITUD <> 0
                           ORDER BY CASE WHEN X.RUTA = V.RUTA THEN 0 ELSE 1 END) CU
             OUTER APPLY (SELECT MIN(ORDEN) AS ORDEN FROM COAGRO2.erpadmin.RUTA_CLIENTE
                           WHERE RUTA = V.RUTA AND CLIENTE = V.CLIENTE AND DIA = :dia) RC
            WHERE V.RUTA IN (:rutas)
              AND V.INICIO >= CAST(:f AS datetime) AND V.INICIO < DATEADD(day, 1, CAST(:f AS datetime))
            ORDER BY V.INICIO`,
          { replacements: rep, type: QueryTypes.SELECT }
        ),
        sequelize.query(
          `SELECT LTRIM(RTRIM(RC.RUTA)) AS RUTA, LTRIM(RTRIM(RC.CLIENTE)) AS CLIENTE, MIN(RC.ORDEN) AS ORDEN,
                  MAX(C.NOM_CLT) AS NOMBRE, MAX(CU.LATITUD) AS LATITUD, MAX(CU.LONGITUD) AS LONGITUD
             FROM COAGRO2.erpadmin.RUTA_CLIENTE RC
             OUTER APPLY (SELECT TOP 1 NOM_CLT FROM COAGRO2.erpadmin.cliente WHERE COD_CLT = RC.CLIENTE) C
             OUTER APPLY (SELECT TOP 1 X.LATITUD, X.LONGITUD FROM COAGRO2.erpadmin.CLIENTE_UBICACION X
                           WHERE X.CLIENTE = RC.CLIENTE AND X.LATITUD IS NOT NULL AND X.LATITUD <> 0
                           ORDER BY CASE WHEN X.RUTA = RC.RUTA THEN 0 ELSE 1 END) CU
            WHERE RC.RUTA IN (:rutas) AND RC.DIA = :dia
            GROUP BY LTRIM(RTRIM(RC.RUTA)), LTRIM(RTRIM(RC.CLIENTE))`,
          { replacements: rep, type: QueryTypes.SELECT }
        ),
      ])
    : [[], []];

  const vendedorDeRuta = new Map(rutas.map((r) => [r.RUTA.toUpperCase(), r.VENDEDOR]));
  // Rutas cuyos pendientes cuentan hoy: las programadas en la semana (FR_RUTA_SEMANA, Fase 3); sin esa
  // tabla, el interino de las rutas con actividad (visitas) del dia. Si se eligio UNA ruta (?ruta=),
  // cuenta siempre: se ven los clientes que tiene programados ese dia aunque no toque esta semana.
  const semanas = await semanasPorRuta();
  const rutasConActividad = txt(query.ruta)
    ? new Set(codigosRuta.map((r) => r.toUpperCase()))
    : semanas.size
      ? new Set(codigosRuta.filter((r) => rutaEnSemana(semanas, r, f.fecha)).map((r) => r.toUpperCase()))
      : new Set(visitas.map((v) => v.RUTA.toUpperCase()));
  const visitadoEn = new Set(visitas.map((v) => `${v.RUTA.toUpperCase()}|${v.CLIENTE}`));

  const visitasOut = visitas.map((v) => {
    const lat = num(v.LATITUD);
    const lon = num(v.LONGITUD);
    const cLat = num(v.CLIENTE_LATITUD);
    const cLon = num(v.CLIENTE_LONGITUD);
    const conGps = coordenadaValida(lat, lon);
    const clienteUbicado = coordenadaValida(cLat, cLon);
    const distancia = distanciaMetros(lat, lon, cLat, cLon);
    let estado = "OK";
    if (!conGps) estado = "SIN_GPS";
    else if (!clienteUbicado) estado = "CLIENTE_SIN_UBICACION";
    else if (distancia > umbral) estado = "FUERA_UBICACION";
    return {
      VENDEDOR: vendedorDeRuta.get(v.RUTA.toUpperCase()) || null,
      RUTA: v.RUTA,
      CLIENTE: v.CLIENTE,
      NOMBRE: v.NOMBRE,
      INICIO: v.INICIO,
      FIN: v.FIN,
      DURACION_MIN: v.DURACION_MIN,
      RAZON: v.RAZON,
      RAZON_DESCRIPCION: v.RAZON_DESCRIPCION,
      NOTAS: v.NOTAS,
      programado: v.ORDEN_PROGRAMADO !== null,
      ORDEN_PROGRAMADO: v.ORDEN_PROGRAMADO,
      LATITUD: conGps ? lat : null,
      LONGITUD: conGps ? lon : null,
      PDOP: num(v.PDOP),
      cliente: clienteUbicado ? { LATITUD: cLat, LONGITUD: cLon, RUTA: v.CLIENTE_UBIC_RUTA } : null,
      distanciaMetros: distancia,
      estado,
    };
  });

  const pendientesOut = programados
    .filter((p) => rutasConActividad.has(p.RUTA.toUpperCase()) && !visitadoEn.has(`${p.RUTA.toUpperCase()}|${p.CLIENTE}`))
    .sort((a, b) => a.RUTA.localeCompare(b.RUTA) || (a.ORDEN ?? 0) - (b.ORDEN ?? 0))
    .map((p) => {
      const ubicado = coordenadaValida(num(p.LATITUD), num(p.LONGITUD));
      return {
        VENDEDOR: vendedorDeRuta.get(p.RUTA.toUpperCase()) || null,
        RUTA: p.RUTA,
        CLIENTE: p.CLIENTE,
        NOMBRE: p.NOMBRE,
        ORDEN: p.ORDEN,
        LATITUD: ubicado ? num(p.LATITUD) : null,
        LONGITUD: ubicado ? num(p.LONGITUD) : null,
      };
    });

  const programadosActivos = programados.filter((p) => rutasConActividad.has(p.RUTA.toUpperCase())).length;
  // Clientes programados que cuentan hoy (ruta|cliente).
  const programadoHoy = new Set(
    programados.filter((p) => rutasConActividad.has(p.RUTA.toUpperCase())).map((p) => `${p.RUTA.toUpperCase()}|${p.CLIENTE}`)
  );
  const resumir = (vs, pend, prog) => ({
    visitas: vs.length,
    clientesVisitados: new Set(vs.map((v) => v.CLIENTE)).size,
    visitadosProgramados: Math.max(0, prog - pend.length),
    fueraProgramacion: new Set(
      vs.filter((v) => !programadoHoy.has(`${v.RUTA.toUpperCase()}|${v.CLIENTE}`)).map((v) => v.CLIENTE)
    ).size,
    conGps: vs.filter((v) => v.estado !== "SIN_GPS").length,
    sinGps: vs.filter((v) => v.estado === "SIN_GPS").length,
    fueraUbicacion: vs.filter((v) => v.estado === "FUERA_UBICACION").length,
    clienteSinUbicacion: vs.filter((v) => v.estado === "CLIENTE_SIN_UBICACION").length,
    programados: prog,
    pendientes: pend.length,
    primeraVisita: vs.length ? vs[0].INICIO : null,
    ultimaVisita: vs.length ? vs[vs.length - 1].FIN || vs[vs.length - 1].INICIO : null,
  });

  const porVendedor = new Map();
  for (const v of filtro.vendedores) {
    if (!porVendedor.has(v.VENDEDOR)) porVendedor.set(v.VENDEDOR, { VENDEDOR: v.VENDEDOR, NOMBRE: v.NOMBRE, EQUIPO_ID: v.EQUIPO_ID });
  }
  const rutasFiltradas = new Set(codigosRuta.map((r) => r.toUpperCase()));
  const vendedoresOut = [...porVendedor.values()]
    .filter((v) => rutas.some((r) => r.VENDEDOR === v.VENDEDOR))
    .map((v) => {
      const vs = visitasOut.filter((x) => x.VENDEDOR === v.VENDEDOR).map((x, i) => ({ orden: i + 1, ...x }));
      const pend = pendientesOut.filter((x) => x.VENDEDOR === v.VENDEDOR);
      const prog = programados.filter(
        (p) => vendedorDeRuta.get(p.RUTA.toUpperCase()) === v.VENDEDOR && rutasConActividad.has(p.RUTA.toUpperCase())
      ).length;
      return {
        ...v,
        rutas: rutas.filter((r) => r.VENDEDOR === v.VENDEDOR && rutasFiltradas.has(r.RUTA.toUpperCase())).map((r) => r.RUTA),
        // Rutas cuyos clientes del dia cuentan como programados (las que toca esta semana, o la elegida).
        rutasProgramadas: rutas
          .filter((r) => r.VENDEDOR === v.VENDEDOR && rutasConActividad.has(r.RUTA.toUpperCase()))
          .map((r) => r.RUTA),
        resumen: resumir(vs, pend, prog),
        visitas: vs,
        pendientes: pend,
      };
    });

  return {
    result: {
      fecha: f.fecha,
      diaSemana: f.dia,
      esHoy: f.esHoy,
      generado: f.ahora,
      umbralMetros: umbral,
      // Con que se cuentan los programados: "semana" (plan FR_RUTA_SEMANA, semanaDelMes), "ruta" (la
      // elegida) o "actividad" (interino sin plan: rutas con visitas del dia).
      criterioProgramados: txt(query.ruta) ? "ruta" : semanas.size ? "semana" : "actividad",
      semanaDelMes: semanaDelMes(f.fecha),
      aviso: "Un punto por visita (GPS al iniciarla), no rastreo continuo. Datos a la ultima sincronizacion.",
      resumen: resumir(visitasOut, pendientesOut, programadosActivos),
      vendedores: vendedoresOut,
    },
  };
};

// GET /fr/supervisor/mapa
const getMapa = async (req, res) => {
  try {
    const r = await datosMapa(usuarioId(req), req.query);
    if (r.error) return fallo(res, r.error);
    res.send({ result: r.result, success: true, errors: [] });
  } catch (error) {
    console.log(error);
    fallo(res, "Error al consultar el mapa de visitas");
  }
};

// GET /fr/supervisor/clientesDesatendidos
// Calculo de desatendidos (lo usan GET /clientesDesatendidos y las alertas).
// { error } o { result, pagination, todos } (todos = lista completa sin nombres, para las alertas).
const datosDesatendidos = async (uid, query = {}) => {
  const param = await parametrosSupervisor();
  let dias = param.DIAS_CLIENTE_DESATENDIDO;
  if (txt(query.dias)) {
    dias = Number(query.dias);
    if (!Number.isInteger(dias) || dias < 1 || dias > 365) return { error: "dias debe ser un numero entre 1 y 365" };
  }
  const alcance = await alcanceSupervisor(uid);
  const filtro = filtrarRutas(alcance, query);
  if (filtro.error) return { error: filtro.error };
  const codigosRuta = filtro.rutas.map((r) => r.RUTA);
  const { page, limit, offset } = getPaginacion(query);

  if (!codigosRuta.length) {
    return {
      result: { dias, totalClientes: 0, nuncaVisitados: 0, clientes: [] },
      pagination: { page, limit, total: 0, totalPages: 1 },
      todos: [],
    };
  }

  const rep = { rutas: codigosRuta };
  const [programacion, ultimas] = await Promise.all([
    sequelize.query(
      `SELECT DISTINCT LTRIM(RTRIM(RUTA)) AS RUTA, LTRIM(RTRIM(CLIENTE)) AS CLIENTE, DIA
         FROM COAGRO2.erpadmin.RUTA_CLIENTE WHERE RUTA IN (:rutas)`,
      { replacements: rep, type: QueryTypes.SELECT }
    ),
    sequelize.query(
      `SELECT LTRIM(RTRIM(V.CLIENTE)) AS CLIENTE,
              CONVERT(varchar(19), MAX(V.INICIO), 120) AS ULTIMA_VISITA,
              DATEDIFF(day, MAX(V.INICIO), GETDATE()) AS DIAS
         FROM COAGRO2.erpadmin.VISITA V
        WHERE V.CLIENTE IN (SELECT CLIENTE FROM COAGRO2.erpadmin.RUTA_CLIENTE WHERE RUTA IN (:rutas))
        GROUP BY LTRIM(RTRIM(V.CLIENTE))`,
      { replacements: rep, type: QueryTypes.SELECT }
    ),
  ]);

  const vendedorDeRuta = new Map(filtro.rutas.map((r) => [r.RUTA.toUpperCase(), r.VENDEDOR]));
  const ultimaPor = new Map(ultimas.map((u) => [u.CLIENTE, u]));
  const clientes = new Map();
  for (const p of programacion) {
    if (!clientes.has(p.CLIENTE)) clientes.set(p.CLIENTE, { CLIENTE: p.CLIENTE, rutas: new Map() });
    const rutasCli = clientes.get(p.CLIENTE).rutas;
    if (!rutasCli.has(p.RUTA)) rutasCli.set(p.RUTA, new Set());
    if (p.DIA) rutasCli.get(p.RUTA).add(p.DIA);
  }

  const desatendidos = [...clientes.values()]
    .map((c) => {
      const u = ultimaPor.get(c.CLIENTE);
      return {
        CLIENTE: c.CLIENTE,
        ULTIMA_VISITA: u ? u.ULTIMA_VISITA : null,
        DIAS_SIN_VISITA: u ? u.DIAS : null,
        nuncaVisitado: !u,
        rutas: [...c.rutas.entries()].map(([ruta, d]) => ({
          RUTA: ruta,
          VENDEDOR: vendedorDeRuta.get(ruta.toUpperCase()) || null,
          dias: [...d].sort().map((n) => DIAS_SEMANA[n] || String(n)),
        })),
      };
    })
    .filter((c) => c.nuncaVisitado || c.DIAS_SIN_VISITA > dias)
    .sort((a, b) => (b.nuncaVisitado - a.nuncaVisitado) || (b.DIAS_SIN_VISITA ?? 0) - (a.DIAS_SIN_VISITA ?? 0) || a.CLIENTE.localeCompare(b.CLIENTE));

  const pagina = desatendidos.slice(offset, offset + limit);
  const codigos = pagina.map((c) => c.CLIENTE);
  const nombres = codigos.length
    ? await sequelize.query(
        `SELECT LTRIM(RTRIM(C.COD_CLT)) AS CLIENTE, MAX(C.NOM_CLT) AS NOMBRE, MAX(E.TELEFONO1) AS TELEFONO
           FROM COAGRO2.erpadmin.cliente C
           LEFT JOIN COAGRO2.CINCOH.CLIENTE E ON E.CLIENTE = C.COD_CLT
          WHERE C.COD_CLT IN (:codigos) GROUP BY LTRIM(RTRIM(C.COD_CLT))`,
        { replacements: { codigos }, type: QueryTypes.SELECT }
      )
    : [];
  const datosPor = new Map(nombres.map((n) => [n.CLIENTE, n]));

  return {
    result: {
      dias,
      totalClientes: clientes.size,
      nuncaVisitados: desatendidos.filter((c) => c.nuncaVisitado).length,
      clientes: pagina.map((c) => ({
        ...c,
        NOMBRE: (datosPor.get(c.CLIENTE) || {}).NOMBRE || null,
        TELEFONO: txt((datosPor.get(c.CLIENTE) || {}).TELEFONO) || null,
      })),
    },
    pagination: { page, limit, total: desatendidos.length, totalPages: Math.max(Math.ceil(desatendidos.length / limit), 1) },
    todos: desatendidos,
  };
};

// GET /fr/supervisor/clientesDesatendidos
const getClientesDesatendidos = async (req, res) => {
  try {
    const r = await datosDesatendidos(usuarioId(req), req.query);
    if (r.error) return fallo(res, r.error);
    res.send({ result: r.result, success: true, errors: [], pagination: r.pagination });
  } catch (error) {
    console.log(error);
    fallo(res, "Error al consultar los clientes desatendidos");
  }
};

module.exports = { getMapa, getClientesDesatendidos, datosMapa, datosDesatendidos };
