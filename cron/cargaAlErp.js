const cron = require("node-cron");
const { sequelize } = require("../config/mssql");
const logger = require("../utils/logger");
const { notifyError } = require("../utils/errorNotifier");

const TIMEZONE = "America/El_Salvador";
const LOG_META = { controller: "cron", action: "cargaAlErp" };

let isRunning = false;

const ejecutarCargaAlErp = async () => {
  if (isRunning) {
    logger.info("Cron cargaAlErp anterior aun ejecutandose, saltando...", LOG_META);
    return;
  }

  isRunning = true;
  const startTime = Date.now();

  try {
    logger.info("Ejecutando COAGRO2.[erpadmin].[CargaAlERP]", LOG_META);
    await sequelize.query("EXEC COAGRO2.[erpadmin].[CargaAlERP]");
    const elapsed = ((Date.now() - startTime) / 1000).toFixed(2);
    logger.info(`Cron cargaAlErp completado en ${elapsed}s`, LOG_META);
  } catch (error) {
    logger.error(`Error en cron cargaAlErp: ${error.message}`, { ...LOG_META, stack: error.stack });
    await notifyError("cron", "cargaAlErp", error);
  } finally {
    isRunning = false;
  }
};

const startCronCargaAlErp = () => {
  if (process.env.CRON_CARGA_ERP !== "true") {
    logger.info("Cron cargaAlErp desactivado por variable de entorno CRON_CARGA_ERP", { controller: "cron", action: "startCron" });
    return;
  }

  // Lunes a viernes, cada 5 minutos de 07:00 a 17:55
  cron.schedule("*/5 7-17 * * 1-5", ejecutarCargaAlErp, { timezone: TIMEZONE });
  // Ultima ejecucion del dia a las 18:00
  cron.schedule("0 18 * * 1-5", ejecutarCargaAlErp, { timezone: TIMEZONE });

  logger.info("Cron cargaAlErp iniciado - cada 5 min, L-V de 07:00 a 18:00", { controller: "cron", action: "startCron" });
};

module.exports = { startCronCargaAlErp, ejecutarCargaAlErp };
