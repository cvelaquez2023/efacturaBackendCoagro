//
// Ruteo Supervisor - Fase 1b: pedidos/cotizaciones con descuento sobre el tope que esperan aprobacion
// (FR_PEDIDO_PENDIENTE, docs/fr-pedido-pendiente.sql; ver utils/pedidoPendiente.js y la cabecera de
// controllers/fr/syncEnviar.js). La web (Admin/Supervisor) y la app del Supervisor (por su equipo,
// controllers/fr/supervisorAprobaciones.js) usan los mismos handlers.
//
// GET /fr/pedidoPendiente?estado=P|S|N|T&ruta=&cliente=&desde=YYYY-MM-DD&hasta=YYYY-MM-DD&page=&limit=
//   Lista (default estado P). Fechas por FECHA_RECIBIDO.
// GET /fr/pedidoPendiente/:id
//   Detalle: encabezado, TODAS las lineas tal como las mando la app (las sobre el tope con TOPE y
//   EXCESO_MONTO de la foto al enviar) y resumen con el impacto: exceso en dinero, margen estimado
//   (MON_SIV vs CINCOH.ARTICULO.COSTO_PROM_LOC * CNT_MAX, como el tablero) y como quedaria al tope.
// PUT /fr/pedidoPendiente/:id/aprobar   -> inserta en alFAC_ENC_PED/DET (mismo codigo del enviar) y ESTADO 'S'.
// PUT /fr/pedidoPendiente/:id/rechazar  -> ESTADO 'N'; nunca entra al ERP (el vendedor hace uno nuevo).
//   Ambos idempotentes (repetir la misma accion responde ok con yaResuelto: true); no se cambia una
//   decision ya tomada. Guardan FECHA_RESUELTO y USUARIO_RESUELVE (email).

const { QueryTypes } = require("sequelize");
const { sequelize } = require("../../config/mssql");
const { getPaginacion } = require("../../utils/paginacion");
const { TABLA, TABLA_LINEA, ESTADOS, FALTA_SCRIPT, tieneTablaPendiente } = require("../../utils/pedidoPendiente");
const { insertarPedido, buscarPedidoErp, esReenvio } = require("./syncEnviar");

const txt = (v) => (v === undefined || v === null ? "" : String(v).trim());
const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const redondear = (n) => Math.round((Number(n) || 0) * 100) / 100;
const fallo = (res, mensaje) => res.send({ result: {}, success: false, errors: [mensaje] });
const FECHA = /^\d{4}-\d{2}-\d{2}$/;
const ART_BON_BONIFICADA = ["B", "1", "S"];

// Email de quien resuelve: web (authMiddleware -> req.cliente[0]) o app del supervisor (mobileSession).
const usuarioDe = (req) => {
  if (req.mobile && req.mobile.usuario) return txt(req.mobile.usuario.email) || String(req.mobile.usuario.usuario_id);
  const c = Array.isArray(req.cliente) ? req.cliente[0] : req.cliente;
  return c ? txt(c.email) || String(c.usuario_id) : null;
};

const idValido = (v) => (/^\d+$/.test(txt(v)) ? Number(v) : null);

const SELECT_ENC = `
  SELECT P.ID, LTRIM(RTRIM(P.COD_CIA)) AS COD_CIA, LTRIM(RTRIM(P.NUM_PED)) AS NUM_PED,
         LTRIM(RTRIM(P.COD_ZON)) AS COD_ZON, LTRIM(RTRIM(P.COD_CLT)) AS COD_CLT, CL.NOM_CLT, P.TIP_DOC,
         LTRIM(RTRIM(P.HANDHELD)) AS HANDHELD, CONVERT(varchar(19), P.HOR_INI, 120) AS HOR_INI,
         CONVERT(varchar(19), P.FEC_PED, 120) AS FEC_PED, CAST(P.MON_SIV AS float) AS MON_SIV,
         CAST(P.MON_CIV AS float) AS MON_CIV, CAST(P.EXCESO_MONTO AS float) AS EXCESO_MONTO, P.ESTADO,
         CONVERT(varchar(19), P.FECHA_RECIBIDO, 120) AS FECHA_RECIBIDO,
         CONVERT(varchar(19), P.FECHA_RESUELTO, 120) AS FECHA_RESUELTO, P.USUARIO_RESUELVE,
         (SELECT COUNT(*) FROM ${TABLA_LINEA} L WHERE L.ID_PENDIENTE = P.ID) AS LINEAS_SOBRE_TOPE`;
const JOIN_CLIENTE = `OUTER APPLY (SELECT TOP 1 NOM_CLT FROM COAGRO2.erpadmin.cliente WHERE COD_CLT = P.COD_CLT) CL`;
const conEstadoTexto = (f) => ({ ...f, ESTADO_TEXTO: ESTADOS[txt(f.ESTADO)] || null });

// GET /fr/pedidoPendiente
const getPedidosPendientes = async (req, res) => {
  try {
    if (!(await tieneTablaPendiente())) return fallo(res, FALTA_SCRIPT);
    const estado = txt(req.query.estado || "P").toUpperCase();
    if (!["P", "S", "N", "T"].includes(estado)) return fallo(res, "estado debe ser P, S, N o T (todos)");
    const desde = txt(req.query.desde);
    const hasta = txt(req.query.hasta);
    if ((desde && !FECHA.test(desde)) || (hasta && !FECHA.test(hasta))) {
      return fallo(res, "desde y hasta deben tener formato YYYY-MM-DD");
    }
    const filtros = [];
    const rep = {};
    if (estado !== "T") (filtros.push("P.ESTADO = :estado"), (rep.estado = estado));
    if (txt(req.query.ruta)) (filtros.push("P.COD_ZON = :ruta"), (rep.ruta = txt(req.query.ruta)));
    if (txt(req.query.cliente)) (filtros.push("P.COD_CLT = :cliente"), (rep.cliente = txt(req.query.cliente)));
    if (desde) (filtros.push("P.FECHA_RECIBIDO >= CAST(:desde AS datetime)"), (rep.desde = desde.replace(/-/g, "")));
    if (hasta) {
      filtros.push("P.FECHA_RECIBIDO < DATEADD(day, 1, CAST(:hasta AS datetime))");
      rep.hasta = hasta.replace(/-/g, "");
    }
    const where = filtros.length ? `WHERE ${filtros.join(" AND ")}` : "";
    const { page, limit, offset } = getPaginacion(req.query);
    const [[{ TOTAL }], filas] = await Promise.all([
      sequelize.query(`SELECT COUNT(*) AS TOTAL FROM ${TABLA} P ${where}`, { replacements: rep, type: QueryTypes.SELECT }),
      sequelize.query(
        `${SELECT_ENC} FROM ${TABLA} P ${JOIN_CLIENTE} ${where}
          ORDER BY P.FECHA_RECIBIDO DESC, P.ID DESC OFFSET :offset ROWS FETCH NEXT :limit ROWS ONLY`,
        { replacements: { ...rep, offset, limit }, type: QueryTypes.SELECT }
      ),
    ]);
    res.send({
      result: filas.map(conEstadoTexto),
      success: true,
      errors: [],
      pagination: { page, limit, total: TOTAL, totalPages: Math.max(Math.ceil(TOTAL / limit), 1) },
    });
  } catch (error) {
    console.log(error);
    fallo(res, "Error al consultar los pedidos pendientes de aprobacion");
  }
};

// Detalle completo de un pendiente; null si no existe.
const detallePendiente = async (id) => {
  const [enc] = await sequelize.query(`${SELECT_ENC}, P.DATOS FROM ${TABLA} P ${JOIN_CLIENTE} WHERE P.ID = :id`, {
    replacements: { id },
    type: QueryTypes.SELECT,
  });
  if (!enc) return null;
  const datos = JSON.parse(enc.DATOS);
  delete enc.DATOS;
  const lineasApp = Array.isArray(datos.lineas) ? datos.lineas : [];
  const codigos = [...new Set(lineasApp.map((l) => txt(l.COD_ART)).filter(Boolean))];

  const [sobreTope, articulos] = await Promise.all([
    sequelize.query(
      `SELECT LINEA, CAST(TOPE AS float) AS TOPE, CAST(EXCESO_MONTO AS float) AS EXCESO_MONTO, PRECIO_ESPECIAL
         FROM ${TABLA_LINEA} WHERE ID_PENDIENTE = :id`,
      { replacements: { id }, type: QueryTypes.SELECT }
    ),
    codigos.length
      ? sequelize.query(
          `SELECT LTRIM(RTRIM(E.COD_ART)) AS COD_ART, MAX(E.DES_ART) AS DES_ART,
                  MAX(CAST(ISNULL(A.COSTO_PROM_LOC, 0) AS float)) AS COSTO
             FROM COAGRO2.erpadmin.ARTICULO E
             LEFT JOIN COAGRO2.CINCOH.ARTICULO A ON A.ARTICULO = E.COD_ART
            WHERE E.COD_ART IN (:codigos)
            GROUP BY LTRIM(RTRIM(E.COD_ART))`,
          { replacements: { codigos }, type: QueryTypes.SELECT }
        )
      : [],
  ]);
  const topeDe = new Map(sobreTope.map((s) => [s.LINEA, s]));
  const artDe = new Map(articulos.map((a) => [a.COD_ART, a]));

  let costo = 0;
  let sinCosto = 0;
  const lineas = lineasApp.map((l, i) => {
    const art = artDe.get(txt(l.COD_ART)) || {};
    const c = num(art.COSTO);
    costo += num(l.CNT_MAX) * c;
    if (!c) sinCosto += 1;
    const t = topeDe.get(i + 1);
    return {
      LINEA: i + 1,
      NUM_LN: l.NUM_LN === undefined ? null : l.NUM_LN,
      COD_ART: txt(l.COD_ART),
      DES_ART: art.DES_ART ? txt(art.DES_ART) : null,
      CNT_MAX: num(l.CNT_MAX),
      CNT_MIN: num(l.CNT_MIN),
      MON_PRC_MX: num(l.MON_PRC_MX),
      POR_DSC_AP: num(l.POR_DSC_AP),
      MON_DSC: num(l.MON_DSC),
      MON_TOT: num(l.MON_TOT),
      ART_BON: txt(l.ART_BON) || null,
      BONIFICADA: ART_BON_BONIFICADA.includes(txt(l.ART_BON).toUpperCase()),
      SOBRE_TOPE: Boolean(t),
      TOPE: t ? t.TOPE : null,
      EXCESO_MONTO: t ? t.EXCESO_MONTO : 0,
      PRECIO_ESPECIAL: t ? t.PRECIO_ESPECIAL : null,
    };
  });

  const ventaNeta = num(enc.MON_SIV);
  const exceso = lineas.reduce((s, l) => s + l.EXCESO_MONTO, 0);
  const margen = (venta) => (venta > 0 ? Math.round(((venta - costo) / venta) * 1000) / 10 : null);
  const e = datos.encabezado || {};
  return {
    ...conEstadoTexto(enc),
    OBS_PED: txt(e.OBS_PED) || null,
    MON_DSC: num(e.MON_DSC),
    NIVEL_PRECIO: txt(e.NIVEL_PRECIO) || null,
    resumen: {
      lineasSobreTope: sobreTope.length,
      excesoMonto: redondear(exceso),
      ventaNeta: redondear(ventaNeta),
      costoEstimado: redondear(costo),
      gananciaEstimada: redondear(ventaNeta - costo),
      margenEstimado: margen(ventaNeta),
      // Como quedaria si el vendedor hubiera dado solo el tope (el exceso vuelve a la venta).
      ventaNetaAlTope: redondear(ventaNeta + exceso),
      margenAlTope: margen(ventaNeta + exceso),
      lineasSinCosto: sinCosto,
    },
    lineas,
  };
};

// GET /fr/pedidoPendiente/:id
const getPedidoPendiente = async (req, res) => {
  try {
    if (!(await tieneTablaPendiente())) return fallo(res, FALTA_SCRIPT);
    const id = idValido(req.params.id);
    if (!id) return fallo(res, "id debe ser un numero");
    const detalle = await detallePendiente(id);
    if (!detalle) return fallo(res, `No existe el pedido pendiente ${id}`);
    res.send({ result: detalle, success: true, errors: [] });
  } catch (error) {
    console.log(error);
    fallo(res, "Error al consultar el pedido pendiente");
  }
};

// Aprueba ('S') o rechaza ('N') en una transaccion. Devuelve { error } o { result }.
const resolverPendiente = async (id, accion, usuario) =>
  sequelize.transaction(async (transaction) => {
    const [p] = await sequelize.query(
      `SELECT ID, LTRIM(RTRIM(COD_CIA)) AS COD_CIA, LTRIM(RTRIM(NUM_PED)) AS NUM_PED,
              LTRIM(RTRIM(COD_ZON)) AS COD_ZON, LTRIM(RTRIM(COD_CLT)) AS COD_CLT, TIP_DOC, ESTADO,
              CONVERT(varchar(19), HOR_INI, 120) AS HOR_INI, DATOS
         FROM ${TABLA} WITH (UPDLOCK, HOLDLOCK) WHERE ID = :id`,
      { replacements: { id }, type: QueryTypes.SELECT, transaction }
    );
    if (!p) return { error: `No existe el pedido pendiente ${id}` };
    const base = { ID: p.ID, COD_CIA: p.COD_CIA, NUM_PED: p.NUM_PED, COD_ZON: p.COD_ZON, TIP_DOC: txt(p.TIP_DOC) };
    if (p.ESTADO === accion) return { result: { ...base, ESTADO: accion, ESTADO_TEXTO: ESTADOS[accion], yaResuelto: true } };
    if (p.ESTADO !== "P") return { error: `El pedido ${p.NUM_PED} ya fue ${ESTADOS[p.ESTADO].toLowerCase()}` };

    if (accion === "S") {
      const existe = await buscarPedidoErp(p.COD_CIA, p.NUM_PED, transaction);
      if (existe && !(txt(existe.COD_ZON) === p.COD_ZON && esReenvio(existe, p))) {
        return {
          error:
            `No se puede aprobar: el número ${p.NUM_PED} ya lo usa otro documento en el ERP ` +
            `(ruta ${txt(existe.COD_ZON)}, cliente ${txt(existe.COD_CLT)})`,
        };
      }
      if (!existe) {
        const datos = JSON.parse(p.DATOS);
        await insertarPedido(datos.encabezado || {}, Array.isArray(datos.lineas) ? datos.lineas : [], base, transaction);
      }
    }
    await sequelize.query(
      `UPDATE ${TABLA} SET ESTADO = :accion, FECHA_RESUELTO = GETDATE(), USUARIO_RESUELVE = :usuario
        WHERE ID = :id AND ESTADO = 'P'`,
      { replacements: { id, accion, usuario: usuario ? usuario.slice(0, 100) : null }, transaction }
    );
    return { result: { ...base, ESTADO: accion, ESTADO_TEXTO: ESTADOS[accion], yaResuelto: false } };
  });

const manejadorResolver = (accion) => async (req, res) => {
  try {
    if (!(await tieneTablaPendiente())) return fallo(res, FALTA_SCRIPT);
    const id = idValido(req.params.id);
    if (!id) return fallo(res, "id debe ser un numero");
    const r = await resolverPendiente(id, accion, usuarioDe(req));
    if (r.error) return fallo(res, r.error);
    res.send({ result: r.result, success: true, errors: [] });
  } catch (error) {
    console.log(error);
    const sql = error.parent || error.original || error;
    fallo(res, `Error al ${accion === "S" ? "aprobar" : "rechazar"} el pedido: ${sql.message || "error"}`);
  }
};

const putAprobarPedidoPendiente = manejadorResolver("S");
const putRechazarPedidoPendiente = manejadorResolver("N");

module.exports = {
  getPedidosPendientes,
  getPedidoPendiente,
  putAprobarPedidoPendiente,
  putRechazarPedidoPendiente,
  detallePendiente,
};
