/* Fecha de la ultima toma/correccion de la coordenada del cliente. Correr una vez en COAGRO2.
   La escriben la app (POST /fr/sync/enviar -> ubicaciones) y la web
   (POST/PUT /fr/clienteUbicacion). GET /fr/clienteUbicacion la devuelve como FECHA_ACT.

   Las filas que ya existen quedan con FECHA_ACT null (no se sabe cuando se tomaron).
   El backend revisa si la columna existe: se puede publicar antes o despues de correr esto.

   ANTES de correrlo, revisar que ningun proceso inserte en la tabla SIN lista de columnas:

     SELECT OBJECT_SCHEMA_NAME(m.object_id) + '.' + OBJECT_NAME(m.object_id) AS objeto
       FROM COAGRO2.sys.sql_modules m
      WHERE m.definition LIKE '%CLIENTE_UBICACION%';
*/

ALTER TABLE COAGRO2.erpadmin.CLIENTE_UBICACION ADD FECHA_ACT datetime NULL
  CONSTRAINT DF_CLIENTE_UBICACION_FECHA_ACT DEFAULT GETDATE();
GO
