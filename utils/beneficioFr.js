//
// BENEFICIO de una linea COMPRADA de pedido / cotizacion (POST /fr/sync/enviar). Opcional y retrocompatible:
// la app lo manda cuando el vendedor elige que beneficio usa la linea. No se guarda (alFAC_DET_PED no tiene
// la columna y no se agregan columnas): solo se usa al validar.
//   null / ausente            -> automatico: todas las fuentes, como siempre.
//   'cliente'                 -> solo descuento del cliente (DESCUENTO_CLIART; CLIENTE_CIA.DESCUENTO si no hay).
//   'condicion'               -> solo FR_CONDICION_CLIENTE (incluye su precio especial).
//   'ninguno'                 -> sin descuento ni promocion (precio de lista, % 0, no cuenta para regalos).
//   'promo:<ID>'              -> solo esa promocion, sin tope de veces.
//   'promo:<ID>*<N>,<ID>*<N>' -> esas promociones, cada una con un TOPE de N veces de regalo (ej.
//                                'promo:1013*1,1014*2'). Sin '*N' = sin tope.
// Las unidades de una linea con BENEFICIO solo cuentan para los regalos de las promociones que nombra.
// Funciones puras (sin BD).

const txt = (v) => (v === undefined || v === null ? "" : String(v).trim());

/** @returns {{ ok: boolean, valor: null | { tipo: string, promos?: Map<number, number|null> } }} */
const leerBeneficio = (v) => {
  const s = txt(v);
  if (!s) return { ok: true, valor: null };
  const bajo = s.toLowerCase();
  if (["cliente", "condicion", "ninguno"].includes(bajo)) return { ok: true, valor: { tipo: bajo } };
  const m = /^promo:(.+)$/i.exec(s);
  if (!m) return { ok: false, valor: null };
  const promos = new Map();
  for (const parte of m[1].split(",")) {
    const r = /^\s*(\d+)\s*(?:\*\s*(\d+)\s*)?$/.exec(parte);
    if (!r) return { ok: false, valor: null };
    const id = Number(r[1]);
    if (promos.has(id)) return { ok: false, valor: null };
    promos.set(id, r[2] === undefined ? null : Number(r[2]));
  }
  return { ok: true, valor: { tipo: "promo", promos } };
};

// Valor ya interpretado; un BENEFICIO mal formado se trata como automatico (el envio lo rechaza aparte).
const beneficioDe = (linea) => leerBeneficio(linea && linea.BENEFICIO).valor;

const permitePromo = (b, id) => !b || (b.tipo === "promo" && b.promos.has(Number(id)));
const permiteCondicion = (b) => !b || b.tipo === "condicion";
const permiteCliente = (b) => !b || b.tipo === "cliente";
const permiteGeneral = (b) => !b || b.tipo !== "ninguno";
// Tope de veces de la promocion para la linea: null = sin tope.
const topePromo = (b, id) => (b && b.tipo === "promo" ? (b.promos.get(Number(id)) ?? null) : null);

// Orden de codigos de articulo: numerico si ambos son numeros; si no, por texto (ordinal).
const compararCodigo = (a, b) => {
  const x = txt(a).toUpperCase();
  const y = txt(b).toUpperCase();
  if (/^\d+$/.test(x) && /^\d+$/.test(y) && Number(x) !== Number(y)) return Number(x) - Number(y);
  return x < y ? -1 : x > y ? 1 : 0;
};

module.exports = {
  leerBeneficio,
  beneficioDe,
  permitePromo,
  permiteCondicion,
  permiteCliente,
  permiteGeneral,
  topePromo,
  compararCodigo,
};
