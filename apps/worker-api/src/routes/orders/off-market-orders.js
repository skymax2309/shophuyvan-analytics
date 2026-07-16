import {
  confirmOffMarketOrder,
  previewOffMarketOrder
} from '../../core/orders/off-market-order-core.js'

const WRITE_ROLES = new Set(['admin', 'manager', 'warehouse'])
const READ_ROLES = new Set(['admin', 'manager', 'warehouse', 'cskh', 'reviewer'])

function json(data, cors, status = 200) {
  return Response.json(data, { status, headers: { ...cors, 'Cache-Control': 'no-store' } })
}

async function userFor(request, env, getAdminUserFromRequest, write = false) {
  const user = await getAdminUserFromRequest(request, env)
  const allowed = write ? WRITE_ROLES : READ_ROLES
  if (!user) return { user: null, response: json({ ok: false, error: 'Chưa đăng nhập hoặc phiên đã hết hạn.' }, {}, 401) }
  if (!allowed.has(user.role)) return { user: null, response: json({ ok: false, error: 'Tài khoản không có quyền thao tác bán ngoài sàn.' }, {}, 403) }
  return { user, response: null }
}

function safeError(error, cors) {
  const status = Number(error?.status) || 500
  const message = status >= 500 ? 'Không thể xử lý đơn bán ngoài sàn lúc này.' : (error?.message || 'Dữ liệu đơn chưa hợp lệ.')
  return json({ ok: false, error: error?.code || 'off_market_order_error', message }, cors, status)
}

async function listProducts(env, url) {
  const search = String(url.searchParams.get('search') || '').trim().slice(0, 100)
  const params = []
  let where = `COALESCE(p.sku, '') != ''`
  if (search) {
    where += ` AND (p.sku LIKE ? OR p.product_name LIKE ?)`
    params.push(`%${search}%`, `%${search}%`)
  }
  const rows = await env.DB.prepare(`
    WITH variation_price AS (
      SELECT internal_sku, MAX(COALESCE(NULLIF(discount_price, 0), price, 0)) AS current_price
      FROM product_variations
      WHERE COALESCE(internal_sku, '') != ''
      GROUP BY internal_sku
    )
    SELECT p.sku, p.product_name, p.image_url, p.stock, p.stock_main, p.stock_sub,
           COALESCE(v.current_price, 0) AS current_price
    FROM products p
    LEFT JOIN variation_price v ON v.internal_sku = p.sku
    WHERE ${where}
    ORDER BY p.product_name COLLATE NOCASE, p.sku
    LIMIT 30
  `).bind(...params).all()
  return (rows.results || []).map(row => {
    const main = Number(row.stock_main || 0)
    const sub = Number(row.stock_sub || 0)
    return {
      sku: String(row.sku || ''),
      productName: String(row.product_name || ''),
      imageUrl: String(row.image_url || ''),
      availableStock: main || sub ? main + sub : Number(row.stock || 0),
      currentPrice: Number(row.current_price || 0)
    }
  })
}

export async function handleOffMarketOrderRoutes(request, env, cors, getAdminUserFromRequest) {
  const url = new URL(request.url)
  if (!url.pathname.startsWith('/api/orders/off-market')) return null
  try {
    if (request.method === 'GET' && url.pathname === '/api/orders/off-market/products') {
      const access = await userFor(request, env, getAdminUserFromRequest)
      if (access.response) return Response.json(await access.response.json(), { status: access.response.status, headers: cors })
      return json({ ok: true, data: await listProducts(env, url) }, cors)
    }
    if (request.method === 'POST' && url.pathname === '/api/orders/off-market/preview') {
      const access = await userFor(request, env, getAdminUserFromRequest, true)
      if (access.response) return Response.json(await access.response.json(), { status: access.response.status, headers: cors })
      const body = await request.json().catch(() => ({}))
      return json({ ok: true, data: await previewOffMarketOrder(env, body, access.user.id) }, cors)
    }
    if (request.method === 'POST' && url.pathname === '/api/orders/off-market/confirm') {
      const access = await userFor(request, env, getAdminUserFromRequest, true)
      if (access.response) return Response.json(await access.response.json(), { status: access.response.status, headers: cors })
      const body = await request.json().catch(() => ({}))
      return json({ ok: true, data: await confirmOffMarketOrder(env, body.previewId || body.preview_id, access.user.id) }, cors)
    }
    return json({ ok: false, error: 'off_market_route_not_found' }, cors, 404)
  } catch (error) {
    return safeError(error, cors)
  }
}
