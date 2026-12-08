//
// Alcance de un supervisor (Ruteo Supervisor): que vendedores, rutas y handhelds puede ver.
// Toda consulta de /fr/supervisor/* debe filtrar con esto; no repetir la traduccion en otro lado.
//
// Modelo (docs/fr-equipo-supervisor.sql):
//   dte.dbo.usuario --FR_EQUIPO_SUPERVISOR--> FR_EQUIPO --FR_EQUIPO_VENDEDOR (vigencia)--> VENDEDOR
//   VENDEDOR = AGENTE_ASOC_RT.AGENTE <- AGENTE_ASOC_RT.CODIGO = RUTA_ASIGNADA_RT.AGENTE -> RUTA, HANDHELD
//
// - RUTA_ASIGNADA_RT.AGENTE es el CODIGO de ruteo (ej. AG01), no el vendedor del ERP (VBV): se
//   traduce con AGENTE_ASOC_RT. Si el codigo no esta en AGENTE_ASOC_RT se toma tal cual.
// - Vigencia: un vendedor cuenta si su periodo en el equipo toca el rango [desde, hasta]
//   (FECHA_HASTA null = sigue). Sin rango = hoy (fecha del servidor SQL).
// - Las rutas son las asignadas HOY (RUTA_ASIGNADA_RT no guarda historial) y solo las activas.
// - Solo equipos activos (FR_EQUIPO.ACTIVO = 'S').

const { QueryTypes } = require("sequelize");
const { sequelize } = require("../config/mssql");

const txt = (v) => (v === undefined || v === null ? "" : String(v).trim());
const FECHA = /^\d{4}-\d{2}-\d{2}$/;

// Vendedor del ERP de un codigo de ruteo (RUTA_ASIGNADA_RT.AGENTE). Para usar dentro de SQL:
//   LEFT JOIN COAGRO2.erpadmin.AGENTE_ASOC_RT AA ON AA.CODIGO = <alias>.AGENTE
//   ... ISNULL(AA.AGENTE, <alias>.AGENTE)
const SQL_VENDEDOR_DE_RUTA = (alias = "RA", aliasAsoc = "AA") =>
  `ISNULL(${aliasAsoc}.AGENTE, ${alias}.AGENTE)`;

/**
 * @param {number|string} usuarioId  dte.dbo.usuario.usuario_id del supervisor
 * @param {{ desde?: string, hasta?: string }} [rango]  'YYYY-MM-DD'; sin rango = hoy.
 *   Solo `desde` = ese dia. `hasta` < `desde` = error.
 * @returns {Promise<{
 *   equipos: Array<{ ID: number, NOMBRE: string }>,
 *   vendedores: Array<{ VENDEDOR: string, NOMBRE: string, EQUIPO_ID: number, FECHA_DESDE: string, FECHA_HASTA: string|null }>,
 *   rutas: Array<{ RUTA: string, DESCRIPCION: string, HANDHELD: string, CODIGO_AGENTE: string, VENDEDOR: string, BODEGA: string, GRUPO_ARTICULO: string }>,
 *   codigosVendedor: string[], codigosRuta: string[], handhelds: string[]
 * }>}
 */
const alcanceSupervisor = async (usuarioId, rango = {}) => {
  const desde = txt(rango.desde);
  const hasta = txt(rango.hasta) || desde;
  if ((desde && !FECHA.test(desde)) || (hasta && !FECHA.test(hasta))) {
    throw new Error("Las fechas del rango deben tener formato YYYY-MM-DD");
  }
  if (desde && hasta < desde) throw new Error("La fecha hasta no puede ser menor que la fecha desde");

  // Sin rango se usa la fecha del servidor SQL (evita el desfase UTC de JS).
  const filtroFecha = desde
    ? "EV.FECHA_DESDE <= :hasta AND (EV.FECHA_HASTA IS NULL OR EV.FECHA_HASTA >= :desde)"
    : "EV.FECHA_DESDE <= CAST(GETDATE() AS date) AND (EV.FECHA_HASTA IS NULL OR EV.FECHA_HASTA >= CAST(GETDATE() AS date))";
  const replacements = { usuarioId: Number(usuarioId), desde, hasta };

  const vendedores = await sequelize.query(
    `SELECT E.ID AS EQUIPO_ID, E.NOMBRE AS EQUIPO, LTRIM(RTRIM(EV.VENDEDOR)) AS VENDEDOR, V.NOMBRE,
            CONVERT(varchar(10), EV.FECHA_DESDE, 23) AS FECHA_DESDE,
            CONVERT(varchar(10), EV.FECHA_HASTA, 23) AS FECHA_HASTA
       FROM COAGRO2.erpadmin.FR_EQUIPO_SUPERVISOR ES
       JOIN COAGRO2.erpadmin.FR_EQUIPO E ON E.ID = ES.EQUIPO_ID AND E.ACTIVO = 'S'
       JOIN COAGRO2.erpadmin.FR_EQUIPO_VENDEDOR EV ON EV.EQUIPO_ID = E.ID
       LEFT JOIN COAGRO2.CINCOH.VENDEDOR V ON V.VENDEDOR = EV.VENDEDOR
      WHERE ES.USUARIO_ID = :usuarioId AND ${filtroFecha}
      ORDER BY E.NOMBRE, EV.VENDEDOR, EV.FECHA_DESDE`,
    { replacements, type: QueryTypes.SELECT }
  );

  const equiposMap = new Map();
  for (const v of vendedores) equiposMap.set(v.EQUIPO_ID, { ID: v.EQUIPO_ID, NOMBRE: v.EQUIPO });
  // Equipos del supervisor aunque hoy no tengan vendedores (para mostrarlos vacios).
  const equiposSinVendedor = await sequelize.query(
    `SELECT E.ID, E.NOMBRE
       FROM COAGRO2.erpadmin.FR_EQUIPO_SUPERVISOR ES
       JOIN COAGRO2.erpadmin.FR_EQUIPO E ON E.ID = ES.EQUIPO_ID AND E.ACTIVO = 'S'
      WHERE ES.USUARIO_ID = :usuarioId`,
    { replacements, type: QueryTypes.SELECT }
  );
  for (const e of equiposSinVendedor) if (!equiposMap.has(e.ID)) equiposMap.set(e.ID, e);

  const codigosVendedor = [...new Set(vendedores.map((v) => v.VENDEDOR))];

  const rutas = codigosVendedor.length
    ? await sequelize.query(
        `SELECT LTRIM(RTRIM(RA.RUTA)) AS RUTA, R.DESCRIPCION, LTRIM(RTRIM(RA.HANDHELD)) AS HANDHELD,
                LTRIM(RTRIM(RA.AGENTE)) AS CODIGO_AGENTE,
                LTRIM(RTRIM(${SQL_VENDEDOR_DE_RUTA("RA", "AA")})) AS VENDEDOR,
                LTRIM(RTRIM(RA.BODEGA)) AS BODEGA, LTRIM(RTRIM(RA.GRUPO_ARTICULO)) AS GRUPO_ARTICULO
           FROM COAGRO2.erpadmin.RUTA_ASIGNADA_RT RA
           LEFT JOIN COAGRO2.erpadmin.AGENTE_ASOC_RT AA ON AA.CODIGO = RA.AGENTE
           LEFT JOIN COAGRO2.erpadmin.RUTA_RT R ON R.RUTA = RA.RUTA
          WHERE RA.ACTIVA = 'S' AND ${SQL_VENDEDOR_DE_RUTA("RA", "AA")} IN (:codigosVendedor)
          ORDER BY RA.RUTA`,
        { replacements: { codigosVendedor }, type: QueryTypes.SELECT }
      )
    : [];

  return {
    equipos: [...equiposMap.values()].sort((a, b) => txt(a.NOMBRE).localeCompare(txt(b.NOMBRE))),
    vendedores: vendedores.map(({ EQUIPO, ...v }) => v),
    rutas,
    codigosVendedor,
    codigosRuta: [...new Set(rutas.map((r) => r.RUTA))],
    handhelds: [...new Set(rutas.map((r) => r.HANDHELD).filter(Boolean))],
  };
};

module.exports = { alcanceSupervisor, SQL_VENDEDOR_DE_RUTA };
