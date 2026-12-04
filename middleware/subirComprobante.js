const multer = require("multer");

const MAX_MB = 10;

// Comprobante en memoria (el controlador lo comprime y decide donde guardarlo), max 10 MB.
// No se filtra por extension: el tipo se decide por el contenido (la camara del telefono a veces
// manda nombres sin extension o con otra).
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_MB * 1024 * 1024, files: 1 },
});

// Tipo real por los primeros bytes: 'pdf', 'imagen' (JPEG, PNG o WebP) o null.
const tipoPorContenido = (b) => {
  if (b.length < 12) return null;
  if (b.subarray(0, 5).toString("latin1") === "%PDF-") return "pdf";
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "imagen"; // JPEG
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "imagen"; // PNG
  if (b.subarray(0, 4).toString("latin1") === "RIFF" && b.subarray(8, 12).toString("latin1") === "WEBP") return "imagen";
  return null;
};

/**
 * Recibe el comprobante (foto JPEG/PNG/WebP o PDF) en el campo indicado y deja en
 * req.file.tipo 'imagen' o 'pdf'. Si algo falla responde { result, success, errors }.
 */
const subirComprobante = (campo = "archivo") => (req, res, next) => {
  upload.single(campo)(req, res, (err) => {
    let msg = null;
    if (err) {
      msg = "No se pudo recibir el archivo.";
      if (err.code === "LIMIT_FILE_SIZE") msg = `El archivo supera el maximo de ${MAX_MB} MB.`;
      else if (err.code === "LIMIT_UNEXPECTED_FILE") msg = `Envie un solo archivo en el campo '${campo}'.`;
    } else if (!req.file) {
      msg = `Debe enviar el comprobante en el campo '${campo}'.`;
    } else {
      req.file.tipo = tipoPorContenido(req.file.buffer);
      if (!req.file.tipo) msg = "El comprobante debe ser una imagen JPEG, PNG o WebP, o un PDF.";
    }
    if (msg) return res.send({ result: {}, success: false, errors: [msg] });
    next();
  });
};

module.exports = subirComprobante;
