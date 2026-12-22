/**
 * QA de la ALERTA «YA POSICIONADO» (Racks, 2026-12-22) — reglas PURAS de
 * ingreso-qr.ts contra el caso REAL de producción (código 118 · lote
 * 2AX2610040 con 1,000 UN activas en varias ubicaciones). Sin red.
 * Correr: npx tsx scripts/verif_alerta_duplicado.ts
 */
import {
  evaluarDuplicadoQR,
  saldosLotePorUbicacion,
  type MovimientoSaldo,
  type CoordsRack,
} from '../src/lib/rackly/ingreso-qr'

let fallas = 0
function ok(cond: boolean, etiqueta: string): void {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${etiqueta}`)
  if (!cond) fallas++
}

/** Movimiento mínimo de prueba */
const mv = (
  tipo: string,
  ub: [string, string, string, string],
  cantidad: number,
  fModificacion: string,
  lote = '2AX2610040',
  usuarioNombre?: string
): MovimientoSaldo => ({
  tipo, bloque: ub[0], torre: ub[1], piso: ub[2], posicion: ub[3],
  cantidad, fModificacion, lote, usuarioNombre,
})

const envio = (
  fecha: string,
  rack: [string, string, string, string],
  cantidad = 1000,
  destino = 'rack'
) => ({
  uuid: `u-${fecha}-${rack.join('-')}`,
  fecha, destino, ubicacion: `B${rack[0]}·T${rack[1]}·P${rack[2]}·Pos${rack[3]}`,
  cantidad, usuario_nombre: 'Julio Cesar Pilco Verde', turno: 'dia',
  rack: { bloque: rack[0], torre: rack[1], piso: rack[2], posicion: rack[3] },
})

// ── Caso real: el lote vive activo en 4 ubicaciones (salidas en otras 2) ──
const movs: MovimientoSaldo[] = [
  mv('ingreso', ['4', '1', '3', '2'], 1000, '2026-12-19 15:19', '2AX2610040', 'Julio Cesar Pilco Verde'),
  mv('ingreso', ['4', '1', '2', '9'], 1000, '2026-12-19 16:10', '2AX2610040', 'Julio Cesar Pilco Verde'),
  // Ceros a la izquierda: la BD guardó '04' — debe fusionar con '4'
  mv('ingreso', ['04', '02', '01', '16'], 1000, '2026-12-21 02:03', '2AX2610040', 'Julio Cesar Pilco Verde'),
  mv('ingreso', ['4', '1', '4', '8'], 1000, '2026-12-21 22:09', '2AX2610040', 'Julio Cesar Pilco Verde'),
  // Ingreso + salida completa en otra ubicación → saldo 0 (ya salió)
  mv('ingreso', ['4', '2', '1', '4'], 1000, '2026-12-22 09:59', '2AX2610040', 'Elmer Franco Torres'),
  mv('salida', ['4', '2', '1', '4'], 1000, '2026-12-22 10:30', '2AX2610040', 'Elmer Franco Torres'),
  // Otro lote en la misma ubicación origen → NO cuenta para este lote
  mv('ingreso', ['4', '1', '3', '2'], 500, '2026-12-20 08:00', 'OTRO-LOTE', 'Ana'),
]

// ── saldosLotePorUbicacion ──
const saldos = saldosLotePorUbicacion(movs, '2AX2610040')
ok(saldos.length === 4, `4 ubicaciones activas (fusion de ceros '04'≡'4') → ${saldos.length}`)
ok(saldos[0].ultimoIngreso === '2026-12-21 22:09', 'orden descendente por último ingreso')
ok(saldos.find(s => s.etiqueta === 'B4·T2·P1·Pos4') === undefined, 'ubicación con saldo 0 (ya salió) → excluida')
ok(saldos.find(s => s.etiqueta === 'B4·T2·P1·Pos16')?.etiqueta === 'B4·T2·P1·Pos16', 'etiqueta limpia sin ceros (BD traía 04·02·01·16)')
ok(saldos.find(s => s.etiqueta === 'B4·T1·P3·Pos2')?.usuarioIngreso === 'Julio Cesar Pilco Verde', 'usuario del último ingreso')
ok(saldosLotePorUbicacion(movs, '2ax2610040').length === 4, 'lote case-insensitive')
ok(saldosLotePorUbicacion(movs, '').length === 0, 'lote vacío → sin identidad → []')
ok(saldosLotePorUbicacion(movs, 'NUNCA-EXISTE').length === 0, 'lote inexistente → []')
ok(saldosLotePorUbicacion([mv('ingreso', ['4','1','1','1'], 0.0004, '2026-12-01 00:00')], '2AX2610040').length === 0, 'saldo residual bajo EPS → fuera')

const UB_ACTUAL: CoordsRack = { bloque: '1', torre: '1', piso: '1', posicion: '10' }

// ── Regla 1: envío a otra ubicación con saldo activo → ALERTA ──
const a1 = evaluarDuplicadoQR([envio('2026-12-19 15:19', ['4', '1', '3', '2'])], saldos, UB_ACTUAL)
ok(a1 !== null, 'R1: envío activo en otra ubicación → alerta')
ok(a1?.origenes[0]?.etiqueta === 'B4·T1·P3·Pos2', 'R1: origen correcto')
ok(a1?.origenes[0]?.cantidadTransferir === 1000, 'R1: transferir = min(envío, saldo) = 1000')
ok(a1?.origenes[0]?.fechaEnvio === '2026-12-19 15:19' && a1?.origenes[0]?.usuarioEnvio === 'Julio Cesar Pilco Verde', 'R1: fecha+usuario del envío')

// ── Regla 2: envío a LA MISMA ubicación actual → sin alerta ──
ok(evaluarDuplicadoQR([envio('2026-12-19 15:19', ['1', '1', '1', '10'])], saldos, UB_ACTUAL) === null, 'R2: misma ubicación → sin alerta')

// ── Regla 3: el ingreso ya salió (saldo 0) → sin alerta ──
ok(evaluarDuplicadoQR([envio('2026-12-22 09:59', ['4', '2', '1', '4'])], saldos, UB_ACTUAL) === null, 'R3: saldo 0 → sin alerta')

// ── Regla 4: QR nunca usado (sin envíos) → sin alerta ──
ok(evaluarDuplicadoQR([], saldos, UB_ACTUAL) === null, 'R4: sin envíos → sin alerta')

// ── Regla 5: otros palets del mismo lote NO disparan alerta, solo contexto ──
const a5 = evaluarDuplicadoQR([envio('2026-12-19 15:19', ['4', '1', '3', '2'])], saldos, UB_ACTUAL)
ok(a5?.contexto.map(c => c.etiqueta).join(',') === 'B4·T1·P4·Pos8,B4·T2·P1·Pos16,B4·T1·P2·Pos9', 'R5: contexto = otras activas (orden fecha desc), sin tocar')
ok(a5?.contexto.every(c => c.etiqueta !== 'B4·T1·P3·Pos2') === true, 'R5: origen no se repite en contexto')

// ── Regla 6: transferencia capada por el saldo REAL ──
const saldosParc = saldosLotePorUbicacion([
  mv('ingreso', ['4', '1', '3', '2'], 400, '2026-12-19 15:19', '2AX2610040', 'Julio Cesar Pilco Verde'),
], '2AX2610040')
const a6 = evaluarDuplicadoQR([envio('2026-12-19 15:19', ['4', '1', '3', '2'], 1000)], saldosParc, UB_ACTUAL)
ok(a6?.origenes[0]?.cantidadTransferir === 400, 'R6: saldo menor al envío → se transfiere lo que hay (400)')
ok(a6?.origenes[0]?.saldoActual === 400, 'R6: saldoActual expuesto para el modal')

// ── Extra: múltiples origenes activos, más reciente primero ──
const a8 = evaluarDuplicadoQR(
  [envio('2026-12-19 15:19', ['4', '1', '3', '2']), envio('2026-12-21 02:03', ['4', '2', '1', '16'])],
  saldos,
  UB_ACTUAL
)
ok(a8?.origenes.length === 2, 'dos origenes activos del propio QR')
ok(a8?.origenes[0]?.etiqueta === 'B4·T2·P1·Pos16', 'más reciente primero')

// ── Extra: envíos a Piso/Atención no participan ──
ok(evaluarDuplicadoQR([envio('2026-12-19 15:19', ['SA', 'A', '2', '1'], 100, 'piso')], saldos, UB_ACTUAL) === null, 'envío a piso → ignorado')

// ── Extra: lote vacío en el rótulo → sin alerta (sin identidad de palet) ──
ok(evaluarDuplicadoQR([envio('2026-12-19 15:19', ['4', '1', '3', '2'])], [], UB_ACTUAL) === null, 'sin saldos → sin alerta')

console.log(`\n${fallas === 0 ? 'TODO PASS' : `${fallas} FALLAS`}`)
process.exit(fallas === 0 ? 0 : 1)
