'use client'

/**
 * RACKLY — Módulo Recepción (independiente).
 *
 * Registro de recepción de mercadería/documentos con:
 *   · Formulario de registro (usuario tomado de la sesión) con 2 vías:
 *     foto de guía (OCR) o manual; ambas con "Dividir en paletas".
 *   · Listado AGRUPADO POR GUÍA: UNA fila por documento con todos sus
 *     artículos dentro (expandible); estado y borrado del documento completo.
 *   · Impresión de rótulos agrupada por guía (un solo trabajo).
 *   · Cambio de estado inline (autor o admin/supervisores).
 *   · Eliminación (solo admin/supervisores, misma política que Racks).
 *
 * Aislamiento: solo usa su tabla `recepcion_registros` vía
 * src/lib/rackly/modulos.ts. No toca Racks ni Piso.
 */

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { hoyLimaISO as hoyISO, ayerLimaISO as ayerISO } from '@/lib/rackly/formato'
import { useAuth } from '@/hooks/useAuth'
import { useRegistrosRealtime, type MotivoRealtime } from '@/hooks/useRegistrosRealtime'
import { puede } from '@/lib/rackly/permisos'
import { observacionesContextoRq } from '@/lib/rackly/devolucion-rq'
import { DevolucionFotoForm } from '@/components/rackly/recepcion/DevolucionFotoForm'
import { fetchCatalogo } from '@/lib/rackly/catalogo'
import { agruparGuias, avisosDePaletas, expandirEnFilas, faltanProveedor, filasAItems, obsSinMarcaPaleta, tarjetasIdenticasDePaletas, type GuiaAgrupada } from '@/lib/rackly/recepcion-filas'
import { GuiaFotoForm, type GuiaRegistradaInfo } from '@/components/rackly/recepcion/GuiaFotoForm'
import {
  RecepcionItemsEditor,
  itemVacio,
  itemsValidos,
  type ItemRecepcion,
} from '@/components/rackly/recepcion/RecepcionItemsEditor'
import {
  ImprimirRotulosDialog,
  filasARotulos,
  rotulosDesdeFilas,
  type RotuloAImprimir,
} from '@/components/rackly/recepcion/ImprimirRotulosDialog'
import type { EncabezadoRotulo } from '@/lib/rackly/zebra'
import { exportarGuiaExcel } from '@/lib/rackly/guia-excel'
import {
  exportarRangoExcel,
  filtrarPorTurnos,
} from '@/lib/rackly/recepcion-excel-rango'
import type { TurnoRecepcion } from '@/lib/rackly/turno'
import {
  listarRecepciones,
  listarRecepcionesGuias,
  listarRecepcionesPorDocumento,
  listarRecepcionesRango,
  crearRecepciones,
  guardarEdicionGuia,
  cambiarEstadoGuia,
  eliminarGuia,
  marcarGuiaRecepcionada,
  abrirFotoGuia,
  urlFirmadaGuia,
  ESTADOS_RECEPCION,
  TIPOS_DOCUMENTO_RECEPCION,
  TIPOS_DOCUMENTO_DEVOLUCION,
  TIPO_RECEPCION,
  type RefDocumentoRecepcion,
  type RegistroRecepcion,
} from '@/lib/rackly/modulos'
import { useLoteUuidSync } from '@/lib/rackly/recepcion-idempotencia'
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
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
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
  PackageCheck,
  Plus,
  Search,
  RefreshCw,
  Trash2,
  Loader2,
  Inbox,
  Camera,
  PencilLine,
  ExternalLink,
  Printer,
  FileSpreadsheet,
  ChevronDown,
  ChevronRight,
  X,
  Check,
  CheckCircle2,
  Undo2,
  CalendarDays,
} from 'lucide-react'
import { mensajeError, codigoControladoDe, ERR_CANCELADO, ERR_DUPLICADO, ERR_ELIMINAR_BLOQUEADO } from '@/lib/rackly/errores'

const PAGE_SIZE = 50

/** Las 2 vías de registro del módulo (independientes entre sí). */
type ModoRegistro = 'foto' | 'manual'

/**
 * Las DOS PESTAÑAS del módulo (devoluciones de línea, 2026-10-31):
 *   · 'guias'       → recepción de guías (la original).
 *   · 'devoluciones' → DEVOLUCIONES DE LÍNEA: misma mecánica (foto OCR +
 *     manual, paletas, rótulos con QR, estados, Excel, edición) sobre
 *     SU PROPIO listado — la separación vive en recepcion_registros.
 *     tipo_recepcion: cada pestaña lista SOLO su tipo.
 */
type SeccionRecepcion = 'guias' | 'devoluciones'

function tipoDeSeccion(s: SeccionRecepcion): string {
  return s === 'devoluciones' ? TIPO_RECEPCION.DEVOLUCION : TIPO_RECEPCION.GUIA
}

const ESTADO_CLASE: Record<string, string> = {
  Pendiente: 'bg-amber-50 text-amber-700 border-amber-200',
  // Auto-estatus al imprimir (2026-10): la impresión de rótulos la asigna sola.
  Recepcionado: 'bg-violet-50 text-violet-700 border-violet-200',
  Recibido: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  Observado: 'bg-rose-50 text-rose-700 border-rose-200',
}


/** Primer día del mes en curso (default «Desde» del Excel por rango). */
function inicioDeMesISO(): string {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`
}

export function RecepcionModule() {
  const { perfil } = useAuth()
  // Permisos granulares del CUADRO (rol + overrides, espejo de la BD:
  // políticas RESTRICTIVE + guard de edición)
  const puedeEliminar = puede(perfil, 'recepcion.eliminar')
  const puedeCrearRecepcion = puede(perfil, 'recepcion.crear')
  const puedeEditarRecepcion = puede(perfil, 'recepcion.editar')
  const puedeCambiarEstado = useCallback(
    (reg: RegistroRecepcion) => puedeEliminar || reg.usuarioId === perfil?.id,
    [puedeEliminar, perfil?.id]
  )

  const [filas, setFilas] = useState<RegistroRecepcion[]>([])
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(false)
  const [busqueda, setBusqueda] = useState('')
  const [estadoFiltro, setEstadoFiltro] = useState('todos')
  // MEJORA 2026-12-21 (pedido 1.1): rango POR FECHA para no cargar el
  // histórico completo (~18.6K filas-artículo, hoy 50 de 18544). Sin selección
  // explícita el listado arranca DESDE UN DÍA ANTERIOR a la fecha actual
  // (Lima) — fechaDesde se inicializa con ayerLimaISO() y fechaHasta vacío
  // (= hasta hoy). «Historial completo» quita el límite a propósito.
  const [verTodoHistorial, setVerTodoHistorial] = useState(false)
  const [fechaDesde, setFechaDesde] = useState(() => ayerISO())
  const [fechaHasta, setFechaHasta] = useState('')
  // MEJORA 2026-12-21 (pedido 1.1 revisado): carga POR GUÍAS — el total y la
  // paginación cuentan GUÍAS (50 guías completas por página, cada una con
  // todas sus filas dentro). modoGuias=false solo en el respaldo por filas.
  const [guiasCargadas, setGuiasCargadas] = useState(0)
  const [modoGuias, setModoGuias] = useState(true)
  // El ÚNICO filtro de fechas vive en un diálogo (rango o una fecha sola).
  const [filtroFechasAbierto, setFiltroFechasAbierto] = useState(false)
  // Aviso de respaldo UNA sola vez: el polling repetiría el toast cada 8 s.
  const fallbackAvisadoRef = useRef(false)
  const [offset, setOffset] = useState(0)
  const [saving, setSaving] = useState(false)
  /** R6: id de la guía cuyo cambio de estado está en vuelo (anti-carrera). */
  const [estadoEnCurso, setEstadoEnCurso] = useState<string | null>(null)
  // Borrado POR GUÍA: el registro está agrupado por documento y el documento
  // completo entra y sale junto (con confirmación que muestra el conteo).
  const [deleteTarget, setDeleteTarget] = useState<GuiaAgrupada | null>(null)
  // Guías EXPANDIDAS en el registro (chevron → ver sus artículos).
  const [expandidas, setExpandidas] = useState<Set<string>>(new Set())
  function alternarExpansion(clave: string) {
    setExpandidas((prev) => {
      const next = new Set(prev)
      if (next.has(clave)) next.delete(clave)
      else next.add(clave)
      return next
    })
  }
  // Vía de registro activa: foto de guía (OCR) o formulario manual.
  const [modo, setModo] = useState<ModoRegistro>('foto')
  // PESTAÑA activa: guías o devoluciones de línea. `seccionRef` espeja el
  // estado para que `cargar` (callback estable usado por realtime/polling)
  // SIEMPRE filtre por la pestaña vigente sin depender de closures viejas.
  const [seccion, setSeccion] = useState<SeccionRecepcion>('guias')
  const seccionRef = useRef<SeccionRecepcion>('guias')
  const esSeccionDevo = seccion === 'devoluciones'
  const tipoActivo = tipoDeSeccion(seccion)
  function cambiarSeccion(s: SeccionRecepcion) {
    if (s === seccionRef.current) return
    // Sale de una edición en curso: sin guardar (cada pestaña es su mundo).
    if (editando) cancelarEdicion()
    setSeccion(s)
    seccionRef.current = s
    setUltimaRegistrada(null)
    setExpandidas(new Set())
    // Default del documento del formulario manual POR PESTAÑA ('Requisición
    // de devolución' = el formato físico AJEPER de las devoluciones).
    setFDoc(s === 'devoluciones' ? 'Requisición de devolución' : 'Guia')
    // Contexto del RQ de devolución (vía manual): limpiar al cambiar de pestaña.
    setFOp('')
    setFLinea('')
    cargar(0, true)
  }
  // Modal de impresión de rótulos (Zebra ZT411). Se abre SOLO tras REGISTRAR
  // (la carga ya validada y guardada en la BD): automáticamente al guardar
  // (instantánea `guardados`) o con el botón de reimpresión de una fila ya
  // registrada en la lista. Nunca con datos sin registrar.
  const [rotulosOpen, setRotulosOpen] = useState(false)
  // Impresión AGRUPADA POR GUÍA: un click en cualquier fila de una guía
  // abre el modal con TODOS sus artículos (copias por artículo, un solo
  // trabajo de impresión). `cargandoGuia` evita dobles clicks mientras
  // se consulta la BD.
  const [cargandoGuia, setCargandoGuia] = useState(false)
  // Exportación a EXCEL por guía: guarda la CLAVE de la guía en curso (un
  // archivo a la vez; el botón de ESA guía muestra el spinner mientras se
  // trae la guía completa de la BD y se genera el libro).
  const [exportando, setExportando] = useState<string | null>(null)
  // Exportación a EXCEL POR RANGO (pedido 2026-11-11): un libro con TODOS
  // los documentos del rango de fechas seleccionado y SOLO los turnos
  // marcados. Defaults: mes en curso, ambos turnos.
  const [rangoOpen, setRangoOpen] = useState(false)
  const [rangoDesde, setRangoDesde] = useState(inicioDeMesISO())
  const [rangoHasta, setRangoHasta] = useState(hoyISO())
  const [rangoT1, setRangoT1] = useState(true)
  const [rangoT2, setRangoT2] = useState(true)
  const [rangoGenerando, setRangoGenerando] = useState(false)
  const [guardados, setGuardados] = useState<{
    rotulos: RotuloAImprimir[]
    encabezado: EncabezadoRotulo
    /** M-2: identidad de la guía impresa → al imprimir se marca 'Recepcionado'. */
    ref?: RefDocumentoRecepcion
    nota?: string
  } | null>(null)

  /**
   * BANNER "GUÍA RECIÉN REGISTRADA" (corrección del reporte 2026-10:
   * "estuvieron trabajando con una guía y desapareció"). El listado ordena
   * por FECHA DEL DOCUMENTO y pagina a 50 filas (~2 guías por página): una
   * guía recién registrada con fecha de documento anterior se hunde en las
   * páginas siguientes y PARECE desaparecer. La guía recién guardada queda
   * fijada aquí — con su identidad exacta (guia_id) — hasta que el usuario
   * la descarte, aunque el realtime/paginación la mueva en la lista.
   */
  const [ultimaRegistrada, setUltimaRegistrada] = useState<GuiaRegistradaInfo | null>(null)

  /**
   * EDICIÓN de una guía YA registrada (el usuario pidió poder "revisar" el
   * documento después de registrarlo). Trae TODAS las filas de la guía de la
   * BD al formulario manual (re-ensamblando paletas), y al guardar las
   * sincroniza por id SIN borrar todo (guardarEdicionGuia). null = modo alta.
   */
  const [editando, setEditando] = useState<{
    ids: string[]
    estado: string
    /** M-2: identidad exacta de la guía editada — filas nuevas la heredan. */
    guiaId: string | null
    /** Pestaña del documento editado: las filas NUEVAS heredan su
     *  tipo_recepcion (una devolución editada jamás derrama filas 'guia'). */
    tipoRecepcion: string
    autor: { id: string; nombre: string; correo: string }
    fotoUrl: string
    doc: string
    /** Nº de filas con envíos de Tránsito al abrir la edición (guard de guardado). */
    conEnvios: number
  } | null>(null)
  const [cargandoEdicion, setCargandoEdicion] = useState(false)

  /**
   * Lote de uuid_sync de la ALTA en curso (M-1): estable entre reintentos
   * del mismo formulario; se libera tras un guardado exitoso para que la
   * siguiente guía genere lotes nuevos.
   */
  const loteUuid = useLoteUuidSync()

  /** Cierra el modal y libera la instantánea post-guardado. */
  function cerrarRotulos(open: boolean) {
    setRotulosOpen(open)
    if (!open) setGuardados(null)
  }

  /**
   * AUTO-ESTATUS (pedido 2026-10): al ENVIARSE con éxito el trabajo de
   * impresión, la guía pasa a 'Recepcionado'. Solo sube desde 'Pendiente'
   * (nunca pisa 'Observado' ni retrocede) y por identidad EXACTA (guia_id):
   * jamás marca otra guía. Refresca la lista para reflejar el estado nuevo.
   */
  async function alImprimirRotulos() {
    const ref = guardados?.ref
    if (!ref) return
    const marcadas = await marcarGuiaRecepcionada(ref)
    if (marcadas > 0) {
      toast.success('Guía marcada como Recepcionada automáticamente', {
        description: `${marcadas} fila(s) actualizadas al imprimir los rótulos.`,
      })
      void cargar(0, true)
    }
  }

  /**
   * Trae la guía COMPLETA por su IDENTIDAD EXACTA (M-2: guia_id — jamás
   * cruza filas de otras guías aunque compartan Nº/fecha/proveedor) y abre
   * el modal de rótulos con todos sus artículos (copias por artículo, un
   * solo trabajo de impresión). Solo opera sobre datos YA registrados en
   * la BD: se conserva la regla "imprimir solo lo registrado".
   */
  async function cargarGuiaYAbrirImpresion(ref: RefDocumentoRecepcion, docLabel: string) {
    if (cargandoGuia) return
    setCargandoGuia(true)
    try {
      const filasGuia = await listarRecepcionesPorDocumento(ref)
      // Fallback defensivo: si la consulta viniera vacía (residuo sin
      // guia_id), reintenta por la identidad heredada.
      let vistas = filasGuia
      if (vistas.length === 0 && (ref.guiaId ?? '').trim()) {
        vistas = await listarRecepcionesPorDocumento({ ...ref, guiaId: null })
      }
      if (vistas.length === 0) {
        toast.info('La guía ya no tiene artículos con código', {
          description: 'El código de barras es el identificador del rótulo; completa el código del artículo en el registro para poder imprimirlo.',
        })
        return
      }
      // QR ÚNICO POR RÓTULO: cada rótulo sale con el recepcionId de SU fila
      // (el QR identifica la paleta exacta al escanear).
      const rotulos = rotulosDesdeFilas(vistas)
      if (rotulos.length === 0) {
        toast.info('Esa guía no tiene artículos con código', {
          description: 'El código de barras es el identificador del rótulo; completa el código del artículo en el registro para poder imprimirlo.',
        })
        return
      }
      const primera = vistas[0]
      setGuardados({
        rotulos,
        encabezado: {
          fecha: primera.fecha,
          numeroDocumento: primera.numeroDocumento,
          empresaOrigen: primera.empresaOrigen || primera.proveedor,
          placa: primera.placa,
          registradoPor: primera.usuarioNombre,
        },
        // Identidad EXACTA de la guía impresa: al confirmar la impresión
        // se marca 'Recepcionado' SOLO aquí (nunca otra guía).
        ref: {
          guiaId: primera.guiaId ?? ref.guiaId ?? null,
          tipoDocumento: primera.tipoDocumento,
          numeroDocumento: primera.numeroDocumento,
          fecha: primera.fecha,
          proveedor: primera.proveedor,
        },
        nota: `Reimpresión de la guía completa (${docLabel}): ${rotulos.length} artículo(s) ya registrados en la base de datos. Digita cuántas etiquetas necesitas de cada uno e imprime todo de una vez.`,
      })
      setRotulosOpen(true)
    } catch (err: unknown) {
      const message = mensajeError(err)
      toast.error('No se pudo cargar la guía completa', { description: message })
    } finally {
      setCargandoGuia(false)
    }
  }

  /**
   * Reimpresión de rótulos por GUÍA completa desde cualquier fila de la
   * lista (la página visible puede estar paginada). Delegado en el cargador
   * por identidad exacta M-2.
   */
  async function reimprimirGuia(r: RegistroRecepcion) {
    const doc = r.numeroDocumento ? `${r.tipoDocumento} ${r.numeroDocumento}` : r.tipoDocumento
    await cargarGuiaYAbrirImpresion(
      {
        guiaId: r.guiaId,
        tipoDocumento: r.tipoDocumento,
        numeroDocumento: r.numeroDocumento,
        fecha: r.fecha,
        proveedor: r.proveedor,
      },
      doc
    )
  }

  /** Banner "recién registrada": imprime los rótulos de ESA guía. */
  async function imprimirUltimaRegistrada() {
    const u = ultimaRegistrada
    if (!u) return
    const doc = u.numeroDocumento ? `${u.tipoDocumento} ${u.numeroDocumento}` : u.tipoDocumento
    await cargarGuiaYAbrirImpresion(
      {
        guiaId: u.guiaId,
        tipoDocumento: u.tipoDocumento,
        numeroDocumento: u.numeroDocumento,
        fecha: u.fecha,
        proveedor: u.empresaOrigen,
      },
      doc
    )
  }

  /** Banner "recién registrada": encuentra la guía en la lista al instante
   *  (búsqueda por Nº de documento — o proveedor si no tenía número). */
  function verUltimaEnLista() {
    const u = ultimaRegistrada
    if (!u) return
    const termino = (u.numeroDocumento || u.empresaOrigen || '').trim()
    if (!termino) return
    setBusqueda(termino)
    setEstadoFiltro('todos')
    void cargar(0, true, { busqueda: termino, estado: '' })
  }

  /**
   * Exporta la guía COMPLETA a Excel (pedido del usuario: "que en la guía
   * registrada genere un archivo en excel que se pueda descargar, con toda
   * la información registrada"). Antes de exportar trae TODAS las filas del
   * documento desde la BD: la página visible puede estar paginada y el
   * Excel debe contener TODO el documento, no solo lo ya cargado en memoria.
   */
  async function descargarExcelGuia(g: GuiaAgrupada) {
    if (exportando) return
    setExportando(g.clave)
    try {
      // M-2: por identidad EXACTA (guia_id) — el Excel de ESTA guía, sin
      // mezclar filas de otra que comparta Nº/fecha/proveedor.
      const filasGuia = await listarRecepcionesPorDocumento(g.ref)
      // Fallback defensivo (mismo criterio que la reimpresión): la guía
      // clickeada SIEMPRE exporta aunque la consulta venga vacía.
      const filas = filasGuia.length > 0 ? filasGuia : g.filas
      // H-2: la foto ya no vive en una URL pública — se firma una URL
      // (1 h) solo para este archivo; si falla, el Excel sale sin ella.
      const fotoParaExcel = g.fotoUrl ? await urlFirmadaGuia(g.fotoUrl) : null
      const nombre = await exportarGuiaExcel({
        fecha: g.fecha,
        tipoDocumento: g.tipoDocumento,
        numeroDocumento: g.numeroDocumento,
        empresaOrigen: g.empresaOrigen || g.proveedor,
        proveedor: g.proveedor,
        placa: g.placa,
        fotoUrl: fotoParaExcel ?? '',
        estado: g.estado,
        usuarioNombre: g.usuarioNombre,
        usuarioCorreo: g.usuarioCorreo,
        filas,
        cantidadTotal: filas.reduce((s, f) => s + f.cantidad, 0),
      })
      toast.success(`Excel descargado: ${nombre}`, {
        description: `${filas.length} fila(s) con toda la información registrada (artículos, paletas, lote y fechas).`,
      })
    } catch (err: unknown) {
      const message = mensajeError(err)
      toast.error('No se pudo generar el Excel', { description: message })
    } finally {
      setExportando(null)
    }
  }

  /**
   * Excel CONSOLIDADO por RANGO (pedido 2026-11-11: "un Excel por el rango
   * de fechas que seleccione y por los turnos dentro de esa selección"):
   * trae TODAS las filas del rango (paginado, no solo la página visible),
   * filtra por los turnos marcados (regla de Lima por hora de registro) y
   * genera UN libro Resumen+Artículos. Respeta la PESTAÑA activa (guías ≠
   * devoluciones) — la misma separación del listado.
   */
  async function exportarExcelRango() {
    if (rangoGenerando) return
    if (rangoDesde > rangoHasta) {
      toast.error('Rango inválido', { description: 'La fecha DESDE es mayor que HASTA.' })
      return
    }
    const turnos: TurnoRecepcion[] = [
      ...(rangoT1 ? (['T1'] as const) : []),
      ...(rangoT2 ? (['T2'] as const) : []),
    ]
    if (turnos.length === 0) {
      toast.error('Sin turnos', { description: 'Marca al menos un turno (T1 o T2) para exportar.' })
      return
    }
    setRangoGenerando(true)
    try {
      const filasRango = await listarRecepcionesRango(rangoDesde, rangoHasta, tipoActivo)
      const filasSel = filtrarPorTurnos(filasRango, turnos)
      if (filasSel.length === 0) {
        toast.info('No hay registros en ese rango', {
          description: `${rangoDesde} al ${rangoHasta} · turnos ${turnos.join(' + ')} — prueba ampliando el rango o marcando el otro turno.`,
        })
        return
      }
      const r = await exportarRangoExcel({
        desde: rangoDesde,
        hasta: rangoHasta,
        turnos,
        etiquetaSeccion: esSeccionDevo ? 'Devoluciones de línea' : 'Guías de recepción',
        prefijoArchivo: esSeccionDevo ? 'Devoluciones' : 'Recepcion',
        filas: filasSel,
      })
      toast.success(`Excel descargado: ${r.nombre}`, {
        description: `${r.guias} documento(s) · ${r.filas} fila(s) · ${rangoDesde} al ${rangoHasta} · turnos ${turnos.join(' + ')}`,
      })
      setRangoOpen(false)
    } catch (err: unknown) {
      const message = mensajeError(err)
      toast.error('No se pudo generar el Excel por rango', { description: message })
    } finally {
      setRangoGenerando(false)
    }
  }

  // Formulario manual: encabezado del documento + lista de artículos.
  const [fFecha, setFFecha] = useState(hoyISO())
  const [fDoc, setFDoc] = useState('Guia')
  const [fNumero, setFNumero] = useState('')
  /** Empresa que ENVÍA la guía (ej. AJEPER S. A.) — nivel documento. El
   *  PROVEEDOR del producto se elige por ARTÍCULO en la zona de códigos. */
  const [fEmpresaOrigen, setFEmpresaOrigen] = useState('')
  const [fPlaca, setFPlaca] = useState('')
  const [fObs, setFObs] = useState('')
  // Contexto del RQ de la DEVOLUCIÓN (vía manual, pestaña devoluciones):
  // la misma información de encabezado que extrae la vía foto (Atención) —
  // OP y Línea viajan a las observaciones de cada fila; el SOLICITANTE (el
  // origen de la devolución) vive en fEmpresaOrigen con SU etiqueta propia.
  const [fOp, setFOp] = useState('')
  const [fLinea, setFLinea] = useState('')
  const [items, setItems] = useState<ItemRecepcion[]>([itemVacio()])

  const formRef = useRef<HTMLDivElement>(null)

  /**
   * Reabre una guía registrada para REVISAR/EDITAR: encabezado + artículos
   * (incluidas las paletas de los artículos divididos) vuelven al formulario.
   * Al guardar, los cambios sincronizan por id (sin pérdida de datos) y el
   * modal de rótulos se abre de nuevo para imprimir paleta por paleta.
   */
  async function abrirEdicion(g: GuiaAgrupada) {
    if (cargandoEdicion) return
    setCargandoEdicion(true)
    try {
      // M-2: identidad EXACTA (guia_id dentro de g.ref) — la edición carga
      // SOLO las filas de esta guía, jamás de otra que comparta Nº/fecha.
      const filasGuia = await listarRecepcionesPorDocumento(g.ref)
      const filasCompletas = filasGuia.length > 0 ? filasGuia : g.filas
      const primera = filasCompletas[0]
      if (!primera) return
      // Re-ensambla las filas en items editables (paletas incluidas).
      const itemsGuia = filasAItems(filasCompletas)
      const doc = g.numeroDocumento
        ? `${g.tipoDocumento} ${g.numeroDocumento}`
        : g.tipoDocumento
      setEditando({
        ids: filasCompletas.map((f) => f.id),
        guiaId: g.ref.guiaId ?? primera.guiaId ?? null,
        estado: g.estado || primera.estado || 'Pendiente',
        // Pestaña del documento (guía | devolución): las filas nuevas que
        // agregue la edición heredan SU tipo_recepcion.
        tipoRecepcion: g.tipoRecepcion || primera.tipoRecepcion || TIPO_RECEPCION.GUIA,
        autor: {
          id: primera.usuarioId,
          nombre: primera.usuarioNombre,
          correo: primera.usuarioCorreo,
        },
        fotoUrl: g.fotoUrl || '',
        doc,
        conEnvios: filasCompletas.filter((f) => (f.enviosTransito ?? 0) > 0).length,
      })
      // El editor vive en la vía manual: cámbiala y pre-llena el encabezado.
      setModo('manual')
      setFFecha(primera.fecha || hoyISO())
      setFDoc(primera.tipoDocumento || 'Guia')
      setFNumero(primera.numeroDocumento)
      // Empresa de Origen (legacy: la columna empresa_origen ya trae el
      // backfill; si faltara, el proveedor legacy ES la empresa que envía).
      setFEmpresaOrigen(primera.empresaOrigen || primera.proveedor)
      setFPlaca(g.placa || primera.placa || '')
      setFObs(obsSinMarcaPaleta(primera.observaciones || ''))
      setItems(itemsGuia.map((it) => ({ ...itemVacio(), ...it })))
      // AVISO Tránsito: la guía ya tiene envíos registrados. Se permite
      // abrir/revisar (corregir observaciones, etc.), pero al GUARDAR se
      // exigirá confirmación explícita — bajar cantidades por debajo de lo
      // enviado descuaradría el semáforo de Tránsito.
      const conEnvios = filasCompletas.filter((f) => (f.enviosTransito ?? 0) > 0).length
      toast.info(`Editando ${doc}`, {
        description:
          conEnvios > 0
            ? `ATENCIÓN: ${conEnvios} fila(s) ya fueron transferidas por Tránsito. Al guardar se pedirá confirmación; no bajes cantidades por debajo de lo enviado.`
            : 'Revisa los artículos y cantidades (puedes dividir en paletas) y pulsa "Guardar cambios".',
      })
      setTimeout(() => formRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 60)
    } catch (err: unknown) {
      const message = mensajeError(err)
      toast.error('No se pudo abrir la guía para editar', { description: message })
    } finally {
      setCargandoEdicion(false)
    }
  }

  /** Sale del modo edición y limpia el formulario (sin tocar la BD). */
  function cancelarEdicion() {
    setEditando(null)
    setFNumero('')
    setFEmpresaOrigen('')
    setFPlaca('')
    setFObs('')
    setFOp('')
    setFLinea('')
    setItems([itemVacio()])
  }
  // Guard generacional: si cambian los filtros mientras una carga está en vuelo,
  // la respuesta VIEJA no debe pisar la lista (antes mezclaba filas de dos
  // filtros y el conteo/paginación quedaban incoherentes)
  const cargaGenRef = useRef(0)

  // ── REFRESCO AUTOMÁTICO (realtime + polling) ──
  // offsetRef: ¿dónde está navegando el usuario? Si cargó más páginas
  // ("Cargar más"), NO se le pisa la lista al refrescar: respetar su lectura.
  // filtrosActivosRef: los filtros COMMITADOS en la última carga (no lo que
  // el usuario esté tecleando a medio buscar) para re-refrescar igual.
  const offsetRef = useRef(0)
  const filtrosActivosRef = useRef({ busqueda: '', estado: '', desde: '', hasta: '' })

  // EN VIVO: prueba VISIBLE del auto-refresco. El usuario pidió confirmar
  // que "lo que agrego desde mi celular u otro usuario se vea solo": con la
  // hora de la última actualización y el punto verde se comprueba de un
  // vistazo (realtime + polling de respaldo, sin recargar la página).
  const [enVivoHora, setEnVivoHora] = useState('')
  // Novedades FUERA de la vista actual: si el usuario avanzó con "Cargar
  // más" (offset ≠ 0) el refresco automático NO le pisa la lista (rompería
  // su lectura), pero con un cambio REAL de la BD (evento realtime o vuelta
  // a la pestaña) ahora se le AVISA — antes se saltaba en silencio y
  // parecía que el realtime "no funciona".
  const [nuevosPendientes, setNuevosPendientes] = useState(false)

  const cargar = useCallback(
    async (
      nuevoOffset: number,
      reemplazar: boolean,
      filtros?: { busqueda: string; estado: string; desde?: string; hasta?: string }
    ) => {
      const gen = ++cargaGenRef.current
      setLoading(true)
      try {
        const fBusqueda = filtros?.busqueda ?? busqueda
        const fEstado = filtros ? filtros.estado : estadoFiltro === 'todos' ? '' : estadoFiltro
        const fDesde = (filtros?.desde ?? fechaDesde).trim()
        const fHasta = (filtros?.hasta ?? fechaHasta).trim()
        // FIX auditoría 2026-10-16: COMMITAR SIEMPRE los filtros efectivos.
        // Antes solo se commitaba cuando `filtros` NO venía: al cambiar el
        // select de estado (ruta CON filtros) el ref conservaba el estado
        // VIEJO y el polling/realtime (cada 8 s) re-fetcheaba con el filtro
        // anterior — el filtro se revertía solo ≤8 s después de aplicarlo.
        filtrosActivosRef.current = { busqueda: fBusqueda, estado: fEstado, desde: fDesde, hasta: fHasta }
        // PESTAÑA (seccionRef, no closure): cada listado SOLO trae su tipo —
        // guías ≠ devoluciones de línea (migración tipo_recepcion).
        // MEJORA 2026-12-21 (pedido 1.1 revisado): carga POR GUÍAS vía RPC
        // recepcion_listar_guias — 50 guías COMPLETAS por página (todas sus
        // filas dentro), un round-trip, RLS del usuario. Respaldo honesto si
        // el RPC no estuviera disponible: listado por filas (listarRecepciones)
        // avisando UNA sola vez — la app sigue funcionando igual.
        let filasNuevas: RegistroRecepcion[]
        let totalNuevo: number
        let porGuias = true
        try {
          const r = await listarRecepcionesGuias({
            busqueda: fBusqueda,
            estado: fEstado,
            tipoRecepcion: tipoDeSeccion(seccionRef.current),
            desde: fDesde,
            hasta: fHasta,
            limit: PAGE_SIZE,
            offset: nuevoOffset,
          })
          filasNuevas = r.filas
          totalNuevo = r.total
        } catch (rpcErr: unknown) {
          const r = await listarRecepciones({
            busqueda: fBusqueda,
            estado: fEstado,
            tipoRecepcion: tipoDeSeccion(seccionRef.current),
            desde: fDesde,
            hasta: fHasta,
            limit: PAGE_SIZE,
            offset: nuevoOffset,
          })
          filasNuevas = r.filas
          totalNuevo = r.total
          porGuias = false
          if (!fallbackAvisadoRef.current) {
            fallbackAvisadoRef.current = true
            toast.warning('Carga por guías no disponible', {
              description:
                'Se muestra el listado por filas (modo anterior). Detalle: ' + mensajeError(rpcErr),
            })
          }
        }
        if (gen !== cargaGenRef.current) return // llegó una carga más reciente
        // Conteo POR GUÍAS para el «Cargar más (X de Y guías)»: re-agrupar
        // las filas nuevas (misma clave) — barato (≤50 guías por página).
        const nGuiasPagina = porGuias ? agruparGuias(filasNuevas).length : filasNuevas.length
        setFilas((prev) => (reemplazar ? filasNuevas : [...prev, ...filasNuevas]))
        setTotal(totalNuevo)
        setModoGuias(porGuias)
        if (porGuias) setGuiasCargadas((prev) => (reemplazar ? nGuiasPagina : prev + nGuiasPagina))
        // MEJORA 2026-12-21: si una búsqueda por texto da 0 dentro del rango
        // de fechas, avisar — la guía no «desapareció», está fuera del rango
        // (el default solo trae lo ingresado desde un día antes de hoy).
        if (reemplazar && totalNuevo === 0 && (fDesde || fHasta) && fBusqueda.trim()) {
          toast.info('Sin resultados en el rango de fechas', {
            description:
              'La búsqueda no encontró nada entre las fechas del filtro. Amplía el rango o usa «Historial completo».',
          })
        }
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
        toast.error('Error al cargar recepciones', { description: message })
      } finally {
        if (gen === cargaGenRef.current) setLoading(false)
      }
    },
    [busqueda, estadoFiltro, fechaDesde, fechaHasta]
  )

  /**
   * Refresco en segundo plano (lo dispara el realtime/polling): SOLO cuando
   * el usuario está en la primera página — si ya cargó más filas con "Cargar
   * más", pisarle la lista cada evento le rompería la lectura. En ese caso
   * el botón Buscar/actualizar sigue disponible.
   */
  const recargarLista = useCallback(
    (motivo: MotivoRealtime = 'evento') => {
      if (offsetRef.current !== 0) {
        // Lectura avanzada ("Cargar más"): no pisar la lista. Solo un cambio
        // REAL de la BD (evento del canal o vuelta a la pestaña) levanta el
        // aviso; el tic del polling NO (evita falsas alarmas).
        if (motivo !== 'poll') setNuevosPendientes(true)
        return
      }
      void cargar(0, true, {
        busqueda: filtrosActivosRef.current.busqueda,
        estado: filtrosActivosRef.current.estado,
        desde: filtrosActivosRef.current.desde,
        hasta: filtrosActivosRef.current.hasta,
      })
    },
    [cargar]
  )

  /** Botón del aviso "Hay registros nuevos": recarga con los filtros
   *  COMMITADOS (no con lo que esté a medio teclear en el buscador). */
  function aplicarNuevos() {
    setNuevosPendientes(false)
    void cargar(0, true, {
      busqueda: filtrosActivosRef.current.busqueda,
      estado: filtrosActivosRef.current.estado,
      desde: filtrosActivosRef.current.desde,
      hasta: filtrosActivosRef.current.hasta,
    })
  }

  // Realtime: lo que registra OTRO usuario (o este mismo desde el celular)
  // aparece sin recargar la página.
  useRegistrosRealtime('recepcion_registros', recargarLista)

  useEffect(() => {
    // Con los filtros COMMITADOS (filtrosActivosRef), NO con lo que el usuario
    // esté tecleando a medio buscar: antes cambiar el filtro de estado
    // aplicaba también la búsqueda no confirmada (filtro fantasma que el
    // realtime heredaba en los refrescos siguientes).
    // MEJORA 2026-12-21 (pedido 1.1): este efecto también REACCIONA a las
    // fechas y al modo historial — el rango se aplica al instante (como el
    // select de estado) y se commita para polling/realtime. Rango invertido
    // (desde > hasta) se rechaza con aviso en vez de mostrar una lista vacía
    // que parece un bug.
    const f = filtrosActivosRef.current
    const d = verTodoHistorial ? '' : fechaDesde
    const h = verTodoHistorial ? '' : fechaHasta
    if (d && h && d > h) {
      toast.error('Rango de fechas inválido', {
        description: 'La fecha DESDE es mayor que HASTA — corrígela para cargar la lista.',
      })
      return
    }
    cargar(0, true, { busqueda: f.busqueda, estado: estadoFiltro === 'todos' ? '' : estadoFiltro, desde: d, hasta: h })
  }, [estadoFiltro, fechaDesde, fechaHasta, verTodoHistorial])

  // Catálogo en cache para el auto-llenado de descripción/unidad al
  // escribir el código (en el editor de artículos).
  useEffect(() => {
    void fetchCatalogo()
  }, [])

  function buscar() {
    cargar(0, true)
  }

  async function handleRegistrar() {
    // Cuadro de permisos: registrar (crear) y editar guías son acciones
    // distintas; la BD también lo aplica (política RESTRICTIVE recepcion).
    if (editando ? !puedeEditarRecepcion : !puedeCrearRecepcion) {
      toast.error(
        'No tienes permiso para ' +
          (editando ? 'editar' : esSeccionDevo ? 'registrar devoluciones' : 'registrar guías')
      )
      return
    }
    const validos = itemsValidos(items)
    if (validos.length === 0) {
      toast.error('Agrega al menos un artículo con código y cantidad mayor a 0')
      return
    }
    if (!perfil) {
      toast.error('Sesión no disponible')
      return
    }
    // PROVEEDOR OBLIGATORIO (igual que Racks): los films (lámina/stretch)
    // exigen su proveedor real — una guía de UNA empresa (ej. AJEPER) puede
    // traer multi-productos de DISTINTOS proveedores y cada uno se registra
    // en SU artículo (zona de códigos).
    const sinProveedor = faltanProveedor(validos)
    if (sinProveedor.length > 0) {
      toast.error('Selecciona el proveedor del artículo', {
        description: `Falta el proveedor (lámina/stretch) de: ${sinProveedor.join(', ')}`,
      })
      return
    }
    setSaving(true)
    try {
      const fecha = fFecha || hoyISO()
      // DIVIDIR: cada artículo dividido en N paletas se expande a N filas
      // (mismo código; cantidad propia; "Paleta i/N" en observaciones).
      const filasGuardar = expandirEnFilas(validos)
      // M-1: lote uuid_sync estable para esta alta (reintentos idempotentes).
      const uuids = loteUuid.paraFilas(filasGuardar.length)
      for (const aviso of avisosDePaletas(validos)) {
        toast.warning('Las paletas no suman el total del artículo', {
          // Texto VERAZ en ambos casos: con UNA sola paleta con cantidad se
          // registra el TOTAL del artículo (no la paleta); con varias, lo
          // digitado en las paletas (o el total si quedó vacío).
          description: `${aviso}. Con UNA sola paleta con cantidad se registra el total del artículo; con varias paletas, lo digitado en ellas.`,
        })
        break // un solo aviso basta
      }

      // ── EDICIÓN de una guía ya registrada: sincroniza POR IDENTIDAD ──
      // Cada fila expandida lleva el filaId de la fila de la BD de la que
      // nació (filasAItems adjuntó las identidades al abrir la edición):
      // quitar/dividir/agregar ya NO cruza contenido entre filas.
      if (editando) {
        // GUARD Tránsito (edición): si la guía ya tiene envíos, exigir
        // confirmación explícita — el historial de Tránsito queda pegado a
        // estas filas (el UPDATE no re-atribuye transito) y bajar cantidades
        // por debajo de lo enviado descuaradría el semáforo.
        if (editando.conEnvios > 0) {
          const ok = window.confirm(
            `Esta guía ya tiene ${editando.conEnvios} fila(s) transferida(s) por Tránsito.\n\n` +
              'Al guardar, el historial de Tránsito sigue pegado a estas filas. Si bajas cantidades por debajo de lo ya enviado, el semáforo de Tránsito quedará descuadrado.\n\n' +
              '¿Guardar los cambios de todos modos?'
          )
          if (!ok) {
            setSaving(false)
            return
          }
        }
        const res = await guardarEdicionGuia(
          editando.ids,
          filasGuardar.map((f, i) => ({
            codigo: f.codigo,
            descripcion: f.descripcion,
            cantidad: f.cantidadNum,
            unidadMedida: f.unidad,
            lote: f.lote,
            fechaProduccion: f.fechaProduccion,
            fechaVencimiento: f.fechaVencimiento,
            proveedor: f.proveedor,
            observaciones: [fObs, f.paleta].filter(Boolean).join(' · '),
            filaId: f.filaId ?? null,
            // M-1 en la EDICIÓN (auditoría 2026-10-30, R2): las filas NUEVAS
            // llevan SU uuid del lote estable (mismo ref que la alta — estable
            // entre reintentos; un fallo de red no duplica). Las filas que
            // actualizan (filaId) no lo necesitan: van por UPDATE.
            uuidSync: f.filaId ? null : uuids[i],
          })),
          {
            fecha,
            tipoDocumento: fDoc,
            numeroDocumento: fNumero,
            empresaOrigen: fEmpresaOrigen,
            // El encabezado ya NO define proveedor: cada fila lleva el de SU
            // artículo. '' = sin herencia (las filas legacy conservan el
            // valor cargado en el editor, que nació de su propia fila).
            proveedor: '',
            placa: fPlaca,
            estado: editando.estado,
            fotoUrl: editando.fotoUrl,
            // M-2: las filas NUEVAS de esta edición heredan la identidad
            // de la guía (siguen unidas a SU documento).
            guiaId: editando.guiaId,
            // Pestaña del documento editado: las filas nuevas heredan SU
            // tipo_recepcion (una devolución no derrama filas 'guia').
            tipoRecepcion: editando.tipoRecepcion,
          },
          editando.autor,
          // Guard de propiedad (bug T173-00004281): la sesión ACTUAL decide
          // qué filas puede borrar el RLS — no el autor original de la guía.
          perfil?.id
        )
        toast.success(
          `Guía actualizada: ${res.actualizadas} fila(s) actualizada(s) · ${res.insertadas} nueva(s) · ${res.eliminadas} quitada(s)`
        )
        // Misma regla que al registrar: el modal de rótulos se abre con la
        // instantánea recién guardada (ahora incluye las paletas) para
        // configurar copias e imprimir de una vez.
        // QR ÚNICO POR RÓTULO: re-lee la guía guardada para que cada rótulo
        // lleve el recepcionId de SU fila; respaldo = instantánea del editor.
        let rotulos: RotuloAImprimir[] = []
        try {
          const filasGuardadas = await listarRecepcionesPorDocumento({
            guiaId: editando.guiaId,
            tipoDocumento: fDoc,
            numeroDocumento: fNumero,
            fecha,
            proveedor: fEmpresaOrigen,
          })
          rotulos = rotulosDesdeFilas(filasGuardadas)
        } catch {
          // Sin re-lectura el modal sigue funcionando con identidad de guía.
        }
        if (rotulos.length === 0) rotulos = filasARotulos(validos)
        if (rotulos.length > 0) {
          setGuardados({
            rotulos,
            encabezado: {
              fecha,
              numeroDocumento: fNumero,
              empresaOrigen: fEmpresaOrigen,
              placa: fPlaca,
              registradoPor: editando.autor.nombre,
              // Ficha del modal: "Devolución X" cuando el doc es de devolución.
              tipoDocumento: fDoc,
            },
            ref: {
              guiaId: editando.guiaId,
              tipoDocumento: fDoc,
              numeroDocumento: fNumero,
              fecha,
              // Legado (filas sin guia_id): el respaldo busca por el valor que
              // el campo guardaba ANTES (la empresa que envía) — fEmpresaOrigen
              // lo carga tal cual al abrir la edición.
              proveedor: fEmpresaOrigen,
            },
            nota: `${esSeccionDevo ? 'Devolución' : 'Guía'} actualizada: ${filasGuardar.length} fila(s) en la base de datos. Configura las etiquetas por rótulo/paleta e imprime todo de una vez.`,
          })
          setRotulosOpen(true)
        }
        cancelarEdicion()
        cargar(0, true)
        return
      }

      // AUDITORÍA 2026-11-17: tarjetas DIVIDIDAS idénticas (mismo código y
      // EXACTAMENTE las mismas paletas) — pueden ser 2 grupos físicos reales
      // del mismo código o una tarjeta duplicada del editor. NUNCA en
      // silencio (misma filosofía que avisosDePaletas y los guards M-1).
      const identicas = tarjetasIdenticasDePaletas(validos)
      if (identicas.length > 0) {
        const ok = window.confirm(
          `Hay ${identicas.length} tarjeta(s) dividida(s) EXACTAMENTE idénticas (${identicas
            .map((i) => i.codigo?.trim() || i.descripcion?.trim() || '?')
            .join(', ')}).\n\nSi son 2 grupos físicos reales del mismo código (2 cargas/lotes), continúa.\nSi es una tarjeta duplicada por error, cancela, quítala del editor y vuelve a registrar.`
        )
        if (!ok) {
          setSaving(false)
          return
        }
      }

      // ── ALTA normal: filas nuevas con el encabezado digitado ──
      // M-2: crearRecepciones devuelve la identidad única de ESTA recepción
      // (guia_id compartido por todas sus filas) → banner + impresión exacta.
      // Pestaña: la fila nace 'guia' o 'devolucion' según la pestaña activa.
      // Devoluciones (vía manual): el contexto del RQ (OP · Línea · Solicita:
      // …) acompaña a CADA fila — el mismo mapeo que la vía foto.
      const contextoDevo = esSeccionDevo
        ? observacionesContextoRq({
            numeroRq: fNumero,
            ordenProduccion: fOp,
            linea: fLinea,
            solicitante: fEmpresaOrigen,
          })
        : ''
      const guiaId = await crearRecepciones(
        filasGuardar.map((f, i) => ({
          fecha,
          tipoDocumento: fDoc,
          numeroDocumento: fNumero,
          empresaOrigen: fEmpresaOrigen,
          proveedor: f.proveedor,
          codigo: f.codigo,
          descripcion: f.descripcion,
          cantidad: f.cantidadNum,
          unidadMedida: f.unidad,
          lote: f.lote,
          fechaProduccion: f.fechaProduccion,
          fechaVencimiento: f.fechaVencimiento,
          placa: fPlaca,
          observaciones: (esSeccionDevo
            ? [contextoDevo, fObs, f.paleta]
            : [fObs, f.paleta]
          )
            .filter(Boolean)
            .join(' · '),
          uuidSync: uuids[i],
        })),
        { id: perfil.id, nombre: perfil.nombre, correo: perfil.correo },
        { tipoRecepcion: tipoActivo }
      )
      loteUuid.liberar()
      toast.success(
        esSeccionDevo
          ? `Devolución registrada: ${validos.length} artículo(s) · ${filasGuardar.length} fila(s)`
          : `Recepción registrada: ${validos.length} artículo(s) · ${filasGuardar.length} fila(s)`
      )
      // BANNER "GUÍA RECIÉN REGISTRADA": queda fijada en pantalla con su
      // identidad exacta — no se pierde de vista aunque el orden por fecha
      // del documento la sitúe más allá de la primera página de la lista.
      setUltimaRegistrada({
        guiaId,
        fecha,
        tipoDocumento: fDoc,
        numeroDocumento: fNumero,
        empresaOrigen: fEmpresaOrigen,
        placa: fPlaca,
        articulos: validos.length,
        filas: filasGuardar.length,
        cantidadTotal: filasGuardar.reduce((s, f) => s + f.cantidadNum, 0),
        usuarioNombre: perfil.nombre,
        tipoRecepcion: tipoActivo,
      })
      // Instantánea de EXACTAMENTE lo guardado en la BD → el modal de rótulos
      // se abre solo, listo para digitar las etiquetas por rótulo/paleta. La
      // impresión solo existe DESPUÉS de registrar (carga ya validada).
      // Si lo guardado no trae ningún código no hay rótulos que imprimir:
      // se avisa en vez de abrir un modal vacío.
      // QR ÚNICO POR RÓTULO: re-lee la guía recién insertada para que cada
      // rótulo lleve el recepcionId de SU fila (QR = paleta exacta);
      // respaldo = instantánea del editor (identidad de guía legada).
      let rotulos: RotuloAImprimir[] = []
      try {
        const filasGuardadas = await listarRecepcionesPorDocumento({
          guiaId,
          tipoDocumento: fDoc,
          numeroDocumento: fNumero,
          fecha,
          proveedor: fEmpresaOrigen,
        })
        rotulos = rotulosDesdeFilas(filasGuardadas)
      } catch {
        // Sin re-lectura el modal sigue funcionando con identidad de guía.
      }
      if (rotulos.length === 0) rotulos = filasARotulos(validos)
      if (rotulos.length > 0) {
        setGuardados({
          rotulos,
          encabezado: {
            fecha,
            numeroDocumento: fNumero,
            empresaOrigen: fEmpresaOrigen,
            placa: fPlaca,
            registradoPor: perfil.nombre,
            // Ficha del modal: "Devolución X" cuando el doc es de devolución.
            tipoDocumento: fDoc,
          },
          ref: {
            guiaId,
            tipoDocumento: fDoc,
            numeroDocumento: fNumero,
            fecha,
            proveedor: fEmpresaOrigen,
          },
          nota: `${esSeccionDevo ? 'Devolución' : 'Recepción'} guardada: ${filasGuardar.length} fila(s) en la base de datos. Digita cuántas etiquetas necesitas de cada rótulo e imprime todo de una vez.`,
        })
        setRotulosOpen(true)
      } else {
        toast.info(
          esSeccionDevo ? 'Devolución guardada sin rótulos' : 'Recepción guardada sin rótulos',
          {
          description: 'Ningún artículo registrado tiene código; completa el código en la lista para poder imprimir etiquetas.',
        })
      }
      setFNumero('')
      setFEmpresaOrigen('')
      setFPlaca('')
      setFObs('')
      setFOp('')
      setFLinea('')
      setItems([itemVacio()])
      cargar(0, true)
    } catch (err: unknown) {
      // Códigos controlados (errores.ts): la cancelación anti-duplicado y el
      // reintento bloqueado NO son errores — son decisiones/avisos. El código
      // viaja en Error.name (sobrevive a mensajeError); el branch viejo con
      // startsWith('CODE|') era código muerto (el extractor ya había quitado
      // el prefijo y la cancelación se pintaba como fallo rojo).
      const codigo = codigoControladoDe(err)
      const message = mensajeError(err)
      if (codigo === ERR_CANCELADO) {
        toast.info('Registro cancelado', { description: message })
      } else if (codigo === ERR_DUPLICADO) {
        toast.warning('No se registró nada nuevo', { description: message })
      } else if (codigo === ERR_ELIMINAR_BLOQUEADO) {
        // Aviso (no fallo rojo): NADA se duplicó — las filas que quitó
        // siguen registradas porque su rol no permite borrarlas.
        toast.warning('Guardado incompleto: no se borraron filas', { description: message })
      } else {
        toast.error('No se pudo registrar', { description: message })
      }
    } finally {
      setSaving(false)
    }
  }

  /** Grupos del registro: UNA fila por guía con todos sus artículos dentro. */
  const grupos = useMemo(() => agruparGuias(filas), [filas])

  async function handleEstadoGuia(grupo: GuiaAgrupada, estado: string) {
    const primera = grupo.filas[0]
    if (!primera || !puedeCambiarEstado(primera)) {
      toast.error('Solo el autor o un supervisor puede cambiar el estado.')
      return
    }
    // Guard anti-carrera (auditoría 2026-10-30, R6): un UPDATE en vuelo no
    // admite otro — dos cambios rápidos podían confirmar en otro orden que
    // el clic y divergir UI/BD hasta el refresco.
    if (estadoEnCurso) {
      toast.info('Espera: se está guardando el cambio de estado anterior.')
      return
    }
    // Clave estable de la guía (guiaId M-2; fallback al documento legado).
    const claveGuia = grupo.ref.guiaId || grupo.ref.numeroDocumento
    setEstadoEnCurso(claveGuia)
    try {
      await cambiarEstadoGuia(grupo.ref, estado)
      const ids = new Set(grupo.filas.map((f) => f.id))
      setFilas((prev) => prev.map((r) => (ids.has(r.id) ? { ...r, estado } : r)))
      toast.success(`Guía actualizada a ${estado} (${grupo.filas.length} fila(s))`)
    } catch (err: unknown) {
      const message = mensajeError(err)
      toast.error('No se pudo actualizar el estado', { description: message })
    } finally {
      setEstadoEnCurso(null)
    }
  }

  async function handleDeleteGuia() {
    if (!deleteTarget) return
    const target = deleteTarget
    setDeleteTarget(null)
    try {
      // GUARD Tránsito: re-lee la guía COMPLETA (la lista paginada puede ser
      // parcial) y bloquea el borrado si ALGUNA fila ya tiene envíos de
      // Tránsito — borrarla dejaría el ingreso en kardex/piso como stock
      // huérfano sin trazabilidad (el semáforo perdería su origen).
      const completas = await listarRecepcionesPorDocumento(target.ref)
      const conEnvios = completas.filter((f) => (f.enviosTransito ?? 0) > 0).length
      if (conEnvios > 0) {
        toast.error('No se puede eliminar: la guía ya fue transferida por Tránsito', {
          description: `${conEnvios} fila(s) tienen envíos registrados. Primero revierte/anula los traslados en el módulo Tránsito (o contacta al administrador) — eliminar la guía dejaría stock huérfano sin trazabilidad.`,
        })
        return
      }
      await eliminarGuia(target.ref)
      toast.success(
        `${esSeccionDevo ? 'Devolución' : 'Guía'} eliminada (${target.filas.length} fila(s))`
      )
      cargar(0, true)
    } catch (err: unknown) {
      const message = mensajeError(err)
      toast.error('No se pudo eliminar', { description: message })
    }
  }

  // MEJORA 2026-12-21 (pedido 1.1 revisado): «hay más» cuenta GUÍAS cuando
  // la carga es por guías (total = nº de guías del filtro); por filas en el
  // modo respaldo.
  const hayMas = modoGuias ? guiasCargadas < total : filas.length < total

  /** Texto del ÚNICO filtro de fechas (chip del botón): default «desde ayer»,
   *  rango elegido, una fecha sola o historial completo. */
  function textoRangoFechas(): string {
    if (verTodoHistorial) return 'todo el histórico'
    const d = fechaDesde
    const h = fechaHasta
    if (d && h) return `${d} al ${h}`
    if (d && !h) return d === ayerISO() ? `desde ayer (${d})` : `desde ${d}`
    if (!d && h) return `hasta ${h}`
    return 'sin límite'
  }

  return (
    <div className="space-y-5">
      {/* ── PESTAÑAS DEL MÓDULO (devoluciones de línea, 2026-10-31):
          Recepción de guías · Devoluciones de línea — listados y formularios
          SEPARADOS (cada pestaña lista SOLO su tipo_recepcion); la mecánica
          (OCR, paletas, rótulos QR, estados) es la misma. ── */}
      <div className="flex items-center gap-1 bg-white/70 border rounded-lg p-1 w-fit">
        <button
          onClick={() => cambiarSeccion('guias')}
          className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-bold transition-all ${
            !esSeccionDevo
              ? 'bg-gradient-to-r from-amber-500 to-orange-600 text-white shadow-sm'
              : 'text-slate-500 hover:text-slate-800 hover:bg-slate-100'
          }`}
        >
          <PackageCheck className="h-3.5 w-3.5" />
          Recepción de guías
        </button>
        <button
          onClick={() => cambiarSeccion('devoluciones')}
          className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-bold transition-all ${
            esSeccionDevo
              ? 'bg-gradient-to-r from-sky-500 to-indigo-600 text-white shadow-sm'
              : 'text-slate-500 hover:text-slate-800 hover:bg-slate-100'
          }`}
        >
          <Undo2 className="h-3.5 w-3.5" />
          Devoluciones de línea
        </button>
      </div>

      {/* ── Selector de las 2 vías de registro ── */}
      <div className="flex items-center gap-1 bg-white/70 border rounded-lg p-1 w-fit">
        <button
          onClick={() => setModo('foto')}
          className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold transition-all ${
            modo === 'foto'
              ? 'bg-gradient-to-r from-amber-500 to-orange-600 text-white shadow-sm'
              : 'text-slate-500 hover:text-slate-800 hover:bg-slate-100'
          }`}
        >
          <Camera className="h-3.5 w-3.5" />
          Con foto de {esSeccionDevo ? 'RQ' : 'guía'}
        </button>
        <button
          onClick={() => setModo('manual')}
          className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold transition-all ${
            modo === 'manual'
              ? 'bg-gradient-to-r from-amber-500 to-orange-600 text-white shadow-sm'
              : 'text-slate-500 hover:text-slate-800 hover:bg-slate-100'
          }`}
        >
          <PencilLine className="h-3.5 w-3.5" />
          Manual
        </button>
      </div>

      {/* ── Opción 1: registro con foto — pestaña GUÍAS: OCR de la guía
          (guia-ocr). Pestaña DEVOLUCIONES: el RQ de devolución con la MISMA
          extracción de datos que ATENCIÓN (rq-ocr vía pipeline compartido)
          — el documento NO es una guía, es una requisición. ── */}
      {modo === 'foto' && esSeccionDevo && (
        <DevolucionFotoForm
          onRegistrado={(info) => {
            // BANNER "RECIÉN REGISTRADA": la devolución guardada por la vía
            // foto queda fijada en pantalla (con identidad exacta) aunque el
            // orden por fecha del documento la baje de la página 1.
            setUltimaRegistrada(info)
            cargar(0, true)
          }}
        />
      )}
      {modo === 'foto' && !esSeccionDevo && (
        <GuiaFotoForm
          onRegistrado={(info) => {
            // BANNER "GUÍA RECIÉN REGISTRADA": el documento guardado por la vía
            // foto queda fijado en pantalla (con identidad exacta) aunque
            // el orden por fecha del documento lo baje de la página 1.
            setUltimaRegistrada(info)
            cargar(0, true)
          }}
        />
      )}

      {/* ── Opción 2: formulario manual (encabezado + N artículos) ── */}
      {modo === 'manual' && (
      <div ref={formRef} className="rounded-xl border border-amber-100 bg-amber-50/50 p-4 space-y-4 scroll-mt-20">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2">
            {editando ? (
              <PencilLine className="h-4 w-4 text-sky-600" />
            ) : (
              <Plus className="h-4 w-4 text-amber-600" />
            )}
            <h3 className="text-sm font-bold text-amber-900">
              {editando
                ? `Editando ${editando.doc}`
                : esSeccionDevo
                  ? 'Nueva devolución de línea (manual)'
                  : 'Nueva recepción (manual)'}
            </h3>
          </div>
          {editando ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={cancelarEdicion}
              className="h-7 gap-1 text-xs text-slate-500"
            >
              <X className="h-3.5 w-3.5" /> Cancelar edición
            </Button>
          ) : (
            <p className="text-[11px] text-slate-500">
              Escribe el código y se autocompletan descripción y unidad desde el catálogo.
            </p>
          )}
        </div>
        {editando && (
          <p className="rounded-lg border border-sky-200 bg-sky-50 px-2.5 py-1.5 text-[11px] font-semibold text-sky-800">
            Modo revisión: ajusta cantidades, divide en paletas o corrige datos y pulsa
            "Guardar cambios" — las filas registradas se actualizan sin perder quién registró
            ni la foto de la guía.
          </p>
        )}

        {/* Encabezado del documento (compartido por todos los artículos).
            Pestaña DEVOLUCIONES: el documento es un RQ de devolución — SIN
            placa y con el contexto del RQ (OP · Línea) como campos propios;
            el Solicitante vive en "Empresa de Origen" (el ORIGEN de la
            devolución, el mismo mapeo que la vía foto). */}
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div className="space-y-1.5">
            <Label className="text-xs">Fecha</Label>
            <Input type="date" value={fFecha} onChange={(e) => setFFecha(e.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label className="text-xs">Tipo de documento</Label>
            <Select value={fDoc} onValueChange={setFDoc}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {(esSeccionDevo ? TIPOS_DOCUMENTO_DEVOLUCION : TIPOS_DOCUMENTO_RECEPCION).map((t) => (
                  <SelectItem key={t} value={t}>
                    {t}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label className="text-xs">{esSeccionDevo ? 'Nº del RQ' : 'Nº de documento'}</Label>
            <Input
              placeholder={esSeccionDevo ? 'Ej: 0000192967' : 'Ej: T005-0034403'}
              value={fNumero}
              onChange={(e) => setFNumero(e.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <Label className="text-xs">
              {esSeccionDevo ? 'Solicitante (quien devuelve)' : 'Empresa de Origen'}
            </Label>
            <Input
              placeholder={
                esSeccionDevo ? 'Ej: CANALES MORI, ROBERTO' : 'Empresa que nos envía (ej: AJEPER S.A.)'
              }
              value={fEmpresaOrigen}
              onChange={(e) => setFEmpresaOrigen(e.target.value)}
            />
          </div>
          {esSeccionDevo && !editando && (
            <>
              <div className="space-y-1.5">
                <Label className="text-xs">Orden de producción</Label>
                <Input
                  inputMode="numeric"
                  placeholder="Ej: 2026008387"
                  value={fOp}
                  onChange={(e) => setFOp(e.target.value)}
                />
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs">Línea de producción</Label>
                <Input
                  placeholder="Ej: O TANQUES DE JARABE GASEOSA"
                  value={fLinea}
                  onChange={(e) => setFLinea(e.target.value)}
                />
              </div>
            </>
          )}
          {!esSeccionDevo && (
            <div className="space-y-1.5">
              <Label className="text-xs">Placa</Label>
              <Input
                placeholder="Placa del vehículo"
                value={fPlaca}
                onChange={(e) => setFPlaca(e.target.value.toUpperCase())}
              />
            </div>
          )}
          <div
            className={`space-y-1.5 ${
              esSeccionDevo ? 'sm:col-span-2 lg:col-span-2' : 'sm:col-span-2 lg:col-span-3'
            }`}
          >
            <Label className="text-xs">Observaciones</Label>
            <Textarea
              rows={1}
              placeholder={esSeccionDevo ? 'Observaciones de la devolución (opcional)' : 'Observaciones de la recepción (opcional)'}
              value={fObs}
              onChange={(e) => setFObs(e.target.value)}
            />
          </div>
        </div>

        {/* Artículos de la guía (1, 20 o más) */}
        <RecepcionItemsEditor items={items} onChange={setItems} />

        <div className="flex flex-col sm:flex-row gap-2">
          <Button
            onClick={handleRegistrar}
            disabled={saving || (editando ? !puedeEditarRecepcion : !puedeCrearRecepcion)}
            className={`flex-1 gap-2 text-white ${
              editando
                ? 'bg-gradient-to-r from-sky-500 to-blue-600 hover:from-sky-600 hover:to-blue-700'
                : 'bg-gradient-to-r from-amber-500 to-orange-600 hover:from-amber-600 hover:to-orange-700'
            }`}
          >
            {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : editando ? <Check className="h-4 w-4" /> : <PackageCheck className="h-4 w-4" />}
            {editando
              ? `Guardar cambios (${itemsValidos(items).length} artículo(s))`
              : `Registrar ${itemsValidos(items).length > 0 ? `${itemsValidos(items).length} artículo(s)` : 'recepción'}`}
          </Button>
          {/* La impresión de rótulos NO va aquí: solo se ofrece tras REGISTRAR
              (el modal se abre solo al guardar, o desde la lista de
              registrados), cuando la carga ya fue validada. */}
        </div>
      </div>
      )}

      {/* ── BANNER: documento recién registrado (fijado hasta que lo
          descarten) — SOLO se muestra en SU pestaña (guías ≠ devoluciones):
          la lista ordena por fecha del documento y pagina a 50 filas, así
          que un documento con fecha anterior se hunde en páginas siguientes
          y parece desaparecer. Aquí SIEMPRE está a la vista, con acceso
          directo a su impresión y a encontrarlo en la lista. ── */}
      {ultimaRegistrada && (ultimaRegistrada.tipoRecepcion ?? TIPO_RECEPCION.GUIA) === tipoActivo && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50/80 px-4 py-3 flex flex-col sm:flex-row sm:items-center gap-3">
          <CheckCircle2 className="h-6 w-6 shrink-0 text-emerald-600" />
          <div className="min-w-0 flex-1">
            <p className="text-sm font-bold text-emerald-900">
              {esSeccionDevo ? 'Devolución' : 'Recepción'} recién registrada:{' '}
              {ultimaRegistrada.numeroDocumento
                ? `${ultimaRegistrada.tipoDocumento} ${ultimaRegistrada.numeroDocumento}`
                : ultimaRegistrada.tipoDocumento || '(sin número)'}
            </p>
            <p className="text-xs text-emerald-800 truncate">
              {ultimaRegistrada.articulos} artículo(s) · {ultimaRegistrada.filas} fila(s) · Cant. total{' '}
              {String(Math.round(ultimaRegistrada.cantidadTotal * 1000) / 1000)}
              {ultimaRegistrada.empresaOrigen ? ` · ${ultimaRegistrada.empresaOrigen}` : ''}
              {ultimaRegistrada.fecha ? ` · Fecha doc ${ultimaRegistrada.fecha}` : ''}
              {` · registrada por ${ultimaRegistrada.usuarioNombre}`}
            </p>
            <p className="text-[10px] text-emerald-700">
              Fijada aquí para que NO se pierda de vista: la lista ordena por fecha del documento y esta guía puede quedar en páginas siguientes.
            </p>
          </div>
          <div className="flex items-center gap-1.5 shrink-0 flex-wrap">
            <Button
              size="sm"
              onClick={() => void imprimirUltimaRegistrada()}
              disabled={cargandoGuia}
              className="gap-1.5 bg-gradient-to-r from-amber-500 to-orange-600 text-white hover:from-amber-600 hover:to-orange-700"
              title="Imprimir los rótulos de ESTA guía (un solo trabajo)"
            >
              {cargandoGuia ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Printer className="h-3.5 w-3.5" />}
              Imprimir rótulos
            </Button>
            {(ultimaRegistrada.numeroDocumento || ultimaRegistrada.empresaOrigen) && (
              <Button
                size="sm"
                variant="outline"
                onClick={verUltimaEnLista}
                className="gap-1.5 border-emerald-300 text-emerald-800 hover:bg-emerald-100"
                title="Mostrar esta guía en la lista (búsqueda por Nº de documento)"
              >
                <Search className="h-3.5 w-3.5" /> Ver en la lista
              </Button>
            )}
            <button
              type="button"
              onClick={() => setUltimaRegistrada(null)}
              className="inline-flex h-7 w-7 items-center justify-center rounded-md text-emerald-500 hover:bg-emerald-100 hover:text-emerald-700"
              title="Quitar de la vista"
              aria-label="Quitar banner de guía recién registrada"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>
      )}

      {/* ── Filtros ── */}
      <div className="flex flex-col sm:flex-row flex-wrap gap-2">
        <div className="relative flex-1">
          <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
          <Input
            className="pl-9"
            placeholder="Buscar por empresa, proveedor, código, documento o descripción…"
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
            {ESTADOS_RECEPCION.map((e) => (
              <SelectItem key={e} value={e}>
                {e}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {/* MEJORA 2026-12-21 (pedido 1.1 revisado): UN SOLO filtro de fechas —
            el chip abre un diálogo donde se elige un RANGO (Desde+Hasta) o UNA
            FECHA (solo Desde; Hasta vacío = hasta hoy). El default sigue siendo
            desde un día antes de hoy (Lima), indexado, sin cargar el histórico. */}
        <Button
          variant="outline"
          onClick={() => setFiltroFechasAbierto(true)}
          disabled={loading}
          className="gap-2 whitespace-nowrap"
          title="Filtrar por fecha: rango o una sola fecha"
        >
          <CalendarDays className="h-4 w-4" />
          Fechas: {textoRangoFechas()}
        </Button>
        <Button variant="outline" onClick={buscar} disabled={loading} className="gap-2">
          {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" />}
          Buscar
        </Button>
        <Button
          variant="outline"
          onClick={() => setRangoOpen(true)}
          disabled={rangoGenerando}
          className="gap-2"
          title="Un solo Excel con TODOS los documentos del rango de fechas y los turnos que elijas"
        >
          <FileSpreadsheet className="h-4 w-4 text-emerald-600" />
          Excel por rango
        </Button>
      </div>

      {/* ── Filtro de fechas (ÚNICO control): rango o una fecha ── */}
      <Dialog open={filtroFechasAbierto} onOpenChange={setFiltroFechasAbierto}>
        <DialogContent className="max-w-[calc(100vw-1rem)] sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>Fechas del listado</DialogTitle>
            <DialogDescription>
              Filtra por fecha de documento: elige un RANGO (Desde y Hasta) o solo UNA FECHA (deja Hasta vacío =
              hasta hoy). El default muestra lo ingresado desde un día antes de hoy.
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-2">
            <label htmlFor="rcp-fecha-desde" className="text-xs font-medium text-slate-500">
              Desde
            </label>
            <Input
              id="rcp-fecha-desde"
              type="date"
              value={verTodoHistorial ? '' : fechaDesde}
              max={fechaHasta || undefined}
              onChange={(e) => {
                setVerTodoHistorial(false)
                setFechaDesde(e.target.value)
              }}
            />
            <label htmlFor="rcp-fecha-hasta" className="text-xs font-medium text-slate-500">
              Hasta (vacío = hasta hoy)
            </label>
            <Input
              id="rcp-fecha-hasta"
              type="date"
              value={verTodoHistorial ? '' : fechaHasta}
              min={fechaDesde || undefined}
              onChange={(e) => {
                setVerTodoHistorial(false)
                setFechaHasta(e.target.value)
              }}
            />
            {verTodoHistorial && (
              <p className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-md px-2 py-1.5">
                Modo HISTORIAL COMPLETO activo: se ignoran las fechas y se recorren las 18 mil+ filas (puede tardar
                más).
              </p>
            )}
          </div>
          <DialogFooter className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              className="gap-2"
              onClick={() => {
                if (!verTodoHistorial) {
                  toast.info('Historial completo', {
                    description:
                      'Se quita el límite de fecha y se recorre TODO el histórico (18 mil+ filas): puede tardar más.',
                  })
                }
                setVerTodoHistorial((v) => !v)
              }}
            >
              <CalendarDays className="h-4 w-4" />
              {verTodoHistorial ? 'Volver a fechas' : 'Ver TODO el histórico'}
            </Button>
            <Button
              variant="outline"
              onClick={() => {
                setVerTodoHistorial(false)
                setFechaDesde(ayerISO())
                setFechaHasta('')
              }}
            >
              Default (desde ayer)
            </Button>
            <Button onClick={() => setFiltroFechasAbierto(false)}>Listo</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── EN VIVO: la lista se refresca sola (realtime + polling de
          respaldo). El usuario debe poder COMPROBAR de un vistazo que la
          actualización automática está activa — era invisible y por eso
          parecía que "no sale". ── */}
      <div className="flex items-center gap-2 flex-wrap -mt-1">
        <span className="inline-flex items-center gap-1.5 text-[10px] font-semibold text-emerald-700">
          <span className="relative flex h-2 w-2 shrink-0">
            <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75" />
            <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-500" />
          </span>
          En vivo{enVivoHora ? ` · actualizado ${enVivoHora}` : ''}
          <span className="hidden min-[430px]:inline font-normal text-slate-500">
            — lo que registre otro usuario (o tu celular) aparece solo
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

      {/* ── Listado desktop AGRUPADO POR GUÍA: 1 fila por documento con
          TODOS sus artículos dentro (expandibles con el chevron). El
          estado y el borrado operan sobre el documento completo. ── */}
      <div className="hidden md:block rounded-lg border overflow-x-auto bg-white">
        <Table className="min-w-[960px]">
          <TableHeader>
            <TableRow>
              <TableHead className="w-[36px]" />
              <TableHead className="w-[100px]">Fecha</TableHead>
              <TableHead className="w-[150px]">Documento</TableHead>
              <TableHead className="min-w-[140px]">Empresa de Origen</TableHead>
              <TableHead className="min-w-[200px]">Artículos</TableHead>
              <TableHead className="w-[100px] text-right">Cant. total</TableHead>
              <TableHead className="w-[60px] text-center">Foto</TableHead>
              <TableHead className="w-[140px]">Estado</TableHead>
              <TableHead className="min-w-[130px]">Registró</TableHead>
              <TableHead className="w-[60px] text-center" title="Imprimir los rótulos de TODA la guía (todos sus artículos)">Rótulo</TableHead>
              <TableHead className="w-[60px] text-center" title="Revisar y EDITAR la guía completa (cantidades, paletas, lote, fechas…)">Editar</TableHead>
              <TableHead className="w-[60px] text-center" title="Descargar esta guía completa en Excel (encabezado + todos los artículos y paletas)">Excel</TableHead>
              {puedeEliminar && <TableHead className="w-[60px]" />}
            </TableRow>
          </TableHeader>
          <TableBody>
            {grupos.length === 0 && !loading && (
              <TableRow>
                <TableCell colSpan={puedeEliminar ? 13 : 12} className="text-center text-sm text-slate-400 py-10">
                  <Inbox className="h-8 w-8 mx-auto mb-2 text-slate-300" />
                  {esSeccionDevo
                    ? 'No hay devoluciones registradas con los filtros actuales.'
                    : 'No hay recepciones registradas con los filtros actuales.'}
                </TableCell>
              </TableRow>
            )}
            {grupos.map((g) => {
              const abierta = expandidas.has(g.clave)
              const primera = g.filas[0]
              const puedeEstado = primera ? puedeCambiarEstado(primera) : false
              const resumen =
                primera
                  ? `${primera.codigo || '(sin código)'}${primera.descripcion ? ` · ${primera.descripcion}` : ''}${g.filas.length > 1 ? `  +${g.filas.length - 1} más` : ''}`
                  : ''
              return (
                <Fragment key={g.clave}>
                  <TableRow className={abierta ? 'bg-amber-50/40' : ''}>
                    <TableCell>
                      <button
                        type="button"
                        onClick={() => alternarExpansion(g.clave)}
                        className="inline-flex h-7 w-7 items-center justify-center rounded-md text-slate-400 hover:bg-amber-50 hover:text-amber-700"
                        title={abierta ? 'Ocultar artículos de la guía' : 'Ver TODOS los artículos de la guía'}
                        aria-label={abierta ? 'Ocultar artículos' : 'Ver artículos'}
                      >
                        {abierta ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                      </button>
                    </TableCell>
                    <TableCell className="text-xs text-slate-500">{g.fecha}</TableCell>
                    <TableCell>
                      <p className="text-xs font-semibold">{g.tipoDocumento}</p>
                      <p className="text-xs text-slate-400">{g.numeroDocumento || '—'}</p>
                    </TableCell>
                    <TableCell className="text-sm truncate max-w-[180px]" title={g.empresaOrigen || g.proveedor}>
                      {g.empresaOrigen || g.proveedor || '—'}
                    </TableCell>
                    <TableCell>
                      <p className="text-sm font-semibold">
                        {g.filas.length} artículo{g.filas.length !== 1 ? 's' : ''}
                        {g.filas.length > 1 && (
                          <span className="ml-1.5 text-[10px] font-normal text-slate-400">(chevron para verlos)</span>
                        )}
                      </p>
                      <p className="text-xs text-slate-400 truncate max-w-[240px]" title={resumen}>
                        {resumen}
                      </p>
                    </TableCell>
                    <TableCell className="text-right text-sm font-semibold">
                      {String(Math.round(g.cantidadTotal * 1000) / 1000)}
                    </TableCell>
                    <TableCell className="text-center">
                      {g.fotoUrl ? (
                        // H-2: bucket privado — la URL se firma al hacer clic
                        // (nunca una URL pública persistente).
                        <button
                          type="button"
                          onClick={() => void abrirFotoGuia(g.fotoUrl)}
                          title="Ver foto de la guía"
                          className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-md border text-slate-500 hover:bg-amber-50 hover:text-amber-600"
                        >
                          <ExternalLink className="h-3.5 w-3.5" />
                        </button>
                      ) : (
                        <span className="text-slate-300">—</span>
                      )}
                    </TableCell>
                    <TableCell>
                      {puedeEstado && g.estado ? (
                        <Select
                          value={g.estado}
                          onValueChange={(v) => void handleEstadoGuia(g, v)}
                          disabled={estadoEnCurso === (g.ref.guiaId || g.ref.numeroDocumento)}
                        >
                          <SelectTrigger className="h-8 w-[125px] text-xs">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {ESTADOS_RECEPCION.map((e) => (
                              <SelectItem key={e} value={e}>
                                {e}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      ) : (
                        <Badge variant="outline" className={ESTADO_CLASE[g.estado] ?? ''}>
                          {g.estado || 'Mixto'}
                        </Badge>
                      )}
                    </TableCell>
                    <TableCell>
                      <p className="text-xs font-medium truncate max-w-[130px]" title={g.usuarioNombre}>
                        {g.usuarioNombre || '—'}
                      </p>
                      <p className="text-[10px] text-slate-400 truncate max-w-[130px]">{g.usuarioCorreo}</p>
                    </TableCell>
                    <TableCell className="text-center">
                      <Button
                        size="icon"
                        variant="ghost"
                        className="h-8 w-8 text-amber-600 hover:text-amber-700 hover:bg-amber-50"
                        onClick={() => primera && void reimprimirGuia(primera)}
                        disabled={cargandoGuia || !primera}
                        title="Imprimir los rótulos de TODA la guía, agrupados en una sola ventana"
                      >
                        {cargandoGuia ? <Loader2 className="h-4 w-4 animate-spin" /> : <Printer className="h-4 w-4" />}
                      </Button>
                    </TableCell>
                    <TableCell className="text-center">
                      <Button
                        size="icon"
                        variant="ghost"
                        className="h-8 w-8 text-sky-600 hover:text-sky-700 hover:bg-sky-50"
                        onClick={() => void abrirEdicion(g)}
                        disabled={cargandoEdicion || !puedeEditarRecepcion}
                        title="Revisar / EDITAR la guía completa: cantidades, paletas, lote y fechas — al guardar se actualizan las filas registradas"
                      >
                        {cargandoEdicion ? <Loader2 className="h-4 w-4 animate-spin" /> : <PencilLine className="h-4 w-4" />}
                      </Button>
                    </TableCell>
                    <TableCell className="text-center">
                      <Button
                        size="icon"
                        variant="ghost"
                        className="h-8 w-8 text-emerald-600 hover:text-emerald-700 hover:bg-emerald-50"
                        onClick={() => void descargarExcelGuia(g)}
                        disabled={!!exportando}
                        title="Descargar esta guía completa en Excel: encabezado + todos los artículos y paletas (lote, fechas, estado…)"
                      >
                        {exportando === g.clave ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileSpreadsheet className="h-4 w-4" />}
                      </Button>
                    </TableCell>
                    {puedeEliminar && (
                      <TableCell className="text-right">
                        <Button
                          size="icon"
                          variant="ghost"
                          className="text-rose-500 hover:text-rose-700 hover:bg-rose-50"
                          onClick={() => setDeleteTarget(g)}
                          title="Eliminar TODA la guía (todas sus filas)"
                        >
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      </TableCell>
                    )}
                  </TableRow>
                  {abierta && (
                    <TableRow className="bg-slate-50/70 hover:bg-slate-50/70">
                      <TableCell colSpan={puedeEliminar ? 13 : 12} className="p-0">
                        <div className="px-4 py-3 space-y-1.5">
                          {g.filas.map((f, i) => {
                            const mPaleta = f.observaciones?.match(/Paleta \d+\/\d+/)
                            return (
                              <div
                                key={f.id}
                                className="flex items-center gap-3 text-xs border-b border-slate-100 pb-1.5 last:border-0 last:pb-0"
                              >
                                <span className="w-6 shrink-0 text-slate-400 font-bold">{i + 1}</span>
                                <span className="w-24 shrink-0 font-semibold text-slate-800">{f.codigo || '—'}</span>
                                <span className="flex-1 truncate text-slate-600" title={f.descripcion}>
                                  {f.descripcion || '—'}
                                </span>
                                {f.lote && <span className="shrink-0 text-slate-400">Lote {f.lote}</span>}
                                {mPaleta && (
                                  <span className="shrink-0 rounded border border-sky-200 bg-sky-50 px-1.5 py-0.5 text-[9px] font-semibold text-sky-700">
                                    {mPaleta[0]}
                                  </span>
                                )}
                                <span className="w-28 shrink-0 text-right font-semibold text-slate-800">
                                  {f.cantidad}
                                  {f.unidadMedida ? ` ${f.unidadMedida}` : ''}
                                </span>
                              </div>
                            )
                          })}
                        </div>
                      </TableCell>
                    </TableRow>
                  )}
                </Fragment>
              )
            })}
          </TableBody>
        </Table>
      </div>

      {/* ── Listado móvil AGRUPADO POR GUÍA ── */}
      <div className="md:hidden space-y-3">
        {grupos.length === 0 && !loading && (
          <p className="text-sm text-slate-400 text-center py-8">
            {esSeccionDevo ? 'No hay devoluciones para mostrar.' : 'No hay recepciones para mostrar.'}
          </p>
        )}
        {grupos.map((g) => {
          const abierta = expandidas.has(g.clave)
          const primera = g.filas[0]
          const puedeEstado = primera ? puedeCambiarEstado(primera) : false
          return (
            <div key={g.clave} className="rounded-lg border bg-white p-4 space-y-2">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-sm font-bold truncate">
                    {g.tipoDocumento} {g.numeroDocumento || '(sin número)'}
                  </p>
                  <p className="text-xs text-slate-500 truncate">
                    {g.empresaOrigen || g.proveedor || '—'} · {g.fecha}
                  </p>
                </div>
                <Badge variant="outline" className={`${ESTADO_CLASE[g.estado] ?? ''} shrink-0`}>
                  {g.estado || 'Mixto'}
                </Badge>
              </div>
              <button
                type="button"
                onClick={() => alternarExpansion(g.clave)}
                className="w-full flex items-center gap-1.5 text-xs font-semibold text-amber-700 hover:text-amber-800"
                title={abierta ? 'Ocultar artículos' : 'Ver todos los artículos de la guía'}
              >
                {abierta ? <ChevronDown className="h-3.5 w-3.5 shrink-0" /> : <ChevronRight className="h-3.5 w-3.5 shrink-0" />}
                <span className="truncate">
                  {g.filas.length} artículo{g.filas.length !== 1 ? 's' : ''} · Cant. total:{' '}
                  {String(Math.round(g.cantidadTotal * 1000) / 1000)}
                  {g.placa ? ` · Placa ${g.placa}` : ''}
                </span>
              </button>
              {abierta && (
                <div className="space-y-1 rounded-lg border border-slate-100 bg-slate-50/60 p-2">
                  {g.filas.map((f, i) => {
                    const mPaleta = f.observaciones?.match(/Paleta \d+\/\d+/)
                    return (
                      <div key={f.id} className="flex items-center gap-2 text-xs">
                        <span className="w-5 shrink-0 text-slate-400 font-bold">{i + 1}</span>
                        <span className="font-semibold text-slate-800 shrink-0">{f.codigo || '—'}</span>
                        <span className="flex-1 truncate text-slate-600" title={f.descripcion}>
                          {f.descripcion || '—'}
                        </span>
                        {mPaleta && (
                          <span className="shrink-0 rounded border border-sky-200 bg-sky-50 px-1 py-0.5 text-[9px] font-semibold text-sky-700">
                            {mPaleta[0]}
                          </span>
                        )}
                        <span className="shrink-0 text-right font-semibold text-slate-800">
                          {f.cantidad}
                          {f.unidadMedida ? ` ${f.unidadMedida}` : ''}
                        </span>
                      </div>
                    )
                  })}
                </div>
              )}
              <div className="grid grid-cols-2 gap-1 text-xs text-slate-500">
                <span className="truncate">Por: {g.usuarioNombre || '—'}</span>
                {g.fotoUrl && (
                  // H-2: igual que la tabla — URL firmada solo al hacer clic.
                  <button
                    type="button"
                    onClick={() => void abrirFotoGuia(g.fotoUrl)}
                    className="cursor-pointer text-amber-600 font-semibold underline text-right"
                  >
                    Ver foto de la guía
                  </button>
                )}
              </div>
              {puedeEstado && g.estado && (
                <Select
                  value={g.estado}
                  onValueChange={(v) => void handleEstadoGuia(g, v)}
                  disabled={estadoEnCurso === (g.ref.guiaId || g.ref.numeroDocumento)}
                >
                  <SelectTrigger className="h-8 w-full text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {ESTADOS_RECEPCION.map((e) => (
                      <SelectItem key={e} value={e}>
                        {e}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
              <Button
                size="sm"
                variant="outline"
                className="w-full gap-1 text-amber-700 hover:bg-amber-50"
                onClick={() => primera && void reimprimirGuia(primera)}
                disabled={cargandoGuia || !primera}
              >
                {cargandoGuia ? <Loader2 className="h-3 w-3 animate-spin" /> : <Printer className="h-3 w-3" />}
                Imprimir rótulos de la guía
              </Button>
              <Button
                size="sm"
                variant="outline"
                className="w-full gap-1 text-sky-700 hover:bg-sky-50"
                onClick={() => void abrirEdicion(g)}
                disabled={cargandoEdicion || !puedeEditarRecepcion}
              >
                {cargandoEdicion ? <Loader2 className="h-3 w-3 animate-spin" /> : <PencilLine className="h-3 w-3" />}
                Revisar / editar la guía
              </Button>
              <Button
                size="sm"
                variant="outline"
                className="w-full gap-1 text-emerald-700 hover:bg-emerald-50"
                onClick={() => void descargarExcelGuia(g)}
                disabled={!!exportando}
              >
                {exportando === g.clave ? <Loader2 className="h-3 w-3 animate-spin" /> : <FileSpreadsheet className="h-3 w-3" />}
                Descargar Excel de la guía
              </Button>
              {puedeEliminar && (
                <Button
                  size="sm"
                  variant="outline"
                  className="w-full gap-1 text-rose-600 hover:bg-rose-50"
                  onClick={() => setDeleteTarget(g)}
                >
                  <Trash2 className="h-3 w-3" /> Eliminar guía completa
                </Button>
              )}
            </div>
          )
        })}
      </div>

      {/* ── Paginación ── */}
      {hayMas && (
        <div className="flex justify-center">
          {/* FIX auditoría 2026-10-16: paginar con los filtros COMMITADOS.
              Antes usaba la búsqueda viva (texto a medio teclear) sin commit —
              se appendaban filas de otro filtro a la lista actual y el
              realtime heredaba el filtro fantasma. */}
          <Button
            variant="outline"
            onClick={() => cargar(offset + PAGE_SIZE, false, filtrosActivosRef.current)}
            disabled={loading}
            className="gap-2"
          >
            {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
            {modoGuias
              ? `Cargar más (${guiasCargadas} de ${total} guías · cada una con todas sus filas)`
              : `Cargar más (${filas.length} de ${total} filas · agrupadas por guía)`}
          </Button>
        </div>
      )}

      {/* ── Impresión de rótulos (Zebra ZT411 por USB) — solo datos YA
          registrados: instantánea post-guardado o reimpresión AGRUPADA
          por guía completa ── */}
      <ImprimirRotulosDialog
        open={rotulosOpen}
        onOpenChange={cerrarRotulos}
        rotulos={guardados ? guardados.rotulos : []}
        encabezado={
          guardados
            ? guardados.encabezado
            : { fecha: '', numeroDocumento: '', empresaOrigen: '', placa: '', registradoPor: '' }
        }
        nota={guardados?.nota}
        // M-2 + auto-estatus: identidad EXACTA de la guía impresa → al
        // imprimir se marca 'Recepcionado' (solo sube desde Pendiente).
        refDocumento={guardados?.ref}
        onImpreso={alImprimirRotulos}
      />

      {/* ── Confirmar eliminación POR GUÍA ── */}
      <AlertDialog open={!!deleteTarget} onOpenChange={(open) => { if (!open) setDeleteTarget(null) }}>
        <AlertDialogContent className="max-w-[calc(100vw-1rem)] sm:max-w-md max-h-[85vh] overflow-y-auto overscroll-contain">
          <AlertDialogHeader>
            <AlertDialogTitle>Eliminar la guía completa</AlertDialogTitle>
            <AlertDialogDescription>
              ¿Eliminar {deleteTarget?.tipoDocumento}{' '}
              <strong>{deleteTarget?.numeroDocumento || '(sin número)'}</strong> de{' '}
              <strong>{deleteTarget?.empresaOrigen || deleteTarget?.proveedor || 'empresa sin nombre'}</strong> con{' '}
              <strong>TODAS sus {deleteTarget?.filas.length ?? 0} fila(s)</strong> (artículos y
              paletas registrados)? Esta acción no se puede deshacer.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancelar</AlertDialogCancel>
            <AlertDialogAction onClick={handleDeleteGuia}>Eliminar guía</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* ── Excel POR RANGO DE FECHAS + TURNOS (pedido 2026-11-11) ── */}
      <Dialog open={rangoOpen} onOpenChange={(o) => !rangoGenerando && setRangoOpen(o)}>
        <DialogContent className="max-w-[calc(100vw-1rem)] sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <FileSpreadsheet className="h-4 w-4 text-emerald-600" />
              Excel por rango de fechas
            </DialogTitle>
            <DialogDescription>
              Un solo libro con TODO lo registrado en el rango: hoja Resumen (por turno y por
              documento) + hoja Artículos con todas las filas. Se respeta la pestaña activa
              ({esSeccionDevo ? 'devoluciones' : 'guías'}).
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="grid grid-cols-2 gap-2">
              <label className="block space-y-1">
                <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">Desde</span>
                <Input
                  type="date"
                  className="h-9"
                  value={rangoDesde}
                  max={rangoHasta}
                  onChange={(e) => setRangoDesde(e.target.value)}
                />
              </label>
              <label className="block space-y-1">
                <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">Hasta</span>
                <Input
                  type="date"
                  className="h-9"
                  value={rangoHasta}
                  min={rangoDesde}
                  onChange={(e) => setRangoHasta(e.target.value)}
                />
              </label>
            </div>
            <div className="space-y-1.5">
              <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">Turnos</span>
              <div className="flex gap-4">
                <label className="flex items-center gap-2 text-sm text-slate-700">
                  <input
                    type="checkbox"
                    className="h-4 w-4 accent-emerald-600"
                    checked={rangoT1}
                    onChange={(e) => setRangoT1(e.target.checked)}
                  />
                  T1 (07:20–19:20)
                </label>
                <label className="flex items-center gap-2 text-sm text-slate-700">
                  <input
                    type="checkbox"
                    className="h-4 w-4 accent-emerald-600"
                    checked={rangoT2}
                    onChange={(e) => setRangoT2(e.target.checked)}
                  />
                  T2 (19:21–07:19)
                </label>
              </div>
            </div>
            <p className="text-[11px] text-slate-500 rounded-lg border border-slate-100 bg-slate-50 p-2">
              El rango filtra por la FECHA del documento; el turno se calcula por la HORA de
              registro (regla del almacén, hora Lima) — la misma del Excel de cada guía.
            </p>
          </div>
          <DialogFooter className="gap-2 sm:gap-0">
            <Button variant="outline" onClick={() => setRangoOpen(false)} disabled={rangoGenerando}>
              Cancelar
            </Button>
            <Button
              className="gap-1.5 bg-gradient-to-r from-emerald-500 to-teal-600 text-white hover:from-emerald-600 hover:to-teal-700"
              disabled={rangoGenerando}
              onClick={() => void exportarExcelRango()}
            >
              {rangoGenerando ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileSpreadsheet className="h-4 w-4" />}
              Exportar Excel
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
