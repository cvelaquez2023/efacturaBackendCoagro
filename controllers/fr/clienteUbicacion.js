//
// Ubicaciones GPS de clientes (web). Las graba la app en POST /fr/sync/enviar (arreglo
// `ubicaciones`, llave RUTA + CLIENTE); desde la web se cargan o corrigen con:
//
//   POST /fr/clienteUbicacion               body { ruta, cliente, latitud, longitud, altitud? }
//                                           o un arreglo de esos objetos (carga masiva, max 5000).
//       Inserta o actualiza. Cada fila se procesa por separado: las que fallan no detienen a las
//       demas. Respuesta: result = { resumen: { total, insertados, actualizados, errores },
//       filas: [{ ruta, cliente, ok, accion?, error? }] } (con un objeto, result = la fila).
//   PUT  /fr/clienteUbicacion/:ruta/:cliente body { latitud, longitud, altitud? }
//       Corrige una ubicacion que ya existe (si no existe responde error; usar POST).
//
//   Validaciones: el cliente debe estar asignado a la ruta (RUTA_CLIENTE), igual que en la app;
//   latitud -90..90, longitud -180..180, altitud numero (opcional). No se acepta 0,0.
//   FECHA_ACT se pone en cada escritura (utils/ubicacionCliente.js).
//
// Tablas:
//   - erpadmin.CLIENTE_UBICACION -> RUTA, CLIENTE, LATITUD, LONGITUD, ALTITUD
//   - erpadmin.cliente           -> nombre y direccion del cliente (COD_CLT = CLIENTE)
//   - erpadmin.RUTA_RT           -> nombre de la ruta
//
// Filtros (query): ?ruta, ?cliente (codigo exacto), ?q (codigo o nombre del cliente, parcial),
// mas ?page y ?limit.
//
// Notas:
//  - Los nombres se buscan con OUTER APPLY (TOP 1): erpadmin.cliente puede traer el mismo COD_CLT
//    repetido y asi no se duplican filas.
//  - MAPA es un enlace de Google Maps armado con LATITUD/LONGITUD (null si falta alguna).

const { QueryTypes } = require("sequelize");
const { sequelize } = require("../../config/mssql");
const { getPaginacion } = require("../../utils/paginacion");
const { guardarUbicacion, tieneFechaAct } = require("../../utils/ubicacionCliente");

const SELECT_UBICACION = `
  SELECT U.RUTA, R.DESCRIPCION AS RUTA_DESCRIPCION,
         U.CLIENTE, C.NOM_CLT AS CLIENTE_NOMBRE, C.DIR_CLT AS CLIENTE_DIRECCION,
         U.LATITUD, U.LONGITUD, U.ALTITUD, __FECHA_ACT__ AS FECHA_ACT
    FROM COAGRO2.erpadmin.CLIENTE_UBICACION U
    OUTER APPLY (SELECT TOP 1 NOM_CLT, DIR_CLT FROM COAGRO2.erpadmin.cliente
                  WHERE COD_CLT = U.CLIENTE) C
    OUTER APPLY (SELECT TOP 1 DESCRIPCION FROM COAGRO2.erpadmin.RUTA_RT
                  WHERE RUTA = U.RUTA) R`;

// FECHA_ACT como 'YYYY-MM-DD HH:MM:SS' (null si la columna aun no existe: docs/fr-cliente-ubicacion-fecha.sql).
const selectUbicacion = async () =>
  SELECT_UBICACION.replace(
    "__FECHA_ACT__",
    (await tieneFechaAct()) ? "CONVERT(varchar(19), U.FECHA_ACT, 120)" : "CAST(NULL AS varchar(19))"
  );

const texto = (v) => (v === undefined || v === null ? "" : String(v).trim());

const conMapa = (fila) =>
  Object.fromEntries(
    Object.entries({
      ...fila,
      MAPA:
        fila.LATITUD !== null && fila.LONGITUD !== null
          ? `https://www.google.com/maps?q=${fila.LATITUD},${fila.LONGITUD}`
          : null,
    }).map(([k, v]) => [k, typeof v === "string" ? v.trim() : v])
  );

// Arma el WHERE y los replacements a partir del query string.
const armarFiltros = (query) => {
  const ruta = texto(query.ruta);
  const cliente = texto(query.cliente);
  const q = texto(query.q);
  const condiciones = [];
  const replacements = {};

  if (ruta) {
    condiciones.push("U.RUTA = :ruta");
    replacements.ruta = ruta;
  }
  if (cliente) {
    condiciones.push("U.CLIENTE = :cliente");
    replacements.cliente = cliente;
  }
  if (q) {
    condiciones.push("(U.CLIENTE LIKE :q OR C.NOM_CLT LIKE :q)");
    replacements.q = `%${q}%`;
  }

  return {
    where: condiciones.length ? `WHERE ${condiciones.join(" AND ")}` : "",
    replacements,
  };
};

// GET /fr/clienteUbicacion?ruta=&cliente=&q=&page=1&limit=20
const getClientesUbicacion = async (req, res) => {
  try {
    const filtros = armarFiltros(req.query);
    const { page, limit, offset } = getPaginacion(req.query);

    const [rows, conteo] = await Promise.all([
      sequelize.query(
        `${await selectUbicacion()}
          ${filtros.where}
          ORDER BY U.RUTA, U.CLIENTE
          OFFSET :offset ROWS FETCH NEXT :limit ROWS ONLY`,
        {
          replacements: { ...filtros.replacements, offset, limit },
          type: QueryTypes.SELECT,
        }
      ),
      // El filtro ?q usa el nombre del cliente, por eso el conteo tambien lleva el OUTER APPLY.
      sequelize.query(
        `SELECT COUNT(*) AS TOTAL
           FROM COAGRO2.erpadmin.CLIENTE_UBICACION U
           OUTER APPLY (SELECT TOP 1 NOM_CLT FROM COAGRO2.erpadmin.cliente
                         WHERE COD_CLT = U.CLIENTE) C
          ${filtros.where}`,
        { replacements: filtros.replacements, type: QueryTypes.SELECT }
      ),
    ]);

    const total = conteo[0].TOTAL;
    res.send({
      result: rows.map(conMapa),
      success: true,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.max(Math.ceil(total / limit), 1),
      },
    });
  } catch (error) {
    console.log(error);
    res.send({
      result: {},
      success: false,
      errors: ["Error al consultar las ubicaciones de clientes"],
    });
  }
};

// GET /fr/clienteUbicacion/:ruta/:cliente
const getClienteUbicacion = async (req, res) => {
  try {
    const [fila] = await sequelize.query(
      `${await selectUbicacion()}
        WHERE U.RUTA = :ruta AND U.CLIENTE = :cliente`,
      {
        replacements: { ruta: texto(req.params.ruta), cliente: texto(req.params.cliente) },
        type: QueryTypes.SELECT,
      }
    );
    if (!fila) {
      return res.send({
        result: {},
        success: false,
        errors: [`El cliente ${req.params.cliente} no tiene ubicacion registrada en la ruta ${req.params.ruta}`],
      });
    }
    res.send({ result: conMapa(fila), success: true });
  } catch (error) {
    console.log(error);
    res.send({
      result: {},
      success: false,
      errors: ["Error al consultar la ubicacion del cliente"],
    });
  }
};

// ---------- Escritura (web) ----------

const MAX_FILAS = 5000;
const LARGO_LLAVE = 20;

// Numero o null si viene vacio; NaN si no es numero.
const numero = (v) => {
  if (v === undefined || v === null || String(v).trim() === "") return null;
  const n = Number(String(v).trim());
  return Number.isFinite(n) ? n : NaN;
};

// Acepta latitud/LATITUD, etc. Devuelve { valores } o { error }.
const leerCoordenadas = (b) => {
  const LATITUD = numero(b.latitud ?? b.LATITUD);
  const LONGITUD = numero(b.longitud ?? b.LONGITUD);
  const ALTITUD = numero(b.altitud ?? b.ALTITUD);
  if (LATITUD === null || LONGITUD === null) return { error: "latitud y longitud son obligatorias" };
  if (Number.isNaN(LATITUD) || LATITUD < -90 || LATITUD > 90) return { error: "latitud debe ser un numero entre -90 y 90" };
  if (Number.isNaN(LONGITUD) || LONGITUD < -180 || LONGITUD > 180) {
    return { error: "longitud debe ser un numero entre -180 y 180" };
  }
  if (LATITUD === 0 && LONGITUD === 0) return { error: "La coordenada 0,0 no es valida" };
  if (Number.isNaN(ALTITUD)) return { error: "altitud debe ser un numero" };
  return { valores: { LATITUD, LONGITUD, ALTITUD } };
};

const validarLlave = (RUTA, CLIENTE) => {
  if (!RUTA || !CLIENTE) return "ruta y cliente son obligatorios";
  if (RUTA.length > LARGO_LLAVE || CLIENTE.length > LARGO_LLAVE) {
    return `ruta y cliente admiten maximo ${LARGO_LLAVE} caracteres`;
  }
  return null;
};

// Set 'RUTA|CLIENTE' de las asignaciones existentes para las llaves pedidas (por lotes de rutas).
const asignacionesDe = async (llaves) => {
  const rutas = [...new Set(llaves.map((l) => l.RUTA))];
  const set = new Set();
  for (let i = 0; i < rutas.length; i += 500) {
    const filas = await sequelize.query(
      `SELECT LTRIM(RTRIM(RUTA)) AS RUTA, LTRIM(RTRIM(CLIENTE)) AS CLIENTE
         FROM COAGRO2.erpadmin.RUTA_CLIENTE
        WHERE RUTA IN (:rutas)`,
      { replacements: { rutas: rutas.slice(i, i + 500) }, type: QueryTypes.SELECT }
    );
    filas.forEach((f) => set.add(`${f.RUTA}|${f.CLIENTE}`));
  }
  return set;
};

// POST /fr/clienteUbicacion   { ruta, cliente, latitud, longitud, altitud? } | [ ... ]
const postClienteUbicacion = async (req, res) => {
  try {
    const esArreglo = Array.isArray(req.body);
    const entrada = esArreglo ? req.body : [req.body || {}];
    if (!entrada.length) return res.send({ result: {}, success: false, errors: ["No se envio ninguna ubicacion"] });
    if (entrada.length > MAX_FILAS) {
      return res.send({ result: {}, success: false, errors: [`Maximo ${MAX_FILAS} ubicaciones por envio`] });
    }

    const filas = entrada.map((b) => {
      b = b || {};
      const RUTA = texto(b.ruta ?? b.RUTA);
      const CLIENTE = texto(b.cliente ?? b.CLIENTE);
      const error = validarLlave(RUTA, CLIENTE);
      if (error) return { RUTA, CLIENTE, error };
      const c = leerCoordenadas(b);
      return c.error ? { RUTA, CLIENTE, error: c.error } : { RUTA, CLIENTE, ...c.valores };
    });

    // Una llave repetida en el mismo envio: gana la ultima, las anteriores se reportan.
    const ultima = new Map();
    filas.forEach((f, i) => !f.error && ultima.set(`${f.RUTA}|${f.CLIENTE}`, i));
    const validas = filas.filter((f) => !f.error);
    const asignadas = validas.length ? await asignacionesDe(validas) : new Set();

    const resultado = [];
    const resumen = { total: filas.length, insertados: 0, actualizados: 0, errores: 0 };
    for (let i = 0; i < filas.length; i++) {
      const f = filas[i];
      const salida = { ruta: f.RUTA, cliente: f.CLIENTE };
      const clave = `${f.RUTA}|${f.CLIENTE}`;
      let error = f.error;
      if (!error && ultima.get(clave) !== i) error = "Viene repetido en el envio; se uso la ultima fila";
      if (!error && !asignadas.has(clave)) error = `El cliente ${f.CLIENTE} no esta asignado a la ruta ${f.RUTA}`;
      if (error) {
        resumen.errores++;
        resultado.push({ ...salida, ok: false, error });
        continue;
      }
      try {
        const accion = await guardarUbicacion(f);
        resumen[accion === "insertado" ? "insertados" : "actualizados"]++;
        resultado.push({ ...salida, ok: true, accion });
      } catch (e) {
        console.log(e);
        resumen.errores++;
        resultado.push({ ...salida, ok: false, error: "Error al guardar la ubicacion" });
      }
    }

    if (!esArreglo) {
      const r = resultado[0];
      return res.send({ result: r, success: r.ok, errors: r.ok ? [] : [r.error] });
    }
    res.send({
      result: { resumen, filas: resultado },
      success: resumen.errores === 0,
      errors: resumen.errores ? [`${resumen.errores} de ${resumen.total} ubicaciones no se guardaron`] : [],
    });
  } catch (error) {
    console.log(error);
    res.send({ result: {}, success: false, errors: ["Error al guardar las ubicaciones de clientes"] });
  }
};

// PUT /fr/clienteUbicacion/:ruta/:cliente   { latitud, longitud, altitud? }
const putClienteUbicacion = async (req, res) => {
  try {
    const RUTA = texto(req.params.ruta);
    const CLIENTE = texto(req.params.cliente);
    const errorLlave = validarLlave(RUTA, CLIENTE);
    if (errorLlave) return res.send({ result: {}, success: false, errors: [errorLlave] });
    const c = leerCoordenadas(req.body || {});
    if (c.error) return res.send({ result: {}, success: false, errors: [c.error] });

    const accion = await guardarUbicacion({ RUTA, CLIENTE, ...c.valores }, { soloActualizar: true });
    if (!accion) {
      return res.send({
        result: {},
        success: false,
        errors: [`El cliente ${CLIENTE} no tiene ubicacion registrada en la ruta ${RUTA}`],
      });
    }
    return getClienteUbicacion(req, res);
  } catch (error) {
    console.log(error);
    res.send({ result: {}, success: false, errors: ["Error al actualizar la ubicacion del cliente"] });
  }
};

module.exports = { getClientesUbicacion, getClienteUbicacion, postClienteUbicacion, putClienteUbicacion };
