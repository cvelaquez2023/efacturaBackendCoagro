const express = require("express");

const {
  getDocumentosGenerados,
  getDocumentosNoCargados,
  getLiquidacionAgente,
} = require("../../controllers/fr/reporteDocumento");

const router = express.Router();
const authMiddleware = require("../../middleware/session");
const checkRol = require("../../middleware/rol");

router.get("/documentosGenerados", authMiddleware, checkRol(["Admin", "Fr", "Supervisor"]), getDocumentosGenerados);
router.get("/documentosNoCargados", authMiddleware, checkRol(["Admin", "Fr", "Supervisor"]), getDocumentosNoCargados);
router.get("/liquidacionAgente", authMiddleware, checkRol(["Admin", "Fr", "Supervisor"]), getLiquidacionAgente);

module.exports = router;
