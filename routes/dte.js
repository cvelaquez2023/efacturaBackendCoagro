const express = require("express");
const {
  postDteProveedor,
  getDteProveedor,
  putDteProveedor,
  deleteDteProveedor,
  cargarCPSoftland,
  getCargaCPSoftland,
  getDteCliente,
  getDteObservaciones,
  getDteDescargarPdf,
  getCliente,
  getProveedor,
  getConsecutivo,
  putConsecutivo,
} = require("../controllers/dte");
const authMiddleware = require("../middleware/session");
const checkRol = require("../middleware/rol");
const router = express.Router();

router.get("/", authMiddleware, checkRol(["User", "Admin", "Supervisor"]), getDteProveedor);
router.get(
  "/cliente/:fechaI/:fechaF",
  authMiddleware,
  checkRol(["User", "Admin","FAC","Supervisor"]),
  getDteCliente
);
router.get(
  "/proveedor/:ano/:mes/:tipo",
  authMiddleware,
  checkRol(["User", "Admin", "Supervisor"]),
  getProveedor
);
router.delete(
  "/proveedor/:id",
  authMiddleware,
  checkRol(["User", "Admin", "Supervisor"]),
  deleteDteProveedor
);
router.get("/observaciones/:dteId", getDteObservaciones);
router.get("/cp/:id", authMiddleware, checkRol(["User", "Admin", "Supervisor"]), getCargaCPSoftland);
router.get("/:id", getDteProveedor);
router.put("/:id2/:id3", putDteProveedor);
router.post("/", authMiddleware, checkRol(["User", "Admin", "Supervisor"]), postDteProveedor);
router.post("/cp/",authMiddleware,checkRol(["User", "Admin", "Supervisor"]), cargarCPSoftland);
router.get("/descargar/:dte", authMiddleware,checkRol(["User", "Admin","FAC","Supervisor"]), getDteDescargarPdf);
router.get("/clientes/:dte", authMiddleware,checkRol(["User", "Admin","FAC","Supervisor"]), getCliente);
router.get("/consecutivo/:consecutivo", authMiddleware,checkRol(["User", "Admin", "Supervisor"]), getConsecutivo);
router.post("/consUpdate/:consecutivo",authMiddleware,
  checkRol(["User", "Admin", "Supervisor"]), putConsecutivo);

module.exports = router;
