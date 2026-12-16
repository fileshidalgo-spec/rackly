-- RACKLY · 2026-12-16 · CIERRE DE ALMACÉN "BIG MAGIC" + DATACIÓN DOBLE
--
-- Pedido del almacén (flujo Big Magic): las SALIDAS se reportan por la
-- fecha/turno OPERATIVOS que cierra el almacenero, NO por el reloj ni por
-- la fecha del documento RQ:
--   · Turno 1 (07:45–19:45) cierra el almacén con fecha 15 → todo el día
--     15 se registra con esa fecha; el Turno 2 (19:45–07:45) SIGUE con la
--     fecha 15 hasta que el Turno 1 del día siguiente cierre la 16 (a
--     cualquier hora, tras regularizaciones).
--   · El reloj cronológico corre SIEMPRE en paralelo como "hora real" de
--     auditoría (creado_en/atendido_en — intactos).
--   · Los RQ pendientes de fechas anteriores siguen despachables: el
--     movimiento se data con la fecha CERRADA vigente, nunca la del RQ.
--
-- Piezas:
--   1. almacen_cierres  : historial auditado de cierres (fecha operativa).
--   2. almacen_fecha_vigente() : UNA sola fuente de verdad de la fecha
--      operativa (último cierre; sin cierres → hoy Lima).
--   3. turno_almacen_normalizado() : turno del operador (T1/T2); fallback
--      por hora Lima con la regla del almacén 07:45–19:44 → T1.
--   4. Columnas fecha_almacen + turno_almacen en rq_atencion_tomas y
--      ral_items + índices para el reporte por líneas.
--   5. Backfill histórico: fecha_almacen = fecha Lima del movimiento;
--      turno_almacen = el turno registrado (trigger histórico 07:20) o la
--      hora — nunca se inventa una fecha distinta a la real.
--   6. Trigger universal de datación en rq_atencion_tomas: estampa TODA
--      toma nueva (atender manual, wizard lote, reversa simple y reversa
--      por origen) SIN tocar los cuerpos de esas RPCs.
--   7. RPCs rq_atender_item (v12) / rq_revertir_item (v13) /
--      ral_atender_item: aceptan p_turno (turno EN CURSO elegido por el
--      operador en el panel) y estampan la datación operativa.
-- Respaldo previo: scripts/backups/*_20261216.json (4225 tomas + 443 ral).

-- ═══ 1 · Tabla de cierres (historial auditado) ═══
CREATE TABLE IF NOT EXISTS public.almacen_cierres (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  fecha_almacen date NOT NULL,
  cerrado_por text NOT NULL DEFAULT '',
  cerrado_por_uid uuid,
  cerrado_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.almacen_cierres ENABLE ROW LEVEL SECURITY;

DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE tablename = 'almacen_cierres' AND policyname = 'almacen_cierres_select_auth'
  ) THEN
    CREATE POLICY almacen_cierres_select_auth ON public.almacen_cierres
      FOR SELECT TO authenticated USING (true);
  END IF;
END $$;

GRANT SELECT ON public.almacen_cierres TO authenticated;

-- ═══ 2 · Fuente única de la fecha operativa vigente ═══
CREATE OR REPLACE FUNCTION public.almacen_fecha_vigente()
 RETURNS date
 LANGUAGE plpgsql
 STABLE
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_fecha date;
BEGIN
  SELECT fecha_almacen INTO v_fecha
  FROM almacen_cierres
  ORDER BY created_at DESC, cerrado_at DESC
  LIMIT 1;
  IF v_fecha IS NULL THEN
    -- Bootstrap: antes del primer cierre la fecha operativa es HOY Lima.
    v_fecha := (now() AT TIME ZONE 'America/Lima')::date;
  END IF;
  RETURN v_fecha;
END;
$function$;

-- ═══ 3 · Turno operativo (elegido por el operador; fallback por hora) ═══
CREATE OR REPLACE FUNCTION public.turno_almacen_normalizado(p_turno text)
 RETURNS text
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
AS $function$
DECLARE
  v_min int;
BEGIN
  IF upper(trim(COALESCE(p_turno, ''))) IN ('T1', 'T2') THEN
    RETURN upper(trim(p_turno));
  END IF;
  -- Regla del almacén (pedido 2026-12-16): T1 07:45–19:44 · T2 19:45–07:44.
  SELECT (EXTRACT(hour FROM t) * 60 + EXTRACT(minute FROM t))::int
    INTO v_min
  FROM (SELECT (now() AT TIME ZONE 'America/Lima') AS t) s;
  RETURN CASE WHEN v_min >= 465 AND v_min <= 1184 THEN 'T1' ELSE 'T2' END;
END;
$function$;

-- ═══ RPC · cerrar el almacén (solo almacenero/admin, auditado) ═══
CREATE OR REPLACE FUNCTION public.almacen_cerrar(p_fecha date, p_por text)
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

  INSERT INTO almacen_cierres (fecha_almacen, cerrado_por, cerrado_por_uid)
  VALUES (p_fecha, COALESCE(NULLIF(p_por, ''), ''), auth.uid())
  RETURNING * INTO v_row;

  -- Devuelve la fecha quedada (útil para el toast del panel).
  RETURN v_row.fecha_almacen;
END;
$function$;

REVOKE ALL ON FUNCTION public.almacen_cerrar(date, text) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.almacen_cerrar(date, text) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.almacen_fecha_vigente() FROM public, anon;
GRANT EXECUTE ON FUNCTION public.almacen_fecha_vigente() TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.turno_almacen_normalizado(text) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.turno_almacen_normalizado(text) TO authenticated, service_role;

-- ═══ 4 · Datación operativa en los movimientos ═══
ALTER TABLE public.rq_atencion_tomas
  ADD COLUMN IF NOT EXISTS fecha_almacen date,
  ADD COLUMN IF NOT EXISTS turno_almacen text NOT NULL DEFAULT '';

ALTER TABLE public.ral_items
  ADD COLUMN IF NOT EXISTS fecha_almacen date,
  ADD COLUMN IF NOT EXISTS turno_almacen text NOT NULL DEFAULT '';

CREATE INDEX IF NOT EXISTS idx_tomas_fecha_almacen
  ON rq_atencion_tomas (fecha_almacen, turno_almacen);
CREATE INDEX IF NOT EXISTS idx_ral_items_fecha_almacen
  ON ral_items (fecha_almacen, turno_almacen);

-- ═══ 5 · Backfill histórico (respaldo previo en scripts/backups/) ═══
-- Regla del trigger histórico (07:20–19:20 → T1) para no re-inventar la
-- datación: turno_almacen hereda el turno ya registrado o la hora.
UPDATE rq_atencion_tomas SET
  fecha_almacen = (creado_en AT TIME ZONE 'America/Lima')::date,
  turno_almacen = COALESCE(NULLIF(turno, ''),
    CASE WHEN (EXTRACT(hour FROM (creado_en AT TIME ZONE 'America/Lima')) * 60
               + EXTRACT(minute FROM (creado_en AT TIME ZONE 'America/Lima')))
              BETWEEN 440 AND 1160 THEN 'T1' ELSE 'T2' END)
WHERE fecha_almacen IS NULL;

UPDATE ral_items SET
  fecha_almacen = (atendido_en AT TIME ZONE 'America/Lima')::date,
  turno_almacen = CASE
    WHEN (EXTRACT(hour FROM (atendido_en AT TIME ZONE 'America/Lima')) * 60
          + EXTRACT(minute FROM (atendido_en AT TIME ZONE 'America/Lima')))
          BETWEEN 440 AND 1160 THEN 'T1' ELSE 'T2' END
WHERE fecha_almacen IS NULL AND atendido_en IS NOT NULL;

-- ═══ 6 · Trigger universal de datación (tomas) ═══
-- Cubre rq_atender_lote y rq_revertir_origen (que ya llevan p_turno en la
-- columna turno) y cualquier writer futuro: fecha operativa + turno.
CREATE OR REPLACE FUNCTION public.rq_toma_datacion_almacen()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
BEGIN
  IF NEW.fecha_almacen IS NULL THEN
    NEW.fecha_almacen := almacen_fecha_vigente();
  END IF;
  IF COALESCE(NEW.turno_almacen, '') = '' THEN
    NEW.turno_almacen := turno_almacen_normalizado(NEW.turno);
  END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_rq_tomas_datacion ON rq_atencion_tomas;
CREATE TRIGGER trg_rq_tomas_datacion
  BEFORE INSERT ON rq_atencion_tomas
  FOR EACH ROW EXECUTE FUNCTION rq_toma_datacion_almacen();

-- ═══ 7 · RPCs de atención con turno en curso (p_turno) ═══

CREATE OR REPLACE FUNCTION public.rq_atender_item(p_item_id uuid, p_cantidad numeric, p_usuario text, p_toma jsonb, p_fecha_vencimiento date, p_sin_vencimiento boolean, p_turno text)
 RETURNS json
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
-- v11 (2026-12-08): CADA toma del ledger queda con SU decisión de vencimiento
-- (la de ESTA llamada): atender el mismo artículo en 2 tramos con fechas
-- distintas ya NO sobrescribe la primera — el ítem conserva la última
-- (badge resumen) y cada línea del desglose muestra la suya.
declare
  v_item rq_atencion_items%ROWTYPE;
  v_pendientes integer;
  v_alguno boolean;
  v_suma_tomas numeric;
begin
  -- v8 (auditoría 2026-10-23): guard de rol, consistente con rq_atender_lote.
  IF COALESCE(auth.role(), '') NOT IN ('service_role', 'authenticated') THEN
    RAISE EXCEPTION 'NO_AUTORIZADO|Solo usuarios autenticados pueden atender materiales';
  END IF;

  if p_cantidad is null or p_cantidad <= 0 then
    raise exception 'La cantidad a atender debe ser mayor que cero';
  end if;

  -- v10 (Task 27): si vienen posiciones, su suma debe ser la cantidad atendida.
  if p_toma is not null then
    if jsonb_typeof(p_toma) <> 'array' then
      raise exception 'TOMA_INVALIDA|El detalle de posiciones debe ser un arreglo';
    end if;
    select coalesce(sum((t->>'cantidad')::numeric), 0) into v_suma_tomas
      from jsonb_array_elements(p_toma) t
      where coalesce((t->>'cantidad')::numeric, 0) > 0;
    if abs(coalesce(v_suma_tomas, 0) - p_cantidad) > 0.0001 then
      raise exception 'TOMA_INVALIDA|La suma de las posiciones (%) no coincide con lo atendido (%)',
        v_suma_tomas, p_cantidad;
    end if;
  end if;

  -- v8: incremento ATÓMICO en un solo UPDATE.
  update rq_atencion_items set
    cantidad_atendida = cantidad_atendida + p_cantidad,
    usuario_atencion = coalesce(nullif(p_usuario, ''), usuario_atencion),
    fecha_vencimiento = case when coalesce(p_sin_vencimiento, false) then null else p_fecha_vencimiento end,
    sin_vencimiento = coalesce(p_sin_vencimiento, false),

    atendido_en = case when cantidad_atendida + p_cantidad >= cantidad then now() else null end
  where id = p_item_id
  returning * into v_item;

  if not found then
    raise exception 'Artículo no encontrado (puede haber sido eliminado)';
  end if;

  -- v9 (Task 26): regla canónica de estado (unificada con revertir/editar).
  select count(*) into v_pendientes
    from rq_atencion_items
    where rq_id = v_item.rq_id and cantidad_atendida < cantidad;
  select coalesce(exists(
    select 1 from rq_atencion_items where rq_id = v_item.rq_id and cantidad_atendida > 0
  ), false) into v_alguno;

  update rq_atenciones set
    estado = case
      when v_pendientes = 0 then 'Atendido'
      when v_alguno then 'En proceso'
      else 'Pendiente' end
  where id = v_item.rq_id;

  -- v10 (Task 27): LEDGER de tomas para «Revisar». Con posiciones: una fila
  -- por posición; sin ellas: toma 'manual' (quién atendió y cuánto).
  if p_toma is not null and jsonb_array_length(p_toma) > 0 then
    insert into rq_atencion_tomas
      (rq_id, item_id, codigo, origen, cantidad, ubicacion, rack, piso,
       fecha_vencimiento, sin_vencimiento, usuario_id, usuario_nombre, usuario_correo,
       turno_almacen)
    select
      v_item.rq_id, v_item.id, v_item.codigo,
      case when coalesce(nullif(lower(trim(t->>'origen')), ''), '') in ('racks','piso','transito','manual')
           then lower(trim(t->>'origen')) else 'manual' end,
      (t->>'cantidad')::numeric,
      coalesce(rq_ubicacion_texto(t->'rack', t->'piso', t->>'ubicacion'), ''),
      t->'rack', t->'piso',
      case when coalesce(p_sin_vencimiento, false) then null else p_fecha_vencimiento end,
      coalesce(p_sin_vencimiento, false),
      auth.uid(), coalesce(p_usuario, ''), '',
      turno_almacen_normalizado(p_turno)
    from jsonb_array_elements(p_toma) t
    where coalesce((t->>'cantidad')::numeric, 0) > 0;
  else
    insert into rq_atencion_tomas
      (rq_id, item_id, codigo, origen, cantidad, ubicacion,
       fecha_vencimiento, sin_vencimiento, usuario_id, usuario_nombre, usuario_correo,
       turno_almacen)
    values
      (v_item.rq_id, v_item.id, v_item.codigo, 'manual', p_cantidad, '',
       case when coalesce(p_sin_vencimiento, false) then null else p_fecha_vencimiento end,
       coalesce(p_sin_vencimiento, false),
       auth.uid(), coalesce(p_usuario, ''), '',
       turno_almacen_normalizado(p_turno));
  end if;

  return to_json(v_item);
end $function$;

CREATE OR REPLACE FUNCTION public.rq_revertir_item(p_item_id uuid, p_cantidad numeric, p_turno text)
 RETURNS json
 LANGUAGE plpgsql
AS $function$
declare
  v_item rq_atencion_items%ROWTYPE;
  v_pendientes integer;
  v_alguno boolean;
begin
  -- v8 (auditoría 2026-10-23): guard de rol + decremento ATÓMICO.
  IF COALESCE(auth.role(), '') NOT IN ('service_role', 'authenticated') THEN
    RAISE EXCEPTION 'NO_AUTORIZADO|Solo usuarios autenticados pueden revertir atenciones';
  END IF;

  if p_cantidad is null or p_cantidad <= 0 then
    raise exception 'La cantidad a revertir debe ser mayor que cero';
  end if;

  update rq_atencion_items set
    cantidad_atendida = greatest(cantidad_atendida - p_cantidad, 0),
    atendido_en = case when greatest(cantidad_atendida - p_cantidad, 0) >= cantidad then atendido_en else null end,
    fecha_vencimiento = case when greatest(cantidad_atendida - p_cantidad, 0) = 0 then null else fecha_vencimiento end,
    sin_vencimiento = case when greatest(cantidad_atendida - p_cantidad, 0) = 0 then false else sin_vencimiento end,
    -- v12 (2026-12-04): reversa TOTAL limpia el check de Big Magic (el
    -- movimiento confirmado desaparece; el tablero para gerencia no debe
    -- verlo). Parcial lo conserva.
    big_magic_at = case when greatest(cantidad_atendida - p_cantidad, 0) = 0 then null else big_magic_at end,
    big_magic_por = case when greatest(cantidad_atendida - p_cantidad, 0) = 0 then null else big_magic_por end
  where id = p_item_id
  returning * into v_item;

  if not found then
    raise exception 'Artículo no encontrado';
  end if;

  -- v11 (auditoría 2026-12-02): COMPENSACIÓN del ledger. La reversa deja
  -- una toma negativa (origen='reversa') para que SUM(rq_atencion_tomas)
  -- siga igualando a cantidad_atendida tras ciclos atender→revertir. El
  -- «Revisar», la hoja Salidas del Excel y el tablero ya las interpretan.
  INSERT INTO rq_atencion_tomas
    (rq_id, item_id, codigo, origen, cantidad, ubicacion, usuario_id, usuario_nombre, usuario_correo, turno_almacen)
  VALUES
    (v_item.rq_id, v_item.id, v_item.codigo, 'reversa', -p_cantidad, '',
     auth.uid(),
     COALESCE((SELECT p.nombre FROM public.profiles p WHERE p.id = auth.uid()),
              COALESCE(NULLIF(v_item.usuario_atencion, ''), 'reversa')),
     COALESCE((SELECT p.correo FROM public.profiles p WHERE p.id = auth.uid()), ''),
    turno_almacen_normalizado(p_turno));

  -- v9 (Task 26): regla canónica de estado (unificada con atender/editar).
  select count(*) into v_pendientes
    from rq_atencion_items
    where rq_id = v_item.rq_id and cantidad_atendida < cantidad;
  select coalesce(exists(
    select 1 from rq_atencion_items where rq_id = v_item.rq_id and cantidad_atendida > 0
  ), false) into v_alguno;

  update rq_atenciones set
    estado = case
      when v_pendientes = 0 then 'Atendido'
      when v_alguno then 'En proceso'
      else 'Pendiente' end
  where id = v_item.rq_id;

  return to_json(v_item);
end
$function$;

CREATE OR REPLACE FUNCTION public.ral_atender_item(p_item_id uuid, p_cantidad numeric, p_usuario text, p_fecha_vencimiento date, p_sin_vencimiento boolean, p_turno text)
 RETURNS json
 LANGUAGE plpgsql
AS $function$
declare
  v_item ral_items%ROWTYPE;
  v_pendientes integer;
  v_alguno boolean;
begin
  -- Guard de rol, consistente con rq_atender_item v8.
  IF COALESCE(auth.role(), '') NOT IN ('service_role', 'authenticated') THEN
    RAISE EXCEPTION 'NO_AUTORIZADO|Solo usuarios autenticados pueden atender materiales';
  END IF;

  if p_cantidad is null or p_cantidad <= 0 then
    raise exception 'La cantidad a atender debe ser mayor que cero';
  end if;

  -- Incremento ATÓMICO en un solo UPDATE (sobreatención permitida: puede ser
  -- más, nunca menos — igual que la RQ v2).
  update ral_items set
    cantidad_atendida = cantidad_atendida + p_cantidad,
    usuario_atencion = coalesce(nullif(p_usuario, ''), usuario_atencion),
    fecha_vencimiento = case when coalesce(p_sin_vencimiento, false) then null else p_fecha_vencimiento end,
    sin_vencimiento = coalesce(p_sin_vencimiento, false),

    -- 2026-12-16 (cierre de almacén): datación OPERATIVA del movimiento —
    -- la fecha/turno del CIERRE vigente; el reloj (atendido_en) queda como
    -- hora real de auditoría. La reversa no re-estampa (neto del ítem).

    fecha_almacen = almacen_fecha_vigente(),
    turno_almacen = turno_almacen_normalizado(p_turno),
    atendido_en = case when cantidad_atendida + p_cantidad >= cantidad then now() else null end
  where id = p_item_id
  returning * into v_item;

  if not found then
    raise exception 'Artículo no encontrado (puede haber sido eliminado)';
  end if;

  -- Regla canónica de estado (v9 Task 26, unificada con revertir).
  select count(*) into v_pendientes
    from ral_items
    where ral_id = v_item.ral_id and cantidad_atendida < cantidad;
  select coalesce(exists(
    select 1 from ral_items where ral_id = v_item.ral_id and cantidad_atendida > 0
  ), false) into v_alguno;

  update rals set
    estado = case
      when v_pendientes = 0 then 'Atendido'
      when v_alguno then 'En proceso'
      else 'Pendiente' end
  where id = v_item.ral_id;

  return to_json(v_item);
end $function$;

-- ═══ 8 · Limpieza de overloads (convención sin_defaults pgrst203) ═══
-- Las firmas SIN p_turno quedan obsoletas: el cliente siempre manda el
-- turno en curso; el trigger de datación cubre cualquier writer restante.
DROP FUNCTION IF EXISTS public.rq_atender_item(uuid, numeric, text, jsonb, date, boolean);
DROP FUNCTION IF EXISTS public.rq_revertir_item(uuid, numeric);
DROP FUNCTION IF EXISTS public.ral_atender_item(uuid, numeric, text, date, boolean);
