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
  { linea: 'Línea 2', producto: 'SPORADE TROPICAL', sku: '118', descripcion: 'ÁCIDO CÍTRICO', cantidad: 10, numTomas: 4 },
  { linea: 'Línea 2', producto: 'VOLT ORIGINAL', sku: 'TAU', descripcion: 'TAURINA', cantidad: 7, numTomas: 1 },
  { linea: 'Materiales auxiliares', producto: 'MATERIALES AUXILIARES', sku: 'AC-101', descripcion: 'ALCALINO', cantidad: 2, numTomas: 1 },
]
const { tablaTablero, nombreArchivoTablero, filasHojaSalidas, mergesDeTablero } = require('../src/lib/rackly/atencion-excel')
const aoa = tablaTablero('2026-11-10', ['T1', 'T2'], filas)

check('A1 · título', aoa[0][0] === 'TABLERO DE ATENCIONES POR LÍNEA Y MATERIALES AUXILIARES')
check('A2 · fila 2 vacía + FECHA única (espacio final del modelo) + TURNO', aoa[1].length === 0 && aoa[2][0] === 'FECHA: 2026-11-10 ' && aoa[3][0] === 'TURNO: T1 · T2')
check('A3 · SIN línea «Salidas NETAS» y SIN «al …» de rango', !JSON.stringify(aoa.slice(0, 5)).includes('Salidas NETAS') && !String(aoa[2][0]).includes(' al '))
check('A4 · cabecera EXACTA del modelo en fila 6', JSON.stringify(aoa[5]) === JSON.stringify(['LINEA', 'PRODUCTO', 'CODIGO', 'DESCRIPCIÓN', 'CANTIDAD']))
check('A5 · grupos estilo pivot: LÍNEA y PRODUCTO solo en la primera fila', aoa[6][0] === 'Línea 2' && aoa[6][1] === 'SPORADE TROPICAL' && aoa[6][2] === '118' && aoa[6][4] === 10 && aoa[7][0] === '' && aoa[7][1] === 'VOLT ORIGINAL' && aoa[7][4] === 7 && aoa[8][0] === 'Materiales auxiliares' && aoa[8][4] === 2)
check('A6 · SIN TOTAL GENERAL (el modelo no lo trae)', aoa.length === 9 && aoa.every((r) => String(r[0] ?? '') !== 'TOTAL GENERAL'))
check('A7 · sin filas → solo estructura (6 filas)', tablaTablero('2026-11-01', ['T1'], []).length === 6)
check('A8 · merges: título A1:E1 + col A del grupo Línea 2 (sin B, productos de 1 fila)', JSON.stringify(mergesDeTablero(filas)) === JSON.stringify([
  { s: { r: 0, c: 0 }, e: { r: 0, c: 4 } },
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
check('C2 · turno derivado 20:00 Lima → T2', salidas[1]['Turno salida'] === 'T2')
check('C3 · columna de la BD manda', salidas[2]['Turno salida'] === 'T1')
check('C4 · reversa marcada REVERSA', salidas[1].Tipo === 'REVERSA')
check('C5 · cantidad con signo (reversa −2)', salidas[1].Cantidad === -2)

console.log(`— excel tablero: ${ok} checks —`)
if (process.exitCode) process.exit(1)
