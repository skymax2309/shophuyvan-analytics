import { getShopeeAppFromRow } from '../../utils/shopee-apps.js'
import { syncApiOrders, syncApiOrderStatuses, syncApiProducts, syncShopeeReturns, syncLazadaReverseOrders } from '../api/index.js'
import { recordChatWebhook } from '../marketplace-chat/index.js'
import { recordShopWebhookDiagnostic } from '../../modules/api-sync/sync-diagnostics.js'
import {
  callbackChallenge,
  cleanText,
  eventCode,
  findApiShop,
  firstTextFrom,
  lazadaIdentifiers,
  lazadaOrderId,
  readJsonBody,
  runInBackground,
  shopeeEntityId,
  shopeeIdentifiers,
  shopeeOrderId,
  shopeePushMeta
} from './webhook-utils.js'
import { requireAdminPermission } from '../admin/index.js'
import { verifyWebhookSignature } from '../../core/external/security-core.js'
import { verifyLazadaWebhook } from '../../core/marketplace/lazada-webhook-verifier.js'
import {
  claimMarketplacePushSyncJob,
  classifyMarketplacePush,
  ensureMarketplacePushCoreTables,
  isVerifiedMarketplacePushSyncJob,
  loadMarketplacePushCore,
  listMarketplacePushSyncQueue,
  markMarketplacePushSyncQueue,
  quarantineUntrustedMarketplacePushSyncJobs,
  queueMarketplacePushSync,
  takeMarketplacePushSyncJobs
} from '../../core/marketplace/push-core.js'
import { requireOperationsDatabase } from '../../core/operations/operations-database-core.js'

function json(data, cors, status = 200) {
  return Response.json(data, { status, headers: cors })
}

function textAck(cors, text = 'success') {
  return new Response(text, {
    status: 200,
    headers: {
      ...cors,
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'no-store'
    }
  })
}

async function ensureWebhookEventsTable(env) {
  await ensureMarketplacePushCoreTables(env)
}

async function saveWebhookEvent(env, event) {
  await ensureWebhookEventsTable(env)
  const classified = classifyMarketplacePush(event.platform, event.event_code, event.payload?.body || event.payload || {})
  await requireOperationsDatabase(env).prepare(`
    INSERT INTO marketplace_webhook_events
      (platform, shop, shop_id, event_code, event_group, action_taken, entity_id, order_id,
       status, verified, received_mode, message, payload, processed_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now', '+7 hours'))
  `).bind(
    cleanText(event.platform),
    cleanText(event.shop),
    cleanText(event.shop_id),
    cleanText(classified.key || event.event_code),
    cleanText(event.event_group || classified.event_group),
    cleanText(event.action_taken || classified.action_taken),
    cleanText(event.entity_id || event.payload?.entity_id),
    cleanText(event.order_id),
    cleanText(event.status),
    event.verified ? 1 : 0,
    cleanText(event.received_mode || 'push'),
    cleanText(event.message),
    JSON.stringify(event.payload || {})
  ).run()
  await recordShopWebhookDiagnostic(env, event).catch(() => null)
}


async function verifyShopeeWebhook(request, env, bodyText, shop) {
  const authorization = cleanText(request.headers.get('authorization') || request.headers.get('Authorization'))
  if (!authorization) return { ok: false, verified: false, reason: 'missing_authorization', message: 'Không có header Authorization.' }
  const app = getShopeeAppFromRow(env, shop || {}, cleanText(shop?.api_partner_id))
  if (!app?.partnerKey) return { ok: false, verified: false, reason: 'no_partner_key', message: 'Không tìm thấy Partner Key để kiểm chữ ký Shopee.' }

  const actual = (authorization.match(/Signature=([a-f0-9]+)/i)?.[1] || authorization.replace(/^sha256\s+/i, '')).trim().toLowerCase()
  // Constant-time compare via the in-repo verifier (wraps constantTimeEqual);
  // expected value is HMAC-SHA-256 over `${request.url}|${bodyText}`.
  const ok = await verifyWebhookSignature(app.partnerKey, `${request.url}|${bodyText}`, `sha256=${actual}`)
  return {
    ok,
    verified: ok,
    reason: ok ? 'verified' : 'signature_mismatch',
    message: ok ? 'Đã xác thực chữ ký Shopee.' : 'Sai chữ ký Shopee.'
  }
}

async function syncFromMarketplaceEvent(env, cors, options) {
  const platform = cleanText(options.platform).toLowerCase()
  const shop = cleanText(options.shop)
  const orderId = cleanText(options.order_id || options.orderId)
  const statuses = cleanText(options.statuses)
  const days = platform === 'lazada' ? 60 : 15
  const limit = platform === 'lazada' ? 40 : 80

  const imported = await syncApiOrders(env, cors, {
    platform,
    shop,
    days,
    limit,
    statuses
  })
  const synced = await syncApiOrderStatuses(env, {
    platform,
    shop,
    orderId,
    limit: orderId ? 20 : (platform === 'lazada' ? 30 : 120),
    days: platform === 'lazada' ? 120 : 60
  })
  return { imported, synced }
}

async function syncProductsFromMarketplaceEvent(env, cors, options) {
  return syncApiProducts(env, cors, {
    platform: cleanText(options.platform).toLowerCase(),
    shop: cleanText(options.shop),
    limit: options.limit || 80,
    includeOutOfStock: false
  })
}

async function syncReturnsFromMarketplaceEvent(env, options) {
  const platform = cleanText(options.platform).toLowerCase()
  const shop = cleanText(options.shop)
  const orderId = cleanText(options.order_id || options.orderId)
  const statuses = orderId
    ? await syncApiOrderStatuses(env, {
        platform,
        shop,
        orderId,
        limit: platform === 'lazada' ? 30 : 80,
        days: platform === 'lazada' ? 120 : 60
      })
    : null

  if (platform === 'shopee') {
    const returns = await syncShopeeReturns(env, {
      shop,
      hours: 48,
      page_size: 80,
      max_pages: 2,
      include_detail: true,
      time_field: 'update_time'
    })
    return { statuses, returns }
  }

  if (platform === 'lazada') {
    const reverse = await syncLazadaReverseOrders(env, {
      shop,
      days: 30,
      page_size: 80,
      max_pages: 2,
      include_detail: true,
      include_history: true,
      history_pages: 1
    })
    return { statuses, reverse }
  }

  return { statuses, skipped: 'Sàn chưa hỗ trợ đồng bộ hoàn/trả từ push.' }
}

async function runShopeePushActions(env, cors, meta, shopName, orderId) {
  const action = cleanText(meta.action)
  const result = { action, group: meta.group, key: meta.key }

  if (action === 'sync_order' || action === 'sync_order_label') {
    result.order = await syncFromMarketplaceEvent(env, cors, {
      platform: 'shopee',
      shop: shopName,
      order_id: orderId,
      statuses: 'READY_TO_SHIP,PROCESSED,SHIPPED,COMPLETED,CANCELLED,IN_CANCEL,TO_RETURN,RETURN_REFUND,FAILED_DELIVERY'
    })
  }

  if (action === 'sync_return_order') {
    result.returns = await syncReturnsFromMarketplaceEvent(env, {
      platform: 'shopee',
      shop: shopName,
      order_id: orderId
    })
  }

  if (action === 'sync_products') {
    result.products = await syncProductsFromMarketplaceEvent(env, cors, {
      platform: 'shopee',
      shop: shopName,
      limit: 80
    })
  }

  return result
}

function queueActionForPush(platform, eventCode, body, fallbackAction, orderId) {
  const classified = classifyMarketplacePush(platform, eventCode, body)
  const action = cleanText(classified.action_taken)
  return {
    ...classified,
    action_taken: (orderId && action === 'log') ? cleanText(fallbackAction || 'sync_order') : action
  }
}

async function queueWebhookSyncJob(env, event) {
  try {
    return await queueMarketplacePushSync(env, event)
  } catch (error) {
    console.error('[PUSH_SYNC_QUEUE]', error?.message || error)
    return null
  }
}

async function finishWebhookSyncJob(env, queueJob, status, result = {}, error = '') {
  if (!queueJob || queueJob.status === 'log_only') return null
  try {
    return await markMarketplacePushSyncQueue(env, queueJob.queue_key || queueJob.id, {
      status,
      result,
      last_error: error
    })
  } catch (queueError) {
    console.error('[PUSH_SYNC_QUEUE_FINISH]', queueError?.message || queueError)
    return null
  }
}

async function refreshLabelQuietly(env, cors, orderId) {
  if (!orderId) return null
  // Webhook logistics chỉ được ghi nhận và kéo lại trạng thái đơn; chưa tự tải tem để tránh gọi helper/API ghi ngoài capability guard.
  return {
    status: 'skipped',
    order_id: orderId,
    auto_refresh_disabled: true,
    reason: 'Webhook label push không tự tải tem. Dùng POST /api/label/:orderId/refresh ở chế độ thủ công/read-only khi capability cho phép.'
  }
}

async function processShopeeWebhook(request, env, cors, bodyText, body, parseError) {
  const code = eventCode(body)
  const meta = shopeePushMeta(code)
  const orderId = shopeeOrderId(body)
  const entityId = shopeeEntityId(body)
  const shop = await findApiShop(env, 'shopee', shopeeIdentifiers(body))
  const shopName = cleanText(shop?.shop_name || shop?.user_name || shop?.api_shop_id)

  if (!cleanText(bodyText)) {
    await saveWebhookEvent(env, {
      platform: 'shopee',
      shop: shopName,
      shop_id: shop?.api_shop_id,
      event_code: 'verify',
      status: 'ok',
      verified: false,
      message: 'Shopee verify webhook không có body.',
      payload: {}
    }).catch(() => null)
    return
  }

  if (parseError) {
    await saveWebhookEvent(env, {
      platform: 'shopee',
      shop: shopName,
      shop_id: shop?.api_shop_id,
      event_code: meta.key || code || 'invalid_json',
      order_id: orderId,
      status: 'invalid_json',
      message: parseError,
      payload: { sample: bodyText.slice(0, 500) }
    }).catch(() => null)
    return
  }

  const verification = await verifyShopeeWebhook(request, env, bodyText, shop).catch(error => ({
    ok: false,
    verified: false,
    reason: 'verify_error',
    message: `Không kiểm được chữ ký: ${error.message}`
  }))

  if (!verification.verified) {
    await saveWebhookEvent(env, {
      platform: 'shopee',
      shop: shopName,
      shop_id: shop?.api_shop_id,
      event_code: meta.key || code,
      order_id: orderId,
      status: 'quarantined',
      verified: false,
      message: `${meta.key || code}: ${verification.message}`,
      payload: { body, push: meta, entity_id: entityId, reason: verification.reason || 'unverified' }
    }).catch(() => null)
    return
  }

  let result = null
  let labelResult = null
  let chatResult = null
  let queueJob = null
  try {
    if (orderId && meta.action === 'log') meta.action = 'sync_order'
    const queueMeta = queueActionForPush('shopee', meta.key || code, body, meta.action, orderId)
    queueJob = await queueWebhookSyncJob(env, {
      platform: 'shopee',
      // S1 R03: this branch is only reached after verifyShopeeWebhook
      // passed, so the producer attests verification explicitly. The
      // core stores verified=1 + a payload fingerprint; unverified
      // events never reach this call (they return quarantined above).
      verified: verification.verified === true,
      shop: shopName,
      shop_id: shop?.api_shop_id,
      event_code: meta.key || code,
      event_group: queueMeta.event_group,
      action_taken: queueMeta.action_taken,
      entity_id: entityId,
      order_id: orderId,
      payload: { body, push: meta, entity_id: entityId }
    })
    result = await runShopeePushActions(env, cors, meta, shopName, orderId)
    if (meta.group === 'chat' || meta.key === 'webchat_push') {
      const recorded = await recordChatWebhook(env, {
        platform: 'shopee',
        shop: shopName,
        shop_id: shop?.api_shop_id,
        event_code: meta.key || code,
        body
      })
      chatResult = {
        inserted: Boolean(recorded?.inserted),
        conversation_id: recorded?.message?.conversation_id || '',
        has_real_content: Boolean(recorded?.message?.has_real_content)
      }
    }
    if (meta.action === 'sync_order_label' && orderId) {
      labelResult = await refreshLabelQuietly(env, cors, orderId)
    }
    await finishWebhookSyncJob(env, queueJob, 'done', { result, label: labelResult, chat: chatResult })
    await saveWebhookEvent(env, {
      platform: 'shopee',
      shop: shopName,
      shop_id: shop?.api_shop_id,
      event_code: meta.key || code,
      order_id: orderId,
      status: verification.ok ? 'ok' : 'signature_watch',
      verified: verification.verified,
      message: `${meta.key || code}: ${verification.message}`,
      payload: { body, result, label: labelResult, chat: chatResult, push: meta, entity_id: entityId }
    })
  } catch (error) {
    await finishWebhookSyncJob(env, queueJob, 'failed', { body, push: meta }, error.message)
    await saveWebhookEvent(env, {
      platform: 'shopee',
      shop: shopName,
      shop_id: shop?.api_shop_id,
      event_code: meta.key || code,
      order_id: orderId,
      status: 'sync_error',
      verified: verification.verified,
      message: error.message,
      payload: { body, push: meta, entity_id: entityId }
    }).catch(() => null)
  }

  return
}

export async function handleShopeeMarketplaceWebhook(request, env, cors, ctx) {
  if (request.method === 'GET' || request.method === 'HEAD') {
    const challenge = callbackChallenge(request, '', {})
    runInBackground(ctx, saveWebhookEvent(env, {
      platform: 'shopee',
      event_code: challenge ? 'verify_challenge' : 'verify',
      status: 'ok',
      message: 'Shopee verify webhook bang GET/HEAD.',
      payload: { method: request.method, challenge: Boolean(challenge) }
    }))
    return textAck(cors, challenge || 'success')
  }

  let parsed
  try {
    parsed = await readJsonBody(request)
  } catch (error) {
    runInBackground(ctx, saveWebhookEvent(env, {
      platform: 'shopee',
      event_code: 'read_error',
      status: 'body_read_error',
      message: error.message,
      payload: { method: request.method }
    }))
    return textAck(cors)
  }

  const { bodyText, body, parseError } = parsed
  const challenge = callbackChallenge(request, bodyText, body)
  runInBackground(ctx, processShopeeWebhook(request, env, cors, bodyText, body, parseError))

  return textAck(cors, challenge || 'success')
}

async function processLazadaWebhook(request, env, cors, bodyText, body, parseError) {
  const code = eventCode(body)
  const orderId = lazadaOrderId(body)
  const shop = await findApiShop(env, 'lazada', lazadaIdentifiers(body))
  const shopName = cleanText(shop?.shop_name || shop?.user_name || shop?.api_shop_id)

  if (!cleanText(bodyText)) {
    await saveWebhookEvent(env, {
      platform: 'lazada',
      shop: shopName,
      shop_id: shop?.api_shop_id,
      event_code: 'verify',
      status: 'ok',
      message: 'Lazada verify webhook không có body.',
      payload: {}
    }).catch(() => null)
    return
  }

  if (parseError) {
    await saveWebhookEvent(env, {
      platform: 'lazada',
      shop: shopName,
      shop_id: shop?.api_shop_id,
      event_code: code || 'invalid_json',
      order_id: orderId,
      status: 'invalid_json',
      message: parseError,
      payload: { sample: bodyText.slice(0, 500) }
    }).catch(() => null)
    return
  }

  // SHV-LAZADA-REALTIME-20261116 (A2): Lazada push verification.
  // Contract HOLD_VENDOR_CONTRACT — the HMAC construction is corroborated by
  // the official-portal mirror + SDK, NOT confirmed against the live portal,
  // so production acceptance stays gated inside verifyLazadaWebhook
  // (LAZADA_WEBHOOK_VENDOR_CONTRACT_CONFIRMED=1). Until then every push is
  // quarantined exactly as before. NEVER remove verified:false to make
  // webhooks run. The sync path below runs only for a verified event.
  const verification = await verifyLazadaWebhook(request, env, bodyText, body, shop).catch(error => ({
    ok: false,
    verified: false,
    reason: 'verify_error',
    message: `Không kiểm được chữ ký: ${error.message}`
  }))
  if (!verification.verified) {
    await saveWebhookEvent(env, {
      platform: 'lazada',
      shop: shopName,
      shop_id: shop?.api_shop_id,
      event_code: code,
      order_id: orderId,
      status: 'quarantined',
      verified: false,
      message: verification.message,
      payload: { body, reason: verification.reason, contract: verification.contract || null }
    }).catch(() => null)
    return
  }

  let result = null
  let labelResult = null
  let chatResult = null
  let queueJob = null
  try {
    const queueMeta = queueActionForPush('lazada', code, body, '', orderId)
    queueJob = await queueWebhookSyncJob(env, {
      platform: 'lazada',
      // SHV-LAZADA-REALTIME-20261116 (A2): this branch is only reached after
      // verifyLazadaWebhook passed, so the producer attests verification
      // explicitly (mirrors the Shopee branch). The core stores verified=1 +
      // a payload fingerprint; unverified events never reach this call.
      verified: verification.verified === true,
      shop: shopName,
      shop_id: shop?.api_shop_id,
      event_code: code,
      event_group: queueMeta.event_group,
      action_taken: queueMeta.action_taken,
      entity_id: firstTextFrom(body, [['data', 'item_id'], ['data', 'sku_id'], ['data', 'product_id'], ['data', 'reverse_order_id']]),
      order_id: orderId,
      payload: { body, push: queueMeta }
    })
    if (queueMeta.action_taken === 'sync_return_order') {
      result = await syncReturnsFromMarketplaceEvent(env, {
        platform: 'lazada',
        shop: shopName,
        order_id: orderId
      })
    } else if (orderId || /order|fulfillment|logistic|shipping/i.test(code)) {
      result = await syncFromMarketplaceEvent(env, cors, {
        platform: 'lazada',
        shop: shopName,
        order_id: orderId
      })
    }
    if (queueMeta.action_taken === 'sync_products') {
      result = {
        ...(result || {}),
        products: await syncProductsFromMarketplaceEvent(env, cors, {
          platform: 'lazada',
          shop: shopName,
          limit: 80
        })
      }
    }
    if (orderId && /document|label|shipping|logistic/i.test(code)) {
      labelResult = await refreshLabelQuietly(env, cors, orderId)
    }
    if (/chat|message|conversation|webchat/i.test(code)) {
      const recorded = await recordChatWebhook(env, {
        platform: 'lazada',
        shop: shopName,
        shop_id: shop?.api_shop_id,
        event_code: code,
        body
      })
      chatResult = {
        inserted: Boolean(recorded?.inserted),
        conversation_id: recorded?.message?.conversation_id || '',
        has_real_content: Boolean(recorded?.message?.has_real_content)
      }
    }
    await finishWebhookSyncJob(env, queueJob, 'done', { result, label: labelResult, chat: chatResult })
    await saveWebhookEvent(env, {
      platform: 'lazada',
      shop: shopName,
      shop_id: shop?.api_shop_id,
      event_code: code,
      order_id: orderId,
      status: 'ok',
      verified: verification.verified,
      message: 'Đã nhận webhook Lazada và đồng bộ lại dữ liệu liên quan.',
      payload: { body, result, label: labelResult, chat: chatResult }
    })
  } catch (error) {
    await finishWebhookSyncJob(env, queueJob, 'failed', { body }, error.message)
    await saveWebhookEvent(env, {
      platform: 'lazada',
      shop: shopName,
      shop_id: shop?.api_shop_id,
      event_code: code,
      order_id: orderId,
      status: 'sync_error',
      message: error.message,
      payload: body
    }).catch(() => null)
  }
}

export async function handleLazadaMarketplaceWebhook(request, env, cors, ctx) {
  if (request.method === 'GET' || request.method === 'HEAD') {
    const challenge = callbackChallenge(request, '', {})
    runInBackground(ctx, saveWebhookEvent(env, {
      platform: 'lazada',
      event_code: challenge ? 'verify_challenge' : 'verify',
      status: 'ok',
      message: 'Lazada verify webhook bằng GET/HEAD.',
      payload: { method: request.method, challenge: Boolean(challenge) }
    }))
    return textAck(cors, challenge || 'success')
  }

  const { bodyText, body, parseError } = await readJsonBody(request)
  const challenge = callbackChallenge(request, bodyText, body)
  runInBackground(ctx, processLazadaWebhook(request, env, cors, bodyText, body, parseError))

  return textAck(cors, challenge || 'success')
}

async function executePushSyncQueueJob(env, cors, job) {
  const platform = cleanText(job.platform).toLowerCase()
  const action = cleanText(job.action_taken)
  const orderId = cleanText(job.order_id)
  const shop = cleanText(job.shop)
  const result = { action, platform, shop, order_id: orderId }

  // S1 R03 defense in depth: the batch only hands over verified jobs,
  // but execute() never trusts its caller. A row without verified
  // provenance is skipped with no sync call, no label refresh, and no
  // shop-token use.
  if (!isVerifiedMarketplacePushSyncJob(job)) {
    return {
      status: 'skipped',
      result: { ...result, note: 'Queue row lacks verified provenance; skipped without sync or token use.' }
    }
  }

  if (!MARKETPLACE_QUEUE_EXECUTABLE_ACTIONS.has(action)) {
    return {
      status: 'skipped',
      result: { ...result, note: 'Event chỉ dùng để ghi log, không cần chạy sync incremental.' }
    }
  }

  if (action === 'sync_order' || action === 'sync_order_label') {
    result.order = await syncFromMarketplaceEvent(env, cors, {
      platform,
      shop,
      order_id: orderId,
      statuses: platform === 'shopee'
        ? 'READY_TO_SHIP,PROCESSED,SHIPPED,COMPLETED,CANCELLED,IN_CANCEL,TO_RETURN,RETURN_REFUND,FAILED_DELIVERY'
        : ''
    })
    if (action === 'sync_order_label' && orderId) {
      result.label = await refreshLabelQuietly(env, cors, orderId)
    }
  }

  if (action === 'sync_return_order') {
    result.returns = await syncReturnsFromMarketplaceEvent(env, {
      platform,
      shop,
      order_id: orderId
    })
  }

  if (action === 'sync_products') {
    result.products = await syncProductsFromMarketplaceEvent(env, cors, {
      platform,
      shop,
      limit: 80
    })
  }

  if (action === 'record_chat_signal') {
    result.note = 'Webhook chat đã được ghi trong handler; queue chỉ đánh dấu để còn retry/log vận hành.'
  }

  return { status: 'done', result }
}

const MARKETPLACE_QUEUE_EXECUTABLE_ACTIONS = new Set([
  'sync_order',
  'sync_order_label',
  'sync_return_order',
  'sync_products',
  'record_chat_signal'
])

export async function runMarketplacePushSyncQueueBatch(env, cors = {}, options = {}) {
  // S1 R03: the quarantine sweep is the single choke point every consumer
  // funnels through (cron, admin HTTP sync-queue, module drain_push_queue).
  // take() revalidates provenance and claims are atomic, so no consumer
  // can execute a legacy unverified row or double-run a verified one.
  const quarantinedUntrusted = await quarantineUntrustedMarketplacePushSyncJobs(env)
  const jobs = await takeMarketplacePushSyncJobs(env, options)
  const results = []
  for (const job of jobs) {
    const claimed = await claimMarketplacePushSyncJob(env, job)
    if (!claimed) {
      results.push({ id: job.id, status: 'skipped', reason: 'already_claimed' })
      continue
    }
    try {
      const executed = await executePushSyncQueueJob(env, cors, claimed)
      const row = await markMarketplacePushSyncQueue(env, claimed.id, {
        status: executed.status || 'done',
        result: executed.result || executed
      })
      results.push({ id: claimed.id, status: row?.status || executed.status || 'done', result: executed.result || executed })
    } catch (error) {
      await markMarketplacePushSyncQueue(env, claimed.id, {
        status: 'failed',
        result: { action: claimed.action_taken, platform: claimed.platform, shop: claimed.shop },
        last_error: error.message
      })
      results.push({ id: claimed.id, status: 'failed', error: error.message })
    }
  }
  return {
    status: 'ok',
    mode: 'marketplace_push_sync_queue_run',
    selected_jobs: jobs.length,
    quarantined_untrusted: quarantinedUntrusted,
    done: results.filter(row => row.status === 'done').length,
    failed: results.filter(row => row.status === 'failed').length,
    skipped: results.filter(row => row.status === 'skipped').length,
    results
  }
}

export async function handleWebhookSyncQueue(request, env, cors) {
  const url = new URL(request.url)
  const limit = Math.min(Math.max(Number(url.searchParams.get('limit') || 50) || 50, 1), 100)
  if (request.method === 'GET') {
    return json(await listMarketplacePushSyncQueue(env, {
      limit,
      status: url.searchParams.get('status') || ''
    }), cors)
  }
  if (request.method !== 'POST') {
    return json({ error: 'Phương thức không được hỗ trợ.' }, cors, 405)
  }

  let body = {}
  try { body = await request.json() } catch {}
  const action = cleanText(body.action || url.searchParams.get('action') || 'run')
  if (action === 'list') {
    return json(await listMarketplacePushSyncQueue(env, { limit, status: cleanText(body.status) }), cors)
  }
  const auth = await requireAdminPermission(request, env, 'orders.sync')
  if (!auth.allowed) {
    return json({
      ok: false,
      error: auth.user
        ? 'Tài khoản không có quyền thao tác mục này.'
        : 'Chưa đăng nhập hoặc phiên đã hết hạn.'
    }, cors, auth.user ? 403 : 401)
  }
  const result = await runMarketplacePushSyncQueueBatch(env, cors, {
    limit: Math.min(Math.max(Number(body.limit || body.max_jobs || limit || 3) || 3, 1), 10),
    include_failed: body.include_failed === true || body.includeFailed === true || action === 'retry_failed'
  })
  return json(result, cors)
}

export async function handleWebhookEventsStatus(request, env, cors) {
  await ensureWebhookEventsTable(env)
  const url = new URL(request.url)
  const limit = Math.min(Math.max(Number(url.searchParams.get('limit') || 50) || 50, 1), 100)
  if (url.searchParams.get('core') === '1' || url.searchParams.get('mode') === 'core') {
    return json(await loadMarketplacePushCore(env, {
      limit,
      includeSubscriptions: url.searchParams.get('subscriptions') === '1',
      // probe=1 chỉ gọi API đọc cấu hình push, không gửi lệnh bật/tắt event lên sàn.
      probe: url.searchParams.get('probe') === '1'
    }), cors)
  }
  const operationsDb = requireOperationsDatabase(env)
  const { results } = await operationsDb.prepare(`
    SELECT id, platform, shop, shop_id, event_code, event_group, action_taken, entity_id,
           order_id, status, verified, received_mode, message, processed_at
    FROM marketplace_webhook_events
    ORDER BY id DESC
    LIMIT ?
  `).bind(limit).all()
  const { results: summary } = await operationsDb.prepare(`
    SELECT platform, status, COUNT(*) AS total
    FROM marketplace_webhook_events
    WHERE processed_at >= datetime('now', '-7 days')
    GROUP BY platform, status
    ORDER BY platform, status
  `).all()
  return json({ status: 'ok', recent: results || [], summary: summary || [] }, cors)
}
