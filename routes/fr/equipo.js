// Equipos de venta del Ruteo Supervisor (ver controllers/fr/equipo.js y docs/fr-equipo-supervisor.sql).
// Las rutas fijas (/supervisores, /asignaciones, /vendedor/:asignacionId) van antes de /:id.
const express = require("express");

const {
  getEquipos,
  getSupervisoresDisponibles,
  getAsignaciones,
  getEquipo,
  postEquipo,
  putEquipo,
  deleteEquipo,
  postSupervisor,
  deleteSupervisor,
  postVendedor,
  putVendedor,
  deleteVendedor,
} = require("../../controllers/fr/equipo");

const router = express.Router();
const authMiddleware = require("../../middleware/session");
const checkRol = require("../../middleware/rol");

const acceso = [authMiddleware, checkRol(["Admin", "Supervisor"])];

router.get("/", ...acceso, getEquipos);
router.get("/supervisores", ...acceso, getSupervisoresDisponibles);
router.get("/asignaciones", ...acceso, getAsignaciones);
router.put("/vendedor/:asignacionId", ...acceso, putVendedor);
router.delete("/vendedor/:asignacionId", ...acceso, deleteVendedor);
router.get("/:id", ...acceso, getEquipo);
router.post("/", ...acceso, postEquipo);
router.put("/:id", ...acceso, putEquipo);
router.delete("/:id", ...acceso, deleteEquipo);
router.post("/:id/supervisor", ...acceso, postSupervisor);
router.delete("/:id/supervisor/:usuarioId", ...acceso, deleteSupervisor);
router.post("/:id/vendedor", ...acceso, postVendedor);

module.exports = router;
