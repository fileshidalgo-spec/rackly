-- RACKLY — 2026-11-23 · Fix alerta «No se pudo registrar» en Recepción (Almacén Insumos)
--
-- ERROR REPORTADO: al «Registrar N artículo(s)» desde el editor de filas de
-- Recepción, toast: «there is no unique or exclusion constraint matching the
-- ON CONFLICT specification» (42P10).
--
-- CAUSA: recepcion_uuid_sync_uidx era un índice único PARCIAL
-- (… USING btree (uuid_sync) WHERE uuid_sync IS NOT NULL, creado en
-- 20261016_hardening_drift.sql). El upsert del cliente
-- (modulos.ts registrarFilas, C2 auditoría 2026-11-19) usa
-- .upsert(filas, { onConflict: 'uuid_sync', ignoreDuplicates: true }) —
-- PostgREST genera «ON CONFLICT (uuid_sync) DO NOTHING» SIN predicado, y
-- PostgreSQL no puede inferir un índice PARCIAL sin repetir su WHERE en la
-- cláusula ON CONFLICT → 42P10 en cada registro desde el 19-11.
--
-- FIX: mismo índice, ahora COMPLETO. Los NULL siguen siendo distintos entre sí
-- en un índice único btree (semántica idéntica al índice parcial original) y la
-- inferencia ON CONFLICT pasa. Verificado: 0 duplicados uuid_sync previos,
-- EXPLAIN INSERT … ON CONFLICT (uuid_sync) DO NOTHING planifica sin error.
--
-- Los índices parciales de movimientos y piso_movimientos NO se tocan: sus
-- escrituras van por RPCs (no por upsert del cliente) y ninguna usa
-- ON CONFLICT (uuid_sync) pelado.

DROP INDEX IF EXISTS public.recepcion_uuid_sync_uidx;
CREATE UNIQUE INDEX recepcion_uuid_sync_uidx
  ON public.recepcion_registros (uuid_sync);
