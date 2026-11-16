const SHOP_SYNC_COLUMNS = [
  ['last_order_sync_at', "TEXT DEFAULT ''"],
  ['last_order_sync_status', "TEXT DEFAULT ''"],
  ['last_order_sync_error', "TEXT DEFAULT ''"],
  ['last_order_status_sync_at', "TEXT DEFAULT ''"],
  ['last_order_status_sync_status', "TEXT DEFAULT ''"],
  ['last_order_status_sync_error', "TEXT DEFAULT ''"],
  ['last_webhook_event_at', "TEXT DEFAULT ''"],
  ['last_webhook_event_status', "TEXT DEFAULT ''"],
  ['last_webhook_event_error', "TEXT DEFAULT ''"],
  // SHV-LAZADA-REALTIME-20261116 (A5): verified-only timestamp. Only a webhook
  // that passed signature verification AND was processed with status 'ok'
  // may set it. Quarantined / unverified / failed events must never feed
  // realtime_active (shop-capability-core.js reads this column).
  ['last_verified_webhook_event_at', "TEXT DEFAULT ''"]
]

function cleanText(value) {
  return String(value ?? '').replace(/\u00a0/g, ' ').trim()
}

export function sanitizeApiSyncError(error) {
  const text = cleanText(error?.message || error)
  if (!text) return ''
  return text
    .replace(/(access_token=)[^&\s]+/gi, '$1***')
    .replace(/(refresh_token=)[^&\s]+/gi, '$1***')
    .replace(/("access_token"\s*:\s*")[^"]+/gi, '$1***')
    .replace(/("refresh_token"\s*:\s*")[^"]+/gi, '$1***')
    .slice(0, 500)
}

async function addColumnIfMissing(env, table, column, definition) {
  try {
    await env.DB.prepare(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`).run()
  } catch (error) {
    const message = String(error?.message || '').toLowerCase()
    if (!message.includes('duplicate column') && !message.includes('already exists')) throw error
  }
}

export async function ensureShopSyncDiagnosticsColumns(env) {
  for (const [column, definition] of SHOP_SYNC_COLUMNS) {
    await addColumnIfMissing(env, 'shops', column, definition)
  }
}

function syncStatusFromResult(result = {}, error = null) {
  if (error) return 'error'
  const warnings = Array.isArray(result.warnings) ? result.warnings : []
  if (warnings.length) return 'partial_error'
  return 'ok'
}

function syncErrorFromResult(result = {}, error = null) {
  if (error) return sanitizeApiSyncError(error)
  const warning = Array.isArray(result.warnings) ? result.warnings.find(item => item?.message || item?.error) : null
  return sanitizeApiSyncError(warning?.message || warning?.error || '')
}

function shopIdentity(shop = {}) {
  return {
    id: shop.id,
    platform: cleanText(shop.platform).toLowerCase(),
    shop: cleanText(shop.shop_name || shop.user_name || shop.api_shop_id),
    apiShopId: cleanText(shop.api_shop_id)
  }
}

function diagnosticsHeartbeatSeconds(env) {
  const raw = Number(env?.SHOP_SYNC_DIAG_HEARTBEAT_SECONDS)
  if (!Number.isFinite(raw) || raw <= 0) return 21600
  return Math.min(Math.round(raw), 7 * 86400)
}

// Change-only diagnostics: the shops row is rewritten solely when the
// sync status/error actually changed, or when the heartbeat bound elapsed
// (so a healthy shop still proves liveness a few times a day). Errors are
// status changes, so they are always recorded immediately. Schema comes
// from managed migrations; if a legacy database misses a column, the
// ensure runs once as a self-heal and the update is retried.
async function updateShopDiagnostics(env, shop, fields, force = false) {
  try {
    return await writeShopDiagnostics(env, shop, fields, force)
  } catch (error) {
    const message = String(error?.message || '').toLowerCase()
    if (!message.includes('no such column')) throw error
    await ensureShopSyncDiagnosticsColumns(env)
    return writeShopDiagnostics(env, shop, fields, true)
  }
}

async function writeShopDiagnostics(env, shop, fields, force) {
  const identity = shopIdentity(shop)
  const apiShopId = identity.apiShopId.toLowerCase()
  const shopName = identity.shop.toLowerCase()
  const fieldKeys = Object.keys(fields)
  const assignments = fieldKeys.map(key => `${key} = ?`).join(', ')
  const values = Object.values(fields)
  const atKey = fieldKeys.find(key => key.endsWith('_at'))
  const statusKey = fieldKeys.find(key => key.endsWith('_status'))
  const errorKey = fieldKeys.find(key => key.endsWith('_error'))
  const whereSql = identity.id
    ? 'id = ?'
    : `LOWER(COALESCE(platform, '')) = ? AND (LOWER(COALESCE(api_shop_id, '')) = ? OR LOWER(COALESCE(shop_name, '')) = ? OR LOWER(COALESCE(user_name, '')) = ?)`
  const whereBinds = identity.id ? [identity.id] : [identity.platform, apiShopId, shopName, shopName]
  if (!force && statusKey && atKey) {
    const current = await env.DB.prepare(`SELECT ${atKey} AS at_value, ${statusKey} AS status_value, ${errorKey} AS error_value FROM shops WHERE ${whereSql} LIMIT 1`).bind(...whereBinds).first()
    if (current) {
      const unchanged = cleanText(current.status_value) === cleanText(fields[statusKey]) && cleanText(current.error_value) === cleanText(fields[errorKey])
      const lastAtMs = Date.parse(String(current.at_value || '').replace(' ', 'T'))
      const fresh = Number.isFinite(lastAtMs) && Date.now() - lastAtMs < diagnosticsHeartbeatSeconds(env) * 1000
      if (unchanged && fresh) return { updated: false, skipped: 'unchanged_within_heartbeat' }
    }
  }
  await env.DB.prepare(`UPDATE shops SET ${assignments} WHERE ${whereSql}`).bind(...values, ...whereBinds).run()
  return { updated: true }
}

function normalizeOrderSourceMode(value) {
  const mode = cleanText(value).toLowerCase()
  if (['api_sync', 'browser_sync', 'import_file_sync', 'manual_reference'].includes(mode)) return mode
  if (mode.includes('api')) return 'api_sync'
  if (mode.includes('browser')) return 'browser_sync'
  if (mode.includes('import') || mode.includes('file')) return 'import_file_sync'
  return 'manual_reference'
}

function importedOrderIdentity(order = {}, fallback = {}) {
  return {
    platform: cleanText(order.platform || fallback.platform).toLowerCase(),
    shop: cleanText(order.shop || order.shop_name || order.user_name || fallback.shop || fallback.shop_name || fallback.user_name || fallback.api_shop_id),
    api_shop_id: cleanText(order.api_shop_id || fallback.api_shop_id),
    source_mode: normalizeOrderSourceMode(order.source_mode || order.sourceMode || fallback.source_mode)
  }
}

export async function recordImportedOrderSyncDiagnostics(env, orders = [], result = {}, error = null) {
  if (!Array.isArray(orders) || !orders.length) return { updated_shops: 0, shops: [] }

  const status = syncStatusFromResult(result, error)
  const lastError = syncErrorFromResult(result, error)
  const timestamp = cleanText(result.synced_at || result.source_updated_at || result.sourceUpdatedAt) || new Date().toISOString()
  const grouped = new Map()

  for (const order of orders) {
    const identity = importedOrderIdentity(order, result)
    if (!identity.platform || !identity.shop) continue
    const key = `${identity.platform}|${identity.shop.toLowerCase()}|${identity.api_shop_id.toLowerCase()}`
    const existing = grouped.get(key) || {
      platform: identity.platform,
      shop_name: identity.shop,
      user_name: identity.shop,
      api_shop_id: identity.api_shop_id,
      source_mode: identity.source_mode,
      count: 0
    }
    existing.count += 1
    existing.source_mode = identity.source_mode
    grouped.set(key, existing)
  }

  const shops = []
  for (const item of grouped.values()) {
    await updateShopDiagnostics(env, item, {
      last_order_sync_at: timestamp,
      last_order_sync_status: status,
      last_order_sync_error: lastError
    })
    shops.push({
      platform: item.platform,
      shop: item.shop_name,
      source_mode: item.source_mode,
      count: item.count,
      status
    })
  }

  if (status !== 'ok') {
    console.warn('[ORDER_IMPORT_DIAGNOSTIC]', {
      status,
      message: lastError,
      shops: shops.map(item => `${item.platform}:${item.shop}`)
    })
  }

  return { updated_shops: shops.length, shops }
}

export async function recordShopOrderSyncDiagnostic(env, shop, result = {}, error = null) {
  const status = syncStatusFromResult(result, error)
  const lastError = syncErrorFromResult(result, error)
  await updateShopDiagnostics(env, shop, {
    last_order_sync_at: new Date().toISOString(),
    last_order_sync_status: status,
    last_order_sync_error: lastError
  })
  if (status !== 'ok') {
    console.warn('[API_SYNC_ORDER_DIAGNOSTIC]', {
      platform: shopIdentity(shop).platform,
      shop: shopIdentity(shop).shop,
      status,
      message: lastError
    })
  }
}

export async function recordShopOrderStatusSyncDiagnostic(env, shop, result = {}, error = null) {
  const status = syncStatusFromResult(result, error)
  const lastError = syncErrorFromResult(result, error)
  await updateShopDiagnostics(env, shop, {
    last_order_status_sync_at: new Date().toISOString(),
    last_order_status_sync_status: status,
    last_order_status_sync_error: lastError
  })
  if (status !== 'ok') {
    console.warn('[API_SYNC_STATUS_DIAGNOSTIC]', {
      platform: shopIdentity(shop).platform,
      shop: shopIdentity(shop).shop,
      status,
      message: lastError
    })
  }
}

export async function recordShopWebhookDiagnostic(env, event = {}, error = null) {
  const status = error ? 'error' : cleanText(event.status || 'ok')
  // SHV-LAZADA-REALTIME-20261116 (A5): a quarantined event must NOT set the
  // timestamps that feed realtime_active. Only a verified + processed ('ok')
  // event sets last_verified_webhook_event_at, and the write is forced: the
  // change-only dedupe in writeShopDiagnostics would otherwise skip a
  // verified 'ok' that follows an unverified 'ok' (e.g. a GET verify probe),
  // leaving the verified timestamp unset.
  const verified = event.verified === true && status === 'ok'
  const timestamp = new Date().toISOString()
  const fields = {
    last_webhook_event_at: timestamp,
    last_webhook_event_status: status,
    last_webhook_event_error: sanitizeApiSyncError(error || event.error || '')
  }
  if (verified) fields.last_verified_webhook_event_at = timestamp
  await updateShopDiagnostics(env, {
    platform: event.platform,
    shop_name: event.shop,
    user_name: event.shop,
    api_shop_id: event.shop_id
  }, fields, verified)
}
