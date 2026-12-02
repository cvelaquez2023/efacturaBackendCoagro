/* =====================================================================
   Pendientes del modulo de rutas (fr): promociones, condiciones y
   razones de visita. Base COAGRO2, esquema erpadmin.
   ===================================================================== */


/* ---------------------------------------------------------------------
   1) CORRER YA: ampliar la descripcion de Razones de Visita a 60.
      El backend (models/fr/EfectividadVisita.js) ya acepta 60; hasta
      correr esto, una descripcion de mas de 20 da error de truncado.
      Las 2 vistas copian esa columna y hay que refrescarlas.
   --------------------------------------------------------------------- */
ALTER TABLE COAGRO2.erpadmin.EFECT_VISITA_RT ALTER COLUMN DESCRIPCION varchar(60) NOT NULL;
EXEC COAGRO2.sys.sp_refreshview 'erpadmin.ReporteVisitas';
EXEC COAGRO2.sys.sp_refreshview 'erpadmin.V_UBICACIONES_VISITA';
-- Revisar que la app movil acepte textos de hasta 60 en el combo de razones.


/* ---------------------------------------------------------------------
   2) HECHO (dic 2026): catalogo de TIPOS DE CLIENTE.
      Tabla erpadmin.alFAC_TIPO_CLI (CRUD /fr/tipoCliente, app
      /fr/sync/tipoCliente). El tipo de cada cliente es
      erpadmin.CLIENTE_CIA.TIPO_CLI (web /fr/clienteTipo, app
      cambiosCliente CAMPO 'TIPO_CLI').
        - FR_PROMOCION_DESTINO (TIPO='K') se valida contra el catalogo
          en controllers/fr/promocion.js (validarPromocion);
        - utils/precioFr.js toma CLIENTE_CIA.TIPO_CLI si no llega
          ?tipoCliente=; utils/bonificacionFr.js tambien usa TIPO_CLI.
   --------------------------------------------------------------------- */


/* ---------------------------------------------------------------------
   3) PENDIENTE: tabla de CLIENTES para condiciones y promociones.
      Hoy FR_CONDICION_CLIENTE.CLIENTE y FR_PROMOCION_DESTINO (TIPO='C')
      guardan el codigo como texto libre y NO se validan.
      /fr/precioVigente toma el nivel de precio de erpadmin.cliente.COD_CLT
      (igual que /fr/sync/precios de la app) o de ?nivelPrecio=.
      Cuando se cree la tabla:
        - validar el cliente en controllers/fr/condicionCliente.js
          (validarCondicion) y en controllers/fr/promocion.js (destino 'C');
        - confirmar que el codigo guardado sea el mismo que usa la app
          (COD_CLT) para que web y app den el mismo precio.
   --------------------------------------------------------------------- */
-- Ejemplo de estructura (AJUSTAR antes de correr):
-- CREATE TABLE COAGRO2.erpadmin.FR_CLIENTE (
--     CLIENTE       VARCHAR(20) NOT NULL PRIMARY KEY,
--     NOMBRE        VARCHAR(150) NOT NULL,
--     TIPO_CLIENTE  VARCHAR(10) NULL,  -- FK a FR_TIPO_CLIENTE
--     CATEGORIA     CHAR(1)     NULL CHECK (CATEGORIA IN ('A','B','C','D')),
--     ACTIVO        CHAR(1)     NOT NULL DEFAULT 'S' CHECK (ACTIVO IN ('S','N'))
-- );
