#!/usr/bin/env node
/**
 * RACKLY — 2026-11-23 (1.1) · Sectores visibles en el panel cruzado «Stock en Piso».
 * Reproduce el pedido del usuario: en Racks → Stock, el panel «Stock en Piso»
 * mostraba ubicaciones («B-Pos 1») SIN el sector — el dato SÍ llegaba
 * (stockPisoPorCodigos setea sector_nombre) y PisoStockTab/FefoPisoTab sí lo
 * mostraban, pero CrossModuleStock lo renderizaba con `hidden sm:inline`,
 * que lo oculta en móviles (< 640px). Fija el contrato: el sector se muestra
 * SIEMPRE (Badge, ambas variantes claro/oscuro) junto a cada ubicación.
 * Verificación por fuente (el core de datos ya está cubierto por las suites
 * test_piso_*). Ejecutada por scripts/run_all_tests.sh (esbuild → node).
 */
process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://dummy.supabase.co'
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'dummy'
const assert = require('assert')
const fs = require('fs')
const path = require('path')

let ok = 0
function check(nombre, cond) {
  if (!cond) { console.error(`✗ ${nombre}`); process.exitCode = 1 }
  else { ok++; console.log(`✓ ${nombre}`) }
}

function leer(rel) {
  // El bundle corre desde scripts/.testbuild/ pero con cwd = raíz del repo
  // (run_all_tests.sh hace cd al root) — resolver desde process.cwd().
  return fs.readFileSync(path.join(process.cwd(), rel), 'utf8')
}

// ── 1) Capa de datos: el sector llega desde el núcleo compartido ──────────
const cruce = leer('src/lib/rackly/cruce.ts')
check('cruce.ts delega en stockPisoPorCodigos (núcleo único con Piso)', /return\s+stockPisoPorCodigos\(\[codigo\]\)/.test(cruce))
check('cruce.ts no reconstruye filas propias (delegación directa, sin pérdida de sector_nombre)', !/sector_nombre/.test(cruce.replace(/@\/lib\/piso\/api/, '')))

const api = leer('src/lib/piso/api.ts')
check('núcleo piso/api setea sector_nombre desde piso_sectores', api.includes("sector_nombre: secInfo?.nombre ?? ''"))
check('StockPisoItem declara sector_nombre', /sector_nombre:\s*string/.test(api))

// ── 2) UI: el sector SIEMPRE visible en el panel cruzado ──────────────────
const cms = leer('src/components/rackly/CrossModuleStock.tsx')
const fragSector = cms.slice(cms.indexOf('r.sector_nombre && ('))
check('CrossModuleStock renderiza sector_nombre como Badge', fragSector.slice(0, 400).includes('<Badge'))
check('el Badge de sector NO lleva hidden (fallo original: hidden sm:inline en móvil)', !/hidden\s+sm:inline/.test(fragSector.slice(0, 600)))
check('variante OSCURA con color propio (border-slate-600 text-slate-500)', fragSector.slice(0, 600).includes("oscuro ? 'border-slate-600 text-slate-500'"))
check('variante CLARA con color propio (muted)', fragSector.slice(0, 600).includes("'border-muted-foreground/30 text-muted-foreground'"))
check('nombres largos no rompen la fila (truncate + max-w)', /max-w-\[10rem\] truncate/.test(fragSector.slice(0, 600)))
check('tooltip con el sector completo', fragSector.slice(0, 600).includes('title={`Sector: ${r.sector_nombre}`}'))

// ── 3) Sin regresiones: las demás pestañas siguen mostrando el sector ─────
const pstock = leer('src/components/rackly/piso/PisoStockTab.tsx')
check('PisoStockTab sigue mostrando sector (Badge)', pstock.includes('{r.sector_nombre && ('))
const fefo = leer('src/components/rackly/piso/FefoPisoTab.tsx')
check('FefoPisoTab sigue mostrando sector (Badge + columna tabla)', fefo.includes('{item.sector_nombre && (') && fefo.includes('{item.sector_nombre ||'))
const nav = leer('src/lib/piso/navegacion.ts')
check('deep-link a Sectores intacto (targetDesdeStockItem sigue exportado)', nav.includes('targetDesdeStockItem'))

console.log(`\n═══ RESULTADO: ${ok} checks OK ═══`)
if (process.exitCode) { console.error('═══ SUITE FALLIDA ═══'); process.exit(1) }
