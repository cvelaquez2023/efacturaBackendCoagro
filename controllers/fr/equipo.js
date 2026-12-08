//
// Equipos de venta del Ruteo Supervisor (docs/fr-equipo-supervisor.sql). Web, rol Admin y Supervisor.
//
// Un equipo tiene supervisores (usuarios web/movil con rol Supervisor, dte.dbo.usuario) y vendedores
// del ERP (CINCOH.VENDEDOR) con vigencia FECHA_DESDE / FECHA_HASTA (null = sigue en el equipo).
// Regla: un vendedor esta en UN solo equipo por fecha (sin traslapes, en cualquier equipo).
// ID_LIDER liga el equipo con CINCOH.Lider de metas (opcion C), un lider por equipo.
//
// Endpoints (/api/v1/fr/equipo):
//   GET    /                          ?activo=S|N&q=&page=&limit=  lista con supervisores y vendedores vigentes hoy
//   GET    /supervisores              usuarios activos con rol Supervisor (para elegir)
//   GET    /asignaciones              ?vendedor=&equipoId=&fecha=YYYY-MM-DD  asignaciones (historial)
//   GET    /:id                       equipo con supervisores y TODAS sus asignaciones (VIGENTE S/N)
//   POST   /                          { nombre, idLider?, activo?, supervisores?: [usuarioId] }
//   PUT    /:id                       { nombre?, idLider? (null = quitar), activo? }
//   DELETE /:id                       solo si nunca tuvo vendedores (si no, desactivarlo)
//   POST   /:id/supervisor            { usuarioId }
//   DELETE /:id/supervisor/:usuarioId
//   POST   /:id/vendedor              { vendedor, fechaDesde, fechaHasta?, cerrarAnterior? }
//          cerrarAnterior = true: si el vendedor sigue en otro equipo desde antes de fechaDesde,
//          esa asignacion se cierra el dia anterior (mover de equipo en un paso).
//   PUT    /vendedor/:asignacionId    { fechaDesde?, fechaHasta? (null = reabrir) }
//   DELETE /vendedor/:asignacionId    borrar una asignacion capturada por error
//
// Respuesta: { result, success, errors } (+ advertencias cuando aplica, + pagination en la lista).
// Fechas: 'YYYY-MM-DD' (se leen como texto con CONVERT 23, sin desfase de zona horaria).

const { QueryTypes } = require("sequelize");
const { sequelize } = require("../../config/mssql");
const { getPaginacion } = require("../../utils/paginacion");
const { vacio, toSN, usuarioActual } = require("../../utils/alcanceFr");

const T_EQUIPO = "COAGRO2.erpadmin.FR_EQUIPO";
const T_SUP = "COAGRO2.erpadmin.FR_EQUIPO_SUPERVISOR";
const T_VEN = "COAGRO2.erpadmin.FR_EQUIPO_VENDEDOR";
const HOY = "CAST(GETDATE() AS date)";

const txt = (v) => (v === undefined || v === null ? "" : String(v).trim());
const error = (res, errores) =>
  res.send({ result: {}, success: false, errors: Array.isArray(errores) ? errores : [errores] });

const parseErrores = (e, fallback) => {
  const n = e && e.parent && e.parent.number;
  if (n === 8152 || n === 2628) return ["Un valor supera el tamano permitido. Largos: NOMBRE 60, VENDEDOR 4."];
  if (n === 2627 || n === 2601) return ["Ya existe un equipo con ese nombre o con ese lider."];
  if (n === 547) return ["Los datos no cumplen las reglas de la tabla (equipo, vendedor o lider inexistente, o fechas invalidas)."];
  if (n === 208) return ["Las tablas de equipos no existen todavia: correr docs/fr-equipo-supervisor.sql."];
  return [fallback];
};

const q = (sql, replacements = {}, transaction) =>
  sequelize.query(sql, { replacements, type: QueryTypes.SELECT, transaction });
const exec = (sql, replacements = {}, transaction) =>
  sequelize.query(sql, { replacements, transaction });

// --- Validaciones -------------------------------------------------------------------------------

const esFecha = (v) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
};

// undefined = no vino; null = vino vacio; string = fecha valida; false = invalida.
const leerFecha = (v) => {
  if (v === undefined) return undefined;
  if (vacio(v)) return null;
  const f = txt(v).slice(0, 10);
  return esFecha(f) ? f : false;
};

const idValido = (v) => /^\d+$/.test(txt(v)) && Number(v) > 0;

const buscarEquipo = async (id, t) => {
  const [e] = await q(`SELECT ID, NOMBRE, ID_LIDER, ACTIVO FROM ${T_EQUIPO} WHERE ID = :id`, { id: Number(id) }, t);
  return e || null;
};

// Usuario activo con rol Supervisor. Devuelve { usuario } o { error }.
const validarSupervisor = async (usuarioId) => {
  if (!idValido(usuarioId)) return { error: "usuarioId debe ser un numero" };
  const [u] = await q(
    `SELECT usuario_id, email, nombres, rol, activo FROM dte.dbo.usuario WHERE usuario_id = :id`,
    { id: Number(usuarioId) }
  );
  if (!u) return { error: `El usuario ${usuarioId} no existe` };
  if (txt(u.rol).toUpperCase() !== "SUPERVISOR") return { error: `El usuario ${u.email} no tiene rol Supervisor` };
  if (!u.activo) return { error: `El usuario ${u.email} esta inactivo` };
  return { usuario: u };
};

// null = sin error. idEquipo: el equipo que se edita (para no chocar consigo mismo).
const validarLider = async (idLider, idEquipo = null) => {
  if (idLider === null) return null;
  if (!idValido(idLider)) return "idLider debe ser un numero";
  const [l] = await q(`SELECT id, nombre FROM COAGRO2.CINCOH.Lider WHERE id = :id`, { id: Number(idLider) });
  if (!l) return `El lider ${idLider} no existe en metas (CINCOH.Lider)`;
  const [otro] = await q(
    `SELECT ID, NOMBRE FROM ${T_EQUIPO} WHERE ID_LIDER = :id AND (:idEquipo IS NULL OR ID <> :idEquipo)`,
    { id: Number(idLider), idEquipo }
  );
  if (otro) return `El lider ${l.nombre} ya esta ligado al equipo ${otro.NOMBRE}`;
  return null;
};

const leerEquipo = (body) => {
  const campos = {};
  if (body.nombre !== undefined) campos.NOMBRE = txt(body.nombre);
  if (body.idLider !== undefined) campos.ID_LIDER = vacio(body.idLider) ? null : body.idLider;
  const activo = toSN(body.activo);
  if (activo) campos.ACTIVO = activo;
  return campos;
};

// Asignaciones del vendedor que se cruzan con [desde, hasta] (hasta null = sin fin), sin contar `excluir`.
// Bloquea las filas del vendedor hasta el fin de la transaccion (dos altas a la vez no se cruzan).
const traslapes = async ({ vendedor, desde, hasta, excluir = null }, t) =>
  q(
    `SELECT EV.ID, EV.EQUIPO_ID, E.NOMBRE AS EQUIPO,
            CONVERT(varchar(10), EV.FECHA_DESDE, 23) AS FECHA_DESDE,
            CONVERT(varchar(10), EV.FECHA_HASTA, 23) AS FECHA_HASTA
       FROM ${T_VEN} EV WITH (UPDLOCK, HOLDLOCK)
       JOIN ${T_EQUIPO} E ON E.ID = EV.EQUIPO_ID
      WHERE EV.VENDEDOR = :vendedor
        AND (:excluir IS NULL OR EV.ID <> :excluir)
        AND EV.FECHA_DESDE <= ISNULL(:hasta, '99991231')
        AND ISNULL(EV.FECHA_HASTA, '99991231') >= :desde
      ORDER BY EV.FECHA_DESDE`,
    { vendedor, desde, hasta, excluir },
    t
  );

class ConflictoVigencia extends Error {}

const describir = (a) => `${a.EQUIPO} del ${a.FECHA_DESDE} ${a.FECHA_HASTA ? `al ${a.FECHA_HASTA}` : "en adelante"}`;

// --- Lecturas -----------------------------------------------------------------------------------

const SELECT_SUPERVISORES = `
  SELECT ES.EQUIPO_ID, ES.USUARIO_ID, U.email AS EMAIL, U.nombres AS NOMBRES, U.activo AS ACTIVO
    FROM ${T_SUP} ES
    LEFT JOIN dte.dbo.usuario U ON U.usuario_id = ES.USUARIO_ID`;

const SELECT_ASIGNACIONES = `
  SELECT EV.ID, EV.EQUIPO_ID, E.NOMBRE AS EQUIPO, LTRIM(RTRIM(EV.VENDEDOR)) AS VENDEDOR, V.NOMBRE,
         V.ACTIVO AS VENDEDOR_ACTIVO,
         CONVERT(varchar(10), EV.FECHA_DESDE, 23) AS FECHA_DESDE,
         CONVERT(varchar(10), EV.FECHA_HASTA, 23) AS FECHA_HASTA,
         CASE WHEN EV.FECHA_DESDE <= ${HOY} AND ISNULL(EV.FECHA_HASTA, '99991231') >= ${HOY}
              THEN 'S' ELSE 'N' END AS VIGENTE,
         EV.USUARIO_CREACION, EV.USUARIO_MODIFICACION
    FROM ${T_VEN} EV
    JOIN ${T_EQUIPO} E ON E.ID = EV.EQUIPO_ID
    LEFT JOIN COAGRO2.CINCOH.VENDEDOR V ON V.VENDEDOR = EV.VENDEDOR`;

const agrupar = (filas, clave) => {
  const m = new Map();
  for (const f of filas) {
    if (!m.has(f[clave])) m.set(f[clave], []);
    m.get(f[clave]).push(f);
  }
  return m;
};

const sinClave = (filas, clave) => (filas || []).map(({ [clave]: _, ...resto }) => resto);

// GET /fr/equipo?activo=S|N&q=&page=1&limit=20
const getEquipos = async (req, res) => {
  try {
    const { page, limit, offset } = getPaginacion(req.query);
    const activo = toSN(req.query.activo);
    const texto = txt(req.query.q);
    const condiciones = [];
    const rep = { offset, limit };
    if (activo) {
      condiciones.push("E.ACTIVO = :activo");
      rep.activo = activo;
    }
    if (texto) {
      condiciones.push("E.NOMBRE LIKE :q");
      rep.q = `%${texto}%`;
    }
    const where = condiciones.length ? `WHERE ${condiciones.join(" AND ")}` : "";

    const [equipos, [{ total }]] = await Promise.all([
      q(
        `SELECT E.ID, E.NOMBRE, E.ID_LIDER, L.nombre AS LIDER, E.ACTIVO,
                CONVERT(varchar(19), E.FECHA_CREACION, 120) AS FECHA_CREACION, E.USUARIO_CREACION
           FROM ${T_EQUIPO} E
           LEFT JOIN COAGRO2.CINCOH.Lider L ON L.id = E.ID_LIDER
           ${where}
          ORDER BY E.NOMBRE OFFSET :offset ROWS FETCH NEXT :limit ROWS ONLY`,
        rep
      ),
      q(`SELECT COUNT(*) AS total FROM ${T_EQUIPO} E ${where}`, rep),
    ]);

    const ids = equipos.map((e) => e.ID);
    const [sups, vens] = ids.length
      ? await Promise.all([
          q(`${SELECT_SUPERVISORES} WHERE ES.EQUIPO_ID IN (:ids) ORDER BY U.email`, { ids }),
          q(`${SELECT_ASIGNACIONES} WHERE EV.EQUIPO_ID IN (:ids)
               AND EV.FECHA_DESDE <= ${HOY} AND ISNULL(EV.FECHA_HASTA, '99991231') >= ${HOY}
             ORDER BY EV.VENDEDOR`, { ids }),
        ])
      : [[], []];
    const supPor = agrupar(sups, "EQUIPO_ID");
    const venPor = agrupar(vens, "EQUIPO_ID");

    res.send({
      result: equipos.map((e) => ({
        ...e,
        supervisores: sinClave(supPor.get(e.ID), "EQUIPO_ID"),
        vendedoresVigentes: sinClave(venPor.get(e.ID), "EQUIPO_ID"),
      })),
      success: true,
      pagination: { page, limit, total, totalPages: Math.max(Math.ceil(total / limit), 1) },
    });
  } catch (e) {
    console.log(e);
    error(res, parseErrores(e, "Error al consultar los equipos"));
  }
};

// GET /fr/equipo/supervisores
const getSupervisoresDisponibles = async (req, res) => {
  try {
    const usuarios = await q(
      `SELECT U.usuario_id AS USUARIO_ID, U.email AS EMAIL, U.nombres AS NOMBRES,
              (SELECT COUNT(*) FROM ${T_SUP} ES WHERE ES.USUARIO_ID = U.usuario_id) AS EQUIPOS
         FROM dte.dbo.usuario U
        WHERE UPPER(LTRIM(RTRIM(U.rol))) = 'SUPERVISOR' AND U.activo = 1
        ORDER BY U.nombres, U.email`
    );
    res.send({ result: usuarios, success: true, errors: [] });
  } catch (e) {
    console.log(e);
    error(res, parseErrores(e, "Error al consultar los supervisores"));
  }
};

// GET /fr/equipo/asignaciones?vendedor=&equipoId=&fecha=YYYY-MM-DD
const getAsignaciones = async (req, res) => {
  try {
    const condiciones = [];
    const rep = {};
    if (txt(req.query.vendedor)) {
      condiciones.push("EV.VENDEDOR = :vendedor");
      rep.vendedor = txt(req.query.vendedor).toUpperCase();
    }
    if (req.query.equipoId !== undefined) {
      if (!idValido(req.query.equipoId)) return error(res, "equipoId debe ser un numero");
      condiciones.push("EV.EQUIPO_ID = :equipoId");
      rep.equipoId = Number(req.query.equipoId);
    }
    if (req.query.fecha !== undefined) {
      const fecha = leerFecha(req.query.fecha);
      if (!fecha) return error(res, "fecha debe tener formato YYYY-MM-DD");
      condiciones.push("EV.FECHA_DESDE <= :fecha AND ISNULL(EV.FECHA_HASTA, '99991231') >= :fecha");
      rep.fecha = fecha;
    }
    const where = condiciones.length ? `WHERE ${condiciones.join(" AND ")}` : "";
    const filas = await q(`${SELECT_ASIGNACIONES} ${where} ORDER BY EV.VENDEDOR, EV.FECHA_DESDE`, rep);
    res.send({ result: filas, success: true, errors: [] });
  } catch (e) {
    console.log(e);
    error(res, parseErrores(e, "Error al consultar las asignaciones"));
  }
};

const detalleEquipo = async (id) => {
  const [equipo] = await q(
    `SELECT E.ID, E.NOMBRE, E.ID_LIDER, L.nombre AS LIDER, E.ACTIVO,
            CONVERT(varchar(19), E.FECHA_CREACION, 120) AS FECHA_CREACION, E.USUARIO_CREACION,
            CONVERT(varchar(19), E.FECHA_MODIFICACION, 120) AS FECHA_MODIFICACION, E.USUARIO_MODIFICACION
       FROM ${T_EQUIPO} E
       LEFT JOIN COAGRO2.CINCOH.Lider L ON L.id = E.ID_LIDER
      WHERE E.ID = :id`,
    { id: Number(id) }
  );
  if (!equipo) return null;
  const [sups, vens] = await Promise.all([
    q(`${SELECT_SUPERVISORES} WHERE ES.EQUIPO_ID = :id ORDER BY U.email`, { id: Number(id) }),
    q(`${SELECT_ASIGNACIONES} WHERE EV.EQUIPO_ID = :id ORDER BY EV.VENDEDOR, EV.FECHA_DESDE`, { id: Number(id) }),
  ]);
  return { ...equipo, supervisores: sinClave(sups, "EQUIPO_ID"), vendedores: sinClave(vens, "EQUIPO_ID") };
};

// GET /fr/equipo/:id
const getEquipo = async (req, res) => {
  try {
    if (!idValido(req.params.id)) return error(res, "El id del equipo debe ser un numero");
    const data = await detalleEquipo(req.params.id);
    if (!data) return error(res, `No existe el equipo ${req.params.id}`);
    res.send({ result: data, success: true, errors: [] });
  } catch (e) {
    console.log(e);
    error(res, parseErrores(e, "Error al consultar el equipo"));
  }
};

// --- Equipo -------------------------------------------------------------------------------------

// POST /fr/equipo { nombre, idLider?, activo?, supervisores?: [usuarioId] }
const postEquipo = async (req, res) => {
  try {
    const campos = leerEquipo(req.body);
    const errores = [];
    if (!campos.NOMBRE) errores.push("El campo nombre es obligatorio");
    else if (campos.NOMBRE.length > 60) errores.push("El nombre admite maximo 60 caracteres");
    if (campos.ID_LIDER !== undefined) {
      const e = await validarLider(campos.ID_LIDER);
      if (e) errores.push(e);
    }
    const supervisores = [...new Set((req.body.supervisores || []).map((s) => txt(s)).filter(Boolean))];
    for (const s of supervisores) {
      const v = await validarSupervisor(s);
      if (v.error) errores.push(v.error);
    }
    if (campos.NOMBRE) {
      const [dup] = await q(`SELECT ID FROM ${T_EQUIPO} WHERE NOMBRE = :nombre`, { nombre: campos.NOMBRE });
      if (dup) errores.push(`Ya existe un equipo con el nombre ${campos.NOMBRE}`);
    }
    if (errores.length) return error(res, errores);

    const usuario = usuarioActual(req);
    const id = await sequelize.transaction(async (t) => {
      const [fila] = await q(
        `INSERT INTO ${T_EQUIPO} (NOMBRE, ID_LIDER, ACTIVO, USUARIO_CREACION)
         OUTPUT INSERTED.ID
         VALUES (:nombre, :idLider, :activo, :usuario)`,
        {
          nombre: campos.NOMBRE,
          idLider: campos.ID_LIDER == null ? null : Number(campos.ID_LIDER),
          activo: campos.ACTIVO || "S",
          usuario,
        },
        t
      );
      for (const s of supervisores) {
        await exec(
          `INSERT INTO ${T_SUP} (EQUIPO_ID, USUARIO_ID, USUARIO_CREACION) VALUES (:id, :usuarioId, :usuario)`,
          { id: fila.ID, usuarioId: Number(s), usuario },
          t
        );
      }
      return fila.ID;
    });
    res.send({ result: await detalleEquipo(id), success: true, errors: [] });
  } catch (e) {
    console.log(e);
    error(res, parseErrores(e, "Error al crear el equipo"));
  }
};

// PUT /fr/equipo/:id { nombre?, idLider?, activo? }
const putEquipo = async (req, res) => {
  try {
    const { id } = req.params;
    if (!idValido(id)) return error(res, "El id del equipo debe ser un numero");
    const actual = await buscarEquipo(id);
    if (!actual) return error(res, `No existe el equipo ${id}`);

    const campos = leerEquipo(req.body);
    if (!Object.keys(campos).length) return error(res, "No se envio ningun campo para actualizar (nombre, idLider, activo)");
    const errores = [];
    if (campos.NOMBRE !== undefined) {
      if (!campos.NOMBRE) errores.push("El nombre no puede quedar vacio");
      else if (campos.NOMBRE.length > 60) errores.push("El nombre admite maximo 60 caracteres");
      else {
        const [dup] = await q(`SELECT ID FROM ${T_EQUIPO} WHERE NOMBRE = :nombre AND ID <> :id`, {
          nombre: campos.NOMBRE,
          id: Number(id),
        });
        if (dup) errores.push(`Ya existe un equipo con el nombre ${campos.NOMBRE}`);
      }
    }
    if (campos.ID_LIDER !== undefined) {
      const e = await validarLider(campos.ID_LIDER, Number(id));
      if (e) errores.push(e);
    }
    if (errores.length) return error(res, errores);

    const sets = Object.keys(campos).map((c) => `${c} = :${c}`);
    await exec(
      `UPDATE ${T_EQUIPO}
          SET ${sets.join(", ")}, FECHA_MODIFICACION = GETDATE(), USUARIO_MODIFICACION = :usuario
        WHERE ID = :id`,
      {
        ...campos,
        ...(campos.ID_LIDER !== undefined ? { ID_LIDER: campos.ID_LIDER == null ? null : Number(campos.ID_LIDER) } : {}),
        usuario: usuarioActual(req),
        id: Number(id),
      }
    );
    res.send({ result: await detalleEquipo(id), success: true, errors: [] });
  } catch (e) {
    console.log(e);
    error(res, parseErrores(e, "Error al actualizar el equipo"));
  }
};

// DELETE /fr/equipo/:id  (solo si nunca tuvo vendedores: el historial no se borra)
const deleteEquipo = async (req, res) => {
  try {
    const { id } = req.params;
    if (!idValido(id)) return error(res, "El id del equipo debe ser un numero");
    const actual = await buscarEquipo(id);
    if (!actual) return error(res, `No existe el equipo ${id}`);
    const [{ n }] = await q(`SELECT COUNT(*) AS n FROM ${T_VEN} WHERE EQUIPO_ID = :id`, { id: Number(id) });
    if (n > 0) {
      return error(
        res,
        `El equipo ${actual.NOMBRE} tiene ${n} asignacion(es) de vendedores: no se borra para no perder el ` +
          "historial de los reportes. Desactivelo con PUT { activo: \"N\" }."
      );
    }
    await sequelize.transaction(async (t) => {
      await exec(`DELETE FROM ${T_SUP} WHERE EQUIPO_ID = :id`, { id: Number(id) }, t);
      await exec(`DELETE FROM ${T_EQUIPO} WHERE ID = :id`, { id: Number(id) }, t);
    });
    res.send({ result: { id: Number(id) }, success: true, errors: [] });
  } catch (e) {
    console.log(e);
    error(res, parseErrores(e, "Error al eliminar el equipo"));
  }
};

// --- Supervisores -------------------------------------------------------------------------------

// POST /fr/equipo/:id/supervisor { usuarioId }
const postSupervisor = async (req, res) => {
  try {
    const { id } = req.params;
    if (!idValido(id)) return error(res, "El id del equipo debe ser un numero");
    const equipo = await buscarEquipo(id);
    if (!equipo) return error(res, `No existe el equipo ${id}`);
    const v = await validarSupervisor(req.body.usuarioId);
    if (v.error) return error(res, v.error);
    const [ya] = await q(`SELECT 1 AS x FROM ${T_SUP} WHERE EQUIPO_ID = :id AND USUARIO_ID = :u`, {
      id: Number(id),
      u: Number(v.usuario.usuario_id),
    });
    if (ya) return error(res, `${v.usuario.email} ya supervisa el equipo ${equipo.NOMBRE}`);
    await exec(
      `INSERT INTO ${T_SUP} (EQUIPO_ID, USUARIO_ID, USUARIO_CREACION) VALUES (:id, :u, :usuario)`,
      { id: Number(id), u: Number(v.usuario.usuario_id), usuario: usuarioActual(req) }
    );
    res.send({ result: await detalleEquipo(id), success: true, errors: [] });
  } catch (e) {
    console.log(e);
    error(res, parseErrores(e, "Error al agregar el supervisor"));
  }
};

// DELETE /fr/equipo/:id/supervisor/:usuarioId
const deleteSupervisor = async (req, res) => {
  try {
    const { id, usuarioId } = req.params;
    if (!idValido(id) || !idValido(usuarioId)) return error(res, "id y usuarioId deben ser numeros");
    const filas = await q(
      `DELETE FROM ${T_SUP} OUTPUT DELETED.USUARIO_ID WHERE EQUIPO_ID = :id AND USUARIO_ID = :u`,
      { id: Number(id), u: Number(usuarioId) }
    );
    if (!filas.length) return error(res, `El usuario ${usuarioId} no supervisa el equipo ${id}`);
    res.send({ result: await detalleEquipo(id), success: true, errors: [] });
  } catch (e) {
    console.log(e);
    error(res, parseErrores(e, "Error al quitar el supervisor"));
  }
};

// --- Vendedores (asignaciones con vigencia) -----------------------------------------------------

// POST /fr/equipo/:id/vendedor { vendedor, fechaDesde, fechaHasta?, cerrarAnterior? }
const postVendedor = async (req, res) => {
  try {
    const { id } = req.params;
    if (!idValido(id)) return error(res, "El id del equipo debe ser un numero");
    const equipo = await buscarEquipo(id);
    if (!equipo) return error(res, `No existe el equipo ${id}`);
    if (equipo.ACTIVO !== "S") return error(res, `El equipo ${equipo.NOMBRE} esta inactivo`);

    const vendedor = txt(req.body.vendedor).toUpperCase();
    const desde = leerFecha(req.body.fechaDesde);
    const hasta = leerFecha(req.body.fechaHasta);
    const errores = [];
    if (!vendedor) errores.push("El campo vendedor es obligatorio");
    if (!desde) errores.push("fechaDesde es obligatoria y debe ser una fecha valida YYYY-MM-DD");
    if (hasta === false) errores.push("fechaHasta debe ser una fecha valida YYYY-MM-DD");
    if (desde && hasta && hasta < desde) errores.push("fechaHasta no puede ser menor que fechaDesde");
    if (errores.length) return error(res, errores);

    const [ven] = await q(`SELECT VENDEDOR, NOMBRE, ACTIVO FROM COAGRO2.CINCOH.VENDEDOR WHERE VENDEDOR = :v`, {
      v: vendedor,
    });
    if (!ven) return error(res, `El vendedor ${vendedor} no existe en el ERP`);
    const advertencias = [];
    if (ven.ACTIVO !== "S") advertencias.push(`El vendedor ${vendedor} esta inactivo en el ERP`);

    const cerrarAnterior = toSN(req.body.cerrarAnterior) === "S";
    const usuario = usuarioActual(req);
    // Si despues de cerrar las anteriores sigue habiendo choque se lanza ConflictoVigencia para que la
    // transaccion se deshaga (no debe quedar cerrada una asignacion si el alta no se hizo).
    const resultado = await sequelize.transaction(async (t) => {
      let choques = await traslapes({ vendedor, desde, hasta: hasta || null }, t);
      if (choques.length && cerrarAnterior) {
        // Solo se cierran las que empezaron ANTES de fechaDesde; las que empiezan despues siguen chocando.
        for (const c of choques.filter((c) => c.FECHA_DESDE < desde)) {
          await exec(
            `UPDATE ${T_VEN}
                SET FECHA_HASTA = DATEADD(day, -1, CAST(:desde AS date)),
                    FECHA_MODIFICACION = GETDATE(), USUARIO_MODIFICACION = :usuario
              WHERE ID = :idAsig`,
            { desde, usuario, idAsig: c.ID },
            t
          );
          advertencias.push(`Se cerro la asignacion anterior: ${describir(c)} (termina el dia anterior a ${desde})`);
        }
        choques = await traslapes({ vendedor, desde, hasta: hasta || null }, t);
      }
      if (choques.length) {
        throw new ConflictoVigencia(
          `El vendedor ${vendedor} ya esta en ${choques.map(describir).join("; ")}. ` +
            "Un vendedor solo puede estar en un equipo por fecha" +
            (cerrarAnterior ? "." : " (mande cerrarAnterior: true para cerrar la asignacion anterior).")
        );
      }
      const [fila] = await q(
        `INSERT INTO ${T_VEN} (EQUIPO_ID, VENDEDOR, FECHA_DESDE, FECHA_HASTA, USUARIO_CREACION)
         OUTPUT INSERTED.ID
         VALUES (:id, :vendedor, :desde, :hasta, :usuario)`,
        { id: Number(id), vendedor, desde, hasta: hasta || null, usuario },
        t
      );
      return { idAsignacion: fila.ID };
    });
    res.send({
      result: { idAsignacion: resultado.idAsignacion, equipo: await detalleEquipo(id) },
      success: true,
      errors: [],
      advertencias,
    });
  } catch (e) {
    if (e instanceof ConflictoVigencia) return error(res, e.message);
    console.log(e);
    error(res, parseErrores(e, "Error al agregar el vendedor al equipo"));
  }
};

const buscarAsignacion = async (idAsig, t) => {
  const [a] = await q(
    `SELECT ID, EQUIPO_ID, LTRIM(RTRIM(VENDEDOR)) AS VENDEDOR,
            CONVERT(varchar(10), FECHA_DESDE, 23) AS FECHA_DESDE,
            CONVERT(varchar(10), FECHA_HASTA, 23) AS FECHA_HASTA
       FROM ${T_VEN} WHERE ID = :id`,
    { id: Number(idAsig) },
    t
  );
  return a || null;
};

// PUT /fr/equipo/vendedor/:asignacionId { fechaDesde?, fechaHasta? }  (fechaHasta null = reabrir)
const putVendedor = async (req, res) => {
  try {
    const { asignacionId } = req.params;
    if (!idValido(asignacionId)) return error(res, "El id de la asignacion debe ser un numero");
    const actual = await buscarAsignacion(asignacionId);
    if (!actual) return error(res, `No existe la asignacion ${asignacionId}`);

    const nDesde = leerFecha(req.body.fechaDesde);
    const nHasta = leerFecha(req.body.fechaHasta);
    if (nDesde === undefined && nHasta === undefined) return error(res, "Mande fechaDesde y/o fechaHasta");
    const errores = [];
    if (nDesde === null || nDesde === false) errores.push("fechaDesde debe tener formato YYYY-MM-DD");
    if (nHasta === false) errores.push("fechaHasta debe tener formato YYYY-MM-DD");
    if (errores.length) return error(res, errores);

    const desde = nDesde !== undefined ? nDesde : actual.FECHA_DESDE;
    const hasta = nHasta !== undefined ? nHasta : actual.FECHA_HASTA;
    if (hasta && hasta < desde) return error(res, "fechaHasta no puede ser menor que fechaDesde");

    const usuario = usuarioActual(req);
    const choques = await sequelize.transaction(async (t) => {
      const c = await traslapes({ vendedor: actual.VENDEDOR, desde, hasta: hasta || null, excluir: actual.ID }, t);
      if (c.length) return c;
      await exec(
        `UPDATE ${T_VEN}
            SET FECHA_DESDE = :desde, FECHA_HASTA = :hasta,
                FECHA_MODIFICACION = GETDATE(), USUARIO_MODIFICACION = :usuario
          WHERE ID = :id`,
        { desde, hasta: hasta || null, usuario, id: actual.ID },
        t
      );
      return [];
    });
    if (choques.length) {
      return error(
        res,
        `Con esas fechas el vendedor ${actual.VENDEDOR} quedaria en dos equipos a la vez: ${choques.map(describir).join("; ")}`
      );
    }
    res.send({ result: await detalleEquipo(actual.EQUIPO_ID), success: true, errors: [] });
  } catch (e) {
    console.log(e);
    error(res, parseErrores(e, "Error al actualizar la asignacion"));
  }
};

// DELETE /fr/equipo/vendedor/:asignacionId  (para capturas erroneas; para sacar al vendedor usar fechaHasta)
const deleteVendedor = async (req, res) => {
  try {
    const { asignacionId } = req.params;
    if (!idValido(asignacionId)) return error(res, "El id de la asignacion debe ser un numero");
    const actual = await buscarAsignacion(asignacionId);
    if (!actual) return error(res, `No existe la asignacion ${asignacionId}`);
    await exec(`DELETE FROM ${T_VEN} WHERE ID = :id`, { id: actual.ID });
    res.send({ result: await detalleEquipo(actual.EQUIPO_ID), success: true, errors: [] });
  } catch (e) {
    console.log(e);
    error(res, parseErrores(e, "Error al eliminar la asignacion"));
  }
};

module.exports = {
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
};
