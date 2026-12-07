-- RACKLY · 2026-12-07 · BIG MAGIC DEFINITIVO (pedido del almacén)
-- «Una vez lo marques como atención al Big Magic, sí que te bloquee»:
-- la marca Big Magic (por artículo y masiva por RQ) queda DEFINITIVA —
-- la RPC RECHAZA p_atendido=false con un error claro. La única vía de
-- salida sigue siendo la REVERSA TOTAL del artículo, que limpia el check
-- automáticamente por UPDATE directo (rq_revertir_item v12, migración
-- 20261204) — el ledger y el check nunca divergen.
-- El check «Revisado» de las tomas NO cambia: sigue siendo toggle libre
-- (rq_toma_marcar_revisada ya acepta p_revisado=true/false).

-- ═══ 1) Por artículo: rq_item_marcar_big_magic ═══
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

  -- ── 2026-12-07: la marca es DEFINITIVA — no se desmarca (pedido del
  --    almacén). La reversa total del artículo la limpia automático (v12).
  IF COALESCE(p_atendido, false) = false THEN
    RAISE EXCEPTION 'BIG_MAGIC_BLOQUEADO|La marca Big Magic es definitiva: no se puede desmarcar. Solo una REVERSA TOTAL del artículo limpia el check automáticamente.';
  END IF;

  UPDATE public.rq_atencion_items
  SET big_magic_atendido = p_atendido,
      big_magic_at = now(),
      big_magic_por = NULLIF(p_por, '')
  WHERE id = p_item_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'RQ_ITEM_NO_EXISTE|El artículo ya no existe (la RQ pudo haber sido eliminada)';
  END IF;
END;
$function$;

-- ═══ 2) Masiva por RQ: rq_marcar_big_magic ═══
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

  -- ── 2026-12-07: DEFINITIVA — no se desmarca en lote (pedido del almacén).
  IF COALESCE(p_atendido, false) = false THEN
    RAISE EXCEPTION 'BIG_MAGIC_BLOQUEADO|La marca Big Magic es definitiva: no se puede desmarcar. Solo una REVERSA TOTAL del artículo limpia el check automáticamente.';
  END IF;

  -- Turno 4: marcación masiva = TODOS los artículos + encabezado, atómico.
  UPDATE public.rq_atencion_items
  SET big_magic_atendido = p_atendido,
      big_magic_at = now(),
      big_magic_por = NULLIF(p_por, '')
  WHERE rq_id = p_id;

  UPDATE public.rq_atenciones
  SET big_magic_atendido = p_atendido,
      big_magic_at = now(),
      big_magic_por = NULLIF(p_por, '')
  WHERE id = p_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'RQ_NO_EXISTE|La RQ ya no existe (puede haber sido eliminada)';
  END IF;
END;
$function$;
