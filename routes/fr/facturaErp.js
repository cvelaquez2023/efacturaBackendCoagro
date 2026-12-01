// Facturas del ERP (CINCOH.FACTURA, TIPO_DOCUMENTO 'F'), solo consulta. Ver controllers/fr/facturaErp.js.
const express = require("express");

const { getFacturasErp, getFacturaErp } = require("../../controllers/fr/facturaErp");

const router = express.Router();
const authMiddleware = require("../../middleware/session");
const checkRol = require("../../middleware/rol");

router.get("/", authMiddleware, checkRol(["Admin", "Fr", "Supervisor"]), getFacturasErp);
router.get("/:factura", authMiddleware, checkRol(["Admin", "Fr", "Supervisor"]), getFacturaErp);

module.exports = router;
