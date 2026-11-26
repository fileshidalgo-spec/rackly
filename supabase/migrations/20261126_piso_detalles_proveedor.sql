-- RACKLY — 2026-11-26 · 1.1: proveedor en ingresos/devoluciones de Pisos
-- El proveedor (ETIQUETA*: Resistplast/Fibraprint/Otros; film: lista de Racks)
-- viaja por DETALLE y queda identificable en la búsqueda de stock.

ALTER TABLE public.piso_movimiento_detalles ADD COLUMN IF NOT EXISTS proveedor text;

CREATE OR REPLACE FUNCTION public.piso_registrar_movimiento(_tipo text, _turno text, _detalles jsonb DEFAULT '[]'::jsonb, _uuid_sync text DEFAULT NULL::text, _codigo_inc text DEFAULT NULL::text, _usuario_id text DEFAULT NULL::text, _usuario_nombre text DEFAULT NULL::text, _usuario_correo text DEFAULT NULL::text, _posicion_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
declare
  v_mov_id   uuid;
  v_num_out  bigint;
  v_detalle  jsonb;
  v_nivel_id uuid;
  v_txt      text;
  v_fecha    date;
  v_cantidad numeric;
begin
  if coalesce(auth.role(), '') not in ('authenticated', 'service_role') then
    raise exception 'NO_AUTORIZADO|Solo usuarios autenticados pueden registrar movimientos';
  end if;

  if _tipo not in ('ingreso', 'devolucion', 'stock_inicial') then
    raise exception 'TIPO_INVALIDO|piso_registrar_movimiento solo acepta ingreso/devolucion/stock_inicial (las salidas van por piso_salida_posicion)';
  end if;

  -- v9 (auditoría 2026-10-30, K2): sin detalles NO se crea cabecera — antes
  -- quedaba un movimiento fantasma con numero_operacion consumido.
  if _detalles is null or jsonb_array_length(_detalles) = 0 then
    raise exception 'DETALLES_REQUERIDOS|El movimiento necesita al menos un detalle (artículo y cantidad)';
  end if;

  -- Idempotencia
  if _uuid_sync is not null and _uuid_sync <> '' then
    select id into v_mov_id from piso_movimientos where uuid_sync = _uuid_sync limit 1;
    if v_mov_id is not null then
      return jsonb_build_object('success', true, 'id', v_mov_id, 'idempotent', true);
    end if;
  end if;

  -- Locks por nivel (orden determinista)
  if _detalles is not null and jsonb_array_length(_detalles) > 0 then
    for v_nivel_id in
      select distinct (d->>'nivel_id')::uuid
      from jsonb_array_elements(_detalles) as d
      order by 1
    loop
      perform pg_advisory_xact_lock(hashtextextended(v_nivel_id::text, 0));
    end loop;
  end if;

  -- Cabecera (numero_operacion por SECUENCIA; codigo_inc y posicion_id opcionales)
  insert into piso_movimientos (tipo, fecha, turno, usuario_id, usuario_nombre, usuario_correo, uuid_sync, codigo_inc, posicion_id)
  values (_tipo, now(), _turno, nullif(btrim(_usuario_id), '')::uuid, _usuario_nombre, _usuario_correo, _uuid_sync, nullif(_codigo_inc, ''), _posicion_id)
  returning id, numero_operacion into v_mov_id, v_num_out;

  -- Detalles (lote + fecha tolerante)
  for v_detalle in select * from jsonb_array_elements(_detalles)
  loop
    -- v7 (auditoría 2026-10-21): rechazar detalles con cantidad <= 0.
    -- Antes se insertaban con COALESCE(..., 0): filas "fantasma" con 0.
    v_cantidad := coalesce((v_detalle->>'cantidad')::numeric, 0);
    if v_cantidad <= 0 then
      raise exception 'CANTIDAD_INVALIDA|Cada detalle debe tener cantidad mayor que cero';
    end if;

    v_txt   := v_detalle->>'fecha_vencimiento';
    v_fecha := null;
    if v_txt is not null and v_txt <> '' and v_txt <> 'null' then
      begin
        v_fecha := to_date(v_txt, 'YYYY-MM-DD');
      exception when others then
        begin
          v_fecha := v_txt::timestamptz::date;
        exception when others then
          v_fecha := null;
        end;
      end;
    end if;

    -- v8 (auditoría 2026-10-23): año absurdo corrompe el FEFO (2000–2100).
    if v_fecha is not null and
       (extract(year from v_fecha) < 2000 or extract(year from v_fecha) > 2100) then
      raise exception 'FECHA_INVALIDA|El año del vencimiento (%) es inválido: debe estar entre 2000 y 2100', v_fecha;
    end if;

    -- 1.1 (2026-11-26): proveedor por detalle (ETIQUETA*/film) — NULL si vacío.
    insert into piso_movimiento_detalles (movimiento_id, nivel_id, bloque_id, cantidad, fecha_vencimiento, lote, proveedor)
    values (
      v_mov_id,
      (v_detalle->>'nivel_id')::uuid,
      (v_detalle->>'bloque_id')::uuid,
      v_cantidad,
      v_fecha,
      nullif(btrim(coalesce(v_detalle->>'lote', '')), ''),
      nullif(btrim(coalesce(v_detalle->>'proveedor', '')), '')
    );
  end loop;

  return jsonb_build_object('success', true, 'id', v_mov_id, 'numero_operacion', v_num_out);
end;
$function$
