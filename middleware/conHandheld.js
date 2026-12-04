/**
 * Despues de mobileSession + checkRol. DEMO (temporal): el Supervisor puede usar la sincronizacion y
 * las rutas de la app de rutas solo si su sesion trae handheld (tablet configurada como vendedor, ver
 * controllers/fr/mobile.postLogin). Sin handheld no hay rutas de las que leer ni con que registrar.
 * - Token emitido sin handheld (login anterior a la demo): 401, para que la app renueve el token con
 *   POST /fr/mobile/login (manda la handheld de la tablet) y reintente.
 * - Token con handheld que ya no es de este equipo: 403.
 */
const conHandheld = (req, res, next) => {
  if (req.mobile && req.mobile.handheld) return next();
  const status = req.mobile && req.mobile.tokenSinHandheld ? 401 : 403;
  return res.status(status).send({
    result: {},
    success: false,
    errors: ["Este equipo no tiene una handheld asignada: no puede sincronizar datos de ruta"],
  });
};

module.exports = conHandheld;
