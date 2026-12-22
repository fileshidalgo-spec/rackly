/**
 * RACKLY — Escaneo de rótulo QR para INGRESOS desde Racks > Ocupaciones.
 *
 * NUEVA FUNCIÓN 2026-10-30 (pedido del usuario): «desde el módulo racks en
 * ocupaciones al querer realizar un ingreso en una posición se pueda hacer
 * mediante QR». El operario escanea el QR del rótulo impreso en Recepción y
 * el formulario de ingreso se llena solo (código, descripción, UN, cantidad
 * pendiente, lote, vencimiento).
 *
 * DISEÑO ANTÍGENO-DUPLICADO (lección del incidente 2026-10-29: un ingreso
 * manual en Racks dejó la fila de Tránsito sin marcar y el palet quedó
 * «pendiente» fantasma): si la fila escaneada tiene pendiente, el registro se
 * hace por la RPC atómica transito_registrar_envio — que en UNA transacción
 * crea el ingreso nativo en Racks Y marca el envío en recepcion_registros.
 * El semáforo de Tránsito queda coherente sin pasos extra.
 *
 * Este módulo es PURA (sin UI ni BD): transforma la fila de recepción
 * (ArticuloTransito) en el rotulo + prefill del formulario. El fetch y las
 * llamadas RPC viven en transito.ts / OcupacionTab.tsx. Testeable sin red.
 */

import type { ArticuloTransito, EnvioTransito } from './transito-core'

/** Datos del rótulo escaneado que la UI muestra y usa para registrar. */
export type RotuloIngreso = {
  /** uuid de la FILA en recepcion_registros (identidad 1:1 del QR nuevo). */
  recepcionId: string
  guiaId: string
  /** Nº de guía legible ('' si la guía no tiene número). */
  numeroDocumento: string
  codigo: string
  descripcion: string
  unidadMedida: string
  /** Cantidad registrada en la guía (total de la fila). */
  cantidadTotal: number
  /** Pendiente de transferir (cantidad - envíos de tránsito). */
  pendiente: number
  lote: string
  fechaVencimiento: string | null
  fechaProduccion: string
  proveedor: string
  nPaleta: number | null
  /** true = la fila ya está 100 % transferida (pendiente ≈ 0). El ingreso en
   *  Racks pasa entonces por la vía genérica (addMovimiento) con aviso. */
  yaTransferido: boolean
}

/** Prefill que recibe el formulario de ingreso de Ocupación. */
export type DatosPrefillIngreso = {
  codigo: string
  descripcion: string
  un: string
  /** Cantidad sugerida: el pendiente del rótulo ('0' si ya transferido). */
  cantidad: string
  lote: string
  fVenc: string
  sinFecha: boolean
  sinLote: boolean
}

const EPS = 0.0005

/** Convierte una fila de recepción en el rotulo del formulario. Nunca lanza. */
export function rotuloDesdeFila(fila: ArticuloTransito): RotuloIngreso {
  return {
    recepcionId: fila.id,
    guiaId: fila.guiaId,
    numeroDocumento: fila.numeroDocumento,
    codigo: fila.codigo,
    descripcion: fila.descripcion,
    unidadMedida: fila.unidadMedida,
    cantidadTotal: fila.cantidad,
    pendiente: fila.pendiente,
    lote: fila.lote,
    fechaVencimiento: fila.fechaVencimiento,
    fechaProduccion: fila.fechaProduccion,
    proveedor: fila.proveedor,
    nPaleta: fila.nPaleta,
    yaTransferido: fila.pendiente <= EPS,
  }
}

/** Prefill del formulario desde el rotulo. Nunca lanza. */
export function prefillDesdeRotulo(r: RotuloIngreso): DatosPrefillIngreso {
  // Redondeo a 3 decimales (precisión BD) para no pintar 80999.999999.
  const pend = Math.round(r.pendiente * 1000) / 1000
  return {
    codigo: r.codigo,
    descripcion: r.descripcion,
    un: r.unidadMedida,
    cantidad: String(pend > 0 ? pend : 0),
    lote: r.lote,
    fVenc: r.fechaVencimiento ?? '',
    // Los toggles del formulario siguen el dato del rótulo: si trae fecha no
    // se marca "Sin fecha"; si no trae lote se marca "Sin lote".
    sinFecha: !r.fechaVencimiento,
    sinLote: !r.lote,
  }
}

/**
 * Validación PREVIA en cliente del ingreso por rótulo (la RPC revalida todo):
 * la cantidad no puede exceder el pendiente del rótulo. Devuelve el mensaje
 * de error o null. El excedente casi siempre significa mercadería SIN guía —
 * el mensaje dirige a quitar el rótulo y usar el ingreso genérico.
 */
export function validarCantidadRotulo(cantidad: number, rotulo: RotuloIngreso): string | null {
  if (!(cantidad > 0)) return 'La cantidad debe ser mayor que cero'
  if (rotulo.yaTransferido) return null // la vía genérica lo decide (aviso ya mostrado)
  if (cantidad - rotulo.pendiente > EPS)
    return (
      `La cantidad excede el pendiente del rótulo (${rotulo.pendiente} ${rotulo.unidadMedida}). ` +
      'Si es mercadería nueva sin guía, quita el rótulo escaneado y registra un ingreso normal.'
    )
  return null
}

/** Etiqueta de ubicación legible para el historial de Tránsito. */
export function etiquetaPosicionRack(p: {
  bloque: string
  torre: string
  piso: string
  posicion: string
}): string {
  return `B${p.bloque}·T${p.torre}·P${p.piso}·Pos${p.posicion}`
}

// ═══════════════════════════════════════════════════════════════════
// ALERTA «YA POSICIONADO» (2026-12-22, pedido del usuario aprobado con
// bosquejo): al escanear un rótulo para INGRESO, si ESE QR ya fue usado
// para ingresar la palet en OTRA ubicación y el saldo sigue activo (no
// se registró salida), la UI pregunta si se TRANSFIERE. Pura — testeable
// sin red; el fetch vive en kardex.ts (fetchSaldosLote) y la orquestación
// en OcupacionTab.tsx.

export type CoordsRack = { bloque: string; torre: string; piso: string; posicion: string }

/** Campos de un movimiento que el cálculo de saldos necesita (estructura
 *  mínima compatible con Movimiento de kardex.ts — mantiene este módulo
 *  sin dependencias de runtime). */
export type MovimientoSaldo = {
  tipo: string
  bloque: string
  torre: string
  piso: string
  posicion: string
  cantidad: number
  fModificacion: string
  usuarioNombre?: string
  lote?: string
}

/** ── Saldos ACTIVOS (>0) de un código+lote agrupados por ubicación ──
 *  Alimenta la detección de ingreso duplicado por QR (el mismo palet
 *  contado en dos posiciones porque nadie registró la salida).
 *  PURA. El lote identifica al palet físicamente: se compara normalizado
 *  (sin espacios, mayúsculas) para que una digitação distinta no silencie
 *  la alerta. `lote` vacío devuelve [] — sin lote no hay identidad de
 *  palet que rastrear. f_modificacion es string ISO: el orden lexicográfico
 *  equivale al cronológico. */
export type SaldoLoteUbicacion = {
  bloque: string
  torre: string
  piso: string
  posicion: string
  /** Etiqueta legible del formato de la app: B4·T1·P3·Pos1. */
  etiqueta: string
  saldo: number
  /** Último movimiento con signo positivo (ingreso/devolución/traslado)
   *  que sostiene el saldo — para mostrar «desde cuándo está ahí». */
  ultimoIngreso: string
  usuarioIngreso: string
}

const EPS_SALDO = 0.0005

/** Normaliza una coordenada igual que `norm` en kardex.ts ('01' ≡ '1').
 *  Copia local para mantener este módulo sin dependencias de runtime. */
function normCoord(s: string): string {
  const n = parseInt(String(s).trim(), 10)
  return isNaN(n) ? String(s).trim() : String(n)
}

function mismasCoords(a: CoordsRack, b: CoordsRack): boolean {
  return (
    normCoord(a.bloque) === normCoord(b.bloque) &&
    normCoord(a.torre) === normCoord(b.torre) &&
    normCoord(a.piso) === normCoord(b.piso) &&
    normCoord(a.posicion) === normCoord(b.posicion)
  )
}

function claveDe(c: CoordsRack): string {
  return `${normCoord(c.bloque)}|${normCoord(c.torre)}|${normCoord(c.piso)}|${normCoord(c.posicion)}`
}

export function saldosLotePorUbicacion(movs: MovimientoSaldo[], lote: string): SaldoLoteUbicacion[] {
  const objetivo = (lote || '').trim().toUpperCase()
  if (!objetivo) return []
  type Acc = {
    coords: CoordsRack
    saldo: number
    ultimoIngreso: string
    usuarioIngreso: string
  }
  const acc = new Map<string, Acc>()
  for (const m of movs) {
    if ((m.lote || '').trim().toUpperCase() !== objetivo) continue
    const key = `${normCoord(m.bloque)}|${normCoord(m.torre)}|${normCoord(m.piso)}|${normCoord(m.posicion)}`
    const e = acc.get(key) ?? {
      // Coordenadas NORMALIZADAS: la etiqueta y las salidas usan el formato
      // de la app (B4·T2·P1·Pos16), jamás los ceros a la izquierda de la BD.
      coords: {
        bloque: normCoord(m.bloque),
        torre: normCoord(m.torre),
        piso: normCoord(m.piso),
        posicion: normCoord(m.posicion),
      },
      saldo: 0,
      ultimoIngreso: '',
      usuarioIngreso: '',
    }
    // Todos los tipos suman excepto 'salida' (ingreso/devolucion/traslado/
    // stock_inicial positivos · salida negativa).
    const positivo = m.tipo !== 'salida'
    e.saldo += positivo ? m.cantidad : -m.cantidad
    if (positivo && m.fModificacion > e.ultimoIngreso) {
      e.ultimoIngreso = m.fModificacion
      e.usuarioIngreso = m.usuarioNombre || ''
    }
    acc.set(key, e)
  }
  return [...acc.values()]
    .filter(e => e.saldo > EPS_SALDO)
    .map(e => ({
      bloque: e.coords.bloque,
      torre: e.coords.torre,
      piso: e.coords.piso,
      posicion: e.coords.posicion,
      etiqueta: `B${e.coords.bloque}·T${e.coords.torre}·P${e.coords.piso}·Pos${e.coords.posicion}`,
      saldo: Math.round(e.saldo * 1000) / 1000,
      ultimoIngreso: e.ultimoIngreso,
      usuarioIngreso: e.usuarioIngreso,
    }))
    .sort((a, b) => b.ultimoIngreso.localeCompare(a.ultimoIngreso))
}

/** Una ubicación donde el PROPIO rótulo escaneado sigue vivo (ingreso por
 *  este QR + saldo del lote aún >0 — nadie registró la salida). */
export type OrigenDuplicadoQR = {
  coords: CoordsRack
  /** Etiqueta legible: B4·T1·P3·Pos1 (formato de la app). */
  etiqueta: string
  /** Saldo ACTIVO del lote hoy en esa ubicación (libro de movimientos). */
  saldoActual: number
  /** Fecha/usuario/cantidad del ENVÍO de este QR que sigue vivo ahí. */
  fechaEnvio: string
  usuarioEnvio: string
  cantidadEnvio: number
  /** Fecha/usuario del último ingreso positivo en la ubicación (movimientos). */
  ultimoIngreso: string
  usuarioIngreso: string
  /** Lo que se trasladaría si el operario acepta: min(envío, saldo actual).
   *  Capado por el saldo REAL para nunca restar stock de otros palets. */
  cantidadTransferir: number
}

export type AlertaDuplicadoQR = {
  /** Ubicaciones con saldo vivo del propio rótulo, la más reciente primero. */
  origenes: OrigenDuplicadoQR[]
  /** Otras ubicaciones con el MISMO lote activo (otros palets) — SOLO
   *  contexto informativo para el operario; no se tocan. */
  contexto: SaldoLoteUbicacion[]
}

/**
 * REGLA DE DETECCIÓN (tabla del bosquejo aprobado por el usuario):
 *   · envío del QR a ubicación X ≠ la actual  Y  saldo del lote en X > 0
 *     hoy → ALERTA con X como origen (se puede transferir).
 *   · envío a la MISMA ubicación → sin alerta (es el mismo lugar).
 *   · saldo 0 en todos lados (ya salió correctamente) → sin alerta.
 *   · otros palets del mismo lote en otras posiciones → solo contexto.
 * Los envíos a Piso/Atención no participan (módulos con modelo propio).
 * Nunca lanza. Devuelve null si no hay nada que avisar.
 */
export function evaluarDuplicadoQR(
  envios: EnvioTransito[],
  saldos: SaldoLoteUbicacion[],
  actual: CoordsRack
): AlertaDuplicadoQR | null {
  const activas = saldos.filter(s => s.saldo > 0)
  const origenes: OrigenDuplicadoQR[] = []
  const usadas = new Set<string>()
  // Cronológico invertido: por ubicación repetida gana el ENVÍO más reciente.
  for (const e of [...envios].reverse()) {
    if (e.destino !== 'rack' || !e.rack) continue
    if (mismasCoords(e.rack, actual)) continue
    const clave = claveDe(e.rack)
    if (usadas.has(clave)) continue
    const saldo = activas.find(s => mismasCoords(s, e.rack as CoordsRack))
    if (!saldo) continue // ese ingreso ya salió — sin alerta
    usadas.add(clave)
    origenes.push({
      coords: { bloque: saldo.bloque, torre: saldo.torre, piso: saldo.piso, posicion: saldo.posicion },
      etiqueta: saldo.etiqueta,
      saldoActual: saldo.saldo,
      fechaEnvio: e.fecha,
      usuarioEnvio: e.usuario_nombre || '',
      cantidadEnvio: e.cantidad,
      ultimoIngreso: saldo.ultimoIngreso,
      usuarioIngreso: saldo.usuarioIngreso,
      cantidadTransferir: Math.round(Math.min(e.cantidad, saldo.saldo) * 1000) / 1000,
    })
  }
  if (origenes.length === 0) return null
  const contexto = activas.filter(s => !usadas.has(claveDe(s))).slice(0, 6)
  return { origenes, contexto }
}

/**
 * NONCE de sesión de alerta (auditoría 2026-12-22): cada detección «YA
 * POSICIONADO» genera un nonce propio que entra en el uuid_sync de la salida
 * del traslado. Los reintentos del MISMO modal reusan el nonce (siguen siendo
 * idempotentes vía checkExistingByUuidSync) y cada NUEVA detección produce un
 * uuid distinto: un segundo traslado legítimo desde el mismo origen ya no
 * colisiona con el uuid consumido por el primero (antes la salida se saltaba
 * en silencio y el stock quedaba contado en dos lados).
 */
export function nuevoNonceSesion(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`
}
