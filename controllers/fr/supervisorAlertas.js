//
// Ruteo Supervisor - alertas (Fase 2). Se CALCULAN al consultar (no hay tabla FR_ALERTA): nunca quedan
// desactualizadas, pero no hay "leida" ni push. Umbrales: utils/parametrosSupervisor
// (FR_PARAMETRO_SUPERVISOR, con valores por defecto). Reutiliza los calculos de dispositivos, ventas y mapa.
//
// GET /fr/supervisor/alertas?prioridad=ALTA|MEDIA|BAJA&tipo=&vendedor=&refrescar=1
//   Tipos:
//   - SIN_SINCRONIZAR (ALTA): handheld activa de su equipo sin contacto en mas de HORAS_SIN_SINCRONIZAR,
//     solo dentro del horario laboral (HORA_INICIO_LABORAL..HORA_FIN_LABORAL). Las horas se cuentan desde
//     el ultimo contacto o desde el inicio del horario de hoy (lo mas reciente): a las 7:30 no alerta por
//     lo de ayer.
//   - DESCUENTO_SOBRE_TOPE (ALTA): pedido/cotizacion de sus rutas esperando aprobacion de descuento
//     (FR_PEDIDO_PENDIENTE ESTADO 'P', Fase 1b). Una por documento; valor = exceso en dinero.
//   - MARGEN_BAJO (ALTA): vendedor con margen del mes (facturado ERP, 1ro a hoy) < MARGEN_MINIMO.
//   - META_EN_RIESGO (MEDIA): vendedor con cumplimiento de metas PROYECTADO al cierre del mes en curso
//     menor a PORC_META_RIESGO (estado ROJO de /supervisor/metas). Solo desde el dia habil
//     MIN_HABILES_META del mes (al inicio la proyeccion no dice nada).
//   - FUERA_UBICACION (MEDIA): visita de hoy a mas de METROS_FUERA_UBICACION de la ubicacion del cliente.
//   - CLIENTE_DESATENDIDO (MEDIA): UNA por vendedor con el numero de clientes sin visita en mas de
//     DIAS_CLIENTE_DESATENDIDO dias (o nunca visitados); el detalle esta en /clientesDesatendidos.
//   - VERSION_DESACTUALIZADA (BAJA): handheld con VERSION_APP menor a la version publicada.
//   Cada alerta: { id, tipo, prioridad, titulo, detalle, VENDEDOR, RUTA, HANDHELD, CLIENTE, valor, umbral,
//   fecha, accion: { modulo, params } } (accion = a que pantalla llevar al tocarla).
//   Cache de 2 min por supervisor (refrescar=1 la ignora). Si una fuente falla, las demas salen igual y
//   el nombre de la fallida va en fuentesConError.

const { QueryTypes } = require("sequelize");
const { sequelize } = require("../../config/mssql");
const { alcanceSupervisor } = require("../../utils/equipoSupervisor");
const { parametrosSupervisor } = require("../../utils/parametrosSupervisor");
const { estadoHandhelds } = require("../../utils/estadoHandheld");
const { compararVersion, versionPublicada } = require("./supervisorDispositivos");
const { resolverPeriodo, intervalosDe, agregadosPorVendedor, metricas } = require("./supervisorVentas");
const { datosMapa, datosDesatendidos } = require("./supervisorMapa");
const { resolverMes, vendedoresDelMes, calcular: calcularMetas } = require("./supervisorMetas");
const MIN_HABILES_META = 5;
const { tieneTablaPendiente, TABLA: TABLA_PENDIENTE, TABLA_LINEA: TABLA_PENDIENTE_LINEA } = require("../../utils/pedidoPendiente");

const txt = (v) => (v === undefined || v === null ? "" : String(v).trim());
const fallo = (res, mensaje) => res.send({ result: {}, success: false, errors: [mensaje] });
const PRIORIDADES = ["ALTA", "MEDIA", "BAJA"];
const TIPOS = ["SIN_SINCRONIZAR", "DESCUENTO_SOBRE_TOPE", "MARGEN_BAJO", "META_EN_RIESGO", "FUERA_UBICACION", "CLIENTE_DESATENDIDO", "VERSION_DESACTUALIZADA"];
const CACHE_MS = 2 * 60 * 1000;
const cache = new Map(); // usuarioId -> { hasta, data }

// 'YYYY-MM-DD HH:MM:SS' -> ms (misma zona para todas: solo se restan).
const ms = (s) => Date.parse(`${s.replace(" ", "T")}Z`);
const horasTexto = (h) => (h >= 24 ? `${Math.floor(h / 24)} d ${Math.round(h % 24)} h` : `${Math.round(h * 10) / 10} h`);
const pad = (n) => String(n).padStart(2, "0");

const alertasSincronizacion = async (alcance, param, ahora) => {
  const hora = Number(ahora.slice(11, 13)) + Number(ahora.slice(14, 16)) / 60;
  if (hora < param.HORA_INICIO_LABORAL || hora >= param.HORA_FIN_LABORAL) return [];
  if (!alcance.handhelds.length) return [];

  const [activas, estados] = await Promise.all([
    sequelize.query(
      `SELECT LTRIM(RTRIM(HANDHELD)) AS HANDHELD, LTRIM(RTRIM(DESCRIPCION)) AS DESCRIPCION
         FROM COAGRO2.erpadmin.HANDHELD_RT WHERE HANDHELD IN (:hh) AND ISNULL(ESTADO, 'A') = 'A'`,
      { replacements: { hh: alcance.handhelds }, type: QueryTypes.SELECT }
    ),
    estadoHandhelds(alcance.handhelds),
  ]);
  const inicioHoy = `${ahora.slice(0, 10)} ${pad(Math.floor(param.HORA_INICIO_LABORAL))}:00:00`;
  const alertas = [];
  for (const h of activas) {
    const e = estados.get(h.HANDHELD) || {};
    const referencia = e.ULT_CONTACTO && e.ULT_CONTACTO > inicioHoy ? e.ULT_CONTACTO : inicioHoy;
    const horas = (ms(ahora) - ms(referencia)) / 3600000;
    if (horas <= param.HORAS_SIN_SINCRONIZAR) continue;
    const rutas = alcance.rutas.filter((r) => r.HANDHELD === h.HANDHELD);
    const vendedores = [...new Set(rutas.map((r) => r.VENDEDOR))];
    const desdeContacto = e.ULT_CONTACTO ? (ms(ahora) - ms(e.ULT_CONTACTO)) / 3600000 : null;
    alertas.push({
      tipo: "SIN_SINCRONIZAR",
      prioridad: "ALTA",
      titulo: `${h.HANDHELD} sin sincronizar`,
      detalle: e.ULT_CONTACTO
        ? `Ultimo contacto ${e.ULT_CONTACTO} (hace ${horasTexto(desdeContacto)}). ${h.DESCRIPCION || ""}`.trim()
        : `Nunca ha sincronizado con esta version del servidor. ${h.DESCRIPCION || ""}`.trim(),
      VENDEDOR: vendedores.join(", ") || null,
      RUTA: rutas.map((r) => r.RUTA).join(", ") || null,
      HANDHELD: h.HANDHELD,
      CLIENTE: null,
      valor: desdeContacto === null ? null : Math.round(desdeContacto * 10) / 10,
      umbral: param.HORAS_SIN_SINCRONIZAR,
      fecha: e.ULT_CONTACTO || null,
      accion: { modulo: "dispositivos", params: { handheld: h.HANDHELD } },
    });
  }
  return alertas;
};

const alertasMargen = async (uid, param) => {
  const p = await resolverPeriodo({ periodo: "mes" });
  const alcance = await alcanceSupervisor(uid, { desde: p.desde, hasta: p.hasta });
  const intervalos = intervalosDe(alcance.vendedores, p.desde, p.hasta);
  const { filas } = await agregadosPorVendedor(intervalos);
  const nombres = new Map(alcance.vendedores.map((v) => [v.VENDEDOR.toUpperCase(), v.NOMBRE]));
  const alertas = [];
  for (const [codigo, fila] of filas) {
    const m = metricas(fila);
    if (m.margen === null || m.margen >= param.MARGEN_MINIMO) continue;
    alertas.push({
      tipo: "MARGEN_BAJO",
      prioridad: "ALTA",
      titulo: `Margen bajo: ${codigo}`,
      detalle: `${nombres.get(codigo) || codigo}: margen ${m.margen} % en el mes (minimo ${param.MARGEN_MINIMO} %), venta neta $${m.ventaNeta.toFixed(2)}.`,
      VENDEDOR: codigo,
      RUTA: null,
      HANDHELD: null,
      CLIENTE: null,
      valor: m.margen,
      umbral: param.MARGEN_MINIMO,
      fecha: p.hasta,
      accion: { modulo: "ventas", params: { vendedor: codigo, periodo: "mes" } },
    });
  }
  return alertas;
};

const alertasUbicacion = async (uid, param) => {
  const r = await datosMapa(uid, {});
  if (r.error) throw new Error(r.error);
  const alertas = [];
  for (const v of r.result.vendedores) {
    for (const x of v.visitas.filter((y) => y.estado === "FUERA_UBICACION")) {
      const dist = x.distanciaMetros >= 1000 ? `${Math.round(x.distanciaMetros / 100) / 10} km` : `${x.distanciaMetros} m`;
      alertas.push({
        tipo: "FUERA_UBICACION",
        prioridad: "MEDIA",
        titulo: `Visita fuera de ubicacion: ${x.CLIENTE}`,
        detalle: `${v.VENDEDOR} visito a ${x.NOMBRE || x.CLIENTE} a las ${x.INICIO.slice(11, 16)} a ${dist} de su ubicacion guardada.`,
        VENDEDOR: v.VENDEDOR,
        RUTA: x.RUTA,
        HANDHELD: null,
        CLIENTE: x.CLIENTE,
        valor: x.distanciaMetros,
        umbral: param.METROS_FUERA_UBICACION,
        fecha: x.INICIO,
        accion: { modulo: "mapa", params: { vendedor: v.VENDEDOR, fecha: r.result.fecha } },
      });
    }
  }
  return alertas;
};

const alertasDesatendidos = async (uid, param) => {
  const r = await datosDesatendidos(uid, {});
  if (r.error) throw new Error(r.error);
  const porVendedor = new Map();
  for (const c of r.todos) {
    for (const v of new Set(c.rutas.map((x) => x.VENDEDOR).filter(Boolean))) {
      if (!porVendedor.has(v)) porVendedor.set(v, { total: 0, nunca: 0 });
      const t = porVendedor.get(v);
      t.total += 1;
      if (c.nuncaVisitado) t.nunca += 1;
    }
  }
  return [...porVendedor.entries()].map(([vendedor, t]) => ({
    tipo: "CLIENTE_DESATENDIDO",
    prioridad: "MEDIA",
    titulo: `${t.total} clientes desatendidos: ${vendedor}`,
    detalle: `${t.total} clientes programados de ${vendedor} sin visita en mas de ${param.DIAS_CLIENTE_DESATENDIDO} dias (${t.nunca} nunca visitados).`,
    VENDEDOR: vendedor,
    RUTA: null,
    HANDHELD: null,
    CLIENTE: null,
    valor: t.total,
    umbral: param.DIAS_CLIENTE_DESATENDIDO,
    fecha: null,
    accion: { modulo: "clientesDesatendidos", params: { vendedor } },
  }));
};

const alertasVersion = async (alcance) => {
  if (!alcance.handhelds.length) return [];
  const [publicada, estados] = await Promise.all([versionPublicada(), estadoHandhelds(alcance.handhelds)]);
  if (!publicada) return [];
  const alertas = [];
  for (const hh of alcance.handhelds) {
    const e = estados.get(hh);
    if (!e || !e.VERSION_APP || compararVersion(e.VERSION_APP, publicada) >= 0) continue;
    const rutas = alcance.rutas.filter((r) => r.HANDHELD === hh);
    alertas.push({
      tipo: "VERSION_DESACTUALIZADA",
      prioridad: "BAJA",
      titulo: `${hh} con version anterior`,
      detalle: `Tiene ${e.VERSION_APP}; la publicada es ${publicada}.`,
      VENDEDOR: [...new Set(rutas.map((r) => r.VENDEDOR))].join(", ") || null,
      RUTA: rutas.map((r) => r.RUTA).join(", ") || null,
      HANDHELD: hh,
      CLIENTE: null,
      valor: e.VERSION_APP,
      umbral: publicada,
      fecha: e.ULT_CONTACTO,
      accion: { modulo: "dispositivos", params: { handheld: hh } },
    });
  }
  return alertas;
};

const alertasDescuento = async (alcance) => {
  if (!alcance.codigosRuta.length || !(await tieneTablaPendiente())) return [];
  const filas = await sequelize.query(
    `SELECT P.ID, LTRIM(RTRIM(P.COD_ZON)) AS RUTA, LTRIM(RTRIM(P.NUM_PED)) AS NUM_PED, P.TIP_DOC,
            LTRIM(RTRIM(P.COD_CLT)) AS CLIENTE, CAST(P.EXCESO_MONTO AS float) AS EXCESO,
            CONVERT(varchar(19), P.FECHA_RECIBIDO, 120) AS FECHA,
            (SELECT COUNT(*) FROM ${TABLA_PENDIENTE_LINEA} L WHERE L.ID_PENDIENTE = P.ID) AS LINEAS
       FROM ${TABLA_PENDIENTE} P
      WHERE P.ESTADO = 'P' AND P.COD_ZON IN (:rutas)`,
    { replacements: { rutas: alcance.codigosRuta }, type: QueryTypes.SELECT }
  );
  const rutaDe = new Map(alcance.rutas.map((r) => [r.RUTA.toUpperCase(), r]));
  return filas.map((f) => {
    const r = rutaDe.get(f.RUTA.toUpperCase()) || {};
    return {
      tipo: "DESCUENTO_SOBRE_TOPE",
      prioridad: "ALTA",
      titulo: `${f.TIP_DOC === "C" ? "Cotizacion" : "Pedido"} ${f.NUM_PED} con descuento sobre el tope`,
      detalle: `${f.LINEAS} linea(s) sobre el tope; exceso ${(Math.round(f.EXCESO * 100) / 100).toFixed(2)}. Espera su aprobacion.`,
      VENDEDOR: r.VENDEDOR || null,
      RUTA: f.RUTA,
      HANDHELD: r.HANDHELD || null,
      CLIENTE: f.CLIENTE,
      valor: f.EXCESO,
      umbral: null,
      fecha: f.FECHA,
      accion: { modulo: "aprobaciones", params: { tipo: "descuento", id: f.ID } },
    };
  });
};

const alertasMetas = async (uid, param) => {
  const per = await resolverMes({});
  if (per.habilesTranscurridos < MIN_HABILES_META) return [];
  const { vendedores } = await vendedoresDelMes(uid, per, null);
  const { porVendedor } = await calcularMetas(vendedores, per, param.PORC_META_RIESGO);
  return [...porVendedor.values()]
    .map((x) => x.resumen)
    .filter((v) => v.estado === "ROJO")
    .map((v) => ({
      tipo: "META_EN_RIESGO",
      prioridad: "MEDIA",
      titulo: `${v.NOMBRE || v.VENDEDOR}: meta en riesgo`,
      detalle:
        `Proyecta ${v.cumplimientoProyectado}% de su meta al cierre (lleva ${v.cumplimiento}%); ` +
        `${v.articulosConMinimo} de ${v.articulos} articulos con el minimo.`,
      VENDEDOR: v.VENDEDOR,
      RUTA: null,
      HANDHELD: null,
      CLIENTE: null,
      valor: v.cumplimientoProyectado,
      umbral: param.PORC_META_RIESGO,
      fecha: null,
      accion: { modulo: "metas", params: { vendedor: v.VENDEDOR, anio: per.anio, mes: per.mes } },
    }));
};

const calcularAlertas = async (uid) => {
  const [param, alcance, [{ AHORA }]] = await Promise.all([
    parametrosSupervisor(),
    alcanceSupervisor(uid),
    sequelize.query("SELECT CONVERT(varchar(19), GETDATE(), 120) AS AHORA", { type: QueryTypes.SELECT }),
  ]);
  const fuentes = {
    sincronizacion: () => alertasSincronizacion(alcance, param, AHORA),
    descuento: () => alertasDescuento(alcance),
    margen: () => alertasMargen(uid, param),
    metas: () => alertasMetas(uid, param),
    ubicacion: () => alertasUbicacion(uid, param),
    desatendidos: () => alertasDesatendidos(uid, param),
    version: () => alertasVersion(alcance),
  };
  const nombres = Object.keys(fuentes);
  const resultados = await Promise.allSettled(nombres.map((n) => fuentes[n]()));
  const fuentesConError = [];
  const alertas = [];
  resultados.forEach((r, i) => {
    if (r.status === "fulfilled") alertas.push(...r.value);
    else {
      console.log(`Alertas supervisor: fallo ${nombres[i]}`, r.reason);
      fuentesConError.push(nombres[i]);
    }
  });
  const orden = (a) => PRIORIDADES.indexOf(a.prioridad) * 10 + TIPOS.indexOf(a.tipo);
  alertas.sort((a, b) => orden(a) - orden(b) || txt(b.fecha).localeCompare(txt(a.fecha)));
  alertas.forEach((a) => {
    a.id = `${a.tipo}:${a.HANDHELD || ""}:${a.VENDEDOR || ""}:${a.CLIENTE || ""}:${a.fecha || ""}`;
  });
  return { generado: AHORA, parametros: param, fuentesConError, alertas };
};

// GET /fr/supervisor/alertas
const getAlertas = async (req, res) => {
  try {
    const prioridad = txt(req.query.prioridad).toUpperCase();
    if (prioridad && !PRIORIDADES.includes(prioridad)) {
      return fallo(res, `prioridad debe ser una de: ${PRIORIDADES.join(", ")}`);
    }
    const tipo = txt(req.query.tipo).toUpperCase();
    if (tipo && !TIPOS.includes(tipo)) return fallo(res, `tipo debe ser uno de: ${TIPOS.join(", ")}`);
    const vendedor = txt(req.query.vendedor).toUpperCase();

    const uid = String(req.mobile.usuario.usuario_id);
    let entrada = cache.get(uid);
    const desdeCache = Boolean(entrada && entrada.hasta > Date.now() && req.query.refrescar !== "1");
    if (!desdeCache) {
      entrada = { hasta: Date.now() + CACHE_MS, data: await calcularAlertas(uid) };
      cache.set(uid, entrada);
    }
    const { generado, parametros, fuentesConError, alertas: todas } = entrada.data;
    const alertas = todas.filter(
      (a) =>
        (!prioridad || a.prioridad === prioridad) &&
        (!tipo || a.tipo === tipo) &&
        (!vendedor || txt(a.VENDEDOR).toUpperCase().split(", ").includes(vendedor))
    );
    const contar = (lista) => ({
      total: lista.length,
      ALTA: lista.filter((a) => a.prioridad === "ALTA").length,
      MEDIA: lista.filter((a) => a.prioridad === "MEDIA").length,
      BAJA: lista.filter((a) => a.prioridad === "BAJA").length,
      porTipo: Object.fromEntries(TIPOS.map((t) => [t, lista.filter((a) => a.tipo === t).length])),
    });

    res.send({
      result: {
        generado,
        desdeCache,
        parametros,
        fuentesConError,
        conteo: contar(alertas),
        alertas,
      },
      success: true,
      errors: [],
    });
  } catch (error) {
    console.log(error);
    fallo(res, "Error al calcular las alertas");
  }
};

module.exports = { getAlertas };
