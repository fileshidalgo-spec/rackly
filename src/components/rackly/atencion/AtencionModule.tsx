'use client'

/**
 * RACKLY — Módulo Atención (independiente).
 *
 * Tickets de atención/soporte interno con:
 *   · Formulario de registro (usuario tomado de la sesión).
 *   · Listado con búsqueda y filtro por estado.
 *   · Cambio de estado inline (autor o admin/supervisores); al pasar a
 *     'Atendido' se sella la hora de cierre.
 *   · Eliminación (solo admin/supervisores).
 *
 * Aislamiento: solo usa su tabla `atencion_registros` vía
 * src/lib/rackly/modulos.ts. No toca Racks ni Piso.
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import { useAuth } from '@/hooks/useAuth'
import { useRegistrosRealtime, type MotivoRealtime } from '@/hooks/useRegistrosRealtime'
import { puede } from '@/lib/rackly/permisos'
import { loadTabState, saveTabState } from '@/lib/rackly/tab-state'
import type { PisoTargetPosicion } from '@/lib/piso/navegacion'
import { RqAtencionPanel } from '@/components/rackly/atencion/RqAtencionPanel'
import {
  listarAtenciones,
  crearAtencion,
  cambiarEstadoAtencion,
  eliminarAtencion,
  ESTADOS_ATENCION,
  TIPOS_ATENCION,
  type RegistroAtencion,
} from '@/lib/rackly/modulos'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Badge } from '@/components/ui/badge'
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
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { toast } from 'sonner'
import {
  HeartHandshake,
  Plus,
  Search,
  RefreshCw,
  Trash2,
  Loader2,
  Inbox,
  Clock,
  CheckCircle2,
  ClipboardList,
  Ticket,
} from 'lucide-react'
import { mensajeError } from '@/lib/rackly/errores'

const PAGE_SIZE = 50

/** Pestaña activa del módulo (sessionStorage): vuelve donde estaba tras los
 *  saltos a Racks/Piso. */
const KEY_SECCION = 'atencion.seccion'

const ESTADO_CLASE: Record<string, string> = {
  Pendiente: 'bg-amber-50 text-amber-700 border-amber-200',
  'En proceso': 'bg-sky-50 text-sky-700 border-sky-200',
  Atendido: 'bg-emerald-50 text-emerald-700 border-emerald-200',
}

function hoyISO(): string {
  const d = new Date()
  const mes = String(d.getMonth() + 1).padStart(2, '0')
  const dia = String(d.getDate()).padStart(2, '0')
  return `${d.getFullYear()}-${mes}-${dia}`
}

export function AtencionModule({
  onIrARacks,
  onIrAPiso,
}: {
  /** Salto directo a una posición de Racks (Ocupación, detalle abierto). */
  onIrARacks?: (bloque: string, torre: string, piso: string, posicion: string) => void
  /** Salto directo a una posición de Piso (Sectores, detalle abierto). */
  onIrAPiso?: (target: PisoTargetPosicion) => void
} = {}) {
  const { perfil } = useAuth()
  // Permiso granular (rol + overrides por usuario, espejo de la política BD)
  const puedeEliminar = puede(perfil, 'atencion.eliminar')
  const puedeCambiarEstado = useCallback(
    (reg: RegistroAtencion) => puedeEliminar || reg.usuarioId === perfil?.id,
    [puedeEliminar, perfil?.id]
  )

  // ── Pestañas del módulo: RQ de Atención a Línea (nuevo, por defecto) / Tickets ──
  const [seccion, setSeccion] = useState<string>(() => loadTabState<string>(KEY_SECCION, 'rq'))
  useEffect(() => {
    saveTabState(KEY_SECCION, seccion)
  }, [seccion])

  const [filas, setFilas] = useState<RegistroAtencion[]>([])
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(false)
  const [busqueda, setBusqueda] = useState('')
  const [estadoFiltro, setEstadoFiltro] = useState('todos')
  const [offset, setOffset] = useState(0)
  const [saving, setSaving] = useState(false)
  const [deleteTarget, setDeleteTarget] = useState<RegistroAtencion | null>(null)

  // Formulario
  const [fFecha, setFFecha] = useState(hoyISO())
  const [fSolicitante, setFSolicitante] = useState('')
  const [fArea, setFArea] = useState('')
  const [fTipo, setFTipo] = useState('Consulta')
  const [fAsunto, setFAsunto] = useState('')
  const [fDetalle, setFDetalle] = useState('')

  // Guard generacional: descarta respuestas viejas cuando hay una carga más reciente
  const cargaGenRef = useRef(0)

  // ── REFRESCO AUTOMÁTICO (realtime + polling) ──
  // Misma mecánica que Recepción: solo se pisa la lista si el usuario está
  // en la primera página, y con los filtros COMMITADOS de la última carga.
  const offsetRef = useRef(0)
  const filtrosActivosRef = useRef({ busqueda: '', estado: '' })

  // EN VIVO (misma mecánica que Recepción): hora de la última actualización
  // y aviso de novedades cuando el refresco no pisa la lista ("Cargar más").
  const [enVivoHora, setEnVivoHora] = useState('')
  const [nuevosPendientes, setNuevosPendientes] = useState(false)

  const cargar = useCallback(
    async (
      nuevoOffset: number,
      reemplazar: boolean,
      filtros?: { busqueda: string; estado: string }
    ) => {
      // Guard generacional: la respuesta vieja (de un filtro/anterior Enter) no
      // debe pisar la lista cuando ya se pidió otra más reciente
      const gen = ++cargaGenRef.current
      setLoading(true)
      try {
        const fBusqueda = filtros?.busqueda ?? busqueda
        const fEstado = filtros ? filtros.estado : estadoFiltro === 'todos' ? '' : estadoFiltro
        // FIX 2026-12-01 (hardening): el ref de filtros activos se actualiza
        // SIEMPRE con los filtros de esta carga — misma regla que el panel RQ;
        // hoy Tickets carga sin filtros explícitos, pero el patrón latente
        // mordía en cuanto alguien llamara con filtros.
        filtrosActivosRef.current = { busqueda: fBusqueda, estado: fEstado }
        const { filas: filasNuevas, total: totalNuevo } = await listarAtenciones({
          busqueda: fBusqueda,
          estado: fEstado,
          limit: PAGE_SIZE,
          offset: nuevoOffset,
        })
        if (gen !== cargaGenRef.current) return // llegó una carga más reciente
        setFilas((prev) => (reemplazar ? filasNuevas : [...prev, ...filasNuevas]))
        setTotal(totalNuevo)
        offsetRef.current = nuevoOffset
        setOffset(nuevoOffset)
        if (reemplazar) {
          setEnVivoHora(
            new Date().toLocaleTimeString('es-PE', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
          )
          if (nuevoOffset === 0) setNuevosPendientes(false)
        }
      } catch (err: unknown) {
        if (gen !== cargaGenRef.current) return
        const message = mensajeError(err)
        toast.error('Error al cargar atenciones', { description: message })
      } finally {
        if (gen === cargaGenRef.current) setLoading(false)
      }
    },
    [busqueda, estadoFiltro]
  )

  /** Refresco en segundo plano (realtime/polling), solo en página 1. */
  const recargarLista = useCallback(
    (motivo: MotivoRealtime = 'evento') => {
      if (offsetRef.current !== 0) {
        if (motivo !== 'poll') setNuevosPendientes(true)
        return
      }
      void cargar(0, true, {
        busqueda: filtrosActivosRef.current.busqueda,
        estado: filtrosActivosRef.current.estado,
      })
    },
    [cargar]
  )

  function aplicarNuevos() {
    setNuevosPendientes(false)
    void cargar(0, true, {
      busqueda: filtrosActivosRef.current.busqueda,
      estado: filtrosActivosRef.current.estado,
    })
  }

  // Lo que registra otro usuario (o este mismo desde el celular) aparece
  // sin recargar la página.
  useRegistrosRealtime('atencion_registros', recargarLista)

  useEffect(() => {
    cargar(0, true)
  }, [estadoFiltro])

  function buscar() {
    cargar(0, true)
  }

  async function handleRegistrar() {
    if (!fAsunto.trim()) {
      toast.error('Ingresa el asunto de la atención')
      return
    }
    if (!fSolicitante.trim()) {
      toast.error('Ingresa el solicitante')
      return
    }
    if (!perfil) {
      toast.error('Sesión no disponible')
      return
    }
    setSaving(true)
    try {
      await crearAtencion(
        {
          fecha: fFecha || hoyISO(),
          solicitante: fSolicitante,
          area: fArea,
          tipo: fTipo,
          asunto: fAsunto,
          detalle: fDetalle,
        },
        { id: perfil.id, nombre: perfil.nombre, correo: perfil.correo }
      )
      toast.success('Atención registrada')
      setFSolicitante('')
      setFArea('')
      setFAsunto('')
      setFDetalle('')
      cargar(0, true)
    } catch (err: unknown) {
      const message = mensajeError(err)
      toast.error('No se pudo registrar', { description: message })
    } finally {
      setSaving(false)
    }
  }

  async function handleEstado(reg: RegistroAtencion, estado: string) {
    if (!puedeCambiarEstado(reg)) {
      toast.error('Solo el autor o un supervisor puede cambiar el estado.')
      return
    }
    try {
      await cambiarEstadoAtencion(reg.id, estado)
      setFilas((prev) =>
        prev.map((r) =>
          r.id === reg.id
            ? { ...r, estado, atendidoEn: estado === 'Atendido' ? new Date().toISOString() : '' }
            : r
        )
      )
      toast.success(`Estado actualizado a ${estado}`)
    } catch (err: unknown) {
      const message = mensajeError(err)
      toast.error('No se pudo actualizar el estado', { description: message })
    }
  }

  async function handleDelete() {
    if (!deleteTarget) return
    const target = deleteTarget
    setDeleteTarget(null)
    try {
      await eliminarAtencion(target.id)
      toast.success('Registro eliminado')
      cargar(0, true)
    } catch (err: unknown) {
      const message = mensajeError(err)
      toast.error('No se pudo eliminar', { description: message })
    }
  }

  const pendientes = filas.filter((r) => r.estado === 'Pendiente').length
  const atendidos = filas.filter((r) => r.estado === 'Atendido').length
  const hayMas = filas.length < total

  return (
    <Tabs value={seccion} onValueChange={setSeccion} className="w-full">
      <TabsList className="flex flex-wrap gap-1.5 bg-white/80 backdrop-blur-sm p-0 pb-1 h-auto rounded-none">
        <TabsTrigger
          value="rq"
          className="gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold transition-all data-[state=active]:shadow-md data-[state=active]:bg-white data-[state=active]:text-slate-900 data-[state=active]:border data-[state=active]:border-teal-200"
        >
          <span className="w-5 h-5 rounded-md bg-gradient-to-br from-teal-500 to-cyan-600 flex items-center justify-center shadow-sm">
            <ClipboardList className="h-3 w-3 text-white" />
          </span>
          Atención a Línea (RQ)
        </TabsTrigger>
        <TabsTrigger
          value="tickets"
          className="gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold transition-all data-[state=active]:shadow-md data-[state=active]:bg-white data-[state=active]:text-slate-900 data-[state=active]:border data-[state=active]:border-teal-200"
        >
          <span className="w-5 h-5 rounded-md bg-gradient-to-br from-slate-400 to-slate-600 flex items-center justify-center shadow-sm">
            <Ticket className="h-3 w-3 text-white" />
          </span>
          Tickets de soporte
        </TabsTrigger>
      </TabsList>

      {/* ═══ ATENCIÓN A LÍNEA (RQ) ═══ */}
      <TabsContent value="rq" className="mt-4">
        <RqAtencionPanel
          onIrARacks={onIrARacks ?? (() => {})}
          onIrAPiso={onIrAPiso ?? (() => {})}
        />
      </TabsContent>

      {/* ═══ TICKETS DE SOPORTE (flujo original, intacto) ═══ */}
      <TabsContent value="tickets" className="mt-4">
        <div className="space-y-5">
      {/* ── Resumen rápido ── */}
      <div className="grid grid-cols-3 gap-2 sm:gap-3">
        <div className="rounded-xl border border-amber-100 bg-amber-50/60 p-3">
          <p className="text-[11px] font-semibold text-amber-700 uppercase tracking-wide">Pend. en lista</p>
          <p className="text-xl font-extrabold text-amber-900">{pendientes}</p>
        </div>
        <div className="rounded-xl border border-sky-100 bg-sky-50/60 p-3">
          <p className="text-[11px] font-semibold text-sky-700 uppercase tracking-wide">Total cargados</p>
          <p className="text-xl font-extrabold text-sky-900">{filas.length}</p>
        </div>
        <div className="rounded-xl border border-emerald-100 bg-emerald-50/60 p-3">
          <p className="text-[11px] font-semibold text-emerald-700 uppercase tracking-wide">Atend. en lista</p>
          <p className="text-xl font-extrabold text-emerald-900">{atendidos}</p>
        </div>
      </div>

      {/* ── Formulario de registro ── */}
      <div className="rounded-xl border border-teal-100 bg-teal-50/50 p-4">
        <div className="flex items-center gap-2 mb-4">
          <Plus className="h-4 w-4 text-teal-600" />
          <h3 className="text-sm font-bold text-teal-900">Nueva atención</h3>
        </div>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <div className="space-y-1.5">
            <Label className="text-xs">Fecha</Label>
            <Input type="date" value={fFecha} onChange={(e) => setFFecha(e.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label className="text-xs">Solicitante</Label>
            <Input
              placeholder="Quien solicita la atención"
              value={fSolicitante}
              onChange={(e) => setFSolicitante(e.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <Label className="text-xs">Área</Label>
            <Input
              placeholder="Área o sector"
              value={fArea}
              onChange={(e) => setFArea(e.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <Label className="text-xs">Tipo</Label>
            <Select value={fTipo} onValueChange={setFTipo}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {TIPOS_ATENCION.map((t) => (
                  <SelectItem key={t} value={t}>
                    {t}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5 sm:col-span-2">
            <Label className="text-xs">Asunto</Label>
            <Input
              placeholder="Resumen de la solicitud"
              value={fAsunto}
              onChange={(e) => setFAsunto(e.target.value)}
            />
          </div>
          <div className="space-y-1.5 sm:col-span-2 lg:col-span-3">
            <Label className="text-xs">Detalle</Label>
            <Textarea
              rows={2}
              placeholder="Detalle de la atención (opcional)"
              value={fDetalle}
              onChange={(e) => setFDetalle(e.target.value)}
            />
          </div>
          <div className="flex items-end lg:col-span-3">
            <Button
              onClick={handleRegistrar}
              disabled={saving}
              className="w-full sm:w-auto gap-2 bg-gradient-to-r from-teal-500 to-cyan-600 text-white hover:from-teal-600 hover:to-cyan-700"
            >
              {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <HeartHandshake className="h-4 w-4" />}
              Registrar
            </Button>
          </div>
        </div>
      </div>

      {/* ── Filtros ── */}
      <div className="flex flex-col sm:flex-row gap-2">
        <div className="relative flex-1">
          <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
          <Input
            className="pl-9"
            placeholder="Buscar por solicitante, área, asunto o tipo…"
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
            {ESTADOS_ATENCION.map((e) => (
              <SelectItem key={e} value={e}>
                {e}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Button variant="outline" onClick={buscar} disabled={loading} className="gap-2">
          {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" />}
          Buscar
        </Button>
      </div>

      {/* ── EN VIVO (igual que Recepción): prueba visible del auto-refresco ── */}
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
            onClick={aplicarNuevos}
          >
            <RefreshCw className="h-2.5 w-2.5" /> Hay registros nuevos — Ver actualizado
          </Button>
        )}
      </div>

      {/* ── Listado desktop ── */}
      <div className="hidden md:block rounded-lg border overflow-x-auto bg-white">
        <Table className="min-w-[860px]">
          <TableHeader>
            <TableRow>
              <TableHead className="w-[100px]">Fecha</TableHead>
              <TableHead className="min-w-[170px]">Asunto</TableHead>
              <TableHead className="min-w-[140px]">Solicitante</TableHead>
              <TableHead className="w-[110px]">Área</TableHead>
              <TableHead className="w-[110px]">Tipo</TableHead>
              <TableHead className="w-[140px]">Estado</TableHead>
              <TableHead className="min-w-[130px]">Registró</TableHead>
              {puedeEliminar && <TableHead className="w-[60px]" />}
            </TableRow>
          </TableHeader>
          <TableBody>
            {filas.length === 0 && !loading && (
              <TableRow>
                <TableCell colSpan={8} className="text-center text-sm text-slate-400 py-10">
                  <Inbox className="h-8 w-8 mx-auto mb-2 text-slate-300" />
                  No hay atenciones registradas con los filtros actuales.
                </TableCell>
              </TableRow>
            )}
            {filas.map((r) => (
              <TableRow key={r.id}>
                <TableCell className="text-xs text-slate-500">{r.fecha}</TableCell>
                <TableCell>
                  <p className="text-sm font-medium truncate max-w-[240px]" title={r.asunto}>
                    {r.asunto}
                  </p>
                  {r.detalle && (
                    <p className="text-xs text-slate-400 truncate max-w-[240px]" title={r.detalle}>
                      {r.detalle}
                    </p>
                  )}
                </TableCell>
                <TableCell className="text-sm truncate max-w-[160px]" title={r.solicitante}>
                  {r.solicitante}
                </TableCell>
                <TableCell className="text-sm text-slate-500">{r.area || '—'}</TableCell>
                <TableCell>
                  <Badge variant="secondary" className="text-[10px]">
                    {r.tipo}
                  </Badge>
                </TableCell>
                <TableCell>
                  {puedeCambiarEstado(r) ? (
                    <Select value={r.estado} onValueChange={(v) => handleEstado(r, v)}>
                      <SelectTrigger className="h-8 w-[125px] text-xs">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {ESTADOS_ATENCION.map((e) => (
                          <SelectItem key={e} value={e}>
                            {e}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  ) : (
                    <Badge variant="outline" className={ESTADO_CLASE[r.estado] ?? ''}>
                      {r.estado}
                    </Badge>
                  )}
                  {r.estado === 'Atendido' && r.atendidoEn && (
                    <p className="mt-1 flex items-center gap-1 text-[10px] text-emerald-600">
                      <CheckCircle2 className="h-3 w-3" />
                      {new Date(r.atendidoEn).toLocaleString('es-PE', {
                        day: '2-digit',
                        month: '2-digit',
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    </p>
                  )}
                </TableCell>
                <TableCell>
                  <p className="text-xs font-medium truncate max-w-[130px]" title={r.usuarioNombre}>
                    {r.usuarioNombre || '—'}
                  </p>
                  <p className="text-[10px] text-slate-400 truncate max-w-[130px]">{r.usuarioCorreo}</p>
                </TableCell>
                {puedeEliminar && (
                  <TableCell className="text-right">
                    <Button
                      size="icon"
                      variant="ghost"
                      className="text-rose-500 hover:text-rose-700 hover:bg-rose-50"
                      onClick={() => setDeleteTarget(r)}
                      title="Eliminar registro"
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </TableCell>
                )}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>

      {/* ── Listado móvil ── */}
      <div className="md:hidden space-y-3">
        {filas.length === 0 && !loading && (
          <p className="text-sm text-slate-400 text-center py-8">No hay atenciones para mostrar.</p>
        )}
        {filas.map((r) => (
          <div key={r.id} className="rounded-lg border bg-white p-4 space-y-2">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="text-sm font-bold truncate">{r.asunto}</p>
                <p className="text-xs text-slate-500 truncate">
                  {r.solicitante}
                  {r.area ? ` · ${r.area}` : ''}
                </p>
              </div>
              <Badge variant="outline" className={`${ESTADO_CLASE[r.estado] ?? ''} shrink-0`}>
                {r.estado}
              </Badge>
            </div>
            {r.detalle && <p className="text-xs text-slate-500 line-clamp-2">{r.detalle}</p>}
            <div className="grid grid-cols-2 gap-1 text-xs text-slate-500">
              <span>Fecha: {r.fecha}</span>
              <span className="flex items-center gap-1">
                <Clock className="h-3 w-3" /> {r.tipo}
              </span>
              <span className="truncate">Por: {r.usuarioNombre || '—'}</span>
            </div>
            {puedeCambiarEstado(r) && (
              <Select value={r.estado} onValueChange={(v) => handleEstado(r, v)}>
                <SelectTrigger className="h-8 w-full text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {ESTADOS_ATENCION.map((e) => (
                    <SelectItem key={e} value={e}>
                      {e}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
            {puedeEliminar && (
              <Button
                size="sm"
                variant="outline"
                className="w-full gap-1 text-rose-600 hover:bg-rose-50"
                onClick={() => setDeleteTarget(r)}
              >
                <Trash2 className="h-3 w-3" /> Eliminar
              </Button>
            )}
          </div>
        ))}
      </div>

      {/* ── Paginación ── */}
      {hayMas && (
        <div className="flex justify-center">
          {/* FIX auditoría 2026-10-16: paginar con los filtros COMMITADOS
              (antes usaba la búsqueda viva y podía mezclar listas de dos
              filtros distintos, además de commitarla por accidente). */}
          <Button
            variant="outline"
            onClick={() => cargar(offset + PAGE_SIZE, false, filtrosActivosRef.current)}
            disabled={loading}
            className="gap-2"
          >
            {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
            Cargar más ({filas.length} de {total})
          </Button>
        </div>
      )}

      {/* ── Confirmar eliminación ── */}
      <AlertDialog open={!!deleteTarget} onOpenChange={(open) => { if (!open) setDeleteTarget(null) }}>
        <AlertDialogContent className="max-w-[calc(100vw-1rem)] sm:max-w-md max-h-[85vh] overflow-y-auto overscroll-contain">
          <AlertDialogHeader>
            <AlertDialogTitle>Eliminar registro de atención</AlertDialogTitle>
            <AlertDialogDescription>
              ¿Eliminar la atención <strong>{deleteTarget?.asunto}</strong> de{' '}
              <strong>{deleteTarget?.solicitante || 'solicitante sin nombre'}</strong>? Esta acción no
              se puede deshacer.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancelar</AlertDialogCancel>
            <AlertDialogAction onClick={handleDelete}>Eliminar</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
        </div>
      </TabsContent>
    </Tabs>
  )
}
