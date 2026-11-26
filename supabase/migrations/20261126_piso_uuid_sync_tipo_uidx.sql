-- RACKLY — 2026-11-26 · Auditoría post-mejora proveedor: hardening de
-- idempotencia en piso_movimientos. Los TRASLADOS comparten uuid_sync entre
-- sus cabeceras salida+ingreso POR DISEÑO (156 pares verificados, 0 anomalías),
-- por eso la unicidad es (uuid_sync, tipo): un re-intento real del MISMO
-- movimiento (misma uuid y tipo) choca con el índice en vez de duplicar stock.
CREATE UNIQUE INDEX IF NOT EXISTS idx_piso_movimientos_uuid_sync_tipo_uidx
  ON public.piso_movimientos (uuid_sync, tipo)
  WHERE uuid_sync IS NOT NULL;
