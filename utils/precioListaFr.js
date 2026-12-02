//
// Precio de LISTA de un articulo en un nivel de precio, con la MISMA seleccion que la app movil
// (facturacionRuteoMobile: repositories/articulos.js -> getArticulosPedido). Lo usan la web
// (utils/precioFr.js -> obtenerPrecioVigente, /fr/precioVigente) y la validacion de POST /fr/sync/enviar
// (utils/topeDescuento.js). Es la unica regla de seleccion: no repetirla en otro lado.
//
// Sobre las filas de erpadmin.ARTICULO_PRECIO del articulo:
//   WHERE NIVEL_PRECIO = nivel
//     AND (FECHA_INICIO_VERSION_ARTICULO null o fecha(inicio) <= fecha)
//     AND (FECHA_FINAL_VERSION_ARTICULO  null o fecha(final)  >= fecha)
//   ORDER BY (MONEDA = moneda) DESC, FECHA_INICIO_VERSION_ARTICULO DESC (null al final),
//            VERSION DESC, VERSION_ARTICULO DESC   (este ultimo desempate la app no lo define)
//   -> la primera.
// - Las fechas se comparan solo como 'YYYY-MM-DD' (primeros 10 caracteres). El orden por
//   FECHA_INICIO usa fecha y hora ('YYYY-MM-DD HH:MM:SS').
// - Sin moneda (p. ej. la web sin ?moneda=) no hay preferencia de moneda.
// - Filas: las mismas que la app recibe de GET /fr/sync/articulos, que manda TODAS las filas de
//   ARTICULO_PRECIO de los articulos de los grupos de la handheld (sin filtro de nivel, moneda,
//   fecha ni compania). El filtro por grupo solo decide si el articulo existe para la app, no que fila
//   de precio se elige; por eso aqui no se aplica.

const { QueryTypes } = require("sequelize");
const { sequelize } = require("../config/mssql");

const txt = (v) => (v === undefined || v === null ? "" : String(v).trim());
const norm = (v) => txt(v).toUpperCase();
const dia = (v) => (txt(v) ? txt(v).slice(0, 10) : "");

/**
 * Elige la fila de precio (pura, sin BD).
 * @param {Array<{ NIVEL_PRECIO, MONEDA, PRECIO, VERSION, VERSION_ARTICULO, FECHA_INICIO, FECHA_FINAL }>} filas
 *   filas de ARTICULO_PRECIO de UN articulo; FECHA_* como 'YYYY-MM-DD HH:MM:SS' o null.
 * @param {{ nivel: string, moneda?: string, fecha: string }} p   fecha 'YYYY-MM-DD'
 * @returns {object|null} la fila elegida o null si no hay precio.
 */
const elegirPrecioLista = (filas, { nivel, moneda, fecha }) => {
  const f = dia(fecha);
  const mon = norm(moneda);
  const candidatas = (filas || []).filter(
    (r) =>
      norm(r.NIVEL_PRECIO) === norm(nivel) &&
      (!dia(r.FECHA_INICIO) || dia(r.FECHA_INICIO) <= f) &&
      (!dia(r.FECHA_FINAL) || dia(r.FECHA_FINAL) >= f)
  );
  if (!candidatas.length) return null;
  const desc = (a, b) => (a === b ? 0 : a > b ? -1 : 1);
  candidatas.sort((a, b) => {
    const ma = mon && norm(a.MONEDA) === mon ? 1 : 0;
    const mb = mon && norm(b.MONEDA) === mon ? 1 : 0;
    if (ma !== mb) return mb - ma;
    // FECHA_INICIO DESC con null al final (como SQLite en la app).
    const ia = txt(a.FECHA_INICIO);
    const ib = txt(b.FECHA_INICIO);
    if (ia !== ib) return !ia ? 1 : !ib ? -1 : desc(ia, ib);
    const v = desc(Number(a.VERSION) || 0, Number(b.VERSION) || 0);
    return v || desc(Number(a.VERSION_ARTICULO) || 0, Number(b.VERSION_ARTICULO) || 0);
  });
  return candidatas[0];
};

/**
 * Carga de la BD las filas de ARTICULO_PRECIO de los articulos y niveles pedidos.
 * @returns {Promise<Map<string, object[]>>} clave `${ARTICULO}|${NIVEL_PRECIO}` (mayusculas) -> filas.
 */
const cargarPreciosLista = async (articulos, niveles) => {
  const arts = [...new Set((articulos || []).map(txt).filter(Boolean))];
  const nivs = [...new Set((niveles || []).map(txt).filter(Boolean))];
  const mapa = new Map();
  if (!arts.length || !nivs.length) return mapa;
  const tamano = Math.max(1, 1500 - nivs.length);
  for (let i = 0; i < arts.length; i += tamano) {
    const filas = await sequelize.query(
      `SELECT LTRIM(RTRIM(ARTICULO)) AS ARTICULO, LTRIM(RTRIM(NIVEL_PRECIO)) AS NIVEL_PRECIO,
              LTRIM(RTRIM(MONEDA)) AS MONEDA, CAST(PRECIO AS float) AS PRECIO, VERSION, VERSION_ARTICULO,
              CONVERT(varchar(19), FECHA_INICIO_VERSION_ARTICULO, 120) AS FECHA_INICIO,
              CONVERT(varchar(19), FECHA_FINAL_VERSION_ARTICULO, 120) AS FECHA_FINAL
         FROM COAGRO2.erpadmin.ARTICULO_PRECIO
        WHERE ARTICULO IN (:lote) AND NIVEL_PRECIO IN (:nivs)`,
      { replacements: { lote: arts.slice(i, i + tamano), nivs }, type: QueryTypes.SELECT }
    );
    for (const f of filas) {
      const k = `${norm(f.ARTICULO)}|${norm(f.NIVEL_PRECIO)}`;
      if (!mapa.has(k)) mapa.set(k, []);
      mapa.get(k).push(f);
    }
  }
  return mapa;
};

/**
 * Precio de lista de un articulo (con las filas ya cargadas por cargarPreciosLista).
 * @returns {number|null}
 */
const precioListaDe = (mapa, { articulo, nivel, moneda, fecha }) => {
  const fila = elegirPrecioLista(mapa.get(`${norm(articulo)}|${norm(nivel)}`), { nivel, moneda, fecha });
  return fila ? Number(fila.PRECIO) : null;
};

module.exports = { elegirPrecioLista, cargarPreciosLista, precioListaDe };
