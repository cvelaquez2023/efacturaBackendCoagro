const express = require("express");

const {
  getRutasRt,
  getRutaRt,
  postRutaRt,
  putRutaRt,
  deleteRutaRt,
} = require("../../controllers/fr/rutaRt");

const router = express.Router();
const authMiddleware = require("../../middleware/session");
const checkRol = require("../../middleware/rol");

router.get("/", authMiddleware, checkRol(["Admin", "Fr", "Supervisor"]), getRutasRt);
router.get("/:ruta", authMiddleware, checkRol(["Admin", "Fr", "Supervisor"]), getRutaRt);
router.post("/", authMiddleware, checkRol(["Admin", "Fr", "Supervisor"]), postRutaRt);
router.put("/:ruta", authMiddleware, checkRol(["Admin", "Fr", "Supervisor"]), putRutaRt);
router.delete("/:ruta", authMiddleware, checkRol(["Admin", "Fr", "Supervisor"]), deleteRutaRt);

module.exports = router;
