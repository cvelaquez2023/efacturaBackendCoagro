/* =====================================================================
   Ruteo Supervisor - Fase 0: equipos de venta y estado de handhelds (fr), dic 2026.
   Base COAGRO2, esquema erpadmin. Correr ANTES de publicar el backend que lo use.

   Decisiones del usuario (2026-12-08):
     - El supervisor supervisa VENDEDORES (codigo de CINCOH.VENDEDOR), no rutas.
       Sus rutas y handhelds se deducen: vendedor -> AGENTE_ASOC_RT.AGENTE
       -> AGENTE_ASOC_RT.CODIGO -> RUTA_ASIGNADA_RT (utils/equipoSupervisor.js).
     - Pertenencia al equipo CON VIGENCIA (FECHA_DESDE / FECHA_HASTA): los
       reportes de un periodo cuentan a quien estaba en el equipo en ese periodo.
       Un vendedor esta en UN solo equipo por fecha (sin traslapes): lo valida el
       backend, SQL Server no lo puede expresar con un CHECK.
     - Opcion C con metas: equipos propios, ligados a CINCOH.Lider (ID_LIDER)
       para que la importacion de metas avise si el lider de la meta no es el
       del equipo vigente del vendedor.
     - Tablas nuevas: no se tocan las tablas de ruteo de Softland (HANDHELD_RT, etc.).
     - USUARIO_ID es dte.dbo.usuario.usuario_id (otra base: sin FK, lo valida el backend).

   Carga inicial: los 3 lideres de CINCOH.Lider como equipos, con los vendedores de
   sus metas de nov-2026 vigentes desde 2026-11-01. Supervisor de cada equipo = el
   usuario Supervisor con el mismo correo del lider, mas e.rodriguez en todos.
   ===================================================================== */
USE COAGRO2;
GO

BEGIN TRANSACTION;

-- 1) Equipo de venta.
CREATE TABLE erpadmin.FR_EQUIPO (
    ID                  int IDENTITY(1,1) NOT NULL CONSTRAINT PK_FR_EQUIPO PRIMARY KEY,
    NOMBRE              varchar(60)  NOT NULL CONSTRAINT UQ_FR_EQUIPO_NOMBRE UNIQUE,
    ID_LIDER            int          NULL,      -- CINCOH.Lider.id (metas, opcion C)
    ACTIVO              char(1)      NOT NULL CONSTRAINT DF_FR_EQUIPO_ACTIVO DEFAULT 'S'
                                     CONSTRAINT CK_FR_EQUIPO_ACTIVO CHECK (ACTIVO IN ('S','N')),
    FECHA_CREACION      datetime     NOT NULL CONSTRAINT DF_FR_EQUIPO_FECHA DEFAULT GETDATE(),
    USUARIO_CREACION    varchar(50)  NOT NULL,
    FECHA_MODIFICACION  datetime     NULL,
    USUARIO_MODIFICACION varchar(50) NULL,
    CONSTRAINT FK_FR_EQUIPO_LIDER FOREIGN KEY (ID_LIDER) REFERENCES CINCOH.Lider (id)
);
-- Un lider de metas corresponde a un solo equipo (varios NULL permitidos).
CREATE UNIQUE INDEX UX_FR_EQUIPO_LIDER ON erpadmin.FR_EQUIPO (ID_LIDER) WHERE ID_LIDER IS NOT NULL;

-- 2) Supervisores del equipo (uno o varios: titular, suplente, gerente).
CREATE TABLE erpadmin.FR_EQUIPO_SUPERVISOR (
    EQUIPO_ID           int          NOT NULL,
    USUARIO_ID          bigint       NOT NULL,  -- dte.dbo.usuario.usuario_id, rol Supervisor
    FECHA_CREACION      datetime     NOT NULL CONSTRAINT DF_FR_EQUIPO_SUPERVISOR_FECHA DEFAULT GETDATE(),
    USUARIO_CREACION    varchar(50)  NOT NULL,
    CONSTRAINT PK_FR_EQUIPO_SUPERVISOR PRIMARY KEY (EQUIPO_ID, USUARIO_ID),
    CONSTRAINT FK_FR_EQUIPO_SUPERVISOR_EQUIPO FOREIGN KEY (EQUIPO_ID)
        REFERENCES erpadmin.FR_EQUIPO (ID) ON DELETE CASCADE
);
CREATE INDEX IX_FR_EQUIPO_SUPERVISOR_USUARIO ON erpadmin.FR_EQUIPO_SUPERVISOR (USUARIO_ID);

-- 3) Vendedores del equipo con vigencia. FECHA_HASTA NULL = sigue en el equipo.
CREATE TABLE erpadmin.FR_EQUIPO_VENDEDOR (
    ID                  int IDENTITY(1,1) NOT NULL CONSTRAINT PK_FR_EQUIPO_VENDEDOR PRIMARY KEY,
    EQUIPO_ID           int          NOT NULL,
    VENDEDOR            varchar(4)   NOT NULL,  -- CINCOH.VENDEDOR.VENDEDOR
    FECHA_DESDE         date         NOT NULL,
    FECHA_HASTA         date         NULL,
    FECHA_CREACION      datetime     NOT NULL CONSTRAINT DF_FR_EQUIPO_VENDEDOR_FECHA DEFAULT GETDATE(),
    USUARIO_CREACION    varchar(50)  NOT NULL,
    FECHA_MODIFICACION  datetime     NULL,
    USUARIO_MODIFICACION varchar(50) NULL,
    CONSTRAINT FK_FR_EQUIPO_VENDEDOR_EQUIPO FOREIGN KEY (EQUIPO_ID)
        REFERENCES erpadmin.FR_EQUIPO (ID),
    CONSTRAINT FK_FR_EQUIPO_VENDEDOR_VENDEDOR FOREIGN KEY (VENDEDOR)
        REFERENCES CINCOH.VENDEDOR (VENDEDOR),
    CONSTRAINT CK_FR_EQUIPO_VENDEDOR_FECHAS CHECK (FECHA_HASTA IS NULL OR FECHA_HASTA >= FECHA_DESDE)
);
CREATE INDEX IX_FR_EQUIPO_VENDEDOR_VENDEDOR ON erpadmin.FR_EQUIPO_VENDEDOR (VENDEDOR, FECHA_DESDE);
CREATE INDEX IX_FR_EQUIPO_VENDEDOR_EQUIPO ON erpadmin.FR_EQUIPO_VENDEDOR (EQUIPO_ID, FECHA_DESDE);

-- 4) Estado de cada handheld (una fila por equipo, se actualiza en cada sincronizacion).
CREATE TABLE erpadmin.FR_HANDHELD_ESTADO (
    HANDHELD            varchar(4)   NOT NULL CONSTRAINT PK_FR_HANDHELD_ESTADO PRIMARY KEY,
    ULT_DESCARGA        datetime     NULL,      -- ultimo GET /fr/sync/* exitoso
    ULT_ENVIO           datetime     NULL,      -- ultimo POST /fr/sync/enviar exitoso
    VERSION_APP         varchar(20)  NULL,      -- header que manda la app
    USUARIO_ID          bigint       NULL       -- ultimo usuario que sincronizo
);

-- 5) Carga inicial desde metas (nov-2026).
INSERT INTO erpadmin.FR_EQUIPO (NOMBRE, ID_LIDER, USUARIO_CREACION)
SELECT LEFT('Equipo ' + l.nombre, 60), l.id, 'script'
  FROM CINCOH.Lider l
 WHERE l.activo = 1;

-- Supervisor titular: el usuario Supervisor con el mismo correo del lider.
INSERT INTO erpadmin.FR_EQUIPO_SUPERVISOR (EQUIPO_ID, USUARIO_ID, USUARIO_CREACION)
SELECT e.ID, u.usuario_id, 'script'
  FROM erpadmin.FR_EQUIPO e
  JOIN CINCOH.Lider l ON l.id = e.ID_LIDER
  JOIN dte.dbo.usuario u ON LOWER(LTRIM(RTRIM(u.email))) = LOWER(LTRIM(RTRIM(l.email)))
 WHERE u.rol = 'Supervisor';

-- e.rodriguez supervisa todos los equipos.
INSERT INTO erpadmin.FR_EQUIPO_SUPERVISOR (EQUIPO_ID, USUARIO_ID, USUARIO_CREACION)
SELECT e.ID, u.usuario_id, 'script'
  FROM erpadmin.FR_EQUIPO e
 CROSS JOIN dte.dbo.usuario u
 WHERE u.email = 'e.rodriguez@coagro.com' AND u.rol = 'Supervisor'
   AND NOT EXISTS (SELECT 1 FROM erpadmin.FR_EQUIPO_SUPERVISOR s
                    WHERE s.EQUIPO_ID = e.ID AND s.USUARIO_ID = u.usuario_id);

-- Vendedores: los de las metas de nov-2026 de cada lider, vigentes desde 2026-11-01.
INSERT INTO erpadmin.FR_EQUIPO_VENDEDOR (EQUIPO_ID, VENDEDOR, FECHA_DESDE, USUARIO_CREACION)
SELECT DISTINCT e.ID, m.Vendedor, '20261101', 'script'
  FROM CINCOH.MetaVentaProducto m
  JOIN erpadmin.FR_EQUIPO e ON e.ID_LIDER = m.IdLider
 WHERE m.Anio = 2026 AND m.Mes = 11;

COMMIT TRANSACTION;
GO

-- Verificacion: equipos, supervisores y vendedores cargados.
SELECT e.ID, e.NOMBRE, u.email AS SUPERVISOR
  FROM COAGRO2.erpadmin.FR_EQUIPO e
  JOIN COAGRO2.erpadmin.FR_EQUIPO_SUPERVISOR s ON s.EQUIPO_ID = e.ID
  JOIN dte.dbo.usuario u ON u.usuario_id = s.USUARIO_ID
 ORDER BY e.ID, u.email;

SELECT e.NOMBRE, v.VENDEDOR, v.FECHA_DESDE, v.FECHA_HASTA
  FROM COAGRO2.erpadmin.FR_EQUIPO_VENDEDOR v
  JOIN COAGRO2.erpadmin.FR_EQUIPO e ON e.ID = v.EQUIPO_ID
 ORDER BY e.NOMBRE, v.VENDEDOR;

-- Vendedor en dos equipos a la vez (debe salir vacio).
SELECT a.VENDEDOR, a.EQUIPO_ID, b.EQUIPO_ID
  FROM COAGRO2.erpadmin.FR_EQUIPO_VENDEDOR a
  JOIN COAGRO2.erpadmin.FR_EQUIPO_VENDEDOR b
    ON b.VENDEDOR = a.VENDEDOR AND b.ID > a.ID
   AND a.FECHA_DESDE <= ISNULL(b.FECHA_HASTA, '99991231')
   AND b.FECHA_DESDE <= ISNULL(a.FECHA_HASTA, '99991231');
