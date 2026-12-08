//
// Estado de sincronizacion de las handhelds (web, solo lectura). Lo llena middleware/registrarSyncHandheld
// en cada GET /fr/sync/* y POST /fr/sync/enviar (tabla erpadmin.FR_HANDHELD_ESTADO).
//
// GET /fr/handheldEstado?equipoId=&handheld=&estado=A
//   Todas las handhelds de HANDHELD_RT (aunque nunca hayan sincronizado: ULT_* null) con:
//   HANDHELD, DESCRIPCION, ESTADO (A/I de HANDHELD_RT), ULT_DESCARGA, ULT_ENVIO, VERSION_APP,
//   USUARIO_ID, USUARIO_EMAIL, USUARIO_NOMBRES, MINUTOS_DESDE_DESCARGA, MINUTOS_DESDE_ENVIO,
//   rutas: [{ RUTA, VENDEDOR }] (asignaciones activas; VENDEDOR ya traducido por AGENTE_ASOC_RT).
//   equipoId: solo handhelds con rutas de vendedores vigentes hoy en ese equipo.
// Fechas como 'YYYY-MM-DD HH:MM:SS' (hora del servidor SQL).

const { QueryTypes } = require("sequelize");
const { sequelize } = require("../../config/mssql");

const txt = (v) => (v === undefined || v === null ? "" : String(v).trim());

const getHandheldsEstado = async (req, res) => {
  try {
    const condiciones = [];
    const rep = {};
    if (txt(req.query.handheld)) {
      condiciones.push("H.HANDHELD = :handheld");
      rep.handheld = txt(req.query.handheld);
    }
    if (txt(req.query.estado)) {
      condiciones.push("H.ESTADO = :estado");
      rep.estado = txt(req.query.estado).toUpperCase();
    }
    if (req.query.equipoId !== undefined) {
      if (!/^\d+$/.test(txt(req.query.equipoId))) {
        return res.send({ result: [], success: false, errors: ["equipoId debe ser un numero"] });
      }
      condiciones.push(`H.HANDHELD IN (
        SELECT RA.HANDHELD
          FROM COAGRO2.erpadmin.RUTA_ASIGNADA_RT RA
          LEFT JOIN COAGRO2.erpadmin.AGENTE_ASOC_RT AA ON AA.CODIGO = RA.AGENTE
          JOIN COAGRO2.erpadmin.FR_EQUIPO_VENDEDOR EV ON EV.VENDEDOR = ISNULL(AA.AGENTE, RA.AGENTE)
         WHERE RA.ACTIVA = 'S' AND EV.EQUIPO_ID = :equipoId
           AND EV.FECHA_DESDE <= CAST(GETDATE() AS date)
           AND ISNULL(EV.FECHA_HASTA, '99991231') >= CAST(GETDATE() AS date))`);
      rep.equipoId = Number(req.query.equipoId);
    }
    const where = condiciones.length ? `WHERE ${condiciones.join(" AND ")}` : "";

    const [filas, rutas] = await Promise.all([
      sequelize.query(
        `SELECT LTRIM(RTRIM(H.HANDHELD)) AS HANDHELD, H.DESCRIPCION, H.ESTADO,
                CONVERT(varchar(19), S.ULT_DESCARGA, 120) AS ULT_DESCARGA,
                CONVERT(varchar(19), S.ULT_ENVIO, 120) AS ULT_ENVIO,
                S.VERSION_APP, S.USUARIO_ID, U.email AS USUARIO_EMAIL, U.nombres AS USUARIO_NOMBRES,
                DATEDIFF(minute, S.ULT_DESCARGA, GETDATE()) AS MINUTOS_DESDE_DESCARGA,
                DATEDIFF(minute, S.ULT_ENVIO, GETDATE()) AS MINUTOS_DESDE_ENVIO
           FROM COAGRO2.erpadmin.HANDHELD_RT H
           LEFT JOIN COAGRO2.erpadmin.FR_HANDHELD_ESTADO S ON S.HANDHELD = H.HANDHELD
           LEFT JOIN dte.dbo.usuario U ON U.usuario_id = S.USUARIO_ID
           ${where}
          ORDER BY H.HANDHELD`,
        { replacements: rep, type: QueryTypes.SELECT }
      ),
      sequelize.query(
        `SELECT LTRIM(RTRIM(RA.HANDHELD)) AS HANDHELD, LTRIM(RTRIM(RA.RUTA)) AS RUTA,
                LTRIM(RTRIM(ISNULL(AA.AGENTE, RA.AGENTE))) AS VENDEDOR
           FROM COAGRO2.erpadmin.RUTA_ASIGNADA_RT RA
           LEFT JOIN COAGRO2.erpadmin.AGENTE_ASOC_RT AA ON AA.CODIGO = RA.AGENTE
          WHERE RA.ACTIVA = 'S'
          ORDER BY RA.RUTA`,
        { type: QueryTypes.SELECT }
      ),
    ]);

    const rutasPor = new Map();
    for (const r of rutas) {
      if (!rutasPor.has(r.HANDHELD)) rutasPor.set(r.HANDHELD, []);
      rutasPor.get(r.HANDHELD).push({ RUTA: r.RUTA, VENDEDOR: r.VENDEDOR });
    }
    res.send({
      result: filas.map((f) => ({ ...f, rutas: rutasPor.get(f.HANDHELD) || [] })),
      success: true,
      errors: [],
    });
  } catch (error) {
    console.log(error);
    res.send({ result: [], success: false, errors: ["Error al consultar el estado de las handhelds"] });
  }
};

module.exports = { getHandheldsEstado };
