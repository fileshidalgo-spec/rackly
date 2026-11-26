#!/usr/bin/env node
/* ═══════════════════════════════════════════════════════════════════════
   Suite QR PISOS (2026-11-26) — paridad del escaneo de rótulos con Racks.
   Verifica: imports del pipeline compartido, guards de rótulos legados,
   resolución de bloque_id (validRows lo exige), whitelist proveedoresDe,
   append-sin-pisar, banner+Quitar, un solo LectorQR, y que el REGISTRO
   de piso no cambió (registrarIngresoPosicion intacto).
   ═══════════════════════════════════════════════════════════════════════ */
const fs = require('fs')
const path = require('path')

const BASE = process.cwd()
let ok = 0, fails = 0
const check = (nombre, cond) => {
  if (cond) { ok++; console.log(`  ✓ ${nombre}`) } else { fails++; console.log(`  ✗ ${nombre}`) }
}
const leer = (p) => fs.readFileSync(path.join(BASE, p), 'utf8')

const piso = leer('src/components/rackly/piso/PisoSectoresTab.tsx')
const occ = leer('src/components/rackly/kardex/OcupacionTab.tsx')

console.log('═══ QR Pisos: pipeline compartido con Racks ═══')
check('parsearPayloadQR importado (mismo parser de rótulos)', piso.includes("import { parsearPayloadQR } from '@/lib/rackly/qr-rotulo'"))
check('rotuloDesdeFila + prefillDesdeRotulo + RotuloIngreso importados', piso.includes("from '@/lib/rackly/ingreso-qr'"))
check('listarArticuloPorRecepcionId importado (resuelve el rótulo contra BD)', piso.includes("import { listarArticuloPorRecepcionId } from '@/lib/rackly/transito'"))
check('LectorQR compartido de Tránsito montado', piso.includes("import { LectorQR } from '@/components/rackly/transito/LectorQR'") && piso.includes('<LectorQR'))

console.log('═══ Guards (1.2/2 — mismo blindaje que Racks) ═══')
check('rechaza QR que no es rótulo Rackly', piso.includes("toast.error('El QR no es un rótulo de Rackly'"))
check('rechaza rótulo legado sin identidad de paleta', piso.includes('Rótulo legado sin QR de paleta'))
check('rechaza rótulo que no existe en Recepción', piso.includes('no corresponde a una fila de Recepción'))
check('guard anti-doble-decode (ref)', piso.includes('resolviendoRotuloPisoRef.current = true'))
check('LectorQR pausado mientras resuelve', piso.includes('pausado={escaneandoRotuloPiso}'))

console.log('═══ Prefill correcto (estructura de datos) ═══')
check('resuelve bloque_id por código EXACTO (validRows lo exige)', piso.includes('buscarBloquePorCodigo(pf.codigo.trim().toUpperCase())'))
check('si falta bloque, la fila queda sin bloque_id y el aviso lo explica', piso.includes('código fuera de catálogo: elige el artículo en el buscador'))
check('fila NUEVA si la 1 ya tiene artículo (no pisa el trabajo)', piso.includes('const idx = filas[0]?.bloque_id ? filas.length : 0'))
check('lote/vencimiento/toggles copian el rótulo (sin_lote/sin_vencimiento)', piso.includes('sin_lote: pf.sinLote') && piso.includes('sin_vencimiento: pf.sinFecha'))
check('cantidad sugerida = pendiente del rótulo', piso.includes('cantidad: pf.cantidad'))

console.log('═══ Proveedor (regla única, sin conflicto con la mejora anterior) ═══')
check('proveedor del rótulo solo si está en SU lista (proveedoresDe)', piso.includes('(proveedoresDe(pf.descripcion) as readonly string[]).includes(prov)'))
check('la validación de doIngreso sigue exigiendo proveedor', piso.includes('requiereProveedor(r.descripcion) && !r.proveedor.trim()'))
check('el registro sigue viajando con proveedor', piso.includes('proveedor: r.proveedor.trim() || undefined'))

console.log('═══ UI paridad con Racks ═══')
check('botón Escanear rótulo (QR) en INGRESO y DEVOLUCIÓN (2)', (piso.match(/Escanear rótulo \(QR\)/g) || []).length === 2)
check('banner de rótulo con botón Quitar en ambos diálogos', (piso.match(/quitarRotuloPiso\('(ing|dev)'\)/g) || []).length === 2)
check('Quitar elimina fila agregada o vacía la fila 1', piso.includes('if (idx > 0 && idx === prev.length - 1) return prev.filter((_, i) => i !== idx)'))
check('prefijo del escáner decide filas destino (ing|dev)', piso.includes("useState<'ing' | 'dev'>('ing')"))

console.log('═══ Sin conflictos: el registro de piso NO cambió ═══')
check('doIngreso sigue usando registrarIngresoPosicion', piso.includes('await registrarIngresoPosicion(calcularTurno(), perfil.id, perfil.nombre ?? \'\', perfil.correo ?? \'\', detalles)'))
check('validRows sigue filtrando bloque_id + cantidad', piso.includes('ingRows.filter((r) => r.bloque_id && r.cantidad)'))
check('Racks conserva su resolver + fix de proveedor (regresión)', occ.includes('resolverRotulo') && occ.includes('(proveedoresDe(pf.descripcion) as readonly string[]).includes(prov)'))

console.log(`\n═══ RESULTADO: ${ok} checks OK ═══`)
if (fails) { console.log(`═══ ${fails} FALLAS ═══`); process.exit(1) }
