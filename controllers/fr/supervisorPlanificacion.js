//
// Ruteo Supervisor - planificacion de rutas (Fase 3). Solo rutas/handhelds de su alcance HOY.
//
// RUTA_CLIENTE (RUTA + CLIENTE + DIA, ORDEN) es la fuente de la programacion: CargaAlMovil la LEE para
// armar erpadmin.cliente / visitas_rt / alFAC_RUTA_ORDEN de las handhelds, asi que los cambios llegan
// a la handheld en la siguiente carga (y /fr/sync/clientes ya los ve). Decision del usuario 2026-12-08:
// el supervisor si edita RUTA_CLIENTE (datos, no estructura). Un cliente tiene un solo dia por ruta.
// RUTA_CLIENTE.CLIENTE = CLIENTE_ASOC_RT.CODIGO; al asignar un cliente del ERP que no esta asociado se
// crea su CLIENTE_ASOC_RT (CODIGO = CLIENTE, COMPANIA 'COAGRO', BODEGA_CONSIGNA 'ND', como las demas).
// Cada cambio renumera el ORDEN del dia afectado (1..n).
//
// GET    /fr/supervisor/planificacion                         rutas del equipo: clientes por dia, semanas, reasignacion
// GET    /fr/supervisor/planificacion/:ruta?dia=1..7          dias de la ruta + clientes del dia (default hoy)
// PUT    /fr/supervisor/planificacion/:ruta/dia/:dia/orden    { clientes: [codigos en el orden nuevo] }
// POST   /fr/supervisor/planificacion/:ruta/cliente           { cliente, dia, posicion? }  asignar
// PUT    /fr/supervisor/planificacion/:ruta/cliente/:cliente  { dia?, rutaDestino?, posicion? }  mover
// DELETE /fr/supervisor/planificacion/:ruta/cliente/:cliente  quitar de la ruta
// PUT    /fr/supervisor/planificacion/:ruta/semanas           { semanas: [1..4] } ([] = todas las semanas)
// GET    /fr/supervisor/clientesSinRuta?alcance=equipo|todos&diasNuevos=&buscar=&page=&limit=
// GET    /fr/supervisor/reasignaciones?estado=vigentes|todas
// POST   /fr/supervisor/reasignaciones                        { ruta, handheldDestino, fechaDesde, fechaHasta, motivo? }
// PUT    /fr/supervisor/reasignaciones/:id/anular

const { QueryTypes } = require("sequelize");
const { sequelize } = require("../../config/mssql");
const { alcanceSupervisor } = require("../../utils/equipoSupervisor");
const { getPaginacion } = require("../../utils/paginacion");
const { semanasPorRuta, semanaDelMes, limpiarCacheSemanas } = require("../../utils/rutaSemana");
const {
  TABLA: TABLA_REASIG,
  FALTA_SCRIPT: FALTA_REASIG,
  tieneTablaReasignacion,
} = require("../../utils/reasignacionRuta");

const txt = (v) => (v === undefined || v === null ? "" : String(v).trim());
const fallo = (res, mensaje) => res.send({ result: {}, success: false, errors: [mensaje] });
const ok = (res, result, extra = {}) => res.send({ result, success: true, errors: [], ...extra });
const usuarioId = (req) => req.mobile.usuario.usuario_id;
const usuarioEmail = (req) => txt(req.mobile.usuario.email) || String(req.mobile.usuario.usuario_id);
const mismo = (a, b) => txt(a).toUpperCase() === txt(b).toUpperCase();
const FECHA = /^\d{4}-\d{2}-\d{2}$/;
const DIAS = { 1: "Lunes", 2: "Martes", 3: "Miercoles", 4: "Jueves", 5: "Viernes", 6: "Sabado", 7: "Domingo" };
const MAX_DIAS_REASIGNACION = 90;
const T_RC = "COAGRO2.erpadmin.RUTA_CLIENTE";

const diaValido = (v) => /^[1-7]$/.test(txt(v));
const fechaValida = (f) => {
  if (!FECHA.test(f)) return false;
  const d = new Date(`${f}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === f;
};

const hoyServidor = async () => {
  const [r] = await sequelize.query(
    `SELECT CONVERT(varchar(10), GETDATE(), 23) AS HOY, (DATEPART(weekday, GETDATE()) + @@DATEFIRST - 2) % 7 + 1 AS DIA`,
    { type: QueryTypes.SELECT }
  );
  return { hoy: r.HOY, dia: Number(r.DIA) };
};

// Ruta del alcance de hoy (objeto de alcanceSupervisor.rutas) o null.
const rutaDelEquipo = (alcance, ruta) => alcance.rutas.find((r) => mismo(r.RUTA, ruta)) || null;

// ---------- Consulta ----------

// Reasignaciones vigentes o futuras por ruta (si existe la tabla).
const reasignacionesPorRuta = async (rutas) => {
  if (!rutas.length || !(await tieneTablaReasignacion())) return new Map();
  const filas = await sequelize.query(
    `SELECT ID, LTRIM(RTRIM(RUTA)) AS RUTA, LTRIM(RTRIM(HANDHELD_DESTINO)) AS HANDHELD_DESTINO,
            CONVERT(varchar(10), FECHA_DESDE, 23) AS FECHA_DESDE, CONVERT(varchar(10), FECHA_HASTA, 23) AS FECHA_HASTA,
            MOTIVO, CASE WHEN CAST(GETDATE() AS date) BETWEEN FECHA_DESDE AND FECHA_HASTA THEN 'S' ELSE 'N' END AS VIGENTE
       FROM ${TABLA_REASIG}
      WHERE ACTIVA = 'S' AND FECHA_HASTA >= CAST(GETDATE() AS date) AND RUTA IN (:rutas)
      ORDER BY FECHA_DESDE`,
    { replacements: { rutas }, type: QueryTypes.SELECT }
  );
  const mapa = new Map();
  for (const f of filas) {
    const k = f.RUTA.toUpperCase();
    if (!mapa.has(k)) mapa.set(k, []);
    mapa.get(k).push(f);
  }
  return mapa;
};

// GET /fr/supervisor/planificacion
const getPlanificacion = async (req, res) => {
  try {
    const [alcance, semanas, { hoy }] = await Promise.all([
      alcanceSupervisor(usuarioId(req)),
      semanasPorRuta(),
      hoyServidor(),
    ]);
    const codigos = alcance.codigosRuta;
    const [conteos, reasig] = await Promise.all([
      codigos.length
        ? sequelize.query(
            `SELECT LTRIM(RTRIM(RUTA)) AS RUTA, DIA, COUNT(*) AS N FROM ${T_RC} WHERE RUTA IN (:rutas) GROUP BY RUTA, DIA`,
            { replacements: { rutas: codigos }, type: QueryTypes.SELECT }
          )
        : [],
      reasignacionesPorRuta(codigos),
    ]);
    const nombreVendedor = new Map(alcance.vendedores.map((v) => [v.VENDEDOR, v.NOMBRE]));
    const rutas = alcance.rutas.map((r) => {
      const porDia = {};
      for (const c of conteos.filter((x) => mismo(x.RUTA, r.RUTA))) porDia[c.DIA] = c.N;
      return {
        RUTA: r.RUTA,
        DESCRIPCION: r.DESCRIPCION,
        VENDEDOR: r.VENDEDOR,
        NOMBRE_VENDEDOR: nombreVendedor.get(r.VENDEDOR) || null,
        HANDHELD: r.HANDHELD,
        semanas: semanas.get(r.RUTA.toUpperCase()) || null,
        clientesPorDia: porDia,
        totalClientes: Object.values(porDia).reduce((s, n) => s + n, 0),
        reasignaciones: reasig.get(r.RUTA.toUpperCase()) || [],
      };
    });
    ok(res, {
      hoy,
      semanaDelMes: semanaDelMes(hoy),
      semanasHabilitadas: semanas.size > 0,
      reasignacionHabilitada: await tieneTablaReasignacion(),
      dias: DIAS,
      rutas,
    });
  } catch (error) {
    console.log(error);
    fallo(res, "Error al consultar la planificacion");
  }
};

// GET /fr/supervisor/planificacion/:ruta?dia=
const getPlanificacionRuta = async (req, res) => {
  try {
    const [alcance, semanas, { dia: diaHoy }] = await Promise.all([
      alcanceSupervisor(usuarioId(req)),
      semanasPorRuta(),
      hoyServidor(),
    ]);
    const r = rutaDelEquipo(alcance, req.params.ruta);
    if (!r) return fallo(res, `La ruta ${txt(req.params.ruta)} no es de su equipo`);
    if (txt(req.query.dia) && !diaValido(req.query.dia)) return fallo(res, "dia debe ser un numero de 1 (lunes) a 7 (domingo)");
    const dia = txt(req.query.dia) ? Number(req.query.dia) : diaHoy;

    const [conteos, clientes] = await Promise.all([
      sequelize.query(`SELECT DIA, COUNT(*) AS N FROM ${T_RC} WHERE RUTA = :ruta GROUP BY DIA ORDER BY DIA`, {
        replacements: { ruta: r.RUTA },
        type: QueryTypes.SELECT,
      }),
      sequelize.query(
        `SELECT LTRIM(RTRIM(RC.CLIENTE)) AS CLIENTE, RC.ORDEN, C.NOMBRE, C.ALIAS,
                LEFT(LTRIM(REPLACE(CAST(C.DIRECCION AS varchar(400)), 'DETALLE:', '')), 200) AS DIRECCION,
                LTRIM(RTRIM(C.TELEFONO1)) AS TELEFONO,
                (SELECT CONVERT(varchar(19), MAX(V.INICIO), 120) FROM COAGRO2.erpadmin.VISITA V
                  WHERE V.CLIENTE = RC.CLIENTE) AS ULTIMA_VISITA,
                (SELECT CONVERT(varchar(10), MAX(F.FECHA), 23) FROM COAGRO2.CINCOH.FACTURA F
                  WHERE F.CLIENTE = ISNULL(A.CLIENTE, RC.CLIENTE) AND F.TIPO_DOCUMENTO = 'F' AND F.ANULADA = 'N') AS ULTIMA_COMPRA,
                UB.LATITUD, UB.LONGITUD
           FROM ${T_RC} RC
           LEFT JOIN COAGRO2.erpadmin.CLIENTE_ASOC_RT A ON A.CODIGO = RC.CLIENTE
           LEFT JOIN COAGRO2.CINCOH.CLIENTE C ON C.CLIENTE = ISNULL(A.CLIENTE, RC.CLIENTE)
           OUTER APPLY (SELECT TOP 1 CAST(U.LATITUD AS float) AS LATITUD, CAST(U.LONGITUD AS float) AS LONGITUD
                          FROM COAGRO2.erpadmin.CLIENTE_UBICACION U WHERE U.CLIENTE = RC.CLIENTE
                         ORDER BY CASE WHEN U.RUTA = RC.RUTA THEN 0 ELSE 1 END) UB
          WHERE RC.RUTA = :ruta AND RC.DIA = :dia
          ORDER BY RC.ORDEN, RC.CLIENTE`,
        { replacements: { ruta: r.RUTA, dia }, type: QueryTypes.SELECT }
      ),
    ]);
    // Otras rutas/dias de los mismos clientes (rutas por semana, varios vendedores).
    const codigos = clientes.map((c) => c.CLIENTE);
    const otras = codigos.length
      ? await sequelize.query(
          `SELECT LTRIM(RTRIM(CLIENTE)) AS CLIENTE, LTRIM(RTRIM(RUTA)) AS RUTA, DIA FROM ${T_RC}
            WHERE CLIENTE IN (:codigos) AND RUTA <> :ruta ORDER BY RUTA`,
          { replacements: { codigos, ruta: r.RUTA }, type: QueryTypes.SELECT }
        )
      : [];
    const porDia = Object.fromEntries(conteos.map((c) => [c.DIA, c.N]));
    ok(res, {
      RUTA: r.RUTA,
      DESCRIPCION: r.DESCRIPCION,
      VENDEDOR: r.VENDEDOR,
      HANDHELD: r.HANDHELD,
      semanas: semanas.get(r.RUTA.toUpperCase()) || null,
      dia,
      nombreDia: DIAS[dia],
      dias: Object.entries(DIAS).map(([d, nombre]) => ({ dia: Number(d), nombre, clientes: porDia[d] || 0 })),
      clientes: clientes.map((c) => ({
        ...c,
        NOMBRE: c.NOMBRE ? txt(c.NOMBRE) : null,
        ALIAS: c.ALIAS ? txt(c.ALIAS) : null,
        otrasRutas: otras.filter((o) => o.CLIENTE === c.CLIENTE).map((o) => ({ RUTA: o.RUTA, DIA: o.DIA })),
      })),
    });
  } catch (error) {
    console.log(error);
    fallo(res, "Error al consultar la ruta");
  }
};

// ---------- Cambios en RUTA_CLIENTE ----------

// Renumera ORDEN 1..n de un dia de la ruta; `primero` = lista de codigos en el orden deseado (el resto
// conserva su orden relativo despues). Inserta `nuevo` en `posicion` (1-based) si viene.
const renumerar = async (ruta, dia, transaction, { orden = null, nuevo = null, posicion = null } = {}) => {
  const filas = await sequelize.query(
    `SELECT LTRIM(RTRIM(CLIENTE)) AS CLIENTE FROM ${T_RC} WITH (UPDLOCK, HOLDLOCK)
      WHERE RUTA = :ruta AND DIA = :dia ORDER BY ORDEN, CLIENTE`,
    { replacements: { ruta, dia }, type: QueryTypes.SELECT, transaction }
  );
  let lista = orden || filas.map((f) => f.CLIENTE).filter((c) => !nuevo || c !== nuevo);
  if (nuevo) {
    const p = posicion && posicion >= 1 ? Math.min(posicion, lista.length + 1) : lista.length + 1;
    lista = [...lista.slice(0, p - 1), nuevo, ...lista.slice(p - 1)];
  }
  for (const [i, cliente] of lista.entries()) {
    await sequelize.query(`UPDATE ${T_RC} SET ORDEN = :orden WHERE RUTA = :ruta AND DIA = :dia AND CLIENTE = :cliente`, {
      replacements: { orden: i + 1, ruta, dia, cliente },
      transaction,
    });
  }
  return lista;
};

const filaCliente = async (ruta, cliente, transaction) => {
  const [f] = await sequelize.query(
    `SELECT LTRIM(RTRIM(RUTA)) AS RUTA, LTRIM(RTRIM(CLIENTE)) AS CLIENTE, DIA, ORDEN FROM ${T_RC} WITH (UPDLOCK, HOLDLOCK)
      WHERE RUTA = :ruta AND CLIENTE = :cliente`,
    { replacements: { ruta, cliente }, type: QueryTypes.SELECT, transaction }
  );
  return f || null;
};

const posicionDe = (v) => {
  if (v === undefined || v === null || v === "") return null;
  return /^\d+$/.test(txt(v)) && Number(v) >= 1 ? Number(v) : NaN;
};

// PUT /fr/supervisor/planificacion/:ruta/dia/:dia/orden
const putOrdenDia = async (req, res) => {
  try {
    const alcance = await alcanceSupervisor(usuarioId(req));
    const r = rutaDelEquipo(alcance, req.params.ruta);
    if (!r) return fallo(res, `La ruta ${txt(req.params.ruta)} no es de su equipo`);
    if (!diaValido(req.params.dia)) return fallo(res, "dia debe ser un numero de 1 (lunes) a 7 (domingo)");
    const dia = Number(req.params.dia);
    const clientes = Array.isArray(req.body && req.body.clientes) ? req.body.clientes.map(txt) : null;
    if (!clientes || !clientes.length) return fallo(res, "clientes debe ser un arreglo con los codigos en el orden nuevo");
    if (new Set(clientes).size !== clientes.length) return fallo(res, "clientes trae codigos repetidos");

    const resultado = await sequelize.transaction(async (transaction) => {
      const actuales = await sequelize.query(
        `SELECT LTRIM(RTRIM(CLIENTE)) AS CLIENTE FROM ${T_RC} WITH (UPDLOCK, HOLDLOCK) WHERE RUTA = :ruta AND DIA = :dia`,
        { replacements: { ruta: r.RUTA, dia }, type: QueryTypes.SELECT, transaction }
      );
      const set = new Set(actuales.map((a) => a.CLIENTE));
      const faltan = [...set].filter((c) => !clientes.includes(c));
      const sobran = clientes.filter((c) => !set.has(c));
      if (faltan.length || sobran.length) {
        return {
          error:
            "La lista debe traer exactamente los clientes del dia" +
            (faltan.length ? `; faltan: ${faltan.join(", ")}` : "") +
            (sobran.length ? `; no estan en el dia: ${sobran.join(", ")}` : ""),
        };
      }
      return { orden: await renumerar(r.RUTA, dia, transaction, { orden: clientes }) };
    });
    if (resultado.error) return fallo(res, resultado.error);
    ok(res, { RUTA: r.RUTA, DIA: dia, clientes: resultado.orden.map((c, i) => ({ CLIENTE: c, ORDEN: i + 1 })) });
  } catch (error) {
    console.log(error);
    fallo(res, "Error al ordenar los clientes del dia");
  }
};

// Codigo de ruteo (CLIENTE_ASOC_RT.CODIGO) de un cliente; lo crea si el cliente existe activo en el ERP.
const codigoRuteo = async (cliente, transaction) => {
  const [asoc] = await sequelize.query(
    `SELECT TOP 1 LTRIM(RTRIM(CODIGO)) AS CODIGO FROM COAGRO2.erpadmin.CLIENTE_ASOC_RT
      WHERE CODIGO = :cliente OR CLIENTE = :cliente ORDER BY CASE WHEN CODIGO = :cliente THEN 0 ELSE 1 END`,
    { replacements: { cliente }, type: QueryTypes.SELECT, transaction }
  );
  if (asoc) return { codigo: asoc.CODIGO, creado: false };
  const [erp] = await sequelize.query(
    `SELECT LTRIM(RTRIM(CLIENTE)) AS CLIENTE, ACTIVO FROM COAGRO2.CINCOH.CLIENTE WHERE CLIENTE = :cliente`,
    { replacements: { cliente }, type: QueryTypes.SELECT, transaction }
  );
  if (!erp) return { error: `El cliente ${cliente} no existe en el ERP` };
  if (txt(erp.ACTIVO) !== "S") return { error: `El cliente ${cliente} esta inactivo en el ERP` };
  await sequelize.query(
    `INSERT INTO COAGRO2.erpadmin.CLIENTE_ASOC_RT (CLIENTE, COMPANIA, CODIGO, BODEGA_CONSIGNA)
     VALUES (:cliente, 'COAGRO', :cliente, 'ND')`,
    { replacements: { cliente: erp.CLIENTE }, transaction }
  );
  return { codigo: erp.CLIENTE, creado: true };
};

// POST /fr/supervisor/planificacion/:ruta/cliente
const postClienteRuta = async (req, res) => {
  try {
    const alcance = await alcanceSupervisor(usuarioId(req));
    const r = rutaDelEquipo(alcance, req.params.ruta);
    if (!r) return fallo(res, `La ruta ${txt(req.params.ruta)} no es de su equipo`);
    const body = req.body || {};
    const cliente = txt(body.cliente);
    if (!cliente) return fallo(res, "cliente es obligatorio");
    if (!diaValido(body.dia)) return fallo(res, "dia debe ser un numero de 1 (lunes) a 7 (domingo)");
    const posicion = posicionDe(body.posicion);
    if (Number.isNaN(posicion)) return fallo(res, "posicion debe ser un entero >= 1");
    const dia = Number(body.dia);

    const resultado = await sequelize.transaction(async (transaction) => {
      const c = await codigoRuteo(cliente, transaction);
      if (c.error) return c;
      const ya = await filaCliente(r.RUTA, c.codigo, transaction);
      if (ya) return { error: `El cliente ${c.codigo} ya esta en la ruta ${r.RUTA} el dia ${ya.DIA} (${DIAS[ya.DIA]}); usa mover` };
      await sequelize.query(`INSERT INTO ${T_RC} (RUTA, CLIENTE, DIA, ORDEN) VALUES (:ruta, :cliente, :dia, 0)`, {
        replacements: { ruta: r.RUTA, cliente: c.codigo, dia },
        transaction,
      });
      const lista = await renumerar(r.RUTA, dia, transaction, { nuevo: c.codigo, posicion });
      return { CLIENTE: c.codigo, ORDEN: lista.indexOf(c.codigo) + 1, asociacionCreada: c.creado };
    });
    if (resultado.error) return fallo(res, resultado.error);
    ok(res, { RUTA: r.RUTA, DIA: dia, ...resultado, aviso: "La handheld lo vera despues de la siguiente carga (CargaAlMovil)" });
  } catch (error) {
    console.log(error);
    fallo(res, "Error al asignar el cliente a la ruta");
  }
};

// PUT /fr/supervisor/planificacion/:ruta/cliente/:cliente  (mover de dia y/o de ruta, o cambiar posicion)
const putMoverCliente = async (req, res) => {
  try {
    const alcance = await alcanceSupervisor(usuarioId(req));
    const origen = rutaDelEquipo(alcance, req.params.ruta);
    if (!origen) return fallo(res, `La ruta ${txt(req.params.ruta)} no es de su equipo`);
    const body = req.body || {};
    const destino = txt(body.rutaDestino) ? rutaDelEquipo(alcance, body.rutaDestino) : origen;
    if (!destino) return fallo(res, `La ruta ${txt(body.rutaDestino)} no es de su equipo`);
    if (txt(body.dia) && !diaValido(body.dia)) return fallo(res, "dia debe ser un numero de 1 (lunes) a 7 (domingo)");
    const posicion = posicionDe(body.posicion);
    if (Number.isNaN(posicion)) return fallo(res, "posicion debe ser un entero >= 1");
    const cliente = txt(req.params.cliente);

    const resultado = await sequelize.transaction(async (transaction) => {
      const actual = await filaCliente(origen.RUTA, cliente, transaction);
      if (!actual) return { error: `El cliente ${cliente} no esta en la ruta ${origen.RUTA}` };
      const dia = txt(body.dia) ? Number(body.dia) : actual.DIA;
      const mismaRuta = destino.RUTA === origen.RUTA;
      if (mismaRuta && dia === actual.DIA && !posicion) return { error: "No hay cambio: indique dia, rutaDestino o posicion" };
      if (!mismaRuta && (await filaCliente(destino.RUTA, cliente, transaction))) {
        return { error: `El cliente ${cliente} ya esta en la ruta ${destino.RUTA}` };
      }
      if (mismaRuta && dia === actual.DIA) {
        await renumerar(origen.RUTA, dia, transaction, { nuevo: cliente, posicion });
      } else {
        await sequelize.query(`DELETE FROM ${T_RC} WHERE RUTA = :ruta AND CLIENTE = :cliente AND DIA = :dia`, {
          replacements: { ruta: origen.RUTA, cliente, dia: actual.DIA },
          transaction,
        });
        await sequelize.query(`INSERT INTO ${T_RC} (RUTA, CLIENTE, DIA, ORDEN) VALUES (:ruta, :cliente, :dia, 0)`, {
          replacements: { ruta: destino.RUTA, cliente, dia },
          transaction,
        });
        await renumerar(origen.RUTA, actual.DIA, transaction);
        await renumerar(destino.RUTA, dia, transaction, { nuevo: cliente, posicion });
      }
      const nueva = await filaCliente(destino.RUTA, cliente, transaction);
      return { antes: { RUTA: origen.RUTA, DIA: actual.DIA, ORDEN: actual.ORDEN }, ahora: nueva };
    });
    if (resultado.error) return fallo(res, resultado.error);
    ok(res, { CLIENTE: cliente, ...resultado });
  } catch (error) {
    console.log(error);
    fallo(res, "Error al mover el cliente");
  }
};

// DELETE /fr/supervisor/planificacion/:ruta/cliente/:cliente
const deleteClienteRuta = async (req, res) => {
  try {
    const alcance = await alcanceSupervisor(usuarioId(req));
    const r = rutaDelEquipo(alcance, req.params.ruta);
    if (!r) return fallo(res, `La ruta ${txt(req.params.ruta)} no es de su equipo`);
    const cliente = txt(req.params.cliente);
    const resultado = await sequelize.transaction(async (transaction) => {
      const actual = await filaCliente(r.RUTA, cliente, transaction);
      if (!actual) return { error: `El cliente ${cliente} no esta en la ruta ${r.RUTA}` };
      await sequelize.query(`DELETE FROM ${T_RC} WHERE RUTA = :ruta AND CLIENTE = :cliente AND DIA = :dia`, {
        replacements: { ruta: r.RUTA, cliente, dia: actual.DIA },
        transaction,
      });
      await renumerar(r.RUTA, actual.DIA, transaction);
      const [{ N }] = await sequelize.query(`SELECT COUNT(*) AS N FROM ${T_RC} WHERE CLIENTE = :cliente`, {
        replacements: { cliente },
        type: QueryTypes.SELECT,
        transaction,
      });
      return { quitado: { RUTA: r.RUTA, DIA: actual.DIA }, otrasRutas: N };
    });
    if (resultado.error) return fallo(res, resultado.error);
    ok(res, { CLIENTE: cliente, ...resultado, sinRuta: resultado.otrasRutas === 0 });
  } catch (error) {
    console.log(error);
    fallo(res, "Error al quitar el cliente de la ruta");
  }
};

// PUT /fr/supervisor/planificacion/:ruta/semanas
const putSemanasRuta = async (req, res) => {
  try {
    const alcance = await alcanceSupervisor(usuarioId(req));
    const r = rutaDelEquipo(alcance, req.params.ruta);
    if (!r) return fallo(res, `La ruta ${txt(req.params.ruta)} no es de su equipo`);
    const semanas = Array.isArray(req.body && req.body.semanas) ? req.body.semanas.map(Number) : null;
    if (!semanas || semanas.some((s) => !Number.isInteger(s) || s < 1 || s > 4)) {
      return fallo(res, "semanas debe ser un arreglo con numeros de 1 a 4 ([] = todas las semanas)");
    }
    const unicas = [...new Set(semanas)].sort();
    const [t] = await sequelize.query("SELECT OBJECT_ID('COAGRO2.erpadmin.FR_RUTA_SEMANA', 'U') AS ID", {
      type: QueryTypes.SELECT,
    });
    if (!t.ID) return fallo(res, "Falta crear FR_RUTA_SEMANA en la base (docs/fr-planificacion.sql)");
    await sequelize.transaction(async (transaction) => {
      await sequelize.query("DELETE FROM COAGRO2.erpadmin.FR_RUTA_SEMANA WHERE RUTA = :ruta", {
        replacements: { ruta: r.RUTA },
        transaction,
      });
      for (const s of unicas) {
        await sequelize.query("INSERT INTO COAGRO2.erpadmin.FR_RUTA_SEMANA (RUTA, SEMANA) VALUES (:ruta, :s)", {
          replacements: { ruta: r.RUTA, s },
          transaction,
        });
      }
    });
    limpiarCacheSemanas();
    ok(res, { RUTA: r.RUTA, semanas: unicas.length ? unicas : null, todasLasSemanas: !unicas.length });
  } catch (error) {
    console.log(error);
    fallo(res, "Error al guardar las semanas de la ruta");
  }
};

// ---------- Clientes sin ruta ----------

// GET /fr/supervisor/clientesSinRuta
const getClientesSinRuta = async (req, res) => {
  try {
    const alcanceTxt = txt(req.query.alcance || "equipo").toLowerCase();
    if (!["equipo", "todos"].includes(alcanceTxt)) return fallo(res, "alcance debe ser equipo o todos");
    const diasNuevos = txt(req.query.diasNuevos);
    if (diasNuevos && (!/^\d+$/.test(diasNuevos) || Number(diasNuevos) < 1 || Number(diasNuevos) > 3650)) {
      return fallo(res, "diasNuevos debe ser un numero entre 1 y 3650");
    }
    const alcance = await alcanceSupervisor(usuarioId(req));
    const filtros = [
      "C.ACTIVO = 'S'",
      `NOT EXISTS (SELECT 1 FROM ${T_RC} RC WHERE RC.CLIENTE = C.CLIENTE)`,
      `NOT EXISTS (SELECT 1 FROM COAGRO2.erpadmin.CLIENTE_ASOC_RT A
                    JOIN ${T_RC} RC ON RC.CLIENTE = A.CODIGO WHERE A.CLIENTE = C.CLIENTE)`,
    ];
    const rep = {};
    if (alcanceTxt === "equipo") {
      if (!alcance.codigosVendedor.length) return ok(res, [], { pagination: { page: 1, limit: 20, total: 0, totalPages: 1 } });
      filtros.push("C.VENDEDOR IN (:vendedores)");
      rep.vendedores = alcance.codigosVendedor;
    }
    if (diasNuevos) {
      filtros.push("C.FECHA_INGRESO >= DATEADD(day, 0 - :dias, CAST(GETDATE() AS date))");
      rep.dias = Number(diasNuevos);
    }
    if (txt(req.query.buscar)) {
      filtros.push("(C.CLIENTE LIKE :buscar OR C.NOMBRE LIKE :buscar OR C.ALIAS LIKE :buscar)");
      rep.buscar = `%${txt(req.query.buscar)}%`;
    }
    const where = filtros.join(" AND ");
    const { page, limit, offset } = getPaginacion(req.query);
    const [[{ TOTAL }], filas] = await Promise.all([
      sequelize.query(`SELECT COUNT(*) AS TOTAL FROM COAGRO2.CINCOH.CLIENTE C WHERE ${where}`, {
        replacements: rep,
        type: QueryTypes.SELECT,
      }),
      sequelize.query(
        `SELECT LTRIM(RTRIM(C.CLIENTE)) AS CLIENTE, LTRIM(RTRIM(C.NOMBRE)) AS NOMBRE, LTRIM(RTRIM(C.ALIAS)) AS ALIAS,
                LEFT(LTRIM(REPLACE(CAST(C.DIRECCION AS varchar(400)), 'DETALLE:', '')), 200) AS DIRECCION,
                LTRIM(RTRIM(C.TELEFONO1)) AS TELEFONO, LTRIM(RTRIM(C.VENDEDOR)) AS VENDEDOR,
                LTRIM(RTRIM(C.ZONA)) AS ZONA, CONVERT(varchar(10), C.FECHA_INGRESO, 23) AS FECHA_INGRESO,
                CASE WHEN EXISTS (SELECT 1 FROM COAGRO2.erpadmin.CLIENTE_ASOC_RT A WHERE A.CLIENTE = C.CLIENTE)
                     THEN 'S' ELSE 'N' END AS ASOCIADO,
                (SELECT CONVERT(varchar(10), MAX(F.FECHA), 23) FROM COAGRO2.CINCOH.FACTURA F
                  WHERE F.CLIENTE = C.CLIENTE AND F.TIPO_DOCUMENTO = 'F' AND F.ANULADA = 'N') AS ULTIMA_COMPRA
           FROM COAGRO2.CINCOH.CLIENTE C
          WHERE ${where}
          ORDER BY C.FECHA_INGRESO DESC, C.CLIENTE
          OFFSET :offset ROWS FETCH NEXT :limit ROWS ONLY`,
        { replacements: { ...rep, offset, limit }, type: QueryTypes.SELECT }
      ),
    ]);
    ok(res, filas, { pagination: { page, limit, total: TOTAL, totalPages: Math.max(Math.ceil(TOTAL / limit), 1) } });
  } catch (error) {
    console.log(error);
    fallo(res, "Error al consultar los clientes sin ruta");
  }
};

// ---------- Reasignacion temporal ----------

// GET /fr/supervisor/reasignaciones
const getReasignaciones = async (req, res) => {
  try {
    if (!(await tieneTablaReasignacion())) return fallo(res, FALTA_REASIG);
    const estado = txt(req.query.estado || "vigentes").toLowerCase();
    if (!["vigentes", "todas"].includes(estado)) return fallo(res, "estado debe ser vigentes o todas");
    const alcance = await alcanceSupervisor(usuarioId(req));
    if (!alcance.codigosRuta.length && !alcance.handhelds.length) return ok(res, []);
    const filas = await sequelize.query(
      `SELECT X.ID, LTRIM(RTRIM(X.RUTA)) AS RUTA, LTRIM(RTRIM(X.HANDHELD_ORIGEN)) AS HANDHELD_ORIGEN,
              LTRIM(RTRIM(X.HANDHELD_DESTINO)) AS HANDHELD_DESTINO,
              CONVERT(varchar(10), X.FECHA_DESDE, 23) AS FECHA_DESDE, CONVERT(varchar(10), X.FECHA_HASTA, 23) AS FECHA_HASTA,
              X.MOTIVO, X.ACTIVA, X.USUARIO_CREA, CONVERT(varchar(19), X.FECHA_CREA, 120) AS FECHA_CREA,
              X.USUARIO_ANULA, CONVERT(varchar(19), X.FECHA_ANULA, 120) AS FECHA_ANULA,
              CASE WHEN X.ACTIVA = 'S' AND CAST(GETDATE() AS date) BETWEEN X.FECHA_DESDE AND X.FECHA_HASTA THEN 'VIGENTE'
                   WHEN X.ACTIVA = 'S' AND X.FECHA_DESDE > CAST(GETDATE() AS date) THEN 'PROGRAMADA'
                   WHEN X.ACTIVA = 'N' THEN 'ANULADA' ELSE 'TERMINADA' END AS ESTADO
         FROM ${TABLA_REASIG} X
        WHERE (X.RUTA IN (:rutas) OR X.HANDHELD_DESTINO IN (:handhelds))
          ${estado === "vigentes" ? "AND X.ACTIVA = 'S' AND X.FECHA_HASTA >= CAST(GETDATE() AS date)" : ""}
        ORDER BY X.FECHA_DESDE DESC, X.ID DESC`,
      {
        replacements: {
          rutas: alcance.codigosRuta.length ? alcance.codigosRuta : ["--"],
          handhelds: alcance.handhelds.length ? alcance.handhelds : ["--"],
        },
        type: QueryTypes.SELECT,
      }
    );
    const vendedorHh = new Map(alcance.rutas.map((r) => [r.HANDHELD, r.VENDEDOR]));
    const vendedorRuta = new Map(alcance.rutas.map((r) => [r.RUTA.toUpperCase(), r.VENDEDOR]));
    ok(
      res,
      filas.map((f) => ({
        ...f,
        VENDEDOR_ORIGEN: vendedorRuta.get(f.RUTA.toUpperCase()) || null,
        VENDEDOR_DESTINO: vendedorHh.get(f.HANDHELD_DESTINO) || null,
      }))
    );
  } catch (error) {
    console.log(error);
    fallo(res, "Error al consultar las reasignaciones");
  }
};

// POST /fr/supervisor/reasignaciones
const postReasignacion = async (req, res) => {
  try {
    if (!(await tieneTablaReasignacion())) return fallo(res, FALTA_REASIG);
    const body = req.body || {};
    const desde = txt(body.fechaDesde);
    const hasta = txt(body.fechaHasta);
    const handheld = txt(body.handheldDestino);
    const motivo = txt(body.motivo);
    if (!txt(body.ruta) || !handheld) return fallo(res, "ruta y handheldDestino son obligatorios");
    if (!fechaValida(desde) || !fechaValida(hasta)) return fallo(res, "fechaDesde y fechaHasta son obligatorias (YYYY-MM-DD)");
    if (hasta < desde) return fallo(res, "fechaHasta no puede ser menor que fechaDesde");
    const dias = (Date.parse(`${hasta}T00:00:00Z`) - Date.parse(`${desde}T00:00:00Z`)) / 86400000 + 1;
    if (dias > MAX_DIAS_REASIGNACION) return fallo(res, `La reasignacion no puede pasar de ${MAX_DIAS_REASIGNACION} dias`);
    if (motivo.length > 200) return fallo(res, "motivo admite un maximo de 200 caracteres");

    const [alcance, { hoy }] = await Promise.all([alcanceSupervisor(usuarioId(req)), hoyServidor()]);
    if (desde < hoy) return fallo(res, "fechaDesde no puede ser anterior a hoy");
    const r = rutaDelEquipo(alcance, body.ruta);
    if (!r) return fallo(res, `La ruta ${txt(body.ruta)} no es de su equipo`);
    const destino = alcance.handhelds.find((h) => mismo(h, handheld));
    if (!destino) return fallo(res, `La handheld ${handheld} no es de su equipo`);
    if (mismo(destino, r.HANDHELD)) return fallo(res, `La ruta ${r.RUTA} ya es de la handheld ${destino}`);
    const [hh] = await sequelize.query("SELECT ESTADO FROM COAGRO2.erpadmin.HANDHELD_RT WHERE HANDHELD = :h", {
      replacements: { h: destino },
      type: QueryTypes.SELECT,
    });
    if (!hh || hh.ESTADO !== "A") return fallo(res, `La handheld ${destino} no esta activa`);

    const resultado = await sequelize.transaction(async (transaction) => {
      const [cruce] = await sequelize.query(
        `SELECT TOP 1 ID, LTRIM(RTRIM(HANDHELD_DESTINO)) AS HANDHELD_DESTINO,
                CONVERT(varchar(10), FECHA_DESDE, 23) AS FECHA_DESDE, CONVERT(varchar(10), FECHA_HASTA, 23) AS FECHA_HASTA
           FROM ${TABLA_REASIG} WITH (UPDLOCK, HOLDLOCK)
          WHERE RUTA = :ruta AND ACTIVA = 'S' AND FECHA_DESDE <= CAST(:hasta AS date) AND FECHA_HASTA >= CAST(:desde AS date)`,
        { replacements: { ruta: r.RUTA, desde: desde.replace(/-/g, ""), hasta: hasta.replace(/-/g, "") }, type: QueryTypes.SELECT, transaction }
      );
      if (cruce) {
        return {
          error: `La ruta ${r.RUTA} ya esta reasignada a ${cruce.HANDHELD_DESTINO} del ${cruce.FECHA_DESDE} al ${cruce.FECHA_HASTA} (id ${cruce.ID})`,
        };
      }
      const [fila] = await sequelize.query(
        `INSERT INTO ${TABLA_REASIG} (RUTA, HANDHELD_ORIGEN, HANDHELD_DESTINO, FECHA_DESDE, FECHA_HASTA, MOTIVO, USUARIO_CREA)
         OUTPUT INSERTED.ID
         VALUES (:ruta, :origen, :destino, CAST(:desde AS date), CAST(:hasta AS date), :motivo, :usuario)`,
        {
          replacements: {
            ruta: r.RUTA,
            origen: r.HANDHELD || null,
            destino,
            desde: desde.replace(/-/g, ""),
            hasta: hasta.replace(/-/g, ""),
            motivo: motivo || null,
            usuario: usuarioEmail(req).slice(0, 100),
          },
          type: QueryTypes.SELECT,
          transaction,
        }
      );
      return { ID: fila.ID };
    });
    if (resultado.error) return fallo(res, resultado.error);
    ok(res, {
      ID: resultado.ID,
      RUTA: r.RUTA,
      HANDHELD_ORIGEN: r.HANDHELD,
      HANDHELD_DESTINO: destino,
      FECHA_DESDE: desde,
      FECHA_HASTA: hasta,
      aviso: `Desde el ${desde}, la handheld ${destino} debe sincronizar para recibir la ruta ${r.RUTA}`,
    });
  } catch (error) {
    console.log(error);
    fallo(res, "Error al crear la reasignacion");
  }
};

// PUT /fr/supervisor/reasignaciones/:id/anular
const putAnularReasignacion = async (req, res) => {
  try {
    if (!(await tieneTablaReasignacion())) return fallo(res, FALTA_REASIG);
    const id = txt(req.params.id);
    if (!/^\d+$/.test(id)) return fallo(res, "id debe ser un numero");
    const alcance = await alcanceSupervisor(usuarioId(req));
    const [x] = await sequelize.query(`SELECT ID, LTRIM(RTRIM(RUTA)) AS RUTA, ACTIVA FROM ${TABLA_REASIG} WHERE ID = :id`, {
      replacements: { id: Number(id) },
      type: QueryTypes.SELECT,
    });
    if (!x) return fallo(res, `No existe la reasignacion ${id}`);
    if (!rutaDelEquipo(alcance, x.RUTA)) return fallo(res, `La ruta ${x.RUTA} no es de su equipo`);
    if (x.ACTIVA === "N") return ok(res, { ID: x.ID, ACTIVA: "N", yaAnulada: true });
    await sequelize.query(
      `UPDATE ${TABLA_REASIG} SET ACTIVA = 'N', USUARIO_ANULA = :usuario, FECHA_ANULA = GETDATE() WHERE ID = :id AND ACTIVA = 'S'`,
      { replacements: { id: x.ID, usuario: usuarioEmail(req).slice(0, 100) } }
    );
    ok(res, { ID: x.ID, ACTIVA: "N", yaAnulada: false });
  } catch (error) {
    console.log(error);
    fallo(res, "Error al anular la reasignacion");
  }
};

module.exports = {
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
};
