// Ruteo Supervisor: los supervisores NO ven datos de utilidad (costo, ganancia, margen); eso es solo para
// el dueno (decision del 2026-12-16). Los controllers del supervisor ya no los calculan ni los ofrecen
// como orden; este middleware es la red de seguridad: borra esos campos de CUALQUIER respuesta JSON de
// /fr/supervisor/* (incluidos los controllers compartidos con la web, como el detalle de un pedido
// pendiente, y lo que se agregue despues). La web no pasa por aqui y sigue igual.

// Campos que se quitan, a cualquier profundidad (nombre exacto).
const CAMPOS = new Set([
  "costo",
  "costoEstimado",
  "costoVendido",
  "costoRegalado",
  "costoBonificados",
  "ganancia",
  "gananciaEstimada",
  "margen",
  "margenEstimado",
  "margenAlTope",
  "margenVendedor",
  "margenEquipo",
  "difMargen",
  "difMargenVsEquipo",
  "lineasSinCosto",
  "MARGEN_MINIMO", // umbral de margen de los parametros (sale en la respuesta de alertas)
  "COSTO",
  "COSTO_PROM_LOC",
  "COSTO_UNIT",
  "COSTO_TOTAL",
]);

const limpiar = (valor) => {
  if (Array.isArray(valor)) return valor.map(limpiar);
  if (!valor || typeof valor !== "object" || Buffer.isBuffer(valor) || valor instanceof Date) return valor;
  const salida = {};
  for (const [k, v] of Object.entries(valor)) {
    if (!CAMPOS.has(k)) salida[k] = limpiar(v);
  }
  return salida;
};

const sinUtilidades = (req, res, next) => {
  const send = res.send.bind(res);
  const json = res.json.bind(res);
  // Solo objetos JSON; los PDF (Buffer) y textos pasan tal cual.
  const esObjeto = (body) => body && typeof body === "object" && !Buffer.isBuffer(body);
  res.send = (body) => send(esObjeto(body) ? limpiar(body) : body);
  res.json = (body) => json(esObjeto(body) ? limpiar(body) : body);
  next();
};

module.exports = sinUtilidades;
module.exports.CAMPOS_UTILIDAD = CAMPOS;
