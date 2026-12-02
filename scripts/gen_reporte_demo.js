#!/usr/bin/env node
/* DEMO del «Exportar Excel» con filtro rango+turno y vencimientos — data
   REAL de la BD vía filtrarDatosReporte + exportarExcelAtencion (el MISMO
   código que corre en la app). Corre bundleado dentro de rackly para que
   xlsx-js-style resuelva. */
const { execFileSync } = require('child_process')

function sql(q) {
  return JSON.parse(execFileSync('python3', ['-I', '/home/z/my-project/scripts/sb_sql.py', q],
    { encoding: 'utf8', maxBuffer: 50 * 1024 * 1024 }))
}

const DESDE = '2026-12-01'
const HASTA = '2026-12-02'
const rqs = sql(`SELECT id, fecha, numero_rq, orden_produccion, producto_codigo, producto_descripcion, turno, turno_rq, linea, solicitante, estado, notas, usuario_nombre, created_at FROM rq_atenciones`).map((r) => ({
  id: r.id, fecha: r.fecha, numeroRq: r.numero_rq, ordenProduccion: r.orden_produccion,
  productoCodigo: r.producto_codigo, productoDescripcion: r.producto_descripcion,
  turno: r.turno, turnoRq: r.turno_rq, linea: r.linea, solicitante: r.solicitante,
  estado: r.estado, notas: r.notas, usuarioNombre: r.usuario_nombre, createdAt: r.created_at,
}))
const items = sql(`SELECT id, rq_id, orden, codigo, descripcion, unidad, cantidad, cantidad_atendida, usuario_atencion, atendido_en, fecha_vencimiento, sin_vencimiento FROM rq_atencion_items`).map((r) => ({
  id: r.id, rqId: r.rq_id, orden: Number(r.orden), codigo: r.codigo, descripcion: r.descripcion,
  unidad: r.unidad, cantidad: Number(r.cantidad), cantidadAtendida: Number(r.cantidad_atendida),
  usuarioAtencion: r.usuario_atencion, atendidoEn: r.atendido_en,
  fechaVencimiento: r.fecha_vencimiento ?? '', sinVencimiento: r.sin_vencimiento === true,
}))
const tomas = sql(`SELECT rq_id, item_id, codigo, origen, cantidad, ubicacion, saldo_resultante, lote, usuario_nombre, turno, creado_en FROM rq_atencion_tomas`).map((t) => ({
  rqId: t.rq_id, itemId: t.item_id, codigo: t.codigo, origen: t.origen, cantidad: Number(t.cantidad),
  ubicacion: t.ubicacion, saldoResultante: t.saldo_resultante === null ? null : Number(t.saldo_resultante),
  lote: t.lote, usuarioNombre: t.usuario_nombre, turno: t.turno, creadoEn: t.creado_en,
}))
console.log(`BD: ${rqs.length} RQs · ${items.length} ítems · ${tomas.length} tomas`)

const { filtrarDatosReporte } = require('@/lib/rackly/atencion-reporte')
const rec = filtrarDatosReporte({ rqs, items, tomas, vencimientos: new Map() }, { desde: DESDE, hasta: HASTA, turnos: ['T1', 'T2'] })
console.log(`Recorte ${DESDE}→${HASTA} T1+T2: ${rec.rqs.length} RQs · ${rec.items.length} ítems · ${rec.tomas.length} tomas`)
const conVenc = rec.items.filter((i) => i.fechaVencimiento).length
const sinVenc = rec.items.filter((i) => i.sinVencimiento).length
console.log(`Vencimientos por producto: ${conVenc} con fecha · ${sinVenc} sin vencimiento`)
if (conVenc + sinVenc === 0) throw new Error('el recorte no trae vencimientos — revisar')

;(async () => {
  // El bundle CJS no hace interop del import dinámico del navegador — el
  // demo ensambla el libro con las MISMAS funciones exportadas de la app.
  const XLSX = require('/home/z/my-project/rackly/node_modules/xlsx-js-style')
  const {
    nombreArchivoReporte, filasHojaRqs, filasHojaMateriales,
    filasHojaSalidas, filasHojaResumen, tablaDashboard,
  } = require('@/lib/rackly/atencion-excel')
  const {
    kpisAtencion, resumenPorArticulo, serieRqsPorDia, serieRqsPorLinea, topArticulosAtendidos,
  } = require('@/lib/rackly/atencion-reporte')

  const BORDE = { top: { style: 'thin', color: { rgb: 'B9C4D0' } }, bottom: { style: 'thin', color: { rgb: 'B9C4D0' } }, left: { style: 'thin', color: { rgb: 'B9C4D0' } }, right: { style: 'thin', color: { rgb: 'B9C4D0' } } }
  const cabTabla = { font: { bold: true, sz: 10, color: { rgb: 'FFFFFF' } }, fill: { fgColor: { rgb: '2E5A88' } }, alignment: { horizontal: 'center', vertical: 'center', wrapText: true }, border: BORDE }
  const seccion = { font: { bold: true, sz: 11, color: { rgb: '1E3A5F' } }, fill: { fgColor: { rgb: 'EEF2F7' } }, alignment: { horizontal: 'left', vertical: 'center' } }
  const titulo = { font: { bold: true, sz: 14, color: { rgb: 'FFFFFF' } }, fill: { fgColor: { rgb: '1E3A5F' } }, alignment: { horizontal: 'center', vertical: 'center' } }

  const estilizarTabla = (ws, anchos) => {
    const rango = XLSX.utils.decode_range(ws['!ref'] || 'A1')
    for (let C = rango.s.c; C <= rango.e.c; C++) {
      const addr = XLSX.utils.encode_cell({ r: 0, c: C })
      if (addr in ws) ws[addr].s = cabTabla
    }
    ws['!cols'] = anchos
    ws['!margins'] = { left: 0.3, right: 0.3, top: 0.4, bottom: 0.4, header: 0.2, footer: 0.2 }
  }

  const X = await import('xlsx-js-style')
  const wb = XLSX.utils.book_new()
  const kpis = kpisAtencion(rec.rqs, rec.items)

  const ws1 = XLSX.utils.json_to_sheet(filasHojaRqs(rec.rqs))
  estilizarTabla(ws1, [{ wch: 5 }, { wch: 14 }, { wch: 11 }, { wch: 10 }, { wch: 12 }, { wch: 12 }, { wch: 11 }, { wch: 34 }, { wch: 9 }, { wch: 30 }, { wch: 11 }, { wch: 24 }, { wch: 19 }, { wch: 26 }])
  XLSX.utils.book_append_sheet(wb, ws1, 'RQs')

  const ws2 = XLSX.utils.json_to_sheet(filasHojaMateriales(rec.rqs, rec.items))
  estilizarTabla(ws2, [{ wch: 5 }, { wch: 14 }, { wch: 11 }, { wch: 10 }, { wch: 9 }, { wch: 26 }, { wch: 10 }, { wch: 36 }, { wch: 7 }, { wch: 12 }, { wch: 13 }, { wch: 11 }, { wch: 10 }, { wch: 24 }, { wch: 19 }, { wch: 13 }, { wch: 9 }])
  XLSX.utils.book_append_sheet(wb, ws2, 'Materiales')

  const ws3 = XLSX.utils.json_to_sheet(filasHojaSalidas(rec.rqs, rec.items, rec.tomas, rec.vencimientos))
  estilizarTabla(ws3, [{ wch: 5 }, { wch: 19 }, { wch: 14 }, { wch: 11 }, { wch: 10 }, { wch: 9 }, { wch: 10 }, { wch: 36 }, { wch: 7 }, { wch: 10 }, { wch: 10 }, { wch: 12 }, { wch: 16 }, { wch: 12 }, { wch: 13 }, { wch: 14 }, { wch: 24 }, { wch: 10 }, { wch: 13 }, { wch: 9 }])
  XLSX.utils.book_append_sheet(wb, ws3, 'Salidas (tomas)')

  const ws4 = XLSX.utils.json_to_sheet(filasHojaResumen(resumenPorArticulo(rec.items, rec.rqs)))
  estilizarTabla(ws4, [{ wch: 5 }, { wch: 10 }, { wch: 36 }, { wch: 7 }, { wch: 10 }, { wch: 13 }, { wch: 14 }, { wch: 11 }, { wch: 10 }, { wch: 19 }, { wch: 19 }, { wch: 30 }])
  XLSX.utils.book_append_sheet(wb, ws4, 'Resumen artículo')

  const ws5 = XLSX.utils.aoa_to_sheet(tablaDashboard(kpis, serieRqsPorDia(rec.rqs), serieRqsPorLinea(rec.rqs), topArticulosAtendidos(rec.items)))
  const r5 = XLSX.utils.decode_range(ws5['!ref'] || 'A1')
  for (let R = r5.s.r; R <= r5.e.r; R++) {
    for (let C = r5.s.c; C <= Math.min(r5.e.c, 4); C++) {
      const addr = XLSX.utils.encode_cell({ r: R, c: C })
      if (!(addr in ws5)) continue
      const v = String(ws5[addr].v ?? '')
      if (R === 0) ws5[addr].s = titulo
      else if (['INDICADORES', 'RQs POR DÍA', 'RQs POR LÍNEA', 'TOP ARTÍCULOS ATENDIDOS'].includes(v)) ws5[addr].s = seccion
      else if (v === 'Día' || v === 'Línea' || v === 'Código') ws5[addr].s = cabTabla
    }
  }
  ws5['!cols'] = [{ wch: 28 }, { wch: 40 }, { wch: 14 }, { wch: 14 }, { wch: 8 }]
  ws5['!margins'] = { left: 0.3, right: 0.3, top: 0.4, bottom: 0.4, header: 0.2, footer: 0.2 }
  XLSX.utils.book_append_sheet(wb, ws5, 'Dashboard')

  const nombre = nombreArchivoReporte()
  XLSX.writeFile(wb, `/home/z/my-project/download/${nombre}`)
  console.log(`✓ demo generado: download/${nombre}`)
})().catch((e) => { console.error(e); process.exit(1) })
