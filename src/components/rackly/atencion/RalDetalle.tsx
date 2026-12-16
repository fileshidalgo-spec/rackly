'use client'

/**
 * RACKLY — Atención a Línea · Detalle de un RAL (atender materiales).
 *
 * Modelo de atención UNIFICADO con la RQ (2026-10-30, pedido del usuario:
 * «la forma de atender debe ser similar para ambos casos»). Misma UX que
 * RqDetalle: tabla de materiales con ATENDIDO / PENDIENTE / ATENDER,
 * confirmación antes de registrar (RPC atómica ral_atender_item), excedente
 * permitido ("puede ser más, nunca menos"), reversa de atenciones erradas y
 * barra de progreso. El estado del encabezado lo recalcula la RPC con la
 * MISMA regla canónica de la RQ.
 *
 * Diferencias respecto al detalle de RQ (la «información distinta»):
 *   · Sin ubicaciones/QR/Revisar/lotes-puente: el RAL no tiene modelo
 *     lote/posición (son materiales generales de almacén).
 *   · Sin historial de ediciones.
 *   · Muestra C. de COSTOS por material (propio del formato RAL).
 *
 * Móvil: tarjetas por material (sin scroll horizontal anidado).
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import { useAuth } from '@/hooks/useAuth'
import { useRegistrosRealtime } from '@/hooks/useRegistrosRealtime'
import type { VencimientoAtencion } from '@/lib/rackly/rq-atencion'
import {
  atenderItemRal,
  revertirItemRal,
  obtenerRalCompleta,
  marcarRalItemMovBigMagic,
  marcarRalItemRevision,
  type RalRegistro,
  type RalItem,
} from '@/lib/rackly/ral'
import { turnoEnCurso } from '@/lib/rackly/cierre-almacen'
import { puedeEditarSolicitudes, puedeMarcarBigMagic } from '@/lib/rackly/permisos'
import { RalEditarDialog } from '@/components/rackly/atencion/RalEditarDialog'
import { ChipRevisionTurno } from '@/components/rackly/atencion/ChipRevisionTurno'
import { estadoDeItem, pendienteDeItem } from '@/lib/rackly/rq-atencion'
import { aNumero } from '@/lib/rackly/formato'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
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
import { toast } from 'sonner'
import {
  ArrowLeft,
  Loader2,
  CheckCircle2,
  Check,
  Lock,
  PackageOpen,
  Undo2,
  Plus,
  ClipboardList,
  Pencil,
  CalendarOff,
} from 'lucide-react'
import { mensajeError } from '@/lib/rackly/errores'

const ESTADO_RAL_CLASE: Record<string, string> = {
  Pendiente: 'bg-amber-50 text-amber-700 border-amber-200',
  'En proceso': 'bg-sky-50 text-sky-700 border-sky-200',
  Atendido: 'bg-emerald-50 text-emerald-700 border-emerald-200',
}

function fmt(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toLocaleString('es-PE', { maximumFractionDigits: 3 })
}

/** Fecha/hora Lima compacta para los tooltips de las verificaciones. */
function fechaCorta(iso: string): string {
  if (!iso) return ''
  try {
    return new Date(iso).toLocaleString('es-PE', {
      timeZone: 'America/Lima',
      day: '2-digit',
      month: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    })
  } catch {
    return iso.slice(0, 10)
  }
}

/** Check «Mov. Big Magic» de un artículo (2026-12-16, paridad con el
 *  desglose de la RQ): la atención quedó registrada en el ERP — se CONGELA
 *  cuando el encabezado del RAL está confirmado en Big Magic (candado) y
 *  exige atención previa (la BD rechaza con SIN_ATENCION). */
function ChkMovBigMagic({
  it,
  puede,
  congeladoPorBigMagic,
  marcandoVerId,
  alMarcarMovBigMagic,
}: {
  it: RalItem
  puede: boolean
  congeladoPorBigMagic: boolean
  marcandoVerId: string | null
  alMarcarMovBigMagic: (item: RalItem, nuevo: boolean) => void
}) {
  const tieneAtencion = it.cantidadAtendida > 0
  const fMov = fechaCorta(it.movBigMagicAt)
  const titleMov = congeladoPorBigMagic
    ? it.movBigMagic
      ? `Mov. Big Magic registrado por ${it.movBigMagicPor || '—'}${fMov ? ` · ${fMov}` : ''} — BLOQUEADO: el RAL ya está confirmado en Big Magic (desmarcar el Big Magic del encabezado re-abre el apartado)`
      : 'BLOQUEADO: el RAL ya está confirmado en Big Magic — el check «Mov. Big Magic» no se puede cambiar'
    : !tieneAtencion
      ? 'Sin atención: atiende el artículo antes de marcar Mov. Big Magic'
      : it.movBigMagic
        ? puede
          ? `Mov. Big Magic registrado por ${it.movBigMagicPor || '—'}${fMov ? ` · ${fMov}` : ''} — clic para QUITAR la marca (solo informativo)`
          : `Mov. Big Magic registrado por ${it.movBigMagicPor || '—'}${fMov ? ` · ${fMov}` : ''} (solo informativo)`
        : puede
          ? 'Marcar: la atención de este artículo YA QUEDÓ registrada en Big Magic (solo informativo — no cambia cantidades)'
          : 'Sin marca Mov. Big Magic (solo almacenero/supervisores/admin pueden marcarlo)'
  const chk = 'inline-flex h-[18px] w-[18px] items-center justify-center rounded border bg-white text-transparent disabled:opacity-50'
  return (
    <span title={titleMov} className="inline-flex">
      {it.movBigMagic ? (
        puede && !congeladoPorBigMagic ? (
          <button
            type="button"
            disabled={marcandoVerId === it.id}
            aria-label="Quitar la marca Mov. Big Magic"
            className="inline-flex items-center gap-1 rounded border border-emerald-200 bg-emerald-50 px-1 py-0 text-[9px] font-semibold text-emerald-700 hover:border-rose-300 hover:bg-rose-50 hover:text-rose-700 disabled:opacity-50"
            onClick={() => alMarcarMovBigMagic(it, false)}
          >
            {marcandoVerId === it.id ? <Loader2 className="h-3 w-3 animate-spin" /> : <Check className="h-3 w-3" />}
            {it.movBigMagicPor || 'SÍ'}
          </button>
        ) : congeladoPorBigMagic ? (
          <Lock className="h-3.5 w-3.5 text-slate-400" />
        ) : (
          <span className="inline-flex items-center gap-1 rounded border border-emerald-200 bg-emerald-50 px-1 py-0 text-[9px] font-semibold text-emerald-700">
            <Check className="h-3 w-3" /> {it.movBigMagicPor || 'SÍ'}
          </span>
        )
      ) : puede && !congeladoPorBigMagic && tieneAtencion ? (
        <button
          type="button"
          disabled={marcandoVerId === it.id}
          aria-label="Marcar Mov. Big Magic"
          className={`${chk} border-slate-300 hover:border-emerald-400 hover:bg-emerald-50`}
          onClick={() => alMarcarMovBigMagic(it, true)}
        >
          {marcandoVerId === it.id ? <Loader2 className="h-3 w-3 animate-spin text-slate-400" /> : <Check className="h-3 w-3" />}
        </button>
      ) : congeladoPorBigMagic ? (
        <Lock className="h-3.5 w-3.5 text-slate-400" />
      ) : (
        <span className="text-slate-300">—</span>
      )}
    </span>
  )
}

/** Check «Revisado» de un artículo (2026-12-16, paridad con la RQ): la
 *  revisión del PROCEDIMIENTO del turno siguiente — SOLO registra quién y
 *  cuándo; nunca se congela, no interfiere con Big Magic ni cantidades. */
function ChkRevisado({
  it,
  puede,
  marcandoRevId,
  alMarcarRevision,
}: {
  it: RalItem
  puede: boolean
  marcandoRevId: string | null
  alMarcarRevision: (item: RalItem, nuevo: boolean) => void
}) {
  const fRev = fechaCorta(it.revTurnoAt)
  const titleRev = it.revTurnoAt
    ? puede
      ? `Revisado por ${it.revTurnoPor || '—'}${fRev ? ` · ${fRev}` : ''} — clic para QUITAR la revisión (solo registra quién; no interfiere con nada)`
      : `Revisado por ${it.revTurnoPor || '—'}${fRev ? ` · ${fRev}` : ''} (revisión del turno siguiente)`
    : puede
      ? 'Revisión del turno SIGUIENTE: marca que revisaste la atención de este artículo (solo registra quién y cuándo — no cambia cantidades ni Big Magic)'
      : 'Pendiente de revisión de turno (solo almacenero/supervisores/admin pueden marcarlo)'
  const chk = 'inline-flex h-[18px] w-[18px] items-center justify-center rounded border bg-white text-transparent disabled:opacity-50'
  return (
    <span title={titleRev} className="inline-flex">
      {it.revTurnoAt ? (
        puede ? (
          <button
            type="button"
            disabled={marcandoRevId === it.id}
            aria-label="Quitar la revisión de turno"
            className="inline-flex items-center gap-1 rounded border border-sky-200 bg-sky-50 px-1 py-0 text-[9px] font-semibold text-sky-700 hover:border-rose-300 hover:bg-rose-50 hover:text-rose-700 disabled:opacity-50"
            onClick={() => alMarcarRevision(it, false)}
          >
            {marcandoRevId === it.id ? <Loader2 className="h-3 w-3 animate-spin" /> : <Check className="h-3 w-3" />}
            {it.revTurnoPor || 'SÍ'}
          </button>
        ) : (
          <span className="inline-flex items-center gap-1 rounded border border-sky-200 bg-sky-50 px-1 py-0 text-[9px] font-semibold text-sky-700">
            <Check className="h-3 w-3" /> {it.revTurnoPor || 'SÍ'}
          </span>
        )
      ) : puede ? (
        <button
          type="button"
          disabled={marcandoRevId === it.id}
          aria-label="Marcar revisión de turno"
          className={`${chk} border-slate-300 hover:border-sky-400 hover:bg-sky-50`}
          onClick={() => alMarcarRevision(it, true)}
        >
          {marcandoRevId === it.id ? <Loader2 className="h-3 w-3 animate-spin text-slate-400" /> : <Check className="h-3 w-3" />}
        </button>
      ) : (
        <span className="text-slate-300">—</span>
      )}
    </span>
  )
}

/** Atención pendiente de confirmar (item + cantidad digitada). */
type ConfirmacionAtender = { item: RalItem; cantidad: number; vencimiento: VencimientoAtencion }

/** Reversión pendiente de confirmar. */
type ConfirmacionRevertir = { item: RalItem; cantidad: number }

export function RalDetalle({ ralId, onVolver }: { ralId: string; onVolver: () => void }) {
  const { perfil } = useAuth()
  // Edición (2026-11-12, paridad RQ): espejo del guard de la RPC ral_editar.
  const puedeEditar = puedeEditarSolicitudes(perfil)
  // Verificaciones (2026-12-16, paridad RQ): mismos roles que Big Magic —
  // la BD lo revalida en las RPC (Mov. Big Magic + Revisado por artículo).
  const puedeVerificaciones = puedeMarcarBigMagic(perfil)
  const [ral, setRal] = useState<RalRegistro | null>(null)
  const [items, setItems] = useState<RalItem[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [cantidades, setCantidades] = useState<Record<string, string>>({})
  const [vencimientos, setVencimientos] = useState<Record<string, string>>({})
  const [sinVenc, setSinVenc] = useState<Record<string, boolean>>({})
  const [savingId, setSavingId] = useState<string | null>(null)
  const [confirmarAtender, setConfirmarAtender] = useState<ConfirmacionAtender | null>(null)
  const [confirmarRevertir, setConfirmarRevertir] = useState<ConfirmacionRevertir | null>(null)
  /** Filas COMPLETAS donde el usuario abrió el atender para añadir EXCEDENTE. */
  const [excedenteAbierto, setExcedenteAbierto] = useState<Record<string, boolean>>({})
  /** Edición supervisada del RAL (paridad con la RQ). */
  const [editarAbierto, setEditarAbierto] = useState(false)

  const genRef = useRef(0)
  const savingRef = useRef(false)

  const cargar = useCallback(async () => {
    const gen = ++genRef.current
    try {
      const { ral: ralNuevo, items: itemsNuevos } = await obtenerRalCompleta(ralId)
      if (gen !== genRef.current) return
      setRal(ralNuevo)
      setItems(itemsNuevos)
      setError('')
      // Precarga la cantidad PENDIENTE como propuesta de atención (igual que RQ)
      setCantidades((prev) => {
        const next = { ...prev }
        for (const it of itemsNuevos) {
          if (next[it.id] === undefined) next[it.id] = String(pendienteDeItem(it) || '')
        }
        return next
      })
    } catch (err: unknown) {
      if (gen !== genRef.current) return
      const message = mensajeError(err)
      setError(message)
    } finally {
      if (gen === genRef.current) setLoading(false)
    }
  }, [ralId])

  useEffect(() => {
    void cargar()
  }, [cargar])

  /** Realtime: otro usuario atendiendo el mismo RAL aparece al instante. */
  const recargar = useCallback(() => {
    if (savingRef.current) return
    void cargar()
  }, [cargar])
  useRegistrosRealtime('rals', recargar)
  // 2026-12-16: los checks por artículo (Mov. Big Magic / Revisado) solo
  // tocan ral_items → canal propio para verlos en vivo entre usuarios.
  useRegistrosRealtime('ral_items', recargar)

  /** Verificaciones por ARTÍCULO (2026-12-16, paridad con el desglose RQ —
   *  el ítem RAL es el equivalente de la línea del RQ). Optimistas +
   *  reconciliación con la BD vía cargar(). El check «Mov. Big Magic» se
   *  CONGELA cuando el encabezado del RAL está confirmado en Big Magic
   *  (la RPC lo revalida con RAL_BLOQUEADO); «Revisado» nunca se congela. */
  const [verId, setVerId] = useState<string | null>(null)
  const [revId, setRevId] = useState<string | null>(null)
  const alMarcarMovBigMagic = useCallback(
    async (item: RalItem, nuevo: boolean) => {
      setVerId(item.id)
      setItems((prev) =>
        prev.map((it) =>
          it.id === item.id
            ? {
                ...it,
                movBigMagic: nuevo,
                movBigMagicPor: nuevo ? perfil?.nombre || perfil?.correo || '' : '',
                movBigMagicAt: nuevo ? new Date().toISOString() : '',
              }
            : it
        )
      )
      try {
        await marcarRalItemMovBigMagic(item.id, nuevo, perfil?.nombre || perfil?.correo || '')
      } catch (err: unknown) {
        const message = mensajeError(err)
        toast.error(nuevo ? 'No se pudo marcar Mov. Big Magic' : 'No se pudo quitar la marca', {
          description: message,
        })
        void cargar()
      } finally {
        setVerId(null)
      }
    },
    [perfil, cargar]
  )
  const alMarcarRevision = useCallback(
    async (item: RalItem, nuevo: boolean) => {
      setRevId(item.id)
      setItems((prev) =>
        prev.map((it) =>
          it.id === item.id
            ? {
                ...it,
                revTurnoAt: nuevo ? new Date().toISOString() : '',
                revTurnoPor: nuevo ? perfil?.nombre || perfil?.correo || '' : '',
              }
            : it
        )
      )
      try {
        await marcarRalItemRevision(item.id, nuevo, perfil?.nombre || perfil?.correo || '')
      } catch (err: unknown) {
        const message = mensajeError(err)
        toast.error(nuevo ? 'No se pudo marcar la revisión de turno' : 'No se pudo quitar la revisión', {
          description: message,
        })
        void cargar()
      } finally {
        setRevId(null)
      }
    },
    [perfil, cargar]
  )

  function abrirConfirmacion(item: RalItem) {
    // Igual que la RQ: aNumero lee coma decimal (Task 20 M2).
    const leida = aNumero(cantidades[item.id] ?? '')
    if (!leida || leida <= 0) {
      toast.error('Digita la cantidad a atender')
      return
    }
    // 2026-12-02: la fecha de vencimiento es obligatoria A MENOS que se marque
    // «Sin vencimiento» (producto sin vencimiento → se despacha normal).
    const sinVencimiento = sinVenc[item.id] === true
    const fechaVenc = (vencimientos[item.id] ?? '').trim()
    if (!sinVencimiento && !fechaVenc) {
      toast.error('Registra la fecha de vencimiento o marca «Sin vencimiento»')
      return
    }

    setConfirmarAtender({
      item,
      cantidad: leida,
      vencimiento: { fecha: sinVencimiento ? null : fechaVenc, sin: sinVencimiento },
    })
  }

  async function ejecutarAtender() {
    const conf = confirmarAtender
    if (!conf) return
    setConfirmarAtender(null)
    setSavingId(conf.item.id)
    savingRef.current = true
    try {
      const actualizado = await atenderItemRal(
        conf.item.id,
        conf.cantidad,
        perfil?.nombre || perfil?.correo || '',
        conf.vencimiento,
        turnoEnCurso()
      )
      setItems((prev) => prev.map((it) => (it.id === actualizado.id ? actualizado : it)))
      setCantidades((prev) => ({ ...prev, [actualizado.id]: String(pendienteDeItem(actualizado) || '') }))
      setVencimientos((prev) => ({ ...prev, [actualizado.id]: '' }))
      setSinVenc((prev) => ({ ...prev, [actualizado.id]: false }))
      const completo = estadoDeItem(actualizado) === 'Atendido'
      toast.success(
        `Atendido: ${fmt(conf.cantidad)} ${conf.item.unidad}`.trim(),
        {
          description: completo
            ? actualizado.cantidadAtendida > actualizado.cantidad
              ? `Ya completaste este artículo (excedente: ${fmt(actualizado.cantidadAtendida - actualizado.cantidad)} ${actualizado.unidad})`.trim()
              : 'Ya completaste este artículo'
            : `Pendiente: ${fmt(pendienteDeItem(actualizado))} ${conf.item.unidad}`.trim(),
        }
      )
      if (completo) {
        setExcedenteAbierto((prev) => ({ ...prev, [actualizado.id]: false }))
      }
    } catch (err: unknown) {
      const message = mensajeError(err)
      toast.error('No se pudo atender', { description: message })
      void cargar() // re-sincroniza si otro usuario movió la fila
    } finally {
      setSavingId(null)
      savingRef.current = false
    }
  }

  function abrirReversion(item: RalItem) {
    if (item.cantidadAtendida <= 0) {
      toast.error('Este artículo no tiene atención registrada')
      return
    }
    setConfirmarRevertir({ item, cantidad: item.cantidadAtendida })
  }

  async function ejecutarRevertir() {
    const conf = confirmarRevertir
    if (!conf) return
    setConfirmarRevertir(null)
    setSavingId(conf.item.id)
    savingRef.current = true
    try {
      const actualizado = await revertirItemRal(conf.item.id, conf.cantidad)
      setItems((prev) => prev.map((it) => (it.id === actualizado.id ? actualizado : it)))
      setCantidades((prev) => ({ ...prev, [actualizado.id]: String(pendienteDeItem(actualizado) || '') }))
      toast.success(`Revertido: ${fmt(conf.cantidad)} ${conf.item.unidad}`.trim())
    } catch (err: unknown) {
      const message = mensajeError(err)
      toast.error('No se pudo revertir', { description: message })
    } finally {
      setSavingId(null)
      savingRef.current = false
    }
  }

  if (loading && !ral) {
    return (
      <p className="flex items-center gap-2 text-sm text-slate-500 py-10 justify-center">
        <Loader2 className="h-4 w-4 animate-spin" /> Cargando el RAL…
      </p>
    )
  }

  if (error || !ral) {
    return (
      <div className="space-y-4">
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" onClick={onVolver} className="gap-2">
            <ArrowLeft className="h-4 w-4" /> Retornar
          </Button>
        </div>
        <p className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-700">
          {error || 'RAL no encontrado'}
        </p>
      </div>
    )
  }

  const atendidos = items.filter((it) => estadoDeItem(it) === 'Atendido').length
  // 2026-12-16: resumen de la revisión de turno DERIVADO de los ítems (sin
  // consulta extra) — alimenta el chip verde/amarillo de la cabecera.
  const revResumen = { total: items.length, rev: items.filter((it) => it.revTurnoAt).length }
  const cantSolicitada = items.reduce((s, it) => s + it.cantidad, 0)
  const cantAtendida = items.reduce((s, it) => s + it.cantidadAtendida, 0)
  // Con sobreatención el avance puede pasar del 100%: la barra se satura en 100.
  const progresoPct = cantSolicitada > 0 ? Math.min(100, Math.round((cantAtendida / cantSolicitada) * 100)) : 0

  return (
    <div className="space-y-4">
      {/* ── Volver ── */}
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outline" size="sm" onClick={onVolver} className="gap-2">
          <ArrowLeft className="h-4 w-4" /> Retornar
        </Button>
        <span className="text-xs text-slate-400">Vuelve a la lista unificada para seguir atendiendo</span>
      </div>

      {/* ── Encabezado del RAL ── */}
      <div className="rounded-xl border border-violet-100 bg-violet-50/40 p-4 space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <h3 className="text-base font-extrabold text-slate-900 flex items-center gap-2">
              <ClipboardList className="h-4 w-4 text-violet-600" />
              <Badge variant="outline" className="border-violet-300 bg-violet-100 text-violet-800 text-[10px]">
                RAL
              </Badge>
              {ral.documento || 'sin documento'}
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Requerimiento al Almacén
              {ral.transaccion ? ` · transacción ${ral.transaccion}` : ''}
            </p>
          </div>
          <div className="flex items-center gap-2">
            {puedeEditar && (
              <Button
                variant="outline"
                size="sm"
                className="h-8 gap-1.5 border-slate-300 text-slate-600 hover:bg-slate-50"
                onClick={() => setEditarAbierto(true)}
                title="Corregir datos y materiales del RAL"
              >
                <Pencil className="h-3.5 w-3.5" /> Editar
              </Button>
            )}
            {/* 2026-12-16: revisión de TURNO — VERDE cuando todos los
                artículos están revisados, AMARILLO mientras falte alguno. */}
            <ChipRevisionTurno resumen={revResumen} compacto />
            <Badge variant="outline" className={`${ESTADO_RAL_CLASE[ral.estado] ?? ''}`}>
              {ral.estado}
            </Badge>
          </div>
        </div>
        <div className="grid grid-cols-2 gap-x-3 gap-y-1 text-xs text-slate-600 min-[430px]:grid-cols-3">
          <span>Fecha: <b>{ral.fecha}</b></span>
          {ral.turno && <span>Turno: <b>{ral.turno}</b></span>}
          <span className="min-w-0 truncate" title="RAL = atención de Materiales auxiliares">Tipo: <b>Materiales auxiliares</b></span>
          {ral.areaSolicitante && <span className="min-w-0 truncate" title={ral.areaSolicitante}>Área: <b>{ral.areaSolicitante}</b></span>}
          {ral.solicitante && <span className="min-w-0 truncate" title={ral.solicitante}>Solicitante: <b>{ral.solicitante}</b></span>}
          {ral.aprobadoPor && <span className="min-w-0 truncate" title={ral.aprobadoPor}>Aprobó: <b>{ral.aprobadoPor}</b></span>}
          {ral.almacen && <span className="min-w-0 truncate" title={ral.almacen}>Almacén: <b>{ral.almacen}</b></span>}
          {ral.linea && <span className="min-w-0 truncate" title={ral.linea}>Línea: <b>{ral.linea}</b></span>}
          <span>Registró: <b>{ral.usuarioNombre || '—'}</b></span>
        </div>
        {ral.notas && <p className="text-xs text-slate-500 whitespace-pre-wrap">{ral.notas}</p>}

        {/* Progreso (igual que la RQ) */}
        <div className="space-y-1">
          <div className="flex items-center justify-between text-[11px] font-semibold text-slate-500">
            <span>
              {atendidos}/{items.length} materiales completos · {fmt(cantAtendida)} de {fmt(cantSolicitada)}
            </span>
            <span>{progresoPct}%</span>
          </div>
          <div className="h-2 rounded-full bg-slate-200 overflow-hidden">
            <div
              className="h-full rounded-full bg-gradient-to-r from-violet-500 to-purple-500 transition-all"
              style={{ width: `${progresoPct}%` }}
            />
          </div>
        </div>
      </div>

      {/* ── Materiales (desktop: tabla — mismas columnas de atención que la RQ) ── */}
      <div className="hidden md:block rounded-lg border bg-white overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="bg-slate-50 text-left text-[11px] uppercase tracking-wide text-slate-500">
            <tr>
              <th className="px-3 py-2 w-[90px]">Código</th>
              <th className="px-3 py-2">Artículo o descripción</th>
              <th className="px-3 py-2 w-[60px]">Und</th>
              <th className="px-3 py-2 w-[100px]">C. costos</th>
              <th className="px-3 py-2 w-[100px] text-right">Cantidad</th>
              <th className="px-3 py-2 w-[100px] text-right">Atendido</th>
              <th className="px-3 py-2 w-[100px] text-right">Pendiente</th>
              <th className="px-3 py-2 w-[190px]">Atender</th>
              {/* 2026-12-16: verificaciones por artículo (paridad con el
                  desglose de la RQ) — informativas, la BD revalida el rol. */}
              <th className="px-3 py-2 w-[110px] text-center" title="La atención de este artículo quedó registrada en el sistema Big Magic">
                Mov. Big Magic
              </th>
              <th className="px-3 py-2 w-[90px] text-center" title="Revisión del procedimiento por el turno siguiente (solo registra quién y cuándo)">
                Revisado
              </th>
            </tr>
          </thead>
          <tbody>
            {items.length === 0 && (
              <tr>
                <td colSpan={10} className="text-center text-sm text-slate-400 py-10">
                  Sin materiales registrados en este RAL.
                </td>
              </tr>
            )}
            {items.map((it) => {
              const pendiente = pendienteDeItem(it)
              const atendiendo = savingId === it.id
              const excedente = it.cantidadAtendida - it.cantidad
              return (
                <tr key={it.id} className="border-t hover:bg-slate-50/40">
                  <td className="px-3 py-2 font-mono font-semibold text-violet-700">{it.codigo || '—'}</td>
                  <td className="px-3 py-2 max-w-[280px] truncate" title={it.descripcion}>
                    {it.descripcion || '—'}
                  </td>
                  <td className="px-3 py-2 text-xs text-slate-500">{it.unidad || '—'}</td>
                  <td className="px-3 py-2 font-mono text-xs text-slate-500">{it.centroCostos || '—'}</td>
                  <td className="px-3 py-2 text-right font-bold text-slate-800">
                    {fmt(it.cantidad)} <span className="text-[10px] font-normal text-slate-400">{it.unidad}</span>
                  </td>
                  <td className="px-3 py-2 text-right font-bold text-emerald-700">
                    {fmt(it.cantidadAtendida)}
                    {excedente > 0 && (
                      <span className="ml-1 text-[10px] font-semibold text-amber-700" title="Excedente sobre lo pedido">
                        +{fmt(excedente)}
                      </span>
                    )}
                  </td>
                  <td className={`px-3 py-2 text-right font-bold ${pendiente > 0 ? 'text-amber-700' : 'text-emerald-600 dark:text-emerald-400'}`}>
                    {fmt(pendiente)}
                  </td>
                  <td className="px-3 py-2">
                    {pendiente > 0 || excedenteAbierto[it.id] ? (
                      <div className="flex items-center gap-1.5">
                        <Input
                          className="h-8 w-[74px] text-right"
                          inputMode="decimal"
                          placeholder={pendiente > 0 ? undefined : '+ excedente'}
                          value={cantidades[it.id] ?? ''}
                          onChange={(e) =>
                            setCantidades((prev) => ({ ...prev, [it.id]: e.target.value }))
                          }
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') abrirConfirmacion(it)
                          }}
                        />
                          <Input
                            type="date"
                            className="h-8 w-[138px] shrink-0"
                            value={vencimientos[it.id] ?? ''}
                            onChange={(e) => setVencimientos((prev) => ({ ...prev, [it.id]: e.target.value }))}
                            disabled={sinVenc[it.id] === true}
                            aria-label="Fecha de vencimiento"
                            title={sinVenc[it.id] ? 'Desactivado: marcado como producto SIN vencimiento' : 'Fecha de vencimiento del producto'}
                          />
                          <Button
                            size="sm"
                            variant={sinVenc[it.id] ? 'default' : 'outline'}
                            className={
                              sinVenc[it.id]
                                ? 'h-8 gap-1 bg-emerald-600 text-white hover:bg-emerald-700'
                                : 'h-8 gap-1 border-amber-400 text-amber-700 hover:bg-amber-50'
                            }
                            onClick={() => setSinVenc((prev) => ({ ...prev, [it.id]: !prev[it.id] }))}
                            title={sinVenc[it.id] ? 'El producto NO tiene vencimiento — se despacha normal. Clic para volver a pedir la fecha' : 'El producto no tiene vencimiento: desactiva el campo de fecha y se despacha normal'}
                          >
                            {sinVenc[it.id] ? <CheckCircle2 className="h-3 w-3" /> : <CalendarOff className="h-3 w-3" />}
                            Sin vencimiento{sinVenc[it.id] ? ' ✓' : ''}
                          </Button>
                        <Button
                          size="sm"
                          className="h-8 gap-1 bg-gradient-to-r from-violet-500 to-purple-600 text-white hover:from-violet-600 hover:to-purple-700"
                          disabled={atendiendo}
                          onClick={() => abrirConfirmacion(it)}
                        >
                          {atendiendo ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CheckCircle2 className="h-3.5 w-3.5" />}
                          Atender
                        </Button>
                      </div>
                    ) : (
                      <div className="flex items-center gap-1">
                        <span className="text-[11px] text-emerald-600 flex items-center gap-1" title="Ya completaste este artículo">
                          <PackageOpen className="h-3.5 w-3.5" /> Completo
                        </span>
{it.sinVencimiento && (
                          <Badge variant="outline" className="text-[10px] px-1.5 py-0 border-slate-300 text-slate-600" title="Producto sin fecha de vencimiento">
                            Sin vencimiento
                          </Badge>
                        )}
                        {!it.sinVencimiento && it.fechaVencimiento && (
                          <Badge variant="outline" className="text-[10px] px-1.5 py-0 border-amber-200 bg-amber-50 text-amber-700" title="Fecha de vencimiento registrada al atender">
                            Vence: {it.fechaVencimiento}
                          </Badge>
                        )}
                        <Button
                          variant="ghost"
                          size="sm"
                          className="h-7 px-1.5 text-[10px] text-slate-400 hover:text-violet-600"
                          title="Agregar excedente (más de lo requerido)"
                          onClick={() =>
                            setExcedenteAbierto((prev) => ({ ...prev, [it.id]: !prev[it.id] }))
                          }
                        >
                          <Plus className="h-3 w-3" /> Excedente
                        </Button>
                        {it.cantidadAtendida > 0 && (
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-7 w-7 text-slate-400 hover:text-amber-600"
                            title="Revertir atención"
                            onClick={() => abrirReversion(it)}
                          >
                            <Undo2 className="h-3.5 w-3.5" />
                          </Button>
                        )}
                      </div>
                    )}
                  </td>
                  {/* 2026-12-16: verificaciones por artículo (paridad RQ). */}
                  <td className="px-3 py-2 text-center">
                    <ChkMovBigMagic
                      it={it}
                      puede={puedeVerificaciones}
                      congeladoPorBigMagic={ral.bigMagicAtendido === true}
                      marcandoVerId={verId}
                      alMarcarMovBigMagic={(i, n) => void alMarcarMovBigMagic(i, n)}
                    />
                  </td>
                  <td className="px-3 py-2 text-center">
                    <ChkRevisado
                      it={it}
                      puede={puedeVerificaciones}
                      marcandoRevId={revId}
                      alMarcarRevision={(i, n) => void alMarcarRevision(i, n)}
                    />
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>

      {/* ── Materiales (móvil: tarjetas) ── */}
      <div className="md:hidden space-y-2.5">
        {items.length === 0 && (
          <p className="text-center text-sm text-slate-400 py-8">Sin materiales registrados en este RAL.</p>
        )}
        {items.map((it) => {
          const pendiente = pendienteDeItem(it)
          const atendiendo = savingId === it.id
          const excedente = it.cantidadAtendida - it.cantidad
          return (
            <div key={it.id} className="rounded-xl border bg-white p-3 space-y-2">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-sm font-extrabold text-slate-900 font-mono">{it.codigo || '—'}</p>
                  <p className="text-xs text-slate-500 truncate" title={it.descripcion}>
                    {it.descripcion || '—'}
                    {it.centroCostos ? ` · CC ${it.centroCostos}` : ''}
                  </p>
                </div>
                <Badge variant="outline" className={`${pendiente > 0 ? 'bg-amber-50 text-amber-700 border-amber-200' : 'bg-emerald-50 text-emerald-700 border-emerald-200'} text-[10px] shrink-0`}>
                  {pendiente > 0 ? `Pendiente ${fmt(pendiente)}` : 'Completo'}
                </Badge>
              </div>
              <div className="grid grid-cols-3 gap-1 text-xs">
                <span className="text-slate-500">
                  Cantidad: <b className="text-slate-800">{fmt(it.cantidad)}</b> {it.unidad}
                </span>
                <span className="text-slate-500">
                  Atendido: <b className="text-emerald-700">{fmt(it.cantidadAtendida)}</b>
                  {excedente > 0 ? <span className="text-amber-700"> (+{fmt(excedente)})</span> : null}
                </span>
                <span className="text-slate-500">
                  Queda: <b className={pendiente > 0 ? 'text-amber-700' : 'text-emerald-600'}>{fmt(pendiente)}</b>
                </span>
              </div>
              {it.sinVencimiento ? (
                <p className="text-[10px] text-slate-400 mt-0.5" title="Producto sin fecha de vencimiento">
                  Sin fecha de vencimiento
                </p>
              ) : it.fechaVencimiento ? (
                <p className="text-[10px] text-amber-700 mt-0.5" title="Fecha de vencimiento registrada al atender">
                  Vence: <b>{it.fechaVencimiento}</b>
                </p>
              ) : null}
              {/* 2026-12-16: verificaciones por artículo (paridad RQ). */}
              <div className="flex items-center gap-4 text-[11px]">
                <span className="text-slate-500 flex items-center gap-1.5">
                  Mov. Big Magic
                  <ChkMovBigMagic
                    it={it}
                    puede={puedeVerificaciones}
                    congeladoPorBigMagic={ral.bigMagicAtendido === true}
                    marcandoVerId={verId}
                    alMarcarMovBigMagic={(i, n) => void alMarcarMovBigMagic(i, n)}
                  />
                </span>
                <span className="text-slate-500 flex items-center gap-1.5">
                  Revisado
                  <ChkRevisado
                    it={it}
                    puede={puedeVerificaciones}
                    marcandoRevId={revId}
                    alMarcarRevision={(i, n) => void alMarcarRevision(i, n)}
                  />
                </span>
              </div>
              {pendiente > 0 || excedenteAbierto[it.id] ? (
                <div className="flex flex-wrap items-center gap-1.5">
                  <Input
                    className="h-9 min-w-[110px] flex-1 text-right"
                    inputMode="decimal"
                    placeholder={pendiente > 0 ? String(pendiente) : '+ excedente'}
                    value={cantidades[it.id] ?? ''}
                    onChange={(e) => setCantidades((prev) => ({ ...prev, [it.id]: e.target.value }))}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') abrirConfirmacion(it)
                    }}
                  />
                  <Input
                    type="date"
                    className="h-9 w-[124px] shrink-0"
                    value={vencimientos[it.id] ?? ''}
                    onChange={(e) => setVencimientos((prev) => ({ ...prev, [it.id]: e.target.value }))}
                    disabled={sinVenc[it.id] === true}
                    aria-label="Fecha de vencimiento"
                    title={sinVenc[it.id] ? 'Desactivado: marcado como producto SIN vencimiento' : 'Fecha de vencimiento del producto'}
                  />
                  <Button
                    size="sm"
                    variant={sinVenc[it.id] ? 'default' : 'outline'}
                    className={
                      sinVenc[it.id]
                        ? 'h-9 gap-1 px-2 text-[11px] bg-emerald-600 text-white hover:bg-emerald-700'
                        : 'h-9 gap-1 px-2 text-[11px] border-amber-400 text-amber-700 hover:bg-amber-50'
                    }
                    onClick={() => setSinVenc((prev) => ({ ...prev, [it.id]: !prev[it.id] }))}
                    title={sinVenc[it.id] ? 'El producto NO tiene vencimiento — se despacha normal. Clic para volver a pedir la fecha' : 'El producto no tiene vencimiento: desactiva el campo de fecha y se despacha normal'}
                  >
                    {sinVenc[it.id] ? <CheckCircle2 className="h-3 w-3" /> : <CalendarOff className="h-3 w-3" />}
                    Sin vencimiento{sinVenc[it.id] ? ' ✓' : ''}
                  </Button>
                  <Button
                    size="sm"
                    className="h-9 gap-1 bg-gradient-to-r from-violet-500 to-purple-600 text-white hover:from-violet-600 hover:to-purple-700"
                    disabled={atendiendo}
                    onClick={() => abrirConfirmacion(it)}
                  >
                    {atendiendo ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle2 className="h-4 w-4" />}
                    Atender
                  </Button>
                </div>
              ) : (
                <div className="flex items-center gap-2">
                  <span className="text-[11px] text-emerald-600 flex items-center gap-1 flex-1">
                    <PackageOpen className="h-3.5 w-3.5" /> Completo
                  </span>
                  <Button
                    variant="outline"
                    size="sm"
                    className="h-8 px-2 text-[10px] text-slate-500"
                    onClick={() => setExcedenteAbierto((prev) => ({ ...prev, [it.id]: !prev[it.id] }))}
                  >
                    <Plus className="h-3 w-3" /> Excedente
                  </Button>
                  {it.cantidadAtendida > 0 && (
                    <Button
                      variant="outline"
                      size="icon"
                      className="h-8 w-8 text-slate-400 hover:text-amber-600"
                      title="Revertir atención"
                      onClick={() => abrirReversion(it)}
                    >
                      <Undo2 className="h-3.5 w-3.5" />
                    </Button>
                  )}
                </div>
              )}
            </div>
          )
        })}
      </div>

      {/* ── Confirmación de ATENDER ── */}
      <AlertDialog open={!!confirmarAtender} onOpenChange={(o) => !o && setConfirmarAtender(null)}>
        <AlertDialogContent className="max-w-[calc(100vw-1rem)] sm:max-w-md max-h-[85vh] overflow-y-auto overscroll-contain">
          <AlertDialogHeader>
            <AlertDialogTitle>¿Registrar la atención?</AlertDialogTitle>
            <AlertDialogDescription>
              Registrarás <b>{confirmarAtender ? fmt(confirmarAtender.cantidad) : ''}</b>{' '}
              {confirmarAtender?.item.unidad} del artículo{' '}
              <b className="font-mono">{confirmarAtender?.item.codigo}</b>{' '}
              {confirmarAtender?.item.descripcion ? `(${confirmarAtender.item.descripcion})` : ''}.
              {confirmarAtender &&
                confirmarAtender.cantidad > pendienteDeItem(confirmarAtender.item) && (
                  <>
                    <br />
                    <br />
                    <span className="font-semibold text-amber-700">
                      Atiendes MÁS de lo requerido (excedente:{' '}
                      {fmt(confirmarAtender.cantidad - pendienteDeItem(confirmarAtender.item))}{' '}
                      {confirmarAtender.item.unidad}): el material quedará COMPLETO.
                    </span>
                  </>
                )}
              <br />
              <br />
              {confirmarAtender?.vencimiento.sin ? (
                <>
                  <b>Sin fecha de vencimiento</b> (producto sin vencimiento — se despacha normal).
                  <br />
                  <br />
                </>
              ) : confirmarAtender?.vencimiento.fecha ? (
                <>
                  Vence: <b>{confirmarAtender.vencimiento.fecha}</b>.
                  <br />
                  <br />
                </>
              ) : null}
              Pendiente después:{' '}
              <b>
                {confirmarAtender
                  ? fmt(Math.max(pendienteDeItem(confirmarAtender.item) - confirmarAtender.cantidad, 0))
                  : ''}{' '}
                {confirmarAtender?.item.unidad}
              </b>
              . Esta acción suma a lo ya atendido y se registra con tu usuario.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancelar</AlertDialogCancel>
            <AlertDialogAction
              onClick={ejecutarAtender}
              className="bg-gradient-to-r from-violet-500 to-purple-600 hover:from-violet-600 hover:to-purple-700 text-white"
            >
              Sí, atender
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* ── Edición supervisada (2026-11-12, paridad con la RQ) ── */}
      {ral && editarAbierto && (
        <RalEditarDialog
          open={editarAbierto}
          onOpenChange={setEditarAbierto}
          ral={ral}
          items={items}
          onGuardada={() => {
            void cargar()
          }}
          onSincronizada={(ralNuevo, itemsNuevos) => {
            // Reversa dentro del editor: sincroniza ral+items con la vista.
            setRal(ralNuevo)
            setItems(itemsNuevos)
          }}
        />
      )}

      {/* ── Confirmación de REVERTIR ── */}
      <AlertDialog open={!!confirmarRevertir} onOpenChange={(o) => !o && setConfirmarRevertir(null)}>
        <AlertDialogContent className="max-w-[calc(100vw-1rem)] sm:max-w-md">
          <AlertDialogHeader>
            <AlertDialogTitle>¿Revertir la atención?</AlertDialogTitle>
            <AlertDialogDescription>
              Se devolverá <b>{confirmarRevertir ? fmt(confirmarRevertir.cantidad) : ''}</b> a pendiente
              del artículo <b className="font-mono">{confirmarRevertir?.item.codigo}</b>. Úsalo solo si
              la atención se registró por error.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancelar</AlertDialogCancel>
            <AlertDialogAction onClick={ejecutarRevertir} className="bg-amber-500 hover:bg-amber-600 text-white">
              Revertir
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
