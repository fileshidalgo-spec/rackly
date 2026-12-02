-- RACKLY — 2026-12-01 (turno 4) · Big Magic POR ARTÍCULO en las RQ.
--
-- 1) Columnas en rq_atencion_items (fuente de verdad por artículo):
--      big_magic_atendido boolean — el movimiento de ESTE artículo ya se
--                                  hizo en Big Magic (solo culminados)
--      big_magic_at  timestamptz  — cuándo se marcó
--      big_magic_por text         — quién lo marcó
--    El índice rq_items_rq_idx (rq_id, orden) ya cubre el agregado de
--    cobertura por página de listarRqs — sin contadores desnormalizados.
--
-- 2) RPC rq_item_marcar_big_magic(p_item_id, p_atendido, p_por): marca un
--    artículo. Guard de rol ESPEJO (admin/almacenero/supervisor_almacen/
--    supervisor_operaciones), search_path fijo, SIN defaults (convención
--    20261111_rpc_sin_defaults_pgrst203).
--
-- 3) rq_marcar_big_magic AMPLIADA: la marcación masiva del encabezado ahora
--    también marca TODOS los artículos de la RQ (misma transacción).
ALTER TABLE public.rq_atencion_items
  ADD COLUMN IF NOT EXISTS big_magic_atendido boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS big_magic_at timestamptz,
  ADD COLUMN IF NOT EXISTS big_magic_por text;

CREATE OR REPLACE FUNCTION public.rq_item_marcar_big_magic(
  p_item_id uuid,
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

  IF p_item_id IS NULL THEN
    RAISE EXCEPTION 'RQ_ITEM_NO_EXISTE|Falta el identificador del artículo';
  END IF;

  UPDATE public.rq_atencion_items
  SET big_magic_atendido = p_atendido,
      big_magic_at = CASE WHEN p_atendido THEN now() ELSE NULL END,
      big_magic_por = CASE WHEN p_atendido THEN NULLIF(p_por, '') ELSE NULL END
  WHERE id = p_item_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'RQ_ITEM_NO_EXISTE|El artículo ya no existe (la RQ pudo haber sido eliminada)';
  END IF;
END;
$$;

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

  -- Turno 4: marcación masiva = TODOS los artículos + encabezado, atómico.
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
$$;

REVOKE ALL ON FUNCTION public.rq_item_marcar_big_magic(uuid, boolean, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rq_item_marcar_big_magic(uuid, boolean, text) TO authenticated;
REVOKE ALL ON FUNCTION public.rq_marcar_big_magic(uuid, boolean, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rq_marcar_big_magic(uuid, boolean, text) TO authenticated;
