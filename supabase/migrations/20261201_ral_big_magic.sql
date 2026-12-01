-- RACKLY — 2026-12-01 · «Transacción ya hecha en Big Magic» para RAL.
-- Paridad exacta con la RQ (20261201_rq_big_magic.sql): mismas columnas,
-- misma RPC con el MISMO guard de rol (admin / almacenero /
-- supervisor_almacen / supervisor_operaciones). No cambia el estado del
-- flujo interno del RAL: marca de PROCESO EXTERNO.
ALTER TABLE public.rals
  ADD COLUMN IF NOT EXISTS big_magic_atendido boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS big_magic_at timestamptz,
  ADD COLUMN IF NOT EXISTS big_magic_por text;

CREATE OR REPLACE FUNCTION public.ral_marcar_big_magic(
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
  -- ── Guard de rol (espejo exacto de rq_marcar_big_magic) ──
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
    RAISE EXCEPTION 'RAL_NO_EXISTE|Falta el identificador del RAL';
  END IF;

  UPDATE public.rals
  SET big_magic_atendido = p_atendido,
      big_magic_at = CASE WHEN p_atendido THEN now() ELSE NULL END,
      big_magic_por = CASE WHEN p_atendido THEN NULLIF(p_por, '') ELSE NULL END
  WHERE id = p_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'RAL_NO_EXISTE|El RAL ya no existe (puede haber sido eliminado)';
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.ral_marcar_big_magic(uuid, boolean, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ral_marcar_big_magic(uuid, boolean, text) TO authenticated;
