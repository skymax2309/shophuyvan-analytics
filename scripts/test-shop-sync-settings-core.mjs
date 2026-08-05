import assert from 'node:assert/strict';
import {
  buildShopSyncSettings,
  filterEnabledShopSyncRows,
  loadShopSyncSettingRecords,
  saveShopSyncSettings,
  shopSyncKey
} from '../apps/worker-api/src/core/marketplace/shop-sync-settings-core.js';

const activeShopee = {
  platform: 'shopee',
  api_shop_id: '220950685',
  shop_name: 'Shop Gia Dung Huy Van',
  capability_mode: 'api_active',
  supports_product_sync: true
};

const inherited = buildShopSyncSettings(activeShopee, null);
assert.equal(inherited.order.available, true);
assert.equal(inherited.order.enabled, true);
assert.equal(inherited.order.configured, false);
assert.equal(inherited.order.state, 'enabled_inherited');
assert.equal(inherited.inventory.available, true);
assert.equal(inherited.inventory.enabled, false);
assert.equal(inherited.inventory.configured, false);
assert.equal(inherited.inventory.state, 'disabled_default');

const configured = buildShopSyncSettings(activeShopee, {
  platform: 'shopee',
  shop_key: shopSyncKey(activeShopee),
  order_enabled: 0,
  inventory_enabled: 1
});
assert.equal(configured.order.enabled, false);
assert.equal(configured.order.configured, true);
assert.equal(configured.inventory.enabled, true);
assert.equal(configured.inventory.configured, true);

const manualShop = buildShopSyncSettings({
  platform: 'tiktok',
  shop_name: 'tiktok manual',
  capability_mode: 'manual_reference',
  supports_product_sync: false
}, null);
assert.equal(manualShop.order.available, false);
assert.equal(manualShop.inventory.available, false);
assert.equal(manualShop.order.state, 'not_applicable');

const enabledOrders = filterEnabledShopSyncRows([
  activeShopee,
  { ...activeShopee, shop_name: 'Manual Shop', api_shop_id: '', capability_mode: 'manual_reference' }
], new Map(), 'order');
assert.equal(enabledOrders.length, 1);
assert.equal(enabledOrders[0].shop_name, activeShopee.shop_name);

const enabledInventory = filterEnabledShopSyncRows([activeShopee], new Map(), 'inventory');
assert.equal(enabledInventory.length, 0);

const appConfig = new Map();
const settingsEnv = {
  DB: {
    prepare(query) {
      return {
        bind(...params) {
          return {
            async first() {
              if (!query.includes('FROM app_config')) throw new Error(`Unexpected first query: ${query}`);
              return appConfig.has(params[0]) ? { value: appConfig.get(params[0]) } : null;
            },
            async run() {
              if (!query.includes('INSERT INTO app_config')) throw new Error(`Unexpected write query: ${query}`);
              appConfig.set(params[0], params[1]);
              return { success: true };
            }
          };
        }
      };
    }
  }
};

const saved = await saveShopSyncSettings(settingsEnv, activeShopee, { inventory_enabled: true }, 'operator');
assert.equal(saved.inventory.enabled, true);
assert.equal(saved.inventory.configured, true);
assert.equal(appConfig.size, 1);
const persistedRecords = await loadShopSyncSettingRecords(settingsEnv, [activeShopee]);
assert.equal(persistedRecords.get(shopSyncKey(activeShopee)).inventory_enabled, 1);

console.log('Shop sync settings Core checks passed.');
