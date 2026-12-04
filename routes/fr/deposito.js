const express = require("express");

const { getDepositos, getDeposito, getDocumentosPagados, aprobarDeposito } = require("../../controllers/fr/deposito");
const { getReciboPdf } = require("../../controllers/fr/reciboPdf");
const { getComprobante } = require("../../controllers/fr/depositoComprobante");

const router = express.Router();
const authMiddleware = require("../../middleware/session");
const checkRol = require("../../middleware/rol");

router.get("/", authMiddleware, checkRol(["Admin", "Fr", "Supervisor"]), getDepositos);
// Antes de /:consecDep para que "documentos" no se tome como consecutivo.
router.get("/documentos", authMiddleware, checkRol(["Admin", "Fr", "Supervisor"]), getDocumentosPagados);
router.get("/:consecDep/pdf", authMiddleware, checkRol(["Admin", "Fr", "Supervisor"]), getReciboPdf);
router.get("/:consecDep/comprobante", authMiddleware, checkRol(["Admin", "Fr", "Supervisor"]), getComprobante);
router.put("/:consecDep/aprobar", authMiddleware, checkRol(["Admin", "Fr", "Supervisor"]), aprobarDeposito);
router.get("/:consecDep", authMiddleware, checkRol(["Admin", "Fr", "Supervisor"]), getDeposito);

module.exports = router;
