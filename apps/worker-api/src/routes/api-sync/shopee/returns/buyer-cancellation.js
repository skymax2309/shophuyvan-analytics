import { mutateOrderWorkflowState } from '../../../../core/orders/status-mutation-core.js'

export function installBuyerCancellationActions(core) {
  const LAZADA_REVERSE_CANCEL_SELLER_DECIDE_PATH = core.LAZADA_REVERSE_CANCEL_SELLER_DECIDE_PATH
  const SHOPEE_ORDER_HANDLE_BUYER_CANCELLATION_PATH = core.SHOPEE_ORDER_HANDLE_BUYER_CANCELLATION_PATH
  const callLazadaWithShop = (...args) => core.callLazadaWithShop(...args)
  const cleanText = (...args) => core.cleanText(...args)
  const ensureReturnReverseLedgerTable = core.ensureReturnReverseLedgerTable
  const fetchShopeeJsonPost = (...args) => core.fetchShopeeJsonPost(...args)
  const getApiShops = (...args) => core.getApiShops(...args)
  const getShopeeAppFromRow = core.getShopeeAppFromRow
  const signShopeeUrl = (...args) => core.signShopeeUrl(...args)

  function normalizeBuyerCancellationOperation(value) {
    const text = cleanText(value).toUpperCase()
    if (['ACCEPT', 'AGREE', 'YES', 'DONG_Y', 'DONG Y'].includes(text)) return 'ACCEPT'
    if (['REJECT', 'DECLINE', 'NO', 'TU_CHOI', 'TU CHOI'].includes(text)) return 'REJECT'
    return ''
  }
  core.normalizeBuyerCancellationOperation = normalizeBuyerCancellationOperation

  function isConfirmedBuyerCancellation(options = {}) {
    const value = options.confirm_action ?? options.confirmAction ?? options.execute_order_action ?? options.executeOrderAction
    if (value === true) return true
    const text = cleanText(value).toLowerCase()
    return ['true', '1', 'yes', 'confirm', 'execute', 'i_understand'].includes(text)
  }
  core.isConfirmedBuyerCancellation = isConfirmedBuyerCancellation

  async function loadOrderDecisionRow(env, platform, orderId, shopFilter = '') {
    if (!orderId) return null
    const conds = ["LOWER(COALESCE(platform, '')) = ?", 'order_id = ?']
    const params = [platform, orderId]
    if (shopFilter) {
      conds.push("LOWER(TRIM(COALESCE(shop, ''))) = LOWER(TRIM(?))")
      params.push(shopFilter)
    }
    const row = await env.DB.prepare(`
      SELECT order_id, platform, shop, oms_status, shipping_status, tracking_number, shipping_carrier, cancel_reason
      FROM orders_v2
      WHERE ${conds.join(' AND ')}
      LIMIT 1
    `).bind(...params).first()
    return row || null
  }
  core.loadOrderDecisionRow = loadOrderDecisionRow

  function isBuyerCancellationPending(row = {}) {
    return cleanText(row.shipping_status || row.oms_status).toUpperCase() === 'IN_CANCEL'
  }
  core.isBuyerCancellationPending = isBuyerCancellationPending

  async function syncLocalBuyerCancellationDecision(env, row = {}, operation) {
    const orderId = cleanText(row.order_id)
    if (!orderId) return { ok: false, status: 'error', error: 'missing_order_id', changed: false }
    const accepted = operation === 'ACCEPT'
    return mutateOrderWorkflowState(env, {
      orderId,
      source: 'returns.buyerCancellationDecision',
      reason: accepted ? 'buyer_cancellation_accept' : 'buyer_cancellation_reject',
      requested: accepted
        ? { oms_status: 'CANCELLED', shipping_status: 'CANCELLED' }
        : { oms_status: 'PENDING', shipping_status: cleanText(row.tracking_number) ? 'LOGISTICS_PACKAGED' : 'LOGISTICS_REQUEST_CREATED' },
      extraColumns: {
        cancel_reason: accepted ? 'Đã đồng ý yêu cầu hủy của khách' : 'Đã từ chối yêu cầu hủy của khách'
      },
      metadata: {
        platform: cleanText(row.platform),
        shop: cleanText(row.shop),
        operation
      }
    })
  }
  core.updateLocalBuyerCancellationDecision = syncLocalBuyerCancellationDecision

  async function handleShopeeBuyerCancellationDecision(env, options = {}, orderRow = null) {
    const orderSn = cleanText(options.order_sn || options.orderSn || options.order_id || options.orderId)
    const shopFilter = cleanText(options.shop)
    const operation = normalizeBuyerCancellationOperation(options.operation || options.decision)
    const endpoint = SHOPEE_ORDER_HANDLE_BUYER_CANCELLATION_PATH
    if (!orderSn || !operation) {
      return { status: 'error', mode: 'shopee_buyer_cancellation_decide', endpoint, error: 'missing_required_fields', message: 'Thiếu order_sn/order_id hoặc operation ACCEPT/REJECT.', sent_to_shopee: false }
    }
    if (!shopFilter) {
      return { status: 'error', mode: 'shopee_buyer_cancellation_decide', endpoint, error: 'missing_shop', message: 'Cần truyền shop để tránh xác nhận nhầm đơn.', sent_to_shopee: false }
    }
    const localRow = orderRow || await loadOrderDecisionRow(env, 'shopee', orderSn, shopFilter)
    if (isConfirmedBuyerCancellation(options) && !localRow) {
      return {
        status: 'blocked',
        mode: 'shopee_buyer_cancellation_decide',
        endpoint,
        order_id: orderSn,
        message: 'Không tìm thấy đơn IN_CANCEL trong OMS. Hãy quét lại trạng thái trước khi gửi lệnh xác nhận hủy lên Shopee.',
        sent_to_shopee: false
      }
    }
    if (localRow && !isBuyerCancellationPending(localRow)) {
      return {
        status: 'blocked',
        mode: 'shopee_buyer_cancellation_decide',
        endpoint,
        message: 'Đơn này không còn ở trạng thái IN_CANCEL trong OMS. Hãy bấm Quét trạng thái rồi xử lý lại để tránh xác nhận nhầm.',
        sent_to_shopee: false,
        local_status: { oms_status: localRow.oms_status, shipping_status: localRow.shipping_status }
      }
    }
    if (!isConfirmedBuyerCancellation(options)) {
      return {
        status: 'blocked',
        mode: 'shopee_buyer_cancellation_decide',
        endpoint,
        message: 'Thao tác này xác nhận yêu cầu hủy thật trên Shopee. Gửi confirm_action=true sau khi kiểm tra đơn.',
        dry_run: true,
        sent_to_shopee: false,
        request_body: { order_sn: orderSn, operation }
      }
    }
    const shops = await getApiShops(env, 'shopee', shopFilter, 1)
    const shop = shops[0]
    if (!shop) return { status: 'error', mode: 'shopee_buyer_cancellation_decide', endpoint, error: 'shop_not_found', message: `Không tìm thấy shop Shopee API khớp ${shopFilter}`, sent_to_shopee: false }
    try {
      const app = getShopeeAppFromRow(env, shop, shop.api_partner_id || shop.shop_name || shop.user_name)
      const buildUrl = signShopeeUrl(app, endpoint, shop.access_token, shop.api_shop_id)
      const data = await fetchShopeeJsonPost(buildUrl, {}, { order_sn: orderSn, operation })
      const localMutation = await syncLocalBuyerCancellationDecision(env, localRow || { order_id: orderSn }, operation)
      return {
        status: 'ok',
        mode: 'shopee_buyer_cancellation_decide',
        endpoint,
        shop: shop.shop_name || shop.user_name || String(shop.api_shop_id || ''),
        api_shop_id: String(shop.api_shop_id || ''),
        order_id: orderSn,
        operation,
        sent_to_shopee: true,
        local_updated: localMutation.changed ? 1 : 0,
        local_sync_status: localMutation.ok ? localMutation.status : 'error',
        ...(localMutation.ok ? {} : { local_sync_error: localMutation.error || localMutation.reason || 'local_sync_failed' }),
        request_id: cleanText(data?.request_id),
        message: cleanText(data?.message || data?.msg),
        response: data?.response || data || null
      }
    } catch (error) {
      return { status: 'error', mode: 'shopee_buyer_cancellation_decide', endpoint, order_id: orderSn, operation, sent_to_shopee: true, error: 'shopee_buyer_cancellation_failed', message: error?.message || String(error) }
    }
  }
  core.handleShopeeBuyerCancellationDecision = handleShopeeBuyerCancellationDecision

  async function findLazadaCancelReverseId(env, orderId) {
    if (!orderId) return ''
    await ensureReturnReverseLedgerTable(env)
    const row = await env.DB.prepare(`
      SELECT reverse_id
      FROM marketplace_return_reverse_ledger
      WHERE LOWER(COALESCE(platform, '')) = 'lazada'
        AND order_id = ?
        AND (
          LOWER(COALESCE(ledger_kind, '')) = 'cancel'
          OR LOWER(COALESCE(request_type, '')) LIKE '%cancel%'
        )
      ORDER BY datetime(COALESCE(updated_at_bangkok, synced_at, created_at_bangkok, '1970-01-01')) DESC
      LIMIT 1
    `).bind(orderId).first()
    return cleanText(row?.reverse_id)
  }
  core.findLazadaCancelReverseId = findLazadaCancelReverseId

  async function handleLazadaBuyerCancellationDecision(env, options = {}, orderRow = null) {
    const orderId = cleanText(options.order_id || options.orderId)
    const reverseOrderId = cleanText(options.reverse_order_id || options.reverseOrderId) || await findLazadaCancelReverseId(env, orderId)
    const shopFilter = cleanText(options.shop)
    const operation = normalizeBuyerCancellationOperation(options.operation || options.decision)
    const endpoint = LAZADA_REVERSE_CANCEL_SELLER_DECIDE_PATH
    if (!orderId || !operation) return { status: 'error', mode: 'lazada_buyer_cancellation_decide', endpoint, error: 'missing_required_fields', message: 'Thiếu order_id hoặc operation ACCEPT/REJECT.', sent_to_lazada: false }
    if (!shopFilter) return { status: 'error', mode: 'lazada_buyer_cancellation_decide', endpoint, error: 'missing_shop', message: 'Cần truyền shop để tránh xác nhận nhầm đơn.', sent_to_lazada: false }
    if (!reverseOrderId) {
      return {
        status: 'blocked',
        mode: 'lazada_buyer_cancellation_decide',
        endpoint,
        order_id: orderId,
        message: 'Lazada cần reverse_order_id để xác nhận hủy. Hãy bấm đồng bộ Lazada reverse/return trước rồi xử lý lại.',
        sent_to_lazada: false
      }
    }
    const localRow = orderRow || await loadOrderDecisionRow(env, 'lazada', orderId, shopFilter)
    if (isConfirmedBuyerCancellation(options) && !localRow) {
      return {
        status: 'blocked',
        mode: 'lazada_buyer_cancellation_decide',
        endpoint,
        order_id: orderId,
        reverse_order_id: reverseOrderId,
        message: 'Không tìm thấy đơn IN_CANCEL trong OMS. Hãy đồng bộ lại đơn/reverse trước khi gửi lệnh xác nhận hủy lên Lazada.',
        sent_to_lazada: false
      }
    }
    if (localRow && !isBuyerCancellationPending(localRow)) {
      return {
        status: 'blocked',
        mode: 'lazada_buyer_cancellation_decide',
        endpoint,
        order_id: orderId,
        message: 'Đơn này không còn ở trạng thái IN_CANCEL trong OMS. Hãy bấm Quét trạng thái rồi xử lý lại để tránh xác nhận nhầm.',
        sent_to_lazada: false,
        local_status: { oms_status: localRow.oms_status, shipping_status: localRow.shipping_status }
      }
    }
    if (!isConfirmedBuyerCancellation(options)) {
      return {
        status: 'blocked',
        mode: 'lazada_buyer_cancellation_decide',
        endpoint,
        order_id: orderId,
        reverse_order_id: reverseOrderId,
        message: 'Thao tác này xác nhận yêu cầu hủy thật trên Lazada. Gửi confirm_action=true sau khi kiểm tra đơn.',
        dry_run: true,
        sent_to_lazada: false
      }
    }
    const shops = await getApiShops(env, 'lazada', shopFilter, 1)
    const shop = shops[0]
    if (!shop) return { status: 'error', mode: 'lazada_buyer_cancellation_decide', endpoint, error: 'shop_not_found', message: `Không tìm thấy shop Lazada API khớp ${shopFilter}`, sent_to_lazada: false }
    try {
      const data = await callLazadaWithShop(env, shop, endpoint, {
        reverse_order_id: reverseOrderId,
        agree_cancel: operation === 'ACCEPT' ? 'true' : 'false',
        ...(options.reason_code || options.reasonCode ? { reason_code: cleanText(options.reason_code || options.reasonCode) } : {})
      })
      const localMutation = await syncLocalBuyerCancellationDecision(env, localRow || { order_id: orderId }, operation)
      return {
        status: 'ok',
        mode: 'lazada_buyer_cancellation_decide',
        endpoint,
        shop: shop.shop_name || shop.user_name || String(shop.api_shop_id || ''),
        api_shop_id: String(shop.api_shop_id || ''),
        order_id: orderId,
        reverse_order_id: reverseOrderId,
        operation,
        sent_to_lazada: true,
        local_updated: localMutation.changed ? 1 : 0,
        local_sync_status: localMutation.ok ? localMutation.status : 'error',
        ...(localMutation.ok ? {} : { local_sync_error: localMutation.error || localMutation.reason || 'local_sync_failed' }),
        request_id: cleanText(data?.request_id),
        message: cleanText(data?.message || data?.msg),
        response: data?.data || data || null
      }
    } catch (error) {
      return { status: 'error', mode: 'lazada_buyer_cancellation_decide', endpoint, order_id: orderId, reverse_order_id: reverseOrderId, operation, sent_to_lazada: true, error: 'lazada_buyer_cancellation_failed', message: error?.message || String(error) }
    }
  }
  core.handleLazadaBuyerCancellationDecision = handleLazadaBuyerCancellationDecision

  async function handleBuyerCancellationDecision(env, options = {}) {
    const platform = cleanText(options.platform).toLowerCase()
    const orderId = cleanText(options.order_id || options.orderId || options.order_sn || options.orderSn)
    if (!platform || !orderId) return { status: 'error', error: 'missing_required_fields', message: 'Thiếu platform hoặc order_id.', sent_to_marketplace: false }
    const row = await loadOrderDecisionRow(env, platform, orderId, cleanText(options.shop))
    if (platform === 'shopee') return handleShopeeBuyerCancellationDecision(env, { ...options, order_sn: orderId }, row)
    if (platform === 'lazada') return handleLazadaBuyerCancellationDecision(env, { ...options, order_id: orderId }, row)
    return {
      status: 'blocked',
      mode: 'buyer_cancellation_decide',
      platform,
      order_id: orderId,
      message: 'Sàn này chưa có endpoint xác nhận hủy khách yêu cầu trong OMS. Shop không API xử lý bằng thao tác tay có log.',
      sent_to_marketplace: false
    }
  }
  core.handleBuyerCancellationDecision = handleBuyerCancellationDecision
}
