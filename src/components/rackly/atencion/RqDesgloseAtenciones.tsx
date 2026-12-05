'use client'

/**
 * RACKLY — Desglosable SOLO LECTURA de las atenciones de un artículo.
 *
 * Feature (solicitud del usuario, módulo Atención): debajo de cada material
 * en el detalle de la RQ, «Ver atenciones (N)» despliega CADA atención del
 * ledger rq_atencion_tomas con su fecha/hora Lima, cantidad con signo
 * (negativa = REVERSA), usuario, origen, ubicación y turno.
 *
 * SOLO VISUAL: sin botones ni acciones — atender/revertir siguen en su lugar
 * (RqDetalle). Los datos los carga el padre (cache por ítem, refresco tras
 * atender/revertir); este componente solo renderiza filas ya ordenadas
 * cronológicamente por listarTomasDeItem.
 */
import { Loader2 } from 'lucide-react'
import { turnoDeToma } from '@/lib/rackly/atencion-tablero'
import { fechaHoraLima } from '@/lib/rackly/formato'
import type { TomaLedger } from '@/lib/rackly/rq-atencion'

function fmt(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toLocaleString('es-PE', { maximumFractionDigits: 3 })
}

export function RqDesgloseAtenciones({
  tomas,
  cargando,
}: {
  /** Filas del ledger del ítem (null = aún sin cargar). */
  tomas: TomaLedger[] | null
  cargando: boolean
}) {
  if (cargando) {
    return (
      <div className="flex items-center gap-2 py-2 text-[11px] text-slate-400">
        <Loader2 className="h-3.5 w-3.5 animate-spin" /> Cargando atenciones…
      </div>
    )
  }
  if (!tomas || tomas.length === 0) {
    return <p className="py-1 text-[11px] text-slate-400">Este artículo aún no registra atenciones.</p>
  }
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[520px] text-[11px]">
        <thead>
          <tr className="text-left text-slate-400">
            <th className="py-1 pr-2 font-semibold">Fecha</th>
            <th className="py-1 pr-2 font-semibold">Hora</th>
            <th className="py-1 pr-2 font-semibold text-right">Cantidad</th>
            <th className="py-1 pr-2 font-semibold">Atendió</th>
            <th className="py-1 pr-2 font-semibold">Origen</th>
            <th className="py-1 pr-2 font-semibold">Ubicación</th>
            <th className="py-1 font-semibold">Turno</th>
          </tr>
        </thead>
        <tbody>
          {tomas.map((t) => {
            const { fecha, hora } = fechaHoraLima(t.fecha)
            const esReversa = t.origen === 'reversa' || t.cantidad < 0
            const turno = turnoDeToma({ turno: t.turno, creadoEn: t.fecha })
            return (
              <tr key={t.id} className="border-t border-slate-100 text-slate-600">
                <td className="py-1 pr-2 whitespace-nowrap">{fecha}</td>
                <td className="py-1 pr-2 whitespace-nowrap">{hora}</td>
                <td className={`py-1 pr-2 text-right font-bold whitespace-nowrap ${esReversa ? 'text-amber-600' : 'text-slate-700'}`}>
                  {fmt(t.cantidad)}
                  {esReversa && (
                    <span
                      className="ml-1.5 inline-flex items-center rounded border border-amber-200 bg-amber-50 px-1 py-0 text-[9px] font-semibold text-amber-700"
                      title="Atención revertida (devolución del material)"
                    >
                      REVERSA
                    </span>
                  )}
                </td>
                <td className="py-1 pr-2 max-w-[130px] truncate" title={t.usuarioNombre}>
                  {t.usuarioNombre || '—'}
                </td>
                <td className="py-1 pr-2 capitalize">{t.origen}</td>
                <td className="py-1 pr-2 max-w-[180px] truncate" title={t.ubicacion}>
                  {t.ubicacion || '—'}
                </td>
                <td className="py-1">{turno || '—'}</td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}
