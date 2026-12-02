const cron = require("node-cron");
const { sequelize } = require("../config/mssql");
const logger = require("../utils/logger");
const { notifyError } = require("../utils/errorNotifier");

const TIMEZONE = "America/El_Salvador";
const LOG_META = { controller: "cron", action: "cargaAlMovil" };

let isRunning = false;

const ejecutarCargaAlMovil = async () => {
  if (isRunning) {
    logger.info("Cron cargaAlMovil anterior aun ejecutandose, saltando...", LOG_META);
    return;
  }

  isRunning = true;
  const startTime = Date.now();

  try {
    logger.info("Ejecutando COAGRO2.[erpadmin].[CargaAlMovil]", LOG_META);
    await sequelize.query("EXEC COAGRO2.[erpadmin].[CargaAlMovil]");
    const elapsed = ((Date.now() - startTime) / 1000).toFixed(2);
    logger.info(`Cron cargaAlMovil completado en ${elapsed}s`, LOG_META);
  } catch (error) {
    logger.error(`Error en cron cargaAlMovil: ${error.message}`, { ...LOG_META, stack: error.stack });
    await notifyError("cron", "cargaAlMovil", error);
  } finally {
    isRunning = false;
  }
};

const startCronCargaAlMovil = () => {
  if (process.env.CRON_CARGA_MOVIL !== "true") {
    logger.info("Cron cargaAlMovil desactivado por variable de entorno CRON_CARGA_MOVIL", { controller: "cron", action: "startCron" });
    return;
  }

  // Lunes a viernes a las 06:00, 12:00 y 17:00
  cron.schedule("0 6,12,17 * * 1-5", ejecutarCargaAlMovil, { timezone: TIMEZONE });

  logger.info("Cron cargaAlMovil iniciado - L-V a las 06:00, 12:00 y 17:00", { controller: "cron", action: "startCron" });
};

module.exports = { startCronCargaAlMovil, ejecutarCargaAlMovil };
