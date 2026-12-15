-- RACKLY · rq_atender_item v11 definitivo (reconstrucción 2026-12-15)
-- AUDITORÍA 2026-12-15 (búsqueda profunda código por código): el cuerpo v11
-- real (CADA toma del ledger guarda SU decisión de vencimiento: la INSERT en
-- rq_atencion_tomas incluye fecha_vencimiento/sin_vencimiento) fue aplicado
-- directo a producción el 2026-12-08 (commit 83c1cc2) SIN archivo de
-- migración. Si la BD se reconstruyera desde migraciones, el feature se
-- perdería silenciosamente. Este archivo lo captura desde pg_get_functiondef
-- (definición real en producción, cero transcripción manual).
--
-- Extra: DROP de las sobrecargas muertas (3-args legacy y 4-args v10 con
-- tomas) — el DROP del 4-args faltaba en 20261201 y ambas quedaron vivas en
-- paralelo con la v11 (una sola función, sin ambigüedad). Grants alineados
-- con la familia (rq_revertir_item v12): sin EXECUTE para public/anon.

DROP FUNCTION IF EXISTS public.rq_atender_item(uuid, numeric, text);
DROP FUNCTION IF EXISTS public.rq_atender_item(uuid, numeric, text, jsonb);

CREATE OR REPLACE FUNCTION public.rq_atender_item(p_item_id uuid, p_cantidad numeric, p_usuario text, p_toma jsonb, p_fecha_vencimiento date, p_sin_vencimiento boolean)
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
       fecha_vencimiento, sin_vencimiento, usuario_id, usuario_nombre, usuario_correo)
    select
      v_item.rq_id, v_item.id, v_item.codigo,
      case when coalesce(nullif(lower(trim(t->>'origen')), ''), '') in ('racks','piso','transito','manual')
           then lower(trim(t->>'origen')) else 'manual' end,
      (t->>'cantidad')::numeric,
      coalesce(rq_ubicacion_texto(t->'rack', t->'piso', t->>'ubicacion'), ''),
      t->'rack', t->'piso',
      case when coalesce(p_sin_vencimiento, false) then null else p_fecha_vencimiento end,
      coalesce(p_sin_vencimiento, false),
      auth.uid(), coalesce(p_usuario, ''), ''
    from jsonb_array_elements(p_toma) t
    where coalesce((t->>'cantidad')::numeric, 0) > 0;
  else
    insert into rq_atencion_tomas
      (rq_id, item_id, codigo, origen, cantidad, ubicacion,
       fecha_vencimiento, sin_vencimiento, usuario_id, usuario_nombre, usuario_correo)
    values
      (v_item.rq_id, v_item.id, v_item.codigo, 'manual', p_cantidad, '',
       case when coalesce(p_sin_vencimiento, false) then null else p_fecha_vencimiento end,
       coalesce(p_sin_vencimiento, false),
       auth.uid(), coalesce(p_usuario, ''), '');
  end if;

  return to_json(v_item);
end $function$;
REVOKE ALL ON FUNCTION public.rq_atender_item(uuid, numeric, text, jsonb, date, boolean) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.rq_atender_item(uuid, numeric, text, jsonb, date, boolean) TO authenticated, service_role;
