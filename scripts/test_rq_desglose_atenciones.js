#!/usr/bin/env node
/**
 * RACKLY — Desglosable «Ver atenciones» por artículo + hoja Excel
 * «Movimiento por artículo».
 *
 * Feature (solicitud del usuario, módulo Atención): debajo de cada material
 * en RqDetalle, un acordeón SOLO LECTURA con cada atención del ledger
 * (fecha/hora Lima, cantidad con signo — REVERSA —, usuario, origen,
 * ubicación, turno). El Excel del dashboard gana la hoja «Movimiento por
 * artículo» con el mismo desglose; el tablero NO cambia.
 *
 * Suite PURA: fechaHoraLima (formato.ts), contarTomasPorItemFilas
 * (rq-atencion.ts) y filasHojaMovimiento (atencion-excel.ts) — sin red.
 * El render (RqDesgloseAtenciones.tsx) y la carga on demand quedan cubiertos
 * por tsc/eslint/build y la verificación en producción (version.json).
 */
const { fechaHoraLima } = require('../src/lib/rackly/formato')
const { contarTomasPorItemFilas } = require('../src/lib/rackly/rq-atencion')
const { filasHojaMovimiento } = require('../src/lib/rackly/atencion-excel')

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
// 1) fechaHoraLima — SIEMPRE America/Lima (dd/mm/aaaa + hh:mm h23)
// ═══════════════════════════════════════════════════════════════════

let r = fechaHoraLima('2026-12-05T04:30:00Z')
check('UTC 04:30 → día ANTERIOR en Lima (UTC−5)', r.fecha === '04/12/2026' && r.hora === '23:30')
r = fechaHoraLima('2026-12-05T05:00:00Z')
check('medianoche Lima = 00:00 (hourCycle h23, nunca 24:00)', r.fecha === '05/12/2026' && r.hora === '00:00')
r = fechaHoraLima('2026-12-05T16:05:00Z')
check('hora de la tarde Lima (11:05)', r.fecha === '05/12/2026' && r.hora === '11:05')
check('vacío → campos vacíos', fechaHoraLima('').fecha === '' && fechaHoraLima('').hora === '')
check('basura → campos vacíos (sin crash)', fechaHoraLima('no-es-fecha').fecha === '')

// ═══════════════════════════════════════════════════════════════════
// 2) contarTomasPorItemFilas — etiqueta «Ver atenciones (N)»
// ═══════════════════════════════════════════════════════════════════

const conteo = contarTomasPorItemFilas([
  { item_id: 'a' },
  { item_id: 'a' },
  { item_id: ' b ' }, // con espacios: se sanea
  { item_id: null }, // filas sin ítem no cuentan
  { item_id: '' },
  {}, // undefined
])
check('agrupa por item_id (a:2)', conteo.get('a') === 2)
check('sanear + contar (b:1)', conteo.get('b') === 1)
check('filas nulas/vacías ignoradas (tamaño 2)', conteo.size === 2)
check('sin filas → mapa vacío', contarTomasPorItemFilas([]).size === 0)

// ═══════════════════════════════════════════════════════════════════
// 3) filasHojaMovimiento — orden RQ→artículo→hora + REVERSA con signo
// ═══════════════════════════════════════════════════════════════════

const rqs = [
  { id: 'r1', numeroRq: '0000199452', linea: 'Línea 1' },
  { id: 'r2', numeroRq: '0000199460', linea: 'Línea 2' },
]
const items = [
  { id: 'i1', rqId: 'r1', codigo: '43686', descripcion: 'TAPA PET 1881', unidad: 'UN' },
  { id: 'i2', rqId: 'r1', codigo: '20721', descripcion: 'BASE PASTILLERO', unidad: 'UN' },
  { id: 'i3', rqId: 'r2', codigo: '56555', descripcion: 'ETIQUETA', unidad: 'UN' },
]
// Entrada DESORDENADA a propósito (la hoja debe ordenar sola):
const tomas = [
  { rqId: 'r1', itemId: 'i1', codigo: '43686', origen: 'reversa', cantidad: -5000, ubicacion: '', lote: '', usuarioNombre: 'Kevin Zapata', turno: 'T2', saldoResultante: null, creadoEn: '2026-12-05T17:30:00Z' },
  { rqId: 'r2', itemId: 'i3', codigo: '56555', origen: 'piso', cantidad: 10, ubicacion: 'Piso · A-Pos 3', lote: '', usuarioNombre: 'Ana Torres', turno: '', saldoResultante: null, creadoEn: '2026-12-05T14:00:00Z' },
  { rqId: 'r1', itemId: 'i1', codigo: '43686', origen: 'manual', cantidad: 140400, ubicacion: '', lote: '', usuarioNombre: 'Kevin Zapata', turno: '', saldoResultante: null, creadoEn: '2026-12-05T16:00:00Z' },
  { rqId: 'r1', itemId: 'i2', codigo: '20721', origen: 'racks', cantidad: 300, ubicacion: 'B6·T2·P4·Pos8', lote: '', usuarioNombre: 'Andy Ruiz', turno: '', saldoResultante: 1200, creadoEn: '2026-12-05T15:00:00Z' },
]
const filas = filasHojaMovimiento(rqs, items, tomas)

check('una fila por toma (4)', filas.length === 4)
check('orden: RQ → artículo → hora', filas[0]['Código'] === '20721' && filas[1]['Código'] === '43686' && filas[1]['Hora'] < filas[2]['Hora'] && filas[3]['Código'] === '56555')
check('fecha/hora Lima separadas (15:00Z → 10:00)', filas[0]['Fecha'] === '05/12/2026' && filas[0]['Hora'] === '10:00')
check('cantidad SIN signo raro: 140400 directo', filas[1]['Cantidad'] === 140400)
check('REVERSA: tipo + cantidad negativa', filas[2]['Tipo'] === 'REVERSA' && filas[2]['Cantidad'] === -5000)
check('turno del ledger manda (T2)', filas[2]['Turno salida'] === 'T2')
check('turno vacío → derivado de la hora Lima', ['T1', 'T2'].includes(filas[3]['Turno salida']))
check('usuario y origen presentes', filas[0]['Atendió'] === 'Andy Ruiz' && filas[0]['Origen'] === 'racks')
check('descripción vía item_id (no código)', filas[1]['Descripción'] === 'TAPA PET 1881' && filas[1]['Und'] === 'UN')
check('Nº correlativo 1..4', filas[0]['Nº'] === 1 && filas[3]['Nº'] === 4)

console.log(`── ${ok} checks OK${process.exitCode ? ' · CON FALLOS' : ''} ──`)
