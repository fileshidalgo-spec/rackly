-- ═════════════════════════════════════════════════════════════════
-- RACKLY — Check INFORMATIVO «Revisado» en las tomas del ledger
-- (rq_atencion_tomas) · Módulo Atención · Almacén Insumos
-- Solicitud del usuario (2026-12-07): en la revisión de movimientos
-- («Ver atenciones (N)») poder marcar un check SOLO INFORMATIVO de que
-- ya lo revisamos. NO cambia cantidades, saldos ni el ledger:
--   · revisado     → el check (false por defecto)
--   · revisado_por → quién lo revisó (nombre del perfil)
--   · revisado_en  → cuándo (now() en la BD)
-- La única puerta de escritura es la RPC rq_toma_marcar_revisada
-- (guard de roles espejo rq_marcar_big_magic): admin, almacenero,
-- supervisor_almacen y supervisor_operaciones. Los demás roles VEN el
-- estado pero no pueden marcarlo.
-- ═════════════════════════════════════════════════════════════════

ALTER TABLE public.rq_atencion_tomas
  ADD COLUMN IF NOT EXISTS revisado boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS revisado_por text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS revisado_en timestamptz;

CREATE OR REPLACE FUNCTION public.rq_toma_marcar_revisada(
  p_toma_id uuid,
  p_revisado boolean,
  p_revisado_por text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_roles text[] := ARRAY['admin', 'almacenero', 'supervisor_almacen', 'supervisor_operaciones'];
BEGIN
  -- ── Guard de rol (espejo rq_marcar_big_magic) ──
  IF COALESCE(auth.role(), '') = 'service_role' THEN
    NULL;
  ELSIF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'NO_AUTORIZADO|Solo usuarios autenticados pueden marcar la revisión';
  ELSIF NOT EXISTS (
    SELECT 1 FROM user_roles ur
    WHERE ur.user_id = auth.uid() AND ur.role::text = ANY (v_roles)
  ) THEN
    RAISE EXCEPTION 'NO_AUTORIZADO|Solo almacenero, supervisores o admin pueden marcar la revisión';
  END IF;

  IF p_toma_id IS NULL THEN
    RAISE EXCEPTION 'TOMA_NO_EXISTE|Falta el identificador de la atención';
  END IF;

  -- SOLO informativo: marca/clear del check. Jamás toca cantidad,
  -- origen, ubicación ni saldo_resultante del ledger.
  UPDATE public.rq_atencion_tomas
  SET revisado = p_revisado,
      revisado_por = CASE WHEN p_revisado THEN COALESCE(NULLIF(p_revisado_por, ''), '') ELSE '' END,
      revisado_en = CASE WHEN p_revisado THEN now() ELSE NULL END
  WHERE id = p_toma_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'TOMA_NO_EXISTE|La atención ya no existe (puede haber sido revertida y recreada)';
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.rq_toma_marcar_revisada(uuid, boolean, text) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.rq_toma_marcar_revisada(uuid, boolean, text) TO authenticated;

COMMENT ON FUNCTION public.rq_toma_marcar_revisada(uuid, boolean, text) IS
  'Check informativo «Revisado» de una toma del ledger (módulo Atención). Solo marca/clear — nunca modifica cantidades. Guard: admin/almacenero/supervisores.';
