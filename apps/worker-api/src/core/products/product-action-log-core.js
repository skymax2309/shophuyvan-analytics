import { cleanSkuIdentityText } from './sku-identity-core.js'
import { ensureProductCatalogTables } from './catalog-core.js'

function cleanProductActionText(value) {
  return cleanSkuIdentityText(value)
}

function jsonText(value, fallback = '{}') {
  try {
    return JSON.stringify(value ?? JSON.parse(fallback))
  } catch {
    return fallback
  }
}

function cloneObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  return { ...value }
}

function compactItemSample(items = []) {
  return items.slice(0, 5).map(item => ({
    platform_sku: cleanProductActionText(item?.platform_sku || item?.sku),
    internal_sku: cleanProductActionText(item?.internal_sku),
    item_id: cleanProductActionText(item?.item_id || item?.platform_item_id),
    model_id: cleanProductActionText(item?.model_id),
    price: Number(item?.price ?? item?.proposed_price ?? item?.original_price ?? 0) || 0,
    stock: Number(item?.stock ?? item?.proposed_stock ?? 0) || 0
  }))
}

function compactNamedArray(payload = {}, key) {
  const rows = Array.isArray(payload[key]) ? payload[key] : null
  if (!rows?.length) return payload
  const next = cloneObject(payload)
  delete next[key]
  next[`${key}_compacted`] = true
  next[`${key}_count`] = rows.length
  next[`${key}_sample`] = compactItemSample(rows)
  return next
}

export function compactProductActionPayload(payload = {}, options = {}) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return payload || {}
  const scope = cleanProductActionText(options.scope).toLowerCase()
  const actionType = cleanProductActionText(options.action_type).toLowerCase()
  let next = cloneObject(payload)

  if (Array.isArray(next.items) && next.items.length) {
    next = compactNamedArray(next, 'items')
    next.action_scope = scope || cleanProductActionText(next.action_scope)
    next.action_type = actionType || cleanProductActionText(next.action_type)
  }

  if (Array.isArray(next.rows) && next.rows.length > 10) {
    next = compactNamedArray(next, 'rows')
  }

  return next
}

export async function saveProductActionLog(env, input = {}) {
  await ensureProductCatalogTables(env)
  const requestPayload = compactProductActionPayload(input.request_payload || {}, {
    scope: input.action_scope,
    action_type: input.action_type
  })
  const previewPayload = compactProductActionPayload(input.preview_payload || {}, {
    scope: input.action_scope,
    action_type: input.action_type
  })
  const resultPayload = compactProductActionPayload(input.result_payload || input.response_payload || {}, {
    scope: input.action_scope,
    action_type: input.action_type
  })
  await env.DB.prepare(`
    INSERT INTO marketplace_product_action_logs
      (platform, shop, shop_id, action_type, action_scope, action_status,
       request_payload, preview_payload, result_payload, note, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now', '+7 hours'), datetime('now', '+7 hours'))
  `).bind(
    cleanProductActionText(input.platform).toLowerCase(),
    cleanProductActionText(input.shop),
    cleanProductActionText(input.shop_id || input.shopId || input.api_shop_id),
    cleanProductActionText(input.action_type),
    cleanProductActionText(input.action_scope),
    cleanProductActionText(input.action_status || 'preview'),
    jsonText(requestPayload),
    jsonText(previewPayload),
    jsonText(resultPayload),
    cleanProductActionText(input.note)
  ).run()
  return { saved: 1 }
}
