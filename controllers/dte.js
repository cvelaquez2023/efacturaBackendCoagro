const { QueryTypes } = require("sequelize");
const { sequelize } = require("../config/mssql");
const {
  dteModel,
  proveedorModel,
  tipoDocModel,
  condicionPagoModel,
  impuestoModel,
} = require("../models");
const { raw } = require("body-parser");
const moment = require("moment");
const {
  SqlCliente,
  SqlFactura,
  SqlDocumentoCC,
  Sqlempresa,
} = require("../sqltx/sql");

// Sequelize lanza "Named parameter has no value" si un reemplazo es undefined;
// los JSON v2 de proveedores omiten campos que v1 traia, se guardan como null.
const sinUndefined = (obj) => {
  const limpio = {};
  for (const [k, v] of Object.entries(obj)) limpio[k] = v === undefined ? null : v;
  return limpio;
};

// DTE v2 ya no trae emisor.tipoEstablecimiento (columna NOT NULL); se toma del
// prefijo del establecimiento en el numero de control (CAT-009).
const tipoEstablecimientoDe = (numeroControl) =>
  ({ M: "02", S: "01", B: "04", P: "07" })[String(numeroControl || "").charAt(7)] || "";

const postDteProveedor = async (req, res) => {
  let t;
  try {
    const {
      version,
      ambiente,
      tipoDte,
      numeroControl,
      codigoGeneracion,
      tipoModelo,
      tipoOperacion,
      tipoContingencia,
      motivoContin,
      fecEmi,
      horEmi,
      tipoMoneda,
    } = req.body.identificacion;
    //Leemos emisor
    const e_nit = req.body.emisor.nit;
    const e_nrc = req.body.emisor.nrc;
    const e_nombre = req.body.emisor.nombre;
    const e_codActividad = req.body.emisor.codActividad;
    const e_descActividad = req.body.emisor.descActividad;
    const e_nombreComercial = req.body.emisor.nombreComercial;
    const e_tipoEstablecimiento =
      req.body.emisor.tipoEstablecimiento ?? tipoEstablecimientoDe(numeroControl);
    const e_departamento = req.body.emisor.direccion?.departamento;
    const e_municipio = req.body.emisor.direccion?.municipio;
    const e_distrito = req.body.emisor.direccion?.distrito;
    const e_complemento = req.body.emisor.direccion?.complemento;
    const e_telefono = req.body.emisor.telefono;
    const e_correo = req.body.emisor.correo;
    const e_codEstableMH = req.body.emisor.codEstableMH;
    const e_codEstable = req.body.emisor.codEstable;
    const e_codPuntoVentaMH = req.body.emisor.codPuntoVentaMH;
    const e_codPuntoVenta = req.body.emisor.codPuntoVenta;
    const User = req.cliente;
    const empresa = await Sqlempresa(User[0].empresa);

    let _selloRecivido = "";
    let _encontreSello = false;
    let _message = "";
    var demo = req.body;
    const myObje = Object.entries(demo);

    for (let i = 0; i < myObje.length; i++) {
      const element = myObje[i];

      if (element[0] == "selloRecibido") {
        _selloRecivido = element[1];
        _encontreSello = true;
      }

      for (let x = 0; x < element.length; x++) {
        const element2 = element[x];

        if (element2 != null) {
          const dte = element2.hasOwnProperty("selloRecibido");
          if (dte) {
            _selloRecivido = element2.selloRecibido;
            _encontreSello = true;
          }
        }
      }
    }
    if (!_encontreSello) {
      /*
      return res.send({
        results: "JSON no tiene sello de Recibido",
        result: false,
        message: "",
      });
      */
      _message = "No se encontro sello Recibido por hacienda";
      _selloRecivido = "ND";
    }
    //const {} = req.body.documentoRelacionado;

    //Consultamos si ya existe en dtes  por medio de dte  proveedor y codigoGeneracion
    const _existDte = await sequelize.query(
      `select  dte from dte.dbo.DTES where dte='${numeroControl}' and codigoGeneracion='${codigoGeneracion}' and documento='${e_nit}' and origen='PROVEEDOR'`,
      {
        type: sequelize.QueryTypes.SELECT,
      }
    );

    if (_existDte.length > 0) {
      return res.send({
        result: `DTE ya fue ingresado al proveedor y Codigo Generacion :${numeroControl} , ${e_nombre} y su NIT ${e_nit} `,
        success: false,
        errors: [
          `DTE ya fue ingresado al proveedor y Codigo Generacion :${numeroControl} , ${e_nombre} y su NIT ${e_nit} `,
        ],
      });
    }
    //Consultamos si el dte ya esta en softlandERP
    //1 consultamos el proveedor por medio del nit
    //let _proveedor = "";
    const _proveedor = await sequelize.query(
      `EXEC dte.dbo.dte_proveedor '${e_nit}','${empresa[0].esquemaBD}'`,
      {
        type: sequelize.QueryTypes.SELECT,
      }
    );

    if (_proveedor.length === 0) {
      return res.send({
        result: `No existe Proveedor en Cuentas Por Pagar ${e_nombre} y su NIT ${e_nit} `,
        success: false,
        errors: [
          `No existe Proveedor en Cuentas Por Pagar ${e_nombre} y su NIT ${e_nit} `,
        ],
      });
    }
    //Verificamos si ya fue ingresado el dte al proveedor

    const _documentoCP = await sequelize.query(
      `EXEC dte.dbo.dte_documentoCP '${_proveedor[0].PROVEEDOR}','${numeroControl}','${empresa[0].esquemaBD}'`,
      {
        type: sequelize.QueryTypes.SELECT,
      }
    );

    if (_documentoCP[0]) {
      return res.send({
        result: `Documento Dte ya fue ingresado al proveedor ${_proveedor[0].PROVEEDOR} `,
        success: false,
        errors: [`Documento Dte ya fue ingresado al proveedor ${_proveedor[0].PROVEEDOR} `],
      });
    }

    // Todo el guardado va en una transaccion: si algo falla no queda el DTE a medias
    t = await sequelize.transaction();

    //guardamos en tabla de DTES
    const insertDTES = await sequelize.query(
      "INSERT INTO DTE.dbo.DTES(Dte,origen,nombre,tipoDoc,selloRecibido,codigoGeneracion,fechaemision,montoTotal,documento,CreateDate,estado,procesado, empresa_Id) OUTPUT INSERTED.Dte_Id VALUES((:_1),(:_2),(:_3),(:_4),(:_5),(:_6),(:_7),(:_8),(:_9),getdate(),'PENDIENTE',0,1)",
      {
        replacements: sinUndefined({
          _1: numeroControl,
          _2: "PROVEEDOR",
          _3: e_nombre,
          _4: tipoDte,
          _5: _selloRecivido,
          _6: codigoGeneracion,
          _7: fecEmi,
          _8: req.body.resumen.montoTotalOperacion,
          _9: e_nit,
        }),
        type: QueryTypes.SELECT,
        transaction: t,
      }
    );
    const Id = insertDTES[0].Dte_Id;

    //Guardamos en la tabla de identificacion
    await sequelize.query(
      "INSERT INTO DTE.DBO.identificacion(Dte_id,version,ambiente,tipoDte,numeroControl,codigoGeneracion,tipoModelo,tipoOperacion,tipoContingencia,motivoContin, fecEmi,horEmi,tipoMoneda)values((:_1),(:_2),(:_3),(:_4),(:_5),(:_6),(:_7),(:_8),(:_9),(:_10),(:_11),(:_12),(:_13))",
      {
        replacements: sinUndefined({
          _1: Id,
          _2: version,
          _3: ambiente,
          _4: tipoDte,
          _5: numeroControl,
          _6: codigoGeneracion,
          _7: tipoModelo,
          _8: tipoOperacion,
          _9: tipoContingencia,
          _10: motivoContin,
          _11: fecEmi,
          _12: horEmi,
          _13: tipoMoneda,
        }),
        transaction: t,
      }
    );

    //Validasmos si documentoRelacionado trae datos
    if (req.body.documentoRelacionado) {
      //Guardamos los documentos relacionado

      const _documtoRelacionados = req.body.documentoRelacionado;

      for (let xx = 0; xx < _documtoRelacionados.length; xx++) {
        const element = _documtoRelacionados[xx];
        await sequelize.query(
          "INSERT INTO DTE.dbo.documentoRelacionado(dte_id,tipoDocumento,tipoGeneracion,numeroDocumento,fechaEmision) values((:_1),(:_2),(:_3),(:_4),(:_5))",
          {
            replacements: sinUndefined({
              _1: Id,
              _2: element.tipoDocumento,
              _3: element.tipoGeneracion,
              _4: element.numeroDocumento,
              _5: element.fechaEmision,
            }),
            transaction: t,
          }
        );
      }
    }

    // emisior

    await sequelize.query(
      "INSERT INTO DTE.dbo.emisor(dte_id,nit,nrc,nombre,codActividad,descActividad,nombreComercial,tipoEstablecimiento,direccion_depa, direccion_muni,direccion_compl, telefono,correo,codEstableMH,codEstable,codPuntoVentaMH,codPuntoVenta,direccion_dist)VALUES((:_1),(:_2),(:_3),(:_4),(:_5),(:_6),(:_7),(:_8),(:_9),(:_10),(:_11),(:_12),(:_13),(:_14),(:_15),(:_16),(:_17),(:_18)) ",
      {
        replacements: sinUndefined({
          _1: Id,
          _2: e_nit,
          _3: e_nrc,
          _4: e_nombre,
          _5: e_codActividad,
          _6: e_descActividad,
          _7: e_nombreComercial,
          _8: e_tipoEstablecimiento,
          _9: e_departamento,
          _10: e_municipio,
          _11: e_complemento,
          _12: e_telefono,
          _13: e_correo,
          _14: tipoDte === "05" ? "null" : e_codEstableMH,
          _15: tipoDte === "05" ? "null" : e_codEstable,
          _16: tipoDte === "05" ? "null" : e_codPuntoVentaMH,
          _17: tipoDte === "05" ? "null" : e_codPuntoVenta,
          _18: e_distrito,
        }),
        transaction: t,
      }
    );

    //receptor
    // FE (01) identifica al receptor con numDocumento en lugar de nit
    const r_nit = req.body.receptor.nit ?? req.body.receptor.numDocumento;
    const r_nrc = req.body.receptor.nrc;
    const r_nombre = req.body.receptor.nombre;
    const r_codActividad = req.body.receptor.codActividad;
    const r_descActividad = req.body.receptor.descActividad;
    const r_nombreComercial = req.body.receptor.nombreComercial;
    const r_departamento = req.body.receptor.direccion?.departamento;
    const r_municipio = req.body.receptor.direccion?.municipio;
    const r_distrito = req.body.receptor.direccion?.distrito;
    const r_complemento = req.body.receptor.direccion?.complemento;
    const r_telefono = req.body.receptor.telefono;
    const r_correo = req.body.receptor.correo;
    await sequelize.query(
      "INSERT INTO DTE.dbo.receptor(dte_Id,nit,nrc,nombre,codActividad,descActividad,nombreComercial,direccion_depa,direccion_muni,direccion_compl,telefono,correo,direccion_dist)VALUES((:_1),(:_2),(:_3),(:_4),(:_5),(:_6),(:_7),(:_8),(:_9),(:_10),(:_11),(:_12),(:_13))",
      {
        replacements: sinUndefined({
          _1: Id,
          _2: r_nit,
          _3: r_nrc,
          _4: r_nombre,
          _5: r_codActividad,
          _6: r_descActividad,
          _7: r_nombreComercial,
          _8: r_departamento,
          _9: r_municipio,
          _10: r_complemento,
          _11: r_telefono,
          _12: r_correo,
          _13: r_distrito,
        }),
        transaction: t,
      }
    );

    //validasmos si trae algo otrosdocumentos
    if (req.body.otrosDocumentos) {
      const o_codDocAsociado = req.body.otrosDocumentos.codDocAsociado;
      const o_descDocumento = req.body.otrosDocumentos.descDocumento;
      const o_detalleDocumento = req.body.otrosDocumentos.detalleDocumento;
      const o_medicoNombre =
        req.body.otrosDocumentos.detalleDocumento.medico.nombre;
      const o_mediconit = req.body.otrosDocumentos.detalleDocumento.medico.nit;
      const o_medicodocIdentificacion =
        req.body.otrosDocumentos.detalleDocumento.medico.docIdentificacion;
      const o_medicotipoServicio =
        req.body.otrosDocumentos.detalleDocumento.medico.tipoServicio;
      await sequelize.query(
        "INSERT INTO DTE.dbo.otrosDocumentos(dte_id,codDocAsociado,descDocumento,detalleDocumento,medico_nombre,medico_nit,medico_docIdentificacion,medico_tipoServicio)VALUES( (:_1),(:_2),(:_3),(:_4),(:_5),(:_6),(:_7),(:_8) ) ",
        {
          replacements: sinUndefined({
            _1: Id,
            _2: o_codDocAsociado,
            _3: o_descDocumento,
            _4: o_detalleDocumento,
            _5: o_medicoNombre,
            _6: o_mediconit,
            _7: o_medicodocIdentificacion,
            _8: o_medicotipoServicio,
          }),
          transaction: t,
        }
      );
    }
    //Ventas a terceros
    if (req.body.ventaTercero) {
      const vt_nit = req.body.ventaTercero.nit;
      const vt_nombre = req.body.ventaTercero.nombre;
      await sequelize.query(
        "INSERT INTO DTE.dbo.ventaTercero(dte_id,nit,nombre) VALUES((:_1),(:_2),(:_3)) ",
        {
          replacements: sinUndefined({
            _1: Id,
            _2: vt_nit,
            _3: vt_nombre,
          }),
          transaction: t,
        }
      );
    }
    //cuerpDocumento
    //recorremos los iten con un for
    const datos = req.body.cuerpoDocumento || [];
    //console.log(datos);

    for (let i = 0; i < datos.length; i++) {
      const element = datos[i];
      const cp_numItem = element.numItem;
      const cp_tipoItem = element.tipoItem;
      const cp_numeroDocumento = element.numeroDocumento;
      const cp_codigo = element.codigo;
      const cp_codTributo = element.codTributo;
      const cp_descripcion = element.descripcion;
      const cp_cantidad = element.cantidad;
      const cp_uniMedida = element.uniMedida;
      const cp_precioUni = element.precioUni;
      const cp_montoDescu = element.montoDescu;
      const cp_ventaNoSuj = element.ventaNoSuj;
      const cp_ventaExenta = element.ventaExenta;
      const cp_ventaGravada = element.ventaGravada;
      const cp_psv = element.psv;
      const cp_noGravado = element.noGravado;

      //insertamos en la tabla CuerpoDocumento
      const insertCupDoc = await sequelize.query(
        "INSERT INTO DTE.dbo.cuerpoDocumento(dte_Id, numItem,tipoItem,numeroDocumento,codigo,codTributo,descripcion,cantidad,uniMedida,precioUni,montoDescu,ventaNoSuj,ventaExenta,ventaGravada,psv,noGravado) OUTPUT INSERTED.cuerpoDocumento_id AS id VALUES((:_1),(:_2),(:_3),(:_4),(:_5),(:_6),(:_7),(:_8),(:_9),(:_10),(:_11),(:_12),(:_13),(:_14),(:_15),(:_16))",
        {
          replacements: sinUndefined({
            _1: Id,
            _2: cp_numItem,
            _3: cp_tipoItem,
            _4: cp_numeroDocumento,
            _5: cp_codigo,
            _6: cp_codTributo,
            _7: cp_descripcion,
            _8: cp_cantidad,
            _9: cp_uniMedida,
            _10: cp_precioUni,
            _11: cp_montoDescu,
            _12: cp_ventaNoSuj,
            _13: cp_ventaExenta,
            _14: cp_ventaGravada,
            _15: tipoDte === "05" ? 0.0 : cp_psv,
            _16: tipoDte == "05" ? 0.0 : cp_noGravado,
          }),
          type: QueryTypes.SELECT,
          transaction: t,
        }
      );
      const cd_Id = insertCupDoc[0].id;
      //recoremos el tributo para insertado en la tabla
      const _tributo = element.tributos;
      if (_tributo) {
        for (let x = 0; x < _tributo.length; x++) {
          const element = _tributo[x];
          //insertamos en la tabla tributoCuerpoDocumento
          await sequelize.query(
            "INSERT INTO DTE.dbo.tributoCuerpoDocumento(dte_id,cuerpoDocumento_id,item)VALUES((:_1),(:_2),(:_3))",
            {
              replacements: sinUndefined({
                _1: Id,
                _2: cd_Id,
                _3: element,
              }),
              transaction: t,
            }
          );
        }
      }
    }
    //Agregamos resumen
    const re_totalNoSuj = req.body.resumen.totalNoSuj;
    const re_totalExenta = req.body.resumen.totalExenta;
    const re_totalGravada = req.body.resumen.totalGravada;
    const re_subTotalVenta = req.body.resumen.subTotalVentas;
    const re_descuNoSuj = req.body.resumen.descuNoSuj;
    const re_descuExenta = req.body.resumen.descuExenta;
    const re_descuGravada = req.body.resumen.descuGravada;
    const re_porcentajeDescuento = req.body.resumen.porcentajeDescuento;
    const re_totalDescu = req.body.resumen.totalDescu;
    const re_subTotal = req.body.resumen.subTotal;
    // DTE v2: ivaPerci1/ivaRete1 pasan a ivaPerci/ivaRete y reteRenta ya no existe
    const re_ivaPerci1 =
      req.body.resumen.ivaPerci ?? req.body.resumen.ivaPerci1 ?? 0;
    const re_ivaRete1 =
      req.body.resumen.ivaRete ?? req.body.resumen.ivaRete1 ?? 0;
    const re_reteRenta = req.body.resumen.reteRenta ?? 0;
    const re_montoTotalOperacion = req.body.resumen.montoTotalOperacion;
    const re_totalNoGravado = req.body.resumen.totalNoGravado;
    const re_totalPagar = req.body.resumen.totalPagar;
    const re_totalLetras = req.body.resumen.totalLetras;
    const re_saldoFavor = req.body.resumen.saldoFavor;
    const re_condicionOperacion = req.body.resumen.condicionOperacion;
    const re_pagos = req.body.resumen.pagos;
    const re_numPagoElectronico = req.body.resumen.numPagoElectronico;

    // array de tributos
    const re_tributos = req.body.resumen.tributos;
    //Insertamoe en tabla de resumen

    const insertResumen = await sequelize.query(
      "INSERT INTO DTE.dbo.resumen(dte_Id,totalNoSuj,totalExenta,totalGravada,subTotalVentas,descuNoSuj,descuExenta,porcentajeDescuento,totalDescu,subTotal,ivaPerci1,ivaRete1,reteRenta,montoTotalOperacion,totalNoGravado,totalPagar,totalLetras,saldoFavor,condicionOperacion,numPagoEletronico,descuGravada) OUTPUT INSERTED.resumen_id AS id values( (:_1),(:_2),(:_3),(:_4),(:_5),(:_6),(:_7),(:_8),(:_9),(:_10),(:_11),(:_12),(:_13),(:_14),(:_15),(:_16),(:_17),(:_18),(:_19),(:_20),(:_21) )",
      {
        replacements: sinUndefined({
          _1: Id,
          _2: re_totalNoSuj,
          _3: re_totalExenta,
          _4: re_totalGravada,
          _5: re_subTotalVenta,
          _6: re_descuNoSuj,
          _7: re_descuExenta,
          _8: tipoDte === "05" ? 0.0 : re_porcentajeDescuento,
          _9: re_totalDescu,
          _10: re_subTotal,
          _11: re_ivaPerci1,
          _12: re_ivaRete1,
          _13: re_reteRenta,
          _14: re_montoTotalOperacion,
          _15: tipoDte === "05" ? 0.0 : re_totalNoGravado,
          _16: tipoDte === "05" ? 0.0 : re_totalPagar,
          _17: re_totalLetras,
          _18: tipoDte === "05" ? 0.0 : re_saldoFavor,
          _19: re_condicionOperacion,
          _20: tipoDte === "05" ? "null" : re_numPagoElectronico,
          _21: re_descuGravada,
        }),
        type: QueryTypes.SELECT,
        transaction: t,
      }
    );
    const resumen_Id = insertResumen[0].id;
    //recorremos el array  de pagos
    if (re_pagos) {
      for (let y = 0; y < re_pagos.length; y++) {
        const element = re_pagos[y];

        await sequelize.query(
          "INSERT INTO DTE.dbo.pagosresumen(dte_id,resumen_id,codigo,montoPago,referencia,plazo,periodo)VALUES((:_1),(:_2),(:_3),(:_4),(:_5),(:_6),(:_7))",
          {
            replacements: sinUndefined({
              _1: Id,
              _2: resumen_Id,
              _3: element.codigo,
              _4: element.montoPago,
              _5: element.referencia,
              _6: element.plazo,
              _7: element.periodo,
            }),
            transaction: t,
          }
        );
      }
    }

    //recorremos tributos de resumen
    if (re_tributos) {
      for (let e = 0; e < re_tributos.length; e++) {
        const element = re_tributos[e];
        await sequelize.query(
          "INSERT INTO DTE.dbo.tributoresumen(dte_id,resumen_id,codigo,descripcion,valor)VALUES((:_1),(:_2),(:_3),(:_4),(:_5))",
          {
            replacements: sinUndefined({
              _1: Id,
              _2: resumen_Id,
              _3: element.codigo,
              _4: element.descripcion,
              _5: element.valor,
            }),
            transaction: t,
          }
        );
      }
    }

    //Fin de resumen
    //Inicio de extension
    if (req.body.extension) {
      const ex_docuEntrega = req.body.extension.docuEntrega;
      const ex_nombreEntrega = req.body.extension.nombEntrega;
      const ex_docuRecibe = req.body.extension.docuRecibe;
      const ex_nombRecibe = req.body.extension.nombRecibe;
      const ex_observaciones = req.body.extension.observaciones;
      const ex_placaVehiculo = req.body.extension.placaVehiculo;

      await sequelize.query(
        "INSERT INTO DTE.dbo.extension(dte_id,nombEntrega,docuEntrega,nombRecibe,docuRecibe,observaciones,placaVehiculo)VALUES((:_1),(:_2),(:_3),(:_4),(:_5),(:_6),(:_7))",
        {
          replacements: sinUndefined({
            _1: Id,
            _2: ex_nombreEntrega,
            _3: ex_docuEntrega,
            _4: ex_nombRecibe,
            _5: ex_docuRecibe,
            _6: ex_observaciones,
            _7: tipoDte === "05" ? "null" : ex_placaVehiculo,
          }),
          transaction: t,
        }
      );
    }
    //Fin de extension
    //Inicio de apendice
    if (req.body.apendice) {
      const _apendice = req.body.apendice;
      for (let i = 0; i < _apendice.length; i++) {
        const _ap = _apendice[i];

        await sequelize.query(
          "INSERT INTO DTE.dbo.apendice(dte_id,campo,etiqueta,valor)VALUES((:_1),(:_2),(:_3),(:_4))",
          {
            replacements: sinUndefined({
              _1: Id,
              _2: _ap.campo,
              _3: _ap.etiqueta,
              _4: _ap.valor,
            }),
            transaction: t,
          }
        );
      }
    }
    //Fin de Apendice

    //Inicio de Respuesta Ministerio de Hacienda
    await sequelize.query(
      "INSERT INTO DTE.dbo.respuestamh(dte_id,selloRecibido,observaciones)VALUES((:_1),(:_2),'Documento de Proveedores')",
      {
        replacements: sinUndefined({
          _1: Id,
          _2: _selloRecivido,
        }),
        transaction: t,
      }
    );

    await t.commit();
    res.send({ result: insertDTES, success: true, message: [_message] });
  } catch (error) {
    if (t && !t.finished) await t.rollback();
    console.log(error);
    res.send({ result: error.message, success: false, errors: [error.message] });
  }
};

const getDteProveedor = async (req, res) => {
  //consultamos todos los dte de los proveedores
  try {
    const _dataProveedor = await sequelize.query(
      "select Dte_Id,Dte,nombre,procesado,tipoDoc,selloRecibido,codigoGeneracion,fechaemision,montoTotal,Documento,mudulo from dte.dbo.DTES where origen='PROVEEDOR' and tipoDoc='03'",
      {
        type: QueryTypes.SELECT,
      }
    );
    nuevo = JSON.stringify(_dataProveedor);
    nuevo = JSON.parse(nuevo);

    res.send({ result: nuevo, success: true });
  } catch (error) {
    console.log("errror", error);
    res.send({ results: error.message, result: false });
  }
};

const getDteCliente = async (req, res) => {
  //consultamos todos los dte de los proveedores
  const fechaI = req.params.fechaI;
  const fechaF = req.params.fechaF;
  const User = req.cliente;
  const empresa = await Sqlempresa(User[0].empresa);

  try {
    const _dataProveedor = await sequelize.query(
      `select Dte_Id,Dte,nombre,procesado,tipoDoc,selloRecibido,codigoGeneracion,Convert(VarChar, fechaemision, 103) as fechaemision,montoTotal,Documento,mudulo,estado,UpdateDate as fechaProce 
      from 
      dte.dbo.DTES dte
      where 
      origen='CLIENTE' and year(fechaemision)='${fechaI}' and month(fechaemision)='${fechaF}' and tipoDoc in ('01','03','05','11')  and Empresa_id='${User[0].empresa}' and not exists (select * from ${empresa[0].esquemaBD}.FACTURA fa where fa.FACTURA=dte.Dte COLLATE Latin1_General_CS_AS and ANULADA='S' )
      order by fechaemision desc ,dte desc`,
      {
        type: QueryTypes.SELECT,
      }
    );
    nuevo = JSON.stringify(_dataProveedor);
    nuevo = JSON.parse(nuevo);

    res.send({ result: nuevo, success: true });
  } catch (error) {
    console.log("errror", error);
    res.send({ results: error.message, result: false });
  }
};

const getProveedor = async (req, res) => {
  //consultamos todos los dte de los proveedores
  const mes = req.params.mes;
  const ano = req.params.ano;
  const tipo = req.params.tipo;
  const User = req.cliente;

  try {
    const _dataProveedor = await sequelize.query(
      `select Dte_Id,Dte,nombre,procesado,tipoDoc,selloRecibido,codigoGeneracion,Convert(VarChar, fechaemision, 103) as fechaemision,montoTotal,Documento,mudulo,estado,UpdateDate as fechaProce from dte.dbo.DTES where origen='PROVEEDOR' and year(fechaemision)='${ano}' and MONTH(fechaemision)='${mes}' and tipoDoc ='${tipo}' and Empresa_id='${User[0].empresa}' order by fechaemision desc ,dte desc `,
      {
        type: QueryTypes.SELECT,
      }
    );
    nuevo = JSON.stringify(_dataProveedor);
    nuevo = JSON.parse(nuevo);

    res.send({ result: nuevo, success: true });
  } catch (error) {
    console.log("errror", error);
    res.send({ results: error.message, result: false });
  }
};

const getDteObservaciones = async (req, res) => {
  try {
    const dteId = req.params.dteId;
    const _dataProveedor = await sequelize.query(
      `select descripcion from dte.dbo.observaciones where dte_id=${dteId} `,
      {
        type: QueryTypes.SELECT,
      }
    );
    nuevo = JSON.stringify(_dataProveedor);
    nuevo = JSON.parse(nuevo);

    res.send({ result: nuevo, success: true });
  } catch (error) {
    console.log("errror", error);
    res.send({ results: error.message, result: false });
  }
};
const getDteProveedorId = async (req, res) => {};
const putDteProveedor = async (req, res) => {
  const idDte = req.params.id2;
  const _selloRecibido = req.params.id3;

  try {
    const editDte = sequelize.query(
      `update DTE.dbo.DTES set selloRecibido=upper('${_selloRecibido}') where Dte_Id=${idDte}`,
      {
        type: QueryTypes.SELECT,
      }
    );
    res.send({ resul: editDte, success: true });
  } catch (error) {
    res.send({ resul: [], success: true, errors: [error] });
  }
};

// Tablas hijas de DTES (sin ON DELETE CASCADE), en orden para respetar las FK
const TABLAS_HIJAS_DTE = [
  "tributoCuerpoDocumento",
  "cuerpoDocumento",
  "pagosresumen",
  "tributoresumen",
  "resumen",
  "observaciones",
  "respuestamh",
  "apendice",
  "documentoRelacionado",
  "emisor",
  "receptor",
  "extension",
  "otrosDocumentos",
  "ventaTercero",
  "subjetoExcluido",
  "identificacion",
];

// Elimina un DTE recibido de proveedor (p. ej. uno guardado a medias) para
// poder cargar de nuevo el JSON. Solo si no fue aplicado a CxP ni a caja chica.
const deleteDteProveedor = async (req, res) => {
  const User = req.cliente;
  const _id = req.params.id;
  const noSePuede = (mensaje) =>
    res.send({ result: [], success: false, errors: [mensaje] });
  let t;
  try {
    if (!/^\d+$/.test(String(_id))) return noSePuede("Id de DTE no valido");
    const empresa = await Sqlempresa(User[0].empresa);
    const esquema = empresa[0].esquemaBD;

    const _dteData = await sequelize.query(
      "select Dte_Id,Dte,codigoGeneracion,documento,procesado,estado,mudulo,tipoDoc,firma from dte.dbo.DTES where Dte_Id=(:id) and origen='PROVEEDOR' and Empresa_id=(:empresa)",
      {
        replacements: { id: _id, empresa: User[0].empresa },
        type: QueryTypes.SELECT,
      }
    );
    if (_dteData.length === 0) return noSePuede("No se encontro el DTE de proveedor");
    const _dte = _dteData[0];

    // Los sujeto excluido (14) tambien se guardan con origen PROVEEDOR pero los
    // emitimos nosotros (llevan firma y sello de MH): esos no se borran
    if (_dte.tipoDoc === "14" || _dte.firma) {
      return noSePuede(`El DTE ${_dte.Dte} fue emitido por la empresa, no se puede eliminar`);
    }

    if (_dte.procesado || String(_dte.estado || "").toUpperCase() === "PROCESADO") {
      const modulo = { CP: "Cuentas por Pagar", CH: "Caja Chica" }[_dte.mudulo] || "otro modulo";
      return noSePuede(`El DTE ${_dte.Dte} ya fue aplicado en ${modulo}, no se puede eliminar`);
    }

    // Respaldo contra Softland por si la bandera de DTES no se actualizo
    const _enCajaChica = await sequelize.query(
      `select top 1 VALE from coagro2.${esquema}.DOCS_SOPORTE where DOCUMENTO_FISCAL=(:codigo)`,
      { replacements: { codigo: _dte.codigoGeneracion }, type: QueryTypes.SELECT }
    );
    if (_enCajaChica.length > 0) {
      return noSePuede(
        `El DTE ${_dte.Dte} esta aplicado en Caja Chica (vale ${_enCajaChica[0].VALE}), no se puede eliminar`
      );
    }
    const _proveedor = await sequelize.query(
      `EXEC dte.dbo.dte_proveedor '${_dte.documento}','${esquema}'`,
      { type: QueryTypes.SELECT }
    );
    const _enCP = await sequelize.query(
      `select top 1 PROVEEDOR,DOCUMENTO from coagro2.${esquema}.DOCUMENTOS_CP where DOCUMENTO like (:documento) ${
        _proveedor.length > 0 ? "and PROVEEDOR=(:proveedor)" : ""
      }`,
      {
        replacements: {
          documento: `${_dte.Dte}-%`,
          proveedor: _proveedor[0]?.PROVEEDOR ?? null,
        },
        type: QueryTypes.SELECT,
      }
    );
    if (_enCP.length > 0) {
      return noSePuede(
        `El DTE ${_dte.Dte} esta aplicado en Cuentas por Pagar (${_enCP[0].DOCUMENTO}), no se puede eliminar`
      );
    }

    t = await sequelize.transaction();
    for (const tabla of TABLAS_HIJAS_DTE) {
      await sequelize.query(`DELETE FROM DTE.dbo.${tabla} WHERE dte_Id=(:id)`, {
        replacements: { id: _id },
        transaction: t,
      });
    }
    // Se repite la condicion por si se aplico mientras tanto
    const [, borrados] = await sequelize.query(
      "DELETE FROM DTE.dbo.DTES WHERE Dte_Id=(:id) and origen='PROVEEDOR' and tipoDoc<>'14' and firma is null and procesado=0 and isnull(estado,'')<>'PROCESADO'",
      { replacements: { id: _id }, transaction: t }
    );
    if (!borrados) {
      await t.rollback();
      return noSePuede(`El DTE ${_dte.Dte} ya fue aplicado, no se puede eliminar`);
    }
    await t.commit();

    res.send({
      result: { Dte_Id: _dte.Dte_Id, Dte: _dte.Dte },
      success: true,
      message: [`DTE ${_dte.Dte} eliminado, puede cargar de nuevo el JSON`],
    });
  } catch (error) {
    if (t && !t.finished) await t.rollback();
    console.log(error);
    noSePuede(error.message);
  }
};

const cargarCPSoftland = async (req, res) => {
 const User = req.cliente;
  const empresa = await Sqlempresa(User[0].empresa);

  try {
    const _dteData = await sequelize.query(
      `select dte,nombre,CONVERT(varchar,fechaemision,103) as fechaemision,montoTotal,documento,tipoDoc,selloRecibido from dte.dbo.dtes where Dte_id=${req.body.id} and empresa_id=${User[0].empresa} `,
      {
        type: QueryTypes.SELECT,
      }
    );

    const _dte = _dteData[0].dte;
    const _tipoDoc = _dteData[0].tipoDoc;
    const _selloRecibido = _dteData[0].selloRecibido;
    const _nombre = _dteData[0].nombre;
    const _fecha = _dteData[0].fechaEmision;
    const _nitProveedor = _dteData[0].documento;
    //consultamos los subtipos de documentos que tenemos en sofland segun el tipoDoc que envia
    // si es tipo 01 , 03 es tipo fac
 const _subtipoDocCp = await sequelize.query(`select TIPO,SUBTIPO,DESCRIPCION,cat002 from coagro2.${empresa[0].esquemaBD}.SUBTIPO_DOC_CP where cat002='${_tipoDoc} `,
      {
        type: QueryTypes.SELECT,
      }
      
    );
    //Obtenemos codigo de porveedor
  console.log(empresa,'empresa');
    const _proveedor = await sequelize.query(
      `EXEC dte.dbo.dte_proveedor '${_nitProveedor}','${empresa[0].esquemaBD}'`,
      {
        type: sequelize.QueryTypes.SELECT,
      }
    );
    const _codigoProve = _proveedor[0];

    //consultamos maestro de proveedor
    const _datoProveedor = await sequelize.query(`select PROVEEDOR,CONTRIBUYENTE,CONDICION_PAGO,CODIGO_IMPUESTO,MONEDA from coagro2.${empresa[0].esquemaBD}.proveedor where proveedor='${_codigoProve.PROVEEDOR} `,
      {
        type: QueryTypes.SELECT,
      }
      
    );  

    const _dataProveeCondPago = _datoProveedor.CONDICION_PAGO;
    const _dataProveeCodImpuesto = _datoProveedor.CODIGO_IMPUESTO;

    //consulamos las condicones de pago

const _condicionPago = await sequelize.query(`SELECT CONDICION_PAGO,DESCRIPCION,DIAS_NETO,cat016,cat017,cat018 from coagro2.${empresa[0].esquemaBD}.CONDICION_PAGO where CONDICION_PAGO='${_dataProveeCondPago} `,
      {
        type: QueryTypes.SELECT,
      }
      
    );
const _Impuesto = await sequelize.query(`SELECT IMPUESTO,DESCRIPCION,IMPUESTO1,IMPUESTO2 from coagro2.${empresa[0].esquemaBD}.IMPUESTO where IMPUESTO='${_dataProveeCodImpuesto} `,
      {
        type: QueryTypes.SELECT,
      }
      
    );
    //Preparamos la data para envi

    res.send({ result: {}, success: true });
  } catch (error) {
    res.send({ result: {}, success: true, errors: [error] });
  }
};

const getCargaCPSoftland = async (req, res) => {
  const User = req.cliente;
  const _id = req.params.id;
  const noSePuede = (mensaje) =>
    res.send({ result: [], success: false, errors: [mensaje] });
  try {
    if (!/^\d+$/.test(String(_id))) return noSePuede("Id de DTE no valido");
    const empresa = await Sqlempresa(User[0].empresa);
    const _dteData = await sequelize.query(
      `select dte,nombre,fechaemision as fechadoc, CONVERT(varchar,fechaemision,103) as fechaemision,montoTotal,documento,tipoDoc,selloRecibido,codigoGeneracion from dte.dbo.dtes where Dte_id=${_id} and empresa_id='${empresa[0].Empresa_id}' `,
      {
        type: QueryTypes.SELECT,
      }
    );
    if (_dteData.length === 0) return noSePuede("No se encontro el DTE");

    const _dte = _dteData[0].dte;
    const _tipoDoc = _dteData[0].tipoDoc;
    const _selloRecibido = _dteData[0].selloRecibido;
    const _nombre = _dteData[0].nombre;
    const _fecha = _dteData[0].fechaemision;
    const _fechaDoc = _dteData[0].fechadoc;
    const _nitProveedor = _dteData[0].documento;
    const _codigoGeneracion = _dteData[0].codigoGeneracion;
    let _tipo = "";
    if (
      _tipoDoc === "03" ||
      _tipoDoc === "02" ||
      _tipoDoc === "11" ||
      _tipoDoc === "14" ||
      _tipoDoc === "15"
    ) {
      _tipo = "FAC";
    }
    if (_tipoDoc === "05") {
      _tipo = "N/C";
    }
    if (_tipoDoc === "06") {
      _tipo = "N/D";
    }
    if (_tipoDoc === "07") {
      _tipo = "RET";
    }

    //resumen de ventas
    const _resumen = await sequelize.query(
      `select totalNoSuj,totalExenta,totalGravada,subTotalVentas,descuNoSuj,descuExenta,descuGravada,porcentajeDescuento,totalDescu,subTotal,totalPagar,montoTotalOperacion,condicionOperacion from DTE.dbo.resumen where dte_Id=${_id} `,
      {
        type: QueryTypes.SELECT,
      }
    );

    if (_resumen.length === 0) {
      return noSePuede(
        `El DTE ${_dte} esta incompleto (no tiene resumen). Eliminelo y vuelva a cargar el JSON`
      );
    }

    const _resuTotalNoSuj = _resumen[0].totalNoSuj;
    const _resuTotalExenta = _resumen[0].totalExenta;
    const _resuTotalGravada = _resumen[0].totalGravada;
    const _resuSubTotalVentas = _resumen[0].SubTotalVentas;
    const _resuDescuNoSuj = _resumen[0].DescuNoSuj;
    const _resuDescuExenta = _resumen[0].DescuExenta;
    const _resuDescuGrava = _resumen[0].DescuGrava;
    const _resuPorcentajeDescuento = _resumen[0].PorcentajeDescuento;
    const _resuTotalDescu = _resumen[0].TotalDescu;
    const _resuSubTotal = _resumen[0].subTotal;
    const _resuTotalPagar = _resumen[0].totalPagar;
    const _resuCondicionPagar = _resumen[0].condicionOperacion;
    const _resuMontoTotalOperacion = _resumen[0].montoTotalOperacion;

    //Tributos de resumen
    const _Tributoresumen = await sequelize.query(
      `select codigo,valor from DTE.dbo.tributoresumen where dte_Id=${_id} `,
      {
        type: QueryTypes.SELECT,
      }
    );
    let _Impuesto1 = "0.0";
    let _fovial = "0.0";
    let _cotrans = "0.0";
    for (let x = 0; x < _Tributoresumen.length; x++) {
      const element = _Tributoresumen[x];
      //Ivaaaaa
      if (element.codigo == "20") {
        _Impuesto1 = element.valor;
      }
      //fovial
      if (element.codigo == "D1") {
        _fovial = element.valor;
      }

      //cotrans
      if (element.codigo == "C8") {
        _cotrans = element.valor;
      }
    }

    //consultamos los subtipos de documentos que tenemos en sofland segun el tipoDoc que envia
    // si es tipo 01 , 03 es tipo fac
  const _subtipoDocCp = await sequelize.query(
      `select TIPO,SUBTIPO,DESCRIPCION,cat002 from coagro2.${empresa[0].esquemaBD}.subtipo_doc_cp where cat002='${_tipoDoc}'`,
      {
        type: sequelize.QueryTypes.SELECT,
      }
    );

    //Obtenemos codigo de porveedor

    const _proveedor = await sequelize.query(
      `EXEC dte.dbo.dte_proveedor '${_nitProveedor}','${empresa[0].esquemaBD}'`,
      {
        type: sequelize.QueryTypes.SELECT,
      }
    );

    if (_proveedor.length === 0) {
      return noSePuede(
        `No existe Proveedor en Cuentas Por Pagar ${_nombre} y su NIT ${_nitProveedor}`
      );
    }
    const _codigoProve = _proveedor[0];


    //consultamos maestro de proveedor
const _datoProveedor = await sequelize.query(
      `SELECT PROVEEDOR,CONTRIBUYENTE,CONDICION_PAGO,CODIGO_IMPUESTO,MONEDA FROM coagro2.${empresa[0].esquemaBD}.PROVEEDOR where proveedor='${_codigoProve.PROVEEDOR}'`,
      { type: QueryTypes.SELECT }
    );
    if (_datoProveedor.length === 0) {
      return noSePuede(`No se encontro el proveedor ${_codigoProve.PROVEEDOR}`);
    }


    const _dataProveeCondPago = _datoProveedor[0].CONDICION_PAGO;
    const _dataProveeCodImpuesto = _datoProveedor[0].CODIGO_IMPUESTO;
    const _dataProveeCodMoneda = _datoProveedor[0].MONEDA;

const _condicionPago = await sequelize.query(
      `select CONDICION_PAGO, DESCRIPCION,DIAS_NETO,cat016,cat017,cat018 from coagro2.${empresa[0].esquemaBD}.CONDICION_PAGO where CONDICION_PAGO='${_dataProveeCondPago}'`,
      { type: QueryTypes.SELECT }
    );
    if (_condicionPago.length === 0) {
      return noSePuede(
        `El proveedor ${_codigoProve.PROVEEDOR} no tiene una condicion de pago valida (${_dataProveeCondPago})`
      );
    }
      const _Impuesto = await sequelize.query(
      `select IMPUESTO,DESCRIPCION,IMPUESTO1,IMPUESTO2 from coagro2.${empresa[0].esquemaBD}.IMPUESTO where IMPUESTO='${_dataProveeCodImpuesto}'`,
      { type: QueryTypes.SELECT }
    );

    moment.locale("fr");
    moment().format("L");

    const date = moment(new Date(_fechaDoc));
    const momentDate = moment(date).format("DD/MM/YYYY");

    //fechavence

    const addDay = moment(momentDate, "DD/MM/YYYY").add(
      _condicionPago.DIAS_NETO,
      "days"
    );

    //Preparamos la data para envi
    let _monto, _saldo, _subtotal, _impueto1, _impuesto2;
    if (_tipoDoc === "14") {
      _monto = _resuTotalPagar;
      _saldo = _resuTotalPagar;
      _subtotal = _resuTotalPagar;
    } else {
      _monto = _resuMontoTotalOperacion;
      _saldo = _resuMontoTotalOperacion;
      _subtotal = _resuTotalGravada;
    }
    const data = {
      proveedor: _datoProveedor[0].PROVEEDOR,
      nombre: _nombre,
      dte: _dte,
      codigoGeneracion: _codigoGeneracion,
      TipoDoc: _tipo,
      subTipoDoc: _tipoDoc,
      fechaDoc: _fecha,
      monto: _monto,
      saldo: _saldo,
      subtotal: _subtotal,
      impuesto1: _Impuesto1,
      impuesto2: _resuTotalExenta + _resuTotalNoSuj,
      fovial: _fovial,
      cotrans: _cotrans,
      condicion_pago: _condicionPago[0].CONDICION_PAGO,
      diasNeto: _condicionPago[0].DIAS_NETO,
      moneda: _dataProveeCodMoneda,
      //   subtipo: _subtipoDocCp,
      fechaVence: moment(addDay).format("DD/MM/YYYY"),
      codigoImpuesto: _dataProveeCodImpuesto,
      selloRecibido: _selloRecibido,
    };
   console.log('datos para formulario',data);
    res.send({ result: [data], success: true });
  } catch (error) {
    console.log("errror", error);
    noSePuede(error.message);
  }
};

const getDteDescargarPdf = async (req, res) => {
  const dteId = req.params.dte;
  const User = req.cliente;
  const _parte1 = dteId.substring(0, 15);
  const _parte2 = dteId.substring(19, 34);
  const _numeroC = _parte1 + "-" + _parte2;
  const _tipo = dteId.substring(4, 6);
  const _ano = dteId.substring(16, 18);
  const _ano2 = "20" + _ano;

  const empresa = await Sqlempresa(User[0].empresa);

  res.header("Access-Control-Allow-Origin", "*");
  res.header("Content-Disposition");
  res.header("Access-Control-Allow-Headers", "Content-Disposition");
  res.header("content-type", "application/text");
  res.download(
    `./storage/pdf/${empresa[0].esquemaBD}/dte${_tipo}/${_ano2}/${_numeroC}.pdf`
  );
};

const getCliente = async (req, res) => {
  try {
    const dte = req.params.dte;
    const User = req.cliente;
    const empresa = await Sqlempresa(User[0].empresa);
    const cliente = await SqlDocumentoCC(dte, empresa[0].esquemaBD);
    if (cliente.length > 0) {
      const _correo = await SqlCliente(
        cliente[0].CLIENTE,
        empresa[0].esquemaBD
      );
      res.send({ result: _correo, success: true });
    } else {
      res.send({ result: "digite coreo", success: true });
    }
  } catch (error) {
    console.log(error);
  }
};
const getConsecutivo = async (req, res) => {
  try {
    const consecutivo = req.params.consecutivo;
    const User = req.cliente;
    const empresa = await Sqlempresa(User[0].empresa);
    console.log("empresa", empresa);
    const _con = await sequelize.query(
      `EXEC dte.dbo.dte_Consecutivo '${consecutivo}','${empresa[0].esquemaBD}'`,
      {
        type: sequelize.QueryTypes.SELECT,
      }
    );
    res.send({ result: _con, success: true });
  } catch (error) {
    console.log(error);
  }
};
const putConsecutivo = async (req, res) => {
  try {
    const consecutivo = req.params.consecutivo;
    const User = req.cliente;
    const empresa = await Sqlempresa(User[0].empresa);
    const _con = await sequelize.query(
      `EXEC dte.dbo.dte_Consecutivo '${consecutivo}','${empresa[0].esquemaBD}'`,
      {
        type: sequelize.QueryTypes.SELECT,
      }
    );

    const _cons01 = _con[0].ULTIMO_VALOR.substring(0, 19);
    const _cons02 = _con[0].ULTIMO_VALOR.substring(19, 34);
    const _valor = parseFloat(_cons02) + 1;
    const strValor = _valor.toString();
    const _newValor = strValor.padStart(15, "0");
    const dteNew = _cons01 + _newValor;

    const _upadte = await sequelize.query(
      `EXEC dte.dbo.dte_ConsecutivoUpdate '${consecutivo}','${dteNew}','${empresa[0].esquemaBD}'`,
      {
        type: sequelize.QueryTypes.SELECT,
      }
    );

    res.send({ result: dteNew, success: true });
  } catch (error) {
    console.log(error);
  }
};

const ticketPdf = async (req, res) => {
  try {
    const cliente = req.cliente;
    const id = req.params.id;
    const empresa = await Sqlempresa(cliente[0].empresa);

    const _receptor = await sequelize.query(
      `select nit,nrc,nombre,descActividad,nombreComercial,direccion_compl, telefono,correo from dte.dbo.receptor where dte_id=${id}`,
      {
        type: sequelize.QueryTypes.SELECT,
      }
    );

    const _linea = await sequelize.query(
      `select fl.bodega,art.DESCRIPCION as nombre, cu.cantidad,cu.precioUni,cu.montoDescu,fl.PORC_DESC_LIN as porDesc,cu.ventaNoSuj+cu.ventaExenta+cu.ventaGravada as totalLinea , fl.lote, CONVERT( varchar, lo.FECHA_VENCIMIENTO,105) as fechaVence
        from 
        dte.dbo.cuerpoDocumento cu,
        dte.dbo.dtes dte,
        COAGRO2.cincoh.factura_Linea fl,
		COAGRO2.CINCOH.ARTICULO art,
		COAGRO2.CINCOH.lote lo
        where cu.dte_id=${id} and cu.dte_Id=dte.Dte_Id and dte.Dte=fl.factura and cu.numItem=fl.LINEA+1 and fl.articulo=art.articulo and fl.articulo=lo.articulo and fl.lote=lo.LOTE order by cu.numItem`,
      {
        type: sequelize.QueryTypes.SELECT,
      }
    );
    const _resumen = await sequelize.query(
      `select totalNoSuj,totalExenta,totalGravada,subTotalVentas,totalDescu,subTotal,ivaPerci1,ivaRete1,reteRenta,montoTotalOperacion,totalPagar,totalLetras from dte.dbo.resumen where dte_id=${id}`,
      {
        type: sequelize.QueryTypes.SELECT,
      }
    );
    const _iva = await sequelize.query(
      `select valor from DTE.dbo.tributoresumen  where dte_Id=${id}`,
      {
        type: sequelize.QueryTypes.SELECT,
      }
    );

    let montoIva;
    if (_iva.length > 0) {
      montoIva = _iva[0].valor;
    } else {
      montoIva = 0.0;
    };
const _Cliente = await sequelize.query(
      `select VALOR from dte.dbo.apendice where dte_Id=${id} and campo='CLIENTE'`,
      {
        type: sequelize.QueryTypes.SELECT,
      }
    );

const _Vendedor = await sequelize.query(
      `select VALOR from dte.dbo.apendice where dte_Id=${id} and campo='VENDEDOR'`,
      {
        type: sequelize.QueryTypes.SELECT,
      }
    );
    const _Nombre = await sequelize.query(
      `select VALOR from dte.dbo.apendice where dte_Id=${id} and campo='NOMBRE'`,
      {
        type: sequelize.QueryTypes.SELECT,
      }
    );
    const vendedor = _Vendedor[0].VALOR + "-" + _Nombre[0].VALOR;
    const _documento = await sequelize.query(
      `select doc.DOCUMENTO as doc, convert(varchar, doc.FECHA_DOCUMENTO,105) as fechaDocumento, CONVERT(varchar, doc.FECHA_VENCE,105) as fechaDocVence, doc.CONDICION_PAGO  as condicionPago,cod.DIAS_NETO as diasNeto,cod.DESCRIPCION as formaPago
      from 
      dte.dbo.dtes dte,
      COAGRO2.CINCOH.DOCUMENTOS_CC doc ,
      COAGRO2.CINCOH.CONDICION_PAGO cod
      where dte.Dte_Id=${id} and dte.dte=doc.documento and doc.condicion_pago=cod.condicion_pago`,
      {
        type: sequelize.QueryTypes.SELECT,
      },
    );

    const data = {
      empresa: empresa,
      linea: _linea,
      resumen: _resumen,
      receptor: _receptor,
      iva: montoIva,
      cliente: _Cliente[0].VALOR,
      vendedor: vendedor,
      documento: _documento
    };
    res.send({ result: [data], success: true });
  } catch (error) {}
};
module.exports = {
  postDteProveedor,
  getDteProveedor,
  putDteProveedor,
  deleteDteProveedor,
  cargarCPSoftland,
  getCargaCPSoftland,
  getDteCliente,
  getDteObservaciones,
  getDteDescargarPdf,
  getCliente,
  getProveedor,
  getConsecutivo,
  putConsecutivo,
  ticketPdf,
};
