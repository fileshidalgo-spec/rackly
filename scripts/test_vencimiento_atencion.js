#!/usr/bin/env node
/* ═══════════════════════════════════════════════════════════════════════
   Suite Atención 2026-12-02 — FECHA DE VENCIMIENTO por artículo (RQ + RAL).
   ═══════════════════════════════════════════════════════════════════════ */
const fs = require('fs')
const path = require('path')

const BASE = process.cwd()
let ok = 0, fails = 0
const check = (nombre, cond) => {
  if (cond) { ok++; console.log(`  ✓ ${nombre}`) } else { fails++; console.log(`  ✗ ${nombre}`) }
}
const leer = (p) => fs.readFileSync(path.join(BASE, p), 'utf8')

const mig = leer('supabase/migrations/20261201_vencimiento_atencion.sql')
const rqLib = leer('src/lib/rackly/rq-atencion.ts')
const ralLib = leer('src/lib/rackly/ral.ts')
const rqDet = leer('src/components/rackly/atencion/RqDetalle.tsx')
const ralDet = leer('src/components/rackly/atencion/RalDetalle.tsx')
const salida = leer('src/components/rackly/atencion/RqSalidaConfirmador.tsx')

console.log('═══ Vencimiento: BD (estructura eficiente y segura) ═══')
check('columnas fecha_vencimiento + sin_vencimiento en RQ y RAL', (mig.match(/ADD COLUMN IF NOT EXISTS fecha_vencimiento date,/g) || []).length === 2 && (mig.match(/ADD COLUMN IF NOT EXISTS sin_vencimiento boolean NOT NULL DEFAULT false;/g) || []).length === 2)
check('RPC rq_atender_item con 6 params (fecha + sin) y UPDATE que guarda la decisión', /rq_atender_item\(p_item_id uuid, p_cantidad numeric, p_usuario text, p_toma jsonb, p_fecha_vencimiento date, p_sin_vencimiento boolean\)/.test(mig) && /fecha_vencimiento = case when coalesce\(p_sin_vencimiento, false\) then null else p_fecha_vencimiento end,/.test(mig))
check('RPC ral_atender_item con 5 params y el mismo UPDATE', /ral_atender_item\(p_item_id uuid, p_cantidad numeric, p_usuario text, p_fecha_vencimiento date, p_sin_vencimiento boolean\)/.test(mig))
check('reverts limpian el vencimiento al llegar a 0', (mig.match(/fecha_vencimiento = case when greatest\(cantidad_atendida - p_cantidad, 0\) = 0 then null else fecha_vencimiento end,/g) || []).length === 2)
check('sobrecargas legacy eliminadas (rq 3 args + ral 3 args)', /DROP FUNCTION IF EXISTS public\.rq_atender_item\(uuid, numeric, text\);/.test(mig) && /DROP FUNCTION IF EXISTS public\.ral_atender_item\(uuid, numeric, text\);/.test(mig))
check('definiciones regeneradas desde pg_get_functiondef (cuerpo vivo, sin transcripción)', /Las definiciones se regeneran desde pg_get_functiondef/.test(mig))
check('salida directa Racks/Piso sin romperse (params null documentados)', /RqSalidaConfirmador/.test(mig))

console.log('═══ Vencimiento: lib (convención sin_defaults) ═══')
check('tipo VencimientoAtencion compartido {fecha, sin}', rqLib.includes('export type VencimientoAtencion = { fecha: string | null; sin: boolean }'))
check('RqItem + RalItem con fechaVencimiento/sinVencimiento', rqLib.includes('fechaVencimiento: string | null') && ralLib.includes('sinVencimiento: boolean'))
check('mappers leen fecha_vencimiento (ISO corto) y sin_vencimiento', rqLib.includes('String(r.fecha_vencimiento).slice(0, 10)') && ralLib.includes('String(f.fecha_vencimiento).slice(0, 10)'))
check('atenderItemRq SIEMPRE envía los 6 parámetros (p_toma=null incluido)', rqLib.includes('p_toma: payloadRpcTomas(tomas)') && rqLib.includes('p_fecha_vencimiento: vencimiento ? vencimiento.fecha : null'))
check('atenderItemRal SIEMPRE envía los 5 parámetros', ralLib.includes("rpc('ral_atender_item'") && ralLib.includes('p_sin_vencimiento: vencimiento ? vencimiento.sin : false'))

console.log('═══ Vencimiento: UI RQ (desktop + móvil) ═══')
check('validación: fecha o «Sin vencimiento» antes de atender', (rqDet.match(/Registra la fecha de vencimiento o marca «Sin vencimiento»/g) || []).length >= 1)
check('campo de fecha + botón en desktop y móvil', (rqDet.match(/type="date"/g) || []).length === 2 && (rqDet.match(/Sin vencimiento\{sinVenc\[it\.id\] \? ' ✓' : ''\}/g) || []).length === 2)
check('botón activo = esmeralda ✓ y desactiva el campo de fecha', rqDet.includes("disabled={sinVenc[it.id] === true}") && rqDet.includes("bg-emerald-600 text-white hover:bg-emerald-700"))
check('confirmación muestra la decisión (Vence:/Sin fecha)', rqDet.includes('confirmarAtender?.vencimiento.sin') && rqDet.includes('Vence: <b>{confirmarAtender.vencimiento.fecha}</b>'))
check('los valores llegan a la RPC y se limpian tras atender', rqDet.includes('conf.vencimiento') && rqDet.includes("setVencimientos((prev) => ({ ...prev, [actualizado.id]: '' }))"))
check('badges «Vence:»/«Sin vencimiento» en ítems atendidos (desktop+móvil)', (rqDet.match(/Vence: \{it\.fechaVencimiento\}/g) || []).length === 2 && rqDet.includes('title="Producto sin fecha de vencimiento"'))

console.log('═══ Vencimiento: UI RAL (paridad) ═══')
check('validación + campo de fecha + botón (desktop y móvil)', (ralDet.match(/Registra la fecha de vencimiento o marca «Sin vencimiento»/g) || []).length >= 1 && (ralDet.match(/type="date"/g) || []).length === 2)
check('los valores llegan a la RPC', ralDet.includes('conf.vencimiento'))
check('badges en desktop y línea de vencimiento en móvil', (ralDet.match(/Vence: \{it\.fechaVencimiento\}/g) || []).length === 1 && ralDet.includes('Vence: <b>{it.fechaVencimiento}</b>') && ralDet.includes('Sin fecha de vencimiento'))

console.log('═══ Vencimiento: sin conflictos con otros módulos (paso 5) ═══')
check('RqSalidaConfirmador intacto (salida directa = sin registro de vencimiento)', !salida.includes('vencimiento') && !salida.includes('VencimientoAtencion'))
check('la LISTA no pide fecha (solo el flujo de atención en el detalle)', !leer('src/components/rackly/atencion/RqAtencionPanel.tsx').includes('setVencimientos'))

console.log(`\n═══ RESULTADO: ${ok} checks OK ═══`)
if (fails) { console.log(`═══ ${fails} FALLAS ═══`); process.exit(1) }
