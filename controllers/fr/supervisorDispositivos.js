//
// Ruteo Supervisor - dispositivos (handhelds) de su equipo (app movil del Supervisor, en linea).
//
// GET /fr/supervisor/dispositivos?vendedor=
//   Handhelds con rutas activas de sus vendedores vigentes hoy (utils/equipoSupervisor), con:
//   HANDHELD_RT (DESCRIPCION, ESTADO, VINCULADA = tiene FIRMA), FR_HANDHELD_ESTADO + semaforo
//   (utils/estadoHandheld) y sus rutas [{ RUTA, DESCRIPCION, VENDEDOR }].
//   versionPublicada = la VERSION_APP mas reciente vista entre TODAS las handhelds (no solo las del
//   equipo), sin las "+dev". ACTUALIZADA: 'S' = tiene esa version, 'N' = otra, null = no reporta version.
//
// PUT /fr/supervisor/dispositivos/:handheld/liberar
//   Reutiliza putLiberarHandheldRt (borra FIRMA) despues de validar con handheldDelEquipo.

const { QueryTypes } = require("sequelize");
const { sequelize } = require("../../config/mssql");
const { alcanceSupervisor } = require("../../utils/equipoSupervisor");
const { estadoHandhelds, MINUTOS_AL_DIA } = require("../../utils/estadoHandheld");

const txt = (v) => (v === undefined || v === null ? "" : String(v).trim());
const fallo = (res, mensaje, result = {}) => res.send({ result, success: false, errors: [mensaje] });
const mismo = (a, b) => txt(a).toUpperCase() === txt(b).toUpperCase();
const usuarioId = (req) => req.mobile.usuario.usuario_id;

// "1.0.0+20261205.1830" -> compara la version (numerica por partes) y despues el build (texto).
const partesVersion = (v) => {
  const [base, build = ""] = txt(v).split("+");
  return { base: base.split(".").map((n) => parseInt(n, 10) || 0), build };
};
const compararVersion = (a, b) => {
  const pa = partesVersion(a);
  const pb = partesVersion(b);
  for (let i = 0; i < Math.max(pa.base.length, pb.base.length); i++) {
    const d = (pa.base[i] || 0) - (pb.base[i] || 0);
    if (d) return d;
  }
  return pa.build < pb.build ? -1 : pa.build > pb.build ? 1 : 0;
};

const versionPublicada = async () => {
  const filas = await sequelize.query(
    `SELECT DISTINCT LTRIM(RTRIM(VERSION_APP)) AS VERSION_APP
       FROM COAGRO2.erpadmin.FR_HANDHELD_ESTADO
      WHERE VERSION_APP IS NOT NULL AND LTRIM(RTRIM(VERSION_APP)) <> '' AND VERSION_APP NOT LIKE '%+dev%'`,
    { type: QueryTypes.SELECT }
  );
  return filas.map((f) => f.VERSION_APP).reduce((max, v) => (max === null || compararVersion(v, max) > 0 ? v : max), null);
};

// GET /fr/supervisor/dispositivos
const getDispositivos = async (req, res) => {
  try {
    const vendedor = txt(req.query.vendedor).toUpperCase();
    const alcance = await alcanceSupervisor(usuarioId(req));
    if (vendedor && !alcance.codigosVendedor.some((v) => mismo(v, vendedor))) {
      return fallo(res, `El vendedor ${vendedor} no es de su equipo`);
    }

    const rutas = vendedor ? alcance.rutas.filter((r) => mismo(r.VENDEDOR, vendedor)) : alcance.rutas;
    const handhelds = [...new Set(rutas.map((r) => r.HANDHELD).filter(Boolean))].sort();

    const [datos, estados, publicada] = await Promise.all([
      handhelds.length
        ? sequelize.query(
            `SELECT LTRIM(RTRIM(HANDHELD)) AS HANDHELD, LTRIM(RTRIM(DESCRIPCION)) AS DESCRIPCION,
                    LTRIM(RTRIM(ESTADO)) AS ESTADO, CASE WHEN FIRMA IS NULL THEN 'N' ELSE 'S' END AS VINCULADA
               FROM COAGRO2.erpadmin.HANDHELD_RT WHERE HANDHELD IN (:handhelds)`,
            { replacements: { handhelds }, type: QueryTypes.SELECT }
          )
        : Promise.resolve([]),
      estadoHandhelds(handhelds),
      versionPublicada(),
    ]);
    const datosPor = new Map(datos.map((d) => [d.HANDHELD.toUpperCase(), d]));

    const dispositivos = handhelds.map((hh) => {
      const d = datosPor.get(hh.toUpperCase()) || { DESCRIPCION: null, ESTADO: null, VINCULADA: "N" };
      const e = estados.get(hh);
      let ACTUALIZADA = null;
      if (e.VERSION_APP && publicada) ACTUALIZADA = compararVersion(e.VERSION_APP, publicada) >= 0 ? "S" : "N";
      return {
        ...e, // HANDHELD, ULT_*, VERSION_APP, USUARIO_*, MINUTOS_DESDE_CONTACTO, SEMAFORO
        DESCRIPCION: d.DESCRIPCION,
        ESTADO: d.ESTADO,
        VINCULADA: d.VINCULADA,
        ACTUALIZADA,
        rutas: rutas
          .filter((r) => r.HANDHELD === hh)
          .map((r) => ({ RUTA: r.RUTA, DESCRIPCION: r.DESCRIPCION, VENDEDOR: r.VENDEDOR })),
      };
    });

    const contar = (campo, valor) => dispositivos.filter((x) => x[campo] === valor).length;
    const [{ AHORA }] = await sequelize.query("SELECT CONVERT(varchar(19), GETDATE(), 120) AS AHORA", {
      type: QueryTypes.SELECT,
    });

    res.send({
      result: {
        generado: AHORA,
        minutosAlDia: MINUTOS_AL_DIA,
        versionPublicada: publicada,
        resumen: {
          total: dispositivos.length,
          alDia: contar("SEMAFORO", "AL_DIA"),
          atrasadas: contar("SEMAFORO", "ATRASADA"),
          sinSincronizar: contar("SEMAFORO", "SIN_SINCRONIZAR"),
          actualizadas: contar("ACTUALIZADA", "S"),
          desactualizadas: contar("ACTUALIZADA", "N"),
          sinVersion: dispositivos.filter((x) => x.ACTUALIZADA === null).length,
        },
        dispositivos,
      },
      success: true,
      errors: [],
    });
  } catch (error) {
    console.log(error);
    fallo(res, "Error al consultar los dispositivos");
  }
};

// /dispositivos/:handheld/...  -> la handheld debe tener rutas de su equipo (hoy).
const handheldDelEquipo = async (req, res, next) => {
  try {
    const handheld = txt(req.params.handheld);
    const alcance = await alcanceSupervisor(usuarioId(req));
    const propia = alcance.handhelds.find((h) => mismo(h, handheld));
    if (!propia) return fallo(res, `La handheld ${handheld} no es de su equipo`);
    req.params.handheld = propia; // codigo tal como esta en la BD
    next();
  } catch (error) {
    console.log(error);
    fallo(res, "Error al validar la handheld");
  }
};

module.exports = { getDispositivos, handheldDelEquipo, compararVersion, versionPublicada };
