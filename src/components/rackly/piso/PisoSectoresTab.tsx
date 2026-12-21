'use client'

import { useState, useEffect, useCallback, useRef, useMemo } from 'react'
import FechaVencimientoField from './FechaVencimientoField'
import {
  listarSectores,
  cargarPosicionesSector,
  stockDetallePosicion,
  stockDetalleNivel,
  obtenerPrimerNivel,
  obtenerNivelesPosicion,
  type NivelInfo,
  listarBloquesParaSelect,
  buscarBloquePorCodigo,
  crearBloque,
  resolverInfoBloques,
  registrarIngresoPosicion,
  registrarSalidaPosicion,
  registrarTrasladoPosicion,
  registrarDevolucionPosicion,
  editarLoteVencimientoPiso,
  type Sector,
  type PosicionConStock,
  cargarVistaColumna,
  type VistaPosicion,
  selectIn,
} from '@/lib/piso/api'
import { resolverPosicionTarget, firmaTarget, type PisoTargetPosicion } from '@/lib/piso/navegacion'
import { calcularTurno } from '@/lib/rackly/turno'
import { coincideBusqueda } from '@/lib/rackly/busqueda'
import { hoyISO } from '@/lib/rackly/formato'
import { puede } from '@/lib/rackly/permisos'
import { dataClient } from '@/lib/supabase/client'
import { useAuth } from '@/hooks/useAuth'
import { usePisoRealtime } from '@/hooks/usePisoRealtime'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter,
} from '@/components/ui/dialog'
import {
  AlertDialog, AlertDialogContent, AlertDialogTitle, AlertDialogDescription,
  AlertDialogCancel, AlertDialogFooter, AlertDialogHeader, AlertDialogAction,
} from '@/components/ui/alert-dialog'
import { Checkbox } from '@/components/ui/checkbox'
import { toast } from 'sonner'
import { extractError, proveedoresDe, requiereProveedor } from '@/lib/utils'
import { listarArticuloPorRecepcionId } from '@/lib/rackly/transito'
import { rotuloDesdeFila, prefillDesdeRotulo, type RotuloIngreso } from '@/lib/rackly/ingreso-qr'
import { parsearPayloadQR } from '@/lib/rackly/qr-rotulo'
import { LectorQR } from '@/components/rackly/transito/LectorQR'
import { puedeEditarLotePerfil, construirOpcionesLote, calcularAjusteCantidad } from '@/lib/rackly/lote'
import { nuevoUuid } from '@/lib/rackly/recepcion-idempotencia'
import { leerContextoSalidaRq, detectarRqParaSalida, type ContextoSalidaRq, type RqSalidaDetectada } from '@/lib/rackly/rq-contexto-salida'
import { RqSalidaConfirmador } from '@/components/rackly/atencion/RqSalidaConfirmador'
import { EditarLoteVencimientoDialog, type ArticuloAEditar } from '@/components/rackly/lote/EditarLoteVencimientoDialog'
import {
  Download, Loader2, ArrowDownToLine, ArrowUpFromLine, ArrowRightLeft,
  Layers3, BoxSelect, X, Plus, Trash2, RefreshCw, Package,
  RotateCcw, CalendarOff, Calendar, Warehouse, Sparkles, ChevronRight,
  Check, AlertTriangle, ToggleLeft, ToggleRight, Layers, ChevronDown, Lock,
  Clock, RotateCwIcon, TriangleAlert, MapPin,
  Pencil, ScanLine,
} from 'lucide-react'
import { mensajeError } from '@/lib/rackly/errores'

type DetailStock = { bloque_id: string; bloque_codigo: string; bloque_descripcion: string; bloque_unidad: string; cantidad: number; fecha_vencimiento: string; lote?: string }

type SalItem = {
  bloque_id: string
  bloque_codigo: string
  bloque_descripcion: string
  bloque_unidad: string
  cantidad: string
  stockActual: number
  fecha_vencimiento: string
  lote?: string
  selected: boolean
}
type BloqueOption = { id: string; codigo: string; descripcion: string; unidad: string }
type ActionMode = 'view' | 'ingreso' | 'salida' | 'traslado' | 'devolucion' | 'inc'

type RowEntry = {
  bloque_id: string
  codigo: string
  descripcion: string
  unidad: string
  cantidad: string
  fecha_vencimiento: string
  sin_vencimiento: boolean
  /** Código de lote FÍSICO digitado (trazabilidad) — igual que en Racks. */
  lote: string
  /** Opción explícita "Sin lote": deshabilita el campo y garantiza que NO viaja lote. */
  sin_lote: boolean
  /** Proveedor (1.1): obligatorio para etiquetas y film según proveedoresDe(). */
  proveedor: string
}

const EMPTY_ROW: RowEntry = { bloque_id: '', codigo: '', descripcion: '', unidad: '', cantidad: '', fecha_vencimiento: '', sin_vencimiento: false, lote: '', sin_lote: false, proveedor: '' }

// ═══════════════════════════════════════════════
//  ANIMATED COUNTER HOOK
// ═══════════════════════════════════════════════
function useAnimatedCounter(target: number, duration = 800) {
  const [count, setCount] = useState(0)
  const prevTarget = useRef(0)

  useEffect(() => {
    if (target === prevTarget.current) return
    const start = prevTarget.current
    const diff = target - start
    if (diff === 0) return
    const startTime = performance.now()
    let raf: number

    function tick(now: number) {
      const elapsed = now - startTime
      const progress = Math.min(elapsed / duration, 1)
      const eased = 1 - Math.pow(1 - progress, 3) // ease-out cubic
      setCount(Math.round(start + diff * eased))
      if (progress < 1) {
        raf = requestAnimationFrame(tick)
      }
    }

    raf = requestAnimationFrame(tick)
    prevTarget.current = target
    return () => cancelAnimationFrame(raf)
  }, [target, duration])

  return count
}

// ═══════════════════════════════════════════════
//  SKELETON LOADING COMPONENT
// ═══════════════════════════════════════════════
function SkeletonShimmer() {
  return (
    <div className="space-y-6">
      {/* Stats skeleton */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        {[1, 2, 3, 4].map((i) => (
          <div key={i} className="relative rounded-2xl border border-slate-700/30 bg-gradient-to-br from-slate-800/60 to-slate-800/20 p-4 overflow-hidden">
            <div className="absolute inset-0 bg-gradient-to-r from-transparent via-white/[0.03] to-transparent animate-[shimmer_2s_infinite]" />
            <div className="h-3 w-16 bg-slate-700/60 rounded-full mb-3" />
            <div className="h-7 w-12 bg-slate-700/40 rounded-lg" />
          </div>
        ))}
      </div>
      {/* Grid skeleton */}
      <div className="space-y-6">
        {[1, 2].map((i) => (
          <div key={i} className="rounded-2xl border border-slate-700/30 bg-gradient-to-b from-slate-800/50 to-slate-800/20 overflow-hidden">
            <div className="px-5 py-3 border-b border-slate-700/30 flex items-center gap-3">
              <div className="w-9 h-9 rounded-xl bg-slate-700/40 animate-pulse" />
              <div className="h-4 w-32 bg-slate-700/40 rounded-lg animate-pulse" />
            </div>
            <div className="p-4">
              <div className="flex flex-wrap gap-2">
                {Array.from({ length: 12 }).map((_, j) => (
                  <div key={j} className="w-[42px] h-10 rounded-xl bg-slate-700/30 animate-pulse" />
                ))}
              </div>
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}

export function PisoSectoresTab({ targetPosicion, onVolverAStock, volverLabel, onTargetConsumido }: {
  targetPosicion?: PisoTargetPosicion | null
  onVolverAStock?: () => void
  volverLabel?: string
  /** Avisa a page.tsx que el deep-link YA se consumió (para limpiarlo):
   *  sin esto, al re-montar Sectores (Radix desmonta TabsContent al cambiar
   *  de pestaña) el target persistente reabría solo el último diálogo. */
  onTargetConsumido?: () => void
}) {
  const { perfil } = useAuth()
  // Cuadro de permisos: crear movimientos de piso (ingreso/salida/traslado)
  const puedeCrearMovs = puede(perfil, 'piso_movimientos.crear')

  // ── Atención a Línea (RQ): confirmación tras dar salida (contexto efímero) ──
  // Solo si se llegó DESDE la RQ (sessionStorage): la salida puede registrarse
  // como atención o quedar como regularización pura (respuesta "No").
  const [rqConfirmer, setRqConfirmer] = useState<RqSalidaDetectada | null>(null)
  const [ctxRqBanner, setCtxRqBanner] = useState<ContextoSalidaRq | null>(null)
  useEffect(() => {
    setCtxRqBanner(leerContextoSalidaRq())
  }, [targetPosicion])

  const [sectores, setSectores] = useState<Sector[]>([])
  const [sectorFilter, setSectorFilter] = useState<string>('all')
  const [posiciones, setPosiciones] = useState<PosicionConStock[]>([])
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [busyExport, setBusyExport] = useState(false)
  const [selectedColumn, setSelectedColumn] = useState<string | null>(null) // null = dashboard, 'A' = columna A
  const [colDetail, setColDetail] = useState<VistaPosicion[]>([]) // datos de la tabla
  const [colDetailLoading, setColDetailLoading] = useState(false)

  const mountedRef = useRef(true)
  const justSelectedRef = useRef(false)

  // Detalle de posicion
  const [detail, setDetail] = useState<{
    posicionId: string; posicionNumero: number; subcolumnaCodigo: string; columnaLetra: string
    stock: DetailStock[]
  } | null>(null)
  const [mode, setMode] = useState<ActionMode>('view')

  // ── Editar lote/fecha/cantidad de artículos (almacenero/admin/supervisores) ──
  const puedeEditarDatosLote = puedeEditarLotePerfil(perfil)
  const [editLoteTarget, setEditLoteTarget] = useState<ArticuloAEditar | null>(null)
  // bloque_id REAL del artículo a editar (los IDs virtuales 'cat_*' no son editables)
  const [editLoteBloqueId, setEditLoteBloqueId] = useState('')
  // Nivel del bucket elegido: el stock de Piso vive por nivel (piso_movimiento_detalles
  // apunta a nivel_id), así que el ajuste de cantidad aterriza en ESA fila física.
  const [editLoteNivelId, setEditLoteNivelId] = useState('')
  // uuid del ajuste FIJO por sesión de edición: un reintento del guardado tras
  // fallo de red NO duplica el movimiento compensatorio (idempotencia uuid_sync).
  const editAjusteUuidRef = useRef('')
  const [editLoteBusy, setEditLoteBusy] = useState(false)

  // Ingreso state
  const [ingRows, setIngRows] = useState<RowEntry[]>([{ ...EMPTY_ROW }])
  // Key que se incrementa al abrir ingreso para forzar remount de FechaVencimientoField
  // (evita que conserve displayValue del ingreso anterior)
  const [ingresoKey, setIngresoKey] = useState(0)

  // Salida state
  const [salItems, setSalItems] = useState<SalItem[]>([])

  // Traslado state
  type TrItem = {
    bloque_id: string
    bloque_codigo: string
    bloque_descripcion: string
    bloque_unidad: string
    cantidad: string
    stockActual: number
    selected: boolean
    saldoMode: 'saldo' | 'ajustar'
    fecha_vencimiento: string
    lote?: string
  }
  const [trDestPos, setTrDestPos] = useState<PosicionConStock | null>(null)
  const [trItems, setTrItems] = useState<TrItem[]>([])
  const [trConfirmOpen, setTrConfirmOpen] = useState(false)
  // Destino ocupado alerta (traslado Piso)
  const [trDestOccupied, setTrDestOccupied] = useState<DetailStock[]>([])
  // Mapa bloque_id → nivel real en la POSICIÓN DESTINO: atribuye la salida del
  // stock existente (alerta destino ocupado) al nivel donde realmente está.
  const [trDestNivelDeBloque, setTrDestNivelDeBloque] = useState<Map<string, string>>(new Map())
  const [trDestAlertOpen, setTrDestAlertOpen] = useState(false)
  const [trSalidaBusy, setTrSalidaBusy] = useState<string | null>(null)
  const [trSalidaCant, setTrSalidaCant] = useState<Record<string, string>>({})
  const [trSalidaTotalFlags, setTrSalidaTotalFlags] = useState<Record<string, boolean>>({})

  // Devolucion state
  const [devRows, setDevRows] = useState<RowEntry[]>([{ ...EMPTY_ROW }])
  // Key para forzar remount de campos de fecha en devolucion
  const [devKey, setDevKey] = useState(0)

  // Historial state
  type HistorialItem = {
    id: string
    tipo: string
    fecha: string
    turno: string
    usuario_nombre: string | null
    bloque_codigo: string
    bloque_descripcion: string
    bloque_unidad: string
    cantidad: number
    fecha_vencimiento: string | null
    lote: string | null
    codigo_inc: string
  }
  const [historialOpen, setHistorialOpen] = useState(false)
  const [historialData, setHistorialData] = useState<HistorialItem[]>([])
  const [historialOffset, setHistorialOffset] = useState(0)
  const [historialLoading, setHistorialLoading] = useState(false)
  const [historialHasMore, setHistorialHasMore] = useState(false)

  // INC state
  const [incCodigo, setIncCodigo] = useState('')
  const [incDescripcion, setIncDescripcion] = useState('')
  const [incUn, setIncUn] = useState('')
  const [incCantidad, setIncCantidad] = useState('')
  const [incCodigoInc, setIncCodigoInc] = useState('')
  const [incFechaVencimiento, setIncFechaVencimiento] = useState('')
  const [incSinVencimiento, setIncSinVencimiento] = useState(false)
  // Lote físico del ingreso INC — igual que en ingreso/devolucion (informativo, opcional)
  const [incLote, setIncLote] = useState('')
  const [incSinLote, setIncSinLote] = useState(false)

  // Niveles de la posición seleccionada
  const [niveles, setNiveles] = useState<NivelInfo[]>([])
  const [selectedNivelId, setSelectedNivelId] = useState<string>('')
  // Traslado: nivel destino (+ su PROPIA lista de niveles; antes se pasaba la
  // lista del origen y el ID inicial del destino no matcheaba ninguna opción)
  const [trDestNivelId, setTrDestNivelId] = useState<string>('')
  const [trDestNiveles, setTrDestNiveles] = useState<NivelInfo[]>([])
  // FIX auditoría 2026-10-21 (P2): guard generacional para la carga de niveles
  // del destino del traslado (ver onClick de la lista DESTINO)
  const trDestGenRef = useRef(0)
  // Guard generacional para la carga de vista de columna: evita que una respuesta
  // lenta de la columna A pise colDetail cuando ya se pidió la columna B
  const colGenRef = useRef(0)
  // Stock por nivel (para vista desglosada)
  const [stockByNivel, setStockByNivel] = useState<Record<string, DetailStock[]>>({})
  // Codigos actuales en stock (para deteccion de rotacion en historial) — calculado una vez
  const historialCurrentCodigos = useMemo(() =>
    new Set(Object.values(stockByNivel).flat().map(s => s.bloque_codigo)),
  [stockByNivel])
  const [viewNivelTab, setViewNivelTab] = useState<string>('all') // 'all' o nivel_id
  const [singleNivelMode, setSingleNivelMode] = useState(false) // true = clic desde celda nivel (mostrar solo ese nivel)
  // Salida: tab de nivel seleccionado
  const [salNivelTab, setSalNivelTab] = useState<string>('all')
  // Salida: items derivados con cantidades correctas por nivel seleccionado
  const [salItemsByNivel, setSalItemsByNivel] = useState<SalItem[]>([])

  // Salida en masa: selección múltiple
  const [massMode, setMassMode] = useState(false)
  const [massSelected, setMassSelected] = useState<Set<string>>(new Set())
  const [massDialogOpen, setMassDialogOpen] = useState(false)
  const [massBusy, setMassBusy] = useState(false)
  const [massConfirmOpen, setMassConfirmOpen] = useState(false)
  // Datos cargados para el dialog de salida en masa
  type MassPosData = {
    pos: PosicionConStock
    niveles: NivelInfo[]
    stockByNivel: Record<string, DetailStock[]>
    stock: DetailStock[]
    selectedNivelIds: Set<string> // empty = all levels
  }
  const [massData, setMassData] = useState<Map<string, MassPosData>>(new Map())

  // Catalogo
  const [bloquesCatalogo, setBloquesCatalogo] = useState<BloqueOption[]>([])

  const [catalogoLoading, setCatalogoLoading] = useState(false)

  // Animated counters
  const animatedTotal = useAnimatedCounter(posiciones.length)
  const animatedOccupied = useAnimatedCounter(posiciones.filter((p) => p.stock > 0).length)
  const animatedEmpty = useAnimatedCounter(posiciones.length - posiciones.filter((p) => p.stock > 0).length)

  // ── Historial: cargar movimientos de la posicion ──
  // Cache de todos los items del historial para paginacion rapida del lado del cliente
  const [historialAllItems, setHistorialAllItems] = useState<HistorialItem[]>([])
  const HISTORIAL_PAGE_SIZE = 5
  // FIX auditoría 2026-10-21 (P3): guard generacional — abrir el historial de
  // A, cerrarlo y abrir el de B: si la respuesta lenta de A aterrizaba después,
  // el diálogo "Historial — B" mostraba los movimientos de A.
  const historialGenRef = useRef(0)

  const loadHistorial = useCallback(async () => {
    if (!detail) return
    const gen = ++historialGenRef.current
    setHistorialLoading(true)
    try {
      const nivelIds = niveles.map(n => n.id)
      if (nivelIds.length === 0) { setHistorialLoading(false); return }
      // 1) Obtener todos los movimiento_ids que tienen detalles en estos niveles.
      //    Paginado por id (orden estable): sin range, PostgREST puede truncar a
      //    max_rows y el historial perdería movimientos antiguos silenciosamente.
      const idRows: { movimiento_id: string }[] = []
      let histFrom = 0
      for (;;) {
        const { data: chunk, error: idErr } = await dataClient
          .from('piso_movimiento_detalles')
          .select('movimiento_id')
          .in('nivel_id', nivelIds)
          .order('id')
          .range(histFrom, histFrom + 999)
        if (idErr) throw idErr
        const rows = (chunk ?? []) as { movimiento_id: string }[]
        idRows.push(...rows)
        if (rows.length < 1000) break
        histFrom += 1000
      }
      const allMovIds = [...new Set(idRows.map((d) => d.movimiento_id))]
      if (allMovIds.length === 0) {
        if (gen !== historialGenRef.current) return
        setHistorialAllItems([])
        setHistorialData([])
        setHistorialHasMore(false)
        setHistorialLoading(false)
        return
      }
      // 2) Obtener TODOS los movimientos ordenados por fecha (orden cronologico real)
      //    selectIn trocea el .in() por 500 IDs: una URL con miles de UUIDs da 4xx
      const movData = await selectIn<{ id: string; tipo: string; turno: string | null; fecha: string; usuario_nombre: string | null; codigo_inc: string | null }>(
        'piso_movimientos',
        'id, tipo, turno, fecha, usuario_nombre, codigo_inc',
        'id',
        allMovIds,
      )
      movData.sort((a, b) => b.fecha.localeCompare(a.fecha))
      // 3) Obtener todos los detalles de estos movimientos en estos niveles
      //    (chunk 200: cada movimiento puede tener varios detalles; evita truncado)
      const detData = await selectIn<{ movimiento_id: string; cantidad: number; fecha_vencimiento: string | null; lote: string | null; bloque_id: string; nivel_id: string }>(
        'piso_movimiento_detalles',
        'movimiento_id, cantidad, fecha_vencimiento, lote, bloque_id, nivel_id',
        'movimiento_id',
        allMovIds,
        200,
      )
      const detDataFiltrada = detData.filter(d => nivelIds.includes(d.nivel_id))
      // 4) Obtener info de bloques — catálogo de Racks como fuente de verdad
      //    (resolución central; respaldo histórico para códigos fuera de catálogo)
      const uniqueBloqueIds = [...new Set(detDataFiltrada.map((d) => d.bloque_id))]
      const bloqMap = await resolverInfoBloques(uniqueBloqueIds)
      const movMap = new Map<string, { id: string; tipo: string; turno: string | null; fecha: string; usuario_nombre: string | null; codigo_inc: string | null }>((movData ?? []).map((m: { id: string; tipo: string; turno: string | null; fecha: string; usuario_nombre: string | null; codigo_inc: string | null }) => [m.id, m]))
      // 5) Crear items por detalle, manteniendo orden cronologico del movimiento
      const allItems: HistorialItem[] = []
      for (const mov of movData) {
        const movDets = detDataFiltrada.filter((d) => d.movimiento_id === mov.id)
        for (let di = 0; di < movDets.length; di++) {
          const d = movDets[di]
          const bloq = bloqMap.get(d.bloque_id)
          if (!bloq) continue
          allItems.push({
            // Incluir vencimiento/lote/índice: un mismo movimiento con 2 detalles del
            // mismo bloque y nivel (2 lotes o 2 vencimientos) generaba keys duplicadas
            id: `${mov.id}-${d.bloque_id}-${d.nivel_id}-${d.fecha_vencimiento ?? ''}-${d.lote ?? ''}-${di}`,
            tipo: mov.tipo ?? '',
            fecha: mov.fecha ?? '',
            turno: mov.turno ?? '',
            usuario_nombre: mov.usuario_nombre,
            bloque_codigo: bloq.codigo,
            bloque_descripcion: bloq.descripcion || '',
            bloque_unidad: bloq.unidad,
            cantidad: d.cantidad,
            fecha_vencimiento: d.fecha_vencimiento,
            lote: ((d as Record<string, unknown>).lote as string | null) ?? null,
            codigo_inc: mov.codigo_inc || '',
          })
        }
      }
      // 6) Guardar cache y mostrar primera pagina (solo si sigue vigente)
      if (gen !== historialGenRef.current || !mountedRef.current) return
      setHistorialAllItems(allItems)
      setHistorialData(allItems.slice(0, HISTORIAL_PAGE_SIZE))
      setHistorialOffset(HISTORIAL_PAGE_SIZE)
      setHistorialHasMore(allItems.length > HISTORIAL_PAGE_SIZE)
    } catch (err) {
      console.error('[Piso] Error cargando historial:', err)
      if (gen === historialGenRef.current) toast.error('Error al cargar historial')
    } finally {
      if (gen === historialGenRef.current) setHistorialLoading(false)
    }
  }, [detail, niveles])

  const loadMoreHistorial = useCallback(() => {
    const next = historialAllItems.slice(historialOffset, historialOffset + HISTORIAL_PAGE_SIZE)
    setHistorialData(prev => [...prev, ...next])
    setHistorialOffset(prev => prev + HISTORIAL_PAGE_SIZE)
    setHistorialHasMore(historialOffset + HISTORIAL_PAGE_SIZE < historialAllItems.length)
  }, [historialAllItems, historialOffset])

  const openHistorial = useCallback(() => {
    setHistorialOffset(0)
    setHistorialData([])
    setHistorialAllItems([])
    setHistorialOpen(true)
    loadHistorial()
  }, [loadHistorial])

  // Cargar sectores
  const loadSectores = useCallback(async () => {
    // FIX auditoría 2026-10-22 (P3): el catch silencioso dejaba el selector de
    // sectores vacío sin ningún aviso (el usuario concluía "no hay sectores").
    try {
      setSectores(await listarSectores())
    } catch (err: unknown) {
      toast.error('No se pudo cargar los sectores', { description: extractError(err) })
    }
  }, [])

  // Cargar posiciones del sector seleccionado.
  // Guard generacional: si el usuario cambia de sector mientras una carga anterior
  // sigue en vuelo, la respuesta vieja NO debe sobreescribir el grid (antes podía
  // mostrarse el sector A bajo el filtro del sector B).
  const loadPosicionesGenRef = useRef(0)
  const loadPosiciones = useCallback(async (silent = false) => {
    const gen = ++loadPosicionesGenRef.current
    const vigente = () => mountedRef.current && gen === loadPosicionesGenRef.current
    if (!silent) setLoading(true)
    try {
      if (sectorFilter === 'all') {
        const secs = await listarSectores()
        if (!vigente()) return
        setSectores(secs)
        if (secs.length > 0) {
          const data = await cargarPosicionesSector(secs[0].id)
          if (vigente()) { setPosiciones(data); setSectorFilter(secs[0].id) }
        } else {
          if (vigente()) setPosiciones([])
        }
      } else {
        const data = await cargarPosicionesSector(sectorFilter)
        if (vigente()) setPosiciones(data)
      }
    } catch (err: unknown) {
      const msg = mensajeError(err)
      if (vigente() && !silent) toast.error('Error al cargar posiciones', { description: msg })
    } finally {
      if (vigente()) setLoading(false)
    }
  }, [sectorFilter])

  const loadBloques = useCallback(async () => {
    setCatalogoLoading(true)
    try {
      const data = await listarBloquesParaSelect()
      if (mountedRef.current) {
        setBloquesCatalogo(data)
      }
    } catch (err) {
      console.error('[Piso] Error cargando catalogo:', err)
      if (mountedRef.current) toast.error('Error al cargar catalogo', { description: 'No se pudieron cargar los articulos.' })
    } finally {
      if (mountedRef.current) setCatalogoLoading(false)
    }
  }, [])

  // FIX auditoría 2026-10-21 (P2): separar el efecto de MONTAJE del efecto de
  // SECTOR. Antes loadPosiciones (dependiente de sectorFilter) estaba en las
  // deps del efecto de montaje: cambiar de sector re-ejecutaba TODO (sectores
  // + catálogo completo + posiciones 2-3 veces por toque).
  useEffect(() => { mountedRef.current = true; loadSectores(); loadBloques(); return () => { mountedRef.current = false } }, [loadSectores, loadBloques])
  // Posiciones: al montar y cada vez que cambia el sector (la identidad de
  // loadPosiciones cambia con sectorFilter → este efecto cubre ambos casos)
  useEffect(() => { loadPosiciones() }, [loadPosiciones])
  useEffect(() => { if (sectorFilter !== 'all') {
    // Las selecciones de salida masiva apuntan a posiciones del sector ANTERIOR:
    // mantenerlas procesaría posiciones que el usuario ya no ve.
    setMassSelected(new Set())
    setSelectedColumn(null)
    setColDetail([])
  } }, [sectorFilter])

  // ── DEEP-LINK desde Stock/FEFO/Stock INC (ubicación clickeable) ──
  // Llega targetPosicion vía page.tsx: se selecciona el sector (dispara la carga
  // de posiciones) y queda pendiente la apertura del detalle de la posición.
  const appliedTargetRef = useRef<string | null>(null)
  const pendingPosRef = useRef<{ sector: string; pid: string } | null>(null)
  useEffect(() => {
    if (!targetPosicion?.sector_id || !targetPosicion?.posicion_id) return
    const sig = firmaTarget(targetPosicion)
    if (appliedTargetRef.current === sig) return
    if (sectores.length === 0) return // aún cargando sectores: esperar
    appliedTargetRef.current = sig
    if (!sectores.some((s) => s.id === targetPosicion.sector_id)) {
      toast.error(`No se encontró el sector de la ubicación ${targetPosicion.ubicacion ?? ''}`)
      return
    }
    pendingPosRef.current = { sector: targetPosicion.sector_id, pid: targetPosicion.posicion_id }
    setSectorFilter(targetPosicion.sector_id) // dispara loadPosiciones (efecto de arriba)
  }, [targetPosicion, sectores])

  // Apertura del detalle pendiente: cuando las posiciones del sector destino
  // terminan de cargar, resuelve el target (por ID, fallback coordenadas) y
  // abre el MISMO diálogo de detalle que un clic manual en la celda — ahí es
  // donde se registran los movimientos (ingreso/salida/traslado/devolución/INC).
  useEffect(() => {
    const pending = pendingPosRef.current
    if (!pending) return
    // El usuario cambió de sector antes de que cargara: el deep-link quedó obsoleto
    if (pending.sector !== sectorFilter) { pendingPosRef.current = null; onTargetConsumido?.(); return }
    if (loading) return
    // FIX auditoría 2026-10-21 (P3): sector existe pero SIN posiciones — antes
    // la condición se cumplía para siempre (deep-link "pegado", sin mensaje y
    // sin consumir el target). Ahora se consume con un error claro.
    if (posiciones.length === 0) {
      pendingPosRef.current = null
      toast.error(`El sector de la ubicación ${targetPosicion?.ubicacion ?? ''} no tiene posiciones`)
      onTargetConsumido?.()
      return
    }
    pendingPosRef.current = null
    const pos = resolverPosicionTarget(posiciones, { sector_id: sectorFilter, posicion_id: pending.pid, columna_letra: targetPosicion?.columna_letra, posicion_numero: targetPosicion?.posicion_numero, subcolumna_codigo: targetPosicion?.subcolumna_codigo })
    if (!pos) {
      toast.error(`No se encontró la posición ${targetPosicion?.ubicacion ?? ''} en este sector`)
      onTargetConsumido?.()
      return
    }
    // Dejar la vista de columna coherente por detrás del diálogo (al cerrarlo
    // el usuario ve la columna donde está la posición)
    handleSelectColumn(pos.columnaLetra)
    handleClick(pos)
    onTargetConsumido?.() // consumido: limpiar el target en page.tsx
    // Auditoría 2026-12-18: targetPosicion en deps — si el usuario ya está en
    // el sector del deep-link, setSectorFilter es no-op y este efecto no se
    // re-ejecutaba (deep-link «mudo» hasta un realtime).
  }, [posiciones, loading, sectorFilter, targetPosicion])

  // Cargar vista de columna cuando se selecciona una
  const loadColumnDetail = useCallback(async (letra: string) => {
    if (sectorFilter === 'all') return
    const gen = ++colGenRef.current
    setColDetailLoading(true)
    try {
      const data = await cargarVistaColumna(sectorFilter, letra)
      if (mountedRef.current && gen === colGenRef.current) setColDetail(data)
    } catch (err) {
      console.error('[Piso] Error cargando vista columna:', err)
      if (mountedRef.current && gen === colGenRef.current) toast.error('Error al cargar columna')
    } finally {
      if (mountedRef.current && gen === colGenRef.current) setColDetailLoading(false)
    }
  }, [sectorFilter])

  function handleSelectColumn(letra: string) {
    setSelectedColumn(letra)
    const sec = sectores.find(s => s.id === sectorFilter)
    if ((sec?.n_niveles ?? 0) > 1) loadColumnDetail(letra)
  }

  // Realtime: auto-refresh positions when piso_movimientos changes (polling solo como respaldo si WebSocket cae)
  // CRÍTICO: NO refrescar cuando el usuario está en modo ingreso/devolución/traslado/salida/inc
  // porque eso causa re-renders que cierran el date picker nativo

  // Refs espejo para el refresco silencioso del detalle: los callbacks asíncronos
  // deben leer el estado VIGENTE (evita closures viejas que pisan datos nuevos).
  const detailRef = useRef(detail)
  useEffect(() => { detailRef.current = detail }, [detail])
  const modeRef = useRef(mode)
  useEffect(() => { modeRef.current = mode }, [mode])
  const nivelesRef = useRef(niveles)
  useEffect(() => { nivelesRef.current = niveles }, [niveles])
  const viewNivelTabRef = useRef(viewNivelTab)
  useEffect(() => { viewNivelTabRef.current = viewNivelTab }, [viewNivelTab])
  const detailRefreshBusyRef = useRef(false)

  /** Refresca en silencio el detalle de posición ABIERTO. Antes: si otra sesión
   *  retiraba/ingresaba mercadería de la posición que estabas viendo, los lotes
   *  del diálogo quedaban congelados ("pegados") hasta cerrar y reabrir — origen
   *  de "artículos en 0 que no desaparecen" y de salidas sobre stock ya inexistente
   *  (esa parte ahora también la bloquea validarStockSuficiente en api.ts). */
  const refreshDetailSilencioso = useCallback(async () => {
    const d = detailRef.current
    if (!d || modeRef.current !== 'view' || detailRefreshBusyRef.current) return
    detailRefreshBusyRef.current = true
    try {
      const nivs = nivelesRef.current
      const [stock, nivelStocks] = await Promise.all([
        stockDetallePosicion(d.posicionId),
        nivs.length > 0 ? Promise.all(nivs.map((n) => stockDetalleNivel(n.id))) : Promise.resolve([] as DetailStock[][]),
      ])
      const newSBN: Record<string, DetailStock[]> = {}
      nivs.forEach((n, i) => { newSBN[n.id] = (nivelStocks as DetailStock[][])[i] ?? [] })
      // Aplicar SOLO si sigue el mismo detalle abierto y el usuario no abrió un formulario
      if (mountedRef.current && modeRef.current === 'view' && detailRef.current?.posicionId === d.posicionId) {
        const tab = viewNivelTabRef.current
        const filteredStock = tab !== 'all'
          ? stock.filter((s) => (newSBN[tab] ?? []).some((n) => n.bloque_id === s.bloque_id && n.fecha_vencimiento === s.fecha_vencimiento))
          : stock
        setStockByNivel(newSBN)
        setDetail({ ...d, stock: filteredStock })
      }
    } catch { /* silencioso: el próximo evento realtime reintenta */ }
    finally { detailRefreshBusyRef.current = false }
  }, [])

  const silentRefreshPos = useCallback(() => {
    // No actualizar posiciones mientras el usuario interactúa con un formulario
    // Esto evita que el date picker se cierre por re-renders
    if (mode !== 'view') return
    loadPosiciones(true)
    // Lotes del diálogo de detalle abierto también en vivo (anti-"pegado")
    refreshDetailSilencioso()
    const sec = sectores.find(s => s.id === sectorFilter)
    if (selectedColumn && sectorFilter !== 'all' && (sec?.n_niveles ?? 0) > 1) {
      const gen = ++colGenRef.current
      cargarVistaColumna(sectorFilter, selectedColumn).then(d => {
        if (mountedRef.current && gen === colGenRef.current) setColDetail(d)
      }).catch(() => {})
    }
  }, [loadPosiciones, selectedColumn, sectorFilter, sectores, mode, refreshDetailSilencioso])
  usePisoRealtime(silentRefreshPos)

  // Filtrar catalogo para autocomplete
  function getFilteredCatalogo(prefix: 'ing' | 'dev', idx: number) {
    const rows = prefix === 'ing' ? ingRows : devRows
    const q = rows[idx]?.codigo.trim() || ''
    if (!q) return bloquesCatalogo.slice(0, 50)
    // Búsqueda multi-palabra unificada (auditoría 2026-11-23): «BIG COLA»
    // coincide aunque las palabras no estén contiguas en la descripción.
    return bloquesCatalogo.filter((b) => coincideBusqueda([b.codigo, b.descripcion], q))
  }

  // Agrupar posiciones por columna -> subcolumna
  const subPorCol = new Map<string, { letra: string; subcols: { codigo: string; pos: PosicionConStock[] }[] }>()
  for (const p of posiciones) {
    if (!subPorCol.has(p.columnaLetra)) subPorCol.set(p.columnaLetra, { letra: p.columnaLetra, subcols: [] })
    const col = subPorCol.get(p.columnaLetra)!
    let found = col.subcols.find((s) => s.codigo === p.subcolumnaCodigo)
    if (!found) { found = { codigo: p.subcolumnaCodigo, pos: [] }; col.subcols.push(found) }
    found.pos.push(p)
  }
  const columnas = [...subPorCol.values()].sort((a, b) => a.letra.localeCompare(b.letra))

  // Stats
  const occupied = posiciones.filter((p) => p.stock > 0).length
  const multiArt = posiciones.filter((p) => p.stock > 0 && p.bloques.length > 1).length
  const total = posiciones.length
  const empty = total - occupied
  const pct = total > 0 ? Math.round((occupied / total) * 100) : 0



  // Click posicion (nivelId opcional para seleccionar nivel especifico desde la tabla)
  const clickSeqRef = useRef(0)
  async function handleClick(pos: PosicionConStock | null, nivelId?: string) {
    if (!pos) return
    // FIX auditoría 2026-10-21 (P3): guard de secuencia — con doble toque
    // rápido en dos celdas, la respuesta lenta de la primera mostraba el
    // detalle de la posición equivocada (peligroso: el operario puede registrar
    // movimientos en la celda incorrecta si no revisa el breadcrumb).
    const seq = ++clickSeqRef.current
    try {
      const [stock, nivs] = await Promise.all([
        stockDetallePosicion(pos.posicionId),
        obtenerNivelesPosicion(pos.posicionId, pos.columnaLetra),
      ])
      if (seq !== clickSeqRef.current || !mountedRef.current) return // llegó un clic más reciente
      // Cargar stock por nivel (en paralelo)
      const stockPerNivel: Record<string, DetailStock[]> = {}
      if (nivs.length > 0) {
        const nivelStocks = await Promise.all(
          nivs.map((n) => stockDetalleNivel(n.id))
        )
        nivs.forEach((n, i) => { stockPerNivel[n.id] = nivelStocks[i] })
      }
      if (mountedRef.current && seq === clickSeqRef.current) {
        const filteredStock = nivelId ? stock.filter(s => {
          // Buscar en qué nivel está este bloque
          for (const niv of nivs) {
            if (niv.id === nivelId) {
              const nivelStock = stockPerNivel[niv.id] ?? []
              if (nivelStock.some(ns => ns.bloque_id === s.bloque_id && ns.fecha_vencimiento === s.fecha_vencimiento)) {
                return true
              }
            }
          }
          return false
        }) : stock

        setDetail({ posicionId: pos.posicionId, posicionNumero: pos.posicionNumero, subcolumnaCodigo: pos.subcolumnaCodigo, columnaLetra: pos.columnaLetra, stock: filteredStock })
        setNiveles(nivs)
        setSelectedNivelId(nivelId || (nivs.length > 0 ? nivs[0].id : ''))
        setStockByNivel(stockPerNivel)
        // Si viene de un clic en nivel específico, activar singleNivelMode
        const isSingleNivel = !!nivelId
        setSingleNivelMode(isSingleNivel)
        setViewNivelTab(nivelId || 'all')
        setMode('view')
        // Inicializar salItems/trItems con el stock filtrado (por nivel o todos)
        const itemsForActions = filteredStock.map((s) => ({
          bloque_id: s.bloque_id,
          bloque_codigo: s.bloque_codigo,
          bloque_descripcion: s.bloque_descripcion,
          bloque_unidad: s.bloque_unidad,
          cantidad: String(s.cantidad),
          stockActual: s.cantidad,
          fecha_vencimiento: s.fecha_vencimiento || '',
          selected: false,
        }))
        setSalItems(itemsForActions)
        setTrItems(itemsForActions.map((s) => ({ ...s, saldoMode: 'saldo' as const })))
      }
    } catch { toast.error('Error al cargar detalle') }
  }

  // selectedNivelId se usa directamente en doIngreso/doSalida/doTraslado/doDevolucion

  function openIngreso() {
    setIngRows([{ ...EMPTY_ROW }])
    setIngresoKey(k => k + 1) // forzar remount de campos de fecha
    // No resetear nivel — mantener el que el usuario seleccionó
    setMode('ingreso')
  }

  function openSalida() {
    // No resetear nivel — mantener el que el usuario seleccionó
    if (singleNivelMode) {
      setSalNivelTab(selectedNivelId)
      if (detail) setSalItemsByNivel(detail.stock.map((s) => ({
        bloque_id: s.bloque_id,
        bloque_codigo: s.bloque_codigo,
        bloque_descripcion: s.bloque_descripcion,
        bloque_unidad: s.bloque_unidad,
        cantidad: String(s.cantidad),
        stockActual: s.cantidad,
        fecha_vencimiento: s.fecha_vencimiento || '',
        lote: s.lote,
        selected: false,
      })))
      setSalItems([])
    } else {
      setSalNivelTab('all')
      if (detail) setSalItems(detail.stock.map((s) => ({
        bloque_id: s.bloque_id,
        bloque_codigo: s.bloque_codigo,
        bloque_descripcion: s.bloque_descripcion,
        bloque_unidad: s.bloque_unidad,
        cantidad: String(s.cantidad),
        stockActual: s.cantidad,
        fecha_vencimiento: s.fecha_vencimiento || '',
        lote: s.lote,
        selected: false,
      })))
      setSalItemsByNivel([])
    }
    setMode('salida')
  }

  function buildSalItemsForNivel(nivelId: string): SalItem[] {
    const nivelStock = stockByNivel[nivelId] ?? []
    return nivelStock.map((s) => ({
      bloque_id: s.bloque_id,
      bloque_codigo: s.bloque_codigo,
      bloque_descripcion: s.bloque_descripcion,
      bloque_unidad: s.bloque_unidad,
      cantidad: String(s.cantidad),
      stockActual: s.cantidad,
      fecha_vencimiento: s.fecha_vencimiento || '',
      lote: s.lote,
      selected: false,
    }))
  }

  function openTraslado() {
    setTrDestPos(null)
    setTrDestNivelId('')
    setTrDestNiveles([])
    setTrConfirmOpen(false)
    // Conservar el nivel que el usuario tenía seleccionado (p. ej. clic en una
    // celda de N3): resetearlo a niveles[0] atribuía la salida al nivel equivocado.
    setSelectedNivelId(prev => niveles.some(n => n.id === prev) ? prev : (niveles.length > 0 ? niveles[0].id : ''))
    if (detail) setTrItems(detail.stock.map((s) => ({
      bloque_id: s.bloque_id,
      bloque_codigo: s.bloque_codigo,
      bloque_descripcion: s.bloque_descripcion,
      bloque_unidad: s.bloque_unidad,
      cantidad: String(s.cantidad),
      stockActual: s.cantidad,
      selected: false,
      saldoMode: 'saldo',
      fecha_vencimiento: s.fecha_vencimiento || '',
      lote: s.lote,
    })))
    setMode('traslado')
  }

  function openDevolucion() {
    setDevRows([{ ...EMPTY_ROW }])
    setDevKey(k => k + 1) // forzar remount de campos de fecha
    setSelectedNivelId(niveles.length > 0 ? niveles[0].id : '')
    setMode('devolucion')
  }

  function openInc() {
    setIncCodigo('')
    setIncDescripcion('')
    setIncUn('')
    setIncCantidad('')
    setIncCodigoInc('')
    setIncFechaVencimiento('')
    setIncSinVencimiento(false)
    setIncLote('')
    setIncSinLote(false)
    setSelectedNivelId(niveles.length > 0 ? niveles[0].id : '')
    setMode('inc')
  }

  function handleIncCatalogoPick(bloque: BloqueOption) {
    justSelectedRef.current = true
    setIncCodigo(bloque.codigo)
    setIncDescripcion(bloque.descripcion)
    setIncUn(bloque.unidad)
  }

  function getFilteredIncCatalogo() {
    const q = incCodigo.trim()
    if (!q) return bloquesCatalogo.slice(0, 50)
    return bloquesCatalogo.filter((b) => coincideBusqueda([b.codigo, b.descripcion], q))
  }

  async function doIngresoINC() {
    if (!puedeCrearMovs) { toast.error('No tienes permiso para registrar movimientos de piso'); return }
    if (busy) return
    if (!detail || !perfil) return
    if (!incCodigo.trim() || !incCantidad || !incCodigoInc.trim()) {
      toast.error('Completa codigo, cantidad y codigo INC')
      return
    }
    const qty = parseFloat(incCantidad)
    if (isNaN(qty) || qty <= 0) { toast.error('Cantidad invalida'); return }
    if (!selectedNivelId) { toast.error('Selecciona un nivel primero'); return }
    const nivelId = selectedNivelId
    setBusy(true)
    let persistidoInc = false // el registro INC ya se guardó en BD
    try {
      // Resolve bloque_id
      const upper = incCodigo.trim().toUpperCase()
      let bloqueId = ''
      const existing = await buscarBloquePorCodigo(upper)
      if (existing) {
        bloqueId = existing.id
      } else {
        // FIX auditoría 2026-10-21 (P3): exigir descripción para artículo nuevo —
        // antes se creaba el bloque con descripción vacía y unidad KG hardcodeada
        if (!incDescripcion.trim()) {
          toast.error('Artículo nuevo: ingresa la descripción antes de registrar el INC')
          setBusy(false)
          return
        }
        const created = await crearBloque(upper, incDescripcion || '', incUn || 'KG')
        if (created) bloqueId = created.id
      }
      if (!bloqueId) { toast.error('No se pudo crear/encontrar el articulo'); setBusy(false); return }

      // Registrar ingreso INC con detalles de stock (usando registrarIngresoPosicion)
      // Lote físico digitado; si se marcó "Sin lote" (o va vacío) NO viaja lote.
      const detalles = [{
        nivel_id: nivelId,
        bloque_id: bloqueId,
        cantidad: qty,
        fecha_vencimiento: incSinVencimiento ? '' : incFechaVencimiento,
        lote: incSinLote ? undefined : (incLote.trim() || undefined),
      }]
      await registrarIngresoPosicion(
        calcularTurno(), perfil.id, perfil.nombre ?? '', perfil.correo ?? '',
        detalles,
        { posicion_id: detail.posicionId, codigo_inc: incCodigoInc.trim() }
      )
      persistidoInc = true

      toast.success('INC registrado')
      setMode('view')
      setIncCodigo('')
      setIncDescripcion('')
      setIncUn('')
      setIncCantidad('')
      setIncCodigoInc('')
      setIncFechaVencimiento('')
      setIncSinVencimiento(false)
      setIncLote('')
      setIncSinLote(false)
      loadBloques()
      const [stock, nivelStocks] = await Promise.all([
        stockDetallePosicion(detail.posicionId),
        niveles.length > 0 ? Promise.all(niveles.map((n) => stockDetalleNivel(n.id))) : Promise.resolve([]),
      ])
      const newSBN: Record<string, DetailStock[]> = {}
      niveles.forEach((n, i) => { newSBN[n.id] = (nivelStocks as DetailStock[][])[i] ?? [] })
      if (mountedRef.current && detail) {
        const currentTab = viewNivelTab
        const filteredStock = currentTab !== 'all' ? stock.filter(s => {
          const ns = newSBN[currentTab] ?? []
          return ns.some(n => n.bloque_id === s.bloque_id && n.fecha_vencimiento === s.fecha_vencimiento)
        }) : stock
        setStockByNivel(newSBN)
        setDetail({ ...detail, stock: filteredStock })
      }
      await loadPosiciones()
      if (selectedColumn) loadColumnDetail(selectedColumn)
    } catch (err: unknown) {
      if (persistidoInc) {
        toast.warning('INC registrado, pero falló la actualización de pantalla. NO repita el registro; recargue la vista.', { duration: 10000 })
      } else {
        toast.error('Error al registrar INC', { description: extractError(err) })
      }
    } finally {
      setBusy(false)
    }
  }

  /** Guarda lote/fecha del bucket elegido en esta posición (RPC v2: completa O
   *  corrige — apunta al bucket exacto con loteActual/fVencimientoActual) y, si
   *  la CANTIDAD fue corregida, registra el movimiento compensatorio INMEDIATA-
   *  MENTE después (paridad con Racks, Task 28): el stock de Piso se deriva del
   *  kardex (piso_movimientos + FEFO), así que "corregir" = agregar un ingreso/
   *  salida de ajuste con la identidad FINAL del bucket (fecha/lote ya aplicados
   *  por la RPC) en el NIVEL de la fila editada.
   *  Idempotencia: el ajuste viaja con uuid_sync fijo de la sesión de edición —
   *  un reintento tras fallo de red NO lo duplica (las RPC devuelven idempotent). */
  async function doEditarLotePiso(lote: string, fecha: string, loteActual: string, fechaActual: string, cantidadNueva?: number | null) {
    if (!detail || !editLoteBloqueId || !editLoteTarget) return
    setEditLoteBusy(true)
    try {
      const res = await editarLoteVencimientoPiso({
        posicionId: detail.posicionId,
        bloqueId: editLoteBloqueId,
        lote,
        fVencimiento: fecha,
        loteActual,
        fVencimientoActual: fechaActual,
      })
      // La pista de Tránsito solo aplica cuando el bucket ANTES estaba sin datos
      const ganoDatos = !loteActual && !fechaActual
      // ── Ajuste de cantidad ──
      // Cantidad ACTUAL del bucket editado (opción lote×fecha elegida en el
      // diálogo; fallback al total de la fila). Cuando la fecha agrega varios
      // lotes físicos las opciones comparten la cantidad de la FECHA: el ajuste
      // aterriza en el lote editado y el total de la fecha queda = lo digitado.
      let ajusteHecho = false
      if (typeof cantidadNueva === 'number' && perfil && editLoteNivelId) {
        const opcion = editLoteTarget.opciones?.find(
          (o) => o.loteFisico === loteActual && o.fecha === fechaActual
        )
        const cantidadActual = opcion?.cantidad ?? editLoteTarget.stock ?? 0
        const ajuste = calcularAjusteCantidad(cantidadActual, cantidadNueva)
        if (ajuste.tipo) {
          // Identidad FINAL del bucket (la RPC ya renombró lote/fecha): el
          // ajuste debe aterrizar en el bucket tal como queda ahora.
          const detalleAjuste = {
            nivel_id: editLoteNivelId,
            bloque_id: editLoteBloqueId,
            cantidad: ajuste.cantidad,
            fecha_vencimiento: fecha || null,
            lote: lote || null,
          }
          const uuidAjuste = editAjusteUuidRef.current || nuevoUuid()
          if (ajuste.tipo === 'ingreso') {
            await registrarIngresoPosicion(
              calcularTurno(), perfil.id, perfil.nombre ?? '', perfil.correo ?? '',
              [detalleAjuste],
              { posicion_id: detail.posicionId, uuid_sync: uuidAjuste }
            )
          } else {
            await registrarSalidaPosicion(
              calcularTurno(), perfil.id, perfil.nombre ?? '', perfil.correo ?? '',
              [detalleAjuste],
              { uuid_sync: uuidAjuste }
            )
          }
          ajusteHecho = true
        }
      }
      toast.success(
        ajusteHecho
          ? `Datos y cantidad guardados — ajuste de stock registrado en el kardex.${ganoDatos ? ' El artículo ya puede transferirse por Tránsito.' : ''}`
          : `Datos guardados — ${res.filasActualizadas} fila(s) actualizada(s).${ganoDatos ? ' El artículo ya puede transferirse por Tránsito.' : ''}`
      )
      setEditLoteTarget(null)
      setEditLoteBloqueId('')
      setEditLoteNivelId('')
      editAjusteUuidRef.current = ''
      // Refresco idéntico al patrón del INC: detalle + stock por nivel + grid
      const [stock, nivelStocks] = await Promise.all([
        stockDetallePosicion(detail.posicionId),
        niveles.length > 0 ? Promise.all(niveles.map((n) => stockDetalleNivel(n.id))) : Promise.resolve([]),
      ])
      const newSBN: Record<string, DetailStock[]> = {}
      niveles.forEach((n, i) => { newSBN[n.id] = (nivelStocks as DetailStock[][])[i] ?? [] })
      if (mountedRef.current && detail) {
        const currentTab = viewNivelTab
        const filteredStock = currentTab !== 'all' ? stock.filter(s => {
          const ns = newSBN[currentTab] ?? []
          return ns.some(n => n.bloque_id === s.bloque_id && n.fecha_vencimiento === s.fecha_vencimiento)
        }) : stock
        setStockByNivel(newSBN)
        setDetail({ ...detail, stock: filteredStock })
      }
      await loadPosiciones()
      if (selectedColumn) loadColumnDetail(selectedColumn)
    } catch (err: unknown) {
      toast.error('No se pudo guardar', { description: extractError(err) })
    } finally {
      if (mountedRef.current) setEditLoteBusy(false)
    }
  }

  /** Botón "Editar" de lote/fecha/cantidad para TODA fila de stock real (no
   *  virtual cat_): completa artículos sin datos y corrige artículos ya
   *  etiquetados (almacenero/admin/supervisores). Con varios lotes/fechas, el
   *  diálogo muestra el selector de bucket exacto. `nivelId` = nivel de la fila
   *  renderizada (vista "Todos" itera por nivel; vista de un nivel usa el tab
   *  activo) — sin él no se puede aterrar el ajuste de cantidad. */
  function renderBotonEditarLote(s: DetailStock, nivelId?: string) {
    if (!puedeEditarDatosLote || s.bloque_id.startsWith('cat_')) return null
    return (
      <button
        type="button"
        onClick={() => {
          // uuid del ajuste FIJO por sesión de edición: reintentos del guardado
          // no duplican el movimiento compensatorio.
          editAjusteUuidRef.current = nuevoUuid()
          setEditLoteNivelId(nivelId ?? '')
          setEditLoteBloqueId(s.bloque_id)
          setEditLoteTarget({
            codigo: s.bloque_codigo,
            descripcion: s.bloque_descripcion || undefined,
            stock: s.cantidad,
            un: s.bloque_unidad || undefined,
            ubicacion: `Columna ${detail?.columnaLetra ?? '—'} · Posición ${detail?.posicionNumero ?? '—'}${detail?.subcolumnaCodigo ? ` (${detail.subcolumnaCodigo})` : ''}`,
            // Buckets exactos (lote físico × fecha): 1 → prefill directo;
            // varios (p.ej. "L1, L2" bajo una misma fecha) → selector.
            opciones: construirOpcionesLote({
              stock: s.cantidad,
              fecha: s.fecha_vencimiento || undefined,
              loteFisico: s.lote || undefined,
            }),
          })
        }}
        title={!s.fecha_vencimiento && !s.lote ? 'Completar lote y/o fecha de vencimiento del producto' : 'Corregir lote y/o fecha de vencimiento del producto'}
        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-cyan-500/15 text-cyan-300 hover:bg-cyan-500/25 hover:text-cyan-200 transition-colors text-[9px] font-semibold"
      ><Pencil className="w-2.5 h-2.5" /> Editar</button>
    )
  }

  // Actualizar campo de busqueda — solo actualiza texto, no auto-selecciona
  function handleCodeInput(prefix: 'ing' | 'dev', idx: number, value: string) {
    const trimmed = value.trim()
    const updateRows = prefix === 'ing' ? setIngRows : setDevRows
    updateRows((prev) => {
      const u = [...prev]
      u[idx] = { ...u[idx], codigo: trimmed, bloque_id: '', descripcion: '', unidad: '' }
      return u
    })
  }

  // Crear articulo manual cuando el usuario sale del campo sin seleccionar nada
  async function handleCodeBlur(prefix: 'ing' | 'dev', idx: number) {
    // Skip if user just selected from dropdown (onBlur fires before onClick)
    if (justSelectedRef.current) { justSelectedRef.current = false; return }
    const rows = prefix === 'ing' ? ingRows : devRows
    const row = rows[idx]
    if (!row || row.bloque_id || row.codigo.trim().length < 1) return
    const upper = row.codigo.trim().toUpperCase()
    const updateRows = prefix === 'ing' ? setIngRows : setDevRows
    try {
      // Check if exact code exists
      const bloque = await buscarBloquePorCodigo(upper)
      if (bloque) {
        updateRows((prev) => {
          const u = [...prev]
          u[idx] = { ...u[idx], bloque_id: bloque.id, codigo: bloque.codigo, descripcion: bloque.descripcion, unidad: bloque.unidad }
          return u
        })
      } else {
        const virtualId = `manual_${upper}`
        updateRows((prev) => {
          const u = [...prev]
          u[idx] = { ...u[idx], bloque_id: virtualId, codigo: upper, descripcion: 'Articulo nuevo (manual)', unidad: 'KG' }
          return u
        })
      }
    } catch (err) {
      // Antes: fallo de red = unhandled rejection silencioso; el artículo quedaba
      // sin resolver y podía registrarse con unidad por defecto sin darse cuenta.
      toast.error('No se pudo verificar el artículo en el catálogo', { description: extractError(err) })
    }
  }

  function onSelectFromCatalog(prefix: 'ing' | 'dev', idx: number, bloque: BloqueOption) {
    justSelectedRef.current = true
    if (prefix === 'ing') {
      setIngRows((prev) => {
        const u = [...prev]
        u[idx] = { ...u[idx], bloque_id: bloque.id, codigo: bloque.codigo, descripcion: bloque.descripcion, unidad: bloque.unidad }
        return u
      })
    } else {
      setDevRows((prev) => {
        const u = [...prev]
        u[idx] = { ...u[idx], bloque_id: bloque.id, codigo: bloque.codigo, descripcion: bloque.descripcion, unidad: bloque.unidad }
        return u
      })
    }
  }

  // Resuelve ids VIRTUALES (`manual_<codigo>` / `cat_<codigo>`) a anclas REALES
  // de piso_bloques antes de registrar movimientos (bloque_id es UUID NOT NULL
  // REFERENCES piso_bloques). buscarBloquePorCodigo/crearBloque garantizan el
  // ancla — buscando primero en el CATÁLOGO de Racks (fuente de verdad) y
  // creándola on-demand si no existe. Si no se puede resolver, la fila se
  // descarta con aviso — jamás registrar con un id virtual que viola la FK.
  async function ensureManualBloqueCreated(rows: RowEntry[]): Promise<RowEntry[]> {
    const resolved: RowEntry[] = []
    for (const r of rows) {
      if (r.bloque_id.startsWith('manual_')) {
        const code = r.bloque_id.replace('manual_', '')
        try {
          const created = await crearBloque(code, r.descripcion || '', r.unidad || 'KG')
          if (created && created.id) {
            resolved.push({ ...r, bloque_id: created.id })
            continue
          }
        } catch {
          // If creation fails, try searching for it (maybe it was already created)
        }
        // Last resort: try buscarBloquePorCodigo
        const existing = await buscarBloquePorCodigo(code)
        if (existing) {
          resolved.push({ ...r, bloque_id: existing.id })
        } else {
          // FIX auditoría 2026-10-21 (P3): NO empujar la fila con el id virtual
          // `manual_` — moría con violación de FK en el INSERT de detalles y el
          // ingreso COMPLETO se perdía con error críptico. Se descarta con aviso.
          toast.error(`No se pudo crear la ubicación para ${code}; la fila no se registrará`)
        }
      } else if (r.bloque_id.startsWith('cat_')) {
        // Artículo solo-catalogo elegido del dropdown: resolver el bloque
        // real (lo busca en piso_bloques y, si no existe, lo AUTO-CREA desde
        // el catálogo). Si no se puede resolver, se descarta la fila con
        // aviso — jamás registrar con un id virtual que viola la FK.
        const code = r.bloque_id.replace('cat_', '')
        try {
          const existing = await buscarBloquePorCodigo(code)
          if (existing) {
            resolved.push({ ...r, bloque_id: existing.id })
          } else {
            toast.error(
              `No se pudo crear la ubicación para ${code}; la fila no se registrará`
            )
          }
        } catch (err) {
          console.error('[Piso] No se pudo resolver el artículo de catálogo:', err)
          toast.error(`No se pudo verificar el artículo ${code} en el catálogo`, {
            description: extractError(err),
          })
        }
      } else {
        resolved.push(r)
      }
    }
    return resolved
  }

  function updateIngresoProveedor(i: number, value: string) {
    setIngRows(prev => { const u = [...prev]; u[i] = { ...u[i], proveedor: value }; return u })
  }
  function updateDevProveedor(i: number, value: string) {
    setDevRows(prev => { const u = [...prev]; u[i] = { ...u[i], proveedor: value }; return u })
  }
  function addIngresoRow() { setIngRows(prev => [...prev, { ...EMPTY_ROW }]) }
  function removeIngresoRow(i: number) { setIngRows(prev => prev.filter((_, idx) => idx !== i)) }
  function updateIngresoCantidad(i: number, value: string) {
    setIngRows(prev => { const u = [...prev]; u[i] = { ...u[i], cantidad: value }; return u })
  }
  function updateIngresoFecha(i: number, value: string) {
    setIngRows(prev => {
      const updated = [...prev]
      updated[i] = { ...updated[i], fecha_vencimiento: value, sin_vencimiento: !value }
      return updated
    })
  }
  function toggleIngresoSinVencimiento(i: number) {
    setIngRows(prev => {
      const updated = [...prev]
      updated[i] = { ...updated[i], sin_vencimiento: !updated[i].sin_vencimiento, fecha_vencimiento: '' }
      return updated
    })
  }
  function updateIngresoLote(i: number, value: string) {
    setIngRows(prev => { const u = [...prev]; u[i] = { ...u[i], lote: value }; return u })
  }
  function toggleIngresoSinLote(i: number) {
    setIngRows(prev => {
      const updated = [...prev]
      updated[i] = { ...updated[i], sin_lote: !updated[i].sin_lote, lote: '' }
      return updated
    })
  }

  function addDevRow() { setDevRows(prev => [...prev, { ...EMPTY_ROW }]) }
  function removeDevRow(i: number) { setDevRows(prev => prev.filter((_, idx) => idx !== i)) }
  function updateDevCantidad(i: number, value: string) {
    setDevRows(prev => { const u = [...prev]; u[i] = { ...u[i], cantidad: value }; return u })
  }
  function updateDevFecha(i: number, value: string) {
    setDevRows(prev => {
      const updated = [...prev]
      updated[i] = { ...updated[i], fecha_vencimiento: value, sin_vencimiento: !value }
      return updated
    })
  }
  function toggleDevSinVencimiento(i: number) {
    setDevRows(prev => {
      const updated = [...prev]
      updated[i] = { ...updated[i], sin_vencimiento: !updated[i].sin_vencimiento, fecha_vencimiento: '' }
      return updated
    })
  }
  function updateDevLote(i: number, value: string) {
    setDevRows(prev => { const u = [...prev]; u[i] = { ...u[i], lote: value }; return u })
  }
  function toggleDevSinLote(i: number) {
    setDevRows(prev => {
      const updated = [...prev]
      updated[i] = { ...updated[i], sin_lote: !updated[i].sin_lote, lote: '' }
      return updated
    })
  }

  // ── Ingreso/devolución por QR (2026-11-26, paridad con Racks > Ocupación):
  // escanear el rótulo de paleta impreso por Recepción llena una fila del
  // formulario con sus datos; el operario solo elige la posición y registra.
  // El REGISTRO sigue siendo el mismo de siempre (registrarIngresoPosicion):
  // aquí solo hay prefill — ninguna escritura nueva en BD. ──
  const [lectorPisoAbierto, setLectorPisoAbierto] = useState(false)
  const [lectorPisoPara, setLectorPisoPara] = useState<'ing' | 'dev'>('ing')
  const [escaneandoRotuloPiso, setEscaneandoRotuloPiso] = useState(false)
  const [rotuloPiso, setRotuloPiso] = useState<{ ing: RotuloIngreso | null; dev: RotuloIngreso | null }>({ ing: null, dev: null })
  const [rotuloPisoFila, setRotuloPisoFila] = useState<{ ing: number; dev: number }>({ ing: 0, dev: 0 })
  const resolviendoRotuloPisoRef = useRef(false)

  async function resolverRotuloPiso(texto: string) {
    const prefix = lectorPisoPara
    if (resolviendoRotuloPisoRef.current) return
    const p = parsearPayloadQR(texto)
    if (!p) {
      toast.error('El QR no es un rótulo de Rackly', { description: texto.slice(0, 60) })
      return
    }
    if (!p.identidad) {
      toast.error('Rótulo legado sin QR de paleta', {
        description: 'Este rótulo viejo no identifica la paleta exacta — reimprímelo en Recepción o digita los datos.',
      })
      return
    }
    resolviendoRotuloPisoRef.current = true
    setEscaneandoRotuloPiso(true)
    try {
      const fila = await listarArticuloPorRecepcionId(p.identidad)
      if (!fila) {
        toast.error('El rótulo no corresponde a una fila de Recepción', {
          description: 'Verifica que el rótulo fue impreso por Recepción o registra el ingreso manualmente.',
        })
        return
      }
      const rotulo = rotuloDesdeFila(fila)
      const pf = prefillDesdeRotulo(rotulo)
      // La fila de piso exige bloque_id del catálogo (validRows filtra sin él):
      // resolver por código EXACTO, mismo idioma que handleCodeBlur.
      const bloque = await buscarBloquePorCodigo(pf.codigo.trim().toUpperCase())
      const filas = prefix === 'ing' ? ingRows : devRows
      // Si la fila 1 ya tiene artículo elegido, AGREGA una fila nueva en vez de pisarla.
      const idx = filas[0]?.bloque_id ? filas.length : 0
      const prov = rotulo.proveedor.trim()
      const nueva: RowEntry = {
        ...EMPTY_ROW,
        bloque_id: bloque?.id ?? '',
        codigo: bloque?.codigo ?? pf.codigo,
        descripcion: bloque?.descripcion ?? pf.descripcion,
        unidad: bloque?.unidad ?? pf.un,
        cantidad: pf.cantidad,
        lote: pf.lote,
        sin_lote: pf.sinLote,
        fecha_vencimiento: pf.fVenc,
        sin_vencimiento: pf.sinFecha,
        // Proveedor del rótulo solo si es opción válida de SU lista (regla única proveedoresDe).
        proveedor: requiereProveedor(pf.descripcion) && (proveedoresDe(pf.descripcion) as readonly string[]).includes(prov) ? prov : '',
      }
      const updateRows = prefix === 'ing' ? setIngRows : setDevRows
      updateRows((prev) => { const u = [...prev]; u[idx] = nueva; return u })
      setRotuloPisoFila((s) => ({ ...s, [prefix]: idx }))
      setRotuloPiso((s) => ({ ...s, [prefix]: rotulo }))
      setLectorPisoAbierto(false)
      toast.success(`${rotulo.codigo}${rotulo.nPaleta != null ? ` · Paleta ${rotulo.nPaleta}` : ''} — fila ${idx + 1} lista, elige la posición y registra`, {
        description: bloque
          ? `Guía ${rotulo.numeroDocumento || 'sin número'} · lote ${rotulo.lote || '—'}${rotulo.yaTransferido ? ' · rótulo ya transferido en Tránsito (registra la cantidad real)' : ''}`
          : `Guía ${rotulo.numeroDocumento || 'sin número'} — código fuera de catálogo: elige el artículo en el buscador para poder registrar.`,
      })
    } catch (err: unknown) {
      toast.error('No se pudo leer el rótulo', { description: extractError(err) })
    } finally {
      resolviendoRotuloPisoRef.current = false
      setEscaneandoRotuloPiso(false)
    }
  }

  // Quitar el rótulo: si fue fila AGREGADA por el escaneo se elimina; si
  // sobrescribió la fila 1 vacía, vuelve a EMPTY_ROW.
  function quitarRotuloPiso(prefix: 'ing' | 'dev') {
    const idx = rotuloPisoFila[prefix]
    const updateRows = prefix === 'ing' ? setIngRows : setDevRows
    updateRows((prev) => {
      if (idx > 0 && idx === prev.length - 1) return prev.filter((_, i) => i !== idx)
      const u = [...prev]
      u[idx] = { ...EMPTY_ROW }
      return u
    })
    setRotuloPiso((s) => ({ ...s, [prefix]: null }))
  }

  async function doIngreso() {
    if (!puedeCrearMovs) { toast.error('No tienes permiso para registrar movimientos de piso'); return }
    if (busy) return
    if (!detail || !perfil) return
    if (!selectedNivelId) { toast.error('No hay nivel seleccionado'); return }
    const nivelId = selectedNivelId
    const validRows = ingRows.filter((r) => r.bloque_id && r.cantidad)
    if (validRows.length === 0) { toast.error('Agrega al menos un articulo con codigo y cantidad'); return }
    for (const r of validRows) {
      if (parseFloat(r.cantidad) <= 0 || isNaN(parseFloat(r.cantidad))) { toast.error('Cantidad invalida'); return }
      // 1.1 2026-11-26: ETIQUETA* (y film) exigen proveedor — identifica el stock
      if (requiereProveedor(r.descripcion) && !r.proveedor.trim()) { toast.error(`Selecciona proveedor para ${r.codigo || 'el artículo'}`); return }
    }
    setBusy(true)
    let persistido = false // marca si el registro YA se guardó en BD (para no inducir reintentos duplicados)
    try {
      // Resolve manual_ IDs before registering
      const resolved = await ensureManualBloqueCreated(validRows)
      // FIX auditoría 2026-10-30 (K2): si el ancla manual_ no pudo crearse,
      // TODAS las filas quedan descartadas — registrar con detalles vacíos
      // crearía una CABECERA fantasma (numero_operacion consumido, sin items).
      // Abortar ANTES de tocar la RPC.
      if (resolved.length === 0) {
        toast.error('No se pudo resolver el bloque de ningún artículo', {
          description: 'No se registró nada. Revisa el bloque de cada artículo e intenta de nuevo.',
        })
        setBusy(false)
        return
      }
      const detalles = resolved.map((r) => ({
        nivel_id: nivelId,
        bloque_id: r.bloque_id,
        cantidad: parseFloat(r.cantidad),
        fecha_vencimiento: r.sin_vencimiento ? '' : r.fecha_vencimiento,
        // Lote físico digitado; si se marcó "Sin lote" (o va vacío) NO viaja lote.
        lote: r.sin_lote ? undefined : (r.lote.trim() || undefined),
        proveedor: r.proveedor.trim() || undefined,
      }))
      await registrarIngresoPosicion(calcularTurno(), perfil.id, perfil.nombre ?? '', perfil.correo ?? '', detalles)
      persistido = true
      toast.success('Ingreso registrado')
      // Reload everything in parallel for real-time update
      loadBloques()
      const [stock, reloadedPerNivel] = await Promise.all([
        stockDetallePosicion(detail.posicionId),
        (async () => {
          const perNivel: Record<string, DetailStock[]> = {}
          for (const n of niveles) {
            perNivel[n.id] = await stockDetalleNivel(n.id)
          }
          return perNivel
        })(),
      ])
      if (mountedRef.current && detail) {
        // Mantener filtro de nivel si estaba activo
        const currentTab = viewNivelTab
        const filteredStock = currentTab !== 'all' ? stock.filter(s => {
          const nivelStock = reloadedPerNivel[currentTab] ?? []
          return nivelStock.some(ns => ns.bloque_id === s.bloque_id && ns.fecha_vencimiento === s.fecha_vencimiento)
        }) : stock
        setDetail({ ...detail, stock: filteredStock })
        setStockByNivel(reloadedPerNivel)
        setMode('view')
        setIngRows([{ ...EMPTY_ROW }])
        setIngresoKey(k => k + 1) // forzar remount de campos de fecha
      }
      // Reload positions grid
      await loadPosiciones()
      if (selectedColumn) loadColumnDetail(selectedColumn)
    } catch (err: unknown) {
      if (persistido) {
        toast.warning('Ingreso registrado, pero falló la actualización de pantalla. NO repita el ingreso; recargue la vista.', { duration: 10000 })
      } else {
        toast.error('Error al registrar ingreso', { description: extractError(err) })
      }
    } finally { setBusy(false) }
  }

  async function doSalida() {
    if (!puedeCrearMovs) { toast.error('No tienes permiso para registrar movimientos de piso'); return }
    if (busy) return
    if (!detail || !perfil) return
    // Filtrar items por nivel seleccionado
    const filteredItems = salNivelTab === 'all' ? salItems : salItemsByNivel
    const validRows = filteredItems.filter((r) => r.selected && r.bloque_id && r.cantidad && parseFloat(r.cantidad) > 0)
    if (validRows.length === 0) { toast.error('No hay articulos para salir'); return }
    // Validar que las cantidades no excedan el stock actual
    for (const r of validRows) {
      if (parseFloat(r.cantidad) > r.stockActual) {
        toast.error(`Cantidad excede stock para ${r.bloque_codigo}: max ${r.stockActual} ${r.bloque_unidad}`)
        return
      }
    }
    // Determinar nivel_id para la salida.
    // En modo 'all' el stock es consolidado de TODOS los niveles: resolver el nivel
    // REAL de cada fila vía stockByNivel (bloque_id → nivel). Antes todo se registraba
    // con selectedNivelId y el descuento se atribuía al nivel equivocado (stock
    // fantasma en el nivel real y negativo en el nivel seleccionado).
    const nivelDeBloque = new Map<string, string>()
    for (const [nivId, filas] of Object.entries(stockByNivel)) {
      for (const ns of filas) {
        if (!nivelDeBloque.has(ns.bloque_id)) nivelDeBloque.set(ns.bloque_id, nivId)
      }
    }
    const nivelId = salNivelTab === 'all' ? selectedNivelId : salNivelTab
    if (!nivelId) { toast.error('No hay nivel seleccionado'); return }
    setBusy(true)
    let persistido = false
    try {
      const detalles = validRows.map((r) => ({
        nivel_id: (salNivelTab === 'all' ? nivelDeBloque.get(r.bloque_id) : salNivelTab) || nivelId,
        bloque_id: r.bloque_id,
        cantidad: parseFloat(r.cantidad),
        fecha_vencimiento: r.fecha_vencimiento || null,
      }))
      await registrarSalidaPosicion(calcularTurno(), perfil.id, perfil.nombre ?? '', perfil.correo ?? '', detalles)
      persistido = true
      toast.success('Salida registrada')
      // Atención a Línea (RQ): si llegaste DESDE una RQ para este código, ofrece
      // registrar la salida como atención. Responder "No" = regularización pura.
      // FIX auditoría 2026-10-22: detección unificada con todas las rutas de salida.
      // Task 27: la posición viaja al ledger rq_atencion_tomas (Revisar).
      setRqConfirmer(
        detectarRqParaSalida(
          validRows.map((r) => ({
            codigo: r.bloque_codigo, cantidad: parseFloat(r.cantidad), unidad: r.bloque_unidad,
            ubicacion: `Piso · ${detail.columnaLetra ? `${detail.columnaLetra}-` : ''}Pos ${detail.posicionNumero ?? '?'}`,
            origen: 'piso' as const,
          }))
        )
      )
      // Recargar stock y stock por nivel
      const [stock, nivelStocks] = await Promise.all([
        stockDetallePosicion(detail.posicionId),
        niveles.length > 0 ? Promise.all(niveles.map((n) => stockDetalleNivel(n.id))) : Promise.resolve([]),
      ])
      const newStockByNivel: Record<string, DetailStock[]> = {}
      niveles.forEach((n, i) => { newStockByNivel[n.id] = (nivelStocks as DetailStock[][])[i] ?? [] })
      if (mountedRef.current && detail) {
        const currentTab = viewNivelTab
        const filteredStock = currentTab !== 'all' ? stock.filter(s => {
          const ns = newStockByNivel[currentTab] ?? []
          return ns.some(n => n.bloque_id === s.bloque_id && n.fecha_vencimiento === s.fecha_vencimiento)
        }) : stock
        setStockByNivel(newStockByNivel)
        setDetail({ ...detail, stock: filteredStock }); setMode('view')
      }
      await loadPosiciones()
      if (selectedColumn) loadColumnDetail(selectedColumn)
    } catch (err: unknown) {
      if (persistido) {
        toast.warning('Salida registrada, pero falló la actualización de pantalla. NO repita la salida; recargue la vista.', { duration: 10000 })
      } else {
        toast.error('Error al registrar salida', { description: extractError(err) })
      }
    } finally { setBusy(false) }
  }

  // ── Atención a Línea (RQ): el registro se confirma/descarta en RqSalidaConfirmador ──
  // FIX auditoría 2026-10-22: la RPC + avisos viven en el componente compartido;
  // aquí solo se detecta la salida (detectarRqParaSalida) y se renderiza el
  // confirmador al final del módulo.

  // Dar salida a un producto desde el alerta de destino ocupado (Piso traslado)
  async function handleTrSalidaDesdeAlerta(stockItem: DetailStock) {
    if (!perfil || !trDestPos || !trDestNivelId) return
    const itemKey = `${stockItem.bloque_id}-${stockItem.fecha_vencimiento || ''}`
    const isTotal = trSalidaTotalFlags[itemKey] === true
    const cantStr = trSalidaCant[itemKey] || ''
    const cantNum = isTotal ? stockItem.cantidad : parseFloat(cantStr)
    if (isNaN(cantNum) || cantNum <= 0) { toast.error('Cantidad inválida'); return }
    if (cantNum > stockItem.cantidad) { toast.error(`Máximo: ${stockItem.cantidad} ${stockItem.bloque_unidad}`); return }
    setTrSalidaBusy(itemKey)
    try {
      await registrarSalidaPosicion(calcularTurno(), perfil.id, perfil.nombre ?? '', perfil.correo ?? '', [
        // Atribuir la salida al nivel REAL del bloque en la posición destino
        // (el stock del alerta es consolidado de todos los niveles).
        { nivel_id: trDestNivelDeBloque.get(stockItem.bloque_id) || trDestNivelId, bloque_id: stockItem.bloque_id, cantidad: cantNum, fecha_vencimiento: stockItem.fecha_vencimiento || null },
      ])
      toast.success(`Salida de ${cantNum} ${stockItem.bloque_unidad} de ${stockItem.bloque_codigo}`)
      // Atención a Línea (RQ): FIX auditoría 2026-10-22 — esta ruta (destino
      // ocupado durante traslado) también ofrece el registro en la RQ.
      // Task 27: la posición viaja al ledger rq_atencion_tomas (Revisar).
      setRqConfirmer(detectarRqParaSalida([{
        codigo: stockItem.bloque_codigo, cantidad: cantNum, unidad: stockItem.bloque_unidad,
        ubicacion: `Piso · ${trDestPos.columnaLetra ? `${trDestPos.columnaLetra}-` : ''}Pos ${trDestPos.posicionNumero ?? '?'}`,
        origen: 'piso',
      }]))
      // Refrescar stock del destino
      const updated = await stockDetallePosicion(trDestPos.posicionId)
      setTrDestOccupied(updated)
      await loadPosiciones()
      if (selectedColumn) loadColumnDetail(selectedColumn)
    } catch (err: unknown) {
      toast.error('Error al dar salida', { description: extractError(err) })
    } finally {
      setTrSalidaBusy(null)
    }
  }

  // Ejecutar traslado (se llama desde la alerta o desde confirmación normal)
  async function ejecutarTrasladoPiso() {
    if (!puedeCrearMovs) { toast.error('No tienes permiso para registrar movimientos de piso'); return }
    if (busy) return
    if (!detail || !perfil || !trDestPos) return
    const validRows = trItems.filter((r) => r.selected && r.bloque_id && r.cantidad && parseFloat(r.cantidad) > 0)
    if (validRows.length === 0) { toast.error('No hay articulos para trasladar'); return }
    if (!selectedNivelId || !trDestNivelId) { toast.error('Selecciona nivel de origen y destino'); return }
    const origNivelId = selectedNivelId
    const destNivelId = trDestNivelId
    // Resolver el nivel REAL de origen por fila: trItems viene del stock consolidado
    // de todos los niveles; atribuir la salida a selectedNivelId movía mercadería
    // del nivel equivocado. (Mismo criterio que doMassSalida vía stockByNivel.)
    const nivelDeBloque = new Map<string, string>()
    for (const [nivId, filas] of Object.entries(stockByNivel)) {
      for (const ns of filas) {
        if (!nivelDeBloque.has(ns.bloque_id)) nivelDeBloque.set(ns.bloque_id, nivId)
      }
    }
    const nivelOrigenDe = (bloqueId: string): string => {
      // En modo nivel único, los items provienen del nivel clickeado: priorizarlo
      // si el bloque realmente vive ahí (el mapa genérico puede apuntar a N1).
      if (singleNivelMode) {
        const enSeleccion = (stockByNivel[selectedNivelId] ?? []).some(ns => ns.bloque_id === bloqueId)
        if (enSeleccion) return selectedNivelId
      }
      return nivelDeBloque.get(bloqueId) || origNivelId
    }
    setBusy(true)
    let persistido = false
    try {

      // Separate items by discrepancy type
      const exactItems = validRows.filter((r) => parseFloat(r.cantidad) === r.stockActual)
      const deficitItems = validRows.filter((r) => parseFloat(r.cantidad) < r.stockActual)
      const surplusItems = validRows.filter((r) => parseFloat(r.cantidad) > r.stockActual)

      // 1) Base transfer for ALL selected items (move the entered amount) — el lote viaja con la mercadería
      //    Para items con EXCEDENTE (cantidad > stock) el traslado base mueve solo
      //    min(cantidad, stock): el ingreso extra del paso 2 ya cubre el excedente.
      //    Antes la base movía la cantidad completa Y el paso 2 agregaba el exceso:
      //    el destino recibía el excedente POR DUPLICADO (ej. stock 10, pide 15 →
      //    destino +20) y el origen quedaba con salida de stock que no tenía.
      const cantBase = (r: typeof validRows[number]) => surplusItems.includes(r)
        ? Math.min(parseFloat(r.cantidad), r.stockActual)
        : parseFloat(r.cantidad)
      // Items con stock 0 (excedente puro) no participan del traslado base:
      // van directo al ingreso extra del paso 2 (evita cabeceras con cantidad 0)
      const filasBase = validRows.filter((r) => cantBase(r) > 0)
      if (filasBase.length > 0) {
        const allDetSal = filasBase.map((r) => ({ nivel_id: nivelOrigenDe(r.bloque_id), bloque_id: r.bloque_id, cantidad: cantBase(r), fecha_vencimiento: r.fecha_vencimiento || null, lote: r.lote || undefined }))
        const allDetIng = filasBase.map((r) => ({ nivel_id: destNivelId!, bloque_id: r.bloque_id, cantidad: cantBase(r), fecha_vencimiento: r.fecha_vencimiento || null, lote: r.lote || undefined }))
        await registrarTrasladoPosicion(calcularTurno(), perfil.id, perfil.nombre ?? '', perfil.correo ?? '', allDetSal, allDetIng)
        persistido = true
      }

      // 2) For surplus items (qty > stock): create ingreso at destination for the excess
      for (const item of surplusItems) {
        const excess = parseFloat(item.cantidad) - item.stockActual
        if (excess > 0) {
          await registrarIngresoPosicion(calcularTurno(), perfil.id, perfil.nombre ?? '', perfil.correo ?? '', [
            { nivel_id: destNivelId!, bloque_id: item.bloque_id, cantidad: excess, fecha_vencimiento: item.fecha_vencimiento || '', lote: item.lote || undefined },
          ])
        }
      }

      // 3) For deficit items with saldoMode 'ajustar': create salida at origin for remaining balance
      for (const item of deficitItems) {
        if (item.saldoMode === 'ajustar') {
          const remaining = item.stockActual - parseFloat(item.cantidad)
          if (remaining > 0) {
            await registrarSalidaPosicion(calcularTurno(), perfil.id, perfil.nombre ?? '', perfil.correo ?? '', [
              { nivel_id: nivelOrigenDe(item.bloque_id), bloque_id: item.bloque_id, cantidad: remaining, fecha_vencimiento: item.fecha_vencimiento || null },
            ])
          }
        }
        // saldoMode === 'saldo': leave the balance as-is, no extra action needed
      }

      // Build result message
      const parts: string[] = ['Traslado registrado']
      if (surplusItems.length > 0) parts.push(`${surplusItems.length} ingreso(s) por excedente`)
      const adjustedCount = deficitItems.filter((r) => r.saldoMode === 'ajustar').length
      if (adjustedCount > 0) parts.push(`${adjustedCount} salida(s) por ajuste`)
      toast.success(parts.join(' · '))
      setTrConfirmOpen(false)
      setTrDestAlertOpen(false)
      if (mountedRef.current) { setDetail(null); setTrDestPos(null); loadPosiciones(); if (selectedColumn) loadColumnDetail(selectedColumn) }
    } catch (err: unknown) {
      if (persistido) {
        toast.warning('Traslado registrado (posiblemente parcial), pero falló un paso posterior. NO repita el traslado; revise el stock y recargue la vista.', { duration: 12000 })
      } else {
        toast.error('Error al trasladar', { description: extractError(err) })
      }
    } finally { setBusy(false) }
  }

  async function doTraslado() {
    if (busy) return
    if (!detail || !perfil || !trDestPos) return
    if (detail.posicionId === trDestPos.posicionId) { toast.error('Origen y destino no pueden ser iguales'); return }
    const validRows = trItems.filter((r) => r.selected && r.bloque_id && r.cantidad && parseFloat(r.cantidad) > 0)
    if (validRows.length === 0) { toast.error('No hay articulos para trasladar'); return }
    if (!selectedNivelId || !trDestNivelId) { toast.error('Selecciona nivel de origen y destino'); return }
    // Verificar si destino está ocupado
    try {
      const destStock = await stockDetallePosicion(trDestPos.posicionId)
      if (destStock.length > 0) {
        // Mapa bloque_id → nivel real en el destino, para que la salida del stock
        // existente (desde el alerta) se atribuya al nivel donde realmente está.
        try {
          const nivs = await obtenerNivelesPosicion(trDestPos.posicionId, trDestPos.columnaLetra)
          const nivelStocks = await Promise.all(nivs.map((n) => stockDetalleNivel(n.id)))
          const mapa: Map<string, string> = new Map()
          nivs.forEach((n, i) => {
            for (const ns of nivelStocks[i] ?? []) {
              if (!mapa.has(ns.bloque_id)) mapa.set(ns.bloque_id, n.id)
            }
          })
          setTrDestNivelDeBloque(mapa)
        } catch { setTrDestNivelDeBloque(new Map()) }
        setTrDestOccupied(destStock)
        setTrSalidaCant({})
        setTrSalidaTotalFlags({})
        setTrConfirmOpen(false) // Cerrar confirmation dialog
        setTrDestAlertOpen(true)
        return
      }
    } catch {
      // Si falla la verificación, avisar pero permitir continuar
      toast.warning('No se pudo verificar si el destino está ocupado. Verifica manualmente antes de continuar.', { duration: 5000 })
    }
    // Destino vacío — ejecutar directamente
    await ejecutarTrasladoPiso()
  }

  async function doDevolucion() {
    if (busy) return
    if (!detail || !perfil) return
    if (!selectedNivelId) { toast.error('No hay nivel seleccionado'); return }
    const nivelId = selectedNivelId
    const validRows = devRows.filter((r) => r.bloque_id && r.cantidad)
    if (validRows.length === 0) { toast.error('Agrega al menos un articulo con codigo y cantidad'); return }
    for (const r of validRows) {
      if (parseFloat(r.cantidad) <= 0 || isNaN(parseFloat(r.cantidad))) { toast.error('Cantidad invalida'); return }
      // 1.1 2026-11-26: ETIQUETA* (y film) exigen proveedor — identifica el stock
      if (requiereProveedor(r.descripcion) && !r.proveedor.trim()) { toast.error(`Selecciona proveedor para ${r.codigo || 'el artículo'}`); return }
    }
    setBusy(true)
    let persistido = false
    try {
      // Resolve manual_ IDs before registering
      const resolved = await ensureManualBloqueCreated(validRows)
      // FIX auditoría 2026-10-30 (K2, misma raíz que el ingreso): sin bloque
      // resuelto la devolución saldría como cabecera fantasma sin detalles.
      if (resolved.length === 0) {
        toast.error('No se pudo resolver el bloque de ningún artículo', {
          description: 'No se registró nada. Revisa el bloque de cada artículo e intenta de nuevo.',
        })
        setBusy(false)
        return
      }
      const detalles = resolved.map((r) => ({
        nivel_id: nivelId,
        bloque_id: r.bloque_id,
        cantidad: parseFloat(r.cantidad),
        fecha_vencimiento: r.sin_vencimiento ? '' : r.fecha_vencimiento,
        // Lote físico digitado; si se marcó "Sin lote" (o va vacío) NO viaja lote.
        lote: r.sin_lote ? undefined : (r.lote.trim() || undefined),
        proveedor: r.proveedor.trim() || undefined,
      }))
      await registrarDevolucionPosicion(calcularTurno(), perfil.id, perfil.nombre ?? '', perfil.correo ?? '', detalles)
      persistido = true
      toast.success('Devolucion registrada')
      loadBloques()
      const [stock, nivelStocks] = await Promise.all([
        stockDetallePosicion(detail.posicionId),
        niveles.length > 0 ? Promise.all(niveles.map((n) => stockDetalleNivel(n.id))) : Promise.resolve([]),
      ])
      const newSBN: Record<string, DetailStock[]> = {}
      niveles.forEach((n, i) => { newSBN[n.id] = (nivelStocks as DetailStock[][])[i] ?? [] })
      if (mountedRef.current && detail) {
        const currentTab = viewNivelTab
        const filteredStock = currentTab !== 'all' ? stock.filter(s => {
          const ns = newSBN[currentTab] ?? []
          return ns.some(n => n.bloque_id === s.bloque_id && n.fecha_vencimiento === s.fecha_vencimiento)
        }) : stock
        setStockByNivel(newSBN)
        setDetail({ ...detail, stock: filteredStock }); setMode('view')
        setDevRows([{ ...EMPTY_ROW }])
        setDevKey(k => k + 1) // forzar remount de campos de fecha
      }
      await loadPosiciones()
      if (selectedColumn) loadColumnDetail(selectedColumn)
    } catch (err: unknown) {
      if (persistido) {
        toast.warning('Devolución registrada, pero falló la actualización de pantalla. NO repita la devolución; recargue la vista.', { duration: 10000 })
      } else {
        toast.error('Error al registrar devolución', { description: extractError(err) })
      }
    } finally { setBusy(false) }
  }

  // ═══ SALIDA EN MASA ═══
  function toggleMassSelect(posicionId: string) {
    setMassSelected((prev) => {
      const next = new Set(prev)
      if (next.has(posicionId)) next.delete(posicionId)
      else next.add(posicionId)
      return next
    })
  }

  function toggleMassMode() {
    setMassMode((prev) => !prev)
    if (massMode) { setMassSelected(new Set()) } // Al desactivar, limpiar selección
  }

  async function openMassDialog() {
    if (massSelected.size === 0 || !perfil) return
    setMassBusy(true)
    setMassDialogOpen(true)
    try {
      const selectedPositions = posiciones.filter((p) => massSelected.has(p.posicionId))
      const dataMap = new Map<string, MassPosData>()
      await Promise.all(selectedPositions.map(async (pos) => {
        try {
          const [stock, nivs] = await Promise.all([
            stockDetallePosicion(pos.posicionId),
            obtenerNivelesPosicion(pos.posicionId, pos.columnaLetra),
          ])
          const sBN: Record<string, DetailStock[]> = {}
          if (nivs.length > 0) {
            const nivelStocks = await Promise.all(nivs.map((n) => stockDetalleNivel(n.id)))
            nivs.forEach((n, i) => { sBN[n.id] = nivelStocks[i] })
          }
          dataMap.set(pos.posicionId, {
            pos,
            niveles: nivs,
            stockByNivel: sBN,
            stock,
            selectedNivelIds: new Set<string>(),
          })
        } catch { /* skip failed positions */ }
      }))
      if (mountedRef.current) setMassData(dataMap)
    } catch (err: unknown) {
      toast.error('Error al cargar datos', { description: mensajeError(err) })
    } finally {
      if (mountedRef.current) setMassBusy(false)
    }
  }

  async function doMassSalida() {
    if (!puedeCrearMovs) { toast.error('No tienes permiso para registrar movimientos de piso'); return }
    if (!perfil || massData.size === 0) return
    setMassBusy(true)
    let successCount = 0
    let errorCount = 0
    // FIX auditoría 2026-10-22: detalle de errores por posición (antes se
    // descartaba el motivo y el supervisor solo veía "N con error") + filas
    // salidas por código para la detección RQ.
    const erroresDetalle: string[] = []
    const salidasParaRq: { codigo: string; cantidad: number; unidad?: string; ubicacion?: string; origen?: 'racks' | 'piso' }[] = []
    try {
      const entries = [...massData.entries()]
      await Promise.all(entries.map(async ([posicionId, pd]) => {
        try {
          // Si no hay niveles seleccionados, salir de todos los niveles
          const isAllLevels = pd.selectedNivelIds.size === 0
          const detalles: { nivel_id: string; bloque_id: string; cantidad: number; fecha_vencimiento: string | null }[] = []
          if (isAllLevels) {
            // Salir de todos los niveles: agrupar por nivel_id real
            for (const niv of pd.niveles) {
              const items = pd.stockByNivel[niv.id] ?? []
              for (const s of items) {
                detalles.push({ nivel_id: niv.id, bloque_id: s.bloque_id, cantidad: s.cantidad, fecha_vencimiento: s.fecha_vencimiento || null })
              }
            }
          } else {
            // Salir solo de los niveles seleccionados
            for (const nivelId of pd.selectedNivelIds) {
              const items = pd.stockByNivel[nivelId] ?? []
              for (const s of items) {
                detalles.push({ nivel_id: nivelId, bloque_id: s.bloque_id, cantidad: s.cantidad, fecha_vencimiento: s.fecha_vencimiento || null })
              }
            }
          }
          if (detalles.length === 0) { return }
          await registrarSalidaPosicion(calcularTurno(), perfil.id, perfil.nombre ?? '', perfil.correo ?? '', detalles)
          successCount++
          // Mapear bloque_id → código para la detección RQ (los detalles no traen código)
          const metaPorBloque = new Map<string, { codigo: string; unidad: string }>()
          for (const niv of pd.niveles) {
            for (const s of pd.stockByNivel[niv.id] ?? []) {
              metaPorBloque.set(s.bloque_id, { codigo: s.bloque_codigo, unidad: s.bloque_unidad })
            }
          }
          for (const d of detalles) {
            const meta = metaPorBloque.get(d.bloque_id)
            // Auditoría 2026-12-18: la ubicación de ESTA salida se etiqueta AL
            // MOMENTO del push — antes cada tarea concurrente recorría el
            // arreglo compartido y podía etiquetar con SU ubicación salidas de
            // otra posición (ledger RQ con trazabilidad cruzada).
            if (meta)
              salidasParaRq.push({
                codigo: meta.codigo,
                cantidad: d.cantidad,
                unidad: meta.unidad,
                ubicacion: `Piso · ${pd.pos.columnaLetra ? `${pd.pos.columnaLetra}-` : ''}Pos ${pd.pos.posicionNumero}`,
                origen: 'piso',
              })
          }
        } catch (err: unknown) {
          errorCount++
          erroresDetalle.push(extractError(err))
        }
      }))
      if (successCount > 0) {
        toast.success(`Salida registrada en ${successCount} posicion(es)`)
        // Atención a Línea (RQ): la salida en masa también ofrece el registro
        // (mismo criterio que la salida simple; sin contexto RQ no aparece).
        setRqConfirmer(detectarRqParaSalida(salidasParaRq))
      }
      if (errorCount > 0) {
        toast.error(`${errorCount} posicion(es) con error`, {
          description: erroresDetalle.slice(0, 3).join('\n'),
          duration: 8000,
        })
      }
      setMassDialogOpen(false)
      setMassSelected(new Set())
      setMassMode(false)
      await loadPosiciones()
      if (selectedColumn) loadColumnDetail(selectedColumn)
    } catch (err: unknown) { toast.error('Error en salida masiva', { description: extractError(err) }) } finally { setMassBusy(false) }
  }

  // Toggle nivel seleccionado en salida en masa (empty = todos)
  function toggleMassNivel(posicionId: string, nivelId: string) {
    setMassData((prev) => {
      const next = new Map(prev)
      const d = next.get(posicionId)
      if (d) {
        const s = new Set(d.selectedNivelIds)
        if (s.has(nivelId)) s.delete(nivelId); else s.add(nivelId)
        next.set(posicionId, { ...d, selectedNivelIds: s })
      }
      return next
    })
  }

  // Obtener items a mostrar según niveles seleccionados (vacío = todos)
  function getMassDisplayItems(pd: MassPosData): DetailStock[] {
    if (pd.selectedNivelIds.size === 0) return pd.stock
    return pd.niveles
      .filter((n) => pd.selectedNivelIds.has(n.id))
      .flatMap((n) => pd.stockByNivel[n.id] ?? [])
  }

  // Export Excel
  async function handleExport() {
    setBusyExport(true)
    try {
      const XLSX = await import('xlsx')
      const data = posiciones.map((p) => ({
        Columna: p.columnaLetra,
        Subcolumna: p.subcolumnaCodigo,
        Posicion: p.posicionNumero,
        Stock: p.stock,
        Codigos: p.bloques.map((b) => `${b.bloque_codigo} (${b.cantidad})`).join(', '),
        Articulos: p.bloques.length,
        Estado: p.stock <= 0 ? 'Vacio' : p.bloques.length > 1 ? 'Multiple' : 'Ocupado',
      }))
      const ws = XLSX.utils.json_to_sheet(data); const wb = XLSX.utils.book_new()
      XLSX.utils.book_append_sheet(wb, ws, 'Sectores Piso'); XLSX.writeFile(wb, `RACKLY_SectoresPiso_${hoyISO()}.xlsx`); toast.success('Exportado')
    } catch (err: unknown) { toast.error('Error al exportar', { description: extractError(err) }) } finally { setBusyExport(false) }
  }

  // ─── FechaVencimientoField movido a archivo separado ───
  // (importado arriba) — ver /src/components/rackly/piso/FechaVencimientoField.tsx
  // Se extrajo porque estar definido DENTRO de PisoSectoresTab causaba que
  // React.memo fuera completamente inútil (nueva referencia cada render).

  // ─── Autocomplete dropdown sub-component ───
  function AutocompleteDropdown({
    prefix, idx, row,
  }: {
    prefix: 'ing' | 'dev'; idx: number; row: RowEntry; accentColor?: string
  }) {
    const rows = prefix === 'ing' ? ingRows : devRows
    const isIng = prefix === 'ing'
    // Show dropdown whenever there's text and no selection yet
    if (row.bloque_id || row.codigo.trim().length < 1) return null
    const suggestions = !catalogoLoading
      ? getFilteredCatalogo(prefix, idx)
          .filter((b) => !rows.some((r, ri) => ri !== idx && r.bloque_id === b.id))
          .slice(0, 10)
      : []
    return (
      <div className="absolute top-full left-0 right-0 z-50 mt-1 max-h-48 overflow-y-auto rounded-xl border border-slate-700/80 bg-slate-900/95 backdrop-blur-sm shadow-2xl shadow-black/40">
        {catalogoLoading && <div className="px-3 py-2 text-xs text-slate-500">Cargando catalogo...</div>}
        {!catalogoLoading && suggestions.length === 0 && (
          <div className="px-3 py-2 text-xs text-slate-400 flex items-center gap-1.5">
            <Sparkles className={`h-3 w-3 ${isIng ? 'text-emerald-400' : 'text-amber-400'}`} />
            Articulo nuevo — se creara al registrar
          </div>
        )}
        {!catalogoLoading && suggestions.map((b) => (
          <button key={b.id}
            // FIX auditoría 2026-10-21 (P3): onMouseDown (con preventDefault) —
            // el onBlur del input (timeout de 150ms) corría ANTES del onClick:
            // en móvil mantener el tap >150ms fabricaba un artículo
            // `manual_<texto parcial>` y el clic nunca llegaba.
            onMouseDown={(e) => { e.preventDefault(); onSelectFromCatalog(prefix, idx, b) }}
            onClick={() => onSelectFromCatalog(prefix, idx, b)}
            className="w-full text-left px-3 py-2 text-xs hover:bg-slate-700/80 text-slate-300 border-b border-slate-800/50 last:border-0 transition-all duration-200">
            <span className={isIng ? 'font-mono text-emerald-400' : 'font-mono text-amber-400'}>{b.codigo}</span>
            <span className="text-slate-500 ml-1.5">— {b.descripcion || b.unidad}</span>
          </button>
        ))}
      </div>
    )
  }

  // ─── Nivel Selector sub-component ───
  function NivelSelector({
    label,
    nivelId,
    onNivelChange,
    nivelesList,
    accentColor,
  }: {
    label: string
    nivelId: string
    onNivelChange: (id: string) => void
    nivelesList: NivelInfo[]
    accentColor: 'emerald' | 'red' | 'sky' | 'amber'
  }) {
    if (nivelesList.length <= 1) return null // No mostrar si solo hay 1 nivel
    const colors = {
      emerald: 'border-emerald-500/40 text-emerald-400 focus:ring-emerald-500/30',
      red: 'border-red-500/40 text-red-400 focus:ring-red-500/30',
      sky: 'border-sky-500/40 text-sky-400 focus:ring-sky-500/30',
      amber: 'border-amber-500/40 text-amber-400 focus:ring-amber-500/30',
    }
    return (
      <div className="flex items-center gap-2 rounded-xl border border-slate-700/40 bg-slate-800/50 px-3 py-2 backdrop-blur-sm">
        <Layers className="h-3.5 w-3.5 text-slate-400 shrink-0" />
        <span className="text-[10px] font-semibold text-slate-400 uppercase tracking-wider shrink-0">{label}:</span>
        <select
          value={nivelId}
          onChange={(e) => onNivelChange(e.target.value)}
          className={`flex-1 bg-slate-900/80 border rounded-lg px-2.5 py-1.5 text-xs font-medium focus:outline-none focus:ring-2 transition-all duration-200 appearance-none cursor-pointer ${colors[accentColor]}`}
        >
          {nivelesList.map((n) => (
            <option key={n.id} value={n.id}>
              Nivel {n.numero}{n.codigo_ubicacion ? ` (${n.codigo_ubicacion})` : ''}
            </option>
          ))}
        </select>
        <ChevronDown className="h-3 w-3 text-slate-500 -ml-1 shrink-0 pointer-events-none" />
      </div>
    )
  }

  // ═══════════════════════════════════════════════
  //  CELL STYLING — Clean 2D buttons
  // ═══════════════════════════════════════════════
  function getCellClasses(pos: PosicionConStock): string {
    const base = 'w-full h-11 px-1 rounded-lg transition-colors duration-150 cursor-pointer border text-center'
    if (pos.stock <= 0) {
      return `${base} bg-emerald-950/40 border-emerald-700/30 text-emerald-300 hover:bg-emerald-900/50 hover:border-emerald-500/40`
    }
    if (pos.bloques.length > 1) {
      return `${base} bg-amber-950/50 border-amber-700/40 text-amber-200 hover:bg-amber-900/50 hover:border-amber-500/40 ring-1 ring-amber-500/20`
    }
    return `${base} bg-sky-950/50 border-sky-700/30 text-sky-200 hover:bg-sky-900/50 hover:border-sky-500/40`
  }

  // ═══════════════════════════════════════════════
  //  LOADING / EMPTY STATES — Skeleton shimmer
  // ═══════════════════════════════════════════════
  if (loading) {
    return (
      <div className="flex items-center justify-center py-20">
        <div className="flex flex-col items-center gap-4">
          <div className="relative">
            <div className="w-14 h-14 rounded-2xl bg-gradient-to-br from-sky-400 to-cyan-500 animate-pulse flex items-center justify-center">
              <Warehouse className="h-7 w-7 text-white" />
            </div>
            <div className="absolute inset-0 w-14 h-14 rounded-2xl bg-gradient-to-br from-sky-400 to-cyan-500 animate-ping opacity-20" />
          </div>
          <div className="text-center">
            <p className="text-sm text-slate-400 animate-pulse font-medium">Cargando sectores...</p>
            <p className="text-xs text-slate-600 mt-1">Preparando vista del almacén</p>
          </div>
        </div>
      </div>
    )
  }

  if (sectores.length === 0) {
    return (
      <div className="rounded-2xl border border-slate-700/50 bg-slate-800/40 backdrop-blur-sm p-10 text-center">
        <Layers3 className="h-14 w-14 text-slate-600 mx-auto mb-4 animate-bounce" />
        <p className="text-slate-400 font-semibold text-lg">No hay sectores creados</p>
        <p className="text-xs text-slate-500 mt-1">Ve a Configuracion para crear tu primer sector</p>
      </div>
    )
  }

  const displayPos = posiciones

  // Pill tab indicator position
  const activeSectorIdx = sectores.findIndex((s) => s.id === sectorFilter)

  // ═══════════════════════════════════════════════
  //  MAIN RENDER
  // ═══════════════════════════════════════════════
  return (
    <div className="space-y-6 relative">
      {/* Subtle grid background pattern */}
      <div className="absolute inset-0 -z-10 opacity-[0.03] pointer-events-none"
        style={{
          backgroundImage: `radial-gradient(circle, #94a3b8 1px, transparent 1px)`,
          backgroundSize: '24px 24px',
        }} />

      {/* ═══ BANNER DE RETORNO — llegada desde Stock/FEFO/Stock INC ═══ */}
      {/* La ubicación tocada en la búsqueda abrió este módulo en la posición
          destino; el botón regresa a la pestaña de búsqueda (Stock/FEFO/INC)
          para seguir consultando otros artículos sin rehacer la búsqueda. */}
      {onVolverAStock && (
        <div className="rounded-2xl border border-cyan-500/30 bg-gradient-to-r from-cyan-950/50 to-slate-900/60 px-4 py-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-cyan-500/20 flex items-center justify-center shrink-0">
              <MapPin className="h-4 w-4 text-cyan-400" />
            </div>
            <div className="min-w-0">
              <p className="text-xs font-bold text-cyan-200">Llegaste desde la búsqueda en {volverLabel || 'Stock'}</p>
              <p className="text-[10px] text-slate-400">
                {ctxRqBanner ? (
                  <>
                    Atendiendo la RQ <b className="text-cyan-300">{ctxRqBanner.numeroRq}</b> ·{' '}
                    <span className="font-mono">{ctxRqBanner.codigo}</span>: al dar SALIDA de este artículo
                    se ofrecerá registrarla en la RQ.
                  </>
                ) : (
                  'Realiza aquí los movimientos de la posición y regresa a seguir buscando.'
                )}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onVolverAStock}
            className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-bold bg-cyan-500/20 border border-cyan-400/40 text-cyan-200 hover:bg-cyan-500/30 hover:border-cyan-300/50 transition-all shrink-0 active:scale-95"
          >
            ← Volver a {volverLabel || 'Stock'}
          </button>
        </div>
      )}

      {/* ═══ DASHBOARD STATS — Gradient border cards with animated counters ═══ */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        {/* Total */}
        <div className="group relative rounded-2xl p-[1px] bg-gradient-to-br from-slate-600/40 to-slate-700/20 shadow-lg hover:shadow-xl hover:-translate-y-0.5 transition-all duration-300">
          <div className="rounded-2xl bg-gradient-to-br from-slate-800 to-slate-900 p-4 overflow-hidden relative">
            <div className="absolute top-0 right-0 w-16 h-16 bg-gradient-to-bl from-slate-600/15 to-transparent rounded-bl-full" />
            <p className="text-[10px] font-bold text-slate-400 uppercase tracking-[0.15em]">Total</p>
            <p className="text-2xl font-extrabold text-white mt-1 tracking-tight tabular-nums">{animatedTotal.toLocaleString()}</p>
            <p className="text-[10px] text-slate-500 mt-1">posiciones</p>
          </div>
        </div>

        {/* Ocupadas */}
        <div className="group relative rounded-2xl p-[1px] bg-gradient-to-br from-sky-500/30 to-cyan-500/10 shadow-lg hover:shadow-sky-500/10 hover:-translate-y-0.5 transition-all duration-300">
          <div className="rounded-2xl bg-gradient-to-br from-sky-950/60 to-slate-900 p-4 overflow-hidden relative">
            <div className="absolute top-0 right-0 w-16 h-16 bg-gradient-to-bl from-sky-500/10 to-transparent rounded-bl-full" />
            <p className="text-[10px] font-bold text-sky-400 uppercase tracking-[0.15em]">Ocupadas</p>
            <p className="text-2xl font-extrabold text-sky-200 mt-1 tracking-tight tabular-nums">{animatedOccupied}</p>
            <p className="text-[10px] text-sky-400/60 mt-1">{multiArt} multiples</p>
          </div>
        </div>

        {/* Vacias */}
        <div className="group relative rounded-2xl p-[1px] bg-gradient-to-br from-emerald-500/30 to-emerald-500/10 shadow-lg hover:shadow-emerald-500/10 hover:-translate-y-0.5 transition-all duration-300">
          <div className="rounded-2xl bg-gradient-to-br from-emerald-950/50 to-slate-900 p-4 overflow-hidden relative">
            <div className="absolute top-0 right-0 w-16 h-16 bg-gradient-to-bl from-emerald-500/10 to-transparent rounded-bl-full" />
            <p className="text-[10px] font-bold text-emerald-400 uppercase tracking-[0.15em]">Vacias</p>
            <p className="text-2xl font-extrabold text-emerald-200 mt-1 tracking-tight tabular-nums">{animatedEmpty.toLocaleString()}</p>
            <p className="text-[10px] text-emerald-400/60 mt-1">disponibles</p>
          </div>
        </div>

        {/* Ocupacion */}
        <div className="group relative rounded-2xl p-[1px] bg-gradient-to-br from-violet-500/30 to-fuchsia-500/10 shadow-lg hover:shadow-violet-500/10 hover:-translate-y-0.5 transition-all duration-300">
          <div className="rounded-2xl bg-gradient-to-br from-violet-950/50 to-slate-900 p-4 overflow-hidden relative">
            <div className="absolute top-0 right-0 w-16 h-16 bg-gradient-to-bl from-violet-500/10 to-transparent rounded-bl-full" />
            <p className="text-[10px] font-bold text-violet-400 uppercase tracking-[0.15em]">Ocupacion</p>
            <p className="text-2xl font-extrabold text-violet-200 mt-1 tracking-tight tabular-nums">{pct}<span className="text-sm text-violet-400/60">%</span></p>
            <div className="mt-2 h-2 rounded-full bg-slate-700/80 overflow-hidden">
              <div
                className="h-full rounded-full bg-gradient-to-r from-violet-500 to-fuchsia-500 transition-all duration-1000 ease-out"
                style={{ width: `${Math.min(pct, 100)}%` }}
              />
            </div>
          </div>
        </div>
      </div>

      {/* ═══ SELECTOR SECTOR — Mobile: full-width scroll row; Desktop: pill-style ═══ */}
      <div className="flex flex-col sm:flex-row gap-2 sm:gap-3 items-stretch sm:items-center justify-between w-full">
        <div className="flex sm:items-center gap-2.5 min-w-0 flex-col sm:flex-row">
          <span className="text-xs font-bold text-slate-400 uppercase tracking-wider shrink-0 self-start sm:self-auto">Sector:</span>
          {/* Mobile: full-width scrollable row */}
          <div className="sm:hidden w-full overflow-x-auto scrollbar-none" style={{ WebkitOverflowScrolling: 'touch' }}>
            <div className="flex gap-1.5 pb-1">
              {sectores.map((s) => (
                <button key={s.id} onClick={() => setSectorFilter(s.id)}
                  className={`shrink-0 px-3 py-2 rounded-lg text-xs font-bold transition-all duration-300 whitespace-nowrap border ${sectorFilter === s.id
                    ? 'bg-gradient-to-r from-sky-400 to-cyan-500 text-white border-sky-400/50 shadow-lg shadow-sky-500/25'
                    : 'bg-slate-800/60 text-slate-400 border-slate-700/30 hover:text-slate-300'
                    }`}>
                  {s.nombre}
                </button>
              ))}
            </div>
          </div>
          {/* Desktop: pill-style with sliding indicator (<=4) or simple row (>4) */}
          <div className="hidden sm:block">
            {sectores.length <= 4 ? (
            <div className="relative flex gap-1 bg-slate-800/60 rounded-xl p-1 border border-slate-700/30 backdrop-blur-sm overflow-hidden flex-1 min-w-0">
              <div
                className="absolute top-1 bottom-1 rounded-lg bg-gradient-to-r from-sky-400 to-cyan-500 shadow-lg shadow-sky-500/25 transition-all duration-300 ease-out"
                style={{
                  left: activeSectorIdx >= 0 ? `calc(${activeSectorIdx} * (100% / ${sectores.length}) + 4px)` : '4px',
                  width: `calc(100% / ${sectores.length} - 8px)`,
                }}
              />
              {sectores.map((s) => (
                <button key={s.id} onClick={() => setSectorFilter(s.id)}
                  className={`relative z-10 flex-1 min-w-0 px-4 py-2 rounded-lg text-xs font-bold transition-all duration-300 truncate ${sectorFilter === s.id
                    ? 'text-white bg-transparent shadow-none'
                    : 'text-slate-400 hover:text-slate-300'
                    }`}>
                  {s.nombre}
                </button>
              ))}
            </div>
            ) : (
            <div className="flex gap-1 overflow-x-auto">
              {sectores.map((s) => (
                <button key={s.id} onClick={() => setSectorFilter(s.id)}
                  className={`px-3 py-2 rounded-lg text-xs font-bold border transition-all duration-300 whitespace-nowrap shrink-0 ${sectorFilter === s.id
                    ? 'bg-gradient-to-r from-sky-400 to-cyan-500 text-white border-sky-400/50 shadow-lg shadow-sky-500/25'
                    : 'bg-slate-800/60 text-slate-400 border-slate-700/30 hover:text-slate-300 hover:border-slate-600'
                    }`}>
                  {s.nombre}
                </button>
              ))}
            </div>
            )}
          </div>
        </div>
        <div className="flex items-center gap-3">
          <button onClick={() => loadPosiciones()} className="p-2 rounded-xl border border-slate-700/50 hover:bg-slate-700/80 transition-all duration-500 hover:-rotate-180 bg-slate-800/60 backdrop-blur-sm hover:shadow-lg"><RefreshCw className="h-3.5 w-3.5 text-slate-400" /></button>
          {/* Salida en masa toggle */}
          <button
            onClick={toggleMassMode}
            className={`flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-bold border transition-all duration-300 ${massMode
              ? 'bg-red-600/20 text-red-400 border-red-500/40 shadow-lg shadow-red-500/10'
              : 'bg-slate-800/60 text-slate-400 border-slate-700/30 hover:text-red-400 hover:border-red-500/30'
            }`}
          >
            <ArrowUpFromLine className="h-3.5 w-3.5" />
            Salida en masa
            {massMode && <span className="ml-1 text-[9px] bg-red-500/30 text-red-300 px-1.5 py-0.5 rounded-md font-mono">{massSelected.size}</span>}
          </button>
          <div className="hidden sm:flex items-center gap-3 text-[10px] text-slate-400 bg-slate-800/40 rounded-xl px-3 py-1.5 border border-slate-700/30 backdrop-blur-sm">
            <div className="flex items-center gap-1.5">
              <div className="w-3 h-3 rounded-md bg-sky-500/50 shadow-sm shadow-sky-500/20" />
              <span>Ocupado</span>
            </div>
            <div className="flex items-center gap-1.5">
              <div className="w-3 h-3 rounded-md bg-amber-500/50 shadow-sm shadow-amber-500/20" />
              <span>Multiple</span>
            </div>
            <div className="flex items-center gap-1.5">
              <div className="w-3 h-3 rounded-md bg-emerald-500/30 shadow-sm shadow-emerald-500/10" />
              <span>Vacio</span>
            </div>
          </div>
        </div>
      </div>

      {/* ═══ COLUMN SELECTOR DASHBOARD ═══ */}
      {selectedColumn === null ? (() => {
        const currentSector = sectores.find(s => s.id === sectorFilter)
        const isSingleLevel = (currentSector?.n_niveles ?? 0) <= 1

        // ═══ VISTA PLANA: sector con 1 nivel ═══
        if (isSingleLevel) {
          const nCol = currentSector?.n_columnas ?? 0
          // Si tiene varias columnas → selector de columnas (como el mockup)
          // Si tiene 1 columna → grid plano de posiciones (ej. Cámara de Frío)
          if (nCol > 1) {
            return (
              <div className="space-y-4">
                <div className="flex items-center gap-2.5 px-1">
                  <Layers3 className="h-4 w-4 text-sky-400" />
                  <span className="text-xs font-bold text-slate-300 uppercase tracking-wider">
                    {currentSector?.nombre || 'Selecciona un sector'}
                  </span>
                  <span className="text-[10px] text-slate-500">— {columnas.length} columnas</span>
                </div>
                <div className="rounded-2xl bg-slate-800 border border-slate-700/60 p-4">
                  <div className="grid grid-cols-4 sm:grid-cols-8 gap-2.5">
                    {columnas.map((col) => {
                      const colOcc = col.subcols.reduce((s, sc) => s + sc.pos.filter(p => p.stock > 0).length, 0)
                      const colTotal = col.subcols.reduce((s, sc) => s + sc.pos.length, 0)
                      const isEmpty = colOcc === 0
                      return (
                        <button
                          key={col.letra}
                          onClick={() => handleSelectColumn(col.letra)}
                          className={`relative rounded-xl h-12 flex items-center justify-center text-base font-extrabold text-white transition-all duration-200 hover:scale-105 hover:shadow-lg active:scale-95 ${
                            isEmpty
                              ? 'bg-emerald-600 hover:bg-emerald-500 shadow-emerald-900/40'
                              : 'bg-blue-600 hover:bg-blue-500 shadow-blue-900/40'
                          }`}
                        >
                          {col.letra}
                          <span className="absolute -top-1.5 -right-1.5 min-w-[18px] h-[18px] rounded-full bg-slate-900 border border-slate-600 text-[9px] font-bold text-slate-300 flex items-center justify-center px-1">
                            {colOcc}/{colTotal}
                          </span>
                        </button>
                      )
                    })}
                  </div>
                  {/* Legend */}
                  <div className="flex flex-wrap items-center gap-3 sm:gap-4 mt-4 px-1 text-[10px] sm:text-[11px]">
                    <div className="flex items-center gap-1.5">
                      <div className="w-3.5 h-3.5 rounded bg-emerald-600" />
                      <span className="text-slate-400">Vacía</span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <div className="w-3.5 h-3.5 rounded bg-blue-600" />
                      <span className="text-slate-400">Con stock</span>
                    </div>
                  </div>
                </div>
              </div>
            )
          }
          // 1 columna 1 nivel → grid plano original
          return (
            <div className="space-y-4">
              <div className="flex items-center gap-2.5 px-1">
                <Layers3 className="h-4 w-4 text-sky-400" />
                <span className="text-xs font-bold text-slate-300 uppercase tracking-wider">
                  {currentSector?.nombre || 'Selecciona un sector'}
                </span>
                <span className="text-[10px] text-slate-500">— {posiciones.length} posiciones</span>
              </div>
              <div className="rounded-2xl bg-slate-800 border border-slate-700/60 p-4">
                <div className="grid grid-cols-5 sm:grid-cols-8 lg:grid-cols-10 gap-2.5">
                  {posiciones.map((pos) => {
                    const count = pos.stock > 0 ? pos.bloques.length : 0
                    const totalQty = pos.bloques.reduce((s, b) => s + b.cantidad, 0)

                    let cellBg = 'bg-emerald-600 hover:bg-emerald-500 shadow-emerald-900/30'
                    if (count > 1) cellBg = 'bg-orange-500 hover:bg-orange-400 shadow-orange-900/30'
                    else if (count === 1) cellBg = 'bg-blue-600 hover:bg-blue-500 shadow-blue-900/30'

                    return (
                      <button
                        key={pos.posicionId}
                        onClick={() => massMode ? toggleMassSelect(pos.posicionId) : handleClick(pos)}
                        className={`${massMode && massSelected.has(pos.posicionId) ? 'ring-2 ring-red-400 ring-offset-1 ring-offset-slate-900 scale-105' : ''} ${cellBg} relative rounded-xl aspect-square flex flex-col items-center justify-center text-white transition-all duration-200 hover:scale-105 active:scale-95 shadow-lg`}
                        title={`Pos ${pos.posicionNumero} — ${count} artículo(s)${totalQty > 0 ? ` · ${totalQty.toFixed(1)}` : ''}`}
                      >
                        {massMode && (
                          <div className={`absolute top-1 right-1 w-4 h-4 rounded-full border-2 flex items-center justify-center ${massSelected.has(pos.posicionId) ? 'bg-red-500 border-red-400' : 'bg-slate-800/80 border-slate-500/60'}`}>
                            {massSelected.has(pos.posicionId) && <Check className="h-2 w-2 text-white" />}
                          </div>
                        )}
                        <span className="text-sm sm:text-base font-extrabold leading-none">{pos.posicionNumero}</span>
                        {count === 1 && (
                          <span className="text-[8px] sm:text-[9px] font-semibold mt-0.5 opacity-90">{totalQty % 1 === 0 ? totalQty : totalQty.toFixed(1)}</span>
                        )}
                        {count > 1 && (
                          <span className="text-[8px] sm:text-[9px] font-semibold mt-0.5 opacity-90">{count} arts</span>
                        )}
                      </button>
                    )
                  })}
                </div>
                {/* Legend */}
                <div className="flex flex-wrap items-center gap-3 sm:gap-4 mt-4 px-1 text-[10px] sm:text-[11px]">
                  <div className="flex items-center gap-1.5">
                    <div className="w-3.5 h-3.5 rounded bg-emerald-600" />
                    <span className="text-slate-400">Vacío</span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <div className="w-3.5 h-3.5 rounded bg-blue-600" />
                    <span className="text-slate-400">1 artículo</span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <div className="w-3.5 h-3.5 rounded bg-orange-500" />
                    <span className="text-slate-400">2+ artículos</span>
                  </div>
                </div>
              </div>
            </div>
          )
        }

        // ═══ VISTA NORMAL: sector con múltiples niveles → selector de columnas ═══
        return (
          <div className="space-y-4">
            {/* Sector title */}
            <div className="flex items-center gap-2.5 px-1">
              <Layers3 className="h-4 w-4 text-sky-400" />
              <span className="text-xs font-bold text-slate-300 uppercase tracking-wider">
                {currentSector?.nombre || 'Selecciona un sector'}
              </span>
              <span className="text-[10px] text-slate-500">— {columnas.length} columnas</span>
            </div>
            {/* Column selector — dark container with solid colored buttons */}
            <div className="rounded-2xl bg-slate-800 border border-slate-700/60 p-4">
              <div className="grid grid-cols-4 sm:grid-cols-8 gap-2.5">
                {columnas.map((col) => {
                  const colOcc = col.subcols.reduce((s, sc) => s + sc.pos.filter(p => p.stock > 0).length, 0)
                  const colTotal = col.subcols.reduce((s, sc) => s + sc.pos.length, 0)
                  const isEmpty = colOcc === 0
                  return (
                    <button
                      key={col.letra}
                      onClick={() => handleSelectColumn(col.letra)}
                      className={`relative rounded-xl h-12 flex items-center justify-center text-base font-extrabold text-white transition-all duration-200 hover:scale-105 hover:shadow-lg active:scale-95 ${
                        isEmpty
                          ? 'bg-emerald-600 hover:bg-emerald-500 shadow-emerald-900/40'
                          : 'bg-blue-600 hover:bg-blue-500 shadow-blue-900/40'
                      }`}
                    >
                      {col.letra}
                      <span className="absolute -top-1.5 -right-1.5 min-w-[18px] h-[18px] rounded-full bg-slate-900 border border-slate-600 text-[9px] font-bold text-slate-300 flex items-center justify-center px-1">
                        {colOcc}/{colTotal}
                      </span>
                    </button>
                  )
                })}
              </div>
            </div>
          </div>
        )
      })() : (
        /* ═══ COLUMN DETAIL VIEW ═══ */
        (() => {
          const sec = sectores.find(s => s.id === sectorFilter)
          const isSingleLevel = (sec?.n_niveles ?? 0) <= 1

          // ── 1 nivel: grid plano de posiciones filtradas por columna ──
          if (isSingleLevel) {
            const colPos = posiciones.filter(p => p.columnaLetra === selectedColumn)
            return (
              <div className="space-y-4">
                {/* Back button + column title */}
                <div className="flex items-center gap-3">
                  <button
                    onClick={() => setSelectedColumn(null)}
                    className="p-2 rounded-xl bg-slate-800 border border-slate-700/60 hover:bg-slate-700 transition-all duration-300 text-slate-400 hover:text-white"
                  >
                    <ChevronDown className="h-4 w-4 rotate-90" />
                  </button>
                  <div className="h-10 w-10 rounded-xl bg-blue-600 shadow-blue-900/40 flex items-center justify-center text-white font-extrabold text-sm shadow-lg">
                    {selectedColumn}
                  </div>
                  <div className="flex-1 min-w-0">
                    <span className="text-sm font-bold text-slate-200">Columna {selectedColumn}</span>
                    <span className="text-[10px] text-slate-500 ml-2">{colPos.length} posiciones</span>
                  </div>
                </div>

                {/* Position grid */}
                <div className="rounded-2xl bg-slate-800 border border-slate-700/60 p-4">
                  {colPos.length === 0 ? (
                    <div className="text-center py-10">
                      <p className="text-sm text-slate-400">No hay posiciones en esta columna</p>
                    </div>
                  ) : (
                    <>
                      <div className="grid grid-cols-5 sm:grid-cols-8 lg:grid-cols-10 gap-2.5">
                        {colPos.map((pos) => {
                          const count = pos.stock > 0 ? pos.bloques.length : 0
                          const totalQty = pos.bloques.reduce((s, b) => s + b.cantidad, 0)

                          let cellBg = 'bg-emerald-600 hover:bg-emerald-500 shadow-emerald-900/30'
                          if (count > 1) cellBg = 'bg-orange-500 hover:bg-orange-400 shadow-orange-900/30'
                          else if (count === 1) cellBg = 'bg-blue-600 hover:bg-blue-500 shadow-blue-900/30'

                          return (
                            <button
                              key={pos.posicionId}
                              onClick={() => massMode ? toggleMassSelect(pos.posicionId) : handleClick(pos)}
                              className={`${massMode && massSelected.has(pos.posicionId) ? 'ring-2 ring-red-400 ring-offset-1 ring-offset-slate-900 scale-105' : ''} ${cellBg} relative rounded-xl aspect-square flex flex-col items-center justify-center text-white transition-all duration-200 hover:scale-105 active:scale-95 shadow-lg`}
                              title={`Pos ${pos.posicionNumero} — ${count} artículo(s)${totalQty > 0 ? ` · ${totalQty.toFixed(1)}` : ''}`}
                            >
                              {massMode && (
                                <div className={`absolute top-1 right-1 w-4 h-4 rounded-full border-2 flex items-center justify-center ${massSelected.has(pos.posicionId) ? 'bg-red-500 border-red-400' : 'bg-slate-800/80 border-slate-500/60'}`}>
                                  {massSelected.has(pos.posicionId) && <Check className="h-2 w-2 text-white" />}
                                </div>
                              )}
                              <span className="text-sm sm:text-base font-extrabold leading-none">{pos.posicionNumero}</span>
                              {count === 1 && (
                                <span className="text-[8px] sm:text-[9px] font-semibold mt-0.5 opacity-90">{totalQty % 1 === 0 ? totalQty : totalQty.toFixed(1)}</span>
                              )}
                              {count > 1 && (
                                <span className="text-[8px] sm:text-[9px] font-semibold mt-0.5 opacity-90">{count} arts</span>
                              )}
                            </button>
                          )
                        })}
                      </div>
                      {/* Legend */}
                      <div className="flex flex-wrap items-center gap-3 sm:gap-4 mt-4 px-1 text-[10px] sm:text-[11px]">
                        <div className="flex items-center gap-1.5">
                          <div className="w-3.5 h-3.5 rounded bg-emerald-600" />
                          <span className="text-slate-400">Vacío</span>
                        </div>
                        <div className="flex items-center gap-1.5">
                          <div className="w-3.5 h-3.5 rounded bg-blue-600" />
                          <span className="text-slate-400">1 artículo</span>
                        </div>
                        <div className="flex items-center gap-1.5">
                          <div className="w-3.5 h-3.5 rounded bg-orange-500" />
                          <span className="text-slate-400">2+ artículos</span>
                        </div>
                      </div>
                    </>
                  )}
                </div>
              </div>
            )
          }

          // ── Multi-nivel: tabla POS × Niveles (sin cambios) ──
          return (
          <div className="space-y-4">
          {/* Back button + column title */}
          <div className="flex items-center gap-3">
            <button
              onClick={() => { setSelectedColumn(null); setColDetail([]) }}
              className="p-2 rounded-xl bg-slate-800 border border-slate-700/60 hover:bg-slate-700 transition-all duration-300 text-slate-400 hover:text-white"
            >
              <ChevronDown className="h-4 w-4 rotate-90" />
            </button>
            <div className={`h-10 w-10 rounded-xl flex items-center justify-center text-white font-extrabold text-sm shadow-lg ${
              colDetail.some(p => p.tieneInc) ? 'bg-rose-600 shadow-rose-900/40' : 'bg-blue-600 shadow-blue-900/40'
            }`}>
              {selectedColumn}
            </div>
            <div className="flex-1 min-w-0">
              <span className="text-sm font-bold text-slate-200">Columna {selectedColumn}</span>
              <span className="text-[10px] text-slate-500 ml-2">{colDetail.length} posiciones</span>
            </div>
          </div>

          {/* Table */}
          {colDetailLoading ? (
            <div className="flex items-center justify-center py-16">
              <div className="flex flex-col items-center gap-3">
                <Loader2 className="h-6 w-6 animate-spin text-blue-400" />
                <span className="text-xs text-slate-400">Cargando columna...</span>
              </div>
            </div>
          ) : colDetail.length === 0 ? (
            <div className="rounded-xl border border-slate-700/50 bg-slate-800/60 p-10 text-center">
              <p className="text-sm text-slate-400">No hay posiciones en esta columna</p>
            </div>
          ) : (
            <div className="space-y-5">
              {/* Agrupar por subcolumna */}
              {(() => {
                const subGroups = new Map<string, VistaPosicion[]>()
                for (const p of colDetail) {
                  const key = p.subcolumnaCodigo
                  if (!subGroups.has(key)) subGroups.set(key, [])
                  subGroups.get(key)!.push(p)
                }
                const sortedKeys = [...subGroups.keys()].sort()

                return sortedKeys.map((subCode) => {
                  const subPositions = subGroups.get(subCode)!
                  // Sort by position number
                  const sorted = [...subPositions].sort((a, b) => a.posicionNumero - b.posicionNumero)
                  // Find max number of levels across all positions
                  const maxNiveles = Math.max(...sorted.map(p => p.niveles.length), 1)

                  return (
                    <div key={subCode} className="space-y-2.5">
                      {/* Subcolumn header */}
                      <div className="flex items-center gap-2 px-1">
                        <div className="w-5 h-5 sm:w-6 sm:h-6 rounded-lg bg-blue-600 flex items-center justify-center text-white font-extrabold text-[9px] sm:text-[10px]">
                          {selectedColumn}
                        </div>
                        <span className="text-xs font-bold text-slate-200">{subCode}</span>
                        <span className="text-[10px] text-slate-500">{subPositions.length} pos</span>
                      </div>

                      {/* Tabla POS × Niveles con botones coloreados */}
                      <div className="rounded-xl bg-slate-800 border border-slate-700/50 overflow-hidden">
                        {/* Header row */}
                        <div className="flex">
                          <div className="w-11 sm:w-14 shrink-0 px-1 py-1.5 bg-slate-900/80 border-b border-r border-slate-700/50 flex items-center justify-center">
                            <span className="text-[9px] sm:text-[10px] font-bold text-slate-400 uppercase tracking-wider">POS</span>
                          </div>
                          <div className="flex-1 flex border-b border-slate-700/50">
                            {Array.from({ length: maxNiveles }, (_, i) => (
                              <div key={i} className="flex-1 px-0.5 sm:px-1 py-1.5 text-center border-r border-slate-700/30 last:border-r-0">
                                <span className="text-[9px] sm:text-[10px] font-bold text-slate-400">N{i + 1}</span>
                              </div>
                            ))}
                          </div>
                        </div>

                        {/* Position rows */}
                        <div className="divide-y divide-slate-700/30">
                          {sorted.map((pos) => {
                            const totalArticulos = pos.niveles.reduce((s, n) => s + n.bloques.length, 0)
                            const hasInc = pos.tieneInc

                            // Color for POS cell
                            let posColor = 'bg-emerald-600 hover:bg-emerald-500'
                            if (hasInc) posColor = 'bg-rose-600 hover:bg-rose-500'
                            else if (totalArticulos > 1) posColor = 'bg-orange-500 hover:bg-orange-400'
                            else if (totalArticulos === 1) posColor = 'bg-blue-600 hover:bg-blue-500'

                            const posData = posiciones.find(p => p.posicionId === pos.posicionId)

                            return (
                              <div key={pos.posicionId} className="flex">
                                {/* POS button */}
                                <div className="w-11 sm:w-14 shrink-0 p-0.5 border-r border-slate-700/30">
                                  <button
                                    onClick={() => massMode ? toggleMassSelect(pos.posicionId) : (posData ? handleClick(posData) : undefined)}
                                    className={`${massMode && massSelected.has(pos.posicionId) ? 'ring-2 ring-red-400 ring-offset-1 ring-offset-slate-900 scale-105' : ''} ${posColor} w-full h-9 sm:h-10 rounded-md flex flex-col items-center justify-center text-white transition-all duration-200 hover:scale-105 active:scale-95 relative`}
                                    title={`Pos ${pos.posicionNumero} — ${totalArticulos} artículo(s)`}
                                  >
                                    {massMode && (
                                      <div className={`absolute top-0.5 right-0.5 w-3.5 h-3.5 rounded-full border-2 flex items-center justify-center transition-all duration-200 ${massSelected.has(pos.posicionId) ? 'bg-red-500 border-red-400' : 'bg-slate-800/80 border-slate-500/60'}`}>
                                        {massSelected.has(pos.posicionId) && <Check className="h-2 w-2 text-white" />}
                                      </div>
                                    )}
                                    <span className="text-[11px] sm:text-xs font-extrabold leading-none">P{pos.posicionNumero}</span>
                                    {totalArticulos > 0 && (
                                      <span className="text-[8px] font-bold mt-px opacity-90 leading-none">{totalArticulos}</span>
                                    )}
                                  </button>
                                </div>

                                {/* Level cells */}
                                <div className="flex-1 flex">
                                  {Array.from({ length: maxNiveles }, (_, i) => {
                                    const nivel = pos.niveles.find(n => n.nivelNumero === i + 1)
                                    const bloques = nivel?.bloques ?? []
                                    const count = bloques.length
                                    const nivelHasInc = bloques.some(b => b.codigo_inc)

                                    let cellColor = 'bg-slate-700/40 hover:bg-slate-700/60 text-slate-500' // empty
                                    if (nivelHasInc) cellColor = 'bg-rose-600/90 hover:bg-rose-500 text-white'
                                    else if (count > 1) cellColor = 'bg-orange-500/90 hover:bg-orange-400 text-white'
                                    else if (count === 1) cellColor = 'bg-blue-600/90 hover:bg-blue-500 text-white'

                                    return (
                                      <div key={i} className="flex-1 p-0.5 border-r border-slate-700/20 last:border-r-0">
                                        <button
                                          onClick={() => massMode ? toggleMassSelect(pos.posicionId) : (posData ? handleClick(posData, nivel?.nivelId) : undefined)}
                                          className={`${massMode && massSelected.has(pos.posicionId) ? 'ring-2 ring-red-400/70 ring-offset-1 ring-offset-slate-900' : ''} ${cellColor} w-full h-9 sm:h-10 rounded-md flex items-center justify-center transition-all duration-200 hover:scale-105 active:scale-95`}
                                          title={count > 0
                                            ? bloques.map(b => `${b.bloque_codigo} (${b.cantidad} ${b.bloque_unidad})${b.codigo_inc ? ' INC' : ''}`).join('\n')
                                            : 'Vacío'}
                                        >
                                          {count > 0 ? (
                                            <span className="text-[10px] sm:text-[11px] font-bold leading-none">{count}</span>
                                          ) : (
                                            <span className="text-[10px] font-bold opacity-30">—</span>
                                          )}
                                        </button>
                                      </div>
                                    )
                                  })}
                                </div>
                              </div>
                            )
                          })}
                        </div>
                      </div>
                    </div>
                  )
                })
              })()}
              {/* Legend */}
              <div className="flex flex-wrap items-center gap-3 sm:gap-4 px-1 text-[10px] sm:text-[11px]">
                <div className="flex items-center gap-1.5">
                  <div className="w-3.5 h-3.5 rounded bg-emerald-600" />
                  <span className="text-slate-400">Vacío</span>
                </div>
                <div className="flex items-center gap-1.5">
                  <div className="w-3.5 h-3.5 rounded bg-blue-600" />
                  <span className="text-slate-400">1 artículo</span>
                </div>
                <div className="flex items-center gap-1.5">
                  <div className="w-3.5 h-3.5 rounded bg-orange-500" />
                  <span className="text-slate-400">2+ artículos</span>
                </div>
                <div className="flex items-center gap-1.5">
                  <div className="w-3.5 h-3.5 rounded bg-rose-600" />
                  <span className="text-slate-400">INC</span>
                </div>
              </div>
            </div>
          )}
        </div>
          )
        })()
      )}

      {/* ═══ MASS SALIDA FLOATING BAR ═══ */}
      {massMode && massSelected.size > 0 && (
        <div className="fixed bottom-4 left-1/2 -translate-x-1/2 z-50 flex items-center gap-2 sm:gap-3 px-3 sm:px-5 py-2.5 sm:py-3 rounded-2xl bg-slate-900/95 border border-red-500/40 shadow-2xl shadow-red-500/20 backdrop-blur-xl animate-[scale-in_0.2s_ease-out] max-w-[calc(100vw-1.5rem)]" style={{ paddingBottom: 'max(0.625rem, env(safe-area-inset-bottom, 0.625rem))' }}>
          <div className="flex items-center gap-1.5 sm:gap-2">
            <div className="w-7 h-7 sm:w-8 sm:h-8 rounded-xl bg-red-500/20 flex items-center justify-center">
              <span className="font-extrabold text-red-400 text-xs sm:text-sm">{massSelected.size}</span>
            </div>
            <span className="text-[10px] sm:text-xs font-bold text-slate-300 hidden sm:inline">posicion(es) seleccionada(s)</span>
          </div>
          <Button
            onClick={openMassDialog}
            disabled={massSelected.size === 0}
            size="sm"
            className="gap-1 sm:gap-1.5 bg-red-600 hover:bg-red-700 text-white text-[10px] sm:text-xs rounded-xl shadow-lg shadow-red-500/30 transition-all duration-300 hover:scale-[1.03] shrink-0"
          >
            <ArrowUpFromLine className="h-3 w-3 sm:h-3.5 sm:w-3.5" /> <span className="hidden xs:inline">Procesar</span> salida
          </Button>
        </div>
      )}

      {/* Banner modo masa activo */}
      {massMode && massSelected.size === 0 && (
        <div className="flex items-center justify-center gap-2 py-3 rounded-xl bg-red-950/20 border border-red-500/20">
          <span className="text-xs text-red-400 font-semibold">Modo salida en masa activado — toca las posiciones que quieres seleccionar</span>
          <button onClick={toggleMassMode} className="text-[10px] text-slate-400 hover:text-slate-300 underline">Cancelar</button>
        </div>
      )}

      {/* Exportar */}
      <div className="flex justify-end">
        <Button onClick={handleExport} disabled={busyExport} variant="outline" size="sm"
          className="gap-2 border-slate-700/50 text-slate-400 hover:text-sky-400 hover:border-sky-500/50 hover:bg-sky-500/5 text-xs bg-slate-800/60 backdrop-blur-sm rounded-xl transition-all duration-300 hover:shadow-lg hover:shadow-sky-500/10 hover:scale-[1.02]">
          {busyExport ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />} Exportar Excel
        </Button>
      </div>

      {/* ═══ DETAIL DIALOG — Frosted glass + breadcrumb + animated badge ═══ */}
      <Dialog open={!!detail} onOpenChange={(open) => {
        if (!open) {
          setDetail(null); setMode('view')
          setIngRows([{ ...EMPTY_ROW }]); setIngresoKey(k => k + 1)
          setDevRows([{ ...EMPTY_ROW }]); setDevKey(k => k + 1)
        }
      }}>
        <DialogContent
          className="max-w-[calc(100vw-1rem)] sm:max-w-xl rounded-2xl max-h-[85vh] flex flex-col overflow-hidden overscroll-contain p-0 border-0 shadow-2xl [&>button]:text-slate-400 hover:[&>button]:text-white [&>button]:opacity-70 hover:[&>button]:opacity-100"
          style={{
            background: 'linear-gradient(135deg, rgba(15, 23, 42, 0.92), rgba(30, 41, 59, 0.88))',
            backdropFilter: 'blur(24px) saturate(1.2)',
            border: '1px solid rgba(71, 85, 105, 0.25)',
          }}
        >
          {/* Animated gradient border accent at top */}
          <div className="absolute top-0 left-0 right-0 h-[2px] bg-gradient-to-r from-transparent via-sky-400 to-transparent opacity-60" />
          {/* Subtle inner glow */}
          <div className="absolute top-0 left-0 right-0 h-20 bg-gradient-to-b from-white/[0.03] to-transparent pointer-events-none rounded-t-2xl" />

          <div className="p-4 sm:p-6 relative flex-1 min-h-0 overflow-y-auto overscroll-contain">
            <DialogHeader>
              <DialogTitle className="text-sm font-bold text-white flex items-center gap-2 flex-wrap">
                <div className="w-8 h-8 rounded-xl bg-gradient-to-br from-sky-400 to-cyan-500 flex items-center justify-center text-white font-extrabold text-xs shadow-lg shadow-sky-500/25">
                  {detail?.columnaLetra}
                </div>
                {/* Position breadcrumb */}
                <nav className="flex items-center gap-1 text-xs">
                  <span className="text-slate-300 font-medium">{detail?.columnaLetra}</span>
                  <ChevronRight className="h-3 w-3 text-slate-400" />
                  <span className="text-slate-300 font-medium">{detail?.subcolumnaCodigo}</span>
                  <ChevronRight className="h-3 w-3 text-slate-400" />
                  <span className="text-sky-300 font-bold">Pos {detail?.posicionNumero}</span>
                  <span className="text-slate-500 text-[10px]">({niveles.length} nivel{niveles.length !== 1 ? 'es' : ''})</span>
                </nav>
                {/* Animated type badge */}
                {(!mode || mode === 'view') ? null : (
                  <span className={`text-[10px] font-semibold px-2.5 py-1 rounded-full border animate-[scale-in_0.2s_ease-out] ${
                    mode === 'ingreso' ? 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30 shadow-sm shadow-emerald-500/10' :
                    mode === 'salida' ? 'bg-red-500/15 text-red-400 border-red-500/30 shadow-sm shadow-red-500/10' :
                    mode === 'traslado' ? 'bg-sky-500/15 text-sky-400 border-sky-500/30 shadow-sm shadow-sky-500/10' :
                    mode === 'inc' ? 'bg-rose-500/15 text-rose-400 border-rose-500/30 shadow-sm shadow-rose-500/10' :
                    'bg-amber-500/15 text-amber-400 border-amber-500/30 shadow-sm shadow-amber-500/10'
                  }`}>
                    {mode === 'ingreso' ? '↓ Ingreso' : mode === 'salida' ? '↑ Salida' : mode === 'traslado' ? '⇄ Traslado' : mode === 'inc' ? '⚠ INC' : '↺ Devolucion'}
                  </span>
                )}
              </DialogTitle>
            </DialogHeader>

            {detail && (<>
              {/* ── VIEW MODE ── */}
              {mode === 'view' && (() => {
                const isAllView = viewNivelTab === 'all'
                const displayStock = isAllView
                  ? detail.stock
                  : (stockByNivel[viewNivelTab] ?? [])
                const selectedNivelLabel = niveles.find((n) => n.id === viewNivelTab)
                const hasAnyStock = isAllView
                  ? niveles.some(n => (stockByNivel[n.id] ?? []).length > 0)
                  : displayStock.length > 0
                return hasAnyStock ? (
                  <div className="space-y-2.5 mt-4">
                    {/* Level tabs — only show if position has multiple levels AND not in singleNivelMode */}
                    {!singleNivelMode && niveles.length > 1 && (
                      <div className="flex items-center gap-1.5 overflow-x-auto bg-slate-800/60 rounded-xl p-1 border border-slate-700/30 backdrop-blur-sm scrollbar-none">
                        <button
                          onClick={() => setViewNivelTab('all')}
                          className={`relative z-10 shrink-0 px-3 py-1.5 rounded-lg text-[10px] font-bold transition-all duration-300 ${
                            isAllView
                              ? 'bg-gradient-to-r from-sky-400 to-cyan-500 text-white shadow-lg shadow-sky-500/25'
                              : 'text-slate-400 hover:text-slate-300'
                          }`}
                        >
                          Todos
                        </button>
                        {niveles.map((n) => {
                          const count = (stockByNivel[n.id] ?? []).length
                          return (
                            <button
                              key={n.id}
                              onClick={() => setViewNivelTab(n.id)}
                              className={`relative z-10 shrink-0 px-3 py-1.5 rounded-lg text-[10px] font-bold transition-all duration-300 ${
                                viewNivelTab === n.id
                                  ? 'bg-gradient-to-r from-sky-400 to-cyan-500 text-white shadow-lg shadow-sky-500/25'
                                  : 'text-slate-400 hover:text-slate-300'
                              }`}
                            >
                              Nivel {n.numero} ({count})
                            </button>
                          )
                        })}
                      </div>
                    )}
                    {/* Level label when viewing a specific level */}
                    {viewNivelTab !== 'all' && selectedNivelLabel && (
                      <div className="flex items-center gap-2 px-3 py-2 rounded-xl bg-sky-950/30 border border-sky-500/20">
                        <Layers className="h-3.5 w-3.5 text-sky-400" />
                        <span className="text-[10px] font-bold text-sky-300">
                          Nivel {selectedNivelLabel.numero}{selectedNivelLabel.codigo_ubicacion ? ` — ${selectedNivelLabel.codigo_ubicacion}` : ''}
                        </span>
                        <span className="text-[9px] text-slate-500">· {(stockByNivel[viewNivelTab] ?? []).reduce((s, it) => s + it.cantidad, 0).toFixed(2)} total</span>
                      </div>
                    )}
                    {/* "Todos" view: grouped by nivel */}
                    {isAllView && (
                      <>
                        {niveles.map((niv) => {
                          const nivStock = stockByNivel[niv.id] ?? []
                          if (nivStock.length === 0) return null
                          const nivTotal = nivStock.reduce((s, it) => s + it.cantidad, 0)
                          return (
                            <div key={niv.id} className="space-y-1.5">
                              <div className="flex items-center gap-2 px-2 py-1.5">
                                <div className="w-1.5 h-1.5 rounded-full bg-sky-400" />
                                <span className="text-[10px] font-bold text-sky-300 uppercase tracking-wider">
                                  Nivel {niv.numero}{niv.codigo_ubicacion ? ` — ${niv.codigo_ubicacion}` : ''}
                                </span>
                                <span className="text-[9px] text-slate-500">· {nivStock.length} articulo(s) · {nivTotal.toFixed(2)} total</span>
                              </div>
                              {nivStock.map((s, idx) => (
                                <div key={`${s.bloque_id}-${s.fecha_vencimiento}-${idx}`}
                                  className="rounded-xl border border-slate-700/40 bg-slate-800/50 backdrop-blur-sm p-3.5 hover:border-slate-600/50 transition-all duration-300 hover:shadow-lg group/item">
                                  <div className="flex items-start justify-between">
                                    <div className="flex items-start gap-3 flex-1 min-w-0">
                                      <div className="flex-shrink-0 w-6 h-6 rounded-lg bg-slate-700/60 flex items-center justify-center text-[9px] font-bold text-slate-300 border border-slate-600/40">
                                        {idx + 1}
                                      </div>
                                      <div className="min-w-0 flex-1">
                                        <div className="flex items-center gap-2">
                                          <span className="font-mono text-sky-300 font-bold text-sm">{s.bloque_codigo}</span>
                                          {s.fecha_vencimiento && (
                                            <span className="text-[9px] font-semibold px-1.5 py-0.5 rounded-md bg-amber-500/15 text-amber-300 border border-amber-500/20 flex items-center gap-0.5">
                                              <Calendar className="h-2.5 w-2.5" /> {s.fecha_vencimiento}
                                            </span>
                                          )}
                                          {!s.fecha_vencimiento && (
                                            <span className="text-[9px] font-semibold px-1.5 py-0.5 rounded-md bg-slate-700/40 text-slate-400 border border-slate-600/30 flex items-center gap-0.5">
                                              <CalendarOff className="h-2.5 w-2.5" /> Sin fecha
                                            </span>
                                          )}
                                          {s.lote && (
                                            <span className="text-[9px] font-semibold px-1.5 py-0.5 rounded-md bg-cyan-500/15 text-cyan-300 border border-cyan-500/20" title="Código de lote físico">
                                              Lote: {s.lote}
                                            </span>
                                          )}
                                        </div>
                                        <p className="text-slate-300 text-xs mt-0.5 truncate">{s.bloque_descripcion || 'Sin descripcion'}</p>
                                      </div>
                                    </div>
                                    <div className="text-right flex-shrink-0 ml-3 flex flex-col items-end gap-1.5">
                                      <div>
                                        <p className="font-extrabold text-emerald-300 text-lg leading-none">{s.cantidad}</p>
                                        <p className="text-[10px] text-slate-300 mt-0.5">{s.bloque_unidad}</p>
                                      </div>
                                      {renderBotonEditarLote(s, niv.id)}
                                    </div>
                                  </div>
                                </div>
                              ))}
                            </div>
                          )
                        })}
                      </>
                    )}
                    {/* Single level view (not "all") */}
                    {!isAllView && displayStock.map((s, idx) => (
                      <div key={`${s.bloque_id}-${s.fecha_vencimiento}-${idx}`}
                        className="rounded-xl border border-slate-700/40 bg-slate-800/50 backdrop-blur-sm p-3.5 hover:border-slate-600/50 transition-all duration-300 hover:shadow-lg group/item">
                        <div className="flex items-start justify-between">
                          <div className="flex items-start gap-3 flex-1 min-w-0">
                            <div className="flex-shrink-0 w-6 h-6 rounded-lg bg-slate-700/60 flex items-center justify-center text-[9px] font-bold text-slate-300 border border-slate-600/40">
                              {idx + 1}
                            </div>
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-2">
                                <span className="font-mono text-sky-300 font-bold text-sm">{s.bloque_codigo}</span>
                                {s.fecha_vencimiento && (
                                  <span className="text-[9px] font-semibold px-1.5 py-0.5 rounded-md bg-amber-500/15 text-amber-300 border border-amber-500/20 flex items-center gap-0.5">
                                    <Calendar className="h-2.5 w-2.5" /> {s.fecha_vencimiento}
                                  </span>
                                )}
                                {!s.fecha_vencimiento && (
                                  <span className="text-[9px] font-semibold px-1.5 py-0.5 rounded-md bg-slate-700/40 text-slate-400 border border-slate-600/30 flex items-center gap-0.5">
                                    <CalendarOff className="h-2.5 w-2.5" /> Sin fecha
                                  </span>
                                )}
                                {s.lote && (
                                  <span className="text-[9px] font-semibold px-1.5 py-0.5 rounded-md bg-cyan-500/15 text-cyan-300 border border-cyan-500/20" title="Código de lote físico">
                                    Lote: {s.lote}
                                  </span>
                                )}
                              </div>
                              <p className="text-slate-300 text-xs mt-0.5 truncate">{s.bloque_descripcion || 'Sin descripcion'}</p>
                            </div>
                          </div>
                          <div className="text-right flex-shrink-0 ml-3 flex flex-col items-end gap-1.5">
                            <div>
                              <p className="font-extrabold text-emerald-300 text-lg leading-none">{s.cantidad}</p>
                              <p className="text-[10px] text-slate-300 mt-0.5">{s.bloque_unidad}</p>
                            </div>
                            {renderBotonEditarLote(s, viewNivelTab === 'all' ? undefined : viewNivelTab)}
                          </div>
                        </div>
                      </div>
                    ))}
                    <div className="grid grid-cols-2 gap-2 pt-3">
                      <Button onClick={openTraslado} size="sm" className="gap-1.5 bg-sky-600/90 hover:bg-sky-600 text-white text-xs rounded-xl shadow-lg shadow-sky-500/15 transition-all duration-300 hover:shadow-sky-500/25 hover:scale-[1.02]"><ArrowRightLeft className="h-3.5 w-3.5" /> Traslado</Button>
                      <Button onClick={openDevolucion} size="sm" className="gap-1.5 bg-amber-600/90 hover:bg-amber-600 text-white text-xs rounded-xl shadow-lg shadow-amber-500/15 transition-all duration-300 hover:shadow-amber-500/25 hover:scale-[1.02]"><RotateCcw className="h-3.5 w-3.5" /> Devolucion</Button>
                      <Button onClick={openHistorial} size="sm" className="gap-1.5 bg-violet-600/90 hover:bg-violet-600 text-white text-xs rounded-xl shadow-lg shadow-violet-500/15 transition-all duration-300 hover:shadow-violet-500/25 hover:scale-[1.02]"><Clock className="h-3.5 w-3.5" /> Historial</Button>
                      <Button onClick={openInc} size="sm" className="gap-1.5 bg-rose-600/90 hover:bg-rose-600 text-white text-xs rounded-xl shadow-lg shadow-rose-500/15 transition-all duration-300 hover:shadow-rose-500/25 hover:scale-[1.02]"><AlertTriangle className="h-3.5 w-3.5" /> INC</Button>
                      <Button onClick={openIngreso} size="sm" className="gap-1.5 col-span-2 bg-emerald-600/90 hover:bg-emerald-600 text-white text-xs rounded-xl shadow-lg shadow-emerald-500/15 transition-all duration-300 hover:shadow-emerald-500/25 hover:scale-[1.02] py-3"><ArrowDownToLine className="h-3.5 w-3.5" /> Ingreso</Button>
                      <Button onClick={openSalida} size="sm" className="gap-1.5 col-span-2 bg-red-600/90 hover:bg-red-600 text-white text-xs rounded-xl shadow-lg shadow-red-500/15 transition-all duration-300 hover:shadow-red-500/25 hover:scale-[1.02] py-3"><ArrowUpFromLine className="h-3.5 w-3.5" /> Salida</Button>
                    </div>
                  </div>
                ) : (
                  <div className="space-y-4 py-6 text-center">
                    <div className="w-16 h-16 rounded-2xl bg-slate-800/60 border border-slate-700/30 flex items-center justify-center mx-auto animate-pulse">
                      <BoxSelect className="h-8 w-8 text-slate-600" />
                    </div>
                    <div>
                      <p className="text-slate-400 font-semibold">{viewNivelTab !== 'all' ? 'Nivel sin articulos' : 'Posicion vacia'}</p>
                      <p className="text-xs text-slate-500 mt-1">{viewNivelTab !== 'all' ? 'Este nivel no tiene articulos registrados' : 'Esta posicion no tiene articulos registrados'}</p>
                    </div>
                    <div className="grid grid-cols-2 gap-2 max-w-xs mx-auto">
                      <Button onClick={openIngreso} size="sm" className="gap-1.5 bg-emerald-600/90 hover:bg-emerald-600 text-white text-xs rounded-xl shadow-lg shadow-emerald-500/15 transition-all duration-300 hover:scale-[1.02]"><ArrowDownToLine className="h-3.5 w-3.5" /> Ingreso</Button>
                      <Button onClick={openDevolucion} size="sm" className="gap-1.5 bg-amber-600/90 hover:bg-amber-600 text-white text-xs rounded-xl shadow-lg shadow-amber-500/15 transition-all duration-300 hover:scale-[1.02]"><RotateCcw className="h-3.5 w-3.5" /> Devolucion</Button>
                      <Button onClick={openInc} size="sm" className="gap-1.5 col-span-2 bg-gradient-to-r from-rose-500 to-rose-600 hover:from-rose-600 hover:to-rose-700 text-white text-xs rounded-xl shadow-lg shadow-rose-500/15 transition-all duration-300 hover:shadow-rose-500/25 hover:scale-[1.02]"><AlertTriangle className="h-3.5 w-3.5" /> INC — Insumo No Conforme</Button>
                    </div>
                  </div>
                )
              })()}

              {/* ── INGRESO MODE ── */}
              {mode === 'ingreso' && (
                <div className="space-y-4 mt-4">
                  {singleNivelMode ? (
                    <div className="flex items-center gap-2 rounded-xl border border-emerald-500/30 bg-emerald-950/20 px-3 py-2.5">
                      <Layers className="h-3.5 w-3.5 text-emerald-400 shrink-0" />
                      <span className="text-[10px] font-semibold text-emerald-400 uppercase tracking-wider shrink-0">Nivel destino:</span>
                      <span className="text-xs font-bold text-emerald-300">Nivel {niveles.find(n => n.id === selectedNivelId)?.numero ?? '?'}{niveles.find(n => n.id === selectedNivelId)?.codigo_ubicacion ? ` (${niveles.find(n => n.id === selectedNivelId)?.codigo_ubicacion})` : ''}</span>
                      <Lock className="h-3 w-3 text-emerald-500/60 ml-auto" />
                    </div>
                  ) : (
                    <NivelSelector
                      label="Nivel destino"
                      nivelId={selectedNivelId}
                      onNivelChange={setSelectedNivelId}
                      nivelesList={niveles}
                      accentColor="emerald"
                    />
                  )}
                  {detail.stock.length > 0 && (
                    <div className="rounded-xl border border-amber-500/20 bg-amber-950/30 backdrop-blur-sm p-3">
                      <p className="text-[10px] font-bold text-amber-400">Posicion con {detail.stock.length} articulo(s). Se agregara el nuevo.</p>
                    </div>
                  )}
                  <p className="text-xs font-bold text-slate-300">Escribe el codigo y se autocompletara:</p>
                  {/* Ingreso por QR (paridad con Racks > Ocupación, 2026-11-26) */}
                  {rotuloPiso.ing ? (
                    <div className={`rounded-lg border p-2.5 space-y-1 ${rotuloPiso.ing.yaTransferido ? 'border-amber-500/40 bg-amber-500/10' : 'border-emerald-500/40 bg-emerald-500/10'}`}>
                      <div className="flex items-center gap-2">
                        <ScanLine className={`w-4 h-4 flex-shrink-0 ${rotuloPiso.ing.yaTransferido ? 'text-amber-400' : 'text-emerald-400'}`} />
                        <span className="text-xs font-bold text-slate-200 flex-1 truncate">
                          {rotuloPiso.ing.codigo}{rotuloPiso.ing.nPaleta != null ? ` · Paleta ${rotuloPiso.ing.nPaleta}` : ''}
                        </span>
                        <button type="button" onClick={() => quitarRotuloPiso('ing')} className="text-[10px] font-semibold text-slate-400 hover:text-rose-400 flex-shrink-0">Quitar</button>
                      </div>
                      <p className="text-[10px] text-slate-400 leading-relaxed">
                        Guía {rotuloPiso.ing.numeroDocumento || 'sin número'} · lote {rotuloPiso.ing.lote || '—'}{rotuloPiso.ing.yaTransferido ? ' · ya transferido: registra la cantidad real' : ` · pendiente ${rotuloPiso.ing.pendiente} ${rotuloPiso.ing.unidadMedida}`}
                      </p>
                    </div>
                  ) : (
                    <Button type="button" variant="outline" onClick={() => { setLectorPisoPara('ing'); setLectorPisoAbierto(true) }} size="sm" className="w-full gap-2 border-fuchsia-500/40 text-fuchsia-300 hover:bg-fuchsia-500/10 hover:text-fuchsia-200 text-xs">
                      <ScanLine className="w-4 h-4" />
                      Escanear rótulo (QR)
                    </Button>
                  )}
                  {ingRows.map((row, i) => (
                    <div key={`${ingresoKey}-${i}`} className="rounded-xl border border-emerald-500/15 bg-slate-800/40 backdrop-blur-sm p-4 space-y-3 border-l-2 border-l-emerald-500/40">
                      <div className="grid grid-cols-12 gap-2 items-end">
                        {/* Card number badge */}
                        <div className="col-span-1 flex items-center justify-center">
                          <div className="w-6 h-6 rounded-full bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-[9px] font-bold text-emerald-400">
                            {i + 1}
                          </div>
                        </div>
                        {/* Codigo */}
                        <div className="col-span-11 sm:col-span-4">
                          <Label className="text-[10px] text-emerald-400 font-semibold">Codigo</Label>
                          <div className="relative">
                            <input type="text" value={row.codigo} onChange={(e) => handleCodeInput('ing', i, e.target.value)} onBlur={() => setTimeout(() => handleCodeBlur('ing', i), 150)} placeholder="Buscar codigo o descripcion..."
                              className={`w-full h-10 rounded-xl border text-xs bg-slate-900/80 text-white placeholder-slate-600 px-3 font-mono focus:outline-none focus:ring-2 transition-all duration-300 backdrop-blur-sm ${row.bloque_id ? 'border-emerald-500/40 ring-emerald-500/20 shadow-sm shadow-emerald-500/10' : 'border-slate-700/50 focus:ring-emerald-500/40'}`} autoFocus />
                            <AutocompleteDropdown prefix="ing" idx={i} row={row} accentColor="emerald" />
                          </div>
                        </div>

                        {/* Descripcion */}
                        <div className="col-span-12 sm:col-span-4">
                          <Label className="text-[10px] text-slate-500">Descripcion</Label>
                          <input type="text" value={row.descripcion} readOnly placeholder="Se autocompleta..."
                            className="w-full h-10 rounded-xl border border-slate-700/40 text-xs bg-slate-800/60 text-slate-400 px-3 cursor-default backdrop-blur-sm transition-all duration-300" />
                        </div>

                        {/* UN */}
                        <div className="col-span-4 sm:col-span-3">
                          <Label className="text-[10px] text-slate-500">UN</Label>
                          <input type="text" value={row.unidad} readOnly placeholder="-"
                            className="w-full h-10 rounded-xl border border-slate-700/40 text-xs bg-slate-800/60 text-slate-400 px-2 text-center cursor-default backdrop-blur-sm transition-all duration-300" />
                        </div>

                        {/* Cantidad */}
                        <div className="col-span-8 sm:col-span-4">
                          <Label className="text-[10px] text-sky-400 font-semibold">Cantidad</Label>
                          <Input type="number" step="any" min="0" value={row.cantidad} onChange={(e) => updateIngresoCantidad(i, e.target.value)}
                            className="h-10 text-xs bg-slate-900/80 border-sky-500/30 text-white focus:ring-sky-500/40 font-bold rounded-xl backdrop-blur-sm transition-all duration-300" placeholder="0" />
                        </div>
                      </div>

                      {/* Fecha de vencimiento */}
                      <FechaVencimientoField value={row.fecha_vencimiento} disabled={row.sin_vencimiento} variant="ing" onChange={(val) => updateIngresoFecha(i, val)} onToggleSin={() => toggleIngresoSinVencimiento(i)} />

                      {/* Lote físico — igual que en Racks: informativo, opcional */}
                      <div className="space-y-1">
                        <Label className="text-[10px] text-cyan-400 font-semibold">Lote</Label>
                        <div className="flex items-center gap-2">
                          <input type="text" value={row.lote} onChange={(e) => updateIngresoLote(i, e.target.value)} disabled={row.sin_lote}
                            placeholder={row.sin_lote ? 'Sin lote' : 'Ej: AP-304501210021'} autoComplete="off"
                            className={`flex-1 h-10 rounded-xl border text-xs px-3 font-mono bg-slate-900/80 text-white placeholder-slate-600 focus:outline-none focus:ring-2 transition-all duration-300 backdrop-blur-sm ${row.sin_lote ? 'border-slate-700/40 opacity-50' : 'border-cyan-500/30 focus:ring-cyan-500/40'}`} />
                          <label className="flex items-center gap-1.5 cursor-pointer select-none shrink-0">
                            <Checkbox checked={row.sin_lote} onCheckedChange={() => toggleIngresoSinLote(i)} aria-label="Sin lote" title="Registrar sin lote" />
                            <span className="text-[10px] text-slate-400 font-medium">Sin lote</span>
                          </label>
                        </div>
                        <p className="text-[9px] text-slate-500 italic">{row.sin_lote ? 'Se registrará SIN lote' : 'Vacío o casilla marcada = SIN lote'}</p>
                      </div>

                      {/* Proveedor (1.1 2026-11-26): obligatorio para ETIQUETA* — Resistplast/Fibraprint/Otros; film conserva su lista. Identifica el stock en búsquedas. */}
                      {requiereProveedor(row.descripcion) && (
                        <div className="space-y-1">
                          <Label className="text-[10px] text-violet-400 font-semibold">Proveedor <span className="text-red-400">*</span></Label>
                          <select value={row.proveedor} onChange={(e) => updateIngresoProveedor(i, e.target.value)} disabled={!row.descripcion}
                            className="w-full h-10 rounded-xl border border-violet-500/30 text-xs bg-slate-900/80 text-white px-3 focus:outline-none focus:ring-2 focus:ring-violet-500/40 transition-all duration-300">
                            <option value="">Selecciona proveedor</option>
                            {proveedoresDe(row.descripcion).map((p) => (
                              <option key={p} value={p}>{p}</option>
                            ))}
                          </select>
                          <p className="text-[9px] text-slate-500 italic">Queda identificado en la búsqueda de stock</p>
                        </div>
                      )}

                      {ingRows.length > 1 && (
                        <div className="flex justify-end">
                          <button onClick={() => removeIngresoRow(i)} className="p-1.5 rounded-lg hover:bg-red-900/30 text-slate-600 hover:text-red-400 transition-all duration-300"><Trash2 className="h-3.5 w-3.5" /></button>
                        </div>
                      )}
                    </div>
                  ))}
                  <button onClick={addIngresoRow} className="flex items-center gap-1.5 text-xs text-emerald-400 hover:text-emerald-300 font-medium transition-all duration-300 hover:pl-1"><Plus className="h-3.5 w-3.5" /> Agregar otro articulo</button>
                  <div className="flex gap-2 pt-2">
                    <Button onClick={() => setMode('view')} variant="outline" size="sm" className="h-11 text-xs border-slate-700/50 text-slate-400 hover:bg-slate-800/80 rounded-xl bg-slate-800/40 transition-all duration-300">Cancelar</Button>
                    <Button onClick={doIngreso} disabled={busy} size="sm" className="h-11 gap-1.5 bg-emerald-600 hover:bg-emerald-700 text-white text-xs rounded-xl shadow-lg shadow-emerald-500/20 transition-all duration-300 hover:shadow-emerald-500/30 hover:scale-[1.02]">{busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ArrowDownToLine className="h-3.5 w-3.5" />} Registrar ingreso</Button>
                  </div>
                </div>
              )}

              {/* ── SALIDA MODE ── */}
              {mode === 'salida' && (() => {
                // Items para salida: originales (Todos) o derivados por nivel
                const filteredSalItems = salNivelTab === 'all' ? salItems : salItemsByNivel
                const isSalLevelView = salNivelTab !== 'all'
                const selCount = filteredSalItems.filter((r) => r.selected).length
                return (
                <div className="space-y-3 mt-4">
                  {/* Nivel tabs para salida — ocultar si singleNivelMode */}
                  {!singleNivelMode && niveles.length > 1 && (
                    <div className="flex items-center gap-1.5 overflow-x-auto bg-slate-800/60 rounded-xl p-1 border border-slate-700/30 backdrop-blur-sm scrollbar-none">
                      <button
                        onClick={() => { setSalNivelTab('all'); setSalItems((prev) => prev.map((r) => ({ ...r, selected: false }))); setSalItemsByNivel([]) }}
                        className={`relative z-10 shrink-0 px-3 py-1.5 rounded-lg text-[10px] font-bold transition-all duration-300 ${
                          salNivelTab === 'all'
                            ? 'bg-gradient-to-r from-red-400 to-rose-500 text-white shadow-lg shadow-red-500/25'
                            : 'text-slate-400 hover:text-slate-300'
                        }`}
                      >
                        Todos ({salItems.length})
                      </button>
                      {niveles.map((n) => {
                        const nCount = (stockByNivel[n.id] ?? []).length
                        return (
                          <button
                            key={n.id}
                            onClick={() => { setSalNivelTab(n.id); setSalItemsByNivel(buildSalItemsForNivel(n.id)) }}
                            className={`relative z-10 shrink-0 px-3 py-1.5 rounded-lg text-[10px] font-bold transition-all duration-300 ${
                              salNivelTab === n.id
                                ? 'bg-gradient-to-r from-red-400 to-rose-500 text-white shadow-lg shadow-red-500/25'
                                : 'text-slate-400 hover:text-slate-300'
                            }`}
                          >
                            Nivel {n.numero} ({nCount})
                          </button>
                        )
                      })}
                    </div>
                  )}
                  {salNivelTab !== 'all' && (
                    <div className="flex items-center gap-2 px-3 py-2 rounded-xl bg-red-950/30 border border-red-500/20">
                      <Layers className="h-3.5 w-3.5 text-red-400" />
                      <span className="text-[10px] font-bold text-red-300">
                        Salida de Nivel {niveles.find((n) => n.id === salNivelTab)?.numero ?? '?'}
                        {niveles.find((n) => n.id === salNivelTab)?.codigo_ubicacion ? ` — ${niveles.find((n) => n.id === salNivelTab)?.codigo_ubicacion}` : ''}
                      </span>
                    </div>
                  )}
                  <div className="flex items-center justify-between">
                    <p className="text-xs font-bold text-slate-300">Toca los articulos que quieres salir:</p>
                    {filteredSalItems.length > 1 && (
                      <button
                        onClick={() => {
                          const allSel = filteredSalItems.every((r) => r.selected)
                          const updated = filteredSalItems.map((r) => ({ ...r, selected: !allSel, cantidad: !allSel ? String(r.stockActual) : r.cantidad }))
                          if (isSalLevelView) setSalItemsByNivel(updated); else setSalItems(updated)
                        }}
                        className="flex items-center gap-1 text-[10px] font-semibold text-red-400 hover:text-red-300 transition-all duration-300"
                      >
                        {selCount === filteredSalItems.length && filteredSalItems.length > 0 ? (
                          <><X className="h-3 w-3" /> Deseleccionar todos</>
                        ) : (
                          <><Check className="h-3 w-3" /> Seleccionar todos</>
                        )}
                      </button>
                    )}
                  </div>
                  <p className="text-[10px] text-slate-500 -mt-2">{selCount} de {filteredSalItems.length} seleccionados</p>
                  {filteredSalItems.map((row, i) => {
                    return (
                    <div key={`${row.bloque_id}-${row.fecha_vencimiento}-${i}`}
                      onClick={() => {
                        const u = [...filteredSalItems]
                        const newSelected = !u[i].selected
                        u[i] = { ...u[i], selected: newSelected, cantidad: newSelected ? String(u[i].stockActual) : u[i].cantidad }
                        if (isSalLevelView) setSalItemsByNivel(u); else setSalItems(u)
                      }}
                      className={`rounded-xl border backdrop-blur-sm p-3 border-l-[3px] cursor-pointer transition-all duration-300 ${
                        row.selected
                          ? 'border-red-500/25 bg-red-950/30 border-l-red-500 shadow-md shadow-red-500/10 scale-[1.01]'
                          : 'border-slate-700/30 bg-slate-800/20 border-l-slate-600/40 hover:border-slate-600/60 hover:bg-slate-800/40'
                      }`}>
                      <div className="flex items-start gap-3">
                        {/* Selection indicator */}
                        <div className="pt-0.5 flex-shrink-0">
                          <div className={`w-5 h-5 rounded-lg border-2 flex items-center justify-center transition-all duration-300 ${
                            row.selected
                              ? 'bg-red-500 border-red-500 shadow-md shadow-red-500/30'
                              : 'border-slate-600 bg-slate-800/60'
                          }`}>
                            {row.selected && <Check className="h-3 w-3 text-white" />}
                          </div>
                        </div>
                        {/* Article info */}
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <Package className="h-4 w-4 text-red-400/60 flex-shrink-0" />
                            <span className="font-mono text-sky-300 text-xs font-semibold">{row.bloque_codigo}</span>
                            {row.fecha_vencimiento && (
                              <span className="text-[9px] px-1.5 py-0.5 rounded-md bg-amber-500/15 text-amber-300 border border-amber-500/20 flex items-center gap-0.5">
                                <Calendar className="h-2.5 w-2.5" /> {row.fecha_vencimiento}
                              </span>
                            )}
                            {row.lote && (
                              <span className="text-[9px] px-1.5 py-0.5 rounded-md bg-cyan-500/15 text-cyan-300 border border-cyan-500/20" title="Código de lote físico">
                                Lote: {row.lote}
                              </span>
                            )}
                            {row.selected && (
                              <span className="text-[9px] px-1.5 py-0.5 rounded-md bg-red-500/20 text-red-300 border border-red-500/30 font-bold">SELECCIONADO</span>
                            )}
                          </div>
                          <p className="text-slate-400 text-[10px] mt-0.5 truncate">{row.bloque_descripcion || 'Sin descripcion'}</p>
                          <p className="text-[9px] text-slate-500 mt-0.5">Stock: {row.stockActual} {row.bloque_unidad}</p>
                        </div>
                        {/* Quantity */}
                        {row.selected && (
                          <Input type="number" step="any" min="0" max={row.stockActual} value={row.cantidad}
                            onClick={(e) => e.stopPropagation()}
                            onChange={(e) => {
                              const u = [...filteredSalItems]
                              u[i] = { ...u[i], cantidad: e.target.value }
                              if (isSalLevelView) setSalItemsByNivel(u); else setSalItems(u)
                            }}
                            className="w-16 sm:w-20 h-9 text-xs bg-slate-900/80 border-red-500/30 text-white focus:ring-red-500/40 rounded-xl backdrop-blur-sm transition-all duration-300" />
                        )}
                      </div>
                    </div>
                    )
                  })}
                  {filteredSalItems.length === 0 && (
                    <div className="py-6 text-center">
                      <p className="text-slate-500 text-xs">No hay articulos en este nivel</p>
                    </div>
                  )}
                  <div className="flex gap-2 pt-2">
                    <Button onClick={() => setMode('view')} variant="outline" size="sm" className="h-11 text-xs border-slate-700/50 text-slate-400 hover:bg-slate-800/80 rounded-xl bg-slate-800/40 transition-all duration-300">Cancelar</Button>
                    <Button onClick={doSalida} disabled={busy || selCount === 0} size="sm" className="h-11 gap-1.5 bg-red-600 hover:bg-red-700 text-white text-xs rounded-xl shadow-lg shadow-red-500/20 transition-all duration-300 hover:shadow-red-500/30 hover:scale-[1.02] disabled:opacity-40 disabled:hover:scale-100">{busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ArrowUpFromLine className="h-3.5 w-3.5" />} Registrar salida</Button>
                  </div>
                </div>
                )
              })()}

              {/* ── TRASLADO MODE ── */}
              {mode === 'traslado' && (
                <div className="space-y-3 mt-4">
                  <div className="flex gap-2">
                    <div className="flex-1">
                      {singleNivelMode ? (
                        <div className="flex items-center gap-2 rounded-xl border border-sky-500/30 bg-sky-950/20 px-3 py-2.5">
                          <Layers className="h-3.5 w-3.5 text-sky-400 shrink-0" />
                          <span className="text-[10px] font-semibold text-sky-400 uppercase tracking-wider shrink-0">Nivel origen:</span>
                          <span className="text-xs font-bold text-sky-300">Nivel {niveles.find(n => n.id === selectedNivelId)?.numero ?? '?'}{niveles.find(n => n.id === selectedNivelId)?.codigo_ubicacion ? ` (${niveles.find(n => n.id === selectedNivelId)?.codigo_ubicacion})` : ''}</span>
                          <Lock className="h-3 w-3 text-sky-500/60 ml-auto" />
                        </div>
                      ) : (
                        <NivelSelector
                          label="Nivel origen"
                          nivelId={selectedNivelId}
                          onNivelChange={setSelectedNivelId}
                          nivelesList={niveles}
                          accentColor="sky"
                        />
                      )}
                    </div>
                    {trDestPos && (
                      <div className="flex-1">
                        <NivelSelector
                          label="Nivel destino"
                          nivelId={trDestNivelId}
                          onNivelChange={setTrDestNivelId}
                          // FIX auditoría 2026-10-21 (P2): NO caer a los niveles del
                          // ORIGEN si el fetch del destino falla/viene vacío —
                          // permitía "trasladar" a un nivel de la propia posición
                          // de origen.
                          nivelesList={trDestNiveles}
                          accentColor="sky"
                        />
                      </div>
                    )}
                  </div>
                  <div className="flex items-center justify-between">
                    <p className="text-xs font-bold text-slate-300">Toca los articulos que quieres trasladar:</p>
                    {trItems.length > 1 && (
                      <button
                        onClick={() => {
                          const allSelected = trItems.every((r) => r.selected)
                          setTrItems((prev) => prev.map((r) => ({ ...r, selected: !allSelected, cantidad: !allSelected ? String(r.stockActual) : r.cantidad })))
                        }}
                        className="flex items-center gap-1 text-[10px] font-semibold text-sky-400 hover:text-sky-300 transition-all duration-300"
                      >
                        {trItems.every((r) => r.selected) ? (
                          <><X className="h-3 w-3" /> Deseleccionar todos</>
                        ) : (
                          <><Check className="h-3 w-3" /> Seleccionar todos</>
                        )}
                      </button>
                    )}
                  </div>
                  <p className="text-[10px] text-slate-500 -mt-2">{trItems.filter((r) => r.selected).length} de {trItems.length} seleccionados</p>
                  {trItems.map((row, i) => {
                    const qty = parseFloat(row.cantidad) || 0
                    const diffType = qty > row.stockActual ? 'surplus' : qty < row.stockActual ? 'deficit' : 'exact'
                    return (
                      <div key={i} onClick={() => {
                        const u = [...trItems]
                        const newSelected = !u[i].selected
                        u[i] = { ...u[i], selected: newSelected, cantidad: newSelected ? String(u[i].stockActual) : u[i].cantidad }
                        setTrItems(u)
                      }} className={`rounded-xl border backdrop-blur-sm p-3 border-l-[3px] cursor-pointer transition-all duration-300 ${
                        row.selected
                          ? diffType === 'surplus'
                            ? 'border-amber-500/25 bg-amber-950/25 border-l-amber-500 shadow-md shadow-amber-500/10 scale-[1.01]'
                            : diffType === 'deficit'
                              ? 'border-sky-500/20 bg-sky-950/20 border-l-sky-500 shadow-md shadow-sky-500/10 scale-[1.01]'
                              : 'border-emerald-500/20 bg-emerald-950/20 border-l-emerald-500 shadow-md shadow-emerald-500/10 scale-[1.01]'
                          : 'border-slate-700/30 bg-slate-800/20 border-l-slate-600/40 hover:border-slate-600/60 hover:bg-slate-800/40'
                      }`}>
                        <div className="flex items-start gap-3">
                          {/* Selection indicator */}
                          <div className="pt-0.5 flex-shrink-0">
                            <div className={`w-5 h-5 rounded-lg border-2 flex items-center justify-center transition-all duration-300 ${
                              row.selected
                                ? 'bg-sky-500 border-sky-500 shadow-md shadow-sky-500/30'
                                : 'border-slate-600 bg-slate-800/60'
                            }`}>
                              {row.selected && <Check className="h-3 w-3 text-white" />}
                            </div>
                          </div>
                          {/* Article info */}
                          <div className="flex-1 min-w-0">
                            <div className="flex items-center gap-2">
                              <Package className="h-4 w-4 text-sky-400/60 flex-shrink-0" />
                              <span className="font-mono text-sky-400 text-xs font-semibold">{row.bloque_codigo}</span>
                              <span className="text-[10px] text-slate-500 truncate">{row.bloque_descripcion}</span>
                            </div>
                            {/* Stock reference + qty input row */}
                            <div className="flex items-center gap-3 mt-2">
                              <div className="flex items-center gap-1.5 text-[10px] text-slate-500">
                                <span>Stock:</span>
                                <span className="font-mono font-semibold text-slate-300">{row.stockActual}</span>
                                <span>{row.bloque_unidad}</span>
                              </div>
                              {row.selected && (
                                <Input
                                  type="number"
                                  step="any"
                                  min="0"
                                  value={row.cantidad}
                                  onClick={(e) => e.stopPropagation()}
                                  onChange={(e) => {
                                    const u = [...trItems]
                                    u[i] = { ...u[i], cantidad: e.target.value }
                                    setTrItems(u)
                                  }}
                                  className="w-20 sm:w-24 h-8 text-xs bg-slate-900/80 border-sky-500/30 text-white focus:ring-sky-500/40 rounded-lg backdrop-blur-sm transition-all duration-300"
                                />
                              )}
                            </div>
                            {/* Discrepancy indicators */}
                            {row.selected && qty > 0 && diffType === 'surplus' && (
                              <div className="flex items-center gap-1.5 mt-2 text-amber-400 text-[10px]">
                                <AlertTriangle className="h-3 w-3" />
                                <span className="font-semibold">Excedente: se registrara ingreso de <span className="font-mono">{(qty - row.stockActual).toFixed(2)}</span> {row.bloque_unidad}</span>
                              </div>
                            )}
                            {row.selected && qty > 0 && diffType === 'deficit' && (
                              <div className="flex items-center gap-2 mt-2" onClick={(e) => e.stopPropagation()}>
                                <button
                                  onClick={() => {
                                    const u = [...trItems]
                                    u[i] = { ...u[i], saldoMode: 'saldo' }
                                    setTrItems(u)
                                  }}
                                  className={`flex items-center gap-1 px-2 py-1 rounded-lg text-[10px] font-semibold border transition-all duration-300 ${
                                    row.saldoMode === 'saldo'
                                      ? 'bg-sky-500/20 border-sky-500/40 text-sky-300 shadow-inner'
                                      : 'bg-slate-800 border-slate-700 text-slate-500 hover:text-slate-400'
                                  }`}
                                >
                                  <ToggleLeft className="h-3 w-3" />
                                  Dejar saldo
                                </button>
                                <button
                                  onClick={() => {
                                    const u = [...trItems]
                                    u[i] = { ...u[i], saldoMode: 'ajustar' }
                                    setTrItems(u)
                                  }}
                                  className={`flex items-center gap-1 px-2 py-1 rounded-lg text-[10px] font-semibold border transition-all duration-300 ${
                                    row.saldoMode === 'ajustar'
                                      ? 'bg-red-500/20 border-red-500/40 text-red-300 shadow-inner'
                                      : 'bg-slate-800 border-slate-700 text-slate-500 hover:text-slate-400'
                                  }`}
                                >
                                  <ToggleRight className="h-3 w-3" />
                                  Ajustar salida
                                </button>
                                {row.saldoMode === 'ajustar' && (
                                  <span className="text-[10px] text-red-400">
                                    Salida de <span className="font-mono font-semibold">{(row.stockActual - qty).toFixed(2)}</span> {row.bloque_unidad}
                                  </span>
                                )}
                                {row.saldoMode === 'saldo' && (
                                  <span className="text-[10px] text-slate-500">
                                    Queda <span className="font-mono font-semibold">{(row.stockActual - qty).toFixed(2)}</span> {row.bloque_unidad} en origen
                                  </span>
                                )}
                              </div>
                            )}
                            {row.selected && qty > 0 && diffType === 'exact' && (
                              <div className="flex items-center gap-1.5 mt-2 text-emerald-400 text-[10px]">
                                <Check className="h-3 w-3" />
                                <span className="font-semibold">Total</span>
                              </div>
                            )}
                          </div>
                        </div>
                      </div>
                    )
                  })}
                  <div className="space-y-2 pt-3 border-t border-slate-700/40">
                    <p className="text-[10px] font-bold text-slate-500 uppercase tracking-wider">DESTINO:</p>
                    <div className="flex flex-wrap gap-1.5 max-h-32 overflow-y-auto">
                      {posiciones.filter((p) => p.posicionId !== detail.posicionId).map((p) => (
                        <button key={p.posicionId} onClick={async () => {
                          // FIX auditoría 2026-10-21 (P2): guard generacional —
                          // tocar destino A y luego B: si la respuesta de A llegaba
                          // después, quedaba trDestPos=B con los NIVELES de A y el
                          // ingreso aterrizaba en la posición equivocada (corrupción
                          // silenciosa de ubicación).
                          const gen = ++trDestGenRef.current
                          setTrDestPos(p)
                          // Cargar los niveles PROPIOS del destino para el selector
                          try {
                            const destNivs = await obtenerNivelesPosicion(p.posicionId, p.columnaLetra)
                            if (gen !== trDestGenRef.current || !mountedRef.current) return
                            setTrDestNiveles(destNivs)
                            setTrDestNivelId(destNivs.length > 0 ? destNivs[0].id : '')
                          } catch {
                            if (gen !== trDestGenRef.current) return
                            setTrDestNiveles([])
                            setTrDestNivelId('')
                            toast.error('No se pudieron cargar los niveles del destino — inténtalo de nuevo')
                          }
                        }}
                          className={`px-2.5 py-1.5 rounded-lg text-[10px] font-semibold transition-all duration-300 border ${trDestPos?.posicionId === p.posicionId
                            ? 'bg-sky-500 text-white border-sky-500 shadow-lg shadow-sky-500/20 scale-105'
                            : 'bg-slate-800/60 text-slate-400 hover:bg-slate-700/80 hover:text-slate-300 border-slate-700/40 backdrop-blur-sm hover:scale-[1.02]'
                            }`}>
                          {p.columnaLetra}-{p.subcolumnaCodigo}-{p.posicionNumero}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="flex gap-2 pt-2">
                    <Button onClick={() => setMode('view')} variant="outline" size="sm" className="h-11 text-xs border-slate-700/50 text-slate-400 hover:bg-slate-800/80 rounded-xl bg-slate-800/40 transition-all duration-300">Cancelar</Button>
                    <Button onClick={() => setTrConfirmOpen(true)} disabled={busy || !trDestPos || trItems.filter((r) => r.selected && r.cantidad && parseFloat(r.cantidad) > 0).length === 0} size="sm" className="h-11 gap-1.5 bg-sky-600 hover:bg-sky-700 text-white text-xs rounded-xl shadow-lg shadow-sky-500/20 transition-all duration-300 hover:shadow-sky-500/30 hover:scale-[1.02]">
                      <ArrowRightLeft className="h-3.5 w-3.5" /> Confirmar traslado
                    </Button>
                  </div>
                </div>
              )}

              {/* ── DEVOLUCION MODE ── */}
              {mode === 'devolucion' && (
                <div className="space-y-4 mt-4">
                  {singleNivelMode ? (
                    <div className="flex items-center gap-2 rounded-xl border border-amber-500/30 bg-amber-950/20 px-3 py-2.5">
                      <Layers className="h-3.5 w-3.5 text-amber-400 shrink-0" />
                      <span className="text-[10px] font-semibold text-amber-400 uppercase tracking-wider shrink-0">Nivel destino:</span>
                      <span className="text-xs font-bold text-amber-300">Nivel {niveles.find(n => n.id === selectedNivelId)?.numero ?? '?'}{niveles.find(n => n.id === selectedNivelId)?.codigo_ubicacion ? ` (${niveles.find(n => n.id === selectedNivelId)?.codigo_ubicacion})` : ''}</span>
                      <Lock className="h-3 w-3 text-amber-500/60 ml-auto" />
                    </div>
                  ) : (
                    <NivelSelector
                      label="Nivel destino"
                      nivelId={selectedNivelId}
                      onNivelChange={setSelectedNivelId}
                      nivelesList={niveles}
                      accentColor="amber"
                    />
                  )}
                  <div className="rounded-xl border border-amber-500/20 bg-amber-950/30 backdrop-blur-sm p-3">
                    <p className="text-[10px] font-bold text-amber-400">Registra articulos devueltos a esta posicion.</p>
                  </div>
                  <p className="text-xs font-bold text-slate-300">Escribe el codigo y se autocompletara:</p>
                  {/* Devolución por QR (paridad con Racks > Ocupación, 2026-11-26) */}
                  {rotuloPiso.dev ? (
                    <div className={`rounded-lg border p-2.5 space-y-1 border-amber-500/40 bg-amber-500/10`}>
                      <div className="flex items-center gap-2">
                        <ScanLine className="w-4 h-4 flex-shrink-0 text-amber-400" />
                        <span className="text-xs font-bold text-slate-200 flex-1 truncate">
                          {rotuloPiso.dev.codigo}{rotuloPiso.dev.nPaleta != null ? ` · Paleta ${rotuloPiso.dev.nPaleta}` : ''}
                        </span>
                        <button type="button" onClick={() => quitarRotuloPiso('dev')} className="text-[10px] font-semibold text-slate-400 hover:text-rose-400 flex-shrink-0">Quitar</button>
                      </div>
                      <p className="text-[10px] text-slate-400 leading-relaxed">
                        Guía {rotuloPiso.dev.numeroDocumento || 'sin número'} · lote {rotuloPiso.dev.lote || '—'}{rotuloPiso.dev.yaTransferido ? ' · ya transferido: registra la cantidad real' : ` · pendiente ${rotuloPiso.dev.pendiente} ${rotuloPiso.dev.unidadMedida}`}
                      </p>
                    </div>
                  ) : (
                    <Button type="button" variant="outline" onClick={() => { setLectorPisoPara('dev'); setLectorPisoAbierto(true) }} size="sm" className="w-full gap-2 border-fuchsia-500/40 text-fuchsia-300 hover:bg-fuchsia-500/10 hover:text-fuchsia-200 text-xs">
                      <ScanLine className="w-4 h-4" />
                      Escanear rótulo (QR)
                    </Button>
                  )}
                  {devRows.map((row, i) => (
                    <div key={`${devKey}-${i}`} className="rounded-xl border border-amber-500/15 bg-slate-800/40 backdrop-blur-sm p-4 space-y-3 border-l-2 border-l-amber-500/40">
                      <div className="grid grid-cols-12 gap-2 items-end">
                        {/* Card number badge */}
                        <div className="col-span-1 flex items-center justify-center">
                          <div className="w-6 h-6 rounded-full bg-amber-500/15 border border-amber-500/30 flex items-center justify-center text-[9px] font-bold text-amber-400">
                            {i + 1}
                          </div>
                        </div>
                        {/* Codigo */}
                        <div className="col-span-11 sm:col-span-4">
                          <Label className="text-[10px] text-amber-400 font-semibold">Codigo</Label>
                          <div className="relative">
                            <input type="text" value={row.codigo} onChange={(e) => handleCodeInput('dev', i, e.target.value)} onBlur={() => setTimeout(() => handleCodeBlur('dev', i), 150)} placeholder="Buscar codigo o descripcion..."
                              className={`w-full h-10 rounded-xl border text-xs bg-slate-900/80 text-white placeholder-slate-600 px-3 font-mono focus:outline-none focus:ring-2 transition-all duration-300 backdrop-blur-sm ${row.bloque_id ? 'border-amber-500/40 ring-amber-500/20 shadow-sm shadow-amber-500/10' : 'border-slate-700/50 focus:ring-amber-500/40'}`} autoFocus />
                            <AutocompleteDropdown prefix="dev" idx={i} row={row} accentColor="amber" />
                          </div>
                        </div>

                        {/* Descripcion */}
                        <div className="col-span-12 sm:col-span-4">
                          <Label className="text-[10px] text-slate-500">Descripcion</Label>
                          <input type="text" value={row.descripcion} readOnly placeholder="Se autocompleta..."
                            className="w-full h-10 rounded-xl border border-slate-700/40 text-xs bg-slate-800/60 text-slate-400 px-3 cursor-default backdrop-blur-sm transition-all duration-300" />
                        </div>

                        {/* UN */}
                        <div className="col-span-4 sm:col-span-3">
                          <Label className="text-[10px] text-slate-500">UN</Label>
                          <input type="text" value={row.unidad} readOnly placeholder="-"
                            className="w-full h-10 rounded-xl border border-slate-700/40 text-xs bg-slate-800/60 text-slate-400 px-2 text-center cursor-default backdrop-blur-sm transition-all duration-300" />
                        </div>

                        {/* Cantidad */}
                        <div className="col-span-8 sm:col-span-4">
                          <Label className="text-[10px] text-amber-400 font-semibold">Cantidad</Label>
                          <Input type="number" step="any" min="0" value={row.cantidad} onChange={(e) => updateDevCantidad(i, e.target.value)}
                            className="h-10 text-xs bg-slate-900/80 border-amber-500/30 text-white focus:ring-amber-500/40 font-bold rounded-xl backdrop-blur-sm transition-all duration-300" placeholder="0" />
                        </div>
                      </div>

                      {/* Fecha de vencimiento */}
                      <FechaVencimientoField value={row.fecha_vencimiento} disabled={row.sin_vencimiento} variant="dev" onChange={(val) => updateDevFecha(i, val)} onToggleSin={() => toggleDevSinVencimiento(i)} />

                      {/* Lote físico — igual que en Racks: informativo, opcional */}
                      <div className="space-y-1">
                        <Label className="text-[10px] text-cyan-400 font-semibold">Lote</Label>
                        <div className="flex items-center gap-2">
                          <input type="text" value={row.lote} onChange={(e) => updateDevLote(i, e.target.value)} disabled={row.sin_lote}
                            placeholder={row.sin_lote ? 'Sin lote' : 'Ej: AP-304501210021'} autoComplete="off"
                            className={`flex-1 h-10 rounded-xl border text-xs px-3 font-mono bg-slate-900/80 text-white placeholder-slate-600 focus:outline-none focus:ring-2 transition-all duration-300 backdrop-blur-sm ${row.sin_lote ? 'border-slate-700/40 opacity-50' : 'border-cyan-500/30 focus:ring-cyan-500/40'}`} />
                          <label className="flex items-center gap-1.5 cursor-pointer select-none shrink-0">
                            <Checkbox checked={row.sin_lote} onCheckedChange={() => toggleDevSinLote(i)} aria-label="Sin lote" title="Registrar sin lote" />
                            <span className="text-[10px] text-slate-400 font-medium">Sin lote</span>
                          </label>
                        </div>
                        <p className="text-[9px] text-slate-500 italic">{row.sin_lote ? 'Se registrará SIN lote' : 'Vacío o casilla marcada = SIN lote'}</p>
                      </div>

                                            {/* Proveedor (1.1 2026-11-26): obligatorio para ETIQUETA* — Resistplast/Fibraprint/Otros; film conserva su lista. Identifica el stock en búsquedas. */}
                      {requiereProveedor(row.descripcion) && (
                        <div className="space-y-1">
                          <Label className="text-[10px] text-violet-400 font-semibold">Proveedor <span className="text-red-400">*</span></Label>
                          <select value={row.proveedor} onChange={(e) => updateDevProveedor(i, e.target.value)} disabled={!row.descripcion}
                            className="w-full h-10 rounded-xl border border-violet-500/30 text-xs bg-slate-900/80 text-white px-3 focus:outline-none focus:ring-2 focus:ring-violet-500/40 transition-all duration-300">
                            <option value="">Selecciona proveedor</option>
                            {proveedoresDe(row.descripcion).map((p) => (
                              <option key={p} value={p}>{p}</option>
                            ))}
                          </select>
                          <p className="text-[9px] text-slate-500 italic">Queda identificado en la búsqueda de stock</p>
                        </div>
                      )}
{devRows.length > 1 && (
                        <div className="flex justify-end">
                          <button onClick={() => removeDevRow(i)} className="p-1.5 rounded-lg hover:bg-red-900/30 text-slate-600 hover:text-red-400 transition-all duration-300"><Trash2 className="h-3.5 w-3.5" /></button>
                        </div>
                      )}
                    </div>
                  ))}
                  <button onClick={addDevRow} className="flex items-center gap-1.5 text-xs text-amber-400 hover:text-amber-300 font-medium transition-all duration-300 hover:pl-1"><Plus className="h-3.5 w-3.5" /> Agregar otro articulo</button>
                  <div className="flex gap-2 pt-2">
                    <Button onClick={() => setMode('view')} variant="outline" size="sm" className="h-11 text-xs border-slate-700/50 text-slate-400 hover:bg-slate-800/80 rounded-xl bg-slate-800/40 transition-all duration-300">Cancelar</Button>
                    <Button onClick={doDevolucion} disabled={busy} size="sm" className="h-11 gap-1.5 bg-amber-600 hover:bg-amber-700 text-white text-xs rounded-xl shadow-lg shadow-amber-500/20 transition-all duration-300 hover:shadow-amber-500/30 hover:scale-[1.02]">{busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RotateCcw className="h-3.5 w-3.5" />} Registrar devolucion</Button>
                  </div>
                </div>
              )}

              {/* ── INC MODE ── */}
              {mode === 'inc' && (
                <div className="space-y-4 mt-4">
                  <div className="rounded-xl border border-rose-500/25 bg-rose-950/10 p-3 space-y-1.5">
                    <div className="flex items-center gap-2">
                      <AlertTriangle className="w-4 h-4 text-rose-400 flex-shrink-0" />
                      <div>
                        <p className="text-xs font-bold text-rose-400">Registro INC — Insumo No Conforme</p>
                        <p className="text-[10px] text-slate-400">Producto que no cumple con especificaciones de calidad</p>
                      </div>
                    </div>
                  </div>
                  <p className="text-xs text-slate-400">Posicion: <span className="text-sky-300 font-mono">{detail?.columnaLetra} / {detail?.subcolumnaCodigo} / Pos {detail?.posicionNumero}</span></p>

                  {singleNivelMode ? (
                    <div className="flex items-center gap-2 rounded-xl border border-rose-500/30 bg-rose-950/20 px-3 py-2.5">
                      <Layers className="h-3.5 w-3.5 text-rose-400 shrink-0" />
                      <span className="text-[10px] font-semibold text-rose-400 uppercase tracking-wider shrink-0">Nivel destino:</span>
                      <span className="text-xs font-bold text-rose-300">Nivel {niveles.find(n => n.id === selectedNivelId)?.numero ?? '?'}{niveles.find(n => n.id === selectedNivelId)?.codigo_ubicacion ? ` (${niveles.find(n => n.id === selectedNivelId)?.codigo_ubicacion})` : ''}</span>
                      <Lock className="h-3 w-3 text-rose-500/60 ml-auto" />
                    </div>
                  ) : (
                    <NivelSelector
                      label="Nivel destino"
                      nivelId={selectedNivelId}
                      onNivelChange={setSelectedNivelId}
                      nivelesList={niveles}
                      accentColor="red"
                    />
                  )}

                  {/* Codigo */}
                  <div className="rounded-xl border border-rose-500/15 bg-slate-800/40 backdrop-blur-sm p-4 space-y-3 border-l-2 border-l-rose-500/40">
                    <div className="grid grid-cols-12 gap-2 items-end">
                      <div className="col-span-12 sm:col-span-4">
                        <Label className="text-[10px] text-rose-400 font-semibold">Codigo *</Label>
                        <div className="relative">
                          <input
                            type="text"
                            value={incCodigo}
                            onChange={(e) => setIncCodigo(e.target.value)}
                            onBlur={() => setTimeout(async () => {
                              if (justSelectedRef.current) { justSelectedRef.current = false; return }
                              if (!incCodigo.trim() || incDescripcion) return
                              const upper = incCodigo.trim().toUpperCase()
                              const bloque = await buscarBloquePorCodigo(upper)
                              if (bloque) {
                                setIncDescripcion(bloque.descripcion)
                                setIncUn(bloque.unidad)
                              }
                            }, 150)}
                            placeholder="Buscar codigo..."
                            className="w-full h-10 rounded-xl border text-xs bg-slate-900/80 text-white placeholder-slate-600 px-3 font-mono focus:outline-none focus:ring-2 border-slate-700/50 focus:ring-rose-500/40 backdrop-blur-sm transition-all duration-300"
                          />
                          {/* Autocomplete dropdown for INC */}
                          {!incDescripcion && incCodigo.trim().length > 0 && (
                            <div className="absolute top-full left-0 right-0 z-50 mt-1 max-h-48 overflow-y-auto rounded-xl border border-slate-700/80 bg-slate-900/95 backdrop-blur-sm shadow-2xl shadow-black/40">
                              {getFilteredIncCatalogo().slice(0, 10).map((b) => (
                                <button
                                  key={b.id}
                                  onClick={() => handleIncCatalogoPick(b)}
                                  className="w-full text-left px-3 py-2 text-xs hover:bg-slate-700/80 text-slate-300 border-b border-slate-800/50 last:border-0 transition-all duration-200"
                                >
                                  <span className="font-mono text-rose-400">{b.codigo}</span>
                                  <span className="text-slate-500 ml-1.5">— {b.descripcion || b.unidad}</span>
                                </button>
                              ))}
                            </div>
                          )}
                        </div>
                      </div>
                      <div className="col-span-6 sm:col-span-4">
                        <Label className="text-[10px] text-slate-500">Descripcion</Label>
                        {/* FIX auditoría 2026-10-21 (P3): editable — con readOnly, un
                            artículo nuevo se creaba con descripción vacía (bloque
                            basura permanente en Piso). El placeholder decía "Auto o
                            manual" pero el campo no permitía escribir. */}
                        <input type="text" value={incDescripcion} onChange={(e) => setIncDescripcion(e.target.value)} placeholder="Auto o manual"
                          className="w-full h-10 rounded-xl border border-slate-700/40 text-xs bg-slate-800/60 text-slate-200 px-3 backdrop-blur-sm transition-all duration-300 focus:outline-none focus:ring-2 focus:ring-rose-500/40" />
                      </div>
                      <div className="col-span-6 sm:col-span-4">
                        <Label className="text-[10px] text-slate-500">UN</Label>
                        <input type="text" value={incUn} onChange={(e) => setIncUn(e.target.value)} placeholder="Auto o manual"
                          className="w-full h-10 rounded-xl border border-slate-700/40 text-xs bg-slate-800/60 text-slate-200 px-3 backdrop-blur-sm transition-all duration-300 focus:outline-none focus:ring-2 focus:ring-rose-500/40" />
                      </div>
                    </div>

                    <div className="grid grid-cols-12 gap-2 items-end">
                      <div className="col-span-6 sm:col-span-4">
                        <Label className="text-[10px] text-rose-400 font-semibold">Cantidad *</Label>
                        <input type="number" step="any" min="0.001" value={incCantidad} onChange={(e) => setIncCantidad(e.target.value)} placeholder="0"
                          className="w-full h-10 rounded-xl border text-xs bg-slate-900/80 text-white placeholder-slate-600 px-3 font-mono focus:outline-none focus:ring-2 border-rose-500/40 focus:ring-rose-500/40 backdrop-blur-sm transition-all duration-300" />
                      </div>
                      <div className="col-span-6 sm:col-span-4">
                        <Label className="text-[10px] text-rose-400 font-semibold">Codigo INC *</Label>
                        <input type="text" value={incCodigoInc} onChange={(e) => setIncCodigoInc(e.target.value)} placeholder="Ej: INC026-120"
                          className="w-full h-10 rounded-xl border text-xs bg-slate-900/80 text-rose-300 placeholder:text-rose-500/40 px-3 font-mono focus:outline-none focus:ring-2 border-rose-500/40 focus:ring-rose-500/40 backdrop-blur-sm transition-all duration-300" />
                      </div>
                      <div className="col-span-12 sm:col-span-4">
                        <FechaVencimientoField
                          value={incFechaVencimiento}
                          disabled={incSinVencimiento}
                          variant="inc"
                          onChange={(val) => setIncFechaVencimiento(val)}
                          onToggleSin={() => setIncSinVencimiento(!incSinVencimiento)}
                        />
                      </div>
                      {/* Lote físico — igual que en ingreso/devolucion: informativo, opcional */}
                      <div className="col-span-12">
                        <Label className="text-[10px] text-cyan-400 font-semibold">Lote</Label>
                        <div className="flex items-center gap-2">
                          <input type="text" value={incLote} onChange={(e) => setIncLote(e.target.value)} disabled={incSinLote}
                            placeholder={incSinLote ? 'Sin lote' : 'Ej: AP-304501210021'} autoComplete="off"
                            className={`flex-1 h-10 rounded-xl border text-xs px-3 font-mono bg-slate-900/80 text-white placeholder-slate-600 focus:outline-none focus:ring-2 transition-all duration-300 backdrop-blur-sm ${incSinLote ? 'border-slate-700/40 opacity-50' : 'border-cyan-500/30 focus:ring-cyan-500/40'}`} />
                          <label className="flex items-center gap-1.5 shrink-0 cursor-pointer">
                            <Checkbox checked={incSinLote} onCheckedChange={() => setIncSinLote(!incSinLote)} aria-label="Sin lote" title="Registrar sin lote" />
                            <span className="text-[10px] text-slate-400 font-medium">Sin lote</span>
                          </label>
                        </div>
                        <p className="text-[9px] text-slate-500 italic">{incSinLote ? 'Se registrará SIN lote' : 'Vacío o casilla marcada = SIN lote'}</p>
                      </div>
                    </div>
                  </div>

                  <div className="flex gap-2">
                    <button onClick={() => setMode('view')} className="flex-1 flex items-center justify-center gap-1.5 py-3 rounded-xl text-xs font-bold border border-slate-700/50 text-slate-400 hover:bg-slate-700/40 hover:text-slate-200 transition-all duration-300">← Cancelar</button>
                    <Button onClick={() => doIngresoINC()} disabled={busy} className="flex-1 gap-1.5 bg-gradient-to-r from-rose-500 to-rose-600 hover:from-rose-600 hover:to-rose-700 text-white text-xs rounded-xl shadow-lg shadow-rose-500/15 transition-all duration-300">
                      {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <AlertTriangle className="h-3.5 w-3.5" />}
                      Registrar INC
                    </Button>
                  </div>
                </div>
              )}
            </>)}
          </div>
        </DialogContent>
      </Dialog>

      {/* ═══ TRASLADO CONFIRMATION DIALOG ═══ */}
      <Dialog open={trConfirmOpen} onOpenChange={(open) => { if (!open) setTrConfirmOpen(false) }}>
        <DialogContent className="sm:max-w-lg max-w-[calc(100vw-1rem)] max-h-[85vh] flex flex-col overflow-hidden overscroll-contain bg-slate-900 border-slate-700/50 backdrop-blur-xl rounded-2xl p-0 [&>button]:text-slate-400 hover:[&>button]:text-white [&>button]:opacity-70 hover:[&>button]:opacity-100">
          <DialogHeader className="px-4 sm:px-6 pt-5 shrink-0">
            <DialogTitle className="flex items-center gap-2 text-base">
              <ArrowRightLeft className="h-5 w-5 text-sky-400" />
              Confirmar Traslado
            </DialogTitle>
            <DialogDescription className="text-xs text-slate-400">
              Resumen de articulos a trasladar con ajustes.
            </DialogDescription>
          </DialogHeader>

          <div className="px-4 sm:px-6 space-y-2 flex-1 min-h-0 overflow-y-auto pr-1">
            {(() => {
              const selected = trItems.filter((r) => r.selected && r.cantidad && parseFloat(r.cantidad) > 0)
              if (selected.length === 0) return <p className="text-xs text-slate-500">No hay articulos seleccionados.</p>
              return selected.map((r, i) => {
                const qty = parseFloat(r.cantidad)
                const diff = qty - r.stockActual
                let statusColor = 'text-emerald-400'
                let statusBg = 'bg-emerald-500/10 border-emerald-500/20'
                let statusLabel = 'Total'
                let statusIcon = <Check className="h-3 w-3" />
                if (diff > 0) {
                  statusColor = 'text-amber-400'
                  statusBg = 'bg-amber-500/10 border-amber-500/20'
                  statusLabel = `+${diff.toFixed(2)} excedente → ingreso`
                  statusIcon = <AlertTriangle className="h-3 w-3" />
                } else if (diff < 0) {
                  const deficit = Math.abs(diff)
                  if (r.saldoMode === 'ajustar') {
                    statusColor = 'text-red-400'
                    statusBg = 'bg-red-500/10 border-red-500/20'
                    statusLabel = `${deficit.toFixed(2)} queda → salida`
                    statusIcon = <ArrowUpFromLine className="h-3 w-3" />
                  } else {
                    statusColor = 'text-sky-400'
                    statusBg = 'bg-sky-500/10 border-sky-500/20'
                    statusLabel = `${deficit.toFixed(2)} queda en origen`
                    statusIcon = <ToggleLeft className="h-3 w-3" />
                  }
                }
                return (
                  <div key={i} className={`rounded-lg border ${statusBg} p-2.5`}>
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <Package className="h-3.5 w-3.5 text-slate-500 flex-shrink-0" />
                        <span className="font-mono text-xs text-sky-300 font-semibold truncate">{r.bloque_codigo}</span>
                      </div>
                      <div className={`flex items-center gap-1 text-[10px] font-semibold shrink-0 ${statusColor}`}>
                        {statusIcon}
                        <span className="truncate max-w-[140px]">{statusLabel}</span>
                      </div>
                    </div>
                    <div className="flex items-center flex-wrap gap-x-3 gap-y-0 mt-1 text-[10px] text-slate-500 pl-5">
                      <span>Trasladar: <span className="font-mono font-semibold text-white">{qty.toFixed(2)}</span></span>
                      <span>Stock: <span className="font-mono font-semibold text-slate-300">{r.stockActual}</span></span>
                      <span>{r.bloque_unidad}</span>
                    </div>
                  </div>
                )
              })
            })()}
          </div>

          {trDestPos && (
            <div className="px-4 sm:px-6 flex items-center gap-2 text-xs bg-slate-800/60 rounded-lg border border-slate-700/40 px-3 py-2">
              <Warehouse className="h-3.5 w-3.5 text-slate-500" />
              <span className="text-slate-500">Destino:</span>
              <span className="font-mono font-semibold text-sky-300">
                {trDestPos.columnaLetra}-{trDestPos.subcolumnaCodigo}-{trDestPos.posicionNumero}
              </span>
            </div>
          )}

          <DialogFooter className="px-4 sm:px-6 pb-5 gap-2 sm:gap-0 shrink-0">
            <Button variant="outline" onClick={() => setTrConfirmOpen(false)} size="sm" className="h-11 text-xs border-slate-700/50 text-slate-400 hover:bg-slate-800/80 rounded-xl">
              Cancelar
            </Button>
            <Button onClick={doTraslado} disabled={busy} size="sm" className="h-11 gap-1.5 bg-sky-600 hover:bg-sky-700 text-white text-xs rounded-xl shadow-lg shadow-sky-500/20">
              {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ArrowRightLeft className="h-3.5 w-3.5" />}
              Ejecutar traslado
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ═══ DESTINO OCUPADO ALERTA (Traslado Piso) ═══ */}
      <AlertDialog open={trDestAlertOpen} onOpenChange={setTrDestAlertOpen}>
        <AlertDialogContent className="sm:max-w-lg max-w-[calc(100vw-1rem)] max-h-[85vh] flex flex-col overflow-hidden overscroll-contain bg-slate-900 border-slate-700/50 backdrop-blur-xl rounded-2xl p-0 [&>button]:text-slate-400 hover:[&>button]:text-white [&>button]:opacity-70 hover:[&>button]:opacity-100">
          {/* Header */}
          <div className={`px-4 sm:px-6 py-5 text-white shrink-0 rounded-t-2xl ${
            trDestOccupied.length > 0
              ? 'bg-gradient-to-r from-orange-500 via-red-500 to-red-600'
              : 'bg-gradient-to-r from-sky-600 via-indigo-600 to-purple-600'
          }`}>
            <div className="flex items-center gap-3">
              <div className="w-11 h-11 rounded-full bg-white/20 backdrop-blur-sm flex items-center justify-center flex-shrink-0">
                {trDestOccupied.length > 0 ? (
                  <TriangleAlert className="h-6 w-6 text-white" />
                ) : (
                  <ArrowRightLeft className="h-6 w-6 text-white" />
                )}
              </div>
              <div>
                <AlertDialogTitle className="text-lg font-bold text-white m-0">
                  {trDestOccupied.length > 0 ? 'Destino Ocupado' : 'Confirmar Traslado'}
                </AlertDialogTitle>
                <AlertDialogDescription className={`text-sm mt-0.5 ${
                  trDestOccupied.length > 0 ? 'text-orange-100' : 'text-sky-100'
                }`}>
                  {trDestOccupied.length > 0
                    ? 'El destino ya tiene stock. Puedes dar salida a los productos antes de trasladar o confirmar de todas formas.'
                    : 'El destino está vacío. Puedes proceder con el traslado.'}
                </AlertDialogDescription>
              </div>
            </div>
          </div>
          <AlertDialogDescription className="sr-only">
            Alerta de destino ocupado para traslado Piso
          </AlertDialogDescription>

          {/* Contenido */}
          <div className="flex-1 min-h-0 overflow-y-auto px-4 sm:px-6 py-4">
            {/* Ruta */}
            <div className="mb-3">
              <p className="text-[10px] font-bold text-slate-500 uppercase tracking-wider mb-1.5">Ruta del traslado</p>
              <div className="flex items-center gap-2 text-xs bg-slate-800/60 rounded-lg border border-slate-700/40 px-3 py-2">
                <MapPin className="h-4 w-4 text-sky-400 flex-shrink-0" />
                <span className="font-mono text-slate-300">
                  {detail?.posicionId && posiciones.find(p => p.posicionId === detail.posicionId)
                    ? (() => {
                        const orig = posiciones.find(p => p.posicionId === detail.posicionId)!
                        return `${orig.columnaLetra}-${orig.subcolumnaCodigo}-${orig.posicionNumero}`
                      })()
                    : '?'}
                  <span className="mx-2 text-indigo-400 font-bold">→</span>
                  {trDestPos?.columnaLetra}-{trDestPos?.subcolumnaCodigo}-{trDestPos?.posicionNumero}
                </span>
              </div>
            </div>

            {/* Artículos a trasladar */}
            <div className="mb-3">
              <p className="text-[10px] font-bold text-slate-500 uppercase tracking-wider mb-1.5">Artículos a trasladar</p>
              <div className="space-y-1">
                {trItems.filter((r) => r.selected && r.cantidad && parseFloat(r.cantidad) > 0).map((r, i) => (
                  <div key={i} className="rounded-lg border border-sky-500/20 bg-sky-500/5 px-3 py-2 flex items-center justify-between">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="font-mono text-xs font-semibold text-sky-300">{r.bloque_codigo}</span>
                      <span className="text-[10px] text-slate-500">{r.bloque_unidad}</span>
                      {r.lote && <span className="text-[9px] px-1.5 py-0.5 rounded-md bg-cyan-500/15 text-cyan-300 border border-cyan-500/20" title="Código de lote físico">Lote: {r.lote}</span>}
                    </div>
                    <span className="font-bold text-xs text-sky-300">{r.cantidad}</span>
                  </div>
                ))}
              </div>
            </div>

            {/* Stock en destino */}
            {trDestOccupied.length > 0 && (
              <div>
                <div className="flex items-center gap-2 mb-2">
                  <div className="flex-1 h-px bg-gradient-to-r from-transparent via-slate-600 to-transparent" />
                  <span className="text-[10px] font-bold text-amber-400 uppercase tracking-widest">Stock en destino</span>
                  <div className="flex-1 h-px bg-gradient-to-r from-transparent via-slate-600 to-transparent" />
                </div>
                <div className="space-y-2">
                  {trDestOccupied.map((s, i) => {
                    const itemKey = `${s.bloque_id}-${s.fecha_vencimiento || ''}`
                    const isTotal = trSalidaTotalFlags[itemKey] === true
                    return (
                      <div key={`${s.bloque_id}-${i}`} className="rounded-xl border border-slate-700/50 bg-slate-800/40 p-3">
                        <div className="flex items-start gap-3">
                          <div className="w-9 h-9 rounded-lg bg-orange-900/30 flex items-center justify-center flex-shrink-0 mt-0.5">
                            <Package className="h-4 w-4 text-orange-400" />
                          </div>
                          <div className="flex-1 min-w-0">
                            <div className="flex items-center gap-2">
                              <span className="font-mono font-semibold text-sm text-slate-200">{s.bloque_codigo}</span>
                              <span className="text-[10px] text-slate-500 bg-slate-700/50 px-1.5 py-0.5 rounded">{s.bloque_unidad}</span>
                            </div>
                            <p className="text-xs text-slate-400 truncate mt-0.5">{s.bloque_descripcion}</p>
                            <div className="flex items-center gap-3 mt-1 text-[10px] text-slate-500">
                              <span className="font-bold text-slate-300 text-sm">{s.cantidad} {s.bloque_unidad}</span>
                              {s.fecha_vencimiento && <span>Venc: {s.fecha_vencimiento}</span>}
                              {s.lote && <span className="text-cyan-300" title="Código de lote físico">Lote: {s.lote}</span>}
                            </div>
                            {/* Salida parcial/total */}
                            <div className="mt-2 flex items-center gap-2">
                              <button
                                type="button"
                                onClick={() => setTrSalidaTotalFlags(prev => ({ ...prev, [itemKey]: true }))}
                                className={`px-2 py-1 rounded-md text-[10px] font-semibold transition-all border ${
                                  isTotal
                                    ? 'border-red-400 bg-red-950/40 text-red-300'
                                    : 'border-slate-600/40 text-slate-500 hover:bg-slate-700/50'
                                }`}
                              >
                                Total ({s.cantidad})
                              </button>
                              <input
                                type="number"
                                step="any"
                                min="0.001"
                                max={s.cantidad}
                                placeholder="Parcial"
                                value={isTotal ? String(s.cantidad) : (trSalidaCant[itemKey] || '')}
                                onChange={e => {
                                  setTrSalidaCant(prev => ({ ...prev, [itemKey]: e.target.value }))
                                  setTrSalidaTotalFlags(prev => ({ ...prev, [itemKey]: false }))
                                }}
                                disabled={isTotal || trSalidaBusy === itemKey}
                                className="w-20 h-7 text-xs bg-slate-700/50 border border-slate-600/40 rounded-md px-2 text-slate-300 disabled:opacity-50"
                              />
                              <Button
                                size="sm"
                                variant="outline"
                                onClick={() => handleTrSalidaDesdeAlerta(s)}
                                disabled={trSalidaBusy === itemKey}
                                className="h-7 px-2.5 text-[10px] font-semibold border-red-800/40 bg-red-950/30 text-red-400 hover:bg-red-950/50 hover:text-red-300 flex-shrink-0 gap-1"
                              >
                                {trSalidaBusy === itemKey ? (
                                  <><Loader2 className="h-3 w-3 animate-spin" /> ...</>
                                ) : (
                                  <><ArrowUpFromLine className="h-3 w-3" /> Dar Salida</>
                                )}
                              </Button>
                            </div>
                          </div>
                        </div>
                      </div>
                    )
                  })}
                </div>
                <p className="text-[10px] text-slate-500 mt-2 italic">
                  Selecciona "Total" o ingresa cantidad parcial y presiona "Dar Salida" para retirar productos del destino.
                </p>
              </div>
            )}
          </div>

          {/* Botones */}
          <AlertDialogFooter className="px-4 sm:px-6 pb-5 pt-3 border-t border-slate-700/40 gap-2 shrink-0">
            <AlertDialogCancel className="flex-1 h-11 rounded-xl text-xs font-medium border-slate-700/50 text-slate-400 hover:bg-slate-800/80">
              Cancelar
            </AlertDialogCancel>
            <Button
              onClick={(e) => { e.preventDefault(); setTrDestAlertOpen(false); ejecutarTrasladoPiso() }}
              disabled={busy}
              className="flex-1 h-11 gap-1.5 bg-sky-600 hover:bg-sky-700 text-white text-xs rounded-xl shadow-lg shadow-sky-500/20"
            >
              {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ArrowRightLeft className="h-3.5 w-3.5" />}
              {trDestOccupied.length > 0 ? 'Trasladar de todas formas' : 'Confirmar Traslado'}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* ═══ MASS SALIDA DIALOG ═══ */}
      <Dialog open={massDialogOpen} onOpenChange={(open) => { if (!open) setMassDialogOpen(false) }}>
        <DialogContent className="sm:max-w-2xl max-w-[calc(100vw-1rem)] rounded-2xl max-h-[85vh] flex flex-col overflow-hidden overscroll-contain p-0 border-0 shadow-2xl [&>button]:text-slate-400 hover:[&>button]:text-white [&>button]:opacity-70 hover:[&>button]:opacity-100"
          style={{ background: 'linear-gradient(135deg, rgba(15, 23, 42, 0.95), rgba(30, 41, 59, 0.9))', backdropFilter: 'blur(24px)', border: '1px solid rgba(239, 68, 68, 0.2)' }}>
          <div className="absolute top-0 left-0 right-0 h-[2px] bg-gradient-to-r from-transparent via-red-400 to-transparent opacity-60" />
          <div className="p-4 sm:p-6 flex-1 min-h-0 overflow-y-auto overscroll-contain">
            <DialogHeader className="shrink-0">
              <DialogTitle className="flex items-center gap-2 text-base text-white">
                <div className="w-8 h-8 rounded-xl bg-red-600/20 flex items-center justify-center">
                  <ArrowUpFromLine className="h-4 w-4 text-red-400" />
                </div>
                <span className="text-white">Salida en Masa — {massData.size} posicion(es)</span>
              </DialogTitle>
              <DialogDescription className="text-xs text-slate-400">
                Se registrara salida de TODO el stock de cada articulo en el nivel seleccionado. Revisa las posiciones antes de confirmar.
              </DialogDescription>
            </DialogHeader>

            {massBusy && massData.size === 0 ? (
              <div className="flex items-center justify-center py-12">
                <Loader2 className="h-8 w-8 animate-spin text-red-400" />
                <span className="ml-3 text-slate-400 text-sm">Cargando datos de posiciones...</span>
              </div>
            ) : (
              <div className="space-y-3 mt-4">
                {[...massData.entries()].map(([posicionId, pd]) => {
                  const displayItems = getMassDisplayItems(pd)
                  const totalQty = displayItems.reduce((s, it) => s + it.cantidad, 0)
                  const isAll = pd.selectedNivelIds.size === 0
                  return (
                    <div key={posicionId} className="rounded-xl border border-slate-700/40 bg-slate-800/40 backdrop-blur-sm p-3.5">
                      {/* Position header + nivel selector */}
                      <div className="flex items-center gap-2 mb-2">
                        <div className="w-7 h-7 rounded-lg bg-sky-600/20 flex items-center justify-center text-sky-300 font-extrabold text-[10px] border border-sky-500/20">
                          {pd.pos.columnaLetra}
                        </div>
                        <span className="font-mono text-xs font-bold text-slate-200">
                          {pd.pos.columnaLetra}-{pd.pos.subcolumnaCodigo}-{pd.pos.posicionNumero}
                        </span>
                        <span className="text-[10px] text-slate-500 ml-auto">{displayItems.length} art. · {totalQty.toFixed(2)} total</span>
                      </div>
                      {/* Nivel toggle buttons si tiene multiples niveles */}
                      {pd.niveles.length > 1 && (
                        <div className="mb-2">
                          <div className="flex items-center gap-1.5 overflow-x-auto bg-slate-900/60 rounded-lg p-0.5 border border-slate-700/30 scrollbar-none">
                            {pd.niveles.map((n) => {
                              const nItems = (pd.stockByNivel[n.id] ?? []).length
                              const isSelected = pd.selectedNivelIds.has(n.id)
                              return (
                                <button
                                  key={n.id}
                                  onClick={() => toggleMassNivel(posicionId, n.id)}
                                  className={`flex-1 px-2.5 py-1 rounded-md text-[9px] font-bold transition-all duration-200 ${
                                    isSelected
                                      ? 'bg-red-500/30 text-red-300 border border-red-500/30'
                                      : 'text-slate-500 hover:text-slate-300 border border-transparent'
                                  }`}
                                >
                                  Nivel {n.numero} ({nItems})
                                </button>
                              )
                            })}
                          </div>
                          {isAll && (
                            <p className="text-[9px] text-emerald-400/70 text-center mt-1">Salida total de todos los niveles</p>
                          )}
                          {!isAll && (
                            <p className="text-[9px] text-amber-400/70 text-center mt-1">Salida solo de los niveles seleccionados</p>
                          )}
                        </div>
                      )}
                      {/* Items list */}
                      <div className="space-y-1">
                        {displayItems.map((item, idx) => (
                          <div key={idx} className="flex items-center justify-between px-2 py-1.5 rounded-lg bg-slate-900/40 text-[10px]">
                            <div className="flex items-center gap-2 min-w-0">
                              <Package className="h-3 w-3 text-slate-500 shrink-0" />
                              <span className="font-mono text-sky-300 font-semibold">{item.bloque_codigo}</span>
                              <span className="text-slate-500 truncate">{item.bloque_descripcion || ''}</span>
                            </div>
                            <div className="flex items-center gap-2 shrink-0">
                              <span className="font-bold text-red-300">{item.cantidad}</span>
                              <span className="text-slate-500">{item.bloque_unidad}</span>
                            </div>
                          </div>
                        ))}
                        {displayItems.length === 0 && (
                          <p className="text-slate-500 text-[10px] text-center py-2">Sin articulos en este nivel</p>
                        )}
                      </div>
                    </div>
                  )
                })}
              </div>
            )}

            <DialogFooter className="gap-2 sm:gap-0 mt-4 pt-3 border-t border-slate-700/30 shrink-0">
              <Button variant="outline" onClick={() => setMassDialogOpen(false)} size="sm" className="h-11 text-xs border-slate-700/50 text-slate-400 hover:bg-slate-800/80 rounded-xl">
                Cancelar
              </Button>
              <Button onClick={() => setMassConfirmOpen(true)} disabled={massBusy || massData.size === 0} size="sm" className="h-11 gap-1.5 bg-red-600 hover:bg-red-700 text-white text-xs rounded-xl shadow-lg shadow-red-500/20">
                {massBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ArrowUpFromLine className="h-3.5 w-3.5" />}
                Registrar {massData.size} salida(s)
              </Button>
            </DialogFooter>
          </div>
        </DialogContent>
      </Dialog>

      {/* ═══ MASS SALIDA CONFIRMATION DIALOG ═══ */}
      <Dialog open={massConfirmOpen} onOpenChange={(open) => { if (!open) setMassConfirmOpen(false) }}>
        <DialogContent className="sm:max-w-2xl max-w-[calc(100vw-1rem)] rounded-2xl max-h-[85vh] flex flex-col overflow-hidden overscroll-contain p-0 border-0 shadow-2xl [&>button]:text-slate-400 hover:[&>button]:text-white [&>button]:opacity-70 hover:[&>button]:opacity-100"
          style={{ background: 'linear-gradient(135deg, rgba(15, 23, 42, 0.97), rgba(30, 41, 59, 0.95))', backdropFilter: 'blur(24px)', border: '1px solid rgba(239, 68, 68, 0.25)' }}>
          <div className="absolute top-0 left-0 right-0 h-[2px] bg-gradient-to-r from-transparent via-amber-400 to-transparent opacity-60" />
          <div className="p-4 sm:p-6 flex-1 min-h-0 overflow-y-auto overscroll-contain">
            <DialogHeader className="shrink-0">
              <DialogTitle className="flex items-center gap-2 text-base text-white">
                <div className="w-8 h-8 rounded-xl bg-amber-600/20 flex items-center justify-center">
                  <AlertTriangle className="h-4 w-4 text-amber-400" />
                </div>
                <span className="text-white">Confirmar Salida en Masa</span>
              </DialogTitle>
              <DialogDescription className="text-xs text-slate-400">
                Revisa el resumen de articulos y cantidades antes de confirmar la salida.
              </DialogDescription>
            </DialogHeader>

            <div className="space-y-3 mt-4">
              {/* Calcular totales generales */}
              {(() => {
                let totalArticulos = 0
                let totalUnidades = 0
                const entries = [...massData.entries()]
                return entries.map(([posicionId, pd]) => {
                  const displayItems = getMassDisplayItems(pd)
                  const qtySum = displayItems.reduce((s, it) => s + it.cantidad, 0)
                  totalArticulos += displayItems.length
                  totalUnidades += qtySum
                  const isAll = pd.selectedNivelIds.size === 0
                  const nivelNums = pd.niveles
                    .filter((n) => isAll || pd.selectedNivelIds.has(n.id))
                    .map((n) => n.numero)
                  return (
                    <div key={posicionId} className="rounded-xl border border-slate-700/40 bg-slate-800/50 backdrop-blur-sm overflow-hidden">
                      {/* Header de posicion */}
                      <div className="flex items-center gap-2 px-3.5 py-2.5 bg-slate-700/30 border-b border-slate-700/30">
                        <div className="w-6 h-6 rounded-lg bg-sky-600/20 flex items-center justify-center text-sky-300 font-extrabold text-[9px] border border-sky-500/20">
                          {pd.pos.columnaLetra}
                        </div>
                        <span className="font-mono text-xs font-bold text-slate-200">
                          {pd.pos.columnaLetra}-{pd.pos.subcolumnaCodigo}-{pd.pos.posicionNumero}
                        </span>
                        {isAll ? (
                          <span className="text-[9px] px-1.5 py-0.5 rounded-md bg-emerald-500/15 text-emerald-300 border border-emerald-500/20 font-bold">
                            Todos los niveles
                          </span>
                        ) : (
                          <span className="text-[9px] px-1.5 py-0.5 rounded-md bg-purple-500/15 text-purple-300 border border-purple-500/20 font-bold truncate max-w-[100px]">
                            Nivel {nivelNums.join(', ')}
                          </span>
                        )}
                        <span className="ml-auto text-[10px] font-semibold text-slate-400">
                          {displayItems.length} art. · {qtySum.toFixed(2)} {displayItems.length > 0 ? (displayItems[0].bloque_unidad || 'un') : ''}
                        </span>
                      </div>
                      {/* Lista de articulos */}
                      <div className="divide-y divide-slate-700/20">
                        {displayItems.map((item, idx) => (
                          <div key={idx} className="flex items-center justify-between px-3.5 py-2">
                            <div className="flex items-center gap-2 min-w-0">
                              <ArrowUpFromLine className="h-3 w-3 text-red-400/60 shrink-0" />
                              <span className="font-mono text-sky-300 text-[11px] font-semibold">{item.bloque_codigo}</span>
                              <span className="text-slate-500 text-[10px] truncate">{item.bloque_descripcion || ''}</span>
                            </div>
                            <div className="flex items-center gap-1.5 shrink-0">
                              <span className="font-bold text-red-300 text-[11px]">{item.cantidad}</span>
                              <span className="text-slate-500 text-[10px]">{item.bloque_unidad}</span>
                            </div>
                          </div>
                        ))}
                        {displayItems.length === 0 && (
                          <p className="text-slate-500 text-[10px] text-center py-2">Sin articulos</p>
                        )}
                      </div>
                    </div>
                  )
                }).concat([
                  // Resumen total al final
                  <div key="__totals__" className="rounded-xl border border-amber-500/30 bg-amber-950/20 backdrop-blur-sm p-3.5 mt-1">
                    <div className="flex flex-wrap items-center justify-center gap-3 sm:gap-4">
                      <div className="flex items-center gap-2">
                        <Package className="h-4 w-4 text-amber-400" />
                        <span className="text-[10px] text-amber-300 font-medium">Total articulos:</span>
                        <span className="text-sm font-extrabold text-amber-200">{totalArticulos}</span>
                      </div>
                      <div className="w-px h-5 bg-amber-500/30" />
                      <div className="flex items-center gap-2">
                        <Layers className="h-4 w-4 text-amber-400" />
                        <span className="text-[10px] text-amber-300 font-medium">Total unidades:</span>
                        <span className="text-sm font-extrabold text-amber-200">{totalUnidades.toFixed(2)}</span>
                      </div>
                    </div>
                  </div>
                ])
              })()}
            </div>

            <DialogFooter className="gap-2 sm:gap-0 mt-4 pt-3 border-t border-slate-700/30 shrink-0">
              <Button variant="outline" onClick={() => setMassConfirmOpen(false)} size="sm" className="h-11 text-xs border-slate-700/50 text-slate-400 hover:bg-slate-800/80 rounded-xl">
                No, cancelar
              </Button>
              <Button onClick={() => { setMassConfirmOpen(false); doMassSalida() }} disabled={massBusy || massData.size === 0} size="sm" className="h-11 gap-1.5 bg-red-600 hover:bg-red-700 text-white text-xs rounded-xl shadow-lg shadow-red-500/20">
                {massBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
                Si, registrar salida
              </Button>
            </DialogFooter>
          </div>
        </DialogContent>
      </Dialog>

      {/* ═══ HISTORIAL DIALOG ═══ */}
      <Dialog open={historialOpen} onOpenChange={(open) => { if (!open) setHistorialOpen(false) }}>
        <DialogContent
          className="sm:max-w-lg max-w-[calc(100vw-1rem)] rounded-2xl max-h-[80vh] flex flex-col overflow-hidden overscroll-contain p-0 border-0 shadow-2xl [&>button]:text-slate-400 hover:[&>button]:text-white [&>button]:opacity-70 hover:[&>button]:opacity-100"
          style={{
            background: 'linear-gradient(135deg, rgba(15, 23, 42, 0.95), rgba(30, 41, 59, 0.92))',
            backdropFilter: 'blur(24px) saturate(1.2)',
            border: '1px solid rgba(139, 92, 246, 0.2)',
          }}
        >
          <div className="absolute top-0 left-0 right-0 h-[2px] bg-gradient-to-r from-transparent via-violet-400 to-transparent opacity-60" />
          <DialogHeader className="px-5 pt-5 pb-3 shrink-0">
            <DialogTitle className="flex items-center gap-2.5 text-sm text-white">
              <div className="w-7 h-7 rounded-lg bg-violet-500/15 flex items-center justify-center border border-violet-500/20">
                <Clock className="h-3.5 w-3.5 text-violet-400" />
              </div>
              <div>
                <span className="font-bold">Historial</span>
                {detail && (
                  <span className="text-slate-400 font-normal text-xs ml-2">
                    — {detail.columnaLetra}{detail.subcolumnaCodigo} · Pos {detail.posicionNumero}
                  </span>
                )}
              </div>
            </DialogTitle>
            <DialogDescription className="text-[10px] text-slate-500">
              Ultimos movimientos de esta posicion
            </DialogDescription>
          </DialogHeader>

          <div className="flex-1 min-h-0 overflow-y-auto px-5 pb-5">
            {historialLoading && historialData.length === 0 ? (
              <div className="flex items-center justify-center py-12">
                <Loader2 className="h-5 w-5 animate-spin text-violet-400" />
              </div>
            ) : historialData.length === 0 ? (
              <div className="text-center py-10">
                <Clock className="h-8 w-8 text-slate-700 mx-auto mb-2" />
                <p className="text-slate-500 text-xs">Sin movimientos registrados</p>
              </div>
            ) : (
              <div className="relative pl-5">
                {/* Timeline line */}
                <div className="absolute left-[7px] top-2 bottom-2 w-[2px] bg-gradient-to-b from-violet-500/30 to-slate-700/20 rounded-full" />
                {historialData.map((item) => {
                  const esInc = !!item.codigo_inc
                  const esIngreso = !esInc && (item.tipo === 'ingreso' || item.tipo === 'stock_inicial')
                  const esSalida = item.tipo === 'salida'
                  const esTraslado = item.tipo === 'traslado'
                  const esDevolucion = item.tipo === 'devolucion'
                  const dotColor = esIngreso ? 'border-emerald-500 bg-emerald-500/20' : esSalida ? 'border-red-500 bg-red-500/20' : esTraslado ? 'border-blue-500 bg-blue-500/20' : esDevolucion ? 'border-amber-500 bg-amber-500/20' : esInc ? 'border-rose-500 bg-rose-500/20' : 'border-slate-500 bg-slate-500/20'
                  const badgeClass = esIngreso ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20' : esSalida ? 'bg-red-500/10 text-red-400 border-red-500/20' : esTraslado ? 'bg-blue-500/10 text-blue-400 border-blue-500/20' : esDevolucion ? 'bg-amber-500/10 text-amber-400 border-amber-500/20' : esInc ? 'bg-rose-500/10 text-rose-400 border-rose-500/20' : 'bg-slate-500/10 text-slate-400 border-slate-500/20'
                  const tipoLabel = esIngreso ? (item.tipo === 'stock_inicial' ? 'Stock Inicial' : 'Ingreso') : esSalida ? 'Salida' : esTraslado ? 'Traslado' : esDevolucion ? 'Devolucion' : esInc ? 'INC' : item.tipo
                  const fechaStr = item.fecha ? new Date(item.fecha).toLocaleString('es-PE', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : ''
                  const iniciales = item.usuario_nombre ? item.usuario_nombre.split(' ').map(n => n[0]).join('').toUpperCase().slice(0, 2) : '??'
                  const esPositivo = esIngreso || esDevolucion || esInc
                  const esRotacion = !historialCurrentCodigos.has(item.bloque_codigo)

                  return (
                    <div key={item.id} className="relative pb-4 last:pb-0">
                      <div className={`absolute left-[-17px] top-1.5 w-3 h-3 rounded-full border-2 ${dotColor} flex items-center justify-center`} />
                      <div className="rounded-xl border border-slate-700/30 bg-slate-800/40 backdrop-blur-sm p-3 hover:border-slate-600/40 transition-all duration-300">
                        <div className="flex items-center justify-between mb-1.5">
                          <span className={`text-[9px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded-md border ${badgeClass}`}>{tipoLabel}</span>
                          <span className="text-[9px] text-slate-500">{fechaStr}</span>
                        </div>
                        <div className="flex items-center gap-1.5 mb-1">
                          <div className="w-5 h-5 rounded-full bg-violet-500/20 flex items-center justify-center text-[7px] font-bold text-violet-300 border border-violet-500/20 flex-shrink-0">
                            {iniciales}
                          </div>
                          <span className="text-[10px] font-semibold text-slate-200">{item.usuario_nombre || 'Usuario desconocido'}</span>
                        </div>
                        <div className="text-[10px] text-slate-400 leading-relaxed">
                          <span className="font-mono text-sky-300 font-semibold">{item.bloque_codigo}</span>
                          {item.bloque_descripcion && <span className="ml-1.5 text-slate-300">{item.bloque_descripcion}</span>}
                          <div className="mt-0.5">
                            Cantidad: <span className={`font-bold font-mono ${esPositivo ? 'text-emerald-400' : 'text-red-400'}`}>{esPositivo ? '+' : '-'}{Math.abs(item.cantidad).toFixed(2)} {item.bloque_unidad}</span>
                            {item.fecha_vencimiento && <span className="text-slate-500 ml-1.5">· Venc: {item.fecha_vencimiento}</span>}
                            {item.lote && <span className="text-cyan-400 ml-1.5" title="Código de lote físico">· Lote: {item.lote}</span>}
                          </div>
                          {esRotacion && (
                            <span className="inline-flex items-center gap-1 mt-1 text-[8px] font-semibold text-violet-400 bg-violet-500/8 border border-violet-500/15 px-1.5 py-0.5 rounded-md">
                              <RotateCwIcon className="w-2.5 h-2.5" /> Rotacion de producto
                            </span>
                          )}
                        </div>
                      </div>
                    </div>
                  )
                })}

                {/* Load More */}
                {historialHasMore && (
                  <button
                    onClick={loadMoreHistorial}
                    disabled={historialLoading}
                    className="w-full flex items-center justify-center gap-1.5 mt-3 py-2 rounded-xl border border-dashed border-violet-500/25 bg-violet-500/[0.03] text-violet-400 text-[10px] font-semibold hover:bg-violet-500/[0.07] hover:border-violet-500/40 transition-all duration-300 disabled:opacity-50"
                  >
                    {historialLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />}
                    Cargar mas movimientos
                  </button>
                )}
              </div>
            )}
          </div>
        </DialogContent>
      </Dialog>

      {/* ── Atención a Línea (RQ): ¿registrar esta salida en la RQ? (compartido) ── */}
      <RqSalidaConfirmador
        conf={rqConfirmer}
        hintVolver
        onTerminar={() => setRqConfirmer(null)}
        onCerrar={() => setRqConfirmer(null)}
      />

      {/* ── Editar lote / fecha de vencimiento / cantidad (almacenero/admin) ── */}
      <EditarLoteVencimientoDialog
        open={!!editLoteTarget}
        articulo={editLoteTarget}
        busy={editLoteBusy}
        permitirCantidad={!!editLoteNivelId}
        onOpenChange={(o) => { if (!o) { setEditLoteTarget(null); setEditLoteBloqueId(''); setEditLoteNivelId('') } }}
        onGuardar={doEditarLotePiso}
      />

      {/* ── Escáner de rótulos para ingreso/devolución por QR (Pisos) ──
          Componente compartido de Tránsito (mismo de Racks > Ocupación):
          cámara (BarcodeDetector/jsQR) + pistola USB. `escaneandoRotuloPiso`
          congela el decode mientras la fila se resuelve contra la BD. ── */}
      <LectorQR
        open={lectorPisoAbierto}
        pausado={escaneandoRotuloPiso}
        onOpenChange={setLectorPisoAbierto}
        onDetectar={(texto) => void resolverRotuloPiso(texto)}
        titulo="Escanear rótulo para piso"
        descripcion="Apunta al QR del rótulo — la fila del formulario se llena con los datos de la paleta y solo eliges la posición."
        ocupado={escaneandoRotuloPiso ? 'Leyendo rótulo…' : undefined}
      />
    </div>
  )
}
