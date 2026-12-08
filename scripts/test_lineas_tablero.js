#!/usr/bin/env node
/**
 * RACKLY — 2026-11-12 · LÍNEAS canónicas + TABLERO de atenciones por línea.
 *
 * Suite PURA (sin stub — ni lineas.ts ni atencion-tablero.ts tocan red):
 *   A. lineas.ts: 22 opciones (Línea 1–20 + Materiales auxiliares + Jarabe),
 *      normalizador OCR/histórico, clave de orden canónica.
 *   B. atencion-tablero.ts: fecha Lima, turno de la toma (columna o
 *      derivado), filtro rango+turnos, NETO con reversas, agrupación
 *      línea+sku (2.ª iteración 2026-11-12: el MISMO código se suma en una
 *      fila por línea, producto dominante), fallback de producto, orden.
 */
const {
  LINEAS_OPCIONES,
  LINEA_AUXILIARES,
  LINEA_JARABE,
  esLineaCanonica,
  normalizarLinea,
  lineaParaAgrupar,
  claveOrdenLinea,
} = require('../src/lib/rackly/lineas')
const {
  fechaLimaISO,
  turnoDeToma,
  productoDeRq,
  construirTablero,
} = require('../src/lib/rackly/atencion-tablero')

let ok = 0
function check(nombre, cond) {
  if (!cond) {
    console.error(`✗ ${nombre}`)
    process.exitCode = 1
  } else {
    ok++
    console.log(`✓ ${nombre}`)
  }
}

// ── A. lineas.ts ──────────────────────────────────────────────────────
check('A1 · 22 opciones canónicas', LINEAS_OPCIONES.length === 22)
check('A2 · Línea 1..20 presentes', LINEAS_OPCIONES[0] === 'Línea 1' && LINEAS_OPCIONES[19] === 'Línea 20')
check('A3 · Materiales auxiliares en 21', LINEAS_OPCIONES[20] === 'Materiales auxiliares')
check('A3b · Jarabe en 22 (pedido 2026-11-12)', LINEAS_OPCIONES[21] === 'Jarabe' && LINEA_JARABE === 'Jarabe')
check('A4 · «Línea 7» es canónica', esLineaCanonica('Línea 7'))
check('A5 · «LINEA 7» NO es canónica', !esLineaCanonica('LINEA 7'))

check('A6 · normaliza «LINEA 2»', normalizarLinea('LINEA 2') === 'Línea 2')
check('A7 · normaliza «Linea 02»', normalizarLinea('Linea 02') === 'Línea 2')
check('A8 · normaliza «linea2»', normalizarLinea('linea2') === 'Línea 2')
check('A9 · normaliza «L7»', normalizarLinea('L7') === 'Línea 7')
check('A10 · normaliza «L-07»', normalizarLinea('L-07') === 'Línea 7')
check('A11 · normaliza «L 12»', normalizarLinea('L 12') === 'Línea 12')
check('A12 · normaliza «7»', normalizarLinea('7') === 'Línea 7')
check('A13 · normaliza «AUXILIAR»', normalizarLinea('AUXILIAR') === LINEA_AUXILIARES)
check('A14 · normaliza «MATERIALES AUXILIARES»', normalizarLinea('MATERIALES AUXILIARES') === LINEA_AUXILIARES)
check('A15 · normaliza «mat aux»', normalizarLinea('mat aux') === LINEA_AUXILIARES)
check('A16 · «JARABES» → Jarabe (pedido 2026-11-12)', normalizarLinea('JARABES') === 'Jarabe')
check('A17 · «60 TANQUES DE JARABE GASEOSA» → Jarabe', normalizarLinea('60 TANQUES DE JARABE GASEOSA') === 'Jarabe')
check('A17b · «Jarabe de Pulp» → Jarabe', normalizarLinea('Jarabe de Pulp') === 'Jarabe')
check('A17c · «Jarabe» canónico pasa igual', normalizarLinea('Jarabe') === 'Jarabe')
check('A18 · NO inventa fuera de rango «LINEA 25»', normalizarLinea('LINEA 25') === '')
check('A19 · vacío → vacío', normalizarLinea('  ') === '')
check('A20 · canonical pasa igual', normalizarLinea('Línea 15') === 'Línea 15')

check('A21 · agrupar: vacío → (sin línea)', lineaParaAgrupar('') === '(sin línea)')
check('A22 · agrupar: «JARABES» → Jarabe (se agrupa con la canónica)', lineaParaAgrupar('JARABES') === 'Jarabe')
check('A23 · agrupar: «LINEA 9» → Línea 9', lineaParaAgrupar('LINEA 9') === 'Línea 9')

check('A24 · orden: Línea 1 < Línea 2 < Materiales auxiliares < Jarabe < históricos',
  claveOrdenLinea('Línea 1')[0] === 0 &&
  claveOrdenLinea('Línea 2')[0] === 0 &&
  claveOrdenLinea(LINEA_AUXILIARES)[0] === 0 &&
  claveOrdenLinea(LINEA_JARABE)[0] === 0 &&
  claveOrdenLinea(LINEA_AUXILIARES)[1] < claveOrdenLinea(LINEA_JARABE)[1] &&
  claveOrdenLinea('JARABES')[0] === 1)

// ── B. atencion-tablero.ts ────────────────────────────────────────────
// Fechas de referencia (UTC → hora Lima = UTC-5):
//   2026-11-10T15:00:00Z → 10:00 Lima (T1, día 10)
//   2026-11-11T01:00:00Z → 20:00 Lima (T2, día 10)
//   2026-11-11T12:30:00Z → 07:30 Lima (T1, día 11)
//   2026-11-10T22:00:00Z → 17:00 Lima (T1, día 10)
check('B1 · fechaLimaISO UTC→Lima cruzando día', fechaLimaISO('2026-11-11T01:00:00Z') === '2026-11-10')
check('B2 · fechaLimaISO mismo día', fechaLimaISO('2026-11-10T15:00:00Z') === '2026-11-10')
check('B3 · fechaLimaISO vacío/inválido', fechaLimaISO('') === '' && fechaLimaISO('no-es-fecha') === '')

const tomaDe = (creadoEn, turno) => ({ rqId: 'rq-1', itemId: 'it-1', codigo: '118', origen: 'manual', cantidad: 5, ubicacion: '', saldoResultante: null, lote: '', usuarioNombre: 'U', turno: turno ?? '', creadoEn })
check('B4 · turno de la toma: usa la columna si vino', turnoDeToma(tomaDe('2026-11-10T22:00:00Z', 'T2')) === 'T2')
check('B5 · turno derivado (10:00 Lima → T1)', turnoDeToma(tomaDe('2026-11-10T15:00:00Z')) === 'T1')
check('B6 · turno derivado (20:00 Lima → T2)', turnoDeToma(tomaDe('2026-11-11T01:00:00Z')) === 'T2')
check('B7 · turno derivado (07:30 Lima → T1)', turnoDeToma(tomaDe('2026-11-11T12:30:00Z')) === 'T1')
check('B8 · turno derivado (06:50 Lima → T2)', turnoDeToma(tomaDe('2026-11-11T11:50:00Z')) === 'T2')
check('B9 · turno derivado (19:20 Lima → T1, inclusive)', turnoDeToma(tomaDe('2026-11-11T00:20:00Z')) === 'T1')

check('B10 · producto: descripción de la OP',
  productoDeRq({ id: 'x', productoDescripcion: 'SPORADE TROPICAL', productoCodigo: 'SP1', linea: 'Línea 2' }, 'Línea 2') === 'SPORADE TROPICAL')
check('B11 · producto: MATERIALES AUXILIARES en línea auxiliar sin OP',
  productoDeRq({ id: 'x', productoDescripcion: '', productoCodigo: '', linea: 'Materiales auxiliares' }, 'Materiales auxiliares') === 'MATERIALES AUXILIARES')
check('B12 · producto: (sin producto) si no hay nada',
  productoDeRq({ id: 'x', productoDescripcion: '', productoCodigo: '', linea: 'Línea 5' }, 'Línea 5') === '(sin producto)')

// ── B.2 construirTablero (fixtures) ───────────────────────────────────
const rqs = [
  { id: 'rq-1', fecha: '2026-11-10', numeroRq: '0000190001', ordenProduccion: 'OP-1', productoCodigo: 'SP1', productoDescripcion: 'SPORADE TROPICAL', turno: 'T1', turnoRq: 'T1', linea: 'LINEA 2', solicitante: 'U', estado: 'Atendido', notas: '', usuarioNombre: 'U', createdAt: '2026-11-10T12:00:00Z' },
  { id: 'rq-2', fecha: '2026-11-10', numeroRq: '0000190002', ordenProduccion: '', productoCodigo: '', productoDescripcion: '', turno: 'T1', turnoRq: 'T1', linea: 'AUXILIARES', solicitante: 'U', estado: 'Pendiente', notas: '', usuarioNombre: 'U', createdAt: '2026-11-10T12:00:00Z' },
  { id: 'rq-3', fecha: '2026-11-10', numeroRq: '0000190003', ordenProduccion: 'OP-2', productoCodigo: '', productoDescripcion: 'VOLT ORIGINAL', turno: 'T2', turnoRq: 'T2', linea: 'LINEA 2', solicitante: 'U', estado: 'Atendido', notas: '', usuarioNombre: 'U', createdAt: '2026-11-10T18:00:00Z' },
]
const items = [
  { id: 'it-1', rqId: 'rq-1', orden: 0, codigo: '118', descripcion: 'ÁCIDO CÍTRICO', unidad: 'KG', cantidad: 10, cantidadAtendida: 10, usuarioAtencion: 'U', atendidoEn: '', bigMagicAt: '2026-11-10T14:00:00Z', bigMagicPor: 'Germán' },
  { id: 'it-2', rqId: 'rq-2', orden: 0, codigo: 'AC-101', descripcion: 'ALCALINO LIMPIEZA AC-101', unidad: 'UN', cantidad: 2, cantidadAtendida: 0, usuarioAtencion: '', atendidoEn: '', bigMagicAt: '2026-11-10T14:00:00Z', bigMagicPor: 'Germán' },
  { id: 'it-3', rqId: 'rq-3', orden: 0, codigo: '118', descripcion: 'ÁCIDO CÍTRICO', unidad: 'KG', cantidad: 7, cantidadAtendida: 7, usuarioAtencion: 'U', atendidoEn: '', bigMagicAt: '2026-11-10T19:00:00Z', bigMagicPor: 'Kevin' },
  // SIN check de Big Magic (bigMagicAt vacío) → el tablero NO lo informa
  { id: 'it-4', rqId: 'rq-2', orden: 1, codigo: 'AC-999', descripcion: 'PENDIENTE DE CONFIRMAR EN BIG MAGIC', unidad: 'UN', cantidad: 50, cantidadAtendida: 50, usuarioAtencion: 'U', atendidoEn: '', bigMagicAt: '', bigMagicPor: '' },
]
const tomas = [
  // rq-1 / Línea 2 / SPORADE: 3 salidas + 1 reversa → neto 5+5+5-5 = 10
  tomaDe('2026-11-10T15:00:00Z'), // T1 día 10
  { ...tomaDe('2026-11-10T16:00:00Z'), cantidad: 5, itemId: 'it-1' },
  { ...tomaDe('2026-11-10T17:00:00Z'), cantidad: 5, itemId: 'it-1' },
  { ...tomaDe('2026-11-10T18:00:00Z'), cantidad: -5, itemId: 'it-1', origen: 'reversa' },
  // rq-3 / Línea 2 (producto VOLT) T2 día 10 (20:00 Lima) → neto 7
  { ...tomaDe('2026-11-11T01:00:00Z'), rqId: 'rq-3', itemId: 'it-3', cantidad: 7 },
  // rq-2 / Materiales auxiliares T2 día 10 → 2
  { ...tomaDe('2026-11-11T01:30:00Z'), rqId: 'rq-2', itemId: 'it-2', codigo: 'AC-101', cantidad: 2 },
  // FUERA de rango (día 11) — no entra con filtro día 10
  { ...tomaDe('2026-11-11T12:30:00Z'), rqId: 'rq-1', itemId: 'it-1', cantidad: 99 },
  // SIN check BM (T1 día 10, cantidad 50) → EXCLUIDA del tablero
  { ...tomaDe('2026-11-10T16:30:00Z'), rqId: 'rq-2', itemId: 'it-4', codigo: 'AC-999', cantidad: 50 },
  // ÍTEM inexistente (huérfana) → EXCLUIDA (no se puede confirmar)
  { ...tomaDe('2026-11-10T17:30:00Z'), rqId: 'rq-1', itemId: 'it-fantasma', codigo: '000', cantidad: 77 },
]
const datos = { rqs, items, tomas, vencimientos: new Map() }

const t = construirTablero(datos, { desde: '2026-11-10', hasta: '2026-11-10', turnos: ['T1', 'T2'] })
// 2026-12-07 (reporte del almacén: «sumando restando desde otros RQ»):
// cada fila es de UNA OP — sku 118 salió para SPORADE/OP-1 (10) y
// VOLT/OP-2 (7) → DOS filas separadas, cada una cuadrable con el ERP.
const f118 = t.filas.filter((f) => f.linea === 'Línea 2' && f.sku === '118')
check('B13 · mismo código, OPs distintas → filas SEPARADAS (no se suman)', f118.length === 2)
check('B14 · cada fila con su producto y OP (sin «dominante»)',
  f118.some((f) => f.producto === 'SPORADE TROPICAL' && f.op === 'OP-1' && f.cantidad === 10) &&
  f118.some((f) => f.producto === 'VOLT ORIGINAL' && f.op === 'OP-2' && f.cantidad === 7))
check('B14b · numTomas por fila: 4 (SPORADE, con reversa) y 1 (VOLT)',
  f118.find((f) => f.op === 'OP-1').numTomas === 4 && f118.find((f) => f.op === 'OP-2').numTomas === 1)
check('B15 · agrupa: AUXILIARES → Materiales auxiliares + producto MATERIALES AUXILIARES', t.filas.some((f) => f.linea === 'Materiales auxiliares' && f.producto === 'MATERIALES AUXILIARES' && f.cantidad === 2))
check('B16 · excluye lo fuera de rango (99 no entra)', !t.filas.some((f) => f.cantidad === 99))
check('B17 · tomasEnRango = 6', t.tomasEnRango === 6)
check('B18 · totalGeneral = 19', t.totalGeneral === 19)
check('B19 · subtotal Línea 2 = 17 (10 OP-1 + 7 OP-2)', t.subtotales.get('Línea 2') === 17)
check('B20 · orden: Línea 2 antes que Materiales auxiliares', t.filas[0].linea === 'Línea 2')

const t1solo = construirTablero(datos, { desde: '2026-11-10', hasta: '2026-11-10', turnos: ['T1'] })
check('B21 · filtro turno T1 solo: neto sku 118 = 10 (las 4 salidas T1)', t1solo.filas.filter((f) => f.linea === 'Línea 2').every((f) => f.cantidad === 10))
check('B22 · filtro turno T1: VOLT (T2) no entra', !t1solo.filas.some((f) => f.linea === 'Materiales auxiliares') && t1solo.filas.length === 1)
check('B23 · filtro turno T1: auxiliares (T2) no entra', !t1solo.filas.some((f) => f.linea === 'Materiales auxiliares'))

const tRango = construirTablero(datos, { desde: '2026-11-10', hasta: '2026-11-11', turnos: ['T1', 'T2'] })
// rango ampliado: la toma 99 (día 11) es de la MISMA RQ/OP-1 → su fila
// sube a 109; VOLT/OP-2 sigue 7 en su propia fila (netos por OP).
check('B24 · rango ampliado: OP-1 = 109 (10 + 99 mismo día siguiente) y OP-2 = 7 separado',
  tRango.filas.some((f) => f.linea === 'Línea 2' && f.op === 'OP-1' && f.cantidad === 109) &&
  tRango.filas.some((f) => f.linea === 'Línea 2' && f.op === 'OP-2' && f.cantidad === 7))

const tRqBorrada = construirTablero(
  { rqs, items, tomas: [{ ...tomaDe('2026-11-10T15:00:00Z'), rqId: 'rq-eliminada' }], vencimientos: new Map() },
  { desde: '2026-11-10', hasta: '2026-11-10', turnos: ['T1'] }
)
check('B25 · RQ eliminada → grupo (sin RQ) — su ítem (it-1) SÍ está confirmado',
  tRqBorrada.filas.some((f) => f.linea === '(sin RQ)'))

// ── B.3 Gate BIG MAGIC (pedido gerencia 2026-12-04) ───────────────────
// El tablero SOLO informa tomas de artículos con el check de confirmación
// (big_magic_at NOT NULL) — lo no confirmado no existe para el ERP.
check('B26 · excluye el artículo SIN check de Big Magic (AC-999, 50 UN)',
  !t.filas.some((f) => f.sku === 'AC-999'))
check('B27 · excluye la toma huérfana (ítem inexistente, 77 UN)',
  !t.filas.some((f) => f.sku === '000'))
check('B28 · tomasEnRango cuenta SOLO confirmadas = 6 (ni AC-999 ni huérfana)',
  t.tomasEnRango === 6)
check('B29 · totalGeneral = 19 (sin los no confirmados)', t.totalGeneral === 19)
const tBmRango = construirTablero(datos, { desde: '2026-11-09', hasta: '2026-11-11', turnos: ['T1', 'T2'] })
check('B30 · rango ampliado con el gate: OP-1 = 109 y OP-2 = 7 (por OP, nunca 116 en una fila)',
  tBmRango.filas.some((f) => f.linea === 'Línea 2' && f.op === 'OP-1' && f.cantidad === 109) &&
  tBmRango.filas.some((f) => f.linea === 'Línea 2' && f.op === 'OP-2' && f.cantidad === 7))

// ── B.4 Varias RQs de la MISMA OP SÍ se suman en una fila ─────────────
const rqFix = (id, op) => ({ ...rqs[0], id, numeroRq: id, ordenProduccion: op })
const itFix = (id, rqId) => ({ ...items[0], id, rqId, bigMagicAt: '2026-11-10T14:00:00Z', bigMagicPor: 'Germán' })
const tMerge = construirTablero(
  { rqs: [rqFix('rq-a', 'OP-9'), rqFix('rq-b', 'OP-9')],
    items: [itFix('it-a', 'rq-a'), itFix('it-b', 'rq-b')],
    tomas: [
      { ...tomaDe('2026-11-10T15:00:00Z'), rqId: 'rq-a', itemId: 'it-a', cantidad: 3 },
      { ...tomaDe('2026-11-10T16:00:00Z'), rqId: 'rq-b', itemId: 'it-b', cantidad: 4 },
    ],
    vencimientos: new Map() },
  { desde: '2026-11-10', hasta: '2026-11-10', turnos: ['T1'] }
)
check('B31 · dos RQs de la MISMA OP → UNA fila (misma OP sí se suma)', tMerge.filas.length === 1 && tMerge.filas[0].cantidad === 7 && tMerge.filas[0].op === 'OP-9')

// ── B.5 Parciales REVISADOS (pedido del almacén 2026-12-08 — asas de la
// RQ 0000200055: 10,000 atendidos y revisados con 6,000 pendientes) ─────
// Ítems aún SIN Big Magic informan sus salidas con el check «Revisado».
const rqAsas = { ...rqs[0], id: 'rq-asas', numeroRq: '0000200055', ordenProduccion: 'OP-14', productoDescripcion: 'CELDO AGUA 7000 ML 2 PACK', linea: 'LINEA 14' }
const itAsas = { ...items[0], id: 'it-asas', rqId: 'rq-asas', codigo: '595', descripcion: 'ASAS PARA BOTELLÓN 7 LITROS (A)', cantidad: 16000, cantidadAtendida: 10000, bigMagicAt: '', bigMagicPor: '' }
const tParcial = construirTablero(
  { rqs: [rqAsas], items: [itAsas],
    tomas: [
      // 10,000 REVISADOS por el supervisor → ENTRA sin Big Magic
      { ...tomaDe('2026-11-10T15:00:00Z'), rqId: 'rq-asas', itemId: 'it-asas', codigo: '595', cantidad: 10000, revisado: true, revisadoPor: 'Germán' },
      // 6,000 AÚN sin revisar → NO cuenta (el ítem no tiene Big Magic)
      { ...tomaDe('2026-11-10T16:00:00Z'), rqId: 'rq-asas', itemId: 'it-asas', codigo: '595', cantidad: 6000 },
    ],
    vencimientos: new Map() },
  { desde: '2026-11-10', hasta: '2026-11-10', turnos: ['T1'] }
)
check('B32 · parcial revisado ENTRA sin Big Magic (asas 10,000)', tParcial.filas.length === 1 && tParcial.filas[0].cantidad === 10000)
check('B33 · la salida SIN revisar del mismo ítem no cuenta (solo 1 toma)', tParcial.filas[0].numTomas === 1)
check('B36 · hoja 2 «Por RQ» traza el parcial revisado (10,000 en 0000200055)', tParcial.filasPorRq.length === 1 && tParcial.filasPorRq[0].cantidad === 10000 && tParcial.filasPorRq[0].rqNumero === '0000200055')
// La reversa de una revisada resta (material devuelto nunca se informa).
const tRevAsas = construirTablero(
  { rqs: [rqAsas], items: [itAsas],
    tomas: [
      { ...tomaDe('2026-11-10T15:00:00Z'), rqId: 'rq-asas', itemId: 'it-asas', codigo: '595', cantidad: 10000, revisado: true },
      { ...tomaDe('2026-11-10T16:30:00Z'), rqId: 'rq-asas', itemId: 'it-asas', codigo: '595', cantidad: -10000, origen: 'reversa' },
    ],
    vencimientos: new Map() },
  { desde: '2026-11-10', hasta: '2026-11-10', turnos: ['T1'] }
)
check('B34 · reversa de la revisada resta (neto 0)', tRevAsas.filas.length === 1 && tRevAsas.filas[0].cantidad === 0)
// Sin NINGUNA revisada → nada entra (ni salidas ni reversas sueltas).
const tSinRev = construirTablero(
  { rqs: [rqAsas], items: [itAsas],
    tomas: [
      { ...tomaDe('2026-11-10T15:00:00Z'), rqId: 'rq-asas', itemId: 'it-asas', codigo: '595', cantidad: 6000 },
      { ...tomaDe('2026-11-10T16:30:00Z'), rqId: 'rq-asas', itemId: 'it-asas', codigo: '595', cantidad: -6000, origen: 'reversa' },
    ],
    vencimientos: new Map() },
  { desde: '2026-11-10', hasta: '2026-11-10', turnos: ['T1'] }
)
check('B35 · ítem sin revisadas ni BM → nada entra (ni reversas sueltas)', tSinRev.filas.length === 0)

console.log(`— lineas+tablero: ${ok} checks —`)
if (process.exitCode) process.exit(1)
