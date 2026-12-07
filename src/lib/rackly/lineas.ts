/**
 * RACKLY — LÍNEAS DE PRODUCCIÓN: catálogo canónico y normalización.
 *
 * Pedido del usuario (2026-11-12): «en la colocación de líneas a la hora de
 * registrar el RQ les salga una lista desplegable con (Línea 1 hasta el 20 y
 * Materiales auxiliares) para que no se confunda ya que al digitalizar puede
 * que no sea tan exacto».
 *
 * Problema real en la BD (auditado 2026-11-12): la línea llegaba como TEXTO
 * LIBRE (OCR + tipeo) y coexistían «LINEA 9», «L9», «Linea 9», «AUXILIAR»,
 * «AUXILIARES», «PS MATERIALES AUXILIARES», «D4 MATERIA PRIMA E INSUMOS»…
 * El tablero por línea agrupaba variantes del MISMO valor como filas
 * distintas. Este módulo es la ÚNICA fuente de la lista oficial y del
 * mapeo tolerante de valores históricos/OCR.
 *
 * PURO (sin red): testeable con esbuild+node.
 */

// ═══════════════════════════════════════════════════════════════════
// LISTA CANÓNICA (exactamente la del pedido: Línea 1…20 + Materiales)
// ═══════════════════════════════════════════════════════════════════

export const LINEA_AUXILIARES = 'Materiales auxiliares' as const

/** Pedido del usuario (2026-11-12): «en la lista desplegable de RQ agregar
 *  "Jarabe"» — es el área de jarabes (70 RQs históricos llegaban como
 *  «JARABES», «TANQUES DE JARABE», «JARABE DE NARANJA»…). */
export const LINEA_JARABE = 'Jarabe' as const

export const LINEAS_OPCIONES: readonly string[] = [
  ...Array.from({ length: 20 }, (_, i) => `Línea ${i + 1}`),
  LINEA_AUXILIARES,
  LINEA_JARABE,
]

/** ¿Es un valor canónico exacto? (los históricos «LINEA 2» NO lo son). */
export function esLineaCanonica(valor: string): boolean {
  return LINEAS_OPCIONES.includes(valor)
}

// ═══════════════════════════════════════════════════════════════════
// ORDEN CANÓNICO (para ordenar el tablero y listados)
// ═══════════════════════════════════════════════════════════════════

const ORDEN_CANONICO = new Map(LINEAS_OPCIONES.map((l, i) => [l, i]))

/**
 * Clave de orden: las canónicas primero (Línea 1 → 20, Materiales
 * auxiliares), luego el resto alfabético (valores históricos sin mapeo,
 * que NO se inventan: se muestran tal cual).
 */
export function claveOrdenLinea(linea: string): [number, string] {
  const i = ORDEN_CANONICO.get(linea)
  if (i !== undefined) return [0, String(i).padStart(2, '0')]
  return [1, linea.toLowerCase()]
}

// ═══════════════════════════════════════════════════════════════════
// NORMALIZADOR (OCR / texto histórico → canónico)
// ═══════════════════════════════════════════════════════════════════

/**
 * Mapea un valor libre (OCR de la hoja física o texto histórico) a su
 * opción canónica. Devuelve '' cuando NO hay match confiable — el usuario
 * elige de la lista a mano (nunca se adivina una línea equivocada).
 *
 * Casos que SÍ resuelve (confiables):
 *   · «L7», «L-07», «L 12»            → Línea 7 / Línea 12
 *   · «LINEA 2», «Linea 02», «linea2» → Línea 2
 *   · «2» (solo un número 1..20)      → Línea 2
 *   · «AUXILIAR», «AUXILIARES», «MAT AUX», «MATERIALES AUXILIARES»
 *                                     → Materiales auxiliares
 *   · «JARABES», «JARABE», «TANQUES DE JARABE GASEOSA», «JARABE DE PULP»
 *                                     → Jarabe (pedido 2026-11-12)
 * Casos que NO resuelve (devuelve ''): «D4 MATERIA PRIMA E INSUMOS» —
 * valores que no identifican una línea canónica sin ambigüedad.
 */
export function normalizarLinea(valor: string): string {
  const t = (valor ?? '').trim()
  if (!t) return ''
  if (esLineaCanonica(t)) return t

  const min = t.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')

  // Materiales auxiliares: «auxili» (auxiliar/auxiliares) o «aux» como
  // palabra completa (abreviatura «mat aux», «aux», «aux 1»…)
  if (/auxil|\baux\b/.test(min)) return LINEA_AUXILIARES

  // Jarabe (pedido 2026-11-12): «JARABES», «JARABE», «TANQUES DE JARABE
  // GASEOSA», «JARABE DE PULP» — cualquier valor que mencione jarabe.
  if (/jarab/.test(min)) return LINEA_JARABE

  // Número: «L7», «L-07», «L 12», «linea 2», «linea2», «2»
  const m = min.match(/^l[\s.\-–_:]*(\d{1,2})$/) ?? min.match(/^linea[\s.\-–_:]*(\d{1,2})$/)
  const n = m ? parseInt(m[1], 10) : /^\d{1,2}$/.test(min) ? parseInt(min, 10) : NaN
  if (Number.isInteger(n) && n >= 1 && n <= 20) return `Línea ${n}`

  return ''
}

/**
 * Mapeo para AGRUPAR (tablero/listados): como el tablero ordena por línea,
 * los valores históricos sin mapeo se muestran tal cual bajo su propio
 * grupo (no se re-etiquetan datos históricos).
 */
export function lineaParaAgrupar(valor: string): string {
  const t = (valor ?? '').trim()
  if (!t) return '(sin línea)'
  return normalizarLinea(t) || t
}

// ═══════════════════════════════════════════════════════════════════
// FILTRO POR LÍNEA (2026-12-05 — panel Atención, lista unificada)
// ═══════════════════════════════════════════════════════════════════

/** Etiqueta del grupo «RQ sin línea» (7 históricas con columna vacía). */
export const LINEA_SIN_VALOR = '(sin línea)' as const

/**
 * Grupos históricos que normalizarLinea NO puede mapear (áreas reales del
 * almacén, auditadas en la BD el 2026-12-05): etiqueta propia con acentos,
 * singular/plural y mayúscula/minúscula unificados.
 */
const GRUPOS_HISTORICOS: [RegExp, string][] = [
  [/^TANQUES? DE ISOTONICAS$/i, 'Tanques de isotónicas'],
  [/^TANQUES? DE NECTAR$/i, 'Tanques de néctar'],
  [/^TANQUES? DE AZUCAR LIQUIDA$/i, 'Tanques de azúcar líquida'],
  [/^SALA DE AZUCAR$/i, 'Sala de azúcar'],
]

/**
 * Limpia la basura de OCR alrededor de una línea y devuelve la CLAVE de
 * grupo del filtro. Es la función que hace que «Línea 13» incluya también
 * «LINEA 13», «LINEL 13», «LINE 13», «LINEA L13», «2% LINEAL 13»… sin
 * tocar datos: el agrupado es SOLO de presentación/filtro.
 *
 * Si tras la limpieza no hay match confiable devuelve el valor limpio tal
 * cual (convención lineaParaAgrupar: los históricos sin mapeo NO se
 * re-etiquetan — nunca se adivina una línea equivocada).
 */
export function claveLineaFiltro(valor: string): string {
  const original = (valor ?? '').trim()
  if (!original) return LINEA_SIN_VALOR
  if (esLineaCanonica(original)) return original

  let t = original
    // Anotaciones entre paréntesis/corchetes al final («(SIDEL NUEVA)»,
    // «(INDONESIA)», «(HF)», «(GSPAK]») — decoración de la hoja física.
    .replace(/\s*[([{]\s*[A-ZÁÉÍÓÚÜÑ .\-]{2,40}[\])}]?\s*$/i, '')
    // Signos sueltos al final («LINEA 7?»).
    .replace(/[?.!]+\s*$/, '')
    // Basura no-alfabética al inicio («*% LINEA 2…», «0 LINEA 8», «6BB …»).
    .replace(/^[^\p{L}]+/u, '')
    // Prefijo OCR de 1-2 letras seguido de espacio («BO LINEAS», «O LINEA 4 (HF)»).
    .replace(/^[\p{Lu}]{1,2}\s+(?=\p{Lu})/u, '')
    // «LINEA L13» → «LINEA 13» (la L interna es restos del «L» canónico).
    .replace(/\bLINEA\s+L(?=\d)/i, 'LINEA ')

  // Misspellings frecuentes de «LINEA» observados en la BD («LINEL»,
  // «LINEAL», «LINE4», «LNEA», «LINER», «LINE», «LINES», «LINEAS») —
  // el lookahead permite dígito/space/fin («LINER9», «LINE4 13», «LINES 8»)
  // pero NO corta «LINEA14» (que ya es la palabra LINEA correcta).
  t = t.replace(/^(LINEL|LINEAL|LINE4|LNEA|LINER|LINE|LINES|LINEAS)(?=[\s\d]|$)\s*/i, 'LINEA ')

  // Canónicas y variantes limpias («LINEA 13» → «Línea 13», «JARABES» → Jarabe).
  const canonica = normalizarLinea(t)
  if (canonica) return canonica

  // «L2 SUSTITUTO» — prefijo L+número con texto detrás.
  const lN = t.match(/^L\s*(\d{1,2})\b/i)
  if (lN) {
    const n = parseInt(lN[1], 10)
    if (n >= 1 && n <= 20) return `Línea ${n}`
  }

  // Áreas históricas con etiqueta propia (isotónicas, néctar, azúcar…).
  for (const [re, etiqueta] of GRUPOS_HISTORICOS) {
    if (re.test(t.trim())) return etiqueta
  }

  // Sin mapeo confiable: tal cual (limpio), nunca inventado.
  return t.trim() || original
}

/** Opción del desplegable de líneas: clave, etiqueta y valores CRUDOS de la
 *  BD que agrupa (el server filtra con .in(linea, raws) — paginación y
 *  conteos exactos, sin filtrar en cliente). */
export type OpcionLineaFiltro = {
  /** Clave de grupo (lo que guarda el panel como filtro activo). */
  clave: string
  /** Igual que clave: el grupo ya ES una etiqueta legible. */
  etiqueta: string
  /** Valores crudos observados en la BD que caen en este grupo. */
  raws: string[]
  /** Cuántas RQ caen en el grupo (para depurar; la UI no lo muestra). */
  n: number
}

/**
 * Pedido del usuario (2026-12-07, captura del desplegable del panel):
 * «borra todos los seleccionado de la lista desplegable» — los grupos
 * «Tanques de…» (isotónicas / néctar / azúcar líquida) y «(sin línea)»
 * NO se ofrecen como opciones del filtro. claveLineaFiltro SIGUE
 * agrupando esos valores por dentro (los RQs existen y se muestran),
 * pero desaparecen del desplegable: siguen accesibles por búsqueda y
 * por los demás filtros (estado, turno, fecha). NO se borran datos.
 */
const OPCIONES_OCULTAS_FILTRO: ReadonlySet<string> = new Set([
  LINEA_SIN_VALOR,
  'Tanques de isotónicas',
  'Tanques de néctar',
  'Tanques de azúcar líquida',
])

/**
 * Agrupa valores crudos de línea en opciones de filtro (PURO):
 * orden canónico primero (Línea 1→20, Materiales auxiliares, Jarabe),
 * luego resto alfabético y «(sin línea)» al final. Solo aparecen grupos
 * con datos — el desplegable nunca ofrece líneas vacías. 2026-12-07:
 * además EXCLUYE las opciones ocultas del pedido del usuario.
 */
export function construirOpcionesLinea(
  valores: (string | null | undefined)[]
): OpcionLineaFiltro[] {
  const grupos = new Map<string, { raws: string[]; n: number }>()
  for (const v of valores) {
    const raw = (v ?? '').trim()
    const clave = claveLineaFiltro(raw)
    const g = grupos.get(clave) ?? { raws: [], n: 0 }
    g.n += 1
    if (raw && !g.raws.includes(raw)) g.raws.push(raw)
    grupos.set(clave, g)
  }
  const opciones = [...grupos.entries()]
    .map(([clave, g]) => ({
      clave,
      etiqueta: clave,
      raws: g.raws,
      n: g.n,
    }))
    .filter((o) => !OPCIONES_OCULTAS_FILTRO.has(o.clave))
  opciones.sort((a, b) => {
    if (a.clave === LINEA_SIN_VALOR) return 1
    if (b.clave === LINEA_SIN_VALOR) return -1
    const ka = claveOrdenLinea(a.clave)
    const kb = claveOrdenLinea(b.clave)
    if (ka[0] !== kb[0]) return ka[0] - kb[0]
    if (ka[1] !== kb[1]) return ka[1] < kb[1] ? -1 : 1
    return 0
  })
  return opciones
}
