//
// Comprobante (foto o PDF) de la transferencia / deposito de un recibo de cobro.
//
// Lo toma el vendedor en la app y lo sube DESPUES de enviar el recibo por POST /fr/sync/enviar
// (la app lo deja en cola si no hay senal). La web solo lo consulta.
//
//   App (token movil, rol RUTA; solo recibos que subio ESA handheld):
//     POST /fr/mobile/recibo/:numDep/comprobante[?ctaBco=...]   multipart, campo "archivo"
//     GET  /fr/mobile/recibo/:numDep/comprobante[?ctaBco=...]   el archivo
//   Web (sesion normal, rol Admin, Fr o Supervisor):
//     GET  /fr/deposito/:consecDep/comprobante[?descargar=1]     el archivo
//     (GET /fr/deposito y /fr/deposito/:consecDep traen COMPROBANTE 'S'/'N')
//
// Reglas:
//  - Uno por parte del recibo (CTA_BCO + NUM_DEP; un recibo a una sola cuenta = uno). Sin ctaBco se
//    usa la unica parte posible; si hay varias responde que indique ctaBco.
//  - Solo partes con transferencia o deposito (MON_TRA o MON_DEP de alCXC_DET_DEP > 0).
//  - Se puede reemplazar mientras el deposito siga pendiente (DOC_PRO 'N'). Procesado ('S') ya no:
//    va para facturacion. Un reenvio identico (mismo sha256) responde ok con duplicado: true, aun
//    procesado, para que la cola de la app no se trabe.
//  - Imagen JPEG/PNG/WebP -> se reduce a 1600 px como maximo y se guarda en JPEG calidad 75, sin
//    metadatos (EXIF, GPS). PDF -> tal cual. Maximo 10 MB lo recibido (middleware/subirComprobante).
//
// Archivos: storage/comprobantes/deposito/AAAA/MM/<uuid>.jpg|pdf (fuera de git, incluir en el
// respaldo del servidor). En erpadmin.FR_DEPOSITO_COMPROBANTE solo va la ruta relativa
// (docs/fr-deposito-comprobante.sql). Esa tabla es de referencia: no modifica alCXC_ENC_DEP / DET_DEP
// y ni Softland ni control la usan. Nunca se sirve con express.static: siempre con sesion.

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { QueryTypes } = require("sequelize");
const { sequelize } = require("../../config/mssql");

const CARPETA = path.join(__dirname, "../..", "storage", "comprobantes", "deposito");
const LADO_MAX = 1600;
const CALIDAD_JPEG = 75;

const texto = (v) => (v === undefined || v === null ? "" : String(v).trim());
const error = (res, mensaje) => res.send({ result: {}, success: false, errors: [mensaje] });

// Ruta absoluta de un ARCHIVO de la tabla; null si se sale de la carpeta (dato alterado).
const rutaAbsoluta = (archivo) => {
  const abs = path.resolve(CARPETA, archivo);
  return abs.startsWith(CARPETA + path.sep) ? abs : null;
};

const borrarArchivo = (archivo) => {
  const abs = archivo && rutaAbsoluta(archivo);
  if (abs) fs.rmSync(abs, { force: true });
};

// Partes (depositos) del recibo numDep que subio la handheld, con lo pagado por transferencia o
// deposito y su comprobante si tiene.
const partesDeHandheld = (numDep, handheld, ctaBco) =>
  sequelize.query(
    `SELECT E.CONSEC_DEP, LTRIM(RTRIM(E.CTA_BCO)) AS CTA_BCO, LTRIM(RTRIM(E.NUM_DEP)) AS NUM_DEP,
            ISNULL(LTRIM(RTRIM(E.DOC_PRO)), 'N') AS DOC_PRO, ISNULL(T.TRA_DEP, 0) AS TRA_DEP,
            K.ARCHIVO, K.TIPO, K.HASH
       FROM COAGRO2.erpadmin.alCXC_ENC_DEP E
       OUTER APPLY (SELECT SUM(ISNULL(D.MON_TRA, 0) + ISNULL(D.MON_DEP, 0)) AS TRA_DEP
                      FROM COAGRO2.erpadmin.alCXC_DET_DEP D
                     WHERE D.NUM_DEP = E.NUM_DEP AND D.CTA_BCO = E.CTA_BCO) T
       LEFT JOIN COAGRO2.erpadmin.FR_DEPOSITO_COMPROBANTE K
         ON K.CTA_BCO = E.CTA_BCO AND K.NUM_DEP = E.NUM_DEP
      WHERE LTRIM(RTRIM(E.NUM_DEP)) = :numDep AND LTRIM(RTRIM(E.HandHeld)) = :handheld
        ${ctaBco ? "AND LTRIM(RTRIM(E.CTA_BCO)) = :ctaBco" : ""}
      ORDER BY E.CONSEC_DEP`,
    { replacements: { numDep, handheld, ctaBco }, type: QueryTypes.SELECT }
  );

const handheldDe = (req) => texto(req.mobile && req.mobile.handheld && req.mobile.handheld.HANDHELD);

// Lo que se guarda en disco: la imagen reducida en JPEG o el PDF tal cual.
// sharp se carga hasta que se procesa una imagen: si falta (npm install sin correr)
// o el Node es menor a 20.9, solo falla la subida de comprobantes y no todo el backend.
let sharpCargado;
const cargarSharp = () => {
  if (!sharpCargado) {
    try {
      sharpCargado = require("sharp");
    } catch (e) {
      const err = new Error(
        "El servidor no puede procesar imagenes (falta la libreria sharp o Node es menor a 20.9). Avise a sistemas."
      );
      err.sharpFaltante = true;
      err.cause = e;
      throw err;
    }
  }
  return sharpCargado;
};

const prepararArchivo = async (file) => {
  if (file.tipo === "pdf") return { buffer: file.buffer, tipo: "pdf" };
  const sharp = cargarSharp();
  const buffer = await sharp(file.buffer)
    .rotate() // respeta la orientacion de la camara antes de quitar el EXIF
    .resize({ width: LADO_MAX, height: LADO_MAX, fit: "inside", withoutEnlargement: true })
    .flatten({ background: "#ffffff" }) // PNG/WebP con transparencia
    .jpeg({ quality: CALIDAD_JPEG, mozjpeg: true })
    .toBuffer();
  return { buffer, tipo: "jpg" };
};

// Escribe en storage/comprobantes/deposito/AAAA/MM/<uuid>.<tipo> (temporal + rename).
// Devuelve la ruta relativa con '/' para guardarla en la tabla.
const escribirArchivo = (buffer, tipo) => {
  const hoy = new Date();
  const relativa = [
    String(hoy.getFullYear()),
    String(hoy.getMonth() + 1).padStart(2, "0"),
    `${crypto.randomUUID()}.${tipo}`,
  ].join("/");
  const abs = path.join(CARPETA, ...relativa.split("/"));
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  const temporal = `${abs}.${process.pid}.tmp`;
  fs.writeFileSync(temporal, buffer);
  try {
    fs.renameSync(temporal, abs);
  } catch (e) {
    fs.rmSync(temporal, { force: true });
    throw e;
  }
  return relativa;
};

const enviarArchivo = (res, comp, nombre, descargar) => {
  const abs = comp.ARCHIVO && rutaAbsoluta(comp.ARCHIVO);
  if (!abs || !fs.existsSync(abs)) return error(res, "El archivo del comprobante no esta en el servidor");
  const ext = comp.TIPO === "pdf" ? "pdf" : "jpg";
  res.setHeader("Content-Type", ext === "pdf" ? "application/pdf" : "image/jpeg");
  res.setHeader(
    "Content-Disposition",
    `${descargar ? "attachment" : "inline"}; filename="${`${nombre}.${ext}`.replace(/[^\w.-]/g, "_")}"`
  );
  res.setHeader("Cache-Control", "private, no-store");
  res.sendFile(abs);
};

// POST /fr/mobile/recibo/:numDep/comprobante[?ctaBco=...]  (archivo ya validado por subirComprobante)
const postComprobanteMovil = async (req, res) => {
  let nuevo = null;
  try {
    const numDep = texto(req.params.numDep);
    const ctaBco = texto(req.query.ctaBco);
    const handheld = handheldDe(req);
    if (!numDep) return error(res, "El numero de recibo es obligatorio");

    const partes = await partesDeHandheld(numDep, handheld, ctaBco);
    if (!partes.length) {
      return error(res, `No existe el recibo ${numDep}${ctaBco ? ` en la cuenta ${ctaBco}` : ""} de esta handheld`);
    }
    // Sin ctaBco: la unica parte, o la unica con transferencia/deposito.
    let parte = partes.length === 1 ? partes[0] : null;
    if (!parte) {
      const conTraDep = partes.filter((p) => Number(p.TRA_DEP) > 0);
      if (conTraDep.length !== 1) {
        return error(
          res,
          `El recibo ${numDep} tiene varias cuentas (${partes.map((p) => p.CTA_BCO).join(", ")}): indique ctaBco`
        );
      }
      parte = conTraDep[0];
    }
    const salida = { NUM_DEP: parte.NUM_DEP, CTA_BCO: parte.CTA_BCO };

    const hash = crypto.createHash("sha256").update(req.file.buffer).digest("hex");
    if (parte.HASH && parte.HASH === hash) {
      return res.send({ result: { ...salida, TIPO: parte.TIPO, duplicado: true }, success: true });
    }
    if (parte.DOC_PRO === "S") {
      return error(res, `El recibo ${numDep} ya fue procesado: no se puede cambiar el comprobante`);
    }
    if (!(Number(parte.TRA_DEP) > 0)) {
      return error(res, `El recibo ${numDep} (cuenta ${parte.CTA_BCO}) no tiene transferencia ni deposito`);
    }

    let preparado;
    try {
      preparado = await prepararArchivo(req.file);
    } catch (e) {
      console.log(e.sharpFaltante ? e.cause : e);
      return error(res, e.sharpFaltante ? e.message : "No se pudo leer la imagen del comprobante");
    }
    nuevo = escribirArchivo(preparado.buffer, preparado.tipo);

    // DOC_PRO se vuelve a leer con bloqueo: control pudo procesar el recibo mientras se subia.
    let procesado = false;
    let anterior = null;
    await sequelize.transaction(async (transaction) => {
      const [enc] = await sequelize.query(
        `SELECT ISNULL(LTRIM(RTRIM(DOC_PRO)), 'N') AS DOC_PRO
           FROM COAGRO2.erpadmin.alCXC_ENC_DEP WITH (UPDLOCK, HOLDLOCK)
          WHERE CONSEC_DEP = :consecDep`,
        { replacements: { consecDep: parte.CONSEC_DEP }, type: QueryTypes.SELECT, transaction }
      );
      if (!enc || enc.DOC_PRO === "S") {
        procesado = true;
        return;
      }
      const [actual] = await sequelize.query(
        `SELECT ID, ARCHIVO FROM COAGRO2.erpadmin.FR_DEPOSITO_COMPROBANTE WITH (UPDLOCK, HOLDLOCK)
          WHERE CTA_BCO = :CTA_BCO AND NUM_DEP = :NUM_DEP`,
        { replacements: salida, type: QueryTypes.SELECT, transaction }
      );
      const valores = {
        ...salida,
        HANDHELD: handheld,
        ARCHIVO: nuevo,
        TIPO: preparado.tipo,
        TAMANO: preparado.buffer.length,
        HASH: hash,
      };
      if (actual) {
        anterior = actual.ARCHIVO;
        await sequelize.query(
          `UPDATE COAGRO2.erpadmin.FR_DEPOSITO_COMPROBANTE
              SET HANDHELD = :HANDHELD, ARCHIVO = :ARCHIVO, TIPO = :TIPO, TAMANO = :TAMANO,
                  HASH = :HASH, FECHA = GETDATE()
            WHERE ID = :ID`,
          { replacements: { ...valores, ID: actual.ID }, transaction }
        );
      } else {
        await sequelize.query(
          `INSERT INTO COAGRO2.erpadmin.FR_DEPOSITO_COMPROBANTE
                  (CTA_BCO, NUM_DEP, HANDHELD, ARCHIVO, TIPO, TAMANO, HASH)
           VALUES (:CTA_BCO, :NUM_DEP, :HANDHELD, :ARCHIVO, :TIPO, :TAMANO, :HASH)`,
          { replacements: valores, transaction }
        );
      }
    });

    if (procesado) {
      borrarArchivo(nuevo);
      return error(res, `El recibo ${numDep} ya fue procesado: no se puede cambiar el comprobante`);
    }
    if (anterior) borrarArchivo(anterior);

    res.send({
      result: {
        ...salida,
        TIPO: preparado.tipo,
        TAMANO: preparado.buffer.length,
        TAMANO_RECIBIDO: req.file.size,
        reemplazo: Boolean(anterior),
        duplicado: false,
      },
      success: true,
    });
  } catch (err) {
    console.log(err);
    if (nuevo) borrarArchivo(nuevo);
    error(res, "Error al guardar el comprobante");
  }
};

// GET /fr/mobile/recibo/:numDep/comprobante[?ctaBco=...]
const getComprobanteMovil = async (req, res) => {
  try {
    const numDep = texto(req.params.numDep);
    const ctaBco = texto(req.query.ctaBco);
    if (!numDep) return error(res, "El numero de recibo es obligatorio");

    const conComprobante = (await partesDeHandheld(numDep, handheldDe(req), ctaBco)).filter((p) => p.ARCHIVO);
    if (!conComprobante.length) return error(res, `El recibo ${numDep} no tiene comprobante`);
    if (conComprobante.length > 1) {
      return error(
        res,
        `El recibo ${numDep} tiene comprobante en varias cuentas (${conComprobante.map((p) => p.CTA_BCO).join(", ")}): indique ctaBco`
      );
    }
    enviarArchivo(res, conComprobante[0], `Comprobante_${numDep}`, false);
  } catch (err) {
    console.log(err);
    if (!res.headersSent) error(res, "Error al obtener el comprobante");
  }
};

// GET /fr/deposito/:consecDep/comprobante[?descargar=1]
const getComprobante = async (req, res) => {
  try {
    const consecDep = texto(req.params.consecDep);
    if (!/^\d+$/.test(consecDep)) return error(res, "consecDep debe ser un numero");

    const [fila] = await sequelize.query(
      `SELECT LTRIM(RTRIM(E.NUM_DEP)) AS NUM_DEP, K.ARCHIVO, K.TIPO
         FROM COAGRO2.erpadmin.alCXC_ENC_DEP E
         LEFT JOIN COAGRO2.erpadmin.FR_DEPOSITO_COMPROBANTE K
           ON K.CTA_BCO = E.CTA_BCO AND K.NUM_DEP = E.NUM_DEP
        WHERE E.CONSEC_DEP = :consecDep`,
      { replacements: { consecDep: Number(consecDep) }, type: QueryTypes.SELECT }
    );
    if (!fila) return error(res, `No existe el deposito ${consecDep}`);
    if (!fila.ARCHIVO) return error(res, `El deposito ${consecDep} no tiene comprobante`);
    enviarArchivo(res, fila, `Comprobante_${fila.NUM_DEP}`, req.query.descargar === "1");
  } catch (err) {
    console.log(err);
    if (!res.headersSent) error(res, "Error al obtener el comprobante");
  }
};

module.exports = { postComprobanteMovil, getComprobanteMovil, getComprobante };
