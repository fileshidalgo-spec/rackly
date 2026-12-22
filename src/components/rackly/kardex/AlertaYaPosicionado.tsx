'use client'

/**
 * RACKLY — Alerta «YA POSICIONADO» (Racks > Ocupación, pedido 2026-12-22
 * aprobado con bosquejo download/bosquejo_alerta_duplicado_racks.html).
 *
 * Al escanear un rótulo cuyo QR ya tiene un ingreso ACTIVO sin salida en
 * otra ubicación, este modal pregunta si se TRANSFIERE (salida allá +
 * ingreso aquí — el operario completa el registro normal después) o se
 * cancela. La detección vive en ingreso-qr.ts (evaluarDuplicadoQR) y la
 * escritura reutiliza addMovimiento (RPC registrar_movimiento_kardex)
 * desde OcupacionTab — este componente es SOLO presentación.
 */
import { AlertTriangle, ArrowDown, Loader2, ScanLine, X } from 'lucide-react'
import { createPortal } from 'react-dom'

import type { AlertaDuplicadoQR } from '@/lib/rackly/ingreso-qr'

const fmt = (n: number): string => n.toLocaleString('es-PE')

export type AlertaYaPosicionadoProps = {
  alerta: AlertaDuplicadoQR
  codigo: string
  lote: string
  descripcion: string
  un: string
  /** Etiqueta de la posición donde el operario está ingresando (destino). */
  destinoEtiqueta: string
  /** true mientras la salida en origen se registra (spinner + botones off). */
  busy: boolean
  onTransferir: () => void
  onCancelar: () => void
  onRegistrarIgual: () => void
}

export function AlertaYaPosicionado({
  alerta,
  codigo,
  lote,
  descripcion,
  un,
  destinoEtiqueta,
  busy,
  onTransferir,
  onCancelar,
  onRegistrarIgual,
}: AlertaYaPosicionadoProps) {
  const principal = alerta.origenes[0]
  const otras = alerta.origenes.slice(1)

  // PORTAL a document.body (reporte 2026-12-22): montado inline, la alerta
  // quedaba atrapada en el contexto de apilamiento de sus ancestros (CardContent
  // con transition/escala) y los Dialog de Radix — cámara LectorQR incluida —
  // la tapaban aunque su z-[70] fuera mayor: el operario tenía que cerrar las
  // ventanas de encima antes de verla. Desde el body compite en el contexto
  // raíz y su z-[70] supera el z-50 de los portales de Radix, sea cual sea el
  // orden de montaje o los transforms de los ancestros.
  if (typeof document === 'undefined') return null
  return createPortal(
    <div
      className="fixed inset-0 z-[70] flex items-start sm:items-center justify-center overflow-y-auto bg-black/70 backdrop-blur-sm p-3 sm:p-6"
      role="alertdialog"
      aria-modal="true"
      aria-label="Artículo ya posicionado en otra ubicación"
    >
      <div className="w-full max-w-md my-auto rounded-2xl border-2 border-amber-500/70 bg-slate-900 shadow-2xl shadow-amber-900/30">
        <div className="px-5 pt-5 pb-3">
          <h3 className="flex items-center gap-2 text-amber-400 font-bold text-base leading-snug">
            <AlertTriangle className="h-5 w-5 shrink-0" />
            Artículo ya posicionado en otra ubicación
          </h3>
          <p className="mt-2 text-[13px] text-amber-100/80 leading-relaxed">
            El QR escaneado <span className="font-semibold text-white">{codigo}{lote ? ` · lote ${lote}` : ''}</span> ya
            tiene un ingreso ACTIVO sin salida registrada. Si lo registras aquí igualmente, el stock quedará contado{' '}
            <span className="font-semibold text-white">dos veces</span>.
          </p>
          {descripcion && (
            <p className="mt-1 text-[12px] text-slate-400 truncate" title={descripcion}>{descripcion}</p>
          )}
        </div>

        {/* ── Origen: donde el saldo sigue vivo ── */}
        <div className="px-5 pb-1">
          <div className="rounded-xl border border-red-500/60 bg-slate-800/80 px-4 py-3">
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="font-extrabold text-red-300 text-[15px] tracking-wide">{principal.etiqueta}</div>
                <div className="text-[11px] text-slate-400 mt-0.5">
                  {principal.fechaEnvio || principal.ultimoIngreso}
                  {' · '}{principal.usuarioEnvio || principal.usuarioIngreso || '—'}
                </div>
                {otras.length > 0 && (
                  <div className="text-[11px] text-slate-500 mt-0.5">
                    El propio rótulo también tiene saldo en: {otras.map(o => o.etiqueta).join(', ')}
                  </div>
                )}
              </div>
              <div className="text-right shrink-0">
                <div className="font-extrabold text-white text-[15px]">{fmt(principal.saldoActual)} {un}</div>
                <div className="text-[11px] text-slate-400">saldo activo</div>
              </div>
            </div>
          </div>
        </div>

        <div className="text-center text-amber-400 text-sm font-semibold py-1">¿Transferir a tu posición?</div>

        {/* ── Destino: donde está ingresando ── */}
        <div className="px-5 pb-2">
          <div className="rounded-xl border border-emerald-500/60 bg-slate-800/80 px-4 py-3 flex items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="font-extrabold text-emerald-300 text-[15px] tracking-wide">{destinoEtiqueta}</div>
              <div className="text-[11px] text-slate-400 mt-0.5">tu ubicación actual</div>
            </div>
            <div className="text-right shrink-0">
              <div className="font-extrabold text-white text-[15px]">+{fmt(principal.cantidadTransferir)} {un}</div>
              <div className="text-[11px] text-slate-400">salen del origen</div>
            </div>
          </div>
        </div>

        {alerta.contexto.length > 0 && (
          <p className="px-5 pt-1 pb-2 text-[11px] text-slate-500 leading-relaxed">
            El mismo lote aparece además en otras {alerta.contexto.length} ubicación(es) ({alerta.contexto.map(c => c.etiqueta).join(', ')}) —
            son palets distintos: no se tocan en esta operación.
          </p>
        )}

        {/* ── Acciones ── */}
        <div className="px-5 pb-2 pt-1 flex flex-col gap-2">
          <button
            type="button"
            onClick={onTransferir}
            disabled={busy}
            className="w-full h-11 rounded-lg font-bold text-sm bg-emerald-600 hover:bg-emerald-500 text-white disabled:opacity-60 disabled:cursor-not-allowed flex items-center justify-center gap-2"
          >
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <ArrowDown className="h-4 w-4" />}
            {busy ? 'Transfiriendo…' : 'Sí, transferir (salida allá + ingreso aquí)'}
          </button>
          <button
            type="button"
            onClick={onCancelar}
            disabled={busy}
            className="w-full h-11 rounded-lg font-semibold text-sm bg-slate-700 hover:bg-slate-600 text-slate-100 disabled:opacity-60 flex items-center justify-center gap-2"
          >
            <X className="h-4 w-4" />
            Cancelar (no registrar nada)
          </button>
        </div>
        <div className="px-5 pb-4 pt-1 text-center">
          <button
            type="button"
            onClick={onRegistrarIgual}
            disabled={busy}
            className="text-[12px] text-amber-500/80 underline underline-offset-2 hover:text-amber-400 disabled:opacity-50 inline-flex items-center gap-1"
          >
            <ScanLine className="h-3.5 w-3.5" />
            Registrar aquí de todos modos (quedará duplicado)
          </button>
        </div>
      </div>
    </div>,
    document.body,
  )
}
