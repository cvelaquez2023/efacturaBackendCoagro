// Ruteo Supervisor: app movil del perfil Supervisor (en linea, sin handheld). Token de POST /fr/mobile/login
// (Authorization: Bearer <token>) y rol Supervisor. Todo se filtra por su alcance (utils/equipoSupervisor).
// Ver controllers/fr/supervisor.js.

const { Router } = require("express");
const mobileSession = require("../../middleware/mobileSession");
const checkRol = require("../../middleware/rol");
const sinUtilidades = require("../../middleware/sinUtilidades");
const {
  getAlcance,
  getTablero,
  getTableroRuta,
  getFueraProgramacion,
  getPedidosDia,
  pedidoDelEquipo,
} = require("../../controllers/fr/supervisor");

const router = Router();
// Los supervisores no ven costo, ganancia ni margen: se quitan de toda respuesta (middleware/sinUtilidades).
router.use(sinUtilidades);
const soloSupervisor = [mobileSession, checkRol(["Supervisor"])];

router.get("/alcance", soloSupervisor, getAlcance);
router.get("/tablero", soloSupervisor, getTablero);
router.get("/tablero/:ruta", soloSupervisor, getTableroRuta);
router.get("/fueraProgramacion", soloSupervisor, getFueraProgramacion);
router.get("/pedidos", soloSupervisor, getPedidosDia);

// Bandeja de aprobaciones. Detalle/PDF/aprobar reutilizan los controllers de la web despues de
// validar que el documento es de su equipo (controllers/fr/supervisorAprobaciones.js).
const {
  getAprobaciones,
  notaCreditoDelEquipo,
  cotizacionDelEquipo,
  descuentoDelEquipo,
} = require("../../controllers/fr/supervisorAprobaciones");
const { getNotaCredito, aprobarNotaCredito } = require("../../controllers/fr/notaCredito");
const { getPedido } = require("../../controllers/fr/pedido");
const { getCotizacionPdf } = require("../../controllers/fr/cotizacionPdf");

const notaCredito = [...soloSupervisor, notaCreditoDelEquipo];
const cotizacion = [...soloSupervisor, cotizacionDelEquipo];

router.get("/aprobaciones", soloSupervisor, getAprobaciones);
// (Sin recibos: los aprueba otro departamento, no el supervisor.)
router.get("/aprobaciones/notaCredito/:cia/:ruta/:notaCredito", notaCredito, getNotaCredito);
router.put("/aprobaciones/notaCredito/:cia/:ruta/:notaCredito/aprobar", notaCredito, aprobarNotaCredito);
// Cotizaciones: solo consulta (no se aprueban).
router.get("/aprobaciones/cotizacion/:cia/:pedido", cotizacion, getPedido);
router.get("/aprobaciones/cotizacion/:cia/:pedido/pdf", cotizacion, getCotizacionPdf);

// Pedidos y cotizaciones del dia (tarjetas del tablero): detalle y PDF de uno de su equipo.
const pedidoEquipo = [...soloSupervisor, pedidoDelEquipo];
router.get("/pedidos/:cia/:pedido", pedidoEquipo, getPedido);
router.get("/pedidos/:cia/:pedido/pdf", pedidoEquipo, getCotizacionPdf);
// Fase 1b: descuentos sobre el tope (FR_PEDIDO_PENDIENTE). Se aprueban o rechazan.
const {
  getPedidoPendiente,
  putAprobarPedidoPendiente,
  putRechazarPedidoPendiente,
} = require("../../controllers/fr/pedidoPendiente");
const descuento = [...soloSupervisor, descuentoDelEquipo];

router.get("/aprobaciones/descuento/:id", descuento, getPedidoPendiente);
router.put("/aprobaciones/descuento/:id/aprobar", descuento, putAprobarPedidoPendiente);
router.put("/aprobaciones/descuento/:id/rechazar", descuento, putRechazarPedidoPendiente);

// Dispositivos: estado de sincronizacion/version y liberar (reutiliza putLiberarHandheldRt de la web).
const { getDispositivos, handheldDelEquipo } = require("../../controllers/fr/supervisorDispositivos");
const { putLiberarHandheldRt } = require("../../controllers/fr/handheldRt");

router.get("/dispositivos", soloSupervisor, getDispositivos);
router.put("/dispositivos/:handheld/liberar", soloSupervisor, handheldDelEquipo, putLiberarHandheldRt);

// Fase 2 - ventas y rentabilidad por vendedor (facturado en el ERP, solo consulta).
const { getVentas, getVentasVendedor } = require("../../controllers/fr/supervisorVentas");

router.get("/ventas", soloSupervisor, getVentas);
router.get("/ventas/:vendedor", soloSupervisor, getVentasVendedor);

// Fase 2 - mapa y seguimiento de visitas (solo consulta).
const { getMapa, getClientesDesatendidos } = require("../../controllers/fr/supervisorMapa");

router.get("/mapa", soloSupervisor, getMapa);
router.get("/clientesDesatendidos", soloSupervisor, getClientesDesatendidos);

// Fase 2 - alertas calculadas al consultar (umbrales en FR_PARAMETRO_SUPERVISOR).
const { getAlertas } = require("../../controllers/fr/supervisorAlertas");

router.get("/alertas", soloSupervisor, getAlertas);

// Fase 3 - metas del equipo con proyeccion al cierre (solo consulta).
const { getMetas, getMetasVendedor } = require("../../controllers/fr/supervisorMetas");

router.get("/metas", soloSupervisor, getMetas);
router.get("/metas/:vendedor", soloSupervisor, getMetasVendedor);

// Fase 3 - planificacion de rutas: RUTA_CLIENTE (dias/orden), semanas de la ruta, clientes sin ruta y
// reasignacion temporal (FR_RUTA_SEMANA / FR_REASIGNACION_RUTA, docs/fr-planificacion.sql).
const {
  getPlanificacion,
  getPlanificacionRuta,
  putOrdenDia,
  postClienteRuta,
  putMoverCliente,
  deleteClienteRuta,
  putSemanasRuta,
  getClientesSinRuta,
  getReasignaciones,
  postReasignacion,
  putAnularReasignacion,
} = require("../../controllers/fr/supervisorPlanificacion");

router.get("/planificacion", soloSupervisor, getPlanificacion);
router.get("/planificacion/:ruta", soloSupervisor, getPlanificacionRuta);
router.put("/planificacion/:ruta/dia/:dia/orden", soloSupervisor, putOrdenDia);
router.put("/planificacion/:ruta/semanas", soloSupervisor, putSemanasRuta);
router.post("/planificacion/:ruta/cliente", soloSupervisor, postClienteRuta);
router.put("/planificacion/:ruta/cliente/:cliente", soloSupervisor, putMoverCliente);
router.delete("/planificacion/:ruta/cliente/:cliente", soloSupervisor, deleteClienteRuta);
router.get("/clientesSinRuta", soloSupervisor, getClientesSinRuta);
router.get("/reasignaciones", soloSupervisor, getReasignaciones);
router.post("/reasignaciones", soloSupervisor, postReasignacion);
router.put("/reasignaciones/:id/anular", soloSupervisor, putAnularReasignacion);

// Fase 3 - efectividad de promociones y descuentos (calculado al vuelo sobre los pedidos, sin tablas nuevas).
const { getPromociones, getPromocionEfectividad } = require("../../controllers/fr/supervisorPromociones");

router.get("/promociones", soloSupervisor, getPromociones);
router.get("/promociones/:id", soloSupervisor, getPromocionEfectividad);

module.exports = router;
