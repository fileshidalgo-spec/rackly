-- RACKLY · Paridad de Big Magic en reversas (2026-12-17)
-- Generado DESDE la BD con pg_get_functiondef (cero transcripción manual).
-- Regla canónica unificada: reversa TOTAL → BM completo fuera (booleano +
-- timestamp + usuario); reversa parcial → BM conservado.
-- rq_revertir_item limpiaba solo at/por (booleano huérfano → UI «✓» vs
-- tablero 0) y rq_revertir_origen no limpiaba nada.

-- ═══ rq_revertir_item: booleano sincronizado ═══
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
    big_magic_por = case when greatest(cantidad_atendida - p_cantidad, 0) = 0 then null else big_magic_por end,
    -- FIX 2026-12-17 (auditoría tablero, ítem 53308 de la RQ 0000201708): la
    -- reversa TOTAL también limpia el BOOLEANO — si solo se limpia el
    -- timestamp, la UI muestra «Big Magic ✓» mientras el gate del tablero
    -- (big_magic_at) queda cerrado y la fila del artículo sale 0.
    big_magic_atendido = case when greatest(cantidad_atendida - p_cantidad, 0) = 0 then false else big_magic_atendido end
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
$function$
;

-- ═══ rq_revertir_origen: BM en la reversa total del wizard ═══
CREATE OR REPLACE FUNCTION public.rq_revertir_origen(p_item_id uuid, p_batch_uuid text DEFAULT NULL::text, p_turno text DEFAULT ''::text, p_usuario_id uuid DEFAULT NULL::uuid, p_usuario_nombre text DEFAULT ''::text, p_usuario_correo text DEFAULT ''::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_item rq_atencion_items%ROWTYPE;
  v_rq rq_atenciones%ROWTYPE;
  v_codigo_item text;
  v_fila record;
  v_envio jsonb;
  v_toma_uuid text;
  v_toma_actual text;
  v_reversa_de text;
  v_ruta text;
  v_cant numeric;
  v_total_revertido numeric := 0;
  v_tomas_revertidas integer := 0;
  v_envios jsonb;
  v_nuevo_envio jsonb;
  v_uuid_reversa text;
  v_lote_reversa text;
  v_bloque_piso_id uuid;
  v_mov_id uuid;
  v_rid uuid;
  v_ids_recepcion uuid[];
  v_nuevo numeric;
  v_pendientes integer;
  v_total_items integer;
  v_estado_rq text;
  v_res jsonb;
  v_sqlstate text;
  v_sqlerrm text;
  v_pipe integer;
  v_code text;
  v_msg text;
  v_candidatas integer := 0;
BEGIN
  -- __guard_permiso__: cuadro de permisos (denegar funciona también por RPC)
  IF COALESCE(auth.role(), '') = 'service_role' THEN
    NULL;
  ELSIF COALESCE(current_setting('rackly.en_rpc_interna', true), '') = '1' THEN
    NULL; -- llamada anidada desde otra RPC ya autorizada (hereda su guard)
  ELSE
    IF COALESCE(auth.role(), '') <> 'authenticated'
       OR NOT public.tiene_permiso(auth.uid(), 'atencion.editar') THEN
      RAISE EXCEPTION 'NO_AUTORIZADO|No tienes permiso para revertir atenciones';
    END IF;
  END IF;
  PERFORM set_config('rackly.en_rpc_interna', '1', true);

  IF COALESCE(auth.role(), '') NOT IN ('service_role', 'authenticated') THEN
    RAISE EXCEPTION 'NO_AUTORIZADO|Solo usuarios autenticados pueden revertir atenciones con origen';
  END IF;

  SELECT * INTO v_item FROM rq_atencion_items WHERE id = p_item_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'ITEM_NO_EXISTE|El material de la RQ ya no existe';
  END IF;
  SELECT * INTO v_rq FROM rq_atenciones WHERE id = v_item.rq_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'RQ_NO_EXISTE|La RQ del material ya no existe';
  END IF;
  v_codigo_item := UPPER(TRIM(v_item.codigo));

  BEGIN
    -- Filas afectadas: las guías del código cuyo jsonb trae tomas de ESTE item
    -- (y del batch pedido, si viene) usando contención jsonb del arreglo.
    IF p_batch_uuid IS NOT NULL AND TRIM(p_batch_uuid) <> '' THEN
      SELECT array_agg(DISTINCT r.id ORDER BY r.id) INTO v_ids_recepcion
        FROM recepcion_registros r
        WHERE UPPER(TRIM(r.codigo)) = v_codigo_item
          AND r.transito->'envios' @> jsonb_build_array(
                jsonb_build_object('lote', TRIM(p_batch_uuid), 'item_id', p_item_id));
    ELSE
      SELECT array_agg(DISTINCT r.id ORDER BY r.id) INTO v_ids_recepcion
        FROM recepcion_registros r
        WHERE UPPER(TRIM(r.codigo)) = v_codigo_item
          AND r.transito->'envios' @> jsonb_build_array(jsonb_build_object('item_id', p_item_id));
    END IF;

    IF v_ids_recepcion IS NULL OR array_length(v_ids_recepcion, 1) IS NULL THEN
      RAISE EXCEPTION 'LOTE_NO_ENCONTRADO|No hay atenciones del puente registradas para este material';
    END IF;

    FOREACH v_rid IN ARRAY v_ids_recepcion LOOP
      PERFORM pg_advisory_xact_lock(hashtextextended(v_rid::text, 7771));
    END LOOP;

    FOREACH v_rid IN ARRAY v_ids_recepcion LOOP
      SELECT * INTO v_fila FROM recepcion_registros WHERE id = v_rid;
      SELECT transito->'envios' INTO v_envios FROM recepcion_registros WHERE id = v_rid;

      FOR v_envio IN SELECT value FROM jsonb_array_elements(COALESCE(v_envios, '[]'::jsonb)) LOOP
        -- Solo tomas de ESTE item (y del batch pedido si vino).
        IF COALESCE(v_envio->>'item_id', '') <> p_item_id::text THEN CONTINUE; END IF;
        IF p_batch_uuid IS NOT NULL AND TRIM(p_batch_uuid) <> ''
           AND COALESCE(v_envio->>'lote', '') <> TRIM(p_batch_uuid) THEN CONTINUE; END IF;
        -- Solo tomas ATENDIDAS (no las reversas ya existentes).
        v_ruta := COALESCE(v_envio->>'destino', '');
        IF v_ruta NOT IN ('atencion', 'atencion_posicion') THEN CONTINUE; END IF;
        IF COALESCE(v_envio->>'reversa_de', '') <> '' THEN CONTINUE; END IF;

        v_toma_uuid := COALESCE(v_envio->>'uuid', '');
        v_candidatas := v_candidatas + 1;
        -- Idempotencia POR TOMA: si esta toma ya tiene su reversa, saltarla
        -- (permite revertir lotes distintos por separado sin falsos duplicados).
        IF EXISTS (
          SELECT 1 FROM jsonb_array_elements(v_envios) AS r
          WHERE r->>'reversa_de' = v_toma_uuid
        ) THEN
          CONTINUE;
        END IF;
        v_toma_actual := v_toma_uuid;
        v_reversa_de := v_toma_uuid;
        v_uuid_reversa := gen_random_uuid()::text;
        v_lote_reversa := 'REV-' || COALESCE(COALESCE(v_envio->>'lote', v_toma_uuid), '');

        IF v_ruta = 'atencion' THEN
          -- Ruta TRÁNSITO: compensación negativa → el pendiente de la guía vuelve.
          v_cant := COALESCE((v_envio->>'cantidad')::numeric, 0);
          v_total_revertido := v_total_revertido + v_cant;
          v_nuevo_envio := jsonb_build_object(
            'uuid', v_uuid_reversa,
            'fecha', to_char(now() AT TIME ZONE 'America/Lima', 'YYYY-MM-DD HH24:MI'),
            'destino', 'reversa_atencion',
            'ubicacion', '',
            'cantidad', -v_cant,
            'usuario_id', p_usuario_id,
            'usuario_nombre', p_usuario_nombre,
            'turno', p_turno,
            'rack', NULL,
            'piso', NULL,
            'rq', v_rq.numero_rq,
            'item_id', p_item_id,
            'lote', v_lote_reversa,
            'reversa_de', v_reversa_de
          );
        ELSE
          -- Ruta POSICIÓN: INGRESO compensatorio en la MISMA ubicación con el
          -- lote de la fila de Recepción (cantidad exacta de la toma).
          v_cant := COALESCE((v_envio->>'cantidad_atencion')::numeric, 0);
          v_total_revertido := v_total_revertido + v_cant;
          IF v_envio->'rack' IS NOT NULL AND COALESCE(v_envio->'rack'->>'bloque', '') <> '' THEN
            v_res := public.registrar_movimiento_kardex(
              'ingreso',
              v_envio->'rack'->>'bloque', v_envio->'rack'->>'torre', v_envio->'rack'->>'piso', v_envio->'rack'->>'posicion',
              v_codigo_item, v_fila.descripcion, v_fila.unidad_medida, v_cant,
              v_fila.fecha_vencimiento, p_turno, p_usuario_id, p_usuario_nombre, p_usuario_correo,
              v_fila.proveedor, v_uuid_reversa, NULL, NULLIF(TRIM(COALESCE(v_fila.lote, '')), '')
            );
          ELSIF v_envio->'piso' IS NOT NULL AND COALESCE(v_envio->'piso'->>'nivel_id', '') <> '' THEN
            SELECT id INTO v_bloque_piso_id FROM piso_bloques WHERE codigo = v_codigo_item;
            IF NOT FOUND THEN
              RAISE EXCEPTION 'BLOQUE_PISO_NO_EXISTE|Toma %: no existe bloque Piso para el código %', v_toma_uuid, v_item.codigo;
            END IF;
            INSERT INTO piso_movimientos (tipo, turno, usuario_id, usuario_nombre, usuario_correo, uuid_sync, posicion_id)
            VALUES ('ingreso', p_turno, p_usuario_id, p_usuario_nombre, p_usuario_correo, v_uuid_reversa,
                    NULLIF(v_envio->'piso'->>'posicion_id', '')::uuid)
            RETURNING id INTO v_mov_id;
            INSERT INTO piso_movimiento_detalles (movimiento_id, nivel_id, bloque_id, cantidad, fecha_vencimiento, lote)
            VALUES (v_mov_id, (v_envio->'piso'->>'nivel_id')::uuid, v_bloque_piso_id, v_cant,
                    v_fila.fecha_vencimiento, NULLIF(TRIM(COALESCE(v_fila.lote, '')), ''));
          ELSE
            RAISE EXCEPTION 'UBICACION_REQUERIDA|Toma % sin ubicación para reingresar', v_toma_uuid;
          END IF;
          v_nuevo_envio := jsonb_build_object(
            'uuid', v_uuid_reversa,
            'fecha', to_char(now() AT TIME ZONE 'America/Lima', 'YYYY-MM-DD HH24:MI'),
            'destino', 'reversa_atencion',
            'ubicacion', COALESCE(v_envio->>'ubicacion', ''),
            'cantidad', 0,
            'cantidad_atencion', -v_cant,
            'usuario_id', p_usuario_id,
            'usuario_nombre', p_usuario_nombre,
            'turno', p_turno,
            'rack', v_envio->'rack',
            'piso', v_envio->'piso',
            'rq', v_rq.numero_rq,
            'item_id', p_item_id,
            'lote', v_lote_reversa,
            'reversa_de', v_reversa_de
          );
        END IF;

        UPDATE recepcion_registros
          SET transito = jsonb_build_object(
                'v', 1,
                'envios', (COALESCE(transito->'envios', '[]'::jsonb) || jsonb_build_array(v_nuevo_envio)))
          WHERE id = v_rid;

        -- v3 (Task 27): la reversa queda en el ledger (cantidad −).
        INSERT INTO rq_atencion_tomas
          (rq_id, item_id, codigo, origen, cantidad, ubicacion, rack, piso, lote, usuario_id, usuario_nombre, usuario_correo, turno)
        VALUES
          (v_item.rq_id, p_item_id, v_codigo_item, 'reversa', -v_cant,
           rq_ubicacion_texto(v_envio->'rack', v_envio->'piso', v_envio->>'ubicacion'),
           v_envio->'rack', v_envio->'piso', v_lote_reversa,
           p_usuario_id, p_usuario_nombre, p_usuario_correo, p_turno);

        v_tomas_revertidas := v_tomas_revertidas + 1;
      END LOOP;
    END LOOP;

    IF v_tomas_revertidas = 0 THEN
      IF v_candidatas > 0 THEN
        -- Todas las tomas candidatas ya estaban revertidas → éxito idempotente.
        RETURN jsonb_build_object('ok', true, 'duplicado', true, 'total_revertido', 0);
      END IF;
      RAISE EXCEPTION 'LOTE_NO_ENCONTRADO|No se encontró ninguna toma activa para revertir';
    END IF;

    -- Ítem: devolver lo atendido (piso 0) + estado del encabezado (3 vías).
    v_nuevo := GREATEST(v_item.cantidad_atendida - v_total_revertido, 0);
    UPDATE rq_atencion_items SET
      cantidad_atendida = v_nuevo,
      atendido_en = CASE WHEN v_nuevo >= v_item.cantidad THEN v_item.atendido_en ELSE NULL END,
      -- FIX 2026-12-17 (auditoría tablero): paridad con rq_revertir_item v12 —
      -- la reversa TOTAL (v_nuevo = 0) limpia el Big Magic COMPLETO (booleano +
      -- timestamp + usuario); parcial lo conserva. Antes esta vía (wizard
      -- QR-lote) no tocaba el BM y divergía de la vía manual.
      big_magic_atendido = CASE WHEN v_nuevo = 0 THEN false ELSE big_magic_atendido END,
      big_magic_at = CASE WHEN v_nuevo = 0 THEN NULL ELSE big_magic_at END,
      big_magic_por = CASE WHEN v_nuevo = 0 THEN NULL ELSE big_magic_por END
    WHERE id = p_item_id;

    SELECT COUNT(*) INTO v_pendientes
      FROM rq_atencion_items WHERE rq_id = v_item.rq_id AND cantidad_atendida < cantidad;
    SELECT COUNT(*) INTO v_total_items FROM rq_atencion_items WHERE rq_id = v_item.rq_id;
    v_estado_rq := CASE
      WHEN v_pendientes = 0 THEN 'Atendido'
      WHEN v_pendientes = v_total_items THEN 'Pendiente'
      ELSE 'En proceso' END;
    UPDATE rq_atenciones SET estado = v_estado_rq WHERE id = v_item.rq_id;

    RETURN jsonb_build_object(
      'ok', true,
      'duplicado', false,
      'total_revertido', v_total_revertido,
      'tomas_revertidas', v_tomas_revertidas,
      'nuevo_atendido', v_nuevo,
      'estado_rq', v_estado_rq
    );

  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_sqlstate = RETURNED_SQLSTATE, v_sqlerrm = MESSAGE_TEXT;
    v_pipe := position('|' in v_sqlerrm);
    IF v_pipe > 1 THEN
      v_code := substring(v_sqlerrm from 1 for v_pipe - 1);
      v_msg := substring(v_sqlerrm from v_pipe + 1);
    ELSE
      v_code := v_sqlstate;
      v_msg := v_sqlerrm;
    END IF;
    RETURN jsonb_build_object('ok', false, 'fallo', jsonb_build_object(
      'codigo', v_code, 'mensaje', v_msg, 'toma', v_toma_actual
    ));
  END;
END;
 $function$
;
