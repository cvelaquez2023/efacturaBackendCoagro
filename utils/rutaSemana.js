//
// Ruteo Supervisor - Fase 3: semana del mes en que se visita cada ruta (rutas por semana SEM1..SEM4).
// Tabla nueva erpadmin.FR_RUTA_SEMANA (docs/fr-planificacion.sql): RUTA + SEMANA (1..4), una fila por
// semana. Regla: semana del mes = ((dia - 1) / 7) + 1 y la 5a (dias 29-31) cuenta como la 4.
// Ruta SIN filas = se visita todas las semanas. Sin la tabla = todas las rutas todas las semanas.
// Cache de 60 s.

const { QueryTypes } = require("sequelize");
const { sequelize } = require("../config/mssql");

const CACHE_MS = 60 * 1000;
let cache = null;
let cacheHasta = 0;

// 'YYYY-MM-DD' -> 1..4
const semanaDelMes = (fecha) => Math.min(Math.floor((Number(String(fecha).slice(8, 10)) - 1) / 7) + 1, 4);

/** @returns {Promise<Map<string, number[]>>} RUTA (mayusculas) -> semanas */
const semanasPorRuta = async () => {
  if (cache && Date.now() < cacheHasta) return cache;
  const mapa = new Map();
  try {
    const filas = await sequelize.query(
      "SELECT LTRIM(RTRIM(RUTA)) AS RUTA, SEMANA FROM COAGRO2.erpadmin.FR_RUTA_SEMANA ORDER BY RUTA, SEMANA",
      { type: QueryTypes.SELECT }
    );
    for (const f of filas) {
      const k = f.RUTA.toUpperCase();
      if (!mapa.has(k)) mapa.set(k, []);
      mapa.get(k).push(Number(f.SEMANA));
    }
  } catch (error) {
    // 208 = la tabla no existe todavia: todas las rutas todas las semanas.
    if (!(error.parent && error.parent.number === 208)) throw error;
  }
  cache = mapa;
  cacheHasta = Date.now() + CACHE_MS;
  return mapa;
};

// true si la ruta se visita en la semana de `fecha` (o no tiene semanas definidas).
const rutaEnSemana = (semanas, ruta, fecha) => {
  const s = semanas.get(String(ruta).trim().toUpperCase());
  return !s || !s.length || s.includes(semanaDelMes(fecha));
};

const limpiarCacheSemanas = () => {
  cache = null;
};

module.exports = { semanaDelMes, semanasPorRuta, rutaEnSemana, limpiarCacheSemanas };
