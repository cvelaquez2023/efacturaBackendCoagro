//
// Umbrales del Ruteo Supervisor (mapa y alertas). Tabla erpadmin.FR_PARAMETRO_SUPERVISOR
// (docs/fr-parametro-supervisor.sql). Si la tabla aun no existe o falta una clave, se usa el valor
// por defecto de abajo. Valores numericos; uno invalido en la tabla tambien cae al defecto.
// Cache de 60 s para no consultar la tabla en cada request.

const { QueryTypes } = require("sequelize");
const { sequelize } = require("../config/mssql");

const DEFECTOS = {
  METROS_FUERA_UBICACION: 300,
  DIAS_CLIENTE_DESATENDIDO: 30,
  HORAS_SIN_SINCRONIZAR: 3,
  HORA_INICIO_LABORAL: 7,
  HORA_FIN_LABORAL: 18,
  MARGEN_MINIMO: 20,
  // Fase 3 - metas: proyeccion al cierre por debajo de este % = en riesgo (ROJO); entre este y 100 = NARANJA.
  PORC_META_RIESGO: 80,
};
const CACHE_MS = 60 * 1000;
let cache = null;
let cacheHasta = 0;

/** @returns {Promise<typeof DEFECTOS>} */
const parametrosSupervisor = async () => {
  if (cache && Date.now() < cacheHasta) return cache;
  const valores = { ...DEFECTOS };
  try {
    const filas = await sequelize.query(
      "SELECT LTRIM(RTRIM(CLAVE)) AS CLAVE, LTRIM(RTRIM(VALOR)) AS VALOR FROM COAGRO2.erpadmin.FR_PARAMETRO_SUPERVISOR",
      { type: QueryTypes.SELECT }
    );
    for (const f of filas) {
      const clave = String(f.CLAVE).toUpperCase();
      const n = Number(f.VALOR);
      if (clave in DEFECTOS && f.VALOR !== "" && Number.isFinite(n)) valores[clave] = n;
    }
  } catch (error) {
    // 208 = la tabla no existe todavia: se trabaja con los valores por defecto.
    if (!(error.parent && error.parent.number === 208)) throw error;
  }
  cache = valores;
  cacheHasta = Date.now() + CACHE_MS;
  return valores;
};

module.exports = { parametrosSupervisor, DEFECTOS_SUPERVISOR: DEFECTOS };
