#!/usr/bin/env node
/* DEMO: genera el Excel del TABLERO con el NUEVO formato y la data REAL de
   la BD — pasando por construirTablero (el MISMO código que corre en la
   app: filtro fecha Lima + turno, neto, orden de líneas canónico). */
const { execFileSync } = require('child_process')

function sql(q) {
  return JSON.parse(execFileSync('python3', ['-I', '/home/z/my-project/scripts/sb_sql.py', q],
    { encoding: 'utf8', maxBuffer: 50 * 1024 * 1024 }))
}

const FECHA = '2026-12-02'
const rqs = sql(`SELECT id, linea, COALESCE(producto_descripcion,'') AS producto_descripcion, COALESCE(producto_codigo,'') AS producto_codigo FROM rq_atenciones`).map((r) => ({
  id: r.id, linea: r.linea, productoDescripcion: r.producto_descripcion, productoCodigo: r.producto_codigo,
}))
const items = sql(`SELECT id, COALESCE(descripcion,'') AS descripcion FROM rq_atencion_items`).map((r) => ({
  id: r.id, descripcion: r.descripcion,
}))
const tomas = sql(`SELECT rq_id, item_id, codigo, cantidad, turno, creado_en, origen FROM rq_atencion_tomas WHERE (creado_en AT TIME ZONE 'America/Lima')::date = '${FECHA}'`).map((t) => ({
  rqId: t.rq_id, itemId: t.item_id, codigo: t.codigo, cantidad: Number(t.cantidad),
  turno: t.turno ?? '', creadoEn: t.creado_en, origen: t.origen,
}))
console.log(`BD: ${rqs.length} RQs · ${items.length} ítems · ${tomas.length} tomas del día`)

// el módulo de la app se resuelve por esbuild (alias @):
const { construirTablero } = require('@/lib/rackly/atencion-tablero')
const { tablaTablero, mergesDeTablero } = require('@/lib/rackly/atencion-excel')

const datos = { rqs, items, tomas, vencimientos: new Map() }
const tablero = construirTablero(datos, { desde: FECHA, hasta: FECHA, turnos: ['T1'] })
console.log(`Tablero: ${tablero.filas.length} filas · ${tablero.tomasEnRango} tomas · neto ${tablero.totalGeneral}`)
if (tablero.filas.some((f) => f.linea === '(sin RQ)')) throw new Error('¡Aún hay tomas sin RQ!')

const aoa = tablaTablero(FECHA, ['T1'], tablero.filas)
const merges = mergesDeTablero(tablero.filas)

;(async () => {
  const XLSX = require('/home/z/my-project/rackly/node_modules/xlsx-js-style')
  const wb = XLSX.utils.book_new()
  const ws = XLSX.utils.aoa_to_sheet(aoa)
  ws['!merges'] = merges
  const rango = XLSX.utils.decode_range(ws['!ref'] || 'A1')
  for (let R = rango.s.r; R <= rango.e.r; R++) {
    for (let C = 0; C <= 4; C++) {
      const addr = XLSX.utils.encode_cell({ r: R, c: C })
      if (!(addr in ws)) continue
      const celda = ws[addr]
      if (R === 0) celda.s = { font: { bold: true, sz: 14, color: { rgb: 'FFFFFF' } }, fill: { fgColor: { rgb: '1E3A5F' } }, alignment: { horizontal: 'center', vertical: 'center' } }
      else if (R === 5) celda.s = { font: { bold: true, sz: 10, color: { rgb: 'FFFFFF' } }, fill: { fgColor: { rgb: '2E5A88' } }, alignment: { horizontal: 'center', vertical: 'center', wrapText: true } }
      else if (C === 4 && R >= 6) {
        celda.s = { font: { sz: 10 }, alignment: { horizontal: 'right', vertical: 'center' } }
        celda.z = '#,##0'
      }
    }
  }
  ws['!cols'] = [{ wch: 21.71 }, { wch: 78.57 }, { wch: 11.29 }, { wch: 62.57 }, { wch: 16.86 }]
  XLSX.utils.book_append_sheet(wb, ws, 'Tablero')
  const nombre = `Tablero_Atenciones_Linea_${FECHA}_${FECHA}_${FECHA.replace(/-/g, '')}.xlsx`
  XLSX.writeFile(wb, `/home/z/my-project/download/${nombre}`)
  console.log(`✓ demo generado: download/${nombre} · ${merges.length} merges`)
})().catch((e) => { console.error(e); process.exit(1) })
