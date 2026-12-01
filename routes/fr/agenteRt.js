const express = require("express");

const {
  getAgentesRt,
  getAgenteRt,
  postAgenteRt,
  putAgenteRt,
  deleteAgenteRt,
} = require("../../controllers/fr/agenteRt");

const router = express.Router();
const authMiddleware = require("../../middleware/session");
const checkRol = require("../../middleware/rol");

router.get("/", authMiddleware, checkRol(["Admin", "Fr", "Supervisor"]), getAgentesRt);
router.get("/:agente", authMiddleware, checkRol(["Admin", "Fr", "Supervisor"]), getAgenteRt);
router.post("/", authMiddleware, checkRol(["Admin", "Fr", "Supervisor"]), postAgenteRt);
router.put("/:agente", authMiddleware, checkRol(["Admin", "Fr", "Supervisor"]), putAgenteRt);
router.delete("/:agente", authMiddleware, checkRol(["Admin", "Fr", "Supervisor"]), deleteAgenteRt);

module.exports = router;
