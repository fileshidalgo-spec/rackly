-- RACKLY · rq_revertir_item v12 (2026-12-04)
-- PEDIDO GERENCIA 2026-12-04: el tablero por línea solo informa movimientos
-- confirmados en Big Magic (rq_atencion_items.big_magic_at, el «check» por
-- artículo atendido). Para que el check NO quede huérfano tras una reversa
-- TOTAL (el movimiento confirmado ya no existe), v12 limpia
-- big_magic_at/big_magic_por cuando la atención vuelve a 0 — igual que ya
-- hacía con fecha_vencimiento/sin_vencimiento. Una reversa PARCIAL conserva
-- el check (el usuario corrige en Big Magic sin perder la confirmación).
--
-- v11 (2026-12-02) ya: guard de rol, decremento atómico, compensación del
-- ledger con toma negativa origen='reversa'.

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
    (rq_id, item_id, codigo, origen, cantidad, ubicacion, usuario_id, usuario_nombre, usuario_correo)
  VALUES
    (v_item.rq_id, v_item.id, v_item.codigo, 'reversa', -p_cantidad, '',
     auth.uid(),
     COALESCE((SELECT p.nombre FROM public.profiles p WHERE p.id = auth.uid()),
              COALESCE(NULLIF(v_item.usuario_atencion, ''), 'reversa')),
     COALESCE((SELECT p.correo FROM public.profiles p WHERE p.id = auth.uid()), ''));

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

REVOKE ALL ON FUNCTION public.rq_revertir_item(uuid, numeric) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.rq_revertir_item(uuid, numeric) TO authenticated, service_role;
