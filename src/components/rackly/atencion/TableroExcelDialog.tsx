'use client'

/**
 * RACKLY — Atención · Diálogo del TABLERO por línea (Excel, 2026-11-12).
 *
 * Pedido del usuario con imagen: la presentación actual es una tabla
 * dinámica con filtros FECHA + TURNO y columnas LINEA | PRODUCTO | sku |
 * DESCRIPCION | Suma de CANTIDAD. Este diálogo elige rango + turnos y
 * genera el libro con ESE formato (construirTablero + exportarExcelTablero).
 *
 * 2026-12-02 (pedido del almacén): UNA sola FECHA + TURNOS T1/T2 — se
 * quitó el rango desde/hasta. Formato del Excel EXACTO al archivo modelo
 * del usuario (LINEA · PRODUCTO · CODIGO · DESCRIPCIÓN · CANTIDAD, grupos
 * combinados, sin total general).
 *
 * Semántica del filtro (2026-12-16, CIERRE DE ALMACÉN «Big Magic»):
 *   · FECHA  = FECHA DE ALMACÉN de la salida (la que cierra el almacenero;
 *     un RQ de hace 3 días despachado HOY se cuenta HOY). El dialog abre
 *     con la FECHA DE ALMACÉN VIGENTE de la jornada (auditoría 2026-12-16:
 *     abría con el reloj del calendario — cuando la jornada sigue con la
 *     fecha de ayer, el tablero parecía vacío o incompleto).
 *   · TURNO  = turno OPERATIVO de la salida (lo fija el cierre de la
 *     jornada); históricos sin dato → el registrado o derivado de la hora.
 */

import { useEffect, useState } from 'react'
import { hoyLimaISO as hoyISO } from '@/lib/rackly/formato'
import { toast } from 'sonner'
import { BarChart3, FileSpreadsheet, Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { cargarReporteAtencion } from '@/lib/rackly/atencion-reporte'
import { construirTablero } from '@/lib/rackly/atencion-tablero'
import { obtenerFechaOperativa } from '@/lib/rackly/cierre-almacen'
import { cargarSalidasRalTablero } from '@/lib/rackly/ral'
import { exportarExcelTablero } from '@/lib/rackly/atencion-excel'
import { mensajeError } from '@/lib/rackly/errores'


export function TableroExcelDialog({
  open,
  onOpenChange,
}: {
  open: boolean
  onOpenChange: (o: boolean) => void
}) {
  // 2026-12-16 (auditoría): el tablero se rige por la FECHA DE ALMACÉN, así
  // que el default es la jornada VIGENTE (la cerrada por el almacenero) —
  // no el reloj del calendario. Sin cierre (o si la RPC falla) cae a hoy Lima.
  const [fecha, setFecha] = useState('')
  const [t1, setT1] = useState(true)
  const [t2, setT2] = useState(true)
  const [generando, setGenerando] = useState(false)

  // Re-abrir con defaults frescos (fecha de almacén vigente, ambos turnos)
  useEffect(() => {
    if (open) {
      obtenerFechaOperativa().then(setFecha).catch(() => setFecha(hoyISO()))
      setT1(true)
      setT2(true)
    }
  }, [open])

  async function exportar() {
    if (generando) return
    const turnos = [...(t1 ? ['T1'] : []), ...(t2 ? ['T2'] : [])]
    if (!fecha) {
      toast.error('Sin fecha de almacén', {
        description: 'No se pudo resolver la fecha de la jornada — escoge una fecha para exportar.',
      })
      return
    }
    if (turnos.length === 0) {
      toast.error('Sin turnos', { description: 'Marca al menos un turno (T1 o T2) para exportar.' })
      return
    }
    setGenerando(true)
    try {
      // 2026-12-08: las salidas de los RAL viajan junto a las de las RQ
      // (el tablero las reporta como «Materiales auxiliares»).
      // forzar: la exportación para gerencia SIEMPRE re-descarga (jamás
      // sirve el cache de 60 s del dashboard).
      const [datos, salidasRal] = await Promise.all([
        cargarReporteAtencion(5000, { forzar: true }),
        cargarSalidasRalTablero(),
      ])
      const tablero = construirTablero({ ...datos, salidasRal }, { desde: fecha, hasta: fecha, turnos })
      if (tablero.tomasEnRango === 0) {
        toast.info('No hay salidas en esa fecha', {
          description: `${fecha} · turnos ${turnos.join(' + ')} — prueba el otro turno.`,
        })
        return
      }
      const nombre = await exportarExcelTablero({
        fecha,
        turnos,
        filas: tablero.filas,
        filasPorRq: tablero.filasPorRq,
      })
      toast.success(`Excel descargado: ${nombre}`, {
        description: `${tablero.filas.length} fila(s) · ${tablero.filasPorRq.length} doc×código · ${tablero.tomasEnRango} salida(s) netas · ${salidasRal.length} salida(s) de RAL · ${fecha} · turnos ${turnos.join(' + ')}`,
      })
      onOpenChange(false)
    } catch (err: unknown) {
      const message = mensajeError(err)
      toast.error('No se pudo generar el tablero', { description: message })
    } finally {
      setGenerando(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !generando && onOpenChange(o)}>
      <DialogContent className="max-w-[calc(100vw-1rem)] sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <BarChart3 className="h-4 w-4 text-teal-600" />
            Tablero de atenciones por línea
          </DialogTitle>
          <DialogDescription>
            Excel de tu tabla dinámica: LINEA · PRODUCTO · OP · CODIGO ·
            DESCRIPCIÓN · CANTIDAD con los grupos combinados. 2026-12-07:
            cada fila es de UNA OP (orden de producción) — el mismo código
            para OPs distintas va en filas separadas, NUNCA se suman RQs de
            OPs distintas (salidas netas del almacén, reversas descontadas),
            sin total general. Solo incluye los artículos con check de
            confirmación en BIG MAGIC. 2026-12-21: bajo cada SKU va la fila
            «Atendió: …» (quiénes lo atendieron — RQs y RAL).
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <label className="block space-y-1">
            <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">Fecha de almacén (jornada vigente)</span>
            <Input
              type="date"
              className="h-9"
              value={fecha}
              onChange={(e) => setFecha(e.target.value)}
            />
          </label>
          <div className="space-y-1.5">
            <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">Turnos</span>
            <div className="flex gap-4">
              <label className="flex items-center gap-2 text-sm text-slate-700">
                <input
                  type="checkbox"
                  className="h-4 w-4 accent-teal-600"
                  checked={t1}
                  onChange={(e) => setT1(e.target.checked)}
                />
                T1 (07:45–19:45)
              </label>
              <label className="flex items-center gap-2 text-sm text-slate-700">
                <input
                  type="checkbox"
                  className="h-4 w-4 accent-teal-600"
                  checked={t2}
                  onChange={(e) => setT2(e.target.checked)}
                />
                T2 (19:45–07:44)
              </label>
            </div>
          </div>
          <p className="text-[11px] text-slate-500 rounded-lg border border-slate-100 bg-slate-50 p-2">
            Abre con la FECHA DE ALMACÉN de la jornada vigente (la que cierra el
            almacenero — no el reloj ni la fecha del RQ) y filtra por el TURNO
            OPERATIVO de cada salida. Las líneas se agrupan con
            la lista oficial (Línea 1–20 · Materiales auxiliares · Jarabe);
            los datos son el NETO real del ledger (reversas descontadas) y
            SOLO los artículos confirmados en Big Magic (check por artículo).
            Cada fila lleva su OP para cuadrar contra el ERP — si un código
            salió para varias OPs verás una fila por OP (las cantidades ya no
            se mezclan entre RQs).
          </p>
        </div>
        <DialogFooter className="gap-2 sm:gap-0">
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={generando}>
            Cancelar
          </Button>
          <Button
            className="gap-1.5 bg-gradient-to-r from-teal-500 to-cyan-600 text-white hover:from-teal-600 hover:to-cyan-700"
            disabled={generando}
            onClick={() => void exportar()}
          >
            {generando ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileSpreadsheet className="h-4 w-4" />}
            Exportar Excel
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
