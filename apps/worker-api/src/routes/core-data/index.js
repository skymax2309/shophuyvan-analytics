import {
  getCoreOrder,
  getCoreOrdersByConversation,
  searchCoreOrders,
} from '../../core/shared-data/core-data-core.js'
import {
  getCoreProductBySku,
  searchCoreProducts
} from '../../core/products/core-product-read-core.js'
import {
  getPublicSiteProduct,
  listPublicSiteProducts
} from '../../core/products/public-site-catalog-core.js'
import { getPublicSiteProductReviews } from '../../core/products/public-site-review-core.js'
import {
  getSitePostBySlug,
  listSitePosts,
  listSiteVouchers
} from '../../core/site/site-content-core.js'
import { getCoreShopSummary, listCoreShops } from '../../core/shared-data/shop-core-data.js'
import { buildOrderConfirmMessage } from '../../core/shared-data/order-confirm-message-core.js'
import { resolveCoreOrderChatTarget } from '../../core/shared-data/order-chat-target-core.js'
import { readBotSettings } from '../bot/index.js'

function json(data, cors, status = 200, extraHeaders = {}) {
  return Response.json(data, {
    status,
    headers: {
      ...cors,
      'Cache-Control': 'no-store',
      ...extraHeaders
    }
  })
}

function cleanPathPart(value) {
  return decodeURIComponent(String(value || '')).replace(/\u00a0/g, ' ').trim()
}

export async function handleCoreData(request, env, cors) {
  const url = new URL(request.url)
  if (request.method !== 'GET') {
    return json({ ok: false, error: 'Core Data hiện chỉ mở endpoint đọc an toàn.' }, cors, 405)
  }

  if (url.pathname === '/api/core/health') {
    return json({
      ok: true,
      mode: 'shop_order_product_core_read',
      scope: 'shopee_first',
      endpoints: [
        '/api/core/shops',
        '/api/core/shops/:shopId/summary',
        '/api/core/orders/:orderId',
        '/api/core/orders/:orderId/chat-target',
        '/api/core/orders/:orderId/chat-confirmation-template',
        '/api/core/orders/by-conversation/:conversationId',
        '/api/core/orders/search',
        '/api/core/products/public-catalog',
        '/api/core/products/public-catalog/:id',
        '/api/core/products/public-catalog/:id/reviews',
        '/api/core/site/posts',
        '/api/core/site/posts/:slug',
        '/api/core/site/vouchers',
        '/api/core/products/search',
        '/api/core/products/by-sku/:sku'
      ]
    }, cors)
  }

  if (url.pathname === '/api/core/shops') {
    const includeDiagnostics = ['1', 'true', 'yes'].includes(String(url.searchParams.get('diagnostics') || '').toLowerCase())
    const includeCounts = ['1', 'true', 'yes'].includes(String(url.searchParams.get('counts') || '').toLowerCase())
    const shops = await listCoreShops(env, {
      platform: url.searchParams.get('platform'),
      shop: url.searchParams.get('shop') || url.searchParams.get('search'),
      limit: url.searchParams.get('limit'),
      connectionOrigin: url.origin,
      includeDiagnostics,
      includeCounts
    })
    return json({ ok: true, source: 'Shop Core', shops }, cors)
  }

  const shopSummaryMatch = url.pathname.match(/^\/api\/core\/shops\/([^/]+)\/summary$/)
  if (shopSummaryMatch) {
    if (!url.searchParams.get('platform')) return json({ ok: false, error: 'Thiếu provider của shop.' }, cors, 400)
    const shop = await getCoreShopSummary(env, cleanPathPart(shopSummaryMatch[1]), {
      platform: url.searchParams.get('platform'),
      connectionOrigin: url.origin,
      includeDiagnostics: ['1', 'true', 'yes'].includes(String(url.searchParams.get('diagnostics') || '').toLowerCase()),
      includeCounts: ['1', 'true', 'yes'].includes(String(url.searchParams.get('counts') || '').toLowerCase())
    })
    if (!shop) return json({ ok: false, error: 'Không tìm thấy shop trong Shop Core.' }, cors, 404)
    return json({ ok: true, source: 'Shop Core', shop }, cors)
  }

  const conversationMatch = url.pathname.match(/^\/api\/core\/orders\/by-conversation\/([^/]+)$/)
  if (conversationMatch) {
    const result = await getCoreOrdersByConversation(env, cleanPathPart(conversationMatch[1]), url.searchParams)
    return json({ ok: true, ...result }, cors)
  }

  if (url.pathname === '/api/core/orders/search') {
    const result = await searchCoreOrders(env, {
      search: url.searchParams.get('q') || url.searchParams.get('search') || url.searchParams.get('order_id'),
      mode: url.searchParams.get('mode') || url.searchParams.get('search_mode'),
      platform: url.searchParams.get('platform') || url.searchParams.get('channel') || '',
      shop_id: url.searchParams.get('shop_id') || url.searchParams.get('shop') || '',
      limit: url.searchParams.get('limit')
    })
    return json({ ok: true, ...result }, cors)
  }

  const orderChatTargetMatch = url.pathname.match(/^\/api\/core\/orders\/([^/]+)\/chat-target$/)
  if (orderChatTargetMatch) {
    const chatTarget = await resolveCoreOrderChatTarget(env, cleanPathPart(orderChatTargetMatch[1]))
    if (!chatTarget) return json({ ok: false, error: 'Không tìm thấy đơn trong Order Core.' }, cors, 404)
    return json({ ok: true, source: 'Order Core + Shop Core', chat_target: chatTarget }, cors)
  }

  const orderConfirmMessageMatch = url.pathname.match(/^\/api\/core\/orders\/([^/]+)\/chat-confirmation-template$/)
  if (orderConfirmMessageMatch) {
    const orderId = cleanPathPart(orderConfirmMessageMatch[1])
    const [order, chatTarget, settings] = await Promise.all([
      getCoreOrder(env, orderId),
      resolveCoreOrderChatTarget(env, orderId),
      readBotSettings(env)
    ])
    if (!order || !chatTarget) return json({ ok: false, error: 'Không tìm thấy đơn trong Order Core.' }, cors, 404)
    const message = buildOrderConfirmMessage(order, chatTarget, settings)
    return json({
      ok: true,
      source: 'Order Core + Bot Settings',
      enabled: message.enabled,
      mode: message.mode,
      trigger_status: message.trigger_status,
      template: message.template,
      draft_text: message.draft_text,
      placeholders: message.placeholders,
      chat_target: chatTarget,
      order
    }, cors)
  }

  const orderMatch = url.pathname.match(/^\/api\/core\/orders\/([^/]+)$/)
  if (orderMatch) {
    const order = await getCoreOrder(env, cleanPathPart(orderMatch[1]))
    if (!order) return json({ ok: false, error: 'Không tìm thấy đơn trong Order Core.' }, cors, 404)
    return json({ ok: true, source: 'Order Core', order }, cors)
  }

  if (url.pathname === '/api/core/products/search' || url.pathname === '/api/core/products') {
    const result = await searchCoreProducts(env, {
      query: url.searchParams.get('q') || url.searchParams.get('search') || url.searchParams.get('sku'),
      platform: url.searchParams.get('platform') || 'shopee',
      shop_id: url.searchParams.get('shop_id') || url.searchParams.get('shop'),
      limit: url.searchParams.get('limit'),
      match: url.searchParams.get('match') || url.searchParams.get('mode')
    })
    return json({ ok: true, ...result }, cors)
  }

  if (url.pathname === '/api/core/products/public-catalog') {
    const result = await listPublicSiteProducts(env, {
      query: url.searchParams.get('q') || url.searchParams.get('search') || url.searchParams.get('sku'),
      platform: url.searchParams.get('platform') || 'shopee',
      shop_id: url.searchParams.get('shop_id') || url.searchParams.get('shop'),
      page: url.searchParams.get('page'),
      limit: url.searchParams.get('limit'),
      compact: url.searchParams.get('compact'),
      view: url.searchParams.get('view'),
      fields: url.searchParams.get('fields')
    })
    return json({
      ok: true,
      source: result.source,
      items: result.products,
      products: result.products,
      data: result.products,
      total_products: result.total_products,
      matched_products: result.matched_products,
      match_state: result.match_state,
      page: result.page,
      limit: result.limit,
      total_pages: result.total_pages,
      shop_terms: result.shop_terms,
      search_needles: result.search_needles
    }, cors, 200, {
      'Cache-Control': 'public, max-age=60, stale-while-revalidate=300'
    })
  }

  if (url.pathname === '/api/core/site/posts') {
    const posts = await listSitePosts(env, {
      publicOnly: true,
      compact: url.searchParams.get('compact') !== '0',
      limit: url.searchParams.get('limit')
    })
    return json({ ok: true, source: 'Website public content', posts, items: posts }, cors, 200, {
      'Cache-Control': 'public, max-age=60, stale-while-revalidate=300'
    })
  }

  const sitePostMatch = url.pathname.match(/^\/api\/core\/site\/posts\/([^/]+)$/)
  if (sitePostMatch) {
    const post = await getSitePostBySlug(env, cleanPathPart(sitePostMatch[1]), { publicOnly: true })
    if (!post) return json({ ok: false, error: 'Khong tim thay bai viet website.' }, cors, 404)
    return json({ ok: true, source: 'Website public content', post, item: post }, cors, 200, {
      'Cache-Control': 'public, max-age=60, stale-while-revalidate=300'
    })
  }

  if (url.pathname === '/api/core/site/vouchers') {
    const vouchers = await listSiteVouchers(env, {
      publicOnly: true,
      limit: url.searchParams.get('limit')
    })
    return json({ ok: true, source: 'Website public vouchers', vouchers, items: vouchers }, cors, 200, {
      'Cache-Control': 'public, max-age=60, stale-while-revalidate=300'
    })
  }

  const publicCatalogReviewsMatch = url.pathname.match(/^\/api\/core\/products\/public-catalog\/([^/]+)\/reviews$/)
  if (publicCatalogReviewsMatch) {
    const result = await getPublicSiteProductReviews(env, cleanPathPart(publicCatalogReviewsMatch[1]), {
      page: url.searchParams.get('page'),
      limit: url.searchParams.get('limit'),
      media: url.searchParams.get('media'),
      rating: url.searchParams.get('rating')
    })
    return json(result, cors, 200, {
      'Cache-Control': 'public, max-age=60, stale-while-revalidate=300'
    })
  }

  const publicCatalogMatch = url.pathname.match(/^\/api\/core\/products\/public-catalog\/([^/]+)$/)
  if (publicCatalogMatch) {
    const product = await getPublicSiteProduct(env, cleanPathPart(publicCatalogMatch[1]))
    if (!product) return json({ ok: false, error: 'Không tìm thấy sản phẩm trong Product/Warehouse Core.' }, cors, 404)
    return json({
      ok: true,
      source: 'Product/Warehouse Core public catalog',
      item: product,
      product
    }, cors)
  }

  const skuMatch = url.pathname.match(/^\/api\/core\/products\/by-sku\/([^/]+)$/)
  if (skuMatch) {
    const product = await getCoreProductBySku(env, cleanPathPart(skuMatch[1]))
    if (!product) return json({ ok: false, error: 'Không tìm thấy SKU trong Product Master.' }, cors, 404)
    return json({ ok: true, source: 'Product Master Core', product }, cors)
  }

  return json({ ok: false, error: 'Endpoint Core Data chưa được hỗ trợ.' }, cors, 404)
}