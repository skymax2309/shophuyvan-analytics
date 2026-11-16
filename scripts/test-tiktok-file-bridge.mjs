// TikTok file bridge tests (SHV-TIKTOK-API-BRIDGE-20261116).
// LOCAL_ONLY, no HTTP, no D1, no Chrome: pure CSV parse / map / dedupe /
// stale-guard behaviour of tiktok-file-bridge.js against synthetic CSV.
import assert from 'node:assert/strict'

import {
  buildTikTokFileImportPayload,
  compareSourceUpdatedAt,
  dedupeTikTokFileOrders,
  filterStaleTikTokFileOrders,
  parseTikTokOrderCsv
} from '../apps/worker-api/src/core/orders/tiktok-file-bridge.js'
import { writeLine } from './test-output.mjs'

const SHOP = 'TT-MOCK-SHOP-01'
const HEADER = 'order_id,total_price,order_date,order_status,order_type,sku,product_name,qty,sale_price,source_updated_at'

const GOOD_CSV = [
  HEADER,
  '5771000000000000001,45.000,2026-11-10,UNPAID,normal,TT-MOCK-SKU-01,Mock Chopsticks 27cm,1,45000,2026-11-10T08:00:00+07:00',
  '5771000000000000002,"120.000",2026-11-10,AWAITING_SHIPMENT,normal,TT-MOCK-SKU-01,Mock Chopsticks 27cm,2,45000,2026-11-11T09:30:00+07:00',
  '5771000000000000007,60.000,2026-11-10,CANCELLED,cancel,TT-MOCK-SKU-01,Mock Chopsticks 27cm,1,60000,2026-11-11T12:00:00+07:00',
  '5771000000000000008,85.000,2026-11-06,COMPLETED,return,TT-MOCK-SKU-01,Mock Chopsticks 27cm,1,85000,2026-11-13T16:00:00+07:00'
].join('\n')

const ITEMS_JSON_CSV = [
  'order_id,total_price,order_date,order_status,items,source_updated_at',
  '5771000000000000011,"90.000",2026-11-10,AWAITING_SHIPMENT,"[{""sku"":""TT-MOCK-SKU-02"",""product_name"":""Mock Bowl Set"",""qty"":3,""sale_price"":30000}]",2026-11-11T10:00:00+07:00'
].join('\n')

function main() {
  // ---- timestamp comparison (stale guard primitive) ----
  assert.equal(compareSourceUpdatedAt('2026-11-11T09:30:00+07:00', '2026-11-10T08:00:00+07:00'), 1)
  assert.equal(compareSourceUpdatedAt('2026-11-10T08:00:00+07:00', '2026-11-11T09:30:00+07:00'), -1)
  assert.equal(compareSourceUpdatedAt('2026-11-10T08:00:00+07:00', '2026-11-10T08:00:00+07:00'), 0)
  assert.equal(compareSourceUpdatedAt('', '2026-11-10T08:00:00+07:00'), -1, 'undated file row never beats a dated D1 row')
  assert.equal(compareSourceUpdatedAt('2026-11-10T08:00:00+07:00', ''), 1)

  // ---- parse + map (R04 revenue rule, status map) ----
  const parsed = parseTikTokOrderCsv(GOOD_CSV, { shop: SHOP })
  assert.deepEqual(parsed.errors, [])
  assert.equal(parsed.orders.length, 4)
  assert.equal(parsed.sourceMode, 'file_import')
  assert.equal(parsed.orders[0].total_price, '45.000')
  assert.equal(parsed.orders[1].items[0].qty, 2)

  const built = buildTikTokFileImportPayload(GOOD_CSV, { shop: SHOP })
  assert.deepEqual(built.errors, [])
  assert.equal(built.duplicates, 0)
  assert.equal(built.skipped.length, 0)
  assert.deepEqual(built.counts, { parsed: 4, kept: 4, skipped: 0, items: 4 })
  assert.ok(built.payload, 'payload present')
  assert.equal(built.payload.source_mode, 'import_file_sync')
  assert.equal(built.payload.source_detail, 'tiktok_file_import')
  assert.equal(built.payload.platform, 'tiktok')
  assert.equal(built.payload.shop, SHOP)
  const byId = new Map(built.payload.orders.map((o) => [o.order_id, o]))
  assert.equal(byId.get('5771000000000000001').revenue, 45000)
  assert.equal(byId.get('5771000000000000001').raw_revenue, 45000)
  assert.equal(byId.get('5771000000000000002').revenue, 120000)
  assert.equal(byId.get('5771000000000000002').oms_status, 'PENDING')
  assert.equal(byId.get('5771000000000000007').oms_status, 'CANCELLED')
  assert.equal(byId.get('5771000000000000007').order_type, 'cancel')
  assert.equal(byId.get('5771000000000000008').oms_status, 'RETURN')
  assert.equal(byId.get('5771000000000000008').order_type, 'return')
  for (const order of built.payload.orders) {
    assert.equal(order.tiktok_source_mode, 'file_import', 'every row carries explicit sourceMode')
    assert.equal(order.source_mode, 'import_file_sync')
    assert.equal(order.platform, 'tiktok')
    assert.equal(order.shop, SHOP)
  }
  assert.equal(built.payload.items[1].qty, 2)
  assert.equal(built.payload.items[1].sku, 'TT-MOCK-SKU-01')

  // items JSON column
  const jsonBuilt = buildTikTokFileImportPayload(ITEMS_JSON_CSV, { shop: SHOP })
  assert.deepEqual(jsonBuilt.errors, [])
  assert.equal(jsonBuilt.counts.items, 1)
  assert.equal(jsonBuilt.payload.items[0].sku, 'TT-MOCK-SKU-02')
  assert.equal(jsonBuilt.payload.items[0].qty, 3)
  assert.equal(jsonBuilt.payload.orders[0].revenue, 90000)

  // ---- bad files: clear errors, no silent partial import ----
  const empty = parseTikTokOrderCsv('', { shop: SHOP })
  assert.deepEqual(empty.errors, [{ row: 0, error: 'empty_file' }])
  assert.equal(empty.orders.length, 0)

  const noHeader = parseTikTokOrderCsv('order_id,order_date\n5771000000000000001,2026-11-10', { shop: SHOP })
  assert.equal(noHeader.errors[0].error, 'missing_columns')
  assert.deepEqual(noHeader.errors[0].columns, ['total_price', 'order_status'])

  const badRows = parseTikTokOrderCsv([
    HEADER,
    ',45.000,2026-11-10,UNPAID,normal,TT-MOCK-SKU-01,Mock Chopsticks 27cm,1,45000,2026-11-10T08:00:00+07:00',
    '5771000000000000001,45.000,,UNPAID,normal,TT-MOCK-SKU-01,Mock Chopsticks 27cm,1,45000,2026-11-10T08:00:00+07:00',
    '5771000000000000001,45.000,2026-11-10,,normal,TT-MOCK-SKU-01,Mock Chopsticks 27cm,1,45000,2026-11-10T08:00:00+07:00'
  ].join('\n'), { shop: SHOP })
  assert.equal(badRows.orders.length, 0)
  assert.deepEqual(badRows.errors.map((e) => e.error), ['missing_order_id', 'missing_order_date', 'missing_order_status'])

  const badItems = parseTikTokOrderCsv([
    'order_id,total_price,order_date,order_status,items,source_updated_at',
    '5771000000000000001,45.000,2026-11-10,UNPAID,"{bad json",2026-11-10T08:00:00+07:00'
  ].join('\n'), { shop: SHOP })
  assert.equal(badItems.errors[0].error, 'invalid_items_json')

  const allBad = buildTikTokFileImportPayload('order_id,order_date\n5771000000000000001,2026-11-10', { shop: SHOP })
  assert.equal(allBad.payload, null, 'a file with no valid rows yields no payload')
  assert.ok(allBad.errors.length > 0)

  // ---- dedupe within file: newest source_updated_at wins ----
  const deduped = dedupeTikTokFileOrders([
    { order_id: '5771000000000000001', total_price: '45.000', source_updated_at: '2026-11-10T08:00:00+07:00' },
    { order_id: '5771000000000000001', total_price: '50.000', source_updated_at: '2026-11-11T08:00:00+07:00' },
    { order_id: '5771000000000000001', total_price: '40.000', source_updated_at: '2026-11-09T08:00:00+07:00' },
    { order_id: '5771000000000000002', total_price: '120.000', source_updated_at: '2026-11-11T09:30:00+07:00' }
  ])
  assert.equal(deduped.duplicates, 2)
  assert.equal(deduped.orders.length, 2)
  assert.equal(deduped.orders.find((o) => o.order_id === '5771000000000000001').total_price, '50.000', 'newest duplicate wins')

  // ---- stale guard: never overwrite a newer D1 row with an older file ----
  const existing = new Map([
    ['5771000000000000001', { source_updated_at: '2026-11-12T08:00:00+07:00' }],
    ['5771000000000000002', { source_updated_at: '2026-11-10T08:00:00+07:00' }]
  ])
  const guarded = filterStaleTikTokFileOrders([
    { order_id: '5771000000000000001', source_updated_at: '2026-11-10T08:00:00+07:00' },
    { order_id: '5771000000000000002', source_updated_at: '2026-11-11T09:30:00+07:00' },
    { order_id: '5771000000000000003', source_updated_at: '2026-11-10T08:00:00+07:00' },
    { order_id: '5771000000000000001', source_updated_at: '' }
  ], existing)
  assert.equal(guarded.kept.length, 2, 'newer file row + unknown order kept')
  assert.equal(guarded.skipped.length, 2, 'older + undated file rows skipped')
  assert.ok(guarded.skipped.every((s) => s.error === 'stale_file_row'))

  // stale guard end-to-end through the builder
  const staleBuilt = buildTikTokFileImportPayload(GOOD_CSV, {
    shop: SHOP,
    existingById: new Map([['5771000000000000001', { source_updated_at: '2026-11-12T08:00:00+07:00' }]])
  })
  assert.equal(staleBuilt.counts.kept, 3)
  assert.equal(staleBuilt.counts.skipped, 1)
  assert.equal(staleBuilt.skipped[0].order_id, '5771000000000000001')
  assert.ok(!staleBuilt.payload.orders.some((o) => o.order_id === '5771000000000000001'))

  writeLine('tiktok file bridge guard passed')
}

main()
