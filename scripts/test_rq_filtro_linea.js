#!/usr/bin/env node
/**
 * RACKLY — Filtro por LÍNEA del panel Atención (solicitud del usuario
 * 2026-12-05: «ya existen filtros por turno, fecha, estados, colócale otro
 * que sea por líneas»).
 *
 * El problema real: la columna linea es TEXTO LIBRE (OCR de la hoja física)
 * y la BD auditada tiene ~90 variantes («Jarabe»/«JARABES», «Línea 2»/
 * «LINEA 2»/«LINEA L2», «LINEL 13», «LINE4 13», «2% LINEAL 13», «L1»,
 * «(SIDEL NUEVA)»…). El filtro agrupa TODAS bajo la etiqueta canónica y el
 * server filtra por los valores CRUDOS (.in) — paginación y conteos exactos.
 *
 * Suite PURA: claveLineaFiltro + construirOpcionesLinea (lineas.ts) y
 * coincideFiltroRal (atencion-unificada.ts) — sin red.
 */
const {
  claveLineaFiltro,
  construirOpcionesLinea,
  LINEA_SIN_VALOR,
} = require('../src/lib/rackly/lineas')
const { coincideFiltroRal } = require('../src/lib/rackly/atencion-unificada')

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

// ═══════════════════════════════════════════════════════════════════
// 1) claveLineaFiltro — TODAS las variantes caen en su grupo canónico
// ═══════════════════════════════════════════════════════════════════

const L13 = ['Línea 13', 'LINEA 13', 'LINEL 13', 'LINEAL 13', 'LINE 13', 'LINE4 13', 'LINEA L13', '2% LINEAL 13', '24 LINEA 13 (HF)']
for (const v of L13) check(`«${v}» → Línea 13`, claveLineaFiltro(v) === 'Línea 13')

const casos = [
  ['Línea 2', 'Línea 2'],
  ['LINEA 2', 'Línea 2'],
  ['*% LINEA 2 (SIDEL NUEVA)', 'Línea 2'],
  ['LINEA 2 (SIDEL NUEVA)', 'Línea 2'],
  ['0 LINEA 8', 'Línea 8'],
  ['LINES 8', 'Línea 8'],
  ['6BB LINEL 10', 'Línea 10'],
  ['O LINEA 4 (HF)', 'Línea 4'],
  ['LINEA L1', 'Línea 1'],
  ['LINEA L4', 'Línea 4'],
  ['LINEA L8', 'Línea 8'],
  ['L1', 'Línea 1'],
  ['L2 SUSTITUTO', 'Línea 2'],
  ['LNEA 7', 'Línea 7'],
  ['LINEA 7?', 'Línea 7'],
  ['LINEA14', 'Línea 14'],
  ['4 LINEA 14', 'Línea 14'],
  ['LINEA 19', 'Línea 19'],
  ['LINEA 3 (GSPAK]', 'Línea 3'],
  ['LINEA 3 (GSPAK)', 'Línea 3'],
  ['LINEA 1 (INDONESIA)', 'Línea 1'],
  ['LINEA 9', 'Línea 9'],
  ['LINER9', 'Línea 9'],
  ['Jarabe', 'Jarabe'],
  ['JARABES', 'Jarabe'],
  ['JARABE DE VOLT', 'Jarabe'],
  ['JARABE DE PULP', 'Jarabe'],
  ['TANQUES DE JARABE GASEOSA', 'Jarabe'],
  ['JARABE- TANQUES DE NECTAR', 'Jarabe'],
  ['JARABES SP TROPICAL.', 'Jarabe'],
  ['Materiales auxiliares', 'Materiales auxiliares'],
  ['TANQUES DE NECTAR', 'Tanques de néctar'],
  ['TANQUE DE ISOTONICAS', 'Tanques de isotónicas'],
  ['TANQUES DE ISOTONICAS', 'Tanques de isotónicas'],
  ['0 TANQUE DE ISOTONICAS', 'Tanques de isotónicas'],
  ['TANQUES DE AZUCAR LIQUIDA', 'Tanques de azúcar líquida'],
  ['SALA DE AZUCAR', 'Sala de azúcar'],
  ['', LINEA_SIN_VALOR],
]
for (const [v, esperado] of casos) check(`«${v || '(vacío)'}» → ${esperado}`, claveLineaFiltro(v) === esperado)

check('sin mapeo confiable → tal cual (no se adivina)', claveLineaFiltro('D4 MATERIA PRIMA E INSUMOS') === 'D4 MATERIA PRIMA E INSUMOS')

// ═══════════════════════════════════════════════════════════════════
// 2) construirOpcionesLinea — agrupa, cuenta, ordena y expone los crudos
// ═══════════════════════════════════════════════════════════════════

const valores = [
  'Línea 13', 'LINEA 13', 'LINEL 13', 'LINEAL 13', // → Línea 13 (4)
  'Jarabe', 'JARABES', 'TANQUES DE JARABE GASEOSA', // → Jarabe (3)
  'Línea 1', 'LINEA 1 (INDONESIA)', 'L1', // → Línea 1 (3)
  'TANQUES DE NECTAR', 'TANQUES DE NECTAR', // → Tanques de néctar (2)
  'TANQUES DE AZUCAR LIQUIDA', '0 TANQUE DE ISOTONICAS', // → ocultos (2026-12-07)
  '', '', null, undefined, // → (sin línea) (4)
]
const ops = construirOpcionesLinea(valores)
const op = (c) => ops.find((o) => o.clave === c)

// 2026-12-07 (pedido del usuario): «borra todos los seleccionado de la
// lista desplegable» — Tanques de… y (sin línea) NO se ofrecen.
check('opciones visibles = 3 (ocultas excluidas)', ops.length === 3)
check('«Línea 13» junta 4 crudos', op('Línea 13').n === 4 && op('Línea 13').raws.length === 4)
check('«Jarabe» junta 3 crudos', op('Jarabe').n === 3)
check('«Tanques de néctar» NO aparece en el desplegable', op('Tanques de néctar') === undefined)
check('«Tanques de azúcar líquida» NO aparece', op('Tanques de azúcar líquida') === undefined)
check('«Tanques de isotónicas» NO aparece', op('Tanques de isotónicas') === undefined)
check('«(sin línea)» NO aparece', op(LINEA_SIN_VALOR) === undefined)
check('sin duplicados en raws', new Set(op('Línea 13').raws).size === 4)

const claves = ops.map((o) => o.clave)
check('canónicas primero, orden numérico', claves.indexOf('Línea 1') < claves.indexOf('Línea 13') && claves.indexOf('Línea 13') < claves.indexOf('Jarabe'))
check('última opción = Jarabe (las ocultas ya no cierran la lista)', claves[claves.length - 1] === 'Jarabe')

// ═══════════════════════════════════════════════════════════════════
// 3) coincideFiltroRal — el RAL se filtra por la MISMA clave agrupada
// ═══════════════════════════════════════════════════════════════════

const ral = (linea) => ({
  id: 'r1', documento: '000000123', transaccion: '', areaSolicitante: '',
  solicitante: '', aprobadoPor: '', almacen: '', linea, textoItems: '',
  fecha: '2026-12-05', estado: 'Atendido', turno: 'T1',
})
const fL13 = { busqueda: '', estado: 'todos', fecha: '', turno: 'todos', linea: 'Línea 13' }
check('RAL «LINEAL 13» pasa con filtro «Línea 13»', coincideFiltroRal(ral('LINEAL 13'), fL13) === true)
check('RAL «Jarabe» NO pasa con «Línea 13»', coincideFiltroRal(ral('JARABES'), fL13) === false)
check('sin filtro de línea pasa todo', coincideFiltroRal(ral('Jarabe'), { ...fL13, linea: '' }) === true)
check('«todos» = sin filtro', coincideFiltroRal(ral('L1'), { ...fL13, linea: 'todos' }) === true)
check('componible con estado', coincideFiltroRal(ral('LINEAL 13'), { ...fL13, estado: 'Pendiente' }) === false)
check('componible con fecha', coincideFiltroRal(ral('LINEAL 13'), { ...fL13, fecha: '2026-12-04' }) === false)

console.log(`── ${ok} checks OK${process.exitCode ? ' · CON FALLOS' : ''} ──`)
