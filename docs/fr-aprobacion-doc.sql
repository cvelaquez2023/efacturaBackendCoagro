/* Aprobacion desde la web de recibos de cobro y notas de credito. Correr una vez en COAGRO2.
   Una columna APROBADO en el encabezado de cada documento: 'S' = aprobado, null = pendiente.
   DOC_PRO sigue significando "aplicado en el ERP"; esto es solo la aprobacion web.

   ANTES de correrlo, revisar que ningun proceso inserte en estas tablas SIN lista de columnas
   (INSERT INTO ... VALUES / INSERT INTO ... SELECT *). Si lo hay, fallaria con la columna nueva:

     SELECT OBJECT_SCHEMA_NAME(m.object_id) + '.' + OBJECT_NAME(m.object_id) AS objeto
       FROM COAGRO2.sys.sql_modules m
      WHERE m.definition LIKE '%alCXC_ENC_DEP%' OR m.definition LIKE '%alFAC_ENC_DEV%';

   Las vistas con SELECT * no se rompen: la columna se agrega al final. */

-- Recibos de cobro (Documentos -> Cobros)
ALTER TABLE COAGRO2.erpadmin.alCXC_ENC_DEP ADD APROBADO char(1) NULL;
GO

-- Notas de credito (Documentos -> Devoluciones)
ALTER TABLE COAGRO2.erpadmin.alFAC_ENC_DEV ADD APROBADO char(1) NULL;
GO
