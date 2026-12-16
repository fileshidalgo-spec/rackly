'use client'

/**
 * RACKLY — Atención a Línea · Panel principal del módulo Atención.
 *
 * Vistas:
 *   · lista        → resumen + búsqueda + LISTA UNIFICADA RQ+RAL (tiempo real).
 *   · nueva        → registro con foto/OCR (RqFotoForm) con confirmación.
 *   · nueva-ral    → registro del formato RAL (RalFotoForm, Task 36).
 *   · detalle      → atender materiales de una RQ (RqDetalle) + ubicaciones.
 *   · detalle-ral  → atender materiales de un RAL (RalDetalle, 2026-10-30).
 *   · dashboard    → reporte de atención a líneas (RqDashboard + Excel).
 *
 * LISTA UNIFICADA (pedido del usuario 2026-10-30): «la atención de RAL debe
 * ser el mismo modelo que la de RQ y todo debe aparecer en UNA sola lista,
 * quizás con una distinción que diga RAL». Las tablas siguen separadas
 * (rals/rq_atenciones — el usuario lo acepta) y cada capa de datos mantiene
 * su aislamiento; la unión vive en src/lib/rackly/atencion-unificada.ts:
 *   · RQ: buscadas/paginadas en el servidor (listarRqs).
 *   · RAL: cargadas completas y filtradas en cliente con los MISMOS filtros
 *     (búsqueda/estado/fecha; el RAL no tiene turno) — fila con badge violeta.
 *   · El RAL ya es ATENDIBLE con el mismo modelo (estado + cantidad atendida
 *     por material vía RPC ral_atender_item/ral_revertir_item).
 *
 * La RQ/RAL ABIERTA se recuerda en sessionStorage: al saltar a Racks/Piso y
 * volver con «Retornar a Atención», el detalle queda abierto donde estaba.
 *
 * Aislamiento: usa las capas rq-atencion.ts (tablas rq_*) y ral.ts (rals_*).
 * No toca tickets (atencion_registros) ni otros módulos.
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import { useAuth } from '@/hooks/useAuth'
import { useRegistrosRealtime, type MotivoRealtime } from '@/hooks/useRegistrosRealtime'
import { puede, puedeEditarSolicitudes, puedeMarcarBigMagic } from '@/lib/rackly/permisos'
import { loadTabState, saveTabState } from '@/lib/rackly/tab-state'
import {
  listarRqs,
  listarValoresLineaRq,
  marcarRqBigMagic,
  estadoBigMagicRq,
  contarRevisionTurnoPorRqs,
  eliminarRq,
  obtenerRqCompleta,
  type RqAtencion,
  type RqItem,
} from '@/lib/rackly/rq-atencion'
import {
  construirOpcionesLinea,
  LINEA_SIN_VALOR,
  type OpcionLineaFiltro,
} from '@/lib/rackly/lineas'
import {
  listarRals,
  marcarRalBigMagic,
  contarRevisionTurnoPorRals,
  eliminarRal,
  obtenerRalCompleta,
  type RalRegistro,
  type RalItem,
} from '@/lib/rackly/ral'
import {
  conteosEstado,
  unirFilasAtencion,
  type FilaUnificada,
} from '@/lib/rackly/atencion-unificada'
import type { PisoTargetPosicion } from '@/lib/piso/navegacion'
import { RqFotoForm, type RqRegistradaInfo } from '@/components/rackly/atencion/RqFotoForm'
import { RalFotoForm } from '@/components/rackly/atencion/RalFotoForm'
import { RalDetalle } from '@/components/rackly/atencion/RalDetalle'
import { RalEditarDialog } from '@/components/rackly/atencion/RalEditarDialog'
import { RqDashboard } from '@/components/rackly/atencion/RqDashboard'
import { RqDetalle } from '@/components/rackly/atencion/RqDetalle'
import { ChipRevisionTurno, type ResumenRevision } from '@/components/rackly/atencion/ChipRevisionTurno'
import { RqEditarDialog } from '@/components/rackly/atencion/RqEditarDialog'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { toast } from 'sonner'
import {
  Plus,
  Search,
  RefreshCw,
  Loader2,
  Inbox,
  Trash2,
  PackageOpen,
  CheckCircle2,
  Eye,
  Pencil,
  X,
  FilePlus2,
  BarChart3,
  CalendarClock,
  CalendarCheck2,
} from 'lucide-react'
import { obtenerFechaOperativa, obtenerTurnoOperativa, cerrarAlmacen, type TurnoCurso } from '@/lib/rackly/cierre-almacen'
import { mensajeError } from '@/lib/rackly/errores'
import { hoyLimaISO } from '@/lib/rackly/formato'
import { puedeCerrarAlmacen } from '@/lib/rackly/permisos'

const PAGE_SIZE = 50

/** sessionStorage: la RQ/RAL abierta sobrevive al salto Racks/Piso → retorno. */
const KEY_RQ_ABIERTA = 'atencion.rqAbierta'
const KEY_RAL_ABIERTA = 'atencion.ralAbierta'

const ESTADO_CLASE: Record<string, string> = {
  Pendiente: 'bg-amber-50 text-amber-700 border-amber-200',
  'En proceso': 'bg-sky-50 text-sky-700 border-sky-200',
  Atendido: 'bg-emerald-50 text-emerald-700 border-emerald-200',
}

type Vista = 'lista' | 'nueva' | 'nueva-ral' | 'detalle' | 'detalle-ral' | 'dashboard'

export function RqAtencionPanel({
  onIrARacks,
  onIrAPiso,
}: {
  onIrARacks: (bloque: string, torre: string, piso: string, posicion: string) => void
  onIrAPiso: (target: PisoTargetPosicion) => void
}) {
  const { perfil } = useAuth()
  // Permiso granular (rol + overrides por usuario, espejo de la política BD)
  const puedeEliminar = puede(perfil, 'atencion.eliminar')
  // Edición RQ/RAL: espejo EXACTO del guard de las RPCs rq_editar_rq / ral_editar
  // (admin + supervisión) — antes «atencion.editar» mostraba el botón a roles
  // que la BD rechazaría con NO_AUTORIZADO (revisión 2026-11-12).
  const puedeEditar = puedeEditarSolicitudes(perfil)
  // Big Magic (2026-12-01): marcar RQ ya atendida en el sistema externo.
  const puedeBigMagic = puedeMarcarBigMagic(perfil)
  const [bigMagicIdCargando, setBigMagicIdCargando] = useState('')

  const [vista, setVista] = useState<Vista>('lista')
  const [rqAbiertaId, setRqAbiertaId] = useState<string>(() =>
    loadTabState<string>(KEY_RQ_ABIERTA, '')
  )
  const [ralAbiertaId, setRalAbiertaId] = useState<string>(() =>
    loadTabState<string>(KEY_RAL_ABIERTA, '')
  )
  const [filas, setFilas] = useState<RqAtencion[]>([])
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(false)
  /** Lista unificada: RALs cargadas completas (se filtran/ordenan en cliente). */
  const [rals, setRals] = useState<RalRegistro[]>([])
  const [cargandoRals, setCargandoRals] = useState(false)
  const [busqueda, setBusqueda] = useState('')
  const [estadoFiltro, setEstadoFiltro] = useState('todos')
  /** Task 35: filtro por fecha exacta (YYYY-MM-DD) y turno del RQ (hoja). */
  const [fechaFiltro, setFechaFiltro] = useState('')
  const [turnoFiltro, setTurnoFiltro] = useState('todos')
  /** 2026-12-05: filtro por LÍNEA — CLAVE agrupada ('todos' = sin filtro).
   *  «Línea 13» agrupa 'LINEA 13'/'LINEL 13'/…; las opciones salen de la BD. */
  const [lineaFiltro, setLineaFiltro] = useState('todos')
  const [opcionesLinea, setOpcionesLinea] = useState<OpcionLineaFiltro[]>([])
  const [offset, setOffset] = useState(0)
  const [deleteTarget, setDeleteTarget] = useState<RqAtencion | null>(null)
  const [deleteRalTarget, setDeleteRalTarget] = useState<RalRegistro | null>(null)
  /** Edición supervisada (Task 26): RQ + materiales cargados al abrir. */
  const [editarTarget, setEditarTarget] = useState<RqAtencion | null>(null)
  const [editarItems, setEditarItems] = useState<RqItem[]>([])
  const [cargandoEdicion, setCargandoEdicion] = useState<string | null>(null)
  /** Edición supervisada del RAL (2026-11-12, paridad con la RQ). */
  const [editarRalTarget, setEditarRalTarget] = useState<RalRegistro | null>(null)
  const [editarRalItems, setEditarRalItems] = useState<RalItem[]>([])

  const cargaGenRef = useRef(0)
  const offsetRef = useRef(0)
  const filtrosActivosRef = useRef({ busqueda: '', estado: '', fecha: '', turno: '', linea: '' })

  const [enVivoHora, setEnVivoHora] = useState('')
  const [nuevosPendientes, setNuevosPendientes] = useState(false)

  // Montaje: si había una RQ/RAL abierta (retorno de Racks/Piso), reabrir detalle
  useEffect(() => {
    if (rqAbiertaId) setVista('detalle')
    else if (ralAbiertaId) setVista('detalle-ral')
     
  }, [])

  useEffect(() => {
    saveTabState(KEY_RQ_ABIERTA, rqAbiertaId)
  }, [rqAbiertaId])

  useEffect(() => {
    saveTabState(KEY_RAL_ABIERTA, ralAbiertaId)
  }, [ralAbiertaId])

  const cargar = useCallback(
    async (
      nuevoOffset: number,
      reemplazar: boolean,
      filtros?: { busqueda: string; estado: string; fecha: string; turno: string; linea: string }
    ) => {
      const gen = ++cargaGenRef.current
      setLoading(true)
      try {
        const fBusqueda = filtros?.busqueda ?? busqueda
        const fEstado = filtros ? filtros.estado : estadoFiltro === 'todos' ? '' : estadoFiltro
        // Task 35: fecha exacta + turno del RQ (hoja 004/005).
        const fFecha = filtros?.fecha ?? fechaFiltro
        const fTurno = filtros ? filtros.turno : turnoFiltro === 'todos' ? '' : turnoFiltro
        // 2026-12-05: línea (CLAVE agrupada; '' = sin filtro).
        const fLinea = filtros ? filtros.linea : lineaFiltro === 'todos' ? '' : lineaFiltro
        // FIX 2026-12-01: el ref de filtros ACTIVOS se actualiza SIEMPRE con
        // los filtros de ESTA carga (antes solo cuando no venían explícitos).
        // El efecto de filtros llama con filtros explícitos → el ref quedaba
        // viejo ('todos') y CUALQUIER evento realtime recargaba la lista SIN
        // el filtro: el usuario veía «Pendiente» borrarse al instante.
        filtrosActivosRef.current = { busqueda: fBusqueda, estado: fEstado, fecha: fFecha, turno: fTurno, linea: fLinea }
        // Línea: los valores CRUDOS del grupo elegido van al server (.in) —
        // paginación y conteos exactos. «(sin línea)» filtra NULL/vacío.
        const optLinea = fLinea ? opcionesLinea.find((o) => o.clave === fLinea) : undefined
        const esSinLinea = fLinea === LINEA_SIN_VALOR
        const { filas: filasNuevas, total: totalNuevo } = await listarRqs({
          busqueda: fBusqueda,
          estado: fEstado,
          fecha: fFecha,
          turno: fTurno,
          lineaRaw: !esSinLinea ? optLinea?.raws : undefined,
          lineaVacia: esSinLinea,
          limit: PAGE_SIZE,
          offset: nuevoOffset,
        })
        if (gen !== cargaGenRef.current) return
        setFilas((prev) => (reemplazar ? filasNuevas : [...prev, ...filasNuevas]))
        setTotal(totalNuevo)
        offsetRef.current = nuevoOffset
        setOffset(nuevoOffset)
        if (reemplazar) {
          setEnVivoHora(
            new Date().toLocaleTimeString('es-PE', {
              hour: '2-digit',
              minute: '2-digit',
              second: '2-digit',
            })
          )
          if (nuevoOffset === 0) setNuevosPendientes(false)
        }
      } catch (err: unknown) {
        if (gen !== cargaGenRef.current) return
        const message = mensajeError(err)
        toast.error('Error al cargar las RQ', { description: message })
      } finally {
        if (gen === cargaGenRef.current) setLoading(false)
      }
    },
    [busqueda, estadoFiltro, fechaFiltro, turnoFiltro, lineaFiltro, opcionesLinea]
  )

  /** Opciones del desplegable de líneas: UNA consulta de la columna sola al
   *  montar; el agrupado (variantes OCR → etiqueta canónica) es puro en
   *  lineas.ts. Si falla el desplegable queda vacío — nunca bloquea la lista. */
  const cargarOpcionesLinea = useCallback(async () => {
    try {
      setOpcionesLinea(construirOpcionesLinea(await listarValoresLineaRq()))
    } catch {
      setOpcionesLinea([])
    }
  }, [])

  useEffect(() => {
    void cargarOpcionesLinea()
  }, [cargarOpcionesLinea])

  const recargarLista = useCallback(
    (motivo: MotivoRealtime = 'evento') => {
      if (offsetRef.current !== 0) {
        if (motivo !== 'poll') setNuevosPendientes(true)
        return
      }
      void cargar(0, true, filtrosActivosRef.current)
    },
    [cargar]
  )

  useRegistrosRealtime('rq_atenciones', recargarLista)
  // Turno 4: las marcas Big Magic POR ARTÍCULO solo tocan rq_atencion_items
  // → canal propio para que el indicador amarillo/verde sea en vivo.
  useRegistrosRealtime('rq_atencion_items', recargarLista)

  // 2026-12-16: REVISIÓN DE TURNO — conteos por RQ de las tomas visibles
  // (chip verde/amarillo al costado de Big Magic en la lista). UNA consulta
  // para toda la página; el realtime del ledger la refresca en vivo.
  const [revisiones, setRevisiones] = useState<Record<string, { total: number; rev: number }>>({})
  const [revTick, setRevTick] = useState(0)
  useEffect(() => {
    const ids = filas.map((f) => f.id).filter(Boolean)
    if (ids.length === 0) return
    let vivo = true
    void contarRevisionTurnoPorRqs(ids)
      .then((mapa) => {
        if (vivo) setRevisiones(mapa)
      })
      .catch(() => {
        /* informativo: los chips se quedan como estaban */
      })
    return () => {
      vivo = false
    }
  }, [filas, revTick])
  // 2026-12-16 (2): ídem para los RALs — el chip de revisión de turno en la
  // fila RAL al costado de Big Magic (mismo componente, otra tabla).
  const [ralRevisiones, setRalRevisiones] = useState<Record<string, { total: number; rev: number }>>({})
  useEffect(() => {
    const ids = rals.map((r) => r.id).filter(Boolean)
    if (ids.length === 0) return
    let vivo = true
    void contarRevisionTurnoPorRals(ids)
      .then((mapa) => {
        if (vivo) setRalRevisiones(mapa)
      })
      .catch(() => {
        /* informativo: los chips se quedan como estaban */
      })
    return () => {
      vivo = false
    }
  }, [rals, revTick])
  useRegistrosRealtime('rq_atencion_tomas', () => setRevTick((t) => t + 1))
  useRegistrosRealtime('ral_items', () => setRevTick((t) => t + 1))

  // ═══ CIERRE DE ALMACÉN (2026-12-16, flujo Big Magic) ═══
  // La FECHA OPERATIVA vigente (la que cierra el almacenero) rige TODO
  // movimiento nuevo; el turno en curso lo elige el operador. El reloj
  // real corre en paralelo solo como auditoría («hora real»).
  const [fechaOperativa, setFechaOperativa] = useState('')
  const [turnoOperativa, setTurnoOperativa] = useState<TurnoCurso | ''>('')
  const [cierreAbierto, setCierreAbierto] = useState(false)
  const [cierreFecha, setCierreFecha] = useState('')
  const [cierreTurno, setCierreTurno] = useState<TurnoCurso>('T1')
  const [cerrando, setCerrando] = useState(false)
  // FECHA + TURNO operativos: los fija el CIERRE del almacenero al iniciar
  // su jornada (una sola fuente de verdad). El operador ya no escoge nada:
  // el realtime refresca la barra de todos al instante.
  const cargarOperativos = useCallback(async () => {
    try {
      const [f, t] = await Promise.all([obtenerFechaOperativa(), obtenerTurnoOperativa()])
      setFechaOperativa(f)
      setTurnoOperativa(t)
    } catch {
      /* informativo: la barra queda con «…» y se reintenta al próximo evento */
    }
  }, [])
  useEffect(() => {
    void cargarOperativos()
  }, [cargarOperativos])
  useRegistrosRealtime('almacen_cierres', () => void cargarOperativos())

  async function ejecutarCerrarAlmacen() {
    if (cerrando) return
    setCerrando(true)
    try {
      const fecha = await cerrarAlmacen(cierreFecha, perfil?.nombre || perfil?.correo || '', cierreTurno)
      setFechaOperativa(fecha)
      setTurnoOperativa(cierreTurno)
      toast.success(`Almacén cerrado: fecha ${fecha} · turno ${cierreTurno}`, {
        description: 'Todo movimiento nuevo (RQ y RAL) se registrará con esta fecha de almacén y este turno de la jornada — aunque el RQ sea de otro día.',
      })
      setCierreAbierto(false)
    } catch (err: unknown) {
      toast.error('No se pudo cerrar el almacén', { description: mensajeError(err) })
    } finally {
      setCerrando(false)
    }
  }

  /** Carga los RAL (lista unificada): se cargan completos, filtro/orden en
   *  cliente (atencion-unificada.ts). Volumen pequeño por jornada. */
  const cargarRals = useCallback(async (silencioso = false) => {
    if (!silencioso) setCargandoRals(true)
    try {
      const filasR = await listarRals()
      setRals(filasR)
      setEnVivoHora(
        new Date().toLocaleTimeString('es-PE', {
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
        })
      )
    } catch (err: unknown) {
      const message = mensajeError(err)
      toast.error('Error al cargar los RAL', { description: message })
    } finally {
      if (!silencioso) setCargandoRals(false)
    }
  }, [])

  const recargarRals = useCallback(
    (motivo: MotivoRealtime) => {
      // El polling no avisa (evita falsas alarmas) — igual que el panel RQ.
      if (motivo === 'poll') return
      void cargarRals(true)
    },
    [cargarRals]
  )
  useRegistrosRealtime('rals', recargarRals)

  useEffect(() => {
    if (vista === 'lista') {
      void cargar(0, true)
      void cargarRals()
    }

  }, [vista])

  // ── Búsqueda EN VIVO unificada (auditoría 2026-10-30) ──
  // Los RAL se filtran en vivo en cliente mientras se escribe; las RQ solo
  // respondían al pulsar «Buscar» → la lista unificada era INCOHERENTE
  // durante la digitación (RAL del término nuevo + RQ de la búsqueda
  // anterior, y los conteos del resumen saltaban). Con este debounce de
  // 350 ms ambas capas siguen la MISMA tecla: buscar/filtrar más rápido era
  // el objetivo de la lista unificada. La firma evita recargas duplicadas
  // al montar (el efecto de vista ya carga al entrar a la lista).
  const firmaFiltrosRef = useRef('')
  useEffect(() => {
    if (vista !== 'lista') {
      firmaFiltrosRef.current = ''
      return
    }
    const fBusqueda = busqueda.trim()
    const fEstado = estadoFiltro === 'todos' ? '' : estadoFiltro
    const fFecha = fechaFiltro
    const fTurno = turnoFiltro === 'todos' ? '' : turnoFiltro
    const fLinea = lineaFiltro === 'todos' ? '' : lineaFiltro
    const firma = JSON.stringify([fBusqueda, fEstado, fFecha, fTurno, fLinea])
    const t = setTimeout(() => {
      if (firma === firmaFiltrosRef.current) return
      firmaFiltrosRef.current = firma
      void cargar(0, true, { busqueda: fBusqueda, estado: fEstado, fecha: fFecha, turno: fTurno, linea: fLinea })
    }, 350)
    return () => clearTimeout(t)
  }, [busqueda, estadoFiltro, fechaFiltro, turnoFiltro, lineaFiltro, vista, cargar])

  function buscar() {
    cargar(0, true)
  }

  /** Big Magic: alterna la marca «ya atendida en sistema Big Magic» de una
   *  RQ (supervisores/almacenero/admin). La BD revalida el rol en la RPC;
   *  el realtime repinta la lista (y con el FIX del ref conserva filtros). */
  async function toggleBigMagic(rq: RqAtencion) {
    const nuevo = !rq.bigMagicAtendido
    setBigMagicIdCargando(rq.id)
    try {
      await marcarRqBigMagic(rq.id, nuevo, perfil?.nombre ?? perfil?.correo ?? '')
      // Optimista: el realtime reconcilia con lo persistido.
      setFilas((prev) =>
        prev.map((f) =>
          f.id === rq.id
            ? {
                ...f,
                bigMagicAtendido: nuevo,
                bigMagicAt: nuevo ? new Date().toISOString() : '',
                bigMagicPor: nuevo ? perfil?.nombre ?? perfil?.correo ?? '' : '',
                // Optimista: el realtime de rq_atencion_items reconcilia con
                // el agregado real de cobertura (ok/total) al recargar.
                bigMagicOk: nuevo ? Math.max(f.bigMagicTotal, f.bigMagicOk) : 0,
              }
            : f,
        ),
      )
      toast.success(
        nuevo
          ? `${rq.numeroRq || 'RQ'} marcada como ATENDIDA en Big Magic`
          : `${rq.numeroRq || 'RQ'} desmarcada de Big Magic`,
        { description: nuevo ? 'No hace falta volver a abrirla: ya fue procesada en el sistema Big Magic.' : undefined },
      )
    } catch (err: unknown) {
      toast.error('No se pudo marcar Big Magic', { description: mensajeError(err) })
    } finally {
      setBigMagicIdCargando('')
    }
  }

  /** Big Magic para RAL (2026-12-01, paridad con la RQ): la transacción ya
   *  se hizo en Big Magic. Optimista sobre `rals`; el realtime de la tabla
   *  `rals` reconcilia con lo persistido. */
  async function toggleBigMagicRal(ral: RalRegistro) {
    const nuevo = !ral.bigMagicAtendido
    setBigMagicIdCargando(ral.id)
    try {
      await marcarRalBigMagic(ral.id, nuevo, perfil?.nombre ?? perfil?.correo ?? '')
      setRals((prev) =>
        prev.map((f) =>
          f.id === ral.id
            ? {
                ...f,
                bigMagicAtendido: nuevo,
                bigMagicAt: nuevo ? new Date().toISOString() : '',
                bigMagicPor: nuevo ? perfil?.nombre ?? perfil?.correo ?? '' : '',
              }
            : f,
        ),
      )
      toast.success(
        nuevo
          ? `${ral.documento ? `RAL ${ral.documento}` : 'RAL'} marcada como ATENDIDA en Big Magic`
          : `${ral.documento ? `RAL ${ral.documento}` : 'RAL'} desmarcada de Big Magic`,
        { description: nuevo ? 'No hace falta volver a abrirla: la transacción ya se hizo en el sistema Big Magic.' : undefined },
      )
    } catch (err: unknown) {
      toast.error('No se pudo marcar Big Magic', { description: mensajeError(err) })
    } finally {
      setBigMagicIdCargando('')
    }
  }

  function abrirDetalle(id: string) {
    setRqAbiertaId(id)
    setVista('detalle')
  }

  function abrirDetalleRal(id: string) {
    setRalAbiertaId(id)
    setVista('detalle-ral')
  }

  function volverALista() {
    setRqAbiertaId('')
    setRalAbiertaId('')
    setVista('lista')
  }

  function alRegistrada(info: RqRegistradaInfo) {
    cargar(0, true)
    abrirDetalle(info.rq.id)
  }

  /** Task 36: tras registrar un RAL se recarga la lista unificada — el
   *  realtime 'rals' también lo habría visto, pero el refresco explícito
   *  garantiza que el nuevo documento aparezca ya en la vista. */
  function alRegistradoRal() {
    volverALista()
    void cargarRals()
  }

  async function handleDelete() {
    if (!deleteTarget) return
    const target = deleteTarget
    setDeleteTarget(null)
    try {
      await eliminarRq(target.id)
      toast.success('RQ eliminada')
      if (rqAbiertaId === target.id) volverALista()
      else cargar(0, true)
    } catch (err: unknown) {
      const message = mensajeError(err)
      toast.error('No se pudo eliminar', { description: message })
    }
  }

  /** Elimina un RAL desde la lista unificada (solo supervisores). */
  async function handleDeleteRal() {
    if (!deleteRalTarget) return
    const target = deleteRalTarget
    setDeleteRalTarget(null)
    try {
      await eliminarRal(target.id)
      toast.success('RAL eliminado')
      if (ralAbiertaId === target.id) volverALista()
      else void cargarRals()
    } catch (err: unknown) {
      const message = mensajeError(err)
      toast.error('No se pudo eliminar el RAL', { description: message })
    }
  }

  /** Abre el editor con los materiales vigentes (una lectura al abrir). */
  async function abrirEdicion(r: RqAtencion) {
    setCargandoEdicion(r.id)
    try {
      const { items } = await obtenerRqCompleta(r.id)
      setEditarItems(items)
      setEditarTarget(r)
    } catch (err: unknown) {
      const message = mensajeError(err)
      toast.error('No se pudo abrir la edición', { description: message })
    } finally {
      setCargandoEdicion(null)
    }
  }

  /** Abre el editor del RAL con sus materiales vigentes (paridad RQ). */
  async function abrirEdicionRal(r: RalRegistro) {
    setCargandoEdicion(r.id)
    try {
      const { ral, items } = await obtenerRalCompleta(r.id)
      setEditarRalItems(items)
      setEditarRalTarget(ral)
    } catch (err: unknown) {
      const message = mensajeError(err)
      toast.error('No se pudo abrir la edición', { description: message })
    } finally {
      setCargandoEdicion(null)
    }
  }

  // ── DASHBOARD (reporte de atención a líneas) ──
  if (vista === 'dashboard') {
    return <RqDashboard />
  }

  // ── DETALLE RAL (modelo de atención unificado con la RQ) ──
  if (vista === 'detalle-ral' && ralAbiertaId) {
    return <RalDetalle ralId={ralAbiertaId} onVolver={volverALista} />
  }

  // ── DETALLE ──
  if (vista === 'detalle' && rqAbiertaId) {
    return (
      <RqDetalle
        rqId={rqAbiertaId}
        onVolver={volverALista}
        onIrARacks={onIrARacks}
        onIrAPiso={onIrAPiso}
      />
    )
  }

  // ── NUEVA ──
  if (vista === 'nueva') {
    return <RqFotoForm onRegistrado={alRegistrada} onCancelar={volverALista} />
  }

  // ── NUEVA RAL (Task 36) ──
  if (vista === 'nueva-ral') {
    return <RalFotoForm onRegistrado={alRegistradoRal} onCancelar={volverALista} />
  }

  // ── LISTA UNIFICADA (RQ + RAL) ──
  // RQ ya filtradas del server; RAL filtradas/ordenadas aquí (puro, testeable).
  // Cómputo directo (no useMemo: está tras los early-returns de vista — Rules
  // of Hooks) — barato: ≤ 50 RQ por página + ≤ 300 RAL.
  const filasUnificadas = unirFilasAtencion(filas, rals, {
    busqueda,
    estado: estadoFiltro,
    fecha: fechaFiltro,
    turno: turnoFiltro,
    linea: lineaFiltro === 'todos' ? '' : lineaFiltro,
  })
  const { pendientes, enProceso, atendidas } = conteosEstado(filasUnificadas)
  const hayMas = filas.length < total

  return (
    <div className="space-y-4">
      {/* ── Acción principal ── */}
      <div className="flex flex-col sm:flex-row sm:items-center gap-2">
        <div className="flex flex-col sm:flex-row gap-2 w-full sm:w-auto">
          {/* Cuadro de permisos: crear RQ/RAL es la acción «Crear» de Atención */}
          {puede(perfil, 'atencion.crear') && (
            <Button
              onClick={() => setVista('nueva')}
              className="w-full sm:w-auto gap-2 h-10 bg-gradient-to-r from-teal-500 to-cyan-600 text-white hover:from-teal-600 hover:to-cyan-700"
            >
              <Plus className="h-4 w-4" /> Nueva RQ (con foto)
            </Button>
          )}
          {/* Task 36: formato RAL (Requerimiento al Almacén) — distinto al RQ. */}
          {puede(perfil, 'atencion.crear') && (
            <Button
              onClick={() => setVista('nueva-ral')}
              className="w-full sm:w-auto gap-2 h-10 bg-gradient-to-r from-violet-500 to-purple-600 text-white hover:from-violet-600 hover:to-purple-700"
            >
              <FilePlus2 className="h-4 w-4" /> Nuevo RAL
            </Button>
          )}
        </div>
        {/* Reporte de atención a líneas: dashboard + Excel descargable. */}
        <div className="flex gap-2">
          <Button
            variant="outline"
            onClick={() => setVista('dashboard')}
            className="w-full sm:w-auto gap-2 h-10"
          >
            <BarChart3 className="h-4 w-4" /> Dashboard
          </Button>
        </div>
        <p className="text-xs text-slate-500 sm:ml-1">
          Registra la Requisición de Despacho y atiende sus materiales desde aquí.
        </p>
      </div>

      {/* ── CIERRE DE ALMACÉN: fecha operativa vigente + turno en curso ── */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-teal-100 bg-teal-50/50 px-3 py-2">
        <CalendarClock className="h-4 w-4 text-teal-600 shrink-0" />
        <span className="text-xs text-slate-600">
          Fecha de almacén: <b className="text-slate-900">{fechaOperativa || '…'}</b>
          <span className="text-slate-400"> · los movimientos nuevos se registran con esta fecha y este turno</span>
        </span>
        <div className="flex items-center gap-1.5 sm:ml-auto">
          <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">Turno de la jornada</span>
          {(['T1', 'T2'] as TurnoCurso[]).map((t) => (
            <span
              key={t}
              title={t === 'T1' ? 'Turno 1 (07:45–19:45)' : 'Turno 2 (19:45–07:44)'}
              className={`inline-flex h-7 w-11 items-center justify-center rounded-md border text-xs font-bold ${
                turnoOperativa === t
                  ? 'border-teal-500 bg-teal-500 text-white shadow-sm'
                  : 'border-slate-200 bg-white text-slate-300'
              }`}
            >
              {t}
            </span>
          ))}
          {puedeCerrarAlmacen(perfil) && (
            <Button
              size="sm"
              variant="outline"
              className="h-8 gap-1.5 border-teal-300 text-teal-700 hover:bg-teal-50"
              onClick={() => {
                setCierreFecha(hoyLimaISO())
                setCierreTurno(turnoOperativa || 'T1')
                setCierreAbierto(true)
              }}
              title="Cierra la jornada: escoge la FECHA y el TURNO con los que se registrarán todos los movimientos (flujo Big Magic)"
            >
              <CalendarCheck2 className="h-3.5 w-3.5" /> Cerrar almacén
            </Button>
          )}
        </div>
      </div>

      {/* ── Resumen rápido ── */}
      <div className="grid grid-cols-3 gap-2 sm:gap-3">
        <div className="rounded-xl border border-amber-100 bg-amber-50/60 p-3">
          <p className="text-[11px] font-semibold text-amber-700 uppercase tracking-wide">Pendientes</p>
          <p className="text-xl font-extrabold text-amber-900">{pendientes}</p>
        </div>
        <div className="rounded-xl border border-sky-100 bg-sky-50/60 p-3">
          <p className="text-[11px] font-semibold text-sky-700 uppercase tracking-wide">En proceso</p>
          <p className="text-xl font-extrabold text-sky-900">{enProceso}</p>
        </div>
        <div className="rounded-xl border border-emerald-100 bg-emerald-50/60 p-3">
          <p className="text-[11px] font-semibold text-emerald-700 uppercase tracking-wide">Atendidas</p>
          <p className="text-xl font-extrabold text-emerald-900">{atendidas}</p>
        </div>
      </div>

      {/* ── Dialog CERRAR ALMACÉN (solo almacenero/admin — la BD revalida) ── */}
      <Dialog open={cierreAbierto} onOpenChange={(o) => !cerrando && setCierreAbierto(o)}>
        <DialogContent className="max-w-[calc(100vw-1rem)] sm:max-w-sm">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <CalendarCheck2 className="h-4 w-4 text-teal-600" /> Cerrar almacén
            </DialogTitle>
            <DialogDescription>
              Escoge la FECHA y el TURNO con los que inicia tu jornada: TODO
              movimiento nuevo (RQ y RAL) se registrará con ambos, aunque el RQ sea
              de otro día. El reloj real sigue en paralelo como auditoría (hora real).
            </DialogDescription>
          </DialogHeader>
          <label className="block space-y-1">
            <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">Nueva fecha de almacén</span>
            <Input
              type="date"
              className="h-9"
              value={cierreFecha}
              onChange={(e) => setCierreFecha(e.target.value)}
            />
          </label>
          <div className="block space-y-1">
            <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">Turno de la jornada</span>
            <div className="flex gap-2">
              {(['T1', 'T2'] as TurnoCurso[]).map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => setCierreTurno(t)}
                  className={`flex-1 rounded-md border px-3 py-2 text-xs font-bold transition ${
                    cierreTurno === t
                      ? 'border-teal-500 bg-teal-500 text-white shadow-sm'
                      : 'border-slate-300 bg-white text-slate-600 hover:border-teal-300 hover:text-teal-600'
                  }`}
                >
                  {t} <span className="font-medium opacity-80">· {t === 'T1' ? '07:45–19:45' : '19:45–07:44'}</span>
                </button>
              ))}
            </div>
          </div>
          <DialogFooter className="gap-2 sm:gap-0">
            <Button variant="outline" onClick={() => setCierreAbierto(false)} disabled={cerrando}>
              Cancelar
            </Button>
            <Button
              className="gap-1.5 bg-gradient-to-r from-teal-500 to-cyan-600 text-white hover:from-teal-600 hover:to-cyan-700"
              disabled={cerrando || !cierreFecha}
              onClick={() => void ejecutarCerrarAlmacen()}
            >
              {cerrando ? <Loader2 className="h-4 w-4 animate-spin" /> : <CalendarCheck2 className="h-4 w-4" />}
              Cerrar: {cierreFecha || '…'} · {cierreTurno}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── Filtros ── */}
      <div className="flex flex-col sm:flex-row sm:flex-wrap gap-2">
        <div className="relative flex-1 sm:min-w-[220px]">
          <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
          <Input
            className="pl-9"
            placeholder="Buscar por Nº RQ/RAL, OP, producto, material o solicitante…"
            value={busqueda}
            onChange={(e) => setBusqueda(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && buscar()}
          />
        </div>
        <Select value={estadoFiltro} onValueChange={setEstadoFiltro}>
          <SelectTrigger className="w-full sm:w-40">
            <SelectValue placeholder="Estado" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="todos">Todos los estados</SelectItem>
            <SelectItem value="Pendiente">Pendiente</SelectItem>
            <SelectItem value="En proceso">En proceso</SelectItem>
            <SelectItem value="Atendido">Atendido</SelectItem>
          </SelectContent>
        </Select>
        {/* Task 35: filtro por FECHA (columna Fecha de la lista). */}
        <div className="relative w-full sm:w-[150px]">
          <Input
            type="date"
            className="pr-8"
            title="Filtrar por fecha de la RQ"
            value={fechaFiltro}
            onChange={(e) => setFechaFiltro(e.target.value)}
          />
          {fechaFiltro && (
            <button
              type="button"
              aria-label="Quitar filtro de fecha"
              className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-slate-400 hover:text-slate-700 hover:bg-slate-100"
              onClick={() => setFechaFiltro('')}
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
        {/* Task 35: filtro por TURNO del RQ (hoja 004=T1 · 005=T2).
            Históricos sin turno de hoja se filtran por su turno del sistema. */}
        <Select value={turnoFiltro} onValueChange={setTurnoFiltro}>
          <SelectTrigger className="w-full sm:w-[150px]">
            <SelectValue placeholder="Turno" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="todos">Todos los turnos</SelectItem>
            <SelectItem value="T1">Turno 1 (T1 · 004)</SelectItem>
            <SelectItem value="T2">Turno 2 (T2 · 005)</SelectItem>
          </SelectContent>
        </Select>
        {/* 2026-12-05: filtro por LÍNEA — el desplegable muestra la etiqueta
            canónica y agrupa TODAS las variantes OCR de la BD («Línea 13» =
            LINEA 13/LINEL 13/L1 3…). Filtra en el server (.in de valores
            crudos): paginación y conteos siguen exactos. */}
        <Select value={lineaFiltro} onValueChange={setLineaFiltro}>
          <SelectTrigger className="w-full sm:w-[170px]">
            <SelectValue placeholder="Línea" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="todos">Todas las líneas</SelectItem>
            {opcionesLinea.map((o) => (
              <SelectItem key={o.clave} value={o.clave}>
                {o.etiqueta}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Button variant="outline" onClick={buscar} disabled={loading} className="gap-2">
          {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" />}
          Buscar
        </Button>
      </div>

      {/* ── EN VIVO ── */}
      <div className="flex items-center gap-2 flex-wrap -mt-1">
        <span className="inline-flex items-center gap-1.5 text-[10px] font-semibold text-emerald-700">
          <span className="relative flex h-2 w-2 shrink-0">
            <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75" />
            <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-500" />
          </span>
          En vivo{enVivoHora ? ` · actualizado ${enVivoHora}` : ''}
          <span className="hidden min-[430px]:inline font-normal text-slate-500">
            — lo que registre otro usuario aparece solo
          </span>
        </span>
        {nuevosPendientes && (
          <Button
            size="sm"
            variant="outline"
            className="h-6 gap-1 px-2 text-[10px] border-amber-300 text-amber-800 hover:bg-amber-50"
            onClick={() => {
              setNuevosPendientes(false)
              cargar(0, true, filtrosActivosRef.current)
            }}
          >
            <RefreshCw className="h-2.5 w-2.5" /> Hay RQ nuevas — Ver actualizado
          </Button>
        )}
      </div>

      {/* ── Listado desktop (UNIFICADO: RQ + RAL con badge violeta) ── */}
      <div className="hidden md:block rounded-lg border bg-white overflow-x-auto">
        <table className="w-full text-sm min-w-[960px]">
          <thead className="bg-slate-50 text-left text-[11px] uppercase tracking-wide text-slate-500">
            <tr>
              <th className="px-3 py-2 w-[150px]">Nº Documento</th>
              <th className="px-3 py-2">Detalle</th>
              <th className="px-3 py-2 w-[120px]">Fecha</th>
              <th className="px-3 py-2 w-[70px]">Turno</th>
              <th className="px-3 py-2 w-[150px]">Línea</th>
              <th className="px-3 py-2 w-[120px]">Solicitante</th>
              <th className="px-3 py-2 w-[110px]">Estado</th>
              <th className="px-3 py-2 w-[190px]">Acciones</th>
            </tr>
          </thead>
          <tbody>
            {filasUnificadas.length === 0 && !loading && !cargandoRals && (
              <tr>
                <td colSpan={8} className="text-center text-sm text-slate-400 py-10">
                  <Inbox className="h-8 w-8 mx-auto mb-2 text-slate-300" />
                  No hay RQ ni RAL registradas con los filtros actuales.
                </td>
              </tr>
            )}
            {filasUnificadas.map((f) =>
              f.tipo === 'RQ' ? (
                <FilaRqTabla
                  key={f.key}
                  r={f.rq}
                  puedeEliminar={puedeEliminar}
                  puedeEditar={puedeEditar}
                  cargandoEdicion={cargandoEdicion === f.rq.id}
                  onAtender={() => abrirDetalle(f.rq.id)}
                  onEditar={() => void abrirEdicion(f.rq)}
                  onEliminar={() => setDeleteTarget(f.rq)}
                  puedeBigMagic={puedeBigMagic}
                  bigMagicCargando={bigMagicIdCargando === f.rq.id}
                  onMarcarBigMagic={() => void toggleBigMagic(f.rq)}
                  revision={revisiones[f.rq.id]}
                />
              ) : (
                <FilaRalTabla
                  key={f.key}
                  r={f.ral}
                  puedeEliminar={puedeEliminar}
                  puedeEditar={puedeEditar}
                  cargandoEdicion={cargandoEdicion === f.ral.id}
                  onAtender={() => abrirDetalleRal(f.ral.id)}
                  onEditar={() => void abrirEdicionRal(f.ral)}
                  onEliminar={() => setDeleteRalTarget(f.ral)}
                  puedeBigMagic={puedeBigMagic}
                  bigMagicCargando={bigMagicIdCargando === f.ral.id}
                  onMarcarBigMagic={() => void toggleBigMagicRal(f.ral)}
                  revision={ralRevisiones[f.ral.id]}
                />
              )
            )}
          </tbody>
        </table>
      </div>

      {/* ── Listado móvil (UNIFICADO: RQ + RAL con badge violeta) ── */}
      <div className="md:hidden space-y-3">
        {filasUnificadas.length === 0 && !loading && !cargandoRals && (
          <p className="text-sm text-slate-400 text-center py-8">
            <Inbox className="h-8 w-8 mx-auto mb-2 text-slate-300" />
            No hay RQ ni RAL registradas con los filtros actuales.
          </p>
        )}
        {filasUnificadas.map((f) =>
          f.tipo === 'RQ' ? (
            <div key={f.key} className="rounded-xl border bg-white p-3.5 space-y-2">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-sm font-extrabold text-slate-900">RQ {f.rq.numeroRq || 'sin número'}</p>
                  <p className="text-xs text-slate-500 truncate">
                    {f.rq.productoCodigo ? `${f.rq.productoCodigo} · ` : ''}
                    {f.rq.productoDescripcion || 'sin producto'}
                  </p>
                </div>
                <Badge variant="outline" className={`${ESTADO_CLASE[f.rq.estado] ?? ''} text-[10px] shrink-0`}>
                  {f.rq.estado}
                </Badge>
              </div>
              <div className="grid grid-cols-2 gap-1 text-xs text-slate-500">
                <span>Fecha: {f.rq.fecha}</span>
                <span>
                  Turno: {f.rq.turnoRq || f.rq.turno}
                  {f.rq.turnoRq && f.rq.turnoRq !== f.rq.turno ? ` (sist. ${f.rq.turno})` : ''}
                </span>
                {f.rq.linea && (
                  <span className="min-w-0 truncate col-span-2" title={f.rq.linea}>
                    Línea: {f.rq.linea}
                  </span>
                )}
                {f.rq.ordenProduccion && <span>OP: {f.rq.ordenProduccion}</span>}
                {f.rq.solicitante && <span className="min-w-0 truncate" title={f.rq.solicitante}>Pide: {f.rq.solicitante}</span>}
              </div>
              <div className="flex items-center gap-2">
                <Button
                  size="sm"
                  className="flex-1 h-9 gap-1.5 bg-gradient-to-r from-teal-500 to-cyan-600 text-white hover:from-teal-600 hover:to-cyan-700"
                  onClick={() => abrirDetalle(f.rq.id)}
                >
                  {f.rq.estado === 'Pendiente' ? (
                    <>
                      <PackageOpen className="h-4 w-4" /> Atender
                    </>
                  ) : (
                    <>
                      <Eye className="h-4 w-4" /> Ver / seguir atendiendo
                    </>
                  )}
                </Button>
                {puedeEditar && (
                  <>
                    <Button
                      variant="outline"
                      size="icon"
                      className="h-9 w-9 shrink-0 text-slate-500 hover:text-teal-700"
                      onClick={() => void abrirEdicion(f.rq)}
                      disabled={cargandoEdicion === f.rq.id}
                      title="Editar RQ (corregir líneas erradas)"
                    >
                      {cargandoEdicion === f.rq.id ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : (
                        <Pencil className="h-4 w-4" />
                      )}
                    </Button>
                    <Button
                      variant="outline"
                      size="icon"
                      className="h-9 w-9 shrink-0 text-rose-500 hover:bg-rose-50"
                      onClick={() => setDeleteTarget(f.rq)}
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </>
                )}
              </div>
            </div>
          ) : (
            <div key={f.key} className="rounded-xl border border-violet-100 bg-white p-3.5 space-y-2">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-sm font-extrabold text-slate-900 flex items-center gap-1.5">
                    <Badge variant="outline" className="border-violet-300 bg-violet-100 text-violet-800 text-[10px]">RAL</Badge>
                    {f.ral.documento || 'sin documento'}
                  </p>
                  <p className="text-xs text-slate-500 truncate">
                    {f.ral.areaSolicitante || '—'}
                    {f.ral.solicitante ? ` · ${f.ral.solicitante}` : ''}
                  </p>
                </div>
                <Badge variant="outline" className={`${ESTADO_CLASE[f.ral.estado] ?? ''} text-[10px] shrink-0`}>
                  {f.ral.estado}
                </Badge>
              </div>
              <div className="grid grid-cols-2 gap-1 text-xs text-slate-500">
                <span>Fecha: {f.ral.fecha}</span>
                <span>{f.ral.articulos} artículo(s)</span>
                {f.ral.linea && <span className="min-w-0 truncate col-span-2" title={f.ral.linea}>Línea: {f.ral.linea}</span>}
                {f.ral.almacen && <span>Almacén: {f.ral.almacen}</span>}
              </div>
              <div className="flex items-center gap-2">
                <Button
                  size="sm"
                  className="flex-1 h-9 gap-1.5 bg-gradient-to-r from-violet-500 to-purple-600 text-white hover:from-violet-600 hover:to-purple-700"
                  onClick={() => abrirDetalleRal(f.ral.id)}
                >
                  {f.ral.estado === 'Pendiente' ? (
                    <>
                      <PackageOpen className="h-4 w-4" /> Atender
                    </>
                  ) : (
                    <>
                      <Eye className="h-4 w-4" /> Ver / seguir atendiendo
                    </>
                  )}
                </Button>
                {puedeEditar && (
                  <Button
                    variant="outline"
                    size="icon"
                    className="h-9 w-9 shrink-0 text-slate-500 hover:text-violet-700"
                    onClick={() => void abrirEdicionRal(f.ral)}
                    disabled={cargandoEdicion === f.ral.id}
                    title="Editar RAL (corregir datos y materiales)"
                  >
                    {cargandoEdicion === f.ral.id ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <Pencil className="h-4 w-4" />
                    )}
                  </Button>
                )}
                {puedeEliminar && (
                  <Button
                    variant="outline"
                    size="icon"
                    className="h-9 w-9 shrink-0 text-rose-500 hover:bg-rose-50"
                    onClick={() => setDeleteRalTarget(f.ral)}
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                )}
              </div>
            </div>
          )
        )}
      </div>

      {/* ── Paginación ── */}
      {hayMas && (
        <div className="flex justify-center">
          <Button
            variant="outline"
            onClick={() =>
              cargar(offset + PAGE_SIZE, false, filtrosActivosRef.current)
            }
            disabled={loading}
            className="gap-2"
          >
            {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
            Cargar más ({filas.length} de {total})
          </Button>
        </div>
      )}

      {/* ── Edición supervisada del RAL (2026-11-12, paridad RQ) ── */}
      {editarRalTarget && (
        <RalEditarDialog
          open={!!editarRalTarget}
          onOpenChange={(o) => !o && setEditarRalTarget(null)}
          ral={editarRalTarget}
          items={editarRalItems}
          onGuardada={() => {
            void cargarRals()
          }}
          onSincronizada={(ralNuevo) => {
            // Reversa dentro del editor: el encabezado puede cambiar de estado.
            setEditarRalTarget(ralNuevo)
            void cargarRals()
          }}
        />
      )}

      {/* ── Confirmar eliminación RQ ── */}
      <AlertDialog open={!!deleteTarget} onOpenChange={(open) => !open && setDeleteTarget(null)}>
        <AlertDialogContent className="max-w-[calc(100vw-1rem)] sm:max-w-md max-h-[85vh] overflow-y-auto overscroll-contain">
          <AlertDialogHeader>
            <AlertDialogTitle>Eliminar RQ</AlertDialogTitle>
            <AlertDialogDescription>
              ¿Eliminar la RQ <b>{deleteTarget?.numeroRq || 'sin número'}</b>
              {deleteTarget?.ordenProduccion ? ` (OP ${deleteTarget.ordenProduccion})` : ''} con todos
              sus materiales y su atención? Esta acción no se puede deshacer.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancelar</AlertDialogCancel>
            <AlertDialogAction onClick={handleDelete}>Eliminar</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* ── Confirmar eliminación RAL ── */}
      <AlertDialog open={!!deleteRalTarget} onOpenChange={(open) => !open && setDeleteRalTarget(null)}>
        <AlertDialogContent className="max-w-[calc(100vw-1rem)] sm:max-w-md max-h-[85vh] overflow-y-auto overscroll-contain">
          <AlertDialogHeader>
            <AlertDialogTitle>Eliminar RAL</AlertDialogTitle>
            <AlertDialogDescription>
              ¿Eliminar el RAL <b>{deleteRalTarget?.documento || 'sin documento'}</b> con sus{' '}
              {deleteRalTarget?.articulos ?? 0} artículo(s) y su atención? Esta acción no se puede
              deshacer.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancelar</AlertDialogCancel>
            <AlertDialogAction onClick={handleDeleteRal}>Eliminar</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* ── Edición supervisada (Task 26 + reversa guiada Task 27) ── */}
      {editarTarget && (
        <RqEditarDialog
          open={!!editarTarget}
          onOpenChange={(o) => !o && setEditarTarget(null)}
          rq={editarTarget}
          items={editarItems}
          onGuardada={() => {
            cargar(0, true, filtrosActivosRef.current)
          }}
          onSincronizada={(rqNueva, itemsNuevos) => {
            // Reversa guiada dentro del editor: mantiene rq+items frescos
            // (el estado de la RQ puede cambiar de Atendido a En proceso).
            setEditarTarget(rqNueva)
            setEditarItems(itemsNuevos)
            cargar(0, true, filtrosActivosRef.current)
          }}
        />
      )}
    </div>
  )
}

// ═══════════════════════════════════════════════════════════════════
// FILAS de la tabla desktop (lista unificada RQ + RAL)
// Componentes de fila puros: misma forma visual para ambos documentos,
// la distinción es el badge «RAL» violeta (pedido del usuario).
// ═══════════════════════════════════════════════════════════════════

function FilaRqTabla({
  r,
  puedeEliminar,
  puedeEditar,
  cargandoEdicion,
  puedeBigMagic,
  bigMagicCargando,
  onMarcarBigMagic,
  onAtender,
  onEditar,
  onEliminar,
  revision,
}: {
  r: RqAtencion
  /** Big Magic (2026-12-01): marca «ya atendida en Big Magic» — roles
   *  admin/almacenero/supervisores; la BD revalida en rq_marcar_big_magic. */
  puedeBigMagic: boolean
  bigMagicCargando: boolean
  onMarcarBigMagic: () => void
  /** 2026-12-16: revisión de TURNO de la RQ {total, rev} para el chip
   *  verde/amarillo al costado de Big Magic (informativo, no clickeable). */
  revision?: ResumenRevision
  puedeEliminar: boolean
  /** FIX auditoría 2026-11-12: la RPC rq_editar_rq exige rol de supervisión
   *  (puedeEditarSolicitudes) — el botón «Editar» usaba puedeEliminar y un
   *  operario con override de eliminar veía un botón que la BD rechazaba. */
  puedeEditar: boolean
  cargandoEdicion: boolean
  onAtender: () => void
  onEditar: () => void
  onEliminar: () => void
}) {
  return (
    <tr className="border-t hover:bg-slate-50/60">
      <td className="px-3 py-2 font-mono font-semibold text-indigo-700">{r.numeroRq || '—'}</td>
      <td className="px-3 py-2">
        <p className="font-medium text-slate-800 truncate max-w-[300px]" title={r.productoDescripcion}>
          {r.productoCodigo || '—'}
          {r.productoDescripcion ? ` · ${r.productoDescripcion}` : ''}
        </p>
        {r.ordenProduccion && <p className="text-[10px] text-slate-400">OP {r.ordenProduccion}</p>}
      </td>
      <td className="px-3 py-2 text-xs text-slate-500">{r.fecha}</td>
      <td className="px-3 py-2">
        {(() => {
          // Task 35: la columna muestra el TURNO DEL RQ (hoja) y avisa
          // cuando difiere del turno del sistema.
          const mostrado = r.turnoRq || r.turno
          const difiere = r.turnoRq && r.turnoRq !== r.turno
          return (
            <Badge
              variant="outline"
              title={difiere ? `Turno del RQ (hoja): ${r.turnoRq} · Turno del sistema: ${r.turno}` : undefined}
              className={`text-[10px] ${difiere ? 'border-amber-300 bg-amber-50 text-amber-800' : ''}`}
            >
              {mostrado}
            </Badge>
          )
        })()}
      </td>
      <td className="px-3 py-2 max-w-[150px]">
        {r.linea ? (
          <span className="block text-xs text-slate-600 truncate" title={r.linea}>
            {r.linea}
          </span>
        ) : (
          <span className="text-xs text-slate-300">—</span>
        )}
      </td>
      <td className="px-3 py-2 text-xs truncate max-w-[120px]" title={r.solicitante}>
        {r.solicitante || '—'}
      </td>
      <td className="px-3 py-2">
        <Badge variant="outline" className={`${ESTADO_CLASE[r.estado] ?? ''} text-[10px]`}>
          {r.estado}
        </Badge>
      </td>
      <td className="px-3 py-2">
        <div className="flex items-center gap-1.5">
          <Button
            size="sm"
            className="h-8 gap-1.5 bg-gradient-to-r from-teal-500 to-cyan-600 text-white hover:from-teal-600 hover:to-cyan-700"
            onClick={onAtender}
          >
            {r.estado === 'Pendiente' ? (
              <>
                <PackageOpen className="h-3.5 w-3.5" /> Atender
              </>
            ) : (
              <>
                <Eye className="h-3.5 w-3.5" /> Ver
              </>
            )}
          </Button>
          {/* Big Magic (turno 4): al costado de Ver/Atender — DERIVADO de la
              cobertura de artículos: ámbar outline = nada marcado, AMARILLO
              lleno = parcial (aún hay artículos sin marcar), verde ✓ = todos.
              Clic = marcación masiva (la BD revalida el rol). */}
          {puedeBigMagic && (() => {
            const modo = estadoBigMagicRq(r)
            return (
              <Button
                size="sm"
                variant={modo === 'nada' ? 'outline' : 'default'}
                className={
                  modo === 'total'
                    ? 'h-8 gap-1.5 bg-emerald-600 text-white hover:bg-emerald-700'
                    : modo === 'parcial'
                      ? 'h-8 gap-1.5 bg-amber-400 text-amber-950 hover:bg-amber-500'
                      : 'h-8 gap-1.5 border-amber-400 text-amber-700 hover:bg-amber-50'
                }
                onClick={onMarcarBigMagic}
                disabled={bigMagicCargando}
                title={
                  modo === 'total'
                    ? `Todos los artículos con transacción en Big Magic${r.bigMagicPor ? ` por ${r.bigMagicPor}` : ''} — clic para desmarcar todos`
                    : modo === 'parcial'
                      ? `${r.bigMagicOk} de ${r.bigMagicTotal} artículos transaccionados en Big Magic — clic para marcar TODOS`
                      : 'Marcar como YA ATENDIDA en sistema Big Magic (evita reabrir el documento)'
                }
              >
                {bigMagicCargando ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <CheckCircle2 className="h-3.5 w-3.5" />
                )}
                Big Magic
                {modo === 'total' ? ' ✓' : modo === 'parcial' ? ` ${r.bigMagicOk}/${r.bigMagicTotal}` : ''}
              </Button>
            )
          })()}
          {/* 2026-12-16: revisión de TURNO al costado de Big Magic — VERDE
              cuando todas las atenciones de la RQ están revisadas por el
              turno siguiente, AMARILLO mientras falte alguna (informativo:
              el check se marca en el desglose del detalle). */}
          <ChipRevisionTurno resumen={revision} />
          {/* FIX auditoría 2026-11-12: la edición de RQ exige puedeEditarSolicitudes
              (RPC rq_editar_rq) — antes se mostraba con puedeEliminar y fallaba
              con NO_AUTORIZADO. Igual que las filas RAL. */}
          {puedeEditar && (
            <>
              <Button
                variant="ghost"
                size="icon"
                className="h-8 w-8 text-slate-500 hover:text-teal-700 hover:bg-teal-50"
                onClick={onEditar}
                disabled={cargandoEdicion}
                title="Editar RQ (corregir líneas erradas)"
              >
                {cargandoEdicion ? <Loader2 className="h-4 w-4 animate-spin" /> : <Pencil className="h-4 w-4" />}
              </Button>
              <Button
                variant="ghost"
                size="icon"
                className="h-8 w-8 text-rose-500 hover:text-rose-700 hover:bg-rose-50"
                onClick={onEliminar}
                title="Eliminar RQ"
              >
                <Trash2 className="h-4 w-4" />
              </Button>
            </>
          )}
        </div>
      </td>
    </tr>
  )
}

function FilaRalTabla({
  r,
  puedeEliminar,
  puedeEditar,
  cargandoEdicion,
  puedeBigMagic,
  bigMagicCargando,
  onMarcarBigMagic,
  onAtender,
  onEditar,
  onEliminar,
  revision,
}: {
  r: RalRegistro
  /** Big Magic (2026-12-01): marca «transacción ya hecha en Big Magic» —
   *  mismos roles que la RQ; la BD revalida en ral_marcar_big_magic. */
  puedeBigMagic: boolean
  bigMagicCargando: boolean
  onMarcarBigMagic: () => void
  /** 2026-12-16: revisión de TURNO del RAL {total, rev} para el chip
   *  verde/amarillo al costado de Big Magic (informativo, no clickeable). */
  revision?: ResumenRevision
  puedeEliminar: boolean
  puedeEditar: boolean
  cargandoEdicion: boolean
  onAtender: () => void
  onEditar: () => void
  onEliminar: () => void
}) {
  return (
    <tr className="border-t bg-violet-50/20 hover:bg-violet-50/50">
      <td className="px-3 py-2">
        <span className="flex items-center gap-1.5 min-w-0">
          <Badge variant="outline" className="border-violet-300 bg-violet-100 text-violet-800 text-[10px] shrink-0">
            RAL
          </Badge>
          <span className="font-mono font-semibold text-violet-700 truncate" title={r.documento}>
            {r.documento || '—'}
          </span>
        </span>
      </td>
      {/* Detalle: el RAL no pide un producto de OP — pide MATERIALES para un
          área. Se muestra el área solicitante + almacén + nº de artículos. */}
      <td className="px-3 py-2">
        <p className="font-medium text-slate-800 truncate max-w-[300px]" title={r.areaSolicitante}>
          {r.areaSolicitante || '—'}
          {r.solicitante ? ` · ${r.solicitante}` : ''}
        </p>
        <p className="text-[10px] text-slate-400">
          {r.articulos} artículo(s)
          {r.almacen ? ` · Almacén ${r.almacen}` : ''}
          {r.transaccion ? ` · ${r.transaccion}` : ''}
        </p>
      </td>
      <td className="px-3 py-2 text-xs text-slate-500">{r.fecha}</td>
      {/* FIX 2026-12-01: el RAL SÍ tiene turno — lo elige el registrador
          (pedido 2026-11-12; columna rals.turno, 190/190 filas con dato).
          El «—» fijo venía de un comentario anterior a ese pedido. Badge
          igual que la fila RQ; «—» queda solo como fallback defensivo. */}
      <td className="px-3 py-2">
        {r.turno ? (
          <Badge variant="outline" className="text-[10px]" title={`Turno del RAL: ${r.turno}`}>
            {r.turno}
          </Badge>
        ) : (
          <span className="text-xs text-slate-300">—</span>
        )}
      </td>
      <td className="px-3 py-2 max-w-[150px]">
        {r.linea ? (
          <span className="block text-xs text-slate-600 truncate" title={r.linea}>
            {r.linea}
          </span>
        ) : (
          <span className="text-xs text-slate-300">—</span>
        )}
      </td>
      <td className="px-3 py-2 text-xs truncate max-w-[120px]" title={r.solicitante}>
        {r.solicitante || '—'}
      </td>
      <td className="px-3 py-2">
        <Badge variant="outline" className={`${ESTADO_CLASE[r.estado] ?? ''} text-[10px]`}>
          {r.estado}
        </Badge>
      </td>
      <td className="px-3 py-2">
        <div className="flex items-center gap-1.5">
          <Button
            size="sm"
            className="h-8 gap-1.5 bg-gradient-to-r from-violet-500 to-purple-600 text-white hover:from-violet-600 hover:to-purple-700"
            onClick={onAtender}
          >
            {r.estado === 'Pendiente' ? (
              <>
                <PackageOpen className="h-3.5 w-3.5" /> Atender
              </>
            ) : (
              <>
                <Eye className="h-3.5 w-3.5" /> Ver
              </>
            )}
          </Button>
          {/* Big Magic (2026-12-01): al costado de Ver/Atender — paridad con
              la fila RQ: marca que la transacción ya se hizo en Big Magic. */}
          {puedeBigMagic && (
            <Button
              size="sm"
              variant={r.bigMagicAtendido ? 'default' : 'outline'}
              className={
                r.bigMagicAtendido
                  ? 'h-8 gap-1.5 bg-emerald-600 text-white hover:bg-emerald-700'
                  : 'h-8 gap-1.5 border-amber-400 text-amber-700 hover:bg-amber-50'
              }
              onClick={onMarcarBigMagic}
              disabled={bigMagicCargando}
              title={
                r.bigMagicAtendido
                  ? `Transacción hecha en Big Magic${r.bigMagicPor ? ` por ${r.bigMagicPor}` : ''}${r.bigMagicAt ? ` · ${r.bigMagicAt.slice(0, 10)}` : ''} — clic para desmarcar`
                  : 'Marcar como YA ATENDIDA en sistema Big Magic (transacción ya realizada — evita reabrir el documento)'
              }
            >
              {bigMagicCargando ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <CheckCircle2 className="h-3.5 w-3.5" />
              )}
              Big Magic{r.bigMagicAtendido ? ' ✓' : ''}
            </Button>
          )}
          {/* 2026-12-16: revisión de TURNO al costado de Big Magic — VERDE
              cuando todos los artículos del RAL están revisados por el turno
              siguiente, AMARILLO mientras falte alguno (informativo: el check
              se marca en el detalle del RAL). */}
          <ChipRevisionTurno resumen={revision} />
          {puedeEditar && (
            <Button
              variant="ghost"
              size="icon"
              className="h-8 w-8 text-slate-500 hover:text-violet-700 hover:bg-violet-50"
              onClick={onEditar}
              disabled={cargandoEdicion}
              title="Editar RAL (corregir datos y materiales)"
            >
              {cargandoEdicion ? <Loader2 className="h-4 w-4 animate-spin" /> : <Pencil className="h-4 w-4" />}
            </Button>
          )}
          {puedeEliminar && (
            <Button
              variant="ghost"
              size="icon"
              className="h-8 w-8 text-rose-500 hover:text-rose-700 hover:bg-rose-50"
              onClick={onEliminar}
              title="Eliminar RAL"
            >
              <Trash2 className="h-4 w-4" />
            </Button>
          )}
        </div>
      </td>
    </tr>
  )
}
