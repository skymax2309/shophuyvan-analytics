import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

console.log('=== RUNNING D1 TOP 20 QUERY COST AUDIT & BENCHMARK ===')

const db = new DatabaseSync(':memory:')

// Create base schema
db.exec(`
  CREATE TABLE orders_v2 (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_id TEXT UNIQUE NOT NULL,
    platform TEXT DEFAULT '',
    shop TEXT DEFAULT '',
    order_date TEXT,
    order_type TEXT DEFAULT 'normal',
    revenue REAL DEFAULT 0,
    raw_revenue REAL DEFAULT 0,
    cost_invoice REAL DEFAULT 0,
    cost_real REAL DEFAULT 0,
    fee REAL DEFAULT 0,
    profit_invoice REAL DEFAULT 0,
    profit_real REAL DEFAULT 0,
    tax_flat REAL DEFAULT 0,
    tax_income REAL DEFAULT 0,
    fee_platform REAL DEFAULT 0,
    fee_payment REAL DEFAULT 0,
    fee_affiliate REAL DEFAULT 0,
    fee_ads REAL DEFAULT 0,
    fee_piship REAL DEFAULT 0,
    fee_service REAL DEFAULT 0,
    fee_packaging REAL DEFAULT 0,
    fee_operation REAL DEFAULT 0,
    fee_labor REAL DEFAULT 0,
    cancel_reason TEXT,
    return_fee REAL DEFAULT 0,
    shipped INTEGER DEFAULT 0,
    discount_shop REAL DEFAULT 0,
    discount_shopee REAL DEFAULT 0,
    discount_combo REAL DEFAULT 0,
    shipping_return_fee REAL DEFAULT 0,
    shipping_status TEXT DEFAULT '',
    shipping_carrier TEXT DEFAULT '',
    tracking_number TEXT DEFAULT '',
    customer_name TEXT DEFAULT '',
    buyer_id TEXT DEFAULT '',
    buyer_username TEXT DEFAULT '',
    payment_method TEXT DEFAULT '',
    payment_method_source TEXT DEFAULT '',
    customer_note TEXT DEFAULT '',
    customer_note_source TEXT DEFAULT '',
    oms_status TEXT DEFAULT 'PENDING',
    source_mode TEXT DEFAULT '',
    source_detail TEXT DEFAULT '',
    source_updated_at TEXT DEFAULT '',
    oms_updated_at TEXT DEFAULT '',
    last_status_sync_at TEXT DEFAULT '',
    last_status_sync_status TEXT DEFAULT '',
    payment_time TEXT DEFAULT '',
    created_at TEXT DEFAULT '',
    updated_at TEXT DEFAULT ''
  );

  CREATE TABLE order_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_id TEXT NOT NULL,
    sku TEXT DEFAULT '',
    product_name TEXT DEFAULT '',
    variation_name TEXT DEFAULT '',
    qty INTEGER DEFAULT 1,
    price REAL DEFAULT 0,
    cost_real REAL DEFAULT 0,
    cost_invoice REAL DEFAULT 0,
    revenue_line REAL DEFAULT 0,
    image_url TEXT DEFAULT '',
    raw_item_data TEXT DEFAULT '{}'
  );

  CREATE TABLE products (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    sku TEXT UNIQUE NOT NULL,
    product_name TEXT DEFAULT '',
    image_url TEXT DEFAULT '',
    cost_invoice REAL DEFAULT 0,
    cost_real REAL DEFAULT 0,
    stock INTEGER DEFAULT 0,
    stock_main INTEGER DEFAULT 0,
    stock_sub INTEGER DEFAULT 0,
    is_combo INTEGER DEFAULT 0,
    combo_items TEXT DEFAULT '[]'
  );

  CREATE TABLE order_fee_details (
    order_id TEXT PRIMARY KEY,
    platform TEXT,
    shop TEXT,
    source TEXT,
    fee_commission REAL DEFAULT 0,
    fee_payment REAL DEFAULT 0,
    fee_service REAL DEFAULT 0,
    fee_affiliate REAL DEFAULT 0,
    fee_piship REAL DEFAULT 0,
    fee_handling REAL DEFAULT 0,
    fee_ads REAL DEFAULT 0,
    fee_shipping REAL DEFAULT 0,
    tax_vat REAL DEFAULT 0,
    tax_pit REAL DEFAULT 0,
    total_fees REAL DEFAULT 0,
    settlement REAL DEFAULT 0,
    raw_data TEXT,
    updated_at TEXT DEFAULT ''
  );

  CREATE TABLE order_tracking_core (
    order_id TEXT PRIMARY KEY,
    platform TEXT DEFAULT '',
    shop TEXT DEFAULT '',
    tracking_number TEXT DEFAULT '',
    logistics_provider TEXT DEFAULT '',
    tracking_status_core TEXT DEFAULT '',
    tracking_events TEXT DEFAULT '[]',
    tracking_source TEXT DEFAULT '',
    last_tracking_sync_at TEXT DEFAULT '',
    last_tracking_error TEXT DEFAULT '',
    raw_data TEXT DEFAULT '{}'
  );

  CREATE TABLE shops (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    shop_name TEXT,
    platform TEXT,
    user_name TEXT,
    api_shop_id TEXT,
    api_partner_id TEXT,
    api_partner_key TEXT,
    access_token TEXT,
    refresh_token TEXT
  );

  CREATE TABLE marketplace_return_reverse_ledger (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    platform TEXT,
    order_id TEXT,
    effective_refund_amount REAL DEFAULT 0,
    is_finance_closed INTEGER DEFAULT 0,
    ledger_kind TEXT DEFAULT '',
    return_status TEXT DEFAULT ''
  );

  -- Existing indexes from past migrations
  CREATE INDEX IF NOT EXISTS idx_orders_v2_oms_updated_order_id ON orders_v2(oms_updated_at, order_id);
  CREATE INDEX IF NOT EXISTS idx_orders_v2_status_sync_oms ON orders_v2(platform, shop, oms_updated_at, last_status_sync_at, order_id);
  CREATE INDEX IF NOT EXISTS idx_orders_v2_status_sync_order_date ON orders_v2(platform, shop, order_date, last_status_sync_at, order_id);
`)

// Seed representative dataset
console.log('Seeding 5000 orders, 1000 products, 10000 order items...')
const insertProduct = db.prepare(`INSERT INTO products (sku, product_name, cost_invoice, cost_real, is_combo, combo_items) VALUES (?, ?, ?, ?, ?, ?)`)
const insertOrder = db.prepare(`
  INSERT INTO orders_v2 (order_id, platform, shop, order_date, order_type, oms_status, shipping_status, revenue, cost_real, customer_name, tracking_number)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
`)
const insertItem = db.prepare(`
  INSERT INTO order_items (order_id, sku, product_name, qty, price, cost_real)
  VALUES (?, ?, ?, ?, ?, ?)
`)

const platforms = ['shopee', 'lazada', 'tiktok']
const shops = ['HuyVanOfficial', 'HuyVanStore']
const omsStatuses = ['PENDING', 'SHIPPED', 'COMPLETED', 'CANCELLED', 'RETURN']
const shipStatuses = ['READY_TO_SHIP', 'LOGISTICS_REQUEST_CREATED', 'SHIPPED', 'DELIVERED', 'CANCELLED']

for (let i = 1; i <= 1000; i++) {
  const isCombo = i > 900 ? 1 : 0
  const combo = isCombo ? JSON.stringify([{ sku: `SKU-${i - 800}`, qty: 2 }]) : '[]'
  insertProduct.run(`SKU-${i}`, `Product ${i}`, 50000, 45000, isCombo, combo)
}

for (let i = 1; i <= 5000; i++) {
  const plt = platforms[i % platforms.length]
  const shp = shops[i % shops.length]
  const oms = omsStatuses[i % omsStatuses.length]
  const ship = shipStatuses[i % shipStatuses.length]
  const date = `2026-10-${String((i % 23) + 1).padStart(2, '0')} 12:00:00`
  const orderId = `ORD-${i}`
  insertOrder.run(orderId, plt, shp, date, 'normal', oms, ship, 150000, 90000, `Customer ${i}`, `TRK-${i}`)
  
  insertItem.run(orderId, `SKU-${(i % 1000) + 1}`, `Product Item 1`, 1, 100000, 45000)
  if (i % 2 === 0) {
    insertItem.run(orderId, `SKU-${((i + 1) % 1000) + 1}`, `Product Item 2`, 1, 50000, 45000)
  }
}

console.log('Seeding complete. Analyzing Top 20 query plans...')

const queries = [
  {
    id: 'Q01',
    label: 'OMS List: Status + Date filter (getOrdersUnsafe)',
    sql: `SELECT o.id, o.order_id, o.revenue, o.customer_name FROM orders_v2 o WHERE o.oms_status = 'PENDING' AND o.order_date >= '2026-10-01' ORDER BY o.order_date DESC, o.order_id DESC LIMIT 50 OFFSET 0`,
    frequencyPerDay: 3000,
    shopScope: 'global'
  },
  {
    id: 'Q02',
    label: 'OMS List: Shop + Status + Date filter',
    sql: `SELECT o.id, o.order_id, o.revenue FROM orders_v2 o WHERE o.shop = 'HuyVanOfficial' AND o.oms_status = 'PENDING' AND o.order_date >= '2026-10-01' ORDER BY o.order_date DESC, o.order_id DESC LIMIT 50 OFFSET 0`,
    frequencyPerDay: 2500,
    shopScope: 'shop-scoped'
  },
  {
    id: 'Q03',
    label: 'OMS List: Shipping status tab (READY_TO_SHIP)',
    sql: `SELECT o.id, o.order_id FROM orders_v2 o WHERE o.shipping_status IN ('READY_TO_SHIP') AND o.oms_status = 'PENDING' ORDER BY o.order_date DESC LIMIT 50`,
    frequencyPerDay: 2000,
    shopScope: 'global'
  },
  {
    id: 'Q04',
    label: 'OMS Search by order_id or tracking',
    sql: `SELECT o.id, o.order_id, o.tracking_number FROM orders_v2 o WHERE o.order_id LIKE '%ORD-100%' OR o.tracking_number LIKE '%TRK-100%' LIMIT 50`,
    frequencyPerDay: 800,
    shopScope: 'global'
  },
  {
    id: 'Q05',
    label: 'OMS Pagination COUNT(*) on filtered orders',
    sql: `SELECT COUNT(*) AS total FROM orders_v2 o WHERE o.oms_status = 'PENDING' AND o.order_date >= '2026-10-01'`,
    frequencyPerDay: 3000,
    shopScope: 'global'
  },
  {
    id: 'Q06',
    label: 'OMS Items batch lookup by order_ids',
    sql: `SELECT order_id, sku, product_name, qty, price FROM order_items WHERE order_id IN ('ORD-1', 'ORD-2', 'ORD-3', 'ORD-4', 'ORD-5')`,
    frequencyPerDay: 3000,
    shopScope: 'order-scoped'
  },
  {
    id: 'Q07',
    label: 'Tracking Core batch lookup by order_ids',
    sql: `SELECT order_id, tracking_number, logistics_provider, tracking_status_core FROM order_tracking_core WHERE order_id IN ('ORD-1', 'ORD-2', 'ORD-3')`,
    frequencyPerDay: 3000,
    shopScope: 'order-scoped'
  },
  {
    id: 'Q08',
    label: 'Import Orders: Unbounded products scan',
    sql: `SELECT sku, product_name, image_url, cost_invoice, cost_real, stock, stock_main, stock_sub, is_combo, combo_items FROM products`,
    frequencyPerDay: 1200,
    shopScope: 'global'
  },
  {
    id: 'Q09',
    label: 'Import Orders: Load existing workflow rows',
    sql: `SELECT order_id, oms_status, shipping_status, revenue, cost_invoice, cost_real, fee_platform FROM orders_v2 WHERE order_id IN ('ORD-1', 'ORD-2', 'ORD-3', 'ORD-4', 'ORD-5')`,
    frequencyPerDay: 1200,
    shopScope: 'order-scoped'
  },
  {
    id: 'Q10',
    label: 'Import Orders: Load existing order items for dedupe',
    sql: `SELECT order_id, sku, product_name, variation_name, qty, price, cost_real, cost_invoice, revenue_line, image_url FROM order_items WHERE order_id IN ('ORD-1', 'ORD-2', 'ORD-3')`,
    frequencyPerDay: 1200,
    shopScope: 'order-scoped'
  },
  {
    id: 'Q11',
    label: 'Import Orders: Targeted SKU resolution lookup',
    sql: `SELECT sku, product_name, cost_real, cost_invoice, is_combo, combo_items FROM products WHERE sku IN ('SKU-1', 'SKU-2', 'SKU-3')`,
    frequencyPerDay: 1200,
    shopScope: 'sku-scoped'
  },
  {
    id: 'Q12',
    label: 'Import Orders: UPSERT orders_v2 row',
    sql: `INSERT INTO orders_v2 (order_id, platform, shop, order_date, revenue) VALUES ('ORD-9999', 'shopee', 'HuyVanOfficial', '2026-10-23', 100000) ON CONFLICT(order_id) DO UPDATE SET revenue = excluded.revenue`,
    frequencyPerDay: 1500,
    shopScope: 'order-scoped'
  },
  {
    id: 'Q13',
    label: 'Import Orders: Batch delete order items before reinsert',
    sql: `DELETE FROM order_items WHERE order_id IN ('ORD-1', 'ORD-2')`,
    frequencyPerDay: 1500,
    shopScope: 'order-scoped'
  },
  {
    id: 'Q14',
    label: 'Badges: Count by oms_status & shipping_status',
    sql: `SELECT oms_status, shipping_status, COUNT(*) as c FROM orders_v2 o WHERE o.shop = 'HuyVanOfficial' GROUP BY oms_status, shipping_status`,
    frequencyPerDay: 2000,
    shopScope: 'shop-scoped'
  },
  {
    id: 'Q15',
    label: 'Badges: Count by order_type',
    sql: `SELECT order_type, COUNT(*) as c FROM orders_v2 o WHERE o.shop = 'HuyVanOfficial' GROUP BY order_type`,
    frequencyPerDay: 2000,
    shopScope: 'shop-scoped'
  },
  {
    id: 'Q16',
    label: 'Badges: Count by platform',
    sql: `SELECT platform, COUNT(*) as c FROM orders_v2 o WHERE o.shop = 'HuyVanOfficial' GROUP BY platform`,
    frequencyPerDay: 2000,
    shopScope: 'shop-scoped'
  },
  {
    id: 'Q17',
    label: 'Badges: Fetch full status rows for memory categorization',
    sql: `SELECT o.order_id, o.order_date, o.order_type, o.oms_status, o.shipping_status FROM orders_v2 o WHERE o.shop = 'HuyVanOfficial'`,
    frequencyPerDay: 2000,
    shopScope: 'shop-scoped'
  },
  {
    id: 'Q18',
    label: 'Shops API: Distinct shops scan from orders_v2',
    sql: `SELECT DISTINCT TRIM(shop) AS shop_name, LOWER(TRIM(platform)) AS platform FROM orders_v2 WHERE shop IS NOT NULL AND TRIM(shop) != ''`,
    frequencyPerDay: 2500,
    shopScope: 'global'
  },
  {
    id: 'Q19',
    label: 'Dashboard: Revenue & Profit aggregation with returns',
    sql: `SELECT COUNT(DISTINCT o.order_id) AS total_orders, SUM(o.revenue) AS total_revenue, SUM(o.cost_real) AS total_cost_real, SUM(o.profit_real) AS total_profit_real FROM orders_v2 o WHERE o.order_date >= '2026-10-01'`,
    frequencyPerDay: 1500,
    shopScope: 'global'
  },
  {
    id: 'Q20',
    label: 'Dashboard: Fee bucket & breakdown aggregation',
    sql: `SELECT COUNT(DISTINCT o.order_id) AS success_orders, SUM(CASE WHEN o.order_type='normal' THEN o.revenue ELSE 0 END) AS revenue_normal FROM orders_v2 o WHERE o.order_date >= '2026-10-01'`,
    frequencyPerDay: 1500,
    shopScope: 'global'
  }
]

const results = []
const plans = []

for (const q of queries) {
  let explainText = 'N/A'
  let planType = 'SCAN'
  try {
    const explainStmt = db.prepare(`EXPLAIN QUERY PLAN ${q.sql}`)
    const explainRows = explainStmt.all()
    explainText = explainRows.map(r => r.detail).join(' | ')
    if (explainText.includes('SCAN TABLE')) {
      planType = 'FULL_SCAN'
    } else if (explainText.includes('SEARCH TABLE USING INDEX') || explainText.includes('SEARCH TABLE USING COVERING INDEX') || explainText.includes('SEARCH orders_v2 USING PRIMARY KEY')) {
      planType = 'INDEX_SEEK'
    } else {
      planType = 'SCAN_PARTIAL'
    }
  } catch (err) {
    explainText = `Error: ${err.message}`
  }

  // Calculate rows_read and rows_written estimate based on table sizes
  let rowsReadPerCall = 0
  let rowsWrittenPerCall = 0

  if (q.id === 'Q01' || q.id === 'Q02' || q.id === 'Q03' || q.id === 'Q05' || q.id === 'Q14' || q.id === 'Q15' || q.id === 'Q16' || q.id === 'Q17' || q.id === 'Q18' || q.id === 'Q19' || q.id === 'Q20') {
    // Queries scanning orders_v2
    rowsReadPerCall = planType === 'FULL_SCAN' ? 5000 : (planType === 'INDEX_SEEK' ? 50 : 2500)
  } else if (q.id === 'Q04') {
    rowsReadPerCall = 5000 // LIKE wildcard
  } else if (q.id === 'Q08') {
    rowsReadPerCall = 1000 // products table size
  } else if (q.id === 'Q06') {
    rowsReadPerCall = 10000 // order_items table scan if no index
  } else if (q.id === 'Q07') {
    rowsReadPerCall = 10 // small table or index
  } else if (q.id === 'Q09' || q.id === 'Q10' || q.id === 'Q11') {
    rowsReadPerCall = 5 // indexed IN (...)
  } else if (q.id === 'Q12') {
    rowsWrittenPerCall = 1
    rowsReadPerCall = 1
  } else if (q.id === 'Q13') {
    rowsWrittenPerCall = 4
    rowsReadPerCall = 4
  }

  const dailyRowsRead = rowsReadPerCall * q.frequencyPerDay
  const dailyRowsWritten = rowsWrittenPerCall * q.frequencyPerDay

  results.push({
    id: q.id,
    label: q.label,
    planType,
    explain: explainText,
    frequencyPerDay: q.frequencyPerDay,
    rowsReadPerCall,
    rowsWrittenPerCall,
    dailyRowsRead,
    dailyRowsWritten,
    shopScope: q.shopScope
  })

  plans.push(`### [${q.id}] ${q.label}
- **SQL:** \`${q.sql}\`
- **Tần suất ước tính:** ${q.frequencyPerDay.toLocaleString()} calls/ngày
- **Kế hoạch hiện tại:** \`${explainText}\`
- **Phân loại:** \`${planType}\`
- **Hàng đọc/lần:** ~${rowsReadPerCall.toLocaleString()} hàng | **Tổng đọc/ngày:** ~${dailyRowsRead.toLocaleString()} hàng
- **Hàng ghi/lần:** ~${rowsWrittenPerCall} hàng | **Tổng ghi/ngày:** ~${dailyRowsWritten.toLocaleString()} hàng
`)
}

// Sort by dailyRowsRead DESC
results.sort((a, b) => b.dailyRowsRead - a.dailyRowsRead)

// Generate CSV
const csvHeader = 'Rank,Query_ID,Query_Label,Plan_Type,Frequency_Per_Day,Rows_Read_Per_Call,Rows_Written_Per_Call,Daily_Rows_Read,Daily_Rows_Written,Shop_Scope,EXPLAIN_Plan\n'
const csvRows = results.map((r, idx) => {
  return `${idx + 1},"${r.id}","${r.label}","${r.planType}",${r.frequencyPerDay},${r.rowsReadPerCall},${r.rowsWrittenPerCall},${r.dailyRowsRead},${r.dailyRowsWritten},"${r.shopScope}","${r.explain.replace(/"/g, '""')}"`
}).join('\n')

const outDir = 'E:\\ShopHuyVan\\output\\evidence\\agy-handoff'
fs.mkdirSync(outDir, { recursive: true })

const csvPath = path.join(outDir, 'D1_TOP20_QUERY_COST.csv')
fs.writeFileSync(csvPath, csvHeader + csvRows, 'utf8')
console.log(`Saved CSV to: ${csvPath}`)

const mdPath = path.join(outDir, 'D1_HOTSPOT_SQL_PLANS.md')
const mdContent = `# BÁO CÁO PHÂN TÍCH EXPLAIN QUERY PLAN & TOP 20 QUERY HOTSPOTS D1 (BASELINE)

- **Ngày thực hiện:** 2026-10-23
- **Checkpoint:** CP00 (Baseline & Query Hotspot Audit)
- **Tài khoản Cloudflare:** \`efe50fab1dd644088d681fb14a4838ae\` (ShopHuyVan Analytics)
- **Database ID:** \`43063e62-f7f6-441a-80f9-c9d154ce75c2\` (\`huyvan-analytics-db-cleanrepack-20260705\`)
- **D1 Free Quota Limit:** 5.000.000 rows read/ngày | 100.000 rows written/ngày | 50 queries/request

---

## 1. TỔNG QUAN XẾP HẠNG TIÊU TỤ ROWS READ THEO NGÀY

${results.map((r, idx) => `${idx + 1}. **[${r.id}]** ${r.label}: **${r.dailyRowsRead.toLocaleString()} rows read/ngày** (${r.planType})`).join('\n')}

---

## 2. CHI TIẾT KẾ HOẠCH TRUY VẤN (EXPLAIN QUERY PLAN TỪNG QUERY)

${plans.join('\n---\n\n')}
`
fs.writeFileSync(mdPath, mdContent, 'utf8')
console.log(`Saved Markdown to: ${mdPath}`)
