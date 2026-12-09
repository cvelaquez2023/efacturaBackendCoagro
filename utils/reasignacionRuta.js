//
// Ruteo Supervisor - Fase 3: reasignacion temporal de rutas (erpadmin.FR_REASIGNACION_RUTA,
// docs/fr-planificacion.sql). Mientras una reasignacion esta vigente (ACTIVA 'S' y hoy entre FECHA_DESDE
// y FECHA_HASTA, fecha del servidor SQL), la handheld destino recibe la ruta en su sesion movil
// (utils/handheldMobile.js -> resolverHandheld) con los datos de RUTA_ASIGNADA_RT de esa ruta (agente,
// bodega, grupo): sincroniza sus clientes y envia documentos con ella. La venta queda al agente de la ruta.
// La handheld original NO la pierde. Sin la tabla, no hay reasignaciones.

const { QueryTypes } = require("sequelize");
const { sequelize } = require("../config/mssql");

const TABLA = "COAGRO2.erpadmin.FR_REASIGNACION_RUTA";
const FALTA_SCRIPT = "Falta crear FR_REASIGNACION_RUTA en la base (docs/fr-planificacion.sql)";

let existe = false;
let revisado = 0;
const tieneTablaReasignacion = async () => {
  if (existe || Date.now() - revisado < 60 * 1000) return existe;
  const [r] = await sequelize.query(`SELECT OBJECT_ID('${TABLA}', 'U') AS ID`, { type: QueryTypes.SELECT });
  existe = Boolean(r && r.ID);
  revisado = Date.now();
  return existe;
};

// Rutas reasignadas HOY a la handheld (mismas columnas que resolverHandheld + datos de la reasignacion).
const rutasReasignadas = async (handheld) => {
  if (!(await tieneTablaReasignacion())) return [];
  return sequelize.query(
    `SELECT a.RUTA, r.DESCRIPCION, a.AGENTE, a.BODEGA, ba.BODEGA AS BODEGA_ERP, a.GRUPO_ARTICULO,
            'S' AS REASIGNADA, X.ID AS REASIGNACION_ID, LTRIM(RTRIM(a.HANDHELD)) AS HANDHELD_ORIGEN,
            CONVERT(varchar(10), X.FECHA_HASTA, 23) AS REASIGNADA_HASTA
       FROM ${TABLA} X
       JOIN COAGRO2.erpadmin.RUTA_ASIGNADA_RT a ON a.RUTA = X.RUTA AND a.ACTIVA = 'S'
       LEFT JOIN COAGRO2.erpadmin.RUTA_RT r ON r.RUTA = a.RUTA
       LEFT JOIN COAGRO2.erpadmin.BODEGA_ASOC_RT ba ON ba.CODIGO = a.BODEGA
      WHERE X.HANDHELD_DESTINO = :handheld AND X.ACTIVA = 'S'
        AND CAST(GETDATE() AS date) BETWEEN X.FECHA_DESDE AND X.FECHA_HASTA
        AND a.HANDHELD <> :handheld
      ORDER BY a.RUTA`,
    { replacements: { handheld }, type: QueryTypes.SELECT }
  );
};

module.exports = { TABLA, FALTA_SCRIPT, tieneTablaReasignacion, rutasReasignadas };
