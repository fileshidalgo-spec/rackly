#!/usr/bin/env node
/**
 * RACKLY — 2026-12-02 · Excel del reporte: filtro rango+turno, vencimientos
 * por producto en las hojas y unidades sin decimales.
 *
 *   A. filtrarDatosReporte: RQs por fecha+turno e ítems/tomas reducidos a
 *      esas RQs (las 5 hojas cuadran entre sí); turno del sistema con
 *      fallback a la hoja física.
 *   B. kpisAtencion: unidadesPedidas/unidadesAtendidas REDONDEADAS a
 *      entero (el KPI mostraba 352210447.19680005).
 *   C. filasHojaMateriales / filasHojaSalidas: columnas «F. vencimiento»
 *      (fecha_vencimiento del ítem) y «Sin venc.».
 */
const stub = require('../scripts/stubs/supabase_client_stub.js')
const { filtrarDatosReporte, kpisAtencion } = require('../src/lib/rackly/atencion-reporte')
const { filasHojaMateriales, filasHojaSalidas } = require('../src/lib/rackly/atencion-excel')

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

const rqs = [
  { id: 'rq1', fecha: '2026-11-30', turno: 'T2', turnoRq: '', linea: 'Línea 1' },
  { id: 'rq2', fecha: '2026-12-01', turno: 'T1', turnoRq: 'T1', linea: 'Línea 2' },
  { id: 'rq3', fecha: '2026-12-02', turno: '', turnoRq: 'T2', linea: 'Jarabe' }, // histórico: fallback hoja
  { id: 'rq4', fecha: '2026-12-03', turno: 'T1', turnoRq: '', linea: 'Línea 4' }, // fuera del rango
]
const items = [
  { id: 'i1', rqId: 'rq1', codigo: '118', cantidad: 10.5, cantidadAtendida: 10.5, fechaVencimiento: '2027-06-30', sinVencimiento: false },
  { id: 'i2', rqId: 'rq2', codigo: '15932', cantidad: 1250, cantidadAtendida: 1249.7, fechaVencimiento: '', sinVencimiento: true },
  { id: 'i3', rqId: 'rq3', codigo: '33287', cantidad: 25, cantidadAtendida: 25, fechaVencimiento: '2026-12-15', sinVencimiento: false },
  { id: 'i4', rqId: 'rq4', codigo: '99999', cantidad: 3, cantidadAtendida: 0, fechaVencimiento: '', sinVencimiento: false },
]
const tomas = [
  { rqId: 'rq1', itemId: 'i1', codigo: '118', cantidad: -10.5, turno: 'T2', creadoEn: '2026-11-30T15:00:00Z', lote: 'L1' },
  { rqId: 'rq2', itemId: 'i2', codigo: '15932', cantidad: 1249.7, turno: 'T1', creadoEn: '2026-12-01T15:00:00Z', lote: '' },
  { rqId: 'rq4', itemId: 'i4', codigo: '99999', cantidad: 3, turno: 'T1', creadoEn: '2026-12-03T15:00:00Z', lote: '' },
]
const datos = { rqs, items, tomas, vencimientos: new Map([['118|L1', '2027-06-30']]) }

// ── A. filtro rango+turno ─────────────────────────────────────────────
const rec = filtrarDatosReporte(datos, { desde: '2026-12-01', hasta: '2026-12-02', turnos: ['T1'] })
check('A1 · solo RQs del rango y del turno', rec.rqs.length === 1 && rec.rqs[0].id === 'rq2')
check('A2 · ítems y tomas reducidos a esas RQs (coherencia de hojas)', rec.items.length === 1 && rec.items[0].id === 'i2' && rec.tomas.length === 1 && rec.tomas[0].rqId === 'rq2')
const rec2 = filtrarDatosReporte(datos, { desde: '2026-12-01', hasta: '2026-12-02', turnos: ['T1', 'T2'] })
check('A3 · ambos turnos: rq2 (T1) + rq3 (histórico vía hoja física)', rec2.rqs.length === 2 && rec2.tomas.length === 1)
check('A4 · el mapa de vencimientos pasa intacto', rec2.vencimientos.get('118|L1') === '2027-06-30')

// ── B. unidades sin decimales ─────────────────────────────────────────
const todos = filtrarDatosReporte(datos, { desde: '2026-11-01', hasta: '2026-12-31', turnos: ['T1', 'T2'] })
const kpis = kpisAtencion(todos.rqs, todos.items)
check('B1 · unidades atendidas redondeada a entero', kpis.unidadesAtendidas === Math.round(kpis.unidadesAtendidas) && kpis.unidadesAtendidas === 1285)
check('B2 · unidades pedidas redondeada a entero', kpis.unidadesPedidas === Math.round(kpis.unidadesPedidas) && kpis.unidadesPedidas === 1289)

// ── C. vencimientos por producto en las hojas ─────────────────────────
const mats = filasHojaMateriales(todos.rqs, todos.items)
check('C1 · Materiales: F. vencimiento del ítem', mats[0]['F. vencimiento'] === '2027-06-30' && mats[1]['F. vencimiento'] === '')
check('C2 · Materiales: Sin venc. marcado SÍ solo donde aplica', mats[1]['Sin venc.'] === 'SÍ' && mats[0]['Sin venc.'] === '')
const sal = filasHojaSalidas(todos.rqs, todos.items, todos.tomas, todos.vencimientos)
check('C3 · Salidas: F. venc. ítem desde el ítem de la toma', sal[0]['F. venc. ítem'] === '2027-06-30')
check('C4 · Salidas: F. vencimiento (lote, movimientos) intacta', sal[0]['F. vencimiento'] === '2027-06-30')
check('C5 · Salidas: Sin venc. del ítem', sal[1]['Sin venc.'] === 'SÍ')

console.log(`— export filtro/vencimientos: ${ok} checks —`)
if (process.exitCode) process.exit(1)
