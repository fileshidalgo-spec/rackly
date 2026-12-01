-- RACKLY — 2026-12-01 · «Ya atendida en Big Magic» para RQ de Atención.
--
-- 1) Columnas en rq_atenciones (marca persistente, visible para todos):
--      big_magic_atendido boolean  — marcada como procesada en Big Magic
--      big_magic_at       timestamptz — cuándo se marcó
--      big_magic_por      text        — quién la marcó (nombre visible)
--    No cambia el estado del flujo interno (Pendiente/En proceso/Atendido):
--    es una marca de PROCESO EXTERNO para no reabrir el documento.
--
-- 2) RPC rq_marcar_big_magic(p_id, p_atendido, p_por): guard de rol espejo
--    de rq_editar_rq — roles admin / almacenero / supervisor_almacen /
--    supervisor_operaciones (pedido del almacén). SIN defaults (convención
--    20261111_rpc_sin_defaults_pgrst203).
ALTER TABLE public.rq_atenciones
  ADD COLUMN IF NOT EXISTS big_magic_atendido boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS big_magic_at timestamptz,
  ADD COLUMN IF NOT EXISTS big_magic_por text;

CREATE OR REPLACE FUNCTION public.rq_marcar_big_magic(
  p_id uuid,
  p_atendido boolean,
  p_por text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_roles text[] := ARRAY['admin', 'almacenero', 'supervisor_almacen', 'supervisor_operaciones'];
BEGIN
  -- ── Guard de rol (espejo rq_editar_rq, roles del pedido del almacén) ──
  IF COALESCE(auth.role(), '') = 'service_role' THEN
    NULL; -- operaciones internas del sistema
  ELSIF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'NO_AUTORIZADO|Solo usuarios autenticados pueden marcar Big Magic';
  ELSIF NOT EXISTS (
    SELECT 1 FROM user_roles ur
    WHERE ur.user_id = auth.uid() AND ur.role::text = ANY (v_roles)
  ) THEN
    RAISE EXCEPTION 'NO_AUTORIZADO|Solo almacenero, supervisores o admin pueden marcar Big Magic';
  END IF;

  IF p_id IS NULL THEN
    RAISE EXCEPTION 'RQ_NO_EXISTE|Falta el identificador de la RQ';
  END IF;

  UPDATE public.rq_atenciones
  SET big_magic_atendido = p_atendido,
      big_magic_at = CASE WHEN p_atendido THEN now() ELSE NULL END,
      big_magic_por = CASE WHEN p_atendido THEN NULLIF(p_por, '') ELSE NULL END
  WHERE id = p_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'RQ_NO_EXISTE|La RQ ya no existe (puede haber sido eliminada)';
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.rq_marcar_big_magic(uuid, boolean, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rq_marcar_big_magic(uuid, boolean, text) TO authenticated;
