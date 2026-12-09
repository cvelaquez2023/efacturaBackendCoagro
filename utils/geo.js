// Distancia en metros entre dos puntos (lat/lon en grados), formula de haversine.
// null si falta alguna coordenada o es 0,0 (sin GPS).
const RADIO_TIERRA_M = 6371000;
const rad = (g) => (g * Math.PI) / 180;

const coordenadaValida = (lat, lon) =>
  lat !== null && lat !== undefined && lon !== null && lon !== undefined &&
  Number.isFinite(Number(lat)) && Number.isFinite(Number(lon)) && !(Number(lat) === 0 && Number(lon) === 0);

const distanciaMetros = (lat1, lon1, lat2, lon2) => {
  if (!coordenadaValida(lat1, lon1) || !coordenadaValida(lat2, lon2)) return null;
  const dLat = rad(lat2 - lat1);
  const dLon = rad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLon / 2) ** 2;
  return Math.round(2 * RADIO_TIERRA_M * Math.asin(Math.sqrt(a)));
};

module.exports = { distanciaMetros, coordenadaValida };
