-- RACKLY · 2026-12-21 · RECEPCIÓN (Almacén INSUMOS): listar POR GUÍAS
--
-- Pedido 1.1 (revisión del usuario): «cargar 50» debe traer 50 GUÍAS
-- completas (todas sus filas de artículos dentro), no 50 filas-artículo
-- sueltas — una guía de 44 artículos consumía casi toda la página.
--
-- PROCEDIMIENTO (paso 4 de la metodología): una función SQL SECURITY
-- INVOKER (hereda RLS del usuario que llama — no se salta ninguna política)
-- que pagina por la CLAVE DE GUÍA (misma semántica que claveGuiaDe en el
-- cliente: guia_id, o identidad de documento para filas residuales sin
-- guia_id) y devuelve cada guía con sus filas como json_agg — un solo
-- round-trip, sin paginación client-side.
--   · El FILTRO POR FECHA (pedido 1.1) vive aquí también: p_desde/p_hasta
--     NULL = sin límite; el default «desde un día antes de hoy» lo manda
--     el cliente (ayerLimaISO).
--   · La búsqueda por texto mantiene la MISMA semántica que listarRecepciones:
--     una guía entra si CUALQUIERA de sus filas coincide en empresa_origen,
--     proveedor, código, número de documento o descripción (bool_or).
--   · El estado filtra FILAS y el cliente re-ensambla con agruparGuias
--     (guías con estados mezclados → estado '' igual que hoy).
--   · Sin ÍNDICE nuevo: usa idx_recepcion_tipo_fecha /
--     idx_recepcion_fecha_desc existentes.
--
-- Compatibilidad: listarRecepciones (por filas) queda como respaldo del
-- cliente si esta función no estuviera disponible.

-- FIX 2026-12-21 (deduplicación): la v1 de ESTE archivo firmaba
-- p_desde/p_hasta como DATE; al endurecerlas a TEXT con CREATE OR REPLACE
-- la firma vieja quedó de overload en BD y PostgREST no podía elegir entre
-- candidatas («Could not choose the best candidate function between: ...
-- p_desde => date ... p_desde => text») → el cliente caía al respaldo por
-- filas. Con UNA sola firma PostgREST resuelve por nombre. El DROP IF
-- EXISTS deja el archivo replay-seguro para BD con la v1 aplicada.
DROP FUNCTION IF EXISTS public.recepcion_listar_guias(text, text, text, date, date, int, int);

CREATE OR REPLACE FUNCTION public.recepcion_listar_guias(
  p_tipo text DEFAULT '',
  p_estado text DEFAULT '',
  p_busqueda text DEFAULT '',
  p_desde text DEFAULT NULL,
  p_hasta text DEFAULT NULL,
  p_limit int DEFAULT 50,
  p_offset int DEFAULT 0
)
RETURNS json
LANGUAGE sql
STABLE
SET search_path = public
AS $function$
WITH base AS (
  SELECT r.*
  FROM recepcion_registros r
  WHERE (p_tipo = '' OR r.tipo_recepcion = p_tipo)
    AND (p_estado = '' OR r.estado = p_estado)
    -- p_desde/p_hasta llegan como TEXTO y se castean aquí: '' (cadena
    -- vacía) cuenta como sin límite — el cast directo a date en la firma
    -- rompería con '' («invalid input syntax for type date»).
    AND (COALESCE(p_desde, '') = '' OR r.fecha >= p_desde::date)
    AND (COALESCE(p_hasta, '') = '' OR r.fecha <= p_hasta::date)
),
claves AS (
  SELECT COALESCE(
           r.guia_id::text,
           'doc|' || r.tipo_documento || '|' || r.numero_documento || '|' || r.fecha::text || '|' || COALESCE(r.proveedor, '')
         ) AS clave,
         max(r.fecha) AS g_fecha,
         max(r.created_at) AS g_created
  FROM base r
  GROUP BY 1
  HAVING (
    p_busqueda = ''
    OR bool_or(r.empresa_origen ILIKE '%' || p_busqueda || '%')
    OR bool_or(r.proveedor ILIKE '%' || p_busqueda || '%')
    OR bool_or(r.codigo ILIKE '%' || p_busqueda || '%')
    OR bool_or(r.numero_documento ILIKE '%' || p_busqueda || '%')
    OR bool_or(r.descripcion ILIKE '%' || p_busqueda || '%')
  )
),
total AS (
  SELECT count(*)::bigint AS n FROM claves
),
pagina AS (
  SELECT clave
  FROM claves
  ORDER BY g_fecha DESC, g_created DESC, clave
  LIMIT LEAST(GREATEST(p_limit, 1), 200)
  OFFSET GREATEST(p_offset, 0)
)
SELECT json_build_object(
  'total', (SELECT n FROM total),
  'guias', COALESCE((
    SELECT json_agg(json_build_object('clave', p.clave, 'articulos', s.filas))
    FROM pagina p
    CROSS JOIN LATERAL (
      SELECT json_agg(r ORDER BY r.created_at, r.codigo, r.n_paleta, r.id) AS filas
      FROM base r
      WHERE COALESCE(
              r.guia_id::text,
              'doc|' || r.tipo_documento || '|' || r.numero_documento || '|' || r.fecha::text || '|' || COALESCE(r.proveedor, '')
            ) = p.clave
    ) s
  ), '[]'::json)
)
$function$;

REVOKE ALL ON FUNCTION public.recepcion_listar_guias(text, text, text, text, text, int, int) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.recepcion_listar_guias(text, text, text, text, text, int, int) TO authenticated, service_role;
