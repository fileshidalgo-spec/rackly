-- RACKLY — 2026-12-02 · FECHA DE VENCIMIENTO en la atención a línea (RQ + RAL).
--
-- Pedido del almacén: al atender cada artículo se puede registrar la fecha de
-- vencimiento; si el producto no la tiene, un botón «Sin vencimiento» al
-- costado desactiva la función y se despacha normal.
--
-- 1) Columnas (fecha_vencimiento date NULL + sin_vencimiento boolean) en
--    rq_atencion_items y ral_items — la decisión vive POR ARTÍCULO.
-- 2) rq_atender_item (4→6 args) y ral_atender_item (3→5 args): guardan la
--    decisión en el mismo UPDATE atómico. Convención sin_defaults: la lib
--    SIEMPRE envía los parámetros (p_toma=null cuando no hay tomas).
--    Se ELIMINA la sobrecarga legacy rq_atender_item(uuid,numeric,text) de 3
--    args (quedaba en paralelo desde 20261022 y solo la usaba la ruta sin
--    tomas de la lib) y la de 4 args (uuid,numeric,text,jsonb) — el v10 con
--    tomas que quedó muerto tras el 6-args (fix auditoría 2026-12-15: su DROP
--    faltaba y el v10 seguía vivo en paralelo, confundiendo los diagnósticos)
--    — una sola función, sin ambigüedad de sobrecargas.
-- 3) rq_revertir_item / ral_revertir_item: al revertir, si lo atendido llega
--    a 0 se limpian los campos de vencimiento (no queda marca huérfana).
--    Las definiciones se regeneran desde pg_get_functiondef (cuerpo vivo).
--
-- La salida directa desde Racks/Piso/Movimientos (RqSalidaConfirmador →
-- atenderItemRq sin vencimiento) sigue funcionando: params null → sin
-- registro de vencimiento, sin romper esos módulos (alcance: Módulo Atención).

ALTER TABLE public.rq_atencion_items
  ADD COLUMN IF NOT EXISTS fecha_vencimiento date,
  ADD COLUMN IF NOT EXISTS sin_vencimiento boolean NOT NULL DEFAULT false;

ALTER TABLE public.ral_items
  ADD COLUMN IF NOT EXISTS fecha_vencimiento date,
  ADD COLUMN IF NOT EXISTS sin_vencimiento boolean NOT NULL DEFAULT false;

DROP FUNCTION IF EXISTS public.rq_atender_item(uuid, numeric, text);
DROP FUNCTION IF EXISTS public.rq_atender_item(uuid, numeric, text, jsonb);
DROP FUNCTION IF EXISTS public.ral_atender_item(uuid, numeric, text);

-- ═══ rq_atender_item (6 args: +fecha de vencimiento +sin vencimiento) ═══
CREATE OR REPLACE FUNCTION public.rq_atender_item(p_item_id uuid, p_cantidad numeric, p_usuario text, p_toma jsonb, p_fecha_vencimiento date, p_sin_vencimiento boolean)
 RETURNS json
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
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
      (rq_id, item_id, codigo, origen, cantidad, ubicacion, rack, piso, usuario_id, usuario_nombre, usuario_correo)
    select
      v_item.rq_id, v_item.id, v_item.codigo,
      case when coalesce(nullif(lower(trim(t->>'origen')), ''), '') in ('racks','piso','transito','manual')
           then lower(trim(t->>'origen')) else 'manual' end,
      (t->>'cantidad')::numeric,
      coalesce(rq_ubicacion_texto(t->'rack', t->'piso', t->>'ubicacion'), ''),
      t->'rack', t->'piso',
      auth.uid(), coalesce(p_usuario, ''), ''
    from jsonb_array_elements(p_toma) t
    where coalesce((t->>'cantidad')::numeric, 0) > 0;
  else
    insert into rq_atencion_tomas
      (rq_id, item_id, codigo, origen, cantidad, ubicacion, usuario_id, usuario_nombre, usuario_correo)
    values
      (v_item.rq_id, v_item.id, v_item.codigo, 'manual', p_cantidad, '', auth.uid(), coalesce(p_usuario, ''), '');
  end if;

  return to_json(v_item);
end $function$;

-- ═══ ral_atender_item (5 args: +fecha de vencimiento +sin vencimiento) ═══
CREATE OR REPLACE FUNCTION public.ral_atender_item(p_item_id uuid, p_cantidad numeric, p_usuario text, p_fecha_vencimiento date, p_sin_vencimiento boolean)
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

-- ═══ rq_revertir_item (limpia vencimiento al llegar a 0) ═══
CREATE OR REPLACE FUNCTION public.rq_revertir_item(p_item_id uuid, p_cantidad numeric)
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
    sin_vencimiento = case when greatest(cantidad_atendida - p_cantidad, 0) = 0 then false else sin_vencimiento end

  where id = p_item_id
  returning * into v_item;

  if not found then
    raise exception 'Artículo no encontrado';
  end if;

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
end $function$;

-- ═══ ral_revertir_item (limpia vencimiento al llegar a 0) ═══
CREATE OR REPLACE FUNCTION public.ral_revertir_item(p_item_id uuid, p_cantidad numeric)
 RETURNS json
 LANGUAGE plpgsql
AS $function$
declare
  v_item ral_items%ROWTYPE;
  v_pendientes integer;
  v_alguno boolean;
begin
  -- Guard de rol + decremento ATÓMICO (nunca por debajo de 0).
  IF COALESCE(auth.role(), '') NOT IN ('service_role', 'authenticated') THEN
    RAISE EXCEPTION 'NO_AUTORIZADO|Solo usuarios autenticados pueden revertir atenciones';
  END IF;

  if p_cantidad is null or p_cantidad <= 0 then
    raise exception 'La cantidad a revertir debe ser mayor que cero';
  end if;

  update ral_items set
    cantidad_atendida = greatest(cantidad_atendida - p_cantidad, 0),
    atendido_en = case when greatest(cantidad_atendida - p_cantidad, 0) >= cantidad then atendido_en else null end,
    fecha_vencimiento = case when greatest(cantidad_atendida - p_cantidad, 0) = 0 then null else fecha_vencimiento end,
    sin_vencimiento = case when greatest(cantidad_atendida - p_cantidad, 0) = 0 then false else sin_vencimiento end

  where id = p_item_id
  returning * into v_item;

  if not found then
    raise exception 'Artículo no encontrado';
  end if;

  -- Regla canónica de estado (v9 Task 26).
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
