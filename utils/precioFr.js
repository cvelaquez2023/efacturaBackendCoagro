/**
 * Calculo de precio del modulo de rutas (fr): web (/fr/precioVigente) y, en
 * la Fase 2, la sincronizacion de la app (/fr/sync/promociones). Las dos deben
 * dar el mismo precio, por eso la regla vive SOLO aqui.
 *
 * Regla:
 *   precio base del nivel de precio del cliente
 *   -> se buscan las reglas ACTIVAS y VIGENTES en la fecha
 *      (condiciones del cliente + promociones dirigidas a el)
 *   -> gana la que deja el precio MAS BAJO. Los descuentos NO se suman.
 *   -> si ninguna regla baja el precio base, se queda el precio base.
 *
 * Precio especial + % (combinado, igual que la app): de las condiciones del cliente que aplican
 * (activas, vigentes, incluyen el articulo, cantidad >= CANTIDAD_MIN), las de ALCANCE 'A' con
 * PRECIO_ESPECIAL >= 0 y round2(PRECIO_ESPECIAL) < round2(base) dan el precio especial (el mas bajo).
 * Encima se permite maxDesc = el mayor DESCUENTO_MAX de TODAS esas condiciones (cualquier alcance;
 * 0 si ninguna). Candidata = round2(especial * (1 - maxDesc / 100)), con precioLinea = especial: la
 * linea se factura a `especial` y el vendedor aplica de 0 a maxDesc %. Encima del especial no cuentan
 * promociones ni otros %. En empate (+-0.005) gana el combinado.
 * Resultado: precioLinea (precio unitario con el que se factura: el especial si gano el combinado, si
 * no el base) y descuentoMaxLinea (% maximo encima de precioLinea: maxDesc si gano el combinado; si
 * no, el descuentoEfectivo de la regla ganadora, 0 si no hubo).
 * Nota: la web no considera DESCUENTO_CLIART ni CLIENTE_CIA.DESCUENTO (la app si, en el tope de la
 * lista; ver utils/topeDescuento.js).
 *
 * Bonificaciones (promocion TIPO B) no cambian el precio: se devuelven aparte
 * en `bonificaciones` si el producto y la cantidad minima aplican. Son PROPORCIONALES y por
 * producto: veces = floor(cantidad / CANTIDAD_MIN) y se regala CANTIDAD * veces de cada articulo
 * de FR_PROMOCION_BONIFICADO (`p.bonificados`, uno o varios).
 *   { promocionId, titulo, porCada, veces, articulos: [{ articulo, cantidadPorVez, cantidad }] }
 * Bonificacion + descuento: si el producto de una promocion B trae DESCUENTO, ademas de los regalos
 * ese % entra como candidata de precio (con la misma CANTIDAD_MIN), igual que una promocion D.
 *
 * Alcance de un producto (ALCANCE/VALOR):
 *   A = codigo de articulo exacto
 *   L = linea del articulo (CLASIFICACION_3 del ERP)
 *   T = texto contenido en la descripcion del articulo (sin distinguir mayusculas)
 *
 * `calcularPrecio` es PURA (no toca la BD) para poder reusarla en la sync.
 * `obtenerPrecioVigente` carga los datos de la BD y llama a `calcularPrecio`.
 */
const { QueryTypes, Op } = require("sequelize");
const { sequelize } = require("../config/mssql");
const { cargarPreciosLista, precioListaDe } = require("./precioListaFr");
const { permitePromo, topePromo, compararCodigo } = require("./beneficioFr");

const txt = (v) => (v === undefined || v === null ? "" : String(v).trim());
const num = (v) => (v === undefined || v === null || v === "" ? null : Number(v));
const redondear = (v) => (v === null ? null : Math.round(v * 100) / 100);

// Fecha local en formato YYYY-MM-DD (DATE de SQL Server).
const hoyISO = () => {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};
const soloFecha = (v) => (v ? String(v instanceof Date ? v.toISOString() : v).slice(0, 10) : null);

// FECHA_FIN null = no vence.
const esVigente = (regla, fecha) => {
  const ini = soloFecha(regla.FECHA_INICIO);
  const fin = soloFecha(regla.FECHA_FIN);
  return (!ini || ini <= fecha) && (!fin || fin >= fecha);
};

// ¿La regla (ALCANCE/VALOR) aplica al articulo { articulo, linea, descripcion }?
const aplicaAlArticulo = (regla, art) => {
  const valor = txt(regla.VALOR).toUpperCase();
  if (!valor) return false;
  switch (txt(regla.ALCANCE)) {
    case "A":
      return txt(art.articulo).toUpperCase() === valor;
    case "L":
      return txt(art.linea).toUpperCase() === valor;
    case "T":
      return txt(art.descripcion).toUpperCase().includes(valor);
    default:
      return false;
  }
};

const cumpleCantidad = (regla, cantidad) => {
  const min = num(regla.CANTIDAD_MIN);
  return min === null || cantidad >= min;
};

// Promociones D y B cuentan por FAMILIA: la cantidad que se compara con CANTIDAD_MIN (y con la que se
// calculan las veces del regalo) es la suma de todas las lineas del pedido cuyo articulo entra en
// cualquiera de los productos de la promocion (ej. 1 Credelio 100 ml + 1 de 200 ml = 2). P no.
const cuentaPorFamilia = (promo) => ["D", "B"].includes(txt(promo.TIPO));

/**
 * Cantidad de la familia de cada promocion D/B en un pedido.
 * @param {object[]} promociones  filas de FR_PROMOCION con `productos`
 * @param {Array<{ articulo: { articulo, linea, descripcion }, cantidad: number }>} items  lo vendido,
 *   una entrada por articulo (o por linea: se suman igual)
 * @returns {Map<any, number>} PROMOCION ID -> unidades
 */
const cantidadesPorPromocion = (promociones, items) => {
  const mapa = new Map();
  for (const p of promociones || []) {
    if (!cuentaPorFamilia(p)) continue;
    let total = 0;
    for (const it of items || []) {
      if ((p.productos || []).some((prod) => aplicaAlArticulo(prod, it.articulo))) total += Number(it.cantidad) || 0;
    }
    mapa.set(p.ID, total);
  }
  return mapa;
};

// ¿La promocion va dirigida a este cliente? destinos: [{ TIPO, VALOR }]
const aplicaDestino = (promo, { cliente, rutas, tipoCliente }) => {
  const destino = txt(promo.DESTINO);
  if (destino === "T") return true;
  const valores = (promo.destinos || [])
    .filter((d) => txt(d.TIPO) === destino)
    .map((d) => txt(d.VALOR).toUpperCase());
  if (destino === "C") return !!cliente && valores.includes(txt(cliente).toUpperCase());
  if (destino === "K") return !!tipoCliente && valores.includes(txt(tipoCliente).toUpperCase());
  if (destino === "R") return (rutas || []).some((r) => valores.includes(txt(r).toUpperCase()));
  return false;
};

/**
 * @param {object} p
 * @param {number|null} p.precioBase   precio del nivel del cliente (null si no tiene)
 * @param {{articulo:string, linea?:string, descripcion?:string}} p.articulo
 * @param {number} [p.cantidad=1]
 * @param {string} [p.fecha]           YYYY-MM-DD, hoy por defecto
 * @param {string} [p.cliente]
 * @param {string[]} [p.rutas]
 * @param {string} [p.tipoCliente]
 * @param {object[]} [p.condiciones]   filas de FR_CONDICION_CLIENTE del cliente
 * @param {object[]} [p.promociones]   filas de FR_PROMOCION con `productos` y `destinos`
 * @param {Map} [p.cantidadesPromocion] PROMOCION ID -> cantidad de la familia en el pedido
 *   (cantidadesPorPromocion). Promos D/B usan esa cantidad; sin el mapa, solo `cantidad`.
 */
const calcularPrecio = ({
  precioBase,
  articulo,
  cantidad = 1,
  fecha = hoyISO(),
  cliente,
  rutas = [],
  tipoCliente,
  condiciones = [],
  promociones = [],
  cantidadesPromocion = null,
}) => {
  const base = num(precioBase);
  const candidatas = [];
  const bonificaciones = [];

  const agregar = (origen, id, descripcion, precio, extra = {}) => {
    if (precio === null || Number.isNaN(precio)) return;
    candidatas.push({ origen, id, descripcion, precio: redondear(precio), ...extra });
  };

  // 1) Condiciones especiales del cliente
  let especialA = null; // { precio, condicion } el precio especial A mas bajo que baja el base
  let maxDesc = 0;
  for (const c of condiciones) {
    if (txt(c.ACTIVA) !== "S" || !esVigente(c, fecha)) continue;
    if (cliente && txt(c.CLIENTE).toUpperCase() !== txt(cliente).toUpperCase()) continue;
    if (!aplicaAlArticulo(c, articulo) || !cumpleCantidad(c, cantidad)) continue;

    const desc = num(c.DESCUENTO_MAX);
    const especial = num(c.PRECIO_ESPECIAL);
    if (desc !== null && base !== null) {
      agregar("CONDICION", c.ID, `Descuento maximo ${desc}% (${c.ALCANCE}: ${c.VALOR})`, base * (1 - desc / 100), { descuento: desc });
    }
    if (especial !== null) {
      agregar("CONDICION", c.ID, `Precio especial (${c.ALCANCE}: ${c.VALOR})`, especial);
    }
    if (desc !== null && desc > 0) maxDesc = Math.max(maxDesc, Math.min(100, desc));
    if (
      txt(c.ALCANCE) === "A" && especial !== null && especial >= 0 && base !== null &&
      redondear(especial) < redondear(base) && (especialA === null || redondear(especial) < especialA.precio)
    ) {
      especialA = { precio: redondear(especial), condicion: c };
    }
  }
  // Precio especial + hasta maxDesc % encima (combinado).
  if (especialA) {
    const { precio: esp, condicion: c } = especialA;
    agregar(
      "CONDICION",
      c.ID,
      `Precio especial $${esp.toFixed(2)} + hasta ${maxDesc}% (${c.ALCANCE}: ${c.VALOR})`,
      esp * (1 - maxDesc / 100),
      { precioLinea: esp, descuento: maxDesc, combinado: true }
    );
  }

  // 2) Promociones de temporada dirigidas al cliente
  for (const p of promociones) {
    if (txt(p.ACTIVA) !== "S" || !esVigente(p, fecha)) continue;
    if (!aplicaDestino(p, { cliente, rutas, tipoCliente })) continue;

    // D y B: cantidad de la familia (todas las presentaciones de la promocion en el pedido); sin
    // cantidadesPromocion, solo la de este articulo.
    const cantPromo =
      cuentaPorFamilia(p) && cantidadesPromocion && cantidadesPromocion.has(p.ID)
        ? cantidadesPromocion.get(p.ID)
        : cantidad;
    let bonificada = false; // una bonificacion por promocion aunque varios productos coincidan
    for (const prod of p.productos || []) {
      if (!aplicaAlArticulo(prod, articulo) || !cumpleCantidad(prod, cantPromo)) continue;

      const tipo = txt(p.TIPO);
      // D descuento y B con descuento (bonificacion + descuento): el % compite con las demas reglas.
      if ((tipo === "D" || tipo === "B") && num(prod.DESCUENTO) !== null && base !== null) {
        const d = num(prod.DESCUENTO);
        const texto = tipo === "B" ? `${d}% de descuento + bonificacion` : `${d}% de descuento`;
        agregar("PROMOCION", p.ID, `${p.TITULO}: ${texto}`, base * (1 - d / 100), { descuento: d });
      } else if (tipo === "P" && num(prod.PRECIO_ESPECIAL) !== null) {
        agregar("PROMOCION", p.ID, `${p.TITULO}: precio especial`, num(prod.PRECIO_ESPECIAL));
      }
      if (tipo === "B" && !bonificada) {
        // Proporcional y por familia: por cada CANTIDAD_MIN unidades de la familia (mezclando
        // presentaciones) se regala CANTIDAD de cada articulo de FR_PROMOCION_BONIFICADO (uno o varios).
        // La bonificacion es de la PROMOCION: quien evalua varios articulos la cuenta una sola vez.
        const porCada = num(prod.CANTIDAD_MIN);
        const veces = porCada ? Math.floor(cantPromo / porCada) : 0;
        if (veces < 1) continue;
        bonificada = true;
        bonificaciones.push({
          promocionId: p.ID,
          titulo: p.TITULO,
          porCada,
          veces,
          articulos: (p.bonificados || []).map((b) => ({
            articulo: txt(b.ARTICULO),
            cantidadPorVez: num(b.CANTIDAD),
            cantidad: num(b.CANTIDAD) * veces,
          })),
        });
      }
    }
  }

  // 3) Gana el precio mas bajo; si ninguna regla baja el base, queda el base.
  //    Empate (+-0.005): gana el combinado (precio especial + %).
  candidatas.sort((a, b) => {
    if (Math.abs(a.precio - b.precio) <= 0.005) return (b.combinado ? 1 : 0) - (a.combinado ? 1 : 0);
    return a.precio - b.precio;
  });
  let reglaAplicada = null;
  let precioFinal = base === null ? null : redondear(base);
  if (candidatas.length && (precioFinal === null || candidatas[0].precio < precioFinal)) {
    reglaAplicada = candidatas[0];
    precioFinal = candidatas[0].precio;
  }
  const descuentoEfectivo = base && precioFinal !== null ? redondear(((base - precioFinal) / base) * 100) : null;
  const combinado = !!(reglaAplicada && reglaAplicada.combinado);

  return {
    precioBase: base === null ? null : redondear(base),
    precioFinal,
    descuentoEfectivo,
    precioLinea: combinado ? reglaAplicada.precioLinea : base === null ? null : redondear(base),
    descuentoMaxLinea: combinado ? reglaAplicada.descuento : descuentoEfectivo || 0,
    reglaAplicada,
    candidatas,
    bonificaciones,
  };
};

/**
 * Bonificaciones de un PEDIDO (promociones B). Con reparto, las promociones se reparten las unidades
 * vendidas: cada unidad cuenta para UNA sola promocion. Asi "por cada 2 Credelio -> 1 Drontal" (1113)
 * y "por cada 1 Credelio -> 1 Asuntol" (1114) dan 3 Credelio = 1 Drontal + 1 Asuntol (no 1 + 3).
 *
 *   1) Promos B ACTIVA 'S', vigentes en `fecha`, dirigidas (aplicaDestino) y con al menos un
 *      FR_PROMOCION_BONIFICADO. porCada = el mayor CANTIDAD_MIN de sus productos; sin porCada > 0 no cuenta.
 *   2) Orden: porCada de mayor a menor; empate, ID menor primero.
 *   3) Lo que queda empieza en las unidades vendidas de cada item. Por promocion: familia = lo que queda
 *      de los items que entran en algun producto (ALCANCE A/L/T) y cuyo BENEFICIO la permite; veces =
 *      floor(familia / porCada), con el tope de BENEFICIO ('promo:ID*N': la suma de los N de los items de
 *      la familia; si alguno de ellos no tiene tope, no hay tope). Regalo = CANTIDAD * veces de cada
 *      bonificado. Se consumen veces * porCada unidades en orden ascendente de codigo (numerico si ambos
 *      son numeros), vaciando uno antes del siguiente. Lo que sobra pasa a la siguiente promocion.
 *   Sin reparto (reparto: false) cada promocion usa su familia completa (no se consume nada).
 *
 * La app debe hacer EXACTAMENTE lo mismo (mismo orden y misma forma de consumir).
 * @param {Array<{ articulo: { articulo, linea, descripcion }, cantidad: number, beneficio?: object|null }>} items
 *   uno por articulo + BENEFICIO (beneficio interpretado con utils/beneficioFr.js -> leerBeneficio)
 * @returns {Array<{ promocionId, titulo, porCada, veces, familia: string[], articulos: [{ articulo, cantidadPorVez, cantidad }] }>}
 *   familia = codigos de los articulos vendidos que entran en la promocion (para COD_ART_RFR).
 */
const bonificacionesPedido = ({
  items = [],
  promociones = [],
  fecha = hoyISO(),
  cliente,
  rutas = [],
  tipoCliente,
  reparto = true,
}) => {
  const EPS = 1e-9;
  const candidatas = [];
  for (const p of promociones) {
    if (txt(p.TIPO) !== "B" || txt(p.ACTIVA) !== "S" || !esVigente(p, fecha)) continue;
    if (!(p.bonificados || []).length) continue;
    if (!aplicaDestino(p, { cliente, rutas, tipoCliente })) continue;
    const minimos = (p.productos || []).map((x) => num(x.CANTIDAD_MIN)).filter((m) => m > 0);
    if (!minimos.length) continue;
    candidatas.push({ p, porCada: Math.max(...minimos) });
  }
  candidatas.sort((a, b) => b.porCada - a.porCada || Number(a.p.ID) - Number(b.p.ID));

  const pool = items
    .map((it) => ({ articulo: it.articulo, beneficio: it.beneficio || null, restante: Number(it.cantidad) || 0 }))
    .filter((it) => it.restante > 0)
    .sort((a, b) => compararCodigo(a.articulo.articulo, b.articulo.articulo));

  const salida = [];
  for (const { p, porCada } of candidatas) {
    const entra = pool.filter(
      (it) => permitePromo(it.beneficio, p.ID) && (p.productos || []).some((prod) => aplicaAlArticulo(prod, it.articulo))
    );
    const familia = entra.filter((it) => it.restante > EPS);
    const total = familia.reduce((s, it) => s + it.restante, 0);
    let veces = Math.floor(total / porCada + EPS);
    const topes = familia.map((it) => topePromo(it.beneficio, p.ID));
    if (topes.length && topes.every((t) => t !== null)) veces = Math.min(veces, topes.reduce((s, t) => s + t, 0));
    if (veces < 1) continue;
    if (reparto) {
      let consumir = veces * porCada;
      for (const it of familia) {
        if (consumir <= EPS) break;
        const q = Math.min(it.restante, consumir);
        it.restante -= q;
        consumir -= q;
      }
    }
    salida.push({
      promocionId: p.ID,
      titulo: p.TITULO,
      porCada,
      veces,
      familia: [...new Set(entra.map((it) => txt(it.articulo.articulo).toUpperCase()))],
      articulos: (p.bonificados || []).map((b) => ({
        articulo: txt(b.ARTICULO),
        cantidadPorVez: num(b.CANTIDAD),
        cantidad: num(b.CANTIDAD) * veces,
      })),
    });
  }
  return salida;
};

/**
 * Carga de la BD lo necesario y calcula el precio de un articulo para un cliente.
 * Precio base: erpadmin.ARTICULO_PRECIO (mismo origen que la sync de la app) del
 * nivel del cliente (erpadmin.cliente.NIVEL_PRECIO) o del `nivelPrecio` enviado.
 * Datos del articulo (linea = CLASIFICACION_3): CINCOH.ARTICULO.
 * Tipo de cliente (promociones DESTINO K): el `tipoCliente` enviado o, si no viene,
 * erpadmin.CLIENTE_CIA.TIPO_CLI del cliente (catalogo alFAC_TIPO_CLI; CINCOH primero).
 */
const obtenerPrecioVigente = async ({
  cliente,
  articulo,
  fecha = hoyISO(),
  cantidad = 1,
  rutas = [],
  tipoCliente,
  nivelPrecio,
  moneda,
}) => {
  // Se requieren aqui para evitar dependencia circular models <-> utils.
  const { frCondicionClienteModel, frPromocionModel } = require("../models");
  const avisos = [];

  const [art] = await sequelize.query(
    `SELECT ARTICULO, DESCRIPCION, CLASIFICACION_3 FROM CINCOH.ARTICULO WHERE ARTICULO = :articulo`,
    { replacements: { articulo }, type: QueryTypes.SELECT }
  );
  if (!art) return { error: `El articulo ${articulo} no existe` };

  let nivel = txt(nivelPrecio);
  if (!nivel && cliente) {
    const [cli] = await sequelize.query(
      `SELECT TOP 1 NIVEL_PRECIO FROM COAGRO2.erpadmin.cliente
        WHERE COD_CLT = :cliente AND NIVEL_PRECIO IS NOT NULL`,
      { replacements: { cliente }, type: QueryTypes.SELECT }
    );
    nivel = cli ? txt(cli.NIVEL_PRECIO) : "";
    if (!nivel) avisos.push(`El cliente ${cliente} no tiene nivel de precio; no hay precio base.`);
  }

  let tipo = txt(tipoCliente);
  if (!tipo && cliente) {
    const [cia] = await sequelize.query(
      `SELECT TOP 1 LTRIM(RTRIM(TIPO_CLI)) AS TIPO_CLI FROM COAGRO2.erpadmin.CLIENTE_CIA
        WHERE COD_CLT = :cliente
        ORDER BY CASE WHEN COD_CIA = 'CINCOH' THEN 0 ELSE 1 END, COD_CIA`,
      { replacements: { cliente }, type: QueryTypes.SELECT }
    );
    tipo = cia ? txt(cia.TIPO_CLI) : "";
  }

  let precioBase = null;
  if (nivel) {
    // Misma seleccion que la app y que la validacion del envio (utils/precioListaFr.js).
    const filas = await cargarPreciosLista([art.ARTICULO], [nivel]);
    precioBase = precioListaDe(filas, { articulo: art.ARTICULO, nivel, moneda, fecha });
    if (precioBase === null) {
      avisos.push(`El articulo ${articulo} no tiene precio vigente el ${fecha} en el nivel ${nivel}.`);
    }
  }

  const vigenteWhere = {
    ACTIVA: "S",
    FECHA_INICIO: { [Op.lte]: fecha },
  };

  const condiciones = cliente
    ? await frCondicionClienteModel.findAll({
        where: { ...vigenteWhere, CLIENTE: cliente, [Op.or]: [{ FECHA_FIN: null }, { FECHA_FIN: { [Op.gte]: fecha } }] },
        raw: true,
      })
    : [];

  const promociones = (
    await frPromocionModel.findAll({
      where: { ...vigenteWhere, FECHA_FIN: { [Op.gte]: fecha } },
      include: [{ association: "productos" }, { association: "destinos" }, { association: "bonificados" }],
    })
  ).map((p) => p.get({ plain: true }));

  const resultado = calcularPrecio({
    precioBase,
    articulo: { articulo: art.ARTICULO, linea: art.CLASIFICACION_3, descripcion: art.DESCRIPCION },
    cantidad,
    fecha,
    cliente,
    rutas,
    tipoCliente: tipo || undefined,
    condiciones,
    promociones,
  });

  return {
    cliente: cliente || null,
    articulo: art.ARTICULO,
    descripcion: art.DESCRIPCION,
    linea: art.CLASIFICACION_3,
    nivelPrecio: nivel || null,
    tipoCliente: tipo || null,
    fecha,
    cantidad,
    ...resultado,
    avisos,
  };
};

module.exports = {
  calcularPrecio,
  cantidadesPorPromocion,
  cuentaPorFamilia,
  bonificacionesPedido,
  obtenerPrecioVigente,
  aplicaAlArticulo,
  aplicaDestino,
  esVigente,
  hoyISO,
};
