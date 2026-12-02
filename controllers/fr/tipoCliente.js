const { Op, QueryTypes } = require("sequelize");
const { sequelize } = require("../../config/mssql");
const { tipoCliModel } = require("../../models");
const { getPaginacion, respuestaPaginada } = require("../../utils/paginacion");

// erpadmin.alFAC_TIPO_CLI: todas las filas son de la compania 'COAGRO' (filtro fijo).
const COD_CIA = "COAGRO";

const vacio = (v) => v === undefined || v === null || String(v).trim() === "";
const limpiar = (v) => (vacio(v) ? null : String(v).trim());

// Traduce los errores de Sequelize/SQL Server a mensajes claros para el cliente.
const parseErrores = (error, fallback) => {
  if (error.name === "SequelizeValidationError") {
    return error.errors.map((e) => e.message);
  }
  if (error.name === "SequelizeUniqueConstraintError") {
    return ["Ya existe un tipo de cliente con ese codigo"];
  }
  if (error.parent && error.parent.number === 8152) {
    return ["Un valor supera el tamano permitido. CODIGO: max 8, DESCRIPCION: max 60 caracteres."];
  }
  return [fallback];
};

// GET /fr/tipoCliente?q=&page=&limit=
const getTiposCliente = async (req, res) => {
  try {
    const { page, limit, offset } = getPaginacion(req.query);
    const where = { COD_CIA };
    if (!vacio(req.query.q)) {
      const q = String(req.query.q).trim();
      where[Op.or] = [{ CODIGO: { [Op.like]: `%${q}%` } }, { DESCRIPCION: { [Op.like]: `%${q}%` } }];
    }
    const data = await tipoCliModel.findAndCountAll({
      where,
      limit,
      offset,
      order: [["CODIGO", "ASC"]],
      raw: true,
    });
    res.send(respuestaPaginada(data, { page, limit }));
  } catch (error) {
    console.log(error);
    res.send({ result: {}, success: false, errors: parseErrores(error, "Error al consultar los tipos de cliente") });
  }
};

// GET /fr/tipoCliente/:codigo
const getTipoCliente = async (req, res) => {
  try {
    const data = await tipoCliModel.findOne({ where: { COD_CIA, CODIGO: req.params.codigo }, raw: true });
    if (!data) {
      return res.send({ result: {}, success: false, errors: ["El tipo de cliente no existe"] });
    }
    res.send({ result: data, success: true });
  } catch (error) {
    console.log(error);
    res.send({ result: {}, success: false, errors: parseErrores(error, "Error al consultar el tipo de cliente") });
  }
};

// POST /fr/tipoCliente { codigo, descripcion }
const postTipoCliente = async (req, res) => {
  try {
    const codigo = limpiar(req.body.codigo);
    const descripcion = limpiar(req.body.descripcion);
    const errores = [];
    if (!codigo) errores.push("El codigo es obligatorio");
    if (!descripcion) errores.push("La descripcion es obligatoria");
    if (errores.length) return res.send({ result: {}, success: false, errors: errores });

    const existe = await tipoCliModel.findOne({ where: { COD_CIA, CODIGO: codigo }, raw: true });
    if (existe) {
      return res.send({ result: {}, success: false, errors: [`Ya existe el tipo de cliente ${codigo}`] });
    }

    const data = await tipoCliModel.create({ CODIGO: codigo, COD_CIA, DESCRIPCION: descripcion });
    res.send({ result: data, success: true });
  } catch (error) {
    console.log(error);
    res.send({ result: {}, success: false, errors: parseErrores(error, "Error al crear el tipo de cliente") });
  }
};

// PUT /fr/tipoCliente/:codigo { descripcion }   (el codigo es la PK, no se cambia)
const putTipoCliente = async (req, res) => {
  const { codigo } = req.params;
  try {
    const descripcion = limpiar(req.body.descripcion);
    if (!descripcion) {
      return res.send({ result: {}, success: false, errors: ["La descripcion es obligatoria"] });
    }
    const existe = await tipoCliModel.findOne({ where: { COD_CIA, CODIGO: codigo }, raw: true });
    if (!existe) {
      return res.send({ result: {}, success: false, errors: ["El tipo de cliente no existe"] });
    }
    const data = await tipoCliModel.update({ DESCRIPCION: descripcion }, { where: { COD_CIA, CODIGO: codigo } });
    res.send({ result: data, success: true });
  } catch (error) {
    console.log(error);
    res.send({ result: {}, success: false, errors: parseErrores(error, "Error al actualizar el tipo de cliente") });
  }
};

// DELETE /fr/tipoCliente/:codigo   (no se borra si algun cliente lo tiene en CLIENTE_CIA.TIPO_CLI)
const deleteTipoCliente = async (req, res) => {
  try {
    const [uso] = await sequelize.query(
      `SELECT COUNT(*) AS N FROM COAGRO2.erpadmin.CLIENTE_CIA WHERE TIPO_CLI = :codigo`,
      { replacements: { codigo: req.params.codigo }, type: QueryTypes.SELECT }
    );
    if (uso.N > 0) {
      return res.send({
        result: {},
        success: false,
        errors: [`No se puede eliminar: ${uso.N} cliente(s) tienen este tipo (CLIENTE_CIA.TIPO_CLI)`],
      });
    }
    const data = await tipoCliModel.destroy({ where: { COD_CIA, CODIGO: req.params.codigo } });
    if (!data) {
      return res.send({ result: {}, success: false, errors: ["El tipo de cliente no existe"] });
    }
    res.send({ result: data, success: true });
  } catch (error) {
    console.log(error);
    res.send({ result: {}, success: false, errors: parseErrores(error, "Error al eliminar el tipo de cliente") });
  }
};

module.exports = {
  getTiposCliente,
  getTipoCliente,
  postTipoCliente,
  putTipoCliente,
  deleteTipoCliente,
};
