import assert from 'node:assert/strict'
import {
  isSupportedReportDataLane,
  csvEscape,
  rowsToCsv
} from '../apps/worker-api/src/core/operations/report-data-lane-core.js'

assert.equal(isSupportedReportDataLane('shopee', 'hoa_don'), true)
assert.equal(isSupportedReportDataLane('shopee', 'don_hang'), true)
assert.equal(isSupportedReportDataLane('lazada', 'hoa_don'), false)
assert.equal(isSupportedReportDataLane('tiktok', 'don_hang'), false)

assert.equal(csvEscape('abc'), 'abc')
assert.equal(csvEscape('a,b'), '"a,b"')
assert.equal(csvEscape('"abc"'), '"""abc"""')

const csv = rowsToCsv(
  [
    { key: 'order_id', label: 'Mã đơn' },
    { key: 'note', label: 'Ghi chú' }
  ],
  [
    { order_id: 'OD1', note: 'Dòng 1' },
    { order_id: 'OD2', note: 'Có, dấu phẩy' }
  ]
)

assert.match(csv, /^Mã đơn,Ghi chú/m)
assert.match(csv, /OD2,"Có, dấu phẩy"/m)

process.stdout.write('test-report-data-lane-core: ok\n')
