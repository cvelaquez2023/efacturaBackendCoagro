//
// Clientes potenciales (web, departamento de facturacion). El vendedor los crea en la app
// (POST /fr/sync/enviar, arreglo clientesPotenciales) con un codigo PROVISIONAL ('P' + handheld + digitos)
// y un dia de su ruta. Aqui se revisan y, despues del papeleo presencial, se convierten o se rechazan.
// docs/fr-cliente-potencial.sql.
//
//   GET    /fr/clientePotencial?q=&ruta=&page=&limit=   pendientes (q: codigo, nombre, NIT o NRC)
//   GET    /fr/clientePotencial/:codClt                 un potencial con todos sus datos
//   PUT    /fr/clientePotencial/:codClt/convertir       body { cliente }  (codigo ya creado en Softland)
//   DELETE /fr/clientePotencial/:codClt                 rechazar (se borra; sin motivo ni bitacora)
//
// Tablas:
//   - erpadmin.CLIENTE_CIA (POTENCIAL = 'S') -> datos fiscales y de contacto del potencial
//   - erpadmin.cliente                       -> nombre, direccion, alias, nivel de precio
//   - erpadmin.RUTA_CLIENTE                  -> ruta y dia en que el vendedor lo visita
//   - erpadmin.CLIENTE_UBICACION             -> GPS (si la app lo mando)
//   - erpadmin.RUTA_ASIGNADA_RT + AGENTE_ASOC_RT + AGENTE_RT -> vendedor de la ruta
//
// Convertir (una transaccion), con el codigo real ya creado y ACTIVO en CINCOH.CLIENTE:
//   1. Da de alta el cliente real en CLIENTE_RT y CLIENTE_ASOC_RT (CODIGO = CLIENTE, COMPANIA 'COAGRO')
//      si aun no esta: CargaAlMovil solo trae clientes que esten en CLIENTE_ASOC_RT.
//   2. RUTA_CLIENTE: el codigo real toma el lugar del provisional (mismo dia y orden). Si el real ya
//      estaba en esa ruta, se deja su asignacion y se quita la del provisional.
//   3. Pasa al codigo real lo que registro el vendedor: VISITA, VISITA_UBICACION, VISITA_DOCUMENTO,
//      CLIENTE_UBICACION(_LOG), cotizaciones (alFAC_ENC_PED TIP_DOC 'C') y cotizaciones esperando
//      aprobacion de descuento (FR_PEDIDO_PENDIENTE, incluido el JSON DATOS).
//   4. Borra las filas provisionales de erpadmin.cliente y CLIENTE_CIA.
//   Despues ejecuta EXEC erpadmin.CargaAlMovil para que el cliente real baje a la app con sus datos de
//   Softland sin esperar el cron. Si la carga falla, la conversion queda hecha (responde con aviso).
//
// Rechazar: borra el potencial de erpadmin.cliente, CLIENTE_CIA, RUTA_CLIENTE y CLIENTE_UBICACION.
// Sus visitas y cotizaciones quedan como historial con el codigo provisional (CargaAlERP solo sube
// TIP_DOC 'F', asi que las cotizaciones nunca llegan a Softland).

const { QueryTypes } = require("sequelize");
const { sequelize } = require("../../config/mssql");
const { getPaginacion } = require("../../utils/paginacion");
const { tieneTablaPendiente, TABLA: TABLA_PENDIENTE } = require("../../utils/pedidoPendiente");

const texto = (v) => (v === undefined || v === null ? "" : String(v).trim());

// Una fila por potencial (la primera asignacion de ruta si tuviera varias).
const JOINS_POTENCIAL = `
    FROM COAGRO2.erpadmin.CLIENTE_CIA CC
    OUTER APPLY (SELECT TOP 1 COD_ZON, NOM_CLT, DIR_CLT, ALIAS, NIVEL_PRECIO, FEC_PLN
                   FROM COAGRO2.erpadmin.cliente WHERE COD_CLT = CC.COD_CLT ORDER BY COD_ZON) C
    OUTER APPLY (SELECT TOP 1 RUTA, DIA, ORDEN FROM COAGRO2.erpadmin.RUTA_CLIENTE
                  WHERE CLIENTE = CC.COD_CLT ORDER BY RUTA) RC
    OUTER APPLY (SELECT TOP 1 ISNULL(AA.AGENTE, RA.AGENTE) AS AGENTE, RA.HANDHELD
                   FROM COAGRO2.erpadmin.RUTA_ASIGNADA_RT RA
                   LEFT JOIN COAGRO2.erpadmin.AGENTE_ASOC_RT AA ON AA.CODIGO = RA.AGENTE
                  WHERE RA.RUTA = RC.RUTA
                  ORDER BY CASE WHEN RA.ACTIVA = 'S' THEN 0 ELSE 1 END) RA
    LEFT JOIN COAGRO2.erpadmin.AGENTE_RT AG ON AG.AGENTE = RA.AGENTE
    LEFT JOIN COAGRO2.erpadmin.RUTA_RT R ON R.RUTA = RC.RUTA
    LEFT JOIN COAGRO2.erpadmin.CLIENTE_UBICACION U ON U.RUTA = RC.RUTA AND U.CLIENTE = CC.COD_CLT`;
const WHERE_POTENCIAL = ` WHERE CC.POTENCIAL = 'S'`;
const FROM_POTENCIAL = `${JOINS_POTENCIAL}${WHERE_POTENCIAL}`;

// Nombres de departamento / municipio / distrito (catalogos de Softland en erpadmin).
const JOINS_DIVISIONES = `
    OUTER APPLY (SELECT TOP 1 NOMBRE FROM COAGRO2.erpadmin.DIVISION_GEOGRAFICA1
                  WHERE DIVISION_GEOGRAFICA1 = CC.DIVISION_GEOGRAFICA1) D1
    OUTER APPLY (SELECT TOP 1 NOMBRE FROM COAGRO2.erpadmin.DIVISION_GEOGRAFICA2
                  WHERE DIVISION_GEOGRAFICA1 = CC.DIVISION_GEOGRAFICA1
                    AND DIVISION_GEOGRAFICA2 = CC.DIVISION_GEOGRAFICA2) D2
    OUTER APPLY (SELECT TOP 1 NOMBRE FROM COAGRO2.erpadmin.DIVISION_GEOGRAFICA3
                  WHERE DIVISION_GEOGRAFICA1 = CC.DIVISION_GEOGRAFICA1
                    AND DIVISION_GEOGRAFICA2 = CC.DIVISION_GEOGRAFICA2
                    AND DIVISION_GEOGRAFICA3 = CC.division_geografica3) D3`;

const SELECT_POTENCIAL = `
  SELECT LTRIM(RTRIM(CC.COD_CLT)) AS COD_CLT, C.NOM_CLT, C.ALIAS, C.DIR_CLT, C.NIVEL_PRECIO,
         RC.RUTA, R.DESCRIPCION AS RUTA_DESCRIPCION, RC.DIA, RC.ORDEN,
         RA.AGENTE, AG.NOMBRE AS AGENTE_NOMBRE, RA.HANDHELD,
         CC.CONTRIBUYENTE AS NIT, CC.CODIGO AS NRC, CC.RAZONSOCIAL, CC.codActividad, CC.desActividad,
         CC.NOM_CTO, CC.NUM_TEL, CC.CORREO, CC.TIPO_CLI, CC.SUBTIPODOC,
         CC.DIVISION_GEOGRAFICA1, D1.NOMBRE AS DEPARTAMENTO,
         CC.DIVISION_GEOGRAFICA2, D2.NOMBRE AS MUNICIPIO,
         CC.division_geografica3 AS DIVISION_GEOGRAFICA3, D3.NOMBRE AS DISTRITO,
         CC.nomEncargadoCompras, CC.telEncargadoCompras, CC.nomEncargadoPagos, CC.telEncargadoPagos,
         U.LATITUD, U.LONGITUD,
         CASE WHEN U.LATITUD IS NOT NULL AND U.LONGITUD IS NOT NULL
              THEN CONCAT('https://www.google.com/maps?q=', U.LATITUD, ',', U.LONGITUD) END AS MAPA,
         (SELECT COUNT(*) FROM COAGRO2.erpadmin.VISITA V WHERE V.CLIENTE = CC.COD_CLT) AS VISITAS,
         (SELECT COUNT(*) FROM COAGRO2.erpadmin.alFAC_ENC_PED P
           WHERE P.COD_CLT = CC.COD_CLT AND P.TIP_DOC = 'C') AS COTIZACIONES
  ${JOINS_POTENCIAL}${JOINS_DIVISIONES}${WHERE_POTENCIAL}`;

// GET /fr/clientePotencial?q=&ruta=&page=&limit=
const getClientesPotenciales = async (req, res) => {
  try {
    const { page, limit, offset } = getPaginacion(req.query);
    const filtros = [];
    const replacements = { offset, limit };
    if (texto(req.query.q)) {
      filtros.push(`(CC.COD_CLT LIKE :q OR C.NOM_CLT LIKE :q OR C.ALIAS LIKE :q OR CC.RAZONSOCIAL LIKE :q
                     OR CC.CONTRIBUYENTE LIKE :q OR CC.CODIGO LIKE :q)`);
      replacements.q = `%${texto(req.query.q)}%`;
    }
    if (texto(req.query.ruta)) {
      filtros.push("RC.RUTA = :ruta");
      replacements.ruta = texto(req.query.ruta);
    }
    const extra = filtros.length ? ` AND ${filtros.join(" AND ")}` : "";

    const [filas, [{ total }]] = await Promise.all([
      sequelize.query(
        `${SELECT_POTENCIAL}${extra}
          ORDER BY CC.COD_CLT
          OFFSET :offset ROWS FETCH NEXT :limit ROWS ONLY`,
        { replacements, type: QueryTypes.SELECT }
      ),
      sequelize.query(`SELECT COUNT(*) AS total ${FROM_POTENCIAL}${extra}`, {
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
    res.send({ result: {}, success: false, errors: ["Error al consultar los clientes potenciales"] });
  }
};

const buscarPotencial = async (codClt) => {
  const [fila] = await sequelize.query(`${SELECT_POTENCIAL} AND CC.COD_CLT = :codClt`, {
    replacements: { codClt },
    type: QueryTypes.SELECT,
  });
  return fila || null;
};

// GET /fr/clientePotencial/:codClt
const getClientePotencial = async (req, res) => {
  try {
    const data = await buscarPotencial(texto(req.params.codClt));
    if (!data) return res.send({ result: {}, success: false, errors: ["El cliente potencial no existe"] });
    res.send({ result: data, success: true });
  } catch (error) {
    console.log(error);
    res.send({ result: {}, success: false, errors: ["Error al consultar el cliente potencial"] });
  }
};

// Ejecuta la carga a la app. Devuelve null si termino bien o el mensaje de error.
const ejecutarCargaAlMovil = async () => {
  try {
    await sequelize.query("EXEC COAGRO2.erpadmin.CargaAlMovil");
    return null;
  } catch (error) {
    console.log(error);
    return (error.parent && error.parent.message) || error.message || "Error desconocido";
  }
};

// PUT /fr/clientePotencial/:codClt/convertir   body { cliente }
const putConvertirClientePotencial = async (req, res) => {
  const codClt = texto(req.params.codClt);
  const real = texto(req.body && req.body.cliente);
  const falla = (msg) => res.send({ result: {}, success: false, errors: [msg] });
  try {
    if (!real) return falla("Debe enviar cliente: el codigo del cliente ya creado en Softland");
    if (real === codClt) return falla("El codigo real no puede ser el mismo codigo provisional");

    const [erp] = await sequelize.query(
      `SELECT LTRIM(RTRIM(CLIENTE)) AS CLIENTE, NOMBRE, ACTIVO, GEO_LATITUD, GEO_LONGITUD
         FROM COAGRO2.CINCOH.CLIENTE WHERE CLIENTE = :real`,
      { replacements: { real }, type: QueryTypes.SELECT }
    );
    if (!erp) return falla(`El cliente ${real} no existe en Softland`);
    if (texto(erp.ACTIVO) !== "S") return falla(`El cliente ${real} no esta activo en Softland`);
    const [otroPotencial] = await sequelize.query(
      `SELECT TOP 1 1 AS X FROM COAGRO2.erpadmin.CLIENTE_CIA WHERE COD_CLT = :real AND POTENCIAL = 'S'`,
      { replacements: { real }, type: QueryTypes.SELECT }
    );
    if (otroPotencial) return falla(`El codigo ${real} es otro cliente potencial`);
    const conPendientes = await tieneTablaPendiente();

    const resumen = { rutas: [], visitas: 0, cotizaciones: 0, cotizacionesPendientes: 0, ubicaciones: 0 };
    let noExiste = false;
    await sequelize.transaction(async (transaction) => {
      const q = (sql, replacements = {}, extra = {}) =>
        sequelize.query(sql, { replacements: { codClt, real, ...replacements }, transaction, ...extra });
      const select = (sql, replacements) => q(sql, replacements, { type: QueryTypes.SELECT });
      const filas = async (sql, replacements) => {
        const [r] = await select(`${sql}; SELECT @@ROWCOUNT AS N;`, replacements);
        return (r && r.N) || 0;
      };

      const [pot] = await select(
        `SELECT TOP 1 1 AS X FROM COAGRO2.erpadmin.CLIENTE_CIA WITH (UPDLOCK, HOLDLOCK)
          WHERE COD_CLT = :codClt AND POTENCIAL = 'S'`
      );
      if (!pot) {
        noExiste = true;
        return;
      }

      // 1) Alta del cliente real en el modulo de rutas (CargaAlMovil lo trae por CLIENTE_ASOC_RT).
      await q(
        `IF NOT EXISTS (SELECT 1 FROM COAGRO2.erpadmin.CLIENTE_RT WHERE CLIENTE = :real)
           INSERT INTO COAGRO2.erpadmin.CLIENTE_RT (CLIENTE, NOMBRE, LATITUD, LONGITUD)
           VALUES (:real, :nombre, :lat, :lon)`,
        { nombre: texto(erp.NOMBRE).slice(0, 150), lat: erp.GEO_LATITUD ?? null, lon: erp.GEO_LONGITUD ?? null }
      );
      const [asoc] = await select(`SELECT TOP 1 CLIENTE FROM COAGRO2.erpadmin.CLIENTE_ASOC_RT WHERE CLIENTE = :real`);
      if (!asoc) {
        const [codigoUsado] = await select(
          `SELECT TOP 1 LTRIM(RTRIM(CLIENTE)) AS CLIENTE FROM COAGRO2.erpadmin.CLIENTE_ASOC_RT WHERE CODIGO = :real`
        );
        if (codigoUsado) {
          throw new Error(`El codigo ${real} ya esta asociado al cliente ${codigoUsado.CLIENTE} en CLIENTE_ASOC_RT`);
        }
        await q(
          `INSERT INTO COAGRO2.erpadmin.CLIENTE_ASOC_RT (CLIENTE, COMPANIA, CODIGO, BODEGA_CONSIGNA)
           VALUES (:real, 'COAGRO', :real, 'ND')`
        );
      }

      // 2) Rutas: el real toma el lugar del provisional (mismo dia y orden).
      const asignaciones = await select(
        `SELECT RUTA, DIA FROM COAGRO2.erpadmin.RUTA_CLIENTE WITH (UPDLOCK, HOLDLOCK) WHERE CLIENTE = :codClt`
      );
      for (const a of asignaciones) {
        const [yaEsta] = await select(
          `SELECT TOP 1 DIA FROM COAGRO2.erpadmin.RUTA_CLIENTE WHERE RUTA = :ruta AND CLIENTE = :real`,
          { ruta: a.RUTA }
        );
        if (yaEsta) {
          await q(`DELETE FROM COAGRO2.erpadmin.RUTA_CLIENTE WHERE RUTA = :ruta AND CLIENTE = :codClt`, { ruta: a.RUTA });
          resumen.rutas.push({ RUTA: a.RUTA, DIA: yaEsta.DIA, yaAsignado: true });
        } else {
          await q(`UPDATE COAGRO2.erpadmin.RUTA_CLIENTE SET CLIENTE = :real WHERE RUTA = :ruta AND CLIENTE = :codClt`, {
            ruta: a.RUTA,
          });
          resumen.rutas.push({ RUTA: a.RUTA, DIA: a.DIA, yaAsignado: false });
        }
        // GPS de la ruta: si el real ya tiene uno se conserva el suyo.
        const [ubicReal] = await select(
          `SELECT TOP 1 1 AS X FROM COAGRO2.erpadmin.CLIENTE_UBICACION WHERE RUTA = :ruta AND CLIENTE = :real`,
          { ruta: a.RUTA }
        );
        resumen.ubicaciones += await filas(
          ubicReal
            ? `DELETE FROM COAGRO2.erpadmin.CLIENTE_UBICACION WHERE RUTA = :ruta AND CLIENTE = :codClt`
            : `UPDATE COAGRO2.erpadmin.CLIENTE_UBICACION SET CLIENTE = :real WHERE RUTA = :ruta AND CLIENTE = :codClt`,
          { ruta: a.RUTA }
        );
      }
      // Ubicaciones de rutas donde ya no esta asignado (no deberia haber): se borran.
      await q(`DELETE FROM COAGRO2.erpadmin.CLIENTE_UBICACION WHERE CLIENTE = :codClt`);

      // 3) Lo registrado por el vendedor pasa al codigo real.
      resumen.visitas = await filas(`UPDATE COAGRO2.erpadmin.VISITA SET CLIENTE = :real WHERE CLIENTE = :codClt`);
      await q(`UPDATE COAGRO2.erpadmin.VISITA_UBICACION SET CLIENTE = :real WHERE CLIENTE = :codClt`);
      await q(`UPDATE COAGRO2.erpadmin.VISITA_DOCUMENTO SET CLIENTE = :real WHERE CLIENTE = :codClt`);
      await q(`UPDATE COAGRO2.erpadmin.CLIENTE_UBICACION_LOG SET CLIENTE = :real WHERE CLIENTE = :codClt`);
      resumen.cotizaciones = await filas(
        `UPDATE COAGRO2.erpadmin.alFAC_ENC_PED SET COD_CLT = :real WHERE COD_CLT = :codClt AND TIP_DOC = 'C'`
      );
      if (conPendientes) {
        const pendientes = await select(`SELECT ID, DATOS FROM ${TABLA_PENDIENTE} WITH (UPDLOCK) WHERE COD_CLT = :codClt`);
        for (const p of pendientes) {
          let DATOS = p.DATOS;
          try {
            const datos = JSON.parse(p.DATOS);
            if (datos && datos.encabezado) datos.encabezado.COD_CLT = real;
            DATOS = JSON.stringify(datos);
          } catch (e) {
            // DATOS ilegible: se cambia solo la columna.
          }
          await q(`UPDATE ${TABLA_PENDIENTE} SET COD_CLT = :real, DATOS = :DATOS WHERE ID = :ID`, { ID: p.ID, DATOS });
        }
        resumen.cotizacionesPendientes = pendientes.length;
      }

      // 4) Fuera las filas provisionales.
      await q(`DELETE FROM COAGRO2.erpadmin.cliente WHERE COD_CLT = :codClt`);
      await q(`DELETE FROM COAGRO2.erpadmin.CLIENTE_CIA WHERE COD_CLT = :codClt AND POTENCIAL = 'S'`);
    });
    if (noExiste) return falla("El cliente potencial no existe (ya fue convertido o rechazado)");

    const errorCarga = await ejecutarCargaAlMovil();
    res.send({
      result: { COD_CLT: codClt, CLIENTE: real, NOMBRE: texto(erp.NOMBRE), ...resumen, cargaAlMovil: !errorCarga },
      success: true,
      errors: [],
      ...(errorCarga
        ? { aviso: `El cliente se convirtio, pero CargaAlMovil fallo: ${errorCarga}. Bajara en la siguiente carga.` }
        : {}),
    });
  } catch (error) {
    console.log(error);
    falla(texto(error.message).startsWith("El codigo") ? error.message : "Error al convertir el cliente potencial");
  }
};

// DELETE /fr/clientePotencial/:codClt   (rechazar)
const deleteClientePotencial = async (req, res) => {
  const codClt = texto(req.params.codClt);
  try {
    let borrado = false;
    await sequelize.transaction(async (transaction) => {
      const opts = { replacements: { codClt }, transaction };
      const [r] = await sequelize.query(
        `DELETE FROM COAGRO2.erpadmin.CLIENTE_CIA WHERE COD_CLT = :codClt AND POTENCIAL = 'S';
         SELECT @@ROWCOUNT AS N;`,
        { ...opts, type: QueryTypes.SELECT }
      );
      if (!r || !r.N) return;
      borrado = true;
      await sequelize.query(`DELETE FROM COAGRO2.erpadmin.cliente WHERE COD_CLT = :codClt`, opts);
      await sequelize.query(`DELETE FROM COAGRO2.erpadmin.RUTA_CLIENTE WHERE CLIENTE = :codClt`, opts);
      await sequelize.query(`DELETE FROM COAGRO2.erpadmin.CLIENTE_UBICACION WHERE CLIENTE = :codClt`, opts);
    });
    if (!borrado) {
      return res.send({ result: {}, success: false, errors: ["El cliente potencial no existe (ya fue convertido o rechazado)"] });
    }
    res.send({ result: { COD_CLT: codClt, rechazado: true }, success: true });
  } catch (error) {
    console.log(error);
    res.send({ result: {}, success: false, errors: ["Error al rechazar el cliente potencial"] });
  }
};

module.exports = {
  getClientesPotenciales,
  getClientePotencial,
  putConvertirClientePotencial,
  deleteClientePotencial,
};
