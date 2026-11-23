/**
 * RACKLY — Tests del chunking de crearRecepciones (auditoría 2026-10-16 +
 * contrato C2 de la auditoría 2026-11-19).
 *
 * Ejecutar: bash scripts/run_all_tests.sh (suite CON_STUB — no toca red).
 *
 * Regresión 2026-10-16: crearRecepciones insertaba TODAS las filas en UNA
 * petición (30 artículos × 44 paletas = hasta 1.320 filas → riesgo
 * timeout/413, todo-o-nada). Ahora: chunks de 500.
 * C2 (2026-11-19): los chunks van por UPSERT DO NOTHING por uuid_sync — un
 * chunk ya insertado (reintento tras éxito parcial) se SALTA en vez de
 * abortar los restantes con 23505 (antes la guía quedaba sin sus últimas
 * paletas para siempre, bajo un mensaje que sonaba a éxito). El documento
 * SIEMPRE termina completo.
 */

process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://dummy.supabase.co'
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'dummy'
process.env.NEXT_PUBLIC_SUPABASE_SERVICE_ROLE_KEY = 'dummy'

const supabaseStub = require('@/lib/supabase/client')
const { crearRecepciones } = require('@/lib/rackly/modulos')

let passed = 0
let failed = 0

function check(name, cond, extra) {
  if (cond) { passed++; console.log(`  ✓ ${name}`) }
  else { failed++; console.error(`  ✗ ${name}${extra ? ' — ' + extra : ''}`) }
}

const USUARIO = { id: 'u1', nombre: 'Test', correo: 't@t.co' }

function items(n) {
  const out = []
  for (let i = 0; i < n; i++) {
    out.push({
      fecha: '2026-10-16',
      tipoDocumento: 'GUIA',
      numeroDocumento: `T-${i}`,
      proveedor: 'PROV',
      codigo: `C${String(i).padStart(4, '0')}`,
      descripcion: 'Desc',
      cantidad: 1,
      unidadMedida: 'KG',
      lote: '',
      placa: 'ABC-123',
      observaciones: '',
      uuidSync: `uuid-${String(i).padStart(6, '0')}`,
    })
  }
  return out
}

async function main() {
  console.log('— crearRecepciones chunking (contrato C2: upsert DO NOTHING por uuid_sync) —')

  // 1) 1.200 filas → 3 upserts (500/500/200), todos con el contrato C2
  supabaseStub.__clear()
  await crearRecepciones(items(1200), USUARIO)
  let calls = supabaseStub.__upsertCalls().filter((c) => c.table === 'recepcion_registros')
  const sizes = calls.map((c) => (Array.isArray(c.payload) ? c.payload.length : 1))
  check('1200 filas → 3 chunks', calls.length === 3, `obtuvo ${calls.length}: ${JSON.stringify(sizes)}`)
  check('tamaños 500/500/200', JSON.stringify(sizes) === '[500,500,200]', JSON.stringify(sizes))
  check('upsert DO NOTHING por uuid_sync en TODOS los chunks', calls.every((c) => c.opts?.onConflict === 'uuid_sync' && c.opts?.ignoreDuplicates === true), JSON.stringify(calls.map((c) => c.opts)))
  check('las filas llevan uuid_sync del cliente (idempotencia M-1)', (calls[0]?.payload ?? []).every((f) => typeof f.uuid_sync === 'string' && f.uuid_sync.startsWith('uuid-')))

  // 2) < 500 filas → 1 solo chunk
  supabaseStub.__clear()
  await crearRecepciones(items(120), USUARIO)
  calls = supabaseStub.__upsertCalls().filter((c) => c.table === 'recepcion_registros')
  check('120 filas → 1 chunk', calls.length === 1 && (calls[0]?.payload ?? []).length === 120, JSON.stringify(calls.map((c) => (c.payload ?? []).length)))

  // 3) error REAL en el chunk 2 se propaga (el usuario ve el fallo, jamás
  //    un éxito falso; los chunks ya enviados quedan — el reintento los salta)
  supabaseStub.__clear()
  supabaseStub.__setUpsertResult({ data: null, error: null })
  supabaseStub.__setUpsertResult({ data: null, error: { code: 'XX000', message: 'boom' } })
  let lanzo = false
  try { await crearRecepciones(items(1200), USUARIO) } catch { lanzo = true }
  calls = supabaseStub.__upsertCalls().filter((c) => c.table === 'recepcion_registros')
  check('error en chunk 2 se propaga', lanzo && calls.length === 2, `lanzamiento=${lanzo} chunks=${calls.length}`)

  // 4) C2: reintento tras éxito parcial — TODOS los chunks corren por upsert
  //    (los ya insertados los salta la BD) y el documento TERMINA COMPLETO.
  supabaseStub.__clear()
  await crearRecepciones(items(1200), USUARIO)
  calls = supabaseStub.__upsertCalls().filter((c) => c.table === 'recepcion_registros')
  check('reintento: los 3 chunks completan el documento (23505 ya no aborta)', calls.length === 3, String(calls.length))

  // 5) el 23505 ya NO tiene tratamiento especial: con ignoreDuplicates el
  //    skip lo hace la BD; un 23505 de OTRA restricción se propaga tal cual
  //    (honesto) en vez del aviso «duplicado» que ocultaba el fallo real.
  supabaseStub.__clear()
  supabaseStub.__setUpsertResult({ data: null, error: { code: '23505', message: 'dup' } })
  let cod = null
  try { await crearRecepciones(items(10), USUARIO) } catch (e) { cod = e.name }
  check('23505 ya no se enmascara como REGISTRO_DUPLICADO', cod !== 'REGISTRO_DUPLICADO', String(cod))

  console.log(`\n${passed} OK / ${failed} FALLOS`)
  process.exit(failed > 0 ? 1 : 0)
}

main().catch((e) => { console.error(e); process.exit(1) })
