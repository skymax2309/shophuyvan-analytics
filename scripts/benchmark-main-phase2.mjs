import { DatabaseSync } from 'node:sqlite'
import { performance } from 'node:perf_hooks'

const db = new DatabaseSync(':memory:')
db.exec(`
PRAGMA journal_mode=MEMORY;
CREATE TABLE orders_v2 (
  order_id TEXT PRIMARY KEY, platform TEXT, shop TEXT, order_date TEXT, oms_updated_at TEXT,
  oms_status TEXT, shipping_status TEXT, last_status_sync_at TEXT,
  buyer_id TEXT, buyer_username TEXT, customer_name TEXT
);
CREATE INDEX idx_orders_v2_status_sync_oms ON orders_v2(platform, shop, oms_updated_at, last_status_sync_at, order_id);
CREATE INDEX idx_orders_v2_status_sync_order_date ON orders_v2(platform, shop, order_date, last_status_sync_at, order_id);
CREATE INDEX idx_orders_v2_conv_buyer_id ON orders_v2(LOWER(platform), shop, buyer_id, order_date DESC, order_id DESC);
CREATE INDEX idx_orders_v2_conv_buyer_username ON orders_v2(LOWER(platform), shop, buyer_username, order_date DESC, order_id DESC);
CREATE INDEX idx_orders_v2_conv_customer_name ON orders_v2(LOWER(platform), shop, customer_name, order_date DESC, order_id DESC);
CREATE TABLE product_variations (
  id INTEGER PRIMARY KEY, map_status TEXT, platform TEXT, shop TEXT, platform_sku TEXT,
  internal_sku TEXT, mapped_items TEXT, image_url TEXT, variation_name TEXT, product_name TEXT,
  platform_item_id TEXT, updated_at TEXT
);
CREATE INDEX idx_product_variations_resolution_sku ON product_variations(map_status, platform, shop, platform_sku);
CREATE INDEX idx_product_variations_resolution_variation_name ON product_variations(map_status, platform, shop, variation_name);
CREATE INDEX idx_product_variations_resolution_product_name ON product_variations(map_status, platform, shop, product_name);
CREATE TABLE marketplace_product_catalog_snapshots (
  platform TEXT NOT NULL, shop TEXT NOT NULL, platform_item_id TEXT NOT NULL,
  product_name TEXT, sale_count INTEGER, comment_count INTEGER, rating_star REAL,
  UNIQUE(platform, shop, platform_item_id)
);
`)

const pad = n => String(n).padStart(2, '0')
const timeText = i => `2026-09-${pad(1 + (i % 5))} ${pad(i % 24)}:${pad(i % 60)}:00`
let tx = db.prepare(`INSERT INTO orders_v2 VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
db.exec('BEGIN')
for (let i = 0; i < 10000; i++) {
  const shop = i % 2 ? 'shop-a' : 'shop-b'
  const customer = i % 250 === 0 ? 'buyer-target' : `buyer-${i}`
  tx.run(`ORD-${i}`, 'shopee', shop, timeText(i), timeText(i), i % 7 === 0 ? 'COMPLETED' : 'SHIPPING', i % 5 === 0 ? 'SHIPPED' : 'LOGISTICS_PACKAGED', i % 3 ? timeText(i - 1) : '', customer, customer, customer)
}
db.exec('COMMIT')

const insVar = db.prepare(`INSERT INTO product_variations VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`)
const insSnap = db.prepare(`INSERT INTO marketplace_product_catalog_snapshots VALUES (?,?,?,?,?,?,?)`)
db.exec('BEGIN')
for (let i = 0; i < 50000; i++) {
  const shop = i % 2 ? 'shop-a' : 'shop-b'
  const sku = `SKU-${i}`
  const item = `ITEM-${Math.floor(i / 2)}`
  insVar.run(i + 1, 'MAPPED', 'shopee', shop, sku, `INT-${i}`, '[]', '', `VAR-${i}`, `PRODUCT-${i}`, item, timeText(i))
  if (i < 25000) insSnap.run('shopee', shop, item, `PRODUCT-${i}`, i, i % 20, 4.5)
}
db.exec('COMMIT')

const cutoff = '2026-09-01 00:00:00'
const oldStatus = db.prepare(`
SELECT order_id FROM orders_v2
WHERE LOWER(COALESCE(platform,''))=? AND LOWER(TRIM(COALESCE(shop,''))) IN (?)
AND datetime(COALESCE(NULLIF(oms_updated_at,''),order_date)) >= datetime(?)
AND (COALESCE(oms_status,'') IN ('PENDING','SHIPPING','SHIPPED','RETURN') OR COALESCE(shipping_status,'') IN ('LOGISTICS_PACKAGED','SHIPPED'))
ORDER BY CASE WHEN COALESCE(last_status_sync_at,'')='' THEN 0 ELSE 1 END,
 datetime(COALESCE(NULLIF(last_status_sync_at,''),'1970-01-01')) ASC,
 datetime(COALESCE(NULLIF(oms_updated_at,''),order_date)) DESC LIMIT 100`)
const newStatus = db.prepare(`
SELECT order_id FROM orders_v2
WHERE platform=? AND shop IN (?)
AND (oms_updated_at >= ? OR ((oms_updated_at IS NULL OR oms_updated_at='') AND order_date >= ?))
AND (oms_status IN ('PENDING','SHIPPING','SHIPPED','RETURN') OR shipping_status IN ('LOGISTICS_PACKAGED','SHIPPED'))
ORDER BY CASE WHEN last_status_sync_at IS NULL OR last_status_sync_at='' THEN 0 ELSE 1 END,
 last_status_sync_at ASC, oms_updated_at DESC, order_date DESC LIMIT 100`)

const oldCustomer = db.prepare(`SELECT * FROM orders_v2 WHERE LOWER(platform)=? AND shop IN (?) AND (buyer_id=? OR buyer_username=? OR customer_name=?) ORDER BY datetime(COALESCE(order_date,oms_updated_at,'1970-01-01')) DESC, order_id DESC LIMIT 5`)
const newCustomer = [
  db.prepare(`SELECT * FROM orders_v2 WHERE LOWER(platform)=? AND shop IN (?) AND buyer_id=? ORDER BY order_date DESC, order_id DESC LIMIT 5`),
  db.prepare(`SELECT * FROM orders_v2 WHERE LOWER(platform)=? AND shop IN (?) AND buyer_username=? ORDER BY order_date DESC, order_id DESC LIMIT 5`),
  db.prepare(`SELECT * FROM orders_v2 WHERE LOWER(platform)=? AND shop IN (?) AND customer_name=? ORDER BY order_date DESC, order_id DESC LIMIT 5`)
]

const oldMap = db.prepare(`SELECT platform,shop,platform_sku,internal_sku,mapped_items,image_url,variation_name,product_name FROM product_variations WHERE map_status='MAPPED'`)
const newMap = db.prepare(`SELECT platform,shop,platform_sku,internal_sku,mapped_items,image_url,variation_name,product_name FROM product_variations WHERE map_status='MAPPED' AND platform=? AND shop=? AND (platform_sku IN (?) OR variation_name IN (?) OR product_name IN (?))`)

const oldCatalog = db.prepare(`SELECT v.id, cms.sale_count FROM product_variations v LEFT JOIN (SELECT LOWER(COALESCE(platform,'')) metric_platform, platform_item_id, MAX(sale_count) sale_count FROM marketplace_product_catalog_snapshots WHERE COALESCE(platform_item_id,'')!='' GROUP BY LOWER(COALESCE(platform,'')), platform_item_id) cms ON cms.metric_platform=LOWER(COALESCE(v.platform,'')) AND COALESCE(cms.platform_item_id,'')=COALESCE(v.platform_item_id,'') WHERE v.platform='shopee' LIMIT 500`)
const newCatalog = db.prepare(`SELECT v.id, cms.sale_count FROM product_variations v LEFT JOIN marketplace_product_catalog_snapshots cms ON cms.platform=v.platform AND cms.shop=v.shop AND cms.platform_item_id=v.platform_item_id WHERE v.platform='shopee' LIMIT 500`)

function bench(name, fn, rounds = 20) {
  const values = []
  for (let i = 0; i < rounds; i++) {
    const t0 = performance.now(); fn(); values.push(performance.now() - t0)
  }
  values.sort((a,b)=>a-b)
  const median = values[Math.floor(values.length/2)]
  const p95 = values[Math.floor(values.length*0.95)]
  console.log(`${name} median_ms=${median.toFixed(3)} p95_ms=${p95.toFixed(3)}`)
}

bench('status.old', () => oldStatus.all('shopee','shop-a',cutoff))
bench('status.new', () => newStatus.all('shopee','shop-a',cutoff,cutoff))
bench('customer.old', () => oldCustomer.all('shopee','shop-a','buyer-target','buyer-target','buyer-target'))
bench('customer.new', () => newCustomer.flatMap(q => q.all('shopee','shop-a','buyer-target')))
bench('variation_map.old', () => oldMap.all(), 8)
bench('variation_map.new', () => newMap.all('shopee','shop-a','SKU-100','SKU-100','SKU-100'), 20)
bench('catalog.old', () => oldCatalog.all(), 8)
bench('catalog.new', () => newCatalog.all(), 20)

for (const [name, sql, params] of [
  ['status.new', `EXPLAIN QUERY PLAN ${newStatus.sourceSQL || ''}`, []]
]) void name, void sql, void params

console.log('PLAN status.new')
console.log(db.prepare(`EXPLAIN QUERY PLAN SELECT order_id FROM orders_v2 WHERE platform='shopee' AND shop='shop-a' AND oms_updated_at >= '${cutoff}' ORDER BY oms_updated_at DESC LIMIT 100`).all())
console.log('PLAN variation_map.new')
console.log(db.prepare(`EXPLAIN QUERY PLAN SELECT platform_sku FROM product_variations WHERE map_status='MAPPED' AND platform='shopee' AND shop='shop-a' AND platform_sku='SKU-100'`).all())
console.log('PLAN catalog.new')
console.log(db.prepare(`EXPLAIN QUERY PLAN SELECT v.id FROM product_variations v LEFT JOIN marketplace_product_catalog_snapshots cms ON cms.platform=v.platform AND cms.shop=v.shop AND cms.platform_item_id=v.platform_item_id WHERE v.platform='shopee' LIMIT 500`).all())
