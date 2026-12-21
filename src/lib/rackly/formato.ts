/**
 * RACKLY — Utilidades de parseo para datos escritos o extraídos por OCR.
 */

/**
 * Sanea un término de búsqueda para filtros `.or(...ilike...)` de PostgREST:
 *   · la COMA separa condiciones del filtro y el PARÉNTESIS agrupa → un
 *     término como "LIMA, PERU (S.A.)" rompía la consulta y la pestaña
 *     mostraba "Error al cargar" (bug repetido en Recepción, Atención y
 *     StockInc → sanear SIEMPRE aquí antes de interpolar).
 *   · % y _ son comodines de LIKE y la comilla/backslash rompen el parseo
 *     del valor → también se reemplazan.
 * Devuelve '' si el término queda vacío (el llamador omite el filtro).
 */
export function terminoBusquedaSeguro(termino: string): string {
  return termino
    .replace(/[,()"\\%_]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * Parseo numérico para cantidades escritas o
 * extraídas por OCR, donde el separador de miles/decimales varía:
 *
 *   "1,500.00" → 1500    (miles con coma, decimal con punto — guía US)
 *   "1.500,00" → 1500    (miles con punto, decimal con coma — guía EU)
 *   "250.50"   → 250.5   (decimal con punto — convención Perú)
 *   "2,884"    → 2884    (patrón claro de miles: grupos de 3 con coma)
 *   "1500"     → 1500
 *
 * Regla: cuando hay coma Y punto, el ÚLTIMO separador es el decimal.
 */
export function aNumero(valor: string): number {
  const s = (valor ?? '').trim().replace(/\s/g, '')
  if (!s) return NaN
  const tieneComa = s.includes(',')
  const tienePunto = s.includes('.')
  let normalizado = s
  if (tieneComa && tienePunto) {
    if (s.lastIndexOf(',') > s.lastIndexOf('.')) {
      normalizado = s.replace(/\./g, '').replace(',', '.')
    } else {
      normalizado = s.replace(/,/g, '')
    }
  } else if (tieneComa) {
    // Solo comas: miles si forman grupos de 3 ("2,884"), decimal si no ("12,5")
    normalizado = /^\d{1,3}(,\d{3})+$/.test(s) ? s.replace(/,/g, '') : s.replace(',', '.')
  }
  return parseFloat(normalizado)
}

/**
 * Normaliza una cantidad a 6 decimales: mata los residuos binarios de las
 * restas y sumas en punto flotante ANTES de que lleguen a la BD.
 *
 * Causa raíz (auditoría 2026-12-16, RQ 0000201708): la UI pre-llena el
 * pendiente con `cantidad − cantidadAtendida` en float → 746.002 − 721.1 =
 * 24.901999999999934 → la columna numeric (sin escala) guardaba el residuo
 * y la comparación exacta `cantidad_atendida >= cantidad` fallaba por 7e-14,
 * dejando el ítem 'En proceso' para siempre. Escala 6 es segura: los datos
 * reales del sistema usan ≤4 decimales y el ruido de double vive en el
 * orden de 1e-13. La BD tiene el MISMO invariante por trigger
 * (trg_norm_cantidades, migración 20261216) — este helper es la fuente.
 */
export function redondearCantidad(n: number): number {
  if (!Number.isFinite(n)) return 0
  return Math.round((n + Number.EPSILON) * 1e6) / 1e6
}

/**
 * Fecha de HOY en hora LOCAL (America/Lima) como YYYY-MM-DD.
 *
 * FIX auditoría 2026-10-22 (P3): los nombres de archivo exportados usaban
 * new Date().toISOString().slice(0,10) (UTC) — después de las 19:00 en Lima
 * el archivo se nombraba con la fecha de "mañana". Usa esta helper en toda
 * exportación (OcupacionTab ya la usaba en local; ahora es compartida).
 */
export function hoyISO(): string {
  const d = new Date()
  const mm = String(d.getMonth() + 1).padStart(2, '0')
  const dd = String(d.getDate()).padStart(2, '0')
  return `${d.getFullYear()}-${mm}-${dd}`
}

/**
 * FIX deuda 2026-11-12: fecha de HOY SIEMPRE en America/Lima como YYYY-MM-DD,
 * independiente de la zona del equipo (hoyISO() usa la zona del dispositivo;
 * esta es la versión canónica Lima, misma TZ que fechaLimaISO de
 * atencion-tablero.ts — úsala en series/gráficos que comparan contra fechas
 * de la BD para que dashboard y Excel no difieran fuera de Perú).
 */
export function hoyLimaISO(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Lima',
    year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date()) // en-CA → YYYY-MM-DD
}

/**
 * Fecha de AYER en America/Lima (YYYY-MM-DD) — mismo criterio canónico de
 * hoyLimaISO. Default del filtro de fecha de Recepción (pedido 1.1
 * 2026-12-21: sin selección explícita, ver solo lo ingresado desde un día
 * anterior a la fecha actual).
 */
export function ayerLimaISO(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Lima',
    year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date(Date.now() - 24 * 60 * 60 * 1000))
}

/**
 * Fecha y HORA de un instante SIEMPRE en America/Lima, separadas —
 * desglosable de atenciones por artículo y hoja «Movimiento por artículo»
 * del Excel (el resto del reporte usa fh() con locale del dispositivo;
 * aquí la hora del almacén manda, igual que hoyLimaISO/hoyISO).
 *   fechaHoraLima('2026-12-05T04:30:00Z') → { fecha: '04/12/2026', hora: '23:30' }
 * (UTC−5: tras medianoche UTC el día en Lima aún es el anterior).
 */
export function fechaHoraLima(iso: string): { fecha: string; hora: string } {
  if (!iso) return { fecha: '', hora: '' }
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return { fecha: '', hora: '' }
  const fecha = new Intl.DateTimeFormat('es-PE', {
    timeZone: 'America/Lima',
    day: '2-digit', month: '2-digit', year: 'numeric',
  }).format(d)
  // hourCycle h23: sin él, medianoche Lima puede salir «24:00» en algunos motores.
  const hora = new Intl.DateTimeFormat('es-PE', {
    timeZone: 'America/Lima',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).format(d)
  return { fecha, hora }
}
