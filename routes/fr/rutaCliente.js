const express = require("express");

const {
  getRutasCliente,
  getRutaCliente,
  postRutaCliente,
  putRutaCliente,
  deleteRutaCliente,
} = require("../../controllers/fr/rutaCliente");

const router = express.Router();

const authMiddleware = require("../../middleware/session");
const checkRol = require("../../middleware/rol");

router.get("/", authMiddleware, checkRol(["Admin", "Fr", "Supervisor"]), getRutasCliente);
router.get("/:ruta/:cliente/:dia", authMiddleware, checkRol(["Admin", "Fr", "Supervisor"]), getRutaCliente);
router.post("/", authMiddleware, checkRol(["Admin", "Fr", "Supervisor"]), postRutaCliente);
router.put("/:ruta/:cliente/:dia", authMiddleware, checkRol(["Admin", "Fr", "Supervisor"]), putRutaCliente);
router.delete("/:ruta/:cliente/:dia", authMiddleware, checkRol(["Admin", "Fr", "Supervisor"]), deleteRutaCliente);

module.exports = router;
