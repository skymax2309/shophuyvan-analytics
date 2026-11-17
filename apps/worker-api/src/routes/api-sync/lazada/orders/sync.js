import { advanceSyncWatermark, bangkokIsoFromEpoch, ensureSyncWatermarkTable, loadSyncWatermark, syncShopKey, resolveWatermarkMaxCatchupSeconds, resolveWatermarkOverlapSeconds, syncWindowStartEpoch } from '../../../../core/marketplace/sync-watermark-core.js'

export function installApiSyncLazadaOrdersSync(core) {
  const ORDER_SOURCE_MODES = core.ORDER_SOURCE_MODES
  const buildLazadaOrderWindow = (...args) => core.buildLazadaOrderWindow(...args)
  const callLazadaWithShop = (...args) => core.callLazadaWithShop(...args)
  const cleanCarrier = (...args) => core.cleanCarrier(...args)
  const cleanText = (...args) => core.cleanText(...args)
  const compactFeeDetail = (...args) => core.compactFeeDetail(...args)
  const feeDetailToPayload = (...args) => core.feeDetailToPayload(...args)
  const firstText = (...args) => core.firstText(...args)
  const importOrdersV2 = core.importOrdersV2
  const mapLazadaTraceStatus = (...args) => core.mapLazadaTraceStatus(...args)
  const mapPlatformStatus = (...args) => core.mapPlatformStatus(...args)
  const normalizeLazadaDate = (...args) => core.normalizeLazadaDate(...args)
  const marketplaceContactFromLazadaOrder = (...args) => core.marketplaceContactFromLazadaOrder(...args)
  const nowBangkokText = core.nowBangkokText
  const pickFee = (...args) => core.pickFee(...args)
  const preferOrderOrItems = (...args) => core.preferOrderOrItems(...args)
  const saveOrderFeeDetails = (...args) => core.saveOrderFeeDetails(...args)
  const saveOrderTrackingCore = (...args) => core.saveOrderTrackingCore(...args)
  const upsertMarketplaceCustomerContact = (...args) => core.upsertMarketplaceCustomerContact(...args)
  const toMoney = (...args) => core.toMoney(...args)
  const trackingSummary = (...args) => core.trackingSummary(...args)
  const uniqueTexts = (...args) => core.uniqueTexts(...args)

  // Durable, shop-scoped pagination state in the existing canonical D1
  // watermark table, isolated under its own flow (no production DDL change).
  // last_error holds cursor JSON only for this dedicated flow, not an error.
  const LAZADA_BACKLOG_CURSOR_FLOW = 'orders_backlog_cursor'

  async function loadLazadaBacklogCursor(env, shop) {
    await ensureSyncWatermarkTable(env)
    const row = await env.DB.prepare(
      'SELECT watermark_epoch, last_fetched, last_error FROM marketplace_sync_watermarks WHERE platform = ? AND shop_key = ? AND flow = ? LIMIT 1'
    ).bind('lazada', syncShopKey(shop), LAZADA_BACKLOG_CURSOR_FLOW).first()
    if (!row) return null
    let window
    try { window = JSON.parse(row.last_error || '') } catch { throw new Error('LAZADA_BACKLOG_CURSOR_CORRUPT') }
    const nextOffset = Number(row.last_fetched)
    const maxUpdatedEpoch = Number(row.watermark_epoch)
    if (!window || window.version !== 1 ||
        !Number.isFinite(Date.parse(window.from)) || !Number.isFinite(Date.parse(window.to)) ||
        !Number.isSafeInteger(nextOffset) || nextOffset <= 0 ||
        !Number.isSafeInteger(maxUpdatedEpoch) || maxUpdatedEpoch < 0) {
      throw new Error('LAZADA_BACKLOG_CURSOR_CORRUPT')
    }
    return { from: window.from, to: window.to, nextOffset, maxUpdatedEpoch }
  }

  async function saveLazadaBacklogCursor(env, shop, cursor) {
    await ensureSyncWatermarkTable(env)
    const payload = JSON.stringify({ version: 1, from: cursor.from, to: cursor.to })
    await env.DB.prepare(
      "INSERT INTO marketplace_sync_watermarks (platform, shop_key, flow, watermark_epoch, last_status, last_error, last_fetched, updated_at) VALUES (?, ?, ?, ?, 'catch_up_pending', ?, ?, datetime('now', '+7 hours')) " +
      "ON CONFLICT(platform, shop_key, flow) DO UPDATE SET watermark_epoch=excluded.watermark_epoch, last_status=excluded.last_status, last_error=excluded.last_error, last_fetched=excluded.last_fetched, updated_at=excluded.updated_at"
    ).bind('lazada', syncShopKey(shop), LAZADA_BACKLOG_CURSOR_FLOW, cursor.maxUpdatedEpoch, payload, cursor.nextOffset).run()
  }

  async function clearLazadaBacklogCursor(env, shop) {
    await env.DB.prepare(
      'DELETE FROM marketplace_sync_watermarks WHERE platform = ? AND shop_key = ? AND flow = ?'
    ).bind('lazada', syncShopKey(shop), LAZADA_BACKLOG_CURSOR_FLOW).run()
  }

  function parseLazadaSyncBooleanOption(value, defaultValue = true) {
    if (value === undefined || value === null || value === '') return defaultValue
    if (typeof value === 'boolean') return value
    const text = cleanText(value).toLowerCase()
    return !['0', 'false', 'off', 'no'].includes(text)
  }
  core.parseLazadaSyncBooleanOption = parseLazadaSyncBooleanOption

  async function listLazadaOrders(env, shop, options = {}) {
    const limit = Math.max(1, Math.min(Number(options.limit || 100) || 100, 300))
    const startOffset = Math.max(0, Number(options.offset || 0) || 0)
    const window = buildLazadaOrderWindow(options)
    // Change-only sync: options.watermarkFromIso is computed by the
    // watermark core (overlap-reduced and catch-up-capped), so it is
    // authoritative in both directions: it narrows the window in steady
    // state and widens it when a stale watermark must catch up after a
    // pause. Ignoring an older watermark here would silently skip orders.
    if (options.watermarkToIso) window.update_before = options.watermarkToIso
    if (options.watermarkFromIso) {
      const watermarkMs = Date.parse(options.watermarkFromIso)
      if (Number.isFinite(watermarkMs)) {
        window.update_after = options.watermarkFromIso
      }
    }
    const warnings = Array.isArray(options.warnings) ? options.warnings : []
    const rows = []
    let offset = startOffset
    let useUpdatedWindow = true
    let exhausted = false
    let reportedTotal = null

    while (rows.length < limit) {
      const batchLimit = Math.min(100, limit - rows.length)
      let data
      try {
        const params = useUpdatedWindow
          ? {
              update_after: window.update_after,
              update_before: window.update_before,
              sort_by: 'updated_at',
              sort_direction: 'DESC',
              limit: String(batchLimit),
              offset: String(offset)
            }
          : {
              created_after: window.update_after,
              created_before: window.update_before,
              sort_by: 'created_at',
              sort_direction: 'DESC',
              limit: String(batchLimit),
              offset: String(offset)
            }
        data = await callLazadaWithShop(env, shop, '/orders/get', params)
      } catch (error) {
        if (useUpdatedWindow) {
          warnings.push({
            stage: 'orders/get',
            message: `Lazada không nhận update_after/update_before, tự động chuyển sang created_after/created_before: ${error.message}`
          })
          useUpdatedWindow = false
          continue
        }
        warnings.push({ stage: 'orders/get', message: error.message })
        break
      }

      const batch = Array.isArray(data?.data?.orders) ? data.data.orders : []
      const total = Number(data?.data?.countTotal)
      if (data?.data?.countTotal !== undefined && Number.isSafeInteger(total) && total >= 0) reportedTotal = total
      rows.push(...batch)
      offset += batch.length
      if (batch.length < batchLimit || (reportedTotal !== null && offset >= reportedTotal)) {
        exhausted = true
        break
      }
    }

    if (options.pageState) {
      options.pageState.exhausted = exhausted
      options.pageState.nextOffset = startOffset + rows.length
      options.pageState.reportedTotal = reportedTotal
    }
    return rows.slice(0, limit)
  }
  core.listLazadaOrders = listLazadaOrders

  async function getLazadaSellerIdForShop(env, shop) {
    const data = await callLazadaWithShop(env, shop, '/seller/get')
    return cleanText(data?.data?.seller_id)
  }

  async function getLazadaTraceForShop(env, shop, sellerId, orderId, packageIds) {
    if (!orderId || !packageIds.length) return null
    // Lazada Open Platform đặt tên tham số trace là ofcPackageIdList, không phải dạng snake_case.
    return callLazadaWithShop(env, shop, '/logistic/order/trace', {
      order_id: orderId,
      locale: 'vi_VN',
      ofcPackageIdList: JSON.stringify(packageIds)
    })
  }

  function normalizeLazadaCarrier(order, firstItem) {
    return cleanCarrier(firstText(
      order?.shipment_provider,
      order?.shipping_provider,
      order?.shipping_provider_type,
      order?.logistics_provider,
      order?.delivery_provider,
      order?.delivery_type,
      order?.delivery_option,
      firstItem?.shipment_provider,
      firstItem?.shipping_provider,
      firstItem?.shipping_provider_type,
      firstItem?.logistics_provider,
      firstItem?.delivery_provider,
      firstItem?.delivery_type,
      firstItem?.delivery_option
    ))
  }
  core.normalizeLazadaCarrier = normalizeLazadaCarrier

  function normalizeLazadaTracking(order, firstItem) {
    return firstText(
      order?.tracking_number,
      order?.tracking_no,
      order?.tracking_code,
      firstItem?.tracking_code,
      firstItem?.tracking_number,
      firstItem?.tracking_no
    )
  }
  core.normalizeLazadaTracking = normalizeLazadaTracking

  function normalizeLazadaPaymentMethod(order = {}, firstItem = {}) {
    return firstText(
      order.payment_method,
      order.PaymentMethod,
      order.paymentMethod,
      order.payment_type,
      order.pay_method,
      firstItem.payment_method,
      firstItem.PaymentMethod
    )
  }
  core.normalizeLazadaPaymentMethod = normalizeLazadaPaymentMethod

  function normalizeLazadaCustomerNote(order = {}, firstItem = {}) {
    return firstText(
      order.remarks,
      order.Remarks,
      order.buyer_note,
      order.customer_note,
      order.note,
      order.extra_attributes?.remarks,
      firstItem.remarks,
      firstItem.buyer_note,
      firstItem.customer_note
    )
  }
  core.normalizeLazadaCustomerNote = normalizeLazadaCustomerNote

  function firstArrayText(value) {
    if (!Array.isArray(value)) return ''
    for (const item of value) {
      const text = cleanText(item)
      if (text) return text
    }
    return ''
  }
  core.firstArrayText = firstArrayText

  function normalizeLazadaItemImage(item) {
    return firstText(
      item?.product_main_image,
      item?.product_image,
      item?.product_picture,
      item?.sku_image,
      item?.item_image,
      item?.image,
      item?.main_image,
      item?.thumbnail,
      item?.pic_url,
      firstArrayText(item?.Images),
      firstArrayText(item?.images),
      firstArrayText(item?.product_images)
    )
  }
  core.normalizeLazadaItemImage = normalizeLazadaItemImage

  function normalizeLazadaFeeDetail(shop, order, items) {
    const orderId = cleanText(order?.order_id)
    if (!orderId) return null
    return compactFeeDetail({
      order_id: orderId,
      platform: 'lazada',
      shop: shop.shop_name || shop.user_name || String(shop.api_shop_id || ''),
      source: 'lazada.orders.get+order.items.get',
      fee_commission: preferOrderOrItems(order, items,
        ['commission', 'commission_amount', 'platform_commission', 'fee_commission', 'seller_commission'],
        ['commission', 'commission_amount', 'platform_commission', 'fee_commission', 'seller_commission']
      ),
      fee_payment: preferOrderOrItems(order, items,
        ['payment_fee', 'transaction_fee', 'fee_payment', 'seller_transaction_fee'],
        ['payment_fee', 'transaction_fee', 'fee_payment', 'seller_transaction_fee']
      ),
      fee_service: preferOrderOrItems(order, items,
        ['service_fee', 'fee_service', 'seller_service_fee', 'processing_fee'],
        ['service_fee', 'fee_service', 'seller_service_fee', 'processing_fee']
      ),
      fee_handling: preferOrderOrItems(order, items,
        ['handling_fee', 'lazada_handling_fee', 'package_fee'],
        ['handling_fee', 'lazada_handling_fee', 'package_fee']
      ),
      fee_affiliate: preferOrderOrItems(order, items,
        ['affiliate_fee', 'affiliate_commission', 'fee_affiliate'],
        ['affiliate_fee', 'affiliate_commission', 'fee_affiliate']
      ),
      fee_ads: preferOrderOrItems(order, items,
        ['ads_fee', 'marketing_fee', 'sponsored_fee', 'fee_ads'],
        ['ads_fee', 'marketing_fee', 'sponsored_fee', 'fee_ads']
      ),
      fee_shipping: preferOrderOrItems(order, items,
        ['seller_shipping_fee', 'shipping_fee_seller', 'actual_shipping_fee', 'logistics_fee', 'shipment_fee'],
        ['seller_shipping_fee', 'shipping_fee_seller', 'actual_shipping_fee', 'logistics_fee', 'shipment_fee']
      ),
      tax_vat: preferOrderOrItems(order, items,
        ['vat_amount', 'tax_vat', 'seller_tax'],
        ['vat_amount', 'tax_vat', 'seller_tax']
      ),
      tax_pit: preferOrderOrItems(order, items,
        ['withholding_tax', 'tax_pit', 'pit_amount'],
        ['withholding_tax', 'tax_pit', 'pit_amount']
      ),
      settlement: pickFee(order, ['seller_income', 'seller_amount', 'payout_amount', 'settlement_amount']),
      raw_data: JSON.stringify({ order, sample_items: (items || []).slice(0, 3) }).slice(0, 12000)
    })
  }
  core.normalizeLazadaFeeDetail = normalizeLazadaFeeDetail

  function buildLazadaImportPayload(shop, orderRows, itemRowsByOrder, traceStatusByOrder = new Map()) {
    const payload = {
      source_mode: ORDER_SOURCE_MODES.API_SYNC,
      source_detail: 'Open Platform API Lazada kéo đơn và trạng thái theo thời gian thực.',
      source_updated_at: nowBangkokText(),
      orders: [],
      items: [],
      feeDetails: []
    }

    for (const order of orderRows) {
      const orderId = cleanText(order?.order_id)
      if (!orderId) continue

      const items = itemRowsByOrder.get(orderId) || []
      const feeDetail = normalizeLazadaFeeDetail(shop, order, items)
      if (feeDetail) payload.feeDetails.push(feeDetail)
      const firstItem = items[0] || {}
      const paymentMethod = normalizeLazadaPaymentMethod(order, firstItem)
      const customerNote = normalizeLazadaCustomerNote(order, firstItem)
      const rawStatus = firstText(
        Array.isArray(order?.statuses) ? order.statuses[0] : '',
        firstItem.status,
        firstItem.item_status,
        firstItem.order_item_status,
        'pending'
      ).toLowerCase()
      const carrier = normalizeLazadaCarrier(order, firstItem)
      const tracking = normalizeLazadaTracking(order, firstItem)
      let mapped = mapPlatformStatus('lazada', rawStatus, carrier, tracking)
      const itemStatus = firstText(firstItem.status, firstItem.item_status, firstItem.order_item_status).toLowerCase()
      if (itemStatus) mapped = mapPlatformStatus('lazada', itemStatus, carrier, tracking)
      const traceMapped = traceStatusByOrder.get(orderId)
      if (traceMapped) mapped = traceMapped

      let itemTotal = 0
      for (const item of items) {
        const qty = Number(item.quantity || item.qty || 1) || 1
        const price = toMoney(item.item_price || item.paid_price || item.price || item.unit_price)
        itemTotal += price * qty
        payload.items.push({
          order_id: orderId,
          sku: firstText(item.sku, item.seller_sku, item.shop_sku),
          product_name: firstText(item.name, item.product_name, item.item_name, 'San pham Lazada'),
          variation_name: firstText(item.variation, item.variation_name, item.sku_name),
          qty,
          revenue_line: price * qty,
          image_url: normalizeLazadaItemImage(item)
        })
      }

      const revenue = toMoney(order.price || order.order_total || order.total_amount) || itemTotal
      const paymentTime = normalizeLazadaDate(order.payment_time || order.paid_at || order.payment_at || order.pay_time)
      payload.orders.push({
        order_id: orderId,
        shop: shop.shop_name || shop.user_name || String(shop.api_shop_id || ''),
        platform: 'lazada',
        customer_name: firstText(order.customer_first_name, order.customer_name, order.address_shipping?.first_name, 'Khach Lazada'),
        payment_method: paymentMethod,
        payment_method_source: paymentMethod ? 'lazada_open_platform:/orders/get' : '',
        payment_time: paymentTime,
        payment_time_source: paymentTime ? 'lazada_open_platform:/orders/get.payment_time' : '',
        customer_note: customerNote,
        customer_note_source: customerNote ? 'lazada_open_platform:/orders/get.remarks' : '',
        order_date: normalizeLazadaDate(order.created_at || order.created_time || order.create_time),
        source_updated_at: normalizeLazadaDate(order.updated_at || order.updated_time || order.update_time) || nowBangkokText(),
        revenue,
        raw_revenue: revenue,
        shipping_fee: toMoney(order.shipping_fee),
        shipping_carrier: carrier,
        tracking_number: tracking,
        oms_status: mapped.oms,
        order_type: mapped.type,
        cancel_reason: mapped.reason || '',
        shipping_status: mapped.shipping,
        ...feeDetailToPayload(feeDetail)
      })
    }

    return payload
  }
  core.buildLazadaImportPayload = buildLazadaImportPayload

  async function filterChangedLazadaOrders(env, orderRows = [], shop = {}) {
    const rows = Array.isArray(orderRows) ? orderRows.filter(order => cleanText(order?.order_id)) : []
    const orderIds = [...new Set(rows.map(order => cleanText(order.order_id)).filter(Boolean))]
    if (!orderIds.length) return { orders: [], skipped: 0, owner_conflicts: 0, owner_conflict_order_ids: [] }
    // SHV-LAZADA-REALTIME-20261116 (A3): ORDER_ID_OWNER_CONFLICT pre-check,
    // mirroring the import-orders-v2 409 guard. Comparison matches that guard
    // (exact cleanText platform+shop). Rows without owner info are not
    // provable conflicts at list stage; the 409 guard stays the backstop.
    const expectedShopNames = new Set(
      [shop.shop_name, shop.user_name, shop.api_shop_id].map(cleanText).filter(Boolean)
    )

    const placeholders = orderIds.map(() => '?').join(',')
    const { results } = await env.DB.prepare(`
      SELECT order_id,
             COALESCE(platform, '') AS platform,
             COALESCE(shop, '') AS shop,
             COALESCE(source_mode, '') AS source_mode,
             COALESCE(source_updated_at, '') AS source_updated_at,
             revenue
      FROM orders_v2
      WHERE order_id IN (${placeholders})
    `).bind(...orderIds).all()
    const existing = new Map((results || []).map(row => [cleanText(row.order_id), row]))
    const changed = []
    let skipped = 0
    let ownerConflicts = 0
    const ownerConflictOrderIds = []

    for (const order of rows) {
      const orderId = cleanText(order.order_id)
      const current = existing.get(orderId)
      if (current) {
        const existingPlatform = cleanText(current.platform)
        const existingShop = cleanText(current.shop)
        const ownerConflict =
          (existingPlatform && existingPlatform !== 'lazada') ||
          (existingShop && !expectedShopNames.has(existingShop))
        if (ownerConflict) {
          ownerConflicts += 1
          ownerConflictOrderIds.push(orderId)
          continue
        }
      }
      const remoteUpdatedAt = normalizeLazadaDate(order.updated_at || order.updated_time || order.update_time)
      const sameApiSource = current
        && cleanText(current.source_mode).toLowerCase() === ORDER_SOURCE_MODES.API_SYNC
      if (sameApiSource && remoteUpdatedAt && cleanText(current.source_updated_at) >= remoteUpdatedAt) {
        // Only API-owned exact-second revenue corrections pass; older rows remain blocked.
        const sameSecond = cleanText(current.source_updated_at) === remoteUpdatedAt
        const rawTotal = order.price || order.order_total || order.total_amount
        const remoteTotal = Number(rawTotal)
        const storedTotal = Number(current.revenue)
        const correctedTotal = [
          sameSecond, rawTotal !== undefined, rawTotal !== null,
          String(rawTotal).trim() !== '', Number.isFinite(remoteTotal), remoteTotal > 0,
          Number.isFinite(storedTotal), Math.abs(storedTotal - remoteTotal) > 0.01
        ].every(Boolean)
        if (!correctedTotal) {
          skipped += 1
          continue
        }
      }
      changed.push(order)
    }
    return { orders: changed, skipped, owner_conflicts: ownerConflicts, owner_conflict_order_ids: ownerConflictOrderIds }
  }
  async function importLazadaShop(env, cors, shop, options = {}) {
    const warnings = []
    const useWatermark = options.use_watermark === true || options.useWatermark === true
    const backlogCursor = useWatermark ? await loadLazadaBacklogCursor(env, shop) : null
    let watermarkFromIso = backlogCursor?.from || ''
    if (useWatermark && !backlogCursor) {
      const watermark = await loadSyncWatermark(env, { platform: 'lazada', shop, flow: 'orders' }).catch(() => null)
      if (watermark?.epoch) {
        const startEpoch = syncWindowStartEpoch({
          nowEpoch: Math.floor(Date.now() / 1000),
          lookbackSeconds: Math.max(1, Math.min(Number(options.days || 15) || 15, 120)) * 86400,
          watermarkEpoch: watermark.epoch,
          overlapSeconds: resolveWatermarkOverlapSeconds(env, options),
          maxCatchupSeconds: resolveWatermarkMaxCatchupSeconds(env, options)
        })
        watermarkFromIso = bangkokIsoFromEpoch(startEpoch)
      }
    }
    const scanWindow = useWatermark ? buildLazadaOrderWindow(options) : null
    if (useWatermark && !watermarkFromIso) watermarkFromIso = scanWindow.update_after
    const scanFrom = backlogCursor?.from || watermarkFromIso
    const scanTo = backlogCursor?.to || scanWindow?.update_before
    const pageState = {}
    let orderRows = await listLazadaOrders(env, shop, {
      ...options, warnings, pageState,
      ...(useWatermark ? {
        watermarkFromIso: scanFrom,
        watermarkToIso: scanTo,
        offset: backlogCursor?.nextOffset ?? (options.offset || 0)
      } : {})
    })
    const fetchedRows = orderRows
    const maxUpdatedEpoch = fetchedRows.reduce((max, row) => {
      const text = normalizeLazadaDate(row?.updated_at || row?.updated_time || row?.update_time || '')
      if (!text) return max
      const ms = Date.parse(`${text.replace(' ', 'T')}+07:00`)
      return Number.isFinite(ms) ? Math.max(max, Math.floor(ms / 1000)) : max
    }, 0)
    const changedFilter = await filterChangedLazadaOrders(env, orderRows, shop)
    orderRows = changedFilter.orders
    const itemRowsByOrder = new Map()
    const failedItemOrders = new Set()
    const traceStatusByOrder = new Map()
    let traced = 0
    const focusedShopSync = !!cleanText(options.shop)
    const fetchTrace = parseLazadaSyncBooleanOption(options.fetch_trace ?? options.fetchTrace, true)
    const requestedTraceBudget = Number(options.trace_budget ?? options.traceBudget)
    const defaultTraceBudget = focusedShopSync ? Math.min(orderRows.length, 12) : Math.min(orderRows.length, 4)
    const traceBudget = fetchTrace
      ? Math.max(0, Math.min(orderRows.length, Number.isFinite(requestedTraceBudget) ? requestedTraceBudget : defaultTraceBudget))
      : 0

    for (const order of orderRows) {
      const orderId = cleanText(order?.order_id)
      if (!orderId) continue
      try {
        const data = await callLazadaWithShop(env, shop, '/order/items/get', { order_id: orderId })
        const items = Array.isArray(data?.data) ? data.data : []
        itemRowsByOrder.set(orderId, items)
        const packageIds = uniqueTexts(items.map(item => item.package_id || item.ofc_package_id))
        if (packageIds.length && traced < traceBudget) {
          try {
            const traceData = await getLazadaTraceForShop(env, shop, '', orderId, packageIds)
            const traceMapped = mapLazadaTraceStatus(traceData)
            if (traceMapped) traceStatusByOrder.set(orderId, traceMapped)
            const summary = trackingSummary(traceData)
            await saveOrderTrackingCore(env, {
              order_id: orderId,
              platform: 'lazada',
              shop: shop.shop_name || shop.user_name || String(shop.api_shop_id || ''),
              tracking_number: normalizeLazadaTracking(order, items[0] || {}),
              logistics_provider: normalizeLazadaCarrier(order, items[0] || {}),
              tracking_status_core: firstText(summary.latest_status, summary.latest_description),
              tracking_source: 'lazada_open_platform:/logistic/order/trace',
              events: summary.events || [],
              raw_data: traceData
            })
            traced++
          } catch (traceError) {
            warnings.push({ order_id: orderId, stage: 'logistic/order/trace', message: traceError.message })
          }
        }
      } catch (error) {
        warnings.push({ order_id: orderId, stage: 'order/items/get', message: error.message })
        failedItemOrders.add(orderId)
      }
    }

    // Never persist a source revision without its items: otherwise a retry
    // would incorrectly classify the order as already up-to-date.
    const readyRows = orderRows.filter(order => !failedItemOrders.has(cleanText(order?.order_id)))
    const payload = buildLazadaImportPayload(shop, readyRows, itemRowsByOrder, traceStatusByOrder)
    let saved_customer_contacts = 0
    for (const order of readyRows) {
      const contact = marketplaceContactFromLazadaOrder(shop, order)
      const savedContact = await upsertMarketplaceCustomerContact(env, contact)
      if (savedContact.status === 'ok') saved_customer_contacts += 1
    }
    const saved_fee_details = await saveOrderFeeDetails(env, payload.feeDetails)
    const imported = await importPayload(env, cors, payload)
    // SHV-LAZADA-REALTIME-20261116 (A3): explicit coverage. The
    // update_after -> created_after fallback (an 'orders/get' warning) and a
    // run with no usable updated_at are DEGRADED, never healthy realtime.
    // The watermark already refuses to advance on fallback / partial import.
    const fallbackToCreatedWindow = warnings.some(warning => warning?.stage === 'orders/get')
    const missingUpdatedAtCount = fetchedRows.reduce((count, row) => {
      const text = normalizeLazadaDate(row?.updated_at || row?.updated_time || row?.update_time || '')
      return count + (text ? 0 : 1)
    }, 0)
    const coverage = fallbackToCreatedWindow
      ? 'degraded_created_window'
      : (fetchedRows.length > 0 && missingUpdatedAtCount >= fetchedRows.length ? 'degraded_missing_updated_at' : 'full')
    // Advance only when the orders/get stage stayed clean (no fallback to
    // the created_at window and no list error); otherwise the next run
    // retries the same window and the change filter deduplicates.
    let watermarkAdvanced = false
    const importedOrders = Number(imported?.imported_orders || 0)
    const maxScanUpdatedEpoch = Math.max(backlogCursor?.maxUpdatedEpoch || 0, maxUpdatedEpoch)
    // Never advance a cursor or watermark on partial remote reads, item
    // errors, ownership conflicts, missing timestamps, or partial D1 import.
    const safePage = !warnings.some(warning => ['orders/get', 'order/items/get'].includes(warning?.stage)) &&
      changedFilter.owner_conflicts === 0 && missingUpdatedAtCount === 0 &&
      importedOrders >= orderRows.length
    let catchUpPending = useWatermark && (!safePage || Boolean(backlogCursor) || !pageState.exhausted)
    let backlogNextOffset = backlogCursor?.nextOffset || 0
    if (useWatermark && safePage) {
      if (pageState.exhausted) {
        if (maxScanUpdatedEpoch > 0) {
          const advance = await advanceSyncWatermark(env, {
            platform: 'lazada', shop, flow: 'orders', epoch: maxScanUpdatedEpoch,
            fetched: (backlogCursor?.nextOffset || 0) + fetchedRows.length
          })
          watermarkAdvanced = Boolean(advance.advanced)
        }
        if (backlogCursor) await clearLazadaBacklogCursor(env, shop)
        catchUpPending = false
        backlogNextOffset = 0
      } else if (fetchedRows.length > 0) {
        backlogNextOffset = pageState.nextOffset
        await saveLazadaBacklogCursor(env, shop, {
          from: scanFrom, to: scanTo, nextOffset: backlogNextOffset,
          maxUpdatedEpoch: maxScanUpdatedEpoch
        })
        catchUpPending = true
      }
    }
    return {
      catch_up_pending: Boolean(catchUpPending),
      backlog_next_offset: backlogNextOffset,
      shop: shop.shop_name,
      watermark_advanced: watermarkAdvanced,
      coverage,
      degraded: coverage !== 'full',
      coverage_reasons: fallbackToCreatedWindow
        ? ['degraded_created_window']
        : (coverage === 'degraded_missing_updated_at' ? ['degraded_missing_updated_at'] : []),
      fallback_to_created_window: fallbackToCreatedWindow,
      missing_updated_at_count: missingUpdatedAtCount,
      max_updated_epoch: maxUpdatedEpoch,
      owner_conflicts: changedFilter.owner_conflicts || 0,
      owner_conflict_order_ids: changedFilter.owner_conflict_order_ids || [],
      fetched: orderRows.length,
      imported_orders: imported.imported_orders || 0,
      imported_items: imported.imported_items || 0,
      skipped_unchanged: changedFilter.skipped || 0,
      traced,
      saved_customer_contacts,
      saved_fee_details,
      order_push: imported.order_push || { sent: 0, total: 0, notified: 0 },
      warnings
    }
  }
  core.importLazadaShop = importLazadaShop

  async function importPayload(env, cors, payload) {
    if (!payload.orders.length) return { imported_orders: 0, imported_items: 0, skipped: 0 }
    const request = new Request('https://worker.local/api/import-orders-v2', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    })
    const response = await importOrdersV2(request, env, cors)
    const data = await response.json()
    if (!response.ok) throw new Error(data.error || JSON.stringify(data))
    return data
  }
  core.importPayload = importPayload
}
