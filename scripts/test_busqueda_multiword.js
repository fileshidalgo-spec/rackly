#!/usr/bin/env node
/**
 * RACKLY — Auditoría 2026-11-23 · Búsqueda multi-palabra unificada.
 * Reproduce el fallo reportado por el usuario: en Stock (Racks) «LAMINA»
 * encontraba resultados pero «LAMINA DECORADA» no encontraba NADA (searchCatalogo
 * eliminaba los espacios con normalizarClave y buscaba «LAMINADECORADA» como una
 * subcadena). Fija el contrato: helper único coincideBusqueda() — búsqueda AND
 * por palabras, cualquier orden, sin contigüidad — usado por los 8 buscadores
 * (Stock/Catálogo/FEFO racks/FEFO pisos/sectores pisos/Tránsito/Atención/autocompletes).
 * Sin red: dataClient se sustituye por un fake determinista.
 * Ejecutada por scripts/run_all_tests.sh (esbuild → node).
 */
process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://dummy.supabase.co'
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'dummy'
const assert = require('assert')
const { dataClient } = require('@/lib/supabase/client')
const { palabrasDe, coincideBusqueda } = require('@/lib/rackly/busqueda.ts')
const { searchCatalogo, fetchCatalogo } = require('@/lib/rackly/catalogo.ts')

let ok = 0
function check(nombre, cond) {
  if (!cond) { console.error(`✗ ${nombre}`); process.exitCode = 1 }
  else { ok++; console.log(`✓ ${nombre}`) }
}

// ── 1) Helper puro ─────────────────────────────────────────────────────────
check('palabrasDe divide y normaliza', JSON.stringify(palabrasDe('  lámina   cielo ')) === JSON.stringify(['LÁMINA', 'CIELO']))
check('palabrasDe consulta vacía → []', JSON.stringify(palabrasDe('   ')) === JSON.stringify([]))
const DESC = 'LAMINA DECORADA AGUA CIELO 1000 ML PQX 6'
check('coincideBusqueda: 2 palabras contiguas (caso del usuario)', coincideBusqueda(DESC, 'LAMINA DECORADA'))
check('coincideBusqueda: palabras NO contiguas y en orden inverso', coincideBusqueda(DESC, 'CIELO DECORADA'))
check('coincideBusqueda: palabra+código', coincideBusqueda([DESC, '57260'], 'DECORADA 57260'))
check('coincideBusqueda: AND estricto (palabra ausente falla)', !coincideBusqueda(DESC, 'LAMINA FANTASMA'))
check('coincideBusqueda: consulta vacía = sin filtro', coincideBusqueda(DESC, '   '))
check('coincideBusqueda: null/undefined no rompen (respaldo \'\')', coincideBusqueda([null, undefined, DESC], 'CIELO'))

// ── 2) searchCatalogo con catálogo sembrado por fake ───────────────────────
const FILAS = [
  { codigo: '57260', un: 'KG', descripcion: 'LAMINA DECORADA AGUA CIELO 1000 ML PQX 6', stock_big_magic: '3764.4' },
  { codigo: '54271', un: 'KG', descripcion: 'LAMINA DECORADA AGUA CIELO 2500 ML PQX 6', stock_big_magic: '1666.5' },
  { codigo: '15240', un: 'KG', descripcion: 'LAMINA TERMOCONTRAIBLE 225 MM X 1.3 MM', stock_big_magic: '1347.21' },
  { codigo: '41127', un: 'KG', descripcion: 'LAMINA AGUA CIELO 625 SIN GAS - SIX PACK', stock_big_magic: '0' },
]
let llamadasRange = 0
dataClient.from = (tabla) => {
  const b = {
    select() { return b },
    order() { return b },
    range() { llamadasRange++; return Promise.resolve({ data: FILAS, error: null }) },
  }
  return b
}

async function main() {
  const cat = await fetchCatalogo()
  check('fake sembró el catálogo (4 filas)', cat.length === 4 && llamadasRange === 1)

  // EL CASO DEL USUARIO: antes devolvía [] — ahora encuentra.
  const dos = searchCatalogo('LAMINA DECORADA')
  check('searchCatalogo(«LAMINA DECORADA») encuentra resultados (antes: [])', dos.length >= 2)
  check('…y contiene el 57260 del caso real', dos.some((i) => i.codigo === '57260'))

  check('searchCatalogo(«CIELO DECORADA») orden libre no contiguo', searchCatalogo('CIELO DECORADA').some((i) => i.codigo === '57260'))
  check('searchCatalogo(«DECORADA 57260») palabra+código', searchCatalogo('DECORADA 57260').some((i) => i.codigo === '57260'))

  // Comportamiento histórico de UNA palabra intacto:
  const una = searchCatalogo('LAMINA')
  check('searchCatalogo(«LAMINA») 1 palabra igual que siempre (4 filas)', una.length === 4)
  check('…y sigue en orden de catálogo (57260 primero del bloque desc)', una[0].codigo === '57260')

  // Código: exacto > prefijo > parcial (prioridad intacta)
  const exacto = searchCatalogo('57260')
  check('searchCatalogo(«57260») exacto primero', exacto[0].codigo === '57260')
  const prefijo = searchCatalogo('5726')
  check('searchCatalogo(«5726») por prefijo de código', prefijo.some((i) => i.codigo === '57260'))
  check('searchCatalogo(««») → []', searchCatalogo('').length === 0)
  check('searchCatalogo(«ZZZNADA») → []', searchCatalogo('ZZZNADA').length === 0)
  check('searchCatalogo(«FANTASMA LAMINA») → [] (AND estricto)', searchCatalogo('FANTASMA LAMINA').length === 0)

  // Límite de resultados intacto:
  check('limit=2 respeta el corte', searchCatalogo('LAMINA', 2).length === 2)

  console.log(`\n═══ RESULTADO: ${ok} checks OK ═══`)
  if (process.exitCode) { console.error('═══ SUITE FALLIDA ═══'); process.exit(1) }
}

main().catch((e) => { console.error('✗ error inesperado:', e); process.exit(1) })
