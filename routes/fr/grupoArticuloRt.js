const express = require("express");

const {
  getGruposArticuloRt,
  getGrupoArticuloRt,
  postGrupoArticuloRt,
  putGrupoArticuloRt,
  deleteGrupoArticuloRt,
} = require("../../controllers/fr/grupoArticuloRt");

const router = express.Router();
const authMiddleware = require("../../middleware/session");
const checkRol = require("../../middleware/rol");

router.get("/", authMiddleware, checkRol(["Admin", "Fr", "Supervisor"]), getGruposArticuloRt);
router.get("/:grupoArticulo", authMiddleware, checkRol(["Admin", "Fr", "Supervisor"]), getGrupoArticuloRt);
router.post("/", authMiddleware, checkRol(["Admin", "Fr", "Supervisor"]), postGrupoArticuloRt);
router.put("/:grupoArticulo", authMiddleware, checkRol(["Admin", "Fr", "Supervisor"]), putGrupoArticuloRt);
router.delete("/:grupoArticulo", authMiddleware, checkRol(["Admin", "Fr", "Supervisor"]), deleteGrupoArticuloRt);

module.exports = router;
