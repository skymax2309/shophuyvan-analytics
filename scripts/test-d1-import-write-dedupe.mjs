import assert from 'node:assert/strict'
import { areOrderItemsChanged, isMoneyChanged, isOrderRowChanged } from '../apps/worker-api/src/routes/orders/status-only-import.js'

const report = value => process.stdout.write(`${String(value)}\n`)

report('Testing D1 Write Deduplication & Change Detection...')

// ── 1. Unit Tests for isOrderRowChanged ─────────────────────────────
const baseExisting = {
  order_id: 'SHV-ORD-001',
  shipping_status: 'LOGISTICS_PACKAGED',
  oms_status: 'PENDING',
  order_type: 'normal',
  tracking_number: 'SPX12345678',
  shipping_carrier: 'SPX Express',
  cancel_reason: '',
  revenue: 150000,
  fee: 15000,
  cost_real: 80000,
  cost_invoice: 80000,
  buyer_id: 'buyer_101',
  buyer_username: 'buyer_one',
  payment_method: 'ShopeePay',
  payment_time: '2026-10-22 10:00:00',
  customer_note: 'Giao gio hanh chinh'
}

// 1.1 Unchanged order must return false
assert.equal(
  isOrderRowChanged(
    baseExisting,
    {
      order_id: 'SHV-ORD-001',
      shipping_status: 'LOGISTICS_PACKAGED',
      oms_status: 'PENDING',
      order_type: 'normal',
      tracking_number: 'SPX12345678',
      shipping_carrier: 'SPX Express',
      revenue: 150000,
      fee: 15000,
      cost_real: 80000,
      buyer_id: 'buyer_101',
      buyer_username: 'buyer_one',
      payment_method: 'ShopeePay',
      payment_time: '2026-10-22 10:00:00',
      customer_note: 'Giao gio hanh chinh'
    },
    false,
    { shipping: 'LOGISTICS_PACKAGED', oms: 'PENDING' },
    'SPX Express',
    'SPX12345678',
    'normal'
  ),
  false,
  'Identical order must NOT be marked changed'
)

// 1.2 New order (existingRow is undefined) must return true
assert.equal(
  isOrderRowChanged(undefined, { order_id: 'NEW-001' }),
  true,
  'New order must be marked changed'
)

// 1.3 Shipping status changed -> true
assert.equal(
  isOrderRowChanged(
    baseExisting,
    { ...baseExisting, shipping_status: 'SHIPPED' },
    false,
    { shipping: 'SHIPPED', oms: 'SHIPPING' },
    'SPX Express',
    'SPX12345678',
    'normal'
  ),
  true,
  'Shipping status change must be marked changed'
)

// 1.4 Tracking number updated -> true
assert.equal(
  isOrderRowChanged(
    baseExisting,
    { ...baseExisting, tracking_number: 'NEWTRACK999' },
    false,
    { shipping: 'LOGISTICS_PACKAGED', oms: 'PENDING' },
    'SPX Express',
    'NEWTRACK999',
    'normal'
  ),
  true,
  'Tracking number update must be marked changed'
)

// 1.5 Carrier updated -> true
assert.equal(
  isOrderRowChanged(
    baseExisting,
    { ...baseExisting, shipping_carrier: 'GHTK' },
    false,
    { shipping: 'LOGISTICS_PACKAGED', oms: 'PENDING' },
    'GHTK',
    'SPX12345678',
    'normal'
  ),
  true,
  'Carrier update must be marked changed'
)

// 1.6 Revenue change in full import -> true
assert.equal(
  isOrderRowChanged(
    baseExisting,
    { ...baseExisting, revenue: 160000 },
    false,
    { shipping: 'LOGISTICS_PACKAGED', oms: 'PENDING' },
    'SPX Express',
    'SPX12345678',
    'normal'
  ),
  true,
  'Revenue change must be marked changed'
)

// 1.7 Fee change in full import -> true
assert.equal(
  isOrderRowChanged(
    baseExisting,
    { ...baseExisting, fee: 18000 },
    false,
    { shipping: 'LOGISTICS_PACKAGED', oms: 'PENDING' },
    'SPX Express',
    'SPX12345678',
    'normal'
  ),
  true,
  'Fee change must be marked changed'
)

// 1.8 Revenue change in statusOnly mode -> false (statusOnly must NOT trigger on finance)
assert.equal(
  isOrderRowChanged(
    baseExisting,
    { ...baseExisting, revenue: 160000 },
    true,
    { shipping: 'LOGISTICS_PACKAGED', oms: 'PENDING' },
    'SPX Express',
    'SPX12345678',
    'normal'
  ),
  false,
  'Revenue change in statusOnly must NOT trigger order write'
)

// 1.9 Cancel reason updated -> true
assert.equal(
  isOrderRowChanged(
    baseExisting,
    { ...baseExisting, cancel_reason: 'Khach doi y' },
    false,
    { shipping: 'LOGISTICS_PACKAGED', oms: 'PENDING' },
    'SPX Express',
    'SPX12345678',
    'normal'
  ),
  true,
  'Cancel reason update must be marked changed'
)

// 1.10 Finance component cost_invoice change -> true
assert.equal(
  isOrderRowChanged(
    baseExisting,
    { ...baseExisting, cost_invoice: 95000 },
    false,
    { shipping: 'LOGISTICS_PACKAGED', oms: 'PENDING' },
    'SPX Express',
    'SPX12345678',
    'normal'
  ),
  true,
  'cost_invoice change must be marked changed'
)

// 1.11 Finance component fee_platform change -> true
assert.equal(
  isOrderRowChanged(
    baseExisting,
    { ...baseExisting, fee_platform: 8000 },
    false,
    { shipping: 'LOGISTICS_PACKAGED', oms: 'PENDING' },
    'SPX Express',
    'SPX12345678',
    'normal'
  ),
  true,
  'fee_platform change must be marked changed'
)

// 1.12 Finance component tax_flat change -> true
assert.equal(
  isOrderRowChanged(
    baseExisting,
    { ...baseExisting, tax_flat: 3000 },
    false,
    { shipping: 'LOGISTICS_PACKAGED', oms: 'PENDING' },
    'SPX Express',
    'SPX12345678',
    'normal'
  ),
  true,
  'tax_flat change must be marked changed'
)

report('Unit tests for isOrderRowChanged: PASS')

// ── 1.B Unit Tests for isMoneyChanged & Presence Semantics ─────────
assert.equal(isMoneyChanged(100, 100), false, 'Identical money must not be changed')
assert.equal(isMoneyChanged(100, 105), true, 'Different money must be changed')
assert.equal(isMoneyChanged(0, 0), false, 'Zero vs zero must not be changed')
assert.equal(isMoneyChanged(100, undefined), false, 'Absent incoming field must preserve old (not changed)')
assert.equal(isMoneyChanged(null, null), false, 'Both null must not be changed')
assert.equal(isMoneyChanged(null, 0), true, 'Null to 0 must be marked changed')
assert.equal(isMoneyChanged(0, null), true, '0 to null must be marked changed')
assert.equal(isMoneyChanged(undefined, 5000), true, 'Missing to value must be marked changed')
report('Unit tests for isMoneyChanged: PASS')

// ── 1.C Unit Tests for areOrderItemsChanged ─────────────────────────
const sampleItem = {
  sku: 'SKU-01',
  variation_name: 'Den',
  product_name: 'Ao Thun',
  qty: 2,
  revenue_line: 200000,
  cost_real: 80000,
  cost_invoice: 80000,
  image_url: 'https://img.test/1.jpg'
}
assert.equal(areOrderItemsChanged([sampleItem], [{ ...sampleItem }]), false, 'Identical items must return false')
assert.equal(areOrderItemsChanged([sampleItem], []), false, 'Empty incoming array must NOT delete existing (preserve-old contract)')
assert.equal(areOrderItemsChanged([sampleItem], undefined), false, 'Undefined incoming items must return false')
assert.equal(areOrderItemsChanged([sampleItem], [{ ...sampleItem, qty: 3 }]), true, 'Qty change must return true')
assert.equal(areOrderItemsChanged([sampleItem], [{ ...sampleItem, sku: 'SKU-NEW' }]), true, 'SKU change must return true')
assert.equal(areOrderItemsChanged([sampleItem], [{ ...sampleItem, cost_real: 90000 }]), true, 'cost_real change must return true')
assert.equal(areOrderItemsChanged([sampleItem], [{ ...sampleItem, cost_invoice: 90000 }]), true, 'cost_invoice change must return true')
assert.equal(areOrderItemsChanged([sampleItem], [{ ...sampleItem, variation_name: 'Trang' }]), true, 'Variation change must return true')
assert.equal(areOrderItemsChanged([sampleItem], [sampleItem, { ...sampleItem, sku: 'SKU-02' }]), true, 'Item addition must return true')
assert.equal(areOrderItemsChanged([sampleItem, { ...sampleItem, sku: 'SKU-02' }], [sampleItem]), true, 'Item removal must return true')
report('Unit tests for areOrderItemsChanged: PASS')

// ── 2. Mock DB Test for importOrdersV2 Write Deduplication ─────────
import { importOrdersV2 } from '../apps/worker-api/src/routes/orders/import-orders-v2.js'

function makeInstrumentedDb() {
  const writes = {
    batchRuns: 0,
    ordersBatchStatements: 0,
    orderItemsBatchStatements: 0,
    orderItemsInitialDeletes: 0,
    orderItemsDedupeDeletes: 0,
    orderItemsInserts: 0,
    updates: []
  }

  // Pre-seed mock database rows
  const dbOrders = new Map([
    ['ORDER-UNCHANGED', {
      order_id: 'ORDER-UNCHANGED',
      platform: 'shopee',
      shop: 'HuyVanOfficial',
      order_date: '2026-10-22 09:00:00',
      order_type: 'normal',
      shipping_status: 'LOGISTICS_PACKAGED',
      oms_status: 'PENDING',
      tracking_number: 'VN123456',
      shipping_carrier: 'SPX Express',
      revenue: 200000,
      raw_revenue: 200000,
      fee: 0,
      cost_real: 0,
      cost_invoice: 0,
      profit_invoice: 200000,
      profit_real: 200000,
      tax_flat: 3000,
      tax_income: 34000,
      fee_platform: 0,
      fee_payment: 0,
      fee_affiliate: 0,
      fee_ads: 0,
      fee_piship: 0,
      fee_service: 0,
      fee_packaging: 0,
      fee_operation: 0,
      fee_labor: 0,
      return_fee: 0,
      discount_shop: 0,
      discount_shopee: 0,
      discount_combo: 0,
      shipping_return_fee: 0,
      buyer_id: 'b1',
      buyer_username: 'user1',
      payment_method: 'COD',
      payment_time: '',
      customer_note: '',
      cancel_reason: '',
      last_status_sync_at: '2026-10-22 15:00:00'
    }]
  ])

  const dbOrderItems = new Map([
    ['ORDER-UNCHANGED', [{
      order_id: 'ORDER-UNCHANGED',
      sku: 'SKU-01',
      variation_name: '',
      product_name: 'Ao thun',
      qty: 1,
      revenue_line: 200000,
      cost_real: 0,
      cost_invoice: 0,
      image_url: ''
    }]]
  ])

  const env = {
    DB: {
      prepare(sql) {
        const stmt = {
          _sql: sql,
          bind(...args) {
            return {
              _sql: sql,
              _args: args,
              async all() {
                if (sql.includes('FROM orders_v2') && sql.includes('WHERE order_id IN')) {
                  const results = args.map(id => dbOrders.get(id)).filter(Boolean)
                  return { results }
                }
                if (sql.includes('FROM order_items') && sql.includes('WHERE order_id IN')) {
                  const results = []
                  for (const id of args) {
                    const items = dbOrderItems.get(id) || []
                    results.push(...items)
                  }
                  return { results }
                }
                if (sql.includes('FROM products')) {
                  return { results: [] }
                }
                if (sql.includes('FROM sku_alias') || sql.includes('FROM sku_mappings')) {
                  return { results: [] }
                }
                return { results: [] }
              },
              async first() {
                if (sql.includes('FROM orders_v2') && sql.includes('WHERE order_id = ?')) {
                  return dbOrders.get(args[0]) || null
                }
                return null
              },
              async run() {
                if (sql.includes('DELETE FROM order_items WHERE order_id IN')) {
                  writes.orderItemsInitialDeletes += args.length
                } else if (sql.includes('DELETE FROM order_items')) {
                  writes.orderItemsDedupeDeletes += args.length
                }
                if (sql.includes('UPDATE orders_v2')) {
                  writes.updates.push({ sql, args })
                }
                return { meta: { changes: 1 } }
              }
            }
          },
          async all() {
            if (sql.includes('PRAGMA table_info')) {
              return { results: [{ name: 'buyer_id' }, { name: 'buyer_username' }, { name: 'source_mode' }] }
            }
            return { results: [] }
          },
          async first() {
            return null
          },
          async run() {
            return { meta: { changes: 1 } }
          }
        }
        return stmt
      },
      async batch(stmts) {
        writes.batchRuns += 1
        for (const s of stmts) {
          const sql = s._sql || ''
          if (sql.includes('order_items')) {
            writes.orderItemsBatchStatements += 1
            if (sql.includes('DELETE FROM order_items')) {
              writes.orderItemsInitialDeletes += 1
            }
          } else {
            writes.ordersBatchStatements += 1
          }
        }
        // D1.batch returns one success/meta result per statement. The
        // production importer validates this to fail closed on owner races.
        // A stale [] fake masked genuine new-order writes as conflicts.
        return stmts.map(() => ({ success: true, meta: { changes: 1 } }))
      }
    }
  }

  return { env, writes, dbOrders }
}

const cors = { 'Access-Control-Allow-Origin': '*' }

// 2.1 Re-importing UNCHANGED order -> 0 DB writes on orders_v2 and 0 writes on order_items
{
  const { env, writes } = makeInstrumentedDb()
  const payload = {
    mode: 'api_sync',
    suppress_push: true,
    orders: [{
      order_id: 'ORDER-UNCHANGED',
      platform: 'shopee',
      shop: 'HuyVanOfficial',
      order_date: '2026-10-22 09:00:00',
      order_type: 'normal',
      shipping_status: 'LOGISTICS_PACKAGED',
      oms_status: 'PENDING',
      tracking_number: 'VN123456',
      shipping_carrier: 'SPX Express',
      revenue: 200000,
      fee: 0,
      cost_real: 0,
      buyer_id: 'b1',
      buyer_username: 'user1',
      payment_method: 'COD'
    }],
    items: [{
      order_id: 'ORDER-UNCHANGED',
      sku: 'SKU-01',
      product_name: 'Ao thun',
      qty: 1,
      price: 200000
    }]
  }

  const req = new Request('https://worker.local/api/orders/import-v2', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  })

  const res = await importOrdersV2(req, env, cors)
  const data = await res.json()

  assert.equal(data.imported_orders, 1, 'Total orders reported processed should be 1')
  assert.equal(writes.ordersBatchStatements, 0, 'D1 batch writes to orders_v2 must be 0 for unchanged order')
  assert.equal(writes.orderItemsInitialDeletes, 0, 'D1 order_items DELETE writes must be 0 for unchanged order')
  assert.equal(writes.orderItemsDedupeDeletes, 0, 'D1 order_items dedupe writes must be 0 for unchanged order')
  report('Test 2.1 (Unchanged re-import -> 0 D1 writes): PASS')
}

// 2.2 Importing NEW order -> writes executed
{
  const { env, writes } = makeInstrumentedDb()
  const payload = {
    mode: 'api_sync',
    suppress_push: true,
    orders: [{
      order_id: 'ORDER-BRAND-NEW',
      platform: 'shopee',
      shop: 'HuyVanOfficial',
      order_date: '2026-10-22 15:00:00',
      shipping_status: 'LOGISTICS_PACKAGED',
      tracking_number: 'VN999999',
      shipping_carrier: 'SPX Express',
      revenue: 300000
    }],
    items: [{
      order_id: 'ORDER-BRAND-NEW',
      sku: 'SKU-02',
      product_name: 'Quan jean',
      qty: 1,
      price: 300000
    }]
  }

  const req = new Request('https://worker.local/api/orders/import-v2', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  })

  const res = await importOrdersV2(req, env, cors)
  const data = await res.json()

  assert.equal(data.imported_orders, 1)
  assert.equal(writes.ordersBatchStatements, 1, 'Brand new order must write to orders_v2')
  assert.equal(writes.orderItemsInitialDeletes, 1, 'Brand new order must write items')
  report('Test 2.2 (New order -> 1 D1 write executed): PASS')
}

// 2.3 Mixed batch: 1 unchanged + 1 changed -> exactly 1 write to orders_v2
{
  const { env, writes } = makeInstrumentedDb()
  const payload = {
    mode: 'api_sync',
    suppress_push: true,
    orders: [
      {
        order_id: 'ORDER-UNCHANGED',
        platform: 'shopee',
        shop: 'HuyVanOfficial',
        order_date: '2026-10-22 09:00:00',
        order_type: 'normal',
        shipping_status: 'LOGISTICS_PACKAGED',
        tracking_number: 'VN123456',
        shipping_carrier: 'SPX Express',
        revenue: 200000,
        fee: 0,
        cost_real: 0,
        buyer_id: 'b1',
        buyer_username: 'user1',
        payment_method: 'COD'
      },
      {
        order_id: 'ORDER-STATUS-CHANGED',
        platform: 'shopee',
        shop: 'HuyVanOfficial',
        order_date: '2026-10-22 10:00:00',
        shipping_status: 'SHIPPED', // Changed status
        tracking_number: 'VN888888',
        shipping_carrier: 'SPX Express',
        revenue: 250000
      }
    ],
    items: [
      { order_id: 'ORDER-UNCHANGED', sku: 'SKU-01', product_name: 'Ao thun', qty: 1, price: 200000 },
      { order_id: 'ORDER-STATUS-CHANGED', sku: 'SKU-03', qty: 1, price: 250000 }
    ]
  }

  const req = new Request('https://worker.local/api/orders/import-v2', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  })

  const res = await importOrdersV2(req, env, cors)
  const data = await res.json()

  assert.equal(data.imported_orders, 2)
  assert.equal(writes.ordersBatchStatements, 1, 'Only the changed order must write to orders_v2')
  assert.equal(writes.orderItemsInitialDeletes, 1, 'Only items of the changed order must be rewritten')
  report('Test 2.3 (Mixed batch -> only changed order written): PASS')
}

// 2.4 Order header UNCHANGED, but items CHANGED -> must update order_items!
{
  const { env, writes } = makeInstrumentedDb()
  const payload = {
    mode: 'api_sync',
    suppress_push: true,
    orders: [{
      order_id: 'ORDER-UNCHANGED',
      platform: 'shopee',
      shop: 'HuyVanOfficial',
      order_date: '2026-10-22 09:00:00',
      order_type: 'normal',
      shipping_status: 'LOGISTICS_PACKAGED',
      tracking_number: 'VN123456',
      shipping_carrier: 'SPX Express',
      revenue: 200000,
      fee: 0,
      cost_real: 0,
      buyer_id: 'b1',
      buyer_username: 'user1',
      payment_method: 'COD'
    }],
    items: [{
      order_id: 'ORDER-UNCHANGED',
      sku: 'SKU-01-NEW-VARIATION', // Changed SKU!
      product_name: 'Ao thun mau moi',
      qty: 2,
      price: 200000
    }]
  }

  const req = new Request('https://worker.local/api/orders/import-v2', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  })

  const res = await importOrdersV2(req, env, cors)
  const data = await res.json()

  assert.equal(data.imported_orders, 1)
  assert.equal(writes.orderItemsInitialDeletes, 1, 'Items of existing order must be rewritten when items changed!')
  report('Test 2.4 (Header unchanged + item changed -> order_items updated): PASS')
}

// 2.5 Incomplete/empty items array must NOT delete existing items (preserve-old contract)
{
  const { env, writes } = makeInstrumentedDb()
  const payload = {
    mode: 'api_sync',
    suppress_push: true,
    orders: [{
      order_id: 'ORDER-UNCHANGED',
      platform: 'shopee',
      shop: 'HuyVanOfficial',
      order_date: '2026-10-22 09:00:00',
      order_type: 'normal',
      shipping_status: 'LOGISTICS_PACKAGED',
      tracking_number: 'VN123456',
      shipping_carrier: 'SPX Express',
      revenue: 200000,
      fee: 0,
      cost_real: 0,
      buyer_id: 'b1',
      buyer_username: 'user1',
      payment_method: 'COD'
    }],
    items: [] // Empty items array in payload
  }

  const req = new Request('https://worker.local/api/orders/import-v2', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  })

  const res = await importOrdersV2(req, env, cors)
  const data = await res.json()

  assert.equal(data.imported_orders, 1)
  assert.equal(writes.ordersBatchStatements, 0, 'No write to orders_v2 for unchanged order')
  assert.equal(writes.orderItemsInitialDeletes, 0, 'Must NOT delete existing items when payload has empty items!')
  report('Test 2.5 (Empty items payload -> preserve existing items, 0 deletes): PASS')
}

// ── 3. Timezone / Cooldown Math Verification ────────────────────────
{
  function isStatusSyncCooldownExpired(storedUtc7Str, currentUtcDate) {
    // Stored time is UTC+7 (e.g. 2026-10-22 17:00:00)
    // SQL condition: last_status_sync_at < datetime('now', '+6 hours')
    // In SQL: datetime('now', '+6 hours') = currentUtcDate + 6 hours
    const currentUtcMs = currentUtcDate.getTime()
    const sqlCompareMs = currentUtcMs + (6 * 3600 * 1000)
    // Stored UTC+7 time parsed as UTC timestamp for comparison
    const storedUtc7Ms = new Date(storedUtc7Str + 'Z').getTime()
    return storedUtc7Ms < sqlCompareMs
  }

  // T0: sync happened at UTC 10:00:00 -> stored as UTC+7: '2026-10-22 17:00:00'
  const storedSyncAt = '2026-10-22 17:00:00'

  // 3.1 After 30 minutes (UTC 10:30:00): cooldown must still be active (expired = false)
  const at30m = new Date('2026-10-22T10:30:00Z')
  assert.equal(isStatusSyncCooldownExpired(storedSyncAt, at30m), false, 'Cooldown must be active at 30 minutes')

  // 3.2 After 59 minutes (UTC 10:59:00): cooldown must still be active (expired = false)
  const at59m = new Date('2026-10-22T10:59:00Z')
  assert.equal(isStatusSyncCooldownExpired(storedSyncAt, at59m), false, 'Cooldown must be active at 59 minutes')

  // 3.3 After 61 minutes (UTC 11:01:00): 1 hour has elapsed, cooldown must expire (expired = true)
  const at61m = new Date('2026-10-22T11:01:00Z')
  assert.equal(isStatusSyncCooldownExpired(storedSyncAt, at61m), true, 'Cooldown must expire at 61 minutes (1 hour elapsed)')

  report('Test 3 (Timezone & 1-hour cooldown exactness): PASS')
}

report('\n========================================')
report('ALL D1 WRITE DEDUPLICATION TESTS PASSED!')
report('========================================')
