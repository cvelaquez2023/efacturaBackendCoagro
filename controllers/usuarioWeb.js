//
// Edicion (web) de usuarios del sistema: solo Admin, solo usuarios de su misma empresa.
//
//   PUT /auth/usuario/:id   body { nombres?, rol?, activo?, password? }
//
//   - rol: Admin | Supervisor | FAC | Fr.
//   - activo: true/false. Un usuario inactivo no puede iniciar sesion y su token deja de servir
//     (controllers/auth.js loginCtrl y middleware/session.js).
//   - password: opcional; si viene se guarda encriptada (minimo 6 caracteres).
//   - Los usuarios con rol RUTA (app movil) no se editan aqui: se manejan en /fr/usuarioMovil.
//   - Un Admin no puede quitarse su propio rol Admin ni desactivarse (se quedaria sin acceso).
//
// Respuesta: { result: { usuario_id, email, nombres, rol, activo, confirm }, success, errors }.

const { QueryTypes } = require("sequelize");
const { sequelize } = require("../config/mssql");
const { encrypt } = require("../utils/handlePassword");

const ROLES_WEB = ["Admin", "Supervisor", "FAC", "Fr"];
const ROL_MOVIL = "RUTA";

const error = (res, mensaje) => res.send({ result: {}, success: false, errors: [mensaje] });

// Acepta true/false, 1/0, "S"/"N", "true"/"false". undefined si no viene; null si no es valido.
const aBooleano = (v) => {
  if (v === undefined || v === null || v === "") return undefined;
  if (typeof v === "boolean") return v;
  const t = String(v).trim().toUpperCase();
  if (["1", "S", "SI", "TRUE"].includes(t)) return true;
  if (["0", "N", "NO", "FALSE"].includes(t)) return false;
  return null;
};

const buscarUsuario = (id, empresa) =>
  sequelize.query(
    `SELECT usuario_id, email, nombres, rol, activo, confirm
       FROM dte.dbo.usuario
      WHERE usuario_id = :id AND empresa = :empresa`,
    { replacements: { id, empresa }, type: QueryTypes.SELECT }
  );

const putUsuario = async (req, res) => {
  try {
    const sesion = req.cliente[0];
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return error(res, "El id del usuario no es valido");

    const [usuario] = await buscarUsuario(id, sesion.empresa);
    if (!usuario) return error(res, `El usuario ${id} no existe en su empresa`);
    if (String(usuario.rol).trim().toUpperCase() === ROL_MOVIL) {
      return error(res, "Los usuarios de la app movil (rol RUTA) se administran en Usuarios Moviles");
    }

    const body = req.body || {};
    const set = [];
    const replacements = { id, empresa: sesion.empresa };

    if (body.nombres !== undefined) {
      const nombres = String(body.nombres ?? "").trim();
      if (!nombres) return error(res, "El nombre no puede quedar vacio");
      if (nombres.length > 100) return error(res, "El nombre admite maximo 100 caracteres");
      set.push("nombres = UPPER(:nombres)");
      replacements.nombres = nombres;
    }

    if (body.rol !== undefined) {
      const rol = ROLES_WEB.find((r) => r.toUpperCase() === String(body.rol ?? "").trim().toUpperCase());
      if (!rol) return error(res, `El rol debe ser uno de: ${ROLES_WEB.join(", ")}`);
      if (id === Number(sesion.usuario_id) && rol !== "Admin") {
        return error(res, "No puede quitarse su propio rol de Admin");
      }
      set.push("rol = :rol");
      replacements.rol = rol;
    }

    const activo = aBooleano(body.activo);
    if (activo === null) return error(res, "El campo activo debe ser true o false");
    if (activo !== undefined) {
      if (id === Number(sesion.usuario_id) && !activo) return error(res, "No puede desactivar su propio usuario");
      set.push("activo = :activo");
      replacements.activo = activo ? 1 : 0;
    }

    if (body.password !== undefined && body.password !== null && body.password !== "") {
      const password = String(body.password);
      if (password.length < 6) return error(res, "La contrasena debe tener al menos 6 caracteres");
      set.push("password = :password");
      replacements.password = await encrypt(password);
    }

    if (!set.length) return error(res, "No se envio ningun dato para actualizar (nombres, rol, activo, password)");

    await sequelize.query(
      `UPDATE dte.dbo.usuario SET ${set.join(", ")} WHERE usuario_id = :id AND empresa = :empresa`,
      { replacements }
    );

    const [actualizado] = await buscarUsuario(id, sesion.empresa);
    res.send({ result: actualizado, success: true, errors: [] });
  } catch (e) {
    console.log(e);
    error(res, "Error al actualizar el usuario");
  }
};

module.exports = { putUsuario, ROLES_WEB };
