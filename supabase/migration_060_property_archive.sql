-- migration_060_property_archive.sql
-- ============================================================
-- Archivar propiedades que ya no se administran.
--
-- properties.archived_at = primer día en que la propiedad YA NO se
-- administra (NULL = activa). No se borra nada: reservas, gastos, aseos e
-- inventario siguen ligados a la propiedad y aparecen en los informes de
-- las fechas en que se operó.
--
-- La app usa la fecha para:
--   • mostrarla al final de /properties («Ya no se administran»),
--   • ocultarla de los formularios de registros nuevos,
--   • no contar sus noches disponibles (ocupación, RevPAR) desde esa fecha,
--   • no repartirle facturas de servicios ni generarle alertas de aseo.
--
-- CÓMO APLICAR: Supabase → SQL Editor → pegar y ejecutar. Idempotente.
-- ============================================================

ALTER TABLE public.properties
  ADD COLUMN IF NOT EXISTS archived_at DATE;

COMMENT ON COLUMN public.properties.archived_at IS
  'Primer día en que la propiedad ya no se administra (NULL = activa). Sus datos históricos se conservan.';

CREATE INDEX IF NOT EXISTS idx_properties_owner_archived
  ON public.properties (owner_id, archived_at);

-- VERIFICACIÓN
-- SELECT column_name FROM information_schema.columns
--  WHERE table_name = 'properties' AND column_name = 'archived_at';
