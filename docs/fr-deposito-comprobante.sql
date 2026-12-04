/* =====================================================================
   Comprobante de transferencia / deposito de los recibos (fr), dic 2026.
   Base COAGRO2, esquema erpadmin. Correr ANTES de publicar el backend
   (GET /fr/deposito ya consulta esta tabla).

   - Tabla SOLO de referencia: dice que archivo (foto o PDF) respalda una
     parte del recibo. Softland, CargaAlERP y control no la usan; no tiene
     FK ni triggers hacia alCXC_ENC_DEP / alCXC_DET_DEP y no las modifica.
   - El archivo NO va en la BD: esta en el servidor del backend, en
     storage/comprobantes/deposito/AAAA/MM/<uuid>.jpg|pdf. ARCHIVO guarda
     esa ruta RELATIVA (nunca una URL: si cambia la IP no se rompe nada).
   - Uno por parte del recibo (CTA_BCO + NUM_DEP, la misma llave con la
     que la app sube el deposito). Un recibo a una sola cuenta = uno.
   - Lo sube la app (POST /fr/mobile/recibo/:numDep/comprobante). Se puede
     reemplazar mientras el deposito siga pendiente (DOC_PRO 'N'); ya
     procesado ('S') no se cambia.
   - Si algun dia se borra la tabla (y la carpeta) el sistema sigue igual.
   ===================================================================== */
USE COAGRO2;
GO

CREATE TABLE erpadmin.FR_DEPOSITO_COMPROBANTE (
    ID        int IDENTITY(1,1) NOT NULL CONSTRAINT PK_FR_DEPOSITO_COMPROBANTE PRIMARY KEY,
    CTA_BCO   varchar(20)  NOT NULL,
    NUM_DEP   varchar(30)  NOT NULL,
    HANDHELD  varchar(30)  NULL,
    ARCHIVO   varchar(200) NOT NULL,   -- ruta relativa dentro de storage/comprobantes/deposito
    TIPO      varchar(10)  NOT NULL CONSTRAINT CK_FR_DEPOSITO_COMPROBANTE_TIPO CHECK (TIPO IN ('jpg', 'pdf')),
    TAMANO    int          NOT NULL,   -- bytes del archivo guardado
    HASH      char(64)     NOT NULL,   -- sha256 de lo recibido: un reenvio identico no reescribe
    FECHA     datetime     NOT NULL CONSTRAINT DF_FR_DEPOSITO_COMPROBANTE_FECHA DEFAULT (GETDATE()),
    CONSTRAINT UQ_FR_DEPOSITO_COMPROBANTE UNIQUE (CTA_BCO, NUM_DEP)
);
GO

-- Verificacion
SELECT COLUMN_NAME, DATA_TYPE, CHARACTER_MAXIMUM_LENGTH, IS_NULLABLE
  FROM COAGRO2.INFORMATION_SCHEMA.COLUMNS
 WHERE TABLE_SCHEMA = 'erpadmin' AND TABLE_NAME = 'FR_DEPOSITO_COMPROBANTE';
