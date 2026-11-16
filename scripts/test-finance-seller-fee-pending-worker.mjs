// LOCAL_ONLY workerd+D1 harness: imports the actual Seller Center product writers.
import { maybeUpsertShopeeFinance } from '../apps/worker-api/src/core/orders/shopee-seller-center-detail-core.js'
import { upsertTiktokSellerCenterFinanceDetail } from '../apps/worker-api/src/core/orders/tiktok-seller-center-finance-core.js'
import {
  ensureOrderFinanceCoreTables,
  readFinanceFeePendingForRebuild,
  clearFinanceFeePendingAfterRebuild,
  rebuildOrderFinanceDailySnapshots
} from '../apps/worker-api/src/core/orders/finance-core.js'
import { ensureSourceTables } from '../apps/worker-api/src/core/orders/analytics-shared-core.js'

const orderColumns = [
  'order_id TEXT PRIMARY KEY', 'platform TEXT', 'shop TEXT', 'order_date TEXT',
  "order_type TEXT DEFAULT 'normal'", "oms_status TEXT DEFAULT 'PENDING'",
  "shipping_status TEXT DEFAULT 'LOGISTICS_REQUEST_CREATED'", "shipping_carrier TEXT DEFAULT ''",
  "tracking_number TEXT DEFAULT ''", 'revenue REAL DEFAULT 0', 'raw_revenue REAL DEFAULT 0',
  'discount_shop REAL DEFAULT 0', 'discount_shopee REAL DEFAULT 0',
  "source_detail TEXT DEFAULT ''", "source_updated_at TEXT DEFAULT ''",
  "oms_updated_at TEXT DEFAULT ''",
  'cost_invoice REAL DEFAULT 0', 'cost_real REAL DEFAULT 0', 'fee REAL DEFAULT 0',
  'profit_invoice REAL DEFAULT 0', 'profit_real REAL DEFAULT 0',
  'tax_flat REAL DEFAULT 0', 'tax_income REAL DEFAULT 0',
  'fee_platform REAL DEFAULT 0', 'fee_payment REAL DEFAULT 0',
  'fee_affiliate REAL DEFAULT 0', 'fee_ads REAL DEFAULT 0',
  'fee_piship REAL DEFAULT 0', 'fee_service REAL DEFAULT 0',
  'fee_packaging REAL DEFAULT 0', 'fee_operation REAL DEFAULT 0',
  'fee_labor REAL DEFAULT 0', "cancel_reason TEXT DEFAULT ''",
  'return_fee REAL DEFAULT 0', 'shipped REAL DEFAULT 0',
  'discount_combo REAL DEFAULT 0', 'shipping_return_fee REAL DEFAULT 0',
  "customer_name TEXT DEFAULT ''", "buyer_id TEXT DEFAULT ''",
  "buyer_username TEXT DEFAULT ''", "source_mode TEXT DEFAULT ''"
]

const shopeeDetail = (body = {}) => ({
  order_sn: body.orderId || 'SHV-SC-SHP-1',
  finance_detail_missing: body.missing === true,
  parsed_at: '2026-11-16T00:00:00.000Z',
  finance: {
    fixed_fee: body.fee ?? 5000,
    transaction_fee: 1000,
    service_fee: 2000,
    actual_income: body.actual ?? 90000,
    finance_confidence: body.confidence || 'confirmed'
  }
})
const tiktokDetail = (body = {}) => ({
  order_no: body.orderId || 'SHV-SC-TTK-1',
  header_order_no: body.orderId || 'SHV-SC-TTK-1',
  shop: body.shop === undefined ? 'shop-tiktok' : body.shop,
  order_created_at: body.date === undefined ? '2026-11-15 09:00:00' : body.date,
  parsed_at: '2026-11-16T00:00:00.000Z',
  fields: {
    product_original_amount: 69000,
    seller_item_discount: 24000,
    product_revenue_after_shop_discount: 45000,
    gross_revenue: 45000,
    commission_fee: body.fee ?? 1200,
    transaction_fee: 300,
    handling_fee: 300,
    tax_vat: 100,
    tax_pit: 50,
    actual_income: body.actual ?? 43000
  },
  actual_income_available: true
})
const loadShopeeOrder = async (env, orderId) => env.DB.prepare([
  'SELECT o.order_id,o.platform,o.shop,o.order_date,',
  'f.platform AS existing_fee_platform,f.shop AS existing_fee_shop,',
  'f.source AS existing_fee_source,f.raw_data AS existing_fee_raw_data,',
  'f.fee_affiliate AS existing_fee_affiliate,f.fee_piship AS existing_fee_piship,',
  'f.fee_handling AS existing_fee_handling,f.fee_ads AS existing_fee_ads',
  'FROM orders_v2 o LEFT JOIN order_fee_details f ON f.order_id=o.order_id',
  'WHERE o.order_id=?'
].join(' ')).bind(orderId).first()

async function route(request, env) {
  const pathname = new URL(request.url).pathname
  const body = request.method === 'POST' ? await request.json() : {}
  if (pathname === '/init') {
    await env.DB.prepare('CREATE TABLE IF NOT EXISTS orders_v2 (' + orderColumns.join(', ') + ')').run()
    for (const row of [
      ['SHV-SC-SHP-1', 'shopee', 'khogiadungcona', '2026-11-15'],
      ['SHV-SC-TTK-1', 'tiktok', 'shop-tiktok', '2026-11-15'],
      ['SHV-SC-SHP-NODATE', 'shopee', 'khogiadungcona', ''],
      ['SHV-SC-TTK-NODATE', 'tiktok', 'shop-tiktok', ''],
      ['SHV-SC-TTK-OTHER', 'tiktok', 'other-shop', '2026-11-15']
    ]) {
      await env.DB.prepare('INSERT OR IGNORE INTO orders_v2 (order_id,platform,shop,order_date) VALUES (?,?,?,?)')
        .bind(...row).run()
    }
    await ensureSourceTables(env)
    await ensureOrderFinanceCoreTables(env)
    return { ready: true }
  }
  if (pathname === '/shopee') {
    const detail = shopeeDetail(body)
    const row = await loadShopeeOrder(env, detail.order_sn)
    if (!row) return { status: 'error', error: 'order_not_found' }
    if (body.shop && body.shop !== row.shop) return { status: 'error', error: 'order_shop_mismatch' }
    if (body.conflict === true) row.existing_fee_shop = 'wrong-shop'
    return await maybeUpsertShopeeFinance(env, row, detail)
  }
  if (pathname === '/tiktok') {
    return await upsertTiktokSellerCenterFinanceDetail(env, tiktokDetail(body))
  }
  if (pathname === '/state') {
    const orders = await env.DB.prepare('SELECT order_id,platform,shop,order_date FROM orders_v2 ORDER BY order_id').all()
    const fees = await env.DB.prepare('SELECT order_id,platform,shop,source,fee_commission,total_fees,settlement,updated_at FROM order_fee_details ORDER BY order_id').all()
    const pending = await env.DB.prepare("SELECT scope_key,snapshot_date,shop,generation FROM marketplace_order_finance_snapshot_dirty WHERE scope_key LIKE 'fee_pending:%' ORDER BY scope_key").all()
    return { orders: orders.results, fees: fees.results, pending: pending.results }
  }
  if (pathname === '/collision') {
    await env.DB.prepare("INSERT OR REPLACE INTO order_fee_details (order_id,platform,shop,source,fee_commission) VALUES ('SHV-SC-TTK-OTHER','tiktok','shop-tiktok','wrong-owner',50)").run()
    return { collisionSeeded: true }
  }
  if (pathname === '/failure') {
    if (body.enable === true) {
      await env.DB.prepare("CREATE TRIGGER fail_seller_fee BEFORE UPDATE ON order_fee_details BEGIN SELECT RAISE(ABORT,'TEST_FEE_WRITE_FAILED'); END").run()
    } else {
      await env.DB.prepare('DROP TRIGGER IF EXISTS fail_seller_fee').run()
    }
    return { enabled: body.enable === true }
  }
  if (pathname === '/snapshot') {
    return await rebuildOrderFinanceDailySnapshots(env, {
      from: '2026-11-15', to: '2026-11-15'
    })
  }
  if (pathname === '/observe') {
    return { observed: await readFinanceFeePendingForRebuild(env, {
      from: '2026-11-15', to: '2026-11-15'
    }) }
  }
  if (pathname === '/ack') {
    return await clearFinanceFeePendingAfterRebuild(env, body.observed || [])
  }
  return { error: 'route_unknown' }
}

export default {
  async fetch(request, env) {
    try {
      return Response.json(await route(request, env))
    } catch (error) {
      return Response.json({ error: String(error?.message || error) }, { status: 500 })
    }
  }
}
