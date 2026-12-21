'use client'

/**
 * RACKLY — Capa de datos de la RQ de Atención a Línea (módulo Atención).
 *
 * Principios de aislamiento (igual que modulos.ts):
 *   · SOLO consulta/escrive SUS tablas (rq_atenciones, rq_atencion_items)
 *     y lee Storage para la foto de la RQ (bucket atencion-rq).
 *   · Las ubicaciones de producto se consultan con los lectores de Racks
 *     (fetchStockPorCodigoRPC) y Piso (stockPisoBuscar) — SOLO LECTURA.
 *   · PUENTE Atención↔Tránsito (2026-10-23): las atenciones por lote van por
 *     RPC atómica (rq_atender_lote / rq_revertir_origen) que SÍ toca
 *     recepcion_registros (columna transito) y posiciones — SIEMPRE del lado
 *     de la BD, nunca el cliente; aquí solo se invoca y se lee el historial.
 *   · atender/revertir van por RPC atómico (rq_atender_item/rq_revertir_item)
 *     con respaldo optimista si la RPC no estuviera disponible.
 */

import { dataClient } from '@/lib/supabase/client'
import { nuevoUuid } from '@/lib/rackly/recepcion-idempotencia'
import { FECHA_INICIO_TRANSITO } from '@/lib/rackly/transito-core'
import { terminoBusquedaSeguro, redondearCantidad } from '@/lib/rackly/formato'
import { construirOrBusquedaRq, MAX_IDS_MATERIALES } from '@/lib/rackly/busqueda-rq'
import { exigirActualizadas, exigirBorradas, avisarBorradoFiltrado } from '@/lib/rackly/eliminacion-honesta'

// ═══════════════════════════════════════════════════════════════════
// TIPOS
// ═══════════════════════════════════════════════════════════════════

export const ESTADOS_RQ = ['Pendiente', 'En proceso', 'Atendido'] as const

export type RqAtencion = {
  id: string
  createdAt: string
  fecha: string
  numeroRq: string
  ordenProduccion: string
  productoCodigo: string
  productoDescripcion: string
  /** T1/T2 — calculado por la app con la regla del almacén (turno.ts).
   *  Es el TURNO DEL SISTEMA (hora de registro), no el de la hoja. */
  turno: string
  /** Task 35: turno de la HOJA FÍSICA de la RQ (004=T1 · 005=T2).
   *  '' o NULL = histórico sin dato: el filtro usa el turno del sistema. */
  turnoRq: string
  /** Línea/área que pide la RQ (campo "Línea:" del documento físico). */
  linea: string
  solicitante: string
  /** 'Pendiente' | 'En proceso' | 'Atendido' (lo mantiene la RPC). */
  estado: string
  fotoUrl: string
  notas: string
  usuarioId: string
  usuarioNombre: string
  usuarioCorreo: string
  /** Auditoría de ediciones (Task 26): más reciente primero, máx 20. */
  ediciones: RqEdicionLog[]
  /** 2026-12-01: ya atendida en el sistema externo Big Magic (evita reabrir
   *  documentos procesados allá). p_por guarda quién la marcó. */
  bigMagicAtendido: boolean
  bigMagicAt: string
  bigMagicPor: string
  /** 2026-12-01 (turno 4): cobertura Big Magic POR ARTÍCULO — la llena
   *  listarRqs con el agregado de rq_atencion_items (0/0 fuera de la lista:
   *  el detalle la calcula con sus ítems cargados). */
  bigMagicOk: number
  bigMagicTotal: number
}

/** Entrada del historial de ediciones (columna rq_atenciones.ediciones). */
export type RqEdicionLog = {
  en: string
  usuarioId: string
  usuarioNombre: string
  usuarioCorreo: string
  resumen: {
    encabezado: number
    materialesEditados: number
    materialesAgregados: number
    materialesQuitados: number
  }
  cambios: Record<string, unknown>[]
}

/** Material de una edición: CON id = actualizar · SIN id = agregar.
 *  Los materiales que faltan en la lista se ELIMINAN (solo si no tienen
 *  atención registrada — la valida la RPC y validarEdicionRq). */
export type ItemEditarRq = {
  id?: string
  orden: number
  codigo: string
  descripcion: string
  unidad: string
  cantidad: number
}

/** Campos del encabezado corregibles (parcial: solo los presentes). */
export type EncabezadoEditarRq = Partial<{
  numeroRq: string
  ordenProduccion: string
  productoCodigo: string
  productoDescripcion: string
  linea: string
  solicitante: string
  notas: string
  fecha: string
  turno: string
  /** Task 35: turno de la hoja física (004=T1 · 005=T2); '' = sin indicar. */
  turnoRq: string
}>

export type ResultadoEdicionRq = { rq: RqAtencion; items: RqItem[]; cambios: number }

export type RqItem = {
  id: string
  rqId: string
  orden: number
  codigo: string
  descripcion: string
  unidad: string
  cantidad: number
  cantidadAtendida: number
  usuarioAtencion: string
  atendidoEn: string
  /** 2026-12-01 (turno 4): transacción ya hecha en Big Magic PARA ESTE
   *  artículo (culminado de despacho). Fuente de verdad del indicador. */
  bigMagicAtendido: boolean
  bigMagicAt: string
  bigMagicPor: string
  /** 2026-12-02: fecha de vencimiento del producto atendido — null si el
   *  producto no la tiene (sinVencimiento=true). */
  fechaVencimiento: string | null
  sinVencimiento: boolean
}

/** 2026-12-02: decisión de vencimiento al atender un artículo (RQ y RAL).
 *  Si el producto no tiene vencimiento, sin=true y fecha=null. En las salidas
 *  directas desde Racks/Piso (RqSalidaConfirmador) no se envía: la RPC queda
 *  con fecha=null y sin=false (salida sin registro de vencimiento). */
export type VencimientoAtencion = { fecha: string | null; sin: boolean }

export type NuevoRqItem = {
  codigo: string
  descripcion: string
  unidad: string
  cantidad: number
}

export type RqCompleta = { rq: RqAtencion; items: RqItem[] }

type UsuarioCtx = { id: string; nombre: string; correo: string }

/** Estado DERIVADO de un material (no se guarda: 1 sola fuente de verdad).
 *  FIX 2026-12-16: compara con redondeo a 6 decimales — un residuo binario
 *  de resta float (7e-14) ya no puede dejar un ítem completo 'En proceso'. */
export function estadoDeItem(it: Pick<RqItem, 'cantidad' | 'cantidadAtendida'>): string {
  const cant = redondearCantidad(it.cantidad)
  const atendida = redondearCantidad(it.cantidadAtendida)
  if (atendida >= cant && cant > 0) return 'Atendido'
  if (atendida > 0) return 'En proceso'
  return 'Pendiente'
}

export function pendienteDeItem(it: Pick<RqItem, 'cantidad' | 'cantidadAtendida'>): number {
  return redondearCantidad(Math.max(it.cantidad - it.cantidadAtendida, 0))
}

// ═══════════════════════════════════════════════════════════════════
// HELPERS INTERNOS
// ═══════════════════════════════════════════════════════════════════

function toNum(v: unknown): number {
  if (typeof v === 'number') return v
  const n = parseFloat(String(v ?? '0'))
  return isNaN(n) ? 0 : n
}

function str(v: unknown): string {
  return (v as string | null)?.toString() ?? ''
}

function mapRq(r: Record<string, unknown>): RqAtencion {
  return {
    id: r.id as string,
    createdAt: str(r.created_at),
    fecha: str(r.fecha),
    numeroRq: str(r.numero_rq),
    ordenProduccion: str(r.orden_produccion),
    productoCodigo: str(r.producto_codigo),
    productoDescripcion: str(r.producto_descripcion),
    turno: str(r.turno) || 'T1',
    turnoRq: str(r.turno_rq),
    linea: str(r.linea),
    solicitante: str(r.solicitante),
    estado: str(r.estado) || 'Pendiente',
    fotoUrl: str(r.foto_url),
    notas: str(r.notas),
    usuarioId: str(r.usuario_id),
    usuarioNombre: str(r.usuario_nombre),
    usuarioCorreo: str(r.usuario_correo),
    ediciones: Array.isArray(r.ediciones)
      ? (r.ediciones as unknown[]).map(mapEdicion)
      : [],
    bigMagicAtendido: r.big_magic_atendido === true,
    bigMagicAt: str(r.big_magic_at),
    bigMagicPor: str(r.big_magic_por),
    // Cobertura por artículo: la llena listarRqs (agregado). 0/0 = sin dato.
    bigMagicOk: 0,
    bigMagicTotal: 0,
  }
}

function mapEdicion(v: unknown): RqEdicionLog {
  const r = (v ?? {}) as Record<string, unknown>
  const res = (r.resumen ?? {}) as Record<string, unknown>
  return {
    en: str(r.en),
    usuarioId: str(r.usuario_id),
    usuarioNombre: str(r.usuario_nombre),
    usuarioCorreo: str(r.usuario_correo),
    resumen: {
      encabezado: toNum(res.encabezado),
      materialesEditados: toNum(res.materiales_editados),
      materialesAgregados: toNum(res.materiales_agregados),
      materialesQuitados: toNum(res.materiales_quitados),
    },
    cambios: Array.isArray(r.cambios) ? (r.cambios as Record<string, unknown>[]) : [],
  }
}

function mapItem(r: Record<string, unknown>): RqItem {
  return {
    id: r.id as string,
    rqId: str(r.rq_id),
    orden: toNum(r.orden),
    codigo: str(r.codigo),
    descripcion: str(r.descripcion),
    unidad: str(r.unidad),
    cantidad: toNum(r.cantidad),
    cantidadAtendida: toNum(r.cantidad_atendida),
    usuarioAtencion: str(r.usuario_atencion),
    atendidoEn: str(r.atendido_en),
    fechaVencimiento: r.fecha_vencimiento ? String(r.fecha_vencimiento).slice(0, 10) : null,
    sinVencimiento: r.sin_vencimiento === true,
    bigMagicAtendido: r.big_magic_atendido === true,
    bigMagicAt: str(r.big_magic_at),
    bigMagicPor: str(r.big_magic_por),
  }
}

/** Recalcula el estado del encabezado según sus materiales (respaldo RPC). */
async function recalcularEstadoRq(rqId: string): Promise<void> {
  const { data: items, error: eItems } = await dataClient
    .from('rq_atencion_items')
    .select('cantidad, cantidad_atendida')
    .eq('rq_id', rqId)
  if (eItems) throw eItems
  const filas = (items ?? []) as Record<string, unknown>[]
  // FIX 2026-12-16: mismo redondeo que estadoDeItem — residuos binarios no
  // deciden el estado del encabezado.
  const pendientes = filas.filter(
    (f) => redondearCantidad(toNum(f.cantidad_atendida)) < redondearCantidad(toNum(f.cantidad))
  ).length
  const algunoAtendido = filas.some((f) => toNum(f.cantidad_atendida) > 0)
  // v2 (Task 26): regla CANÓNICA unificada con las RPCs (atender/revertir/
  // editar): Atendido = nada pendiente · En proceso = hay algo atendido ·
  // Pendiente = nada atendido. Antes 'pendientes === filas.length' dejaba
  // 'Pendiente' una RQ con atención parcial.
  const estado =
    filas.length === 0 ? 'Pendiente' : pendientes === 0 ? 'Atendido' : algunoAtendido ? 'En proceso' : 'Pendiente'
  // FIX auditoría 2026-10-22 (P3): el resultado del UPDATE no se revisaba — un
  // fallo dejaba el encabezado de la RQ con estado viejo y sin rastro.
  // HONESTIDAD (auditoría 2026-11-01): además del error explícito, 0 filas
  // de vuelta = RLS filtró el UPDATE en silencio (misma clase que el DELETE
  // filtrado del bug T173) — la RQ quedaba con estado viejo tras atender.
  const { data, error: eEstado } = await dataClient
    .from('rq_atenciones')
    .update({ estado })
    .eq('id', rqId)
    .select('id')
  if (eEstado) throw eEstado
  exigirActualizadas(
    data,
    1,
    'El estado de la RQ NO se actualizó (tu rol no permite editarla). Recarga y verifica el estado real.'
  )
}

// ═══════════════════════════════════════════════════════════════════
// LISTADO / LECTURA
// ═══════════════════════════════════════════════════════════════════

export type FiltrosRq = {
  busqueda?: string
  estado?: string
  /** Task 35: fecha exacta (YYYY-MM-DD) de la columna fecha. */
  fecha?: string
  /** Task 35: turno del RQ (T1/T2). Historicos sin turno_rq caen al turno
   *  del sistema: or=(turno_rq.eq.X,and(turno_rq.is.null,turno.eq.X)). */
  turno?: string
  /** Filtro por LÍNEA (2026-12-05): valores CRUDOS de la BD agrupados por
   *  claveLineaFiltro (el panel los trae de construirOpcionesLinea) —
   *  .in('linea', raws) conserva count 'exact' y paginación intactas. */
  lineaRaw?: string[]
  /** «(sin línea)»: columna linea vacía o NULL. */
  lineaVacia?: boolean
  limit?: number
  offset?: number
}

/**
 * Ids de RQ cuyo MATERIAL (items: codigo/descripcion) coincide con el
 * término. Los materiales viven SOLO en rq_atencion_items — el encabezado
 * trae el producto de la OP, no lo pedido — y el usuario busca por código
 * de material (p.ej. "118" = ÁCIDO CÍTRICO). Capado a MAX_IDS_MATERIALES
 * para mantener la URL del or() dentro de límites seguros.
 */
async function buscarIdsPorMateriales(seguro: string): Promise<string[]> {
  const { data, error } = await dataClient
    .from('rq_atencion_items')
    .select('rq_id')
    .or(`codigo.ilike.%${seguro}%,descripcion.ilike.%${seguro}%`)
    .limit(MAX_IDS_MATERIALES)
  if (error) throw error
  return Array.from(
    new Set(((data ?? []) as Record<string, unknown>[]).map((f) => String(f.rq_id ?? '')))
  )
}

/**
 * DB1 (auditoría 2026-10-30): RQ existentes con ESTE número exacto.
 * El caso real (RQ 2026008365 registrada 2 veces a 16 min por el mismo
 * usuario, producto con variación de OCR) demostró que la idempotencia por
 * `id` (rq_crear_completa) NO cubre el mismo `numero_rq` con id distinto.
 * No hay constraint UNIQUE en numero_rq a propósito: pueden existir hojas
 * físicas distintas que compartan número (caso 0000192590) — por eso el
 * guard es una ADVERTENCIA informada en la UI, no un bloqueo duro.
 */
export async function buscarRqPorNumero(
  numeroRq: string,
  excluirId?: string
): Promise<RqAtencion[]> {
  const n = numeroRq.trim()
  if (!n) return []
  const { data, error } = await dataClient
    .from('rq_atenciones')
    .select('*')
    .eq('numero_rq', n)
    .order('created_at', { ascending: false })
    .limit(5)
  if (error) throw error
  return (data ?? [])
    .map(mapRq)
    .filter((r) => r.id !== excluirId)
}

export async function listarRqs(
  filtros: FiltrosRq = {}
): Promise<{ filas: RqAtencion[]; total: number }> {
  const limit = filtros.limit ?? 50
  const offset = filtros.offset ?? 0
  let q = dataClient
    .from('rq_atenciones')
    .select('*', { count: 'exact' })
    .order('fecha', { ascending: false })
    .order('created_at', { ascending: false })
    .range(offset, offset + limit - 1)

  // Búsqueda en encabezado Y materiales: el id.in.(…) va DENTRO del MISMO
  // or() (semántica «coincide encabezado O material», paginación intacta).
  // Si la lectura de items falla, se degrada a la búsqueda de encabezado
  // (comportamiento previo — nunca peor). Ver busqueda-rq.ts.
  const busqueda = terminoBusquedaSeguro(filtros.busqueda ?? '')
  if (busqueda) {
    let idsMateriales: string[] = []
    try {
      idsMateriales = await buscarIdsPorMateriales(busqueda)
    } catch (err: unknown) {
      console.warn('[listarRqs] búsqueda por materiales no disponible:', err)
    }
    q = q.or(construirOrBusquedaRq(busqueda, idsMateriales))
  }
  const estado = (filtros.estado ?? '').trim()
  if (estado && estado !== 'todos') q = q.eq('estado', estado)

  // Task 35: filtro por FECHA exacta (la columna de la lista).
  const fecha = (filtros.fecha ?? '').trim()
  if (/^\d{4}-\d{2}-\d{2}$/.test(fecha)) q = q.eq('fecha', fecha)

  // Task 35: filtro por TURNO DEL RQ (hoja 004/005). Las filas históricas
  // sin turno_rq se filtran por su turno del sistema (fallback COALESCE):
  // el filtro siempre coincide con lo que muestra la columna Turno.
  const turnoF = (filtros.turno ?? '').trim()
  if (turnoF === 'T1' || turnoF === 'T2') {
    q = q.or(`turno_rq.eq.${turnoF},and(turno_rq.is.null,turno.eq.${turnoF})`)
  }

  // Filtro por LÍNEA (2026-12-05): los valores CRUDOS los trae el panel
  // (todas las variantes OCR que agrupan bajo la etiqueta elegida — «Línea
  // 13» incluye 'LINEA 13', 'LINEL 13'…). El .in() respeta el count exacto
  // y la paginación; NULL/vacío («(sin línea)») va por rama aparte.
  if (filtros.lineaRaw && filtros.lineaRaw.length > 0) {
    q = q.in('linea', filtros.lineaRaw)
  } else if (filtros.lineaVacia) {
    q = q.or('linea.is.null,linea.eq.""')
  }

  const { data, error, count } = await q
  if (error) throw error
  const filas = ((data ?? []) as Record<string, unknown>[]).map(mapRq)
  // Cobertura Big Magic POR ARTÍCULO (turno 4): un agregado por página
  // (rq_items_rq_idx cubre rq_id) — sin contadores desnormalizados ni
  // carreras. Si la lectura falla se degrada a 0/0 (la fila muestra la
  // marca de encabezado) — nunca bloquea la lista.
  const ids = filas.map((f) => f.id)
  if (ids.length > 0) {
    // Auditoría 2026-12-18: paginar por filas (.range) — PostgREST trunca en
    // max_rows (~1000) y los chips Big Magic quedaban falsos en páginas con
    // muchas RQs (patrón de listarRals). Si una lectura falla se degrada a
    // 0/0 como antes — nunca bloquea la lista.
    const cobertura = new Map<string, { ok: number; total: number }>()
    for (let from = 0; ; from += 1000) {
      const { data: cov, error: eCov } = await dataClient
        .from('rq_atencion_items')
        .select('rq_id, big_magic_atendido')
        .in('rq_id', ids)
        .range(from, from + 999)
      if (!eCov) {
        for (const c of (cov ?? []) as { rq_id: string; big_magic_atendido: boolean | null }[]) {
          const acc = cobertura.get(c.rq_id) ?? { ok: 0, total: 0 }
          acc.total += 1
          if (c.big_magic_atendido === true) acc.ok += 1
          cobertura.set(c.rq_id, acc)
        }
      }
      if (eCov || !cov || cov.length < 1000) break
    }
    for (const f of filas) {
      const c = cobertura.get(f.id)
      f.bigMagicOk = c?.ok ?? 0
      f.bigMagicTotal = c?.total ?? 0
    }
  }
  return { filas, total: count ?? (data ?? []).length }
}

/** Valores CRUDOS de línea de TODAS las RQ (una sola columna, ~1.3K filas —
 *  se pide UNA vez al montar el panel; el desplegable los agrupa con
 *  construirOpcionesLinea). */
export async function listarValoresLineaRq(): Promise<string[]> {
  const { data, error } = await dataClient.from('rq_atenciones').select('linea')
  if (error) throw error
  return ((data ?? []) as { linea: string | null }[]).map((r) => r.linea ?? '')
}

/** RQ completa: encabezado + materiales ordenados (para la vista de detalle). */
export async function obtenerRqCompleta(id: string): Promise<RqCompleta> {
  const { data: rq, error: eRq } = await dataClient
    .from('rq_atenciones')
    .select('*')
    .eq('id', id)
    .maybeSingle()
  if (eRq) throw eRq
  if (!rq) throw new Error('La RQ ya no existe (puede haber sido eliminada).')

  const { data: items, error: eItems } = await dataClient
    .from('rq_atencion_items')
    .select('*')
    .eq('rq_id', id)
    .order('orden', { ascending: true })
  if (eItems) throw eItems

  return {
    rq: mapRq(rq as Record<string, unknown>),
    items: ((items ?? []) as Record<string, unknown>[]).map(mapItem),
  }
}

// ═══════════════════════════════════════════════════════════════════
// CREACIÓN
// ═══════════════════════════════════════════════════════════════════

export type NuevoRq = {
  fecha: string
  numeroRq: string
  ordenProduccion: string
  productoCodigo: string
  productoDescripcion: string
  turno: string
  /** Task 35: turno de la hoja física (004=T1 · 005=T2). Opcional:
   *  '' = sin indicar (históricos) — la BD guarda NULL. */
  turnoRq?: string
  /** Línea/área de producción (L1, L2, JARABES…). Vacío = no indicada. */
  linea: string
  solicitante: string
  notas?: string
  fotoUrl?: string
}

/**
 * Crea la RQ con sus materiales. ATÓMICA e IDEMPOTENTE (Task 25):
 *
 *   · El id lo genera QUIEN LLAMA (el formulario lo mantiene estable entre
 *     reintentos de la misma intención de guardado) — antes se generaba aquí
 *     y cada reintento traía un id nuevo: la "idempotencia" jamás chocaba con
 *     la PK y la RQ se duplicaba tras una respuesta perdida.
 *   · Camino preferente: RPC rq_crear_completa — header + items en UNA
 *     transacción en la BD (si una toma falla, no queda nada a medias) y con
 *     recuperación idempotente de items faltantes en el reintento.
 *   · Respaldo (RPC no disponible): insert en 2 fases CON recuperación —
 *     duplicate del header → se completan los items faltantes; si los items
 *     fallan, se intenta limpiar el header (best-effort) y se propaga el error.
 */
export async function crearRq(
  datos: NuevoRq,
  items: NuevoRqItem[],
  usuario: UsuarioCtx,
  idPreasignado?: string
): Promise<string> {
  const id = idPreasignado?.trim() || nuevoUuid()
  const p = payloadRpcCrearRq(datos, items, usuario, id)

  // ── Camino 1: RPC atómica (transacción completa en la BD) ──
  const { data, error: eRpc } = await dataClient.rpc('rq_crear_completa', {
    p_rq: p.p_rq,
    p_items: p.p_items,
  })
  if (!eRpc && data) return typeof data === 'string' ? data : id
  // RPC ausente (deploy viejo): caemos al respaldo cliente. Cualquier otro
  // error de la RPC es REAL (validación/BD) y se propaga — no se enmascara.
  const msgRpc = eRpc?.message ?? ''
  if (!/pgrst20[24]|not found|does not exist|schema cache/i.test(msgRpc)) {
    throw eRpc ?? new Error('Error desconocido en rq_crear_completa')
  }

  // ── Camino 2: respaldo cliente en 2 fases CON recuperación ──
  const { error: eRq } = await dataClient.from('rq_atenciones').insert({
    id,
    fecha: datos.fecha,
    numero_rq: datos.numeroRq,
    orden_produccion: datos.ordenProduccion,
    producto_codigo: datos.productoCodigo,
    producto_descripcion: datos.productoDescripcion,
    turno: datos.turno || 'T1',
    turno_rq: datos.turnoRq || null,
    linea: datos.linea ?? '',
    solicitante: datos.solicitante,
    estado: 'Pendiente',
    foto_url: datos.fotoUrl ?? '',
    notas: datos.notas ?? '',
    usuario_id: usuario.id,
    usuario_nombre: usuario.nombre,
    usuario_correo: usuario.correo,
  })
  if (eRq) {
    const msg = (eRq.message ?? '').toLowerCase()
    if (msg.includes('duplicate') || msg.includes('already exists')) {
      // Reintento con el MISMO id: el header ya estaba (primera llamada
      // llegó a medias). Completamos los materiales que falten — devolver
      // éxito sin materiales era el bug original (Task 25).
      await asegurarItemsRq(id, items)
      return id
    }
    throw eRq
  }
  if (items.length > 0) {
    const { error: eItems } = await dataClient.from('rq_atencion_items').insert(
      items.map((it, i) => ({
        rq_id: id,
        orden: i,
        codigo: it.codigo,
        descripcion: it.descripcion,
        unidad: it.unidad,
        cantidad: it.cantidad,
        cantidad_atendida: 0,
      }))
    )
    if (eItems) {
      // No dejar una RQ cabeza sin materiales: si el borrador se puede
      // quitar (permisos de delete), se quita y el reintento parte limpio.
      // Si los permisos no alcanzan, el reintento con el MISMO id entra por
      // la rama duplicate y completa los items — el sistema converge igual.
      // BEST-EFFORT: no lanza (enmascararía eItems); si la RLS filtró el
      // delete queda cabecera huérfana VISIBLE hasta el reintento — aviso.
      const { data: borrada } = await dataClient
        .from('rq_atenciones')
        .delete()
        .eq('id', id)
        .select('id')
      avisarBorradoFiltrado(borrada, 1, 'rq-atencion.registrarRq.rollback')
      throw eItems
    }
  }
  return id
}

/**
 * Payload de la RPC rq_crear_completa (PURO — testeable con esbuild+node).
 * El cliente manda fecha/textos ya recortados; la RPC aplica defaults y
 * coalesce defensivos.
 */
export function payloadRpcCrearRq(
  datos: NuevoRq,
  items: NuevoRqItem[],
  usuario: UsuarioCtx,
  id: string
): { p_rq: Record<string, unknown>; p_items: Record<string, unknown>[] } {
  return {
    p_rq: {
      id,
      fecha: datos.fecha,
      numero_rq: datos.numeroRq,
      orden_produccion: datos.ordenProduccion,
      producto_codigo: datos.productoCodigo,
      producto_descripcion: datos.productoDescripcion,
      turno: datos.turno || 'T1',
      turno_rq: datos.turnoRq || '',
      linea: datos.linea ?? '',
      solicitante: datos.solicitante,
      foto_url: datos.fotoUrl ?? '',
      notas: datos.notas ?? '',
      usuario_id: usuario.id,
      usuario_nombre: usuario.nombre,
      usuario_correo: usuario.correo,
    },
    p_items: items.map((it, i) => ({
      orden: i,
      codigo: it.codigo,
      descripcion: it.descripcion,
      unidad: it.unidad,
      cantidad: it.cantidad,
    })),
  }
}

/** Inserta los materiales que falten de una RQ (recuperación de reintento). */
async function asegurarItemsRq(rqId: string, items: NuevoRqItem[]): Promise<void> {
  if (items.length === 0) return
  const { count, error: eCount } = await dataClient
    .from('rq_atencion_items')
    .select('id', { count: 'exact', head: true })
    .eq('rq_id', rqId)
  if (eCount) throw eCount
  if ((count ?? 0) > 0) return // ya tenía materiales: nada por recuperar
  const { error: eItems } = await dataClient.from('rq_atencion_items').insert(
    items.map((it, i) => ({
      rq_id: rqId,
      orden: i,
      codigo: it.codigo,
      descripcion: it.descripcion,
      unidad: it.unidad,
      cantidad: it.cantidad,
      cantidad_atendida: 0,
    }))
  )
  if (eItems) throw eItems
}

// ═══════════════════════════════════════════════════════════════════
// EDICIÓN SUPERVISADA (Task 26 — el supervisor corrige líneas erradas)
// ═══════════════════════════════════════════════════════════════════

/**
 * Valida la edición de una RQ con las MISMAS reglas que la RPC
 * rq_editar_rq (una sola fuente de verdad en la BD; esto es el espejo
 * para feedback inmediato en el diálogo y para el no-op del guardado).
 * Devuelve la lista de problemas; [] = la edición es válida.
 */
export function validarEdicionRq(
  items: ItemEditarRq[],
  actuales: RqItem[]
): string[] {
  const errores: string[] = []
  if (items.length === 0) {
    return ['La RQ debe conservar al menos un material. Si ya no sirve, usa Eliminar RQ.']
  }
  const ids = new Set<string>()
  for (const it of items) {
    const id = (it.id ?? '').trim()
    const codigo = it.codigo.trim().toUpperCase()
    if (id) {
      if (ids.has(id)) errores.push(`El material ${codigo || id} viene dos veces en la edición.`)
      ids.add(id)
    }
    if (!codigo) errores.push('Hay materiales sin código: completa o elimina esa fila.')
    else if (!(it.cantidad > 0)) {
      errores.push(`La cantidad de ${codigo} debe ser mayor que cero.`)
    }
    if (!id) continue // material nuevo: no tiene atención registrada
    const previo = actuales.find((a) => a.id === id)
    if (!previo) {
      errores.push(`El material ${codigo} ya no existe en la RQ: recarga la pantalla e inténtalo de nuevo.`)
      continue
    }
    // Task 34: la regla solo aplica cuando la edición CAMBIA la cantidad.
    // Un item SOBREATENDIDO (la atención admite "atender más de lo pedido" y
    // estadoDeItem ya reconoce el excedente) llega con cantidad < cantidadAtendida
    // SIN que el usuario lo toque: marcarlo como error dejaba TODA la RQ
    // ineditable (Guardar deshabilitado siempre → "no me deja guardar").
    if (it.cantidad !== previo.cantidad && it.cantidad < previo.cantidadAtendida) {
      errores.push(
        `${previo.codigo}: pides ${fmtNum(it.cantidad)} pero ya se atendieron ${fmtNum(previo.cantidadAtendida)} — primero revierte su atención.`
      )
    }
    if (
      previo.cantidadAtendida > 0 &&
      (codigo !== previo.codigo.trim().toUpperCase() || it.unidad.trim() !== previo.unidad.trim())
    ) {
      errores.push(
        `${previo.codigo}: con atención registrada no se puede cambiar el código ni la unidad (revierte primero).`
      )
    }
  }
  for (const a of actuales) {
    if (!ids.has(a.id) && a.cantidadAtendida > 0) {
      errores.push(
        `${a.codigo}: tiene ${fmtNum(a.cantidadAtendida)} atendidos — revierte su atención antes de quitarlo de la RQ.`
      )
    }
  }
  return errores
}

function fmtNum(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toLocaleString('es-PE', { maximumFractionDigits: 3 })
}

/** Payload PURO de la RPC rq_editar_rq (testeable con esbuild+node). */
export function payloadRpcEditarRq(
  rqId: string,
  encabezado: EncabezadoEditarRq,
  items: ItemEditarRq[],
  usuario: UsuarioCtx
): {
  p_rq_id: string
  p_encabezado: Record<string, string>
  p_items: Record<string, unknown>[]
  p_usuario_id: string | null
  p_usuario_nombre: string
  p_usuario_correo: string
} {
  // Encabezado: solo los campos presentes (la RPC compara y aplica).
  const p_encabezado: Record<string, string> = {}
  const CAMPOS: Array<[keyof EncabezadoEditarRq, string]> = [
    ['numeroRq', 'numero_rq'],
    ['ordenProduccion', 'orden_produccion'],
    ['productoCodigo', 'producto_codigo'],
    ['productoDescripcion', 'producto_descripcion'],
    ['linea', 'linea'],
    ['solicitante', 'solicitante'],
    ['notas', 'notas'],
    ['fecha', 'fecha'],
    ['turno', 'turno'],
    ['turnoRq', 'turno_rq'],
  ]
  for (const [k, col] of CAMPOS) {
    if (encabezado[k] !== undefined) p_encabezado[col] = String(encabezado[k] ?? '')
  }
  return {
    p_rq_id: rqId,
    p_encabezado,
    p_items: items.map((it, i) => ({
      // el orden canónico lo manda el índice del arreglo (el UI muestra en ese orden)
      orden: Number.isInteger(it.orden) ? it.orden : i,
      ...(it.id?.trim() ? { id: it.id.trim() } : {}),
      codigo: it.codigo.trim().toUpperCase(),
      descripcion: it.descripcion.trim(),
      unidad: it.unidad.trim(),
      cantidad: it.cantidad,
    })),
    p_usuario_id: usuario.id?.trim() || null,
    p_usuario_nombre: usuario.nombre || '',
    p_usuario_correo: usuario.correo || '',
  }
}

/**
 * Edita la RQ (encabezado + diff declarativo de materiales) en UNA
 * transacción en la BD: RPC rq_editar_rq.
 *
 * Integridad física (la RPC rechaza con mensaje claro):
 *   · cantidad CAMBIADA a < cantidad_atendida     → CANTIDAD_MENOR_ATENDIDA
 *     (Task 34: un item sobreatendido SIN modificar no rechaza — antes la
 *      regla manta dejaba ineditables las RQ con "atender más de lo pedido")
 *   · código/unidad de un material con atención   → ITEM_CON_ATENCION
 *   · eliminar material con atención registrada   → ITEM_CON_ATENCION
 *
 * Sin respaldo cliente A PROPOSITO (diferencia con crearRq): la migración
 * SQL se aplica a producción ANTES de desplegar este frontend, así que no
 * existe ventana real sin RPC; simular el diff en el cliente escribiría en
 * varias peticiones sin transacción (peor que fallar claro). Si la RPC no
 * estuviera disponible, el mensaje pide actualizar la pestaña.
 */
/** Estado de la marca Big Magic derivado de la COBERTURA de artículos
 *  (turno 4): 'nada' → ámbar outline · 'parcial' → AMARILLO (hay artículos
 *  sin marcar — pedido del almacén: amarillo en vez de verde) · 'total' →
 *  verde. RQ sin ítems usa la marca de encabezado (legado). ÚNICA fuente
 *  del color: lista, detalle y encabezado comparten esta función. */
export function estadoBigMagicRq(
  r: Pick<RqAtencion, 'bigMagicAtendido' | 'bigMagicOk' | 'bigMagicTotal'>
): 'nada' | 'parcial' | 'total' {
  if (r.bigMagicTotal > 0) {
    if (r.bigMagicOk >= r.bigMagicTotal) return 'total'
    if (r.bigMagicOk > 0) return 'parcial'
    return 'nada'
  }
  return r.bigMagicAtendido ? 'total' : 'nada'
}

/** Estado de la REVISIÓN DE TURNO derivado del ledger (2026-12-16):
 *  'sin_tomas' → sin atenciones (no se muestra nada) · 'total' → VERDE
 *  (todas las líneas revisadas por el turno siguiente) · cualquier caso
 *  restante → AMARILLO ('parcial' o 'pendiente'). ÚNICA fuente del color:
 *  lista (FilaRqTabla), detalle y encabezado comparten esta función.
 *  PURO (testeable sin red). */
export function estadoRevisionTurno(r: { total: number; rev: number }): 'sin_tomas' | 'pendiente' | 'parcial' | 'total' {
  if (r.total <= 0) return 'sin_tomas'
  if (r.rev >= r.total) return 'total'
  if (r.rev > 0) return 'parcial'
  return 'pendiente'
}

/** Agregación PURA de revisiones de turno por RQ (testeable sin red):
 *  filas mínimas {rq_id, rev_turno_at} → {rqId: {total, rev}}. */
export function agregarRevisionPorRq(
  filas: { rq_id: string; rev_turno_at: string | null }[]
): Record<string, { total: number; rev: number }> {
  const acc: Record<string, { total: number; rev: number }> = {}
  for (const f of filas) {
    const id = String(f.rq_id ?? '')
    if (!id) continue
    const e = acc[id] ?? (acc[id] = { total: 0, rev: 0 })
    e.total += 1
    if (f.rev_turno_at) e.rev += 1
  }
  return acc
}

/** Marca/desmarca UN ARTÍCULO como con transacción hecha en Big Magic
 *  (turno 4 — paridad con marcarRqBigMagic). La RPC revalida el rol. */
export async function marcarRqItemBigMagic(itemId: string, atendido: boolean, usuarioNombre: string): Promise<void> {
  const { error } = await dataClient.rpc('rq_item_marcar_big_magic', {
    p_item_id: itemId,
    p_atendido: atendido,
    p_por: usuarioNombre.trim(),
  })
  if (error) throw error
}

/** Marca/desmarca una RQ como atendida en el sistema externo Big Magic.
 *  La RPC revalida el rol (admin/almacenero/supervisores) — el guard de UI
 *  es solo cortesía. Sin defaults en la firma (convención sin_defaults). */
export async function marcarRqBigMagic(id: string, atendido: boolean, usuarioNombre: string): Promise<void> {
  const { error } = await dataClient.rpc('rq_marcar_big_magic', {
    p_id: id,
    p_atendido: atendido,
    p_por: usuarioNombre.trim(),
  })
  if (error) throw error
}

export async function editarRq(
  rqId: string,
  encabezado: EncabezadoEditarRq,
  items: ItemEditarRq[],
  usuario: UsuarioCtx
): Promise<ResultadoEdicionRq> {
  const p = payloadRpcEditarRq(rqId, encabezado, items, usuario)
  const { data, error } = await dataClient.rpc('rq_editar_rq', p)
  if (!error && data) {
    const r = data as Record<string, unknown>
    return {
      rq: mapRq((r.rq ?? {}) as Record<string, unknown>),
      items: ((r.items ?? []) as Record<string, unknown>[]).map(mapItem),
      cambios: toNum(r.cambios),
    }
  }
  const msg = error?.message ?? ''
  if (/pgrst20[24]|not found|does not exist|schema cache/i.test(msg)) {
    throw new Error(
      'La edición de RQ aún no está disponible en esta conexión: recarga la pestaña (F5) e inténtalo de nuevo.'
    )
  }
  throw error ?? new Error('Error desconocido al editar la RQ')
}

// ═══════════════════════════════════════════════════════════════════
// TOMAS DE ATENCIÓN (Task 27 — ledger rq_atencion_tomas)
// ═══════════════════════════════════════════════════════════════════

/**
 * Posición de una salida que se registra como atención de la RQ.
 * La usan las rutas de salida de Racks/Piso (RqSalidaConfirmador) para dejar
 * en el ledger DESDE DÓNDE salió el material.
 */
export type TomaUbicacion = {
  /** Etiqueta legible de la posición (mismo formato que el app). */
  ubicacion: string
  cantidad: number
  /** racks | piso (transito/manual los decide la RPC). */
  origen?: 'racks' | 'piso'
}

/** Fila del ledger de tomas (rq_atencion_tomas). */
export type TomaLedger = {
  id: string
  origen: string
  /** Positivo = salida · Negativo = reversa. */
  cantidad: number
  ubicacion: string
  /** Saldo de la posición TRAS la toma (exacto en ruta racks del puente). */
  saldoResultante: number | null
  usuarioNombre: string
  fecha: string
  lote: string
  /** T1/T2 del turno registrado por el trigger ('' = históricos previos al FIX 2026-11-12: derivar de la hora). */
  turno: string
  /** Check INFORMATIVO «Revisado» (2026-12-07): marca de auditoría del
   *  supervisor — no cambia cantidades ni saldos (rq_toma_marcar_revisada).
   *  2026-12-08: el tablero por líneas TAMBIÉN informa las salidas revisadas
   *  de artículos aún sin Big Magic (parciales revisados). */
  revisado: boolean
  revisadoPor: string
  /** ISO de la BD ('' = sin revisar). */
  revisadoEn: string
  /** 2026-12-16: revisión de TURNO del procedimiento (2º check del desglose).
   *  El check que hoy se muestra como «Mov. Big Magic» es el de arriba
   *  (revisado_*); este lo pone el turno SIGUIENTE cuando revisa los
   *  movimientos — SOLO registra quién y cuándo, no interfiere con nada
   *  (sin guard Big Magic, sin tocar cantidades/saldos/estado). */
  revTurnoAt: string
  revTurnoPor: string
  /** v11 (2026-12-08): la decisión de vencimiento de ESTA atención — cada
   *  línea conserva la suya (atender en 2 tramos con fechas distintas ya NO
   *  sobrescribe la primera). null/false = históricos sin decisión propia →
   *  el desglose cae al badge del ítem (referencia). */
  fechaVencimiento: string | null
  sinVencimiento: boolean
}

/** Agrupación por posición para la vista «Revisar». */
export type RevisionPosicion = {
  ubicacion: string
  origen: 'racks' | 'piso'
  /** Neto sacado de ESTA posición para esta RQ (reversas descontadas). */
  sacado: number
  /** Saldo que quedó AL MOMENTO de la última toma (si la BD lo reportó). */
  saldoAlMomento: number | null
  /** Saldo HOY en esa posición (lookup de stock actual; null = sin dato). */
  saldoActual: number | null
  /** Toma(s) crono de esta posición (incluye sus reversas). */
  tomas: TomaLedger[]
  usuarios: string[]
  ultimaFecha: string
}

/** Resultado de «Revisar» un material: desde dónde se atendió y saldos. */
export type RevisionAtencion = {
  posiciones: RevisionPosicion[]
  /** Descontado de guías en tránsito (puente QR). */
  desdeTransito: { sacado: number; tomas: TomaLedger[] } | null
  /** Atención digitada (botón Atender) sin posición registrada + sus reversas. */
  manualSinPosicion: { sacado: number; tomas: TomaLedger[] } | null
  /** Total revertido (absoluto) en el ledger. */
  totalRevertido: number
  /** Suma de salidas NETAS con posición conocida (racks+piso). */
  coberturaConPosicion: number
}

/** Lista el ledger de tomas de un material (cronológico). */
export async function listarTomasDeItem(itemId: string): Promise<TomaLedger[]> {
  if (!itemId.trim()) return []
  const { data, error } = await dataClient
    .from('rq_atencion_tomas')
    .select('*')
    .eq('item_id', itemId)
    .order('creado_en', { ascending: true })
    .limit(500)
  if (error) throw error
  return ((data ?? []) as Record<string, unknown>[]).map((r) => ({
    id: String(r.id ?? ''),
    origen: str(r.origen),
    cantidad: toNum(r.cantidad),
    ubicacion: str(r.ubicacion),
    saldoResultante: r.saldo_resultante === null || r.saldo_resultante === undefined ? null : toNum(r.saldo_resultante),
    usuarioNombre: str(r.usuario_nombre),
    fecha: str(r.creado_en),
    lote: str(r.lote),
    turno: str(r.turno),
    revisado: r.revisado === true,
    revisadoPor: str(r.revisado_por),
    revisadoEn: str(r.revisado_en),
    revTurnoAt: str(r.rev_turno_at),
    revTurnoPor: str(r.rev_turno_por),
    fechaVencimiento:
      r.fecha_vencimiento === null || r.fecha_vencimiento === undefined
        ? null
        : String(r.fecha_vencimiento).slice(0, 10),
    sinVencimiento: r.sin_vencimiento === true,
  }))
}

/** Marca/desmarca el check INFORMATIVO «Revisado» de una toma del ledger.
 *  SOLO auditoría: la RPC rechaza cambios de cantidades por diseño (el
 *  UPDATE solo toca revisado/revisado_por/revisado_en) y valida el rol
 *  (admin, almacenero, supervisores) igual que Big Magic. */
export async function marcarTomaRevisada(
  tomaId: string,
  revisado: boolean,
  revisadoPor: string
): Promise<void> {
  const { error } = await dataClient.rpc('rq_toma_marcar_revisada', {
    p_toma_id: tomaId,
    p_revisado: revisado,
    p_revisado_por: revisadoPor,
  })
  if (error) throw error
}

/** Marca/desmarca la REVISIÓN DE TURNO (2026-12-16) de una toma: el turno
 *  siguiente confirma que revisó el procedimiento del movimiento. SOLO
 *  auditoría — la RPC rq_toma_marcar_revision solo toca rev_turno_* y NO se
 *  congela con Big Magic (independiente por diseño del pedido del almacén). */
export async function marcarRevisionTurno(
  tomaId: string,
  revisado: boolean,
  revisadoPor: string
): Promise<void> {
  const { error } = await dataClient.rpc('rq_toma_marcar_revision', {
    p_toma_id: tomaId,
    p_revisado: revisado,
    p_revisado_por: revisadoPor,
  })
  if (error) throw error
}

/** Conteo de revisiones de turno para VARIAS RQs en UNA consulta (etiqueta
 *  del indicador verde/amarillo al costado de Big Magic en la lista).
 *  Devuelve {rqId: {total, rev}}; los RQs sin tomas no aparecen (total 0). */
export async function contarRevisionTurnoPorRqs(
  rqIds: string[]
): Promise<Record<string, { total: number; rev: number }>> {
  const ids = [...new Set(rqIds.filter((x) => x.trim()))]
  if (ids.length === 0) return {}
  // FIX 2026-12-17 (RQ 0000201750 — «Revisión 5/7» con 5 artículos): tomas
  // .item_id sin FK hacia rq_atencion_items — un material QUITADO por edición
  // deja huérfanas sus tomas; no aparecen en el desglose y nadie puede
  // marcarlas → el chip quedaba amarillo para siempre (aquí: el par
  // error+reversa de un código retirado tras el alta). Mismo descarte que el
  // tablero («toma huérfana no se informa», atencion-tablero.ts). Las
  // reversas SÍ cuentan: son marcables desde el desglose.
  const [tomas, items] = await Promise.all([
    dataClient
      .from('rq_atencion_tomas')
      .select('rq_id, item_id, rev_turno_at')
      .in('rq_id', ids)
      .limit(5000),
    dataClient.from('rq_atencion_items').select('id').in('rq_id', ids).limit(5000),
  ])
  if (tomas.error) throw tomas.error
  if (items.error) throw items.error
  const itemsVivos = new Set((items.data ?? []).map((i) => String(i.id)))
  return agregarRevisionPorRq(
    ((tomas.data ?? []) as Record<string, unknown>[])
      .filter((t) => itemsVivos.has(String(t.item_id ?? '')))
      .map((t) => ({
        rq_id: String(t.rq_id ?? ''),
        rev_turno_at: (t.rev_turno_at as string | null) ?? null,
      }))
  )
}

/**
 * Conteo de tomas del ledger POR ITEM — etiqueta «Ver atenciones (N)» del
 * desglosable en RqDetalle. PURO (testeable sin red): el llamador trae las
 * filas `item_id` de rq_atencion_tomas filtradas por rq_id.
 */
export function contarTomasPorItemFilas(
  filas: { item_id: string | null | undefined }[]
): Map<string, number> {
  const conteo = new Map<string, number>()
  for (const f of filas) {
    const id = (f.item_id ?? '').trim()
    if (!id) continue
    conteo.set(id, (conteo.get(id) ?? 0) + 1)
  }
  return conteo
}

/** Conteo real contra el ledger para todos los materiales de una RQ. */
export async function contarTomasPorItem(rqId: string): Promise<Map<string, number>> {
  if (!rqId.trim()) return new Map()
  const { data, error } = await dataClient
    .from('rq_atencion_tomas')
    .select('item_id')
    .eq('rq_id', rqId)
    .limit(2000)
  if (error) throw error
  return contarTomasPorItemFilas((data ?? []) as { item_id: string | null }[])
}

/**
 * Agregación PURA del ledger → vista «Revisar» (testeable sin red).
 * Agrupa tomas por posición (racks/piso), separa tránsito y manual, y
 * conecta el saldo ACTUAL de cada posición desde los mapas de stock.
 */
export function agregarRevision(
  tomas: TomaLedger[],
  saldoRacks: Map<string, number>,
  saldoPiso: Map<string, number>
): RevisionAtencion {
  const porPosicion = new Map<string, RevisionPosicion>()
  const transito: TomaLedger[] = []
  const manual: TomaLedger[] = []
  let totalRevertido = 0
  let cobertura = 0

  for (const t of tomas) {
    if (t.origen === 'reversa') totalRevertido += Math.abs(t.cantidad)
    if (t.origen === 'transito') {
      transito.push(t)
      continue
    }
    const conPosicion = (t.origen === 'racks' || t.origen === 'piso') && t.ubicacion.trim() !== ''
    if (conPosicion) {
      const previa = porPosicion.get(t.ubicacion)
      if (previa) {
        previa.sacado = redondearCantidad(previa.sacado + t.cantidad)
        if (t.cantidad > 0) cobertura = redondearCantidad(cobertura + t.cantidad)
        previa.tomas.push(t)
        if (t.saldoResultante !== null) previa.saldoAlMomento = t.saldoResultante
        if (t.usuarioNombre && !previa.usuarios.includes(t.usuarioNombre)) previa.usuarios.push(t.usuarioNombre)
        if (t.fecha > previa.ultimaFecha) previa.ultimaFecha = t.fecha
      } else {
        if (t.cantidad > 0) cobertura = redondearCantidad(cobertura + t.cantidad)
        porPosicion.set(t.ubicacion, {
          ubicacion: t.ubicacion,
          origen: t.origen === 'piso' ? 'piso' : 'racks',
          sacado: t.cantidad,
          saldoAlMomento: t.saldoResultante,
          saldoActual:
            t.origen === 'racks'
              ? (saldoRacks.get(t.ubicacion) ?? 0)
              : saldoPiso.has(t.ubicacion)
                ? Number(saldoPiso.get(t.ubicacion))
                : null,
          tomas: [t],
          usuarios: t.usuarioNombre ? [t.usuarioNombre] : [],
          ultimaFecha: t.fecha,
        })
      }
      continue
    }
    // Manual sin posición + reversas sin posición (revertir simple).
    manual.push(t)
  }

  return {
    posiciones: [...porPosicion.values()].sort(
      (a, b) => b.sacado - a.sacado || a.ubicacion.localeCompare(b.ubicacion)
    ),
    desdeTransito:
      transito.length > 0
        ? { sacado: redondearCantidad(transito.reduce((s, t) => s + t.cantidad, 0)), tomas: transito }
        : null,
    manualSinPosicion:
      manual.length > 0
        ? { sacado: redondearCantidad(manual.reduce((s, t) => s + t.cantidad, 0)), tomas: manual }
        : null,
    totalRevertido,
    coberturaConPosicion: cobertura,
  }
}

/**
 * «Revisar» un material (Task 27): desde qué posiciones se atendió y el saldo
 * de cada una. Combina el LEDGER (rq_atencion_tomas) con el stock ACTUAL de
 * Racks/Piso (solo lectura, mismos lectores que «Ver ubicación»).
 */
export async function revisarAtencionItem(
  item: Pick<RqItem, 'id' | 'codigo' | 'unidad' | 'cantidad' | 'cantidadAtendida'>
): Promise<RevisionAtencion> {
  const [tomas, stockRacks, stockPiso] = await Promise.all([
    listarTomasDeItem(item.id),
    import('@/lib/rackly/kardex')
      .then((m) => m.fetchStockPorCodigoRPC(item.codigo, false))
      .catch(() => null),
    import('@/lib/piso/api')
      .then((m) => m.stockPisoBuscar(item.codigo))
      .catch(() => []),
  ])

  // Mapas de saldo ACTUAL por posición (mismas etiquetas que el ledger).
  const saldoRacks = new Map<string, number>()
  for (const r of stockRacks ?? []) {
    saldoRacks.set(`B${r.bloque}·T${r.torre}·P${r.piso}·Pos${r.posicion}`, r.stock)
  }
  const saldoPiso = new Map<string, string>()
  for (const p of stockPiso ?? []) {
    if (p.ubicacion) saldoPiso.set(p.ubicacion, String(p.cantidad))
  }

  return agregarRevision(
    tomas,
    saldoRacks,
    new Map<string, number>([...saldoPiso].map(([k, v]) => [k, Number(v)]))
  )
}

// ═══════════════════════════════════════════════════════════════════
// ATENDER / REVERTIR (RPC atómica + respaldo optimista)
// ═══════════════════════════════════════════════════════════════════

/**
 * Payload PURO de p_toma para la RPC rq_atender_item (testeable con esbuild+node).
 * Normaliza el origen y recorta la ubicación; null = sin posiciones (la RPC
 * registra una toma 'manual').
 */
export function payloadRpcTomas(
  tomas?: TomaUbicacion[]
): Record<string, unknown>[] | null {
  if (!tomas || tomas.length === 0) return null
  return tomas.map((t) => ({
    origen: t.origen ?? 'manual',
    ubicacion: t.ubicacion.trim(),
    cantidad: redondearCantidad(t.cantidad),
  }))
}

/**
 * Registra cantidad atendida de un material. RPC atómica: valida el tope,
 * suma y recalcula el estado del encabezado en UNA transacción en la BD
 * (dos celulares atendiendo a la vez nunca sobrepasan lo pendiente).
 *
 * `tomas` (Task 27): posiciones desde donde salió físicamente el material
 * (rutas de salida de Racks/Piso con contexto RQ). La RPC las valida (la
 * suma debe ser la cantidad) y las deja en el ledger rq_atencion_tomas;
 * sin tomas registra una toma 'manual' para trazabilidad de quién atendió.
 */
export async function atenderItemRq(
  itemId: string,
  cantidad: number,
  usuarioNombre: string,
  tomas?: TomaUbicacion[],
  vencimiento?: VencimientoAtencion,
  /** 2026-12-16b (cierre de almacén): datación operativa — la FECHA y el
   *  TURNO de la jornada los fija el CIERRE del almacenero. Vacío → la BD
   *  estampa el turno VIGENTE; la hora real queda en creado_en. */
  turno?: string
): Promise<RqItem> {
  // Convención sin_defaults (pgrst203): SIEMPRE se envían TODOS los
  // parámetros — p_toma=null sin tomas; vencimiento null/false en las
  // salidas directas desde Racks/Piso (RqSalidaConfirmador), que no piden
  // fecha y se despachan normal (la RPC guarda la decisión tal cual).
  const args: Record<string, unknown> = {
    p_item_id: itemId,
    // FIX 2026-12-16: la cantidad suele venir de `pendiente = cantidad −
    // atendida` en float; se normaliza ANTES de la RPC (residuo 7e-14 → 0).
    p_cantidad: redondearCantidad(cantidad),
    p_usuario: usuarioNombre,
    p_toma: payloadRpcTomas(tomas),
    p_fecha_vencimiento: vencimiento ? vencimiento.fecha : null,
    p_sin_vencimiento: vencimiento ? vencimiento.sin : false,
    p_turno: turno ?? '',
  }
  const { data, error } = await dataClient.rpc('rq_atender_item', args)
  if (!error && data) return mapItem(data as Record<string, unknown>)

  // Respaldo (RPC no disponible): lectura → suma con guard optimista
  const razon = error?.message ?? ''
  if (/excede|mayor que cero|no encontrado|NO_AUTORIZADO/i.test(razon)) throw new Error(razon)
  const { data: previo, error: ePrevio } = await dataClient
    .from('rq_atencion_items')
    .select('*')
    .eq('id', itemId)
    .maybeSingle()
  if (ePrevio) throw ePrevio
  if (!previo) throw new Error('Artículo no encontrado')
  const itemPrevio = mapItem(previo as Record<string, unknown>)
  if (cantidad <= 0) throw new Error('La cantidad a atender debe ser mayor que cero')
  // v2 sobreatención: SIN tope superior — la salida física puede exceder lo
  // requerido (p. ej. formato por paleta 123 mil vs requerido 120 mil).
  // El estado pasa a 'Atendido' al alcanzar o superar la cantidad pedida.
  const nuevo = redondearCantidad(itemPrevio.cantidadAtendida + redondearCantidad(cantidad))
  const { data: upd, error: eUpd } = await dataClient
    .from('rq_atencion_items')
    .update({
      cantidad_atendida: nuevo,
      usuario_atencion: usuarioNombre || itemPrevio.usuarioAtencion,
      // Comparación normalizada: filas legacy con residuo float quedaban con
      // atendido_en=null aunque el estado las viera 'Atendido' (auditoría 2026-12-18).
      atendido_en: nuevo >= redondearCantidad(itemPrevio.cantidad) ? new Date().toISOString() : null,
    })
    .eq('id', itemId)
    .eq('cantidad_atendida', itemPrevio.cantidadAtendida) // guard optimista
    .select()
    .maybeSingle()
  if (eUpd) throw eUpd
  if (!upd)
    throw new Error('Otro usuario atendió este artículo al mismo tiempo. Recarga e intenta de nuevo.')
  await recalcularEstadoRq(itemPrevio.rqId)
  return mapItem(upd as Record<string, unknown>)
}

/** Revierte una atención equivocada (devuelve la cantidad al pendiente). */
export async function revertirItemRq(
  itemId: string,
  cantidad: number,
  /** 2026-12-16b: datación operativa de la reversa — turno VIGENTE del cierre. */
  turno?: string
): Promise<RqItem> {
  const { data, error } = await dataClient.rpc('rq_revertir_item', {
    p_item_id: itemId,
    p_cantidad: redondearCantidad(cantidad),
    p_turno: turno ?? '',
  })
  if (!error && data) return mapItem(data as Record<string, unknown>)

  const razon = error?.message ?? ''
  if (/mayor que cero|no encontrado|NO_AUTORIZADO/i.test(razon)) throw new Error(razon)
  const { data: previo, error: ePrevio } = await dataClient
    .from('rq_atencion_items')
    .select('*')
    .eq('id', itemId)
    .maybeSingle()
  if (ePrevio) throw ePrevio
  if (!previo) throw new Error('Artículo no encontrado')
  const itemPrevio = mapItem(previo as Record<string, unknown>)
  const nuevo = redondearCantidad(Math.max(itemPrevio.cantidadAtendida - redondearCantidad(cantidad), 0))
  const { data: upd, error: eUpd } = await dataClient
    .from('rq_atencion_items')
    .update({
      cantidad_atendida: nuevo,
      atendido_en: nuevo >= redondearCantidad(itemPrevio.cantidad) ? itemPrevio.atendidoEn : null,
    })
    .eq('id', itemId)
    .eq('cantidad_atendida', itemPrevio.cantidadAtendida)
    .select()
    .maybeSingle()
  if (eUpd) throw eUpd
  if (!upd)
    throw new Error('Otro usuario modificó este artículo al mismo tiempo. Recarga e intenta de nuevo.')
  await recalcularEstadoRq(itemPrevio.rqId)
  return mapItem(upd as Record<string, unknown>)
}

// ═══════════════════════════════════════════════════════════════════
// PUENTE ATENCIÓN ↔ TRÁNSITO (lote por QR — RPCs atómicas)
// ═══════════════════════════════════════════════════════════════════

export type TomaPuentePayload = {
  uuid: string
  recepcion_id: string
  ruta: 'transito' | 'posicion'
  cantidad: number
  rack: { bloque: string; torre: string; piso: string; posicion: string } | null
  piso: { nivel_id: string; posicion_id?: string; nivel_numero?: number | null } | null
  ubicacion: string
}

export type ResultadoLoteRq = {
  ok: boolean
  duplicado?: boolean
  total_atendido?: number
  tomas_ok?: number
  nuevo_atendido?: number
  pendiente_rq?: number
  estado_rq?: string
  /** Reversa (rq_revertir_origen). */
  total_revertido?: number
  tomas_revertidas?: number
  fallo?: { codigo: string; mensaje: string; toma: string | null }
}

/**
 * Registra la atención POR LOTE (todas las tomas del escaneo) con la RPC
 * atómica rq_atender_lote: descuenta guías en tránsito y/o registra salidas
 * de posiciones, actualiza el item y el estado de la RQ en UNA transacción.
 * All-or-nothing: si una toma falla, NADA queda escrito.
 */
export async function atenderLotePuente(args: {
  itemId: string
  batchUuid: string
  tomas: TomaPuentePayload[]
  confirmaExcedente: boolean
  turno: string
  usuario: { id: string; nombre: string; correo: string }
}): Promise<ResultadoLoteRq> {
  const { data, error } = await dataClient.rpc('rq_atender_lote', {
    p_item_id: args.itemId,
    p_batch_uuid: args.batchUuid,
    // FIX 2026-12-16: cada toma del puente se normaliza a 6 decimales —
    // la RPC valida la suma contra p_cantidad y el guard de excedente.
    p_tomas: args.tomas.map((t) => ({
      ...t,
      cantidad: redondearCantidad(t.cantidad),
    })) as unknown as Record<string, unknown>[],
    p_confirma_excedente: args.confirmaExcedente,
    p_turno: args.turno,
    p_usuario_id: args.usuario.id || null,
    p_usuario_nombre: args.usuario.nombre,
    p_usuario_correo: args.usuario.correo,
  })
  if (error) {
    // La RPC devuelve fallos estructurados; si falla por otro motivo (red, RPC
    // ausente), lo envolvemos con el mismo formato para una sola UI de error.
    const msg = error.message ?? 'Error desconocido'
    const pipe = msg.indexOf('|')
    return {
      ok: false,
      fallo: {
        codigo: pipe > 0 ? msg.slice(0, pipe) : 'RPC_ERROR',
        mensaje: pipe > 0 ? msg.slice(pipe + 1) : msg,
        toma: null,
      },
    }
  }
  return (data ?? {
    ok: false,
    fallo: { codigo: 'SIN_RESPUESTA', mensaje: 'La RPC no respondió', toma: null },
  }) as ResultadoLoteRq
}

/**
 * Revierte las atenciones del puente de un material (todas, o solo el lote
 * pedido): compensa guías (reversa_atencion) y re-ingresa posiciones con el
 * mismo lote, en UNA transacción (rq_revertir_origen).
 */
export async function revertirOrigenRq(
  itemId: string,
  batchUuid: string | null,
  turno: string,
  usuario: { id: string; nombre: string; correo: string }
): Promise<ResultadoLoteRq> {
  const { data, error } = await dataClient.rpc('rq_revertir_origen', {
    p_item_id: itemId,
    p_batch_uuid: batchUuid,
    p_turno: turno,
    p_usuario_id: usuario.id || null,
    p_usuario_nombre: usuario.nombre,
    p_usuario_correo: usuario.correo,
  })
  if (error) {
    const msg = error.message ?? 'Error desconocido'
    const pipe = msg.indexOf('|')
    return {
      ok: false,
      fallo: {
        codigo: pipe > 0 ? msg.slice(0, pipe) : 'RPC_ERROR',
        mensaje: pipe > 0 ? msg.slice(pipe + 1) : msg,
        toma: null,
      },
    }
  }
  return (data ?? {
    ok: false,
    fallo: { codigo: 'SIN_RESPUESTA', mensaje: 'La RPC no respondió', toma: null },
  }) as ResultadoLoteRq
}

export type LotePuenteDeItem = {
  lote: string
  rq: string
  tomas: number
  total: number
  ultimaToma: string
}

/**
 * Lista los LOTES del puente registrados para un material (leyendo los envíos
 * 'atencion'/'atencion_posicion' de las guías del mismo código). La usa el
 * diálogo de reversa para saber si un material tiene atenciones con origen.
 */
export async function listarLotesPuenteDeItem(
  itemId: string,
  codigo: string
): Promise<LotePuenteDeItem[]> {
  // FIX auditoría 2026-10-30 (T1): igualdad exacta en mayúsculas (el código
  // de recepcion_registros se guarda normalizado) — el .ilike(c) anterior
  // dejaba entrar comodines y no usaba el índice.
  const c = codigo.trim().toUpperCase()
  if (!c || !itemId.trim()) return []
  const { data, error } = await dataClient
    .from('recepcion_registros')
    .select('transito')
    .eq('codigo', c)
    .gte('fecha', FECHA_INICIO_TRANSITO)
    .limit(2000)
  if (error) throw error
  const porLote = new Map<string, LotePuenteDeItem>()
  for (const fila of (data ?? []) as Record<string, unknown>[]) {
    const envios = (fila.transito as Record<string, unknown> | null)?.envios
    if (!Array.isArray(envios)) continue
    for (const e of envios as Record<string, unknown>[]) {
      if (e.item_id !== itemId) continue
      const destino = String(e.destino ?? '')
      if (destino !== 'atencion' && destino !== 'atencion_posicion') continue
      if (!e.lote || e.reversa_de) continue
      const key = String(e.lote)
      const cant =
        destino === 'atencion' ? Number(e.cantidad ?? 0) : Number(e.cantidad_atencion ?? 0)
      const previa = porLote.get(key)
      if (previa) {
        previa.tomas += 1
        previa.total += cant
        if (String(e.fecha ?? '') > previa.ultimaToma) previa.ultimaToma = String(e.fecha ?? '')
      } else {
        porLote.set(key, {
          lote: key,
          rq: String(e.rq ?? ''),
          tomas: 1,
          total: cant,
          ultimaToma: String(e.fecha ?? ''),
        })
      }
    }
  }
  return [...porLote.values()].sort((a, b) => b.ultimaToma.localeCompare(a.ultimaToma))
}

// ═══════════════════════════════════════════════════════════════════
// ELIMINACIÓN (solo supervisores/admin — lo valida el componente)
// ═══════════════════════════════════════════════════════════════════

export async function eliminarRq(id: string): Promise<void> {
  // FIX Task 25: el HEADER PRIMERO. La política RLS de DELETE (solo
  // supervisores) se valida en el primer delete: si ese pasa, el usuario
  // tiene permiso y el de items pasará igual. Antes se borraban los items
  // primero — si el delete del header fallaba (red), quedaba una RQ visible
  // SIN materiales (pérdida parcial). Con este orden el peor caso es lo
  // contrario: items huérfanos INVISIBLES (basura inofensiva, sin impacto
  // en la UI ni en los totales).
  const { data: borrada, error: eRq } = await dataClient
    .from('rq_atenciones')
    .delete()
    .eq('id', id)
    .select('id')
  if (eRq) throw eRq
  // HONESTIDAD (patrón T173-00004281, auditoría 2026-10-31): la RLS de
  // rq_atenciones también filtra el DELETE por rol en silencio (HTTP 200,
  // 0 filas) — un operario veía «RQ eliminada» y la RQ seguía viva.
  exigirBorradas(
    borrada,
    1,
    'La RQ NO se eliminó (tu rol no permite borrar, o ya fue eliminada por otro usuario). Recarga la lista.'
  )
  // Items: MISMA política RLS que el header — si el header pasó, el delete
  // de items no puede ser filtrado (gate comentado arriba). Un 0 aquí es
  // legítimo solo si la RQ nació sin items; se cuenta pero no bloquea.
  const { data: itemsBorrados, error: eItems } = await dataClient
    .from('rq_atencion_items')
    .delete()
    .eq('rq_id', id)
    .select('id')
  if (eItems) throw eItems
  if ((itemsBorrados ?? []).length === 0) {
    // Cabecera borrada pero items NO: huérfanos invisibles (sin impacto en
    // UI ni totales — peor caso aceptado por diseño, ver orden header-first).
    console.warn(`[eliminarRq] RQ ${id}: header borrado, 0 items borrados (¿RQ sin items o filtro RLS).`)
  }
  // 2026-12-02 (raíz del «(sin RQ)» en el tablero): el LEDGER de tomas
  // también muere con la RQ. La FK rq_atencion_tomas_rq_id_fkey (CASCADE,
  // migración 20261202_fk_tomas_rq) ya lo garantiza en BD; este delete
  // explícito hace visible el conteo y cubre entornos sin la FK.
  const { data: tomasBorradas, error: eTomas } = await dataClient
    .from('rq_atencion_tomas')
    .delete()
    .eq('rq_id', id)
    .select('id')
  if (eTomas) throw eTomas
  if ((tomasBorradas ?? []).length === 0) {
    console.warn(`[eliminarRq] RQ ${id}: 0 tomas del ledger borradas (la FK CASCADE las eliminó o no tenía atenciones).`)
  }
}

// ═══════════════════════════════════════════════════════════════════
// FOTO DE LA RQ (bucket privado atencion-rq — patrón subirFotoGuia)
// ═══════════════════════════════════════════════════════════════════

export async function subirFotoRq(archivo: Blob, usuarioId: string): Promise<string> {
  // Validación previa (auditoría 2026-12-17): mismos límites que el bucket
  // server-side (20 MB + imágenes) — fallar aquí es más rápido y claro.
  if (archivo.type && !archivo.type.startsWith('image/')) {
    throw new Error('La foto debe ser una imagen (JPG, PNG o WebP)')
  }
  if (archivo.size > 20 * 1024 * 1024) {
    throw new Error('La foto supera el límite de 20 MB')
  }
  const base = (process.env.NEXT_PUBLIC_SUPABASE_URL ?? '').trim().replace(/\/+$/, '')
  const anon = (process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? '').trim()
  const { supabase } = await import('@/lib/supabase/client')
  const { data: sess } = await supabase.auth.getSession()
  const token = sess.session?.access_token
  if (!base || !anon) throw new Error('Configuración de Supabase incompleta')
  if (!token) throw new Error('Sesión expirada: vuelve a iniciar sesión para adjuntar la foto')
  const ruta = `${usuarioId}/${Date.now()}.jpg`
  const res = await fetch(`${base}/storage/v1/object/atencion-rq/${ruta}`, {
    method: 'POST',
    headers: {
      apikey: anon,
      authorization: `Bearer ${token}`,
      'content-type': 'image/jpeg',
      'x-upsert': 'false',
    },
    body: archivo,
  })
  if (!res.ok) {
// NOTA: si Storage falla ESTA función LANZA (el llamador decide si el registro
// de la RQ se bloquea o sigue sin foto).
    throw new Error(`Storage ${res.status}: ${(await res.text().catch(() => '')).slice(0, 140)}`)
  }
  return ruta
}

/**
 * BEST-EFFORT: borra la foto que quedó huérfana cuando la subida tuvo éxito
 * pero crearRq falló (Task 25 — sin esto el bucket privado acumula basura
 * que nadie referencia). Nunca lanza: el fallo de limpieza no debe tapar el
 * error real del guardado.
 */
export async function eliminarFotoRq(ruta: string): Promise<void> {
  const r = (ruta ?? '').trim()
  if (!r) return
  try {
    const base = (process.env.NEXT_PUBLIC_SUPABASE_URL ?? '').trim().replace(/\/+$/, '')
    const anon = (process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? '').trim()
    const { supabase } = await import('@/lib/supabase/client')
    const { data: sess } = await supabase.auth.getSession()
    const token = sess.session?.access_token
    if (!base || !anon || !token) return
    await fetch(`${base}/storage/v1/object/atencion-rq/${encodeURIComponent(r)}`, {
      method: 'DELETE',
      headers: { apikey: anon, authorization: `Bearer ${token}` },
    })
  } catch {
    // Limpieza oportunista: silenciosa por diseño.
  }
}
