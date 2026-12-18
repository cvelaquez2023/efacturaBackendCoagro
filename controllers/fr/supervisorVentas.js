//
// Ruteo Supervisor - ventas por vendedor (Fase 2, solo consulta).
// El supervisor NO ve los montos facturados reales ni utilidades (costo, ganancia, margen; decision del
// 2026-12-16): las ventas se le muestran en UNIDADES y, desde el 2026-12-18, tambien su monto a PRECIO DE
// LISTA (unidades x lista, ver "MONTOS A PRECIO DE LISTA" abajo). metricas() sigue calculando los montos
// reales para uso interno (alertas), pero getVentas/getVentasVendedor responden solo con volumen() y
// montos(). Tampoco el % de descuento: el descuento de cada pedido ya lo ve en Pedidos del dia.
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
//   Unidades: SUM(FACTURA_LINEA.CANTIDAD); facturadas (F) - devueltas (D) = unidades netas.
//
// GET /fr/supervisor/ventas?periodo=hoy|semana|mes|anio|rango&desde=&hasta=&equipoId=&orden=unidades|facturas
//   periodo default mes (1ro del mes a hoy); semana = lunes a hoy; rango exige desde/hasta (max 366 dias).
// GET /fr/supervisor/ventas/:vendedor?(mismo periodo)&orden=unidades&limit=50
//   cascada en unidades (facturadas -> devueltas -> netas), porArticulo, porCliente, bonificados y
//   comparacion contra su equipo.
// orden=venta se acepta como sinonimo de unidades (versiones anteriores de la app).
//
// MONTOS A PRECIO DE LISTA (decision del 2026-12-18): junto a las unidades se muestra su valor en dinero
// = unidades x precio de LISTA vigente hoy (erpadmin.ARTICULO_PRECIO, nivel de precio de cada factura,
// FACTURA.NIVEL_PRECIO; seleccion de utils/precioListaFr.js, la misma de la app). No es lo facturado
// (no descuenta descuentos ni usa el precio historico) ni revela costo, ganancia o margen. Campos:
//   montoFacturado, montoDevuelto, monto (= facturado - devuelto); sinPrecio = articulos sin precio de
//   lista (cuentan 0).

const { QueryTypes } = require("sequelize");
const { sequelize } = require("../../config/mssql");
const { alcanceSupervisor } = require("../../utils/equipoSupervisor");
const { cargarPreciosLista, precioListaDe } = require("../../utils/precioListaFr");

const txt = (v) => (v === undefined || v === null ? "" : String(v).trim());
const FECHA = /^\d{4}-\d{2}-\d{2}$/;
const PERIODOS = ["hoy", "semana", "mes", "anio", "rango"];
const ORDEN_LISTA = { unidades: "unidades", venta: "unidades", monto: "monto", facturas: "facturas" };
const ORDEN_DETALLE = { unidades: "unidades", venta: "unidades", monto: "monto" };
const MAX_DIAS_RANGO = 366;
const FUENTE =
  "Unidades facturadas en el ERP, menos devoluciones; montos a precio de lista vigente. No incluye pedidos aun no facturados.";
const BONIFICADA = "('B', '1', 'S')";

const fallo = (res, mensaje) => res.send({ result: {}, success: false, errors: [mensaje] });
const usuarioId = (req) => req.mobile.usuario.usuario_id;
const dinero = (n) => Math.round((Number(n) || 0) * 100) / 100;
const cantidad = (n) => Math.round((Number(n) || 0) * 10000) / 10000;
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
    return { periodo, desde, hasta: f.HOY, hoy: f.HOY };
  }
  const desde = txt(query.desde);
  const hasta = txt(query.hasta);
  if (!fechaValida(desde) || !fechaValida(hasta)) {
    return { error: "Con periodo=rango, desde y hasta son obligatorios (YYYY-MM-DD)" };
  }
  if (hasta < desde) return { error: "La fecha hasta no puede ser menor que la fecha desde" };
  const dias = (Date.parse(`${hasta}T00:00:00Z`) - Date.parse(`${desde}T00:00:00Z`)) / 86400000 + 1;
  if (dias > MAX_DIAS_RANGO) return { error: `El rango no puede pasar de ${MAX_DIAS_RANGO} dias` };
  return { periodo, desde, hasta, hoy: f.HOY };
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
  SUM(CASE WHEN FV.TIPO_DOCUMENTO = 'D' THEN -1 ELSE 1 END * L.CANTIDAD) AS UNIDADES,
  SUM(CASE WHEN FV.TIPO_DOCUMENTO = 'F' THEN L.CANTIDAD ELSE 0 END) AS UNIDADES_FACTURADAS,
  SUM(CASE WHEN FV.TIPO_DOCUMENTO = 'D' THEN L.CANTIDAD ELSE 0 END) AS UNIDADES_DEVUELTAS`;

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

// Lo que SI ve el supervisor: unidades (ni montos ni % de descuento).
const volumen = (r = {}) => {
  const unidadesFacturadas = cantidad(r.UNIDADES_FACTURADAS);
  const unidadesDevueltas = cantidad(r.UNIDADES_DEVUELTAS);
  return {
    unidades: cantidad(unidadesFacturadas - unidadesDevueltas),
    unidadesFacturadas,
    unidadesDevueltas,
  };
};

// Unidades por vendedor, cliente, articulo y nivel de precio de la factura, valorizadas a precio de
// lista vigente en `fecha`: [{ VENDEDOR, CLIENTE, ARTICULO, montoFacturado, montoDevuelto, sinPrecio }].
const lineasValorizadas = async (intervalos, fecha) => {
  if (!intervalos.length) return [];
  const { cte, replacements } = sqlIntervalos(intervalos);
  const filas = await sequelize.query(
    `WITH ${cte}
     SELECT UPPER(LTRIM(RTRIM(FV.VENDEDOR))) AS VENDEDOR, LTRIM(RTRIM(FV.CLIENTE)) AS CLIENTE,
            LTRIM(RTRIM(L.ARTICULO)) AS ARTICULO, LTRIM(RTRIM(F.NIVEL_PRECIO)) AS NIVEL_PRECIO,
            SUM(CASE WHEN FV.TIPO_DOCUMENTO = 'F' THEN L.CANTIDAD ELSE 0 END) AS FACTURADAS,
            SUM(CASE WHEN FV.TIPO_DOCUMENTO = 'D' THEN L.CANTIDAD ELSE 0 END) AS DEVUELTAS
       FROM FV
       JOIN COAGRO2.CINCOH.FACTURA F ON F.FACTURA = FV.FACTURA AND F.TIPO_DOCUMENTO = FV.TIPO_DOCUMENTO
       JOIN COAGRO2.CINCOH.FACTURA_LINEA L ON L.FACTURA = FV.FACTURA AND L.TIPO_DOCUMENTO = FV.TIPO_DOCUMENTO
      GROUP BY UPPER(LTRIM(RTRIM(FV.VENDEDOR))), LTRIM(RTRIM(FV.CLIENTE)), LTRIM(RTRIM(L.ARTICULO)),
               LTRIM(RTRIM(F.NIVEL_PRECIO))`,
    { replacements, type: QueryTypes.SELECT }
  );
  const precios = await cargarPreciosLista(
    filas.map((f) => f.ARTICULO),
    filas.map((f) => f.NIVEL_PRECIO)
  );
  return filas.map((f) => {
    const precio = precioListaDe(precios, { articulo: f.ARTICULO, nivel: f.NIVEL_PRECIO, fecha });
    return {
      VENDEDOR: f.VENDEDOR,
      CLIENTE: f.CLIENTE,
      ARTICULO: f.ARTICULO,
      montoFacturado: (Number(f.FACTURADAS) || 0) * (precio || 0),
      montoDevuelto: (Number(f.DEVUELTAS) || 0) * (precio || 0),
      sinPrecio: precio == null ? f.ARTICULO : null,
    };
  });
};

// Suma las lineas valorizadas por clave: Map clave -> { montoFacturado, montoDevuelto, sinPrecio:Set }.
const montosPor = (lineas, clave) => {
  const mapa = new Map();
  for (const l of lineas) {
    const k = clave(l);
    if (!mapa.has(k)) mapa.set(k, { montoFacturado: 0, montoDevuelto: 0, sinPrecio: new Set() });
    const a = mapa.get(k);
    a.montoFacturado += l.montoFacturado;
    a.montoDevuelto += l.montoDevuelto;
    if (l.sinPrecio) a.sinPrecio.add(l.sinPrecio);
  }
  return mapa;
};

// Lo que viaja a la app: montos a precio de lista (sin acumulado: ceros).
const montos = (a) => {
  const montoFacturado = dinero(a?.montoFacturado);
  const montoDevuelto = dinero(a?.montoDevuelto);
  return { montoFacturado, montoDevuelto, monto: dinero(montoFacturado - montoDevuelto) };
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
  const t = { VENTA_BRUTA: 0, DESCUENTOS: 0, DEVOLUCIONES: 0, COSTO: 0, UNIDADES_FACTURADAS: 0, UNIDADES_DEVUELTAS: 0 };
  for (const r of lista) for (const k of Object.keys(t)) t[k] += Number(r[k]) || 0;
  return t;
};

// GET /fr/supervisor/ventas
const getVentas = async (req, res) => {
  try {
    const p = await resolverPeriodo(req.query);
    if (p.error) return fallo(res, p.error);
    const orden = txt(req.query.orden || "unidades").toLowerCase();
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
    const [{ filas }, lineas] = await Promise.all([
      agregadosPorVendedor(intervalos),
      lineasValorizadas(intervalos, p.hoy),
    ]);
    const montoVendedor = montosPor(lineas, (l) => l.VENDEDOR);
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
        ...volumen(f),
        ...montos(montoVendedor.get(v.VENDEDOR.toUpperCase())),
        facturas: f.FACTURAS || 0,
        devolucionesDocs: f.DOCS_DEVOLUCION || 0,
        clientes: f.CLIENTES || 0,
      };
    });

    const totales = {
      ...volumen(sumar([...filas.values()])),
      ...montos(montosPor(lineas, () => "T").get("T")),
      facturas: lista.reduce((s, v) => s + v.facturas, 0),
      vendedores: lista.length,
      sinPrecio: new Set(lineas.filter((l) => l.sinPrecio).map((l) => l.sinPrecio)).size,
    };
    const promedioEquipo = {
      unidadesPorVendedor: lista.length ? cantidad(totales.unidades / lista.length) : 0,
      montoPorVendedor: lista.length ? dinero(totales.monto / lista.length) : 0,
    };
    const campo = ORDEN_LISTA[orden];
    lista.sort((a, b) => (b[campo] ?? -Infinity) - (a[campo] ?? -Infinity));

    res.send({
      result: {
        periodo: p.periodo,
        desde: p.desde,
        hasta: p.hasta,
        fuente: FUENTE,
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
    const orden = txt(req.query.orden || "unidades").toLowerCase();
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
    const [propio, equipo, lineas, lineasEquipo, porArticulo, porCliente, bonificados] = await Promise.all([
      agregadosPorVendedor(intervalos),
      agregadosPorVendedor(intervalosEquipo),
      lineasValorizadas(intervalos, p.hoy),
      lineasValorizadas(intervalosEquipo, p.hoy),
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
                SUM(D.CNT_MAX) AS UNIDADES, COUNT(DISTINCT FV.FACTURA) AS FACTURAS
           FROM FV
           JOIN COAGRO2.erpadmin.alFAC_DET_PED D ON D.NUM_PED = FV.PEDIDO AND D.ART_BON IN ${BONIFICADA}
           LEFT JOIN COAGRO2.CINCOH.ARTICULO A ON A.ARTICULO = D.COD_ART
          WHERE FV.TIPO_DOCUMENTO = 'F'
          GROUP BY LTRIM(RTRIM(D.COD_ART))
          ORDER BY SUM(D.CNT_MAX) DESC`,
        { replacements, type: QueryTypes.SELECT }
      ),
    ]);

    const fila = propio.filas.get(codigo) || {};
    const m = { ...volumen(fila), ...montos(montosPor(lineas, () => "T").get("T")) };
    const mEquipo = { ...volumen(sumar([...equipo.filas.values()])), ...montos(montosPor(lineasEquipo, () => "T").get("T")) };
    const montoArticulo = montosPor(lineas, (l) => l.ARTICULO.toUpperCase());
    const montoCliente = montosPor(lineas, (l) => l.CLIENTE.toUpperCase());
    const vendedoresEquipo = new Set(companeros.map((v) => v.VENDEDOR.toUpperCase())).size;

    const campo = ORDEN_DETALLE[orden];
    const ordenar = (lista, montoDe) =>
      lista
        // eslint-disable-next-line no-unused-vars
        .map(({ VENTA_BRUTA, DESCUENTOS, DEVOLUCIONES, COSTO, UNIDADES, UNIDADES_FACTURADAS, UNIDADES_DEVUELTAS, ...resto }) => ({
          ...resto,
          ...volumen({ UNIDADES_FACTURADAS, UNIDADES_DEVUELTAS }),
          ...montos(montoDe(resto)),
        }))
        .sort((a, b) => (b[campo] ?? -Infinity) - (a[campo] ?? -Infinity));
    const articulos = ordenar(porArticulo, (r) => montoArticulo.get(txt(r.ARTICULO).toUpperCase()));
    const clientes = ordenar(porCliente, (r) => montoCliente.get(txt(r.CLIENTE).toUpperCase()));

    res.send({
      result: {
        periodo: p.periodo,
        desde: p.desde,
        hasta: p.hasta,
        fuente: FUENTE,
        vendedor: {
          VENDEDOR: suyos[0].VENDEDOR,
          NOMBRE: suyos[0].NOMBRE,
          EQUIPO_ID: suyos[suyos.length - 1].EQUIPO_ID,
          dias: intervalos.map(({ DESDE, HASTA }) => ({ desde: DESDE, hasta: HASTA })),
          facturas: fila.FACTURAS || 0,
          devolucionesDocs: fila.DOCS_DEVOLUCION || 0,
          clientes: fila.CLIENTES || 0,
        },
        totales: { ...m, sinPrecio: new Set(lineas.filter((l) => l.sinPrecio).map((l) => l.sinPrecio)).size },
        // Facturadas -> devueltas -> netas, en unidades y su monto a precio de lista.
        cascada: [
          { concepto: "UNIDADES_FACTURADAS", unidades: m.unidadesFacturadas, monto: m.montoFacturado },
          { concepto: "UNIDADES_DEVUELTAS", unidades: -m.unidadesDevueltas, monto: -m.montoDevuelto },
          { concepto: "UNIDADES_NETAS", unidades: m.unidades, monto: m.monto, subtotal: true },
        ],
        vsEquipo: {
          vendedores: vendedoresEquipo,
          unidadesVendedor: m.unidades,
          unidadesPromedioEquipo: vendedoresEquipo ? cantidad(mEquipo.unidades / vendedoresEquipo) : 0,
          montoVendedor: m.monto,
          montoPromedioEquipo: vendedoresEquipo ? dinero(mEquipo.monto / vendedoresEquipo) : 0,
        },
        porArticulo: { total: articulos.length, filas: articulos.slice(0, limit) },
        porCliente: { total: clientes.length, filas: clientes.slice(0, limit) },
        bonificados: bonificados.map((b) => ({
          ARTICULO: b.ARTICULO,
          DESCRIPCION: b.DESCRIPCION,
          unidades: Number(b.UNIDADES) || 0,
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
