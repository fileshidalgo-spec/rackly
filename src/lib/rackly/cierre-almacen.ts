/**
 * RACKLY — 2026-12-16 · CIERRE DE ALMACÉN «BIG MAGIC» — fecha operativa.
 *
 * El almacenero CIERRA el almacén con una fecha operativa; mientras ese
 * cierre esté vigente, TODO movimiento nuevo se registra con esa fecha y
 * el turno en curso del operador (Turno 1 07:45–19:45 · Turno 2 19:45–07:45,
 * que sigue con la fecha del cierre anterior hasta que se cierre la nueva).
 * El reloj cronológico (creado_en/atendido_en) corre en paralelo como
 * «hora real» de auditoría y NUNCA se usa para los reportes de salidas.
 *
 * UNA sola fuente de verdad: la RPC almacen_fecha_vigente() (último cierre
 * de almacen_cierres; bootstrap sin cierres → hoy Lima). La estampación la
 * hace la BD (trigger trg_rq_tomas_datacion + las RPCs de atención) — este
 * módulo solo consulta la vigente, cierra y lista el historial.
 */
import { dataClient } from '@/lib/supabase/client'

export type CierreAlmacen = {
  id: string
  fechaAlmacen: string
  /** Turno de la JORNADA que fijó el almacenero al cerrar (T1/T2). */
  turno: string
  cerradoPor: string
  cerradoAt: string
}

type Fila = Record<string, unknown>

function filaACierre(f: Fila): CierreAlmacen {
  return {
    id: String(f.id ?? ''),
    fechaAlmacen: String(f.fecha_almacen ?? '').slice(0, 10),
    turno: String(f.turno ?? ''),
    cerradoPor: String(f.cerrado_por ?? ''),
    cerradoAt: String(f.cerrado_at ?? ''),
  }
}

/** Fecha operativa VIGENTE (YYYY-MM-DD) — la RPC decide (cierre último o hoy Lima). */
export async function obtenerFechaOperativa(): Promise<string> {
  const { data, error } = await dataClient.rpc('almacen_fecha_vigente')
  if (error) throw error
  return String(data ?? '').slice(0, 10)
}

/** Cierra el almacén con la FECHA y el TURNO de la jornada (solo
 *  almacenero/admin — la BD revalida). Ambos quedan VIGENTES para todo
 *  movimiento nuevo; queda auditado en almacen_cierres. */
export async function cerrarAlmacen(
  fecha: string,
  usuarioNombre: string,
  turno: TurnoCurso
): Promise<string> {
  const { data, error } = await dataClient.rpc('almacen_cerrar', {
    p_fecha: fecha,
    p_por: usuarioNombre.trim(),
    p_turno: turno,
  })
  if (error) throw error
  return String(data ?? fecha).slice(0, 10)
}

/** Turno OPERATIVO vigente — el que fijó el almacenero al CERRAR la jornada
 *  (RPC almacen_turno_vigente; bootstrap sin cierres → regla hora Lima). */
export async function obtenerTurnoOperativa(): Promise<TurnoCurso> {
  const { data, error } = await dataClient.rpc('almacen_turno_vigente')
  if (error) throw error
  const t = String(data ?? '').trim().toUpperCase()
  return t === 'T2' ? 'T2' : 'T1'
}

/** Historial de cierres (auditoría + hoja «Cierres» del Excel del reporte). */
export async function listarCierres(limite = 200): Promise<CierreAlmacen[]> {
  const { data, error } = await dataClient
    .from('almacen_cierres')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(limite)
  if (error) throw error
  return ((data ?? []) as Fila[]).map(filaACierre)
}

/**
 * Turno por HORA Lima con la regla del almacén (pedido 2026-12-16):
 * T1 07:45–19:44 · T2 19:45–07:44. Es el DEFAULT del selector; el turno
 * definitivo lo indica el operador (turnoEnCurso).
 */
export function turnoPorHoraLima(d: Date = new Date()): 'T1' | 'T2' {
  const fmt = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'America/Lima',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })
  const [hh, mm] = fmt.format(d).split(':').map((v) => Number(v))
  const min = (hh || 0) * 60 + (mm || 0)
  return min >= 465 && min <= 1184 ? 'T1' : 'T2'
}

export type TurnoCurso = 'T1' | 'T2'

/** El TURNO ya NO lo escoje cada operador (localStorage eliminado): lo fija
 *  el CIERRE de la jornada (almacen_turno_vigente). turnoPorHoraLima queda
 *  solo como fallback visual/evaluación de la regla del almacén. */
