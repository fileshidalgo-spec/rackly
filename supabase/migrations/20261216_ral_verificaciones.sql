-- RACKLY · 2026-12-16 (2) · VERIFICACIONES DE RAL — paridad con la RQ
--
-- Pedido del almacén: «En los RAL no tenemos las verificaciones de
-- movimientos ni de revisión, colócalo así como en los RQ».
--
-- El RAL no tiene ledger de tomas (ral_atender_item solo suma a
-- ral_items.cantidad_atendida): el equivalente de la «línea del RQ» es el
-- ITEM del RAL. Se le añaden los DOS apartados del desglose RQ:
--   · «Mov. Big Magic» (mov_big_magic_*) — check informativo de que la
--     atención de ESTE artículo quedó registrada en el ERP. Se PONE y se
--     QUITA libremente, pero se CONGELA cuando el encabezado del RAL está
--     confirmado en Big Magic (rals.big_magic_atendido, espejo del
--     REVISADO_BLOQUEADO de la RQ: la reversa del Big Magic re-abre).
--   · «Revisado» (rev_turno_*) — revisión del PROCEDIMIENTO del turno
--     siguiente. SOLO registra quién y cuándo; SIN congelamiento (no
--     interfiere con Big Magic, cantidades ni estado — igual que en RQ).
--
-- Guard extra propio del RAL: no se puede marcar «Mov. Big Magic» de un
-- artículo SIN atención (cantidad_atendida = 0) — en la RQ la toma solo
-- existe tras atender; aquí la RPC exige lo mismo.

ALTER TABLE public.ral_items
  ADD COLUMN IF NOT EXISTS mov_big_magic boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS mov_big_magic_por text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS mov_big_magic_at timestamptz,
  ADD COLUMN IF NOT EXISTS rev_turno_at timestamptz,
  ADD COLUMN IF NOT EXISTS rev_turno_por text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS rev_turno_uid uuid;

-- ═══ ral_item_marcar_mov_big_magic: check «Mov. Big Magic» por artículo ═══
CREATE OR REPLACE FUNCTION public.ral_item_marcar_mov_big_magic(p_item_id uuid, p_marcado boolean, p_por text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_roles text[] := ARRAY['admin', 'almacenero', 'supervisor_almacen', 'supervisor_operaciones'];
BEGIN
  -- ── Guard de rol (espejo rq_toma_marcar_revisada / rq_item_marcar_big_magic) ──
  IF COALESCE(auth.role(), '') = 'service_role' THEN
    NULL;
  ELSIF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'NO_AUTORIZADO|Solo usuarios autenticados pueden marcar Mov. Big Magic';
  ELSIF NOT EXISTS (
    SELECT 1 FROM user_roles ur
    WHERE ur.user_id = auth.uid() AND ur.role::text = ANY (v_roles)
  ) THEN
    RAISE EXCEPTION 'NO_AUTORIZADO|Solo almacenero, supervisores o admin pueden marcar Mov. Big Magic';
  END IF;

  IF p_item_id IS NULL THEN
    RAISE EXCEPTION 'ITEM_NO_EXISTE|Falta el identificador del material';
  END IF;

  -- La verificación es sobre la ATENCIÓN: un artículo sin atención no puede
  -- tener movimientos registrados en Big Magic (paridad con la toma del RQ).
  IF EXISTS (
    SELECT 1 FROM public.ral_items i
    WHERE i.id = p_item_id AND i.cantidad_atendida <= 0
  ) THEN
    RAISE EXCEPTION 'SIN_ATENCION|Este artículo no tiene atención registrada: atiéndelo antes de marcar Mov. Big Magic';
  END IF;

  -- Espejo del REVISADO_BLOQUEADO de la RQ: con el encabezado del RAL
  -- confirmado en Big Magic el apartado queda CONGELADO (ni marcar ni
  -- desmarcar); desmarcar el Big Magic del encabezado re-abre el apartado.
  IF EXISTS (
    SELECT 1
    FROM public.ral_items i
    JOIN public.rals r ON r.id = i.ral_id
    WHERE i.id = p_item_id AND r.big_magic_atendido = true
  ) THEN
    RAISE EXCEPTION 'RAL_BLOQUEADO|El RAL ya está confirmado en Big Magic: el check «Mov. Big Magic» queda bloqueado (no se puede marcar ni desmarcar).';
  END IF;

  -- SOLO informativo: jamás toca cantidad_atendida, vencimientos ni estado.
  UPDATE public.ral_items
  SET mov_big_magic = p_marcado,
      mov_big_magic_por = CASE WHEN p_marcado THEN COALESCE(NULLIF(p_por, ''), '') ELSE '' END,
      mov_big_magic_at = CASE WHEN p_marcado THEN now() ELSE NULL END
  WHERE id = p_item_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'ITEM_NO_EXISTE|El material ya no existe (puede haber sido eliminado con su RAL)';
  END IF;
END;
$function$;

-- ═══ ral_item_marcar_revision: check «Revisado» (revisión de turno) ═══
CREATE OR REPLACE FUNCTION public.ral_item_marcar_revision(p_item_id uuid, p_revisado boolean, p_revisado_por text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_roles text[] := ARRAY['admin', 'almacenero', 'supervisor_almacen', 'supervisor_operaciones'];
BEGIN
  -- ── Guard de rol (espejo rq_toma_marcar_revision) ──
  IF COALESCE(auth.role(), '') = 'service_role' THEN
    NULL;
  ELSIF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'NO_AUTORIZADO|Solo usuarios autenticados pueden marcar la revisión de turno';
  ELSIF NOT EXISTS (
    SELECT 1 FROM user_roles ur
    WHERE ur.user_id = auth.uid() AND ur.role::text = ANY (v_roles)
  ) THEN
    RAISE EXCEPTION 'NO_AUTORIZADO|Solo almacenero, supervisores o admin pueden marcar la revisión de turno';
  END IF;

  IF p_item_id IS NULL THEN
    RAISE EXCEPTION 'ITEM_NO_EXISTE|Falta el identificador del material';
  END IF;

  -- SOLO auditoría de procedimiento: pone/quita la revisión del turno.
  -- Sin guard Big Magic ni de atención (la revisión evalúa el procedimiento,
  -- no el ERP) — jamás toca cantidad_atendida, mov_big_magic*, revisado de
  -- otros módulos ni estado del RAL.
  UPDATE public.ral_items
  SET rev_turno_at = CASE WHEN p_revisado THEN now() ELSE NULL END,
      rev_turno_por = CASE WHEN p_revisado THEN COALESCE(NULLIF(p_revisado_por, ''), '') ELSE '' END,
      rev_turno_uid = CASE WHEN p_revisado THEN auth.uid() ELSE NULL END
  WHERE id = p_item_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'ITEM_NO_EXISTE|El material ya no existe (puede haber sido eliminado con su RAL)';
  END IF;
END;
$function$;

REVOKE ALL ON FUNCTION public.ral_item_marcar_mov_big_magic(uuid, boolean, text) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.ral_item_marcar_mov_big_magic(uuid, boolean, text) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.ral_item_marcar_revision(uuid, boolean, text) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.ral_item_marcar_revision(uuid, boolean, text) TO authenticated, service_role;
