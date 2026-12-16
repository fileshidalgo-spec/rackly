'use client'

/**
 * RACKLY — Chip del estado de REVISIÓN DE TURNO de una RQ (2026-12-16).
 *
 * Pedido del almacén (módulo Atención): indicador al costado del botón
 * Big Magic (lista y detalle) que muestra la revisión del procedimiento
 * por el turno siguiente:
 *  · VERDE  — todas las líneas del ledger tienen su revisión (rev = total).
 *  · AMARILLO — falta alguna revisión (pendiente o parcial, con N/M).
 *  · No se muestra cuando la RQ aún no tiene atenciones (sin_tomas).
 * El COLOR lo decide la función pura estadoRevisionTurno() en rq-atencion.ts
 * — única fuente compartida por lista y detalle (mismo patrón que Big Magic).
 * Informativo: NO es clickeable y no dispara acciones (el check por línea se
 * marca desde el desglose).
 */
import { Check } from 'lucide-react'
import { estadoRevisionTurno } from '@/lib/rackly/rq-atencion'

export type ResumenRevision = { total: number; rev: number }

export function ChipRevisionTurno({
  resumen,
  compacto = false,
}: {
  /** {total, rev} de las tomas de la RQ (fetch: contarRevisionTurnoPorRqs). */
  resumen: ResumenRevision | undefined
  /** true en la cabecera del detalle (un poco más grande). */
  compacto?: boolean
}) {
  const modo = resumen ? estadoRevisionTurno(resumen) : 'sin_tomas'
  if (modo === 'sin_tomas') return null
  const { total, rev } = resumen as ResumenRevision
  const alt = compacto ? 'h-8 px-2.5 text-xs' : 'h-8 px-2 text-[11px]'
  const title =
    modo === 'total'
      ? `Todas las atenciones (${total}/${total}) revisadas por el turno siguiente — check «Revisado» del desglose`
      : `Revisión de turno pendiente: ${rev} de ${total} atenciones revisadas — se pone VERDE cuando el turno siguiente revise todas (check «Revisado» del desglose)`
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full font-semibold ${alt} ${
        modo === 'total'
          ? 'bg-emerald-100 text-emerald-800 border border-emerald-300'
          : 'bg-amber-100 text-amber-800 border border-amber-300'
      }`}
      title={title}
    >
      {modo === 'total' ? (
        <>
          <Check className="h-3.5 w-3.5" /> Revisado
        </>
      ) : (
        <>
          Revisión {rev}/{total}
        </>
      )}
    </span>
  )
}
