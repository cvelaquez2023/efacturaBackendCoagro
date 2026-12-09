-- =====================================================================================================
-- Ruteo Supervisor - Fase 3: planificacion de rutas.
-- Base: COAGRO2, esquema erpadmin. Lo corre el usuario. Idempotente (se puede correr dos veces).
-- Solo crea tablas NUEVAS; no toca RUTA_CLIENTE, RUTA_ASIGNADA_RT, RUTA_RT ni CargaAlMovil.
-- Mientras no exista una tabla, el backend sigue como antes (sin semanas / sin reasignaciones).
-- =====================================================================================================

-- 1) Semana del mes en que se visita cada ruta (rutas por semana: RBM = SEM1 ... RBM4 = SEM4).
--    Regla: semana del mes = ((dia - 1) / 7) + 1; la 5a semana (dias 29-31) cuenta como la 4.
--    Una ruta SIN filas aqui se visita todas las semanas. Una ruta puede tener varias semanas (una fila
--    por semana): p. ej. una quincenal RJA = 1 y 3, RJA2 = 2 y 4.
IF OBJECT_ID('COAGRO2.erpadmin.FR_RUTA_SEMANA', 'U') IS NULL
BEGIN
  CREATE TABLE COAGRO2.erpadmin.FR_RUTA_SEMANA (
    RUTA      varchar(4) NOT NULL,
    SEMANA    tinyint    NOT NULL CONSTRAINT CK_FR_RUTA_SEMANA CHECK (SEMANA BETWEEN 1 AND 4),
    FECHA_MOD datetime   NOT NULL CONSTRAINT DF_FR_RUTA_SEMANA_FECHA DEFAULT GETDATE(),
    CONSTRAINT PK_FR_RUTA_SEMANA PRIMARY KEY (RUTA, SEMANA)
  );
END
GO

-- Carga inicial desde la descripcion de la ruta ('... SEM1' a '... SEM4'), solo rutas que aun no tienen
-- ninguna semana (no pisa lo ya ajustado). REVISAR despues: RJA/RJA2 solo tienen SEM1/SEM2 (si son
-- quincenales, agregar RJA=3 y RJA2=4 con un INSERT).
MERGE COAGRO2.erpadmin.FR_RUTA_SEMANA AS T
USING (
  SELECT LTRIM(RTRIM(R.RUTA)) AS RUTA,
         CAST(SUBSTRING(R.DESCRIPCION, PATINDEX('%SEM[1-4]%', R.DESCRIPCION) + 3, 1) AS tinyint) AS SEMANA
    FROM COAGRO2.erpadmin.RUTA_RT R
   WHERE PATINDEX('%SEM[1-4]%', R.DESCRIPCION) > 0
) AS S
ON T.RUTA = S.RUTA
WHEN NOT MATCHED BY TARGET THEN INSERT (RUTA, SEMANA) VALUES (S.RUTA, S.SEMANA);
GO

-- 2) Reasignacion temporal de una ruta a otra handheld (vacaciones, ausencias).
--    Mientras este vigente (ACTIVA 'S' y hoy entre FECHA_DESDE y FECHA_HASTA) la handheld destino
--    recibe la ruta en su sesion: baja sus clientes y envia documentos con ella. La ruta sigue con su
--    agente/bodega/consecutivos de RUTA_ASIGNADA_RT (la venta queda al vendedor original) y la handheld
--    original tambien la conserva (para que pueda enviar lo que tenga pendiente).
IF OBJECT_ID('COAGRO2.erpadmin.FR_REASIGNACION_RUTA', 'U') IS NULL
BEGIN
  CREATE TABLE COAGRO2.erpadmin.FR_REASIGNACION_RUTA (
    ID               int IDENTITY(1,1) NOT NULL CONSTRAINT PK_FR_REASIGNACION_RUTA PRIMARY KEY,
    RUTA             varchar(4)   NOT NULL,
    HANDHELD_ORIGEN  varchar(30)  NULL,       -- la de RUTA_ASIGNADA_RT al crear (informativo)
    HANDHELD_DESTINO varchar(30)  NOT NULL,
    FECHA_DESDE      date         NOT NULL,
    FECHA_HASTA      date         NOT NULL,
    MOTIVO           varchar(200) NULL,
    ACTIVA           char(1)      NOT NULL CONSTRAINT DF_FR_REASIGNACION_ACTIVA DEFAULT 'S'
                     CONSTRAINT CK_FR_REASIGNACION_ACTIVA CHECK (ACTIVA IN ('S', 'N')),
    USUARIO_CREA     varchar(100) NULL,
    FECHA_CREA       datetime     NOT NULL CONSTRAINT DF_FR_REASIGNACION_FECHA DEFAULT GETDATE(),
    USUARIO_ANULA    varchar(100) NULL,
    FECHA_ANULA      datetime     NULL,
    CONSTRAINT CK_FR_REASIGNACION_FECHAS CHECK (FECHA_HASTA >= FECHA_DESDE)
  );
  CREATE INDEX IX_FR_REASIGNACION_DESTINO ON COAGRO2.erpadmin.FR_REASIGNACION_RUTA (HANDHELD_DESTINO, ACTIVA, FECHA_DESDE, FECHA_HASTA);
END
GO

SELECT RUTA, SEMANA FROM COAGRO2.erpadmin.FR_RUTA_SEMANA ORDER BY RUTA;
