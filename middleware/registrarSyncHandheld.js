const { QueryTypes } = require("sequelize");
const { sequelize } = require("../config/mssql");

/**
 * Registra en erpadmin.FR_HANDHELD_ESTADO (docs/fr-equipo-supervisor.sql) cuando una handheld
 * sincroniza: lo usan el tablero y la gestion de dispositivos del Ruteo Supervisor.
 *
 * Va en routes/fr/sync.js despues de mobileSession + checkRol + conHandheld (req.mobile.handheld ya
 * resuelto). Registra solo respuestas exitosas (HTTP 2xx y body sin success: false):
 *   - POST /fr/sync/enviar -> ULT_ENVIO
 *   - cualquier GET        -> ULT_DESCARGA (como maximo una escritura cada INTERVALO_MS por handheld:
 *                             una sincronizacion completa son ~30 GET seguidos)
 * VERSION_APP sale del header X-App-Version (version del paquete JS que manda la app; la version
 * nativa no cambia con las publicaciones OTA). Sin header se conserva la ultima conocida.
 *
 * Nunca afecta la sincronizacion: se escribe despues de responder y los errores solo se registran
 * en consola (por ejemplo si la tabla aun no existe).
 */
const INTERVALO_MS = 60 * 1000;
const VERSION_MAX = 20;
const ultimaDescarga = new Map(); // handheld -> { ms, version } de la ultima escritura de ULT_DESCARGA

const txt = (v) => (v === undefined || v === null ? "" : String(v).trim());

const guardar = ({ handheld, envio, version, usuarioId }) =>
  sequelize.query(
    `MERGE COAGRO2.erpadmin.FR_HANDHELD_ESTADO WITH (HOLDLOCK) AS T
     USING (SELECT :handheld AS HANDHELD) AS S ON T.HANDHELD = S.HANDHELD
     WHEN MATCHED THEN UPDATE SET
          ULT_DESCARGA = CASE WHEN :envio = 0 THEN GETDATE() ELSE T.ULT_DESCARGA END,
          ULT_ENVIO    = CASE WHEN :envio = 1 THEN GETDATE() ELSE T.ULT_ENVIO END,
          VERSION_APP  = ISNULL(:version, T.VERSION_APP),
          USUARIO_ID   = ISNULL(:usuarioId, T.USUARIO_ID)
     WHEN NOT MATCHED THEN INSERT (HANDHELD, ULT_DESCARGA, ULT_ENVIO, VERSION_APP, USUARIO_ID)
          VALUES (:handheld,
                  CASE WHEN :envio = 0 THEN GETDATE() END,
                  CASE WHEN :envio = 1 THEN GETDATE() END,
                  :version, :usuarioId);`,
    {
      replacements: { handheld, envio: envio ? 1 : 0, version, usuarioId },
      type: QueryTypes.UPDATE,
    }
  );

const registrarSyncHandheld = (req, res, next) => {
  const handheld = txt(req.mobile && req.mobile.handheld && req.mobile.handheld.HANDHELD);
  if (!handheld) return next();

  const envio = req.method === "POST";
  const version = txt(req.get("X-App-Version")).slice(0, VERSION_MAX) || null;
  const usuario = req.mobile.usuario || {};
  const usuarioId = usuario.usuario_id != null ? Number(usuario.usuario_id) : null;

  // Se mira el body que manda el controller para saber si la sincronizacion salio bien.
  let exito = true;
  const send = res.send.bind(res);
  res.send = (body) => {
    if (body && typeof body === "object" && !Buffer.isBuffer(body) && body.success === false) exito = false;
    return send(body);
  };

  res.on("finish", () => {
    if (!exito || res.statusCode < 200 || res.statusCode >= 300) return;
    if (!envio) {
      const ahora = Date.now();
      const previa = ultimaDescarga.get(handheld);
      // Escrito hace poco y sin cambio de version: no se vuelve a escribir.
      const versionNueva = version && (!previa || previa.version !== version);
      if (previa && ahora - previa.ms < INTERVALO_MS && !versionNueva) return;
      ultimaDescarga.set(handheld, { ms: ahora, version: version || (previa && previa.version) || null });
    }
    guardar({ handheld, envio, version, usuarioId }).catch((error) => {
      console.log(`No se pudo registrar la sincronizacion de la handheld ${handheld}:`, error.message);
    });
  });

  next();
};

module.exports = registrarSyncHandheld;
