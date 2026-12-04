//
// Usuarios de la app movil (handheld). Rol "RUTA" en dte.dbo.usuario.
//
// Flujo:
//   1) La app (SQLite vacio) pide handheld + URL del servidor y se registra:
//        POST /fr/mobile/registro  -> usuario con confirm = 0 (pendiente)
//   2) El Admin lo aprueba desde la web:
//        GET  /fr/usuarioMovil?estado=pendiente
//        PUT  /fr/usuarioMovil/:id/aprobar
//   3) La app hace login (necesita internet) y recibe el token + sus rutas:
//        POST /fr/mobile/login
//   4) Con el token sincroniza: GET /fr/sync/* y GET /fr/mobile/sesion
//      (middleware/mobileSession.js autentica + checkRol(["RUTA"]) autoriza)
//
// Cualquier usuario RUTA aprobado puede entrar en cualquier handheld: la ruta
// sale de la handheld (RUTA_ASIGNADA_RT), no del usuario.
//
// Lo que se protege es el EQUIPO: registro y login exigen `firma` (identificador
// del dispositivo). La primera vez la handheld queda ligada a esa firma
// (HANDHELD_RT.FIRMA) y despues solo ese equipo puede usarla. Para cambiar de
// equipo el Admin la libera: PUT /fr/handheldRt/:handheld/liberar.
//
// Rol "Supervisor" (lo crea/asigna el Admin desde la web, no por registro): puede
// hacer login en la app SIN handheld (no valida ni vincula firma, no toma la
// handheld de ninguna ruta). Recibe handheld: null y rutas: []. /fr/sync sigue
// siendo solo RUTA; la vista de supervisor usara sus propios endpoints.

const { QueryTypes } = require("sequelize");
const { sequelize } = require("../../config/mssql");
const { encrypt, compare } = require("../../utils/handlePassword");
const { tokenSignMobile, MOBILE_TOKEN_EXPIRES } = require("../../utils/handleJwt");
const { resolverHandheld } = require("../../utils/handheldMobile");
const { getPaginacion } = require("../../utils/paginacion");

const ROL_MOBILE = "RUTA";
const ROL_SUPERVISOR = "Supervisor";
// Empresa de dte.dbo.empresa a la que pertenecen los usuarios de la app (1 = COAGRO).
const EMPRESA_MOBILE = parseInt(process.env.MOBILE_EMPRESA || "1", 10);
const PASSWORD_MIN = 6;

const error = (res, mensaje) => res.send({ result: {}, success: false, errors: [mensaje] });
const esRolSupervisor = (rol) => String(rol || "").trim().toUpperCase() === ROL_SUPERVISOR.toUpperCase();

// POST /fr/mobile/registro
// { email, nombres, password, handheld, firma }
// Crea el usuario PENDIENTE de aprobacion. La handheld se valida para que solo
// un equipo configurado con un codigo real pueda registrar usuarios, y si aun
// no tiene firma queda ligada a la de este equipo.
const postRegistro = async (req, res) => {
  try {
    const email = String(req.body.email || "").trim();
    const nombres = String(req.body.nombres || "").trim();
    const password = String(req.body.password || "");

    if (!email || !nombres || !password || !req.body.handheld || !req.body.firma) {
      return error(res, "Los campos email, nombres, password, handheld y firma son obligatorios");
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 250) {
      return error(res, "El email no es valido");
    }
    if (nombres.length > 250) return error(res, "El nombre debe tener un maximo de 250 caracteres");
    if (password.length < PASSWORD_MIN) {
      return error(res, `La contrasena debe tener al menos ${PASSWORD_MIN} caracteres`);
    }

    const [existe] = await sequelize.query(
      `SELECT usuario_id FROM dte.dbo.usuario WHERE UPPER(email) = UPPER(:email) AND empresa = :empresa`,
      { replacements: { email, empresa: EMPRESA_MOBILE }, type: QueryTypes.SELECT }
    );
    if (existe) return error(res, "Ese correo ya esta registrado");

    // Al final de las validaciones: si el registro no procede, la handheld no queda ligada.
    const hh = await resolverHandheld(req.body.handheld, { firma: req.body.firma, vincular: true });
    if (hh.error) return error(res, hh.error);

    await sequelize.query(
      `INSERT INTO dte.dbo.usuario (email, nombres, activo, rol, password, confirm, empresa)
       VALUES (:email, UPPER(:nombres), 1, :rol, :password, 0, :empresa)`,
      {
        replacements: {
          email,
          nombres,
          rol: ROL_MOBILE,
          password: await encrypt(password),
          empresa: EMPRESA_MOBILE,
        },
        type: QueryTypes.INSERT,
      }
    );

    res.send({
      result: { email, estado: "pendiente" },
      success: true,
      errors: [],
      message: "Registro enviado. Un administrador debe aprobar tu cuenta antes de iniciar sesion.",
    });
  } catch (err) {
    console.log(err);
    error(res, "Error al registrar el usuario");
  }
};

// POST /fr/mobile/login
// { email, password, handheld, firma }
// Devuelve el token (header Authorization: Bearer <token> en /fr/sync/*), el
// usuario y las rutas de la handheld para crear la BD local. Si la handheld aun
// no tiene firma queda ligada a la de este equipo; si es de otro equipo, rechaza.
const postLogin = async (req, res) => {
  try {
    const email = String(req.body.email || "").trim();
    const password = String(req.body.password || "");
    if (!email || !password) {
      return error(res, "Los campos email y password son obligatorios");
    }

    const [usuario] = await sequelize.query(
      `SELECT usuario_id, email, nombres, rol, activo, confirm, empresa, password
         FROM dte.dbo.usuario WHERE UPPER(email) = UPPER(:email) AND empresa = :empresa`,
      { replacements: { email, empresa: EMPRESA_MOBILE }, type: QueryTypes.SELECT }
    );
    // Mismo mensaje si no existe o si la contrasena falla: no revelar que correos existen.
    if (!usuario || !(await compare(password, usuario.password))) {
      return error(res, "Correo o contrasena incorrectos");
    }
    const esSupervisor = esRolSupervisor(usuario.rol);
    if (usuario.rol !== ROL_MOBILE && !esSupervisor) {
      return error(res, "Este usuario no tiene acceso a la app de rutas");
    }
    if (!usuario.confirm) return error(res, "Tu cuenta esta pendiente de aprobacion por un administrador");
    if (!usuario.activo) return error(res, "Tu usuario esta desactivado");

    let hh = { handheld: null, rutas: [], firma: null };
    if (!esSupervisor) {
      if (!req.body.handheld || !req.body.firma) {
        return error(res, "Los campos handheld y firma son obligatorios");
      }
      hh = await resolverHandheld(req.body.handheld, { firma: req.body.firma, vincular: true });
      if (hh.error) return error(res, hh.error);
    } else if (req.body.handheld && req.body.firma) {
      // DEMO (temporal): el supervisor cuya tablet tiene handheld (estaba configurada como vendedor)
      // la usa para "Ver como vendedor" y sincronizar igual que RUTA. Lo que envia lleva esa handheld y
      // sus correlativos (se descarta en produccion). Si la handheld no es de este equipo (o no hay),
      // entra como siempre: sin handheld ni rutas.
      const conHh = await resolverHandheld(req.body.handheld, { firma: req.body.firma, vincular: true });
      if (!conHh.error) hh = conHh;
    }

    delete usuario.password;
    res.send({
      result: {
        token: await tokenSignMobile(usuario, hh.handheld ? hh.handheld.HANDHELD : null, hh.firma),
        expiraEn: MOBILE_TOKEN_EXPIRES,
        usuario: {
          usuario_id: usuario.usuario_id,
          email: usuario.email,
          nombres: usuario.nombres,
          rol: usuario.rol,
        },
        handheld: hh.handheld,
        rutas: hh.rutas,
      },
      success: true,
      errors: [],
    });
  } catch (err) {
    console.log(err);
    error(res, "Error al iniciar sesion");
  }
};

// GET /fr/mobile/sesion   (header Authorization: Bearer <token movil>)
// La app lo llama al recuperar conexion: confirma que el token sigue valido y
// devuelve las rutas actuales de la handheld (pudieron cambiar en la web).
// Si el token vencio o el usuario fue desactivado, mobileSession responde 401.
const getSesion = async (req, res) => {
  const { usuario, handheld, rutas } = req.mobile;
  res.send({
    result: {
      usuario: {
        usuario_id: usuario.usuario_id,
        email: usuario.email,
        nombres: usuario.nombres,
        rol: usuario.rol,
      },
      handheld,
      rutas,
    },
    success: true,
    errors: [],
  });
};

// ---------------------------------------------------------------------------
// Administracion (web, rol Admin)
// ---------------------------------------------------------------------------

// GET /fr/usuarioMovil?estado=pendiente|aprobado&q=texto&page=1&limit=20
const getUsuariosMovil = async (req, res) => {
  try {
    const { estado, q } = req.query;
    const { page, limit, offset } = getPaginacion(req.query);

    const filtros = ["rol = :rol", "empresa = :empresa"];
    if (estado === "pendiente") filtros.push("confirm = 0");
    if (estado === "aprobado") filtros.push("confirm = 1");
    if (q) filtros.push("(email LIKE :q OR nombres LIKE :q)");
    const where = filtros.join(" AND ");
    const replacements = {
      rol: ROL_MOBILE,
      empresa: req.cliente[0].empresa,
      q: `%${q || ""}%`,
      offset,
      limit,
    };

    const [{ total }] = await sequelize.query(
      `SELECT COUNT(*) total FROM dte.dbo.usuario WHERE ${where}`,
      { replacements, type: QueryTypes.SELECT }
    );
    const rows = await sequelize.query(
      `SELECT usuario_id, email, nombres, rol, activo, confirm
         FROM dte.dbo.usuario WHERE ${where}
        ORDER BY confirm, usuario_id DESC
        OFFSET :offset ROWS FETCH NEXT :limit ROWS ONLY`,
      { replacements, type: QueryTypes.SELECT }
    );

    res.send({
      result: rows,
      success: true,
      pagination: { page, limit, total, totalPages: Math.max(Math.ceil(total / limit), 1) },
    });
  } catch (err) {
    console.log(err);
    error(res, "Error al consultar los usuarios moviles");
  }
};

// Actualiza un usuario RUTA de la empresa del Admin. Devuelve false si no existe.
const actualizarUsuarioMovil = async (req, set) => {
  const [, filas] = await sequelize.query(
    `UPDATE dte.dbo.usuario SET ${set}
      WHERE usuario_id = :id AND rol = :rol AND empresa = :empresa`,
    {
      replacements: { id: req.params.id, rol: ROL_MOBILE, empresa: req.cliente[0].empresa },
      type: QueryTypes.UPDATE,
    }
  );
  return filas > 0;
};

// PUT /fr/usuarioMovil/:id/aprobar
const putAprobarUsuarioMovil = async (req, res) => {
  try {
    if (!(await actualizarUsuarioMovil(req, "confirm = 1"))) {
      return error(res, "No existe un usuario movil con ese id");
    }
    res.send({ result: { usuario_id: req.params.id, confirm: true }, success: true, errors: [] });
  } catch (err) {
    console.log(err);
    error(res, "Error al aprobar el usuario movil");
  }
};

// PUT /fr/usuarioMovil/:id/activo   { activo: true | false }
// Desactivar corta la sync de inmediato aunque el token de la app no haya vencido.
const putActivoUsuarioMovil = async (req, res) => {
  try {
    if (typeof req.body.activo !== "boolean") return error(res, "El campo activo debe ser true o false");
    const set = req.body.activo ? "activo = 1" : "activo = 0";
    if (!(await actualizarUsuarioMovil(req, set))) {
      return error(res, "No existe un usuario movil con ese id");
    }
    res.send({ result: { usuario_id: req.params.id, activo: req.body.activo }, success: true, errors: [] });
  } catch (err) {
    console.log(err);
    error(res, "Error al actualizar el usuario movil");
  }
};

// DELETE /fr/usuarioMovil/:id   -> rechaza un registro PENDIENTE (los aprobados se desactivan)
const deleteUsuarioMovil = async (req, res) => {
  try {
    // OUTPUT devuelve las filas borradas (QueryTypes.DELETE no trae el conteo en mssql).
    const borrados = await sequelize.query(
      `DELETE FROM dte.dbo.usuario OUTPUT DELETED.usuario_id
        WHERE usuario_id = :id AND rol = :rol AND empresa = :empresa AND confirm = 0`,
      {
        replacements: { id: req.params.id, rol: ROL_MOBILE, empresa: req.cliente[0].empresa },
        type: QueryTypes.SELECT,
      }
    );
    if (!borrados.length) return error(res, "Solo se pueden rechazar registros pendientes de aprobacion");
    res.send({ result: { usuario_id: req.params.id }, success: true, errors: [] });
  } catch (err) {
    console.log(err);
    error(res, "Error al rechazar el usuario movil");
  }
};

module.exports = {
  ROL_SUPERVISOR,
  esRolSupervisor,
  postRegistro,
  postLogin,
  getSesion,
  getUsuariosMovil,
  putAprobarUsuarioMovil,
  putActivoUsuarioMovil,
  deleteUsuarioMovil,
};
