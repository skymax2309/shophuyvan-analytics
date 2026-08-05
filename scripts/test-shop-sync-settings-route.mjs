import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const root = new URL('..', import.meta.url);
const read = (path) => readFile(new URL(path, root), 'utf8');
const [route, scheduler, shopCore] = await Promise.all([
  read('apps/worker-api/src/routes/shops/sync-settings.js'),
  read('apps/worker-api/src/cron/worker-scheduled-jobs.js'),
  read('apps/worker-api/src/core/shared-data/shop-core-data.js')
]);

assert.match(route, /requireAdminPermission/);
assert.match(route, /orders\.sync/);
assert.match(route, /products\.write/);
assert.match(route, /findShopSyncCapability/);
assert.match(route, /saveShopSyncSettings/);
assert.match(route, /typeof body\.order_enabled !== 'boolean'/);
assert.match(route, /typeof body\.inventory_enabled !== 'boolean'/);

assert.match(scheduler, /listScheduledShopSyncRows/);
assert.match(scheduler, /listScheduledApiShops\(env, platform, 'order'\)/);
assert.match(scheduler, /listScheduledApiShops\(env, platform, 'inventory'\)/);
assert.match(scheduler, /syncApiProducts\(env, \{\}/);
assert.match(scheduler, /suppress_push: true/);
assert.match(shopCore, /loadShopSyncSettings/);
assert.match(shopCore, /sync_settings/);

console.log('Shop sync settings route and scheduler checks passed.');
