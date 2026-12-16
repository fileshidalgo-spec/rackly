/**
 * RACKLY — 2026-12-16 · Tests del CIERRE DE ALMACÉN «Big Magic» + doble
 * datación de movimientos.
 *
 * Feature (pedido del almacén): las SALIDAS se reportan por la FECHA DE
 * ALMACÉN que cierra el almacenero y el TURNO EN CURSO del operador — NO
 * por el reloj ni por la fecha del RQ. El reloj cronológico corre en
 * paralelo como «hora real» de auditoría.
 *
 * Suite: funciones PURAS (turnoPorHoraLima, construirTablero con la nueva
 * datación, turnoDeToma, filasHojaSalidas/Cierres) + checks de FORMA contra
 * el fuente (RPCs, panel, migración, permisos). JS puro (runner esbuild .mjs).
 */
const {
  turnoPorHoraLima,
} = require('../src/lib/rackly/cierre-almacen')
const {
  construirTablero,
  turnoDeToma,
  fechaLimaISO,
} = require('../src/lib/rackly/atencion-tablero')
const { filasHojaSalidas, filasHojaCierres } = require('../src/lib/rackly/atencion-excel')
const { puedeCerrarAlmacen } = require('../src/lib/rackly/permisos')

const fs = require('fs')
const path = require('path')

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
// 1) turnoPorHoraLima — regla del almacén 07:45–19:44 → T1 (Lima = UTC-5)
// ═══════════════════════════════════════════════════════════════════

check('07:44 Lima → T2', turnoPorHoraLima(new Date('2026-12-16T12:44:00Z')) === 'T2')
check('07:45 Lima → T1', turnoPorHoraLima(new Date('2026-12-16T12:45:00Z')) === 'T1')
check('08:00 Lima → T1', turnoPorHoraLima(new Date('2026-12-16T13:00:00Z')) === 'T1')
check('19:44 Lima → T1', turnoPorHoraLima(new Date('2026-12-17T00:44:00Z')) === 'T1')
check('19:45 Lima → T2', turnoPorHoraLima(new Date('2026-12-17T00:45:00Z')) === 'T2')
check('20:00 Lima → T2 (turno nocturno)', turnoPorHoraLima(new Date('2026-12-16T01:00:00Z')) === 'T2')
check('00:00 Lima (medianoche) → T2', turnoPorHoraLima(new Date('2026-12-17T05:00:00Z')) === 'T2')

// ═══════════════════════════════════════════════════════════════════
// 2) EL FIX — construirTablero se rige por fecha_almacen, no por el reloj
// ═══════════════════════════════════════════════════════════════════

const rq = {
  id: 'rq1', fecha: '2026-12-13', numeroRq: '0000200001', ordenProduccion: 'OP-1',
  productoCodigo: '', productoDescripcion: 'Prod X', turno: 'T1', turnoRq: 'T1',
  linea: 'Línea 1', solicitante: '', estado: 'En proceso', notas: '', usuarioNombre: '', createdAt: '',
}
const item = {
  id: 'it1', rqId: 'rq1', orden: 1, codigo: '118', descripcion: 'Asa', unidad: 'PZA',
  cantidad: 100, cantidadAtendida: 50, usuarioAtencion: '', atendidoEn: '',
  fechaVencimiento: '', sinVencimiento: false, bigMagicAt: '2026-12-16T12:00:00Z', bigMagicPor: 'alma',
}
const toma = {
  rqId: 'rq1', itemId: 'it1', codigo: '118', origen: 'manual', cantidad: 50,
  ubicacion: '', saldoResultante: null, lote: '', usuarioNombre: 'aux', turno: '',
  // RQ del 13 de diciembre ATENDIDA HOY con el almacén cerrado en fecha 15:
  fechaAlmacen: '2026-12-15', turnoAlmacen: 'T2',
  creadoEn: '2026-12-16T13:00:00Z', revisado: false, revisadoPor: '', revisadoEn: '',
}
const datos = { rqs: [rq], items: [item], tomas: [toma], vencimientos: new Map() }

const enCerrada = construirTablero(datos, { desde: '2026-12-15', hasta: '2026-12-15', turnos: ['T2'] })
check('RQ del 13 atendida el 16 → cuenta en la FECHA CERRADA 15', enCerrada.tomasEnRango === 1 && enCerrada.filas.length === 1 && enCerrada.filas[0].cantidad === 50)
const enReloj = construirTablero(datos, { desde: '2026-12-16', hasta: '2026-12-16', turnos: ['T1'] })
check('el RELOJ del movimiento (16) ya NO la cuenta (falla 2 corregida)', enReloj.tomasEnRango === 0)
const turnoMal = construirTablero(datos, { desde: '2026-12-15', hasta: '2026-12-15', turnos: ['T1'] })
check('el turno operativo T2 filtra igual que antes (falla 1 corregida)', turnoMal.tomasEnRango === 0)

// Histórico sin fecha_almacen (respaldo defensivo: día Lima del reloj)
const historica = { ...toma, fechaAlmacen: '', turnoAlmacen: '', creadoEn: '2026-12-14T18:00:00Z', turno: 'T1' }
const enHistorica = construirTablero({ ...datos, tomas: [historica] }, { desde: '2026-12-14', hasta: '2026-12-14', turnos: ['T1'] })
check('histórico sin fecha_almacen cae al día Lima del reloj', enHistorica.tomasEnRango === 1)

// ═══════════════════════════════════════════════════════════════════
// 3) turnoDeToma — prioridad: turno operativo → registrado → hora
// ═══════════════════════════════════════════════════════════════════

check('prioridad 1: turnoAlmacen gana', turnoDeToma({ turno: 'T1', creadoEn: '2026-12-16T13:00:00Z', turnoAlmacen: 'T2' }) === 'T2')
check('prioridad 2: sin turnoAlmacen usa el turno registrado', turnoDeToma({ turno: 'T1', creadoEn: '2026-12-16T01:00:00Z', turnoAlmacen: '' }) === 'T1')
check('prioridad 3: nada registrado → hora Lima', turnoDeToma({ turno: '', creadoEn: '2026-12-16T01:00:00Z', turnoAlmacen: '' }) === 'T2')

// ═══════════════════════════════════════════════════════════════════
// 4) RAL — misma datación operativa en el tablero
// ═══════════════════════════════════════════════════════════════════

const salidaRal = {
  codigo: '120', descripcion: 'Ácido', cantidad: 150, atendidoEn: '2026-12-16T13:00:00Z',
  fechaAlmacen: '2026-12-15', turnoAlmacen: 'T2', turno: 'T1', linea: 'Materiales auxiliares',
  documento: '8733', bigMagicOk: true,
}
const ralEnCerrada = construirTablero({ ...datos, tomas: [], salidasRal: [salidaRal] }, { desde: '2026-12-15', hasta: '2026-12-15', turnos: ['T2'] })
check('RAL atendido el 16 con almacén cerrado en 15 → cuenta en 15', ralEnCerrada.tomasEnRango === 1 && ralEnCerrada.filas[0] && ralEnCerrada.filas[0].sku === '120')
const ralEnReloj = construirTablero({ ...datos, tomas: [], salidasRal: [salidaRal] }, { desde: '2026-12-16', hasta: '2026-12-16', turnos: ['T1'] })
check('RAL ya no se cuenta por el reloj', ralEnReloj.tomasEnRango === 0)

// ═══════════════════════════════════════════════════════════════════
// 5) Excel — ambas dataciones + hoja Cierres
// ═══════════════════════════════════════════════════════════════════

const filaSalida = filasHojaSalidas([rq], [item], [toma], new Map())[0]
check('hoja Salidas: columna «Fecha almacén»', filaSalida['Fecha almacén'] === '2026-12-15')
check('hoja Salidas: columna «Turno almacén»', filaSalida['Turno almacén'] === 'T2')
check('hoja Salidas: columna «Hora real» (cronológica, mismo origen que Fecha salida)', String(filaSalida['Hora real']).length > 0 && filaSalida['Hora real'] === filaSalida['Fecha salida'])

// listarCierres devuelve DESC (nuevo primero) → la hoja debe quedar ASC:
const filaCierre = filasHojaCierres([
  { id: 'c2', fechaAlmacen: '2026-12-16', turno: 'T1', cerradoPor: 'Almacenero', cerradoAt: '2026-12-17T13:00:00Z' },
  { id: 'c1', fechaAlmacen: '2026-12-15', turno: 'T2', cerradoPor: 'Almacenero', cerradoAt: '2026-12-16T12:30:00Z' },
])[0]
check('hoja Cierres: cronológica ASC · hora real Lima · TURNO cerrado', filaCierre['Fecha de almacén'] === '2026-12-15' && filaCierre['Cerró'] === 'Almacenero' && filaCierre['Hora real cierre'] === '07:30' && filaCierre['Turno cerrado'] === 'T2')

// ═══ Auditoría 2026-12-16: el tablero por FECHA DE ALMACÉN ═══
// Unit: el gate RAL honra «Mov. Big Magic» POR ÍTEM (paridad con la RQ)
const tConMov = construirTablero({
  rqs: [],
  items: [],
  tomas: [],
  salidasRal: [{ codigo: 'MOV1', descripcion: 'ral confirmado por ítem', cantidad: 25, atendidoEn: '2026-12-16T13:00:00Z', fechaAlmacen: '2026-12-15', turnoAlmacen: 'T1', turno: '', linea: '', documento: 'DOC1', bigMagicOk: false, movBigMagicOk: true }],
}, { desde: '2026-12-15', hasta: '2026-12-15', turnos: ['T1'] })
check('tablero: salida RAL con Mov. Big Magic POR ÍTEM entra (cabecera sin confirmar)', tConMov.totalGeneral === 25 && tConMov.filas.length === 1)

const tSinMov = construirTablero({
  rqs: [],
  items: [],
  tomas: [],
  salidasRal: [{ codigo: 'MOV2', descripcion: 'sin confirmación', cantidad: 40, atendidoEn: '2026-12-16T13:00:00Z', fechaAlmacen: '2026-12-15', turnoAlmacen: 'T1', turno: '', linea: '', documento: 'DOC2', bigMagicOk: false, movBigMagicOk: false }],
}, { desde: '2026-12-15', hasta: '2026-12-15', turnos: ['T1'] })
check('tablero: salida RAL sin confirmación (cabecera ni ítem) NO entra', tSinMov.totalGeneral === 0 && tSinMov.filas.length === 0)

const tLegacy = construirTablero({
  rqs: [],
  items: [],
  tomas: [],
  salidasRal: [{ codigo: 'MOV3', descripcion: 'consumidor viejo sin el campo', cantidad: 9, atendidoEn: '2026-12-16T13:00:00Z', fechaAlmacen: '2026-12-15', turnoAlmacen: 'T1', turno: '', linea: '', documento: 'DOC3', bigMagicOk: false }],
}, { desde: '2026-12-15', hasta: '2026-12-15', turnos: ['T1'] })
check('tablero: shape legacy sin movBigMagicOk sigue bloqueado (undefined = falso)', tLegacy.totalGeneral === 0)

// Forma: el dialog del tablero abre con la FECHA DE ALMACÉN vigente
const dlg = fs.readFileSync(path.join(process.cwd(), 'src', 'components', 'rackly', 'atencion', 'TableroExcelDialog.tsx'), 'utf8')
check('dialog tablero: default = FECHA DE ALMACÉN vigente (no el reloj)', dlg.includes('obtenerFechaOperativa') && !dlg.includes('useState(hoyISO())'))
check('dialog tablero: exportación SIEMPRE fresca (forzar el re-descargue)', dlg.includes('forzar: true'))

// Forma: loader de tomas DESC + hoja 3 con orden propio
const rep = fs.readFileSync(path.join(process.cwd(), 'src', 'lib', 'rackly', 'atencion-reporte.ts'), 'utf8')
check('loader tomas: DESC — al crecer >20k jamás se recorta lo reciente', rep.includes("order('creado_en', { ascending: false })"))
const exc = fs.readFileSync(path.join(process.cwd(), 'src', 'lib', 'rackly', 'atencion-excel.ts'), 'utf8')
check('hoja 3 Salidas: orden propio cronológico (independiente del loader)', exc.includes('a.creadoEn.localeCompare(b.creadoEn)'))

// ═══════════════════════════════════════════════════════════════════
// 6) Forma — lib, RPCs, permisos, panel y migración
// ═══════════════════════════════════════════════════════════════════

const libCierre = fs.readFileSync(path.join(process.cwd(), 'src', 'lib', 'rackly', 'cierre-almacen.ts'), 'utf8')
check('lib: fecha vigente vía RPC (una sola fuente de verdad)', libCierre.includes("rpc('almacen_fecha_vigente')"))
check('lib: cerrar llama almacen_cerrar con fecha + turno (jornada)', libCierre.includes("rpc('almacen_cerrar'") && libCierre.includes('p_turno: turno'))
check('lib: turno operativo vía RPC (una sola fuente de verdad)', libCierre.includes("rpc('almacen_turno_vigente')"))
check('lib: sin localStorage — el operador ya NO escoge turno', !libCierre.includes('localStorage.getItem'))

check('permisos: cierre solo admin/almacenero', puedeCerrarAlmacen({ rol: 'almacenero' }) === true && puedeCerrarAlmacen({ rol: 'admin' }) === true && puedeCerrarAlmacen({ rol: 'supervisor_almacen' }) === false)

const libRq = fs.readFileSync(path.join(process.cwd(), 'src', 'lib', 'rackly', 'rq-atencion.ts'), 'utf8')
check('atenderItemRq envía p_turno (siempre; vacío → la BD estampa el VIGENTE)', libRq.includes("p_turno: turno ?? ''"))
check('revertirItemRq envía p_turno', /rq_revertir_item[\s\S]{0,200}p_turno: turno \?\? ''/.test(libRq))
const libRal = fs.readFileSync(path.join(process.cwd(), 'src', 'lib', 'rackly', 'ral.ts'), 'utf8')
check('atenderItemRal envía p_turno', libRal.includes("p_turno: turno ?? ''"))

const panel = fs.readFileSync(path.join(process.cwd(), 'src', 'components', 'rackly', 'atencion', 'RqAtencionPanel.tsx'), 'utf8')
check('panel: barra de fecha operativa vigente', panel.includes('Fecha de almacén:') && panel.includes('obtenerFechaOperativa()'))
check('panel: botón Cerrar almacén con guard de rol', panel.includes('Cerrar almacén') && panel.includes('puedeCerrarAlmacen(perfil)'))
check('panel: chips informativos del turno de la jornada (no editable)', panel.includes('Turno de la jornada') && !panel.includes('alCambiarTurno'))
check('panel: dialog de cierre escoge FECHA y TURNO', panel.includes('cierreTurno') && panel.includes('Turno de la jornada'))
check('panel: realtime de almacen_cierres', panel.includes("useRegistrosRealtime('almacen_cierres'"))
check('panel: dialog de cierre llama la RPC', panel.includes('ejecutarCerrarAlmacen') && panel.includes('cerrarAlmacen(cierreFecha'))
const detalleRq = fs.readFileSync(path.join(process.cwd(), 'src', 'components', 'rackly', 'atencion', 'RqDetalle.tsx'), 'utf8')
const detalleRal = fs.readFileSync(path.join(process.cwd(), 'src', 'components', 'rackly', 'atencion', 'RalDetalle.tsx'), 'utf8')
check('detalles RQ/RAL ya no fuerzan turno (la BD estampa el vigente del cierre)', !detalleRq.includes('turnoEnCurso()') && !detalleRal.includes('turnoEnCurso()'))

const migracion = fs.readFileSync(path.join(process.cwd(), 'supabase', 'migrations', '20261216_cierre_almacen.sql'), 'utf8')
check('migración: tabla almacen_cierres auditada', migracion.includes('CREATE TABLE IF NOT EXISTS public.almacen_cierres') && migracion.includes('cerrado_por'))
check('migración: guard de cierre solo almacenero/admin', migracion.includes("ARRAY['admin', 'almacenero']"))
check('migración: rechaza fechas futuras', migracion.includes('FECHA_FUTURA'))
check('migración: trigger universal de datación (tomas)', migracion.includes('trg_rq_tomas_datacion') && migracion.includes('almacen_fecha_vigente()'))
check('migración: backfill histórico por hora Lima', migracion.includes("AT TIME ZONE 'America/Lima'"))
check('migración: índices para el reporte', migracion.includes('idx_tomas_fecha_almacen') && migracion.includes('idx_ral_items_fecha_almacen'))
check('migración: RPCs v12/v13 con p_turno y estampado', migracion.includes('p_turno text') && migracion.includes('turno_almacen_normalizado(p_turno)'))
const migraTurno = fs.readFileSync(path.join(process.cwd(), 'supabase', 'migrations', '20261216b_cierre_turno.sql'), 'utf8')
check('migración v2: el CIERRE fija el TURNO (columna + RPC 3 args)', migraTurno.includes('ADD COLUMN IF NOT EXISTS turno') && migraTurno.includes('almacen_cerrar(p_fecha date, p_por text, p_turno text)'))
check('migración v2: turno VIGENTE como fuente (fallback hora Lima solo bootstrap)', migraTurno.includes('almacen_turno_vigente()') && migraTurno.includes("RETURN almacen_turno_vigente();"))
check('migración: sobreescrituras limpias de overloads viejos', migracion.includes('DROP FUNCTION IF EXISTS public.rq_atender_item(uuid, numeric, text, jsonb, date, boolean)'))

const hook = fs.readFileSync(path.join(process.cwd(), 'src', 'hooks', 'useRegistrosRealtime.ts'), 'utf8')
check('hook: canal realtime almacen_cierres', hook.includes("'almacen_cierres'"))

// fechaLimaISO sigue intacto (hora real de auditoría)
check('fechaLimaISO conserva el reloj Lima (auditoría, frontera de día)', fechaLimaISO('2026-12-16T05:00:00Z') === '2026-12-16' && fechaLimaISO('2026-12-17T04:59:00Z') === '2026-12-16' && fechaLimaISO('2026-12-17T05:00:00Z') === '2026-12-17')

// turnoPorHoraLima queda como regla del almacén (fallback bootstrap/evaluación)
check('turnoPorHoraLima sigue disponible (regla 07:45–19:44)', turnoPorHoraLima(new Date('2026-12-16T12:45:00Z')) === 'T1')

console.log(`\nOK cierre_almacen: ${ok} checks`)
