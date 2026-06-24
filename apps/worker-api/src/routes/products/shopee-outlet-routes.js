import { saveProductActionLog } from '../../core/products/catalog-core.js'
import { getShopeeOutletEligibility } from '../../core/products/shopee-outlet-eligibility-core.js'
import {
  buildShopeeBatchTaskLookup,
  buildShopeeOutletPublishBatchRequest,
  isShopeeDryRun,
  isShopeeWriteConfirmed,
  summarizeShopeeBatchTaskResult
} from '../../core/products/shopee-outlet-write-core.js'
import { listApiCapableShopCredentials } from '../../core/marketplace/shop-capability-core.js'
import { assertShopeeLiveWriteAllowed } from '../../features/shopee/api/baseClient.js'
import { getShopeeProductClient } from '../../features/shopee/api/product.js'

function cleanShopeeRouteText(value) {
  return String(value ?? '').replace(/\u00a0/g, ' ').trim()
}

function json(cors, payload, status = 200) {
  return Response.json(payload, { status, headers: cors })
}

function shopeeErrorResponse(error, cors, extra = {}) {
  const shopee = error?.shopee || {}
  const status = shopee.category === 'permission_error' ? 403 : 502
  return json(cors, {
    status: 'error',
    error: cleanShopeeRouteText(shopee.code || 'shopee_api_error'),
    message: cleanShopeeRouteText(error?.message || shopee.message || 'Shopee API error'),
    shopee_category: cleanShopeeRouteText(shopee.category),
    endpoint: cleanShopeeRouteText(shopee.endpoint),
    request_id: cleanShopeeRouteText(shopee.request_id),
    raw_response: shopee.raw_response || {},
    ...extra
  }, status)
}

async function saveShopeeOutletErrorLog(env, input = {}) {
  await saveProductActionLog(env, {
    platform: 'shopee',
    shop: input.shop,
    shop_id: input.shop_id,
    action_type: input.action_type,
    action_scope: input.action_scope,
    action_status: 'error',
    request_payload: input.request_payload || {},
    result_payload: {
      error: cleanShopeeRouteText(input.error?.shopee?.code || 'shopee_api_error'),
      message: cleanShopeeRouteText(input.error?.message || input.error?.shopee?.message || 'Shopee API error'),
      shopee_category: cleanShopeeRouteText(input.error?.shopee?.category),
      endpoint: cleanShopeeRouteText(input.error?.shopee?.endpoint),
      request_id: cleanShopeeRouteText(input.error?.shopee?.request_id),
      raw_response: input.error?.shopee?.raw_response || {}
    }
  })
}

async function resolveShopeeApiShop(env, shopRef) {
  const needle = cleanShopeeRouteText(shopRef).toLowerCase()
  if (!needle) return null
  const rows = await listApiCapableShopCredentials(env, {
    platform: 'shopee',
    shop: needle,
    maxShops: 20
  })
  const exact = rows.find((row) => [row.shop_name, row.user_name, row.api_shop_id]
    .map((value) => cleanShopeeRouteText(value).toLowerCase())
    .includes(needle))
  return exact || (rows.length === 1 ? rows[0] : null)
}

async function parseRequestPayload(request) {
  if (request.method === 'GET') return {}
  return request.json().catch(() => ({}))
}

export async function handleShopeeOutletRoutes(request, env, cors) {
  const url = new URL(request.url)
  const pathname = url.pathname
  const isEligibilityRoute = pathname === '/api/products/shopee-outlet-eligibility'
  const isMappingRoute = pathname === '/api/products/shopee-outlet-mapping'
  const isPublishRoute = pathname === '/api/products/shopee-outlet-publish'
  const isTaskRoute = pathname === '/api/products/shopee-batch-task-result'
  if (!isEligibilityRoute && !isMappingRoute && !isPublishRoute && !isTaskRoute) return null

  const payload = await parseRequestPayload(request)
  const shopRef = payload.api_shop_id || payload.shop_id || payload.shop || payload.shop_name || payload.shop_display_name || payload.user_name || url.searchParams.get('shop')

  if (isEligibilityRoute) {
    const eligibility = await getShopeeOutletEligibility(env, {
      shop: payload.api_shop_id || payload.shop_id || payload.shop || url.searchParams.get('shop') || '',
      shop_name: payload.shop_name || '',
      shop_display_name: payload.shop_display_name || '',
      user_name: payload.user_name || '',
      shop_id: payload.shop_id || '',
      api_shop_id: payload.api_shop_id || ''
    })
    const status = eligibility.block_code === 'shop_not_found' ? 404 : 200
    return json(cors, { status: 'ok', ...eligibility }, status)
  }

  const shop = await resolveShopeeApiShop(env, shopRef)
  if (!shop) {
    return json(cors, {
      status: 'error',
      error: 'shop_not_found',
      message: 'Khong tim thay shop Shopee API hop le cho lane outlet/mart.'
    }, 404)
  }

  const client = getShopeeProductClient(env, { shopRow: shop })
  const shopName = cleanShopeeRouteText(shop.shop_name || shop.user_name || shop.api_shop_id)
  const shopId = cleanShopeeRouteText(shop.api_shop_id)
  const outletEligibility = await getShopeeOutletEligibility(env, { shopRow: shop })

  if (isMappingRoute) {
    const outletItemId = payload.outlet_item_id || payload.outletItemId || url.searchParams.get('outlet_item_id')
    if (!cleanShopeeRouteText(outletItemId)) {
      return json(cors, {
        status: 'error',
        error: 'outlet_item_id_required',
        message: 'Thieu outlet_item_id de tra mapping mart/outlet.'
      }, 400)
    }
    try {
      const result = await client.getMartItemByOutletItemId({
        outlet_item_id: outletItemId
      })
      await saveProductActionLog(env, {
        platform: 'shopee',
        shop: shopName,
        shop_id: shopId,
        action_type: 'get_mart_item_by_outlet_item_id',
        action_scope: 'shopee_outlet_mapping',
        action_status: 'readback',
        request_payload: { outlet_item_id: outletItemId },
        result_payload: result.response
      })
      return json(cors, {
        status: 'ok',
        platform: 'shopee',
        shop: shopName,
        endpoint: 'v2.product.get_mart_item_by_outlet_item_id',
        outlet_item_id: cleanShopeeRouteText(outletItemId),
        outlet_eligibility: outletEligibility,
        response: result.response,
        request_id: cleanShopeeRouteText(result.request_id)
      })
    } catch (error) {
      await saveShopeeOutletErrorLog(env, {
        shop: shopName,
        shop_id: shopId,
        action_type: 'get_mart_item_by_outlet_item_id',
        action_scope: 'shopee_outlet_mapping',
        request_payload: { outlet_item_id: outletItemId },
        error
      })
      return shopeeErrorResponse(error, cors, { outlet_eligibility: outletEligibility })
    }
  }

  if (isPublishRoute) {
    const normalized = buildShopeeOutletPublishBatchRequest(payload)
    if (!normalized.item_count) {
      return json(cors, {
        status: 'error',
        error: 'item_list_required',
        message: 'Thieu item_list hop le cho batch publish outlet.'
      }, 400)
    }

    const dryRun = isShopeeDryRun(payload)
    if (dryRun) {
      await saveProductActionLog(env, {
        platform: 'shopee',
        shop: shopName,
        shop_id: shopId,
        action_type: 'batch_publish_item_to_outlet_shop',
        action_scope: 'shopee_outlet_publish',
        action_status: 'preview',
        request_payload: payload,
        preview_payload: normalized.request_body,
        note: normalized.stock_rule
      })
      return json(cors, {
        status: 'ok',
        dry_run: true,
        platform: 'shopee',
        shop: shopName,
        endpoint: 'v2.product.batch_publish_item_to_outlet_shop',
        item_count: normalized.item_count,
        removed_stock_fields: normalized.removed_stock_fields,
        stock_rule: normalized.stock_rule,
        outlet_eligibility: outletEligibility,
        request_body: normalized.request_body
      })
    }

    if (!isShopeeWriteConfirmed(payload)) {
      return json(cors, {
        status: 'blocked',
        error: 'confirm_write_required',
        message: 'Lane publish outlet yeu cau confirm_write=true truoc khi ghi that.',
        endpoint: 'v2.product.batch_publish_item_to_outlet_shop'
      }, 400)
    }

    const liveGuard = assertShopeeLiveWriteAllowed(env, 'marketplace_client')
    if (liveGuard) {
      return json(cors, {
        ...liveGuard,
        endpoint: 'v2.product.batch_publish_item_to_outlet_shop',
        item_count: normalized.item_count,
        removed_stock_fields: normalized.removed_stock_fields,
        stock_rule: normalized.stock_rule,
        outlet_eligibility: outletEligibility
      }, 403)
    }

    try {
      const result = await client.batchPublishItemToOutletShop(normalized.request_body)
      const taskId = cleanShopeeRouteText(result.response?.publish_task_id || result.response?.task_id)
      await saveProductActionLog(env, {
        platform: 'shopee',
        shop: shopName,
        shop_id: shopId,
        action_type: 'batch_publish_item_to_outlet_shop',
        action_scope: 'shopee_outlet_publish',
        action_status: 'submitted',
        request_payload: payload,
        preview_payload: normalized.request_body,
        response_payload: {
          ...result.response,
          task_type: 3,
          task_id: taskId
        },
        note: normalized.stock_rule
      })
      return json(cors, {
        status: 'ok',
        dry_run: false,
        submitted: true,
        platform: 'shopee',
        shop: shopName,
        endpoint: 'v2.product.batch_publish_item_to_outlet_shop',
        item_count: normalized.item_count,
        removed_stock_fields: normalized.removed_stock_fields,
        stock_rule: normalized.stock_rule,
        outlet_eligibility: outletEligibility,
        task_type: 3,
        task_id: taskId,
        publish_task_id: taskId,
        response: result.response,
        request_id: cleanShopeeRouteText(result.request_id)
      })
    } catch (error) {
      await saveShopeeOutletErrorLog(env, {
        shop: shopName,
        shop_id: shopId,
        action_type: 'batch_publish_item_to_outlet_shop',
        action_scope: 'shopee_outlet_publish',
        request_payload: normalized.request_body,
        error
      })
      return shopeeErrorResponse(error, cors, { outlet_eligibility: outletEligibility })
    }
  }

  const lookup = buildShopeeBatchTaskLookup({
    ...payload,
    task_id: payload.task_id || payload.publish_task_id || url.searchParams.get('task_id') || url.searchParams.get('publish_task_id'),
    task_type: payload.task_type || url.searchParams.get('task_type')
  })
  if (!cleanShopeeRouteText(lookup.task_id)) {
    return json(cors, {
      status: 'error',
      error: 'task_id_required',
      message: 'Thieu task_id hoac publish_task_id de doc ket qua batch task.'
    }, 400)
  }

  try {
    const result = await client.getBatchTaskResult(lookup.request_params)
    const summary = summarizeShopeeBatchTaskResult(result.response || {})
    await saveProductActionLog(env, {
      platform: 'shopee',
      shop: shopName,
      shop_id: shopId,
      action_type: 'get_batch_task_result',
      action_scope: 'shopee_batch_task_result',
      action_status: summary.finished ? 'readback' : 'pending',
      request_payload: lookup.request_params,
      response_payload: result.response
    })
    return json(cors, {
      status: 'ok',
      platform: 'shopee',
      shop: shopName,
      endpoint: 'v2.product.get_batch_task_result',
      task_type: lookup.task_type,
      task_id: cleanShopeeRouteText(lookup.task_id),
      outlet_eligibility: outletEligibility,
      summary,
      response: result.response,
      request_id: cleanShopeeRouteText(result.request_id)
    })
  } catch (error) {
    await saveShopeeOutletErrorLog(env, {
      shop: shopName,
      shop_id: shopId,
      action_type: 'get_batch_task_result',
      action_scope: 'shopee_batch_task_result',
      request_payload: lookup.request_params,
      error
    })
    return shopeeErrorResponse(error, cors, { outlet_eligibility: outletEligibility })
  }
}
