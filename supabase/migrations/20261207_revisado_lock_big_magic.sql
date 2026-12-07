-- RACKLY · 2026-12-07 (2ª pasada del día) · CORRECCIÓN DEL BLOQUEO + HOJA «POR RQ»
-- El almacén aclaró el pedido: «el bloqueo era para el CHECK — una vez que
-- marques el botón Big Magic se bloquea ESE APARTADO (el check Revisado),
-- no el botón Big Magic». Entonces:
--
--   1) Big Magic vuelve a ser TOGGLEABLE (se revierte el guard
--      BIG_MAGIC_BLOQUEADO de la migración 20261207_big_magic_definitivo):
--      los dos RPC se restauran al cuerpo original de 20261201 (con CASE
--      WHEN p_atendido). El botón del ERP se puede corregir sin reversa.
--   2) El CHECK «Revisado» de las tomas se CONGELA cuando el ítem ya está
--      confirmado en Big Magic (big_magic_atendido = true): la RPC
--      rq_toma_marcar_revisada RECHAZA marcar o desmarcar con
--      REVISADO_BLOQUEADO. La reversa total sigue limpiando el check
--      Big Magic (v12) y con ello re-abre el apartado Revisado.
--   La hoja 2 «Por RQ» del Excel del tablero es puro frontend (atencion-excel).

-- ═══ 1) Por artículo: rq_item_marcar_big_magic — restaurada TOGGLEABLE ═══
CREATE OR REPLACE FUNCTION public.rq_item_marcar_big_magic(p_item_id uuid, p_atendido boolean, p_por text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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

  IF p_item_id IS NULL THEN
    RAISE EXCEPTION 'RQ_ITEM_NO_EXISTE|Falta el identificador del artículo';
  END IF;

  -- 2026-12-07: el botón Big Magic sigue SIENDO TOGGLEABLE (el bloqueo
  -- pedido es para el check «Revisado», NO para este botón).
  UPDATE public.rq_atencion_items
  SET big_magic_atendido = p_atendido,
      big_magic_at = CASE WHEN p_atendido THEN now() ELSE NULL END,
      big_magic_por = CASE WHEN p_atendido THEN NULLIF(p_por, '') ELSE NULL END
  WHERE id = p_item_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'RQ_ITEM_NO_EXISTE|El artículo ya no existe (la RQ pudo haber sido eliminada)';
  END IF;
END;
$function$;

-- ═══ 2) Masiva por RQ: rq_marcar_big_magic — restaurada TOGGLEABLE ═══
CREATE OR REPLACE FUNCTION public.rq_marcar_big_magic(p_id uuid, p_atendido boolean, p_por text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_roles text[] := ARRAY['admin', 'almacenero', 'supervisor_almacen', 'supervisor_operaciones'];
BEGIN
  -- ── Guard de rol (espejo rq_editar_rq) ──
  IF COALESCE(auth.role(), '') = 'service_role' THEN
    NULL;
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

  -- 2026-12-07: TOGGLEABLE otra vez (idem ítem). Marcación masiva = TODOS
  -- los artículos + encabezado, atómico.
  UPDATE public.rq_atencion_items
  SET big_magic_atendido = p_atendido,
      big_magic_at = CASE WHEN p_atendido THEN now() ELSE NULL END,
      big_magic_por = CASE WHEN p_atendido THEN NULLIF(p_por, '') ELSE NULL END
  WHERE rq_id = p_id;

  UPDATE public.rq_atenciones
  SET big_magic_atendido = p_atendido,
      big_magic_at = CASE WHEN p_atendido THEN now() ELSE NULL END,
      big_magic_por = CASE WHEN p_atendido THEN NULLIF(p_por, '') ELSE NULL END
  WHERE id = p_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'RQ_NO_EXISTE|La RQ ya no existe (puede haber sido eliminada)';
  END IF;
END;
$function$;

-- ═══ 3) rq_toma_marcar_revisada — EL BLOQUEO PEDIDO ═══
--    Con el ítem confirmado en Big Magic, el apartado «Revisado» queda
--    congelado: la RPC rechaza marcar Y desmarcar (REVISADO_BLOQUEADO).
--    Lo marcado antes de Big Magic se conserva tal cual (audit trail).
CREATE OR REPLACE FUNCTION public.rq_toma_marcar_revisada(p_toma_id uuid, p_revisado boolean, p_revisado_por text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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

  -- 2026-12-07 (aclaración del almacén): el check «Revisado» se PONE y se
  -- QUITA libremente… HASTA que el artículo se confirma en Big Magic. Con
  -- Big Magic marcado el apartado queda BLOQUEADO (ni marcar ni desmarcar)
  -- — lo revisado antes se conserva como quedó. Una reversa TOTAL del
  -- ítem limpia Big Magic (v12) y el apartado vuelve a ser editable.
  IF EXISTS (
    SELECT 1
    FROM public.rq_atencion_tomas t
    JOIN public.rq_atencion_items i ON i.id = t.item_id
    WHERE t.id = p_toma_id AND i.big_magic_atendido = true
  ) THEN
    RAISE EXCEPTION 'REVISADO_BLOQUEADO|El artículo ya está confirmado en Big Magic: el check «Revisado» queda bloqueado (no se puede marcar ni desmarcar).';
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
$function$;
