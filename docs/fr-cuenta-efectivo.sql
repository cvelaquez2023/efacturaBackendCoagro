/* Cuenta del EFECTIVO de los recibos de cobro de la app de rutas. Correr una vez en COAGRO2.
   No cambia la estructura: se agrega en alCXC_CTA_BCO una cuenta mas por compania que representa el
   efectivo, con numero de cuenta (CTA_BCO) = 'EFECTIVO'.

   Cada recibo se guarda como deposito (alCXC_ENC_DEP: COD_CIA + COD_BCO + CTA_BCO + NUM_DEP), asi que
   el efectivo necesita una cuenta. La app reconoce esta por CTA_BCO = 'EFECTIVO' (la baja con
   GET /fr/sync/cuentasBanco) y manda ahi el efectivo sin pedirle cuenta al vendedor. Cheques,
   transferencias y depositos siguen yendo a la cuenta que elige el vendedor.
   - Una por compania. Compania sin ella: la app sigue pidiendo la cuenta principal para el efectivo.
   - Los vendedores toman el cambio en Datos > Cargar datos.

   ANTES de correrlo, revisar si alCXC_CTA_BCO tiene otras columnas obligatorias (NOT NULL sin
   DEFAULT) y agregarlas al INSERT:

     SELECT COLUMN_NAME, DATA_TYPE, CHARACTER_MAXIMUM_LENGTH, IS_NULLABLE, COLUMN_DEFAULT
       FROM COAGRO2.INFORMATION_SCHEMA.COLUMNS
      WHERE TABLE_SCHEMA = 'erpadmin' AND TABLE_NAME = 'alCXC_CTA_BCO'
      ORDER BY ORDINAL_POSITION;

   COD_BCO 'EFE' es un codigo propuesto: si COD_BCO debe existir en el catalogo de bancos del ERP,
   usar el codigo de banco que corresponda (la app solo mira CTA_BCO = 'EFECTIVO'). */

-- Una fila por compania (repetir con el COD_CIA y la MONEDA de cada compania).
INSERT INTO COAGRO2.erpadmin.alCXC_CTA_BCO (COD_CIA, COD_BCO, CTA_BCO, NOM_CTA, MONEDA)
SELECT 'CINCOH', 'EFE', 'EFECTIVO', 'EFECTIVO', 'USD'
 WHERE NOT EXISTS (SELECT 1 FROM COAGRO2.erpadmin.alCXC_CTA_BCO
                    WHERE COD_CIA = 'CINCOH' AND CTA_BCO = 'EFECTIVO');
GO

-- Comprobar (una fila por compania):
-- SELECT * FROM COAGRO2.erpadmin.alCXC_CTA_BCO WHERE CTA_BCO = 'EFECTIVO';
