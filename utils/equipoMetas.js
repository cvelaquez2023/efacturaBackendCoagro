//
// Opcion C del Ruteo Supervisor: AVISAR (no bloquear) cuando el lider de una meta de venta
// (CINCOH.MetaVentaProducto.IdLider) no es el lider del equipo al que pertenecia el vendedor en ese
// mes (FR_EQUIPO_VENDEDOR con vigencia -> FR_EQUIPO.ID_LIDER). Ver docs/fr-equipo-supervisor.sql.
//
// Casos que avisa, una vez por vendedor + periodo (no por fila):
//   - EQUIPO_DISTINTO: el vendedor estaba en un equipo cuyo lider es otro.
//   - SIN_EQUIPO:      el vendedor no estaba en ningun equipo en ese mes.
//   - EQUIPO_SIN_LIDER: el equipo del vendedor no esta ligado a un lider de metas (no se puede comparar).
// Si el vendedor cambio de equipo a mitad de mes, basta con que el lider coincida con alguno.
//
// Lo usan la importacion de Excel (metaVentaImportar), el alta/edicion de metas (metaVentaProducto) y
// GET /fr/metaVentaProducto/revisarEquipos. Si las tablas de equipos no existen devuelve [] (no estorba).

const { QueryTypes } = require("sequelize");
const { sequelize } = require("../config/mssql");

const txt = (v) => (v === undefined || v === null ? "" : String(v).trim());
const MAX_FILAS_EN_MENSAJE = 10;

const pad = (n) => String(n).padStart(2, "0");
// Primer y ultimo dia del mes como 'YYYY-MM-DD'.
const rangoMes = (anio, mes) => {
  const ultimo = new Date(Date.UTC(anio, mes, 0)).getUTCDate();
  return { desde: `${anio}-${pad(mes)}-01`, hasta: `${anio}-${pad(mes)}-${pad(ultimo)}` };
};

/**
 * @param {Array<{ Anio, Mes, IdLider, Vendedor, fila?: number }>} metas  `fila` = fila del Excel (opcional)
 * @returns {Promise<Array<{ tipo, anio, mes, vendedor, liderMeta, equipos: string[], filas: number[], mensaje }>>}
 */
const advertenciasLiderEquipo = async (metas) => {
  // Agrupar por vendedor + periodo + lider de la meta.
  const grupos = new Map();
  for (const m of metas || []) {
    const anio = Number(m.Anio);
    const mes = Number(m.Mes);
    const vendedor = txt(m.Vendedor).toUpperCase();
    if (!anio || !mes || !vendedor || m.IdLider == null) continue;
    const k = `${anio}|${mes}|${vendedor}|${m.IdLider}`;
    if (!grupos.has(k)) grupos.set(k, { anio, mes, vendedor, idLider: Number(m.IdLider), filas: [] });
    if (m.fila != null) grupos.get(k).filas.push(m.fila);
  }
  if (!grupos.size) return [];

  const vendedores = [...new Set([...grupos.values()].map((g) => g.vendedor))];
  let asignaciones;
  let lideres;
  try {
    [asignaciones, lideres] = await Promise.all([
      sequelize.query(
        `SELECT UPPER(LTRIM(RTRIM(EV.VENDEDOR))) AS VENDEDOR, E.NOMBRE AS EQUIPO, E.ID_LIDER,
                CONVERT(varchar(10), EV.FECHA_DESDE, 23) AS FECHA_DESDE,
                CONVERT(varchar(10), EV.FECHA_HASTA, 23) AS FECHA_HASTA
           FROM COAGRO2.erpadmin.FR_EQUIPO_VENDEDOR EV
           JOIN COAGRO2.erpadmin.FR_EQUIPO E ON E.ID = EV.EQUIPO_ID
          WHERE EV.VENDEDOR IN (:vendedores)`,
        { replacements: { vendedores }, type: QueryTypes.SELECT }
      ),
      sequelize.query(`SELECT id, codigo, nombre FROM COAGRO2.CINCOH.Lider`, { type: QueryTypes.SELECT }),
    ]);
  } catch (error) {
    if (error.parent && error.parent.number === 208) return []; // tablas de equipos aun no creadas
    throw error;
  }

  const nombreLider = new Map(lideres.map((l) => [Number(l.id), `${txt(l.codigo)} - ${txt(l.nombre)}`]));
  const porVendedor = new Map();
  for (const a of asignaciones) {
    if (!porVendedor.has(a.VENDEDOR)) porVendedor.set(a.VENDEDOR, []);
    porVendedor.get(a.VENDEDOR).push(a);
  }

  const avisos = [];
  for (const g of grupos.values()) {
    const { desde, hasta } = rangoMes(g.anio, g.mes);
    const enElMes = (porVendedor.get(g.vendedor) || []).filter(
      (a) => a.FECHA_DESDE <= hasta && (!a.FECHA_HASTA || a.FECHA_HASTA >= desde)
    );
    const liderMeta = nombreLider.get(g.idLider) || `lider ${g.idLider}`;
    const periodo = `${g.anio}-${pad(g.mes)}`;
    const filas = g.filas.sort((a, b) => a - b);
    const enFilas = filas.length
      ? ` (fila${filas.length > 1 ? "s" : ""} ${filas.slice(0, MAX_FILAS_EN_MENSAJE).join(", ")}` +
        `${filas.length > MAX_FILAS_EN_MENSAJE ? ` y ${filas.length - MAX_FILAS_EN_MENSAJE} mas` : ""})`
      : "";
    const base = { anio: g.anio, mes: g.mes, vendedor: g.vendedor, liderMeta, filas };

    if (!enElMes.length) {
      avisos.push({
        ...base,
        tipo: "SIN_EQUIPO",
        equipos: [],
        mensaje: `${g.vendedor} ${periodo}${enFilas}: el vendedor no pertenece a ningun equipo en ese mes (lider de la meta: ${liderMeta}).`,
      });
      continue;
    }
    if (enElMes.some((a) => a.ID_LIDER != null && Number(a.ID_LIDER) === g.idLider)) continue;

    const conLider = enElMes.filter((a) => a.ID_LIDER != null);
    const equipos = [...new Set(enElMes.map((a) => a.EQUIPO))];
    if (!conLider.length) {
      avisos.push({
        ...base,
        tipo: "EQUIPO_SIN_LIDER",
        equipos,
        mensaje: `${g.vendedor} ${periodo}${enFilas}: su equipo (${equipos.join(", ")}) no esta ligado a un lider de metas; no se pudo comparar con ${liderMeta}.`,
      });
      continue;
    }
    const lideresEquipo = [...new Set(conLider.map((a) => nombreLider.get(Number(a.ID_LIDER)) || `lider ${a.ID_LIDER}`))];
    avisos.push({
      ...base,
      tipo: "EQUIPO_DISTINTO",
      equipos,
      mensaje:
        `${g.vendedor} ${periodo}${enFilas}: la meta tiene como lider a ${liderMeta}, pero en ese mes el vendedor ` +
        `estaba en ${equipos.join(", ")} (lider ${lideresEquipo.join(", ")}).`,
    });
  }
  return avisos.sort((a, b) => a.anio - b.anio || a.mes - b.mes || a.vendedor.localeCompare(b.vendedor));
};

module.exports = { advertenciasLiderEquipo };
