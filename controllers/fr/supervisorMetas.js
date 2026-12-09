//
// Ruteo Supervisor - metas del equipo (Fase 3, solo consulta).
//
// Metas: CINCOH.MetaVentaProducto (UNIDADES por vendedor + articulo + mes; carga por Excel). Venta real:
// lo FACTURADO en el ERP en vivo (CINCOH.FACTURA/FACTURA_LINEA, ANULADA 'N', F suma y D resta, por
// FACTURA.VENDEDOR), igual que GET /fr/metaVentaProducto/ventasDiarias; NO se usa Venta_Unidades (solo se
// actualiza con el SP). Cuenta TODO el mes del vendedor: la meta es suya, no del equipo; la vigencia
// (FR_EQUIPO_VENDEDOR) solo decide si aparece (estuvo en el equipo algun dia del mes).
//
// Cumplimiento (decision 2026-12-08): por articulo = vendido / meta * 100; del vendedor = PROMEDIO de los
// articulos con meta > 0, cada uno topado en 100 (vender de mas en uno no tapa otro). Tambien cuantos
// llegan al minimo y cuantos a la meta.
// Proyeccion al cierre: lineal por dias habiles lunes a sabado (sin feriados):
//   proyectado = vendido / habilesTranscurridos * habilesDelMes   (mes pasado = lo vendido).
// Estado por cumplimiento PROYECTADO: VERDE >= 100, NARANJA >= PORC_META_RIESGO (FR_PARAMETRO_SUPERVISOR,
// default 80), ROJO por debajo. Antes de transcurrir un dia habil no hay proyeccion (estado null).
//
// GET /fr/supervisor/metas?anio=&mes=&equipoId=&limitArticulos=10
//   Mes por defecto = el actual (servidor SQL). result: periodo (dias habiles), equipo (cumplimiento
//   promedio de los vendedores con metas + serieDiaria para la grafica), ranking de vendedores y los
//   articulos con mas brecha (en dinero: unidades faltantes x precio promedio de venta de 90 dias).
// GET /fr/supervisor/metas/:vendedor?anio=&mes=
//   Todos sus articulos (orden por brecha), su serieDiaria y la comparacion con el promedio del equipo.

const { QueryTypes } = require("sequelize");
const { sequelize } = require("../../config/mssql");
const { alcanceSupervisor } = require("../../utils/equipoSupervisor");
const { parametrosSupervisor } = require("../../utils/parametrosSupervisor");

const txt = (v) => (v === undefined || v === null ? "" : String(v).trim());
const fallo = (res, mensaje) => res.send({ result: {}, success: false, errors: [mensaje] });
const usuarioId = (req) => req.mobile.usuario.usuario_id;
const r1 = (n) => (n === null || n === undefined ? null : Math.round(n * 10) / 10);
const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const pad = (n) => String(n).padStart(2, "0");
const mismo = (a, b) => txt(a).toUpperCase() === txt(b).toUpperCase();

// ---------- Periodo y dias habiles ----------

const esHabil = (anio, mes, dia) => new Date(Date.UTC(anio, mes - 1, dia)).getUTCDay() !== 0; // domingo no

// { anio, mes, desde, hasta (ultimo dia), corte (hasta donde hay venta), habilesMes, habilesTranscurridos, dias[] }
const resolverMes = async (query) => {
  const [h] = await sequelize.query("SELECT CONVERT(varchar(10), GETDATE(), 23) AS HOY", { type: QueryTypes.SELECT });
  const hoy = h.HOY;
  const tieneAnio = txt(query.anio) !== "";
  const tieneMes = txt(query.mes) !== "";
  const anio = tieneAnio ? Number(query.anio) : Number(hoy.slice(0, 4));
  const mes = tieneMes ? Number(query.mes) : tieneAnio ? NaN : Number(hoy.slice(5, 7));
  if (!Number.isInteger(anio) || anio < 2000 || anio > 2100) return { error: "anio debe ser un numero entre 2000 y 2100" };
  if (!Number.isInteger(mes) || mes < 1 || mes > 12) return { error: "mes debe ser un numero entre 1 y 12 (obligatorio si viene anio)" };

  const ultimo = new Date(Date.UTC(anio, mes, 0)).getUTCDate();
  const desde = `${anio}-${pad(mes)}-01`;
  const hasta = `${anio}-${pad(mes)}-${pad(ultimo)}`;
  // Ultimo dia con venta posible: hoy si es el mes en curso; el ultimo si ya paso; nada si es futuro.
  const corte = hoy > hasta ? hasta : hoy < desde ? null : hoy;
  const dias = [];
  let habilesMes = 0;
  let habilesTranscurridos = 0;
  for (let d = 1; d <= ultimo; d++) {
    const fecha = `${anio}-${pad(mes)}-${pad(d)}`;
    const habil = esHabil(anio, mes, d);
    if (habil) habilesMes += 1;
    if (habil && corte && fecha <= corte) habilesTranscurridos += 1;
    dias.push({ fecha, habil });
  }
  return { anio, mes, desde, hasta, hoy, corte, habilesMes, habilesTranscurridos, dias, cerrado: hoy > hasta };
};

// ---------- Datos ----------

// Vendedores del alcance que estuvieron en el equipo algun dia del mes (sin repetir; el ultimo equipo).
const vendedoresDelMes = async (uid, per, equipoId) => {
  const alcance = await alcanceSupervisor(uid, { desde: per.desde, hasta: per.hasta });
  const porCodigo = new Map();
  for (const v of alcance.vendedores) {
    if (equipoId && Number(v.EQUIPO_ID) !== equipoId) continue;
    const previo = porCodigo.get(v.VENDEDOR);
    if (!previo || v.FECHA_DESDE > previo.FECHA_DESDE) porCodigo.set(v.VENDEDOR, v);
  }
  const equipos = new Map(alcance.equipos.map((e) => [Number(e.ID), e.NOMBRE]));
  return {
    alcance,
    vendedores: [...porCodigo.values()].map((v) => ({
      VENDEDOR: v.VENDEDOR,
      NOMBRE: v.NOMBRE,
      EQUIPO_ID: v.EQUIPO_ID,
      EQUIPO: equipos.get(Number(v.EQUIPO_ID)) || null,
    })),
  };
};

const cargarMetas = (vendedores, per) =>
  sequelize.query(
    `SELECT LTRIM(RTRIM(M.Vendedor)) AS VENDEDOR, LTRIM(RTRIM(M.Articulo)) AS ARTICULO, A.DESCRIPCION AS DES_ART,
            CAST(M.Meta_Unidades AS float) AS META, CAST(M.minimo AS float) AS MINIMO,
            CAST(M.Incentivo AS float) AS INCENTIVO,
            LTRIM(RTRIM(L.codigo)) AS COD_LINEA, L.nombre AS LINEA,
            LTRIM(RTRIM(P.codigo)) AS COD_PROVEEDOR, P.nombre AS PROVEEDOR
       FROM COAGRO2.CINCOH.MetaVentaProducto M
       LEFT JOIN COAGRO2.CINCOH.ARTICULO A ON A.ARTICULO = M.Articulo
       LEFT JOIN COAGRO2.CINCOH.LineaNegocio L ON L.id = M.IdLineaNegocio
       LEFT JOIN COAGRO2.CINCOH.ProveedorMeta P ON P.id = M.IdProveedor
      WHERE M.Anio = :anio AND M.Mes = :mes AND M.Vendedor IN (:vendedores)`,
    { replacements: { anio: per.anio, mes: per.mes, vendedores }, type: QueryTypes.SELECT }
  );

// Unidades netas por vendedor + articulo + dia del mes (hasta el corte), solo articulos con meta.
const cargarVentas = (vendedores, articulos, per) =>
  sequelize.query(
    `SELECT LTRIM(RTRIM(F.VENDEDOR)) AS VENDEDOR, LTRIM(RTRIM(L.ARTICULO)) AS ARTICULO, DAY(F.FECHA) AS DIA,
            SUM(CASE WHEN F.TIPO_DOCUMENTO = 'D' THEN -1 ELSE 1 END * CAST(L.CANTIDAD AS float)) AS UNIDADES,
            SUM(CASE WHEN F.TIPO_DOCUMENTO = 'D' THEN -1 ELSE 1 END
                * CAST(L.PRECIO_TOTAL - ISNULL(L.DESC_TOT_GENERAL, 0) AS float)) AS VALOR
       FROM COAGRO2.CINCOH.FACTURA F
       JOIN COAGRO2.CINCOH.FACTURA_LINEA L ON L.TIPO_DOCUMENTO = F.TIPO_DOCUMENTO AND L.FACTURA = F.FACTURA
      WHERE F.ANULADA = 'N' AND F.TIPO_DOCUMENTO IN ('F', 'D')
        AND F.FECHA >= CAST(:desde AS datetime) AND F.FECHA < DATEADD(day, 1, CAST(:corte AS datetime))
        AND F.VENDEDOR IN (:vendedores) AND L.ARTICULO IN (:articulos)
      GROUP BY F.VENDEDOR, L.ARTICULO, DAY(F.FECHA)`,
    {
      replacements: {
        desde: per.desde.replace(/-/g, ""),
        corte: per.corte.replace(/-/g, ""),
        vendedores,
        articulos,
      },
      type: QueryTypes.SELECT,
    }
  );

// Precio promedio neto por unidad de los ultimos 90 dias (toda la empresa) para valorizar la brecha.
const preciosPromedio = async (articulos) => {
  if (!articulos.length) return new Map();
  const filas = await sequelize.query(
    `SELECT LTRIM(RTRIM(L.ARTICULO)) AS ARTICULO,
            SUM(CAST(L.PRECIO_TOTAL - ISNULL(L.DESC_TOT_GENERAL, 0) AS float)) / NULLIF(SUM(CAST(L.CANTIDAD AS float)), 0) AS PRECIO
       FROM COAGRO2.CINCOH.FACTURA F
       JOIN COAGRO2.CINCOH.FACTURA_LINEA L ON L.TIPO_DOCUMENTO = F.TIPO_DOCUMENTO AND L.FACTURA = F.FACTURA
      WHERE F.ANULADA = 'N' AND F.TIPO_DOCUMENTO = 'F' AND L.CANTIDAD > 0
        AND F.FECHA >= DATEADD(day, -90, CAST(GETDATE() AS date)) AND L.ARTICULO IN (:articulos)
      GROUP BY LTRIM(RTRIM(L.ARTICULO))`,
    { replacements: { articulos }, type: QueryTypes.SELECT }
  );
  return new Map(filas.map((f) => [f.ARTICULO, f.PRECIO > 0 ? f.PRECIO : null]));
};

// ---------- Calculo ----------

const estadoDe = (proyectado, riesgo) =>
  proyectado === null ? null : proyectado >= 100 ? "VERDE" : proyectado >= riesgo ? "NARANJA" : "ROJO";

const proyectar = (vendido, per) =>
  per.cerrado ? vendido : per.habilesTranscurridos ? (vendido / per.habilesTranscurridos) * per.habilesMes : null;

// Linea por articulo de un vendedor.
const lineaArticulo = (m, ventas, per, precio, riesgo) => {
  const vendido = ventas ? ventas.UNIDADES : 0;
  const proyectado = proyectar(vendido, per);
  const cumplimiento = m.META > 0 ? (vendido / m.META) * 100 : null;
  const cumplimientoProyectado = m.META > 0 && proyectado !== null ? (proyectado / m.META) * 100 : null;
  const brecha = Math.max(m.META - vendido, 0);
  return {
    ARTICULO: m.ARTICULO,
    DES_ART: m.DES_ART ? txt(m.DES_ART) : null,
    COD_LINEA: m.COD_LINEA,
    LINEA: m.LINEA,
    COD_PROVEEDOR: m.COD_PROVEEDOR,
    PROVEEDOR: m.PROVEEDOR,
    meta: r2(m.META),
    minimo: r2(m.MINIMO),
    incentivo: r2(m.INCENTIVO),
    vendido: r2(vendido),
    valorVendido: r2(ventas ? ventas.VALOR : 0),
    proyectado: proyectado === null ? null : r2(proyectado),
    cumplimiento: r1(cumplimiento),
    cumplimientoProyectado: r1(cumplimientoProyectado),
    alcanzaMinimo: vendido >= m.MINIMO && m.MINIMO > 0,
    alcanzaMeta: m.META > 0 && vendido >= m.META,
    brechaUnidades: r2(brecha),
    brechaValor: precio ? r2(brecha * precio) : null,
    estado: estadoDe(cumplimientoProyectado === null ? null : cumplimientoProyectado, riesgo),
  };
};

// Promedio de % topados en 100 (solo articulos con meta > 0); null si no hay.
const promedioTopado = (valores) => {
  const v = valores.filter((x) => x !== null && x !== undefined);
  return v.length ? v.reduce((s, x) => s + Math.min(x, 100), 0) / v.length : null;
};

const resumenVendedor = (v, lineas, per, riesgo) => {
  const conMeta = lineas.filter((l) => l.meta > 0);
  const cumplimiento = promedioTopado(conMeta.map((l) => (l.vendido / l.meta) * 100));
  const proyectado = per.cerrado
    ? cumplimiento
    : promedioTopado(conMeta.map((l) => (l.proyectado === null ? null : (l.proyectado / l.meta) * 100)));
  return {
    ...v,
    articulos: lineas.length,
    articulosConMinimo: lineas.filter((l) => l.alcanzaMinimo).length,
    articulosCumplidos: lineas.filter((l) => l.alcanzaMeta).length,
    cumplimiento: r1(cumplimiento),
    cumplimientoProyectado: r1(proyectado),
    estado: conMeta.length ? estadoDe(proyectado, riesgo) : null,
    brechaValor: r2(lineas.reduce((s, l) => s + (l.brechaValor || 0), 0)),
    incentivoEnJuego: r2(lineas.reduce((s, l) => s + l.incentivo, 0)),
  };
};

// Serie diaria del cumplimiento acumulado (promedio topado) de un conjunto de vendedores.
// metasPor: Map VENDEDOR -> [meta], ventasDia: Map `${VENDEDOR}|${ARTICULO}` -> Map(dia -> unidades).
const serieDiaria = (metasPor, ventasDia, per) => {
  const acumulado = new Map(); // `${V}|${A}` -> unidades acumuladas
  const serie = [];
  for (const [i, d] of per.dias.entries()) {
    if (!per.corte || d.fecha > per.corte) break;
    const dia = i + 1;
    const porVendedor = [];
    for (const [ven, metas] of metasPor) {
      const pcts = metas
        .filter((m) => m.META > 0)
        .map((m) => {
          const k = `${ven}|${m.ARTICULO}`;
          const total = (acumulado.get(k) || 0) + ((ventasDia.get(k) && ventasDia.get(k).get(dia)) || 0);
          acumulado.set(k, total);
          return (total / m.META) * 100;
        });
      const p = promedioTopado(pcts);
      if (p !== null) porVendedor.push(p);
    }
    serie.push({
      fecha: d.fecha,
      habil: d.habil,
      cumplimiento: porVendedor.length ? r1(porVendedor.reduce((s, x) => s + x, 0) / porVendedor.length) : null,
    });
  }
  return serie;
};

// Todo el calculo para un conjunto de vendedores. Devuelve { porVendedor: Map, metasPor, ventasDia, precios }.
const calcular = async (vendedores, per, riesgo) => {
  const codigos = vendedores.map((v) => v.VENDEDOR);
  const metas = codigos.length ? await cargarMetas(codigos, per) : [];
  const articulos = [...new Set(metas.map((m) => m.ARTICULO))];
  const [ventas, precios] = await Promise.all([
    metas.length && per.corte ? cargarVentas(codigos, articulos, per) : [],
    preciosPromedio(articulos),
  ]);

  const ventasMes = new Map(); // `${V}|${A}` -> { UNIDADES, VALOR }
  const ventasDia = new Map(); // `${V}|${A}` -> Map(dia -> unidades)
  for (const v of ventas) {
    const k = `${v.VENDEDOR}|${v.ARTICULO}`;
    const t = ventasMes.get(k) || { UNIDADES: 0, VALOR: 0 };
    t.UNIDADES += v.UNIDADES;
    t.VALOR += v.VALOR;
    ventasMes.set(k, t);
    if (!ventasDia.has(k)) ventasDia.set(k, new Map());
    ventasDia.get(k).set(v.DIA, (ventasDia.get(k).get(v.DIA) || 0) + v.UNIDADES);
  }
  const metasPor = new Map();
  for (const m of metas) {
    if (!metasPor.has(m.VENDEDOR)) metasPor.set(m.VENDEDOR, []);
    metasPor.get(m.VENDEDOR).push(m);
  }
  const porVendedor = new Map();
  for (const v of vendedores) {
    const lineas = (metasPor.get(v.VENDEDOR) || []).map((m) =>
      lineaArticulo(m, ventasMes.get(`${v.VENDEDOR}|${m.ARTICULO}`), per, precios.get(m.ARTICULO), riesgo)
    );
    porVendedor.set(v.VENDEDOR, { resumen: resumenVendedor(v, lineas, per, riesgo), lineas });
  }
  return { porVendedor, metasPor, ventasDia };
};

const periodoSalida = (per) => ({
  anio: per.anio,
  mes: per.mes,
  desde: per.desde,
  hasta: per.hasta,
  corte: per.corte,
  cerrado: per.cerrado,
  habilesMes: per.habilesMes,
  habilesTranscurridos: per.habilesTranscurridos,
  habilesRestantes: per.habilesMes - per.habilesTranscurridos,
});

const promedio = (xs) => {
  const v = xs.filter((x) => x !== null && x !== undefined);
  return v.length ? r1(v.reduce((s, x) => s + x, 0) / v.length) : null;
};

// ---------- Handlers ----------

// GET /fr/supervisor/metas
const getMetas = async (req, res) => {
  try {
    const per = await resolverMes(req.query);
    if (per.error) return fallo(res, per.error);
    const equipoId = txt(req.query.equipoId) ? Number(req.query.equipoId) : null;
    if (equipoId !== null && !Number.isInteger(equipoId)) return fallo(res, "equipoId debe ser un numero");
    const limitArticulos = Math.min(Math.max(parseInt(req.query.limitArticulos, 10) || 10, 1), 50);

    const [{ alcance, vendedores }, param] = await Promise.all([
      vendedoresDelMes(usuarioId(req), per, equipoId),
      parametrosSupervisor(),
    ]);
    if (equipoId !== null && !alcance.equipos.some((e) => Number(e.ID) === equipoId)) {
      return fallo(res, `El equipo ${equipoId} no es suyo`);
    }
    const riesgo = param.PORC_META_RIESGO;
    const { porVendedor, metasPor, ventasDia } = await calcular(vendedores, per, riesgo);

    const ranking = [...porVendedor.values()]
      .map((x) => x.resumen)
      .sort((a, b) => (b.cumplimientoProyectado ?? -1) - (a.cumplimientoProyectado ?? -1));
    const conMetas = ranking.filter((v) => v.articulos > 0);
    ranking.forEach((v, i) => (v.posicion = v.articulos > 0 ? i + 1 : null));

    // Articulos del equipo con mas brecha (solo vendedores que tienen ese articulo en su meta).
    const porArticulo = new Map();
    for (const { lineas } of porVendedor.values()) {
      for (const l of lineas) {
        const a = porArticulo.get(l.ARTICULO) || {
          ARTICULO: l.ARTICULO, DES_ART: l.DES_ART, LINEA: l.LINEA, PROVEEDOR: l.PROVEEDOR,
          meta: 0, vendido: 0, brechaUnidades: 0, brechaValor: 0, vendedores: 0, vendedoresSinMinimo: 0,
        };
        a.meta += l.meta;
        a.vendido += l.vendido;
        a.brechaUnidades += l.brechaUnidades;
        a.brechaValor += l.brechaValor || 0;
        a.vendedores += 1;
        if (!l.alcanzaMinimo) a.vendedoresSinMinimo += 1;
        porArticulo.set(l.ARTICULO, a);
      }
    }
    const articulosBrecha = [...porArticulo.values()]
      .filter((a) => a.brechaUnidades > 0)
      .map((a) => ({
        ...a,
        meta: r2(a.meta),
        vendido: r2(a.vendido),
        brechaUnidades: r2(a.brechaUnidades),
        brechaValor: r2(a.brechaValor),
        cumplimiento: a.meta > 0 ? r1((a.vendido / a.meta) * 100) : null,
      }))
      .sort((a, b) => b.brechaValor - a.brechaValor || b.brechaUnidades - a.brechaUnidades)
      .slice(0, limitArticulos);

    const cumplimiento = promedio(conMetas.map((v) => v.cumplimiento));
    const cumplimientoProyectado = promedio(conMetas.map((v) => v.cumplimientoProyectado));
    res.send({
      result: {
        periodo: periodoSalida(per),
        umbrales: { PORC_META_RIESGO: riesgo },
        equipo: {
          vendedores: vendedores.length,
          vendedoresConMetas: conMetas.length,
          sinMetas: conMetas.length === 0,
          cumplimiento,
          cumplimientoProyectado,
          estado: conMetas.length ? estadoDe(cumplimientoProyectado, riesgo) : null,
          porEstado: {
            VERDE: conMetas.filter((v) => v.estado === "VERDE").length,
            NARANJA: conMetas.filter((v) => v.estado === "NARANJA").length,
            ROJO: conMetas.filter((v) => v.estado === "ROJO").length,
          },
          brechaValor: r2(conMetas.reduce((s, v) => s + v.brechaValor, 0)),
          serieDiaria: serieDiaria(metasPor, ventasDia, per),
        },
        ranking,
        articulosBrecha,
      },
      success: true,
      errors: [],
    });
  } catch (error) {
    console.log(error);
    fallo(res, "Error al consultar las metas del equipo");
  }
};

// GET /fr/supervisor/metas/:vendedor
const getMetasVendedor = async (req, res) => {
  try {
    const per = await resolverMes(req.query);
    if (per.error) return fallo(res, per.error);
    const codigo = txt(req.params.vendedor).toUpperCase();
    const [{ vendedores }, param] = await Promise.all([vendedoresDelMes(usuarioId(req), per, null), parametrosSupervisor()]);
    const vendedor = vendedores.find((v) => mismo(v.VENDEDOR, codigo));
    if (!vendedor) return fallo(res, `El vendedor ${codigo} no estuvo en su equipo en ${per.anio}-${pad(per.mes)}`);

    const riesgo = param.PORC_META_RIESGO;
    // Se calcula su equipo completo para comparar contra el promedio.
    const delEquipo = vendedores.filter((v) => Number(v.EQUIPO_ID) === Number(vendedor.EQUIPO_ID));
    const { porVendedor, metasPor, ventasDia } = await calcular(delEquipo, per, riesgo);
    const propio = porVendedor.get(vendedor.VENDEDOR);
    const otros = [...porVendedor.values()].map((x) => x.resumen).filter((v) => v.articulos > 0);

    res.send({
      result: {
        periodo: periodoSalida(per),
        umbrales: { PORC_META_RIESGO: riesgo },
        vendedor: propio.resumen,
        vsEquipo: {
          cumplimientoEquipo: promedio(otros.map((v) => v.cumplimiento)),
          cumplimientoProyectadoEquipo: promedio(otros.map((v) => v.cumplimientoProyectado)),
          posicion:
            propio.resumen.articulos > 0
              ? otros
                  .sort((a, b) => (b.cumplimientoProyectado ?? -1) - (a.cumplimientoProyectado ?? -1))
                  .findIndex((v) => v.VENDEDOR === vendedor.VENDEDOR) + 1
              : null,
          vendedoresConMetas: otros.length,
        },
        serieDiaria: serieDiaria(new Map([[vendedor.VENDEDOR, metasPor.get(vendedor.VENDEDOR) || []]]), ventasDia, per),
        articulos: [...propio.lineas].sort(
          (a, b) => (b.brechaValor || 0) - (a.brechaValor || 0) || b.brechaUnidades - a.brechaUnidades
        ),
      },
      success: true,
      errors: [],
    });
  } catch (error) {
    console.log(error);
    fallo(res, "Error al consultar las metas del vendedor");
  }
};

module.exports = { getMetas, getMetasVendedor, resolverMes, vendedoresDelMes, calcular };
