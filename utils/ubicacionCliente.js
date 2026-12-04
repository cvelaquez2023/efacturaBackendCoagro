//
// Escritura de erpadmin.CLIENTE_UBICACION (llave RUTA + CLIENTE), compartida por:
//   - la app:  POST /fr/sync/enviar (arreglo `ubicaciones`, controllers/fr/syncEnviar.js)
//   - la web:  POST /fr/clienteUbicacion y PUT /fr/clienteUbicacion/:ruta/:cliente
//
// FECHA_ACT (datetime, docs/fr-cliente-ubicacion-fecha.sql) guarda cuando se tomo/corrigio la
// coordenada. Si la columna todavia no existe en la BD se escribe sin ella, para que publicar el
// backend antes de correr el script no rompa la sincronizacion. La revision se hace una vez por
// proceso (si da "no existe" se vuelve a revisar a los 5 minutos).

const { QueryTypes } = require("sequelize");
const { sequelize } = require("../config/mssql");

let fechaActCache = null; // { existe, en }
const REVISAR_CADA_MS = 5 * 60 * 1000;

const tieneFechaAct = async () => {
  if (fechaActCache && (fechaActCache.existe || Date.now() - fechaActCache.en < REVISAR_CADA_MS)) {
    return fechaActCache.existe;
  }
  const [r] = await sequelize.query(
    `SELECT COL_LENGTH('COAGRO2.erpadmin.CLIENTE_UBICACION', 'FECHA_ACT') AS L`,
    { type: QueryTypes.SELECT }
  );
  fechaActCache = { existe: !!(r && r.L), en: Date.now() };
  return fechaActCache.existe;
};

/**
 * Inserta o actualiza la ubicacion. Con soloActualizar no inserta.
 * @returns {Promise<"insertado"|"actualizado"|null>} null si soloActualizar y no existia.
 */
const guardarUbicacion = async ({ RUTA, CLIENTE, LATITUD, LONGITUD, ALTITUD }, { soloActualizar = false, transaction } = {}) => {
  const conFecha = await tieneFechaAct();
  const setFecha = conFecha ? ", FECHA_ACT = GETDATE()" : "";
  const replacements = {
    RUTA,
    CLIENTE,
    LATITUD: LATITUD ?? null,
    LONGITUD: LONGITUD ?? null,
    ALTITUD: ALTITUD ?? null,
  };

  if (soloActualizar) {
    const [, filas] = await sequelize.query(
      `UPDATE COAGRO2.erpadmin.CLIENTE_UBICACION
          SET LATITUD = :LATITUD, LONGITUD = :LONGITUD, ALTITUD = :ALTITUD${setFecha}
        WHERE RUTA = :RUTA AND CLIENTE = :CLIENTE`,
      { replacements, transaction }
    );
    return filas ? "actualizado" : null;
  }

  const [r] = await sequelize.query(
    `MERGE COAGRO2.erpadmin.CLIENTE_UBICACION AS T
     USING (SELECT :RUTA AS RUTA, :CLIENTE AS CLIENTE) AS S
        ON T.RUTA = S.RUTA AND T.CLIENTE = S.CLIENTE
      WHEN MATCHED THEN UPDATE SET LATITUD = :LATITUD, LONGITUD = :LONGITUD, ALTITUD = :ALTITUD${setFecha}
      WHEN NOT MATCHED THEN INSERT (RUTA, CLIENTE, LATITUD, LONGITUD, ALTITUD${conFecha ? ", FECHA_ACT" : ""})
           VALUES (:RUTA, :CLIENTE, :LATITUD, :LONGITUD, :ALTITUD${conFecha ? ", GETDATE()" : ""})
    OUTPUT $action AS ACCION;`,
    { replacements, type: QueryTypes.SELECT, transaction }
  );
  return r && r.ACCION === "INSERT" ? "insertado" : "actualizado";
};

module.exports = { guardarUbicacion, tieneFechaAct };
