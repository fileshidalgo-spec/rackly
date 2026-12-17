-- RACKLY · Invariante anti-coma-flotante + reparación (2026-12-16)
-- ─────────────────────────────────────────────────────────────────
-- CAUSA RAÍZ (RQ 0000201708 / ítem 53308): la UI calcula el pendiente en
-- JavaScript: 746.002 − 721.1 = 24.901999999999934 (double). Ese float llega
-- sin redondear al RPC y la columna numeric (sin escala) lo guarda EXACTO:
-- cantidad_atendida = 746.00199999999993. La comparación canónica
-- `cantidad_atendida < cantidad` ve un faltante de 7e-14 → ítem 'pendiente'
-- eterno → encabezado 'En proceso' con barra de progreso 6/6 (la UI usa
-- pendienteDeItem, que mostraba 0 al redondear para display).
--
-- SOLUCIÓN EN 4 CAPAS (auditoría 2026-12-16):
--   1. INVARIANTE EN BD: trigger BEFORE INSERT/UPDATE que redondea las
--      cantidades a 6 decimales en las 4 tablas de atención. Escala 6 es
--      segura: los datos reales del sistema usan ≤4 decimales (verificado:
--      0 filas difieren de round(·,6) salvo los residuos binarios ≥1e-13)
--      y el residuo de double cae siempre muy por debajo de 5e-7.
--      El trigger atrapa TODOS los escritores (RPC, cliente, scripts) sin
--      tocar firmas de funciones ni ALTER TABLE → cero riesgo para vistas
--      y módulos (paso 5 del protocolo).
--   2. REPARACIÓN DE DATOS: normaliza los residuos ya almacenados (1 ítem,
--      1 toma), sella atendido_en de ítems físicamente completos sin sello
--      y recalcula el estado canónico de los encabezados RQ y RAL.
--   3. CLIENTE: pendienteDeItem/estadoDeItem normalizan y los puntos de
--      envío redondean (archivo aparte en src/ — el trigger es la red de
--      seguridad si algún camino futuro olvida hacerlo).
--   4. VERIFICACIÓN: re-auditoría post-migración (scripts/audita_flotante.py).

-- ═══ 1. INVARIANTE: normalización de cantidades ═══
CREATE OR REPLACE FUNCTION public.trg_norm_cantidades() RETURNS trigger
LANGUAGE plpgsql SET search_path TO 'public' AS $fn$
BEGIN
  IF TG_TABLE_NAME IN ('rq_atencion_items', 'ral_items') THEN
    NEW.cantidad         := round(NEW.cantidad, 6);
    NEW.cantidad_atendida := round(NEW.cantidad_atendida, 6);
  ELSE
    NEW.cantidad := round(NEW.cantidad, 6);
  END IF;
  RETURN NEW;
END $fn$;

DROP TRIGGER IF EXISTS trg_norm_cantidad ON public.rq_atencion_items;
CREATE TRIGGER trg_norm_cantidad BEFORE INSERT OR UPDATE
  ON public.rq_atencion_items FOR EACH ROW EXECUTE FUNCTION public.trg_norm_cantidades();

DROP TRIGGER IF EXISTS trg_norm_cantidad ON public.ral_items;
CREATE TRIGGER trg_norm_cantidad BEFORE INSERT OR UPDATE
  ON public.ral_items FOR EACH ROW EXECUTE FUNCTION public.trg_norm_cantidades();

DROP TRIGGER IF EXISTS trg_norm_cantidad ON public.rq_atencion_tomas;
CREATE TRIGGER trg_norm_cantidad BEFORE INSERT OR UPDATE
  ON public.rq_atencion_tomas FOR EACH ROW EXECUTE FUNCTION public.trg_norm_cantidades();

DROP TRIGGER IF EXISTS trg_norm_cantidad ON public.rep_ral_detalle;
CREATE TRIGGER trg_norm_cantidad BEFORE INSERT OR UPDATE
  ON public.rep_ral_detalle FOR EACH ROW EXECUTE FUNCTION public.trg_norm_cantidades();

-- ═══ 2. REPARACIÓN DE DATOS (idempotente) ═══
-- 2a · residuos binarios ya almacenados (solo filas que difieren de round·6)
UPDATE public.rq_atencion_items
   SET cantidad = round(cantidad, 6), cantidad_atendida = round(cantidad_atendida, 6)
 WHERE cantidad <> round(cantidad, 6) OR cantidad_atendida <> round(cantidad_atendida, 6);

UPDATE public.ral_items
   SET cantidad = round(cantidad, 6), cantidad_atendida = round(cantidad_atendida, 6)
 WHERE cantidad <> round(cantidad, 6) OR cantidad_atendida <> round(cantidad_atendida, 6);

UPDATE public.rq_atencion_tomas
   SET cantidad = round(cantidad, 6)
 WHERE cantidad <> round(cantidad, 6);

UPDATE public.rep_ral_detalle
   SET cantidad = round(cantidad, 6)
 WHERE cantidad <> round(cantidad, 6);

-- 2b · sella atendido_en de ítems físicamente completos que quedaron sin
--      sello por el residuo (el CASE del RPC evaluó la suma sin redondear).
--      Solo toca filas completas con cantidad atendida > 0 → no toca
--      pendientes reales ni sobreatenciones ya selladas.
UPDATE public.rq_atencion_items
   SET atendido_en = now()
 WHERE cantidad > 0 AND cantidad_atendida >= cantidad
   AND cantidad_atendida > 0 AND atendido_en IS NULL;

UPDATE public.ral_items
   SET atendido_en = now()
 WHERE cantidad > 0 AND cantidad_atendida >= cantidad
   AND cantidad_atendida > 0 AND atendido_en IS NULL;

-- 2c · estado canónico de encabezados (regla v9 Task 26, unificada) para las
--      RQ/RAL cuyo estado quedó viejo tras la reparación.
UPDATE public.rq_atenciones r
   SET estado = c.est
  FROM (
    SELECT rq_id,
           CASE WHEN count(*) FILTER (WHERE cantidad_atendida < cantidad) = 0 THEN 'Atendido'
                WHEN count(*) FILTER (WHERE cantidad_atendida > 0) > 0 THEN 'En proceso'
                ELSE 'Pendiente' END AS est
      FROM public.rq_atencion_items GROUP BY rq_id
  ) c
 WHERE c.rq_id = r.id AND r.estado <> c.est;

UPDATE public.rals r
   SET estado = c.est
  FROM (
    SELECT ral_id,
           CASE WHEN count(*) FILTER (WHERE cantidad_atendida < cantidad) = 0 THEN 'Atendido'
                WHEN count(*) FILTER (WHERE cantidad_atendida > 0) > 0 THEN 'En proceso'
                ELSE 'Pendiente' END AS est
      FROM public.ral_items GROUP BY ral_id
  ) c
 WHERE c.ral_id = r.id AND r.estado <> c.est;
