// Fase 1b: pedidos/cotizaciones con descuento sobre el tope pendientes de aprobacion (web).
// Ver controllers/fr/pedidoPendiente.js. La app del Supervisor usa los mismos handlers en
// /fr/supervisor/aprobaciones/descuento/:id (filtrado por su equipo).

const express = require("express");
const {
  getPedidosPendientes,
  getPedidoPendiente,
  putAprobarPedidoPendiente,
  putRechazarPedidoPendiente,
} = require("../../controllers/fr/pedidoPendiente");

const router = express.Router();
const authMiddleware = require("../../middleware/session");
const checkRol = require("../../middleware/rol");

const acceso = [authMiddleware, checkRol(["Admin", "Supervisor"])];

router.get("/", acceso, getPedidosPendientes);
router.get("/:id", acceso, getPedidoPendiente);
router.put("/:id/aprobar", acceso, putAprobarPedidoPendiente);
router.put("/:id/rechazar", acceso, putRechazarPedidoPendiente);

module.exports = router;
