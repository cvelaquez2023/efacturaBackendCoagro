//
// Ruteo Supervisor - bandeja de aprobaciones (app movil del Supervisor, en linea).
// Solo documentos de su alcance HOY (utils/equipoSupervisor):
//   - Recibos de cobro (alCXC_ENC_DEP, APROBADO null): por HandHeld (el recibo no guarda ruta).
//   - Notas de credito (alFAC_ENC_DEV, APROBADO null): por COD_ZON en sus rutas.
//   - Cotizaciones (alFAC_ENC_PED TIP_DOC 'C'): SOLO consulta, no se aprueban.
//   - Descuentos sobre el tope (Fase 1b; FR_PEDIDO_PENDIENTE ESTADO 'P'): por COD_ZON en sus rutas. Requiere
//     docs/fr-pedido-pendiente.sql; sin la tabla el tipo sale vacio y descuentoHabilitado = false. Estos SI
//     se rechazan (controllers/fr/pedidoPendiente.js).
// Los demas sin rechazo: aprobar = APROBADO 'S' (docs/fr-aprobacion-doc.sql), igual que la web.
//
// GET /fr/supervisor/aprobaciones?tipo=recibo|notaCredito|cotizacion|descuento&dias=30&vendedor=&page=&limit=
//   Siempre trae `conteo` { recibo, notaCredito, cotizacion, descuento } (pendientes; cotizaciones del periodo).
//   Sin tipo: las cuatro listas con los primeros `limit` (default 20). Con tipo: solo esa lista, paginada.
//   dias: hacia atras desde hoy (1..180, default 30) por FEC_DEP / FEC_DEV / FEC_PED / FECHA_RECIBIDO.
//
// El detalle, el comprobante, los PDF y el aprobar reutilizan los controllers de la web
// (deposito, depositoComprobante, reciboPdf, notaCredito, pedido, cotizacionPdf) despues de
// validar con los middlewares de este archivo que el documento es de su equipo.

const { QueryTypes } = require("sequelize");
const { sequelize } = require("../../config/mssql");
const { alcanceSupervisor } = require("../../utils/equipoSupervisor");
const { getPaginacion } = require("../../utils/paginacion");
const { MOTIVOS_NC } = require("./syncEnviar");
const { tieneTablaPendiente, TABLA: TABLA_PENDIENTE, TABLA_LINEA: TABLA_PENDIENTE_LINEA } = require("../../utils/pedidoPendiente");

const txt = (v) => (v === undefined || v === null ? "" : String(v).trim());
const fallo = (res, mensaje) => res.send({ result: {}, success: false, errors: [mensaje] });
const TIPOS = ["recibo", "notaCredito", "cotizacion", "descuento"];
const DIAS_DEFAULT = 30;
const DIAS_MAX = 180;

const usuarioId = (req) => req.mobile.usuario.usuario_id;
const mismo = (a, b) => txt(a).toUpperCase() === txt(b).toUpperCase();

// Rutas y handhelds del alcance (opcionalmente de un solo vendedor) + vendedores por handheld.
const alcanceFiltrado = async (req, vendedor) => {
  const alcance = await alcanceSupervisor(usuarioId(req));
  const rutas = vendedor ? alcance.rutas.filter((r) => mismo(r.VENDEDOR, vendedor)) : alcance.rutas;
  const vendedoresPorHh = new Map();
  for (const r of alcance.rutas) {
    if (!r.HANDHELD) continue;
    if (!vendedoresPorHh.has(r.HANDHELD)) vendedoresPorHh.set(r.HANDHELD, new Set());
    vendedoresPorHh.get(r.HANDHELD).add(r.VENDEDOR);
  }
  return {
    alcance,
    codigosRuta: [...new Set(rutas.map((r) => r.RUTA))],
    handhelds: [...new Set(rutas.map((r) => r.HANDHELD).filter(Boolean))],
    vendedoresPorHh,
    descuentoHabilitado: await tieneTablaPendiente(),
  };
};

// Consultas por tipo: tabla + WHERE comun (conteo y lista) + SELECT/JOIN de la lista. Ninguna se arma si no hay rutas/handhelds.
const CONSULTAS = {
  recibo: {
    vacia: (a) => !a.handhelds.length,
    tabla: "COAGRO2.erpadmin.alCXC_ENC_DEP E",
    where: `E.APROBADO IS NULL AND E.HandHeld IN (:handhelds)
            AND E.FEC_DEP >= DATEADD(day, 0 - :dias, CAST(GETDATE() AS date))`,
    select: `SELECT E.CONSEC_DEP, LTRIM(RTRIM(E.NUM_DEP)) AS NUM_DEP, LTRIM(RTRIM(E.COD_CIA)) AS COD_CIA,
                    LTRIM(RTRIM(E.CTA_BCO)) AS CTA_BCO, LTRIM(RTRIM(C.NOM_CTA)) AS NOM_CTA,
                    ISNULL(E.MON_DEP, 0) AS MON_DEP, CONVERT(varchar(19), E.FEC_DEP, 120) AS FEC_DEP,
                    LTRIM(RTRIM(E.NOTAS)) AS NOTAS, ISNULL(LTRIM(RTRIM(E.DOC_PRO)), 'N') AS DOC_PRO,
                    LTRIM(RTRIM(E.HandHeld)) AS HANDHELD,
                    (SELECT COUNT(*) FROM COAGRO2.erpadmin.alCXC_DET_DEP D
                      WHERE D.NUM_DEP = E.NUM_DEP AND D.CTA_BCO = E.CTA_BCO) AS LINEAS,
                    CASE WHEN EXISTS (SELECT 1 FROM COAGRO2.erpadmin.FR_DEPOSITO_COMPROBANTE K
                                       WHERE K.CTA_BCO = E.CTA_BCO AND K.NUM_DEP = E.NUM_DEP)
                         THEN 'S' ELSE 'N' END AS COMPROBANTE`,
    join: `LEFT JOIN COAGRO2.erpadmin.alCXC_CTA_BCO C
             ON C.COD_CIA = E.COD_CIA AND C.COD_BCO = E.COD_BCO AND C.CTA_BCO = E.CTA_BCO`,
    orden: "ORDER BY E.FEC_DEP DESC, E.CONSEC_DEP DESC",
  },
  notaCredito: {
    vacia: (a) => !a.codigosRuta.length,
    tabla: "COAGRO2.erpadmin.alFAC_ENC_DEV E",
    where: `E.APROBADO IS NULL AND E.COD_ZON IN (:rutas)
            AND E.FEC_DEV >= DATEADD(day, 0 - :dias, CAST(GETDATE() AS date))`,
    select: `SELECT LTRIM(RTRIM(E.COD_CIA)) AS COD_CIA, LTRIM(RTRIM(E.COD_ZON)) AS COD_ZON,
                    LTRIM(RTRIM(E.NUM_DEV)) AS NUM_DEV, LTRIM(RTRIM(E.COD_CLT)) AS COD_CLT, CL.NOM_CLT,
                    CONVERT(varchar(19), E.FEC_DEV, 120) AS FEC_DEV,
                    ISNULL(E.MON_SIV, 0) + ISNULL(E.MON_IMP_VT, 0) + ISNULL(E.MON_IMP_CS, 0) AS MONTO,
                    LTRIM(RTRIM(E.NUM_REF)) AS NUM_REF, LTRIM(RTRIM(E.COD_MODIFICACION)) AS COD_MODIFICACION,
                    LTRIM(RTRIM(E.OBS_DEV)) AS OBS_DEV, ISNULL(LTRIM(RTRIM(E.DOC_PRO)), 'N') AS DOC_PRO`,
    join: `OUTER APPLY (SELECT TOP 1 NOM_CLT FROM COAGRO2.erpadmin.cliente WHERE COD_CLT = E.COD_CLT) CL`,
    orden: "ORDER BY E.FEC_DEV DESC, E.NUM_DEV DESC",
  },
  cotizacion: {
    vacia: (a) => !a.codigosRuta.length,
    tabla: "COAGRO2.erpadmin.alFAC_ENC_PED E",
    where: `E.TIP_DOC = 'C' AND E.COD_ZON IN (:rutas)
            AND E.FEC_PED >= DATEADD(day, 0 - :dias, CAST(GETDATE() AS date))`,
    select: `SELECT LTRIM(RTRIM(E.COD_CIA)) AS COD_CIA, LTRIM(RTRIM(E.COD_ZON)) AS COD_ZON,
                    LTRIM(RTRIM(E.NUM_PED)) AS NUM_PED, LTRIM(RTRIM(E.COD_CLT)) AS COD_CLT, CL.NOM_CLT,
                    CONVERT(varchar(10), E.FEC_PED, 23) AS FEC_PED, ISNULL(E.MON_CIV, 0) AS MONTO,
                    LTRIM(RTRIM(E.OBS_PED)) AS OBS_PED, ISNULL(LTRIM(RTRIM(E.DOC_PRO)), 'N') AS DOC_PRO`,
    join: `OUTER APPLY (SELECT TOP 1 NOM_CLT FROM COAGRO2.erpadmin.cliente WHERE COD_CLT = E.COD_CLT) CL`,
    orden: "ORDER BY E.FEC_PED DESC, E.NUM_PED DESC",
  },
  descuento: {
    vacia: (a) => !a.codigosRuta.length || !a.descuentoHabilitado,
    tabla: `${TABLA_PENDIENTE} E`,
    where: `E.ESTADO = 'P' AND E.COD_ZON IN (:rutas)
            AND E.FECHA_RECIBIDO >= DATEADD(day, 0 - :dias, CAST(GETDATE() AS date))`,
    select: `SELECT E.ID, LTRIM(RTRIM(E.COD_CIA)) AS COD_CIA, LTRIM(RTRIM(E.COD_ZON)) AS COD_ZON,
                    LTRIM(RTRIM(E.NUM_PED)) AS NUM_PED, E.TIP_DOC, LTRIM(RTRIM(E.COD_CLT)) AS COD_CLT, CL.NOM_CLT,
                    CONVERT(varchar(19), E.FECHA_RECIBIDO, 120) AS FECHA_RECIBIDO,
                    CAST(E.MON_CIV AS float) AS MONTO, CAST(E.EXCESO_MONTO AS float) AS EXCESO_MONTO,
                    (SELECT COUNT(*) FROM ${TABLA_PENDIENTE_LINEA} L WHERE L.ID_PENDIENTE = E.ID) AS LINEAS_SOBRE_TOPE,
                    (SELECT MAX(CAST(L.POR_DSC_AP - L.TOPE AS float)) FROM ${TABLA_PENDIENTE_LINEA} L
                      WHERE L.ID_PENDIENTE = E.ID) AS MAX_PUNTOS_SOBRE_TOPE`,
    join: `OUTER APPLY (SELECT TOP 1 NOM_CLT FROM COAGRO2.erpadmin.cliente WHERE COD_CLT = E.COD_CLT) CL`,
    orden: "ORDER BY E.FECHA_RECIBIDO, E.ID",
  },
};
const CLAVE_LISTA = {
  recibo: "recibos",
  notaCredito: "notasCredito",
  cotizacion: "cotizaciones",
  descuento: "descuentos",
};

// Agrega datos para la app: vendedores de la handheld del recibo, motivo de la NC, vendedor de la ruta.
const completar = (tipo, filas, a) => {
  const vendedorDeRuta = new Map(a.alcance.rutas.map((r) => [r.RUTA.toUpperCase(), r.VENDEDOR]));
  return filas.map((f) => {
    if (tipo === "recibo") return { ...f, VENDEDORES: [...(a.vendedoresPorHh.get(f.HANDHELD) || [])] };
    const extra = { VENDEDOR: vendedorDeRuta.get(txt(f.COD_ZON).toUpperCase()) || null };
    if (tipo === "notaCredito") extra.MOTIVO = MOTIVOS_NC[txt(f.COD_MODIFICACION)] || null;
    return { ...f, ...extra };
  });
};

// GET /fr/supervisor/aprobaciones
const getAprobaciones = async (req, res) => {
  try {
    const tipo = txt(req.query.tipo);
    if (tipo && !TIPOS.includes(tipo)) return fallo(res, `tipo debe ser uno de: ${TIPOS.join(", ")}`);

    let dias = DIAS_DEFAULT;
    if (txt(req.query.dias)) {
      if (!/^\d+$/.test(txt(req.query.dias)) || Number(req.query.dias) < 1 || Number(req.query.dias) > DIAS_MAX) {
        return fallo(res, `dias debe ser un numero entre 1 y ${DIAS_MAX}`);
      }
      dias = Number(req.query.dias);
    }

    const vendedor = txt(req.query.vendedor).toUpperCase();
    const a = await alcanceFiltrado(req, vendedor);
    if (vendedor && !a.alcance.codigosVendedor.some((v) => mismo(v, vendedor))) {
      return fallo(res, `El vendedor ${vendedor} no es de su equipo`);
    }

    const { page, limit, offset } = getPaginacion(req.query);
    const rep = { handhelds: a.handhelds, rutas: a.codigosRuta, dias, offset, limit };

    const contar = (t) =>
      CONSULTAS[t].vacia(a)
        ? Promise.resolve(0)
        : sequelize
            .query(`SELECT COUNT(*) AS TOTAL FROM ${CONSULTAS[t].tabla} WHERE ${CONSULTAS[t].where}`, {
              replacements: rep,
              type: QueryTypes.SELECT,
            })
            .then(([r]) => r.TOTAL);
    const listar = (t, pagina) => {
      const q = CONSULTAS[t];
      if (q.vacia(a)) return Promise.resolve([]);
      return sequelize
        .query(
          `${q.select} FROM ${q.tabla} ${q.join} WHERE ${q.where} ${q.orden}
           OFFSET ${pagina ? ":offset" : "0"} ROWS FETCH NEXT :limit ROWS ONLY`,
          { replacements: rep, type: QueryTypes.SELECT }
        )
        .then((filas) => completar(t, filas, a));
    };

    const tiposListar = tipo ? [tipo] : TIPOS;
    const [conteos, listas] = await Promise.all([
      Promise.all(TIPOS.map(contar)),
      Promise.all(tiposListar.map((t) => listar(t, Boolean(tipo)))),
    ]);

    const conteo = Object.fromEntries(TIPOS.map((t, i) => [t, conteos[i]]));
    const result = {
      dias,
      conteo,
      descuentoHabilitado: a.descuentoHabilitado,
    };
    tiposListar.forEach((t, i) => (result[CLAVE_LISTA[t]] = listas[i]));

    const respuesta = { result, success: true, errors: [] };
    if (tipo) {
      const total = conteo[tipo];
      respuesta.pagination = { page, limit, total, totalPages: Math.max(Math.ceil(total / limit), 1) };
    }
    res.send(respuesta);
  } catch (error) {
    console.log(error);
    fallo(res, "Error al consultar la bandeja de aprobaciones");
  }
};

// ---- Middlewares de alcance: el documento debe ser del equipo del supervisor (hoy). ----

// /aprobaciones/recibo/:consecDep...  -> la HandHeld del recibo debe ser de su equipo.
const reciboDelEquipo = async (req, res, next) => {
  try {
    const consecDep = txt(req.params.consecDep);
    if (!/^\d+$/.test(consecDep)) return fallo(res, "consecDep debe ser un numero");
    const [[recibo], alcance] = await Promise.all([
      sequelize.query(
        `SELECT LTRIM(RTRIM(NUM_DEP)) AS NUM_DEP, LTRIM(RTRIM(HandHeld)) AS HANDHELD
           FROM COAGRO2.erpadmin.alCXC_ENC_DEP WHERE CONSEC_DEP = :consecDep`,
        { replacements: { consecDep: Number(consecDep) }, type: QueryTypes.SELECT }
      ),
      alcanceSupervisor(usuarioId(req)),
    ]);
    if (!recibo) return fallo(res, `No existe el recibo ${consecDep}`);
    if (!alcance.handhelds.some((h) => mismo(h, recibo.HANDHELD))) {
      return fallo(res, `El recibo ${recibo.NUM_DEP} no es de su equipo`);
    }
    next();
  } catch (error) {
    console.log(error);
    fallo(res, "Error al validar el recibo");
  }
};

// /aprobaciones/notaCredito/:cia/:ruta/:notaCredito...  -> la ruta debe ser de su equipo.
const notaCreditoDelEquipo = async (req, res, next) => {
  try {
    const alcance = await alcanceSupervisor(usuarioId(req));
    if (!alcance.codigosRuta.some((r) => mismo(r, req.params.ruta))) {
      return fallo(res, `La ruta ${txt(req.params.ruta)} no es de su equipo`);
    }
    next();
  } catch (error) {
    console.log(error);
    fallo(res, "Error al validar la nota de credito");
  }
};

// /aprobaciones/cotizacion/:cia/:pedido...  -> debe ser cotizacion (TIP_DOC 'C') de una ruta de su equipo.
const cotizacionDelEquipo = async (req, res, next) => {
  try {
    const [[doc], alcance] = await Promise.all([
      sequelize.query(
        `SELECT LTRIM(RTRIM(COD_ZON)) AS COD_ZON, LTRIM(RTRIM(TIP_DOC)) AS TIP_DOC
           FROM COAGRO2.erpadmin.alFAC_ENC_PED WHERE COD_CIA = :cia AND NUM_PED = :pedido`,
        { replacements: { cia: txt(req.params.cia), pedido: txt(req.params.pedido) }, type: QueryTypes.SELECT }
      ),
      alcanceSupervisor(usuarioId(req)),
    ]);
    if (!doc || doc.TIP_DOC !== "C") return fallo(res, `No existe la cotizacion ${txt(req.params.pedido)}`);
    if (!alcance.codigosRuta.some((r) => mismo(r, doc.COD_ZON))) {
      return fallo(res, `La cotizacion ${txt(req.params.pedido)} no es de su equipo`);
    }
    next();
  } catch (error) {
    console.log(error);
    fallo(res, "Error al validar la cotizacion");
  }
};

// /aprobaciones/descuento/:id...  -> la ruta del pedido pendiente debe ser de su equipo.
const descuentoDelEquipo = async (req, res, next) => {
  try {
    const id = txt(req.params.id);
    if (!/^\d+$/.test(id)) return fallo(res, "id debe ser un numero");
    if (!(await tieneTablaPendiente())) return next(); // el handler responde FALTA_SCRIPT
    const [[pend], alcance] = await Promise.all([
      sequelize.query(`SELECT LTRIM(RTRIM(COD_ZON)) AS COD_ZON, LTRIM(RTRIM(NUM_PED)) AS NUM_PED FROM ${TABLA_PENDIENTE} WHERE ID = :id`, {
        replacements: { id: Number(id) },
        type: QueryTypes.SELECT,
      }),
      alcanceSupervisor(usuarioId(req)),
    ]);
    if (!pend) return fallo(res, `No existe el pedido pendiente ${id}`);
    if (!alcance.codigosRuta.some((r) => mismo(r, pend.COD_ZON))) {
      return fallo(res, `El pedido ${pend.NUM_PED} no es de su equipo`);
    }
    next();
  } catch (error) {
    console.log(error);
    fallo(res, "Error al validar el pedido pendiente");
  }
};

module.exports = {
  getAprobaciones,
  descuentoDelEquipo,
  reciboDelEquipo,
  notaCreditoDelEquipo,
  cotizacionDelEquipo,
};
