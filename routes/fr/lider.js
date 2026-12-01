const express = require("express");

const {
  getLideres,
  getLider,
  postLider,
  putLider,
  deleteLider,
} = require("../../controllers/fr/lider");

const router = express.Router();
const authMiddleware = require("../../middleware/session");
const checkRol = require("../../middleware/rol");

router.get("/", authMiddleware, checkRol(["Admin", "Fr", "Supervisor"]), getLideres);
router.get("/:id", authMiddleware, checkRol(["Admin", "Fr", "Supervisor"]), getLider);
router.post("/", authMiddleware, checkRol(["Admin", "Fr", "Supervisor"]), postLider);
router.put("/:id", authMiddleware, checkRol(["Admin", "Fr", "Supervisor"]), putLider);
router.delete("/:id", authMiddleware, checkRol(["Admin", "Fr", "Supervisor"]), deleteLider);

module.exports = router;
