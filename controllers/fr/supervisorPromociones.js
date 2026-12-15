//
// Ruteo Supervisor - efectividad de promociones y descuentos (Fase 3, solo consulta, sin tablas nuevas).
//
// Se calcula al vuelo sobre los pedidos ya guardados (alFAC_ENC_PED TIP_DOC 'F' + alFAC_DET_PED) de las
// rutas de su equipo, por FEC_PED en el periodo. A cada linea se le busca su origen con el MISMO calculo
// que usa POST /fr/sync/enviar (topesDePedidos + calcularBonificacionesPermitidas + filasPromocion de
// controllers/fr/syncEnviar.js), con las fechas del pedido (FEC_PED, HOR_INI, HOR_FIN; sin la de hoy):
//   - 'D' linea vendida con descuento o precio especial: PROMOCION / CONDICION / DESCUENTO_CLIART / CLIENTE,
//     o SIN_ORIGEN si ningun tope la cubre (sobre el tope).
//   - 'B' linea regalada: repartida entre las promociones que la permiten; lo que sobra, SIN_ORIGEN.
// Se usa la configuracion ACTUAL de promociones/condiciones: si una se edito o borro despues del pedido,
// el origen puede salir distinto. Los pedidos pendientes de aprobacion (FR_PEDIDO_PENDIENTE) no cuentan.
//
// Por origen:
//   ventaLista   = MON_TOT + rebaja del precio especial (lo que valdria a precio de lista)
//   descuento    = MON_DSC + rebaja                    ventaNeta = MON_TOT - MON_DSC (sin IVA)
//   costoVendido = cantidad x CINCOH.ARTICULO.COSTO_PROM_LOC de las vendidas; costoRegalado igual de las 'B'
//   ganancia     = ventaNeta - costoVendido - costoRegalado; margen % = ganancia / ventaNeta
// (estimado: costo promedio actual, y el pedido aun puede no facturarse).
//
// GET /fr/supervisor/promociones?periodo=hoy|semana|mes|anio|rango&desde=&hasta=&vendedor=&orden=venta|descuento|regalo|margen
//   totales, promociones[] (FR_PROMOCION) y otrosOrigenes[] (condiciones del cliente, DESCUENTO_CLIART,
//   descuento general del cliente, sin origen).
// GET /fr/supervisor/promociones/:id?(mismo periodo)
//   Una promocion: por vendedor/ruta, por articulo (vendido y regalado) y los ultimos 50 pedidos.
// El calculo de un periodo se guarda 5 min en memoria (?refrescar=1 lo rehace).

const { QueryTypes } = require("sequelize");
const { sequelize } = require("../../config/mssql");
const { alcanceSupervisor } = require("../../utils/equipoSupervisor");
const { resolverPeriodo } = require("./supervisorVentas");
const { topesDePedidos, filasPromocion } = require("./syncEnviar");
const { calcularBonificacionesPermitidas, pedidoConBonificacion } = require("../../utils/bonificacionFr");

const txt = (v) => (v === undefined || v === null ? "" : String(v).trim());
const fallo = (res, mensaje) => res.send({ result: {}, success: false, errors: [mensaje] });
const usuarioId = (req) => req.mobile.usuario.usuario_id;
const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const mismo = (a, b) => txt(a).toUpperCase() === txt(b).toUpperCase();
const ORDENES = { venta: "ventaNeta", descuento: "descuento", regalo: "costoRegalado", margen: "margen" };
const NOMBRE_ORIGEN = {
  CONDICION: "Condicion del cliente",
  DESCUENTO_CLIART: "Descuento cliente/articulo",
  CLIENTE: "Descuento general del cliente",
  SIN_ORIGEN: "Sin origen (sobre el tope o regalo no cubierto)",
};
const CACHE_MS = 5 * 60 * 1000;
const AVISO =
  "Calculado con la configuracion actual de promociones y condiciones; ganancia y margen son estimados (costo promedio)";

const porLotes = async (lista, fn, tam = 1000) => {
  const salida = [];
  for (let i = 0; i < lista.length; i += tam) salida.push(...(await fn(lista.slice(i, i + tam))));
  return salida;
};

// Filas con origen de los pedidos de esas rutas en [desde, hasta] ('YYYY-MM-DD'): lo de filasPromocion +
// FEC_PED, NOM_CLT, DES_ART y COSTO (costo promedio unitario).
const calcularFilas = async (rutas, desde, hasta) => {
  if (!rutas.length) return [];
  const rep = { rutas, desde: desde.replace(/-/g, ""), hasta: hasta.replace(/-/g, "") };
  const filtro = `E.TIP_DOC = 'F' AND E.COD_ZON IN (:rutas)
        AND E.FEC_PED >= CAST(:desde AS datetime) AND E.FEC_PED < DATEADD(day, 1, CAST(:hasta AS datetime))`;
  const [encabezados, detalle] = await Promise.all([
    sequelize.query(
      `SELECT LTRIM(RTRIM(E.COD_CIA)) AS COD_CIA, LTRIM(RTRIM(E.NUM_PED)) AS NUM_PED, LTRIM(RTRIM(E.COD_ZON)) AS COD_ZON,
              LTRIM(RTRIM(E.COD_CLT)) AS COD_CLT, E.TIP_DOC, E.NIVEL_PRECIO, E.MONEDA,
              CONVERT(varchar(19), E.FEC_PED, 120) AS FEC_PED, CONVERT(varchar(19), E.HOR_INI, 120) AS HOR_INI,
              CONVERT(varchar(19), E.HOR_FIN, 120) AS HOR_FIN, CL.NOM_CLT
         FROM COAGRO2.erpadmin.alFAC_ENC_PED E
         OUTER APPLY (SELECT TOP 1 NOM_CLT FROM COAGRO2.erpadmin.cliente WHERE COD_CLT = E.COD_CLT) CL
        WHERE ${filtro}`,
      { replacements: rep, type: QueryTypes.SELECT }
    ),
    sequelize.query(
      `SELECT LTRIM(RTRIM(D.COD_CIA)) AS COD_CIA, LTRIM(RTRIM(D.NUM_PED)) AS NUM_PED, D.NUM_LN,
              LTRIM(RTRIM(D.COD_ART)) AS COD_ART, LTRIM(RTRIM(D.ART_BON)) AS ART_BON, D.CNT_MAX, D.CNT_MIN,
              D.MON_PRC_MX, D.MON_TOT, D.MON_DSC, D.POR_DSC_AP
         FROM COAGRO2.erpadmin.alFAC_DET_PED D
         JOIN COAGRO2.erpadmin.alFAC_ENC_PED E ON E.COD_CIA = D.COD_CIA AND E.NUM_PED = D.NUM_PED
        WHERE ${filtro}`,
      { replacements: rep, type: QueryTypes.SELECT }
    ),
  ]);
  if (!encabezados.length) return [];
  const lineasDe = agrupar(detalle, (d) => `${d.COD_CIA}|${d.NUM_PED}`);
  const pedidos = encabezados.map((e) => ({
    encabezado: e,
    lineas: (lineasDe.get(`${e.COD_CIA}|${e.NUM_PED}`) || []).sort((a, b) => Number(a.NUM_LN) - Number(b.NUM_LN)),
  }));

  const codigos = [...new Set(detalle.map((d) => d.COD_ART))];
  const [topes, bonificaciones, articulos] = await Promise.all([
    topesDePedidos(pedidos, { conHoy: false }),
    pedidos.some(pedidoConBonificacion) ? calcularBonificacionesPermitidas(pedidos) : null,
    porLotes(codigos, (lote) =>
      sequelize.query(
        `SELECT LTRIM(RTRIM(P.COD_ART)) AS COD_ART, P.FACTOR_VENTA, A.COSTO_PROM_LOC, A.DESCRIPCION
           FROM COAGRO2.erpadmin.ARTICULO P
           LEFT JOIN COAGRO2.CINCOH.ARTICULO A ON A.ARTICULO = P.COD_ART
          WHERE P.COD_ART IN (:lote)`,
        { replacements: { lote }, type: QueryTypes.SELECT }
      )
    ),
  ]);
  const art = new Map(articulos.map((a) => [a.COD_ART, a]));
  const contexto = {
    topesDescuento: topes,
    bonificaciones,
    factorVenta: new Map(articulos.map((a) => [a.COD_ART, Number(a.FACTOR_VENTA) || 0])),
  };
  const filas = [];
  for (const p of pedidos) {
    const e = p.encabezado;
    for (const f of filasPromocion(contexto, p, e)) {
      const a = art.get(f.COD_ART) || {};
      filas.push({
        ...f,
        FEC_PED: e.FEC_PED.slice(0, 10),
        NOM_CLT: e.NOM_CLT ? txt(e.NOM_CLT) : null,
        DES_ART: a.DESCRIPCION ? txt(a.DESCRIPCION) : null,
        COSTO: Number(a.COSTO_PROM_LOC) || 0,
      });
    }
  }
  return filas;
};

const cache = new Map(); // rutas|desde|hasta -> { ms, promesa }
const filasDelPeriodo = (rutas, desde, hasta, refrescar) => {
  const clave = `${[...rutas].sort().join(",")}|${desde}|${hasta}`;
  const ahora = Date.now();
  for (const [k, v] of cache) if (ahora - v.ms > CACHE_MS) cache.delete(k);
  const previo = cache.get(clave);
  if (previo && !refrescar) return previo.promesa;
  const promesa = calcularFilas(rutas, desde, hasta);
  cache.set(clave, { ms: ahora, promesa });
  promesa.catch(() => cache.delete(clave));
  return promesa;
};

const agrupar = (filas, claveDe) => {
  const m = new Map();
  for (const f of filas) {
    const k = claveDe(f);
    if (!m.has(k)) m.set(k, []);
    m.get(k).push(f);
  }
  return m;
};

// Suma de filas -> metricas.
const metricas = (filas) => {
  const pedidos = new Set();
  const clientes = new Set();
  const s = {
    lineas: 0, unidades: 0, ventaLista: 0, descuento: 0, ventaNeta: 0, costoVendido: 0,
    unidadesRegaladas: 0, costoRegalado: 0, lineasSobreTope: 0,
  };
  for (const f of filas) {
    pedidos.add(`${f.COD_CIA}|${f.NUM_PED}`);
    clientes.add(f.COD_CLT);
    if (f.CLASE === "B") {
      s.unidadesRegaladas += f.CANTIDAD;
      s.costoRegalado += f.CANTIDAD * f.COSTO;
      continue;
    }
    s.lineas += 1;
    s.unidades += f.CANTIDAD;
    s.ventaLista += f.MON_TOT + f.REBAJA_PRECIO;
    s.descuento += f.MON_DSC + f.REBAJA_PRECIO;
    s.ventaNeta += f.MON_TOT - f.MON_DSC;
    s.costoVendido += f.CANTIDAD * f.COSTO;
    if (f.SOBRE_TOPE === "S") s.lineasSobreTope += 1;
  }
  const ganancia = s.ventaNeta - s.costoVendido - s.costoRegalado;
  return {
    pedidos: pedidos.size,
    clientes: clientes.size,
    lineas: s.lineas,
    unidades: r2(s.unidades),
    ventaLista: r2(s.ventaLista),
    descuento: r2(s.descuento),
    ventaNeta: r2(s.ventaNeta),
    costoVendido: r2(s.costoVendido),
    unidadesRegaladas: r2(s.unidadesRegaladas),
    costoRegalado: r2(s.costoRegalado),
    ganancia: r2(ganancia),
    margen: s.ventaNeta > 0 ? Math.round((ganancia / s.ventaNeta) * 1000) / 10 : null,
    porcDescuento: s.ventaLista > 0 ? Math.round((s.descuento / s.ventaLista) * 1000) / 10 : null,
    lineasSobreTope: s.lineasSobreTope,
  };
};

// Valida periodo/vendedor y calcula las filas. { error } o { per, filas, vendedorDeRuta }.
const preparar = async (req) => {
  const per = await resolverPeriodo(req.query);
  if (per.error) return per;
  const alcance = await alcanceSupervisor(usuarioId(req));
  const vendedor = txt(req.query.vendedor).toUpperCase();
  if (vendedor && !alcance.codigosVendedor.some((v) => mismo(v, vendedor))) {
    return { error: `El vendedor ${vendedor} no es de su equipo` };
  }
  const rutas = (vendedor ? alcance.rutas.filter((r) => mismo(r.VENDEDOR, vendedor)) : alcance.rutas).map((r) =>
    txt(r.RUTA)
  );
  const refrescar = ["1", "s", "true"].includes(txt(req.query.refrescar).toLowerCase());
  return {
    per,
    filas: await filasDelPeriodo(rutas, per.desde, per.hasta, refrescar),
    vendedorDeRuta: new Map(alcance.rutas.map((r) => [txt(r.RUTA).toUpperCase(), r.VENDEDOR])),
  };
};

const periodoDe = (per) => ({ periodo: per.periodo, desde: per.desde, hasta: per.hasta });

// GET /fr/supervisor/promociones
const getPromociones = async (req, res) => {
  try {
    const orden = txt(req.query.orden || "venta").toLowerCase();
    if (!ORDENES[orden]) return fallo(res, `orden debe ser uno de: ${Object.keys(ORDENES).join(", ")}`);
    const c = await preparar(req);
    if (c.error) return fallo(res, c.error);

    const grupos = agrupar(c.filas, (f) => `${f.TIPO_ORIGEN}|${f.ORIGEN_ID === null ? "" : f.ORIGEN_ID}`);
    const idsDe = (tipo) => [
      ...new Set(c.filas.filter((f) => f.TIPO_ORIGEN === tipo && f.ORIGEN_ID !== null).map((f) => Number(f.ORIGEN_ID))),
    ];
    const idsPromo = idsDe("PROMOCION");
    const idsCond = idsDe("CONDICION");
    const [promos, conds] = await Promise.all([
      idsPromo.length
        ? sequelize.query(
            `SELECT ID, TITULO, LTRIM(RTRIM(TIPO)) AS TIPO, LTRIM(RTRIM(DESTINO)) AS DESTINO, ACTIVA,
                    CONVERT(varchar(10), FECHA_INICIO, 23) AS FECHA_INICIO, CONVERT(varchar(10), FECHA_FIN, 23) AS FECHA_FIN
               FROM COAGRO2.erpadmin.FR_PROMOCION WHERE ID IN (:ids)`,
            { replacements: { ids: idsPromo }, type: QueryTypes.SELECT }
          )
        : [],
      idsCond.length
        ? sequelize.query(
            `SELECT K.ID, LTRIM(RTRIM(K.CLIENTE)) AS CLIENTE, CL.NOM_CLT, LTRIM(RTRIM(K.ALCANCE)) AS ALCANCE,
                    LTRIM(RTRIM(K.VALOR)) AS VALOR
               FROM COAGRO2.erpadmin.FR_CONDICION_CLIENTE K
               OUTER APPLY (SELECT TOP 1 NOM_CLT FROM COAGRO2.erpadmin.cliente WHERE COD_CLT = K.CLIENTE) CL
              WHERE K.ID IN (:ids)`,
            { replacements: { ids: idsCond }, type: QueryTypes.SELECT }
          )
        : [],
    ]);
    const promoDe = new Map(promos.map((p) => [Number(p.ID), p]));
    const condDe = new Map(conds.map((k) => [Number(k.ID), k]));
    const clave = ORDENES[orden];
    const ordenar = (a, b) => (b[clave] ?? -Infinity) - (a[clave] ?? -Infinity);

    const promociones = [];
    const otrosOrigenes = [];
    for (const filas of grupos.values()) {
      const { TIPO_ORIGEN, ORIGEN_ID } = filas[0];
      if (TIPO_ORIGEN === "PROMOCION") {
        promociones.push({
          ID: ORIGEN_ID,
          ...(promoDe.get(Number(ORIGEN_ID)) || { TITULO: `Promocion ${ORIGEN_ID} (borrada)` }),
          ...metricas(filas),
        });
        continue;
      }
      const k = TIPO_ORIGEN === "CONDICION" ? condDe.get(Number(ORIGEN_ID)) : null;
      otrosOrigenes.push({
        TIPO_ORIGEN,
        ORIGEN_ID,
        NOMBRE: k
          ? `${NOMBRE_ORIGEN.CONDICION}: ${k.NOM_CLT ? txt(k.NOM_CLT) : k.CLIENTE} (${k.ALCANCE} ${k.VALOR})`
          : NOMBRE_ORIGEN[TIPO_ORIGEN] || TIPO_ORIGEN,
        ...metricas(filas),
      });
    }

    res.send({
      result: {
        periodo: periodoDe(c.per),
        aviso: AVISO,
        totales: metricas(c.filas),
        promociones: promociones.sort(ordenar),
        otrosOrigenes: otrosOrigenes.sort(ordenar),
      },
      success: true,
      errors: [],
    });
  } catch (error) {
    console.log(error);
    fallo(res, "Error al consultar la efectividad de promociones");
  }
};

// GET /fr/supervisor/promociones/:id
const getPromocionEfectividad = async (req, res) => {
  try {
    const id = txt(req.params.id);
    if (!/^\d+$/.test(id)) return fallo(res, "id debe ser un numero");
    const [promo] = await sequelize.query(
      `SELECT ID, TITULO, DESCRIPCION, LTRIM(RTRIM(TIPO)) AS TIPO, LTRIM(RTRIM(DESTINO)) AS DESTINO, ACTIVA,
              CONVERT(varchar(10), FECHA_INICIO, 23) AS FECHA_INICIO, CONVERT(varchar(10), FECHA_FIN, 23) AS FECHA_FIN
         FROM COAGRO2.erpadmin.FR_PROMOCION WHERE ID = :id`,
      { replacements: { id: Number(id) }, type: QueryTypes.SELECT }
    );
    if (!promo) return fallo(res, `No existe la promocion ${id}`);
    const c = await preparar(req);
    if (c.error) return fallo(res, c.error);
    const filas = c.filas.filter((f) => f.TIPO_ORIGEN === "PROMOCION" && Number(f.ORIGEN_ID) === Number(id));
    const vendedorDe = (ruta) => c.vendedorDeRuta.get(txt(ruta).toUpperCase()) || null;

    const porVendedor = [...agrupar(filas, (f) => vendedorDe(f.COD_ZON) || "-").values()]
      .map((fv) => ({
        VENDEDOR: vendedorDe(fv[0].COD_ZON),
        ...metricas(fv),
        rutas: [...agrupar(fv, (f) => f.COD_ZON).values()].map((fr) => ({ RUTA: fr[0].COD_ZON, ...metricas(fr) })),
      }))
      .sort((a, b) => b.ventaNeta - a.ventaNeta);
    const porArticulo = [...agrupar(filas, (f) => f.COD_ART).values()]
      .map((fa) => ({ COD_ART: fa[0].COD_ART, DES_ART: fa[0].DES_ART, ...metricas(fa) }))
      .sort((a, b) => b.ventaNeta - a.ventaNeta || b.costoRegalado - a.costoRegalado);
    const pedidos = [...agrupar(filas, (f) => `${f.COD_CIA}|${f.NUM_PED}`).values()]
      .map((fp) => {
        const f = fp[0];
        return {
          COD_CIA: f.COD_CIA,
          NUM_PED: f.NUM_PED,
          RUTA: f.COD_ZON,
          VENDEDOR: vendedorDe(f.COD_ZON),
          COD_CLT: f.COD_CLT,
          NOM_CLT: f.NOM_CLT,
          FEC_PED: f.FEC_PED,
          ...metricas(fp),
        };
      })
      .sort((a, b) => b.FEC_PED.localeCompare(a.FEC_PED) || b.NUM_PED.localeCompare(a.NUM_PED))
      .slice(0, 50);

    res.send({
      result: {
        periodo: periodoDe(c.per),
        aviso: AVISO,
        promocion: promo,
        totales: metricas(filas),
        porVendedor,
        porArticulo,
        pedidos,
      },
      success: true,
      errors: [],
    });
  } catch (error) {
    console.log(error);
    fallo(res, "Error al consultar la promocion");
  }
};

module.exports = { getPromociones, getPromocionEfectividad };
