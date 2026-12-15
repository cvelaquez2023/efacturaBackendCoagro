//
// Ruteo Supervisor - ventas y rentabilidad por vendedor (Fase 2, solo consulta).
//
// Fuente: lo FACTURADO en el ERP (CINCOH.FACTURA + FACTURA_LINEA, ANULADA = 'N'), por FACTURA.VENDEDOR:
// todas las ventas del vendedor (ruteo y oficina), igual que las metas. F suma, D (devolucion) resta.
//   - FACTURA_LINEA.PRECIO_TOTAL ya viene NETO del descuento de linea (DESC_TOT_LINEA):
//       ventaBruta   = PRECIO_TOTAL + DESC_TOT_LINEA                      (facturas)
//       descuentos   = DESC_TOT_LINEA + DESC_TOT_GENERAL                   (facturas)
//       devoluciones = PRECIO_TOTAL - DESC_TOT_GENERAL                     (devoluciones)
//       ventaNeta    = ventaBruta - descuentos - devoluciones   (sin IVA; = VALOR de ventasDiarias de metas)
//       costo        = COSTO_TOTAL facturas - COSTO_TOTAL devoluciones
//       ganancia     = ventaNeta - costo;   margen % = ganancia / ventaNeta * 100 (null si ventaNeta <= 0)
//   - costoBonificados (YA INCLUIDO en costo): el ERP no distingue la linea regalada, asi que sale de los
//     pedidos de ruteo (alFAC_DET_PED.ART_BON B/1/S, por FACTURA.PEDIDO) x costo unitario del articulo en
//     esa factura. Solo cubre pedidos de ruteo.
// Vigencia: cada vendedor cuenta solo las facturas de los dias que estuvo en el equipo del supervisor
// dentro del periodo (FR_EQUIPO_VENDEDOR.FECHA_DESDE/HASTA).
//
// GET /fr/supervisor/ventas?periodo=hoy|semana|mes|anio|rango&desde=&hasta=&equipoId=&orden=venta|ganancia|margen
//   periodo default mes (1ro del mes a hoy); semana = lunes a hoy; rango exige desde/hasta (max 366 dias).
// GET /fr/supervisor/ventas/:vendedor?(mismo periodo)&orden=venta|ganancia|margen|descuento&limit=50
//   cascada, porArticulo, porCliente, bonificados y comparacion contra su equipo.

const { QueryTypes } = require("sequelize");
const { sequelize } = require("../../config/mssql");
const { alcanceSupervisor } = require("../../utils/equipoSupervisor");

const txt = (v) => (v === undefined || v === null ? "" : String(v).trim());
const FECHA = /^\d{4}-\d{2}-\d{2}$/;
const PERIODOS = ["hoy", "semana", "mes", "anio", "rango"];
const ORDEN_LISTA = { venta: "ventaNeta", ganancia: "ganancia", margen: "margen" };
const ORDEN_DETALLE = { ...ORDEN_LISTA, descuento: "descuentos" };
const MAX_DIAS_RANGO = 366;
const BONIFICADA = "('B', '1', 'S')";

const fallo = (res, mensaje) => res.send({ result: {}, success: false, errors: [mensaje] });
const usuarioId = (req) => req.mobile.usuario.usuario_id;
const dinero = (n) => Math.round((Number(n) || 0) * 100) / 100;
const fechaValida = (f) => {
  if (!FECHA.test(f)) return false;
  const d = new Date(`${f}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === f;
};
const sinGuiones = (f) => f.replace(/-/g, "");

// { periodo, desde, hasta } segun el servidor SQL, o { error }.
const resolverPeriodo = async (query) => {
  const periodo = txt(query.periodo || "mes").toLowerCase();
  if (!PERIODOS.includes(periodo)) return { error: `periodo debe ser uno de: ${PERIODOS.join(", ")}` };

  const [f] = await sequelize.query(
    `SELECT CONVERT(varchar(10), H.D, 23) AS HOY,
            CONVERT(varchar(10), DATEADD(day, 0 - ((DATEPART(weekday, H.D) + @@DATEFIRST - 2) % 7), H.D), 23) AS LUNES,
            CONVERT(varchar(10), DATEFROMPARTS(YEAR(H.D), MONTH(H.D), 1), 23) AS MES,
            CONVERT(varchar(10), DATEFROMPARTS(YEAR(H.D), 1, 1), 23) AS ANIO
       FROM (SELECT CAST(GETDATE() AS date) AS D) H`,
    { type: QueryTypes.SELECT }
  );
  if (periodo !== "rango") {
    const desde = { hoy: f.HOY, semana: f.LUNES, mes: f.MES, anio: f.ANIO }[periodo];
    return { periodo, desde, hasta: f.HOY };
  }
  const desde = txt(query.desde);
  const hasta = txt(query.hasta);
  if (!fechaValida(desde) || !fechaValida(hasta)) {
    return { error: "Con periodo=rango, desde y hasta son obligatorios (YYYY-MM-DD)" };
  }
  if (hasta < desde) return { error: "La fecha hasta no puede ser menor que la fecha desde" };
  const dias = (Date.parse(`${hasta}T00:00:00Z`) - Date.parse(`${desde}T00:00:00Z`)) / 86400000 + 1;
  if (dias > MAX_DIAS_RANGO) return { error: `El rango no puede pasar de ${MAX_DIAS_RANGO} dias` };
  return { periodo, desde, hasta };
};

// Intervalos [desde, hasta] de cada vendedor dentro del periodo (vigencia en el equipo).
const intervalosDe = (vendedores, desde, hasta) =>
  vendedores
    .map((v) => ({
      VENDEDOR: v.VENDEDOR,
      EQUIPO_ID: v.EQUIPO_ID,
      DESDE: v.FECHA_DESDE > desde ? v.FECHA_DESDE : desde,
      HASTA: v.FECHA_HASTA && v.FECHA_HASTA < hasta ? v.FECHA_HASTA : hasta,
    }))
    .filter((i) => i.DESDE <= i.HASTA);

// CTE "P" con los intervalos + las facturas del ERP de esos vendedores en sus dias.
const sqlIntervalos = (intervalos) => {
  const replacements = {};
  const filas = intervalos.map((i, n) => {
    replacements[`v${n}`] = i.VENDEDOR;
    replacements[`d${n}`] = sinGuiones(i.DESDE);
    replacements[`h${n}`] = sinGuiones(i.HASTA);
    return `(:v${n}, CAST(:d${n} AS date), CAST(:h${n} AS date))`;
  });
  return {
    cte: `P AS (SELECT * FROM (VALUES ${filas.join(", ")}) AS X(VENDEDOR, DESDE, HASTA)),
          FV AS (SELECT P.VENDEDOR, F.FACTURA, F.TIPO_DOCUMENTO, F.CLIENTE, LTRIM(RTRIM(F.PEDIDO)) AS PEDIDO
                   FROM COAGRO2.CINCOH.FACTURA F
                   JOIN P ON F.VENDEDOR = P.VENDEDOR
                         AND F.FECHA >= P.DESDE AND F.FECHA < DATEADD(day, 1, P.HASTA)
                  WHERE F.ANULADA = 'N' AND F.TIPO_DOCUMENTO IN ('F', 'D'))`,
    replacements,
  };
};

// Columnas agregadas (alias FV = factura, L = linea).
const SUMAS = `
  SUM(CASE WHEN FV.TIPO_DOCUMENTO = 'F' THEN L.PRECIO_TOTAL + ISNULL(L.DESC_TOT_LINEA, 0) ELSE 0 END) AS VENTA_BRUTA,
  SUM(CASE WHEN FV.TIPO_DOCUMENTO = 'F' THEN ISNULL(L.DESC_TOT_LINEA, 0) + ISNULL(L.DESC_TOT_GENERAL, 0) ELSE 0 END) AS DESCUENTOS,
  SUM(CASE WHEN FV.TIPO_DOCUMENTO = 'D' THEN L.PRECIO_TOTAL - ISNULL(L.DESC_TOT_GENERAL, 0) ELSE 0 END) AS DEVOLUCIONES,
  SUM(CASE WHEN FV.TIPO_DOCUMENTO = 'D' THEN -1 ELSE 1 END * ISNULL(L.COSTO_TOTAL, 0)) AS COSTO,
  SUM(CASE WHEN FV.TIPO_DOCUMENTO = 'D' THEN -1 ELSE 1 END * L.CANTIDAD) AS UNIDADES`;

const metricas = (r = {}) => {
  const ventaBruta = dinero(r.VENTA_BRUTA);
  const descuentos = dinero(r.DESCUENTOS);
  const devoluciones = dinero(r.DEVOLUCIONES);
  const ventaNeta = dinero(ventaBruta - descuentos - devoluciones);
  const costo = dinero(r.COSTO);
  const ganancia = dinero(ventaNeta - costo);
  return {
    ventaBruta,
    descuentos,
    devoluciones,
    ventaNeta,
    costo,
    ganancia,
    margen: ventaNeta > 0 ? Math.round((ganancia / ventaNeta) * 1000) / 10 : null,
    porcDescuento: ventaBruta > 0 ? Math.round((descuentos / ventaBruta) * 1000) / 10 : null,
  };
};

// Totales por vendedor: { VENDEDOR -> fila SQL } (+ costo de bonificados por vendedor).
const agregadosPorVendedor = async (intervalos) => {
  if (!intervalos.length) return { filas: new Map(), bonif: new Map() };
  const { cte, replacements } = sqlIntervalos(intervalos);
  const [filas, bonif] = await Promise.all([
    sequelize.query(
      `WITH ${cte}
       SELECT FV.VENDEDOR, ${SUMAS},
              COUNT(DISTINCT CASE WHEN FV.TIPO_DOCUMENTO = 'F' THEN FV.FACTURA END) AS FACTURAS,
              COUNT(DISTINCT CASE WHEN FV.TIPO_DOCUMENTO = 'D' THEN FV.FACTURA END) AS DOCS_DEVOLUCION,
              COUNT(DISTINCT CASE WHEN FV.TIPO_DOCUMENTO = 'F' THEN FV.CLIENTE END) AS CLIENTES
         FROM FV
         JOIN COAGRO2.CINCOH.FACTURA_LINEA L ON L.FACTURA = FV.FACTURA AND L.TIPO_DOCUMENTO = FV.TIPO_DOCUMENTO
        GROUP BY FV.VENDEDOR`,
      { replacements, type: QueryTypes.SELECT }
    ),
    sequelize.query(
      `WITH ${cte}
       SELECT FV.VENDEDOR, SUM(D.CNT_MAX * C.COSTO_UNIT) AS COSTO_BONIF
         FROM FV
         JOIN COAGRO2.erpadmin.alFAC_DET_PED D ON D.NUM_PED = FV.PEDIDO AND D.ART_BON IN ${BONIFICADA}
         CROSS APPLY (SELECT SUM(L.COSTO_TOTAL) / NULLIF(SUM(L.CANTIDAD), 0) AS COSTO_UNIT
                        FROM COAGRO2.CINCOH.FACTURA_LINEA L
                       WHERE L.FACTURA = FV.FACTURA AND L.TIPO_DOCUMENTO = 'F' AND L.ARTICULO = D.COD_ART) C
        WHERE FV.TIPO_DOCUMENTO = 'F'
        GROUP BY FV.VENDEDOR`,
      { replacements, type: QueryTypes.SELECT }
    ),
  ]);
  return {
    filas: new Map(filas.map((f) => [txt(f.VENDEDOR).toUpperCase(), f])),
    bonif: new Map(bonif.map((b) => [txt(b.VENDEDOR).toUpperCase(), dinero(b.COSTO_BONIF)])),
  };
};

const sumar = (lista) => {
  const t = { VENTA_BRUTA: 0, DESCUENTOS: 0, DEVOLUCIONES: 0, COSTO: 0 };
  for (const r of lista) for (const k of Object.keys(t)) t[k] += Number(r[k]) || 0;
  return t;
};

// GET /fr/supervisor/ventas
const getVentas = async (req, res) => {
  try {
    const p = await resolverPeriodo(req.query);
    if (p.error) return fallo(res, p.error);
    const orden = txt(req.query.orden || "venta").toLowerCase();
    if (!ORDEN_LISTA[orden]) return fallo(res, `orden debe ser uno de: ${Object.keys(ORDEN_LISTA).join(", ")}`);
    const equipoId = txt(req.query.equipoId);
    if (equipoId && !/^\d+$/.test(equipoId)) return fallo(res, "equipoId debe ser un numero");

    const alcance = await alcanceSupervisor(usuarioId(req), { desde: p.desde, hasta: p.hasta });
    if (equipoId && !alcance.equipos.some((e) => String(e.ID) === equipoId)) {
      return fallo(res, `El equipo ${equipoId} no es de su supervision`);
    }
    let vendedores = alcance.vendedores;
    if (equipoId) vendedores = vendedores.filter((v) => String(v.EQUIPO_ID) === equipoId);

    const intervalos = intervalosDe(vendedores, p.desde, p.hasta);
    const { filas, bonif } = await agregadosPorVendedor(intervalos);
    const equipoNombre = new Map(alcance.equipos.map((e) => [e.ID, e.NOMBRE]));

    // Una fila por vendedor (si estuvo en dos equipos del mismo supervisor, se queda el ultimo).
    const porVendedor = new Map();
    for (const v of vendedores) porVendedor.set(v.VENDEDOR.toUpperCase(), v);
    const lista = [...porVendedor.values()].map((v) => {
      const f = filas.get(v.VENDEDOR.toUpperCase()) || {};
      return {
        VENDEDOR: v.VENDEDOR,
        NOMBRE: v.NOMBRE,
        EQUIPO_ID: v.EQUIPO_ID,
        EQUIPO: equipoNombre.get(v.EQUIPO_ID) || null,
        dias: intervalos
          .filter((i) => i.VENDEDOR === v.VENDEDOR)
          .map(({ DESDE, HASTA }) => ({ desde: DESDE, hasta: HASTA })),
        ...metricas(f),
        costoBonificados: bonif.get(v.VENDEDOR.toUpperCase()) || 0,
        facturas: f.FACTURAS || 0,
        devolucionesDocs: f.DOCS_DEVOLUCION || 0,
        clientes: f.CLIENTES || 0,
      };
    });

    const totales = {
      ...metricas(sumar([...filas.values()])),
      costoBonificados: dinero([...bonif.values()].reduce((s, n) => s + n, 0)),
      facturas: lista.reduce((s, v) => s + v.facturas, 0),
      vendedores: lista.length,
    };
    const promedioEquipo = {
      margen: totales.margen,
      porcDescuento: totales.porcDescuento,
      ventaNetaPorVendedor: lista.length ? dinero(totales.ventaNeta / lista.length) : 0,
    };
    for (const v of lista) {
      v.difMargenVsEquipo =
        v.margen === null || totales.margen === null ? null : Math.round((v.margen - totales.margen) * 10) / 10;
    }
    const campo = ORDEN_LISTA[orden];
    lista.sort((a, b) => (b[campo] ?? -Infinity) - (a[campo] ?? -Infinity));

    res.send({
      result: {
        periodo: p.periodo,
        desde: p.desde,
        hasta: p.hasta,
        fuente: "Facturado en el ERP (sin IVA). No incluye pedidos aun no facturados.",
        equipos: equipoId ? alcance.equipos.filter((e) => String(e.ID) === equipoId) : alcance.equipos,
        totales,
        promedioEquipo,
        vendedores: lista,
      },
      success: true,
      errors: [],
    });
  } catch (error) {
    console.log(error);
    fallo(res, "Error al consultar las ventas del equipo");
  }
};

// GET /fr/supervisor/ventas/:vendedor
const getVentasVendedor = async (req, res) => {
  try {
    const p = await resolverPeriodo(req.query);
    if (p.error) return fallo(res, p.error);
    const orden = txt(req.query.orden || "venta").toLowerCase();
    if (!ORDEN_DETALLE[orden]) return fallo(res, `orden debe ser uno de: ${Object.keys(ORDEN_DETALLE).join(", ")}`);
    let limit = parseInt(req.query.limit, 10);
    if (!Number.isInteger(limit) || limit < 1) limit = 50;
    if (limit > 200) limit = 200;

    const codigo = txt(req.params.vendedor).toUpperCase();
    const alcance = await alcanceSupervisor(usuarioId(req), { desde: p.desde, hasta: p.hasta });
    const suyos = alcance.vendedores.filter((v) => v.VENDEDOR.toUpperCase() === codigo);
    const intervalos = intervalosDe(suyos, p.desde, p.hasta);
    if (!intervalos.length) return fallo(res, `El vendedor ${codigo} no es de su equipo en ese periodo`);

    // Su(s) equipo(s) en el periodo, para comparar.
    const equipoIds = new Set(suyos.map((v) => v.EQUIPO_ID));
    const companeros = alcance.vendedores.filter((v) => equipoIds.has(v.EQUIPO_ID));
    const intervalosEquipo = intervalosDe(companeros, p.desde, p.hasta);

    const { cte, replacements } = sqlIntervalos(intervalos);
    const [propio, equipo, porArticulo, porCliente, bonificados] = await Promise.all([
      agregadosPorVendedor(intervalos),
      agregadosPorVendedor(intervalosEquipo),
      sequelize.query(
        `WITH ${cte}
         SELECT LTRIM(RTRIM(L.ARTICULO)) AS ARTICULO, MAX(A.DESCRIPCION) AS DESCRIPCION, ${SUMAS}
           FROM FV
           JOIN COAGRO2.CINCOH.FACTURA_LINEA L ON L.FACTURA = FV.FACTURA AND L.TIPO_DOCUMENTO = FV.TIPO_DOCUMENTO
           LEFT JOIN COAGRO2.CINCOH.ARTICULO A ON A.ARTICULO = L.ARTICULO
          GROUP BY LTRIM(RTRIM(L.ARTICULO))`,
        { replacements, type: QueryTypes.SELECT }
      ),
      sequelize.query(
        `WITH ${cte}
         SELECT LTRIM(RTRIM(FV.CLIENTE)) AS CLIENTE, MAX(C.NOMBRE) AS NOMBRE, ${SUMAS},
                COUNT(DISTINCT CASE WHEN FV.TIPO_DOCUMENTO = 'F' THEN FV.FACTURA END) AS FACTURAS
           FROM FV
           JOIN COAGRO2.CINCOH.FACTURA_LINEA L ON L.FACTURA = FV.FACTURA AND L.TIPO_DOCUMENTO = FV.TIPO_DOCUMENTO
           LEFT JOIN COAGRO2.CINCOH.CLIENTE C ON C.CLIENTE = FV.CLIENTE
          GROUP BY LTRIM(RTRIM(FV.CLIENTE))`,
        { replacements, type: QueryTypes.SELECT }
      ),
      sequelize.query(
        `WITH ${cte}
         SELECT LTRIM(RTRIM(D.COD_ART)) AS ARTICULO, MAX(A.DESCRIPCION) AS DESCRIPCION,
                SUM(D.CNT_MAX) AS UNIDADES, SUM(D.CNT_MAX * C.COSTO_UNIT) AS COSTO,
                COUNT(DISTINCT FV.FACTURA) AS FACTURAS
           FROM FV
           JOIN COAGRO2.erpadmin.alFAC_DET_PED D ON D.NUM_PED = FV.PEDIDO AND D.ART_BON IN ${BONIFICADA}
           CROSS APPLY (SELECT SUM(L.COSTO_TOTAL) / NULLIF(SUM(L.CANTIDAD), 0) AS COSTO_UNIT
                          FROM COAGRO2.CINCOH.FACTURA_LINEA L
                         WHERE L.FACTURA = FV.FACTURA AND L.TIPO_DOCUMENTO = 'F' AND L.ARTICULO = D.COD_ART) C
           LEFT JOIN COAGRO2.CINCOH.ARTICULO A ON A.ARTICULO = D.COD_ART
          WHERE FV.TIPO_DOCUMENTO = 'F'
          GROUP BY LTRIM(RTRIM(D.COD_ART))
          ORDER BY SUM(D.CNT_MAX * C.COSTO_UNIT) DESC`,
        { replacements, type: QueryTypes.SELECT }
      ),
    ]);

    const fila = propio.filas.get(codigo) || {};
    const m = metricas(fila);
    const costoBonificados = propio.bonif.get(codigo) || 0;
    const mEquipo = metricas(sumar([...equipo.filas.values()]));
    const vendedoresEquipo = new Set(companeros.map((v) => v.VENDEDOR.toUpperCase())).size;

    const campo = ORDEN_DETALLE[orden];
    const ordenar = (lista) =>
      lista
        .map(({ VENTA_BRUTA, DESCUENTOS, DEVOLUCIONES, COSTO, UNIDADES, ...resto }) => ({
          ...resto,
          unidades: Math.round((Number(UNIDADES) || 0) * 10000) / 10000,
          ...metricas({ VENTA_BRUTA, DESCUENTOS, DEVOLUCIONES, COSTO }),
        }))
        .sort((a, b) => (b[campo] ?? -Infinity) - (a[campo] ?? -Infinity));
    const articulos = ordenar(porArticulo);
    const clientes = ordenar(porCliente);

    res.send({
      result: {
        periodo: p.periodo,
        desde: p.desde,
        hasta: p.hasta,
        fuente: "Facturado en el ERP (sin IVA). No incluye pedidos aun no facturados.",
        vendedor: {
          VENDEDOR: suyos[0].VENDEDOR,
          NOMBRE: suyos[0].NOMBRE,
          EQUIPO_ID: suyos[suyos.length - 1].EQUIPO_ID,
          dias: intervalos.map(({ DESDE, HASTA }) => ({ desde: DESDE, hasta: HASTA })),
          facturas: fila.FACTURAS || 0,
          devolucionesDocs: fila.DOCS_DEVOLUCION || 0,
          clientes: fila.CLIENTES || 0,
        },
        totales: { ...m, costoBonificados },
        // De la venta a la ganancia. costoBonificados es parte de costo (se muestra aparte).
        cascada: [
          { concepto: "VENTA_BRUTA", monto: m.ventaBruta },
          { concepto: "DESCUENTOS", monto: -m.descuentos },
          { concepto: "DEVOLUCIONES", monto: -m.devoluciones },
          { concepto: "VENTA_NETA", monto: m.ventaNeta, subtotal: true },
          { concepto: "COSTO_VENDIDO", monto: -dinero(m.costo - costoBonificados) },
          { concepto: "COSTO_BONIFICADOS", monto: -costoBonificados },
          { concepto: "GANANCIA", monto: m.ganancia, subtotal: true },
        ],
        vsEquipo: {
          vendedores: vendedoresEquipo,
          margenVendedor: m.margen,
          margenEquipo: mEquipo.margen,
          difMargen: m.margen === null || mEquipo.margen === null ? null : Math.round((m.margen - mEquipo.margen) * 10) / 10,
          porcDescuentoVendedor: m.porcDescuento,
          porcDescuentoEquipo: mEquipo.porcDescuento,
          ventaNetaVendedor: m.ventaNeta,
          ventaNetaPromedioEquipo: vendedoresEquipo ? dinero(mEquipo.ventaNeta / vendedoresEquipo) : 0,
        },
        porArticulo: { total: articulos.length, filas: articulos.slice(0, limit) },
        porCliente: { total: clientes.length, filas: clientes.slice(0, limit) },
        bonificados: bonificados.map((b) => ({
          ARTICULO: b.ARTICULO,
          DESCRIPCION: b.DESCRIPCION,
          unidades: Number(b.UNIDADES) || 0,
          costo: dinero(b.COSTO),
          facturas: b.FACTURAS,
        })),
      },
      success: true,
      errors: [],
    });
  } catch (error) {
    console.log(error);
    fallo(res, "Error al consultar las ventas del vendedor");
  }
};

module.exports = { getVentas, getVentasVendedor, resolverPeriodo, intervalosDe, agregadosPorVendedor, metricas };
