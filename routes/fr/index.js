const express = require("express");
const authMiddleware = require("../../middleware/session");
const checkRol = require("../../middleware/rol");

const router = express.Router();

// App movil: registro/login sin sesion; la sync exige el token movil (rol RUTA).
router.use("/mobile", require("./mobile"));
router.use("/sync", require("./sync"));
// App del Supervisor (token movil, rol Supervisor, filtrado por su equipo).
router.use("/supervisor", require("./supervisor"));
// Todos los endpoints de facturacion de rutas (rutas, metas, promociones, etc.):
// Admin y Supervisor tienen el mismo acceso. RUTA solo entra por /mobile y /sync.
router.use(authMiddleware, checkRol(["Admin", "Supervisor"]));

router.use("/usuarioMovil", require("./usuarioMovil"));
router.use("/visita", require("./visita"));
router.use("/efectividadVisita", require("./efectividadVisita"));
router.use("/reporteVisita", require("./reporteVisita"));
router.use("/reporte", require("./reporte"));
router.use("/pedido", require("./pedido"));
router.use("/pedidoPendiente", require("./pedidoPendiente"));
router.use("/notaCredito", require("./notaCredito"));
router.use("/inventarioCliente", require("./inventarioCliente"));
router.use("/globalesRuteo", require("./globalesRuteo"));
router.use("/grupoArticuloRt", require("./grupoArticuloRt"));
router.use("/handheldRt", require("./handheldRt"));
router.use("/rutaRt", require("./rutaRt"));
router.use("/clienteRt", require("./clienteRt"));
router.use("/clientePotencial", require("./clientePotencial"));
router.use("/articuloRt", require("./articuloRt"));
router.use("/clienteErp", require("./clienteErp"));
router.use("/facturaErp", require("./facturaErp"));
router.use("/articuloErp", require("./articuloErp"));
router.use("/fichaArticulo", require("./fichaArticulo"));
router.use("/grupoArtAsocRt", require("./grupoArtAsocRt"));
router.use("/vendedorErp", require("./vendedorErp"));
router.use("/agenteRt", require("./agenteRt"));
router.use("/bodegaErp", require("./bodegaErp"));
router.use("/bodegaRt", require("./bodegaRt"));
router.use("/bodegaAsocRt", require("./bodegaAsocRt"));
router.use("/consecutivoCiErp", require("./consecutivoCiErp"));
router.use("/clienteAsocRt", require("./clienteAsocRt"));
router.use("/agenteAsocRt", require("./agenteAsocRt"));
router.use("/rutaAsignadaRt", require("./rutaAsignadaRt"));
router.use("/rutaCliente", require("./rutaCliente"));
router.use("/rutaConsecutRt", require("./rutaConsecutRt"));
router.use("/fleteRuta", require("./fleteRuta"));
router.use("/carga", require("./carga"));
router.use("/configHh", require("./configHh"));
router.use("/clienteUbicacion", require("./clienteUbicacion"));
router.use("/deposito", require("./deposito"));
router.use("/lineaNegocio", require("./lineaNegocio"));
router.use("/lider", require("./lider"));
router.use("/proveedorMeta", require("./proveedorMeta"));
router.use("/metaVentaProducto", require("./metaVentaProducto"));
router.use("/condicionCliente", require("./condicionCliente"));
router.use("/tipoCliente", require("./tipoCliente"));
router.use("/clienteTipo", require("./clienteTipo"));
router.use("/promocion", require("./promocion"));
router.use("/precioVigente", require("./precioVigente"));
router.use("/lineaArticulo", require("./lineaArticulo"));
router.use("/descuentoCliart", require("./descuentoCliart"));
router.use("/descuentoNivel", require("./descuentoNivel"));
router.use("/bonificacionCliart", require("./bonificacionCliart"));
router.use("/bonificacionNivel", require("./bonificacionNivel"));
router.use("/promocional", require("./promocional"));
router.use("/equipo", require("./equipo"));
router.use("/handheldEstado", require("./handheldEstado"));


module.exports = router;
