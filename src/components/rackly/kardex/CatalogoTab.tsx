'use client'

import { useState, useRef } from 'react'
import {
  fetchCatalogo,
  parseCatalogoText,
  parseCatalogoExcelRows,
  mergeCatalogo,
  clearCatalogo,
  ultimoReRegistro,
  type CatalogoItem,
  type ParseStats,
  type ProgresoMerge,
} from '@/lib/rackly/catalogo'
import { podarAnclaPisoSiSinUso } from '@/lib/piso/api'
import { exigirActualizadas, exigirBorradas } from '@/lib/rackly/eliminacion-honesta'
import { useAuth } from '@/hooks/useAuth'
import { dataClient } from '@/lib/supabase/client'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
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
import { Badge } from '@/components/ui/badge'
import { toast } from 'sonner'
import {
  Upload, Trash2, ClipboardList, Plus, Pencil, X, Check, Loader2, FileSpreadsheet,
} from 'lucide-react'
import { puede } from '@/lib/rackly/permisos'
import { mensajeError } from '@/lib/rackly/errores'

export function CatalogoTab() {
  const { perfil } = useAuth()
  // Permisos granulares del CUADRO (rol + overrides por usuario, espejo BD):
  // crear (agregar/importar), editar (modificar) y eliminar, por separado.
  const puedeCrearCatalogo = puede(perfil, 'catalogo.crear')
  const puedeEditarCatalogo = puede(perfil, 'catalogo.editar')
  const puedeEliminarCatalogo = puede(perfil, 'catalogo.eliminar')
  const [text, setText] = useState('')
  const [catalogo, setCatalogo] = useState<CatalogoItem[]>([])
  const [loaded, setLoaded] = useState(false)

  // Add/Edit individual
  const [showAdd, setShowAdd] = useState(false)
  const [editItem, setEditItem] = useState<CatalogoItem | null>(null)
  const [formCodigo, setFormCodigo] = useState('')
  const [formUn, setFormUn] = useState('')
  const [formDesc, setFormDesc] = useState('')
  const [formSBM, setFormSBM] = useState('')
  const [formBusy, setFormBusy] = useState(false)
  const [deleteTarget, setDeleteTarget] = useState<string | null>(null)
  const [searchQuery, setSearchQuery] = useState('')
  const [excelBusy, setExcelBusy] = useState(false)
  // Task 16 — progreso de la carga masiva: el botón muestra "Lote 2/5…" y el
  // usuario VE que avanza (antes solo un spinner callado = "se cortó").
  const [progreso, setProgreso] = useState<ProgresoMerge | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)

  async function loadCatalogo() {
    try {
      const data = await fetchCatalogo()
      setCatalogo(data)
      setLoaded(true)
    } catch (err: unknown) {
      const message = mensajeError(err)
      toast.error('Error al cargar catálogo', { description: message })
    }
  }

  // Task 16 — resumen truthful del merge para el toast: el usuario ve el
  // destino de TODAS las filas (cargadas / duplicadas / ignoradas) y el corte
  // silencioso deja de ser posible.
  function descripcionResumen(items: number, stats: ParseStats, res: { cargados: number; errores: string[] }): string {
    const duplicadas = Math.max(0, items - res.cargados - res.errores.length)
    const partes = [`Archivo: ${items + stats.ignoradas} filas (${stats.ignoradas} ignoradas sin datos válidos)`]
    if (duplicadas > 0) partes.push(`${duplicadas} duplicada(s) en el archivo`)
    return partes.join(' · ')
  }

  async function handleImport() {
    if (!text.trim()) {
      toast.error('Pega los datos primero')
      return
    }
    const stats: ParseStats = { leidas: 0, validas: 0, ignoradas: 0 }
    const items = parseCatalogoText(text, stats)
    if (items.length === 0) {
      toast.error('No se encontraron datos válidos')
      return
    }
    setExcelBusy(true)
    setProgreso(null)
    try {
      // Merge por lotes con dedupe: reporta el conteo REAL cargado y las filas con problema
      const res = await mergeCatalogo(items, setProgreso, perfil?.id ?? null)
      setCatalogo(res.catalogo)
      setText('')
      avisoAutoReparacion()
      if (res.errores.length > 0) {
        toast.warning(`Cargados ${res.cargados} ítem(s) con ${res.errores.length} con problema`, {
          description: res.errores.slice(0, 5).join('\n'),
          duration: 10000,
        })
      } else {
        toast.success(`${res.cargados} ítem(s) importados`, {
          description: descripcionResumen(items.length, stats, res),
          duration: 6000,
        })
      }
    } catch (err: unknown) {
      const message = mensajeError(err)
      toast.error('Error al importar', { description: message })
    } finally {
      setExcelBusy(false)
      setProgreso(null)
    }
  }

  async function handleExcelUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (!file) return
    setExcelBusy(true)
    setProgreso(null)
    try {
      const XLSX = await import('xlsx')
      const buffer = await file.arrayBuffer()
      const wb = XLSX.read(buffer, { type: 'array' })
      const ws = wb.Sheets[wb.SheetNames[0]]
      const rows = XLSX.utils.sheet_to_json(ws) as Record<string, unknown>[]
      if (rows.length === 0) {
        toast.error('El archivo está vacío')
        return
      }
      const stats: ParseStats = { leidas: 0, validas: 0, ignoradas: 0 }
      const items = parseCatalogoExcelRows(rows, stats)
      if (items.length === 0) {
        toast.error('No se encontraron columnas válidas (CÓDIGO, DESCRIPCIÓN, UN, STOCK BIG MAGIC)')
        return
      }
      const res = await mergeCatalogo(items, setProgreso, perfil?.id ?? null)
      setCatalogo(res.catalogo)
      avisoAutoReparacion()
      if (res.errores.length > 0) {
        toast.warning(`Cargados ${res.cargados} ítem(s) con ${res.errores.length} con problema`, {
          description: res.errores.slice(0, 5).join('\n'),
          duration: 10000,
        })
      } else {
        toast.success(`${res.cargados} ítem(s) importados desde Excel`, {
          description: descripcionResumen(items.length, stats, res),
          duration: 6000,
        })
      }
    } catch (err: unknown) {
      const message = mensajeError(err)
      toast.error('Error al procesar Excel', { description: message })
    } finally {
      setExcelBusy(false)
      setProgreso(null)
      if (fileInputRef.current) fileInputRef.current.value = ''
    }
  }

  async function handleClear() {
    if (!confirm('¿Eliminar todo el catálogo?')) return
    try {
      const data = await clearCatalogo(perfil?.id ?? null)
      setCatalogo(data)
      toast.success('Catálogo eliminado')
      avisoAutoReparacion()
    } catch (err: unknown) {
      const message = mensajeError(err)
      toast.error('Error al eliminar', { description: message })
    }
  }

  // Auditoría 2026-11-06: si la operación (importar/vaciar) dejó fuera códigos
  // con stock físico real, la auto-reparación los re-registró — se avisa.
  function avisoAutoReparacion() {
    const rr = ultimoReRegistro()
    if (rr.registrados > 0) {
      toast.info(
        `Auto-reparación: ${rr.registrados} código(s) con stock físico re-registrados`,
        {
          description: `Tenían stock en almacén y no estaban en el catálogo: ${rr.codigos.slice(0, 5).join(', ')}${rr.codigos.length > 5 ? '…' : ''}`,
          duration: 10000,
        },
      )
    }
  }

  function openAdd() {
    setFormCodigo('')
    setFormUn('')
    setFormDesc('')
    setFormSBM('')
    setShowAdd(true)
  }

  function openEdit(item: CatalogoItem) {
    setFormCodigo(item.codigo)
    setFormUn(item.un)
    setFormDesc(item.descripcion)
    setFormSBM(item.stock_big_magic ? String(item.stock_big_magic) : '')
    setEditItem(item)
  }

  async function doSave() {
    if (!puedeEditarCatalogo) { toast.error('No tienes permisos para modificar el catálogo'); return }
    if (!formCodigo.trim() || !formUn.trim() || !formDesc.trim()) {
      toast.error('Completa todos los campos')
      return
    }
    setFormBusy(true)
    try {
      // Auditoría 2026-12-18: revisar el error — si esta lectura falla,
      // existingSBM=0 mandaba un código existente a la rama INSERT (23505
      // engañoso) o sobreescribía stock_big_magic con 0.
      const { data: sbmData, error: errSbm } = await dataClient
        .from('catalogo')
        .select('stock_big_magic')
        .eq('codigo', formCodigo.trim().toUpperCase())
        .maybeSingle()
      if (errSbm) throw errSbm

      const existingSBM = (sbmData as Record<string, unknown>)?.stock_big_magic ?? 0

      if (editItem) {
        // Update — HONESTIDAD (auditoría 2026-11-01): la RLS de UPDATE filtra
        // en silencio (0 filas = «Ítem actualizado» mentiroso). Se piden las
        // filas de vuelta y se verifica el efecto real.
        const { data, error } = await dataClient
          .from('catalogo')
          .update({
            codigo: formCodigo.trim().toUpperCase(),
            un: formUn.trim(),
            descripcion: formDesc.trim(),
            stock_big_magic: formSBM ? parseFloat(formSBM) || 0 : existingSBM,
            updated_at: new Date().toISOString(),
          })
          .eq('codigo', editItem.codigo)
          .select('codigo')
        if (error) throw error
        exigirActualizadas(
          data,
          1,
          'El ítem NO se actualizó: tu rol no permite editar el catálogo (o el código ya no existe). Recarga la lista.'
        )
        toast.success('Ítem actualizado')
      } else if (sbmData) {
        // El código YA existía (la lectura de arriba lo confirmó): esto es una
        // edición, no un alta — un upsert aquí ejecutaba la rama UPDATE bajo la
        // política de UPDATE, que para un rol sin catalogo.editar filtraba en
        // silencio (0 filas) y la app celebraba «Ítem agregado» sin cambiar
        // NADA. Ruta honesta: update verificado con exigirActualizadas.
        const { data, error } = await dataClient
          .from('catalogo')
          .update({
            codigo: formCodigo.trim().toUpperCase(),
            un: formUn.trim(),
            descripcion: formDesc.trim(),
            stock_big_magic: formSBM ? parseFloat(formSBM) || 0 : existingSBM,
            updated_at: new Date().toISOString(),
          })
          .eq('codigo', formCodigo.trim().toUpperCase())
          .select('codigo')
        if (error) throw error
        exigirActualizadas(
          data,
          1,
          'El ítem NO se modificó: el código ya existe y tu rol no permite editar el catálogo. Recarga la lista.'
        )
        toast.success('Ítem actualizado (el código ya existía)')
      } else {
        // Insert puro: la RLS de INSERT rechaza CON ERROR (WITH CHECK) —
        // nunca filtra en silencio; la carrera 23505 (otro usuario insertó
        // el mismo código) la vuelve amigable mensajeError.
        const { error } = await dataClient
          .from('catalogo')
          .insert({
            codigo: formCodigo.trim().toUpperCase(),
            un: formUn.trim(),
            descripcion: formDesc.trim(),
            stock_big_magic: formSBM ? parseFloat(formSBM) || 0 : 0,
            updated_at: new Date().toISOString(),
          })
        if (error) throw error
        toast.success('Ítem agregado')
      }
      // Task 15 — catálogo único: NO se replica a piso_bloques (Piso lee en
      // vivo esta tabla; el ancla se garantiza al usar el artículo).
      const data = await fetchCatalogo()
      setCatalogo(data)
      setShowAdd(false)
      setEditItem(null)
    } catch (err: unknown) {
      const message = mensajeError(err)
      toast.error(editItem ? 'Error al actualizar' : 'Error al agregar', { description: message })
    } finally {
      setFormBusy(false)
    }
  }

  async function doDelete() {
    if (!puedeEliminarCatalogo) { toast.error('No tienes permisos para eliminar del catálogo'); return }
    if (!deleteTarget) return
    setFormBusy(true)
    try {
      // HONESTIDAD (auditoría 2026-11-01): la RLS de DELETE filtra en
      // silencio — sin verificación, un rol sin catalogo.eliminar veía
      // «Ítem eliminado» con la fila viva, y encima se podaba el ancla de
      // Piso como si el borrado hubiera ocurrido (efecto cruzado).
      const { data: borradas, error } = await dataClient
        .from('catalogo')
        .delete()
        .eq('codigo', deleteTarget)
        .select('codigo')
      if (error) throw error
      exigirBorradas(
        borradas,
        1,
        'El ítem NO se eliminó: tu rol no permite borrar del catálogo (o ya fue eliminado por otro usuario). Recarga la lista.'
      )
      // Task 15 — catálogo único: podar el ancla de piso SOLO si quedó sin
      // movimientos (FK-safe; si tiene historial se conserva como respaldo).
      await podarAnclaPisoSiSinUso(deleteTarget)
      const data = await fetchCatalogo()
      setCatalogo(data)
      setDeleteTarget(null)
      toast.success('Ítem eliminado')
    } catch (err: unknown) {
      const message = mensajeError(err)
      toast.error('Error al eliminar', { description: message })
    } finally {
      setFormBusy(false)
    }
  }

  const filtered = searchQuery.trim()
    ? catalogo.filter(
        (i) =>
          i.codigo.toUpperCase().includes(searchQuery.toUpperCase()) ||
          i.descripcion.toUpperCase().includes(searchQuery.toUpperCase())
      )
    : catalogo

  if (!loaded) {
    return (
      <div className="space-y-4">
        <Button onClick={loadCatalogo}>
          <ClipboardList className="h-4 w-4 mr-2" />
          Cargar catálogo
        </Button>
      </div>
    )
  }

  return (
    <div className="space-y-4">
      {/* Búsqueda y acciones */}
      <div className="flex flex-col sm:flex-row gap-2">
        <div className="flex-1 relative">
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Buscar en catálogo..."
            className="w-full h-9 rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-sm transition-colors placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          />
        </div>
        <div className="flex gap-2">
          {puedeCrearCatalogo && (
            <Button onClick={openAdd} size="sm" className="gap-1.5 bg-green-600 hover:bg-green-700 text-white">
              <Plus className="h-4 w-4" /> Agregar
            </Button>
          )}
          {perfil?.rol === 'admin' && (
            <Button variant="destructive" size="sm" onClick={handleClear} className="gap-1.5">
              <Trash2 className="h-4 w-4" /> Limpiar
            </Button>
          )}
        </div>
      </div>

      {/* Subir archivo Excel */}
      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <p className="text-xs font-medium text-muted-foreground">
            Importar catálogo desde Excel (.xlsx)
          </p>
          <p className="text-[10px] text-muted-foreground">Columnas: CÓDIGO, DESCRIPCIÓN, UN, STOCK BIG MAGIC</p>
        </div>
        <div className="flex gap-2">
          <input
            ref={fileInputRef}
            type="file"
            accept=".xlsx,.xls,.csv"
            className="hidden"
            onChange={handleExcelUpload}
          />
          <Button
            onClick={() => fileInputRef.current?.click()}
            size="sm"
            variant="outline"
            disabled={excelBusy || !puedeCrearCatalogo}
            className="gap-1.5 border-dashed"
          >
            {excelBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileSpreadsheet className="h-4 w-4" />}
            {excelBusy
              ? progreso
                ? `Lote ${progreso.lote}/${progreso.totalLotes}…`
                : 'Procesando...'
              : 'Subir Excel'}
          </Button>
        </div>
      </div>

      {/* Importar desde texto (alternativa) */}
      <details className="group">
        <summary className="text-xs text-muted-foreground cursor-pointer hover:text-foreground transition-colors">
          Importar desde texto (pega datos TSV/CSV)
        </summary>
        <div className="space-y-2 mt-2">
          <Textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={"Código\tUN\tDescripción\tStock BM\nABC123\tKG\tProducto\t100"}
            rows={3}
            className="text-xs"
          />
          <Button onClick={handleImport} size="sm" variant="outline" className="gap-1.5" disabled={!puedeCrearCatalogo || excelBusy}>
            {excelBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
            {excelBusy ? 'Importando…' : 'Importar texto'}
          </Button>
        </div>
      </details>

      {/* Tabla de catálogo */}
      <div className="overflow-x-auto">
        <Table className="min-w-[550px]">
          <TableHeader>
            <TableRow>
              <TableHead className="w-12">#</TableHead>
              <TableHead>Código</TableHead>
              <TableHead className="hidden sm:table-cell">UN</TableHead>
              <TableHead>Descripción</TableHead>
              <TableHead className="w-24 text-right hidden sm:table-cell">Stock BM</TableHead>
              <TableHead className="w-20 text-right">Acciones</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {filtered.map((item, i) => (
              <TableRow key={item.codigo}>
                <TableCell className="text-muted-foreground">{i + 1}</TableCell>
                <TableCell className="font-mono font-medium">{item.codigo}</TableCell>
                <TableCell className="hidden sm:table-cell"><Badge variant="secondary">{item.un}</Badge></TableCell>
                <TableCell className="max-w-[200px] truncate min-w-0">{item.descripcion}</TableCell>
                <TableCell className="text-right font-mono text-xs hidden sm:table-cell">{item.stock_big_magic > 0 ? item.stock_big_magic : '—'}</TableCell>
                <TableCell className="text-right">
                  <div className="flex justify-end gap-1">
                    {puedeEditarCatalogo && (
                      <Button size="icon" variant="ghost" onClick={() => openEdit(item)} title="Editar">
                        <Pencil className="h-3.5 w-3.5" />
                      </Button>
                    )}
                    {puedeEliminarCatalogo && (
                      <Button size="icon" variant="ghost" onClick={() => setDeleteTarget(item.codigo)} title="Eliminar">
                        <Trash2 className="h-3.5 w-3.5 text-red-500" />
                      </Button>
                    )}
                  </div>
                </TableCell>
              </TableRow>
            ))}
            {filtered.length === 0 && (
              <TableRow>
                <TableCell colSpan={6} className="text-center text-muted-foreground py-8">
                  {searchQuery ? 'Sin resultados' : 'El catálogo está vacío'}
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </div>
      <p className="text-xs text-muted-foreground">
        Total: {filtered.length} de {catalogo.length} ítem(s)
      </p>

      {/* Diálogo Agregar/Editar */}
      <AlertDialog open={showAdd || !!editItem} onOpenChange={(open) => { if (!open) { setShowAdd(false); setEditItem(null) } }}>
        <AlertDialogContent className="max-w-[calc(100vw-1rem)] sm:max-w-md max-h-[85vh] flex flex-col overflow-hidden">
          <AlertDialogHeader className="shrink-0">
            <AlertDialogTitle>{editItem ? 'Editar ítem' : 'Agregar ítem'}</AlertDialogTitle>
            <AlertDialogDescription>
              {editItem ? 'Modifica los datos del ítem.' : 'Completa los datos del nuevo ítem.'}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="space-y-3 py-2 flex-1 min-h-0 overflow-y-auto overscroll-contain">
            <div className="space-y-1">
              <Label className="text-xs">Código *</Label>
              <Input
                value={formCodigo}
                onChange={(e) => setFormCodigo(e.target.value)}
                placeholder="ABC123"
                className="h-9 font-mono"
                disabled={!!editItem}
              />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1">
                <Label className="text-xs">UN *</Label>
                <Input value={formUn} onChange={(e) => setFormUn(e.target.value)} placeholder="KG" className="h-9" />
              </div>
              <div className="space-y-1">
                <Label className="text-xs">Stock Big Magic</Label>
                <Input type="number" step="any" min="0" value={formSBM} onChange={(e) => setFormSBM(e.target.value)} placeholder="0" className="h-9" />
              </div>
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Descripción *</Label>
              <Input value={formDesc} onChange={(e) => setFormDesc(e.target.value)} placeholder="Descripción del producto" className="h-9" />
            </div>
          </div>
          <AlertDialogFooter className="shrink-0">
            <AlertDialogCancel>Cancelar</AlertDialogCancel>
            <Button onClick={doSave} disabled={formBusy} className="gap-1.5">
              {formBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}
              {editItem ? 'Guardar' : 'Agregar'}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Diálogo de eliminar */}
      <AlertDialog open={!!deleteTarget} onOpenChange={() => setDeleteTarget(null)}>
        <AlertDialogContent className="max-w-[calc(100vw-1rem)] sm:max-w-md max-h-[85vh] flex flex-col overflow-hidden">
          <AlertDialogHeader className="shrink-0">
            <AlertDialogTitle>Eliminar ítem</AlertDialogTitle>
            <AlertDialogDescription>
              ¿Eliminar <strong className="font-mono">{deleteTarget}</strong> del catálogo? Esta acción no se puede deshacer.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter className="shrink-0">
            <AlertDialogCancel>Cancelar</AlertDialogCancel>
            <AlertDialogAction onClick={doDelete}>Eliminar</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
