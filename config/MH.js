const { subtipoDocCCModel, documentoModel } = require("../models");
const {
  Sqlempresa,
  SqlFactura,
  SqlCliente,
  SqlDocumentoCC,
  SqlClienteExp,
  SqlDocumentoCPDte14,
  SqlDocumentoCPDte07,
  SqlDireEmbarque,
} = require("../sqltx/sql");
const moment = require("moment");
const { sequelize } = require("./mssql");
const { QueryTypes } = require("sequelize");
const { watch } = require("fs");
const { validaDte } = require("../utils/validaDte");
const logger = require("../utils/logger");

// ---------------------------------------------------------------------
// Normativa DTE v2.0 (MH 2026). Cada empresa pasa a v2 cuando su columna
// de versión en DTE.dbo.empresa llega a la versión nueva (Fase 6). Mientras
// tanto se sigue armando el JSON v1 exactamente como antes.
// ---------------------------------------------------------------------
const VERSION_V2 = { "01": 2, "03": 4, "04": 4, "05": 4, "06": 4, "07": 2, "11": 3, "14": 2 };
// Columna de versión que usa identificacion() para cada tipo (04 y 05 usan la de 03)
const COLUMNA_VERSION = {
  "01": "versionDte01",
  "03": "versionDte03",
  "04": "versionDte03",
  "05": "versionDte03",
  "06": "versionDte06",
  "07": "versionDte07",
  "11": "versionDte11",
  "14": "versionDte14",
};
const esV2 = (empresa, tipoDte) => {
  const fila = Array.isArray(empresa) ? empresa[0] : empresa;
  const version = Number(fila?.[COLUMNA_VERSION[tipoDte]]);
  return !!VERSION_V2[tipoDte] && version >= VERSION_V2[tipoDte];
};

// Dirección MH. En v2 lleva distrito (CAT-008) y los códigos nuevos de
// municipio (CAT-013), que vienen de erpadmin.CLIENTE_CIA vía dte_Cliente
// (DEPTO_MH, MUNI_MH, DISTRITO_MH). En v1 se mantiene ZONA como siempre.
const direccionCliente = (cli, complemento, v2) => {
  if (!v2) {
    return {
      departamento: cli.ZONA.substring(0, 2),
      municipio: cli.ZONA.substring(2, 4),
      complemento,
    };
  }
  return {
    departamento: cli.DEPTO_MH,
    municipio: cli.MUNI_MH,
    distrito: cli.DISTRITO_MH,
    complemento,
  };
};

// DUI del receptor (tipoDocumento 13). v1: "########-#". v2: 9 dígitos sin guion;
// Hacienda rechazó "04189757-1" en FE v2 con "#/receptor/numDocumento no cumple
// el formato requerido" (regla del servidor, no está en el esquema).
const duiMH = (contribuyente, v2) => {
  const digitos = String(contribuyente ?? "").replace(/\D/g, "");
  return v2 ? digitos.substring(0, 9) : digitos.substring(0, 8) + "-" + digitos.substring(8, 9);
};

// País del receptor FEX (CAT-020). v1: código numérico (9483). v2: ISO de 2 letras;
// Hacienda rechazó "9483" en FEX v3 con "#/receptor/codPais excede el tamaño
// permitido" (2026-12-16). El ERP lo trae de CLIENTE.ZONA con ambos formatos.
const PAIS_V1_A_ISO = {
  9483: "GT", // Guatemala
  9501: "HN", // Honduras
  HOND: "HN",
};
const paisMH = (zona, v2) => {
  const cod = String(zona ?? "").trim().toUpperCase();
  if (!v2) return cod;
  return PAIS_V1_A_ISO[cod] || cod;
};

const direccionEmpresa = (emp, v2) => {
  const dir = {
    departamento: emp.departamento,
    municipio: emp.municipio,
    complemento: emp.complementoDir,
  };
  if (v2) dir.distrito = emp.distrito;
  return dir;
};

// En v2 el emisor de los DTE ya no lleva estos campos (sí los eventos)
const quitarCamposEmisorV1 = (e) => {
  delete e.tipoEstablecimiento;
  delete e.codEstableMH;
  delete e.codPuntoVentaMH;
  return e;
};
const _ambiente = process.env.DTE_AMBIENTE;
const _moneda = process.env.MONEDA;

// El firmador responde 200 también cuando falla: {status:"ERROR", body:{codigo,mensaje}}.
// Antes se devolvía ese body y se guardaba/enviaba "[object Object]" como firma.
// 803 = clave privada incorrecta; 812 = no existe el .crt del NIT.
const firmaDeRespuesta = (data, nit) => {
  if (data?.status === "OK" && typeof data.body === "string") return data.body;
  logger.error(
    `Firmador rechazó NIT ${nit}: ${data?.body?.codigo} ${data?.body?.mensaje}`,
    { controller: "MH", action: "firmaMH" }
  );
  return "ERROR";
};

const firmaMH = async (datos, empresa) => {
  try {
    // Validación local contra los esquemas MH v2 (ver utils/validaDte.js).
    // En modo "log" solo registra; en modo "bloquear" no firma si falla.
    const _validacion = validaDte(datos.dteJson, {
      ref: datos.dteJson?.identificacion?.numeroControl,
    });
    if (
      !_validacion.valido &&
      (process.env.DTE_VALIDAR || "log").toLowerCase() === "bloquear"
    ) {
      return "ERROR";
    }
    if (empresa[0].ambiente === "01") {
      const response = await fetch(
        `http://18.191.200.198:8114/firmardocumento/`,
        {
          body: JSON.stringify(datos),
          headers: {
            "Content-Type": "application/json; charset=UTF-8",
          },
          method: "POST",
        }
      );
      if (!response.ok) {
        // You can parse error response or just throw
        const errorText = await response.text();
        throw new Error(
          `HTTP error! status: ${response.status}, message: ${errorText}`
        );
      }

      return firmaDeRespuesta(await response.json(), datos.nit);
    }
    if (empresa[0].ambiente === "00") {
      const response = await fetch(
        `http://18.191.200.198:8113/firmardocumento/`,
        {
          body: JSON.stringify(datos),
          headers: {
            "Content-Type": "application/json; charset=UTF-8",
          },
          method: "POST",
        }
      );
      if (!response.ok) {
        // You can parse error response or just throw
        const errorText = await response.text();
        throw new Error(
          `HTTP error! status: ${response.status}, message: ${errorText}`
        );
      }

      return firmaDeRespuesta(await response.json(), datos.nit);
    }
  } catch (error) {
    console.log("firanaerrore", error);
    return "ERROR";
  }
};
const autorizacionMh = async (empresa) => {
  try {
    const _empresa = await Sqlempresa(empresa);
    if (_empresa[0].ambiente === "00") {
      const response = await fetch(
        `https://apitest.dtes.mh.gob.sv/seguridad/auth`,
        {
          body: new URLSearchParams({
            user: _empresa[0].userApi,
            pwd: _empresa[0].pwdApi,
          }),
          headers: {
            "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
          },
          method: "POST",
        }
      );
      const data = await response.json();
      return data.body;
    }
    if (_empresa[0].ambiente === "01") {
      const response = await fetch(
        `https://api.dtes.mh.gob.sv/seguridad/auth`,
        {
          body: new URLSearchParams({
            user: _empresa[0].userApi,
            pwd: _empresa[0].pwdApi,
          }),
          headers: {
            "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
          },
          method: "POST",
        }
      );
      const data = await response.json();
      return data.body;
    }
    //const response = await fetch(`https://api.dtes.mh.gob.sv/seguridad/auth`, {
  } catch (error) {
    return "ERROR";
  }
};
//identificacion
const identificacion = async (_tipoDoc, _empresa, _factura) => {
  try {
    const datosEmpresa = await Sqlempresa(_empresa);
    let _VersionDte = "";
    switch (_tipoDoc) {
      case "01":
        _VersionDte = datosEmpresa[0].VersionDte01;
        break;
      case "03":
        _VersionDte = datosEmpresa[0].VersionDte03;
        break;
      case "04":
        _VersionDte = datosEmpresa[0].VersionDte03;
        break;
      case "05":
        _VersionDte = datosEmpresa[0].VersionDte05;
        break;
      case "11":
        _VersionDte = datosEmpresa[0].VersionDte11;
        break;
      case "14":
        _VersionDte = datosEmpresa[0].versionDte14;
        break;
      case "07":
        _VersionDte = datosEmpresa[0].VersionDte07;
        break;
      default:
        break;
    }

    const datosFactura = await datosFac(
      _factura,
      _tipoDoc,
      datosEmpresa[0].esquemaBD
    );

    //CONSULTAMOS EL SUBTIPO DEL DOCUMENTO
    //consultamos el cliente con los datos

    const uuid = require("uuid");
    const _codigoGeneracion = uuid.v4().toUpperCase();
    let _fechaNueva = "";
    let _hora = "";
    if (_tipoDoc === "04") {
      _fechaNueva = moment
        .tz(datosFactura[0].FECHA, "America/El_Salvador")
        .format("YYYY-MM-DD");
      _hora = datosFactura[0].HORA;
    }
    if (_tipoDoc === "14") {
      _fechaNueva = _factura.aplicacion.fecha;
      // fecha actual
      let date = new Date();
      let hora = date.getHours().toString().padStart(2, "0");
      let minu = date.getMinutes().toString().padStart(2, "0");
      _hora = hora + ":" + minu + ":" + "00";
    } else {
      if (datosEmpresa[0].ambiente === "00") {
        _fechaNueva = "2025-05-11";
      }
      if (datosEmpresa[0].ambiente === "01") {
        _fechaNueva = datosFactura[0].FECHA_DOCUMENTO;
      }

      /*
      _fechaNueva = datosFactura[0].FECHA_DOCUMENTO;
      _fechaNueva = moment
        .tz(datosFactura[0].FECHA_DOCUMENTO, "America/El_Salvador")
        .format("YYYY-MM-DD");
      */
      _hora = datosFactura[0].CreateDate;
    }

    //CONSTRUIMOS EL SEGMENTO IDENTIFICACION
    let _demoFa = "";
    if (_tipoDoc === "14") {
      _demoFa = _factura.aplicacion.dte;
    } else {
      _demoFa = _factura;
    }

    //const _demoFa = "DTE-04-00000000-24-000000000000053";
    let _numeroC = "";
    if (_demoFa.length >= 31) {
      const _parte1 = _demoFa.substring(0, 15);
      const _parte2 = _demoFa.substring(19, 34);
      _numeroC = _parte1 + "-" + _parte2;
    } else {
      // Número sin año intermedio: se usa tal cual (antes quedaba vacío)
      _numeroC = _demoFa;
    }

    if (_tipoDoc === "11") {
      // FEX v1 usaba "motivoContigencia"; FEX v3 usa "motivoContin" como los demás
      const _motivo = esV2(datosEmpresa, "11") ? "motivoContin" : "motivoContigencia";
      const identificacion = {
        version: datosEmpresa[0].versionDte11,
        ambiente: datosEmpresa[0].ambiente,
        tipoDte: _tipoDoc,
        //numeroControl: _factura,
        numeroControl: _numeroC,
        codigoGeneracion: _codigoGeneracion.toUpperCase(),
        tipoModelo: 1,
        tipoOperacion: 1,
        tipoContingencia: null,
        [_motivo]: null,
        fecEmi: _fechaNueva,
        horEmi: _hora,
        tipoMoneda: process.env.MONEDA,
      };
      return identificacion;
    } else if (_tipoDoc == "03" || _tipoDoc == "05" || _tipoDoc == "04") {
      const identificacion = {
        version: datosEmpresa[0].versionDte03,
        ambiente: datosEmpresa[0].ambiente,
        tipoDte: _tipoDoc,
        //numeroControl: _factura,
        numeroControl: _numeroC,
        codigoGeneracion: _codigoGeneracion.toUpperCase(),
        tipoModelo: 1,
        tipoOperacion: 1,
        tipoContingencia: null,
        motivoContin: null,
        fecEmi: _fechaNueva,
        horEmi: _hora,
        tipoMoneda: process.env.MONEDA,
      };

      return identificacion;
    } else if (_tipoDoc === "01") {
      const identificacion = {
        version: datosEmpresa[0].versionDte01,
        ambiente: datosEmpresa[0].ambiente,
        tipoDte: _tipoDoc,
        //numeroControl:'DTE-01-M001P001-000000000001309',
        numeroControl: _numeroC,
        codigoGeneracion: _codigoGeneracion.toUpperCase(),
        tipoModelo: 1,
        tipoOperacion: 1,
        tipoContingencia: null,
        motivoContin: null,
        fecEmi: _fechaNueva,
        horEmi: _hora,
	//fecEmi:'2025-11-19',
        //horEmi:'06:30:36',
        tipoMoneda: process.env.MONEDA,
      };
      return identificacion;
    } else if (_tipoDoc === "07") {
      const identificacion = {
        // La columna es versionDte07 (con "V" mayúscula salía undefined)
        version: datosEmpresa[0].versionDte07,
        ambiente: datosEmpresa[0].ambiente,
        tipoDte: _tipoDoc,
        //numeroControl: _factura,
        numeroControl: _numeroC,
        codigoGeneracion: _codigoGeneracion.toUpperCase(),
        tipoModelo: 1,
        tipoOperacion: 1,
        tipoContingencia: null,
        motivoContin: null,
        fecEmi: _fechaNueva,
        horEmi: _hora,
        tipoMoneda: process.env.MONEDA,
      };
      return identificacion;
    } else if (_tipoDoc == "14") {
      const identificacion = {
        version: datosEmpresa[0].versionDte14,
        ambiente: datosEmpresa[0].ambiente,
        tipoDte: _tipoDoc,
        //numeroControl: _factura,
        numeroControl: _numeroC,
        codigoGeneracion: _codigoGeneracion.toUpperCase(),
        tipoModelo: 1,
        tipoOperacion: 1,
        tipoContingencia: null,
        motivoContin: null,
        fecEmi: _fechaNueva,
        horEmi: _hora,
        tipoMoneda: process.env.MONEDA,
      };
      return identificacion;
    }
  } catch (error) {
    return error;
  }
};

const datosFac = async (factura, tipodoc, esquemaBD) => {

  if (tipodoc === "14") {
    const datosFactura = factura.aplicacion.dte;
    return datosFactura;
  } else if (tipodoc == "07") {
    const datosFactura = await SqlDocumentoCPDte07(factura, esquemaBD);
    return datosFactura;
  } else if (tipodoc == "04") {
    const datosFactura = await SqlFactura(factura, esquemaBD);
    return datosFactura;
  } else {
    const datosFactura = await SqlDocumentoCC(factura, esquemaBD);
    return datosFactura;
  }
};
// Emisor según la versión del DTE de la empresa: v1 tal cual (emisorBase);
// v2 sin tipoEstablecimiento/codEstableMH/codPuntoVentaMH y con distrito.
const emisor = async (empresa, tipoDte) => {
  const e = await emisorBase(empresa, tipoDte);
  if (!e || !esV2(empresa, tipoDte)) return e;

  quitarCamposEmisorV1(e);
  e.direccion = direccionEmpresa(empresa[0], true);

  if (tipoDte === "07") {
    // CR v2 usa los mismos nombres que los demás DTE
    e.codEstable = e.codigo;
    e.codPuntoVenta = e.puntoVenta;
    delete e.codigo;
    delete e.puntoVenta;
    delete e.codigoMH;
    delete e.puntoVentaMH;
  }
  if (tipoDte === "11") {
    // FEX v3: tipoRegimen (CAT-033) = prefijo del régimen, ej. "EX-1.1000.000" -> "EX-1"
    e.tipoRegimen = e.regimen ? e.regimen.split(".")[0] : null;
  }
  return e;
};

const emisorBase = async (empresa, tipoDte) => {
  if (tipoDte === "03" || tipoDte === "01" || tipoDte === "04") {
    const emisor = {
      nit: empresa[0].nit,
      nrc: empresa[0].nrc,
      nombre: empresa[0].nombre,
      codActividad: empresa[0].codActividad,
      descActividad: empresa[0].desActividad,
      nombreComercial: empresa[0].nombreComercial,
      tipoEstablecimiento: "01",
      direccion: {
        departamento: empresa[0].departamento,
        municipio: empresa[0].municipio,
        complemento: empresa[0].complementoDir,
      },
      telefono: empresa[0].telefono,
      correo: empresa[0].correoDte.toLowerCase(),
      codEstable: empresa[0].codestable,
      codPuntoVenta: empresa[0].codPuntoVenta,
      codEstableMH: empresa[0].codestableceMh,
      codPuntoVentaMH: empresa[0].codPuntoVentaMh,
    };
    return emisor;
  }
  if (tipoDte === "07") {
    const emisor = {
      nit: empresa[0].nit,
      nrc: empresa[0].nrc,
      nombre: empresa[0].nombre,
      codActividad: empresa[0].codActividad,
      descActividad: empresa[0].desActividad,
      nombreComercial: empresa[0].nombreComercial,
      tipoEstablecimiento: "01",
      direccion: {
        departamento: empresa[0].departamento,
        municipio: empresa[0].municipio,
        complemento: empresa[0].complementoDir,
      },
      telefono: empresa[0].telefono,
      correo: empresa[0].correoDte.toLowerCase(),
      codigo: empresa[0].codestable,
      puntoVenta: empresa[0].codPuntoVenta,
      codigoMH: empresa[0].codestableceMh,
      puntoVentaMH: empresa[0].codPuntoVentaMh,
    };
    return emisor;
  }
  if (tipoDte === "14") {
    const emisor = {
      nit: empresa[0].nit,
      nrc: empresa[0].nrc,
      nombre: empresa[0].nombre,
      codActividad: empresa[0].codActividad,
      descActividad: empresa[0].desActividad,
      direccion: {
        departamento: empresa[0].departamento,
        municipio: empresa[0].municipio,
        complemento: empresa[0].complementoDir,
      },
      telefono: empresa[0].telefono,
      codEstableMH: empresa[0].codestableceMh,
      codEstable: empresa[0].codestable,
      codPuntoVenta: empresa[0].codPuntoVenta,
      codPuntoVentaMH: empresa[0].codPuntoVentaMh,
      correo: empresa[0].correoDte,
    };
    return emisor;
  }
  if (tipoDte === "11") {
    const emisor = {
      nit: empresa[0].nit,
      nrc: empresa[0].nrc,
      nombre: empresa[0].nombre,
      codActividad: empresa[0].codActividad,
      descActividad: empresa[0].desActividad,
      nombreComercial: empresa[0].nombreComercial,
      tipoEstablecimiento: "01",
      direccion: {
        departamento: empresa[0].departamento,
        municipio: empresa[0].municipio,
        complemento: empresa[0].complementoDir,
      },
      telefono: empresa[0].telefono,
      correo: empresa[0].correoDte.toLowerCase(),
      codEstable: empresa[0].codestable,
      codPuntoVenta: empresa[0].codPuntoVenta,
      codEstableMH: empresa[0].codestableceMh,
      codPuntoVentaMH: empresa[0].codPuntoVentaMh,
      tipoItemExpor: 1,
      recintoFiscal: "03",
      regimen: "EX-1.1000.000",
    };
    return emisor;
  }
  if (tipoDte == "05") {
    const emisor = {
      nit: empresa[0].nit,
      nrc: empresa[0].nrc,
      nombre: empresa[0].nombre,
      codActividad: empresa[0].codActividad,
      descActividad: empresa[0].desActividad,
      nombreComercial: empresa[0].nombreComercial,
      tipoEstablecimiento: "01",
      direccion: {
        departamento: empresa[0].departamento,
        municipio: empresa[0].municipio,
        complemento: empresa[0].complementoDir,
      },
      telefono: empresa[0].telefono,
      correo: empresa[0].correoDte.toLowerCase(),
    };
    return emisor;
  }
};
// empresa es opcional: sin ella se arma v1 (como antes).
const receptor = async (_factura, tipoDte, esquema, empresa) => {
  const v2 = empresa ? esV2(empresa, tipoDte) : false;
  const data = await SqlFactura(_factura, esquema);
  let cliente = "";
  if (data.length > 0) {
    cliente = data[0].CLIENTE;
  } else {
    const d = await SqlDocumentoCC(_factura, esquema);
    if (d[0].CLI_CORPORAC_ASOC === null) {
      cliente = d[0].CLIENTE;
    } else {
      cliente = d[0].CLIENTE_REPORTE;
    }
  }

  const dataCliente = await sequelize.query(
    `EXEC dte.dbo.dte_Cliente '${cliente}','${esquema}'`,
    {
      type: QueryTypes.SELECT,
    }
  );
  if (tipoDte === "03" || tipoDte === "05") {
    let _correo = dataCliente[0].CORREODTE;
    let _nit = dataCliente[0].CONTRIBUYENTE;
    let _nrc;
    if (dataCliente[0].NRC === undefined || dataCliente[0].NRC === null) {
      _nrc = "ND";
    } else {
      _nrc = dataCliente[0].NRC.replace("-", "").trim();
    }

    const receptor = {
      nit: _nit.trim(),
      //nrc: dataCliente[0].RUBRO1_CLI.replace("-", ""),
      //codActividad: dataCliente[0].RUBRO8_CLIENTE,
      //descActividad: dataCliente[0].RUBRO9_CLIENTE,
      //correo: dataCliente[0].RUBRO7_CLIENTE,
      nrc: _nrc,
      nombre: dataCliente[0].NOMBRE.replace("'", ""),
      codActividad: dataCliente[0].CODACT,
      descActividad: dataCliente[0].DESCACT,
      nombreComercial: dataCliente[0].ALIAS.replace("'", ""),
      direccion: direccionCliente(
        dataCliente[0],
        dataCliente[0].DIRECCION.replace("DETALLE:", ""),
        v2
      ),
      telefono: dataCliente[0].TELEFONO1.replace("-", ""),
      correo: _correo,
    };
    if (v2 && tipoDte === "05") {
      // NC v4: el receptor se identifica con tipo y número de documento (CAT-022), no con nit
      const { nit, ...resto } = receptor;
      return {
        tipoDocumento: nit.length === 9 || nit.length === 14 ? "36" : "13",
        numDocumento: nit,
        ...resto,
      };
    }
    return receptor;
  }
  if (tipoDte === "11") {
    const clienteExp = await SqlClienteExp(_factura, esquema);
    const receptor = {
      nombre: clienteExp[0].NOMBRE.replace("'", ""),
      codPais: paisMH(clienteExp[0].PAIS, v2),
      nombrePais: clienteExp[0].NOMBREPAIS,
      complemento: clienteExp[0].DIRECCION_FACTURA,
      tipoDocumento: "37",
      numDocumento: clienteExp[0].CONTRIBUYENTE,
      nombreComercial: clienteExp[0].ALIAS.replace("'", ""),
      tipoPersona: 1,
      descActividad: clienteExp[0].RUBRO9_CLIENTE,
      telefono: clienteExp[0].TELEFONO1.replace("-", ""),
      correo: clienteExp[0].E_MAIL,
    };
    return receptor;
  }
  if (tipoDte === "01") {
    let _tipoDo = "";
    let _dui = "";
    if (dataCliente[0].CONTRIBUYENTE.length >= 14) {
      _dui = dataCliente[0].CONTRIBUYENTE;
      _tipoDo = "36";
    } else {
       //dui =13
       //otro=37
      _tipoDo = "13";
      _dui = duiMH(dataCliente[0].CONTRIBUYENTE, v2);
    }

    let _correo,
      _desactividad,
      _codactivdiad,
      _telefono = "";

    if (dataCliente[0].E_MAIL.length === 1) {
      _correo = null;
    } else {
      _correo = dataCliente[0].E_MAIL;
    }
    if (dataCliente[0].TELEFONO1 === 1) {
      _telefono = null;
    } else {
      _telefono = dataCliente[0].TELEFONO1.replace("-", "");
    }

      if (dataCliente[0].CODACT === undefined || dataCliente[0].CODACT === null) {
		 _codactividad = "ND";
	}else
	{
      _codactividad = dataCliente[0].CODACT;
     }

      let _nrc;
    if (dataCliente[0].NRC === undefined || dataCliente[0].NRC === null) {
      _nrc = "ND";
    } else {
      _nrc = dataCliente[0].NRC.replace("-", "").trim();
    }

     if (dataCliente[0].DESCACT === undefined || dataCliente[0].DESCACT === null)
     {
      _desactividad = "ND";
    } else {
	  _desactividad = dataCliente[0].DESCACT;

    }

    const receptor = {
      tipoDocumento: _tipoDo,
      numDocumento: _dui,
      nrc: null,
      nombre: dataCliente[0].NOMBRE.replace("'", ""),
      codActividad: null,
      descActividad: null,
      direccion: direccionCliente(dataCliente[0], dataCliente[0].DIRECCION, v2),
      telefono: _telefono,
      correo: _correo,
    };
    return receptor;
  }
  if (tipoDte === "07") {
    let _tipoDo = "";
    let _dui = "";
    if (dataCliente[0].CONTRIBUYENTE.length >= 14) {
      _dui = dataCliente[0].CONTRIBUYENTE;
      _tipoDo = "36";
    } else {
      _tipoDo = "13";
      _dui = duiMH(dataCliente[0].CONTRIBUYENTE, v2);
    }

    let _correo,
      _telefono = "";

    if (dataCliente[0].E_MAIL.length === 1) {
      _correo = null;
    } else {
      _correo = dataCliente[0].E_MAIL;
    }
    if (dataCliente[0].TELEFONO1 === 1) {
      _telefono = null;
    } else {
      _telefono = dataCliente[0].TELEFONO1.replace("-", "");
    }

    const receptor = {
      tipoDocumento: _tipoDo,
      numDocumento: _dui,
      nrc: dataCliente[0].NRC.replace("-", "").trim(),
      nombre: dataCliente[0].ALIAS.replace("'", ""),
      codActividad: dataCliente[0].CODACT,
      descActividad: dataCliente[0].DESCACT,
      nombreComercial: dataCliente[0].NOMBRE.replace("'", ""),
      direccion: direccionCliente(dataCliente[0], dataCliente[0].DIRECCION, v2),
      telefono: _telefono,
      correo: _correo,
    };
    return receptor;
  }
  if (tipoDte === "04") {
    let _tipoDo = "";
    let _dui = "";
    let _nrc = "";
    if (dataCliente[0].CONTRIBUYENTE.length >= 14) {
      _dui = dataCliente[0].CONTRIBUYENTE;
      _tipoDo = "36";
    } else {
      _tipoDo = "13";
      _dui = duiMH(dataCliente[0].CONTRIBUYENTE, v2);
    }

    let _correo,
      _telefono = "";

    if (dataCliente[0].E_MAIL.length === 1) {
      _correo = null;
    } else {
      _correo = dataCliente[0].E_MAIL;
    }
    if (dataCliente[0].TELEFONO1 === 1) {
      _telefono = null;
    } else {
      _telefono = dataCliente[0].TELEFONO1.replace("-", "");
    }

    if (dataCliente[0].NRC === null || dataCliente[0].NRC === "ND") {
      _nrc = null;
    } else {
      _nrc = dataCliente[0].NRC.replace("-", "");
    }

    const receptor = {
      tipoDocumento: _tipoDo,
      numDocumento: _dui,
      nrc: _nrc,
      nombre: dataCliente[0].ALIAS.replace("'", ""),
      codActividad: dataCliente[0].CODACT,
      descActividad: dataCliente[0].DESCACT,
      nombreComercial: dataCliente[0].NOMBRE.replace("'", ""),
      direccion: direccionCliente(dataCliente[0], dataCliente[0].DIRECCION, v2),
      telefono: _telefono,
      correo: _correo,
      bienTitulo: "01",
    };
    return receptor;
  }
};

const receptor07 = async (_factura) => {
  const data = await SqlDocumentoCPDte07(_factura);
  const dataCliente = await sequelize.query(
    `EXEC dte.dbo.dte_proveedorCodigo '${data[0].PROVEEDOR}'`,
    {
      type: QueryTypes.SELECT,
    }
  );

  let _tipoDo = "";
  let _dui,
    _nrc = "";
  if (dataCliente[0].CONTRIBUYENTE.length == 14) {
    _dui = dataCliente[0].CONTRIBUYENTE;
    _tipoDo = "36";
  } else {
    _tipoDo = "13";
    const dui00 = dataCliente[0].CONTRIBUYENTE;
    const dui01 = dui00.substring(0, 8);
    const dui02 = dui00.substring(8, 9);
    _dui = dui01 + "-" + dui02;
  }
  if (dataCliente[0].nrc === null) {
    _nrc = null;
  } else {
    _nrc = dataCliente[0].nrc.replace("-", "");
  }
  const receptor = {
    tipoDocumento: _tipoDo,
    numDocumento: _dui,
    nrc: _nrc,
    nombre: dataCliente[0].NOMBRE.replace("'", ""),
    codActividad: dataCliente[0].CODACTI,
    descActividad: dataCliente[0].DESACT,
    nombreComercial: dataCliente[0].ALIAS.replace("'", ""),
    direccion: {
      departamento: dataCliente[0].DEPA,
      municipio: dataCliente[0].MUNI,
      complemento: dataCliente[0].DIRECCION.replace("DETALLE:", ""),
    },
    telefono: dataCliente[0].TELEFONO1.replace("-", ""),
    correo: dataCliente[0].E_MAIL,
  };
  return receptor;
};

const apendice = async (_factura, tipo, subtipo, esquema) => {
  try {
    const data = await SqlFactura(_factura, esquema);
 
      console.log(data,'data')
    if (data.length > 0) {
      const apen1 = data[0].VENDEDOR;
      const apend2 = data[0].NOMBRE;
      const apend3 = data[0].observaciones;
      const apend4 = data[0].CONDICION_PAGO;
      const apend5 = data[0].DESCRIPCION;
      const apend6 = data[0].CLIENTE;
      const apend7 = data[0].PEDIDO;
      const apend9 = data[0].ALIAS;
      const apend10 = data[0].zona;
      let obse;
      if (!apend3) {
        obse = "ND";
      } else {
        obse = apend3;
      }
      let _pedido;
    // Estaba invertido: con pedido mandaba "Nodefindo" y sin pedido, vacío
    if(!apend7){
      _pedido="Nodefindo"
    }else
	{
	_pedido=apend7;
	}
      //Vemos la Direccion de Embarque del cliente
      const direEmbrque = await SqlDireEmbarque(
        data[0].CLIENTE,
        data[0].DIREC_EMBARQUE,
        esquema
      );


      const apend8 = direEmbrque[0].DESCRIPCION.replace("DETALLE:", "");
      let dir;
      dir = apend8;
      const _apendice = [];
      if (tipo == 47) {
        const apen11 = {
          campo: "VENDEDOR",
          etiqueta: "VENDEDOR",
          valor: apen1,
        };
        const apen12 = {
          campo: "NOMBRE",
          etiqueta: "NOMBRE",
          valor: apend2,
        };
        const apen13 = {
          campo: "OBSERVACIONES",
          etiqueta: "OBSERVACIONES",
          valor: "",
        };
        const apen14 = {
          campo: "PAGO",
          etiqueta: "PAGO",
          valor: apend4,
        };
        const apen15 = {
          campo: "DESCRIPCION",
          etiqueta: "DESCRIPCION",
          valor: apend5,
        };
        const apen16 = {
          campo: "CLIENTE",
          etiqueta: "CLIENTE",
          valor: apend6,
        };
        const apen17 = {
          campo: "PEDIDO",
          etiqueta: "PEDIDO",
          valor: apend7,
        };
        const apen18 = {
          campo: "DIRECION",
          etiqueta: "DIRECION",
          valor: apend8,
        };
        const apen19 = {
          campo: "ALIAS",
          etiqueta: "ALIAS",
          valor: apend9,
        };
        _apendice.push(apen11);
        _apendice.push(apen12);
        _apendice.push(apen13);
        _apendice.push(apen14);
        _apendice.push(apen15);
        _apendice.push(apen16);
        _apendice.push(apen17);
        _apendice.push(apen18);
        _apendice.push(apen19);

        return _apendice;
      }
      if (tipo === "05") {
        const apen11 = {
          campo: "VENDEDOR",
          etiqueta: "VENDEDOR",
          valor: apen1,
        };
        const apen12 = {
          campo: "NOMBRE",
          etiqueta: "NOMBRE",
          valor: apend2,
        };
        const apen13 = {
          campo: "OBSERVACIONES",
          etiqueta: "OBSERVACIONES",
          valor: apend3,
        };
        const apen14 = {
          campo: "PAGO",
          etiqueta: "PAGO",
          valor: apend4,
        };
        const apen15 = {
          campo: "DESCRIPCION",
          etiqueta: "DESCRIPCION",
          valor: apend5,
        };
        const apen16 = {
          campo: "CLIENTE",
          etiqueta: "CLIENTE",
          valor: apend6,
        };
        if (!apend8) {
          dir = "ND";
        }
        const apen18 = {
          campo: "DIRECION",
          etiqueta: "DIRECION",
          valor: dir,
        };
        const apen19 = {
          campo: "ALIAS",
          etiqueta: "ALIAS",
          valor: apend9,
        };
        _apendice.push(apen11);
        _apendice.push(apen12);
        _apendice.push(apen13);
        _apendice.push(apen14);
        _apendice.push(apen15);
        _apendice.push(apen16);
        _apendice.push(apen18);
        _apendice.push(apen19);

        return _apendice;
      }
      if (subtipo === "03" || subtipo === "01" || subtipo === "11") {
       
   let _pedido;

    if(!apend7){
      _pedido="Nodefindo"
    }else
	{
	_pedido=apend7;
	} 
       const apen11 = {
          campo: "VENDEDOR",
          etiqueta: "VENDEDOR",
          valor: apen1,
        };
        const apen12 = {
          campo: "NOMBRE",
          etiqueta: "NOMBRE",
          valor: apend2,
        };
        const apen13 = {
          campo: "OBSERVACIONES",
          etiqueta: "OBSERVACIONES",
          valor: obse,
        };
        const apen14 = {
          campo: "PAGO",
          etiqueta: "PAGO",
          valor: apend4,
        };
        const apen15 = {
          campo: "DESCRIPCION",
          etiqueta: "DESCRIPCION",
          valor: apend5,
        };
        const apen16 = {
          campo: "CLIENTE",
          etiqueta: "CLIENTE",
          valor: apend6,
        };
         const apen17 = {
          campo: "PEDIDO",
          etiqueta: "PEDIDO",
          valor: _pedido,
        };
        const apen18 = {
          campo: "DIRECION",
          etiqueta: "DIRECION",
          valor: apend8,
        };
        const apen19 = {
          campo: "ALIAS",
          etiqueta: "ALIAS",
          valor: apend9,
        };
        const apen20 = {
          campo: "ZONA",
          etiqueta: "ZONA",
          valor: apend10,
        };
        _apendice.push(apen11);
        _apendice.push(apen12);
        _apendice.push(apen13);
        _apendice.push(apen14);
        _apendice.push(apen15);
        _apendice.push(apen16);
        _apendice.push(apen17);
        _apendice.push(apen18);
        _apendice.push(apen19);
        _apendice.push(apen20);
         console.log(_apendice);
        return _apendice;
      }
    } else {
      const data = await SqlDocumentoCC(_factura, esquema);
      const apen1 = data[0].VENDEDOR;
      const apend2 = data[0].NOMBREVENDEDOR;
      const apend6 = data[0].CLIENTE + "-" + data[0].NOMBRE;
      const apend9 = data[0].ALIAS;

      //Vemos la Direccion de Embarque del cliente

      const _apendice = [];
      const apen11 = {
        campo: "VENDEDOR",
        etiqueta: "VENDEDOR",
        valor: apen1,
      };
      const apen12 = {
        campo: "NOMBRE",
        etiqueta: "NOMBRE",
        valor: apend2,
      };
      const apen13 = {
        campo: "OBSERVACIONES",
        etiqueta: "OBSERVACIONES",
        valor: "ND",
      };
      const apen14 = {
        campo: "PAGO",
        etiqueta: "PAGO",
        valor: "ND",
      };
      const apen15 = {
        campo: "DESCRIPCION",
        etiqueta: "DESCRIPCION",
        valor: "ND",
      };
      const apen16 = {
        campo: "CLIENTE",
        etiqueta: "CLIENTE",
        valor: apend6,
      };
      const apen17 = {
        campo: "PEDIDO",
        etiqueta: "PEDIDO",
        valor: "ND",
      };
      const apen18 = {
        campo: "DIRECION",
        etiqueta: "DIRECION",
        valor: "ND",
      };
      const apen19 = {
        campo: "ALIAS",
        etiqueta: "ALIAS",
        valor: apend9,
      };

      _apendice.push(apen11);
      _apendice.push(apen12);
      _apendice.push(apen13);
      _apendice.push(apen14);
      _apendice.push(apen15);
      _apendice.push(apen16);
      _apendice.push(apen17);
      _apendice.push(apen18);
      _apendice.push(apen19);

      return _apendice;
    }
  } catch (error) {
    console.log(error);
  }
};
module.exports = {
  firmaMH,
  autorizacionMh,
  identificacion,
  emisor,
  receptor,
  receptor07,
  apendice,
  esV2,
  VERSION_V2,
};
