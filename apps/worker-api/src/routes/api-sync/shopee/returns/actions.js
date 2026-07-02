import { installBuyerCancellationActions } from './buyer-cancellation.js'

export function installApiSyncShopeeReturnsActions(core) {
  const LAZADA_REVERSE_CANCEL_SELLER_DECIDE_PATH = core.LAZADA_REVERSE_CANCEL_SELLER_DECIDE_PATH
  const SHOPEE_ORDER_HANDLE_BUYER_CANCELLATION_PATH = core.SHOPEE_ORDER_HANDLE_BUYER_CANCELLATION_PATH
  const SHOPEE_RETURNS_ACCEPT_OFFER_PATH = core.SHOPEE_RETURNS_ACCEPT_OFFER_PATH
  const SHOPEE_RETURNS_CANCEL_DISPUTE_PATH = core.SHOPEE_RETURNS_CANCEL_DISPUTE_PATH
  const SHOPEE_RETURNS_CONFIRM_PATH = core.SHOPEE_RETURNS_CONFIRM_PATH
  const SHOPEE_RETURNS_DISPUTE_PATH = core.SHOPEE_RETURNS_DISPUTE_PATH
  const SHOPEE_RETURNS_GET_AVAILABLE_SOLUTIONS_PATH = core.SHOPEE_RETURNS_GET_AVAILABLE_SOLUTIONS_PATH
  const SHOPEE_RETURNS_GET_RETURN_DETAIL_PATH = core.SHOPEE_RETURNS_GET_RETURN_DETAIL_PATH
  const SHOPEE_RETURNS_GET_RETURN_DISPUTE_REASON_PATH = core.SHOPEE_RETURNS_GET_RETURN_DISPUTE_REASON_PATH
  const SHOPEE_RETURNS_GET_RETURN_LIST_PATH = core.SHOPEE_RETURNS_GET_RETURN_LIST_PATH
  const SHOPEE_RETURNS_GET_SHIPPING_CARRIER_PATH = core.SHOPEE_RETURNS_GET_SHIPPING_CARRIER_PATH
  const SHOPEE_RETURNS_OFFER_PATH = core.SHOPEE_RETURNS_OFFER_PATH
  const SHOPEE_RETURNS_QUERY_PROOF_PATH = core.SHOPEE_RETURNS_QUERY_PROOF_PATH
  const SHOPEE_RETURNS_UPLOAD_PROOF_PATH = core.SHOPEE_RETURNS_UPLOAD_PROOF_PATH
  const SHOPEE_RETURNS_UPLOAD_SHIPPING_PROOF_PATH = core.SHOPEE_RETURNS_UPLOAD_SHIPPING_PROOF_PATH
  const adsNumber = (...args) => core.adsNumber(...args)
  const applyReturnLedgerRowsToOrders = (...args) => core.applyReturnLedgerRowsToOrders(...args)
  const buildShopeeReturnLedgerRows = core.buildShopeeReturnLedgerRows
  const callLazadaWithShop = (...args) => core.callLazadaWithShop(...args)
  const cleanReturnListRange = (...args) => core.cleanReturnListRange(...args)
  const cleanReturnPageNo = (...args) => core.cleanReturnPageNo(...args)
  const cleanText = (...args) => core.cleanText(...args)
  const ensureReturnReverseLedgerTable = core.ensureReturnReverseLedgerTable
  const ensureShopeeReturnsTable = (...args) => core.ensureShopeeReturnsTable(...args)
  const fetchShopeeJson = (...args) => core.fetchShopeeJson(...args)
  const fetchShopeeJsonPost = (...args) => core.fetchShopeeJsonPost(...args)
  const fetchShopeeReturnDetailShop = (...args) => core.fetchShopeeReturnDetailShop(...args)
  const fetchShopeeReturnListShop = (...args) => core.fetchShopeeReturnListShop(...args)
  const getApiShops = (...args) => core.getApiShops(...args)
  const getShopeeAppFromRow = core.getShopeeAppFromRow
  const returnsRangeError = (...args) => core.returnsRangeError(...args)
  const roundAds = (...args) => core.roundAds(...args)
  const saveReturnReverseLedgerRows = core.saveReturnReverseLedgerRows
  const saveShopeeReturns = (...args) => core.saveShopeeReturns(...args)
  const signShopeeUrl = (...args) => core.signShopeeUrl(...args)
  const unixToIso = (...args) => core.unixToIso(...args)

  async function fetchShopeeReturnAuxShop(env, shop, returnSn, endpoint, mode) {
    const resultBase = {
      shop: shop.shop_name || shop.user_name || String(shop.api_shop_id || ''),
      api_shop_id: shop.api_shop_id ? String(shop.api_shop_id) : '',
      platform: 'shopee',
      ok: false,
      return_sn: returnSn,
      request_id: '',
      error: '',
      message: '',
      response: null
    }
    if (!returnSn) return { ...resultBase, error: 'missing_return_sn', message: 'Missing return_sn' }
    if (!shop.api_shop_id) return { ...resultBase, error: 'missing_shop_id', message: 'Missing Shopee shop id' }
    try {
      const app = getShopeeAppFromRow(env, shop, shop.api_partner_id || shop.shop_name || shop.user_name)
      const buildUrl = signShopeeUrl(app, endpoint, shop.access_token, shop.api_shop_id)
      const data = await fetchShopeeJson(buildUrl, { return_sn: returnSn })
      return {
        ...resultBase,
        ok: true,
        request_id: cleanText(data?.request_id),
        message: cleanText(data?.message || data?.msg),
        response: data?.response || data || null
      }
    } catch (error) {
      return { ...resultBase, error: `${mode}_failed`, message: error?.message || String(error) }
    }
  }
  core.fetchShopeeReturnAuxShop = fetchShopeeReturnAuxShop

  async function fetchShopeeReturnAux(env, options = {}, endpoint, mode) {
    const returnSn = cleanText(options.return_sn || options.returnSn)
    if (!returnSn) return { status: 'error', mode, endpoint, error: 'missing_return_sn', message: 'Missing return_sn', shops: [], response: null }
    const shopLimit = Math.min(Math.max(Number(options.shopLimit || options.shop_limit || 50) || 50, 1), 200)
    const shops = await getApiShops(env, 'shopee', options.shop, shopLimit)
    const rows = []
    for (const shop of shops) {
      const row = await fetchShopeeReturnAuxShop(env, shop, returnSn, endpoint, mode)
      rows.push(row)
      if (row.ok && !options.scan_all_shops && !options.scanAllShops) break
    }
    const okRows = rows.filter(item => item.ok)
    return {
      status: 'ok',
      mode,
      endpoint,
      return_sn: returnSn,
      shop_count: rows.length,
      ok_count: okRows.length,
      shops: rows,
      response: okRows[0]?.response || null
    }
  }
  core.fetchShopeeReturnAux = fetchShopeeReturnAux

  function fetchShopeeReturnDisputeReasons(env, options = {}) {
    return fetchShopeeReturnAux(env, options, SHOPEE_RETURNS_GET_RETURN_DISPUTE_REASON_PATH, 'shopee_returns_get_return_dispute_reason')
  }
  core.fetchShopeeReturnDisputeReasons = fetchShopeeReturnDisputeReasons

  function queryShopeeReturnProof(env, options = {}) {
    return fetchShopeeReturnAux(env, options, SHOPEE_RETURNS_QUERY_PROOF_PATH, 'shopee_returns_query_proof')
  }
  core.queryShopeeReturnProof = queryShopeeReturnProof

  function fetchShopeeReturnAvailableSolutions(env, options = {}) {
    return fetchShopeeReturnAux(env, options, SHOPEE_RETURNS_GET_AVAILABLE_SOLUTIONS_PATH, 'shopee_returns_get_available_solutions')
  }
  core.fetchShopeeReturnAvailableSolutions = fetchShopeeReturnAvailableSolutions

  function fetchShopeeReturnShippingCarrier(env, options = {}) {
    return fetchShopeeReturnAux(env, options, SHOPEE_RETURNS_GET_SHIPPING_CARRIER_PATH, 'shopee_returns_get_shipping_carrier')
  }
  core.fetchShopeeReturnShippingCarrier = fetchShopeeReturnShippingCarrier

  function isConfirmedReturnMutation(options = {}) {
    const value = options.confirm_action ?? options.confirmAction ?? options.execute_return_action ?? options.executeReturnAction
    if (value === true) return true
    const text = cleanText(value).toLowerCase()
    return ['true', '1', 'yes', 'confirm', 'execute', 'i_understand'].includes(text)
  }
  core.isConfirmedReturnMutation = isConfirmedReturnMutation

  function pickReturnMutationBody(options = {}, fields = []) {
    const body = {}
    for (const field of fields) {
      const value = options[field]
      if (value === undefined || value === null || value === '') continue
      body[field] = value
    }
    return body
  }
  core.pickReturnMutationBody = pickReturnMutationBody

  async function mutateShopeeReturn(env, options = {}, endpoint, mode, fields = [], requiredFields = []) {
    const returnSn = cleanText(options.return_sn || options.returnSn)
    const shopFilter = cleanText(options.shop)
    const body = pickReturnMutationBody({ ...options, return_sn: returnSn }, fields)
    const missingFields = requiredFields.filter(field => {
      const value = body[field]
      if (Array.isArray(value)) return value.length === 0
      return value === undefined || value === null || value === ''
    })
    if (!returnSn) missingFields.unshift('return_sn')
    if (!shopFilter) {
      return {
        status: 'error',
        mode,
        endpoint,
        error: 'missing_shop',
        message: 'Mutation endpoints require shop or api_shop_id filter.',
        dry_run: true,
        sent_to_shopee: false
      }
    }
    if (missingFields.length) {
      return {
        status: 'error',
        mode,
        endpoint,
        error: 'missing_required_fields',
        message: `Missing required fields: ${[...new Set(missingFields)].join(', ')}`,
        dry_run: true,
        sent_to_shopee: false
      }
    }
    if (!isConfirmedReturnMutation(options)) {
      return {
        status: 'blocked',
        mode,
        endpoint,
        message: 'This endpoint changes Shopee return/refund state. Send confirm_action=true with an explicit shop to execute.',
        dry_run: true,
        sent_to_shopee: false,
        request_body: body
      }
    }

    const shops = await getApiShops(env, 'shopee', shopFilter, 1)
    const shop = shops[0]
    if (!shop) {
      return { status: 'error', mode, endpoint, error: 'shop_not_found', message: `No Shopee API shop matched ${shopFilter}`, dry_run: false, sent_to_shopee: false }
    }
    try {
      const app = getShopeeAppFromRow(env, shop, shop.api_partner_id || shop.shop_name || shop.user_name)
      const buildUrl = signShopeeUrl(app, endpoint, shop.access_token, shop.api_shop_id)
      const data = await fetchShopeeJsonPost(buildUrl, {}, body)
      return {
        status: 'ok',
        mode,
        endpoint,
        shop: shop.shop_name || shop.user_name || String(shop.api_shop_id || ''),
        api_shop_id: String(shop.api_shop_id || ''),
        return_sn: returnSn,
        sent_to_shopee: true,
        request_id: cleanText(data?.request_id),
        error: cleanText(data?.error),
        message: cleanText(data?.message || data?.msg),
        response: data?.response || data || null
      }
    } catch (error) {
      return {
        status: 'error',
        mode,
        endpoint,
        shop: shop.shop_name || shop.user_name || String(shop.api_shop_id || ''),
        api_shop_id: String(shop.api_shop_id || ''),
        return_sn: returnSn,
        sent_to_shopee: true,
        error: `${mode}_failed`,
        message: error?.message || String(error)
      }
    }
  }
  core.mutateShopeeReturn = mutateShopeeReturn

  function confirmShopeeReturn(env, options = {}) {
    return mutateShopeeReturn(env, options, SHOPEE_RETURNS_CONFIRM_PATH, 'shopee_returns_confirm', ['return_sn'], ['return_sn'])
  }
  core.confirmShopeeReturn = confirmShopeeReturn

  function offerShopeeReturn(env, options = {}) {
    return mutateShopeeReturn(
      env,
      options,
      SHOPEE_RETURNS_OFFER_PATH,
      'shopee_returns_offer',
      ['return_sn', 'proposed_solution', 'proposed_adjusted_refund_amount'],
      ['return_sn', 'proposed_solution']
    )
  }
  core.offerShopeeReturn = offerShopeeReturn

  function acceptShopeeReturnOffer(env, options = {}) {
    return mutateShopeeReturn(env, options, SHOPEE_RETURNS_ACCEPT_OFFER_PATH, 'shopee_returns_accept_offer', ['return_sn'], ['return_sn'])
  }
  core.acceptShopeeReturnOffer = acceptShopeeReturnOffer

  function disputeShopeeReturn(env, options = {}) {
    return mutateShopeeReturn(
      env,
      options,
      SHOPEE_RETURNS_DISPUTE_PATH,
      'shopee_returns_dispute',
      ['return_sn', 'email', 'dispute_reason_id', 'image_list', 'dispute_text_reason'],
      ['return_sn', 'email', 'dispute_reason_id']
    )
  }
  core.disputeShopeeReturn = disputeShopeeReturn

  function cancelShopeeReturnDispute(env, options = {}) {
    return mutateShopeeReturn(env, options, SHOPEE_RETURNS_CANCEL_DISPUTE_PATH, 'shopee_returns_cancel_dispute', ['return_sn', 'email'], ['return_sn', 'email'])
  }
  core.cancelShopeeReturnDispute = cancelShopeeReturnDispute

  function uploadShopeeReturnProof(env, options = {}) {
    return mutateShopeeReturn(env, options, SHOPEE_RETURNS_UPLOAD_PROOF_PATH, 'shopee_returns_upload_proof', ['return_sn', 'photo', 'description'], ['return_sn'])
  }
  core.uploadShopeeReturnProof = uploadShopeeReturnProof

  function uploadShopeeReturnShippingProof(env, options = {}) {
    return mutateShopeeReturn(
      env,
      options,
      SHOPEE_RETURNS_UPLOAD_SHIPPING_PROOF_PATH,
      'shopee_returns_upload_shipping_proof',
      ['return_sn', 'reverse_logistics_carrier_id', 'reverse_logistics_carrier_name', 'tracking_number', 'image_id_list', 'remarks'],
      ['return_sn', 'reverse_logistics_carrier_id']
    )
  }
  core.uploadShopeeReturnShippingProof = uploadShopeeReturnShippingProof

  installBuyerCancellationActions(core)

  function returnSyncRange(options = {}) {
    if (options.update_time_from || options.updateTimeFrom || options.create_time_from || options.createTimeFrom || options.date_from || options.dateFrom) {
      return cleanReturnListRange(options)
    }
    const hours = Math.min(Math.max(Number(options.hours || options.last_hours || options.lastHours || 24) || 24, 1), 24 * 15)
    const to = Math.floor(Date.now() / 1000)
    const from = to - hours * 3600
    return {
      time_field: 'update_time',
      date_from: '',
      date_to: '',
      create_time_from: 0,
      create_time_to: 0,
      update_time_from: from,
      update_time_to: to
    }
  }
  core.returnSyncRange = returnSyncRange

  async function syncShopeeReturns(env, options = {}) {
    await ensureShopeeReturnsTable(env)
    await ensureReturnReverseLedgerTable(env)
    const range = returnSyncRange(options)
    const rangeError = returnsRangeError(range)
    const pageSize = Math.min(Math.max(Number(options.page_size || options.pageSize || 100) || 100, 1), 100)
    const maxPages = Math.min(Math.max(Number(options.max_pages || options.maxPages || 10) || 10, 1), 50)
    const includeDetail = options.include_detail !== false && options.includeDetail !== false
    if (rangeError) {
      return {
        status: 'error',
        mode: 'shopee_returns_sync',
        error: 'invalid_returns_range',
        message: rangeError,
        saved: 0,
        fetched_returns: 0,
        closed_returns: 0,
        refund_amount: 0,
        shops: []
      }
    }

    const shopLimit = Math.min(Math.max(Number(options.shopLimit || options.shop_limit || 100) || 100, 1), 200)
    const shops = await getApiShops(env, 'shopee', options.shop, shopLimit)
    const shopResults = []
    const rowsToSave = []
    const warnings = []

    for (const shop of shops) {
      const shopRows = []
      let pages = 0
      let detailChecked = 0
      let pageNo = cleanReturnPageNo(options.page_no ?? options.pageNo)
      let more = false
      do {
        const listResult = await fetchShopeeReturnListShop(env, shop, {
          ...options,
          ...range,
          page_no: pageNo,
          page_size: pageSize
        })
        pages++
        if (!listResult.ok) {
          warnings.push({ shop: listResult.shop, endpoint: SHOPEE_RETURNS_GET_RETURN_LIST_PATH, error: listResult.error, message: listResult.message })
          shopResults.push({ ...listResult, pages, detail_checked: detailChecked, saved: 0 })
          break
        }
        for (const row of listResult.rows || []) {
          let sourceRow = row
          if (includeDetail && row.return_sn) {
            detailChecked++
            const detail = await fetchShopeeReturnDetailShop(env, shop, row.return_sn)
            if (detail.ok && detail.detail) sourceRow = detail.detail
            else warnings.push({ shop: listResult.shop, return_sn: row.return_sn, endpoint: SHOPEE_RETURNS_GET_RETURN_DETAIL_PATH, error: detail.error, message: detail.message })
          }
          shopRows.push(sourceRow)
          rowsToSave.push(sourceRow)
        }
        more = Boolean(listResult.more)
        pageNo++
      } while (more && pages < maxPages)
      if (!shopResults.some(item => item.api_shop_id === String(shop.api_shop_id || '') && item.error)) {
        shopResults.push({
          shop: shop.shop_name || shop.user_name || String(shop.api_shop_id || ''),
          api_shop_id: String(shop.api_shop_id || ''),
          platform: 'shopee',
          ok: true,
          pages,
          more,
          total_rows: shopRows.length,
          detail_checked: detailChecked,
          saved: shopRows.length
        })
      }
    }

    const saved = await saveShopeeReturns(env, rowsToSave)
    const ledgerRows = rowsToSave.flatMap(row => buildShopeeReturnLedgerRows(row))
    const ledgerSaved = await saveReturnReverseLedgerRows(env, ledgerRows)
    const ordersUpdated = await applyReturnLedgerRowsToOrders(env, ledgerRows)
    const closedRows = ledgerRows.filter(row => Number(row.is_finance_closed || 0) === 1)
    return {
      status: 'ok',
      mode: 'shopee_returns_sync',
      endpoint: SHOPEE_RETURNS_GET_RETURN_LIST_PATH,
      note: 'Sync Returns Shopee realtime vào marketplace_returns và ledger hoàn/trả dùng chung. Chỉ dòng đã đóng mới được trừ vào lợi nhuận thuần.',
      ...range,
      update_time_from_at: unixToIso(range.update_time_from),
      update_time_to_at: unixToIso(range.update_time_to),
      shop_count: shops.length,
      ok_count: shopResults.filter(item => item.ok).length,
      fetched_returns: rowsToSave.length,
      detail_checked: shopResults.reduce((sum, item) => sum + Number(item.detail_checked || 0), 0),
      saved,
      ledger_saved: ledgerSaved,
      orders_updated: ordersUpdated,
      closed_returns: new Set(closedRows.map(row => row.reverse_id).filter(Boolean)).size,
      refund_amount: roundAds(closedRows.reduce((sum, row) => sum + adsNumber(row.effective_refund_amount), 0)),
      impacted_orders: new Set(closedRows.map(row => row.order_id).filter(Boolean)).size,
      warnings,
      shops: shopResults
    }
  }
  core.syncShopeeReturns = syncShopeeReturns
}
