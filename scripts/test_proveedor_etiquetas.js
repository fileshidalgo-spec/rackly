#!/usr/bin/env node
/**
 * RACKLY — 2026-11-26 (1.1) · PROVEEDOR en ingresos/devoluciones de ETIQUETAS.
 * Pedido del usuario: al ingresar o devolver etiquetas poder escoger proveedor
 * (Resistplast / Fibraprint / Otros) para identificarlo en la búsqueda de stock,
 * en RACKS y PISOS. Contrato fijado aquí:
 *  · requiereProveedor('ETIQUETA*') = true (antes ETIQUETA+LAMINA → false).
 *  · proveedoresDe(): etiquetas → PROVEEDORES_ETIQUETAS; film → PROVEEDORES_FILM.
 *  · Pisos: columna piso_movimiento_detalles.proveedor + RPC + form + stock.
 * Ejecutada por scripts/run_all_tests.sh (esbuild → node). Sin red.
 */
process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://dummy.supabase.co'
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'dummy'
const fs = require('fs')
const path = require('path')

let ok = 0
function check(nombre, cond) {
  if (!cond) { console.error(`✗ ${nombre}`); process.exitCode = 1 }
  else { ok++; console.log(`✓ ${nombre}`) }
}
function leer(rel) {
  // Bundle corre desde scripts/.testbuild/ con cwd = raíz del repo
  return fs.readFileSync(path.join(process.cwd(), rel), 'utf8')
}

// ── 1) Lógica compartida (Racks y Pisos usan lo mismo) ────────────────────
const { requiereProveedor, proveedoresDe } = require('@/lib/utils.ts')
const { PROVEEDORES_FILM, PROVEEDORES_ETIQUETAS } = require('@/lib/rackly/constants.ts')

check('PROVEEDORES_ETIQUETAS = Resistplast/Fibraprint/Otros', JSON.stringify([...PROVEEDORES_ETIQUETAS]) === JSON.stringify(['Resistplast', 'Fibraprint', 'Otros']))
check('requiereProveedor: ETIQUETA simple', requiereProveedor('ETIQUETA ADHESIVA 100X150'))
check('requiereProveedor: ETIQUETA LAMINA (antes excluida — ahora SÍ exige proveedor)', requiereProveedor('ETIQUETA LAMINA BLANCA'))
check('requiereProveedor: minúsculas y espacios', requiereProveedor('  etiqueta roll '))
check('requiereProveedor: LAMINA (film) intacto', requiereProveedor('LAMINA DECORADA') && requiereProveedor('STRETCH'))
check('requiereProveedor: otros artículos NO exigen proveedor', !requiereProveedor('CAJA CARTON') && !requiereProveedor('ACIDO PERACETICO'))
check('proveedoresDe: etiquetas → lista propia', JSON.stringify([...proveedoresDe('ETIQUETA X')]) === JSON.stringify(['Resistplast', 'Fibraprint', 'Otros']))
check('proveedoresDe: film → lista original', JSON.stringify([...proveedoresDe('LAMINA DECORADA')]) === JSON.stringify([...PROVEEDORES_FILM]))

// ── 2) Capa Pisos: detalle → RPC → derivación → UI ────────────────────────
const api = leer('src/lib/piso/api.ts')
check('DetalleInput declara proveedor', /proveedor\?: string \| null/.test(api))
check('detallesParaRpc viaja proveedor (NULL si vacío)', api.includes("proveedor: (d.proveedor ?? '').trim() || null"))
check('ruta directa (buildDetRows) persiste proveedor', /const prov = \(d\.proveedor \?\? ''\)\.trim\(\)/.test(api) && api.includes('...(prov ? { proveedor: prov } : {})'))
check('StockPisoItem expone proveedor', /proveedor\?: string/.test(api))
check('derivación de stock: select trae proveedor del detalle', /\.select\(`\n\s+bloque_id,\n\s+nivel_id,\n\s+cantidad,\n\s+fecha_vencimiento,\n\s+proveedor,/.test(api))
check('derivación: proveedor por lote remanente (provPorFecha)', api.includes('provPorFecha.set(d.fecha_vencimiento, d.proveedor)') && api.includes('proveedor: provPorFecha.get(lot.fecha) || undefined'))

const migracion = leer('supabase/migrations/20261126_piso_detalles_proveedor.sql')
check('migración: ALTER TABLE … ADD COLUMN proveedor', /ALTER TABLE public\.piso_movimiento_detalles ADD COLUMN IF NOT EXISTS proveedor text;/.test(migracion))
check('migración: RPC inserta proveedor por detalle', /piso_movimiento_detalles \(movimiento_id, nivel_id, bloque_id, cantidad, fecha_vencimiento, lote, proveedor\)/.test(migracion))
check('migración: NULL si vacío (btrim)', migracion.includes("nullif(btrim(coalesce(v_detalle->>'proveedor', '')), '')"))

const pst = leer('src/components/rackly/piso/PisoSectoresTab.tsx')
check('form Pisos: RowEntry + EMPTY_ROW con proveedor', pst.includes("proveedor: '' }") && pst.includes('proveedor: string'))
check('form Pisos: select en modo INGRESO', pst.includes('updateIngresoProveedor(i, e.target.value)') && pst.includes('requiereProveedor(row.descripcion)'))
check('form Pisos: select en modo DEVOLUCIÓN', pst.includes('updateDevProveedor(i, e.target.value)'))
check('form Pisos: opciones según material (proveedoresDe)', pst.includes('proveedoresDe(row.descripcion).map'))
check('form Pisos: validación antes de registrar (ingreso y devolución ×2)', (pst.match(/Selecciona proveedor para \$\{r\.codigo/g) || []).length === 2)
check('form Pisos: el proveedor viaja en los detalles (×2 modos)', (pst.match(/proveedor: r\.proveedor\.trim\(\) \|\| undefined/g) || []).length === 2)

const pstock = leer('src/components/rackly/piso/PisoStockTab.tsx')
check('stock Pisos: badge de proveedor en filas', pstock.includes('{r.proveedor && ('))
const cms = leer('src/components/rackly/CrossModuleStock.tsx')
check('panel cruzado Racks→Piso: badge de proveedor', cms.includes('{r.proveedor && ('))

// ── 3) Racks: el selector usa la lista según material ─────────────────────
const mf = leer('src/components/rackly/kardex/MovimientoForm.tsx')
check('Racks: Select usa proveedoresDe(descripcion)', mf.includes('proveedoresDe(descripcion).map'))
check('Racks: ya muestra el proveedor en el stock (Prov:)', mf.includes('Prov: {s.proveedor}'))

// ── 3b) Racks·QR (OcupacionTab): el prefill del rótulo acepta las listas nuevas ──
const occ = leer('src/components/rackly/kardex/OcupacionTab.tsx')
check('QR Racks: prefill usa proveedoresDe (acepta Resistplast/Fibraprint/Otros del rótulo)', occ.includes('(proveedoresDe(pf.descripcion) as readonly string[]).includes(prov)'))
check('QR Racks: el ingreso registrado viaja con proveedor', occ.includes('proveedor: showProveedor ? ingProveedor : undefined'))
check('QR Racks: validación bloquea sin proveedor', occ.includes("if (showProveedor && !ingProveedor)"))
check('QR Racks: el select se muestra según la regla única (requiereProveedor)', occ.includes('const showProveedor = ingDescripcion ? requiereProveedor(ingDescripcion) : false'))

// ── 4) Sin conflictos: recepción usa la lista según material ──────────────
const rie = leer('src/components/rackly/recepcion/RecepcionItemsEditor.tsx')
check('Recepción: opciones de proveedor según material (proveedoresDe)', rie.includes('proveedoresDe(descripcion)'))
check('Recepción: valor legacy conservado como opción', rie.includes('lista.includes(valor) ? lista : [valor, ...lista]'))

// ── 5) Hardening BD: idempotencia piso por (uuid_sync, tipo) ──────────────
const uidx = leer('supabase/migrations/20261126_piso_uuid_sync_tipo_uidx.sql')
check('Pisos: índice único parcial (uuid_sync, tipo) — traslados comparten uuid por diseño', /CREATE UNIQUE INDEX IF NOT EXISTS idx_piso_movimientos_uuid_sync_tipo_uidx\s+ON (public\.)?piso_movimientos \(uuid_sync, tipo\)\s+WHERE uuid_sync IS NOT NULL;/.test(uidx))

console.log(`\n═══ RESULTADO: ${ok} checks OK ═══`)
if (process.exitCode) { console.error('═══ SUITE FALLIDA ═══'); process.exit(1) }
