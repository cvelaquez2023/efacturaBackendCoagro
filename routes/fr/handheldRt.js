const express = require("express");

const {
  getHandheldsRt,
  getHandheldRt,
  postHandheldRt,
  putHandheldRt,
  deleteHandheldRt,
  putLiberarHandheldRt,
} = require("../../controllers/fr/handheldRt");

const router = express.Router();

const authMiddleware = require("../../middleware/session");
const checkRol = require("../../middleware/rol");

router.get("/", authMiddleware, checkRol(["Admin", "Fr", "Supervisor"]), getHandheldsRt);
router.get("/:handheld", authMiddleware, checkRol(["Admin", "Fr", "Supervisor"]), getHandheldRt);
router.post("/", authMiddleware, checkRol(["Admin", "Fr", "Supervisor"]), postHandheldRt);
router.put("/:handheld/liberar", authMiddleware, checkRol(["Admin", "Fr", "Supervisor"]), putLiberarHandheldRt);
router.put("/:handheld", authMiddleware, checkRol(["Admin", "Fr", "Supervisor"]), putHandheldRt);
router.delete("/:handheld", authMiddleware, checkRol(["Admin", "Fr", "Supervisor"]), deleteHandheldRt);

module.exports = router;
