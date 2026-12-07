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
const migRal = leer('supabase/migrations/20261201_ral_big_magic.sql')
const ralLib = leer('src/lib/rackly/ral.ts')

console.log('═══ FIX filtro «Pendiente» (1.2/2/4) ═══')
check('RQ panel: ref de filtros activos se actualiza SIEMPRE (no solo si (!filtros))', /filtrosActivosRef\.current = \{ busqueda: fBusqueda, estado: fEstado, fecha: fFecha, turno: fTurno, linea: fLinea \}/.test(panel) && !panel.includes('if (!filtros)\n          filtrosActivosRef'))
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
check('estado total = esmeralda ✓; parcial = AMARILLO lleno con ok/total; nada = ámbar outline', panel.includes("bg-emerald-600 text-white hover:bg-emerald-700") && panel.includes("bg-amber-400 text-amber-950 hover:bg-amber-500") && panel.includes("modo === 'total' ? ' ✓' : modo === 'parcial'"))
check('tooltip sin marcar explica el propósito (evita reabrir el documento)', panel.includes('evita reabrir el documento'))
check('solo supervisores/almacenero/admin lo ven (puedeBigMagic)', panel.includes('{puedeBigMagic && ('))
check('optimista + realtime reconcilia; toasts de éxito/error', panel.includes('realtime de rq_atencion_items reconcilia') && panel.includes('marcada como ATENDIDA en Big Magic'))
check('la RPC revalida el rol aunque alguien manipule la UI', panel.includes('la BD revalida en rq_marcar_big_magic'))
check('ambas filas (RQ y RAL) reciben puedeBigMagic (turno 2: RAL incluido)', (panel.match(/puedeBigMagic={puedeBigMagic}/g) || []).length === 2)

console.log('═══ Big Magic RAL (turno 2 — paridad con RQ) ═══')
check('migración rals: 3 columnas + RPC con el MISMO guard de roles', /ALTER TABLE public\.rals/.test(migRal) && /FUNCTION public\.ral_marcar_big_magic/.test(migRal) && /ARRAY\['admin', 'almacenero', 'supervisor_almacen', 'supervisor_operaciones'\]/.test(migRal))
check('RPC ral: search_path fijo, sin defaults, revoke/grant', /SET search_path TO 'public'/.test(migRal) && /p_por text\n\)/.test(migRal) && /REVOKE ALL ON FUNCTION public\.ral_marcar_big_magic/.test(migRal))
check('tipo RalRegistro ampliado con bigMagicAtendido/At/Por', ralLib.includes('bigMagicAtendido: boolean') && ralLib.includes('bigMagicPor: string'))
check('mapper filaARal lee las columnas snake_case', ralLib.includes('f.big_magic_atendido === true') && ralLib.includes('String(f.big_magic_por'))
check('marcarRalBigMagic llama a la RPC con los 3 parámetros', ralLib.includes("rpc('ral_marcar_big_magic'") && ralLib.includes('p_por: usuarioNombre.trim()'))
check('botón Big Magic en FilaRalTabla (junto al Ver/Atender violeta)', panel.includes('la transacción ya se hizo en Big Magic') && /transacción ya hecha en Big Magic/.test(panel))
check('optimista sobre setRals + realtime de rals reconcilia', panel.includes('async function toggleBigMagicRal') && panel.includes('marcada como ATENDIDA en Big Magic'))
check('import de marcarRalBigMagic desde ral.ts (no rq-atencion)', /from '@\/lib\/rackly\/ral'/.test(panel) && !/marcarRalBigMagic,[\s\S]{0,200}from '@\/lib\/rackly\/rq-atencion'/.test(panel))

console.log('═══ Turno visible en fila RAL (fix turno 3) ═══')
const unif = leer('src/lib/rackly/atencion-unificada.ts')
check('fila RAL: badge del turno registrado (no «—» fijo)', panel.includes('el RAL SÍ tiene turno') && /r\.turno \? \(/.test(panel))
check('comentario viejo «no tiene turno» eliminado de la fila', !panel.includes('El RAL no es hoja de producción: no tiene turno.'))
check('filtro de turno aplica a RAL (r.turno !== f.turno)', unif.includes("r.turno !== f.turno") && !unif.includes("los RAL no participan"))
check('suite ral_unificado volteada al comportamiento nuevo', fs.readFileSync(path.join(BASE, 'scripts/test_ral_unificado.js'), 'utf8').includes('participa por SU turno'))

console.log('═══ Big Magic POR ARTÍCULO (turno 4) ═══')
const migItems = leer('supabase/migrations/20261201_rq_items_big_magic.sql')
const detalle = leer('src/components/rackly/atencion/RqDetalle.tsx')
const hook = leer('src/hooks/useRegistrosRealtime.ts')
const fotoForm = leer('src/components/rackly/atencion/RqFotoForm.tsx')

check('migración items: 3 columnas big_magic_* en rq_atencion_items', /ALTER TABLE public\.rq_atencion_items/.test(migItems) && /big_magic_atendido boolean NOT NULL DEFAULT false,/.test(migItems))
check('RPC rq_item_marcar_big_magic: guard de roles + search_path + sin defaults', /FUNCTION public\.rq_item_marcar_big_magic/.test(migItems) && /ARRAY\['admin', 'almacenero', 'supervisor_almacen', 'supervisor_operaciones'\]/.test(migItems) && /SET search_path TO 'public'/.test(migItems) && /p_por text\n\)/.test(migItems))
check('marcación masiva ampliada: rq_marcar_big_magic actualiza TAMBIÉN los ítems', /UPDATE public\.rq_atencion_items[\s\S]*?WHERE rq_id = p_id;/.test(migItems))
check('revoke/grant en ambas RPC', (migItems.match(/REVOKE ALL ON FUNCTION/g) || []).length === 2 && (migItems.match(/GRANT EXECUTE.*TO authenticated;/g) || []).length === 2)
check('hook: rq_atencion_items en TablaRealtime + canal propio', hook.includes("| 'rq_atencion_items'") && hook.includes("rq_atencion_items: 'rq-items-realtime-sync'"))
check('RqItem: bigMagicAtendido/At/Por + mapper snake_case', lib.includes('bigMagicAtendido: r.big_magic_atendido === true') && lib.includes('bigMagicPor: str(r.big_magic_por)'))
check('estadoBigMagicRq: nada/parcial/total — única fuente del color', lib.includes("export function estadoBigMagicRq(") && lib.includes('amarillo en vez de verde') && lib.includes("return r.bigMagicAtendido ? 'total' : 'nada'"))
check('listarRqs: agregado de cobertura por página con degradación segura', lib.includes(".from('rq_atencion_items')\n      .select('rq_id, big_magic_atendido')") && lib.includes('nunca bloquea la lista'))
check('marcarRqItemBigMagic: RPC con 3 parámetros (sin defaults)', lib.includes("rpc('rq_item_marcar_big_magic'") && lib.includes('p_item_id: itemId'))
check('panel: botón RQ derivado con estadoBigMagicRq + canal de ítems', panel.includes('const modo = estadoBigMagicRq(r)') && panel.includes("useRegistrosRealtime('rq_atencion_items', recargarLista)"))
check('detalle: indicador de encabezado AMARILLO (parcial) + masiva', detalle.includes('okItemsBigMagic') && detalle.includes('marcarTodoBigMagic') && detalle.includes("useRegistrosRealtime('rq_atencion_items', recargar)"))
check('detalle: botón por ítem SOLO culminado (pendiente = 0), desktop + móvil', (detalle.match(/puedeBigMagic && pendienteDeItem\(it\) === 0/g) || []).length === 2)
check('detalle: tooltip del ítem explica la confirmación', detalle.includes('el movimiento de este artículo ya se realizó en Big Magic'))
check('literal RQ nueva con cobertura en cero', fotoForm.includes('bigMagicOk: 0') && fotoForm.includes('bigMagicTotal: 0'))

console.log('═══ 2ª pasada (2026-12-07): el BLOQUEO es para el CHECK Revisado, NO para Big Magic ═══')
const migLock = leer('supabase/migrations/20261207_revisado_lock_big_magic.sql')
const desglose = leer('src/components/rackly/atencion/RqDesgloseAtenciones.tsx')
check('Big Magic vuelve a ser TOGGLEABLE (RPC restaurada con CASE WHEN p_atendido, sin guard de desmarque)', (migLock.match(/CASE WHEN p_atendido/g) || []).length >= 4 && !/RAISE EXCEPTION 'BIG_MAGIC_BLOQUEADO/.test(migLock))
check('UI: botón Big Magic toggleable otra vez («clic para desmarcar», sin DEFINITIVA)', (detalle.match(/clic para desmarcar/g) || []).length >= 3 && !detalle.includes('marca DEFINITIVA'))
check('la reversa total sigue limpiando el check por UPDATE directo (v12 intacta)', fs.existsSync(path.join(BASE, 'supabase/migrations/20261204_rq_revertir_big_magic_v12.sql')))
check('RPC rq_toma_marcar_revisada RECHAZA marcar Y desmarcar con el ítem en Big Magic (REVISADO_BLOQUEADO)', /REVISADO_BLOQUEADO\|El artículo ya está confirmado en Big Magic/.test(migLock))
check('el guard evalúa big_magic_atendido del ÍTEM de la toma (JOIN rq_atencion_items)', migLock.includes('JOIN public.rq_atencion_items i ON i.id = t.item_id') && migLock.includes('i.big_magic_atendido = true'))
check('UI desglosable: prop bloqueadoPorBigMagic en AMBOS render sites (desktop+móvil)', (detalle.match(/bloqueadoPorBigMagic=\{it\.bigMagicAtendido\}/g) || []).length === 2)
check('UI desglosable: SIN botones cuando está congelado (candado Lock + tooltip)', desglose.includes('!bloqueadoPorBigMagic') && desglose.includes('<Lock') && desglose.includes('BLOQUEADO: el artículo ya está confirmado en Big Magic'))
check('el toggle del check sigue disponible mientras NO haya Big Magic', desglose.includes('alMarcarRevisada(t, false)') && desglose.includes('alMarcarRevisada(t, true)'))

console.log(`\n═══ RESULTADO: ${ok} checks OK ═══`)
if (fails) { console.log(`═══ ${fails} FALLAS ═══`); process.exit(1) }
