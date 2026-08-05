import { buildSkuListReadModel } from '../../core/products/sku-list-read-model.js'

const PRODUCT_COLUMNS = [
  'sku', 'parent_sku', 'product_name', 'description', 'images', 'image_url',
  'sale_price', 'cost_invoice', 'cost_real', 'stock', 'stock_main', 'stock_sub',
  'min_stock', 'is_parent', 'is_combo', 'combo_items', 'hidden_from_mapping', 'tags_json'
]

async function productColumnSet(env) {
  const result = await env.DB.prepare('PRAGMA table_info(products)').all()
  return new Set((result.results || []).map(row => String(row.name || '')))
}

function selectedColumn(columns, name, fallback) {
  return columns.has(name) ? `p."${name}" AS "${name}"` : `${fallback} AS "${name}"`
}

async function listProductRows(env) {
  const columns = await productColumnSet(env)
  if (!columns.has('sku')) return []
  const select = PRODUCT_COLUMNS.map(name => selectedColumn(columns, name, name === 'is_parent' || name === 'is_combo' || name === 'hidden_from_mapping' ? '0' : 'NULL')).join(', ')
  const result = await env.DB.prepare(`SELECT ${select} FROM products p ORDER BY p.sku COLLATE NOCASE LIMIT 5000`).all()
  return result.results || []
}

function json(data, cors, init = {}) {
  return Response.json(data, { ...init, headers: cors })
}

export async function handleSkuListRoutes(request, env, cors, url = new URL(request.url)) {
  if (url.pathname !== '/api/products/list') return null
  if (request.method !== 'GET') {
    return json({ status: 'error', message: 'Chức năng này chỉ dùng để tải danh sách sản phẩm.' }, cors, { status: 405 })
  }

  try {
    const readModel = buildSkuListReadModel(await listProductRows(env), {
      status: url.searchParams.get('status') || 'all',
      query: url.searchParams.get('q') || '',
      page: url.searchParams.get('page') || 1,
      perPage: url.searchParams.get('per_page') || 20
    })
    return json({ status: 'ok', source: 'product_warehouse_core', ...readModel }, cors)
  } catch {
    return json({ status: 'error', message: 'Không tải được danh sách sản phẩm. Vui lòng thử lại.' }, cors, { status: 500 })
  }
}
