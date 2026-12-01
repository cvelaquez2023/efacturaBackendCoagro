const express = require("express");

const {
  getArticulosRt,
  getArticuloRt,
  postArticuloRt,
  putArticuloRt,
  deleteArticuloRt,
} = require("../../controllers/fr/articuloRt");

const router = express.Router();

const authMiddleware = require("../../middleware/session");
const checkRol = require("../../middleware/rol");

router.get("/", authMiddleware, checkRol(["Admin", "Fr", "Supervisor"]), getArticulosRt);
router.get("/:articulo", authMiddleware, checkRol(["Admin", "Fr", "Supervisor"]), getArticuloRt);
router.post("/", authMiddleware, checkRol(["Admin", "Fr", "Supervisor"]), postArticuloRt);
router.put("/:articulo", authMiddleware, checkRol(["Admin", "Fr", "Supervisor"]), putArticuloRt);
router.delete("/:articulo", authMiddleware, checkRol(["Admin", "Fr", "Supervisor"]), deleteArticuloRt);

module.exports = router;
