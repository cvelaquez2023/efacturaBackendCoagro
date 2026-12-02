const { sequelize } = require("../../config/mssql");
const { DataTypes } = require("sequelize");

/**
 * erpadmin.alFAC_TIPO_CLI: catalogo de tipos de cliente (AGROSERVICIO, GANADERIA, ...).
 * PK real (COD_CIA, CODIGO). COD_CIA siempre 'COAGRO' (lo pone el controller).
 * Web: /fr/tipoCliente. App: /fr/sync/tipoCliente.
 */
const TipoCli = sequelize.define(
  "alFAC_TIPO_CLI",
  {
    CODIGO: {
      type: DataTypes.STRING(8),
      primaryKey: true,
      allowNull: false,
      validate: { len: { args: [1, 8], msg: "El codigo admite de 1 a 8 caracteres" } },
    },
    COD_CIA: {
      type: DataTypes.STRING(10),
      primaryKey: true,
      allowNull: false,
    },
    DESCRIPCION: {
      type: DataTypes.STRING(60),
      allowNull: false,
      validate: { len: { args: [1, 60], msg: "La descripcion admite de 1 a 60 caracteres" } },
    },
  },
  {
    tableName: "alFAC_TIPO_CLI",
    freezeTableName: true,
    schema: "ERPADMIN",
    timestamps: false,
  }
);

module.exports = TipoCli;
