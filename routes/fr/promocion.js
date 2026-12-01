const express = require("express");

const {
  getPromociones,
  getPromocion,
  postPromocion,
  putPromocion,
  deletePromocion,
} = require("../../controllers/fr/promocion");

const router = express.Router();
const authMiddleware = require("../../middleware/session");
const checkRol = require("../../middleware/rol");

router.get("/", authMiddleware, checkRol(["Admin", "Fr", "Supervisor"]), getPromociones);
router.get("/:id", authMiddleware, checkRol(["Admin", "Fr", "Supervisor"]), getPromocion);
router.post("/", authMiddleware, checkRol(["Admin", "Fr", "Supervisor"]), postPromocion);
router.put("/:id", authMiddleware, checkRol(["Admin", "Fr", "Supervisor"]), putPromocion);
router.delete("/:id", authMiddleware, checkRol(["Admin", "Fr", "Supervisor"]), deletePromocion);

module.exports = router;
