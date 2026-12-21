'use client'

/**
 * RACKLY — Atención · Exportación a EXCEL del reporte de atención a líneas.
 *
 * Formato pedido por el usuario (2026-10-29):
 *   · Hoja 1 "RQs"             → TODOS los encabezados (1 fila por RQ).
 *   · Hoja 2 "Materiales"      → 1 fila por MATERIAL de cada RQ: pedido vs
 *                                atendido, quién y cuándo lo atendió.
 *   · Hoja 3 "Salidas (tomas)" → el LEDGER de salidas: 1 fila por toma con
 *                                ubicación, LOTE y F. VENCIMIENTO (resuelto
 *                                desde movimientos), saldo y usuario.
 *   · Hoja 4 "Resumen artículo"→ agregado POR ARTÍCULO atendido (pedido,
 *                                atendido, pendiente, %, RQs, usuarios).
 *   · Hoja 5 "Dashboard"       → KPIs + tablas por día/línea y top de
 *                                artículos, listo para presentar/imprimir.
 *
 * 2026-11-12: además exporta el TABLERO por línea (exportarExcelTablero,
 * hoja única con la presentación del pivot del usuario: LINEA · PRODUCTO ·
 * sku · DESCRIPCION · Suma de CANTIDAD — sumado por código y sin
 * subtotales por línea).
 *
 * Patrón idéntico a guia-excel.ts: armado de datos PURO (testeable con
 * esbuild+node); solo exportarExcelAtencion() toca el navegador (descarga
 * directa vía xlsx-js-style — 'xlsx' CE no escribe estilos).
 */

import type { DatosReporte, ReporteRq, ReporteItem, ReporteToma, KpisAtencion, SerieDia, SerieLinea, TopArticulo, ResumenArticulo } from '@/lib/rackly/atencion-reporte'
import { kpisAtencion, resumenPorArticulo, serieRqsPorDia, serieRqsPorLinea, topArticulosAtendidos } from '@/lib/rackly/atencion-reporte'
import type { FilaTablero, FilaTableroPorRq } from '@/lib/rackly/atencion-tablero'
import { turnoDeToma } from '@/lib/rackly/atencion-tablero'
import { fechaHoraLima, redondearCantidad } from '@/lib/rackly/formato'
import type { CierreAlmacen } from '@/lib/rackly/cierre-almacen'

type Celda = { s?: Record<string, unknown>; t?: string; v?: unknown   /** Formato numérico de la celda (xlsx-js-style), p. ej. «#,##0». */
  z?: string
}

/** Cantidad legible: 3 decimales como máximo (mismo criterio que la UI). */
const cant3 = (n: number) => Math.round(n * 1000) / 1000

/** ISO timestamp → fecha/hora local legible ('' si vacío). */
const fh = (iso: string) => (iso ? new Date(iso).toLocaleString('es-PE') : '')

/** Nombre del archivo: Reporte_Atencion_Lineas_2026-10-29.xlsx */
export function nombreArchivoReporte(): string {
  const d = new Date()
  const mm = String(d.getMonth() + 1).padStart(2, '0')
  const dd = String(d.getDate()).padStart(2, '0')
  return `Reporte_Atencion_Lineas_${d.getFullYear()}-${mm}-${dd}.xlsx`
}

// ═══════════════════════════════════════════════════════════════════
// FILAS de cada hoja (PURO — json_to_sheet consume estos objetos)
// ═══════════════════════════════════════════════════════════════════

export function filasHojaRqs(rqs: ReporteRq[]): Record<string, string | number>[] {
  return rqs.map((r, i) => ({
    'Nº': i + 1,
    'Nº RQ': r.numeroRq,
    'Fecha': r.fecha,
    'Turno hoja': r.turnoRq || '',
    'Turno sistema': r.turno,
    'OP': r.ordenProduccion,
    'Producto': r.productoCodigo,
    'Descripción producto': r.productoDescripcion,
    'Línea': r.linea,
    'Solicitante': r.solicitante,
    'Estado': r.estado,
    'Registró': r.usuarioNombre,
    'Registrado (fecha/hora)': fh(r.createdAt),
    'Notas': r.notas,
  }))
}

export function filasHojaMateriales(
  rqs: ReporteRq[],
  items: ReporteItem[]
): Record<string, string | number>[] {
  const rq = new Map(rqs.map((r) => [r.id, r]))
  return items.map((it, i) => {
    const h = rq.get(it.rqId)
    // Normalizado: sin él un residuo float (7e-14) marcaba 'Parcial' un ítem
    // que la app muestra Completo — contradicción en la misma fila (auditoría 2026-12-18).
    const pendiente = redondearCantidad(Math.max(it.cantidad - it.cantidadAtendida, 0))
    return {
      'Nº': i + 1,
      'Nº RQ': h?.numeroRq ?? '',
      'Fecha RQ': h?.fecha ?? '',
      'Turno hoja': h?.turnoRq ?? '',
      'Línea': h?.linea ?? '',
      'Solicitante': h?.solicitante ?? '',
      'Código': it.codigo,
      'Descripción': it.descripcion,
      'Und': it.unidad,
      'Cant. pedida': cant3(it.cantidad),
      'Cant. atendida': cant3(it.cantidadAtendida),
      'Pendiente': cant3(pendiente),
      'Estado': pendiente === 0 ? 'Completo' : it.cantidadAtendida > 0 ? 'Parcial' : 'Pendiente',
      'Atendió': it.usuarioAtencion,
      'Atendido (fecha/hora)': fh(it.atendidoEn),
      // 2026-12-02: vencimiento capturado por producto en la atención.
      'F. vencimiento': it.fechaVencimiento,
      'Sin venc.': it.sinVencimiento ? 'SÍ' : '',
    }
  })
}

export function filasHojaSalidas(
  rqs: ReporteRq[],
  items: ReporteItem[],
  tomas: ReporteToma[],
  vencimientos: Map<string, string>
): Record<string, string | number>[] {
  const rq = new Map(rqs.map((r) => [r.id, r]))
  const item = new Map(items.map((it) => [it.id, it]))
  // Orden propio de la hoja (cronológico ASC): el loader ahora entrega las
  // tomas DESC (para que el tope de 20k nunca recorte lo reciente) — la hoja
  // define SU orden y no depende del array que llega.
  const ordenadas = [...tomas].sort((a, b) => a.creadoEn.localeCompare(b.creadoEn))
  return ordenadas.map((t, i) => {
    const h = rq.get(t.rqId)
    const it = item.get(t.itemId)
    const venc = t.lote.trim() ? (vencimientos.get(`${t.codigo}|${t.lote}`) ?? '') : ''
    return {
      'Nº': i + 1,
      // 2026-12-16 (CIERRE DE ALMACÉN): la salida se reporta con su FECHA
      // DE ALMACÉN operativa (la cerrada por el almacenero) y el TURNO en
      // curso; 'Hora real' conserva el reloj cronológico de auditoría.
      'Fecha salida': fh(t.creadoEn),
      'Fecha almacén': t.fechaAlmacen,
      'Turno almacén': t.turnoAlmacen,
      'Hora real': fh(t.creadoEn),
      'Nº RQ': h?.numeroRq ?? '',
      'Fecha RQ': h?.fecha ?? '',
      'Turno hoja': h?.turnoRq ?? '',
      'Línea': h?.linea ?? '',
      'Código': t.codigo,
      'Descripción': it?.descripcion ?? '',
      'Und': it?.unidad ?? '',
      'Tipo': t.origen === 'reversa' ? 'REVERSA' : 'Salida',
      'Origen': t.origen,
      'Cantidad': cant3(t.cantidad),
      'Ubicación': t.ubicacion,
      'Lote': t.lote,
      'F. vencimiento': venc,
      // 2026-12-02: vencimiento del PRODUCTO capturado en la atención (el
      // de arriba es el del LOTE según movimientos; pueden diferir).
      'F. venc. ítem': it?.fechaVencimiento ?? '',
      'Sin venc.': it?.sinVencimiento ? 'SÍ' : '',
      'Saldo tras toma': t.saldoResultante === null ? '' : cant3(t.saldoResultante),
      'Atendió': t.usuarioNombre,
      // FIX 2026-11-12: el ledger traía turno VACÍO (309/309 filas — la RPC
      // no lo enviaba; el trigger trg_rq_tomas_turno lo llena desde hoy).
      // Los históricos se DERIVAN de la hora de la salida (regla del almacén,
      // hora Lima) — nunca queda vacío ni el pivot lo pierde.
      'Turno salida': turnoDeToma(t),
    }
  })
}

/**
 * Hoja «Movimiento por artículo» (2026-12-05): el desglose del desglosable
 * en papel — CADA atención de cada artículo con su fecha y hora Lima,
 * agrupado por RQ y artículo, cronológico dentro de cada uno. La reversa va
 * con cantidad negativa y Tipo REVERSA (mismo criterio que Salidas (tomas)).
 * PURO: json_to_sheet la consume directo; no toca las hojas existentes.
 */
export function filasHojaMovimiento(
  rqs: ReporteRq[],
  items: ReporteItem[],
  tomas: ReporteToma[]
): Record<string, string | number>[] {
  const rq = new Map(rqs.map((r) => [r.id, r]))
  const item = new Map(items.map((it) => [it.id, it]))
  const ordenadas = [...tomas].sort((a, b) => {
    const ra = rq.get(a.rqId)?.numeroRq ?? ''
    const rb = rq.get(b.rqId)?.numeroRq ?? ''
    if (ra !== rb) return ra < rb ? -1 : 1
    if (a.codigo !== b.codigo) return a.codigo < b.codigo ? -1 : 1
    return a.creadoEn < b.creadoEn ? -1 : a.creadoEn > b.creadoEn ? 1 : 0
  })
  return ordenadas.map((t, i) => {
    const h = rq.get(t.rqId)
    const it = item.get(t.itemId)
    const { fecha, hora } = fechaHoraLima(t.creadoEn)
    const rev = t.revisadoEn ? fechaHoraLima(t.revisadoEn) : { fecha: '', hora: '' }
    return {
      'Nº': i + 1,
      'Nº RQ': h?.numeroRq ?? '',
      'Línea': h?.linea ?? '',
      'Código': t.codigo,
      'Descripción': it?.descripcion ?? '',
      'Und': it?.unidad ?? '',
      'Fecha': fecha,
      'Hora': hora,
      'Fecha almacén': t.fechaAlmacen,
      'Turno almacén': t.turnoAlmacen,
      'Tipo': t.origen === 'reversa' ? 'REVERSA' : 'Salida',
      'Cantidad': cant3(t.cantidad),
      'Atendió': t.usuarioNombre,
      'Origen': t.origen,
      'Ubicación': t.ubicacion,
      'Turno salida': turnoDeToma(t),
      // Check INFORMATIVO de auditoría (2026-12-07): no cambia cantidades.
      'Revisado': t.revisado ? 'SÍ' : '—',
      'Revisó': t.revisado ? t.revisadoPor : '',
      'Fecha revisión': t.revisado && rev.fecha ? `${rev.fecha} ${rev.hora}` : '',
    }
  })
}

/** Hoja «Cierres» (2026-12-16, flujo Big Magic): historial del CIERRE DE
 *  ALMACÉN — cada cambio de fecha operativa con quién y su HORA REAL de
 *  auditoría. PURO: json_to_sheet la consume directo. */
export function filasHojaCierres(cierres: CierreAlmacen[]): Record<string, string | number>[] {
  return [...cierres]
    .reverse() // listarCierres viene DESC → la hoja queda cronológica ASC
    .map((c, i) => {
      const { fecha, hora } = fechaHoraLima(c.cerradoAt)
      return {
        'Nº': i + 1,
        'Fecha de almacén': c.fechaAlmacen,
        'Turno cerrado': c.turno,
        'Cerró': c.cerradoPor,
        'Fecha real cierre': fecha,
        'Hora real cierre': hora,
      }
    })
}

export function filasHojaResumen(resumen: ResumenArticulo[]): Record<string, string | number>[] {
  return resumen.map((r, i) => ({
    'Nº': i + 1,
    'Código': r.codigo,
    'Descripción': r.descripcion,
    'Und': r.unidad,
    'Nº de RQs': r.numRqs,
    'Total pedido': cant3(r.totalPedido),
    'Total atendido': cant3(r.totalAtendido),
    'Pendiente': cant3(r.pendiente),
    '% atendido': r.pctAtendido,
    '1ª atención': fh(r.primeraAtencion),
    'Última atención': fh(r.ultimaAtencion),
    'Usuarios': r.usuarios.join(', '),
  }))
}
// ═══════════════════════════════════════════════════════════════════
// HOJA DASHBOARD (bloques KPI + por día + por línea + top artículos)
// ═══════════════════════════════════════════════════════════════════

/** Tabla 2D del bloque dashboard: encabezado + filas (PURO). */
export function tablaDashboard(
  kpis: KpisAtencion,
  porDia: SerieDia[],
  porLinea: SerieLinea[],
  top: TopArticulo[]
): (string | number)[][] {
  const filas: (string | number)[][] = []
  filas.push(['REPORTE DE ATENCIÓN A LÍNEAS — RESUMEN'])
  filas.push([`Generado: ${new Date().toLocaleString('es-PE')}`])
  filas.push([])
  filas.push(['INDICADORES', ''])
  filas.push(['RQs totales', kpis.totalRqs])
  filas.push(['RQs pendientes', kpis.pendientes])
  filas.push(['RQs en proceso', kpis.enProceso])
  filas.push(['RQs atendidas (completas)', kpis.atendidas])
  filas.push(['Materiales (ítems)', kpis.materiales])
  filas.push(['Materiales completados', kpis.materialesAtendidos])
  filas.push(['% de atención (materiales)', kpis.pctAtencion])
  filas.push(['Unidades pedidas', cant3(kpis.unidadesPedidas)])
  filas.push(['Unidades atendidas', cant3(kpis.unidadesAtendidas)])
  filas.push([])
  filas.push(['RQs POR DÍA', ''])
  filas.push(['Día', 'Registradas', 'Atendidas'])
  for (const d of porDia) filas.push([d.dia, d.rqs, d.atendidas])
  filas.push([])
  filas.push(['RQs POR LÍNEA', ''])
  filas.push(['Línea', 'RQs', 'Atendidas'])
  for (const l of porLinea) filas.push([l.linea, l.rqs, l.atendidas])
  filas.push([])
  filas.push(['TOP ARTÍCULOS ATENDIDOS', ''])
  filas.push(['Código', 'Descripción', 'Atendido', 'Pedido', 'Und'])
  for (const t of top) filas.push([t.codigo, t.descripcion, cant3(t.atendido), cant3(t.pedido), t.unidad])
  return filas
}

// ═══════════════════════════════════════════════════════════════════
// HOJA TABLERO (pedido 2026-11-12 — misma presentación del pivot actual:
// filtros FECHA + TURNO y columnas LINEA · PRODUCTO · sku · DESCRIPCION ·
// Suma de CANTIDAD. 2.ª iteración (2026-11-12): las filas ya vienen
// SUMADAS por línea+sku (construirTablero) y SIN los totales de cada
// línea — solo cierra con el TOTAL GENERAL.
// 2026-12-07 (reporte del almacén: «sumando restando desde otros RQ»):
// filas POR OP — columna OP entre PRODUCTO y CODIGO; el mismo código para
// OPs distintas va en filas separadas, nunca se suman RQs de OPs distintas.
// ═══════════════════════════════════════════════════════════════════

export function nombreArchivoTablero(desde: string, hasta: string): string {
  const hoy = new Date()
  const mm = String(hoy.getMonth() + 1).padStart(2, '0')
  const dd = String(hoy.getDate()).padStart(2, '0')
  return `Tablero_Atenciones_Linea_${desde}_${hasta}_${hoy.getFullYear()}${mm}${dd}.xlsx`
}

/**
 * AOA de la hoja Tablero (PURO): título + filtros + tabla sumada por
 * línea+sku con TOTAL GENERAL al cierre. Marcadores para el estilista:
 * la fila cuyo primer valor es 'LINEA' es la cabecera; 'TOTAL GENERAL'
 * cierra. Sin subtotales por línea (pedido 2026-11-12).
 */
export function tablaTablero(
  fecha: string,
  turnos: string[],
  filas: FilaTablero[]
): (string | number | null)[][] {
  const filas2d: (string | number | null)[][] = []
  filas2d.push(['TABLERO DE ATENCIONES POR LÍNEA Y MATERIALES AUXILIARES'])
  filas2d.push([])
  // Formato EXACTO del archivo modelo del usuario (2026-12-02): una sola
  // FECHA + TURNO en líneas propias (el espacio final de FECHA es del
  // modelo), SIN línea de «Salidas NETAS…» y SIN TOTAL GENERAL.
  filas2d.push([`FECHA: ${fecha} `])
  filas2d.push([`TURNO: ${turnos.join(' · ')}`])
  filas2d.push([])
  // 2026-12-17: columna RQ al final — cada cifra se traza a su RQ (la OP
  // puede recibir material de varias RQs; p. ej. STRETCH 57347 del turno
  // T2 del 16/12: 153 de la RQ 0000201607 en Línea 1 y 306 de la 0000008259
  // en Línea 4). RAL: sin RQ → celda vacía (su trazo es el Nº documento/OP).
  filas2d.push(['LINEA', 'PRODUCTO', 'OP', 'CODIGO', 'DESCRIPCIÓN', 'CANTIDAD', 'RQ'])

  // Grupos estilo tabla dinámica: la LÍNEA solo en la primera fila de su
  // grupo y el PRODUCTO solo cuando cambia dentro de la línea (las celdas
  // se COMBINAN en mergesDeTablero). La OP identifica la fila (2026-12-07:
  // filas POR OP — no se suman RQs de OPs distintas).
  let lineaAnterior: string | null = null
  let productoAnterior: string | null = null
  for (const f of filas) {
    const nuevaLinea = f.linea !== lineaAnterior
    const nuevoProducto = nuevaLinea || f.producto !== productoAnterior
    filas2d.push([
      nuevaLinea ? f.linea : '',
      nuevoProducto ? f.producto : '',
      f.op,
      f.sku,
      f.descripcion,
      Math.round(f.cantidad * 1000) / 1000,
      // Orden determinista aunque el llamador pase el array sin ordenar
      // (el builder ya lo entrega ordenado — render defensivo).
      [...(f.rqNumeros ?? [])].sort().join(', '),
    ])
    // MEJORA 2026-12-21 (pedido del almacén): bajo CADA SKU, QUIÉN atendió —
    // nombres únicos de las tomas (RQ) o del ítem culminado (RAL), igual que
    // la hoja Materiales del Excel de RQs trae su columna «Atendió». La fila
    // SIEMPRE existe (paso fijo de 2 renglones) para que mergesDeTablero sea
    // determinista; `?? []` aguanta fixtures viejos sin el campo.
    const atendidos = (f.atendidos ?? []).join(', ') || '(sin registro)'
    filas2d.push([null, null, null, null, `Atendió: ${atendidos}`, null, null])
    lineaAnterior = f.linea
    productoAnterior = f.producto
  }
  return filas2d
}

/**
 * Rangos COMBINADOS de la hoja Tablero (PURO): título A1:E1 + cada grupo
 * de LÍNEA (col A) y cada tramo de PRODUCTO consecutivo dentro de la línea
 * (col B) — la misma presentación de la tabla dinámica del usuario.
 */
export type RangoCombinado = {
  s: { r: number; c: number }
  e: { r: number; c: number }
}

export function mergesDeTablero(filas: FilaTablero[]): RangoCombinado[] {
  const merges: RangoCombinado[] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: 6 } }]
  const inicioDatos = 6 // fila 7 del Excel (encabezado en la 6)
  // MEJORA 2026-12-21: cada SKU ocupa DOS renglones (el SKU + su fila
  // «Atendió: …» debajo) — los grupos combinados de LÍNEA/PRODUCTO abarcan
  // ambos renglones de cada fila del grupo.
  const renglonDe = (i: number) => inicioDatos + 2 * i // primer renglón del SKU i
  let i = 0
  while (i < filas.length) {
    let j = i
    while (j < filas.length && filas[j].linea === filas[i].linea) j++
    if (j - i > 1) {
      merges.push({ s: { r: renglonDe(i), c: 0 }, e: { r: renglonDe(j - 1) + 1, c: 0 } })
    }
    let k = i
    while (k < j) {
      let m = k
      while (m < j && filas[m].producto === filas[k].producto) m++
      if (m - k > 1) {
        merges.push({ s: { r: renglonDe(k), c: 1 }, e: { r: renglonDe(m - 1) + 1, c: 1 } })
      }
      k = m
    }
    i = j
  }
  return merges
}

// ═══════════════════════════════════════════════════════════════════
// ESTILOS (xlsx-js-style) — paleta sobria de impresión
// ═══════════════════════════════════════════════════════════════════

const BORDE = {
  top: { style: 'thin', color: { rgb: 'B9C4D0' } },
  bottom: { style: 'thin', color: { rgb: 'B9C4D0' } },
  left: { style: 'thin', color: { rgb: 'B9C4D0' } },
  right: { style: 'thin', color: { rgb: 'B9C4D0' } },
}

const EST = {
  cabTabla: {
    font: { bold: true, sz: 10, color: { rgb: 'FFFFFF' } },
    fill: { fgColor: { rgb: '2E5A88' } },
    alignment: { horizontal: 'center', vertical: 'center', wrapText: true },
    border: BORDE,
  },
  seccion: {
    font: { bold: true, sz: 11, color: { rgb: '1E3A5F' } },
    fill: { fgColor: { rgb: 'EEF2F7' } },
    alignment: { horizontal: 'left', vertical: 'center' },
  },
  total: {
    font: { bold: true, sz: 10, color: { rgb: '1E3A5F' } },
    fill: { fgColor: { rgb: 'E4EBF3' } },
    alignment: { horizontal: 'left', vertical: 'center' },
  },
  totalGeneral: {
    font: { bold: true, sz: 12, color: { rgb: 'FFFFFF' } },
    fill: { fgColor: { rgb: '2E5A88' } },
    alignment: { horizontal: 'left', vertical: 'center' },
  },
  titulo: {
    font: { bold: true, sz: 14, color: { rgb: 'FFFFFF' } },
    fill: { fgColor: { rgb: '1E3A5F' } },
    alignment: { horizontal: 'center', vertical: 'center' },
  },
}

/** Cabecera de una tabla json_to_sheet con estilo + anchos. */
function estilizarTabla(
  ws: Record<string, unknown>,
  XLSX: typeof import('xlsx'),
  anchos: { wch: number }[]
): void {
  const rango = XLSX.utils.decode_range((ws['!ref'] as string) || 'A1')
  for (let C = rango.s.c; C <= rango.e.c; C++) {
    const addr = XLSX.utils.encode_cell({ r: 0, c: C })
    if (addr in ws) (ws[addr] as Celda).s = EST.cabTabla
  }
  ws['!cols'] = anchos
  ws['!margins'] = { left: 0.3, right: 0.3, top: 0.4, bottom: 0.4, header: 0.2, footer: 0.2 }
}

// ═══════════════════════════════════════════════════════════════════
// EXPORTADOR (única función que toca el navegador)
// ═══════════════════════════════════════════════════════════════════

/**
 * Genera y DESCARGA el .xlsx del reporte de atención. Devuelve el nombre
 * del archivo (para el toast). La libra entra en memoria solo al exportar.
 */
export async function exportarExcelAtencion(
  datos: DatosReporte,
  /** 2026-12-16: historial de cierres (opcional para compatibilidad). */
  cierres?: CierreAlmacen[]
): Promise<string> {
  const XLSX = (await import('xlsx-js-style')) as unknown as typeof import('xlsx')
  const wb = XLSX.utils.book_new()

  const kpis = kpisAtencion(datos.rqs, datos.items)
  const resumen = resumenPorArticulo(datos.items, datos.rqs)
  const porDia = serieRqsPorDia(datos.rqs)
  const porLinea = serieRqsPorLinea(datos.rqs)
  const top = topArticulosAtendidos(datos.items)

  // ── Hoja 1: RQs ──
  const wsRqs = XLSX.utils.json_to_sheet(filasHojaRqs(datos.rqs))
  estilizarTabla(wsRqs, XLSX, [
    { wch: 5 }, { wch: 14 }, { wch: 11 }, { wch: 10 }, { wch: 12 }, { wch: 12 },
    { wch: 11 }, { wch: 34 }, { wch: 9 }, { wch: 30 }, { wch: 11 }, { wch: 24 },
    { wch: 19 }, { wch: 26 },
  ])
  XLSX.utils.book_append_sheet(wb, wsRqs, 'RQs')

  // ── Hoja 2: Materiales ──
  const wsMat = XLSX.utils.json_to_sheet(filasHojaMateriales(datos.rqs, datos.items))
  estilizarTabla(wsMat, XLSX, [
    { wch: 5 }, { wch: 14 }, { wch: 11 }, { wch: 10 }, { wch: 9 }, { wch: 26 },
    { wch: 10 }, { wch: 36 }, { wch: 7 }, { wch: 12 }, { wch: 13 }, { wch: 11 },
    { wch: 10 }, { wch: 24 }, { wch: 19 }, { wch: 13 }, { wch: 9 },
  ])
  XLSX.utils.book_append_sheet(wb, wsMat, 'Materiales')

  // ── Hoja 3: Salidas (tomas) ──
  const wsSal = XLSX.utils.json_to_sheet(
    filasHojaSalidas(datos.rqs, datos.items, datos.tomas, datos.vencimientos)
  )
  estilizarTabla(wsSal, XLSX, [
    { wch: 5 }, { wch: 19 }, { wch: 13 }, { wch: 12 }, { wch: 11 }, { wch: 19 }, { wch: 14 }, { wch: 11 }, { wch: 10 }, { wch: 9 },
    { wch: 10 }, { wch: 36 }, { wch: 7 }, { wch: 10 }, { wch: 10 }, { wch: 12 },
    { wch: 16 }, { wch: 12 }, { wch: 13 }, { wch: 14 }, { wch: 24 }, { wch: 10 },
    { wch: 13 }, { wch: 9 },
  ])
  XLSX.utils.book_append_sheet(wb, wsSal, 'Salidas (tomas)')

  // ── Hoja 3b: Movimiento por artículo (desglose de cada atención) ──
  const wsMov = XLSX.utils.json_to_sheet(filasHojaMovimiento(datos.rqs, datos.items, datos.tomas))
  estilizarTabla(wsMov, XLSX, [
    { wch: 5 }, { wch: 14 }, { wch: 11 }, { wch: 11 }, { wch: 36 }, { wch: 7 },
    { wch: 11 }, { wch: 8 }, { wch: 13 }, { wch: 12 }, { wch: 10 }, { wch: 12 }, { wch: 24 }, { wch: 10 },
    { wch: 16 }, { wch: 9 },
  ])
  XLSX.utils.book_append_sheet(wb, wsMov, 'Movimiento por artículo')

  // ── Hoja 4: Resumen por artículo ──
  const wsRes = XLSX.utils.json_to_sheet(filasHojaResumen(resumen))
  estilizarTabla(wsRes, XLSX, [
    { wch: 5 }, { wch: 10 }, { wch: 36 }, { wch: 7 }, { wch: 10 }, { wch: 13 },
    { wch: 14 }, { wch: 11 }, { wch: 10 }, { wch: 19 }, { wch: 19 }, { wch: 30 },
  ])
  XLSX.utils.book_append_sheet(wb, wsRes, 'Resumen artículo')

  // ── Hoja 5: Dashboard (bloques, listo para presentar) ──
  const wsDash = XLSX.utils.aoa_to_sheet(tablaDashboard(kpis, porDia, porLinea, top))
  aplicarEstilosDashboard(wsDash, XLSX)
  XLSX.utils.book_append_sheet(wb, wsDash, 'Dashboard')

  // ── Hoja 6: Cierres de almacén (2026-12-16, solo si hay historial) ──
  if (cierres && cierres.length > 0) {
    const wsCie = XLSX.utils.json_to_sheet(filasHojaCierres(cierres))
    estilizarTabla(wsCie, XLSX, [
      { wch: 5 }, { wch: 16 }, { wch: 12 }, { wch: 28 }, { wch: 17 }, { wch: 16 },
    ])
    XLSX.utils.book_append_sheet(wb, wsCie, 'Cierres')
  }

  const nombre = nombreArchivoReporte()
  XLSX.writeFile(wb, nombre)
  return nombre
}

/**
 * Genera y DESCARGA el .xlsx del TABLERO por línea (2 hojas). Devuelve el
 * nombre del archivo. La agregación (construirTablero) ya viene lista.
 *
 * 2026-12-07 (pedido del almacén): HOJA 2 «Por RQ» — las mismas cantidades
 * del Tablero pero por NÚMERO DE RQ (cada RQ deja su fila por código), para
 * trazar cada suma de la hoja 1 hasta la RQ que la originó. Mismo filtro
 * (fecha/turnos) y mismo gate Big Magic que la hoja 1.
 */
export async function exportarExcelTablero(args: {
  fecha: string
  turnos: string[]
  filas: FilaTablero[]
  filasPorRq: FilaTableroPorRq[]
}): Promise<string> {
  const XLSX = (await import('xlsx-js-style')) as unknown as typeof import('xlsx')
  const wb = XLSX.utils.book_new()
  const ws = XLSX.utils.aoa_to_sheet(tablaTablero(args.fecha, args.turnos, args.filas))
  ws['!merges'] = mergesDeTablero(args.filas)
  aplicarEstilosTablero(ws, XLSX)
  XLSX.utils.book_append_sheet(wb, ws, 'Tablero')

  // ── Hoja 2: Por RQ (trazabilidad de cada suma del Tablero) ──
  const wsRq = XLSX.utils.aoa_to_sheet(tablaTableroPorRq(args.fecha, args.turnos, args.filasPorRq))
  wsRq['!merges'] = mergesTableroPorRq()
  aplicarEstilosTableroPorRq(wsRq, XLSX)
  XLSX.utils.book_append_sheet(wb, wsRq, 'Por RQ')

  const nombre = nombreArchivoTablero(args.fecha, args.fecha)
  XLSX.writeFile(wb, nombre)
  return nombre
}

/** Estilos del tablero: título + cabecera (fila 6) + CANTIDAD #,##0 y los
 *  anchos EXACTOS del archivo modelo del usuario (2026-12-02). */
function aplicarEstilosTablero(
  ws: Record<string, unknown>,
  XLSX: typeof import('xlsx'),
): void {
  const rango = XLSX.utils.decode_range((ws['!ref'] as string) || 'A1')
  for (let R = rango.s.r; R <= rango.e.r; R++) {
    for (let C = rango.s.c; C <= 6; C++) {
      const addr = XLSX.utils.encode_cell({ r: R, c: C })
      if (!(addr in ws)) continue
      const celda = ws[addr] as Celda
      if (R === 0) celda.s = EST.titulo
      else if (R === 5) celda.s = EST.cabTabla
      else if (R >= 6 && (R - 6) % 2 === 1) {
        // MEJORA 2026-12-21: renglón «Atendió: …» bajo cada SKU — cursiva
        // pequeña gris para no competir visualmente con los datos.
        celda.s = {
          font: { sz: 8, italic: true, color: { rgb: '5A6B7F' } },
          alignment: { horizontal: 'left', vertical: 'center' },
        }
      } else if (C === 5 && R >= 6) {
        celda.s = {
          font: { sz: 10 },
          alignment: { horizontal: 'right', vertical: 'center' },
        }
        celda.z = '#,##0'
      } else if (C === 6 && R >= 6) {
        // Columna RQ: texto pequeño, una o varias RQs separadas por coma.
        celda.s = {
          font: { sz: 9 },
          alignment: { horizontal: 'left', vertical: 'center' },
        }
      }
    }
  }
  ws['!cols'] = [
    { wch: 21.71 },
    { wch: 78.57 },
    { wch: 13.29 },
    { wch: 11.29 },
    { wch: 62.57 },
    { wch: 16.86 },
    { wch: 22 },
  ]
  ws['!margins'] = { left: 0.3, right: 0.3, top: 0.4, bottom: 0.4, header: 0.2, footer: 0.2 }
}

// ═══════════════════════════════════════════════════════════════════════
// HOJA 2 «Por RQ» (2026-12-07, pedido del almacén): las cantidades del
// Tablero desglosadas POR NÚMERO DE RQ — trazabilidad de cada suma. Mismo
// layout que la hoja 1 (título, FECHA/TURNO, cabecera en fila 6) con una
// columna RQ extra; filas planas (sin celdas combinadas) para poder
// filtrar en Excel. Ordenada por CÓDIGO: cada código del Tablero tiene
// sus RQ juntas y su fila del Tablero = la suma de esas filas.
// ═══════════════════════════════════════════════════════════════════════

/** AOA de la hoja Por RQ (PURO): título + filtros + tabla RQ×código. */
export function tablaTableroPorRq(
  fecha: string,
  turnos: string[],
  filas: FilaTableroPorRq[]
): (string | number)[][] {
  const filas2d: (string | number)[][] = []
  filas2d.push(['CANTIDADES POR NÚMERO DE RQ — TRAZABILIDAD DEL TABLERO'])
  filas2d.push([])
  filas2d.push([`FECHA: ${fecha} `])
  filas2d.push([`TURNO: ${turnos.join(' · ')}`])
  filas2d.push([])
  filas2d.push(['LINEA', 'PRODUCTO', 'OP', 'RQ', 'CODIGO', 'DESCRIPCIÓN', 'CANTIDAD', 'ATENDIÓ'])
  // Filas PLANAS: todo el valor en cada fila (sin grupos combinados) —
  // cada línea es una RQ × un código y se puede filtrar/pivotar directo.
  for (const f of filas) {
    filas2d.push([
      f.linea,
      f.producto,
      f.op,
      f.rqNumero,
      f.sku,
      f.descripcion,
      Math.round(f.cantidad * 1000) / 1000,
      // MEJORA 2026-12-21: quién atendió ESTE código en ESTA RQ (RAL incluido).
      (f.atendidos ?? []).join(', ') || '(sin registro)',
    ])
  }
  return filas2d
}

/** Rangos combinados de la hoja Por Rq: SOLO el título A1:H1 (filas planas). */
export function mergesTableroPorRq(): RangoCombinado[] {
  return [{ s: { r: 0, c: 0 }, e: { r: 0, c: 7 } }]
}

/** Estilos de la hoja Por Rq: mismo patrón que la hoja Tablero (título,
 *  cabecera fila 6, CANTIDAD #,##0) con anchos propios de 7 columnas. */
function aplicarEstilosTableroPorRq(
  ws: Record<string, unknown>,
  XLSX: typeof import('xlsx'),
): void {
  const rango = XLSX.utils.decode_range((ws['!ref'] as string) || 'A1')
  for (let R = rango.s.r; R <= rango.e.r; R++) {
    for (let C = rango.s.c; C <= 7; C++) {
      const addr = XLSX.utils.encode_cell({ r: R, c: C })
      if (!(addr in ws)) continue
      const celda = ws[addr] as Celda
      if (R === 0) celda.s = EST.titulo
      else if (R === 5) celda.s = EST.cabTabla
      else if (C === 6 && R >= 6) {
        celda.s = {
          font: { sz: 10 },
          alignment: { horizontal: 'right', vertical: 'center' },
        }
        celda.z = '#,##0'
      } else if (C === 7 && R >= 6) {
        // MEJORA 2026-12-21: columna ATENDIÓ — texto pequeño legible.
        celda.s = {
          font: { sz: 9 },
          alignment: { horizontal: 'left', vertical: 'center' },
        }
      }
    }
  }
  ws['!cols'] = [
    { wch: 21.71 },
    { wch: 30 },
    { wch: 13.29 },
    { wch: 14.29 },
    { wch: 11.29 },
    { wch: 55 },
    { wch: 16.86 },
    { wch: 24 },
  ]
  ws['!margins'] = { left: 0.3, right: 0.3, top: 0.4, bottom: 0.4, header: 0.2, footer: 0.2 }
}
/** Estilos del dashboard: título + secciones + cabeceras de mini-tablas. */
function aplicarEstilosDashboard(
  ws: Record<string, unknown>,
  XLSX: typeof import('xlsx'),
): void {
  const rango = XLSX.utils.decode_range((ws['!ref'] as string) || 'A1')
  for (let R = rango.s.r; R <= rango.e.r; R++) {
    for (let C = rango.s.c; C <= Math.min(rango.e.c, 4); C++) {
      const addr = XLSX.utils.encode_cell({ r: R, c: C })
      if (!(addr in ws)) continue
      const v = String((ws[addr] as Celda).v ?? '')
      if (R === 0) (ws[addr] as Celda).s = EST.titulo
      else if (['INDICADORES', 'RQs POR DÍA', 'RQs POR LÍNEA', 'TOP ARTÍCULOS ATENDIDOS'].includes(v))
        (ws[addr] as Celda).s = EST.seccion
      else if (v === 'Día' || v === 'Línea' || v === 'Código')
        (ws[addr] as Celda).s = EST.cabTabla
    }
  }
  ws['!cols'] = [{ wch: 28 }, { wch: 40 }, { wch: 14 }, { wch: 14 }, { wch: 8 }]
  ws['!margins'] = { left: 0.3, right: 0.3, top: 0.4, bottom: 0.4, header: 0.2, footer: 0.2 }
}
