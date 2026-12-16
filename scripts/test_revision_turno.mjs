/**
 * RACKLY — 2026-12-16 · Tests de la REVISIÓN DE TURNO (2º check del desglose).
 *
 * Feature (pedido del almacén, módulo Atención):
 *   · El check por línea que confirma el registro en el ERP se RENOMBRA a
 *     «Mov. Big Magic» (columna revisado_* intacta — tablero y bloqueo igual).
 *   · NUEVO check «Revisado»: la revisión del PROCEDIMIENTO del turno
 *     siguiente — SOLO registra quién y cuándo (rev_turno_* vía
 *     rq_toma_marcar_revision), sin guard Big Magic, sin tocar nada más.
 *   · Chip verde/amarillo al costado de Big Magic (lista + detalle) según
 *     la cobertura de revisión de turno de cada RQ.
 *
 * Suite: funciones PURAS (estadoRevisionTurno, agregarRevisionPorRq) +
 * checks de FORMA contra el fuente (convención sin_defaults, wiring UI).
 */
const {
  estadoRevisionTurno,
  agregarRevisionPorRq,
} = require('../src/lib/rackly/rq-atencion')
const { agregarRevisionPorRals } = require('../src/lib/rackly/ral')

const fs = require('fs')
const path = require('path')
const RUTA_LIB = path.join(process.cwd(), 'src', 'lib', 'rackly', 'rq-atencion.ts')
const lib = fs.readFileSync(RUTA_LIB, 'utf8')
const desglose = fs.readFileSync(
  path.join(process.cwd(), 'src', 'components', 'rackly', 'atencion', 'RqDesgloseAtenciones.tsx'),
  'utf8'
)
const chip = fs.readFileSync(
  path.join(process.cwd(), 'src', 'components', 'rackly', 'atencion', 'ChipRevisionTurno.tsx'),
  'utf8'
)
const panel = fs.readFileSync(
  path.join(process.cwd(), 'src', 'components', 'rackly', 'atencion', 'RqAtencionPanel.tsx'),
  'utf8'
)
const detalle = fs.readFileSync(
  path.join(process.cwd(), 'src', 'components', 'rackly', 'atencion', 'RqDetalle.tsx'),
  'utf8'
)
const ralLib = fs.readFileSync(path.join(process.cwd(), 'src', 'lib', 'rackly', 'ral.ts'), 'utf8')
const ralDetalle = fs.readFileSync(
  path.join(process.cwd(), 'src', 'components', 'rackly', 'atencion', 'RalDetalle.tsx'),
  'utf8'
)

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

// ═══════════════════════════════════════════════════════════════════
// 1) estadoRevisionTurno — el color del chip (única fuente)
// ═══════════════════════════════════════════════════════════════════

check('sin tomas → sin_tomas (chip oculto)', estadoRevisionTurno({ total: 0, rev: 0 }) === 'sin_tomas')
check('RQ sin tomas pero rev>0 imposible → sin_tomas', estadoRevisionTurno({ total: 0, rev: 3 }) === 'sin_tomas')
check('todas revisadas → VERDE (total)', estadoRevisionTurno({ total: 5, rev: 5 }) === 'total')
check('rev > total (ledger con extras) → VERDE igual', estadoRevisionTurno({ total: 3, rev: 4 }) === 'total')
check('ninguna revisada → AMARILLO (pendiente)', estadoRevisionTurno({ total: 4, rev: 0 }) === 'pendiente')
check('parcialmente revisada → AMARILLO (parcial)', estadoRevisionTurno({ total: 4, rev: 2 }) === 'parcial')

// ═══════════════════════════════════════════════════════════════════
// 2) agregarRevisionPorRq — agregación por RQ (una consulta por página)
// ═══════════════════════════════════════════════════════════════════

const mapa = agregarRevisionPorRq([
  { rq_id: 'rqA', rev_turno_at: '2026-12-16T10:00' },
  { rq_id: 'rqA', rev_turno_at: null },
  { rq_id: 'rqA', rev_turno_at: '2026-12-16T11:00' },
  { rq_id: 'rqB', rev_turno_at: null },
  { rq_id: '', rev_turno_at: '2026-12-16T12:00' }, // fila sin RQ: se ignora
])
check('rqA: total 3, revisadas 2', mapa.rqA && mapa.rqA.total === 3 && mapa.rqA.rev === 2)
check('rqB: total 1, revisadas 0 (amarillo)', mapa.rqB && mapa.rqB.total === 1 && mapa.rqB.rev === 0)
check('fila sin rq_id no contamina', !mapa[''])
check('lista vacía → {}', JSON.stringify(agregarRevisionPorRq([])) === '{}')

// ═══════════════════════════════════════════════════════════════════
// 3) Convención sin_defaults — la RPC SIEMPRE recibe los 3 parámetros
// ═══════════════════════════════════════════════════════════════════

check('marcarRevisionTurno llama rq_toma_marcar_revision', lib.includes("rpc('rq_toma_marcar_revision'"))
check('envía p_toma_id', lib.includes('p_toma_id: tomaId'))
check('envía p_revisado', lib.includes('p_revisado: revisado'))
check('envía p_revisado_por (sin defaults pgrst203)', lib.includes('p_revisado_por: revisadoPor'))

// Mapper del ledger: rev_turno_* llega al desglose
check('mapper mapea rev_turno_at → revTurnoAt', lib.includes('revTurnoAt: str(r.rev_turno_at)'))
check('mapper mapea rev_turno_por → revTurnoPor', lib.includes('revTurnoPor: str(r.rev_turno_por)'))
check('conteo por página: UNA consulta con .in(rq_id, ids)', lib.includes("in('rq_id', ids)"))

// ═══════════════════════════════════════════════════════════════════
// 4) Wiring UI — renombrado + 2º check + chips en lista y detalle
// ═══════════════════════════════════════════════════════════════════

check('desglose: columna renombrada a «Mov. Big Magic»', desglose.includes('>Mov. Big Magic<'))
check('desglose: conserva el 2º check «Revisado»', desglose.includes('>Revisado<'))
check('desglose: el check nuevo usa revTurnoAt (independiente de Big Magic)', desglose.includes('{t.revTurnoAt ? ('))
check('desglose: toggle va por alMarcarRevision', desglose.includes('alMarcarRevision(t, true)') && desglose.includes('alMarcarRevision(t, false)'))
check('desglose: columnas Mov. Big Magic y Revisado lado a lado', desglose.indexOf('>Mov. Big Magic<') < desglose.indexOf('>Revisado<'))

check('chip: color decidido por estadoRevisionTurno (fuente única)', chip.includes('estadoRevisionTurno'))
check('chip: verde con todas revisadas', chip.includes('bg-emerald-100'))
check('chip: amarillo mientras falte alguna', chip.includes('bg-amber-100'))
check('chip: no se muestra sin atenciones (sin_tomas → null)', chip.includes("modo === 'sin_tomas'") && chip.includes('return null'))

check('panel: chip en la fila RQ al costado de Big Magic', panel.includes('revision={revisiones[f.rq.id]}'))
check('panel: UNA consulta por página (contarRevisionTurnoPorRqs)', panel.includes('contarRevisionTurnoPorRqs(ids)'))
check('panel: realtime del ledger refresca el chip en vivo', panel.includes("useRegistrosRealtime('rq_atencion_tomas'"))
check('detalle: chip en la cabecera junto a Big Magic', detalle.includes('<ChipRevisionTurno resumen={revResumen} compacto />'))
check('detalle: toggle optimista de la revisión de turno', detalle.includes('alMarcarRevision={alMarcarRevision}') && detalle.includes('marcandoRevId={tomaRevId}'))

// ═══════════════════════════════════════════════════════════════════
// 5) PARIDAD RAL (2026-12-16, 2ª parte del pedido) — verificaciones por
//    artículo + chip en fila/cabecera (el ítem RAL es la línea del RQ)
// ═══════════════════════════════════════════════════════════════════

const mapaRal = agregarRevisionPorRals([
  { ral_id: 'ralA', rev_turno_at: '2026-12-16T10:00' },
  { ral_id: 'ralA', rev_turno_at: null },
  { ral_id: 'ralB', rev_turno_at: '2026-12-16T11:00' },
  { ral_id: '', rev_turno_at: 'x' },
])
check('RAL agregarRevisionPorRals: ralA total 2 · rev 1', mapaRal.ralA && mapaRal.ralA.total === 2 && mapaRal.ralA.rev === 1)
check('RAL agregarRevisionPorRals: ralB verde (1/1)', mapaRal.ralB && mapaRal.ralB.total === 1 && mapaRal.ralB.rev === 1)
check('RAL fila sin ral_id no contamina', !mapaRal[''])

check('RAL marcarRalItemMovBigMagic llama la RPC con 3 parámetros', ralLib.includes("rpc('ral_item_marcar_mov_big_magic'") && ralLib.includes('p_marcado: marcado') && ralLib.includes('p_por: usuarioNombre.trim()'))
check('RAL marcarRalItemRevision llama la RPC con 3 parámetros (sin defaults)', ralLib.includes("rpc('ral_item_marcar_revision'") && ralLib.includes('p_revisado_por: usuarioNombre.trim()'))
check('RAL mapper mapea mov_big_magic y rev_turno_*', ralLib.includes('movBigMagic: f.mov_big_magic === true') && ralLib.includes("revTurnoAt: String(f.rev_turno_at ?? '')"))
check('RAL conteo por página: UNA consulta con .in(ral_id, ids)', ralLib.includes("in('ral_id', ids)"))

check('RAL detalle: columnas Mov. Big Magic + Revisado en la tabla', /Mov\. Big Magic/.test(ralDetalle) && ralDetalle.includes('title="Revisión del procedimiento por el turno siguiente'))
check('RAL detalle: Mov. Big Magic se CONGELA con el Big Magic del encabezado', ralDetalle.includes('congeladoPorBigMagic={ral.bigMagicAtendido === true}'))
check('RAL detalle: Mov. Big Magic exige atención previa en la UI', ralDetalle.includes('it.cantidadAtendida > 0'))
check('RAL detalle: Revisado NUNCA se congela (independiente por diseño)', /revTurnoAt \?/.test(ralDetalle) && ralDetalle.includes('alMarcarRevision(it, true)'))
check('RAL detalle: chip de revisión en la cabecera', ralDetalle.includes('<ChipRevisionTurno resumen={revResumen} compacto />'))
check('RAL detalle: resumen derivado de los ítems (sin consulta extra)', ralDetalle.includes("items.filter((it) => it.revTurnoAt).length"))
check('RAL detalle: realtime de ral_items para los checks en vivo', ralDetalle.includes("useRegistrosRealtime('ral_items'"))

check('panel: chip en la fila RAL al costado de Big Magic', panel.includes('revision={ralRevisiones[f.ral.id]}'))
check('panel: conteo RAL en UNA consulta (contarRevisionTurnoPorRals)', panel.includes('contarRevisionTurnoPorRals(ids)'))
check('panel: realtime ral_items refresca los chips', panel.includes("useRegistrosRealtime('ral_items'"))

const migracionRal = fs.readFileSync(
  path.join(process.cwd(), 'supabase', 'migrations', '20261216_ral_verificaciones.sql'),
  'utf8'
)
check('migración RAL: columnas mov_big_magic_* y rev_turno_*', migracionRal.includes('mov_big_magic boolean') && migracionRal.includes('rev_turno_at timestamptz'))
check('migración RAL: la revisión NO tiene guard Big Magic (independiente)', (() => {
  const m = migracionRal.match(/CREATE OR REPLACE FUNCTION public\.ral_item_marcar_revision[\s\S]*?AS \$function\$([\s\S]*?)\$function\$/)
  return !!m && m[1].includes('rev_turno_at = CASE') && !m[1].includes('big_magic_atendido')
})())

console.log(`\nOK revision_turno: ${ok} checks`)
