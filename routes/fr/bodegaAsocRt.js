const express = require("express");

const {
  getBodegasAsocRt,
  getBodegaAsocRt,
  postBodegaAsocRt,
  putBodegaAsocRt,
  putRestablecerBodegaAsocRt,
  deleteBodegaAsocRt,
} = require("../../controllers/fr/bodegaAsocRt");

const router = express.Router();
const authMiddleware = require("../../middleware/session");
const checkRol = require("../../middleware/rol");

router.get("/", authMiddleware, checkRol(["Admin", "Fr", "Supervisor"]), getBodegasAsocRt);
router.get("/:bodega", authMiddleware, checkRol(["Admin", "Fr", "Supervisor"]), getBodegaAsocRt);
router.post("/", authMiddleware, checkRol(["Admin", "Fr", "Supervisor"]), postBodegaAsocRt);
router.put("/:bodega/restablecer", authMiddleware, checkRol(["Admin", "Fr", "Supervisor"]), putRestablecerBodegaAsocRt);
router.put("/:bodega", authMiddleware, checkRol(["Admin", "Fr", "Supervisor"]), putBodegaAsocRt);
router.delete("/:bodega", authMiddleware, checkRol(["Admin", "Fr", "Supervisor"]), deleteBodegaAsocRt);

module.exports = router;
