#!/usr/bin/env node
/* ═══════════════════════════════════════════════════════════════════════
   Suite Atención 2026-12-01 — FIX filtro «Pendiente» + feature Big Magic.
   ═══════════════════════════════════════════════════════════════════════ */
const fs = require('fs')
const path = require('path')

const BASE = process.cwd()
let ok = 0, fails = 0
const check = (nombre, cond) => {
  if (cond) { ok++; console.log(`  ✓ ${nombre}`) } else { fails++; console.log(`  ✗ ${nombre}`) }
}
const leer = (p) => fs.readFileSync(path.join(BASE, p), 'utf8')

const panel = leer('src/components/rackly/atencion/RqAtencionPanel.tsx')
const mod = leer('src/components/rackly/atencion/AtencionModule.tsx')
const permisos = leer('src/lib/rackly/permisos.ts')
const lib = leer('src/lib/rackly/rq-atencion.ts')
const foto = leer('src/components/rackly/atencion/RqFotoForm.tsx')
const mig = leer('supabase/migrations/20261201_rq_big_magic.sql')

console.log('═══ FIX filtro «Pendiente» (1.2/2/4) ═══')
check('RQ panel: ref de filtros activos se actualiza SIEMPRE (no solo si (!filtros))', /filtrosActivosRef\.current = \{ busqueda: fBusqueda, estado: fEstado, fecha: fFecha, turno: fTurno \}/.test(panel) && !panel.includes('if (!filtros)\n          filtrosActivosRef'))
check('RQ panel: el fix está documentado con la causa', panel.includes('veía «Pendiente» borrarse al instante'))
check('Tickets: mismo patrón endurecido (paso 3 — no repetición)', mod.includes('filtrosActivosRef.current = { busqueda: fBusqueda, estado: fEstado }') && mod.includes('hardening'))

console.log('═══ Big Magic: BD (estructura eficiente y segura) ═══')
check('migración: 3 columnas big_magic_* (atendido/at/por)', /ADD COLUMN IF NOT EXISTS big_magic_atendido boolean NOT NULL DEFAULT false,/.test(mig) && /big_magic_at timestamptz,/.test(mig) && /big_magic_por text;/.test(mig))
check('RPC rq_marcar_big_magic con search_path fijo', /SET search_path TO 'public'/.test(mig))
check('guard service_role pasa; anon y sin-uid rechazados', /'service_role' THEN/.test(mig) && /auth\.uid\(\) IS NULL/.test(mig))
check('roles exactos del pedido: admin/almacenero/supervisor_almacen/supervisor_operaciones', /ARRAY\['admin', 'almacenero', 'supervisor_almacen', 'supervisor_operaciones'\]/.test(mig))
check('guard lee user_roles (user_id + role::text) igual que rq_editar_rq', /ur\.user_id = auth\.uid\(\) AND ur\.role::text = ANY \(v_roles\)/.test(mig))
check('sin defaults en la firma (convención sin_defaults pgrst203)', !/DEFAULT/.test(/p_por text(?!;)/.source) && /p_por text\n\)/.test(mig))
check('revoke a PUBLIC/anon + grant a authenticated', /REVOKE ALL ON FUNCTION public\.rq_marcar_big_magic/.test(mig) && /GRANT EXECUTE.*TO authenticated;/.test(mig))
check('no cambia el estado del flujo (marca de proceso externo)', /No cambia el estado del flujo/.test(mig))

console.log('═══ Big Magic: permisos + lib ═══')
check('puedeMarcarBigMagic con los mismos 4 roles', permisos.includes("['admin', 'almacenero', 'supervisor_almacen', 'supervisor_operaciones']"))
check('tipo RqAtencion ampliado con bigMagicAtendido/At/Por', lib.includes('bigMagicAtendido: boolean') && lib.includes('bigMagicAt: string') && lib.includes('bigMagicPor: string'))
check('mapper lee las columnas snake_case', lib.includes('big_magic_atendido === true') && lib.includes('str(r.big_magic_por)'))
check('marcarRqBigMagic llama a la RPC con los 3 parámetros (sin defaults)', lib.includes("rpc('rq_marcar_big_magic'") && lib.includes('p_por: usuarioNombre.trim()'))
check('RqFotoForm: literal de RQ nueva con marca en false', foto.includes('bigMagicAtendido: false'))

console.log('═══ Big Magic: UI al costado de Ver (filas RQ) ═══')
check('botón Big Magic justo después del botón Ver/Atender', panel.indexOf('Big Magic (2026-12-01): al costado de Ver/Atender') > 0 && panel.includes('<CheckCircle2'))
check('estado marcado = botón esmeralda con ✓ + tooltip con quién/cuándo', panel.includes("bg-emerald-600 text-white hover:bg-emerald-700") && panel.includes("Big Magic{r.bigMagicAtendido ? ' ✓' : ''}"))
check('tooltip sin marcar explica el propósito (evita reabrir el documento)', panel.includes('evita reabrir el documento'))
check('solo supervisores/almacenero/admin lo ven (puedeBigMagic)', panel.includes('{puedeBigMagic && ('))
check('optimista + realtime reconcilia; toasts de éxito/error', panel.includes('Optimista: el realtime reconcilia') && panel.includes('marcada como ATENDIDA en Big Magic'))
check('la RPC revalida el rol aunque alguien manipule la UI', panel.includes('la BD revalida en rq_marcar_big_magic'))
check('filas RAL sin el botón (scope: solo RQ)', (panel.match(/puedeBigMagic={puedeBigMagic}/g) || []).length === 1)

console.log(`\n═══ RESULTADO: ${ok} checks OK ═══`)
if (fails) { console.log(`═══ ${fails} FALLAS ═══`); process.exit(1) }
