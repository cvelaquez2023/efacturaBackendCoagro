//
// Precio y tope del % de descuento de una linea de pedido / cotizacion de la app movil, con el MISMO
// calculo que la app (facturacionRuteoMobile: screens/clientes/PedidoArticulosView.js -> calcular, con
// repositories/descuentos.js y repositories/promociones.js). Lo usa POST /fr/sync/enviar para
// rechazar lineas con un precio o un % que la app no permite (app vieja o modificada).
//
// Por linea:
//   fecha = FEC_PED (YYYY-MM-DD; syncEnviar.js reintenta con la fecha del servidor). cantidad
//   (unidades de almacen) = CNT_MAX + CNT_MIN / FACTOR_VENTA (si FACTOR_VENTA > 1; si no, solo CNT_MAX).
//   En el envio se suma por articulo en todo el pedido.
//   lista = precio de erpadmin.ARTICULO_PRECIO elegido como la app (utils/precioListaFr.js: NIVEL_PRECIO
//   del encabezado o, si no viene, erpadmin.cliente.NIVEL_PRECIO; version vigente en la fecha; MONEDA
//   del encabezado primero; FECHA_INICIO mas reciente). Si no hay precio se deja en el log, se usa
//   MON_PRC_MX como lista y el precio no se valida (precioLista: null).
//
//   Condiciones del cliente que cuentan: erpadmin.FR_CONDICION_CLIENTE con CLIENTE = COD_CLT, ACTIVA
//   'S', FECHA_INICIO <= fecha <= FECHA_FIN (null = no vence), que incluyen el articulo por
//   ALCANCE/VALOR (A codigo, L CLASIFICACION3, T texto en DES_ART; trim y sin mayusculas) y con
//   cantidad > 0 y (CANTIDAD_MIN null o cantidad >= CANTIDAD_MIN).
//
//   1) Precio especial: de esas condiciones, las de ALCANCE 'A' con PRECIO_ESPECIAL >= 0 y
//      round2(PRECIO_ESPECIAL) < round2(lista); el mas bajo (round2). Si no hay, no hay especial.
//   2) maxDesc = el mayor DESCUENTO_MAX (0-100) de TODAS esas condiciones (cualquier alcance); 0 si
//      ninguna. Encima del especial NO cuentan promociones ni DESCUENTO_CLIART; los % no se suman.
//   3) minimoEspecial = round2(especial * (1 - maxDesc / 100)).
//   4) topeNormal (sobre la lista) = el mayor % > 0 entre:
//      A) erpadmin.DESCUENTO_CLIART del cliente y articulo, TIPO 'P', MONTO > 0, vigente en la fecha y
//         CANT_MIN <= cantidad <= CANT_MAX -> MONTO.
//      B) erpadmin.FR_PROMOCION ACTIVA 'S', vigente en la fecha (FECHA_FIN null = no vence), dirigida
//         al cliente: DESTINO 'T', o una fila de FR_PROMOCION_DESTINO TIPO 'C' = COD_CLT, 'R' = COD_ZON
//         o 'K' = CLIENTE_CIA.TIPO_CLI (catalogo alFAC_TIPO_CLI; NO COD_TIP_CL; sin TIPO_CLI no hay K).
//         Productos que incluyen el articulo. D y P: cantidad >= CANTIDAD_MIN (null = 0),
//         % = el mayor entre DESCUENTO y (1 - PRECIO_ESPECIAL / lista) * 100, en 0-100.
//         B con DESCUENTO: solo si CANTIDAD_MIN > 0 y cantidad >= CANTIDAD_MIN, % = DESCUENTO.
//         D y B cuentan por FAMILIA: la cantidad es la suma de todos los articulos del pedido que entran
//         en algun producto de la promocion (ARTICULOS_PEDIDO de la linea; se pueden mezclar
//         presentaciones). Sin ARTICULOS_PEDIDO, solo la de la linea. P usa la de la linea.
//      C) Las condiciones de arriba: DESCUENTO_MAX y, con PRECIO_ESPECIAL (cualquier alcance),
//         round4((1 - round2(PRECIO_ESPECIAL) / lista) * 100), solo si round2(PRECIO_ESPECIAL) <
//         round2(lista) y el % > 0.
//      minimoNormal = lista * (1 - topeNormal / 100), sin redondear (topeNormal tampoco); sin ninguno,
//      minimoNormal = lista.
//   5) Regla (precioLinea): si hay especial y minimoEspecial <= minimoNormal + 0.005 (empate gana el
//      especial) -> precio de linea = especial, tope = maxDesc (CLIENTE_CIA.DESCUENTO no aplica).
//      Si no -> precio de linea = lista, tope = topeNormal o, sin ninguno, CLIENTE_CIA.DESCUENTO
//      (COD_CLT + COD_CIA). Tope redondeado a 4 decimales, en 0-100.
//
//   Validacion del envio: la linea es "especial" si hay precio especial y |MON_PRC_MX - especial| <=
//   0.01 -> tope = maxDesc. Si no, se valida con el tope normal (la app manda la lista cuando no gana
//   el especial). El precio (MON_PRC_MX = lista o especial) lo revisa syncEnviar.js.
//
// BENEFICIO de la linea (opcional, utils/beneficioFr.js) limita las fuentes: 'cliente' solo DESCUENTO_CLIART
// (y CLIENTE_CIA.DESCUENTO si no hay); 'condicion' solo FR_CONDICION_CLIENTE (con su precio especial);
// 'promo:...' solo esas promociones; 'ninguno' nada (tope 0, sin precio especial). CLIENTE_CIA.DESCUENTO
// queda como respaldo salvo con 'ninguno'. La familia (ARTICULOS_PEDIDO) cuenta todas las lineas.
//
// Origen (Fase 3, efectividad de promociones; no cambia ningun calculo): cada linea devuelve `origen` =
// la fuente que da su tope: { TIPO: 'PROMOCION'|'CONDICION'|'DESCUENTO_CLIART'|'CLIENTE', ID } (ID de
// FR_PROMOCION / FR_CONDICION_CLIENTE; null en DESCUENTO_CLIART y CLIENTE = CLIENTE_CIA.DESCUENTO). Con
// empate gana la primera en el orden de calculo (condiciones, DESCUENTO_CLIART, promociones). Si la linea
// va al precio especial: origen = la condicion del mayor DESCUENTO_MAX (o la del especial si no hay %) y
// origenEspecial = la condicion del precio especial. null si no hay tope.
//
// Las consultas van en lote para todas las lineas recibidas (no una por linea).

const { QueryTypes } = require("sequelize");
const { sequelize } = require("../config/mssql");
const { cargarPreciosLista, precioListaDe } = require("./precioListaFr");
const { beneficioDe, permitePromo, permiteCondicion, permiteCliente, permiteGeneral } = require("./beneficioFr");

const txt = (v) => (v === undefined || v === null ? "" : String(v).trim());
const norm = (v) => txt(v).toUpperCase();
const numero = (v) => (v === undefined || v === null || v === "" ? NaN : Number(v));
const unicos = (lista) => [...new Set(lista.filter(Boolean))];
const round2 = (v) => Math.round(v * 100) / 100;
const round4 = (v) => Math.round(v * 10000) / 10000;
const recortar = (v) => Math.min(100, Math.max(0, v));
const TOLERANCIA_PRECIO = 0.01;
const TOLERANCIA_MINIMO = 0.005;

// SQL Server limita los parametros por consulta (~2100): las listas largas se consultan por lotes.
const porLotes = async (lista, consulta, tamano = 500) => {
  const salida = [];
  for (let i = 0; i < lista.length; i += tamano) {
    salida.push(...(await consulta(lista.slice(i, i + tamano))));
  }
  return salida;
};

const agruparPor = (filas, clave) => {
  const mapa = new Map();
  for (const f of filas) {
    const k = clave(f);
    if (!mapa.has(k)) mapa.set(k, []);
    mapa.get(k).push(f);
  }
  return mapa;
};

// FECHA_INICIO <= fecha <= FECHA_FIN (null = sin limite). Fechas 'YYYY-MM-DD'.
const vigente = (r, fecha) => (!r.FECHA_INICIO || r.FECHA_INICIO <= fecha) && (!r.FECHA_FIN || r.FECHA_FIN >= fecha);

// ¿El producto de la promocion (o la condicion) incluye al articulo? (repositories/promociones.js -> productoIncluye)
const productoIncluye = (producto, articulo) => {
  const v = norm(producto.VALOR);
  if (!v) return false;
  switch (norm(producto.ALCANCE)) {
    case "A":
      return norm(articulo.COD_ART) === v;
    case "L":
      return norm(articulo.CLASIFICACION3) === v;
    case "T":
      return norm(articulo.DES_ART).includes(v);
    default:
      return false;
  }
};

// % equivalente del producto de promocion sobre la lista (repositories/promociones.js -> porcentajePromocion).
const porcentajePromocion = (producto, precio) => {
  const d = numero(producto.DESCUENTO);
  const desc = d > 0 ? d : 0;
  const especial = numero(producto.PRECIO_ESPECIAL);
  const porEspecial = precio > 0 && especial >= 0 ? (1 - especial / precio) * 100 : 0;
  return recortar(Math.max(desc, porEspecial));
};

// % de un producto de promocion segun su TIPO (punto 4.B). null si no aplica.
const porcentajeProductoPromocion = (tipo, prod, cantidad, lista) => {
  const min = numero(prod.CANTIDAD_MIN);
  if (tipo === "B") {
    const d = numero(prod.DESCUENTO);
    if (!(d > 0) || !(min > 0) || cantidad < min) return null;
    return recortar(d);
  }
  if (cantidad < (Number.isFinite(min) ? min : 0)) return null;
  return porcentajePromocion(prod, lista);
};

/**
 * Calcula precio y tope de cada linea.
 * @param {Array<{ COD_CIA, COD_ZON, COD_CLT, FEC_PED, NIVEL_PRECIO, MONEDA, COD_ART, CNT_MAX, CNT_MIN, MON_PRC_MX, ARTICULOS_PEDIDO? }>} lineas
 *   ARTICULOS_PEDIDO (opcional): [{ COD_ART, CNT_MAX, CNT_MIN }] lo vendido en todo el pedido por articulo
 *   (el MISMO arreglo en todas las lineas del pedido), para las promociones por familia.
 * @returns {Promise<Array<{ tope, cantidad, precioLinea, precioLista, especial, precioEspecial, maxDesc }>>}
 *   en el mismo orden que `lineas`. precioLista null = el articulo no tiene precio en el nivel.
 */
const calcularTopesDescuento = async (lineas) => {
  if (!lineas.length) return [];
  const articulosCod = unicos(lineas.map((l) => txt(l.COD_ART)));
  const clientes = unicos(lineas.map((l) => txt(l.COD_CLT)));
  const rutas = unicos(lineas.map((l) => txt(l.COD_ZON)));
  // Clientes sin NIVEL_PRECIO en el encabezado: se toma el de erpadmin.cliente.
  const clientesSinNivel = unicos(lineas.filter((l) => !txt(l.NIVEL_PRECIO)).map((l) => txt(l.COD_CLT)));

  const [articulos, descuentos, clientesCia, condiciones, nivelesCliente] = await Promise.all([
    porLotes(articulosCod, (lote) =>
      sequelize.query(
        `SELECT LTRIM(RTRIM(COD_ART)) AS COD_ART, FACTOR_VENTA, CLASIFICACION3, DES_ART
           FROM COAGRO2.erpadmin.ARTICULO
          WHERE COD_ART IN (:lote)`,
        { replacements: { lote }, type: QueryTypes.SELECT }
      )
    ),
    // Clientes x articulos: los clientes de un envio son pocos; los articulos van por lotes.
    clientes.length
      ? porLotes(
          articulosCod,
          (lote) =>
            sequelize.query(
              `SELECT LTRIM(RTRIM(CLIENTE)) AS CLIENTE, LTRIM(RTRIM(ARTICULO)) AS ARTICULO,
                      CAST(CANT_MIN AS float) AS CANT_MIN, CAST(CANT_MAX AS float) AS CANT_MAX,
                      CONVERT(varchar(10), FECHA_INICIO, 23) AS FECHA_INICIO,
                      CONVERT(varchar(10), FECHA_FIN, 23) AS FECHA_FIN,
                      CAST(MONTO AS float) AS MONTO
                 FROM COAGRO2.erpadmin.DESCUENTO_CLIART
                WHERE TIPO = 'P' AND MONTO > 0 AND CLIENTE IN (:clientes) AND ARTICULO IN (:lote)`,
              { replacements: { clientes, lote }, type: QueryTypes.SELECT }
            ),
          Math.max(1, 1500 - clientes.length)
        )
      : [],
    porLotes(clientes, (lote) =>
      sequelize.query(
        `SELECT LTRIM(RTRIM(COD_CLT)) AS COD_CLT, LTRIM(RTRIM(COD_CIA)) AS COD_CIA,
                CAST(DESCUENTO AS float) AS DESCUENTO, NULLIF(LTRIM(RTRIM(TIPO_CLI)), '') AS TIPO_CLI
           FROM COAGRO2.erpadmin.CLIENTE_CIA
          WHERE COD_CLT IN (:lote)
          ORDER BY CASE WHEN COD_CIA = 'CINCOH' THEN 0 ELSE 1 END, COD_CIA`,
        { replacements: { lote }, type: QueryTypes.SELECT }
      )
    ),
    porLotes(clientes, (lote) =>
      sequelize.query(
        `SELECT ID, LTRIM(RTRIM(CLIENTE)) AS CLIENTE, ALCANCE, LTRIM(RTRIM(VALOR)) AS VALOR,
                CAST(DESCUENTO_MAX AS float) AS DESCUENTO_MAX, CAST(PRECIO_ESPECIAL AS float) AS PRECIO_ESPECIAL,
                CAST(CANTIDAD_MIN AS float) AS CANTIDAD_MIN,
                CONVERT(varchar(10), FECHA_INICIO, 23) AS FECHA_INICIO,
                CONVERT(varchar(10), FECHA_FIN, 23) AS FECHA_FIN
           FROM COAGRO2.erpadmin.FR_CONDICION_CLIENTE
          WHERE ACTIVA = 'S' AND LTRIM(RTRIM(CLIENTE)) IN (:lote)`,
        { replacements: { lote }, type: QueryTypes.SELECT }
      )
    ),
    porLotes(clientesSinNivel, (lote) =>
      sequelize.query(
        `SELECT LTRIM(RTRIM(COD_CLT)) AS COD_CLT, LTRIM(RTRIM(NIVEL_PRECIO)) AS NIVEL_PRECIO
           FROM COAGRO2.erpadmin.cliente
          WHERE COD_CLT IN (:lote) AND NIVEL_PRECIO IS NOT NULL`,
        { replacements: { lote }, type: QueryTypes.SELECT }
      )
    ),
  ]);

  // Nivel de cada linea y filas de precio por articulo + nivel (seleccion en utils/precioListaFr.js).
  const nivelDeCliente = new Map();
  for (const c of nivelesCliente) if (!nivelDeCliente.has(norm(c.COD_CLT))) nivelDeCliente.set(norm(c.COD_CLT), c.NIVEL_PRECIO);
  const nivelDe = (l) => txt(l.NIVEL_PRECIO) || txt(nivelDeCliente.get(norm(l.COD_CLT)));
  const preciosLista = await cargarPreciosLista(articulosCod, lineas.map(nivelDe));

  // Promociones activas dirigidas a alguno de los clientes del envio: T, C, R o K.
  const tipos = unicos(clientesCia.map((c) => txt(c.TIPO_CLI)));
  const promociones = await sequelize.query(
    `SELECT P.ID, LTRIM(RTRIM(P.TIPO)) AS TIPO, LTRIM(RTRIM(P.DESTINO)) AS DESTINO,
            CONVERT(varchar(10), P.FECHA_INICIO, 23) AS FECHA_INICIO,
            CONVERT(varchar(10), P.FECHA_FIN, 23) AS FECHA_FIN
       FROM COAGRO2.erpadmin.FR_PROMOCION P
      WHERE P.ACTIVA = 'S'
        AND (P.DESTINO = 'T'
          OR EXISTS (SELECT 1 FROM COAGRO2.erpadmin.FR_PROMOCION_DESTINO D
                      WHERE D.PROMOCION_ID = P.ID
                        AND ((D.TIPO = 'C' AND D.VALOR IN (:clientes))
                          OR (D.TIPO = 'R' AND D.VALOR IN (:rutas))
                          OR (D.TIPO = 'K' AND D.VALOR IN (:tipos)))))`,
    {
      replacements: {
        clientes: clientes.length ? clientes : [""],
        rutas: rutas.length ? rutas : [""],
        tipos: tipos.length ? tipos : [""],
      },
      type: QueryTypes.SELECT,
    }
  );

  const ids = promociones.map((p) => p.ID);
  const [destinos, productos] = ids.length
    ? await Promise.all([
        porLotes(ids, (lote) =>
          sequelize.query(
            `SELECT PROMOCION_ID, LTRIM(RTRIM(TIPO)) AS TIPO, LTRIM(RTRIM(VALOR)) AS VALOR
               FROM COAGRO2.erpadmin.FR_PROMOCION_DESTINO
              WHERE PROMOCION_ID IN (:lote) AND TIPO IN ('C', 'R', 'K')`,
            { replacements: { lote }, type: QueryTypes.SELECT }
          )
        ),
        porLotes(ids, (lote) =>
          sequelize.query(
            `SELECT PROMOCION_ID, ALCANCE, VALOR, CAST(CANTIDAD_MIN AS float) AS CANTIDAD_MIN,
                    CAST(DESCUENTO AS float) AS DESCUENTO, CAST(PRECIO_ESPECIAL AS float) AS PRECIO_ESPECIAL
               FROM COAGRO2.erpadmin.FR_PROMOCION_PRODUCTO
              WHERE PROMOCION_ID IN (:lote)`,
            { replacements: { lote }, type: QueryTypes.SELECT }
          )
        ),
      ])
    : [[], []];

  // erpadmin.ARTICULO puede repetir COD_ART: se toma la primera fila.
  const articuloDe = new Map();
  for (const a of articulos) if (!articuloDe.has(norm(a.COD_ART))) articuloDe.set(norm(a.COD_ART), a);
  const descuentosDe = agruparPor(descuentos, (d) => `${norm(d.CLIENTE)}|${norm(d.ARTICULO)}`);
  const descuentoCliente = new Map(clientesCia.map((c) => [`${norm(c.COD_CLT)}|${norm(c.COD_CIA)}`, numero(c.DESCUENTO)]));
  // TIPO_CLI: la fila CINCOH primero (como /fr/sync/clientes).
  const tipoDe = new Map();
  for (const c of clientesCia) if (!tipoDe.has(norm(c.COD_CLT))) tipoDe.set(norm(c.COD_CLT), norm(c.TIPO_CLI));
  const condicionesDe = agruparPor(condiciones, (c) => norm(c.CLIENTE));
  const destinosDe = agruparPor(destinos, (d) => d.PROMOCION_ID);
  const productosDe = agruparPor(productos, (p) => p.PROMOCION_ID);

  const dirigida = (p, cliente, ruta, tipoCli) =>
    norm(p.DESTINO) === "T" ||
    (destinosDe.get(p.ID) || []).some((d) => {
      const t = norm(d.TIPO);
      const v = norm(d.VALOR);
      return (t === "C" && v === cliente) || (t === "R" && v === ruta) || (t === "K" && !!tipoCli && v === tipoCli);
    });

  const cantidadArticulo = (art, cntMax, cntMin) => {
    const factor = numero(art.FACTOR_VENTA);
    return (numero(cntMax) || 0) + (factor > 1 ? (numero(cntMin) || 0) / factor : 0);
  };
  // Cantidad de la familia de una promocion D/B en un pedido, memorizada por ARTICULOS_PEDIDO.
  const familias = new WeakMap();
  const cantidadFamilia = (articulosPedido, p) => {
    if (!familias.has(articulosPedido)) familias.set(articulosPedido, new Map());
    const memo = familias.get(articulosPedido);
    if (!memo.has(p.ID)) {
      const prods = productosDe.get(p.ID) || [];
      let total = 0;
      for (const a of articulosPedido) {
        const art = articuloDe.get(norm(a.COD_ART)) || { COD_ART: a.COD_ART };
        if (prods.some((prod) => productoIncluye(prod, art))) total += cantidadArticulo(art, a.CNT_MAX, a.CNT_MIN);
      }
      memo.set(p.ID, total);
    }
    return memo.get(p.ID);
  };

  return lineas.map((l) => {
    const codArt = norm(l.COD_ART);
    const cliente = norm(l.COD_CLT);
    const ruta = norm(l.COD_ZON);
    const fecha = txt(l.FEC_PED).slice(0, 10);
    const enviado = numero(l.MON_PRC_MX);
    const art = articuloDe.get(codArt) || { COD_ART: l.COD_ART };
    const cantidad = cantidadArticulo(art, l.CNT_MAX, l.CNT_MIN);
    const beneficio = beneficioDe(l);

    const nivel = nivelDe(l);
    const precioLista = precioListaDe(preciosLista, { articulo: codArt, nivel, moneda: l.MONEDA, fecha });
    if (precioLista === null) {
      // La app no deja capturar un articulo sin precio en el nivel: si aqui no sale, la seleccion no
      // coincide con la de la app. Se deja en el log y se usa MON_PRC_MX como lista (sin validar precio).
      console.log(
        `[topeDescuento] sin precio de lista: articulo ${codArt}, nivel '${nivel}', moneda '${txt(l.MONEDA)}', ` +
          `fecha ${fecha}, cliente ${cliente}`
      );
    }
    const lista = precioLista !== null ? precioLista : enviado;

    let especial = null;
    let maxDesc = 0;
    let topeNormal = null;
    let origenNormal = null;
    let origenMax = null;
    let origenEspecial = null;
    const subir = (porc, origen) => {
      if (porc > 0 && (topeNormal === null || porc > topeNormal)) {
        topeNormal = porc;
        origenNormal = origen;
      }
    };

    if (cantidad > 0) {
      // Condiciones del cliente que aplican (puntos 1, 2 y 4.C).
      for (const c of permiteCondicion(beneficio) ? condicionesDe.get(cliente) || [] : []) {
        if (!vigente(c, fecha) || !productoIncluye(c, art)) continue;
        const min = numero(c.CANTIDAD_MIN);
        if (Number.isFinite(min) && cantidad < min) continue;
        const pe = numero(c.PRECIO_ESPECIAL);
        const dm = numero(c.DESCUENTO_MAX);
        if (norm(c.ALCANCE) === "A" && pe >= 0 && lista > 0 && round2(pe) < round2(lista)) {
          if (especial === null || round2(pe) < especial) {
            especial = round2(pe);
            origenEspecial = { TIPO: "CONDICION", ID: c.ID };
          }
        }
        if (dm > 0) {
          if (recortar(dm) > maxDesc) origenMax = { TIPO: "CONDICION", ID: c.ID };
          maxDesc = Math.max(maxDesc, recortar(dm));
          subir(recortar(dm), { TIPO: "CONDICION", ID: c.ID });
        }
        // Precio especial (cualquier alcance) como % sobre la lista: round4, solo si baja la lista.
        if (pe >= 0 && lista > 0 && round2(pe) < round2(lista)) {
          subir(recortar(round4((1 - round2(pe) / lista) * 100)), { TIPO: "CONDICION", ID: c.ID });
        }
      }
      // A) Descuento del cliente por articulo.
      for (const d of permiteCliente(beneficio) ? descuentosDe.get(`${cliente}|${codArt}`) || [] : []) {
        if (d.FECHA_INICIO > fecha || d.FECHA_FIN < fecha) continue;
        if (cantidad < d.CANT_MIN || cantidad > d.CANT_MAX) continue;
        subir(d.MONTO, { TIPO: "DESCUENTO_CLIART", ID: null });
      }
      // B) Promociones dirigidas al cliente (T, C, R, K).
      const tipoCli = tipoDe.get(cliente) || "";
      for (const p of promociones) {
        if (!vigente(p, fecha) || !dirigida(p, cliente, ruta, tipoCli) || !permitePromo(beneficio, p.ID)) continue;
        const tipoPromo = norm(p.TIPO);
        const porFamilia = (tipoPromo === "D" || tipoPromo === "B") && Array.isArray(l.ARTICULOS_PEDIDO);
        const cantPromo = porFamilia ? cantidadFamilia(l.ARTICULOS_PEDIDO, p) : cantidad;
        for (const prod of productosDe.get(p.ID) || []) {
          if (!productoIncluye(prod, art)) continue;
          const porc = porcentajeProductoPromocion(tipoPromo, prod, cantPromo, lista);
          if (porc !== null) subir(porc, { TIPO: "PROMOCION", ID: p.ID });
        }
      }
    }

    const minimoEspecial = especial !== null ? round2(especial * (1 - maxDesc / 100)) : null;
    const minimoNormal = lista * (1 - (topeNormal || 0) / 100);
    const ganaEspecial = especial !== null && minimoEspecial <= minimoNormal + TOLERANCIA_MINIMO;
    const general = permiteGeneral(beneficio) ? descuentoCliente.get(`${cliente}|${norm(l.COD_CIA)}`) : undefined;
    const topeLista = topeNormal !== null ? topeNormal : Number.isFinite(general) ? general : 0;

    // Validacion: se toma el tope segun el precio que mando la app (especial o lista).
    const lineaEspecial = especial !== null && Number.isFinite(enviado) && Math.abs(enviado - especial) <= TOLERANCIA_PRECIO;
    const tope = lineaEspecial ? maxDesc : topeLista;
    return {
      tope: Math.round(recortar(tope) * 10000) / 10000,
      cantidad,
      precioLinea: ganaEspecial ? especial : lista,
      precioLista,
      especial: lineaEspecial,
      precioEspecial: especial,
      maxDesc,
      origen: lineaEspecial
        ? origenMax || origenEspecial
        : topeNormal !== null
          ? origenNormal
          : Number.isFinite(general) && general > 0
            ? { TIPO: "CLIENTE", ID: null }
            : null,
      origenEspecial: lineaEspecial ? origenEspecial : null,
    };
  });
};

module.exports = { calcularTopesDescuento, productoIncluye, porcentajePromocion };
