-- RACKLY · 2026-12-16 · REVISIÓN DE TURNO (2º check del desglose + indicador RQ)
--
-- Pedido del almacén (módulo Atención): el check por línea que hoy dice
-- «Revisado» en realidad confirma que el movimiento quedó registrado en
-- Big Magic — se RENOMBRA en la UI a «Mov. Big Magic» (su semántica y su
-- columna `revisado*` no cambian; el tablero y el bloqueo REVISADO_BLOQUEADO
-- siguen tal cual).
--
-- NUEVO: un segundo check por línea, «Revisado», lo pone el SIGUIENTE TURNO
-- cuando revisa los movimientos. Es PURAMENTE AUDITORÍA DE PROCEDIMIENTO:
--  · NO interfiere con Big Magic (sin guard REVISADO_BLOQUEADO — el review
--    del turno procede aunque el ítem ya esté confirmado en el ERP).
--  · NO cambia cantidades, saldos, ubicación ni estado de la RQ.
--  · SOLO registra QUIÉN lo revisó y CUÁNDO (rev_turno_por/at/uid).
--  · El indicador al costado del botón Big Magic (lista y detalle) queda
--    VERDE cuando TODAS las líneas tienen su revisión de turno, AMARILLO
--    mientras alguna falte.
--
-- Convención de nombres: `rev_turno_*` para NO chocar con `revisado*`
-- (que desde la UI se muestra como «Mov. Big Magic»).

ALTER TABLE public.rq_atencion_tomas
  ADD COLUMN IF NOT EXISTS rev_turno_at timestamptz,
  ADD COLUMN IF NOT EXISTS rev_turno_por text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS rev_turno_uid uuid;

-- ═══ rq_toma_marcar_revision: check «Revisado» (turno siguiente) ═══
CREATE OR REPLACE FUNCTION public.rq_toma_marcar_revision(p_toma_id uuid, p_revisado boolean, p_revisado_por text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_roles text[] := ARRAY['admin', 'almacenero', 'supervisor_almacen', 'supervisor_operaciones'];
BEGIN
  -- ── Guard de rol (espejo rq_toma_marcar_revisada) ──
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

  IF p_toma_id IS NULL THEN
    RAISE EXCEPTION 'TOMA_NO_EXISTE|Falta el identificador de la atención';
  END IF;

  -- SOLO auditoría de procedimiento: pone/quita la revisión del turno.
  -- Jamás toca cantidad, origen, ubicación, saldo_resultante ni los campos
  -- revisado*/big_magic* — y NO se congela con Big Magic (independiente por
  -- diseño: el review del turno revisa el PROCEDIMIENTO, no el ERP).
  UPDATE public.rq_atencion_tomas
  SET rev_turno_at = CASE WHEN p_revisado THEN now() ELSE NULL END,
      rev_turno_por = CASE WHEN p_revisado THEN COALESCE(NULLIF(p_revisado_por, ''), '') ELSE '' END,
      rev_turno_uid = CASE WHEN p_revisado THEN auth.uid() ELSE NULL END
  WHERE id = p_toma_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'TOMA_NO_EXISTE|La atención ya no existe (puede haber sido revertida y recreada)';
  END IF;
END;
$function$;

REVOKE ALL ON FUNCTION public.rq_toma_marcar_revision(uuid, boolean, text) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.rq_toma_marcar_revision(uuid, boolean, text) TO authenticated, service_role;
