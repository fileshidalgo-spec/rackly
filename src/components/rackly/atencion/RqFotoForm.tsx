'use client'

/**
 * RACKLY — Atención a Línea · Opción "Con foto de RQ".
 *
 * Flujo (espejo del de Guía en Recepción, calibrado a la RQ AJEPER):
 *   1. Usuario toma foto a la RQ (cámara o archivo) → RECORTE previo
 *      (RecortarImagenDialog reutilizado; sin duplicar lógica).
 *   2. OCR tesseract.js (spa): pase PSM 6 con bloques + pase PSM 3 de
 *      respaldo → parser `extraerDatosRqDeTexto` (rq-ocr.ts) → fusión.
 *      El TURNO NO se lee del documento: se calcula con la regla T1/T2
 *      del almacén (turno.ts) y queda editable.
 *   3. Formulario de CONFIRMACIÓN: encabezado (Nº RQ, orden de producción,
 *      producto, fecha, turno, solicitante) + materiales con cantidad y
 *      unidad editables. Del encabezado de la RQ se IGNORAN "Lote de
 *      Sistema" y "Cantidad" (regla del usuario).
 *   4. Registrar: foto liviana → Storage (bucket atencion-rq) y
 *      rq_atenciones + rq_atencion_items en la BD.
 */

import { useEffect, useRef, useState } from 'react'
import { useAuth } from '@/hooks/useAuth'
import {
  buscarCatalogo,
  fetchCatalogo,
  searchCatalogo,
  type CatalogoItem,
} from '@/lib/rackly/catalogo'
import { type DatosRq } from '@/lib/rackly/rq-ocr'
import { ejecutarOcrRq } from '@/lib/rackly/rq-ocr-runner'
import {
  crearRq,
  eliminarFotoRq,
  subirFotoRq,
  buscarRqPorNumero,
  type RqAtencion,
} from '@/lib/rackly/rq-atencion'
import { nuevoUuid } from '@/lib/rackly/recepcion-idempotencia'
import { aNumero } from '@/lib/rackly/formato'
import { LINEAS_OPCIONES, normalizarLinea } from '@/lib/rackly/lineas'
import {
  RecortarImagenDialog,
  type OrigenRecorte,
} from '@/components/rackly/recepcion/RecortarImagenDialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Progress } from '@/components/ui/progress'
import { Badge } from '@/components/ui/badge'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { toast } from 'sonner'
import {
  Camera,
  Crop,
  Loader2,
  ScanLine,
  RotateCcw,
  ClipboardList,
  Plus,
  Trash2,
  ImageIcon,
  CheckCircle2,
  XCircle,
  PackageOpen,
  SearchCheck,
  TriangleAlert,
} from 'lucide-react'
import { mensajeError } from '@/lib/rackly/errores'

function hoyISO(): string {
  const d = new Date()
  const mes = String(d.getMonth() + 1).padStart(2, '0')
  const dia = String(d.getDate()).padStart(2, '0')
  return `${d.getFullYear()}-${mes}-${dia}`
}

/** Material editable del formulario de confirmación (cantidad como texto). */
export type ItemRqForm = {
  codigo: string
  descripcion: string
  cantidad: string
  unidad: string
  enCatalogo: boolean
  revision: boolean
  /** El OCR adoptó el código por similitud de descripción (chip azul). */
  matchPorDescripcion: boolean
  /** El usuario escribió la descripción/unidad a mano: el autocompletado no las borra. */
  descripcionManual: boolean
  unidadManual: boolean
}

type Paso = 'elegir' | 'recortar' | 'procesando' | 'confirmar'

type FormRq = {
  numeroRq: string
  ordenProduccion: string
  productoCodigo: string
  productoDescripcion: string
  fecha: string
  /** ÚNICO turno de la RQ (pedido 2026-11-12, 2.ª iteración: «que solo sea
   *  una selección de Turno»). El espejo turno_rq se guarda igual al elegir. */
  turno: string
  linea: string
  solicitante: string
  notas: string
  items: ItemRqForm[]
}

function itemVacio(): ItemRqForm {
  return {
    codigo: '',
    descripcion: '',
    cantidad: '',
    unidad: '',
    enCatalogo: false,
    revision: false,
    matchPorDescripcion: false,
    descripcionManual: false,
    unidadManual: false,
  }
}

/** Estado inicial FRESCO: fecha del momento. El TURNO ya NO es automático
 *  (pedido 2026-11-12): el registrador elige el turno al que pertenece la
 *  RQ — puede llegar de madrugada/tarde para OTRO turno. */
function formVacio(): FormRq {
  return {
    numeroRq: '',
    ordenProduccion: '',
    productoCodigo: '',
    productoDescripcion: '',
    fecha: hoyISO(),
    turno: '',
    linea: '',
    solicitante: '',
    notas: '',
    items: [itemVacio()],
  }
}

/** DatosRq (OCR) → filas del formulario. */
function itemsDesdeOcr(datos: DatosRq): ItemRqForm[] {
  return datos.items.map((it) => ({
    codigo: it.codigo,
    descripcion: it.descripcion,
    cantidad: String(it.cantidad),
    unidad: it.unidad,
    enCatalogo: it.enCatalogo,
    revision: it.revision,
    matchPorDescripcion: it.matchPorDescripcion ?? false,
    descripcionManual: false,
    unidadManual: false,
  }))
}

export type RqRegistradaInfo = {
  rq: RqAtencion
  articulos: number
}

export function RqFotoForm({
  onRegistrado,
  onCancelar,
}: {
  onRegistrado: (info: RqRegistradaInfo) => void
  onCancelar: () => void
}) {
  const { perfil } = useAuth()
  const [paso, setPaso] = useState<Paso>('elegir')
  const [catalogo, setCatalogo] = useState<CatalogoItem[]>([])
  const [progreso, setProgreso] = useState(0)
  const [etapa, setEtapa] = useState('')
  const [thumb, setThumb] = useState<string>('')
  const [fotoBlob, setFotoBlob] = useState<Blob | null>(null)
  const [form, setForm] = useState<FormRq>(formVacio())
  const [saving, setSaving] = useState(false)
  /** Rigor numérico (Task 23): discrepancias entre lecturas que el usuario
   *  debe verificar antes de registrar (Nº RQ / OP / producto / cantidades). */
  const [avisos, setAvisos] = useState<string[]>([])

  /**
   * ID de idempotencia de la RQ (Task 25): se asigna UNA VEZ por intención de
   * guardado y se MANTIENE entre reintentos — si la red se cae y el usuario
   * vuelve a tocar «Registrar», la RPC/backup reconoce el MISMO id y completa
   * lo que falte en vez de crear una RQ duplicada. Se limpia al registrar con
   * éxito o al reiniciar el formulario.
   */
  const rqIdRef = useRef<string | null>(null)

  const inputCamaraRef = useRef<HTMLInputElement>(null)
  const inputGaleriaRef = useRef<HTMLInputElement>(null)

  // ── RECORTE previo al OCR (misma mecánica que la guía) ──
  const [pendiente, setPendiente] = useState<File | null>(null)
  const [origenRecorte, setOrigenRecorte] = useState<OrigenRecorte>('inicio')
  const originalRef = useRef<File | null>(null)

  useEffect(() => {
    fetchCatalogo()
      .then((c) => {
        setCatalogo(c)
        // Carga respondió pero vacía (BD sin códigos o red caída): avisar.
        if (c.length === 0) setCatError(true)
      })
      .catch(() => setCatError(true))
  }, [])

  function set<K extends keyof FormRq>(k: K, v: FormRq[K]) {
    setForm((prev) => ({ ...prev, [k]: v }))
  }

  function setItem(idx: number, parche: Partial<ItemRqForm>) {
    setForm((prev) => ({
      ...prev,
      items: prev.items.map((it, i) => (i === idx ? { ...it, ...parche } : it)),
    }))
  }

  // ── CATÁLOGO · AUTOCOMPLETADO (igual que Recepción) ───────────────
  // Al escribir/corregir el código se jala la descripción y la unidad del
  // catálogo; si no matchea, se limpian SALVO que el usuario las escriba a
  // mano (flags descripcionManual/unidadManual). Menú de sugerencias con
  // teclado (↑ ↓ Enter Esc) igual que RecepcionItemsEditor.
  const [catError, setCatError] = useState(false)
  const [menuIdx, setMenuIdx] = useState<number | null>(null)
  const [resaltado, setResaltado] = useState(0)
  const blurTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(
    () => () => {
      if (blurTimer.current) clearTimeout(blurTimer.current)
    },
    []
  )

  function sugerenciasPara(codigo: string): CatalogoItem[] {
    const q = codigo.trim()
    if (!q) return []
    return searchCatalogo(q, 8)
  }

  function onCodigoRq(idx: number, valor: string) {
    const it = form.items[idx]
    const cat = valor.trim() ? buscarCatalogo(valor) : undefined
    let descripcion = it.descripcion
    let unidad = it.unidad
    if (!valor.trim()) {
      if (!it.descripcionManual) descripcion = ''
      if (!it.unidadManual) unidad = ''
    } else if (cat) {
      // En catálogo: descripción y unidad OFICIALES (el usuario pidió
      // "al colocar el código que jale la descripción y und del catálogo").
      descripcion = cat.descripcion
      unidad = cat.un || it.unidad
    } else {
      // El texto previo pertenecía al código anterior → fuera (si no es manual)
      if (!it.descripcionManual) descripcion = ''
      if (!it.unidadManual) unidad = ''
    }
    setItem(idx, {
      codigo: valor,
      descripcion,
      unidad,
      enCatalogo: Boolean(cat),
      matchPorDescripcion: false,
      revision: false,
    })
    if (valor.trim()) {
      setResaltado(0)
      setMenuIdx(idx)
    } else {
      setMenuIdx(null)
    }
  }

  function aplicarSugerencia(idx: number, cat: CatalogoItem) {
    setItem(idx, {
      codigo: cat.codigo,
      descripcion: cat.descripcion,
      unidad: cat.un || '',
      enCatalogo: true,
      matchPorDescripcion: false,
      revision: false,
    })
    setMenuIdx(null)
  }

  function navMenu(e: React.KeyboardEvent<HTMLInputElement>, idx: number, sugerencias: CatalogoItem[]) {
    if (menuIdx !== idx || sugerencias.length === 0) return
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setResaltado((r) => Math.min(r + 1, sugerencias.length - 1))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setResaltado((r) => Math.max(r - 1, 0))
    } else if (e.key === 'Enter' && sugerencias[resaltado]) {
      e.preventDefault()
      aplicarSugerencia(idx, sugerencias[resaltado])
    } else if (e.key === 'Escape') {
      setMenuIdx(null)
    }
  }

  /** Aplica la mejor extracción al formulario + resumen de lo detectado. */
  function procesarExtraccion(datos: DatosRq, avisosExtra: string[] = []) {
    const itemsOcr = itemsDesdeOcr(datos)
    // Línea CANÓNICA (pedido 2026-11-12): el OCR trae texto libre («LINEA 7»,
    // «L7», «auxiliares»…) — se mapea a la lista oficial; si no hay match
    // confiable queda VACÍA para que el usuario elija de la lista desplegable
    // (nunca se adivina una línea equivocada) y se avisa.
    const lineaCanon = normalizarLinea(datos.linea)
    const avisosLinea =
      lineaCanon || !datos.linea.trim()
        ? avisosExtra
        : [...avisosExtra, `Línea «${datos.linea}» no reconocida — selecciona de la lista`]
    setAvisos(avisosLinea)
    const base = formVacio()
    setForm({
      ...base,
      numeroRq: datos.numeroRq,
      ordenProduccion: datos.ordenProduccion,
      productoCodigo: datos.productoCodigo,
      productoDescripcion: datos.productoDescripcion,
      fecha: datos.fecha || hoyISO(),
      // Una sola selección de Turno (pedido 2026-11-12): si el OCR leyó el
      // impreso de la hoja (004=T1 · 005=T2) PRE-ELIGE ese turno — el
      // registrador puede cambiarlo (la RQ puede llegar de madrugada/tarde
      // para OTRO turno). Ya no hay campo «Turno del RQ (hoja)» aparte.
      turno: datos.turnoRq || base.turno,
      linea: lineaCanon,
      solicitante: datos.solicitante,
      items: itemsOcr.length > 0 ? itemsOcr : [itemVacio()],
    })

    if (!datos.numeroRq && itemsOcr.length === 0) {
      toast.warning('No se detectaron datos automáticamente', {
        description: 'Completa los datos manualmente en el siguiente paso.',
      })
      return
    }

    const faltantes: string[] = []
    if (!datos.numeroRq) faltantes.push('nº RQ')
    if (!datos.fecha) faltantes.push('fecha')
    const enCat = itemsOcr.filter((i) => i.enCatalogo).length
    const rev = itemsOcr.filter((i) => i.revision).length
    if (avisosExtra.length > 0) {
      // RIGOR NUMÉRICO: discrepancias entre lecturas — el usuario pidió
      // máxima certeza con los números (un error malogra el proceso).
      toast.warning('Verifica los números señalados', {
        description: avisosExtra.join(' · ')
      })
    }
    toast.success(
      itemsOcr.length > 0
        ? `Se detectaron ${itemsOcr.length} material(es)${enCat > 0 ? ` · ${enCat} en catálogo` : ''}`
        : 'Datos del documento recopilados',
      {
        description:
          [
            datos.numeroRq ? `RQ ${datos.numeroRq}` : '',
            datos.ordenProduccion ? `OP ${datos.ordenProduccion}` : '',
            datos.linea ? `Línea ${datos.linea}` : '',
          ]
            .filter(Boolean)
            .join(' · ') +
          (rev > 0 ? ` · ${rev} a revisar` : '') +
          (faltantes.length ? `. Faltan: ${faltantes.join(', ')} (se completan a mano).` : ''),
      }
    )
  }

  /** Foto elegida (cámara o galería): abre el recorte ANTES de procesar. */
  function alElegirFoto(f: File | undefined, origen: OrigenRecorte) {
    if (!f) return
    setPendiente(f)
    setOrigenRecorte(origen)
    setPaso('recortar')
  }

  async function procesar(archivo: File) {
    setPaso('procesando')
    setProgreso(0)
    setEtapa('Preparando imagen…')
    try {
      // Si un intento anterior dejó thumbnail, liberarlo (fuga de objectURL).
      if (thumb) {
        URL.revokeObjectURL(thumb)
        setThumb('')
      }
      // Fuente ORIGINAL conservada para "Recortar foto" desde la
      // confirmación (re-encuadrar y re-escanear sin volver a fotografiar).
      // SOLO se fija la PRIMERA vez (el recorte no pisa el original).
      if (!originalRef.current) originalRef.current = archivo

      // PIPELINE OCR COMPARTIDO (rq-ocr-runner.ts): 2 pases + zoom tabla +
      // zoom encabezado + avisos de rigor numérico — el MISMO que consume la
      // pestaña Devoluciones de Recepción (extracción idéntica entre módulos).
      const { datos, avisos, fotoLiviana, catalogoVacio } = await ejecutarOcrRq(archivo, {
        onEtapa: setEtapa,
        onProgreso: setProgreso,
      })
      if (fotoLiviana) {
        setFotoBlob(fotoLiviana)
        setThumb(URL.createObjectURL(fotoLiviana))
      }
      if (catalogoVacio) {
        toast.warning('Catálogo no disponible', {
          description:
            'Los códigos no se podrán reconocer automáticamente; completa los materiales a mano.',
        })
      }

      procesarExtraccion(datos, avisos)
      setPaso('confirmar')
    } catch (err: unknown) {
      const message = mensajeError(err)
      toast.error('No se pudo procesar la foto', { description: message })
      setPaso('elegir')
    }
  }

  function reiniciar() {
    if (thumb) URL.revokeObjectURL(thumb)
    setThumb('')
    setFotoBlob(null)
    setForm(formVacio())
    setProgreso(0)
    setAvisos([])
    rqIdRef.current = null // nueva intención de guardado (Task 25)
    originalRef.current = null
    setPendiente(null)
    setPaso('elegir')
  }

  /** Cancela el recorte: vuelve al paso desde donde se abrió. */
  function cancelarRecorte() {
    setPendiente(null)
    setPaso('elegir')
  }

  // ── GUARDADO ──
  async function guardar() {
    if (!perfil) {
      toast.error('Sesión no disponible')
      return
    }
    // FIX auditoría Task 20 (M2): aNumero en vez de parseFloat — cantidades
    // con coma ("1,5" → 1, "1,234" → 1.234) se guardaban mal en la RQ.
    const itemsValidos = form.items.filter(
      (it) => it.codigo.trim() && aNumero(it.cantidad) > 0
    )
    if (itemsValidos.length === 0) {
      toast.error('Agrega al menos un material con código y cantidad')
      return
    }
    if (!form.fecha) {
      toast.error('Ingresa la fecha de la RQ')
      return
    }
    if (!form.turno) {
      toast.error('Selecciona el turno al que pertenece la RQ')
      return
    }
    // DB1 (auditoría 2026-10-30): advertencia informada si el Nº de RQ ya
    // existe (doble registro real: RQ 2026008365 ×2 a 16 min). ANTES de subir
    // la foto — si el usuario cancela no queda huérfano en Storage. NO bloquea:
    // pueden ser hojas físicas distintas que comparten número.
    const numeroNuevo = form.numeroRq.trim()
    if (numeroNuevo) {
      let existentes: Awaited<ReturnType<typeof buscarRqPorNumero>> = []
      try {
        existentes = await buscarRqPorNumero(numeroNuevo)
      } catch {
        // Si la verificación falla (red), se registra igual: nunca peor.
      }
      if (existentes.length > 0) {
        const e0 = existentes[0]
        const ok = window.confirm(
          `Ya existe ${existentes.length > 1 ? `${existentes.length} RQ` : 'UNA RQ'} con el número ${numeroNuevo}` +
            `${e0.fecha ? ` (fecha ${e0.fecha}` : ''}${e0.ordenProduccion ? `, OP ${e0.ordenProduccion}` : ''}${e0.fecha ? ')' : ''}.\n\n` +
            'Si es LA MISMA hoja registrada dos veces, cancela y atiéndela desde la lista ' +
            '(registrarla otra vez duplica su atención y sus reportes).\n\n' +
            '¿Registrar de todos modos (hoja distinta con el mismo número)?'
        )
        if (!ok) return
      }
    }
    setSaving(true)
    try {
      // La foto es OPCIONAL: si falla la subida, la RQ se registra igual
      let fotoUrl = ''
      if (fotoBlob) {
        try {
          fotoUrl = await subirFotoRq(fotoBlob, perfil.id)
        } catch (errFoto: unknown) {
          const msg = mensajeError(errFoto)
          toast.warning('La RQ se registrará SIN foto', { description: msg })
        }
      }
      // ID estable por intención de guardado (Task 25): reintentos del MISMO
      // registro reusan el id — la RPC/backup completa lo falte en vez de
      // duplicar la RQ. Solo un registro NUEVO tras éxito/reinicio genera otro.
      if (!rqIdRef.current) rqIdRef.current = nuevoUuid()
      try {
        await crearRq(
          {
            fecha: form.fecha,
            numeroRq: form.numeroRq.trim(),
            ordenProduccion: form.ordenProduccion.trim(),
            productoCodigo: form.productoCodigo.trim(),
            productoDescripcion: form.productoDescripcion.trim(),
            turno: form.turno,
            turnoRq: form.turno, // espejo: una sola selección de Turno
            linea: form.linea.trim(),
            solicitante: form.solicitante.trim(),
            notas: form.notas.trim(),
            fotoUrl,
          },
          itemsValidos.map((it) => ({
            codigo: it.codigo.trim(),
            descripcion: it.descripcion.trim(),
            unidad: it.unidad.trim(),
            cantidad: aNumero(it.cantidad),
          })),
          { id: perfil.id, nombre: perfil.nombre, correo: perfil.correo },
          rqIdRef.current
        )
      } catch (errRq: unknown) {
        // La foto ya subió pero la RQ no: limpieza BEST-EFFORT del objeto
        // huérfano (Task 25) — sin tapar el error real del guardado.
        if (fotoUrl) void eliminarFotoRq(fotoUrl)
        throw errRq
      }
      const idRegistrada = rqIdRef.current as string
      rqIdRef.current = null // éxito: la próxima RQ será una nueva intención
      toast.success('RQ registrada — ya puedes atenderla', {
        description: itemsValidos.length > 0 ? `${itemsValidos.length} material(es) por atender.` : undefined,
      })
      onRegistrado({
        rq: {
          id: idRegistrada,
          createdAt: new Date().toISOString(),
          fecha: form.fecha,
          numeroRq: form.numeroRq.trim(),
          ordenProduccion: form.ordenProduccion.trim(),
          productoCodigo: form.productoCodigo.trim(),
          productoDescripcion: form.productoDescripcion.trim(),
          turno: form.turno,
          turnoRq: form.turno, // espejo: una sola selección de Turno
          linea: form.linea.trim(),
          solicitante: form.solicitante.trim(),
          estado: 'Pendiente',
          fotoUrl,
          notas: form.notas.trim(),
          usuarioId: perfil.id,
          usuarioNombre: perfil.nombre,
          usuarioCorreo: perfil.correo,
          // RQ recién creada: sin historial de ediciones (Task 26)
          ediciones: [],
          // RQ recién creada: sin marca Big Magic (2026-12-01)
          bigMagicAtendido: false,
          bigMagicAt: '',
          bigMagicPor: '',
          bigMagicOk: 0,
          bigMagicTotal: 0,
        },
        articulos: itemsValidos.length,
      })
      reiniciar()
    } catch (err: unknown) {
      const message = mensajeError(err)
      toast.error('No se pudo registrar la RQ', { description: message })
    } finally {
      setSaving(false)
    }
  }

  // ═══════════════════════════════════════════════════════════════
  // RENDER
  // ═══════════════════════════════════════════════════════════════

  if (paso === 'elegir') {
    return (
      <div className="rounded-xl border border-teal-100 bg-teal-50/40 p-4 space-y-4">
        <div className="flex items-center gap-2">
          <ClipboardList className="h-4 w-4 text-teal-600" />
          <h3 className="text-sm font-bold text-teal-900">Registrar RQ de Atención a Línea</h3>
        </div>
        <p className="text-xs text-slate-500 -mt-2">
          Toma una foto a la RQ (Requisición de Despacho de Materiales) y la app extrae el Nº,
          orden de producción, producto y los materiales a atender.
        </p>
        <div className="grid gap-2 sm:grid-cols-2">
          <Button
            onClick={() => inputCamaraRef.current?.click()}
            className="h-11 gap-2 bg-gradient-to-r from-teal-500 to-cyan-600 text-white hover:from-teal-600 hover:to-cyan-700"
          >
            <Camera className="h-4 w-4" /> Tomar foto de la RQ
          </Button>
          <Button
            variant="outline"
            onClick={() => inputGaleriaRef.current?.click()}
            className="h-11 gap-2"
          >
            <ImageIcon className="h-4 w-4" /> Elegir de la galería
          </Button>
        </div>
        <Button
          variant="ghost"
          onClick={() => setPaso('confirmar')}
          className="w-full gap-2 text-teal-700 hover:bg-teal-100/60"
        >
          <ClipboardList className="h-4 w-4" /> Registrar sin foto (manual)
        </Button>
        <input
          ref={inputCamaraRef}
          type="file"
          accept="image/*"
          capture="environment"
          className="hidden"
          onChange={(e) => {
            alElegirFoto(e.target.files?.[0], 'inicio')
            e.currentTarget.value = ''
          }}
        />
        <input
          ref={inputGaleriaRef}
          type="file"
          accept="image/*"
          className="hidden"
          onChange={(e) => {
            alElegirFoto(e.target.files?.[0], 'inicio')
            e.currentTarget.value = ''
          }}
        />
        <div className="flex justify-end">
          <Button variant="ghost" size="sm" onClick={onCancelar} className="text-slate-500">
            Cancelar
          </Button>
        </div>
      </div>
    )
  }

  if (paso === 'recortar' && pendiente) {
    return (
      <RecortarImagenDialog
        open
        archivo={pendiente}
        origen={origenRecorte}
        onAplicar={(recorte) => {
          setPendiente(null)
          void procesar(recorte)
        }}
        onUsarCompleto={() => {
          const completo = pendiente
          setPendiente(null)
          void procesar(completo)
        }}
        onCancelar={cancelarRecorte}
      />
    )
  }

  if (paso === 'procesando') {
    return (
      <div className="rounded-xl border border-teal-100 bg-teal-50/40 p-6 space-y-4">
        <div className="flex items-center gap-3">
          <ScanLine className="h-5 w-5 text-teal-600 animate-pulse" />
          <p className="text-sm font-semibold text-teal-900">{etapa || 'Procesando…'}</p>
        </div>
        <Progress value={progreso} className="h-2" />
        <Button variant="outline" size="sm" onClick={reiniciar} className="gap-2">
          <RotateCcw className="h-3.5 w-3.5" /> Cancelar
        </Button>
      </div>
    )
  }

  // ── CONFIRMAR (con o sin foto) ──
  const fechaCorta = 'w-[130px] min-[430px]:w-auto'
  // Sugerencias del catálogo para la fila con el menú abierto (se recalcula
  // en cada render con el código actual de esa fila).
  const sugerencias = menuIdx != null ? sugerenciasPara(form.items[menuIdx]?.codigo ?? '') : []
  return (
    <div className="rounded-xl border border-teal-100 bg-white p-4 space-y-4">
      {!thumb ? (
        <div className="flex items-center justify-between rounded-lg border border-slate-100 bg-slate-50/70 px-3 py-2">
          <p className="text-xs text-slate-500 flex items-center gap-1.5">
            <ClipboardList className="h-3.5 w-3.5 text-teal-600" /> Registro manual — sin foto adjunta
          </p>
          <Button variant="ghost" size="sm" onClick={reiniciar} className="h-7 text-xs gap-1">
            <Camera className="h-3.5 w-3.5" /> Tomar foto
          </Button>
        </div>
      ) : (
        <div className="flex items-center gap-3">
          <img
            src={thumb}
            alt="Foto de la RQ"
            className="h-16 w-16 rounded-lg border object-cover shrink-0"
          />
          <Button
            variant="outline"
            size="sm"
            className="gap-1.5"
            onClick={() => {
              if (!originalRef.current) return
              // FIX auditoría 2026-11-12: re-cortar re-ejecuta el OCR y reconstruye
              // el form desde cero — avisar antes de descartar lo digitado a mano.
              if (!confirm('Reajustar el recorte re-ejecuta el OCR y rellena el formulario desde la foto: se pierden los cambios manuales ya digitados. ¿Continuar?')) return
              setPendiente(originalRef.current)
              setOrigenRecorte('confirmar')
              setPaso('recortar')
            }}
          >
            <Crop className="h-3.5 w-3.5" /> Reajustar recorte
          </Button>
        </div>
      )}

      {/* AVISOS DE RIGOR NUMÉRICO (Task 23): discrepancias entre lecturas
          — el usuario las verifica ANTES de registrar (revisión > corrección). */}
      {avisos.length > 0 && (
        <div className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2.5 space-y-1">
          <p className="flex items-center gap-1.5 text-xs font-bold text-amber-900">
            <TriangleAlert className="h-3.5 w-3.5" /> Verifica estos datos con el documento físico
          </p>
          <ul className="list-disc pl-6 text-[11px] text-amber-800 space-y-0.5">
            {avisos.map((a, i) => (
              <li key={i}>{a}</li>
            ))}
          </ul>
        </div>
      )}

      {/* Encabezado */}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <div className="space-y-1.5">
          <Label className="text-xs">Nº de RQ</Label>
          <Input
            inputMode="numeric"
            placeholder="0000191373"
            value={form.numeroRq}
            onChange={(e) => set('numeroRq', e.target.value)}
          />
        </div>
        <div className="space-y-1.5">
          <Label className="text-xs">Orden de producción</Label>
          <Input
            inputMode="numeric"
            placeholder="2026008121"
            value={form.ordenProduccion}
            onChange={(e) => set('ordenProduccion', e.target.value)}
          />
        </div>
        <div className="space-y-1.5">
          <Label className="text-xs">Solicitante</Label>
          <Input
            placeholder="Quien pide los materiales"
            value={form.solicitante}
            onChange={(e) => set('solicitante', e.target.value)}
          />
        </div>
        <div className="space-y-1.5">
          <Label className="text-xs">Código del producto</Label>
          <Input
            inputMode="numeric"
            placeholder="3000047"
            value={form.productoCodigo}
            onChange={(e) => set('productoCodigo', e.target.value)}
          />
        </div>
        <div className="space-y-1.5 sm:col-span-1 lg:col-span-2">
          <Label className="text-xs">Descripción del producto</Label>
          <Input
            placeholder="SYRUP KR PIÑA 5%…"
            value={form.productoDescripcion}
            onChange={(e) => set('productoDescripcion', e.target.value)}
          />
        </div>
        <div className="space-y-1.5">
          <Label className="text-xs">Fecha</Label>
          <Input
            type="date"
            className={fechaCorta}
            value={form.fecha}
            onChange={(e) => set('fecha', e.target.value)}
          />
        </div>
        <div className="space-y-1.5">
          <Label className="text-xs">Turno</Label>
          <Select value={form.turno} onValueChange={(v) => set('turno', v)}>
            <SelectTrigger
              title="Elige el turno al que pertenece esta RQ (ya no se deduce de la hora)"
              className={form.turno ? '' : 'text-slate-400'}
            >
              <SelectValue placeholder="Selecciona el turno…" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="T1">T1 (07:20 – 19:20)</SelectItem>
              <SelectItem value="T2">T2 (19:21 – 07:19)</SelectItem>
            </SelectContent>
          </Select>
          <p className="text-[10px] text-slate-400 leading-tight">
            Único turno de la RQ. El impreso de la hoja (004 = T1 · 005 = T2)
            lo pre-elige si el OCR lo leyó — cámbialo si la RQ llega de
            madrugada/tarde para OTRO turno.
          </p>
        </div>
        <div className="space-y-1.5">
          <Label className="text-xs">Línea de producción</Label>
          <Select
            value={form.linea}
            onValueChange={(v) => set('linea', v)}
          >
            <SelectTrigger
              title="Lista oficial de líneas — evita confusiones de la digitalización (OCR)"
              className={form.linea ? '' : 'text-slate-400'}
            >
              <SelectValue placeholder="Selecciona la línea…" />
            </SelectTrigger>
            <SelectContent className="max-h-64">
              {LINEAS_OPCIONES.map((l) => (
                <SelectItem key={l} value={l}>
                  {l}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <p className="text-[10px] text-slate-400 leading-tight">
            Lista oficial: Línea 1 a 20 y Materiales auxiliares. Si el OCR no
            la reconoce, elígela aquí (evita líneas escritas distinto).
          </p>
        </div>
        <div className="space-y-1.5 sm:col-span-2 lg:col-span-3">
          <Label className="text-xs">Notas (opcional)</Label>
          <Textarea
            rows={2}
            placeholder="Observaciones de la atención…"
            value={form.notas}
            onChange={(e) => set('notas', e.target.value)}
          />
        </div>
      </div>

      {/* Materiales */}
      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 className="text-sm font-bold text-slate-700">
            Materiales a atender ({form.items.length})
          </h4>
          <Button
            variant="outline"
            size="sm"
            className="gap-1 h-8"
            onClick={() => setForm((prev) => ({ ...prev, items: [...prev.items, itemVacio()] }))}
          >
            <Plus className="h-3.5 w-3.5" /> Agregar material
          </Button>
        </div>
        <p className="text-[11px] text-slate-500">
          {catError
            ? 'Catálogo no disponible: escribe la descripción y la unidad a mano.'
            : catalogo.length > 0
              ? 'Catálogo listo: al colocar el código se jala la descripción y la unidad del catálogo.'
              : 'Cargando catálogo…'}
        </p>

        {/* Desktop: tabla */}
        <div className="hidden md:block rounded-lg border overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-3 py-2 w-[110px]">Código</th>
                <th className="px-3 py-2">Descripción</th>
                <th className="px-3 py-2 w-[110px]">Cantidad</th>
                <th className="px-3 py-2 w-[90px]">Unidad</th>
                <th className="px-3 py-2 w-[44px]" />
              </tr>
            </thead>
            <tbody>
              {form.items.map((it, idx) => (
                <tr key={idx} className="border-t align-middle">
                  <td className="px-2 py-1.5">
                    <div className="relative">
                      <Input
                        className="h-8 font-mono"
                        inputMode="numeric"
                        autoComplete="off"
                        value={it.codigo}
                        onChange={(e) => onCodigoRq(idx, e.target.value)}
                        onFocus={() => {
                          if (it.codigo.trim()) {
                            setResaltado(0)
                            setMenuIdx(idx)
                          }
                        }}
                        onBlur={() => {
                          blurTimer.current = setTimeout(() => setMenuIdx(null), 130)
                        }}
                        onKeyDown={(e) => navMenu(e, idx, sugerencias)}
                      />
                      {menuIdx === idx && sugerencias.length > 0 && (
                        <div className="absolute z-30 top-full left-0 mt-0.5 w-full min-w-[240px] max-w-[300px] max-h-48 overflow-y-auto rounded-md border bg-white shadow-lg">
                          {sugerencias.map((c, si) => (
                            <button
                              key={`${c.codigo}-${si}`}
                              type="button"
                              className={`w-full text-left px-2.5 py-1.5 text-xs flex items-baseline gap-2 ${
                                si === resaltado ? 'bg-amber-50' : 'bg-white'
                              } hover:bg-amber-50`}
                              onMouseDown={(e) => {
                                e.preventDefault() // aplica antes del blur del input
                                aplicarSugerencia(idx, c)
                              }}
                            >
                              <span className="font-bold text-slate-800 w-14 shrink-0">{c.codigo}</span>
                              <span className="truncate text-slate-500">{c.descripcion}</span>
                              {c.un && <span className="ml-auto text-[9px] text-slate-400 shrink-0">{c.un}</span>}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  </td>
                  <td className="px-2 py-1.5">
                    <div className="flex items-center gap-1.5">
                      <Input
                        className="h-8"
                        placeholder={it.enCatalogo ? '' : 'Se autocompleta al escribir el código'}
                        value={it.descripcion}
                        onChange={(e) =>
                          setItem(idx, { descripcion: e.target.value, descripcionManual: Boolean(e.target.value.trim()) })
                        }
                      />
                      {it.enCatalogo && !it.matchPorDescripcion ? (
                        <span title="Del catálogo">
                          <CheckCircle2 className="h-4 w-4 text-emerald-500 shrink-0" />
                        </span>
                      ) : it.matchPorDescripcion && !it.revision ? (
                        <span title="Código adoptado por descripción — confírmalo">
                          <SearchCheck className="h-4 w-4 text-sky-500 shrink-0" />
                        </span>
                      ) : it.revision ? (
                        <span title="Fuera de catálogo — revisar">
                          <TriangleAlert className="h-4 w-4 text-amber-500 shrink-0" />
                        </span>
                      ) : it.codigo.trim() ? (
                        <span title="No está en catálogo">
                          <XCircle className="h-4 w-4 text-amber-500 shrink-0" />
                        </span>
                      ) : null}
                    </div>
                  </td>
                  <td className="px-2 py-1.5">
                    <Input
                      className="h-8 text-right"
                      inputMode="decimal"
                      value={it.cantidad}
                      onChange={(e) => setItem(idx, { cantidad: e.target.value })}
                    />
                  </td>
                  <td className="px-2 py-1.5">
                    <Input
                      className="h-8 uppercase"
                      value={it.unidad}
                      onChange={(e) =>
                        setItem(idx, { unidad: e.target.value.toUpperCase(), unidadManual: Boolean(e.target.value.trim()) })
                      }
                    />
                  </td>
                  <td className="px-2 py-1.5 text-center">
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-8 w-8 text-rose-500 hover:text-rose-700"
                      onClick={() =>
                        setForm((prev) => ({
                          ...prev,
                          items: prev.items.length > 1 ? prev.items.filter((_, i) => i !== idx) : [itemVacio()],
                        }))
                      }
                      title="Quitar material"
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {/* Móvil: tarjetas */}
        <div className="md:hidden space-y-2">
          {form.items.map((it, idx) => (
            <div key={idx} className="rounded-lg border p-2.5 space-y-2 bg-slate-50/50">
              <div className="flex items-center gap-2">
                <div className="relative flex-1">
                  <Input
                    className="h-9 font-mono"
                    inputMode="numeric"
                    autoComplete="off"
                    placeholder="Código"
                    value={it.codigo}
                    onChange={(e) => onCodigoRq(idx, e.target.value)}
                    onFocus={() => {
                      if (it.codigo.trim()) {
                        setResaltado(0)
                        setMenuIdx(idx)
                      }
                    }}
                    onBlur={() => {
                      blurTimer.current = setTimeout(() => setMenuIdx(null), 130)
                    }}
                    onKeyDown={(e) => navMenu(e, idx, sugerencias)}
                  />
                  {menuIdx === idx && sugerencias.length > 0 && (
                    <div className="absolute z-30 top-full left-0 mt-0.5 w-full min-w-[200px] max-h-48 overflow-y-auto rounded-md border bg-white shadow-lg">
                      {sugerencias.map((c, si) => (
                        <button
                          key={`${c.codigo}-${si}`}
                          type="button"
                          className={`w-full text-left px-2.5 py-1.5 text-xs flex items-baseline gap-2 ${
                            si === resaltado ? 'bg-amber-50' : 'bg-white'
                          } hover:bg-amber-50`}
                          onMouseDown={(e) => {
                            e.preventDefault()
                            aplicarSugerencia(idx, c)
                          }}
                        >
                          <span className="font-bold text-slate-800 w-14 shrink-0">{c.codigo}</span>
                          <span className="truncate text-slate-500">{c.descripcion}</span>
                          {c.un && <span className="ml-auto text-[9px] text-slate-400 shrink-0">{c.un}</span>}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
                {it.enCatalogo && !it.matchPorDescripcion ? (
                  <CheckCircle2 className="h-4 w-4 text-emerald-500 shrink-0" />
                ) : it.matchPorDescripcion && !it.revision ? (
                  <SearchCheck className="h-4 w-4 text-sky-500 shrink-0" />
                ) : it.revision ? (
                  <TriangleAlert className="h-4 w-4 text-amber-500 shrink-0" />
                ) : it.codigo.trim() ? (
                  <XCircle className="h-4 w-4 text-amber-500 shrink-0" />
                ) : null}
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-9 w-9 shrink-0 text-rose-500"
                  onClick={() =>
                    setForm((prev) => ({
                      ...prev,
                      items: prev.items.length > 1 ? prev.items.filter((_, i) => i !== idx) : [itemVacio()],
                    }))
                  }
                >
                  <Trash2 className="h-4 w-4" />
                </Button>
              </div>
              {(it.matchPorDescripcion || it.revision || (!it.enCatalogo && it.codigo.trim())) && (
                <p className="flex items-center gap-1 text-[10px] font-semibold text-slate-500">
                  {it.matchPorDescripcion && !it.revision ? (
                    <span className="inline-flex items-center gap-1 text-sky-700">
                      <SearchCheck className="h-3 w-3" /> código por descripción — confírmalo
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 text-amber-700">
                      <TriangleAlert className="h-3 w-3" />{' '}
                      {it.revision ? 'fuera de catálogo — corrige el código' : 'no está en catálogo'}
                    </span>
                  )}
                </p>
              )}
              <Input
                className="h-9"
                placeholder={it.enCatalogo ? 'Descripción' : 'Descripción (se autocompleta con el código)'}
                value={it.descripcion}
                onChange={(e) =>
                  setItem(idx, { descripcion: e.target.value, descripcionManual: Boolean(e.target.value.trim()) })
                }
              />
              <div className="flex gap-2">
                <Input
                  className="h-9 flex-1 text-right"
                  inputMode="decimal"
                  placeholder="Cantidad"
                  value={it.cantidad}
                  onChange={(e) => setItem(idx, { cantidad: e.target.value })}
                />
                <Input
                  className="h-9 w-20 uppercase"
                  placeholder="UN"
                  value={it.unidad}
                  onChange={(e) =>
                    setItem(idx, { unidad: e.target.value.toUpperCase(), unidadManual: Boolean(e.target.value.trim()) })
                  }
                />
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Acciones */}
      <div className="flex flex-col-reverse sm:flex-row gap-2 sm:justify-end">
        <Button variant="outline" onClick={reiniciar} disabled={saving} className="gap-2 h-10">
          <RotateCcw className="h-4 w-4" /> Otra foto
        </Button>
        <Button
          onClick={guardar}
          disabled={saving}
          className="gap-2 h-10 bg-gradient-to-r from-teal-500 to-cyan-600 text-white hover:from-teal-600 hover:to-cyan-700"
        >
          {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <PackageOpen className="h-4 w-4" />}
          Registrar RQ
        </Button>
      </div>

      {form.items.some((i) => i.revision) && (
        <p className="text-[11px] text-amber-600 flex items-center gap-1.5">
          <Badge variant="outline" className="border-amber-300 text-amber-700 text-[10px]">
            revisar
          </Badge>
          Hay materiales fuera del catálogo o con datos dudosos — corrígelos antes de registrar.
        </p>
      )}
    </div>
  )
}
