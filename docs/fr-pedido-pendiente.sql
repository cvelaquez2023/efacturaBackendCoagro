-- =====================================================================================================
-- Ruteo Supervisor - Fase 1b: pedidos con descuento sobre el tope, pendientes de aprobacion.
-- Base: COAGRO2, esquema erpadmin. Lo corre el usuario. Idempotente (se puede correr dos veces).
--
-- Solo crea tablas NUEVAS: no toca alFAC_ENC_PED / alFAC_DET_PED, CargaAlERP ni ninguna vista.
-- Un pedido (o cotizacion) cuya linea pasa el tope de descuento NO entra a alFAC_ENC_PED: se guarda
-- aqui tal como lo mando la app (DATOS = JSON { encabezado, lineas }). Al aprobarlo el backend lo
-- inserta en alFAC_ENC_PED / alFAC_DET_PED con el mismo codigo del enviar y CargaAlERP lo toma como
-- cualquier otro. Rechazado = nunca entra (el vendedor hace un pedido nuevo).
--
-- Mientras la tabla no exista, el backend se comporta como antes (la aprobacion queda apagada).
-- =====================================================================================================

IF OBJECT_ID('COAGRO2.erpadmin.FR_PEDIDO_PENDIENTE', 'U') IS NULL
BEGIN
  CREATE TABLE COAGRO2.erpadmin.FR_PEDIDO_PENDIENTE (
    ID               int IDENTITY(1,1) NOT NULL CONSTRAINT PK_FR_PEDIDO_PENDIENTE PRIMARY KEY,
    COD_CIA          varchar(10)   NOT NULL,
    NUM_PED          varchar(50)   NOT NULL,
    COD_ZON          varchar(4)    NOT NULL,
    COD_CLT          varchar(20)   NOT NULL,
    TIP_DOC          char(1)       NOT NULL,   -- 'F' pedido, 'C' cotizacion (pasa a 'F' si el vendedor la aprueba antes)
    HANDHELD         varchar(30)   NULL,
    HOR_INI          datetime      NULL,       -- junto con COD_CLT identifica un reenvio de la app
    FEC_PED          datetime      NULL,
    MON_CIV          decimal(28,8) NULL,
    MON_SIV          decimal(28,8) NULL,
    EXCESO_MONTO     decimal(28,8) NOT NULL CONSTRAINT DF_FR_PEDIDO_PENDIENTE_EXCESO DEFAULT 0,
    ESTADO           char(1)       NOT NULL CONSTRAINT DF_FR_PEDIDO_PENDIENTE_ESTADO DEFAULT 'P'
                     CONSTRAINT CK_FR_PEDIDO_PENDIENTE_ESTADO CHECK (ESTADO IN ('P', 'S', 'N')),
    FECHA_RECIBIDO   datetime      NOT NULL CONSTRAINT DF_FR_PEDIDO_PENDIENTE_RECIBIDO DEFAULT GETDATE(),
    FECHA_RESUELTO   datetime      NULL,
    USUARIO_RESUELVE varchar(100)  NULL,       -- email del usuario (web o app supervisor) que aprobo/rechazo
    DATOS            nvarchar(max) NOT NULL,
    CONSTRAINT UQ_FR_PEDIDO_PENDIENTE UNIQUE (COD_CIA, NUM_PED)
  );
  CREATE INDEX IX_FR_PEDIDO_PENDIENTE_ESTADO ON COAGRO2.erpadmin.FR_PEDIDO_PENDIENTE (ESTADO, COD_ZON);
END
GO

-- Foto del tope al momento del envio: solo las lineas que lo pasan.
IF OBJECT_ID('COAGRO2.erpadmin.FR_PEDIDO_PENDIENTE_LINEA', 'U') IS NULL
BEGIN
  CREATE TABLE COAGRO2.erpadmin.FR_PEDIDO_PENDIENTE_LINEA (
    ID_PENDIENTE   int           NOT NULL
                   CONSTRAINT FK_FR_PEDIDO_PENDIENTE_LINEA REFERENCES COAGRO2.erpadmin.FR_PEDIDO_PENDIENTE (ID),
    LINEA          int           NOT NULL,     -- posicion (1..n) de la linea en DATOS.lineas
    NUM_LN         int           NULL,
    COD_ART        varchar(20)   NOT NULL,
    POR_DSC_AP     decimal(28,8) NOT NULL,     -- % que pidio el vendedor
    TOPE           decimal(28,8) NOT NULL,     -- % permitido
    MON_TOT        decimal(28,8) NOT NULL,     -- total de la linea antes del descuento
    EXCESO_MONTO   decimal(28,8) NOT NULL,     -- MON_TOT * (POR_DSC_AP - TOPE) / 100
    PRECIO_ESPECIAL char(1)      NOT NULL CONSTRAINT DF_FR_PEDIDO_PENDIENTE_LINEA_ESP DEFAULT 'N',
    CONSTRAINT PK_FR_PEDIDO_PENDIENTE_LINEA PRIMARY KEY (ID_PENDIENTE, LINEA)
  );
END
GO
