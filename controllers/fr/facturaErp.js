// Facturas del ERP (Softland): CINCOH.FACTURA + CINCOH.FACTURA_LINEA. Solo consulta.
//
// La tabla crece miles de filas por mes, asi que el listado SIEMPRE va por rango de fechas
// (indice FACTURAIEFCHCACCAN empieza por FECHA) y paginado:
//   - fechaInicio / fechaFin: 'YYYY-MM-DD', ambas incluidas. Si no vienen, el mes actual.
//   - El rango no puede pasar de MAX_DIAS dias (un mes).
//   - Solo TIPO_DOCUMENTO = 'F' (facturas; 'D' son devoluciones).
//   - Columnas resumidas: la tabla tiene ~200 y la web no las necesita todas.
//
// GET /fr/facturaErp?fechaInicio=&fechaFin=&cliente=&ruta=&vendedor=&anulada=S|N&q=&page=&limit=
//   q busca en FACTURA, PEDIDO y NOMBRE_CLIENTE.
//   Respuesta: result (pagina), pagination y resumen { facturas, total } del rango filtrado
//   (total sin las anuladas).
// GET /fr/facturaErp/:factura -> encabezado (mas columnas) + lineas con la descripcion del articulo.

const { QueryTypes } = require("sequelize");
const { sequelize } = require("../../config/mssql");
const { getPaginacion } = require("../../utils/paginacion");

const TIPO_FACTURA = "F";
const MAX_DIAS = 31;
const DIA_MS = 24 * 60 * 60 * 1000;

const error = (res, mensaje) => res.send({ result: {}, success: false, errors: [mensaje] });
const texto = (v) => (v === undefined || v === null ? "" : String(v).trim());

// 'YYYY-MM-DD' valida -> Date UTC; si no, null.
const leerFecha = (v) => {
  const t = texto(v);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(t)) return null;
  const d = new Date(`${t}T00:00:00Z`);
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== t ? null : d;
};
const iso = (d) => d.toISOString().slice(0, 10);

// Rango pedido o el mes actual. Devuelve { desde, hastaExclusivo, fechaInicio, fechaFin } o { error }.
const rangoFechas = (query) => {
  const vieneInicio = texto(query.fechaInicio);
  const vieneFin = texto(query.fechaFin);
  let inicio;
  let fin;
  if (!vieneInicio && !vieneFin) {
    const hoy = new Date();
    inicio = new Date(Date.UTC(hoy.getFullYear(), hoy.getMonth(), 1));
    fin = new Date(Date.UTC(hoy.getFullYear(), hoy.getMonth() + 1, 0));
  } else {
    if (!vieneInicio || !vieneFin) return { error: "Debe enviar fechaInicio y fechaFin (o ninguna para el mes actual)" };
    inicio = leerFecha(vieneInicio);
    fin = leerFecha(vieneFin);
    if (!inicio || !fin) return { error: "fechaInicio y fechaFin deben tener formato YYYY-MM-DD" };
    if (fin < inicio) return { error: "fechaFin no puede ser menor que fechaInicio" };
    const dias = Math.round((fin - inicio) / DIA_MS) + 1;
    if (dias > MAX_DIAS) return { error: `El rango de fechas no puede pasar de ${MAX_DIAS} dias (pidio ${dias})` };
  }
  return {
    fechaInicio: iso(inicio),
    fechaFin: iso(fin),
    desde: iso(inicio),
    hastaExclusivo: iso(new Date(fin.getTime() + DIA_MS)), // FECHA es datetime: < dia siguiente
  };
};

const COLUMNAS_LISTA = `
  LTRIM(RTRIM(F.FACTURA)) AS FACTURA, CONVERT(varchar(19), F.FECHA, 120) AS FECHA,
  LTRIM(RTRIM(F.CLIENTE)) AS CLIENTE, F.NOMBRE_CLIENTE, LTRIM(RTRIM(F.RUTA)) AS RUTA,
  LTRIM(RTRIM(F.VENDEDOR)) AS VENDEDOR, LTRIM(RTRIM(F.COBRADOR)) AS COBRADOR, F.CONDICION_PAGO,
  LTRIM(RTRIM(F.PEDIDO)) AS PEDIDO, F.CONSECUTIVO, F.MONEDA,
  CAST(F.TOTAL_MERCADERIA AS float) AS TOTAL_MERCADERIA, CAST(F.MONTO_DESCUENTO1 AS float) AS MONTO_DESCUENTO1,
  CAST(F.TOTAL_IMPUESTO1 AS float) AS TOTAL_IMPUESTO1, CAST(F.TOTAL_FACTURA AS float) AS TOTAL_FACTURA,
  F.ANULADA, F.COBRADA, F.ESTA_DESPACHADO`;

const getFacturasErp = async (req, res) => {
  try {
    const rango = rangoFechas(req.query);
    if (rango.error) return error(res, rango.error);
    const { page, limit, offset } = getPaginacion(req.query);

    const filtros = ["F.TIPO_DOCUMENTO = :tipo", "F.FECHA >= :desde", "F.FECHA < :hastaExclusivo"];
    const replacements = { tipo: TIPO_FACTURA, desde: rango.desde, hastaExclusivo: rango.hastaExclusivo, offset, limit };
    for (const [param, columna] of [["cliente", "CLIENTE"], ["ruta", "RUTA"], ["vendedor", "VENDEDOR"]]) {
      const v = texto(req.query[param]);
      if (v) {
        filtros.push(`F.${columna} = :${param}`);
        replacements[param] = v;
      }
    }
    const anulada = texto(req.query.anulada).toUpperCase();
    if (anulada) {
      if (!["S", "N"].includes(anulada)) return error(res, "anulada debe ser S o N");
      filtros.push("F.ANULADA = :anulada");
      replacements.anulada = anulada;
    }
    const q = texto(req.query.q);
    if (q) {
      filtros.push("(F.FACTURA LIKE :q OR F.PEDIDO LIKE :q OR F.NOMBRE_CLIENTE LIKE :q)");
      replacements.q = `%${q}%`;
    }
    const where = filtros.join(" AND ");

    const [[resumen], rows] = await Promise.all([
      sequelize.query(
        `SELECT COUNT(*) AS facturas,
                CAST(ISNULL(SUM(CASE WHEN F.ANULADA = 'N' THEN F.TOTAL_FACTURA ELSE 0 END), 0) AS float) AS total
           FROM COAGRO2.CINCOH.FACTURA F WHERE ${where}`,
        { replacements, type: QueryTypes.SELECT }
      ),
      sequelize.query(
        `SELECT ${COLUMNAS_LISTA}
           FROM COAGRO2.CINCOH.FACTURA F
          WHERE ${where}
          ORDER BY F.FECHA DESC, F.FACTURA DESC
          OFFSET :offset ROWS FETCH NEXT :limit ROWS ONLY`,
        { replacements, type: QueryTypes.SELECT }
      ),
    ]);

    res.send({
      result: rows,
      success: true,
      pagination: { page, limit, total: resumen.facturas, totalPages: Math.max(Math.ceil(resumen.facturas / limit), 1) },
      resumen: { fechaInicio: rango.fechaInicio, fechaFin: rango.fechaFin, facturas: resumen.facturas, total: resumen.total },
    });
  } catch (err) {
    console.log(err);
    error(res, "Error al consultar las facturas");
  }
};

const getFacturaErp = async (req, res) => {
  try {
    const factura = texto(req.params.factura);
    if (!factura) return error(res, "Debe indicar la factura");
    const replacements = { tipo: TIPO_FACTURA, factura };

    const [encabezado] = await sequelize.query(
      `SELECT ${COLUMNAS_LISTA},
              LTRIM(RTRIM(F.ZONA)) AS ZONA, F.NIVEL_PRECIO, F.TIPO_DOC_CXC, F.SUBTIPO_DOC_CXC,
              F.CLASE_DOCUMENTO, F.DOC_FISCAL, F.USUARIO, F.USUARIO_ANULA,
              CONVERT(varchar(19), F.FECHA_HORA_ANULA, 120) AS FECHA_HORA_ANULA,
              CONVERT(varchar(10), F.FECHA_PEDIDO, 23) AS FECHA_PEDIDO,
              CONVERT(varchar(10), F.FECHA_ENTREGA, 23) AS FECHA_ENTREGA,
              CAST(F.MONTO_COBRADO AS float) AS MONTO_COBRADO, CAST(F.MONTO_FLETE AS float) AS MONTO_FLETE,
              CAST(F.TOTAL_UNIDADES AS float) AS TOTAL_UNIDADES, F.DIRECCION_FACTURA, F.OBSERVACIONES
         FROM COAGRO2.CINCOH.FACTURA F
        WHERE F.TIPO_DOCUMENTO = :tipo AND F.FACTURA = :factura`,
      { replacements, type: QueryTypes.SELECT }
    );
    if (!encabezado) return error(res, `No existe la factura ${factura}`);

    const lineas = await sequelize.query(
      `SELECT L.LINEA, LTRIM(RTRIM(L.ARTICULO)) AS ARTICULO, A.DESCRIPCION, LTRIM(RTRIM(L.BODEGA)) AS BODEGA,
              LTRIM(RTRIM(L.LOTE)) AS LOTE, L.TIPO_LINEA,
              CAST(L.CANTIDAD AS float) AS CANTIDAD, CAST(L.PRECIO_UNITARIO AS float) AS PRECIO_UNITARIO,
              CAST(L.DESC_TOT_LINEA AS float) AS DESC_TOT_LINEA, CAST(L.TOTAL_IMPUESTO1 AS float) AS TOTAL_IMPUESTO1,
              CAST(L.PRECIO_TOTAL AS float) AS PRECIO_TOTAL, CAST(L.CANTIDAD_DEVUELT AS float) AS CANTIDAD_DEVUELT,
              LTRIM(RTRIM(L.PEDIDO)) AS PEDIDO, L.PEDIDO_LINEA, L.COMENTARIO, L.ANULADA
         FROM COAGRO2.CINCOH.FACTURA_LINEA L
         LEFT JOIN COAGRO2.CINCOH.ARTICULO A ON A.ARTICULO = L.ARTICULO
        WHERE L.TIPO_DOCUMENTO = :tipo AND L.FACTURA = :factura
        ORDER BY L.LINEA`,
      { replacements, type: QueryTypes.SELECT }
    );

    res.send({ result: { ...encabezado, lineas }, success: true, errors: [] });
  } catch (err) {
    console.log(err);
    error(res, "Error al consultar la factura");
  }
};

module.exports = { getFacturasErp, getFacturaErp, rangoFechas, MAX_DIAS };
