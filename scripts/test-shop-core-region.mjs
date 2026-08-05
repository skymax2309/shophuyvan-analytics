import assert from 'node:assert/strict';
import { buildShopConnectionAction, normalizeShopRegion } from '../apps/worker-api/src/core/shared-data/shop-core-data.js';

assert.equal(normalizeShopRegion('VN'), 'domestic');
assert.equal(normalizeShopRegion('Việt Nam'), 'domestic');
assert.equal(normalizeShopRegion('international'), 'international');
assert.equal(normalizeShopRegion(''), '');
assert.equal(normalizeShopRegion(null), '');
assert.equal(normalizeShopRegion('unknown-market'), '');

const shopeeConnect = buildShopConnectionAction({
  platform: 'shopee', shop_name: 'Shop Huy Vân', capability_mode: 'api_needs_auth', has_partner_key: 1
}, { connectionOrigin: 'https://huyvan-worker-api.nghiemchihuy.workers.dev' });
assert.equal(shopeeConnect.connection_label, 'Kết nối API');
assert.match(shopeeConnect.connect_url, /\/api\/auth\/shopee\/url\?shop=Shop%20Huy%20V%C3%A2n$/);

const lazadaConnect = buildShopConnectionAction({
  platform: 'lazada', shop_name: 'kinhdoanhonlinegiasoc@gmail.com', capability_mode: 'api_needs_auth'
}, { connectionOrigin: 'https://huyvan-worker-api.nghiemchihuy.workers.dev' });
assert.equal(lazadaConnect.connect_url, 'https://huyvan-worker-api.nghiemchihuy.workers.dev/api/auth/lazada/url');

assert.equal(buildShopConnectionAction({ platform: 'tiktok', capability_mode: 'manual_reference' }).connection_label, 'Chưa hỗ trợ API');
assert.equal(buildShopConnectionAction({ platform: 'shopee', capability_mode: 'api_active' }).connection_label, 'Đã kết nối');

console.log('Shop Core region normalization checks passed.');
