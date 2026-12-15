//
// Ruteo Supervisor - Fase 1b: pedidos con descuento sobre el tope pendientes de aprobacion.
// Tablas NUEVAS (docs/fr-pedido-pendiente.sql): FR_PEDIDO_PENDIENTE (+ _LINEA). No se toca nada existente:
// el pedido pendiente NO entra a alFAC_ENC_PED hasta que se aprueba (CargaAlERP no cambia).
//
// Bandera: FR_DESCUENTO_APROBACION (default S = activa; N la apaga). Aunque este activa, sin la tabla el
// enviar se comporta como antes. La existencia de la tabla se cachea: si existe, para siempre; si no,
// se vuelve a mirar cada 60 s (asi se activa sola al correr el script, sin reiniciar).

const { QueryTypes } = require("sequelize");
const { sequelize } = require("../config/mssql");

const TABLA = "COAGRO2.erpadmin.FR_PEDIDO_PENDIENTE";
const TABLA_LINEA = "COAGRO2.erpadmin.FR_PEDIDO_PENDIENTE_LINEA";
const ESTADOS = { P: "PENDIENTE", S: "APROBADO", N: "RECHAZADO" };
const FALTA_SCRIPT =
  "Falta crear FR_PEDIDO_PENDIENTE en la base (docs/fr-pedido-pendiente.sql): la aprobacion de descuentos esta apagada";

let existe = false;
let revisado = 0;
const tieneTablaPendiente = async () => {
  if (existe || Date.now() - revisado < 60 * 1000) return existe;
  const [r] = await sequelize.query(`SELECT OBJECT_ID('${TABLA}', 'U') AS ID`, { type: QueryTypes.SELECT });
  existe = Boolean(r && r.ID);
  revisado = Date.now();
  return existe;
};

const banderaActiva = () => String(process.env.FR_DESCUENTO_APROBACION || "S").trim().toUpperCase() !== "N";

// true = un % sobre el tope deja el pedido pendiente en vez de rechazarlo.
const aprobacionDescuentoActiva = async () => banderaActiva() && (await tieneTablaPendiente());

const txt = (v) => (v === undefined || v === null ? "" : String(v).trim());
const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const fechaONull = (v) => (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(txt(v)) ? txt(v) : null);

// Pendiente por COD_CIA + NUM_PED (con UPDLOCK si va en transaccion). null si no hay o no existe la tabla.
const buscarPendiente = async (COD_CIA, NUM_PED, transaction) => {
  if (!(await tieneTablaPendiente())) return null;
  const [p] = await sequelize.query(
    `SELECT ID, LTRIM(RTRIM(COD_ZON)) AS COD_ZON, LTRIM(RTRIM(COD_CLT)) AS COD_CLT, TIP_DOC, ESTADO,
            CONVERT(varchar(19), HOR_INI, 120) AS HOR_INI
       FROM ${TABLA} ${transaction ? "WITH (UPDLOCK, HOLDLOCK)" : ""}
      WHERE COD_CIA = :COD_CIA AND NUM_PED = :NUM_PED`,
    { replacements: { COD_CIA, NUM_PED }, type: QueryTypes.SELECT, transaction }
  );
  return p || null;
};

// Guarda el pedido tal como lo mando la app + la foto de las lineas sobre el tope. Devuelve el ID.
const guardarPendiente = async ({ enc, lineas, llave, handheld, sobreTope }, transaction) => {
  const exceso = sobreTope.reduce((s, l) => s + l.EXCESO_MONTO, 0);
  const [r] = await sequelize.query(
    `INSERT INTO ${TABLA}
       (COD_CIA, NUM_PED, COD_ZON, COD_CLT, TIP_DOC, HANDHELD, HOR_INI, FEC_PED, MON_CIV, MON_SIV, EXCESO_MONTO, DATOS)
     OUTPUT INSERTED.ID
     VALUES (:COD_CIA, :NUM_PED, :COD_ZON, :COD_CLT, :TIP_DOC, :HANDHELD,
             CONVERT(datetime, :HOR_INI, 120), CONVERT(datetime, :FEC_PED, 120), :MON_CIV, :MON_SIV, :EXCESO, :DATOS)`,
    {
      replacements: {
        ...llave,
        COD_CLT: txt(enc.COD_CLT),
        HANDHELD: handheld || null,
        HOR_INI: fechaONull(enc.HOR_INI),
        FEC_PED: fechaONull(enc.FEC_PED),
        MON_CIV: num(enc.MON_CIV),
        MON_SIV: num(enc.MON_SIV),
        EXCESO: Math.round(exceso * 100) / 100,
        DATOS: JSON.stringify({ encabezado: enc, lineas }),
      },
      type: QueryTypes.SELECT,
      transaction,
    }
  );
  for (const l of sobreTope) {
    await sequelize.query(
      `INSERT INTO ${TABLA_LINEA}
         (ID_PENDIENTE, LINEA, NUM_LN, COD_ART, POR_DSC_AP, TOPE, MON_TOT, EXCESO_MONTO, PRECIO_ESPECIAL)
       VALUES (:ID, :LINEA, :NUM_LN, :COD_ART, :POR_DSC_AP, :TOPE, :MON_TOT, :EXCESO_MONTO, :PRECIO_ESPECIAL)`,
      { replacements: { ...l, ID: r.ID }, type: QueryTypes.INSERT, transaction }
    );
  }
  return r.ID;
};

module.exports = {
  TABLA,
  TABLA_LINEA,
  ESTADOS,
  FALTA_SCRIPT,
  tieneTablaPendiente,
  aprobacionDescuentoActiva,
  buscarPendiente,
  guardarPendiente,
};
