//
// Bonificacion permitida en los pedidos que sube la app (POST /fr/sync/enviar), para revisar las
// lineas regaladas (ART_BON = 'B'): el vendedor no puede regalar mas de lo que dan las promociones.
//
// Regla: la MISMA de la web y de la app (utils/precioFr.js -> calcularPrecio, promociones TIPO 'B'):
//   - Promociones ACTIVA 'S', vigentes en FEC_PED, dirigidas al pedido: DESTINO T, R (ruta del pedido
//     = COD_ZON), C (COD_CLT) o K (CLIENTE_CIA.TIPO_CLI del cliente, catalogo alFAC_TIPO_CLI).
//   - Por cada articulo VENDIDO (lineas con ART_BON distinto de 'B'; si el articulo va en varias
//     lineas se suman, tambien las partes de una linea que la app partio): veces = floor(cantidad / CANTIDAD_MIN) del producto de la promocion que lo
//     incluye (ALCANCE A codigo, L CLASIFICACION3, T texto en DES_ART), y se permite
//     CANTIDAD * veces de cada articulo de FR_PROMOCION_BONIFICADO. Los productos no se suman entre si.
//   - Lo permitido de varias promociones se suma por articulo regalado.
//   cantidad = CNT_MAX + CNT_MIN / FACTOR_VENTA (si FACTOR_VENTA > 1; si no, solo CNT_MAX), igual que
//   utils/topeDescuento.js.
//   - Lo regalado tambien se suma por articulo en todo el pedido: NO se valida por linea partida
//     (7 + 1 Bravecto en dos lineas cuentan como 8 para la CANTIDAD_MIN).
// Regalar MENOS de lo permitido esta bien; mas, no.
//
// ART_BON: '0' vendida, 'B' bonificada (Softland). Las versiones viejas de la app mandaban '1': se
// cambia a 'B' al recibir (normalizarArtBon) y se guarda 'B'.
//
// Solo se consulta la BD para los pedidos que traen alguna linea bonificada, en lote para todo el envio.

const { QueryTypes } = require("sequelize");
const { sequelize } = require("../config/mssql");
const { calcularPrecio } = require("./precioFr");

const lineasDe = (p) => (Array.isArray(p && p.lineas) ? p.lineas : []);
const txt = (v) => (v === undefined || v === null ? "" : String(v).trim());
const norm = (v) => txt(v).toUpperCase();
const unicos = (lista) => [...new Set(lista.filter(Boolean))];
const ART_BON_BONIFICADA = "B";
const ART_BON_LEGADO = "1"; // versiones viejas de la app
const esBonificada = (l) => [ART_BON_BONIFICADA, ART_BON_LEGADO].includes(norm(l && l.ART_BON));
// Lineas que llegaron con el '1' de la app vieja (sin COD_ART_RFR y con montos en 0).
const lineasLegado = new WeakSet();

// Deja las lineas de los pedidos como se guardan: ART_BON '1' -> 'B' (y 'b' -> 'B'), COD_ART_RFR como
// texto sin espacios o null. Modifica los objetos recibidos; se llama antes de validar y de insertar.
const normalizarArtBon = (pedidos) => {
  for (const p of pedidos || []) {
    for (const l of lineasDe(p)) {
      if (!l || typeof l !== "object") continue;
      const bon = norm(l.ART_BON);
      if (bon === ART_BON_LEGADO) lineasLegado.add(l);
      if (bon === ART_BON_LEGADO || bon === ART_BON_BONIFICADA) l.ART_BON = ART_BON_BONIFICADA;
      const rfr = txt(l.COD_ART_RFR);
      l.COD_ART_RFR = rfr || null;
    }
  }
};

// SQL Server limita los parametros por consulta (~2100): las listas largas se consultan por lotes.
const porLotes = async (lista, consulta, tamano = 500) => {
  const salida = [];
  for (let i = 0; i < lista.length; i += tamano) {
    salida.push(...(await consulta(lista.slice(i, i + tamano))));
  }
  return salida;
};

const cantidadLinea = (l, art) => {
  const factor = Number(art && art.FACTOR_VENTA) || 0;
  return (Number(l.CNT_MAX) || 0) + (factor > 1 ? (Number(l.CNT_MIN) || 0) / factor : 0);
};

const pedidoConBonificacion = (p) => lineasDe(p).some(esBonificada);

/**
 * @param {Array<{ encabezado, lineas }>} pedidos  los del envio
 * @returns {Promise<Map<object, { permitido, regalado, porPromocion }>>} pedido -> permitido/regalado
 *          (COD_ART regalado en mayusculas -> cantidad) y porPromocion (COD_ART regalado ->
 *          [{ promocionId, cantidad }], en orden; para registrar que promocion dio el regalo, Fase 3).
 *          Solo trae los pedidos con alguna linea bonificada.
 */
const calcularBonificacionesPermitidas = async (pedidos) => {
  const resultado = new Map();
  const conBonif = pedidos.filter(pedidoConBonificacion);
  if (!conBonif.length) return resultado;

  const codigos = unicos(conBonif.flatMap((p) => lineasDe(p).map((l) => txt(l && l.COD_ART))));
  const clientes = unicos(conBonif.map((p) => txt(p.encabezado && p.encabezado.COD_CLT)));

  const [articulos, tipos, promos] = await Promise.all([
    porLotes(codigos, (lote) =>
      sequelize.query(
        `SELECT LTRIM(RTRIM(COD_ART)) AS COD_ART, FACTOR_VENTA, CLASIFICACION3, DES_ART
           FROM COAGRO2.erpadmin.ARTICULO WHERE COD_ART IN (:lote)`,
        { replacements: { lote }, type: QueryTypes.SELECT }
      )
    ),
    porLotes(clientes, (lote) =>
      sequelize.query(
        `SELECT LTRIM(RTRIM(COD_CLT)) AS COD_CLT, LTRIM(RTRIM(TIPO_CLI)) AS TIPO_CLI, COD_CIA
           FROM COAGRO2.erpadmin.CLIENTE_CIA WHERE COD_CLT IN (:lote)
          ORDER BY CASE WHEN COD_CIA = 'CINCOH' THEN 0 ELSE 1 END`,
        { replacements: { lote }, type: QueryTypes.SELECT }
      )
    ),
    sequelize.query(
      `SELECT ID, TITULO, TIPO, DESTINO, ACTIVA,
              CONVERT(varchar(10), FECHA_INICIO, 23) AS FECHA_INICIO, CONVERT(varchar(10), FECHA_FIN, 23) AS FECHA_FIN
         FROM COAGRO2.erpadmin.FR_PROMOCION
        WHERE TIPO = 'B' AND ACTIVA = 'S'`,
      { type: QueryTypes.SELECT }
    ),
  ]);

  const ids = promos.map((p) => p.ID);
  const [productos, destinos, bonificados] = ids.length
    ? await Promise.all(
        ["FR_PROMOCION_PRODUCTO", "FR_PROMOCION_DESTINO", "FR_PROMOCION_BONIFICADO"].map((tabla) =>
          sequelize.query(`SELECT * FROM COAGRO2.erpadmin.${tabla} WHERE PROMOCION_ID IN (:ids)`, {
            replacements: { ids },
            type: QueryTypes.SELECT,
          })
        )
      )
    : [[], [], []];
  const promociones = promos.map((p) => ({
    ...p,
    productos: productos.filter((x) => x.PROMOCION_ID === p.ID),
    destinos: destinos.filter((x) => x.PROMOCION_ID === p.ID),
    bonificados: bonificados.filter((x) => x.PROMOCION_ID === p.ID),
  }));

  const articuloDe = new Map(articulos.map((a) => [norm(a.COD_ART), a]));
  const tipoDe = new Map();
  for (const t of tipos) if (!tipoDe.has(norm(t.COD_CLT))) tipoDe.set(norm(t.COD_CLT), t.TIPO_CLI);

  for (const p of conBonif) {
    const enc = p.encabezado || {};
    const fecha = txt(enc.FEC_PED).slice(0, 10);
    // Cantidad vendida por articulo (varias lineas del mismo articulo se suman).
    const vendido = new Map();
    for (const l of lineasDe(p)) {
      if (!l || esBonificada(l)) continue;
      const k = norm(l.COD_ART);
      vendido.set(k, (vendido.get(k) || 0) + cantidadLinea(l, articuloDe.get(k)));
    }
    const permitido = new Map();
    const porPromocion = new Map();
    for (const [codArt, cantidad] of vendido) {
      if (!(cantidad > 0)) continue;
      const art = articuloDe.get(codArt) || { COD_ART: codArt };
      const { bonificaciones } = calcularPrecio({
        precioBase: null,
        articulo: { articulo: art.COD_ART, linea: art.CLASIFICACION3, descripcion: art.DES_ART },
        cantidad,
        fecha,
        cliente: txt(enc.COD_CLT),
        rutas: [txt(enc.COD_ZON)],
        tipoCliente: tipoDe.get(norm(enc.COD_CLT)),
        promociones,
      });
      for (const b of bonificaciones) {
        for (const a of b.articulos) {
          const k = norm(a.articulo);
          permitido.set(k, (permitido.get(k) || 0) + (Number(a.cantidad) || 0));
          if (!porPromocion.has(k)) porPromocion.set(k, []);
          porPromocion.get(k).push({ promocionId: b.promocionId, cantidad: Number(a.cantidad) || 0 });
        }
      }
    }
    // Cantidad regalada pedida, con el mismo factor que las vendidas.
    const regalado = new Map();
    for (const l of lineasDe(p)) {
      if (!esBonificada(l)) continue;
      const k = norm(l.COD_ART);
      regalado.set(k, (regalado.get(k) || 0) + cantidadLinea(l, articuloDe.get(k)));
    }
    resultado.set(p, { permitido, regalado, porPromocion });
  }
  return resultado;
};

const redondeo = (n) => Math.round(n * 10000) / 10000;
const TOLERANCIA = 0.0001;

// Mensaje del primer articulo regalado de mas; null si todo cuadra (o el pedido no trae regalos).
const errorBonificacion = (calculo, NUM_PED) => {
  if (!calculo) return null;
  for (const [codArt, cantidad] of calculo.regalado) {
    const permitida = calculo.permitido.get(codArt) || 0;
    if (cantidad > permitida + TOLERANCIA) {
      return permitida > 0
        ? `Pedido ${NUM_PED}: la bonificacion de ${codArt} (${redondeo(cantidad)}) supera la que dan las promociones (${redondeo(permitida)})`
        : `Pedido ${NUM_PED}: ninguna promocion vigente regala ${codArt} con lo que lleva el pedido`;
    }
  }
  return null;
};

// Forma de las lineas (sin BD), acordada con la app (nov 2026; regla de Softland: una linea comprada
// lleva UN solo articulo bonificado):
//   - ART_BON '0' (vendida) o 'B' (regalada); vacio = vendida. ('1' de la app vieja ya llega como 'B'.)
//   - La regalada lleva COD_ART_RFR = NUM_LN (texto) de la linea comprada que la gana, que debe existir
//     en el mismo pedido y ser vendida. Si una compra gana varios regalos la app la PARTE (cada regalo
//     extra toma 1 unidad), asi que cada bonificado apunta a su propia parte.
//   - Una linea comprada con mas de un bonificado se deja pasar con advertencia en el log (la app lo
//     permite cuando no alcanzan las unidades para partir).
//   - Las vendidas llevan COD_ART_RFR null.
//   - Montos de la regalada: MON_PRC_MX (precio de lista), MON_PRC_MN y MON_TOT van con valor y NO se
//     tocan; MON_DSC, POR_DSC_AP, PORC_IMPUESTO1/2, PORCENTAJE_IMP1/2 y MONTO_EXONERACION en 0.
//   - App vieja ('1', sin COD_ART_RFR): se acepta sin referencia, con todos los montos en 0 como antes.
const CERO_BONIFICADA = [
  "MON_DSC", "POR_DSC_AP", "PORC_IMPUESTO1", "PORC_IMPUESTO2", "PORCENTAJE_IMP1", "PORCENTAJE_IMP2",
  "MONTO_EXONERACION",
];
const CERO_LEGADO = ["MON_PRC_MX", "MON_PRC_MN", "MON_TOT", "MON_DSC", "POR_DSC_AP"];
const errorLineasBonificadas = (p, NUM_PED) => {
  const lineas = lineasDe(p).filter(Boolean);
  const vendidas = new Map(); // NUM_LN -> linea vendida
  for (const l of lineas) if (!esBonificada(l)) vendidas.set(txt(l.NUM_LN), l);
  const regalosDe = new Map(); // NUM_LN vendida -> [COD_ART regalados]

  for (const [i, l] of lineas.entries()) {
    const bon = norm(l.ART_BON);
    const ref = `Pedido ${NUM_PED}, linea ${txt(l.NUM_LN) || i + 1} (${txt(l.COD_ART)})`;
    if (!["", "0", ART_BON_BONIFICADA].includes(bon)) {
      return `${ref}: ART_BON debe ser 0 (vendida) o B (bonificada)`;
    }
    const rfr = txt(l.COD_ART_RFR);
    if (bon !== ART_BON_BONIFICADA) {
      if (rfr) return `${ref}: una linea vendida no lleva COD_ART_RFR (trae '${rfr}')`;
      continue;
    }

    const legado = lineasLegado.has(l) && !rfr;
    const enCero = legado ? CERO_LEGADO : CERO_BONIFICADA;
    const conMonto = enCero.filter((c) => Math.abs(Number(l[c]) || 0) > TOLERANCIA);
    if (conMonto.length) return `${ref}: la linea bonificada debe ir con ${conMonto.join(", ")} en 0`;
    if (legado) continue;

    if (!rfr) return `${ref}: la linea bonificada debe traer COD_ART_RFR (NUM_LN de la linea comprada)`;
    if (!vendidas.has(rfr)) {
      return lineas.some((x) => txt(x.NUM_LN) === rfr)
        ? `${ref}: COD_ART_RFR '${rfr}' apunta a otra linea bonificada; debe ser una linea comprada`
        : `${ref}: COD_ART_RFR '${rfr}' no es un NUM_LN del pedido`;
    }
    if (!regalosDe.has(rfr)) regalosDe.set(rfr, []);
    regalosDe.get(rfr).push(txt(l.COD_ART));
  }

  for (const [numLn, regalos] of regalosDe) {
    if (regalos.length > 1) {
      console.warn(
        `[sync/enviar] Pedido ${NUM_PED}: la linea ${numLn} (${txt(vendidas.get(numLn).COD_ART)}) lleva ` +
          `${regalos.length} bonificados (${regalos.join(", ")}); Softland admite uno por linea`
      );
    }
  }
  return null;
};

module.exports = {
  calcularBonificacionesPermitidas,
  errorBonificacion,
  errorLineasBonificadas,
  esBonificada,
  normalizarArtBon,
  pedidoConBonificacion,
};
