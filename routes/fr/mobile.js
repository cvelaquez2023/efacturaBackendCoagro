// App movil (handheld).
// Sin sesion:   POST /fr/mobile/registro, POST /fr/mobile/login
// Con sesion:   GET  /fr/mobile/sesion, GET /fr/mobile/dte/:dte/pdf,
//               GET /fr/mobile/cotizacion/:cia/:pedido/pdf,
//               GET /fr/mobile/recibo/:numDep/pdf[?ctaBco=&numDoc=],
//               POST|GET /fr/mobile/recibo/:numDep/comprobante[?ctaBco=],
//               GET /fr/mobile/fichaArticulo, GET /fr/mobile/fichaArticulo/:articulo/pdf
//               (token movil + rol RUTA)

const { Router } = require("express");
const mobileSession = require("../../middleware/mobileSession");
const checkRol = require("../../middleware/rol");
const conHandheld = require("../../middleware/conHandheld");
const { postRegistro, postLogin, getSesion } = require("../../controllers/fr/mobile");
const { getDtePdf } = require("../../controllers/fr/mobileDte");
const { getCotizacionPdfMovil } = require("../../controllers/fr/cotizacionPdf");
const { getReciboPdfMovil } = require("../../controllers/fr/reciboPdf");
const { postComprobanteMovil, getComprobanteMovil } = require("../../controllers/fr/depositoComprobante");
const subirComprobante = require("../../middleware/subirComprobante");
const {
  getFichasArticuloMovil,
  getFichaArticuloPdf,
} = require("../../controllers/fr/fichaArticulo");

const router = Router();
// DEMO (temporal): tambien el Supervisor con handheld ("Ver como vendedor"); ver middleware/conHandheld.
const soloRuta = [mobileSession, checkRol(["RUTA", "Supervisor"]), conHandheld];
// /sesion tambien la usa el Supervisor (login sin handheld) para revalidar el token y leer su rol.
const rutaOSupervisor = [mobileSession, checkRol(["RUTA", "Supervisor"])];

router.post("/registro", postRegistro);
router.post("/login", postLogin);
router.get("/sesion", ...rutaOSupervisor, getSesion);
router.get("/dte/:dte/pdf", ...soloRuta, getDtePdf);
router.get("/cotizacion/:cia/:pedido/pdf", ...soloRuta, getCotizacionPdfMovil);
router.get("/recibo/:numDep/pdf", ...soloRuta, getReciboPdfMovil);
router.post("/recibo/:numDep/comprobante", ...soloRuta, subirComprobante("archivo"), postComprobanteMovil);
router.get("/recibo/:numDep/comprobante", ...soloRuta, getComprobanteMovil);
router.get("/fichaArticulo", ...soloRuta, getFichasArticuloMovil);
router.get("/fichaArticulo/:articulo/pdf", ...soloRuta, getFichaArticuloPdf);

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
