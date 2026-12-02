const express = require("express");

const { getClientesTipo, getClienteTipo, putClienteTipo } = require("../../controllers/fr/clienteTipo");

const router = express.Router();
const authMiddleware = require("../../middleware/session");
const checkRol = require("../../middleware/rol");

router.get("/", authMiddleware, checkRol(["Admin", "Fr", "Supervisor"]), getClientesTipo);
router.get("/:codClt", authMiddleware, checkRol(["Admin", "Fr", "Supervisor"]), getClienteTipo);
router.put("/:codClt", authMiddleware, checkRol(["Admin", "Fr", "Supervisor"]), putClienteTipo);

module.exports = router;
