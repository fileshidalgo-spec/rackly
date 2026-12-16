#!/usr/bin/env node
/**
 * RACKLY — 2026-11-12 · EXCEL del TABLERO por línea + turno de la hoja
 * Salidas derivado (fix del ledger con turno vacío).
 *
 * Suite STUB (atencion-excel.ts importa atencion-reporte que toca
 * dataClient; el xlsx real queda --external y no se usa en las funciones
 * puras probadas aquí):
 * 2026-12-02: formato EXACTO al archivo modelo del usuario — UNA fecha +
 * TURNO, cabecera LINEA·PRODUCTO·CODIGO·DESCRIPCIÓN·CANTIDAD, grupos estilo
 * tabla dinámica (LÍNEA/PRODUCTO solo en la primera fila) con merges,
 * SIN «Salidas NETAS» y SIN TOTAL GENERAL.
 *   A. tablaTablero + mergesDeTablero (formato modelo).
 *   B. nombreArchivoTablero.
 *   D. raíz del «(sin RQ)»: eliminarRq borra el ledger + FK CASCADE.
 *   C. filasHojaSalidas: 'Turno salida' NUNCA vacío (columna o derivado
 *      de la hora Lima — 309 filas históricas venían con '').
 */
const fs = require('fs')
const stub = require('../scripts/stubs/supabase_client_stub.js')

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

// ── A. tablaTablero + mergesDeTablero (formato modelo 2026-12-02) ─────
const filas = [
  { linea: 'Línea 2', producto: 'SPORADE TROPICAL', op: '2026009001', sku: '118', descripcion: 'ÁCIDO CÍTRICO', cantidad: 10, numTomas: 4 },
  { linea: 'Línea 2', producto: 'VOLT ORIGINAL', op: '2026009002', sku: 'TAU', descripcion: 'TAURINA', cantidad: 7, numTomas: 1 },
  { linea: 'Materiales auxiliares', producto: 'MATERIALES AUXILIARES', op: '', sku: 'AC-101', descripcion: 'ALCALINO', cantidad: 2, numTomas: 1 },
]
const { tablaTablero, nombreArchivoTablero, filasHojaSalidas, mergesDeTablero } = require('../src/lib/rackly/atencion-excel')
const aoa = tablaTablero('2026-11-10', ['T1', 'T2'], filas)

check('A1 · título', aoa[0][0] === 'TABLERO DE ATENCIONES POR LÍNEA Y MATERIALES AUXILIARES')
check('A2 · fila 2 vacía + FECHA única (espacio final del modelo) + TURNO', aoa[1].length === 0 && aoa[2][0] === 'FECHA: 2026-11-10 ' && aoa[3][0] === 'TURNO: T1 · T2')
check('A3 · SIN línea «Salidas NETAS» y SIN «al …» de rango', !JSON.stringify(aoa.slice(0, 5)).includes('Salidas NETAS') && !String(aoa[2][0]).includes(' al '))
check('A4 · cabecera del modelo + columna OP (2026-12-07)', JSON.stringify(aoa[5]) === JSON.stringify(['LINEA', 'PRODUCTO', 'OP', 'CODIGO', 'DESCRIPCIÓN', 'CANTIDAD']))
check('A5 · grupos estilo pivot: LÍNEA y PRODUCTO solo en la primera fila + OP por fila', aoa[6][0] === 'Línea 2' && aoa[6][1] === 'SPORADE TROPICAL' && aoa[6][2] === '2026009001' && aoa[6][3] === '118' && aoa[6][5] === 10 && aoa[7][0] === '' && aoa[7][1] === 'VOLT ORIGINAL' && aoa[7][2] === '2026009002' && aoa[7][5] === 7 && aoa[8][0] === 'Materiales auxiliares' && aoa[8][5] === 2)
check('A6 · SIN TOTAL GENERAL (el modelo no lo trae)', aoa.length === 9 && aoa.every((r) => String(r[0] ?? '') !== 'TOTAL GENERAL'))
check('A7 · sin filas → solo estructura (6 filas)', tablaTablero('2026-11-01', ['T1'], []).length === 6)
check('A8 · merges: título A1:F1 + col A del grupo Línea 2 (sin B, productos de 1 fila)', JSON.stringify(mergesDeTablero(filas)) === JSON.stringify([
  { s: { r: 0, c: 0 }, e: { r: 0, c: 5 } },
  { s: { r: 6, c: 0 }, e: { r: 7, c: 0 } },
]))

// ── B. nombre ─────────────────────────────────────────────────────────
check('B1 · nombre del archivo con la fecha única dos veces', /^Tablero_Atenciones_Linea_2026-11-10_2026-11-10_\d{8}\.xlsx$/.test(nombreArchivoTablero('2026-11-10', '2026-11-10')))

// ── D. raíz del «(sin RQ)»: ledger muere con la RQ ────────────────────
const libRq = fs.readFileSync('src/lib/rackly/rq-atencion.ts', 'utf8')
const migFk = fs.readFileSync('supabase/migrations/20261202_fk_tomas_rq.sql', 'utf8')
check('D1 · eliminarRq borra el LEDGER rq_atencion_tomas', libRq.includes(".from('rq_atencion_tomas')") && libRq.includes(".eq('rq_id', id)"))
check('D2 · FK CASCADE rq_atencion_tomas→rq_atenciones en migración', migFk.includes('rq_atencion_tomas_rq_id_fkey') && migFk.includes('ON DELETE CASCADE'))

// ── C. filasHojaSalidas: turno derivado ───────────────────────────────
const rqs = [{ id: 'rq-1', fecha: '2026-11-10', numeroRq: '0000190001', ordenProduccion: '', productoCodigo: '', productoDescripcion: '', turno: 'T1', turnoRq: 'T1', linea: 'Línea 2', solicitante: 'U', estado: 'Atendido', notas: '', usuarioNombre: 'U', createdAt: '' }]
const items = [{ id: 'it-1', rqId: 'rq-1', orden: 0, codigo: '118', descripcion: 'ÁCIDO CÍTRICO', unidad: 'KG', cantidad: 10, cantidadAtendida: 10, usuarioAtencion: 'U', atendidoEn: '' }]
const venc = new Map()
const salidas = filasHojaSalidas(
  rqs,
  items,
  [
    // turno VACÍO (ledger histórico) → derivado de la hora Lima (10:00 → T1)
    { rqId: 'rq-1', itemId: 'it-1', codigo: '118', origen: 'manual', cantidad: 5, ubicacion: '', saldoResultante: null, lote: '', usuarioNombre: 'U', turno: '', creadoEn: '2026-11-10T15:00:00Z' },
    // turno VACÍO a las 20:00 Lima → T2 (reversa REAL: origen reversa, −2)
    { rqId: 'rq-1', itemId: 'it-1', codigo: '118', origen: 'reversa', cantidad: -2, ubicacion: '', saldoResultante: null, lote: '', usuarioNombre: 'U', turno: '', creadoEn: '2026-11-11T01:00:00Z' },
    // turno de la columna si vino
    { rqId: 'rq-1', itemId: 'it-1', codigo: '118', origen: 'manual', cantidad: 1, ubicacion: '', saldoResultante: null, lote: '', usuarioNombre: 'U', turno: 'T1', creadoEn: '2026-11-10T16:00:00Z' },
  ],
  venc
)
check('C1 · turno derivado 10:00 Lima → T1', salidas[0]['Turno salida'] === 'T1')
// 2026-12-16 (auditoría): la hoja define SU orden — cronológico ASC pese a
// que el fixture llega desordenado (el loader ahora entrega las tomas DESC
// para que el tope de 20k nunca recorte lo reciente).
check('C2 · hoja ordena CRONOLÓGICAMENTE (array llegaba desordenado): T1, T1, T2', salidas[1]['Turno salida'] === 'T1' && salidas[2]['Turno salida'] === 'T2')
check('C3 · columna de la BD manda', salidas[1]['Turno salida'] === 'T1')
check('C4 · reversa marcada REVERSA', salidas[2].Tipo === 'REVERSA')
check('C5 · cantidad con signo (reversa −2)', salidas[2].Cantidad === -2)

// ── E. construirTablero: filas POR OP (2026-12-07 «sumando desde otros RQ») ──
// El agrupado viejo (linea+sku con producto «dominante») fusionaba hasta 30
// RQs en una fila — inservible para cuadrar contra el ERP. Ahora el mismo
// código para OPs distintas va en filas SEPARADAS (con su OP).
const { construirTablero } = require('../src/lib/rackly/atencion-tablero')
const rqT = (id, op, num = '0000190001') => ({
  id, fecha: '2026-11-10', numeroRq: num, ordenProduccion: op,
  productoCodigo: '', productoDescripcion: 'SPORADE TROPICAL', turno: 'T1',
  turnoRq: 'T1', linea: 'Línea 2', solicitante: 'U', estado: 'Atendido',
  notas: '', usuarioNombre: 'U', createdAt: '',
})
const itT = (id, rqId, bm) => ({
  id, rqId, orden: 0, codigo: '118', descripcion: 'ÁCIDO CÍTRICO', unidad: 'KG',
  cantidad: 10, cantidadAtendida: 10, usuarioAtencion: 'U', atendidoEn: '',
  bigMagicAt: bm, bigMagicPor: bm ? 'U' : '',
})
const tomasT = [
  { rqId: 'rq-1', itemId: 'it-1', codigo: '118', origen: 'manual', cantidad: 6, ubicacion: '', saldoResultante: null, lote: '', usuarioNombre: 'U', turno: 'T1', creadoEn: '2026-11-10T15:00:00Z' },
  { rqId: 'rq-1', itemId: 'it-1', codigo: '118', origen: 'reversa', cantidad: -1, ubicacion: '', saldoResultante: null, lote: '', usuarioNombre: 'U', turno: 'T1', creadoEn: '2026-11-10T16:00:00Z' },
  { rqId: 'rq-2', itemId: 'it-2', codigo: '118', origen: 'manual', cantidad: 4, ubicacion: '', saldoResultante: null, lote: '', usuarioNombre: 'U', turno: 'T1', creadoEn: '2026-11-10T17:00:00Z' },
  { rqId: 'rq-3', itemId: 'it-3', codigo: '118', origen: 'manual', cantidad: 99, ubicacion: '', saldoResultante: null, lote: '', usuarioNombre: 'U', turno: 'T1', creadoEn: '2026-11-10T18:00:00Z' },
]
const tab = construirTablero(
  { rqs: [rqT('rq-1', '2026009001', '0000190001'), rqT('rq-2', '2026009002', '0000190002'), rqT('rq-3', '2026009003', '0000190003')],
    items: [itT('it-1', 'rq-1', 'x'), itT('it-2', 'rq-2', 'x'), itT('it-3', 'rq-3', '')],
    tomas: tomasT },
  { desde: '2026-11-10', hasta: '2026-11-10', turnos: ['T1'] }
)
check('E1 · mismo código, 2 OPs → 2 filas (NO se suman entre RQs)', tab.filas.length === 2)
check('E2 · cada fila con su OP', tab.filas[0].op === '2026009001' && tab.filas[1].op === '2026009002')
check('E3 · neto por OP (salida − reversa) sin mezclar', tab.filas[0].cantidad === 5 && tab.filas[1].cantidad === 4)
check('E4 · sin Big Magic NO entra (99 invisible)', !tab.filas.some((f) => f.cantidad === 99))
check('E5 · total general = suma de las filas por OP', tab.totalGeneral === 9)

// ── F. HOJA 2 «Por RQ» (2026-12-07 pedido del almacén): trazabilidad —
// «cada rq tienen un codigo 118… si en otro RQ hay otro 118 se pasa también
// a la suma» → el Excel trae una 2ª hoja con las cantidades POR Nº DE RQ.
const { tablaTableroPorRq, mergesTableroPorRq } = require('../src/lib/rackly/atencion-excel')
check('F1 · construirTablero también devuelve filasPorRq (2 RQ × código 118)', tab.filasPorRq.length === 2)
check('F2 · cada RQ con SU Nº y SU cantidad (0000190001: 5 · 0000190002: 4)', tab.filasPorRq[0].rqNumero === '0000190001' && tab.filasPorRq[0].cantidad === 5 && tab.filasPorRq[1].rqNumero === '0000190002' && tab.filasPorRq[1].cantidad === 4)
check('F3 · trazabilidad: cada fila de la hoja 1 = suma de sus RQs en la hoja 2', tab.filasPorRq.filter((f) => f.op === '2026009001').reduce((s, f) => s + f.cantidad, 0) === tab.filas[0].cantidad && tab.filasPorRq.filter((f) => f.op === '2026009002').reduce((s, f) => s + f.cantidad, 0) === tab.filas[1].cantidad)
check('F4 · sin Big Magic NO entra en la hoja Por RQ (99 invisible)', !tab.filasPorRq.some((f) => f.cantidad === 99))
check('F5 · ordenada POR CÓDIGO (código del Tablero = sus RQ juntas)', tab.filasPorRq[0].sku === '118' && tab.filasPorRq[1].sku === '118')
const aoaRq = tablaTableroPorRq('2026-11-10', ['T1'], tab.filasPorRq)
check('F6 · título + FECHA/TURNO + cabecera con columna RQ', aoaRq[0][0] === 'CANTIDADES POR NÚMERO DE RQ — TRAZABILIDAD DEL TABLERO' && aoaRq[2][0] === 'FECHA: 2026-11-10 ' && aoaRq[3][0] === 'TURNO: T1' && JSON.stringify(aoaRq[5]) === JSON.stringify(['LINEA', 'PRODUCTO', 'OP', 'RQ', 'CODIGO', 'DESCRIPCIÓN', 'CANTIDAD']))
check('F7 · filas PLANAS (todo el valor en cada fila, filtrables en Excel)', aoaRq.length === 8 && aoaRq[6].every((v) => v !== '') && aoaRq[6][3] === '0000190001' && aoaRq[6][6] === 5 && aoaRq[7][3] === '0000190002' && aoaRq[7][6] === 4)
check('F8 · merges SOLO título A1:G1', JSON.stringify(mergesTableroPorRq()) === JSON.stringify([{ s: { r: 0, c: 0 }, e: { r: 0, c: 6 } }]))
check('F9 · exportarExcelTablero pide filasPorRq (2 hojas: Tablero + Por RQ)', fs.readFileSync('src/lib/rackly/atencion-excel.ts', 'utf8').includes('filasPorRq: FilaTableroPorRq[]') && fs.readFileSync('src/lib/rackly/atencion-excel.ts', 'utf8').includes("book_append_sheet(wb, wsRq, 'Por RQ')"))

// ── G. RAL → «Materiales auxiliares» (2026-12-08 pedido del almacén):
// «en el archivo que se descarga de tablero por línea no me aparecen los
// datos de los RAL; debería jalarlo como materiales auxiliares que está
// en la lista de líneas». Los RAL (rals/ral_items) NO pasan por el ledger
// rq_atencion_tomas → el tablero los ignora. Ahora entran vía
// datos.salidasRal (cargarSalidasRalTablero) como UNA fila por ítem
// culminado: cantidad NETA, gate Big Magic de la CABECERA del RAL,
// OP = Nº de DOCUMENTO del RAL y turno del RAL (o derivado de la hora).
const tabG = construirTablero(
  {
    rqs: [], items: [], tomas: [],
    salidasRal: [
      { codigo: 'aux-9', descripcion: 'ALCALINO', cantidad: 4, atendidoEn: '2026-11-10T15:00:00Z', turno: 'T1', linea: 'Materiales auxiliares', documento: '8674', bigMagicOk: true },
      { codigo: 'aux-9', descripcion: 'ALCALINO', cantidad: 3, atendidoEn: '2026-11-10T16:00:00Z', turno: '', linea: 'auxiliares', documento: '8676', bigMagicOk: true },
      { codigo: 'aux-9', descripcion: 'ALCALINO', cantidad: 2, atendidoEn: '2026-11-10T17:00:00Z', turno: 'T1', linea: 'Materiales auxiliares', documento: '8677', bigMagicOk: false },
      { codigo: 'aux-9', descripcion: 'ALCALINO', cantidad: 1, atendidoEn: '2026-11-11T15:00:00Z', turno: 'T1', linea: 'Materiales auxiliares', documento: '8678', bigMagicOk: true },
    ],
  },
  { desde: '2026-11-10', hasta: '2026-11-10', turnos: ['T1'] }
)
check('G1 · RAL entra como «Materiales auxiliares» + producto MATERIALES AUXILIARES', tabG.filas.length === 2 && tabG.filas.every((f) => f.linea === 'Materiales auxiliares' && f.producto === 'MATERIALES AUXILIARES'))
check('G2 · OP de la fila = Nº de DOCUMENTO del RAL (8674 · 8676) — trazabilidad ERP', tabG.filas[0].op === '8674' && tabG.filas[1].op === '8676')
check('G3 · gate Big Magic de la cabecera: el RAL sin BM NO entra (8677 invisible)', !tabG.filas.some((f) => f.op === '8677'))
check('G4 · filtro de fecha Lima: la salida del 11/11 queda fuera (8678)', !tabG.filas.some((f) => f.op === '8678'))
check('G5 · línea variante «auxiliares» normaliza a la canónica', tabG.filas.every((f) => f.linea === 'Materiales auxiliares') && tabG.filasPorRq.every((f) => f.linea === 'Materiales auxiliares'))
check('G6 · hoja Por RQ: el documento del RAL hace de RQ (8674: 4 · 8676: 3)', tabG.filasPorRq.length === 2 && tabG.filasPorRq[0].rqNumero === '8674' && tabG.filasPorRq[0].cantidad === 4 && tabG.filasPorRq[1].rqNumero === '8676' && tabG.filasPorRq[1].cantidad === 3)
check('G7 · orden del tablero: Materiales auxiliares queda en su puesto canónico (tras las líneas 1-20)', claveOrden(tabG.filas[0].linea))
function claveOrden(l) { const { claveOrdenLinea } = require('../src/lib/rackly/lineas'); return claveOrdenLinea(l)[0] === 0 }
check('G8 · cargador RAL→tablero existe con gate/inner-join correctos', fs.readFileSync('src/lib/rackly/ral.ts', 'utf8').includes("ral:rals!inner(turno, linea, documento, big_magic_atendido)") && fs.readFileSync('src/lib/rackly/ral.ts', 'utf8').includes(".gt('cantidad_atendida', 0)"))

console.log(`— excel tablero: ${ok} checks —`)
if (process.exitCode) process.exit(1)
