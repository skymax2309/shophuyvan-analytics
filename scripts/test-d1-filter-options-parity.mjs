import { DatabaseSync } from 'node:sqlite'
import assert from 'node:assert'
import { actualCarrierSql } from '../apps/worker-api/src/routes/orders/cost-resolution.js'

console.log('--- TESTING FILTER OPTIONS OPTIMIZATION & PARITY ---')

const db = new DatabaseSync(':memory:')
db.exec(`
PRAGMA journal_mode=MEMORY;

CREATE TABLE orders_v2 (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id TEXT NOT NULL UNIQUE,
  platform TEXT DEFAULT '',
  shop TEXT DEFAULT '',
  order_date TEXT DEFAULT '',
  order_type TEXT DEFAULT 'normal',
  shipping_carrier TEXT DEFAULT '',
  tracking_number TEXT DEFAULT '',
  oms_status TEXT DEFAULT 'PENDING',
  shipping_status TEXT DEFAULT '',
  oms_updated_at TEXT DEFAULT '',
  source_mode TEXT DEFAULT 'manual_reference',
  source_detail TEXT DEFAULT '',
  source_updated_at TEXT DEFAULT '',
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE INDEX idx_orders_v2_platform_shop_order_date ON orders_v2(platform, shop, order_date);
CREATE INDEX idx_orders_v2_platform_shop_oms_status ON orders_v2(platform, shop, oms_status);
CREATE INDEX idx_orders_v2_platform_shop_source_updated ON orders_v2(platform, shop, source_updated_at);

CREATE TABLE shops (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  shop_name TEXT NOT NULL,
  platform TEXT NOT NULL,
  user_name TEXT,
  api_shop_id TEXT,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
`)

const carriers = ['SPX Express', 'SPX trong ngày', 'J&T Express', 'ghn', 'Giao Hàng Nhanh', 'ghtk', 'LEX VN', 'Viettel Post', 'BEST Express', 'AhaMove', '']
const platforms = ['shopee', 'lazada', 'tiktok']
const shopsList = ['Shop Chi Huy', 'Shop Huy Van', 'Shop Van Chi', 'Shop Demo', 'Shop Offline NonAPI']

for (const p of platforms) {
  for (const s of shopsList) {
    if (s !== 'Shop Offline NonAPI') {
      db.prepare(`INSERT INTO shops (shop_name, platform) VALUES (?, ?)`).run(s, p)
    }
  }
}

const insOrder = db.prepare(`
  INSERT INTO orders_v2 (order_id, platform, shop, order_date, shipping_carrier, tracking_number, oms_status, shipping_status, oms_updated_at, source_mode, source_updated_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
`)

db.exec('BEGIN')
for (let i = 1; i <= 20000; i++) {
  const p = platforms[i % platforms.length]
  const s = shopsList[i % shopsList.length]
  const c = carriers[i % carriers.length]
  const trk = c ? `TRK${i}` : (i % 2 === 0 ? `SPX${i}VN` : `JNT${i}VN`)
  const status = i % 5 === 0 ? 'SHIPPING' : 'PENDING'
  const dateStr = `2026-10-${String((i % 28) + 1).padStart(2, '0')} 12:00:00`
  const orderId = `ORD-${i}`
  const mode = i % 3 === 0 ? 'api_sync' : (i % 2 === 0 ? 'import_file_sync' : 'manual_reference')
  insOrder.run(orderId, p, s, dateStr, c, trk, status, 'LOGISTICS_PACKAGED', dateStr, mode, dateStr)
}
db.exec('COMMIT')

// Baseline implementation
function runBaselineFilterOptions(platform = '', shop = '') {
  const shopConds = ["o.shop IS NOT NULL", "TRIM(o.shop) != ''"]
  const shopParams = []
  const carrierConds = ["1=1"]
  const carrierParams = []

  if (platform) {
    shopConds.push(`LOWER(o.platform) = ?`)
    shopParams.push(platform)
    carrierConds.push(`LOWER(o.platform) = ?`)
    carrierParams.push(platform)
  }
  if (shop) {
    carrierConds.push(`LOWER(TRIM(o.shop)) = LOWER(TRIM(?))`)
    carrierParams.push(shop)
  }

  const carrierExpr = actualCarrierSql('o')
  const t0 = performance.now()
  const shopRows = db.prepare(`
    SELECT DISTINCT TRIM(o.shop) AS shop
    FROM orders_v2 o
    WHERE ${shopConds.join(' AND ')}
    ORDER BY shop COLLATE NOCASE
    LIMIT 500
  `).all(...shopParams)

  const carrierRows = db.prepare(`
    SELECT DISTINCT ${carrierExpr} AS carrier
    FROM orders_v2 o
    WHERE ${carrierConds.join(' AND ')}
      AND ${carrierExpr} != ''
    ORDER BY carrier COLLATE NOCASE
    LIMIT 300
  `).all(...carrierParams)
  const duration = performance.now() - t0

  return {
    duration,
    shops: shopRows.map(r => r.shop).filter(Boolean),
    carriers: carrierRows.map(r => r.carrier).filter(Boolean)
  }
}

// Optimized implementation
function normalizeCarrierFromRow(rawCarrier = '', rawTracking = '') {
  let raw = String(rawCarrier || '').trim()
  let base = raw
  const commaIdx = base.indexOf(',')
  if (commaIdx >= 0) base = base.substring(0, commaIdx).trim()
  const lowerBase = base.toLowerCase()
  const tracking = String(rawTracking || '').trim().toUpperCase()

  if (lowerBase.includes('spx') && (lowerBase.includes('trong ngày') || lowerBase.includes('giao trong ngày'))) return 'SPX Express - Trong Ngày'
  if (lowerBase.includes('spx') && (lowerBase.includes('instant') || lowerBase.includes('hỏa tốc') || lowerBase.includes('hoa toc'))) return 'SPX Instant'
  if (lowerBase.includes('spx')) return 'SPX Express'
  if (lowerBase.includes('j&t') || lowerBase.includes('jnt')) return 'J&T Express'
  if (lowerBase.includes('giao hàng nhanh') || lowerBase === 'ghn') return 'Giao Hàng Nhanh'
  if (lowerBase.includes('giao hàng tiết kiệm') || lowerBase === 'ghtk') return 'Giao Hàng Tiết Kiệm'
  if (lowerBase.includes('best')) return 'BEST Express'
  if (lowerBase.includes('ahamove')) return 'AhaMove'
  if (lowerBase.includes('grab')) return 'GrabExpress'
  if (lowerBase.includes('bedelivery')) return 'BeDelivery'
  if (lowerBase.includes('lex') || lowerBase.includes('lazada express')) return 'LEX VN'
  if (lowerBase.includes('ninja')) return 'Ninja Van'
  if (lowerBase.includes('viettel')) return 'Viettel Post'
  if (['nhanh', 'standard'].includes(lowerBase)) return 'SPX Express - Nhanh'
  if (lowerBase.includes('trong ngày')) return 'SPX Express - Trong Ngày'
  if (lowerBase.includes('hỏa tốc') || lowerBase.includes('hoa toc') || lowerBase === 'instant') return 'SPX Instant'
  if (tracking.startsWith('SPX')) return 'SPX Express'
  if (tracking.startsWith('JNT') || tracking.startsWith('JT')) return 'J&T Express'
  if (tracking.startsWith('LMP') || tracking.startsWith('LEX')) return 'LEX VN'
  if (tracking.startsWith('BEST')) return 'BEST Express'
  if (tracking.startsWith('AHM')) return 'AhaMove'
  if (base !== '' && !['null', 'undefined', 'none', '-', '--', 'unknown', 'n/a', 'na', 'chua ro', 'chưa rõ'].includes(lowerBase) && !/[0-9]/.test(base)) {
    return base
  }
  return ''
}

function runOptimizedFilterOptions(platform = '', shop = '') {
  const normPlatform = (platform || '').trim().toLowerCase()
  const normShop = (shop || '').trim()

  const t0 = performance.now()
  // 1. Shops: read from shops table + orders_v2 distinct
  const shopConds = ["shop IS NOT NULL", "shop != ''"]
  const shopParams = []
  if (normPlatform) {
    shopConds.push("platform = ?")
    shopParams.push(normPlatform)
  }
  const dbShops = db.prepare(`
    SELECT DISTINCT TRIM(shop_name) AS shop FROM shops
    WHERE shop_name IS NOT NULL AND TRIM(shop_name) != ''
      AND (? = '' OR LOWER(platform) = ?)
  `).all(normPlatform, normPlatform)

  const orderShops = db.prepare(`
    SELECT DISTINCT shop FROM orders_v2
    WHERE ${shopConds.join(' AND ')}
    LIMIT 500
  `).all(...shopParams)

  const shopSet = new Set()
  for (const r of dbShops) if (r.shop) shopSet.add(r.shop)
  for (const r of orderShops) if (r.shop) shopSet.add(r.shop.trim())
  const finalShops = [...shopSet].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }))

  // 2. Carriers: query distinct raw carrier + empty-carrier tracking prefix
  const carrierConds = ["1=1"]
  const carrierParams = []
  if (normPlatform) {
    carrierConds.push("platform = ?")
    carrierParams.push(normPlatform)
  }
  if (normShop) {
    carrierConds.push("shop = ?")
    carrierParams.push(normShop)
  }
  const carrierWhere = carrierConds.join(' AND ')

  const rawCarriers = db.prepare(`
    SELECT DISTINCT shipping_carrier, '' AS tracking_prefix
    FROM orders_v2
    WHERE ${carrierWhere} AND shipping_carrier IS NOT NULL AND shipping_carrier != ''
    UNION
    SELECT '' AS shipping_carrier, UPPER(SUBSTR(tracking_number, 1, 4)) AS tracking_prefix
    FROM orders_v2
    WHERE ${carrierWhere} AND (shipping_carrier IS NULL OR shipping_carrier = '') AND tracking_number IS NOT NULL AND tracking_number != ''
    LIMIT 300
  `).all(...carrierParams, ...carrierParams)

  const carrierSet = new Set()
  for (const r of rawCarriers) {
    const norm = normalizeCarrierFromRow(r.shipping_carrier, r.tracking_prefix)
    if (norm) carrierSet.add(norm)
  }
  const finalCarriers = [...carrierSet].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }))
  const duration = performance.now() - t0

  return {
    duration,
    shops: finalShops,
    carriers: finalCarriers
  }
}

// Compare Baseline vs Optimized across combinations
const testCases = [
  { platform: '', shop: '' },
  { platform: 'shopee', shop: '' },
  { platform: 'lazada', shop: 'Shop Chi Huy' },
  { platform: 'tiktok', shop: 'Shop Offline NonAPI' }
]

for (const tc of testCases) {
  console.log(`\nTesting case: platform="${tc.platform}", shop="${tc.shop}"`)
  const base = runBaselineFilterOptions(tc.platform, tc.shop)
  const opt = runOptimizedFilterOptions(tc.platform, tc.shop)

  console.log(`  Baseline duration:  ${base.duration.toFixed(2)} ms`)
  console.log(`  Optimized duration: ${opt.duration.toFixed(2)} ms (speedup: ${(base.duration / opt.duration).toFixed(1)}x)`)

  // Verify Parity
  assert.deepStrictEqual(opt.shops, base.shops, 'Shop list mismatch!')
  assert.deepStrictEqual(opt.carriers, base.carriers, 'Carrier list mismatch!')
  console.log(`  PAYLOAD PARITY: 100% PASS (shops: ${opt.shops.length}, carriers: ${opt.carriers.length})`)
}

console.log('\nALL PARITY TESTS PASSED!')
