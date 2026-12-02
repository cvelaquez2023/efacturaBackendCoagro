// Tipo de cliente de cada cliente: erpadmin.CLIENTE_CIA.TIPO_CLI (varchar(8), null = sin tipo),
// que apunta al catalogo erpadmin.alFAC_TIPO_CLI.CODIGO (COD_CIA 'COAGRO', web: /fr/tipoCliente).
// La app lo recibe en /fr/sync/clientes (TIPO_CLI) y lo cambia por cambiosCliente (CAMPO 'TIPO_CLI').
// No confundir con CLIENTE_CIA.COD_TIP_CL, que es del catalogo viejo erpadmin.alFAC_TIP_CLT.
const { QueryTypes } = require("sequelize");
const { sequelize } = require("../../config/mssql");
const { getPaginacion } = require("../../utils/paginacion");

const vacio = (v) => v === undefined || v === null || String(v).trim() === "";

// Nombre de erpadmin.cliente (tiene una fila por COD_ZON: se toma una).
const FROM_CLIENTE = `
    FROM COAGRO2.erpadmin.CLIENTE_CIA CC
    OUTER APPLY (SELECT TOP 1 NOM_CLT FROM COAGRO2.erpadmin.cliente WHERE COD_CLT = CC.COD_CLT) C`;

const SELECT_CLIENTE = `
  SELECT LTRIM(RTRIM(CC.COD_CLT)) AS COD_CLT, CC.COD_CIA, C.NOM_CLT,
         NULLIF(LTRIM(RTRIM(CC.TIPO_CLI)), '') AS TIPO_CLI, T.DESCRIPCION AS TIPO_CLI_DESCRIPCION
  ${FROM_CLIENTE}
    LEFT JOIN COAGRO2.erpadmin.alFAC_TIPO_CLI T ON T.COD_CIA = 'COAGRO' AND T.CODIGO = CC.TIPO_CLI`;

// GET /fr/clienteTipo?q=&tipoCli=&sinTipo=S&page=&limit=
//  - q: codigo o nombre del cliente; tipoCli: solo los de ese tipo; sinTipo=S: solo los que no tienen.
const getClientesTipo = async (req, res) => {
  try {
    const { page, limit, offset } = getPaginacion(req.query);
    const { q, tipoCli, sinTipo } = req.query;
    const filtros = [];
    const replacements = { offset, limit };
    if (!vacio(q)) {
      filtros.push("(CC.COD_CLT LIKE :q OR C.NOM_CLT LIKE :q)");
      replacements.q = `%${String(q).trim()}%`;
    }
    if (!vacio(tipoCli)) {
      filtros.push("CC.TIPO_CLI = :tipoCli");
      replacements.tipoCli = String(tipoCli).trim();
    }
    if (String(sinTipo || "").trim().toUpperCase() === "S") {
      filtros.push("NULLIF(LTRIM(RTRIM(CC.TIPO_CLI)), '') IS NULL");
    }
    const where = filtros.length ? `WHERE ${filtros.join(" AND ")}` : "";

    const [filas, [{ total }]] = await Promise.all([
      sequelize.query(
        `${SELECT_CLIENTE} ${where}
          ORDER BY CC.COD_CLT, CC.COD_CIA
          OFFSET :offset ROWS FETCH NEXT :limit ROWS ONLY`,
        { replacements, type: QueryTypes.SELECT }
      ),
      sequelize.query(`SELECT COUNT(*) AS total ${FROM_CLIENTE} ${where}`, {
        replacements,
        type: QueryTypes.SELECT,
      }),
    ]);
    res.send({
      result: filas,
      success: true,
      pagination: { page, limit, total, totalPages: Math.max(Math.ceil(total / limit), 1) },
    });
  } catch (error) {
    console.log(error);
    res.send({ result: {}, success: false, errors: ["Error al consultar el tipo de los clientes"] });
  }
};

// GET /fr/clienteTipo/:codClt
const getClienteTipo = async (req, res) => {
  try {
    const filas = await sequelize.query(`${SELECT_CLIENTE} WHERE CC.COD_CLT = :codClt ORDER BY CC.COD_CIA`, {
      replacements: { codClt: String(req.params.codClt).trim() },
      type: QueryTypes.SELECT,
    });
    if (!filas.length) {
      return res.send({ result: {}, success: false, errors: ["El cliente no existe en CLIENTE_CIA"] });
    }
    res.send({ result: filas[0], success: true });
  } catch (error) {
    console.log(error);
    res.send({ result: {}, success: false, errors: ["Error al consultar el tipo del cliente"] });
  }
};

// PUT /fr/clienteTipo/:codClt { tipoCli }   (tipoCli null o "" = quitarle el tipo)
// Se actualizan todas las filas del cliente en CLIENTE_CIA (hoy hay una sola, CINCOH).
const putClienteTipo = async (req, res) => {
  const codClt = String(req.params.codClt).trim();
  try {
    if (req.body.tipoCli === undefined) {
      return res.send({ result: {}, success: false, errors: ["Debe enviar tipoCli (null para quitarlo)"] });
    }
    const tipoCli = vacio(req.body.tipoCli) ? null : String(req.body.tipoCli).trim();
    if (tipoCli) {
      const [tipo] = await sequelize.query(
        `SELECT 1 AS OK FROM COAGRO2.erpadmin.alFAC_TIPO_CLI WHERE COD_CIA = 'COAGRO' AND CODIGO = :tipoCli`,
        { replacements: { tipoCli }, type: QueryTypes.SELECT }
      );
      if (!tipo) {
        return res.send({ result: {}, success: false, errors: [`El tipo de cliente ${tipoCli} no existe`] });
      }
    }
    const [fila] = await sequelize.query(
      `UPDATE COAGRO2.erpadmin.CLIENTE_CIA SET TIPO_CLI = :tipoCli WHERE COD_CLT = :codClt;
       SELECT @@ROWCOUNT AS N;`,
      { replacements: { tipoCli, codClt }, type: QueryTypes.SELECT }
    );
    if (!fila || !fila.N) {
      return res.send({ result: {}, success: false, errors: ["El cliente no existe en CLIENTE_CIA"] });
    }
    res.send({ result: { COD_CLT: codClt, TIPO_CLI: tipoCli, filas: fila.N }, success: true });
  } catch (error) {
    console.log(error);
    res.send({ result: {}, success: false, errors: ["Error al actualizar el tipo del cliente"] });
  }
};

module.exports = { getClientesTipo, getClienteTipo, putClienteTipo };
