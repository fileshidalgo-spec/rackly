'use client'

/**
 * RACKLY — Atención · TABLERO de atenciones por línea y materiales
 * auxiliares (pedido 2026-11-12 con imagen de la presentación actual).
 *
 * El usuario presenta HOY una tabla dinámica (Excel) con filtros FECHA +
 * TURNO y columnas: LINEA | PRODUCTO | sku | DESCRIPCION | Suma de
 * CANTIDAD. Este módulo genera ESO desde el app.
 *
 * 2026-12-07: la fila es POR OP (orden de producción) — el reporte del
 * almacén de que el Excel «suma/resta desde otros RQ» venía del agrupado
 * viejo (linea+sku con producto «dominante»), que fusionaba hasta 30 RQs
 * en una fila inservible para cuadrar con el ERP. Ahora cada fila es de
 * UNA OP y trae su OP en el Excel (columna OP).
 *
 * Fuente de verdad: el LEDGER de salidas (rq_atencion_tomas) — cada
 * atención física de la RQ deja una fila con fecha/hora (creado_en) y
 * cantidad con signo (positivo = salida · negativo = reversa). El tablero
 * es el NETO por línea+material (pedido 2026-11-12: el mismo código se
 * suma en una fila por línea): lo que realmente salió del
 * almacén hacia la línea en el rango/turno elegidos.
 *
 *   · FECHA  = FECHA DE ALMACÉN operativa de la salida (fecha_almacen,
 *              estampada por la BD con el CIERRE vigente — flujo Big Magic
 *              2026-12-16); históricos sin dato → día Lima del reloj.
 *              Un RQ de hace 3 días despachado HOY se cuenta HOY.
 *   · TURNO  = turno OPERATIVO de la salida (turno_almacen, elegido por el
 *              operador) y, en históricos sin dato, el turno registrado
 *              (trigger 2026-11-12) o derivado de la hora (Lima
 *              07:20–19:20:59 → T1, resto T2 — regla de Recepción).
 *   · LINEA / PRODUCTO = del encabezado de la RQ; LINEA se NORMALIZA con
 *              el catálogo canónico (lineas.ts) solo para AGRUPAR — los
 *              históricos sin mapeo aparecen tal cual, nunca se inventan.
 *              PRODUCTO vacío en RQ de materiales auxiliares muestra
 *              «MATERIALES AUXILIARES» (como la presentación actual).
 *   · BIG MAGIC (pedido gerencia 2026-12-04): SOLO entran tomas de
 *              artículos CONFIRMADOS en Big Magic — el «check» por artículo
 *              atendido (rq_atencion_items.big_magic_at NOT NULL, que el
 *              almacén marca al registrar el movimiento en el ERP). Una
 *              atención sin check aún no existe para Big Magic y NO se
 *              informa a gerencia; así el tablero siempre cuadra con el
 *              ERP. Una reversa TOTAL limpia el check (v12 de
 *              rq_revertir_item) para que ledger y check no diverjan.
 *   · PARCIALES REVISADOS (pedido del almacén 2026-12-08 — asas RQ
 *              0000200055): los artículos aún SIN Big Magic también
 *              informan sus salidas con el check «Revisado» del supervisor
 *              (tomas revisadas) aunque la atención siga En proceso, más
 *              sus reversas; las salidas sin revisar del mismo ítem siguen
 *              fuera hasta que se revisen o llegue el check de Big Magic.
 *
 * PURO (sin red): testeable con esbuild+node. Solo el Excel toca el
 * navegador (exportarExcelTablero en atencion-excel.ts).
 */

import type { DatosReporte, ReporteItem, ReporteRq, ReporteToma } from '@/lib/rackly/atencion-reporte'
import { calcularTurnoRecepcion } from '@/lib/rackly/turno'
import { claveOrdenLinea, lineaParaAgrupar, LINEA_AUXILIARES, normalizarLinea } from '@/lib/rackly/lineas'

// ═══════════════════════════════════════════════════════════════════
// TIPOS
// ═══════════════════════════════════════════════════════════════════

export type FilaTablero = {
  /** Línea (normalizada para agrupar; históricos sin mapeo quedan tal cual). */
  linea: string
  /** Producto de la OP de la RQ (o MATERIALES AUXILIARES / (sin producto)). */
  producto: string
  /** Nº de la OP (orden de producción) de la fila — trazabilidad vs ERP.
   *  2026-12-07: el almacén reportó «sumando restando desde otros RQ» —
   *  cada fila es AHORA de UNA OP: el mismo código para OPs distintas va
   *  en filas separadas (jamás se suman RQs de OPs distintas). */
  op: string
  /** Código del material (sku). */
  sku: string
  /** Descripción del material (la más reciente entre las tomas). */
  descripcion: string
  /** Suma NETA de cantidades (salidas − reversas) del código EN la línea/OP. */
  cantidad: number
  /** Nº de tomas (salidas + reversas) que forman la fila. */
  numTomas: number
  /** 2026-12-17 (consulta del almacén — RQ 0000008259): Nºs de RQ que
   *  contribuyeron a la fila, ordenados y sin duplicados. Una OP puede
   *  recibir material de varias RQs (la diaria + una extra) y el mismo
   *  código en líneas distintas lleva cantidades distintas: con la columna
   *  RQ cada cifra del Tablero se traza a su RQ sin abrir la hoja 2. */
  rqNumeros: string[]
  /** MEJORA 2026-12-21 (pedido del almacén): QUIÉNES atendieron este
   *  código — nombres únicos de las tomas (RQ) o del ítem culminado (RAL),
   *  ordenados; el Excel imprime la fila «Atendió: …» bajo cada SKU. */
  atendidos: string[]
}

export type FiltroTablero = {
  /** Fecha inicial (YYYY-MM-DD, día de la salida en hora Lima). */
  desde: string
  /** Fecha final (YYYY-MM-DD, inclusive). */
  hasta: string
  /** Turnos incluidos (['T1'], ['T2'] o ambos). */
  turnos: string[]
}

export type TableroAtenciones = {
  filas: FilaTablero[]
  /** Subtotales por línea (mismo orden que filas). El EXCEL ya no los
   *  imprime (pedido 2026-11-12: quitar los totales de cada línea) pero
   *  quedan para pruebas y futuros reportes. */
  subtotales: Map<string, number>
  /** Total general neto. */
  totalGeneral: number
  /** Tomas que pasaron el filtro (para el aviso «sin registros»). */
  tomasEnRango: number
  /** 2026-12-07 (pedido del almacén): mismas tomas filtradas + gate Big
   *  Magic, pero agrupadas POR NÚMERO DE RQ — hoja 2 «Por RQ» del Excel,
   *  para trazar cada suma del Tablero hasta la RQ que la originó. */
  filasPorRq: FilaTableroPorRq[]
}

/** Fila de la hoja 2 «Por RQ» (trazabilidad): UNA RQ × UN código. */
export type FilaTableroPorRq = {
  /** Nº de RQ visible (ej. 0000199885); «(sin RQ)» en huérfanas. */
  rqNumero: string
  linea: string
  producto: string
  op: string
  sku: string
  descripcion: string
  /** Suma NETA (salidas − reversas) del código EN esa RQ. */
  cantidad: number
  numTomas: number
  /** MEJORA 2026-12-21: quiénes atendieron ESTE código en ESTA RQ
   *  (columna ATENDIÓ de la hoja 2). */
  atendidos: string[]
}

/**
 * Salida NETA de UN ítem de RAL para el tablero (la construye
 * cargarSalidasRalTablero en ral.ts — 2026-12-08, pedido del almacén).
 */
export type SalidaRalTablero = {
  codigo: string
  descripcion: string
  /** cantidad_atendida NETA (atenciones − reversas, regla canónica Task 26). */
  cantidad: number
  /** Fecha de CULMINACIÓN del ítem (atendido_en; los parciales sin fecha
   *  aún no se informan — no hay momento fiable que reportar). */
  atendidoEn: string
  /** Turno del RAL (T1/T2 elegido por el registrador; '' → derivado de la
   *  hora Lima con la MISMA regla que las tomas). */
  turno: string
  /** 2026-12-16 (cierre de almacén): datación OPERATIVA del ítem (la que
   *  rige el tablero); el reloj (atendido_en) queda como hora real. */
  fechaAlmacen: string
  turnoAlmacen: string
  linea: string
  /** Nº de DOCUMENTO del RAL = el número del ERP (trazabilidad; el campo
   *  transaccion es texto del OCR y NO es fiable). */
  documento: string
  /** Gate Big Magic: el de la CABECERA del RAL (marcarRalBigMagic marca el
   *  encabezado — incluye todos sus ítems). */
  bigMagicOk: boolean
  /** 2026-12-16 (auditoría): check «Mov. Big Magic» POR ÍTEM (paridad con
   *  la RQ) — la confirmación individual del artículo en el ERP también
   *  abre el gate aunque la cabecera siga sin confirmar. */
  movBigMagicOk: boolean
  /** MEJORA 2026-12-21 (pedido del almacén): QUIÉN atendió el ítem
   *  (ral_items.usuario_atencion) — el Tablero lo muestra bajo cada SKU. */
  atendidoPor: string
}

// ═══════════════════════════════════════════════════════════════════
// HELPERS (puros)
// ═══════════════════════════════════════════════════════════════════

/** ISO timestamp → día en hora Lima (YYYY-MM-DD). Misma TZ que turno.ts. */
export function fechaLimaISO(iso: string): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Lima',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  })
  return fmt.format(d) // en-CA → YYYY-MM-DD
}

/**
 * Turno de UNA toma: la columna del ledger si vino (T1/T2) y, si no,
 * derivada de la HORA de la salida con la regla del almacén (Lima) —
 * igual que el Excel por rango de Recepción.
 */
export function turnoDeToma(
  t: Pick<ReporteToma, 'turno' | 'creadoEn'> & { turnoAlmacen?: string }
): string {
  // 2026-12-16: primero el turno OPERATIVO (elegido por el operador); los
  // históricos sin dato conservan su turno registrado o el derivado por hora.
  const operativo = (t.turnoAlmacen ?? '').trim().toUpperCase()
  if (operativo === 'T1' || operativo === 'T2') return operativo
  const propio = (t.turno ?? '').trim().toUpperCase()
  if (propio === 'T1' || propio === 'T2') return propio
  return calcularTurnoRecepcion(new Date(t.creadoEn))
}

/** PRODUCTO de la fila: descripción de la OP; fallbacks como el pivot actual. */
export function productoDeRq(rq: ReporteRq | undefined, linea: string): string {
  if (!rq) return ''
  const prod = rq.productoDescripcion.trim() || rq.productoCodigo.trim()
  if (prod) return prod
  if (linea === 'Materiales auxiliares') return 'MATERIALES AUXILIARES'
  return '(sin producto)'
}

// ═══════════════════════════════════════════════════════════════════
// AGREGACIÓN (pura)
// ═══════════════════════════════════════════════════════════════════

/**
 * Construye el tablero: filtra tomas por FECHA de salida (Lima) + TURNOS,
 * resuelve línea/producto/OP desde la RQ y agrupa neto por línea+producto
 * +OP+sku. 2026-12-07 (reporte del almacén: «datos errados / sumando
 * restando desde otros RQ»): la fila agrupa SOLO la MISMA OP — el código
 * atendido para OPs distintas ya NO se suma en una fila (el agrupado viejo
 * fusionaba hasta 30 RQs con un producto «dominante», inservible para
 * cuadrar contra el ERP). Orden: Línea 1→20, Materiales auxiliares, Jarabe,
 * luego valores históricos sin mapeo alfabéticos; dentro: producto, sku, op.
 *
 * 2026-12-08 (pedido del almacén): las salidas de los RAL (módulo Atención,
 * tablas rals/ral_items — NO pasan por el ledger rq_atencion_tomas) entran
 * al tablero como la línea «Materiales auxiliares» vía datos.salidasRal.
 */
export function construirTablero(
  datos: Pick<DatosReporte, 'rqs' | 'items' | 'tomas'> & { salidasRal?: SalidaRalTablero[] },
  filtro: FiltroTablero
): TableroAtenciones {
  const rq = new Map<string, ReporteRq>(datos.rqs.map((r) => [r.id, r]))
  const item = new Map<string, ReporteItem>(datos.items.map((i) => [i.id, i]))

  const acc = new Map<
    string,
    { linea: string; producto: string; op: string; sku: string; desc: string; cant: number; n: number; rqs: Set<string>; who: Set<string> }
  >()
  // Hoja 2 «Por RQ»: MISMA pasada, segunda acumulación por RQ×código
  // (una sola iteración de tomas alimenta ambos niveles — sin re-leer).
  const accRq = new Map<
    string,
    { rqNumero: string; linea: string; producto: string; op: string; sku: string; desc: string; cant: number; n: number; who: Set<string> }
  >()

  // 2026-12-08: gate por ÍTEM de los parciales revisados — el ítem entra
  // (en modo revisado) solo si TIENE al menos una salida revisada en el
  // ledger; evita filas de solo-reversas de atenciones nunca revisadas.
  const itemsConRevisada = new Set<string>()
  for (const t of datos.tomas) {
    if (t.cantidad > 0 && t.revisado) itemsConRevisada.add(t.itemId)
  }

  for (const t of datos.tomas) {
    // 2026-12-16 (CIERRE DE ALMACÉN): la fila se cuenta en la FECHA DE
    // ALMACÉN de la toma (la cerrada por el almacenero) — NUNCA en la fecha
    // del RQ ni en el reloj; sin dato (imposible tras el backfill) cae al
    // día Lima del reloj, igual que el histórico.
    const dia = t.fechaAlmacen || fechaLimaISO(t.creadoEn)
    if (!dia || dia < filtro.desde || dia > filtro.hasta) continue
    if (!filtro.turnos.includes(turnoDeToma(t))) continue

    // Gate BIG MAGIC (pedido gerencia 2026-12-04): solo artículos con el
    // check de confirmación (big_magic_at). Una toma huérfana (ítem ya no
    // existe) tampoco se informa: no se puede confirmar.
    // 2026-12-08 (pedido del almacén — asas de la RQ 0000200055): los
    // PARCIALES REVISADOS también entran — si el ítem aún no tiene Big
    // Magic, cuentan sus salidas con el check «Revisado» del supervisor
    // (p. ej. asas: 10,000 atendidos y revisados con 6,000 pendientes) y
    // sus reversas; las salidas SIN revisar del mismo ítem siguen fuera.
    const it = item.get(t.itemId)
    if (!it) continue
    if (!it.bigMagicAt) {
      if (!itemsConRevisada.has(t.itemId)) continue // sin BM y nada revisado
      if (t.cantidad > 0 && !t.revisado) continue // salida aún sin revisar
      // Las reversas del ítem siempre restan (conservador: el material
      // devuelto nunca se informa como atendido, aunque su toma original
      // haya quedado revisada).
    }

    const h = rq.get(t.rqId)
    const linea = h ? lineaParaAgrupar(h.linea) : '(sin RQ)'
    const producto = h ? productoDeRq(h, linea) : '(sin RQ)'
    const op = h ? h.ordenProduccion.trim() : ''
    const sku = t.codigo.trim().toUpperCase()
    const desc = it.descripcion.trim()
    const rqNumero = h ? h.numeroRq.trim() : '(sin RQ)'

    const k = `${linea}\u0001${producto}\u0001${op}\u0001${sku}`
    let a = acc.get(k)
    if (!a) {
      a = { linea, producto, op, sku, desc: '', cant: 0, n: 0, rqs: new Set(), who: new Set() }
      acc.set(k, a)
    }
    a.cant += t.cantidad
    a.n += 1
    if (desc && !a.desc) a.desc = desc
    a.rqs.add(rqNumero)
    const nombreToma = t.usuarioNombre.trim()
    if (nombreToma) a.who.add(nombreToma)

    // «si en otro RQ hay otro 118 se pasa también a la suma»: en la hoja 1
    // se SUMAN; aquí cada RQ deja su propia fila para trazar la suma.
    const kRq = `${rqNumero}\u0001${op}\u0001${sku}`
    let b = accRq.get(kRq)
    if (!b) {
      b = { rqNumero, linea, producto, op, sku, desc: '', cant: 0, n: 0, who: new Set() }
      accRq.set(kRq, b)
    }
    b.cant += t.cantidad
    b.n += 1
    if (desc && !b.desc) b.desc = desc
    if (nombreToma) b.who.add(nombreToma)
  }

  // 2026-12-08 (pedido del almacén): los RAL entran como «Materiales
  // auxiliares». Ítem culminado = una fila con cantidad NETA; gate Big
  // Magic de la CABECERA del RAL; OP = Nº de DOCUMENTO (número del RAL);
  // turno del RAL si vino, si no derivado de la hora (regla de las tomas).
  for (const s of datos.salidasRal ?? []) {
    const dia = s.fechaAlmacen || fechaLimaISO(s.atendidoEn)
    if (!dia || dia < filtro.desde || dia > filtro.hasta) continue
    if (!filtro.turnos.includes(turnoDeToma({ turno: s.turno, creadoEn: s.atendidoEn, turnoAlmacen: s.turnoAlmacen }))) continue
    // Gate Big Magic: cabecera confirmada (marca todo el RAL) o el ÍTEM con
    // su propio «Mov. Big Magic» (2026-12-16, paridad con la RQ).
    if (!s.bigMagicOk && !s.movBigMagicOk) continue

    const linea = normalizarLinea(s.linea) || LINEA_AUXILIARES
    const producto = 'MATERIALES AUXILIARES'
    const op = s.documento.trim() || '(sin documento)'
    const sku = s.codigo.trim().toUpperCase()
    const desc = s.descripcion.trim()

    const k = `${linea}\u0001${producto}\u0001${op}\u0001${sku}`
    let a = acc.get(k)
    if (!a) {
      a = { linea, producto, op, sku, desc: '', cant: 0, n: 0, rqs: new Set(), who: new Set() }
      acc.set(k, a)
    }
    a.cant += s.cantidad
    a.n += 1
    if (desc && !a.desc) a.desc = desc
    const nombreRal = (s.atendidoPor ?? '').trim()
    if (nombreRal) a.who.add(nombreRal)

    // Hoja 2 «Por RQ»: el Nº de documento del RAL hace de número de RQ
    // (misma trazabilidad: la fila del Tablero = la suma de sus RAL).
    const kRq = `${op}\u0001${op}\u0001${sku}`
    let b = accRq.get(kRq)
    if (!b) {
      b = { rqNumero: op, linea, producto, op, sku, desc: '', cant: 0, n: 0, who: new Set() }
      accRq.set(kRq, b)
    }
    b.cant += s.cantidad
    b.n += 1
    if (desc && !b.desc) b.desc = desc
    if (nombreRal) b.who.add(nombreRal)
  }

  const filas = Array.from(acc.values())
    .map<FilaTablero>((a) => ({
      linea: a.linea,
      producto: a.producto,
      op: a.op,
      sku: a.sku,
      descripcion: a.desc,
      cantidad: Math.round(a.cant * 1000) / 1000,
      numTomas: a.n,
      rqNumeros: Array.from(a.rqs).sort(),
      atendidos: Array.from(a.who).sort((x, y) => x.localeCompare(y, 'es')),
    }))
    .sort(
      (x, y) =>
        claveOrdenLinea(x.linea)[0] - claveOrdenLinea(y.linea)[0] ||
        claveOrdenLinea(x.linea)[1].localeCompare(claveOrdenLinea(y.linea)[1]) ||
        x.producto.localeCompare(y.producto) ||
        x.sku.localeCompare(y.sku, undefined, { numeric: true }) ||
        x.op.localeCompare(y.op, undefined, { numeric: true })
    )

  // Hoja 2 «Por RQ»: ordenada POR CÓDIGO primero — cada código del Tablero
  // tiene sus filas de RQ juntas, y su CANTIDAD del Tablero = la suma de
  // esas filas (trazabilidad línea por línea).
  const filasPorRq = Array.from(accRq.values())
    .map<FilaTableroPorRq>((b) => ({
      rqNumero: b.rqNumero,
      linea: b.linea,
      producto: b.producto,
      op: b.op,
      sku: b.sku,
      descripcion: b.desc,
      cantidad: Math.round(b.cant * 1000) / 1000,
      numTomas: b.n,
      atendidos: Array.from(b.who).sort((x, y) => x.localeCompare(y, 'es')),
    }))
    .sort(
      (x, y) =>
        x.sku.localeCompare(y.sku, undefined, { numeric: true }) ||
        x.rqNumero.localeCompare(y.rqNumero, undefined, { numeric: true }) ||
        x.op.localeCompare(y.op, undefined, { numeric: true }),
    )

  const subtotales = new Map<string, number>()
  let total = 0
  let enRango = 0
  for (const f of filas) {
    subtotales.set(f.linea, Math.round(((subtotales.get(f.linea) ?? 0) + f.cantidad) * 1000) / 1000)
    total += f.cantidad
    enRango += f.numTomas
  }
  total = Math.round(total * 1000) / 1000

  return { filas, filasPorRq, subtotales, totalGeneral: total, tomasEnRango: enRango }
}
