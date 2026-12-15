//
// Estado de sincronizacion de handhelds para el Ruteo Supervisor (tablero y dispositivos).
// Lee erpadmin.FR_HANDHELD_ESTADO (lo llena middleware/registrarSyncHandheld).
//
// ULT_CONTACTO = la mas reciente entre ULT_DESCARGA y ULT_ENVIO. Semaforo (solo tiene sentido "hoy",
// la tabla guarda unicamente el ultimo contacto):
//   AL_DIA           contacto hace <= MINUTOS_AL_DIA minutos
//   ATRASADA         contacto hoy, pero hace mas de MINUTOS_AL_DIA
//   SIN_SINCRONIZAR  sin contacto hoy (o nunca)
// Fechas como texto 'YYYY-MM-DD HH:MM:SS' (hora del servidor SQL).

const { QueryTypes } = require("sequelize");
const { sequelize } = require("../config/mssql");

const MINUTOS_AL_DIA = 60;
const ORDEN_SEMAFORO = { AL_DIA: 0, ATRASADA: 1, SIN_SINCRONIZAR: 2 };

/**
 * @param {string[]} handhelds
 * @returns {Promise<Map<string, { HANDHELD, ULT_DESCARGA, ULT_ENVIO, ULT_CONTACTO, VERSION_APP, USUARIO_ID,
 *   USUARIO_EMAIL, USUARIO_NOMBRES, MINUTOS_DESDE_CONTACTO, SEMAFORO }>>}  Incluye las que nunca sincronizaron.
 */
const estadoHandhelds = async (handhelds) => {
  const mapa = new Map();
  if (!handhelds.length) return mapa;

  const filas = await sequelize.query(
    `SELECT LTRIM(RTRIM(S.HANDHELD)) AS HANDHELD,
            CONVERT(varchar(19), S.ULT_DESCARGA, 120) AS ULT_DESCARGA,
            CONVERT(varchar(19), S.ULT_ENVIO, 120) AS ULT_ENVIO,
            CONVERT(varchar(19), C.ULT_CONTACTO, 120) AS ULT_CONTACTO,
            S.VERSION_APP, S.USUARIO_ID, U.email AS USUARIO_EMAIL, U.nombres AS USUARIO_NOMBRES,
            DATEDIFF(minute, C.ULT_CONTACTO, GETDATE()) AS MINUTOS_DESDE_CONTACTO,
            CASE WHEN CAST(C.ULT_CONTACTO AS date) = CAST(GETDATE() AS date) THEN 1 ELSE 0 END AS CONTACTO_HOY
       FROM COAGRO2.erpadmin.FR_HANDHELD_ESTADO S
       CROSS APPLY (SELECT CASE WHEN S.ULT_ENVIO IS NULL OR S.ULT_DESCARGA >= S.ULT_ENVIO
                                THEN ISNULL(S.ULT_DESCARGA, S.ULT_ENVIO) ELSE S.ULT_ENVIO END AS ULT_CONTACTO) C
       LEFT JOIN dte.dbo.usuario U ON U.usuario_id = S.USUARIO_ID
      WHERE S.HANDHELD IN (:handhelds)`,
    { replacements: { handhelds }, type: QueryTypes.SELECT }
  );
  const porHandheld = new Map(filas.map((f) => [f.HANDHELD, f]));

  for (const hh of handhelds) {
    const f = porHandheld.get(hh);
    if (!f) {
      mapa.set(hh, {
        HANDHELD: hh, ULT_DESCARGA: null, ULT_ENVIO: null, ULT_CONTACTO: null, VERSION_APP: null,
        USUARIO_ID: null, USUARIO_EMAIL: null, USUARIO_NOMBRES: null,
        MINUTOS_DESDE_CONTACTO: null, SEMAFORO: "SIN_SINCRONIZAR",
      });
      continue;
    }
    const { CONTACTO_HOY, ...resto } = f;
    let SEMAFORO = "SIN_SINCRONIZAR";
    if (CONTACTO_HOY) SEMAFORO = f.MINUTOS_DESDE_CONTACTO <= MINUTOS_AL_DIA ? "AL_DIA" : "ATRASADA";
    mapa.set(hh, { ...resto, SEMAFORO });
  }
  return mapa;
};

// El peor semaforo de una lista (null si la lista esta vacia o todos son null).
const peorSemaforo = (semaforos) =>
  semaforos
    .filter(Boolean)
    .reduce((peor, s) => (peor === null || ORDEN_SEMAFORO[s] > ORDEN_SEMAFORO[peor] ? s : peor), null);

module.exports = { estadoHandhelds, peorSemaforo, MINUTOS_AL_DIA };
