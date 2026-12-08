'use client'

/**
 * RACKLY — Desglosable de las atenciones de un artículo.
 *
 * Feature (solicitud del usuario, módulo Atención): debajo de cada material
 * en el detalle de la RQ, «Ver atenciones (N)» despliega CADA atención del
 * ledger rq_atencion_tomas con su fecha/hora Lima, cantidad con signo
 * (negativa = REVERSA), usuario, origen, ubicación y turno.
 *
 * 2026-12-07: columna «Revisado» — check INFORMATIVO de auditoría (el
 * supervisor marca que YA REVISÓ esa atención). No cambia cantidades ni
 * saldos; la escritura va por rq_toma_marcar_revisada (guard de roles).
 * El check se PONE y se QUITA (toggle libre, pedido del almacén)…
 * PERO 2026-12-07 (2ª pasada): cuando el ítem ya está confirmado en BIG
 * MAGIC el apartado se CONGELA (ni marcar ni desmarcar — la BD rechaza con
 * REVISADO_BLOQUEADO); una reversa total del ítem re-abre el apartado.
 * Quien no tiene permiso ve el estado (✓/—) pero sin poder marcarlo.
 *
 * Los datos los carga el padre (cache por ítem, refresco tras
 * atender/revertir); el toggle lo maneja el padre también (optimista +
 * reconciliación con la BD).
 */
import { Check, Loader2, Lock } from 'lucide-react'
import { turnoDeToma } from '@/lib/rackly/atencion-tablero'
import { fechaHoraLima } from '@/lib/rackly/formato'
import type { TomaLedger } from '@/lib/rackly/rq-atencion'

function fmt(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toLocaleString('es-PE', { maximumFractionDigits: 3 })
}

export function RqDesgloseAtenciones({
  tomas,
  cargando,
  puedeRevisar = false,
  alMarcarRevisada,
  marcandoId = null,
  bloqueadoPorBigMagic = false,
}: {
  /** Filas del ledger del ítem (null = aún sin cargar). */
  tomas: TomaLedger[] | null
  cargando: boolean
  /** ¿El perfil puede MARCAR el check? (admin/almacenero/supervisores —
   *  la BD lo revalida en la RPC). Sin permiso el estado es de solo lectura. */
  puedeRevisar?: boolean
  /** Toggle del check (el padre hace la llamada RPC + estado optimista). */
  alMarcarRevisada?: (toma: TomaLedger, nuevo: boolean) => void
  /** Id de la toma en tránsito (spinner en su botón). */
  marcandoId?: string | null
  /** 2026-12-07 (2ª pasada): el ítem ya está confirmado en BIG MAGIC →
   *  el apartado «Revisado» queda CONGELADO (ni marcar ni desmarcar;
   *  la RPC lo revalida con REVISADO_BLOQUEADO). */
  bloqueadoPorBigMagic?: boolean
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
      <table className="w-full min-w-[640px] text-[11px]">
        <thead>
          <tr className="text-left text-slate-400">
            <th className="py-1 pr-2 font-semibold">Fecha</th>
            <th className="py-1 pr-2 font-semibold">Hora</th>
            <th className="py-1 pr-2 font-semibold text-right">Cantidad</th>
            <th className="py-1 pr-2 font-semibold">Atendió</th>
            <th className="py-1 pr-2 font-semibold">Origen</th>
            <th className="py-1 pr-2 font-semibold">Ubicación</th>
            <th className="py-1 pr-2 font-semibold">Turno</th>
            <th className="py-1 pr-2 font-semibold">Vencimiento</th>
            <th className="py-1 font-semibold">Revisado</th>
          </tr>
        </thead>
        <tbody>
          {tomas.map((t) => {
            const { fecha, hora } = fechaHoraLima(t.fecha)
            const esReversa = t.origen === 'reversa' || t.cantidad < 0
            const turno = turnoDeToma({ turno: t.turno, creadoEn: t.fecha })
            const marcando = marcandoId === t.id
            const { fecha: fRev, hora: hRev } = t.revisadoEn
              ? fechaHoraLima(t.revisadoEn)
              : { fecha: '', hora: '' }
            const titleRev = bloqueadoPorBigMagic
              ? t.revisado
                ? `Revisado por ${t.revisadoPor || '—'}${fRev ? ` · ${fRev} ${hRev}` : ''} — BLOQUEADO: el artículo ya está confirmado en Big Magic (el check no se puede cambiar; una reversa total re-abre el apartado)`
                : 'BLOQUEADO: el artículo ya está confirmado en Big Magic — el check «Revisado» no se puede marcar ni desmarcar'
              : t.revisado
                ? puedeRevisar && alMarcarRevisada
                  ? `Revisado por ${t.revisadoPor || '—'}${fRev ? ` · ${fRev} ${hRev}` : ''} — clic para QUITAR la marca (solo informativo)`
                  : `Revisado por ${t.revisadoPor || '—'}${fRev ? ` · ${fRev} ${hRev}` : ''} (solo informativo)`
                : puedeRevisar
                  ? 'Marcar como revisado (solo informativo — no cambia cantidades)'
                  : 'Pendiente de revisión (solo almacenero/supervisores/admin pueden marcarlo)'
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
                <td className="py-1 pr-2">{turno || '—'}</td>
                {/* v11 (2026-12-08): la decisión de vencimiento de ESTA
                    atención — cada línea conserva la suya (atender el mismo
                    artículo en 2 tramos con fechas distintas ya no pierde la
                    primera). Históricos sin decisión propia no muestran nada:
                    el badge del ítem sigue siendo la referencia. */}
                <td className="py-1 pr-2 whitespace-nowrap">
                  {t.sinVencimiento ? (
                    <span
                      className="inline-flex items-center rounded border border-slate-300 px-1 py-0 text-[9px] font-semibold text-slate-600"
                      title="Esta atención se despachó sin fecha de vencimiento"
                    >
                      Sin vencimiento
                    </span>
                  ) : t.fechaVencimiento ? (
                    <span
                      className="inline-flex items-center rounded border border-amber-200 bg-amber-50 px-1 py-0 text-[9px] font-semibold text-amber-700"
                      title="Fecha de vencimiento registrada en esta atención"
                    >
                      Vence: {t.fechaVencimiento}
                    </span>
                  ) : null}
                </td>
                <td className="py-1" title={titleRev}>
                  {t.revisado ? (
                    puedeRevisar && alMarcarRevisada && !bloqueadoPorBigMagic ? (
                      // 2026-12-07 (pedido del almacén): el check se PONE y se
                      // QUITA — el badge es clickeable para desmarcar. La RPC
                      // rq_toma_marcar_revisada(p_revisado=false) limpia el
                      // check (revisado_por/en = vacío) sin tocar cantidades.
                      // (2ª pasada: SOLO mientras el ítem NO esté en Big Magic.)
                      <button
                        type="button"
                        disabled={marcando}
                        aria-label="Quitar la marca de revisado"
                        className="inline-flex items-center gap-1 rounded border border-emerald-200 bg-emerald-50 px-1 py-0 text-[9px] font-semibold text-emerald-700 hover:border-rose-300 hover:bg-rose-50 hover:text-rose-700 disabled:opacity-50"
                        onClick={() => alMarcarRevisada(t, false)}
                      >
                        {marcando ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : (
                          <>
                            <Check className="h-3 w-3" /> {t.revisadoPor || 'SÍ'}
                          </>
                        )}
                      </button>
                    ) : (
                      <span className="inline-flex items-center gap-1 rounded border border-emerald-200 bg-emerald-50 px-1 py-0 text-[9px] font-semibold text-emerald-700">
                        <Check className="h-3 w-3" /> {t.revisadoPor || 'SÍ'}
                      </span>
                    )
                  ) : puedeRevisar && alMarcarRevisada && !bloqueadoPorBigMagic ? (
                    <button
                      type="button"
                      disabled={marcando}
                      aria-label="Marcar como revisado"
                      className="inline-flex h-[18px] w-[18px] items-center justify-center rounded border border-slate-300 bg-white text-transparent hover:border-emerald-400 hover:bg-emerald-50 disabled:opacity-50"
                      onClick={() => alMarcarRevisada(t, true)}
                    >
                      {marcando ? (
                        <Loader2 className="h-3 w-3 animate-spin text-slate-400" />
                      ) : (
                        <Check className="h-3 w-3" />
                      )}
                    </button>
                  ) : bloqueadoPorBigMagic ? (
                    // 2ª pasada: congelado por Big Magic — candado en vez del botón.
                    <Lock className="h-3 w-3 text-slate-400" />
                  ) : (
                    <span className="text-slate-300">—</span>
                  )}
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}
