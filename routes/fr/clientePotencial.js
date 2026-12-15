const express = require("express");

const {
  getClientesPotenciales,
  getClientePotencial,
  putConvertirClientePotencial,
  deleteClientePotencial,
} = require("../../controllers/fr/clientePotencial");

const router = express.Router();
const authMiddleware = require("../../middleware/session");
const checkRol = require("../../middleware/rol");

const ROLES = ["Admin", "Fr", "Supervisor"];
router.get("/", authMiddleware, checkRol(ROLES), getClientesPotenciales);
router.get("/:codClt", authMiddleware, checkRol(ROLES), getClientePotencial);
router.put("/:codClt/convertir", authMiddleware, checkRol(ROLES), putConvertirClientePotencial);
router.delete("/:codClt", authMiddleware, checkRol(ROLES), deleteClientePotencial);

module.exports = router;
