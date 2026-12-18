//
// Endpoint de sincronización para la handheld. Tablas:
//   - erpadmin.RUTA_CLIENTE -> qué clientes van en cada ruta, día y orden
//   - erpadmin.cliente      -> datos generales del cliente (nombre, dirección, impuestos, etc.)
//   - erpadmin.CLIENTE_CIA  -> datos del cliente en la compañía (lista de precios, crédito, etc.)
//   - erpadmin.SUBTIPO_DOC  -> traduce CLIENTE_CIA.SUBTIPODOC a código + catálogo de subtipos FAC
//   - rutaRt                -> SOLO el nombre (DESCRIPCION) de cada ruta, para los filtros
//
// GET /fr/sync/clientes   (header Authorization: Bearer <token movil>)
// Solo las rutas asignadas a la handheld del token (ver middleware/mobileSession.js).
// Los clientes salen de UNA sola consulta (RUTA_CLIENTE + cliente + CLIENTE_CIA).
//
// Respuesta:
// {
//   success: true,
//   errors: [],
//   result: {
//     rutas:       [{ RUTA, DESCRIPCION, ACTIVA, PERIODICIDAD }],   -> RUTA_RT
//     clientes:    [{ COD_ZON, COD_CLT, FEC_PLN, NOM_CLT, DIR_CLT,
//                     DESGLOSE, TIPO_IMPUESTO, TIPO_TARIFA, PORC_TARIFA,
//                     NIVEL_PRECIO, ALIAS,                           -> CLIENTE
//                     COD_CIA, LST_PRE, IND_MON, NOM_CTO, ...,
//                     SUBTIPODOC, TIPO_CLI, CORREO, POTENCIAL }],    -> CLIENTE_CIA (mismo objeto)
//     rutaOrden:   [{ RUTA, CLIENTE, DIA, ORDEN }],                 -> alFAC_RUTA_ORDEN
//     ubicaciones: [],                                              -> CLIENTE_UBICACION (sin fuente)
//     efectividades: [{ EFECT_VISITA, DESCRIPCION }]                -> EFECT_VISITA_RT (estados de visita)
//     tiposCliente:  [{ COD_CIA, COD_TIP_CL, DES_TIP_CL }]          -> erpadmin.alFAC_TIP_CLT
//     nivelesPrecio: [{ NIVEL_PRECIO, COMPANIA, LISTA, MONEDA }]    -> erpadmin.NIVEL_LISTA
//     subtiposDoc:   [{ COMPANIA, TIPO, SUBTIPO, DESCRIPCION }]     -> erpadmin.SUBTIPO_DOC (TIPO 'FAC')
//     paises:        [{ COD_PAIS, COD_CIA, NOMBRE, ETIQUETA_DIV_GEO1, ETIQUETA_DIV_GEO2 }] -> erpadmin.alFAC_PAIS
//     divisiones1:   [{ PAIS, COMPANIA, DIVISION_GEOGRAFICA1, NOMBRE }]                     -> erpadmin.DIVISION_GEOGRAFICA1 (departamentos)
//     divisiones2:   [{ PAIS, COMPANIA, DIVISION_GEOGRAFICA1, DIVISION_GEOGRAFICA2, NOMBRE }] -> erpadmin.DIVISION_GEOGRAFICA2 (municipios)
//     divisiones3:   [{ PAIS, COMPANIA, DIVISION_GEOGRAFICA1, DIVISION_GEOGRAFICA2, DIVISION_GEOGRAFICA3, NOMBRE }]
//                                                                                          -> erpadmin.DIVISION_GEOGRAFICA3 (distritos)
//     condicionesPago:        [{ COD_CND, COD_CIA, CAN_DIA, DES_CND }]  -> erpadmin.alFAC_CND_PAG
//     actividadesComerciales: [{ COMPANIA, CODIGO, DESCRIPCION }]       -> erpadmin.ACTIVIDAD_COMERCIAL
//   }
// }
//
// Notas:
//  - RUTA_CLIENTE.CLIENTE es el mismo código que erpadmin.cliente.COD_CLT y CLIENTE_CIA.COD_CLT.
//  - Se genera una fila de cliente por cada (ruta, cliente) asignado; COD_ZON es la ruta de la
//    ASIGNACIÓN (así un cliente puede estar en varias rutas).
//  - Una asignación cuyo cliente no existe en erpadmin.cliente (p. ej. "CLI01") no se envía.
//  - erpadmin.cliente tiene una fila por (COD_CLT, COD_ZON) con su propia FEC_PLN: se usa la fila
//    cuya COD_ZON es la ruta de la asignación; si no hay, cualquier otra fila del cliente.
//  - CLIENTE_CIA tiene una sola compañía (CINCOH, una fila por cliente): sus columnas van en el
//    mismo objeto del cliente. Si un cliente no tiene fila en CLIENTE_CIA, esas columnas van null.
//    Si algún día hubiera varias compañías por cliente, se toma la de COD_CIA = 'CINCOH' primero.
//  - Las rutas salen con código y nombre ("001 - VBV"); sin nombre en rutaRt, solo el código.
//  - Las ubicaciones (GPS) vivían en CLIENTE_RT, que ya no se consulta: se envía lista vacía.
//  - GET /fr/sync/clientesCia se mantiene solo para versiones viejas de la app; la app nueva
//    ya recibe todo aquí.
//  - Los endpoints de la handheld solo leen tablas de erpadmin; CINCOH (el ERP) solo sirve para
//    llenar esas tablas, no se consulta desde aqui.
//  - NIVEL_PRECIO del cliente sale de erpadmin.cliente.NIVEL_PRECIO (nombre del nivel, tal cual).
//  - ALIAS (nombre comercial) sale de erpadmin.cliente.ALIAS, con trim; null si esta vacio. No se lee
//    CINCOH.CLIENTE.ALIAS: se llena desde la app (cambiosCliente, CAMPO 'ALIAS').
//  - CORREO (correo para enviar las facturas) sale de CLIENTE_CIA.CORREO, que CargaAlMovil llena con
//    CINCOH.CLIENTE.RUBRO7_CLIENTE (no con E_MAIL); null si el cliente no tiene. docs/fr-cliente-correo.sql.
//  - POTENCIAL 'S' = cliente potencial creado en la app (clientesPotenciales de /fr/sync/enviar), aun no
//    existe en Softland: solo visitas y cotizaciones. null = cliente normal. docs/fr-cliente-potencial.sql.
//  - tiposCliente, nivelesPrecio, subtiposDoc, paises, divisiones1/2/3, condicionesPago y
//    actividadesComerciales son catálogos completos (no dependen de la ruta) y salen tal cual de
//    sus tablas. Los usa la pantalla de pedido (país, región, condición de pago, actividad).
//  - Divisiones geográficas (reforma 2024, catálogos nativos de Softland en erpadmin, PAIS 'ESA').
//    El cliente trae DIVISION_GEOGRAFICA1 = departamento (divisiones1, 14), DIVISION_GEOGRAFICA2 =
//    municipio (divisiones2, 44) y DIVISION_GEOGRAFICA3 (CLIENTE_CIA.division_geografica3) = distrito
//    (divisiones3, 262). Cada nivel se une al anterior por sus códigos: municipio = D1 + D2,
//    distrito = D1 + D2 + D3. Los mismos catálogos van en GET /fr/sync/municipios.

const { QueryTypes } = require("sequelize");
const { sequelize } = require("../../config/mssql");
const { rutaClienteModel, rutaRtModel, rutaConsecutRtModel } = require("../../models");
const { tieneTablaPendiente, TABLA: TABLA_PENDIENTE } = require("../../utils/pedidoPendiente");
const {
  COLUMNAS_ENC, COLUMNAS_DET, FECHAS_ENC, COLUMNAS_ENC_DEV, COLUMNAS_DET_DEV, FECHAS_ENC_DEV, FECHAS_ENC_INV,
} = require("./syncEnviar");

// Columnas de erpadmin.CLIENTE_CIA (se envian tal cual a la handheld). SUBTIPODOC no va aqui:
// se traduce a codigo en getSyncClientesCia.
const CAMPOS_CLIENTE_CIA = `COD_CLT, COD_CIA, LST_PRE, IND_MON, NOM_CTO, NUM_TEL, COD_CND,
  DIA_CRE, SAL_CRE, LIM_CRE, POR_EXC_VT, POR_EXC_CS, COD_PAIS, COD_TIP_CL, DIR_EMB_DEFAULT,
  DESCUENTO, BODEGA_CONSIGNA, MULT_MON, ACEPTA_FRACCIONES, TIPO_CONTRIBUYENTE, CONTRIBUYENTE,
  DIVISION_GEOGRAFICA1, DIVISION_GEOGRAFICA2, REGIMEN_TRIB, LOCALIZACION_CONSIGNA, CODIGO,
  RAZONSOCIAL, USA_MONTO_TOPE, MONTO_TOPE, CATEGORIA_TIPO_NIT,
  division_geografica3 AS DIVISION_GEOGRAFICA3, codActividad, desActividad,
  nomEncargadoCompras, telEncargadoCompras, nomEncargadoPagos, telEncargadoPagos,
  TIPO_CLI, CORREO, POTENCIAL`;
// OJO: cada columna se separa por coma para ponerle "CC." (CAMPOS_CLIENTE_CIA_CC): aqui no van
// expresiones con comas (NULLIF, ISNULL...), solo columnas o "columna AS ALIAS".
// POTENCIAL es char(1): 'S' o NULL.

// SQL Server limita los parametros por consulta (~2100): las listas largas se consultan por lotes.
const porLotes = async (lista, consulta, tamano = 500) => {
  const salida = [];
  for (let i = 0; i < lista.length; i += tamano) {
    salida.push(...(await consulta(lista.slice(i, i + tamano))));
  }
  return salida;
};

// Columnas de CLIENTE_CIA para la consulta unida (con alias CC; sin COD_CLT, que ya viene de cliente).
const CAMPOS_CLIENTE_CIA_CC = CAMPOS_CLIENTE_CIA.split(",")
  .map((c) => c.trim())
  .filter((c) => c && c !== "COD_CLT")
  // "division_geografica3 AS DIVISION_GEOGRAFICA3" -> "CC.division_geografica3 AS DIVISION_GEOGRAFICA3"
  .map((c) => `CC.${c}`)
  .join(", ");

const getSyncClientes = async (req, res) => {
  try {
    // 1) Una sola consulta: asignacion ruta-cliente-dia-orden + datos del cliente + CLIENTE_CIA.
    //    JOIN con cliente: las asignaciones sin cliente en erpadmin.cliente no se envian.
    const filas = await sequelize.query(
      `SELECT RC.RUTA, RC.CLIENTE, RC.DIA, RC.ORDEN,
              C.COD_CLT, C.NOM_CLT, C.DIR_CLT, C.FEC_PLN, C.DESGLOSE, C.TIPO_IMPUESTO,
              C.TIPO_TARIFA, C.PORC_TARIFA, C.NIVEL_PRECIO,
              NULLIF(LTRIM(RTRIM(C.ALIAS)), '') AS ALIAS,
              ${CAMPOS_CLIENTE_CIA_CC},
              S.SUBTIPO AS SUBTIPODOC
         FROM COAGRO2.erpadmin.RUTA_CLIENTE RC
        CROSS APPLY (SELECT TOP 1 * FROM COAGRO2.erpadmin.cliente
                      WHERE COD_CLT = RC.CLIENTE
                      ORDER BY CASE WHEN COD_ZON = RC.RUTA THEN 0 ELSE 1 END) C
        OUTER APPLY (SELECT TOP 1 * FROM COAGRO2.erpadmin.CLIENTE_CIA
                      WHERE COD_CLT = RC.CLIENTE
                      ORDER BY CASE WHEN COD_CIA = 'CINCOH' THEN 0 ELSE 1 END, COD_CIA) CC
        OUTER APPLY (SELECT TOP 1 SUBTIPO FROM COAGRO2.erpadmin.SUBTIPO_DOC
                      WHERE TIPO = 'FAC'
                        AND LTRIM(RTRIM(DESCRIPCION)) = LTRIM(RTRIM(CC.SUBTIPODOC))
                      ORDER BY SUBTIPO) S
        WHERE RC.RUTA IN (:rutas)
        ORDER BY RC.RUTA, RC.DIA, RC.ORDEN`,
      { replacements: { rutas: req.mobile.codigosRuta }, type: QueryTypes.SELECT }
    );

    // 2) Un cliente por (ruta, codigo); rutaOrden lleva todas las asignaciones (dia/orden)
    const vistos = new Set();
    const clientes = [];
    const rutaOrden = [];
    for (const f of filas) {
      const { RUTA, CLIENTE, DIA, ORDEN, COD_CLT, ...datos } = f;
      const ruta = String(RUTA).trim();
      const codigo = String(CLIENTE).trim();

      rutaOrden.push({ RUTA, CLIENTE, DIA, ORDEN });

      const clave = `${ruta}|${codigo}`;
      if (vistos.has(clave)) continue;
      vistos.add(clave);
      clientes.push({
        COD_ZON: ruta,
        COD_CLT: codigo,
        ...datos,
        NOM_CLT: datos.NOM_CLT ?? "",
        DIR_CLT: datos.DIR_CLT ?? "",
      });
    }

    // 4) Rutas con su nombre (catalogo rutaRt): solo para ponerle nombre a las rutas que
    //    tienen clientes. Si una ruta no esta en el catalogo, sale solo con el codigo.
    const codigosRuta = [...new Set(clientes.map((c) => c.COD_ZON))].sort();
    const catalogo = codigosRuta.length
      ? await rutaRtModel.findAll({ where: { RUTA: codigosRuta }, raw: true })
      : [];
    const catalogoDeRuta = new Map(catalogo.map((r) => [String(r.RUTA).trim(), r]));
    const rutas = codigosRuta.map((RUTA) => {
      const r = catalogoDeRuta.get(RUTA);
      return {
        RUTA,
        DESCRIPCION: r?.DESCRIPCION ?? null,
        ACTIVA: r?.ACTIVA ?? null,
        PERIODICIDAD: r?.PERIODICIDAD ?? null,
      };
    });

    // 5) Estados de visita (erpadmin.EFECT_VISITA_RT): alimentan el combo Estado del registro de visita.
    // 6) Catalogos de tipos de cliente (erpadmin.alFAC_TIP_CLT) y niveles de precio (erpadmin.NIVEL_LISTA).
    // 7) Catalogo de subtipos de factura (erpadmin.SUBTIPO_DOC, TIPO 'FAC').
    // 8) Catalogos de la pantalla de pedido: paises, divisiones geograficas, condiciones de pago
    //    y actividades comerciales.
    const [
      efectividades,
      tiposCliente,
      nivelesPrecio,
      subtiposDoc,
      paises,
      divisiones1,
      divisiones2,
      divisiones3,
      condicionesPago,
      actividadesComerciales,
    ] = await Promise.all([
      sequelize.query(
        `SELECT EFECT_VISITA, DESCRIPCION FROM COAGRO2.erpadmin.EFECT_VISITA_RT ORDER BY EFECT_VISITA`,
        { type: QueryTypes.SELECT }
      ),
      sequelize.query(
        `SELECT COD_CIA, COD_TIP_CL, DES_TIP_CL FROM COAGRO2.erpadmin.alFAC_TIP_CLT ORDER BY COD_TIP_CL`,
        { type: QueryTypes.SELECT }
      ),
      sequelize.query(
        `SELECT NIVEL_PRECIO, COMPANIA, LISTA, MONEDA
           FROM COAGRO2.erpadmin.NIVEL_LISTA
          ORDER BY NIVEL_PRECIO, MONEDA`,
        { type: QueryTypes.SELECT }
      ),
      sequelize.query(
        `SELECT COMPANIA, TIPO, SUBTIPO, DESCRIPCION
           FROM COAGRO2.erpadmin.SUBTIPO_DOC
          WHERE TIPO = 'FAC'
          ORDER BY SUBTIPO`,
        { type: QueryTypes.SELECT }
      ),
      sequelize.query(
        `SELECT COD_PAIS, COD_CIA, NOMBRE, ETIQUETA_DIV_GEO1, ETIQUETA_DIV_GEO2
           FROM COAGRO2.erpadmin.alFAC_PAIS
          ORDER BY COD_CIA, COD_PAIS`,
        { type: QueryTypes.SELECT }
      ),
      sequelize.query(
        // NOMBRE: el ERP lo rellena con CHAR(160) (espacio duro), que LTRIM/RTRIM no quita.
        `SELECT PAIS, COMPANIA, DIVISION_GEOGRAFICA1,
                LTRIM(RTRIM(REPLACE(NOMBRE, CHAR(160), ' '))) AS NOMBRE
           FROM COAGRO2.erpadmin.DIVISION_GEOGRAFICA1
          ORDER BY PAIS, DIVISION_GEOGRAFICA1`,
        { type: QueryTypes.SELECT }
      ),
      sequelize.query(
        `SELECT PAIS, COMPANIA, DIVISION_GEOGRAFICA1, DIVISION_GEOGRAFICA2,
                LTRIM(RTRIM(REPLACE(NOMBRE, CHAR(160), ' '))) AS NOMBRE
           FROM COAGRO2.erpadmin.DIVISION_GEOGRAFICA2
          ORDER BY PAIS, DIVISION_GEOGRAFICA1, DIVISION_GEOGRAFICA2`,
        { type: QueryTypes.SELECT }
      ),
      sequelize.query(
        `SELECT PAIS, COMPANIA, DIVISION_GEOGRAFICA1, DIVISION_GEOGRAFICA2, DIVISION_GEOGRAFICA3,
                LTRIM(RTRIM(REPLACE(NOMBRE, CHAR(160), ' '))) AS NOMBRE
           FROM COAGRO2.erpadmin.DIVISION_GEOGRAFICA3
          ORDER BY PAIS, DIVISION_GEOGRAFICA1, DIVISION_GEOGRAFICA2, DIVISION_GEOGRAFICA3`,
        { type: QueryTypes.SELECT }
      ),
      sequelize.query(
        `SELECT COD_CND, COD_CIA, CAN_DIA, DES_CND
           FROM COAGRO2.erpadmin.alFAC_CND_PAG
          ORDER BY COD_CIA, CAN_DIA, COD_CND`,
        { type: QueryTypes.SELECT }
      ),
      sequelize.query(
        `SELECT COMPANIA, CODIGO, DESCRIPCION
           FROM COAGRO2.erpadmin.ACTIVIDAD_COMERCIAL
          ORDER BY COMPANIA, CODIGO`,
        { type: QueryTypes.SELECT }
      ),
    ]);

    res.send({
      result: {
        rutas,
        clientes,
        rutaOrden,
        ubicaciones: [],
        efectividades,
        tiposCliente,
        nivelesPrecio,
        subtiposDoc,
        paises,
        divisiones1,
        divisiones2,
        divisiones3,
        condicionesPago,
        actividadesComerciales,
      },
      success: true,
      errors: [],
    });
  } catch (error) {
    console.log(error);
    res.send({
      result: {},
      success: false,
      errors: ["Error al preparar la sincronizacion de clientes"],
    });
  }
};

//
// GET /fr/sync/articulos   (header Authorization: Bearer <token movil>)
// Solo los grupos de articulo y bodegas de las rutas de la handheld del token.
//
// Tablas:
//   - erpadmin.RUTA_ASIGNADA_RT     -> de la ruta salen GRUPO_ARTICULO y BODEGA (codigo de ruteo)
//   - erpadmin.BODEGA_ASOC_RT       -> traduce el codigo de ruteo a la bodega del ERP (BODEGA_ERP)
//   - erpadmin.ARTICULO             -> catalogo de articulos (se filtra por GRP_ART)
//   - erpadmin.ARTICULO_EXISTENCIA  -> existencia por articulo y bodega del ERP (se filtra por BODEGA_ERP)
//   - erpadmin.ARTICULO_PRECIO      -> precio por articulo, nivel de precio y moneda
//   - erpadmin.IMPUESTO             -> catalogo de impuestos (completo)
//
// Respuesta:
// {
//   success: true,
//   errors: [],
//   result: {
//     rutas:       [{ RUTA, GRUPO_ARTICULO, BODEGA, BODEGA_ERP }],   -> que grupo y bodega usa cada ruta
//     articulos:   [{ GRP_ART, COD_ART, COD_CIA, DES_ART, ... }],    -> ARTICULO
//     existencias: [{ ARTICULO, COMPANIA, BODEGA, EXISTENCIA }],     -> ARTICULO_EXISTENCIA (BODEGA = bodega del ERP)
//     precios:     [{ ARTICULO, COMPANIA, NIVEL_PRECIO, MONEDA, PRECIO, MARGEN_UTILIDAD, VERSION,
//                     VERSION_ARTICULO, FECHA_INICIO_VERSION_ARTICULO,
//                     FECHA_FINAL_VERSION_ARTICULO }],               -> ARTICULO_PRECIO
//     impuestos:   [{ COMPANIA, IMPUESTO, IMPUESTO1, IMPUESTO2, TIPO_TARIFA1, TIPO_TARIFA2,
//                     TIPO_IMPUESTO1, TIPO_IMPUESTO2, USA_IMPUESTO2_CANTIDAD,
//                     IMPUESTO2_CANTIDAD }],                         -> IMPUESTO
//   }
// }
//
// Notas:
//  - articulos y existencias traen los datos de TODAS las rutas de la handheld. Para la ruta
//    con la que se trabaja, la handheld filtra con su fila de `rutas`:
//      articulos   -> GRP_ART = rutas[i].GRUPO_ARTICULO
//      existencias -> BODEGA  = rutas[i].BODEGA_ERP
//    Sin ese filtro se mezclarian productos y existencias de otras rutas.
//  - La handheld une las dos listas por ARTICULO_EXISTENCIA.ARTICULO = ARTICULO.COD_ART.
//  - Solo se envian existencias y precios de articulos que vienen en `articulos`.
//  - precios trae todos los niveles; la handheld toma el del cliente:
//      ARTICULO_PRECIO.ARTICULO = ARTICULO.COD_ART AND NIVEL_PRECIO = cliente.NIVEL_PRECIO
//  - Una ruta cuyo codigo de bodega no esta en BODEGA_ASOC_RT sale con BODEGA_ERP null y sin existencias.
//  - impuestos es el catalogo completo (no depende de la ruta ni se filtra por compania); la
//    handheld lo une por ARTICULO.IMPUESTO = IMPUESTO.IMPUESTO.

const CAMPOS_ARTICULO = `GRP_ART, COD_ART, COD_CIA, UND_EMP, EMP_ALM, EMP_DET, COD_BAR, DES_ART,
  COD_FAM, COD_CLS, IMPUESTO, USA_LOTES, COSTO_LOCAL, COSTO_DOLAR, FACTOR_PRECIO, ORDEN_ART,
  FACTOR_VENTA, ARTICULO_ENVASE, TIPO, CODIGO_RETENCION, RETENCION_VENTA, RETENCION_COMPRA,
  MODELO_RETENCION, CLASIFICACION3, CLASIFICACION4, CLASIFICACION5, CLASIFICACION6,
  TIPO_DOC_IVA, NIT, CANASTA_BASICA, ES_OTRO_CARGO, TIPO_VENTA`;

const getSyncArticulos = async (req, res) => {
  try {
    // 1) Grupo de articulo y bodega de cada ruta de la handheld (ya resueltas por mobileSession)
    const rutas = req.mobile.rutas.map((r) => ({
      RUTA: String(r.RUTA).trim(),
      GRUPO_ARTICULO: String(r.GRUPO_ARTICULO).trim(),
      BODEGA: String(r.BODEGA).trim(),
      BODEGA_ERP: r.BODEGA_ERP == null ? null : String(r.BODEGA_ERP).trim(),
    }));
    const grupos = [...new Set(rutas.map((r) => r.GRUPO_ARTICULO))];
    // ARTICULO_EXISTENCIA usa la bodega del ERP, no el codigo de ruteo.
    const bodegas = [...new Set(rutas.map((r) => r.BODEGA_ERP).filter(Boolean))];

    // 2) Articulos de esos grupos
    const articulos = await sequelize.query(
      `SELECT ${CAMPOS_ARTICULO}
         FROM COAGRO2.erpadmin.ARTICULO
        WHERE GRP_ART IN (:grupos)
        ORDER BY ORDEN_ART, DES_ART`,
      { replacements: { grupos }, type: QueryTypes.SELECT }
    );

    // 3) Existencias de esas bodegas, solo de los articulos enviados
    const existenciasRows = bodegas.length
      ? await sequelize.query(
          `SELECT ARTICULO, COMPANIA, BODEGA, EXISTENCIA
             FROM COAGRO2.erpadmin.ARTICULO_EXISTENCIA
            WHERE BODEGA IN (:bodegas)
            ORDER BY BODEGA, ARTICULO`,
          { replacements: { bodegas }, type: QueryTypes.SELECT }
        )
      : [];
    const codigos = new Set(articulos.map((a) => String(a.COD_ART).trim()));
    const existencias = existenciasRows.filter((e) => codigos.has(String(e.ARTICULO).trim()));

    // 4) Precios de los articulos enviados (todos los niveles y monedas)
    const precios = await sequelize.query(
      `SELECT ARTICULO, COMPANIA, NIVEL_PRECIO, MONEDA, PRECIO, MARGEN_UTILIDAD, VERSION,
              VERSION_ARTICULO, FECHA_INICIO_VERSION_ARTICULO, FECHA_FINAL_VERSION_ARTICULO
         FROM COAGRO2.erpadmin.ARTICULO_PRECIO
        WHERE ARTICULO IN (SELECT COD_ART FROM COAGRO2.erpadmin.ARTICULO WHERE GRP_ART IN (:grupos))
        ORDER BY NIVEL_PRECIO, MONEDA, ARTICULO`,
      { replacements: { grupos }, type: QueryTypes.SELECT }
    );

    // 5) Catalogo completo de impuestos
    const impuestos = await sequelize.query(
      `SELECT COMPANIA, IMPUESTO, IMPUESTO1, IMPUESTO2, TIPO_TARIFA1, TIPO_TARIFA2,
              TIPO_IMPUESTO1, TIPO_IMPUESTO2, USA_IMPUESTO2_CANTIDAD, IMPUESTO2_CANTIDAD
         FROM COAGRO2.erpadmin.IMPUESTO
        ORDER BY IMPUESTO`,
      { type: QueryTypes.SELECT }
    );

    res.send({
      result: { rutas, articulos, existencias, precios, impuestos },
      success: true,
      errors: [],
    });
  } catch (error) {
    console.log(error);
    res.send({
      result: {},
      success: false,
      errors: ["Error al preparar la sincronizacion de articulos"],
    });
  }
};

//
// GET /fr/sync/lotes   (header Authorization: Bearer <token movil>)
// Existencias por lote de las bodegas de las rutas de la handheld del token.
//
// Tablas:
//   - erpadmin.RUTA_ASIGNADA_RT / BODEGA_ASOC_RT -> bodega del ERP de cada ruta (BODEGA_ERP, via mobileSession)
//   - erpadmin.ARTICULO                         -> solo articulos de los grupos (GRP_ART) de esas rutas
//   - erpadmin.ARTICULO_EXISTENCIA_LOTE         -> existencia por articulo, bodega, localizacion y lote
//
// Respuesta:
// {
//   success: true,
//   errors: [],
//   result: {
//     lotes: [{ COMPANIA, BODEGA, ARTICULO, LOCALIZACION, LOTE, FECHA_VENCIMIENTO, EXISTENCIA,
//               TIPO_INGRESO }]                                      -> ARTICULO_EXISTENCIA_LOTE
//   }
// }
//
// Notas:
//  - Mismo filtro que existencias en GET /fr/sync/articulos: BODEGA = BODEGA_ERP de las rutas de la
//    handheld y solo articulos de sus grupos. La handheld filtra por la ruta con la que trabaja con
//    rutas[i].BODEGA_ERP de /fr/sync/articulos, y une por ARTICULO = ARTICULO.COD_ART.
//  - Solo aplica a articulos con ARTICULO.USA_LOTES; los demas no tienen filas aqui.
//  - Llave de un lote: COMPANIA + BODEGA + ARTICULO + LOCALIZACION + LOTE.
//  - Orden: bodega, articulo y vencimiento ascendente (el que vence primero va primero).
//  - FECHA_VENCIMIENTO como texto 'YYYY-MM-DD HH:MM:SS'. Textos sin los espacios al final.
//  - Las filas salen tal cual de la tabla (no se filtra EXISTENCIA <= 0).
//  - Una handheld cuyas rutas no tienen BODEGA_ERP recibe lotes: [].
const getSyncLotes = async (req, res) => {
  try {
    const grupos = [...new Set(req.mobile.rutas.map((r) => String(r.GRUPO_ARTICULO).trim()))];
    // ARTICULO_EXISTENCIA_LOTE usa la bodega del ERP, no el codigo de ruteo.
    const bodegas = [
      ...new Set(req.mobile.rutas.map((r) => (r.BODEGA_ERP == null ? null : String(r.BODEGA_ERP).trim())).filter(Boolean)),
    ];

    const filas = bodegas.length
      ? await sequelize.query(
          `SELECT L.COMPANIA, L.BODEGA, L.ARTICULO, L.LOCALIZACION, L.LOTE,
                  CONVERT(varchar(19), L.FECHA_VENCIMIENTO, 120) AS FECHA_VENCIMIENTO,
                  L.EXISTENCIA, L.TIPO_INGRESO
             FROM COAGRO2.erpadmin.ARTICULO_EXISTENCIA_LOTE L
            WHERE L.BODEGA IN (:bodegas)
              AND L.ARTICULO IN (SELECT COD_ART FROM COAGRO2.erpadmin.ARTICULO WHERE GRP_ART IN (:grupos))
            ORDER BY L.BODEGA, L.ARTICULO, L.FECHA_VENCIMIENTO, L.LOTE`,
          { replacements: { bodegas, grupos }, type: QueryTypes.SELECT }
        )
      : [];
    const lotes = filas.map((f) =>
      Object.fromEntries(Object.entries(f).map(([k, v]) => [k, typeof v === "string" ? v.trim() : v]))
    );

    res.send({
      result: { lotes },
      success: true,
      errors: [],
    });
  } catch (error) {
    console.log(error);
    res.send({
      result: {},
      success: false,
      errors: ["Error al preparar la sincronizacion de lotes"],
    });
  }
};

//
// GET /fr/sync/precios?cliente=00109   (header Authorization: Bearer <token movil>)
// Precios de los articulos para el nivel de precio de un cliente (lo que puede ver en el pedido).
//
// Tablas:
//   - erpadmin.RUTA_CLIENTE     -> el cliente debe estar en alguna ruta de la handheld
//   - erpadmin.cliente          -> NIVEL_PRECIO del cliente
//   - erpadmin.ARTICULO         -> solo articulos de los grupos (GRP_ART) de las rutas de la handheld
//   - erpadmin.ARTICULO_PRECIO  -> precios de ese nivel
//
// Respuesta:
// {
//   success: true,
//   errors: [],
//   result: {
//     cliente:     "00109",
//     nivelPrecio: "DISTRIBUIDOR",
//     precios:     [{ ARTICULO, DES_ART, COMPANIA, NIVEL_PRECIO, MONEDA, PRECIO, MARGEN_UTILIDAD,
//                     VERSION, VERSION_ARTICULO, FECHA_INICIO_VERSION_ARTICULO,
//                     FECHA_FINAL_VERSION_ARTICULO }]                  -> ARTICULO_PRECIO
//   }
// }
//
// Notas:
//  - Un articulo sin precio en el nivel del cliente no sale (no se puede vender a ese nivel).
//  - Cliente sin NIVEL_PRECIO en erpadmin.cliente -> error, no se toma otro nivel por defecto.

const getSyncPrecios = async (req, res) => {
  try {
    const cliente = String(req.query.cliente || "").trim();
    if (!cliente) {
      return res.send({ result: {}, success: false, errors: ["El parametro cliente es obligatorio"] });
    }

    // 1) El cliente debe pertenecer a alguna ruta de la handheld
    const asignado = await rutaClienteModel.findOne({
      where: { RUTA: req.mobile.codigosRuta, CLIENTE: cliente },
      raw: true,
    });
    if (!asignado) {
      return res.send({
        result: {},
        success: false,
        errors: [`El cliente ${cliente} no esta asignado a las rutas de esta handheld`],
      });
    }

    // 2) Nivel de precio del cliente
    const [erp] = await sequelize.query(
      `SELECT TOP 1 NIVEL_PRECIO
         FROM COAGRO2.erpadmin.cliente
        WHERE COD_CLT = :cliente AND NIVEL_PRECIO IS NOT NULL`,
      { replacements: { cliente }, type: QueryTypes.SELECT }
    );
    const nivelPrecio = erp ? String(erp.NIVEL_PRECIO).trim() : "";
    if (!nivelPrecio) {
      return res.send({
        result: {},
        success: false,
        errors: [`El cliente ${cliente} no tiene nivel de precio asignado`],
      });
    }

    // 3) Precios de ese nivel, solo de los grupos de articulo de las rutas de la handheld
    const grupos = [...new Set(req.mobile.rutas.map((r) => String(r.GRUPO_ARTICULO).trim()))];
    const precios = await sequelize.query(
      `SELECT AP.ARTICULO, A.DES_ART, AP.COMPANIA, AP.NIVEL_PRECIO, AP.MONEDA, AP.PRECIO,
              AP.MARGEN_UTILIDAD, AP.VERSION, AP.VERSION_ARTICULO,
              AP.FECHA_INICIO_VERSION_ARTICULO, AP.FECHA_FINAL_VERSION_ARTICULO
         FROM COAGRO2.erpadmin.ARTICULO_PRECIO AP
         CROSS APPLY (SELECT TOP 1 DES_ART, ORDEN_ART FROM COAGRO2.erpadmin.ARTICULO
                       WHERE COD_ART = AP.ARTICULO AND GRP_ART IN (:grupos)) A
        WHERE AP.NIVEL_PRECIO = :nivelPrecio
        ORDER BY A.ORDEN_ART, A.DES_ART`,
      { replacements: { grupos, nivelPrecio }, type: QueryTypes.SELECT }
    );

    res.send({
      result: { cliente, nivelPrecio, precios },
      success: true,
      errors: [],
    });
  } catch (error) {
    console.log(error);
    res.send({
      result: {},
      success: false,
      errors: ["Error al consultar los precios del cliente"],
    });
  }
};

//
// GET /fr/sync/cobros   (header Authorization: Bearer <token movil>)
// Todos los documentos de los clientes de las rutas de la handheld (RUTA_CLIENTE), sin importar
// de que vendedor/ruta sea el documento: alimenta la pantalla de clientes y el calendario de
// cobros ("Todos los documentos"; "Mis documentos" lo filtra la app con VENDEDOR = vendedores).
//
// Tabla: erpadmin.alCXC_PEN_COB (documentos de CxC con saldo, por ruta y cliente). La llena
// erpadmin.CargaAlMovil desde CINCOH.DOCUMENTOS_CC (solo TIPO 'FAC', SALDO > 0), una fila por
// documento, de cualquier vendedor (docs/fr-cobros-vendedor.sql).
//
// Respuesta:
// {
//   success: true,
//   errors: [],
//   result: {
//     documentos: [{ COD_CIA, COD_ZON, COD_TIP_DC, NUM_DOC, COD_CLT, AGENTE, NOMBRE_AGENTE,
//                    VENDEDOR, NOMBRE_VENDEDOR, SALDO_LOCAL, ... }] -> alCXC_PEN_COB
//     vendedores: ["VCZ"]   (vendedores del ERP de la handheld, igual que /fr/sync/metas)
//   }
// }
//
// Notas:
//  - Una fila por documento (COD_TIP_DC + NUM_DOC + COD_CLT).
//  - COD_ZON: siempre una ruta de la handheld donde esta el cliente (la del documento si es de la
//    handheld; si no, la primera ruta de la handheld que tiene al cliente).
//  - AGENTE/NOMBRE_AGENTE: agente dueño de la ruta a la que la carga asigno el documento
//    (alCXC_PEN_COB.COD_ZON, antes del ajuste de arriba); null si esa ruta no tiene asignacion activa.
//  - VENDEDOR/NOMBRE_VENDEDOR: vendedor de la factura en el ERP (DOCUMENTOS_CC.VENDEDOR).
//  - vendedores: [] si la handheld no tiene agente o el agente no esta en AGENTE_ASOC_RT (no es error).

const CAMPOS_PEN_COB = `COD_CIA, COD_ZON, COD_TIP_DC, NUM_DOC, COD_CLT, SALDO_DOLAR, SALDO_LOCAL,
  MONTO_DOLAR, MONTO_LOCAL, FEC_DOC_FT, FEC_PRO, FEC_VEN, IND_MON, IND_ANL, TIP_CMB_DOL,
  CONDICION_PAGO, SUBTOTAL, TIP_CMB_LOC, CLASE_DOCUMENTO, INCOTERMS, FORMAS_PAGO,
  NATURALEZA_OPERACION, CUFE, CODIGOQR, INDICADOR_FACTURACION`;

// Agentes de ruteo de la handheld del token (RUTA_ASIGNADA_RT.AGENTE, sin repetir).
const agentesDeLaHandheld = (req) => [
  ...new Set(req.mobile.rutas.map((r) => String(r.AGENTE ?? "").trim()).filter(Boolean)),
];

// RUTA_ASIGNADA_RT.AGENTE es el CODIGO de ruteo (AGENTE_ASOC_RT.CODIGO), que puede ser un
// alias distinto al vendedor del ERP (ej. AG01 -> VBV). Devuelve los vendedores del ERP.
const vendedoresErp = async (agentes) => {
  if (!agentes.length) return [];
  const asociados = await sequelize.query(
    `SELECT DISTINCT LTRIM(RTRIM(AGENTE)) AS AGENTE
       FROM COAGRO2.erpadmin.AGENTE_ASOC_RT
      WHERE CODIGO IN (:agentes)`,
    { replacements: { agentes }, type: QueryTypes.SELECT }
  );
  return asociados.map((a) => a.AGENTE).filter(Boolean);
};

// Nombre del agente de la ruta (A = RUTA_ASIGNADA_RT): A.AGENTE es el codigo de ruteo
// (AGENTE_ASOC_RT.CODIGO) y el nombre vive en AGENTE_RT, por el AGENTE del ERP.
const JOIN_NOMBRE_AGENTE = `
  LEFT JOIN COAGRO2.erpadmin.AGENTE_ASOC_RT AA ON AA.CODIGO = A.AGENTE
  LEFT JOIN COAGRO2.erpadmin.AGENTE_RT AR ON AR.AGENTE = AA.AGENTE`;

const getSyncCobros = async (req, res) => {
  try {
    const texto = (v) => String(v ?? "").trim();

    // 1) Clientes asignados a las rutas de la handheld, con sus rutas (orden por ruta)
    const asignaciones = await rutaClienteModel.findAll({
      attributes: ["CLIENTE", "RUTA"],
      where: { RUTA: req.mobile.codigosRuta },
      order: [["RUTA", "ASC"]],
      raw: true,
    });
    const rutasDelCliente = new Map();
    for (const a of asignaciones) {
      const cliente = texto(a.CLIENTE);
      if (!rutasDelCliente.has(cliente)) rutasDelCliente.set(cliente, []);
      rutasDelCliente.get(cliente).push(texto(a.RUTA));
    }
    const codigos = [...rutasDelCliente.keys()];

    // 2) Todos sus documentos, de cualquier ruta/vendedor, por lotes
    const [filas, vendedores] = await Promise.all([
      porLotes(codigos, (lote) =>
        sequelize.query(
          `SELECT ${CAMPOS_PEN_COB.replace(/(\w+)/g, "P.$1")}, A.AGENTE, AR.NOMBRE AS NOMBRE_AGENTE,
                  LTRIM(RTRIM(P.VENDEDOR)) AS VENDEDOR, LTRIM(RTRIM(P.NOMBRE_VENDEDOR)) AS NOMBRE_VENDEDOR
             FROM COAGRO2.erpadmin.alCXC_PEN_COB P
             LEFT JOIN COAGRO2.erpadmin.RUTA_ASIGNADA_RT A ON A.RUTA = P.COD_ZON AND A.ACTIVA = 'S'
             ${JOIN_NOMBRE_AGENTE}
            WHERE P.COD_CLT IN (:lote)`,
          { replacements: { lote }, type: QueryTypes.SELECT }
        )
      ),
      vendedoresErp(agentesDeLaHandheld(req)),
    ]);

    // 3) Una fila por documento y COD_ZON siempre una ruta de la handheld que tiene al cliente.
    const vistos = new Set();
    const documentos = [];
    for (const d of filas) {
      const llave = `${texto(d.COD_TIP_DC)}|${texto(d.NUM_DOC)}|${texto(d.COD_CLT)}`;
      if (vistos.has(llave)) continue;
      vistos.add(llave);
      const rutas = rutasDelCliente.get(texto(d.COD_CLT)) || [];
      if (rutas.length && !rutas.includes(texto(d.COD_ZON))) d.COD_ZON = rutas[0];
      documentos.push(d);
    }

    // El orden se aplica aqui porque los lotes llegan por separado.
    documentos.sort(
      (a, b) =>
        texto(a.COD_CLT).localeCompare(texto(b.COD_CLT)) ||
        new Date(a.FEC_VEN) - new Date(b.FEC_VEN) ||
        texto(a.NUM_DOC).localeCompare(texto(b.NUM_DOC))
    );

    res.send({
      result: { documentos, vendedores },
      success: true,
      errors: [],
    });
  } catch (error) {
    console.log(error);
    res.send({
      result: {},
      success: false,
      errors: ["Error al preparar la sincronizacion de cobros"],
    });
  }
};

//
// GET /fr/sync/cobrosOtros   (header Authorization: Bearer <token movil>)
// Abonos que OTRAS handhelds ya registraron (recibos de POST /fr/sync/enviar -> depositos) y que
// control aun no aplica, a documentos que esta handheld recibe en /fr/sync/cobros. La app los
// descuenta del saldo para saber si otro vendedor ya cobro.
//
// Tablas:
//   - erpadmin.alCXC_ENC_DEP / alCXC_DET_DEP -> recibo y sus lineas (se unen por NUM_DEP + CTA_BCO)
//   - erpadmin.alCXC_PEN_COB    -> COD_TIP_DC, NUM_DOC, COD_CLT, COD_CIA (los mismos de /cobros)
//   - erpadmin.RUTA_CLIENTE     -> solo documentos de clientes de las rutas de la handheld
//   - erpadmin.RUTA_ASIGNADA_RT -> ruta que hizo el recibo (por E.HandHeld) y su agente
//   - erpadmin.AGENTE_ASOC_RT / AGENTE_RT -> vendedor del ERP de ese agente y su nombre
//
// Filtro: ISNULL(DOC_PRO, 'N') = 'N' (al aplicarlo control pasa a 'S' y el saldo de PEN_COB ya lo
// trae descontado) y HandHeld distinta a la del token (los suyos la app ya los tiene). Ademas no van
// los que Softland ya aplico aunque sigan en 'N' (CINCOH.AUXILIAR_CC, ver pendienteSegunSoftland);
// MONTO puede venir menor que el recibo si Softland lo aplico en parte.
// alCXC_ENC_DEP no tiene columna de anulacion: un recibo con DOC_PRO distinto de 'N' no viene.
//
// COD_ZON: ENC_DEP no guarda ruta, sale de la handheld del recibo (RUTA_ASIGNADA_RT activa); si
// tiene varias, la que tiene al cliente y luego la menor. Null si la handheld ya no tiene rutas.
//
// Respuesta:
// { result: { abonos: [{ COD_CIA, COD_TIP_DC, NUM_DOC, COD_CLT, COD_ZON, CTA_BCO, NUM_DEP, FEC_DEP,
//                        IND_MON, MONTO, VENDEDOR, NOMBRE_VENDEDOR }] } }
// Una fila por recibo (CTA_BCO + NUM_DEP) y documento; MONTO = MON_EFE + MON_CHE + MON_DEP + MON_TRA
// de sus lineas, en la moneda IND_MON del recibo. FEC_DEP 'YYYY-MM-DD HH:MM:SS'. Sin abonos -> [].
//
// Regla para recibos que control ya aplico en Softland pero dejo con DOC_PRO 'N' (la usan /cobrosOtros
// y /recibosPendientes). Sin ella la app los resta del saldo de alCXC_PEN_COB, que ya los trae
// descontados, y la factura sale "Cobrada" teniendo saldo.
// Por factura: los recibos pendientes (DOC_PRO 'N', de TODAS las handhelds) del mas antiguo al mas nuevo,
// y los depositos que Softland le aplico (CINCOH.AUXILIAR_CC: TIPO_DEBITO 'FAC', TIPO_CREDITO 'DEP';
// las notas de credito no cuentan. DEBITO = factura, MONTO_DEBITO). Un deposito solo cubre recibos
// hechos antes de que se grabara (CreateDate >= FEC_DEP) y cubre primero el mas antiguo; cada peso se
// usa una vez. CreateDate y no FECHA: FECHA es la fecha contable que pone control (la del recibo, sin
// hora: 2026-12-05 00:00 para un recibo de las 08:05 de ese dia, que con FECHA no se veria aplicado).
// Aproximado: un pago de otro origen (p. ej. en oficina) grabado despues del recibo tambien lo cubre;
// en ese caso la factura se ve con mas saldo del real, nunca como cobrada. Montos en la moneda del
// recibo y de la factura (alCXC_PEN_COB es toda 'L').
// recibos: [{ NUM_DOC, CTA_BCO, NUM_DEP, FEC_DEP, MONTO }]; aplicaciones: [{ NUM_DOC, FECHA, MONTO }].
// Devuelve Map 'CTA_BCO|NUM_DEP|NUM_DOC' -> monto de esa linea que Softland aun no cubre.
const claveLineaRecibo = (cta, dep, doc) => `${cta}|${dep}|${doc}`;
const repartirAplicadosSoftland = (recibos, aplicaciones) => {
  const porDoc = new Map();
  for (const x of aplicaciones) {
    if (!porDoc.has(x.NUM_DOC)) porDoc.set(x.NUM_DOC, []);
    porDoc.get(x.NUM_DOC).push({ fecha: x.FECHA, resto: Number(x.MONTO || 0) });
  }
  const orden = [...recibos].sort(
    (a, b) =>
      a.NUM_DOC.localeCompare(b.NUM_DOC) ||
      a.FEC_DEP.localeCompare(b.FEC_DEP) ||
      a.NUM_DEP.localeCompare(b.NUM_DEP) ||
      a.CTA_BCO.localeCompare(b.CTA_BCO)
  );
  const faltante = new Map();
  for (const r of orden) {
    let falta = Number(r.MONTO || 0);
    for (const x of porDoc.get(r.NUM_DOC) || []) {
      if (falta <= 0.005) break;
      if (x.resto <= 0.005 || x.fecha < r.FEC_DEP) continue;
      const toma = Math.min(x.resto, falta);
      falta -= toma;
      x.resto -= toma;
    }
    faltante.set(claveLineaRecibo(r.CTA_BCO, r.NUM_DEP, r.NUM_DOC), Math.max(0, Math.round(falta * 100) / 100));
  }
  return faltante;
};

// Aplica la regla a las facturas docs: lee los recibos pendientes de esas facturas (todas las
// handhelds, para que el reparto respete el orden real) y los depositos de Softland desde el mas
// antiguo. Devuelve el Map de repartirAplicadosSoftland (vacio si no hay recibos). Si la consulta falla
// devuelve un Map vacio (se registra en el log): los endpoints responden como antes de la regla, en vez
// de detener "Cargar datos" en la app (recibosPendientes no tiene respaldo en la app).
const pendienteSegunSoftland = async (docs) => {
  try {
    return await calcularPendienteSoftland(docs);
  } catch (e) {
    console.log("No se pudo aplicar la regla de Softland a los recibos pendientes:", e.message);
    return new Map();
  }
};

const calcularPendienteSoftland = async (docs) => {
  if (!docs.length) return new Map();
  const recibos = await porLotes(docs, (lote) =>
    sequelize.query(
      `SELECT LTRIM(RTRIM(D.NUM_DOC)) AS NUM_DOC, LTRIM(RTRIM(E.CTA_BCO)) AS CTA_BCO,
              LTRIM(RTRIM(E.NUM_DEP)) AS NUM_DEP, CONVERT(varchar(19), E.FEC_DEP, 120) AS FEC_DEP,
              CAST(SUM(ISNULL(D.MON_EFE, 0) + ISNULL(D.MON_CHE, 0) + ISNULL(D.MON_DEP, 0)
                       + ISNULL(D.MON_TRA, 0)) AS float) AS MONTO
         FROM COAGRO2.erpadmin.alCXC_DET_DEP D
         JOIN COAGRO2.erpadmin.alCXC_ENC_DEP E ON E.NUM_DEP = D.NUM_DEP AND E.CTA_BCO = D.CTA_BCO
        WHERE ISNULL(E.DOC_PRO, 'N') = 'N' AND D.NUM_DOC IN (:lote)
        GROUP BY D.NUM_DOC, E.CTA_BCO, E.NUM_DEP, E.FEC_DEP`,
      { replacements: { lote }, type: QueryTypes.SELECT }
    )
  );
  if (!recibos.length) return new Map();
  const desde = recibos.reduce((min, r) => (r.FEC_DEP < min ? r.FEC_DEP : min), recibos[0].FEC_DEP);
  const aplicaciones = await porLotes([...new Set(recibos.map((r) => r.NUM_DOC))], (lote) =>
    sequelize.query(
      `SELECT LTRIM(RTRIM(A.DEBITO)) AS NUM_DOC, CONVERT(varchar(19), A.CreateDate, 120) AS FECHA,
              CAST(A.MONTO_DEBITO AS float) AS MONTO
         FROM COAGRO2.CINCOH.AUXILIAR_CC A
        WHERE A.TIPO_DEBITO = 'FAC' AND A.TIPO_CREDITO = 'DEP' AND A.DEBITO IN (:lote)
          AND A.CreateDate >= CONVERT(datetime, :desde, 120)
        ORDER BY A.DEBITO, A.CreateDate`,
      { replacements: { lote, desde }, type: QueryTypes.SELECT }
    )
  );
  return repartirAplicadosSoftland(recibos, aplicaciones);
};

const getSyncCobrosOtros = async (req, res) => {
  try {
    const handheld = String((req.mobile.handheld && req.mobile.handheld.HANDHELD) || "").trim();
    const rutas = req.mobile.codigosRuta.length ? req.mobile.codigosRuta : [""];

    const abonos = await sequelize.query(
      `SELECT LTRIM(RTRIM(P.COD_CIA)) AS COD_CIA, LTRIM(RTRIM(P.COD_TIP_DC)) AS COD_TIP_DC,
              LTRIM(RTRIM(P.NUM_DOC)) AS NUM_DOC, LTRIM(RTRIM(P.COD_CLT)) AS COD_CLT,
              LTRIM(RTRIM(R.RUTA)) AS COD_ZON, LTRIM(RTRIM(E.CTA_BCO)) AS CTA_BCO,
              LTRIM(RTRIM(E.NUM_DEP)) AS NUM_DEP, CONVERT(varchar(19), E.FEC_DEP, 120) AS FEC_DEP,
              LTRIM(RTRIM(E.IND_MON)) AS IND_MON,
              CAST(SUM(ISNULL(D.MON_EFE, 0) + ISNULL(D.MON_CHE, 0) + ISNULL(D.MON_DEP, 0)
                       + ISNULL(D.MON_TRA, 0)) AS float) AS MONTO,
              LTRIM(RTRIM(R.VENDEDOR)) AS VENDEDOR, LTRIM(RTRIM(R.NOMBRE_VENDEDOR)) AS NOMBRE_VENDEDOR
         FROM COAGRO2.erpadmin.alCXC_DET_DEP D
         JOIN COAGRO2.erpadmin.alCXC_ENC_DEP E ON E.NUM_DEP = D.NUM_DEP AND E.CTA_BCO = D.CTA_BCO
         JOIN COAGRO2.erpadmin.alCXC_PEN_COB P ON P.NUM_DOC = D.NUM_DOC
         OUTER APPLY (SELECT TOP 1 A.RUTA, AA.AGENTE AS VENDEDOR, AR.NOMBRE AS NOMBRE_VENDEDOR
                        FROM COAGRO2.erpadmin.RUTA_ASIGNADA_RT A
                        ${JOIN_NOMBRE_AGENTE}
                       WHERE A.HANDHELD = E.HandHeld AND A.ACTIVA = 'S'
                       ORDER BY CASE WHEN EXISTS (SELECT 1 FROM COAGRO2.erpadmin.RUTA_CLIENTE RC
                                                   WHERE RC.RUTA = A.RUTA AND RC.CLIENTE = P.COD_CLT)
                                     THEN 0 ELSE 1 END, A.RUTA) R
        WHERE ISNULL(E.DOC_PRO, 'N') = 'N'
          AND ISNULL(E.HandHeld, '') <> :handheld
          AND P.COD_CLT IN (SELECT CLIENTE FROM COAGRO2.erpadmin.RUTA_CLIENTE WHERE RUTA IN (:rutas))
        GROUP BY P.COD_CIA, P.COD_TIP_DC, P.NUM_DOC, P.COD_CLT, R.RUTA, E.CTA_BCO, E.NUM_DEP,
                 E.FEC_DEP, E.IND_MON, R.VENDEDOR, R.NOMBRE_VENDEDOR
        ORDER BY P.COD_CLT, P.NUM_DOC, E.FEC_DEP, E.NUM_DEP`,
      { replacements: { handheld, rutas }, type: QueryTypes.SELECT }
    );

    // Regla de Softland (pendienteSegunSoftland): lo que control ya aplico no va; lo aplicado en
    // parte va con lo que falta.
    const faltante = await pendienteSegunSoftland([...new Set(abonos.map((a) => a.NUM_DOC))]);
    const pendientes = abonos
      .map((a) => {
        const falta = faltante.get(claveLineaRecibo(a.CTA_BCO, a.NUM_DEP, a.NUM_DOC));
        return falta === undefined ? a : { ...a, MONTO: falta };
      })
      .filter((a) => Number(a.MONTO) > 0.005);

    res.send({ result: { abonos: pendientes }, success: true, errors: [] });
  } catch (error) {
    console.log(error);
    res.send({
      result: {},
      success: false,
      errors: ["Error al preparar la sincronizacion de abonos de otras handhelds"],
    });
  }
};

//
// GET /fr/sync/cobrosAgente   (header Authorization: Bearer <token movil>)
// Solo los documentos del vendedor de la handheld (calendario de cobros / "mi meta diaria"):
// el AGENTE que RUTA_ASIGNADA_RT le asigna a sus rutas (ver utils/handheldMobile.js). El agente
// no se pasa en la URL, sale del token; asi el vendedor 1 solo baja sus facturas. Para todo lo
// que debe cada cliente (de cualquier vendedor) esta /fr/sync/cobros.
//
// Tabla: erpadmin.alCXC_PEN_COB. No tiene columna de agente: el documento es del agente dueño
// de su ruta (COD_ZON = RUTA_ASIGNADA_RT.RUTA, ACTIVA = 'S'), sin importar en que handheld
// este esa ruta.
//
// Respuesta:
// {
//   success: true,
//   errors: [],
//   result: {
//     agentes:    ["10"],
//     documentos: [{ COD_CIA, COD_ZON, COD_TIP_DC, NUM_DOC, COD_CLT, AGENTE, NOMBRE_AGENTE, SALDO_LOCAL, ... }]
//   }
// }

const getSyncCobrosAgente = async (req, res) => {
  try {
    const agentes = [
      ...new Set(req.mobile.rutas.map((r) => String(r.AGENTE ?? "").trim()).filter(Boolean)),
    ];
    if (!agentes.length) {
      return res.send({
        result: {},
        success: false,
        errors: [`La handheld ${req.mobile.handheld.HANDHELD} no tiene un agente asignado`],
      });
    }

    const documentos = await sequelize.query(
      `SELECT ${CAMPOS_PEN_COB.replace(/(\w+)/g, "P.$1")}, A.AGENTE, AR.NOMBRE AS NOMBRE_AGENTE
         FROM COAGRO2.erpadmin.alCXC_PEN_COB P
         JOIN COAGRO2.erpadmin.RUTA_ASIGNADA_RT A ON A.RUTA = P.COD_ZON AND A.ACTIVA = 'S'
         ${JOIN_NOMBRE_AGENTE}
        WHERE A.AGENTE IN (:agentes)
        ORDER BY P.COD_ZON, P.COD_CLT, P.FEC_VEN, P.NUM_DOC`,
      { replacements: { agentes }, type: QueryTypes.SELECT }
    );

    res.send({
      result: { agentes, documentos },
      success: true,
      errors: [],
    });
  } catch (error) {
    console.log(error);
    res.send({
      result: {},
      success: false,
      errors: ["Error al preparar la sincronizacion de cobros del agente"],
    });
  }
};

//
// GET /fr/sync/consecutivos   (header Authorization: Bearer <token movil>)
// Solo los consecutivos de las rutas de la handheld del token.
//
// Tabla: erpadmin.RUTA_CONSECUT_RT (consecutivos/NCF/DTE por ruta, relacion 1:1 con RUTA_RT).
//
// Respuesta:
// {
//   success: true,
//   errors: [],
//   result: {
//     consecutivos: [{ RUTA, COMPANIA, PEDIDO, RECIBO, DEVOLUCION, FACTURA, ...,
//                      USA_FLETE, MINIMO_FLETE, MONTO_FLETE, ARTICULO_FLETE }] -> RUTA_CONSECUT_RT
//     articulosFlete: [{ COD_ART, DES_ART, IMPUESTO, ES_OTRO_CARGO, ... }] -> ARTICULO (mismas
//                     columnas que /articulos) de los ARTICULO_FLETE de las rutas con USA_FLETE 'S'
//   }
// }
//
// Nota: una ruta de la handheld sin configuracion en RUTA_CONSECUT_RT simplemente no viene.
//
// Flete por ruta (USA_FLETE S/N, MINIMO_FLETE, MONTO_FLETE, ARTICULO_FLETE; docs/fr-flete-ruta.sql):
// si USA_FLETE = 'S' y el total del pedido CON descuentos y CON IVA (sin contar la linea del
// flete) es menor que MINIMO_FLETE, la app agrega una linea ARTICULO_FLETE, cantidad 1, precio
// MONTO_FLETE (sin IVA; el IVA sale del IMPUESTO del articulo). Si el pedido llega al minimo, la
// linea se quita. El flete se toma de la ruta con la que se hace el pedido. Aplica igual a pedidos
// (TIP_DOC 'F') y cotizaciones ('C'). Al aprobar una cotizacion (aprobaciones de /fr/sync/enviar) el
// servidor solo cambia TIP_DOC: las lineas, incluido el flete, quedan como se enviaron, asi que la app
// debe revisar el flete ANTES de enviar la aprobacion si permite editar la cotizacion.
//
// FACTURA es el consecutivo de cotizaciones de la app (NUM_PED = FACTURA). Antes de leer, a las
// rutas de la handheld que aun no tienen serie de cotizacion (FACTURA NULL, vacio o sin prefijo
// 'COTRT') se les pone 'COTRT' + RUTA + '-001' (p. ej. 'COTRTR01-001'). El guion separa la ruta del
// contador por si la ruta termina en digitos. Prefijo por ruta porque NUM_PED no puede repetirse
// dentro de la compania. Un solo UPDATE condicionado: idempotente y seguro si dos equipos
// sincronizan a la vez; una ruta que ya tiene serie COTRT nunca se reinicia. No crea filas.

//
// GET /fr/sync/configuracion   (header Authorization: Bearer <token movil>)
// Parametros de la app para la handheld del token.
//
// Tabla: erpadmin.CONFIG_HH (una fila por HANDHELD + CONSTANTE).
//
// Respuesta:
// {
//   success: true,
//   errors: [],
//   result: {
//     configuracion: [{ HANDHELD, CONSTANTE, VALOR, SIMBOLO_MONEDA, ..., GPS_DISTANCIA_M }] -> CONFIG_HH
//   }
// }
//
// Notas:
//  - Las columnas GPS_* son bit: llegan como true/false (o null).
//  - Una handheld sin filas en CONFIG_HH recibe configuracion: [] (la app usa sus valores por defecto).

const getSyncConfiguracion = async (req, res) => {
  try {
    const configuracion = await sequelize.query(
      `SELECT HANDHELD, CONSTANTE, VALOR, SIMBOLO_MONEDA, NOMBRE_ARCHIVO_BITACORA,
              REGISTRO_MULTIPLE_DOCUMENTO, CANTIDAD_DECIMALES, TAMANO_LETRA_WM, DECIMALES_UNIDADES,
              LIMPIADO_FILTRO_ARTICULOS_ANDROID, INFORMACION_DESCUENTOS_VENCIDA,
              SELECCION_AUTOMATICA_CLIENTE_WM, BUSQUEDA_AGIL_CLIENTE_WM, ORDENAR_ARTICULO_CRITERIO_WM,
              ORDENAR_ARTICULO_INDICE_WM, ADVERTIR_ACTUALIZACION, PURGA_AUTOMATICA, PURGA_MANUAL,
              PURGA_CANTIDAD_DIAS, GPS_UBICACION_VISITA, GPS_UBICACION_CLIENTE,
              GPS_ACTUALIZAR_UBICACION_CLIENTE, GPS_NO_DETENER_PROCESO_WM, GPS_DISTANCIA_M
         FROM COAGRO2.erpadmin.CONFIG_HH
        WHERE HANDHELD = :handheld
        ORDER BY CONSTANTE`,
      { replacements: { handheld: req.mobile.handheld.HANDHELD }, type: QueryTypes.SELECT }
    );

    res.send({
      result: { configuracion },
      success: true,
      errors: [],
    });
  } catch (error) {
    console.log(error);
    res.send({
      result: {},
      success: false,
      errors: ["Error al preparar la sincronizacion de configuracion"],
    });
  }
};

const getSyncConsecutivos = async (req, res) => {
  try {
    if (req.mobile.codigosRuta.length) {
      await sequelize.query(
        `UPDATE COAGRO2.erpadmin.RUTA_CONSECUT_RT
            SET FACTURA = 'COTRT' + LTRIM(RTRIM(RUTA)) + '-001'
          WHERE RUTA IN (:rutas)
            AND (FACTURA IS NULL OR LTRIM(RTRIM(FACTURA)) = '' OR FACTURA NOT LIKE 'COTRT%')`,
        { replacements: { rutas: req.mobile.codigosRuta } }
      );
    }

    const consecutivos = await rutaConsecutRtModel.findAll({
      where: { RUTA: req.mobile.codigosRuta },
      order: [["RUTA", "ASC"]],
      raw: true,
    });

    // Articulos de flete de las rutas que lo usan (normalmente solo el 103), aparte de /articulos:
    // ese endpoint filtra por GRP_ART y el articulo de flete puede no estar en el grupo de la ruta.
    const codigosFlete = [
      ...new Set(
        consecutivos
          .filter((c) => String(c.USA_FLETE || "").trim() === "S" && c.ARTICULO_FLETE)
          .map((c) => String(c.ARTICULO_FLETE).trim())
      ),
    ].filter(Boolean);
    const articulosFlete = codigosFlete.length
      ? await sequelize.query(
          `SELECT ${CAMPOS_ARTICULO} FROM COAGRO2.erpadmin.ARTICULO WHERE COD_ART IN (:codigosFlete)`,
          { replacements: { codigosFlete }, type: QueryTypes.SELECT }
        )
      : [];

    res.send({
      result: { consecutivos, articulosFlete },
      success: true,
      errors: [],
    });
  } catch (error) {
    console.log(error);
    res.send({
      result: {},
      success: false,
      errors: ["Error al preparar la sincronizacion de consecutivos"],
    });
  }
};

//
// GET /fr/sync/clientesCia   (header Authorization: Bearer <token movil>)
// OBSOLETO: GET /fr/sync/clientes ya trae CLIENTE_CIA y subtiposDoc. Se deja solo para
// versiones viejas de la app; quitarlo cuando todas usen /fr/sync/clientes.
// Solo los clientes asignados a las rutas de la handheld del token.
//
// Tablas:
//   - rutaCliente           -> que clientes van en las rutas de la handheld
//   - erpadmin.CLIENTE_CIA  -> datos del cliente por compania (lista de precios, credito, etc.)
//   - erpadmin.SUBTIPO_DOC  -> catalogo de subtipos de factura (TIPO = 'FAC')
//
// Respuesta:
// {
//   success: true,
//   errors: [],
//   result: {
//     clientesCia: [{ COD_CLT, COD_CIA, LST_PRE, IND_MON, NOM_CTO, ..., SUBTIPODOC }] -> CLIENTE_CIA
//     subtiposDoc: [{ COMPANIA, TIPO, SUBTIPO, DESCRIPCION }]                         -> SUBTIPO_DOC
//   }
// }
//
// Notas:
//  - Las filas salen tal cual de erpadmin.CLIENTE_CIA (ver CAMPOS_CLIENTE_CIA); un cliente
//    con varias companias trae una fila por COD_CIA. La handheld une con los clientes por COD_CLT.
//  - CLIENTE_CIA.SUBTIPODOC guarda la DESCRIPCION del subtipo ("Cont Contribuyente"), no el
//    codigo. Se traduce al SUBTIPO de SUBTIPO_DOC (TIPO 'FAC') buscando por descripcion, para
//    que la handheld lo encuentre en subtiposDoc. Sin subtipo o sin coincidencia -> null.
//  - subtiposDoc es el catalogo completo de 'FAC' (no depende de los clientes de la ruta).
//    No se filtra por compania: SUBTIPO_DOC usa COMPANIA 'COAGRO' y CLIENTE_CIA 'CINCOH'.

const getSyncClientesCia = async (req, res) => {
  try {
    // 1) Clientes asignados a las rutas de la handheld
    const asignaciones = await rutaClienteModel.findAll({
      attributes: ["CLIENTE"],
      where: { RUTA: req.mobile.codigosRuta },
      raw: true,
    });
    const codigos = [...new Set(asignaciones.map((a) => String(a.CLIENTE).trim()))];

    // 2) Sus filas de erpadmin.CLIENTE_CIA, por lotes, con SUBTIPODOC traducido a codigo
    const clientesCia = await porLotes(codigos, (lote) =>
      sequelize.query(
        `SELECT ${CAMPOS_CLIENTE_CIA}, S.SUBTIPO AS SUBTIPODOC
           FROM COAGRO2.erpadmin.CLIENTE_CIA CC
           OUTER APPLY (SELECT TOP 1 SUBTIPO FROM COAGRO2.erpadmin.SUBTIPO_DOC
                         WHERE TIPO = 'FAC'
                           AND LTRIM(RTRIM(DESCRIPCION)) = LTRIM(RTRIM(CC.SUBTIPODOC))
                         ORDER BY SUBTIPO) S
          WHERE COD_CLT IN (:lote)
          ORDER BY COD_CLT, COD_CIA`,
        { replacements: { lote }, type: QueryTypes.SELECT }
      )
    );

    // 3) Catalogo completo de subtipos de factura
    const subtiposDoc = await sequelize.query(
      `SELECT COMPANIA, TIPO, SUBTIPO, DESCRIPCION
         FROM COAGRO2.erpadmin.SUBTIPO_DOC
        WHERE TIPO = 'FAC'
        ORDER BY SUBTIPO`,
      { type: QueryTypes.SELECT }
    );

    res.send({
      result: { clientesCia, subtiposDoc },
      success: true,
      errors: [],
    });
  } catch (error) {
    console.log(error);
    res.send({
      result: {},
      success: false,
      errors: ["Error al preparar la sincronizacion de clientes por compania"],
    });
  }
};

//
// GET /fr/sync/cotizaciones   (header Authorization: Bearer <token movil>)
// Cotizaciones (TIP_DOC = 'C') de las rutas de la handheld del token, para que el vendedor las
// pueda aprobar desde la app (se aprueban con aprobaciones[] en POST /fr/sync/enviar).
//
// Tablas:
//   - erpadmin.alFAC_ENC_PED -> encabezados con TIP_DOC = 'C' y COD_ZON en las rutas del token
//   - erpadmin.alFAC_DET_PED -> sus lineas (unidas por COD_CIA + NUM_PED, TIP_DOC = 'C')
//
// Respuesta:
// {
//   success: true,
//   errors: [],
//   result: {
//     cotizaciones: [{ encabezado: { COD_CIA, COD_ZON, NUM_PED, ..., TIP_DOC },   -> COLUMNAS_ENC de syncEnviar.js
//                      lineas: [{ NUM_LN, COD_ART, ... }] }]                     -> COLUMNAS_DET, por NUM_LN
//   }
// }
//
// Notas:
//  - Fechas (HOR_INI, HOR_FIN, FEC_PED, FEC_DES) como texto 'YYYY-MM-DD HH:MM:SS'.
//  - Textos sin los espacios al final de las columnas char.
//  - Lineas bonificadas: ART_BON 'B' y COD_ART_RFR = NUM_LN (texto) de la linea comprada que la gana
//    (null en las vendidas). Pedidos viejos pueden traer ART_BON '1' sin COD_ART_RFR.
const getSyncCotizaciones = async (req, res) => {
  try {
    const columnasEnc = [...COLUMNAS_ENC, "TIP_DOC"].map((c) =>
      FECHAS_ENC.includes(c) ? `CONVERT(varchar(19), E.${c}, 120) AS ${c}` : `E.${c}`
    );
    const limpiar = (fila) =>
      Object.fromEntries(Object.entries(fila).map(([k, v]) => [k, typeof v === "string" ? v.trim() : v]));

    const encabezados = await porLotes(req.mobile.codigosRuta, (rutas) =>
      sequelize.query(
        `SELECT ${columnasEnc.join(", ")}
           FROM COAGRO2.erpadmin.alFAC_ENC_PED E
          WHERE E.TIP_DOC = 'C' AND E.COD_ZON IN (:rutas)
          ORDER BY E.COD_ZON, E.NUM_PED`,
        { replacements: { rutas }, type: QueryTypes.SELECT }
      )
    );
    // Las lineas se filtran con el mismo criterio que los encabezados (join), asi no se manda
    // la lista de NUM_PED como parametros.
    const lineas = await porLotes(req.mobile.codigosRuta, (rutas) =>
      sequelize.query(
        `SELECT D.COD_CIA AS _CIA, D.NUM_PED AS _PED, ${COLUMNAS_DET.map((c) => `D.${c}`).join(", ")}
           FROM COAGRO2.erpadmin.alFAC_DET_PED D
           JOIN COAGRO2.erpadmin.alFAC_ENC_PED E ON E.COD_CIA = D.COD_CIA AND E.NUM_PED = D.NUM_PED
          WHERE E.TIP_DOC = 'C' AND D.TIP_DOC = 'C' AND E.COD_ZON IN (:rutas)
          ORDER BY D.COD_CIA, D.NUM_PED, D.NUM_LN`,
        { replacements: { rutas }, type: QueryTypes.SELECT }
      )
    );

    const porDocumento = new Map();
    for (const { _CIA, _PED, ...linea } of lineas) {
      const llave = `${String(_CIA).trim()}|${String(_PED).trim()}`;
      if (!porDocumento.has(llave)) porDocumento.set(llave, []);
      porDocumento.get(llave).push(limpiar(linea));
    }
    const cotizaciones = encabezados.map((e) => {
      const encabezado = limpiar(e);
      return { encabezado, lineas: porDocumento.get(`${encabezado.COD_CIA}|${encabezado.NUM_PED}`) || [] };
    });

    res.send({
      result: { cotizaciones },
      success: true,
      errors: [],
    });
  } catch (error) {
    console.log(error);
    res.send({
      result: {},
      success: false,
      errors: ["Error al preparar la sincronizacion de cotizaciones"],
    });
  }
};

//
// GET /fr/sync/notasCredito[?dias=30]   (header Authorization: Bearer <token movil>)
// Notas de credito de las RUTAS de la handheld (subidas con POST /fr/sync/enviar -> notasCredito),
// para que la app muestre su historial y su estado: todas las pendientes (DOC_PRO 'N' o NULL) y las
// demas con FEC_DEV en los ultimos `dias` dias (por defecto 30, maximo 180).
//
// Tablas:
//   - erpadmin.alFAC_ENC_DEV -> encabezados con COD_ZON en las rutas del token
//   - erpadmin.alFAC_DET_DEV -> sus lineas (unidas por COD_CIA + COD_ZON + NUM_DEV)
//   - erpadmin.cliente       -> NOM_CLT
//
// Respuesta:
// {
//   success: true,
//   errors: [],
//   result: {
//     dias: 30,
//     notasCredito: [{ encabezado: { COD_CIA, COD_ZON, NUM_DEV, NOM_CLT, DOC_PRO, ... },  -> COLUMNAS_ENC_DEV de syncEnviar.js
//                      lineas: [{ COD_ART, IND_DEV, CNT_MAX, ... }] }]                   -> COLUMNAS_DET_DEV
//   }
// }
//
// Notas:
//  - Fechas (HOR_INI, HOR_FIN, FEC_DEV) como texto 'YYYY-MM-DD HH:MM:SS'. Orden: FEC_DEV desc.
//  - Textos sin los espacios al final. La app une con lo suyo por COD_CIA + COD_ZON + NUM_DEV y
//    reemplaza las ya enviadas con lo recibido (las viejas ya procesadas dejan de venir).
const DIAS_NC_DEFECTO = 30;
const DIAS_NC_MAX = 180;
const FILTRO_NC = `E.COD_ZON IN (:rutas)
   AND (ISNULL(E.DOC_PRO, 'N') = 'N' OR E.FEC_DEV >= DATEADD(day, -1 * :dias, CAST(GETDATE() AS date)))`;

const getSyncNotasCredito = async (req, res) => {
  try {
    const valor = String(req.query.dias ?? "").trim();
    let dias = DIAS_NC_DEFECTO;
    if (valor) {
      if (!/^\d+$/.test(valor) || Number(valor) < 1 || Number(valor) > DIAS_NC_MAX) {
        return res.send({ result: {}, success: false, errors: [`dias debe ser un entero entre 1 y ${DIAS_NC_MAX}`] });
      }
      dias = Number(valor);
    }
    const columnasEnc = ["COD_CIA", "COD_ZON", "NUM_DEV", "DOC_PRO", ...COLUMNAS_ENC_DEV].map((c) =>
      FECHAS_ENC_DEV.includes(c) ? `CONVERT(varchar(19), E.${c}, 120) AS ${c}` : `E.${c}`
    );
    const limpiar = (fila) =>
      Object.fromEntries(Object.entries(fila).map(([k, v]) => [k, typeof v === "string" ? v.trim() : v]));
    const llave = (cia, zona, num) => `${String(cia).trim()}|${String(zona).trim()}|${String(num).trim()}`;

    const encabezados = await porLotes(req.mobile.codigosRuta, (rutas) =>
      sequelize.query(
        `SELECT ${columnasEnc.join(", ")}, LTRIM(RTRIM(C.NOM_CLT)) AS NOM_CLT
           FROM COAGRO2.erpadmin.alFAC_ENC_DEV E
           OUTER APPLY (SELECT TOP 1 NOM_CLT FROM COAGRO2.erpadmin.cliente WHERE COD_CLT = E.COD_CLT) C
          WHERE ${FILTRO_NC}
          ORDER BY E.FEC_DEV DESC, E.NUM_DEV DESC`,
        { replacements: { rutas, dias }, type: QueryTypes.SELECT }
      )
    );
    // Lineas con el mismo criterio que los encabezados (join): no se manda la lista de NUM_DEV.
    const lineas = await porLotes(req.mobile.codigosRuta, (rutas) =>
      sequelize.query(
        `SELECT D.COD_CIA AS _CIA, D.COD_ZON AS _ZON, D.NUM_DEV AS _NUM,
                ${COLUMNAS_DET_DEV.map((c) => `D.${c}`).join(", ")}
           FROM COAGRO2.erpadmin.alFAC_DET_DEV D
           JOIN COAGRO2.erpadmin.alFAC_ENC_DEV E
             ON E.COD_CIA = D.COD_CIA AND E.COD_ZON = D.COD_ZON AND E.NUM_DEV = D.NUM_DEV
          WHERE ${FILTRO_NC}
          ORDER BY D.COD_CIA, D.COD_ZON, D.NUM_DEV, D.COD_ART`,
        { replacements: { rutas, dias }, type: QueryTypes.SELECT }
      )
    );

    const porDocumento = new Map();
    for (const { _CIA, _ZON, _NUM, ...linea } of lineas) {
      const k = llave(_CIA, _ZON, _NUM);
      if (!porDocumento.has(k)) porDocumento.set(k, []);
      porDocumento.get(k).push(limpiar(linea));
    }
    const notasCredito = encabezados.map((e) => {
      const encabezado = limpiar(e);
      return {
        encabezado,
        lineas: porDocumento.get(llave(encabezado.COD_CIA, encabezado.COD_ZON, encabezado.NUM_DEV)) || [],
      };
    });

    res.send({ result: { dias, notasCredito }, success: true, errors: [] });
  } catch (error) {
    console.log(error);
    res.send({
      result: {},
      success: false,
      errors: ["Error al preparar la sincronizacion de notas de credito"],
    });
  }
};

//
// GET /fr/sync/inventarios[?dias=30]   (header Authorization: Bearer <token movil>)
// Inventarios del cliente de las RUTAS de la handheld (subidos con POST /fr/sync/enviar -> inventarios),
// para que la app muestre el historial: todos los pendientes (DOC_PRO 'N' o NULL) y los demas con
// FEC_INV en los ultimos `dias` dias (por defecto 30, maximo 180).
//
// Tablas:
//   - erpadmin.alFAC_ENC_INV -> encabezados con COD_ZON en las rutas del token
//   - erpadmin.alFAC_DET_INV -> sus lineas (unidas por COD_CIA + COD_ZON + NUM_INV)
//   - erpadmin.cliente       -> NOM_CLT
//
// Respuesta:
// {
//   success: true,
//   errors: [],
//   result: {
//     dias: 30,
//     inventarios: [{ encabezado: { COD_CIA, COD_ZON, NUM_INV, COD_CLT, NOM_CLT, HOR_INI, HOR_FIN, FEC_INV,
//                                   NUM_ITM, DOC_PRO },
//                     lineas: [{ COD_ART, CNT_MAX, CNT_MIN }] }]
//   }
// }
//
// Notas:
//  - Fechas como texto 'YYYY-MM-DD HH:MM:SS'. Orden: FEC_INV desc. Textos sin espacios al final.
//  - La app une con lo suyo por COD_CIA + COD_ZON + NUM_INV y reemplaza los ya enviados con lo recibido.
const FILTRO_INV = `E.COD_ZON IN (:rutas)
   AND (ISNULL(E.DOC_PRO, 'N') = 'N' OR E.FEC_INV >= DATEADD(day, -1 * :dias, CAST(GETDATE() AS date)))`;

const getSyncInventarios = async (req, res) => {
  try {
    const valor = String(req.query.dias ?? "").trim();
    let dias = DIAS_NC_DEFECTO;
    if (valor) {
      if (!/^\d+$/.test(valor) || Number(valor) < 1 || Number(valor) > DIAS_NC_MAX) {
        return res.send({ result: {}, success: false, errors: [`dias debe ser un entero entre 1 y ${DIAS_NC_MAX}`] });
      }
      dias = Number(valor);
    }
    const limpiar = (fila) =>
      Object.fromEntries(Object.entries(fila).map(([k, v]) => [k, typeof v === "string" ? v.trim() : v]));
    const llave = (cia, zona, num) => `${String(cia).trim()}|${String(zona).trim()}|${String(num).trim()}`;

    const encabezados = await porLotes(req.mobile.codigosRuta, (rutas) =>
      sequelize.query(
        `SELECT E.COD_CIA, E.COD_ZON, E.NUM_INV, E.COD_CLT, LTRIM(RTRIM(C.NOM_CLT)) AS NOM_CLT,
                ${FECHAS_ENC_INV.map((c) => `CONVERT(varchar(19), E.${c}, 120) AS ${c}`).join(", ")},
                E.NUM_ITM, E.DOC_PRO
           FROM COAGRO2.erpadmin.alFAC_ENC_INV E
           OUTER APPLY (SELECT TOP 1 NOM_CLT FROM COAGRO2.erpadmin.cliente WHERE COD_CLT = E.COD_CLT) C
          WHERE ${FILTRO_INV}
          ORDER BY E.FEC_INV DESC, E.NUM_INV DESC`,
        { replacements: { rutas, dias }, type: QueryTypes.SELECT }
      )
    );
    const lineas = await porLotes(req.mobile.codigosRuta, (rutas) =>
      sequelize.query(
        `SELECT D.COD_CIA AS _CIA, D.COD_ZON AS _ZON, D.NUM_INV AS _NUM,
                D.COD_ART, CAST(D.CNT_MAX AS float) AS CNT_MAX, CAST(D.CNT_MIN AS float) AS CNT_MIN
           FROM COAGRO2.erpadmin.alFAC_DET_INV D
           JOIN COAGRO2.erpadmin.alFAC_ENC_INV E
             ON E.COD_CIA = D.COD_CIA AND E.COD_ZON = D.COD_ZON AND E.NUM_INV = D.NUM_INV
          WHERE ${FILTRO_INV}
          ORDER BY D.COD_CIA, D.COD_ZON, D.NUM_INV, D.COD_ART`,
        { replacements: { rutas, dias }, type: QueryTypes.SELECT }
      )
    );

    const porDocumento = new Map();
    for (const { _CIA, _ZON, _NUM, ...linea } of lineas) {
      const k = llave(_CIA, _ZON, _NUM);
      if (!porDocumento.has(k)) porDocumento.set(k, []);
      porDocumento.get(k).push(limpiar(linea));
    }
    const inventarios = encabezados.map((e) => {
      const encabezado = limpiar(e);
      return {
        encabezado,
        lineas: porDocumento.get(llave(encabezado.COD_CIA, encabezado.COD_ZON, encabezado.NUM_INV)) || [],
      };
    });

    res.send({ result: { dias, inventarios }, success: true, errors: [] });
  } catch (error) {
    console.log(error);
    res.send({
      result: {},
      success: false,
      errors: ["Error al preparar la sincronizacion de inventarios"],
    });
  }
};

// Busca al cliente en las rutas de la handheld. Devuelve el codigo, o null si ya respondio el error.
const clienteDeMisRutas = async (req, res) => {
  const cliente = String(req.query.cliente || "").trim();
  if (!cliente) {
    res.send({ result: {}, success: false, errors: ["El parametro cliente es obligatorio"] });
    return null;
  }
  const asignado = await rutaClienteModel.findOne({
    where: { RUTA: req.mobile.codigosRuta, CLIENTE: cliente },
    raw: true,
  });
  if (!asignado) {
    res.send({
      result: {},
      success: false,
      errors: [`El cliente ${cliente} no esta asignado a las rutas de esta handheld`],
    });
    return null;
  }
  return cliente;
};

const limpiarFila = (fila) =>
  Object.fromEntries(Object.entries(fila).map(([k, v]) => [k, typeof v === "string" ? v.trim() : v]));
const llaveDoc = (cia, num) => `${String(cia).trim()}|${String(num).trim()}`;

// Agrupa filas { _CIA, _DOC, ...resto } por documento.
const agruparPorDocumento = (filas) => {
  const porDoc = new Map();
  for (const { _CIA, _DOC, ...fila } of filas) {
    const k = llaveDoc(_CIA, _DOC);
    if (!porDoc.has(k)) porDoc.set(k, []);
    porDoc.get(k).push(limpiarFila(fila));
  }
  return porDoc;
};

const SIN_MONTOS = { totalMercaderia: 0, descuentoVolumen: 0, subtotal: 0, iva: 0, granTotal: 0 };

// Montos sobre una expresion de monto por linea (`monto`), limitados a las lineas que cumplan `donde`.
// IVA truncado a 2 decimales (ROUND(..., 2, 1) trunca, no redondea) y granTotal = subtotal + ese IVA,
// igual que el ERP; con * 1.13 directo salia a veces un centavo de mas.
const sqlMontos = (monto) => {
  const subtotal = `ISNULL(SUM(CASE WHEN D.EST_BON = 'V' THEN ${monto} END), 0)`;
  const iva = `ROUND(${subtotal} * 0.13, 2, 1)`;
  return `
  ISNULL(SUM(${monto}), 0) AS totalMercaderia,
  ISNULL(SUM(CASE WHEN D.EST_BON = 'B' THEN ${monto} END), 0) AS descuentoVolumen,
  ${subtotal} AS subtotal,
  ${iva} AS iva,
  ${subtotal} + ${iva} AS granTotal`;
};

//
// GET /fr/sync/historialPedidos?cliente=04372   (header Authorization: Bearer <token movil>)
// Historial de PEDIDOS de UN cliente (el seleccionado en la app), solo en las rutas de la handheld.
// Para bajar el de todos los clientes de mis rutas en la sincronizacion: GET /fr/sync/historialPedidosRuta.
//
// Tablas:
//   - erpadmin.RUTA_CLIENTE       -> el cliente debe estar en alguna ruta de la handheld
//   - erpadmin.alFAC_ENC_HIST_PED -> encabezados con COD_CLT = cliente y COD_ZON en las rutas del token
//   - erpadmin.alFAC_DET_HIST_PED -> sus lineas (unidas por COD_CIA + NUM_PED)
//   - erpadmin.alFAC_ENC_HIST_FAC -> los NUM_FAC que salieron de cada pedido (referencia)
//   - erpadmin.alFAC_DET_HIST_FAC -> monto real de las lineas ya facturadas (ver Notas)
// Es independiente de GET /fr/sync/historialFacturas: la app no necesita llamarlo para mostrar
// pedidos. `facturas` es solo un atajo opcional para abrir la factura en ese otro endpoint.
//
// Respuesta:
// {
//   success: true,
//   errors: [],
//   result: {
//     cliente: "04372",
//     historial: [{
//       encabezado: { COD_CIA, NUM_PED, MON_PED, EST_PED, COD_CLT, COD_ZON, FEC_PED, DESC1, DESC2,
//                     MONT_DESC1, MONT_DESC2, ACTIVIDAD_COMERCIAL },
//       facturas: ["DTE-03-..."],                        -> NUM_FAC con ese NUM_PED (incluye anuladas)
//       lineas: [{ COD_ART, NUM_LN, EST_BON, EST_LN, facturada, cantidad, precio, MONT_DESC, PRC_DESC,
//                  totalLinea, origenMonto }],           -> por NUM_LN
//       montos: { totalMercaderia, descuentoVolumen, subtotal, iva, granTotal } | null
//     }]
//   }
// }
//
// Notas:
//  - Lineas pendientes (EST_LN 'N'), origenMonto "pedido":
//      cantidad = CANT_PED, precio = MONT_LN / cantidad, totalLinea = MONT_LN - MONT_DESC,
//      MONT_DESC y PRC_DESC del pedido.
//  - Lineas facturadas (EST_LN 'F'): el ERP deja MONT_LN en 0 en el pedido (y en bonificaciones
//    tambien CANT_FAC en 0), asi que el monto sale de las lineas de factura del pedido, origenMonto
//    "factura":
//      cantidad   = suma de CANT_FAC de esas lineas de factura
//      precio     = PRE_UNI (si hubo varios precios, el promedio ponderado por cantidad)
//      totalLinea = suma de MONT_LN (ya trae el descuento restado, igual que en historialFacturas)
//      MONT_DESC  = suma de MONT_DESC; PRC_DESC = MONT_DESC / (PRE_UNI * CANT_FAC) * 100, a 2 decimales
//    Emparejamiento: facturas NO anuladas del pedido (cliente + mis rutas) + COD_ART + EST_BON, sumando
//    entregas parciales. La linea de factura no guarda el numero de linea del pedido (su NUM_LN no
//    sigue una regla fija), asi que si el mismo COD_ART + EST_BON se repite entre las lineas
//    facturadas del pedido no se puede saber cual es cual: esas lineas, y las que no aparecen en
//    ninguna factura, quedan con precio y totalLinea null, origenMonto null y los datos del pedido
//    (cantidad = CANT_FAC del pedido).
//  - montos: solo sobre las lineas pendientes (EST_LN = 'N'), con (MONT_LN - MONT_DESC):
//      totalMercaderia = todas, descuentoVolumen = EST_BON 'B', subtotal = EST_BON 'V',
//      iva = subtotal * 0.13 truncado a 2 decimales, granTotal = subtotal + iva.
//    null si el pedido no tiene lineas pendientes (todo facturado).
//  - Un mismo pedido repetido en dos rutas sale una sola vez (con la menor de mis rutas).
//  - Orden: fecha descendente. FEC_PED como texto 'YYYY-MM-DD HH:MM:SS'. Textos sin espacios al final.

// Arma el historial de pedidos que cumplen `filtro` (condicion SQL sobre alFAC_ENC_HIST_PED con alias E;
// siempre incluye E.COD_ZON IN (:rutas)). Pocas consultas en bloque, unidas en memoria.
const historialPedidos = async ({ filtro, replacements, orden }) => {
  // EXISTS (no JOIN) para no duplicar lineas si el pedido esta en dos rutas.
  const deMisPedidos = `EXISTS (SELECT 1 FROM COAGRO2.erpadmin.alFAC_ENC_HIST_PED E
                                 WHERE E.COD_CIA = D.COD_CIA AND E.NUM_PED = D.NUM_PED AND ${filtro})`;
  // Facturas de mis rutas que salieron de esos pedidos (mismo cliente que el pedido).
  const facturasDeMisPedidos = `F.COD_ZON IN (:rutas) AND F.NUM_PED IS NOT NULL
      AND EXISTS (SELECT 1 FROM COAGRO2.erpadmin.alFAC_ENC_HIST_PED E
                   WHERE E.COD_CIA = F.COD_CIA AND E.NUM_PED = F.NUM_PED AND E.COD_CLT = F.COD_CLT AND ${filtro})`;
  const cantidad = "CASE WHEN D.EST_LN = 'F' THEN D.CANT_FAC ELSE D.CANT_PED END";

  const [encabezados, lineas, montos, facturas, facturado] = await Promise.all([
    sequelize.query(
      `SELECT COD_CIA, NUM_PED, MON_PED, EST_PED, COD_CLT, COD_ZON, FEC_PED, DESC1, DESC2,
              MONT_DESC1, MONT_DESC2, ACTIVIDAD_COMERCIAL
         FROM (SELECT E.COD_CIA, E.NUM_PED, E.MON_PED, E.EST_PED, E.COD_CLT, E.COD_ZON,
                      CONVERT(varchar(19), E.FEC_PED, 120) AS FEC_PED, E.FEC_PED AS _FECHA,
                      E.DESC1, E.DESC2, E.MONT_DESC1, E.MONT_DESC2, E.ACTIVIDAD_COMERCIAL,
                      ROW_NUMBER() OVER (PARTITION BY E.COD_CIA, E.NUM_PED ORDER BY E.COD_ZON) AS _N
                 FROM COAGRO2.erpadmin.alFAC_ENC_HIST_PED E
                WHERE ${filtro}) P
        WHERE _N = 1
        ORDER BY ${orden}, NUM_PED`,
      { replacements, type: QueryTypes.SELECT }
    ),
    sequelize.query(
      `SELECT D.COD_CIA AS _CIA, D.NUM_PED AS _DOC,
              D.COD_ART, D.NUM_LN, D.EST_BON, D.EST_LN,
              CAST(CASE WHEN D.EST_LN = 'F' THEN 1 ELSE 0 END AS bit) AS facturada,
              ${cantidad} AS cantidad,
              CASE WHEN D.EST_LN = 'F' THEN NULL ELSE D.MONT_LN / NULLIF(${cantidad}, 0) END AS precio,
              D.MONT_DESC, D.PRC_DESC,
              CASE WHEN D.EST_LN = 'F' THEN NULL ELSE D.MONT_LN - D.MONT_DESC END AS totalLinea
         FROM COAGRO2.erpadmin.alFAC_DET_HIST_PED D
        WHERE ${deMisPedidos}
        ORDER BY D.COD_CIA, D.NUM_PED, D.NUM_LN`,
      { replacements, type: QueryTypes.SELECT }
    ),
    sequelize.query(
      `SELECT D.COD_CIA AS _CIA, D.NUM_PED AS _DOC, ${sqlMontos("(D.MONT_LN - D.MONT_DESC)")}
         FROM COAGRO2.erpadmin.alFAC_DET_HIST_PED D
        WHERE D.EST_LN <> 'F' AND ${deMisPedidos}
        GROUP BY D.COD_CIA, D.NUM_PED`,
      { replacements, type: QueryTypes.SELECT }
    ),
    // Mismo criterio de rutas que historialFacturas, para que todo NUM_FAC de aqui exista alla.
    sequelize.query(
      `SELECT DISTINCT F.COD_CIA AS _CIA, F.NUM_PED AS _DOC, F.NUM_FAC
         FROM COAGRO2.erpadmin.alFAC_ENC_HIST_FAC F
        WHERE ${facturasDeMisPedidos}
        ORDER BY F.NUM_FAC`,
      { replacements, type: QueryTypes.SELECT }
    ),
    // Lo facturado por pedido + articulo + EST_BON (facturas no anuladas, sumando entregas parciales).
    // DISTINCT en el encabezado: una factura puede estar repetida en dos rutas.
    sequelize.query(
      `SELECT F.COD_CIA AS _CIA, F.NUM_PED AS _DOC, L.COD_ART, L.EST_BON,
              SUM(L.CANT_FAC) AS cantidad,
              CASE WHEN COUNT(DISTINCT L.PRE_UNI) = 1 THEN MIN(L.PRE_UNI)
                   ELSE SUM(L.PRE_UNI * L.CANT_FAC) / NULLIF(SUM(L.CANT_FAC), 0) END AS precio,
              SUM(L.MONT_DESC) AS MONT_DESC,
              ISNULL(ROUND(SUM(L.MONT_DESC) * 100 / NULLIF(SUM(L.PRE_UNI * L.CANT_FAC), 0), 2), 0) AS PRC_DESC,
              SUM(L.MONT_LN) AS totalLinea
         FROM COAGRO2.erpadmin.alFAC_DET_HIST_FAC L
         JOIN (SELECT DISTINCT F.COD_CIA, F.NUM_FAC, F.NUM_PED
                 FROM COAGRO2.erpadmin.alFAC_ENC_HIST_FAC F
                WHERE ${facturasDeMisPedidos} AND ISNULL(F.ANULAR, 'N') <> 'S') F
           ON F.COD_CIA = L.COD_CIA AND F.NUM_FAC = L.NUM_FAC
        GROUP BY F.COD_CIA, F.NUM_PED, L.COD_ART, L.EST_BON`,
      { replacements, type: QueryTypes.SELECT }
    ),
  ]);

  const lineasPorPedido = agruparPorDocumento(lineas);
  const facturasPorPedido = agruparPorDocumento(facturas);
  const montosPorPedido = new Map(montos.map(({ _CIA, _DOC, ...m }) => [llaveDoc(_CIA, _DOC), m]));
  const llaveArt = (cia, ped, art, bon) => `${llaveDoc(cia, ped)}|${String(art).trim()}|${String(bon).trim()}`;
  const facturadoPorArticulo = new Map(
    facturado.map(({ _CIA, _DOC, COD_ART, EST_BON, ...f }) => [llaveArt(_CIA, _DOC, COD_ART, EST_BON), f])
  );

  // Lineas facturadas toman el monto de la factura cuando su COD_ART + EST_BON es unico entre las
  // lineas facturadas del pedido; si se repite no se sabe a cual corresponde cada linea de factura.
  const completarLineas = (cia, ped, lineasPedido) => {
    const repeticiones = new Map();
    for (const l of lineasPedido) {
      if (!l.facturada) continue;
      const k = llaveArt(cia, ped, l.COD_ART, l.EST_BON);
      repeticiones.set(k, (repeticiones.get(k) || 0) + 1);
    }
    return lineasPedido.map((l) => {
      if (!l.facturada) return { ...l, origenMonto: "pedido" };
      const k = llaveArt(cia, ped, l.COD_ART, l.EST_BON);
      const f = repeticiones.get(k) === 1 ? facturadoPorArticulo.get(k) : null;
      return f ? { ...l, ...f, origenMonto: "factura" } : { ...l, origenMonto: null };
    });
  };

  return encabezados.map((e) => {
    const encabezado = limpiarFila(e);
    const k = llaveDoc(encabezado.COD_CIA, encabezado.NUM_PED);
    return {
      encabezado,
      facturas: (facturasPorPedido.get(k) || []).map((f) => f.NUM_FAC),
      lineas: completarLineas(encabezado.COD_CIA, encabezado.NUM_PED, lineasPorPedido.get(k) || []),
      montos: montosPorPedido.get(k) || null,
    };
  });
};

const getSyncHistorialPedidos = async (req, res) => {
  try {
    const cliente = await clienteDeMisRutas(req, res);
    if (!cliente) return;

    const historial = await historialPedidos({
      filtro: "E.COD_ZON IN (:rutas) AND E.COD_CLT = :cliente",
      replacements: { rutas: req.mobile.codigosRuta, cliente },
      orden: "_FECHA DESC",
    });

    res.send({
      result: { cliente, historial },
      success: true,
      errors: [],
    });
  } catch (error) {
    console.log(error);
    res.send({
      result: {},
      success: false,
      errors: ["Error al preparar la sincronizacion del historial de pedidos"],
    });
  }
};

//
// GET /fr/sync/historialFacturas?cliente=04372   (header Authorization: Bearer <token movil>)
// Historial de FACTURAS de UN cliente (el seleccionado en la app), solo en las rutas de la handheld,
// con sus lineas y montos. Cada factura trae el NUM_PED que la origino.
// Para bajar el de todos los clientes de mis rutas en la sincronizacion: GET /fr/sync/historialFacturasRuta.
//
// Tablas:
//   - erpadmin.RUTA_CLIENTE       -> el cliente debe estar en alguna ruta de la handheld
//   - erpadmin.alFAC_ENC_HIST_FAC -> encabezados con COD_CLT = cliente y COD_ZON en las rutas del token
//   - erpadmin.alFAC_DET_HIST_FAC -> sus lineas (unidas por COD_CIA + NUM_FAC)
//
// Respuesta:
// {
//   success: true,
//   errors: [],
//   result: {
//     cliente: "04372",
//     historial: [{
//       encabezado: { COD_CIA, NUM_FAC, NUM_PED, MON_FAC, COD_CLT, COD_ZON, FEC_FAC, ANULAR, NCF, COD_CND,
//                     DESC1, DESC2, MONT_DESC1, MONT_DESC2, ACTIVIDAD_COMERCIAL, ESTADO_COMPROBANTE,
//                     AGENTE, NOMBRE_AGENTE },
//       anulada: false,
//       lineas: [{ COD_ART, NUM_LN, CANT_FAC, CANT_DEV, PRE_UNI, MONT_LN, MONT_DESC, PRC_DESC, total,
//                  EST_BON, LOTE }],                     -> por NUM_LN
//       montos: { totalMercaderia, descuentoVolumen, subtotal, iva, granTotal }
//     }]
//   }
// }
//
// Notas:
//  - En alFAC_DET_HIST_FAC, MONT_LN YA trae el descuento restado (PRE_UNI * CANT_FAC - MONT_DESC),
//    asi que total = MONT_LN (restarle MONT_DESC contaria el descuento dos veces).
//    PRC_DESC = MONT_DESC / (PRE_UNI * CANT_FAC) * 100, redondeado a 2 (la tabla no lo trae; 0 si no aplica).
//  - Montos, todos sobre MONT_LN: totalMercaderia = todas las lineas, descuentoVolumen = EST_BON 'B',
//    subtotal = EST_BON 'V', iva = subtotal * 0.13 truncado a 2 decimales (como el ERP),
//    granTotal = subtotal + iva (cuadra con MON_FAC). Una factura sin lineas de ese tipo lleva 0.
//  - Anuladas (ANULAR = 'S') SI vienen, con anulada: true, para que la app las marque.
//  - AGENTE / NOMBRE_AGENTE: vendedor de la factura, codigo del ERP (VBV, VCZ...).
//      AGENTE        = ESTADO_COMPROBANTE (la carga guarda ahi el vendedor de la factura del ERP); si viene
//                      vacio, el agente del ERP asignado HOY a la ruta (RUTA_ASIGNADA_RT -> AGENTE_ASOC_RT.AGENTE;
//                      sin fechas, no refleja cambios de vendedor en el tiempo).
//      NOMBRE_AGENTE = erpadmin.V_AGENTE.NOMBRE (si no esta, AGENTE_RT.NOMBRE).
//    A diferencia de /fr/sync/cobros, el respaldo usa el codigo del ERP y no el de ruteo, para que un
//    mismo vendedor no salga con dos codigos (ej. VBV y AG01). null si no hay ninguno.
//    ESTADO_COMPROBANTE sigue saliendo tal cual (hoy trae el mismo codigo que AGENTE).
//  - Una misma factura puede estar dos veces en alFAC_ENC_HIST_FAC con distinto COD_ZON: sale una sola
//    vez (con la menor de mis rutas) y sus lineas no se duplican.
//  - Orden: fecha descendente. FEC_FAC como texto 'YYYY-MM-DD HH:MM:SS'. Textos sin espacios al final.

// Arma el historial de facturas que cumplen `filtro` (condicion SQL sobre alFAC_ENC_HIST_FAC con alias E;
// siempre incluye E.COD_ZON IN (:rutas)). Pocas consultas en bloque, unidas en memoria.
const historialFacturas = async ({ filtro, replacements, orden }) => {
  // EXISTS (no JOIN) para no duplicar lineas de facturas repetidas en dos rutas.
  const deMisFacturas = `EXISTS (SELECT 1 FROM COAGRO2.erpadmin.alFAC_ENC_HIST_FAC E
                                  WHERE E.COD_CIA = D.COD_CIA AND E.NUM_FAC = D.NUM_FAC AND ${filtro})`;

  const [encabezados, lineas, montos] = await Promise.all([
    sequelize.query(
      `SELECT COD_CIA, NUM_FAC, NUM_PED, MON_FAC, COD_CLT, COD_ZON, FEC_FAC, ANULAR, NCF, COD_CND,
              DESC1, DESC2, MONT_DESC1, MONT_DESC2, ACTIVIDAD_COMERCIAL, ESTADO_COMPROBANTE,
              AGENTE, NOMBRE_AGENTE
         FROM (SELECT E.COD_CIA, E.NUM_FAC, E.NUM_PED, E.MON_FAC, E.COD_CLT, E.COD_ZON,
                      CONVERT(varchar(19), E.FEC_FAC, 120) AS FEC_FAC, E.FEC_FAC AS _FECHA,
                      E.ANULAR, E.NCF, E.COD_CND, E.DESC1, E.DESC2, E.MONT_DESC1, E.MONT_DESC2,
                      E.ACTIVIDAD_COMERCIAL, E.ESTADO_COMPROBANTE,
                      AG.AGENTE, COALESCE(VN.NOMBRE, RN.NOMBRE) AS NOMBRE_AGENTE,
                      ROW_NUMBER() OVER (PARTITION BY E.COD_CIA, E.NUM_FAC ORDER BY E.COD_ZON) AS _N
                 FROM COAGRO2.erpadmin.alFAC_ENC_HIST_FAC E
                 -- Respaldo: agente del ERP de la ruta de la factura (TOP 1 por si hay mas de una asignacion).
                 OUTER APPLY (SELECT TOP 1 AA.AGENTE AS AGENTE_ERP
                                FROM COAGRO2.erpadmin.RUTA_ASIGNADA_RT A
                                JOIN COAGRO2.erpadmin.AGENTE_ASOC_RT AA ON AA.CODIGO = A.AGENTE
                               WHERE A.RUTA = E.COD_ZON AND A.ACTIVA = 'S'
                               ORDER BY A.AGENTE) RA
                 -- ESTADO_COMPROBANTE guarda el vendedor del ERP de la factura (lo llena la carga).
                 CROSS APPLY (SELECT COALESCE(NULLIF(LTRIM(RTRIM(E.ESTADO_COMPROBANTE)), ''), RA.AGENTE_ERP) AS AGENTE) AG
                 -- V_AGENTE repite cada agente; TOP 1, primero el de la compania de la factura.
                 OUTER APPLY (SELECT TOP 1 V.NOMBRE FROM COAGRO2.erpadmin.V_AGENTE V
                               WHERE V.AGENTE = AG.AGENTE
                               ORDER BY CASE WHEN V.COMPANIA = E.COD_CIA THEN 0 ELSE 1 END) VN
                 OUTER APPLY (SELECT TOP 1 NOMBRE FROM COAGRO2.erpadmin.AGENTE_RT WHERE AGENTE = AG.AGENTE) RN
                WHERE ${filtro}) F
        WHERE _N = 1
        ORDER BY ${orden}, NUM_FAC`,
      { replacements, type: QueryTypes.SELECT }
    ),
    sequelize.query(
      `SELECT D.COD_CIA AS _CIA, D.NUM_FAC AS _DOC,
              D.COD_ART, D.NUM_LN, D.CANT_FAC, D.CANT_DEV, D.PRE_UNI, D.MONT_LN, D.MONT_DESC,
              ISNULL(ROUND(D.MONT_DESC * 100 / NULLIF(D.PRE_UNI * D.CANT_FAC, 0), 2), 0) AS PRC_DESC,
              D.MONT_LN AS total,
              D.EST_BON, D.LOTE
         FROM COAGRO2.erpadmin.alFAC_DET_HIST_FAC D
        WHERE ${deMisFacturas}
        ORDER BY D.COD_CIA, D.NUM_FAC, D.NUM_LN`,
      { replacements, type: QueryTypes.SELECT }
    ),
    sequelize.query(
      `SELECT D.COD_CIA AS _CIA, D.NUM_FAC AS _DOC, ${sqlMontos("D.MONT_LN")}
         FROM COAGRO2.erpadmin.alFAC_DET_HIST_FAC D
        WHERE ${deMisFacturas}
        GROUP BY D.COD_CIA, D.NUM_FAC`,
      { replacements, type: QueryTypes.SELECT }
    ),
  ]);

  const lineasPorFactura = agruparPorDocumento(lineas);
  const montosPorFactura = new Map(montos.map(({ _CIA, _DOC, ...m }) => [llaveDoc(_CIA, _DOC), m]));

  return encabezados.map((e) => {
    const encabezado = limpiarFila(e);
    const k = llaveDoc(encabezado.COD_CIA, encabezado.NUM_FAC);
    return {
      encabezado,
      anulada: encabezado.ANULAR === "S",
      lineas: lineasPorFactura.get(k) || [],
      montos: montosPorFactura.get(k) || SIN_MONTOS,
    };
  });
};

const getSyncHistorialFacturas = async (req, res) => {
  try {
    const cliente = await clienteDeMisRutas(req, res);
    if (!cliente) return;

    const historial = await historialFacturas({
      filtro: "E.COD_ZON IN (:rutas) AND E.COD_CLT = :cliente",
      replacements: { rutas: req.mobile.codigosRuta, cliente },
      orden: "_FECHA DESC",
    });

    res.send({
      result: { cliente, historial },
      success: true,
      errors: [],
    });
  } catch (error) {
    console.log(error);
    res.send({
      result: {},
      success: false,
      errors: ["Error al preparar la sincronizacion del historial de facturas"],
    });
  }
};

//
// GET /fr/sync/historialPedidosRuta?meses=3    (header Authorization: Bearer <token movil>)
// GET /fr/sync/historialFacturasRuta?meses=3   (header Authorization: Bearer <token movil>)
// Historial de pedidos / facturas de TODOS los clientes de mis rutas, para bajarlo en la
// sincronizacion general ("Cargar datos") y consultarlo sin conexion. Los endpoints por cliente
// (historialPedidos / historialFacturas ?cliente=) siguen igual para refrescar un cliente en linea.
//
// Filtro: COD_ZON en las rutas de la handheld del token, COD_CLT asignado a alguna de esas rutas en
// RUTA_CLIENTE (lo mismo que exige el endpoint por cliente) y fecha (FEC_PED / FEC_FAC) >= hoy - meses.
// `meses`: opcional, entero de 1 a 12 (por defecto 3; mayor a 12 se usa 12; invalido se usa 3).
//
// Respuesta: los MISMOS objetos del endpoint por cliente (mismos campos y reglas), con `meses` en vez
// de `cliente`:
// { success: true, errors: [], result: { meses: 3, historial: [ ... ] } }
//
// Notas:
//  - Orden: COD_CLT y, dentro de cada cliente, fecha descendente (mas reciente primero).
//  - En pedidos, `facturas` y el monto de las lineas facturadas salen de facturas de cualquier fecha
//    (una factura puede ser posterior a la ventana de su pedido); el limite de meses aplica al pedido.
//  - Una ruta sin documentos responde historial: [] (no es error).
const MESES_DEFECTO = 3;
const MESES_MAX = 12;
const mesesHistorial = (valor) => {
  const meses = parseInt(valor, 10);
  if (!Number.isInteger(meses) || meses < 1) return MESES_DEFECTO;
  return Math.min(meses, MESES_MAX);
};
// Clientes asignados a mis rutas: mismo criterio que clienteDeMisRutas.
const DE_MIS_CLIENTES = `E.COD_ZON IN (:rutas)
  AND E.COD_CLT IN (SELECT CLIENTE FROM COAGRO2.erpadmin.RUTA_CLIENTE WHERE RUTA IN (:rutas))`;
// "-1 * :meses" y no "-:meses": Sequelize no reemplaza un :parametro pegado al signo menos.
const DESDE_MESES = "DATEADD(month, -1 * :meses, CAST(GETDATE() AS date))";

const getSyncHistorialPedidosRuta = async (req, res) => {
  try {
    const meses = mesesHistorial(req.query.meses);
    const historial = await historialPedidos({
      filtro: `${DE_MIS_CLIENTES} AND E.FEC_PED >= ${DESDE_MESES}`,
      replacements: { rutas: req.mobile.codigosRuta, meses },
      orden: "COD_CLT, _FECHA DESC",
    });

    res.send({
      result: { meses, historial },
      success: true,
      errors: [],
    });
  } catch (error) {
    console.log(error);
    res.send({
      result: {},
      success: false,
      errors: ["Error al preparar la sincronizacion del historial de pedidos"],
    });
  }
};

const getSyncHistorialFacturasRuta = async (req, res) => {
  try {
    const meses = mesesHistorial(req.query.meses);
    const historial = await historialFacturas({
      filtro: `${DE_MIS_CLIENTES} AND E.FEC_FAC >= ${DESDE_MESES}`,
      replacements: { rutas: req.mobile.codigosRuta, meses },
      orden: "COD_CLT, _FECHA DESC",
    });

    res.send({
      result: { meses, historial },
      success: true,
      errors: [],
    });
  } catch (error) {
    console.log(error);
    res.send({
      result: {},
      success: false,
      errors: ["Error al preparar la sincronizacion del historial de facturas"],
    });
  }
};

//
// GET /fr/sync/cuentasBanco   (header Authorization: Bearer <token movil>)
// Cuentas bancarias donde el vendedor puede depositar lo cobrado. La app las usa para
// armar el encabezado de POST /fr/sync/enviar -> depositos (COD_CIA, COD_BCO, CTA_BCO).
// No dependen de la ruta: se mandan todas.
//
// Tabla: erpadmin.alCXC_CTA_BCO (PK COD_CIA + COD_BCO + CTA_BCO)
//
// Respuesta: { result: { cuentas: [{ COD_CIA, COD_BCO, CTA_BCO, NOM_CTA, MONEDA }] } }
//
// Cuentas de banco de la empresa (alCXC_CTA_BCO). La de CTA_BCO = 'EFECTIVO' (docs/fr-cuenta-efectivo.sql)
// es la del efectivo de cada compania: la app manda ahi el efectivo de los recibos sin pedir cuenta.
const getSyncCuentasBanco = async (req, res) => {
  try {
    const cuentas = await sequelize.query(
      `SELECT LTRIM(RTRIM(COD_CIA)) AS COD_CIA, LTRIM(RTRIM(COD_BCO)) AS COD_BCO,
              LTRIM(RTRIM(CTA_BCO)) AS CTA_BCO, LTRIM(RTRIM(NOM_CTA)) AS NOM_CTA,
              LTRIM(RTRIM(MONEDA)) AS MONEDA
         FROM COAGRO2.erpadmin.alCXC_CTA_BCO
        ORDER BY COD_CIA, COD_BCO, CTA_BCO`,
      { type: QueryTypes.SELECT }
    );

    res.send({
      result: { cuentas },
      success: true,
      errors: [],
    });
  } catch (error) {
    console.log(error);
    res.send({
      result: {},
      success: false,
      errors: ["Error al preparar la sincronizacion de cuentas bancarias"],
    });
  }
};

//
// GET /fr/sync/recibosPendientes   (header Authorization: Bearer <token movil>)
// Recibos (cobros) que la handheld envio con POST /fr/sync/enviar -> depositos y que control aun
// no aplica en el ERP. La app los usa para mostrarlos, reimprimirlos y descontarlos del saldo del
// documento mientras siguen pendientes.
//
// Tablas:
//   - erpadmin.alCXC_ENC_DEP      -> encabezado del recibo (NUM_DEP = numero de recibo)
//   - erpadmin.alCXC_DET_DEP      -> lineas, una por documento (se une por NUM_DEP + CTA_BCO, como el envio)
//   - erpadmin.alCXC_CTA_BCO      -> NOM_CTA (COD_CIA + COD_BCO + CTA_BCO)
//   - erpadmin.alCXC_PEN_COB      -> COD_CLT, COD_ZON, COD_TIP_DC, CLASE_DOCUMENTO del documento (NUM_DOC)
//   - erpadmin.alFAC_ENC_HIST_FAC -> respaldo de COD_CLT y COD_ZON si el documento ya no esta en PEN_COB
//   - erpadmin.cliente            -> NOM_CLT
//
// Filtro: ISNULL(DOC_PRO, 'N') = 'N' (pendiente; los 'S' ya los aplico control y no se envian) y
// HandHeld = la handheld del token. No se filtra por ruta: el recibo es de la handheld. Tampoco va una
// parte (CTA_BCO + NUM_DEP) que Softland ya aplico por completo aunque siga en 'N' (CINCOH.AUXILIAR_CC,
// ver pendienteSegunSoftland): la app la da por aplicada como si control la hubiera marcado 'S'.
//
// Cliente y ruta: ENC/DET no los guardan; salen de NUM_DOC. Primero alCXC_PEN_COB y, si el documento
// ya se cancelo, alFAC_ENC_HIST_FAC (la misma tabla de /historialFacturasRuta), que no tiene
// COD_TIP_DC ni CLASE_DOCUMENTO (van null). OUTER APPLY TOP 1 (primero la misma compania y una ruta
// de la handheld) para no duplicar lineas. Si no se encuentra, esos campos van null y la linea se envia.
//
// Respuesta:
// { result: { recibos: [{ NUM_DEP, COD_CIA, COD_BCO, CTA_BCO, NOM_CTA, MON_DEP, FEC_DEP, IND_MON,
//                         NOTAS, DOC_PRO, CONSEC_DEP, COMPROBANTE,
//                         lineas: [{ NUM_DOC, COD_TIP_DC, CLASE_DOCUMENTO, COD_CLT, NOM_CLT, COD_ZON,
//                                    MON_EFE, MON_CHE, MON_DEP, MON_TRA, REF }] }] } }
// FEC_DEP como texto 'YYYY-MM-DD HH:MM:SS'; montos como numero (null -> 0); textos sin espacios.
// COMPROBANTE 'S'/'N': si esa parte (CTA_BCO + NUM_DEP) ya tiene foto/PDF en el servidor
// (erpadmin.FR_DEPOSITO_COMPROBANTE, ver controllers/fr/depositoComprobante.js).
// Orden: FEC_DEP y NUM_DEP; lineas por NUM_DOC.
//
const getSyncRecibosPendientes = async (req, res) => {
  try {
    const handheld = String((req.mobile.handheld && req.mobile.handheld.HANDHELD) || "").trim();
    const replacements = { handheld, rutas: req.mobile.codigosRuta.length ? req.mobile.codigosRuta : [""] };
    const pendientes = `ISNULL(E.DOC_PRO, 'N') = 'N' AND E.HandHeld = :handheld`;

    const [encabezados, lineas] = await Promise.all([
      sequelize.query(
        `SELECT LTRIM(RTRIM(E.NUM_DEP)) AS NUM_DEP, LTRIM(RTRIM(E.COD_CIA)) AS COD_CIA,
                LTRIM(RTRIM(E.COD_BCO)) AS COD_BCO, LTRIM(RTRIM(E.CTA_BCO)) AS CTA_BCO,
                LTRIM(RTRIM(C.NOM_CTA)) AS NOM_CTA, ISNULL(E.MON_DEP, 0) AS MON_DEP,
                CONVERT(varchar(19), E.FEC_DEP, 120) AS FEC_DEP, LTRIM(RTRIM(E.IND_MON)) AS IND_MON,
                LTRIM(RTRIM(E.NOTAS)) AS NOTAS, ISNULL(LTRIM(RTRIM(E.DOC_PRO)), 'N') AS DOC_PRO, E.CONSEC_DEP,
                CASE WHEN EXISTS (SELECT 1 FROM COAGRO2.erpadmin.FR_DEPOSITO_COMPROBANTE K
                                   WHERE K.CTA_BCO = E.CTA_BCO AND K.NUM_DEP = E.NUM_DEP)
                     THEN 'S' ELSE 'N' END AS COMPROBANTE
           FROM COAGRO2.erpadmin.alCXC_ENC_DEP E
           LEFT JOIN COAGRO2.erpadmin.alCXC_CTA_BCO C
             ON C.COD_CIA = E.COD_CIA AND C.COD_BCO = E.COD_BCO AND C.CTA_BCO = E.CTA_BCO
          WHERE ${pendientes}
          ORDER BY E.FEC_DEP, E.NUM_DEP`,
        { replacements, type: QueryTypes.SELECT }
      ),
      sequelize.query(
        `SELECT LTRIM(RTRIM(D.NUM_DEP)) AS _DEP, LTRIM(RTRIM(D.CTA_BCO)) AS _CTA,
                LTRIM(RTRIM(D.NUM_DOC)) AS NUM_DOC,
                LTRIM(RTRIM(P.COD_TIP_DC)) AS COD_TIP_DC, LTRIM(RTRIM(P.CLASE_DOCUMENTO)) AS CLASE_DOCUMENTO,
                LTRIM(RTRIM(COALESCE(P.COD_CLT, F.COD_CLT))) AS COD_CLT, LTRIM(RTRIM(CL.NOM_CLT)) AS NOM_CLT,
                LTRIM(RTRIM(COALESCE(P.COD_ZON, F.COD_ZON))) AS COD_ZON,
                ISNULL(D.MON_EFE, 0) AS MON_EFE, ISNULL(D.MON_CHE, 0) AS MON_CHE,
                ISNULL(D.MON_DEP, 0) AS MON_DEP, ISNULL(D.MON_TRA, 0) AS MON_TRA,
                LTRIM(RTRIM(D.REF)) AS REF
           FROM COAGRO2.erpadmin.alCXC_DET_DEP D
           JOIN COAGRO2.erpadmin.alCXC_ENC_DEP E ON E.NUM_DEP = D.NUM_DEP AND E.CTA_BCO = D.CTA_BCO
           OUTER APPLY (SELECT TOP 1 PC.COD_CLT, PC.COD_ZON, PC.COD_TIP_DC, PC.CLASE_DOCUMENTO
                          FROM COAGRO2.erpadmin.alCXC_PEN_COB PC
                         WHERE PC.NUM_DOC = D.NUM_DOC
                         ORDER BY CASE WHEN PC.COD_CIA = E.COD_CIA THEN 0 ELSE 1 END,
                                  CASE WHEN PC.COD_ZON IN (:rutas) THEN 0 ELSE 1 END, PC.COD_ZON) P
           -- Respaldo solo si ya no esta en PEN_COB (documento cancelado).
           OUTER APPLY (SELECT TOP 1 HF.COD_CLT, HF.COD_ZON
                          FROM COAGRO2.erpadmin.alFAC_ENC_HIST_FAC HF
                         WHERE P.COD_CLT IS NULL AND HF.NUM_FAC = D.NUM_DOC
                         ORDER BY CASE WHEN HF.COD_CIA = E.COD_CIA THEN 0 ELSE 1 END,
                                  CASE WHEN HF.COD_ZON IN (:rutas) THEN 0 ELSE 1 END, HF.COD_ZON) F
           LEFT JOIN COAGRO2.erpadmin.cliente CL ON CL.COD_CLT = COALESCE(P.COD_CLT, F.COD_CLT)
          WHERE ${pendientes}
          ORDER BY D.NUM_DEP, D.NUM_DOC`,
        { replacements, type: QueryTypes.SELECT }
      ),
    ]);

    const lineasPorRecibo = new Map();
    for (const { _DEP, _CTA, ...l } of lineas) {
      const k = `${_DEP}|${_CTA}`;
      if (!lineasPorRecibo.has(k)) lineasPorRecibo.set(k, []);
      lineasPorRecibo.get(k).push(l);
    }
    // Regla de Softland (pendienteSegunSoftland): una parte cuyas lineas ya cubrio Softland por completo
    // no se manda, y la app la marca aplicada (DOC_PRO 'S', ver depositos.sincronizarRecibos en la app).
    // Una parte cubierta solo en parte se manda completa: la app descuenta por parte del recibo.
    const faltante = await pendienteSegunSoftland([...new Set(lineas.map((l) => l.NUM_DOC).filter(Boolean))]);
    const aplicadaEnSoftland = (e, ls) =>
      ls.length > 0 &&
      ls.every((l) => {
        const falta = faltante.get(claveLineaRecibo(e.CTA_BCO, e.NUM_DEP, l.NUM_DOC));
        return falta !== undefined && falta <= 0.005;
      });
    const recibos = encabezados
      .map((e) => ({
        ...e,
        lineas: lineasPorRecibo.get(`${e.NUM_DEP}|${e.CTA_BCO}`) || [],
      }))
      .filter((e) => !aplicadaEnSoftland(e, e.lineas));

    res.send({
      result: { recibos },
      success: true,
      errors: [],
    });
  } catch (error) {
    console.log(error);
    res.send({
      result: {},
      success: false,
      errors: ["Error al preparar la sincronizacion de recibos"],
    });
  }
};

//
// GET /fr/sync/descuentos   (header Authorization: Bearer <token movil>)
// Descuentos por cliente y articulo de TODOS los clientes de las rutas de la handheld, para
// aplicarlos sin conexion en pedidos y cotizaciones.
//
// Tablas:
//   - erpadmin.RUTA_CLIENTE      -> clientes de las rutas de la handheld
//   - erpadmin.ARTICULO          -> solo articulos de los grupos (GRP_ART) de esas rutas
//   - erpadmin.DESCUENTO_CLIART  -> los descuentos (CRUD web en /fr/descuentoCliart)
//
// Respuesta:
// {
//   success: true,
//   errors: [],
//   result: {
//     descuentos: [{ COMPANIA, CLIENTE, ARTICULO, CANT_MIN, CANT_MAX, FECHA_INICIO, FECHA_FIN,
//                    TIPO, MONTO }]                                    -> DESCUENTO_CLIART
//   }
// }
//
// Notas:
//  - Solo vigentes o futuros (FECHA_FIN >= hoy); la app decide por fecha del documento.
//  - FECHA_INICIO / FECHA_FIN salen como texto 'YYYY-MM-DD' (sin hora ni zona horaria).
//  - TIPO: 'P' porcentaje (MONTO 0-100) o 'F' monto fijo. Aplica si CANT_MIN <= cantidad <= CANT_MAX.
//  - La app debe reemplazar toda su tabla con lo recibido (lo borrado en la web ya no viene).

//
// GET /fr/sync/aprobaciones   (header Authorization: Bearer <token movil>)
// Estado de aprobacion (desde la web) de los recibos de cobro de ESTA handheld y de las notas de
// credito de SUS rutas, de los ultimos 60 dias. Solo vienen los aprobados: lo que no venga, sigue
// pendiente. La app reemplaza su lista de aprobaciones con lo recibido.
//
// result: {
//   recibos:      [{ CONSEC_DEP, NUM_DEP }],
//   notasCredito: [{ COD_CIA, COD_ZON, NUM_DEV }],
//   descuentos:   [{ ID, COD_CIA, COD_ZON, NUM_PED, COD_CLT, TIP_DOC, ESTADO, FECHA_RECIBIDO, FECHA_RESUELTO }]
//                 (Fase 1b: documentos con descuento sobre el tope de SUS rutas en TODOS los estados:
//                 P pendiente, S aprobado, N rechazado; [] si aun no existe FR_PEDIDO_PENDIENTE)
// }
// Sale de la columna APROBADO = 'S' de alCXC_ENC_DEP (recibos) y alFAC_ENC_DEV (notas).
const getSyncAprobaciones = async (req, res) => {
  try {
    const handheld = String((req.mobile.handheld && req.mobile.handheld.HANDHELD) || "").trim();
    const rutas = req.mobile.codigosRuta.length ? req.mobile.codigosRuta : ["--"];
    const conPendientes = await tieneTablaPendiente();
    const [recibos, notasCredito, descuentos] = await Promise.all([
      sequelize.query(
        `SELECT E.CONSEC_DEP, LTRIM(RTRIM(E.NUM_DEP)) AS NUM_DEP
           FROM COAGRO2.erpadmin.alCXC_ENC_DEP E
          WHERE E.APROBADO = 'S' AND E.HandHeld = :handheld
            AND E.FEC_DEP >= DATEADD(day, -60, CAST(GETDATE() AS date))
          ORDER BY E.FEC_DEP DESC`,
        { replacements: { handheld }, type: QueryTypes.SELECT }
      ),
      sequelize.query(
        `SELECT LTRIM(RTRIM(E.COD_CIA)) AS COD_CIA, LTRIM(RTRIM(E.COD_ZON)) AS COD_ZON,
                LTRIM(RTRIM(E.NUM_DEV)) AS NUM_DEV
           FROM COAGRO2.erpadmin.alFAC_ENC_DEV E
          WHERE E.APROBADO = 'S' AND E.COD_ZON IN (:rutas)
            AND E.FEC_DEV >= DATEADD(day, -60, CAST(GETDATE() AS date))
          ORDER BY E.FEC_DEV DESC`,
        { replacements: { rutas }, type: QueryTypes.SELECT }
      ),
      // Fase 1b: pedidos/cotizaciones con descuento sobre el tope y su estado (P pendiente, S aprobado,
      // N rechazado). Los aprobados ya estan en alFAC_ENC_PED; los rechazados nunca entran.
      conPendientes
        ? sequelize.query(
            `SELECT P.ID, LTRIM(RTRIM(P.COD_CIA)) AS COD_CIA, LTRIM(RTRIM(P.COD_ZON)) AS COD_ZON,
                    LTRIM(RTRIM(P.NUM_PED)) AS NUM_PED, LTRIM(RTRIM(P.COD_CLT)) AS COD_CLT, P.TIP_DOC, P.ESTADO,
                    CONVERT(varchar(19), P.FECHA_RECIBIDO, 120) AS FECHA_RECIBIDO,
                    CONVERT(varchar(19), P.FECHA_RESUELTO, 120) AS FECHA_RESUELTO
               FROM ${TABLA_PENDIENTE} P
              WHERE P.COD_ZON IN (:rutas)
                AND P.FECHA_RECIBIDO >= DATEADD(day, -60, CAST(GETDATE() AS date))
              ORDER BY P.FECHA_RECIBIDO DESC`,
            { replacements: { rutas }, type: QueryTypes.SELECT }
          )
        : Promise.resolve([]),
    ]);
    res.send({ result: { recibos, notasCredito, descuentos }, success: true, errors: [] });
  } catch (error) {
    console.log(error);
    res.send({ result: {}, success: false, errors: ["Error al preparar la sincronizacion de aprobaciones"] });
  }
};

const getSyncDescuentos = async (req, res) => {
  try {
    const asignaciones = await rutaClienteModel.findAll({
      attributes: ["CLIENTE"],
      where: { RUTA: req.mobile.codigosRuta },
      raw: true,
    });
    const codigos = [...new Set(asignaciones.map((a) => String(a.CLIENTE).trim()))];
    const grupos = [...new Set(req.mobile.rutas.map((r) => String(r.GRUPO_ARTICULO).trim()))];

    const descuentos = await porLotes(codigos, (lote) =>
      sequelize.query(
        `SELECT LTRIM(RTRIM(D.COMPANIA)) AS COMPANIA, LTRIM(RTRIM(D.CLIENTE)) AS CLIENTE,
                LTRIM(RTRIM(D.ARTICULO)) AS ARTICULO, D.CANT_MIN, D.CANT_MAX,
                CONVERT(varchar(10), D.FECHA_INICIO, 23) AS FECHA_INICIO,
                CONVERT(varchar(10), D.FECHA_FIN, 23) AS FECHA_FIN,
                D.TIPO, CAST(D.MONTO AS float) AS MONTO
           FROM COAGRO2.erpadmin.DESCUENTO_CLIART D
          WHERE D.CLIENTE IN (:lote)
            AND D.FECHA_FIN >= CAST(GETDATE() AS date)
            AND D.ARTICULO IN (SELECT COD_ART FROM COAGRO2.erpadmin.ARTICULO WHERE GRP_ART IN (:grupos))`,
        { replacements: { lote, grupos }, type: QueryTypes.SELECT }
      )
    );
    // El orden se aplica aqui porque los lotes llegan por separado.
    descuentos.sort(
      (a, b) =>
        a.CLIENTE.localeCompare(b.CLIENTE) ||
        a.ARTICULO.localeCompare(b.ARTICULO) ||
        a.CANT_MIN - b.CANT_MIN ||
        a.FECHA_INICIO.localeCompare(b.FECHA_INICIO)
    );

    res.send({
      result: { descuentos },
      success: true,
      errors: [],
    });
  } catch (error) {
    console.log(error);
    res.send({
      result: {},
      success: false,
      errors: ["Error al preparar la sincronizacion de descuentos"],
    });
  }
};

//
// Promociones de temporada (web: /fr/promocion). Tres endpoints, uno por tabla, que la app une
// por PROMOCION_ID:
//
// GET /fr/sync/promociones            -> erpadmin.FR_PROMOCION          (encabezado)
// GET /fr/sync/promocionesProductos   -> erpadmin.FR_PROMOCION_PRODUCTO (a que productos aplica)
// GET /fr/sync/promocionesDestinos    -> erpadmin.FR_PROMOCION_DESTINO  (a quien va dirigida)
// GET /fr/sync/promocionesBonificados -> erpadmin.FR_PROMOCION_BONIFICADO (que regala una bonificacion)
//   (header Authorization: Bearer <token movil>)
//
// Los tres mandan SOLO las promociones que le sirven a la handheld (PROMOS_DE_LA_HANDHELD):
//  - ACTIVA = 'S' y FECHA_FIN >= hoy (vigentes o futuras; la app revisa FECHA_INICIO).
//  - DESTINO T (todos) o K (tipo de cliente: la app compara los VALOR de destinos con el TIPO_CLI
//    de cada cliente de /fr/sync/clientes; catalogo en /fr/sync/tipoCliente). K va siempre, aunque
//    ningun cliente tenga ese tipo hoy (el tipo se puede cambiar desde la app sin conexion).
//  - DESTINO R: alguna de sus rutas es de la handheld.
//  - DESTINO C: alguno de sus clientes esta en RUTA_CLIENTE de las rutas de la handheld.
//
// Respuestas (result):
//   promociones: [{ ID, TITULO, DESCRIPCION, TIPO, FECHA_INICIO, FECHA_FIN, DESTINO,
//                   ARTICULO_BONIFICADO, CANTIDAD_BONIFICADA, ACTIVA, FECHA_MODIFICACION }]
//   productos:   [{ ID, PROMOCION_ID, ALCANCE, VALOR, CANTIDAD_MIN, DESCUENTO, PRECIO_ESPECIAL }]
//   destinos:    [{ PROMOCION_ID, TIPO, VALOR }]
//   bonificados: [{ ID, PROMOCION_ID, ARTICULO, CANTIDAD }]
//
// Notas:
//  - TIPO de promocion: D descuento (DESCUENTO %), P precio especial (PRECIO_ESPECIAL),
//    B bonificacion: regala TODOS los articulos de `bonificados` de la promocion (uno o varios),
//    PROPORCIONAL y por producto: por cada CANTIDAD_MIN unidades de UN producto que aplica se
//    regala CANTIDAD de cada articulo; veces = floor(cantidad del producto / CANTIDAD_MIN).
//    Ej: CANTIDAD_MIN 10, bonificados Y x1 y Z x2; lleva 25 -> 2 de Y y 4 de Z. Los productos no se
//    suman entre si. ARTICULO_BONIFICADO / CANTIDAD_BONIFICADA del encabezado quedaron en desuso
//    (siempre null).
//  - Bonificacion + descuento: un producto de una promocion B puede traer DESCUENTO (%). Con
//    cantidad >= CANTIDAD_MIN se aplica ese % a la linea comprada (compite con las demas reglas: gana el
//    precio mas bajo) Y ademas se regalan los bonificados. Las lineas regaladas siguen sin descuento.
//  - ALCANCE de producto: A codigo de articulo, L linea (CLASIFICACION3 de /fr/sync/articulos),
//    T texto contenido en DES_ART (sin distinguir mayusculas).
//  - Fechas como texto 'YYYY-MM-DD'; FECHA_MODIFICACION 'YYYY-MM-DD HH:mm:ss'.
//  - En destinos solo van las rutas de la handheld (R) y los clientes de sus rutas (C); los K completos.
//  - Regla de precio igual que la web (utils/precioFr.js): gana el precio mas bajo, los
//    descuentos no se suman; las bonificaciones van aparte.
//  - La app debe reemplazar las cuatro tablas completas en cada sincronizacion.

const CLIENTES_DE_MIS_RUTAS = `SELECT CLIENTE FROM COAGRO2.erpadmin.RUTA_CLIENTE WHERE RUTA IN (:rutas)`;

const PROMOS_DE_LA_HANDHELD = `
  SELECT P.ID
    FROM COAGRO2.erpadmin.FR_PROMOCION P
   WHERE P.ACTIVA = 'S'
     AND P.FECHA_FIN >= CAST(GETDATE() AS date)
     AND (P.DESTINO IN ('T', 'K')
          OR (P.DESTINO = 'R' AND EXISTS (
                SELECT 1 FROM COAGRO2.erpadmin.FR_PROMOCION_DESTINO X
                 WHERE X.PROMOCION_ID = P.ID AND X.TIPO = 'R' AND X.VALOR IN (:rutas)))
          OR (P.DESTINO = 'C' AND EXISTS (
                SELECT 1 FROM COAGRO2.erpadmin.FR_PROMOCION_DESTINO X
                 WHERE X.PROMOCION_ID = P.ID AND X.TIPO = 'C'
                   AND X.VALOR IN (${CLIENTES_DE_MIS_RUTAS}))))`;

// Arma el handler de una de las tablas de promociones: misma forma de respuesta y de error.
const syncPromocion = (clave, nombre, sql) => async (req, res) => {
  try {
    const filas = await sequelize.query(sql, {
      replacements: { rutas: req.mobile.codigosRuta },
      type: QueryTypes.SELECT,
    });
    res.send({ result: { [clave]: filas }, success: true, errors: [] });
  } catch (error) {
    console.log(error);
    res.send({
      result: {},
      success: false,
      errors: [`Error al preparar la sincronizacion de ${nombre}`],
    });
  }
};

const getSyncPromociones = syncPromocion(
  "promociones",
  "promociones",
  `SELECT P.ID, P.TITULO, P.DESCRIPCION, P.TIPO,
          CONVERT(varchar(10), P.FECHA_INICIO, 23) AS FECHA_INICIO,
          CONVERT(varchar(10), P.FECHA_FIN, 23) AS FECHA_FIN,
          P.DESTINO, LTRIM(RTRIM(P.ARTICULO_BONIFICADO)) AS ARTICULO_BONIFICADO,
          P.CANTIDAD_BONIFICADA, P.ACTIVA,
          CONVERT(varchar(19), COALESCE(P.FECHA_MODIFICACION, P.FECHA_CREACION), 120) AS FECHA_MODIFICACION
     FROM COAGRO2.erpadmin.FR_PROMOCION P
    WHERE P.ID IN (${PROMOS_DE_LA_HANDHELD})
    ORDER BY P.FECHA_INICIO, P.ID`
);

const getSyncPromocionesProductos = syncPromocion(
  "productos",
  "productos de promociones",
  `SELECT PP.ID, PP.PROMOCION_ID, PP.ALCANCE, LTRIM(RTRIM(PP.VALOR)) AS VALOR, PP.CANTIDAD_MIN,
          CAST(PP.DESCUENTO AS float) AS DESCUENTO, CAST(PP.PRECIO_ESPECIAL AS float) AS PRECIO_ESPECIAL
     FROM COAGRO2.erpadmin.FR_PROMOCION_PRODUCTO PP
    WHERE PP.PROMOCION_ID IN (${PROMOS_DE_LA_HANDHELD})
    ORDER BY PP.PROMOCION_ID, PP.ID`
);

const getSyncPromocionesBonificados = syncPromocion(
  "bonificados",
  "articulos bonificados de promociones",
  `SELECT B.ID, B.PROMOCION_ID, LTRIM(RTRIM(B.ARTICULO)) AS ARTICULO, B.CANTIDAD
     FROM COAGRO2.erpadmin.FR_PROMOCION_BONIFICADO B
    WHERE B.PROMOCION_ID IN (${PROMOS_DE_LA_HANDHELD})
    ORDER BY B.PROMOCION_ID, B.ID`
);

const getSyncPromocionesDestinos = syncPromocion(
  "destinos",
  "destinos de promociones",
  `SELECT D.PROMOCION_ID, D.TIPO, LTRIM(RTRIM(D.VALOR)) AS VALOR
     FROM COAGRO2.erpadmin.FR_PROMOCION_DESTINO D
    WHERE D.PROMOCION_ID IN (${PROMOS_DE_LA_HANDHELD})
      AND (D.TIPO = 'K'
           OR (D.TIPO = 'R' AND D.VALOR IN (:rutas))
           OR (D.TIPO = 'C' AND D.VALOR IN (${CLIENTES_DE_MIS_RUTAS})))
    ORDER BY D.PROMOCION_ID, D.TIPO, D.VALOR`
);

//
// GET /fr/sync/condicionesCliente   (header Authorization: Bearer <token movil>)
// Condiciones especiales por cliente (web: /fr/condicionCliente) -> erpadmin.FR_CONDICION_CLIENTE.
// Solo las de los clientes de las rutas de la handheld (RUTA_CLIENTE).
//
// Respuesta (result):
//   condiciones: [{ ID, CLIENTE, ALCANCE, VALOR, DESCUENTO_MAX, PRECIO_ESPECIAL, CANTIDAD_MIN,
//                   FECHA_INICIO, FECHA_FIN, ACTIVA, FECHA_MODIFICACION }]
//
// Notas:
//  - Solo ACTIVA = 'S' y vigentes o futuras (FECHA_FIN null = no vence, o FECHA_FIN >= hoy);
//    la app revisa FECHA_INICIO contra la fecha del documento.
//  - ALCANCE: A codigo de articulo, L linea (CLASIFICACION3 de /fr/sync/articulos),
//    T texto contenido en DES_ART (sin distinguir mayusculas). Igual que en promociones.
//  - Aplica si cantidad >= CANTIDAD_MIN (null = cualquier cantidad).
//  - DESCUENTO_MAX (%) y/o PRECIO_ESPECIAL: cada uno es un precio candidato. Regla igual que la web
//    (utils/precioFr.js): compiten con promociones y demas descuentos y gana el precio mas bajo
//    (los descuentos no se suman).
//  - Fechas como texto 'YYYY-MM-DD'; FECHA_MODIFICACION 'YYYY-MM-DD HH:mm:ss'.
//  - La app debe reemplazar toda su tabla con lo recibido (lo borrado o desactivado ya no viene).
const getSyncCondicionesCliente = syncPromocion(
  "condiciones",
  "condiciones de cliente",
  `SELECT C.ID, LTRIM(RTRIM(C.CLIENTE)) AS CLIENTE, C.ALCANCE, LTRIM(RTRIM(C.VALOR)) AS VALOR,
          CAST(C.DESCUENTO_MAX AS float) AS DESCUENTO_MAX, CAST(C.PRECIO_ESPECIAL AS float) AS PRECIO_ESPECIAL,
          C.CANTIDAD_MIN,
          CONVERT(varchar(10), C.FECHA_INICIO, 23) AS FECHA_INICIO,
          CONVERT(varchar(10), C.FECHA_FIN, 23) AS FECHA_FIN,
          C.ACTIVA,
          CONVERT(varchar(19), COALESCE(C.FECHA_MODIFICACION, C.FECHA_CREACION), 120) AS FECHA_MODIFICACION
     FROM COAGRO2.erpadmin.FR_CONDICION_CLIENTE C
    WHERE C.ACTIVA = 'S'
      AND (C.FECHA_FIN IS NULL OR C.FECHA_FIN >= CAST(GETDATE() AS date))
      AND LTRIM(RTRIM(C.CLIENTE)) IN (SELECT LTRIM(RTRIM(CLIENTE)) FROM COAGRO2.erpadmin.RUTA_CLIENTE WHERE RUTA IN (:rutas))
    ORDER BY C.CLIENTE, C.FECHA_INICIO, C.ID`
);

//
// GET /fr/sync/tipoCliente   (header Authorization: Bearer <token movil>)
// Catalogo de tipos de cliente (web: /fr/tipoCliente) -> erpadmin.alFAC_TIPO_CLI, COD_CIA = 'COAGRO'.
// Cada cliente de /fr/sync/clientes trae su tipo en TIPO_CLI (CLIENTE_CIA.TIPO_CLI = CODIGO; null = sin tipo).
// La app lo cambia con cambiosCliente, CAMPO 'TIPO_CLI'.
// Es el catalogo completo (no depende de la ruta). No confundir con `tiposCliente` de
// /fr/sync/clientes, que sale de erpadmin.alFAC_TIP_CLT (otro catalogo).
//
// Respuesta (result):
//   tiposCliente: [{ CODIGO, COD_CIA, DESCRIPCION }]
//
// Textos con trim, ordenado por CODIGO. La app debe reemplazar toda su tabla con lo recibido.
const getSyncTipoCliente = async (req, res) => {
  try {
    const tiposCliente = await sequelize.query(
      `SELECT LTRIM(RTRIM(CODIGO)) AS CODIGO, LTRIM(RTRIM(COD_CIA)) AS COD_CIA,
              LTRIM(RTRIM(DESCRIPCION)) AS DESCRIPCION
         FROM COAGRO2.erpadmin.alFAC_TIPO_CLI
        WHERE COD_CIA = 'COAGRO'
        ORDER BY CODIGO`,
      { type: QueryTypes.SELECT }
    );
    res.send({ result: { tiposCliente }, success: true, errors: [] });
  } catch (error) {
    console.log(error);
    res.send({
      result: {},
      success: false,
      errors: ["Error al preparar la sincronizacion de tipos de cliente"],
    });
  }
};

//
// GET /fr/sync/promocionales   (header Authorization: Bearer <token movil>)
// Solicitudes de material promocional de las RUTAS de la handheld (como los demas sync), subidas
// con POST /fr/sync/enviar -> promocionales, para que la app muestre su estado: todas las
// pendientes (DOC_PRO 'N') y las procesadas en los ultimos 30 dias.
//
// Tabla: erpadmin.PROMOCIONALES_RT (+ erpadmin.cliente para NOM_CLT).
//
// Respuesta:
// { result: { promocionales: [{ ID, CLIENTE, RUTA, NOM_CLT, AGENTE, NOTAS, FECHA_SOLICITUD,
//                               FECHA_REQUERIDA, DOC_PRO, FECHA_PROCESADO, FECHA_ENVIO }] } }
// Todas las fechas como texto local 'YYYY-MM-DD HH:MM:SS' (FECHA_REQUERIDA a medianoche;
// FECHA_ENVIO = cuando llego al servidor, columna FECHA_CREACION). Orden: FECHA_SOLICITUD desc.
// La app une con lo suyo por
// CLIENTE + FECHA_SOLICITUD y debe reemplazar las ya enviadas con lo recibido (lo procesado hace
// mas de 30 dias ya no viene).

const getSyncPromocionales = async (req, res) => {
  try {
    const promocionales = await sequelize.query(
      `SELECT P.ID, LTRIM(RTRIM(P.CLIENTE)) AS CLIENTE, LTRIM(RTRIM(P.RUTA)) AS RUTA,
              LTRIM(RTRIM(C.NOM_CLT)) AS NOM_CLT, LTRIM(RTRIM(P.AGENTE)) AS AGENTE, P.NOTAS,
              CONVERT(varchar(19), P.FECHA_SOLICITUD, 120) AS FECHA_SOLICITUD,
              CONVERT(varchar(19), CAST(P.FECHA_REQUERIDA AS datetime), 120) AS FECHA_REQUERIDA,
              P.DOC_PRO, CONVERT(varchar(19), P.FECHA_PROCESADO, 120) AS FECHA_PROCESADO,
              CONVERT(varchar(19), P.FECHA_CREACION, 120) AS FECHA_ENVIO
         FROM COAGRO2.erpadmin.PROMOCIONALES_RT P
         OUTER APPLY (SELECT TOP 1 NOM_CLT FROM COAGRO2.erpadmin.cliente WHERE COD_CLT = P.CLIENTE) C
        WHERE P.RUTA IN (:rutas)
          AND (P.DOC_PRO = 'N' OR P.FECHA_PROCESADO >= DATEADD(day, -30, GETDATE()))
        ORDER BY P.FECHA_SOLICITUD DESC, P.ID DESC`,
      { replacements: { rutas: req.mobile.codigosRuta }, type: QueryTypes.SELECT }
    );
    res.send({ result: { promocionales }, success: true, errors: [] });
  } catch (error) {
    console.log(error);
    res.send({
      result: {},
      success: false,
      errors: ["Error al preparar la sincronizacion de promocionales"],
    });
  }
};

//
// GET /fr/sync/metas[?anio=2026&mes=11]   (header Authorization: Bearer <token movil>)
// Metas de venta por articulo SOLO del agente de la handheld del token: RUTA_ASIGNADA_RT.AGENTE
// (codigo de ruteo) se traduce con AGENTE_ASOC_RT.CODIGO -> AGENTE, que es
// MetaVentaProducto.Vendedor. El agente no viaja en la URL, asi un
// vendedor nunca puede pedir las metas de otro.
//
// Tabla: CINCOH.MetaVentaProducto (+ LineaNegocio, Lider, ProveedorMeta, ARTICULO para nombres).
// Excepcion a "la movil solo lee erpadmin": las metas se cargan por Excel directo en CINCOH y no
// tienen copia en erpadmin.
//
// Sin anio/mes manda el periodo actual (fecha del servidor). Con solo anio, todo ese anio.
//
// Respuesta:
// {
//   success: true,
//   errors: [],
//   result: {
//     agentes:    ["AG01"],   (codigos de ruteo)
//     vendedores: ["VBV"],    (vendedores del ERP)
//     periodo: { anio: 2026, mes: 11 },
//     metas:   [{ ID_META, ANIO, MES, VENDEDOR, COD_LINEA, LINEA, COD_LIDER, LIDER, COD_ART,
//                 DES_ART, COD_PROVEEDOR, PROVEEDOR, META_UNIDADES, MINIMO, INCENTIVO,
//                 VENTA_UNIDADES, VENTA_VALOR, FECHA_MODIFICACION }]          -> META_VENTA
//   }
// }
//
// La app debe borrar las metas del periodo recibido y volver a insertar: la carga por Excel
// REEMPLAZA el periodo completo y los IdMeta cambian en cada re-subida.

const entero = (valor) => (/^\d+$/.test(String(valor ?? "").trim()) ? Number(valor) : null);

const getSyncMetas = async (req, res) => {
  try {
    const agentes = agentesDeLaHandheld(req);
    if (!agentes.length) {
      return res.send({
        result: {},
        success: false,
        errors: [`La handheld ${req.mobile.handheld.HANDHELD} no tiene un agente asignado`],
      });
    }

    const hoy = new Date();
    const tieneAnio = req.query.anio !== undefined && req.query.anio !== "";
    const tieneMes = req.query.mes !== undefined && req.query.mes !== "";
    const anio = tieneAnio ? entero(req.query.anio) : hoy.getFullYear();
    const mes = tieneMes ? entero(req.query.mes) : tieneAnio ? null : hoy.getMonth() + 1;
    if (anio === null || anio < 2000 || anio > 2100) {
      return res.send({ result: {}, success: false, errors: ["anio debe ser un numero entre 2000 y 2100"] });
    }
    if (tieneMes && (mes === null || mes < 1 || mes > 12)) {
      return res.send({ result: {}, success: false, errors: ["mes debe ser un numero entre 1 y 12"] });
    }

    // La meta se guarda con el vendedor del ERP, no con el codigo de ruteo.
    const vendedores = await vendedoresErp(agentes);
    if (!vendedores.length) {
      return res.send({
        result: {},
        success: false,
        errors: [`El agente ${agentes.join(", ")} no esta asociado a un vendedor del ERP (AGENTE_ASOC_RT)`],
      });
    }

    const metas = await sequelize.query(
      `SELECT M.IdMeta AS ID_META, M.Anio AS ANIO, M.Mes AS MES,
              LTRIM(RTRIM(M.Vendedor)) AS VENDEDOR,
              LTRIM(RTRIM(L.codigo)) AS COD_LINEA, L.nombre AS LINEA,
              LTRIM(RTRIM(LI.codigo)) AS COD_LIDER, LI.nombre AS LIDER,
              LTRIM(RTRIM(M.Articulo)) AS COD_ART, A.DESCRIPCION AS DES_ART,
              LTRIM(RTRIM(P.codigo)) AS COD_PROVEEDOR, P.nombre AS PROVEEDOR,
              M.Meta_Unidades AS META_UNIDADES, CAST(M.minimo AS decimal(18, 2)) AS MINIMO,
              CAST(M.Incentivo AS float) AS INCENTIVO,
              M.Venta_Unidades AS VENTA_UNIDADES, M.Venta_Valor AS VENTA_VALOR,
              CONVERT(varchar(19), COALESCE(M.FechaModificacion, M.FechaCreacion), 120) AS FECHA_MODIFICACION
         FROM COAGRO2.CINCOH.MetaVentaProducto M
         LEFT JOIN COAGRO2.CINCOH.LineaNegocio L ON L.id = M.IdLineaNegocio
         LEFT JOIN COAGRO2.CINCOH.Lider LI ON LI.id = M.IdLider
         LEFT JOIN COAGRO2.CINCOH.ProveedorMeta P ON P.id = M.IdProveedor
         LEFT JOIN COAGRO2.CINCOH.ARTICULO A ON A.ARTICULO = M.Articulo
        WHERE M.Vendedor IN (:vendedores) AND M.Anio = :anio
          ${mes ? "AND M.Mes = :mes" : ""}
        ORDER BY M.Anio, M.Mes, M.Vendedor, L.codigo, M.Articulo`,
      { replacements: { vendedores, anio, mes }, type: QueryTypes.SELECT }
    );

    res.send({
      result: { agentes, vendedores, periodo: { anio, mes }, metas },
      success: true,
      errors: [],
    });
  } catch (error) {
    console.log(error);
    res.send({
      result: {},
      success: false,
      errors: ["Error al preparar la sincronizacion de metas"],
    });
  }
};

//
// GET /fr/sync/municipios   (header Authorization: Bearer <token movil>)
// División territorial de la reforma (2024) para las listas encadenadas Departamento -> Municipio ->
// Distrito de la ficha del cliente. Sale de los catálogos NATIVOS de Softland en erpadmin (cargados
// por el usuario en nov 2026, PAIS 'ESA'); son los códigos que se guardan en CLIENTE_CIA.
// (Antes salía de erpadmin.FR_MUNICIPIO / FR_DISTRITO, que ya no se usan.)
//
// Tablas:
//   - erpadmin.DIVISION_GEOGRAFICA1 -> 14 departamentos (D1, p. ej. '01' Ahuachapán)
//   - erpadmin.DIVISION_GEOGRAFICA2 -> 44 municipios   (D1 + D2, p. ej. '01' + '0113' Ahuachapán Norte)
//   - erpadmin.DIVISION_GEOGRAFICA3 -> 262 distritos   (D1 + D2 + D3, p. ej. '01' + '0113' + '0103' Atiquizaya)
//
// Respuesta:
// {
//   success: true,
//   errors: [],
//   result: {
//     departamentos: [{ PAIS, DIVISION_GEOGRAFICA1, NOMBRE }],
//     municipios:    [{ PAIS, DIVISION_GEOGRAFICA1, DIVISION_GEOGRAFICA2, NOMBRE }],
//     distritos:     [{ PAIS, DIVISION_GEOGRAFICA1, DIVISION_GEOGRAFICA2, DIVISION_GEOGRAFICA3, NOMBRE }]
//   }
// }
// En CLIENTE_CIA: DIVISION_GEOGRAFICA1 = departamento, DIVISION_GEOGRAFICA2 = municipio y
// division_geografica3 = distrito (DIVISION_GEOGRAFICA1/2/3 en cambiosCliente).
// Textos con trim (y sin CHAR(160)), ordenados por NOMBRE dentro de su padre. La app debe reemplazar
// las tres listas completas en cada carga.

const NOMBRE_DIVISION = "LTRIM(RTRIM(REPLACE(NOMBRE, CHAR(160), ' '))) AS NOMBRE";
const getSyncMunicipios = async (req, res) => {
  try {
    const consulta = (sql) => sequelize.query(sql, { type: QueryTypes.SELECT });
    const [departamentos, municipios, distritos] = await Promise.all([
      consulta(
        `SELECT LTRIM(RTRIM(PAIS)) AS PAIS, LTRIM(RTRIM(DIVISION_GEOGRAFICA1)) AS DIVISION_GEOGRAFICA1,
                ${NOMBRE_DIVISION}
           FROM COAGRO2.erpadmin.DIVISION_GEOGRAFICA1
          ORDER BY PAIS, DIVISION_GEOGRAFICA1`
      ),
      consulta(
        `SELECT LTRIM(RTRIM(PAIS)) AS PAIS, LTRIM(RTRIM(DIVISION_GEOGRAFICA1)) AS DIVISION_GEOGRAFICA1,
                LTRIM(RTRIM(DIVISION_GEOGRAFICA2)) AS DIVISION_GEOGRAFICA2, ${NOMBRE_DIVISION}
           FROM COAGRO2.erpadmin.DIVISION_GEOGRAFICA2
          ORDER BY PAIS, DIVISION_GEOGRAFICA1, NOMBRE`
      ),
      consulta(
        `SELECT LTRIM(RTRIM(PAIS)) AS PAIS, LTRIM(RTRIM(DIVISION_GEOGRAFICA1)) AS DIVISION_GEOGRAFICA1,
                LTRIM(RTRIM(DIVISION_GEOGRAFICA2)) AS DIVISION_GEOGRAFICA2,
                LTRIM(RTRIM(DIVISION_GEOGRAFICA3)) AS DIVISION_GEOGRAFICA3, ${NOMBRE_DIVISION}
           FROM COAGRO2.erpadmin.DIVISION_GEOGRAFICA3
          ORDER BY PAIS, DIVISION_GEOGRAFICA1, DIVISION_GEOGRAFICA2, NOMBRE`
      ),
    ]);
    res.send({ result: { departamentos, municipios, distritos }, success: true, errors: [] });
  } catch (error) {
    console.log(error);
    res.send({
      result: {},
      success: false,
      errors: ["Error al preparar la sincronizacion de municipios"],
    });
  }
};

//
// GET /fr/sync/empresa   (header Authorization: Bearer <token movil>)
// Datos del emisor para que la app arme SIN conexion el PDF del pedido/cotizacion con el mismo
// encabezado que controllers/fr/cotizacionPdf.js. La empresa es la del usuario del token
// (req.mobile.usuario.empresa), no viaja en la URL, y solo si esta activa (activa = 1).
//
// Tabla: dte.dbo.empresa. Excepcion a "la movil solo lee erpadmin": el emisor solo existe ahi
// (es la misma fuente que usa Sqlempresa para el PDF del servidor).
// SOLO campos publicos: nunca credenciales (userApi, pwdApi, pwdPrivado, pwdPublica, jwtSecret,
// emailEnvioDtePass, tokenUser...). Por eso no se reutiliza Sqlempresa, que trae todo.
//
// Respuesta:
// {
//   success: true,
//   errors: [],
//   result: {
//     empresa: { Empresa_id, nombre, nombreComercial, nit, nrc, codActividad, desActividad,
//                complementoDir, telefono, correoDte }
//   }
// }
// nrc sin guiones (como Sqlempresa); textos con trim. La app reemplaza lo guardado en "Cargar datos".

const getSyncEmpresa = async (req, res) => {
  try {
    const [empresa] = await sequelize.query(
      `SELECT Empresa_id,
              LTRIM(RTRIM(nombre)) AS nombre,
              LTRIM(RTRIM(nombreComercial)) AS nombreComercial,
              LTRIM(RTRIM(nit)) AS nit,
              LTRIM(RTRIM(REPLACE(nrc, '-', ''))) AS nrc,
              LTRIM(RTRIM(codActividad)) AS codActividad,
              LTRIM(RTRIM(desActividad)) AS desActividad,
              LTRIM(RTRIM(complementoDir)) AS complementoDir,
              LTRIM(RTRIM(telefono)) AS telefono,
              LTRIM(RTRIM(correoDte)) AS correoDte
         FROM dte.dbo.empresa
        WHERE Empresa_id = :empresa AND activa = 1`,
      { replacements: { empresa: req.mobile.usuario.empresa ?? null }, type: QueryTypes.SELECT }
    );
    if (!empresa) {
      return res.send({
        result: {},
        success: false,
        errors: ["La empresa del usuario no existe o no está activa"],
      });
    }
    res.send({ result: { empresa }, success: true, errors: [] });
  } catch (error) {
    console.log(error);
    res.send({
      result: {},
      success: false,
      errors: ["Error al preparar la sincronizacion de la empresa"],
    });
  }
};

module.exports = {
  getSyncPromocionesBonificados,
  getSyncInventarios,
  getSyncNotasCredito,
  getSyncMunicipios,
  getSyncEmpresa,
  getSyncPromocionales,
  getSyncPromociones,
  getSyncPromocionesProductos,
  getSyncPromocionesDestinos,
  getSyncCondicionesCliente,
  getSyncTipoCliente,
  getSyncDescuentos,
  getSyncAprobaciones,
  getSyncMetas,
  getSyncRecibosPendientes,
  getSyncCuentasBanco,
  getSyncLotes,
  getSyncHistorialPedidos,
  getSyncHistorialFacturas,
  getSyncHistorialPedidosRuta,
  getSyncHistorialFacturasRuta,
  getSyncCotizaciones,
  getSyncClientes,
  getSyncArticulos,
  getSyncCobros,
  getSyncCobrosAgente,
  getSyncCobrosOtros,
  getSyncConsecutivos,
  getSyncConfiguracion,
  getSyncClientesCia,
  getSyncPrecios,
};