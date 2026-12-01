const express = require("express");

const {
  getLineasNegocio,
  getLineaNegocio,
  postLineaNegocio,
  putLineaNegocio,
  deleteLineaNegocio,
} = require("../../controllers/fr/lineaNegocio");

const router = express.Router();
const authMiddleware = require("../../middleware/session");
const checkRol = require("../../middleware/rol");

router.get("/", authMiddleware, checkRol(["Admin", "Fr", "Supervisor"]), getLineasNegocio);
router.get("/:id", authMiddleware, checkRol(["Admin", "Fr", "Supervisor"]), getLineaNegocio);
router.post("/", authMiddleware, checkRol(["Admin", "Fr", "Supervisor"]), postLineaNegocio);
router.put("/:id", authMiddleware, checkRol(["Admin", "Fr", "Supervisor"]), putLineaNegocio);
router.delete("/:id", authMiddleware, checkRol(["Admin", "Fr", "Supervisor"]), deleteLineaNegocio);

module.exports = router;
