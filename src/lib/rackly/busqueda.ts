/**
 * Búsqueda multi-palabra unificada de RACKLY (auditoría 2026-11-23).
 *
 * Problema: cada buscador implementaba su propio filtro «todo o nada»:
 *  · searchCatalogo (Stock/Recepción/RQ/RAL/Devolución) eliminaba los ESPACIOS
 *    de la consulta (normalizarClave) y buscaba el resultado como UNA subcadena
 *    dentro de la descripción → «LAMINA DECORADA» se volvía «LAMINADECORADA» y
 *    jamás coincidía (el fallo reportado: «solo busca con la primera palabra»).
 *  · Catálogo/FEFO/Pisos/Tránsito/Atención exigían que las palabras fueran
 *    CONTIGUAS y en orden exacto (includes de la frase completa): «CIELO
 *    DECORADA» o «DECORADA CIELO» no encontraban nada.
 *
 * La convención ÚNICA de este módulo: búsqueda AND por palabras — TODAS las
 * palabras de la consulta deben aparecer en ALGUNO de los textos evaluados,
 * en cualquier orden y sin exigir contigüidad. Con una sola palabra el
 * comportamiento es idéntico al histórico (includes sobre el texto).
 *
 * Normalización: trim + UPPER (las descripciones del catálogo son mayúsculas;
 * campos null/undefined se tratan como '' para no romper el filtrado completo,
 * mismo patrón defensivo de transito-core 2026-10-23).
 */

/** Divide la consulta en palabras normalizadas (UPPER, sin espacios sueltos). */
export function palabrasDe(query: string): string[] {
  return query.trim().toUpperCase().split(/\s+/).filter(Boolean)
}

/**
 * ¿Los textos contienen TODAS las palabras de la consulta?
 *  · textos: un string o un array (código, descripción, proveedor…)
 *  · query:  la búsqueda tal cual la escribió el usuario
 * Consulta vacía → true (sin filtro, igual que antes en todos los buscadores).
 */
export function coincideBusqueda(textos: string | string[], query: string): boolean {
  const palabras = palabrasDe(query)
  if (palabras.length === 0) return true
  const norm = (Array.isArray(textos) ? textos : [textos]).map(
    (t) => (t ?? '').toUpperCase()
  )
  return palabras.every((p) => norm.some((t) => t.includes(p)))
}
