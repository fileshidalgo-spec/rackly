-- RACKLY · 2026-12-16b · EL CIERRE TAMBIÉN FIJA EL TURNO (pedido del almacenero)
--
-- Continuación de 20261216_cierre_almacen.sql: el usuario pidió poder
-- ESCOGER FECHA Y TURNO antes de iniciar su jornada — que el turno NO sea
-- automático por la hora sino el que él cierre. Entonces:
--   · almacen_cierres gana la columna turno (la jornada cerrada).
--   · almacen_turno_vigente(): UNA fuente del turno operativo (último
--     cierre; bootstrap sin cierres → regla hora Lima 07:45–19:44 → T1).
--   · almacen_cerrar(fecha, por, TURNO): el dialog escoge ambos.
--   · turno_almacen_normalizado(): el turno explícito manda; sin él, el
--     TURNO VIGENTE del cierre (antes caía a la hora). Así TODO movimiento
--     (atender, wizard lote, reversas) queda con el turno de la jornada,
--     y el cliente deja de decidir nada.

-- ═══ 1 · El turno forma parte del cierre ═══
ALTER TABLE public.almacen_cierres
  ADD COLUMN IF NOT EXISTS turno text NOT NULL DEFAULT '';

-- ═══ 2 · Fuente única del turno operativo ═══
CREATE OR REPLACE FUNCTION public.almacen_turno_vigente()
 RETURNS text
 LANGUAGE plpgsql
 STABLE
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_turno text;
  v_min int;
BEGIN
  SELECT turno INTO v_turno
  FROM almacen_cierres
  ORDER BY created_at DESC, cerrado_at DESC
  LIMIT 1;
  IF v_turno IN ('T1', 'T2') THEN
    RETURN v_turno;
  END IF;
  -- Bootstrap: sin cierre vigente el turno se deduce del reloj Lima.
  SELECT (EXTRACT(hour FROM t) * 60 + EXTRACT(minute FROM t))::int
    INTO v_min
  FROM (SELECT (now() AT TIME ZONE 'America/Lima') AS t) s;
  RETURN CASE WHEN v_min >= 465 AND v_min <= 1184 THEN 'T1' ELSE 'T2' END;
END;
$function$;

-- ═══ 3 · Normalización: explícito manda; si no, el TURNO VIGENTE ═══
CREATE OR REPLACE FUNCTION public.turno_almacen_normalizado(p_turno text)
 RETURNS text
 LANGUAGE plpgsql
 STABLE
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  IF upper(trim(COALESCE(p_turno, ''))) IN ('T1', 'T2') THEN
    RETURN upper(trim(p_turno));
  END IF;
  -- 2026-12-16b: el turno de la JORNADA lo fija el cierre del almacenero —
  -- ya no se deduce de la hora. (Sin cierres, almacen_turno_vigente cae a
  -- la regla hora Lima para el bootstrap.)
  RETURN almacen_turno_vigente();
END;
$function$;

-- ═══ 4 · Cerrar el almacén con FECHA y TURNO (auditado) ═══
CREATE OR REPLACE FUNCTION public.almacen_cerrar(p_fecha date, p_por text, p_turno text)
 RETURNS date
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_roles text[] := ARRAY['admin', 'almacenero'];
  v_row almacen_cierres%ROWTYPE;
BEGIN
  IF COALESCE(auth.role(), '') = 'service_role' THEN
    NULL;
  ELSIF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'NO_AUTORIZADO|Solo usuarios autenticados pueden cerrar el almacén';
  ELSIF NOT EXISTS (
    SELECT 1 FROM user_roles ur
    WHERE ur.user_id = auth.uid() AND ur.role::text = ANY (v_roles)
  ) THEN
    RAISE EXCEPTION 'NO_AUTORIZADO|Solo el ALMACENERO (o admin) puede cerrar el almacén';
  END IF;

  IF p_fecha IS NULL THEN
    RAISE EXCEPTION 'FECHA_INVALIDA|Indica la fecha de almacén a cerrar';
  END IF;
  IF p_fecha > (now() AT TIME ZONE 'America/Lima')::date THEN
    RAISE EXCEPTION 'FECHA_FUTURA|No se puede cerrar el almacén con una fecha FUTURA (hoy Lima: %)', (now() AT TIME ZONE 'America/Lima')::date;
  END IF;

  INSERT INTO almacen_cierres (fecha_almacen, cerrado_por, cerrado_por_uid, turno)
  VALUES (p_fecha, COALESCE(NULLIF(p_por, ''), ''), auth.uid(), turno_almacen_normalizado(p_turno))
  RETURNING * INTO v_row;

  -- Devuelve la fecha quedada (útil para el toast del panel).
  RETURN v_row.fecha_almacen;
END;
$function$;

-- La firma de 2 argumentos (solo fecha) queda obsoleta: el cliente siempre
-- manda el turno de la jornada que escoge en el dialog.
DROP FUNCTION IF EXISTS public.almacen_cerrar(date, text);

REVOKE ALL ON FUNCTION public.almacen_cerrar(date, text, text) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.almacen_cerrar(date, text, text) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.almacen_turno_vigente() FROM public, anon;
GRANT EXECUTE ON FUNCTION public.almacen_turno_vigente() TO authenticated, service_role;
