'use client'

/**
 * RACKLY — Atención · Diálogo del «Exportar Excel» del dashboard
 * (reporte de 5 hojas: RQs · Materiales · Salidas · Resumen · Dashboard).
 *
 * 2026-12-02 (pedido del almacén): se puede elegir el RANGO de fechas y
 * el TURNO de la información a descargar — antes el botón bajaba TODO el
 * histórico. El recorte lo hace filtrarDatosReporte (puro): RQs por su
 * fecha + turno e ítems/tomas reducidos a esas RQs, para que las 5 hojas
 * sigan cuadrando entre sí.
 *
 * Defaults: del 1.º del mes a HOY, ambos turnos (la ventana típica de
 * revisión); se amplía o cierra a gusto.
 */

import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { Download, FileSpreadsheet, Loader2 } from 'lucide-react'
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
import { cargarReporteAtencion, filtrarDatosReporte, type DatosReporte } from '@/lib/rackly/atencion-reporte'
import { exportarExcelAtencion } from '@/lib/rackly/atencion-excel'
import { mensajeError } from '@/lib/rackly/errores'

function hoyISO(): string {
  const d = new Date()
  const mm = String(d.getMonth() + 1).padStart(2, '0')
  const dd = String(d.getDate()).padStart(2, '0')
  return `${d.getFullYear()}-${mm}-${dd}`
}

function primeroDelMesISO(): string {
  const d = new Date()
  const mm = String(d.getMonth() + 1).padStart(2, '0')
  return `${d.getFullYear()}-${mm}-01`
}

export function ExportarExcelDialog({
  open,
  onOpenChange,
}: {
  open: boolean
  onOpenChange: (o: boolean) => void
}) {
  const [desde, setDesde] = useState(primeroDelMesISO())
  const [hasta, setHasta] = useState(hoyISO())
  const [t1, setT1] = useState(true)
  const [t2, setT2] = useState(true)
  const [generando, setGenerando] = useState(false)

  // Re-abrir con defaults frescos (mes en curso, ambos turnos)
  useEffect(() => {
    if (open) {
      setDesde(primeroDelMesISO())
      setHasta(hoyISO())
      setT1(true)
      setT2(true)
    }
  }, [open])

  async function exportar() {
    if (generando) return
    if (desde > hasta) {
      toast.error('Rango inválido', { description: 'La fecha DESDE es mayor que HASTA.' })
      return
    }
    const turnos = [...(t1 ? ['T1'] : []), ...(t2 ? ['T2'] : [])]
    if (turnos.length === 0) {
      toast.error('Sin turnos', { description: 'Marca al menos un turno (T1 o T2) para exportar.' })
      return
    }
    setGenerando(true)
    try {
      const todo: DatosReporte = await cargarReporteAtencion(5000)
      const recorte = filtrarDatosReporte(todo, { desde, hasta, turnos })
      if (recorte.rqs.length === 0) {
        toast.info('No hay RQs en ese rango', {
          description: `${desde} al ${hasta} · turnos ${turnos.join(' + ')} — prueba ampliando el rango o marcando el otro turno.`,
        })
        return
      }
      const nombre = await exportarExcelAtencion(recorte)
      toast.success(`Excel descargado: ${nombre}`, {
        description: `${recorte.rqs.length} RQ(s) · ${recorte.items.length} material(es) · ${recorte.tomas.length} salida(s) · ${desde} al ${hasta} · turnos ${turnos.join(' + ')}`,
      })
      onOpenChange(false)
    } catch (err: unknown) {
      const message = mensajeError(err)
      toast.error('No se pudo generar el Excel', { description: message })
    } finally {
      setGenerando(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !generando && onOpenChange(o)}>
      <DialogContent className="max-w-[calc(100vw-1rem)] sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Download className="h-4 w-4 text-teal-600" />
            Exportar Excel de Atención
          </DialogTitle>
          <DialogDescription>
            El reporte completo (RQs · Materiales · Salidas · Resumen
            artículo · Dashboard) recortado al rango de fechas y turno que
            elijas — con los vencimientos por producto capturados en la
            atención.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-2">
            <label className="block space-y-1">
              <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">Desde</span>
              <Input
                type="date"
                className="h-9"
                value={desde}
                max={hasta}
                onChange={(e) => setDesde(e.target.value)}
              />
            </label>
            <label className="block space-y-1">
              <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">Hasta</span>
              <Input
                type="date"
                className="h-9"
                value={hasta}
                min={desde}
                onChange={(e) => setHasta(e.target.value)}
              />
            </label>
          </div>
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
                T1 (07:20–19:20)
              </label>
              <label className="flex items-center gap-2 text-sm text-slate-700">
                <input
                  type="checkbox"
                  className="h-4 w-4 accent-teal-600"
                  checked={t2}
                  onChange={(e) => setT2(e.target.checked)}
                />
                T2 (19:21–07:19)
              </label>
            </div>
          </div>
          <p className="text-[11px] text-slate-500 rounded-lg border border-slate-100 bg-slate-50 p-2">
            El filtro usa la FECHA y el TURNO de cada RQ (históricos sin
            turno del sistema usan el de la hoja física); los materiales y
            salidas bajan solo de las RQs del rango, para que las hojas
            cuadren entre sí.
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
