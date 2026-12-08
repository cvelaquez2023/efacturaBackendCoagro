// Estado de sincronizacion de las handhelds (ver controllers/fr/handheldEstado.js). Solo lectura.
const express = require("express");
const { getHandheldsEstado } = require("../../controllers/fr/handheldEstado");

const router = express.Router();
const authMiddleware = require("../../middleware/session");
const checkRol = require("../../middleware/rol");

router.get("/", authMiddleware, checkRol(["Admin", "Supervisor"]), getHandheldsEstado);

module.exports = router;
