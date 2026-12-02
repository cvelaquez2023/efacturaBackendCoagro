const express = require("express");

const {
  getTiposCliente,
  getTipoCliente,
  postTipoCliente,
  putTipoCliente,
  deleteTipoCliente,
} = require("../../controllers/fr/tipoCliente");

const router = express.Router();
const authMiddleware = require("../../middleware/session");
const checkRol = require("../../middleware/rol");

router.get("/", authMiddleware, checkRol(["Admin", "Fr", "Supervisor"]), getTiposCliente);
router.get("/:codigo", authMiddleware, checkRol(["Admin", "Fr", "Supervisor"]), getTipoCliente);
router.post("/", authMiddleware, checkRol(["Admin", "Fr", "Supervisor"]), postTipoCliente);
router.put("/:codigo", authMiddleware, checkRol(["Admin", "Fr", "Supervisor"]), putTipoCliente);
router.delete("/:codigo", authMiddleware, checkRol(["Admin", "Fr", "Supervisor"]), deleteTipoCliente);

module.exports = router;
