const express = require("express");

const {
  getVendedoresErp,
  getVendedorErp,
} = require("../../controllers/fr/vendedorErp");

const router = express.Router();
const authMiddleware = require("../../middleware/session");
const checkRol = require("../../middleware/rol");

router.get("/", authMiddleware, checkRol(["Admin", "Fr", "Supervisor"]), getVendedoresErp);
router.get("/:vendedor", authMiddleware, checkRol(["Admin", "Fr", "Supervisor"]), getVendedorErp);

module.exports = router;
