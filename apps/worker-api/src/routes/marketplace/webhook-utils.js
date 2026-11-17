export function cleanText(value) {
  return String(value ?? '').replace(/\u00a0/g, ' ').trim()
}

function uniqueTexts(values) {
  return [...new Set(values.map(cleanText).filter(Boolean))]
}

function valueAt(value, path) {
  return path.reduce((current, key) => {
    if (!current || typeof current !== 'object') return ''
    return current[key]
  }, value)
}

export function firstTextFrom(body, paths) {
  for (const path of paths) {
    const value = Array.isArray(path) ? valueAt(body, path) : body[path]
    const text = cleanText(value)
    if (text) return text
  }
  return ''
}

export async function readJsonBody(request) {
  const bodyText = await request.text()
  if (!cleanText(bodyText)) return { bodyText, body: {} }
  try {
    return { bodyText, body: JSON.parse(bodyText) }
  } catch (error) {
    return { bodyText, body: {}, parseError: error.message }
  }
}

export function callbackChallenge(request, bodyText, body = {}) {
  const url = new URL(request.url)
  for (const key of ['echostr', 'echo', 'challenge', 'hub.challenge']) {
    const value = cleanText(url.searchParams.get(key))
    if (value) return value
  }
  for (const key of ['echostr', 'echo', 'challenge']) {
    const value = cleanText(body?.[key] || body?.data?.[key])
    if (value) return value
  }
  if (/^\s*(echostr|echo|challenge)=/i.test(bodyText || '')) {
    try {
      const params = new URLSearchParams(bodyText)
      return cleanText(params.get('echostr') || params.get('echo') || params.get('challenge'))
    } catch {}
  }
  return ''
}

export function runInBackground(ctx, task) {
  const guarded = Promise.resolve(task).catch(error => {
    console.error('[WEBHOOK_BACKGROUND]', error?.message || error)
  })
  if (ctx?.waitUntil) ctx.waitUntil(guarded)
  return guarded
}

export async function findApiShop(env, platform, identifiers = []) {
  const ids = uniqueTexts(identifiers)
  for (const id of ids) {
    const row = await env.DB.prepare(`
      SELECT id, shop_name, user_name, platform, api_shop_id, api_partner_id, api_partner_key,
             api_redirect_url, access_token, refresh_token
      FROM shops
      WHERE platform = ?
        AND (api_shop_id = ? OR shop_name = ? OR user_name = ? OR api_partner_id = ?)
      ORDER BY CASE WHEN access_token IS NOT NULL AND access_token != '' THEN 0 ELSE 1 END
      LIMIT 1
    `).bind(platform, id, id, id, id).first()
    if (row) return row
  }

  const { results } = await env.DB.prepare(`
    SELECT id, shop_name, user_name, platform, api_shop_id, api_partner_id, api_partner_key,
           api_redirect_url, access_token, refresh_token
    FROM shops
    WHERE platform = ?
      AND access_token IS NOT NULL AND access_token != ''
    ORDER BY shop_name
    LIMIT 2
  `).bind(platform).all()
  return results?.length === 1 ? results[0] : null
}

export function shopeeIdentifiers(body) {
  return [
    body.shop_id,
    body.shopid,
    body.partner_id,
    body.data?.shop_id,
    body.data?.shopid,
    body.data?.shop_id_list?.[0],
    body.data?.shop_id_list?.join?.(','),
    body.data?.seller_id,
    body.data?.shop_name
  ]
}

export function lazadaIdentifiers(body) {
  return [
    body.seller_id,
    body.sellerId,
    body.shop_id,
    body.user_id,
    body.data?.seller_id,
    body.data?.sellerId,
    body.data?.sellerIdList?.[0],
    body.data?.shop_id,
    body.data?.user_id,
    body.data?.seller_name,
    body.data?.shop_name
  ]
}

export function shopeeOrderId(body) {
  return firstTextFrom(body, [
    ['data', 'order_sn'],
    ['data', 'ordersn'],
    ['data', 'order_id'],
    ['data', 'ordersn_list', 0],
    ['data', 'order_sn_list', 0],
    ['data', 'order_list', 0, 'order_sn'],
    ['data', 'package_info', 'order_sn'],
    ['data', 'package_list', 0, 'order_sn'],
    ['data', 'return_order', 'order_sn'],
    ['data', 'return', 'order_sn'],
    'order_sn',
    'ordersn',
    'order_id'
  ])
}

export function shopeeEntityId(body) {
  return firstTextFrom(body, [
    ['data', 'item_id'],
    ['data', 'itemid'],
    ['data', 'product_id'],
    ['data', 'model_id'],
    ['data', 'video_id'],
    ['data', 'promotion_id'],
    ['data', 'return_sn'],
    ['data', 'booking_sn'],
    ['data', 'package_number'],
    ['data', 'package_sn'],
    'item_id',
    'product_id',
    'return_sn',
    'booking_sn',
    'package_number'
  ])
}

export function lazadaOrderId(body) {
  return firstTextFrom(body, [
    ['data', 'trade_order_id'],
    ['data', 'order_id'],
    ['data', 'order_number'],
    ['data', 'orderNo'],
    ['data', 'order_item_id'],
    'trade_order_id',
    'order_id',
    'order_number',
    'orderNo'
  ])
}

export function eventCode(body) {
  return cleanText(body.code ?? body.message_type ?? body.type ?? body.action ?? body.event ?? body.event_type)
}

const SHOPEE_PUSH_META = {
  1: { key: 'shop_authorization_push', group: 'authorization', action: 'log' },
  2: { key: 'shop_authorization_canceled_push', group: 'authorization', action: 'log' },
  3: { key: 'order_status_push', group: 'order', action: 'sync_order' },
  4: { key: 'order_trackingno_push', group: 'order', action: 'sync_order' },
  5: { key: 'shopee_updates', group: 'system', action: 'log' },
  7: { key: 'item_promotion_push', group: 'marketing', action: 'log' },
  8: { key: 'reserved_stock_change_push', group: 'product', action: 'sync_products' },
  9: { key: 'promotion_update_push', group: 'marketing', action: 'log' },
  10: { key: 'webchat_push', group: 'chat', action: 'log' },
  11: { key: 'video_upload_push', group: 'product', action: 'sync_products' },
  12: { key: 'open_api_authorization_expiry', group: 'authorization', action: 'log' },
  13: { key: 'brand_register_result', group: 'product', action: 'sync_products' },
  15: { key: 'shipping_document_status_push', group: 'label', action: 'sync_order_label' },
  16: { key: 'violation_item_push', group: 'product', action: 'sync_products' },
  22: { key: 'item_price_update_push', group: 'product', action: 'sync_products' },
  23: { key: 'booking_status_push', group: 'order', action: 'sync_order' },
  24: { key: 'booking_trackingno_push', group: 'order', action: 'sync_order' },
  25: { key: 'booking_shipping_document_status_push', group: 'label', action: 'sync_order_label' },
  27: { key: 'item_scheduled_publish_failed_push', group: 'product', action: 'sync_products' },
  28: { key: 'shop_penalty_update_push', group: 'system', action: 'log' },
  29: { key: 'return_updates_push', group: 'return', action: 'sync_return_order' },
  30: { key: 'package_fulfillment_status_push', group: 'order', action: 'sync_order' },
  31: { key: 'fbs_br_invoice_issued_push', group: 'fbs', action: 'log' },
  33: { key: 'fbs_br_invoice_error_push', group: 'fbs', action: 'log' },
  34: { key: 'fbs_br_block_shop_push', group: 'fbs', action: 'log' },
  35: { key: 'fbs_br_block_sku_push', group: 'fbs', action: 'sync_products' },
  36: { key: 'fbs_sellable_stock', group: 'fbs', action: 'sync_products' },
  37: { key: 'courier_delivery_binding_status_push', group: 'order', action: 'sync_order' },
  38: { key: 'video_upload_result_push', group: 'product', action: 'sync_products' },
  47: { key: 'package_info_push', group: 'order', action: 'sync_order' }
}

export function shopeePushMeta(code) {
  const text = cleanText(code)
  const numeric = Number(text)
  if (Number.isFinite(numeric) && SHOPEE_PUSH_META[numeric]) {
    return { code: String(numeric), ...SHOPEE_PUSH_META[numeric] }
  }
  const found = Object.entries(SHOPEE_PUSH_META).find(([, item]) => item.key === text)
  if (found) return { code: found[0], ...found[1] }
  return { code: text, key: text || 'unknown_push', group: 'unknown', action: 'log' }
}
