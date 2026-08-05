import { getProductCatalogSettings } from '../../core/products/catalog-core.js'
import {
  applyStockAdjustments,
  listLowStockProducts,
  listStockAdjustments,
  previewStockAdjustments,
  updateLowStockThreshold
} from '../../core/inventory/stock-adjustment-core.js'

async function bodyJson(request) {
  try {
    return await request.json()
  } catch {
    throw new Error('Dữ liệu gửi lên không hợp lệ.')
  }
}

function errorResponse(error, cors, status = 400) {
  return Response.json({ status: 'error', message: String(error?.message || 'Không thể xử lý thao tác tồn kho.') }, { status, headers: cors })
}

function readHeaders(cors) {
  return { ...cors, 'Cache-Control': 'no-store, max-age=0' }
}

function adjustmentOptions(body = {}) {
  return {
    skus: Array.isArray(body.skus) ? body.skus : [],
    condition: body.condition || null,
    mode: body.mode,
    amount: body.amount,
    reason: body.reason,
    actor_user_id: body.actor_user_id,
    source: 'manual_bulk'
  }
}

export async function handleStockAdjustmentRoutes(request, env, cors, url) {
  if (request.method === 'GET' && url.pathname === '/api/inventory/adjustments') {
    try {
      return Response.json({ status: 'ok', ...(await listStockAdjustments(env, {
        filter: url.searchParams.get('filter'),
        limit: url.searchParams.get('limit')
      })) }, { headers: readHeaders(cors) })
    } catch (error) {
      return errorResponse(error, cors, 500)
    }
  }

  if (request.method === 'GET' && url.pathname === '/api/inventory/low-stock') {
    try {
      return Response.json({ status: 'ok', ...(await listLowStockProducts(env, {
        limit: url.searchParams.get('limit'),
        offset: url.searchParams.get('offset'),
        query: url.searchParams.get('q')
      })) }, { headers: readHeaders(cors) })
    } catch (error) {
      return errorResponse(error, cors, 500)
    }
  }

  if (request.method === 'POST' && url.pathname === '/api/inventory/bulk-adjust/preview') {
    try {
      const body = await bodyJson(request)
      return Response.json({ status: 'ok', ...(await previewStockAdjustments(env, adjustmentOptions(body))) }, { headers: cors })
    } catch (error) {
      return errorResponse(error, cors)
    }
  }

  if (request.method === 'POST' && url.pathname === '/api/inventory/bulk-adjust/confirm') {
    try {
      const body = await bodyJson(request)
      const settings = await getProductCatalogSettings(env)
      const result = await applyStockAdjustments(env, {
        ...adjustmentOptions(body),
        allow_internal_write: Number(settings.manual_internal_stock_edit_enabled) === 1
      })
      return Response.json({ status: 'ok', ...result }, { headers: cors })
    } catch (error) {
      return errorResponse(error, cors)
    }
  }

  if (request.method === 'PATCH' && url.pathname === '/api/inventory/low-stock-threshold') {
    try {
      const body = await bodyJson(request)
      return Response.json({ status: 'ok', ...(await updateLowStockThreshold(env, body.sku, body.min_stock)) }, { headers: cors })
    } catch (error) {
      return errorResponse(error, cors)
    }
  }

  return null
}
