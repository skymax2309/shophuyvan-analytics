import { listMarketplaceShopCapabilities } from './shop-capability-core.js';

// Keep the per-shop scheduler choices in the existing application-config
// store. D1 is close to its size cap, so a new table would make the Shop Core
// read-model fail before the operator can even see the list.
const SYNC_SETTINGS_CONFIG_KEY = 'shop_sync_settings_v1';

function cleanText(value) {
  return String(value ?? '').replace(/\u00a0/g, ' ').trim();
}

function lowerText(value) {
  return cleanText(value).toLowerCase();
}

function firstText(...values) {
  return values.map(cleanText).find(Boolean) || '';
}

function hasStoredBoolean(value) {
  return value !== null && value !== undefined && value !== '';
}

function boolFromStored(value) {
  return value === true || value === 1 || String(value).trim() === '1' || String(value).toLowerCase() === 'true';
}

function isApiActive(row = {}) {
  return lowerText(row.capability_mode) === 'api_active';
}

function supportsInventorySync(row = {}) {
  return isApiActive(row) && Number(row.supports_product_sync || 0) === 1;
}

export function shopSyncKey(row = {}) {
  const platform = lowerText(row.platform);
  const identity = lowerText(firstText(row.api_shop_id, row.shop_name, row.user_name, row.id));
  return platform && identity ? `${platform}|${identity}` : '';
}

function buildSetting({ available, storedValue, inheritedEnabled, action }) {
  if (!available) {
    return {
      action,
      available: false,
      enabled: false,
      configured: false,
      state: 'not_applicable',
      schedule_mode: 'not_applicable'
    };
  }

  const configured = hasStoredBoolean(storedValue);
  const enabled = configured ? boolFromStored(storedValue) : inheritedEnabled;
  const state = enabled
    ? (configured ? 'enabled_configured' : 'enabled_inherited')
    : (configured ? 'disabled_configured' : 'disabled_default');

  return {
    action,
    available: true,
    enabled,
    configured,
    state,
    schedule_mode: configured ? 'shop_override' : (enabled ? 'shared_schedule' : 'not_scheduled')
  };
}

export function buildShopSyncSettings(row = {}, record = null) {
  const persisted = record || {};
  return {
    order: buildSetting({
      action: 'order',
      available: isApiActive(row),
      storedValue: persisted.order_enabled,
      inheritedEnabled: true
    }),
    inventory: buildSetting({
      action: 'inventory',
      available: supportsInventorySync(row),
      storedValue: persisted.inventory_enabled,
      inheritedEnabled: false
    })
  };
}

function parseStoredRecords(value) {
  if (!value) return new Map();
  try {
    const payload = JSON.parse(value);
    const records = payload && typeof payload.records === 'object' ? payload.records : {};
    return new Map(Object.entries(records)
      .filter(([key, record]) => Boolean(cleanText(key)) && record && typeof record === 'object')
      .map(([key, record]) => [cleanText(key), { ...record, shop_key: cleanText(key) }]));
  } catch {
    return new Map();
  }
}

function serializeStoredRecords(records) {
  return JSON.stringify({
    version: 1,
    records: Object.fromEntries(records)
  });
}

async function readStoredRecords(env) {
  try {
    const row = await env.DB.prepare(`
      SELECT value
      FROM app_config
      WHERE key = ?
      LIMIT 1
    `).bind(SYNC_SETTINGS_CONFIG_KEY).first();
    return parseStoredRecords(row?.value);
  } catch (error) {
    const message = lowerText(error?.message);
    if (message.includes('no such table') || message.includes('no such column')) return new Map();
    throw error;
  }
}

export async function loadShopSyncSettingRecords(env, rows = []) {
  const keysByPlatform = new Map();
  for (const row of rows) {
    const platform = lowerText(row.platform);
    const key = shopSyncKey(row);
    if (!platform || !key) continue;
    const keys = keysByPlatform.get(platform) || [];
    keys.push(key);
    keysByPlatform.set(platform, keys);
  }

  if (!keysByPlatform.size) return new Map();
  const stored = await readStoredRecords(env);
  const result = new Map();
  for (const keys of keysByPlatform.values()) {
    for (const key of new Set(keys)) {
      const record = stored.get(key);
      if (record) result.set(key, record);
    }
  }
  return result;
}

export async function loadShopSyncSettings(env, rows = []) {
  const records = await loadShopSyncSettingRecords(env, rows);
  return new Map(rows.map(row => [shopSyncKey(row), buildShopSyncSettings(row, records.get(shopSyncKey(row)) || null)]));
}

export function filterEnabledShopSyncRows(rows = [], records = new Map(), action = 'order') {
  return rows.filter((row) => {
    const settings = buildShopSyncSettings(row, records.get(shopSyncKey(row)) || null);
    const setting = settings[action];
    return Boolean(setting?.available && setting.enabled);
  });
}

export async function listScheduledShopSyncRows(env, platform, action = 'order') {
  const rows = await listMarketplaceShopCapabilities(env, { platform: lowerText(platform), limit: 200 });
  const records = await loadShopSyncSettingRecords(env, rows);
  return filterEnabledShopSyncRows(rows, records, action);
}

export async function findShopSyncCapability(env, { platform, shopId }) {
  const normalizedPlatform = lowerText(platform);
  const needle = lowerText(shopId);
  if (!normalizedPlatform || !needle) return null;
  const rows = await listMarketplaceShopCapabilities(env, { platform: normalizedPlatform, limit: 200 });
  return rows.find((row) => [
    row.api_shop_id,
    row.shop_name,
    row.user_name,
    row.id,
    shopSyncKey(row)
  ].map(lowerText).includes(needle)) || null;
}

export async function saveShopSyncSettings(env, row, changes = {}, updatedBy = '') {
  const orderEnabled = Object.hasOwn(changes, 'order_enabled') ? changes.order_enabled : undefined;
  const inventoryEnabled = Object.hasOwn(changes, 'inventory_enabled') ? changes.inventory_enabled : undefined;
  if (orderEnabled === undefined && inventoryEnabled === undefined) {
    throw new Error('Chưa có thay đổi cấu hình để lưu.');
  }
  if (orderEnabled !== undefined && typeof orderEnabled !== 'boolean') throw new Error('Cấu hình đồng bộ đơn hàng không hợp lệ.');
  if (inventoryEnabled !== undefined && typeof inventoryEnabled !== 'boolean') throw new Error('Cấu hình đồng bộ tồn kho không hợp lệ.');

  const current = buildShopSyncSettings(row, null);
  if (orderEnabled !== undefined && !current.order.available) throw new Error('Shop này không hỗ trợ đồng bộ đơn hàng qua API.');
  if (inventoryEnabled !== undefined && !current.inventory.available) throw new Error('Shop này không hỗ trợ đồng bộ tồn kho qua API.');

  const platform = lowerText(row.platform);
  const key = shopSyncKey(row);
  if (!platform || !key) throw new Error('Không xác định được shop để lưu cấu hình đồng bộ.');

  const records = await readStoredRecords(env);
  const existing = records.get(key) || {};
  const record = {
    ...existing,
    platform,
    shop_key: key,
    ...(orderEnabled === undefined ? {} : { order_enabled: orderEnabled ? 1 : 0 }),
    ...(inventoryEnabled === undefined ? {} : { inventory_enabled: inventoryEnabled ? 1 : 0 }),
    updated_by: cleanText(updatedBy).slice(0, 120),
    updated_at: new Date().toISOString()
  };
  records.set(key, record);

  try {
    await env.DB.prepare(`
      INSERT INTO app_config (key, value)
      VALUES (?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `).bind(SYNC_SETTINGS_CONFIG_KEY, serializeStoredRecords(records)).run();
  } catch (error) {
    const message = lowerText(error?.message);
    if (message.includes('exceeded maximum db size') || message.includes('database or disk is full')) {
      throw new Error('Không thể lưu vì kho dữ liệu đang đầy. Chưa có thay đổi nào được áp dụng.');
    }
    throw error;
  }

  return buildShopSyncSettings(row, record);
}
