import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import {
  apiShopKeys,
  chooseShopeeWarehousePriceRows,
  currentShopeePrice,
  filterOfficialShopeeVariationRows
} from '../apps/worker-api/src/core/products/shopee-price-sync-core.js'

assert.equal(currentShopeePrice({ price: 18_000, discount_price: 14_000 }), 14_000, 'Giá hiện hành Shopee phải ưu tiên giá đang bán')
assert.equal(currentShopeePrice({ price: 18_000, discount_price: 0 }), 18_000, 'Không có khuyến mãi thì dùng giá gốc Shopee')
assert.equal(currentShopeePrice({ price: 0, discount_price: 0 }), 0, 'Giá 0 từ nguồn là dữ liệu thật')
assert.equal(currentShopeePrice({ price: null, discount_price: null }), null, 'Thiếu cả hai giá phải giữ null')

const selected = chooseShopeeWarehousePriceRows([
  { internal_sku: 'K154', shop: 'chihuy2309', price: 15_000, discount_price: 12_000, updated_at: '2026-07-27 08:00:00' },
  { internal_sku: 'K154', shop: 'chihuy1984', price: 15_000, discount_price: 14_000, updated_at: '2026-07-27 09:00:00' },
  { internal_sku: 'K268', shop: 'chihuy1984', price: 189_000, discount_price: 0, updated_at: '2026-07-27 09:00:00' },
  { internal_sku: '', shop: 'chihuy1984', price: 99_000, discount_price: 0, updated_at: '2026-07-27 09:00:00' }
])

assert.deepEqual(selected, [
  { sku: 'K154', sale_price: 14_000, shop: 'chihuy1984', synced_at: '2026-07-27 09:00:00' },
  { sku: 'K268', sale_price: 189_000, shop: 'chihuy1984', synced_at: '2026-07-27 09:00:00' }
], 'Mỗi SKU chỉ lấy giá Shopee mới nhất từ shop API và bỏ map không hợp lệ')

const activeShops = apiShopKeys([
  { platform: 'shopee', shop_name: 'chihuy1984', capability_mode: 'api_active', supports_product_sync: 1 },
  { platform: 'shopee', shop_name: 'phambich2312', capability_mode: 'api_needs_auth', supports_product_sync: 1 }
])
const guarded = filterOfficialShopeeVariationRows([
  { platform: 'shopee', shop: 'chihuy1984', internal_sku: 'K154', map_status: 'MAPPED', price: 15_000, discount_price: 14_000 },
  { platform: 'shopee', shop: 'khogiadungcona', internal_sku: 'K154', map_status: 'MAPPED', price: 18_000, discount_price: 12_000 },
  { platform: 'shopee', shop: 'chihuy1984', internal_sku: 'K268', map_status: 'UNMAPPED', price: 189_000, discount_price: 0 },
  { platform: 'shopee', shop: 'chihuy1984', internal_sku: 'K269', map_status: 'MAPPED', price: null, discount_price: 0 }
], activeShops)
assert.deepEqual(guarded.map((row) => row.internal_sku), ['K154'], 'Không được lấy map chưa xác nhận, shop không API, hoặc giá thiếu dữ liệu')

const deterministic = chooseShopeeWarehousePriceRows([
  { internal_sku: 'K154', shop: 'chihuy2309', platform_sku: 'B', price: 15_000, discount_price: 12_000, updated_at: '2026-07-27 09:00:00' },
  { internal_sku: 'K154', shop: 'chihuy1984', platform_sku: 'A', price: 15_000, discount_price: 14_000, updated_at: '2026-07-27 09:00:00' }
])
assert.equal(deterministic[0].shop, 'chihuy1984', 'Cùng thời điểm phải chọn shop theo thứ tự cố định, không phụ thuộc thứ tự dữ liệu')

const syncRouteSource = await fs.readFile(new URL('../apps/worker-api/src/routes/api-sync/shopee/products/sync.js', import.meta.url), 'utf8')
assert.match(syncRouteSource, /syncShopeePricesIntoWarehouse/, 'Sau khi sync variation phải gọi Core đồng bộ giá Shopee')
assert.match(syncRouteSource, /warehouse_prices_updated/, 'API sync phải trả số SKU giá đã ghi về Kho')

console.log('shopee price sync core: ok')
