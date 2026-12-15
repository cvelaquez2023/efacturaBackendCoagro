//
// Bonificacion permitida en los pedidos que sube la app (POST /fr/sync/enviar), para revisar las
// lineas regaladas (ART_BON = 'B'): el vendedor no puede regalar mas de lo que dan las promociones.
//
// Regla: la MISMA de la web y de la app (utils/precioFr.js -> calcularPrecio, promociones TIPO 'B'):
//   - Promociones ACTIVA 'S', vigentes en FEC_PED, dirigidas al pedido: DESTINO T, R (ruta del pedido
//     = COD_ZON), C (COD_CLT) o K (CLIENTE_CIA.TIPO_CLI del cliente, catalogo alFAC_TIPO_CLI).
//   - Por FAMILIA: se suman las unidades VENDIDAS (lineas con ART_BON distinto de 'B', tambien las
//     partes de una linea que la app partio) de todos los articulos que entran en algun producto de la
//     promocion (ALCANCE A codigo, L CLASIFICACION3, T texto en DES_ART); se pueden mezclar
//     presentaciones (1 Credelio 100 ml + 1 de 200 ml = 2). veces = floor(familia / CANTIDAD_MIN) y se
//     permite CANTIDAD * veces de cada articulo de FR_PROMOCION_BONIFICADO, UNA vez por promocion.
//   - Con FR_REPARTO_BONIFICACION=S las promociones se REPARTEN las unidades (cada unidad cuenta para una
//     sola promocion; primero la de mayor CANTIDAD_MIN): ver bonificacionesPedido en utils/precioFr.js.
//   - BENEFICIO de la linea comprada (opcional, utils/beneficioFr.js): sus unidades solo cuentan para las
//     promociones que nombra, con tope de veces 'promo:ID*N'. La linea de flete nunca cuenta.
//   - Solo promociones con al menos un FR_PROMOCION_BONIFICADO.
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
const { bonificacionesPedido } = require("./precioFr");
const { leerBeneficio, beneficioDe } = require("./beneficioFr");

// Reparto entre promociones B (utils/precioFr.js -> bonificacionesPedido): SOLO con
// FR_REPARTO_BONIFICACION=S en el .env. Apagado, cada promocion cuenta la familia completa y lo de
// varias promociones se suma (lo que calculan las apps sin el reparto): encenderlo cuando todas las
// handhelds tengan la version con reparto, o se rechazarian sus pedidos.
const repartoBonificacionActivo = () => txt(process.env.FR_REPARTO_BONIFICACION).toUpperCase() === "S";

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

// Articulos de flete (RUTA_CONSECUT_RT.ARTICULO_FLETE, hoy '103'): su linea nunca cuenta como unidad vendida
// para promociones (ni regalos ni familia de descuento).
const articulosFlete = async () => {
  const filas = await sequelize.query(
    `SELECT DISTINCT UPPER(LTRIM(RTRIM(ARTICULO_FLETE))) AS F
       FROM COAGRO2.erpadmin.RUTA_CONSECUT_RT WHERE ARTICULO_FLETE IS NOT NULL`,
    { type: QueryTypes.SELECT }
  );
  return new Set(filas.map((f) => f.F).filter(Boolean));
};

/**
 * @param {Array<{ encabezado, lineas }>} pedidos  los del envio
 * @returns {Promise<Map<object, { permitido, regalado, porPromocion, familiaDe }>>} pedido -> permitido/regalado
 *          (COD_ART regalado en mayusculas -> cantidad), porPromocion (COD_ART regalado ->
 *          [{ promocionId, cantidad }], en orden; para registrar que promocion dio el regalo, Fase 3) y
 *          familiaDe (COD_ART regalado -> Set de COD_ART vendidos de las familias de las promociones que
 *          lo dan; para COD_ART_RFR).
 *          Solo trae los pedidos con alguna linea bonificada.
 */
const calcularBonificacionesPermitidas = async (pedidos) => {
  const resultado = new Map();
  const conBonif = pedidos.filter(pedidoConBonificacion);
  if (!conBonif.length) return resultado;

  const codigos = unicos(conBonif.flatMap((p) => lineasDe(p).map((l) => txt(l && l.COD_ART))));
  const clientes = unicos(conBonif.map((p) => txt(p.encabezado && p.encabezado.COD_CLT)));

  const [articulos, tipos, promos, flete] = await Promise.all([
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
    articulosFlete(),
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
    // Unidades vendidas por articulo + BENEFICIO (las partes de una linea partida se suman; sin flete).
    const vendido = new Map();
    for (const l of lineasDe(p)) {
      if (!l || esBonificada(l)) continue;
      const k = norm(l.COD_ART);
      if (flete.has(k)) continue;
      const clave = `${k}|${txt(l.BENEFICIO).toLowerCase()}`;
      const v = vendido.get(clave) || { codArt: k, beneficio: beneficioDe(l), cantidad: 0 };
      v.cantidad += cantidadLinea(l, articuloDe.get(k));
      vendido.set(clave, v);
    }
    const items = [...vendido.values()]
      .filter((v) => v.cantidad > 0)
      .map(({ codArt, beneficio, cantidad }) => {
        const art = articuloDe.get(codArt) || { COD_ART: codArt };
        return {
          articulo: { articulo: art.COD_ART, linea: art.CLASIFICACION3, descripcion: art.DES_ART },
          cantidad,
          beneficio,
        };
      });
    const bonificaciones = bonificacionesPedido({
      items,
      promociones,
      fecha,
      cliente: txt(enc.COD_CLT),
      rutas: [txt(enc.COD_ZON)],
      tipoCliente: tipoDe.get(norm(enc.COD_CLT)),
      reparto: repartoBonificacionActivo(),
    });
    const permitido = new Map();
    const porPromocion = new Map();
    const familiaDe = new Map();
    for (const b of bonificaciones) {
      for (const a of b.articulos) {
        const k = norm(a.articulo);
        permitido.set(k, (permitido.get(k) || 0) + (Number(a.cantidad) || 0));
        if (!porPromocion.has(k)) porPromocion.set(k, []);
        porPromocion.get(k).push({ promocionId: b.promocionId, cantidad: Number(a.cantidad) || 0 });
        if (!familiaDe.has(k)) familiaDe.set(k, new Set());
        for (const f of b.familia) familiaDe.get(k).add(f);
      }
    }
    // Cantidad regalada pedida, con el mismo factor que las vendidas.
    const regalado = new Map();
    for (const l of lineasDe(p)) {
      if (!esBonificada(l)) continue;
      const k = norm(l.COD_ART);
      regalado.set(k, (regalado.get(k) || 0) + cantidadLinea(l, articuloDe.get(k)));
    }
    resultado.set(p, { permitido, regalado, porPromocion, familiaDe });
  }
  return resultado;
};

const redondeo = (n) => Math.round(n * 10000) / 10000;
const TOLERANCIA = 0.0001;

// Mensaje con TODOS los articulos regalados de mas (enviado vs permitido); null si todo cuadra (o el pedido
// no trae regalos).
const errorBonificacion = (calculo, NUM_PED) => {
  if (!calculo) return null;
  const fallas = [];
  for (const [codArt, cantidad] of calculo.regalado) {
    const permitida = calculo.permitido.get(codArt) || 0;
    if (cantidad > permitida + TOLERANCIA) {
      fallas.push(
        permitida > 0
          ? `la bonificacion de ${codArt} (${redondeo(cantidad)}) supera la que dan las promociones (${redondeo(permitida)})`
          : `ninguna promocion vigente regala ${codArt} con lo que lleva el pedido (enviado ${redondeo(cantidad)}, permitido 0)`
      );
    }
  }
  return fallas.length ? `Pedido ${NUM_PED}: ${fallas.join("; ")}` : null;
};

// COD_ART_RFR de cada regalada debe ser una linea comprada de la FAMILIA de alguna promocion que regala ese
// articulo (cualquier linea de la familia, no la del mismo articulo). Se revisa despues de errorBonificacion
// (si el articulo no lo regala ninguna promocion, ya fallo ahi). Las del legado sin RFR no se revisan.
const errorReferenciasBonificacion = (calculo, p, NUM_PED) => {
  if (!calculo) return null;
  const vendidas = new Map();
  for (const l of lineasDe(p)) if (l && !esBonificada(l)) vendidas.set(txt(l.NUM_LN), l);
  for (const [i, l] of lineasDe(p).entries()) {
    if (!l || !esBonificada(l)) continue;
    const rfr = txt(l.COD_ART_RFR);
    const comprada = rfr && vendidas.get(rfr);
    if (!comprada) continue; // sin RFR (legado) o RFR invalido: lo revisa errorLineasBonificadas
    const familia = calculo.familiaDe.get(norm(l.COD_ART));
    if (familia && !familia.has(norm(comprada.COD_ART))) {
      return (
        `Pedido ${NUM_PED}, linea ${txt(l.NUM_LN) || i + 1} (${txt(l.COD_ART)}): COD_ART_RFR '${rfr}' es ` +
        `${txt(comprada.COD_ART)}, que no es de la familia de ninguna promocion que regale ${txt(l.COD_ART)}`
      );
    }
  }
  return null;
};

// BENEFICIO (opcional, solo en lineas compradas; utils/beneficioFr.js): si viene, debe tener un formato valido.
const errorBeneficios = (p, NUM_PED) => {
  for (const [i, l] of lineasDe(p).entries()) {
    if (!l || esBonificada(l) || !txt(l.BENEFICIO)) continue;
    if (!leerBeneficio(l.BENEFICIO).ok) {
      return (
        `Pedido ${NUM_PED}, linea ${txt(l.NUM_LN) || i + 1} (${txt(l.COD_ART)}): BENEFICIO '${txt(l.BENEFICIO)}' ` +
        `no es valido (cliente, condicion, ninguno, promo:ID o promo:ID*N,ID*N)`
      );
    }
  }
  return null;
};

// Forma de las lineas (sin BD), acordada con la app (nov 2026; regla de Softland: una linea comprada
// lleva UN solo articulo bonificado):
//   - ART_BON '0' (vendida) o 'B' (regalada); vacio = vendida. ('1' de la app vieja ya llega como 'B'.)
//   - La regalada lleva COD_ART_RFR = NUM_LN (texto) de una linea comprada del mismo pedido; desde dic 2026
//     cualquier linea de la FAMILIA de una promocion que regala ese articulo (errorReferenciasBonificacion).
//     Para "un regalo por linea" la app PARTE una compra (mismo COD_ART, otra NUM_LN): las partes se suman.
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
  repartoBonificacionActivo,
  errorReferenciasBonificacion,
  errorBeneficios,
  articulosFlete,
  errorBonificacion,
  errorLineasBonificadas,
  esBonificada,
  normalizarArtBon,
  pedidoConBonificacion,
};
