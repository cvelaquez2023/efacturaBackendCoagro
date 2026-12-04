//
// Reportes (web) de los documentos que genera la app movil. Solo lectura.
//
//   GET /fr/reporte/documentosGenerados?desde=&hasta=&ruta=&tipo=&page=&limit=
//       Todos los documentos de la app en el rango: pedidos, cotizaciones, notas de credito,
//       recibos de cobro e inventarios del cliente.
//   GET /fr/reporte/documentosNoCargados?desde=&hasta=&ruta=&tipo=&page=&limit=
//       Los que todavia NO se cargaron al ERP (DOC_PRO <> 'S' o null): pedidos, notas de credito
//       y recibos. Las cotizaciones no se cargan hasta aprobarse y los inventarios no van al ERP,
//       por eso no salen aqui.
//   GET /fr/reporte/liquidacionAgente?fecha=&ruta=
//       Cuadre del dia por ruta/agente: ventas de contado y credito, notas de credito, cobros por
//       forma de pago y POR_LIQUIDAR, mas el detalle por documento.
//
// desde/hasta: YYYY-MM-DD, ambos inclusive, maximo 31 dias; sin ninguno = hoy. fecha: YYYY-MM-DD
// (por defecto hoy). tipo: PEDIDO | COTIZACION | NOTA_CREDITO | RECIBO | INVENTARIO.
//
// Fila de documento:
//   { TIPO_DOCUMENTO, COD_CIA, RUTA, RUTA_DESCRIPCION, AGENTE, AGENTE_NOMBRE, HANDHELD, NUMERO,
//     CONSEC_DEP, CLIENTE, CLIENTE_NOMBRE, FECHA_DOCUMENTO, MONTO, DOC_PRO, COD_CND, CONDICION, CONTADO }
//   + resumen: [{ TIPO_DOCUMENTO, CANTIDAD, MONTO }]
//
// De donde sale cada cosa:
//   - Pedido/cotizacion: alFAC_ENC_PED (TIP_DOC F/C), fecha FEC_PED, monto MON_CIV (con IVA).
//   - Nota de credito:   alFAC_ENC_DEV, fecha FEC_DEV, monto MON_SIV + MON_IMP_VT + MON_IMP_CS.
//   - Recibo de cobro:   alCXC_ENC_DEP, fecha FEC_DEP, monto = suma de las formas de pago del DET.
//                        No guarda cliente ni ruta. Cliente: el del primer documento pagado (PEN_COB o
//                        HIST_FAC, como GET /fr/deposito). Ruta: la de la handheld (RUTA_ASIGNADA_RT),
//                        prefiriendo la que coincide con la zona del documento; si la handheld no tiene
//                        ruta, la zona del documento.
//   - Inventario:        alFAC_ENC_INV, fecha FEC_INV, sin monto.
//   - Agente: RUTA_ASIGNADA_RT (RUTA -> AGENTE) + AGENTE_RT (nombre).
//   - Contado/credito: alFAC_CND_PAG por COD_CND; contado = CAN_DIA <= 1 (Contado, Contado con Recibo,
//     Pago con Tarjeta/Transferencia/Cheque); el resto es credito.
//
// La app no guarda la fecha en que sincronizo cada documento: no hay columna fechaSincronizacion.

const { QueryTypes } = require("sequelize");
const { sequelize } = require("../../config/mssql");
const { getPaginacion } = require("../../utils/paginacion");

const FORMATO_FECHA = /^\d{4}-\d{2}-\d{2}$/;
const MAX_DIAS = 31;
const DIA_MS = 24 * 60 * 60 * 1000;
const TIPOS = ["PEDIDO", "COTIZACION", "NOTA_CREDITO", "RECIBO", "INVENTARIO"];

const texto = (v) => (v === undefined || v === null ? "" : String(v).trim());
const error = (res, mensaje) => res.send({ result: {}, success: false, errors: [mensaje] });
const redondear = (n) => Math.round((Number(n) || 0) * 100) / 100;

// Fecha local de hoy como YYYY-MM-DD.
const hoy = () => {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};

const fechaValida = (t) => {
  if (!FORMATO_FECHA.test(t)) return null;
  const d = new Date(`${t}T00:00:00Z`);
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== t ? null : d;
};

// { desde, hasta } (YYYY-MM-DD) o { error }.
const leerRango = (query) => {
  let desde = texto(query.desde);
  let hasta = texto(query.hasta);
  if (!desde && !hasta) desde = hasta = hoy();
  else if (!desde) desde = hasta;
  else if (!hasta) hasta = desde;
  const d = fechaValida(desde);
  const h = fechaValida(hasta);
  if (!d || !h) return { error: "desde y hasta deben tener formato YYYY-MM-DD" };
  if (h < d) return { error: "hasta no puede ser menor que desde" };
  const dias = Math.round((h - d) / DIA_MS) + 1;
  if (dias > MAX_DIAS) return { error: `El rango de fechas no puede pasar de ${MAX_DIAS} dias (pidio ${dias})` };
  return { desde, hasta };
};

// ---------- Consulta comun ----------

// Rango por fecha de documento: >= desde y < hasta + 1 dia. Fechas como 'YYYYMMDD' (independiente
// del DATEFORMAT de la sesion).
const enRango = (col) => `${col} >= CAST(:desde AS datetime) AND ${col} < DATEADD(day, 1, CAST(:hasta AS datetime))`;

const DOC_PRO = (col) => `ISNULL(NULLIF(LTRIM(RTRIM(${col})), ''), 'N')`;

const SUB_PEDIDOS = `
  SELECT CASE WHEN P.TIP_DOC = 'C' THEN 'COTIZACION' ELSE 'PEDIDO' END AS TIPO_DOCUMENTO,
         LTRIM(RTRIM(P.COD_CIA)) AS COD_CIA, LTRIM(RTRIM(P.COD_ZON)) AS RUTA,
         LTRIM(RTRIM(P.NUM_PED)) AS NUMERO, CAST(NULL AS int) AS CONSEC_DEP,
         LTRIM(RTRIM(P.COD_CLT)) AS CLIENTE, P.FEC_PED AS FECHA,
         ISNULL(P.MON_CIV, 0) AS MONTO, ${DOC_PRO("P.DOC_PRO")} AS DOC_PRO,
         LTRIM(RTRIM(P.COD_CND)) AS COD_CND, CAST(NULL AS varchar(30)) AS HANDHELD,
         0 AS EFECTIVO, 0 AS CHEQUE, 0 AS DEPOSITO, 0 AS TRANSFERENCIA
    FROM COAGRO2.erpadmin.alFAC_ENC_PED P
   WHERE ${enRango("P.FEC_PED")}`;

const SUB_NOTAS = `
  SELECT 'NOTA_CREDITO', LTRIM(RTRIM(N.COD_CIA)), LTRIM(RTRIM(N.COD_ZON)),
         LTRIM(RTRIM(N.NUM_DEV)), CAST(NULL AS int),
         LTRIM(RTRIM(N.COD_CLT)), N.FEC_DEV,
         ISNULL(N.MON_SIV, 0) + ISNULL(N.MON_IMP_VT, 0) + ISNULL(N.MON_IMP_CS, 0), ${DOC_PRO("N.DOC_PRO")},
         NULL, NULL, 0, 0, 0, 0
    FROM COAGRO2.erpadmin.alFAC_ENC_DEV N
   WHERE ${enRango("N.FEC_DEV")}`;

// Cliente del recibo: primer documento pagado (PEN_COB, si no HIST_FAC). Ruta: la de la handheld que lo subio
// (la zona del documento en el ERP puede no ser una ruta de FR); si la handheld no tiene ruta, la del documento.
const SUB_RECIBOS = `
  SELECT 'RECIBO', LTRIM(RTRIM(E.COD_CIA)),
         LTRIM(RTRIM(COALESCE(HH.RUTA, DOC.COD_ZON))),
         LTRIM(RTRIM(E.NUM_DEP)), E.CONSEC_DEP,
         LTRIM(RTRIM(DOC.COD_CLT)), E.FEC_DEP,
         ISNULL(T.EFE, 0) + ISNULL(T.CHE, 0) + ISNULL(T.DEP, 0) + ISNULL(T.TRA, 0), ${DOC_PRO("E.DOC_PRO")},
         NULL, LTRIM(RTRIM(E.HandHeld)),
         ISNULL(T.EFE, 0), ISNULL(T.CHE, 0), ISNULL(T.DEP, 0), ISNULL(T.TRA, 0)
    FROM COAGRO2.erpadmin.alCXC_ENC_DEP E
    OUTER APPLY (SELECT SUM(ISNULL(D.MON_EFE, 0)) AS EFE, SUM(ISNULL(D.MON_CHE, 0)) AS CHE,
                        SUM(ISNULL(D.MON_DEP, 0)) AS DEP, SUM(ISNULL(D.MON_TRA, 0)) AS TRA
                   FROM COAGRO2.erpadmin.alCXC_DET_DEP D
                  WHERE D.NUM_DEP = E.NUM_DEP AND D.CTA_BCO = E.CTA_BCO) T
    OUTER APPLY (SELECT TOP 1 COALESCE(PC.COD_CLT, HF.COD_CLT) AS COD_CLT, COALESCE(PC.COD_ZON, HF.COD_ZON) AS COD_ZON
                   FROM COAGRO2.erpadmin.alCXC_DET_DEP D
                   OUTER APPLY (SELECT TOP 1 COD_CLT, COD_ZON FROM COAGRO2.erpadmin.alCXC_PEN_COB
                                 WHERE NUM_DOC = D.NUM_DOC
                                 ORDER BY CASE WHEN COD_CIA = E.COD_CIA THEN 0 ELSE 1 END, COD_ZON) PC
                   OUTER APPLY (SELECT TOP 1 COD_CLT, COD_ZON FROM COAGRO2.erpadmin.alFAC_ENC_HIST_FAC
                                 WHERE PC.COD_CLT IS NULL AND NUM_FAC = D.NUM_DOC
                                 ORDER BY CASE WHEN COD_CIA = E.COD_CIA THEN 0 ELSE 1 END, COD_ZON) HF
                  WHERE D.NUM_DEP = E.NUM_DEP AND D.CTA_BCO = E.CTA_BCO
                  ORDER BY CASE WHEN COALESCE(PC.COD_CLT, HF.COD_CLT) IS NULL THEN 1 ELSE 0 END, D.NUM_DOC) DOC
    OUTER APPLY (SELECT TOP 1 RA.RUTA FROM COAGRO2.erpadmin.RUTA_ASIGNADA_RT RA
                  WHERE RA.HANDHELD = E.HandHeld
                  ORDER BY CASE WHEN RA.RUTA = DOC.COD_ZON THEN 0 ELSE 1 END,
                           CASE WHEN RA.ACTIVA = 'S' THEN 0 ELSE 1 END, RA.RUTA) HH
   WHERE ${enRango("E.FEC_DEP")}`;

const SUB_INVENTARIOS = `
  SELECT 'INVENTARIO', LTRIM(RTRIM(I.COD_CIA)), LTRIM(RTRIM(I.COD_ZON)),
         LTRIM(RTRIM(I.NUM_INV)), NULL,
         LTRIM(RTRIM(I.COD_CLT)), I.FEC_INV,
         NULL, ${DOC_PRO("I.DOC_PRO")},
         NULL, NULL, 0, 0, 0, 0
    FROM COAGRO2.erpadmin.alFAC_ENC_INV I
   WHERE ${enRango("I.FEC_INV")}`;

/**
 * Documentos de la app en el rango, con nombres de cliente, ruta y agente.
 * @param {{ desde, hasta, ruta?, tipo?, noCargados?, incluirInventario? }} f
 */
const consultarDocumentos = async ({ desde, hasta, ruta, tipo, noCargados = false, incluirInventario = true }) => {
  const partes = [SUB_PEDIDOS, SUB_NOTAS, SUB_RECIBOS];
  if (incluirInventario) partes.push(SUB_INVENTARIOS);

  const condiciones = [];
  const replacements = { desde: desde.replace(/-/g, ""), hasta: hasta.replace(/-/g, "") };
  if (ruta) {
    condiciones.push("X.RUTA = :ruta");
    replacements.ruta = ruta;
  }
  if (tipo) {
    condiciones.push("X.TIPO_DOCUMENTO = :tipo");
    replacements.tipo = tipo;
  }
  if (noCargados) condiciones.push("X.DOC_PRO <> 'S' AND X.TIPO_DOCUMENTO IN ('PEDIDO', 'NOTA_CREDITO', 'RECIBO')");

  const filas = await sequelize.query(
    `SELECT X.TIPO_DOCUMENTO, X.COD_CIA, X.RUTA, LTRIM(RTRIM(R.DESCRIPCION)) AS RUTA_DESCRIPCION,
            LTRIM(RTRIM(A.AGENTE)) AS AGENTE, LTRIM(RTRIM(A.NOMBRE)) AS AGENTE_NOMBRE,
            COALESCE(X.HANDHELD, LTRIM(RTRIM(A.HANDHELD))) AS HANDHELD,
            X.NUMERO, X.CONSEC_DEP, X.CLIENTE, LTRIM(RTRIM(C.NOM_CLT)) AS CLIENTE_NOMBRE,
            CONVERT(varchar(19), X.FECHA, 120) AS FECHA_DOCUMENTO,
            CAST(X.MONTO AS float) AS MONTO, X.DOC_PRO, X.COD_CND,
            LTRIM(RTRIM(CP.DES_CND)) AS CONDICION,
            CASE WHEN CP.CAN_DIA <= 1 THEN 'S' ELSE 'N' END AS CONTADO,
            CAST(X.EFECTIVO AS float) AS EFECTIVO, CAST(X.CHEQUE AS float) AS CHEQUE,
            CAST(X.DEPOSITO AS float) AS DEPOSITO, CAST(X.TRANSFERENCIA AS float) AS TRANSFERENCIA
       FROM (${partes.join("\n UNION ALL \n")}) AS X
             (TIPO_DOCUMENTO, COD_CIA, RUTA, NUMERO, CONSEC_DEP, CLIENTE, FECHA, MONTO, DOC_PRO, COD_CND,
              HANDHELD, EFECTIVO, CHEQUE, DEPOSITO, TRANSFERENCIA)
       OUTER APPLY (SELECT TOP 1 NOM_CLT FROM COAGRO2.erpadmin.cliente WHERE COD_CLT = X.CLIENTE) C
       OUTER APPLY (SELECT TOP 1 DESCRIPCION FROM COAGRO2.erpadmin.RUTA_RT WHERE RUTA = X.RUTA) R
       OUTER APPLY (SELECT TOP 1 RA.AGENTE, RA.HANDHELD, AR.NOMBRE
                      FROM COAGRO2.erpadmin.RUTA_ASIGNADA_RT RA
                      LEFT JOIN COAGRO2.erpadmin.AGENTE_RT AR ON AR.AGENTE = RA.AGENTE
                     WHERE RA.RUTA = X.RUTA
                     ORDER BY CASE WHEN RA.ACTIVA = 'S' THEN 0 ELSE 1 END, RA.AGENTE) A
       OUTER APPLY (SELECT TOP 1 DES_CND, CAN_DIA FROM COAGRO2.erpadmin.alFAC_CND_PAG
                     WHERE X.COD_CND IS NOT NULL AND LTRIM(RTRIM(COD_CND)) = X.COD_CND
                     ORDER BY CASE WHEN COD_CIA = X.COD_CIA THEN 0 ELSE 1 END) CP
      ${condiciones.length ? `WHERE ${condiciones.join(" AND ")}` : ""}
      ORDER BY X.FECHA, X.RUTA, X.TIPO_DOCUMENTO, X.NUMERO`,
    { replacements, type: QueryTypes.SELECT }
  );

  return filas.map((f) => ({
    ...f,
    MONTO: f.MONTO === null ? null : redondear(f.MONTO),
    // Solo tienen sentido en pedidos/cotizaciones.
    CONDICION: f.COD_CND ? f.CONDICION : null,
    CONTADO: f.COD_CND ? f.CONTADO : null,
  }));
};

const resumenPorTipo = (filas) => {
  const mapa = new Map();
  for (const f of filas) {
    const r = mapa.get(f.TIPO_DOCUMENTO) || { TIPO_DOCUMENTO: f.TIPO_DOCUMENTO, CANTIDAD: 0, MONTO: 0 };
    r.CANTIDAD++;
    r.MONTO = f.MONTO === null && r.CANTIDAD === 1 ? null : redondear((r.MONTO || 0) + (f.MONTO || 0));
    mapa.set(f.TIPO_DOCUMENTO, r);
  }
  return TIPOS.filter((t) => mapa.has(t)).map((t) => mapa.get(t));
};

// Quita las columnas de formas de pago (solo las usa la liquidacion).
const sinFormasPago = ({ EFECTIVO, CHEQUE, DEPOSITO, TRANSFERENCIA, ...f }) =>
  f.TIPO_DOCUMENTO === "RECIBO" ? { ...f, EFECTIVO, CHEQUE, DEPOSITO, TRANSFERENCIA } : f;

const listado = ({ noCargados, incluirInventario, mensaje }) => async (req, res) => {
  try {
    const rango = leerRango(req.query);
    if (rango.error) return error(res, rango.error);
    const tipo = texto(req.query.tipo).toUpperCase();
    if (tipo && !TIPOS.includes(tipo)) return error(res, `tipo debe ser uno de: ${TIPOS.join(", ")}`);

    const filas = await consultarDocumentos({
      ...rango,
      ruta: texto(req.query.ruta),
      tipo,
      noCargados,
      incluirInventario,
    });
    const { page, limit, offset } = getPaginacion(req.query, { limitDefault: 50, limitMax: 500 });

    res.send({
      result: {
        desde: rango.desde,
        hasta: rango.hasta,
        resumen: resumenPorTipo(filas),
        documentos: filas.slice(offset, offset + limit).map(sinFormasPago),
      },
      success: true,
      errors: [],
      pagination: { page, limit, total: filas.length, totalPages: Math.max(Math.ceil(filas.length / limit), 1) },
    });
  } catch (e) {
    console.log(e);
    error(res, mensaje);
  }
};

// GET /fr/reporte/documentosGenerados
const getDocumentosGenerados = listado({
  noCargados: false,
  incluirInventario: true,
  mensaje: "Error al consultar los documentos generados en FR",
});

// GET /fr/reporte/documentosNoCargados
const getDocumentosNoCargados = listado({
  noCargados: true,
  incluirInventario: false,
  mensaje: "Error al consultar los documentos no cargados al ERP",
});

// ---------- Liquidacion de agentes ----------
//
// Por ruta (con su agente) para un dia:
//   VENTAS_CONTADO / VENTAS_CREDITO = pedidos (TIP_DOC F, sin cotizaciones) por condicion de pago.
//   NOTAS_CREDITO = total de notas de credito del dia.
//   COBROS = total de recibos; EFECTIVO / CHEQUE / DEPOSITO / TRANSFERENCIA = desglose.
//   POR_LIQUIDAR = EFECTIVO + CHEQUE: lo que el agente trae fisicamente y debe entregar
//   (depositos y transferencias ya estan en el banco).
//
// GET /fr/reporte/liquidacionAgente?fecha=YYYY-MM-DD&ruta=
const getLiquidacionAgente = async (req, res) => {
  try {
    const fecha = texto(req.query.fecha) || hoy();
    if (!fechaValida(fecha)) return error(res, "fecha debe tener formato YYYY-MM-DD");

    const filas = (
      await consultarDocumentos({ desde: fecha, hasta: fecha, ruta: texto(req.query.ruta), incluirInventario: false })
    ).filter((f) => f.TIPO_DOCUMENTO !== "COTIZACION");

    const porRuta = new Map();
    for (const f of filas) {
      const clave = f.RUTA || "";
      let r = porRuta.get(clave);
      if (!r) {
        r = {
          RUTA: f.RUTA,
          RUTA_DESCRIPCION: f.RUTA_DESCRIPCION,
          AGENTE: f.AGENTE,
          AGENTE_NOMBRE: f.AGENTE_NOMBRE,
          PEDIDOS: 0,
          VENTAS_CONTADO: 0,
          VENTAS_CREDITO: 0,
          NOTAS_CREDITO: 0,
          RECIBOS: 0,
          COBROS: 0,
          EFECTIVO: 0,
          CHEQUE: 0,
          DEPOSITO: 0,
          TRANSFERENCIA: 0,
          POR_LIQUIDAR: 0,
          detalle: [],
        };
        porRuta.set(clave, r);
      }
      const monto = f.MONTO || 0;
      if (f.TIPO_DOCUMENTO === "PEDIDO") {
        r.PEDIDOS++;
        if (f.CONTADO === "S") r.VENTAS_CONTADO += monto;
        else r.VENTAS_CREDITO += monto;
      } else if (f.TIPO_DOCUMENTO === "NOTA_CREDITO") {
        r.NOTAS_CREDITO += monto;
      } else if (f.TIPO_DOCUMENTO === "RECIBO") {
        r.RECIBOS++;
        r.COBROS += monto;
        r.EFECTIVO += f.EFECTIVO || 0;
        r.CHEQUE += f.CHEQUE || 0;
        r.DEPOSITO += f.DEPOSITO || 0;
        r.TRANSFERENCIA += f.TRANSFERENCIA || 0;
      }
      // El detalle no repite los datos de la ruta/agente (ya estan en el grupo).
      const { RUTA_DESCRIPCION, AGENTE, AGENTE_NOMBRE, ...doc } = f;
      r.detalle.push(sinFormasPago(doc));
    }

    const MONTOS = ["VENTAS_CONTADO", "VENTAS_CREDITO", "NOTAS_CREDITO", "COBROS", "EFECTIVO", "CHEQUE", "DEPOSITO", "TRANSFERENCIA"];
    const agentes = [...porRuta.values()]
      .map((r) => {
        MONTOS.forEach((m) => (r[m] = redondear(r[m])));
        r.POR_LIQUIDAR = redondear(r.EFECTIVO + r.CHEQUE);
        return r;
      })
      .sort((a, b) => String(a.RUTA).localeCompare(String(b.RUTA)));

    const totales = { PEDIDOS: 0, RECIBOS: 0, POR_LIQUIDAR: 0 };
    MONTOS.forEach((m) => (totales[m] = 0));
    for (const a of agentes) {
      totales.PEDIDOS += a.PEDIDOS;
      totales.RECIBOS += a.RECIBOS;
      [...MONTOS, "POR_LIQUIDAR"].forEach((m) => (totales[m] = redondear(totales[m] + a[m])));
    }

    res.send({ result: { fecha, totales, agentes }, success: true, errors: [] });
  } catch (e) {
    console.log(e);
    error(res, "Error al consultar la liquidacion de agentes");
  }
};

module.exports = { getDocumentosGenerados, getDocumentosNoCargados, getLiquidacionAgente };
