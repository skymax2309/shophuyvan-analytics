import { advanceSyncWatermark, loadSyncWatermark, resolveWatermarkMaxCatchupSeconds, resolveWatermarkOverlapSeconds, syncWindowStartEpoch } from '../../../../core/marketplace/sync-watermark-core.js'

export function installApiSyncShopeeProductsBase(core) {
  const buildShopeeImportPayload = (...args) => core.buildShopeeImportPayload(...args)
  const cleanText = (...args) => core.cleanText(...args)
  const fetchShopeeJson = (...args) => core.fetchShopeeJson(...args)
  const fetchShopeeShopJson = core.fetchShopeeShopJson
  const fetchShopeeOrderDetails = (...args) => core.fetchShopeeOrderDetails(...args)
  const fetchShopeeOrderFeeDetail = (...args) => core.fetchShopeeOrderFeeDetail(...args)
  const firstPackage = (...args) => core.firstPackage(...args)
  const firstText = (...args) => core.firstText(...args)
  const fromUnixSeconds = (...args) => core.fromUnixSeconds(...args)
  const ORDER_SOURCE_MODES = core.ORDER_SOURCE_MODES
  const getShopeeTrackingNumber = (...args) => core.getShopeeTrackingNumber(...args)
  const handleVariations = core.handleVariations
  const importPayload = (...args) => core.importPayload(...args)
  const listShopeeOrderSns = (...args) => core.listShopeeOrderSns(...args)
  const saveOrderFeeDetails = (...args) => core.saveOrderFeeDetails(...args)
  const shouldFetchShopeeFee = (...args) => core.shouldFetchShopeeFee(...args)

  async function filterChangedShopeeOrderDetails(env, details = []) {
    const rows = Array.isArray(details) ? details.filter(order => firstText(order?.order_sn)) : []
    const orderIds = [...new Set(rows.map(order => firstText(order.order_sn)).filter(Boolean))]
    if (!orderIds.length) return { details: [], skipped: 0 }

    const placeholders = orderIds.map(() => '?').join(',')
    const { results } = await env.DB.prepare(`
      SELECT order_id,
             COALESCE(source_mode, '') AS source_mode,
             COALESCE(source_updated_at, '') AS source_updated_at
      FROM orders_v2
      WHERE order_id IN (${placeholders})
    `).bind(...orderIds).all()
    const existing = new Map((results || []).map(row => [firstText(row.order_id), row]))
    const changed = []
    let skipped = 0

    for (const order of rows) {
      const orderId = firstText(order.order_sn)
      const current = existing.get(orderId)
      const remoteUpdatedAt = fromUnixSeconds(order.update_time)
      const sameApiSource = current
        && firstText(current.source_mode).toLowerCase() === ORDER_SOURCE_MODES.API_SYNC
      if (sameApiSource && remoteUpdatedAt && firstText(current.source_updated_at) >= remoteUpdatedAt) {
        skipped += 1
        continue
      }
      changed.push(order)
    }
    return { details: changed, skipped }
  }
  async function importShopeeShop(env, cors, shop, options = {}) {
    if (!shop.api_shop_id) return { shop: shop.shop_name, fetched: 0, imported_orders: 0, imported_items: 0 }
    const fetchOrderList = params => fetchShopeeShopJson(env, shop, '/api/v2/order/get_order_list', params)
    const fetchOrderDetail = params => fetchShopeeShopJson(env, shop, '/api/v2/order/get_order_detail', params)
    const fetchTrackingNumber = params => fetchShopeeShopJson(env, shop, '/api/v2/logistics/get_tracking_number', params)
    const fetchEscrowDetail = params => fetchShopeeShopJson(env, shop, '/api/v2/payment/get_escrow_detail', params)
    const warnings = []
    // Change-only sync (scheduled runs pass use_watermark): start from the
    // durable per-shop watermark instead of re-scanning the full window.
    const useWatermark = options.use_watermark === true || options.useWatermark === true
    let fromEpoch = 0
    if (useWatermark) {
      const watermark = await loadSyncWatermark(env, { platform: 'shopee', shop, flow: 'orders' }).catch(() => null)
      fromEpoch = syncWindowStartEpoch({
        nowEpoch: Math.floor(Date.now() / 1000),
        lookbackSeconds: Math.max(1, Math.min(Number(options.days || 15) || 15, 120)) * 86400,
        watermarkEpoch: watermark?.epoch || 0,
        overlapSeconds: resolveWatermarkOverlapSeconds(env, options),
        maxCatchupSeconds: resolveWatermarkMaxCatchupSeconds(env, options)
      })
    }
    const listWarningsBefore = warnings.length
    const orderSns = await listShopeeOrderSns(fetchOrderList, { ...options, warnings, ...(useWatermark ? { fromEpoch } : {}) })
    const listWarnings = warnings.slice(listWarningsBefore)
    let details = await fetchShopeeOrderDetails(fetchOrderDetail, orderSns)
    const maxUpdateEpoch = (details || []).reduce((max, detail) => Math.max(max, Number(detail?.update_time || 0) || 0), 0)
    const changedFilter = await filterChangedShopeeOrderDetails(env, details)
    details = changedFilter.details
    const feeDetails = []
    const fetchTracking = parseBooleanOption(options.fetchTracking ?? options.fetch_tracking, true)
    const fetchFees = parseBooleanOption(options.fetchFees ?? options.fetch_fees, true)
    const focusedShopSync = !!cleanText(options.shop)
    const feeRefreshBudget = fetchFees
      ? (focusedShopSync ? Math.min(details.length, 30) : Math.min(details.length, 10))
      : 0

    for (const order of details) {
      const pkg = firstPackage(order)
      let tracking = firstText(order.tracking_no, order.tracking_number, pkg.tracking_number, pkg.tracking_no)
      if (!tracking && fetchTracking) tracking = await getShopeeTrackingNumber(fetchTrackingNumber, order.order_sn, pkg.package_number)
      order._tracking_number = tracking
      if (fetchFees && feeDetails.length < feeRefreshBudget && shouldFetchShopeeFee(order)) {
        try {
          const feeDetail = await fetchShopeeOrderFeeDetail(fetchEscrowDetail, shop, order.order_sn)
          if (feeDetail) {
            order._fee_detail = feeDetail
            feeDetails.push(feeDetail)
          }
        } catch (error) {
          warnings.push({ order_id: order.order_sn, stage: 'payment/get_escrow_detail', message: error.message })
        }
      }
    }

    const saved_fee_details = await saveOrderFeeDetails(env, feeDetails)
    const payload = buildShopeeImportPayload(shop, details, options)
    const imported = await importPayload(env, cors, payload)
    // Advance the watermark only after a clean list + successful import;
    // any list warning keeps the old watermark so the next run retries
    // the same window (idempotent through the import change filter).
    let watermarkAdvanced = false
    if (useWatermark && !listWarnings.length && maxUpdateEpoch > 0) {
      const advance = await advanceSyncWatermark(env, { platform: 'shopee', shop, flow: 'orders', epoch: maxUpdateEpoch, fetched: orderSns.length }).catch(() => ({ advanced: false }))
      watermarkAdvanced = Boolean(advance.advanced)
    }
    return {
      shop: shop.shop_name,
      watermark_advanced: watermarkAdvanced,
      fetched: orderSns.length,
      imported_orders: imported.imported_orders || 0,
      imported_items: imported.imported_items || 0,
      skipped_unchanged: changedFilter.skipped || 0,
      saved_fee_details,
      order_push: imported.order_push || { sent: 0, total: 0, notified: 0 },
      warnings
    }
  }
  core.importShopeeShop = importShopeeShop

  async function syncVariationPayload(env, cors, payload) {
    const request = new Request('https://worker.local/api/sync-variations', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    })
    const response = await handleVariations(request, env, cors)
    const data = await response.json()
    if (!response.ok) throw new Error(data.error || JSON.stringify(data))
    return data
  }
  core.syncVariationPayload = syncVariationPayload

  function parseBooleanOption(value, defaultValue = false) {
    if (value === undefined || value === null || value === '') return defaultValue
    if (typeof value === 'boolean') return value
    const normalized = String(value).trim().toLowerCase()
    if (['1', 'true', 'yes', 'y', 'on'].includes(normalized)) return true
    if (['0', 'false', 'no', 'n', 'off'].includes(normalized)) return false
    return defaultValue
  }
  core.parseBooleanOption = parseBooleanOption

  function preserveProductStockSnapshot(products) {
    return {
      products,
      skippedOutOfStock: 0,
      skippedZeroStockVariations: 0
    }
  }
  core.preserveProductStockSnapshot = preserveProductStockSnapshot

  async function listShopeeItemIds(buildListUrl, options = {}) {
    const limit = Math.max(1, Math.min(Number(options.limit || 40) || 40, 50))
    const warnings = Array.isArray(options.warnings) ? options.warnings : []
    const ids = []
    let offset = Math.max(Number(options.offset || 0) || 0, 0)
    let hasMore = false

    while (ids.length < limit) {
      const pageSize = Math.min(50, limit - ids.length)
      let data
      try {
        data = await fetchShopeeJson(buildListUrl, {
          offset,
          page_size: pageSize,
          item_status: 'NORMAL'
        })
      } catch (error) {
        warnings.push({ stage: 'product/get_item_list', message: error.message })
        break
      }
      const items = data.response?.item || []
      for (const item of items) {
        const itemId = firstText(item.item_id)
        if (itemId) ids.push(itemId)
      }
      hasMore = Boolean(data.response?.has_next_page)
      if (!hasMore || items.length < pageSize) break
      offset += items.length
    }

    return {
      ids: [...new Set(ids)].slice(0, limit),
      next_offset: offset,
      has_more: hasMore
    }
  }
  core.listShopeeItemIds = listShopeeItemIds
}
