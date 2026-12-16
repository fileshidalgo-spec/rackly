#!/usr/bin/env node
/**
 * RACKLY — Check INFORMATIVO «Revisado» en las atenciones del ledger
 * (solicitud del usuario, módulo Atención 2026-12-07): «en la revisión de
 * los movimientos también que le podamos dar un check que solo sea
 * informativo de que ya lo revisamos».
 *
 * Invariantes que protege esta suite:
 *   · La escritura SOLO va por rq_toma_marcar_revisada (RPC SECURITY
 *     DEFINER con guard de roles espejo rq_marcar_big_magic) — sin
 *     UPDATE directo desde el cliente.
 *   · La RPC jamás toca cantidad/origen/ubicación/saldo (solo revisado_*).
 *   · El check no bloquea nada: el desglosable sigue informativo; quien
 *     no tiene rol VE el estado (✓/—) pero no puede marcarlo.
 *   · El Excel «Movimiento por artículo» lleva el check en columnas
 *     Revisado/Revisó/Fecha revisión.
 * PURO (lee archivos fuente + SQL): sin red.
 */
const fs = require('fs')
const path = require('path')

const BASE = process.cwd()
const R = (p) => fs.readFileSync(path.join(BASE, p), 'utf8')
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

const sql = R('scripts/migracion_tomas_revisado_1207.sql')
const data = R('src/lib/rackly/rq-atencion.ts')
const desglose = R('src/components/rackly/atencion/RqDesgloseAtenciones.tsx')
const detalle = R('src/components/rackly/atencion/RqDetalle.tsx')
const reporte = R('src/lib/rackly/atencion-reporte.ts')
const excel = R('src/lib/rackly/atencion-excel.ts')

console.log('═══ 1. Migración: columnas + RPC con guard ═══')
check('3 columnas nuevas en rq_atencion_tomas (revisado/revisado_por/revisado_en)', sql.includes('ADD COLUMN IF NOT EXISTS revisado boolean NOT NULL DEFAULT false') && sql.includes('ADD COLUMN IF NOT EXISTS revisado_por text NOT NULL DEFAULT') && sql.includes('ADD COLUMN IF NOT EXISTS revisado_en timestamptz'))
check('RPC rq_toma_marcar_revisada SECURITY DEFINER + search_path', sql.includes('FUNCTION public.rq_toma_marcar_revisada') && sql.includes('SECURITY DEFINER') && sql.includes('SET search_path = public'))
check('guard de roles espejo Big Magic (admin/almacenero/supervisores)', sql.includes("ARRAY['admin', 'almacenero', 'supervisor_almacen', 'supervisor_operaciones']"))
check('sin defaults en los parámetros (3 obligatorios)', !/rq_toma_marcar_revisada\([^)]*:=/.test(sql))
check('revoke a public/anon + grant solo a authenticated', sql.includes('REVOKE ALL ON FUNCTION public.rq_toma_marcar_revisada') && sql.includes('GRANT EXECUTE ON FUNCTION public.rq_toma_marcar_revisada') && sql.includes('TO authenticated'))
check('la RPC NO toca cantidades (solo revisado_*)', /UPDATE public\.rq_atencion_tomas\s+SET\s+revisado = p_revisado,/.test(sql) && !/SET\s[\s\S]*?cantidad\s*=/.test(sql.slice(sql.indexOf('rq_toma_marcar_revisada'), sql.indexOf('$$;'))))

console.log('═══ 2. Capa de datos (rq-atencion.ts) ═══')
check('TomaLedger: revisado/revisadoPor/revisadoEn', data.includes('revisado: boolean') && data.includes('revisadoPor: string') && data.includes('revisadoEn: string'))
check('listarTomasDeItem mapea los 3 campos', /revisado: r\.revisado === true,/.test(data) && data.includes("revisadoPor: str(r.revisado_por)") && data.includes("revisadoEn: str(r.revisado_en)"))
check('marcarTomaRevisada → rpc con 3 parámetros (sin defaults)', /rpc\('rq_toma_marcar_revisada', \{\s*\n\s*p_toma_id: tomaId,\s*\n\s*p_revisado: revisado,\s*\n\s*p_revisado_por: revisadoPor,/.test(data))

console.log('═══ 3. UI (RqDesgloseAtenciones + RqDetalle) ═══')
check('columna Revisado en el encabezado', desglose.includes('<th className="py-1 font-semibold">Revisado</th>'))
check('checkbox SOLO si puedeRevisar && alMarcarRevisada && !bloqueadoPorBigMagic', desglose.includes('puedeRevisar && alMarcarRevisada && !bloqueadoPorBigMagic ?'))
check('sin permiso: estado ✓ visible (badge) pero sin botón', desglose.includes("t.revisado ? (") && desglose.includes("<span className=\"text-slate-300\">—</span>"))
check('title explica que es SOLO informativo', desglose.includes('solo informativo') || desglose.includes('Sólo informativo'))
check('spinner mientras marca (marcandoId)', desglose.includes('marcandoId === t.id') && desglose.includes('Loader2'))
check('RqDetalle: optimista + reconciliación con la BD en error', detalle.includes('setTomaRevisandoId') && detalle.includes('void refrescarDesglose(itemId)'))
check('RqDetalle: pasa puedeRevisar/alMarcarRevisada/marcandoId en AMBOS render sites (desktop+móvil)', (detalle.match(/puedeRevisar=\{puedeBigMagic\}/g) ?? []).length === 2 && (detalle.match(/alMarcarRevisada=\{alMarcarRevisada\}/g) ?? []).length === 2)
check('usa el mismo guard visual que Big Magic (roles auditados)', detalle.includes('puedeRevisar={puedeBigMagic}'))

console.log('═══ 4. Excel «Movimiento por artículo» ═══')
check('ReporteToma: revisado/revisadoPor/revisadoEn + mapper', reporte.includes('revisado: boolean') && reporte.includes('revisadoPor: str(r.revisado_por)'))
check('columnas Revisado/Revisó/Fecha revisión', excel.includes("'Revisado': t.revisado ? 'SÍ' : '—'") && excel.includes("'Revisó': t.revisado ? t.revisadoPor : ''") && excel.includes("'Fecha revisión'"))

console.log('═══ 5. Toggle completo (2026-12-07: el check se pone y se quita) ═══')
check('badge marcado es clickeable para DESMARCAR (2026-12-16: renombrado a Mov. Big Magic)', desglose.includes('alMarcarRevisada(t, false)') && desglose.includes('Quitar la marca Mov. Big Magic'))
check('title del marcado ofrece quitar la marca', desglose.includes('clic para QUITAR la marca'))
check('sin permiso sigue viendo solo el badge estático (✓ nombre)', desglose.includes("t.revisadoPor || 'SÍ'"))
check('el padre ya maneja el desmarque (RPC false + reconciliación en error)', detalle.includes('No se pudo quitar la marca') && detalle.includes('marcarTomaRevisada(toma.id, nuevo'))
check('la RPC acepta ambos valores (p_revisado boolean, limpiando por/en en false)', sql.includes('revisado = p_revisado') && sql.includes('revisado_por = CASE WHEN p_revisado'))

console.log('═══ 6. CONGELADO por Big Magic (2ª pasada 2026-12-07) ═══')
const migLock = R('supabase/migrations/20261207_revisado_lock_big_magic.sql')
check('la RPC rechaza marcar Y desmarcar cuando el ítem está confirmado (REVISADO_BLOQUEADO)', /REVISADO_BLOQUEADO\|El artículo ya está confirmado en Big Magic/.test(migLock))
check('el guard mira el ÍTEM de la toma (JOIN rq_atencion_items · big_magic_atendido)', migLock.includes('JOIN public.rq_atencion_items i ON i.id = t.item_id') && migLock.includes('i.big_magic_atendido = true'))
check('la reversa total sigue siendo la forma de re-abrir el apartado (v12 intacta)', fs.existsSync('supabase/migrations/20261204_rq_revertir_big_magic_v12.sql'))
check('UI: prop bloqueadoPorBigMagic en ambos render sites del desglosable', (detalle.match(/bloqueadoPorBigMagic=\{it\.bigMagicAtendido\}/g) ?? []).length === 2)
check('UI: candado en vez de botón + tooltip BLOQUEADO cuando está congelado', desglose.includes('!bloqueadoPorBigMagic') && desglose.includes('<Lock') && desglose.includes('BLOQUEADO: el artículo ya está confirmado en Big Magic'))
check('el toggle del check sigue disponible mientras NO haya Big Magic', desglose.includes('alMarcarRevisada(t, false)') && desglose.includes('alMarcarRevisada(t, true)'))

console.log(`── ${ok} checks OK${process.exitCode ? ' · CON FALLOS' : ''} ──`)
