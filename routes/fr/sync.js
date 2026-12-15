// Sincronizacion de la handheld. Exige el token de POST /fr/mobile/login
// (header Authorization: Bearer <token>) y rol RUTA. Las rutas salen de la
// handheld del token (RUTA_ASIGNADA_RT), no de la URL.
// Queda como GET /fr/sync/clientes, /clientesCia, /articulos, /lotes, /precios, /cobros, /cobrosAgente, /cobrosOtros, /consecutivos, /configuracion, /cotizaciones, /historialPedidos, /historialFacturas,
// /historialPedidosRuta, /historialFacturasRuta, /cuentasBanco, /recibosPendientes, /metas, /descuentos,
// /promociones, /promocionesProductos, /promocionesDestinos, /promocionesBonificados, /condicionesCliente, /tipoCliente, /promocionales, /notasCredito, /inventarios, /aprobaciones, /empresa y /municipios,
// y POST /fr/sync/enviar (la handheld sube lo registrado sin conexion, incluidos depositos).

const { Router } = require("express");
const compression = require("compression");
const mobileSession = require("../../middleware/mobileSession");
const checkRol = require("../../middleware/rol");
const conHandheld = require("../../middleware/conHandheld");
const registrarSyncHandheld = require("../../middleware/registrarSyncHandheld");
const {
  getSyncClientes,
  getSyncArticulos,
  getSyncCobros,
  getSyncCobrosAgente,
  getSyncCobrosOtros,
  getSyncConsecutivos,
  getSyncConfiguracion,
  getSyncClientesCia,
  getSyncPrecios,
  getSyncCotizaciones,
  getSyncHistorialPedidos,
  getSyncHistorialFacturas,
  getSyncHistorialPedidosRuta,
  getSyncHistorialFacturasRuta,
  getSyncLotes,
  getSyncCuentasBanco,
  getSyncRecibosPendientes,
  getSyncMetas,
  getSyncDescuentos,
  getSyncAprobaciones,
  getSyncPromociones,
  getSyncPromocionesProductos,
  getSyncPromocionesDestinos,
  getSyncPromocionesBonificados,
  getSyncCondicionesCliente,
  getSyncTipoCliente,
  getSyncPromocionales,
  getSyncNotasCredito,
  getSyncInventarios,
  getSyncEmpresa,
  getSyncMunicipios,
} = require("../../controllers/fr/sync");
const { postSyncEnviar } = require("../../controllers/fr/syncEnviar");

const router = Router();

// Gzip solo para la sincronizacion de la handheld (las respuestas son grandes y repetitivas).
router.use(compression());
// Todos los endpoints de datos: usuarios con rol RUTA. DEMO (temporal): tambien el Supervisor cuya
// sesion trae handheld ("Ver como vendedor" en su tablet; lo que envia se descarta en produccion).
router.use(mobileSession, checkRol(["RUTA", "Supervisor"]), conHandheld);
// Ultima descarga / envio / version de la app por handheld (FR_HANDHELD_ESTADO, Ruteo Supervisor).
router.use(registrarSyncHandheld);

router.get("/clientes", getSyncClientes);
router.get("/articulos", getSyncArticulos);
router.get("/lotes", getSyncLotes);
router.get("/cobros", getSyncCobros);
router.get("/cobrosAgente", getSyncCobrosAgente);
router.get("/cobrosOtros", getSyncCobrosOtros);
router.get("/consecutivos", getSyncConsecutivos);
router.get("/configuracion", getSyncConfiguracion);
router.get("/clientesCia", getSyncClientesCia);
router.get("/precios", getSyncPrecios);
router.get("/cotizaciones", getSyncCotizaciones);
router.get("/historialPedidos", getSyncHistorialPedidos);
router.get("/historialFacturas", getSyncHistorialFacturas);
router.get("/historialPedidosRuta", getSyncHistorialPedidosRuta);
router.get("/historialFacturasRuta", getSyncHistorialFacturasRuta);
router.get("/cuentasBanco", getSyncCuentasBanco);
router.get("/recibosPendientes", getSyncRecibosPendientes);
router.get("/metas", getSyncMetas);
router.get("/descuentos", getSyncDescuentos);
router.get("/aprobaciones", getSyncAprobaciones);
router.get("/promociones", getSyncPromociones);
router.get("/promocionesProductos", getSyncPromocionesProductos);
router.get("/promocionesDestinos", getSyncPromocionesDestinos);
router.get("/promocionesBonificados", getSyncPromocionesBonificados);
router.get("/condicionesCliente", getSyncCondicionesCliente);
router.get("/tipoCliente", getSyncTipoCliente);
router.get("/promocionales", getSyncPromocionales);
router.get("/notasCredito", getSyncNotasCredito);
router.get("/inventarios", getSyncInventarios);
router.get("/empresa", getSyncEmpresa);
router.get("/municipios", getSyncMunicipios);
router.post("/enviar", postSyncEnviar);

// Ruta que no existe en este router: se responde 404 aqui mismo. Sin esto la peticion sigue a las
// rutas de la web (routes/fr/index.js), cuyo authMiddleware rechaza el token de la app con un
// "Error en Token" que confunde (pasa cuando la app es mas nueva que el backend desplegado).
router.use((req, res) => {
  res.status(404).send({
    result: {},
    success: false,
    errors: [`La ruta ${req.method} ${req.baseUrl}${req.path} no existe en el servidor: hay que actualizar el backend`],
  });
});

module.exports = router;
