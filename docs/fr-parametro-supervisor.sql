-- =====================================================================================================
-- Ruteo Supervisor - Fase 2: umbrales de alertas y mapa (FR_PARAMETRO_SUPERVISOR)
-- Base: COAGRO2, esquema erpadmin. Lo corre el usuario. Idempotente (se puede correr dos veces).
--
-- Una fila por parametro (CLAVE, VALOR). El backend (utils/parametrosSupervisor.js) lee la tabla y,
-- si la tabla o una clave no existe, usa el valor por defecto del codigo (los mismos de abajo).
-- Para cambiar un umbral basta un UPDATE; no hay que desplegar.
-- =====================================================================================================

IF OBJECT_ID('COAGRO2.erpadmin.FR_PARAMETRO_SUPERVISOR', 'U') IS NULL
BEGIN
  CREATE TABLE COAGRO2.erpadmin.FR_PARAMETRO_SUPERVISOR (
    CLAVE       varchar(40)  NOT NULL CONSTRAINT PK_FR_PARAMETRO_SUPERVISOR PRIMARY KEY,
    VALOR       varchar(100) NOT NULL,
    DESCRIPCION varchar(200) NULL,
    FECHA_MOD   datetime     NOT NULL CONSTRAINT DF_FR_PARAMETRO_SUPERVISOR_FECHA DEFAULT GETDATE()
  );
END
GO

MERGE COAGRO2.erpadmin.FR_PARAMETRO_SUPERVISOR AS T
USING (VALUES
  ('METROS_FUERA_UBICACION',   '300', 'Visita a mas de estos metros de la ubicacion guardada del cliente = fuera de ubicacion'),
  ('DIAS_CLIENTE_DESATENDIDO', '30',  'Cliente programado sin visita en mas de estos dias = desatendido'),
  ('HORAS_SIN_SINCRONIZAR',    '3',   'Handheld sin contacto en mas de estas horas (en horario laboral) = alerta'),
  ('HORA_INICIO_LABORAL',      '7',   'Hora (0-23) en que empieza el horario laboral para las alertas de sincronizacion'),
  ('HORA_FIN_LABORAL',         '18',  'Hora (0-23) en que termina el horario laboral para las alertas de sincronizacion'),
  ('MARGEN_MINIMO',            '20',  'Margen % minimo del vendedor en el mes; por debajo = alerta de margen bajo'),
  ('PORC_META_RIESGO',         '80',  'Fase 3: cumplimiento de metas proyectado al cierre por debajo de este % = en riesgo')
) AS S (CLAVE, VALOR, DESCRIPCION)
ON T.CLAVE = S.CLAVE
WHEN NOT MATCHED THEN
  INSERT (CLAVE, VALOR, DESCRIPCION) VALUES (S.CLAVE, S.VALOR, S.DESCRIPCION);
GO

SELECT CLAVE, VALOR, DESCRIPCION FROM COAGRO2.erpadmin.FR_PARAMETRO_SUPERVISOR ORDER BY CLAVE;
