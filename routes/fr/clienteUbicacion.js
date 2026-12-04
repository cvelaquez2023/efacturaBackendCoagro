const express = require("express");

const {
  getClientesUbicacion,
  getClienteUbicacion,
  postClienteUbicacion,
  putClienteUbicacion,
} = require("../../controllers/fr/clienteUbicacion");

const router = express.Router();
const authMiddleware = require("../../middleware/session");
const checkRol = require("../../middleware/rol");

router.get("/", authMiddleware, checkRol(["Admin", "Fr", "Supervisor"]), getClientesUbicacion);
router.get("/:ruta/:cliente", authMiddleware, checkRol(["Admin", "Fr", "Supervisor"]), getClienteUbicacion);
router.post("/", authMiddleware, checkRol(["Admin", "Fr", "Supervisor"]), postClienteUbicacion);
router.put("/:ruta/:cliente", authMiddleware, checkRol(["Admin", "Fr", "Supervisor"]), putClienteUbicacion);

module.exports = router;
