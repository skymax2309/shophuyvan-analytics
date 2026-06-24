import { listMarketplaceShopCapabilities } from '../marketplace/shop-capability-core.js'

function cleanOutletEligibilityText(value) {
  return String(value ?? '').replace(/\u00a0/g, ' ').trim()
}

function lowerOutletEligibilityText(value) {
  return cleanOutletEligibilityText(value).toLowerCase()
}

function truthyOutletEligibilityFlag(value) {
  if (value === true || value === 1) return true
  const text = lowerOutletEligibilityText(value)
  return text === '1' || text === 'true' || text === 'yes'
}

function parseOutletEligibilityJson(value) {
  try {
    const parsed = JSON.parse(value || '{}')
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

function responsePayload(raw = {}) {
  const response = raw.response
  if (response && typeof response === 'object') return response
  return raw && typeof raw === 'object' ? raw : {}
}

function readOutletSnapshotFact(rawProfile = {}, endpointId = 'shop_info') {
  const endpoint = rawProfile?.[endpointId]
  return responsePayload(endpoint)
}

function uniqueOutletRefs(values = []) {
  return [...new Set(values.map(cleanOutletEligibilityText).filter(Boolean))]
}

function normalizeOutletStructure(shopInfo = {}) {
  const isMartShop = truthyOutletEligibilityFlag(shopInfo.is_mart_shop)
  const isOutletShop = truthyOutletEligibilityFlag(shopInfo.is_outlet_shop)
  const fulfillmentFlag = cleanOutletEligibilityText(shopInfo.shop_fulfillment_flag || shopInfo.fulfillment_flag || 'Others')
  const structure = isMartShop
    ? 'mart_shop'
    : isOutletShop
      ? 'outlet_shop'
      : 'standard_shop'
  return {
    is_mart_shop: isMartShop,
    is_outlet_shop: isOutletShop,
    shop_fulfillment_flag: fulfillmentFlag || 'Others',
    structure
  }
}

function normalizeMappingProbe(logRow = {}) {
  const resultPayload = parseOutletEligibilityJson(logRow.result_payload)
  const errorCode = cleanOutletEligibilityText(
    resultPayload.error || resultPayload.code || resultPayload.raw_response?.error
  )
  const errorMessage = cleanOutletEligibilityText(
    resultPayload.message || resultPayload.raw_response?.message || resultPayload.raw_response?.msg
  )
  const status = lowerOutletEligibilityText(logRow.action_status)

  if (!logRow.created_at) {
    return {
      mapping_permission_status: 'unknown',
      mapping_probe_checked_at: '',
      mapping_error_code: '',
      mapping_error_message: ''
    }
  }

  if (status === 'readback') {
    return {
      mapping_permission_status: 'confirmed',
      mapping_probe_checked_at: cleanOutletEligibilityText(logRow.created_at),
      mapping_error_code: '',
      mapping_error_message: ''
    }
  }

  if (errorCode === 'error_api_permission') {
    return {
      mapping_permission_status: 'api_permission_missing',
      mapping_probe_checked_at: cleanOutletEligibilityText(logRow.created_at),
      mapping_error_code: errorCode,
      mapping_error_message: errorMessage || 'Shopee chua cap quyen API mapping mart/outlet cho app/shop nay.'
    }
  }

  return {
    mapping_permission_status: status === 'error' ? 'probe_error' : 'unknown',
    mapping_probe_checked_at: cleanOutletEligibilityText(logRow.created_at),
    mapping_error_code: errorCode,
    mapping_error_message: errorMessage
  }
}

function buildOutletEligibilitySummary({ shopRow = {}, snapshot = {}, mappingProbe = {} } = {}) {
  const capabilityMode = cleanOutletEligibilityText(shopRow.capability_mode || 'manual_reference')
  const structure = normalizeOutletStructure(snapshot.shop_info)
  const snapshotCheckedAt = cleanOutletEligibilityText(snapshot.updated_at)
  const snapshotReady = Boolean(snapshotCheckedAt)
  const snapshotStatus = snapshotReady ? 'confirmed' : 'missing'
  const mappingStatus = cleanOutletEligibilityText(mappingProbe.mapping_permission_status || 'unknown')

  let eligibilityStatus = 'unknown'
  let blockCode = 'mapping_permission_unverified'
  let blockMessage = 'Shop da co API nhung chua co ket qua probe quyen mapping mart/outlet.'
  let nextAction = 'probe_mapping_permission'

  if (capabilityMode !== 'api_active') {
    eligibilityStatus = 'blocked'
    blockCode = 'api_not_ready'
    blockMessage = 'Shop chua o trang thai API active nen khong du dieu kien chay lane mart/outlet.'
    nextAction = 'restore_api_auth'
  } else if (!snapshotReady) {
    eligibilityStatus = 'unknown'
    blockCode = 'shop_snapshot_missing'
    blockMessage = 'Chua co snapshot Shop Core de xac nhan shop nay co phai mart/outlet hay khong.'
    nextAction = 'sync_shop_snapshot'
  } else if (!structure.is_mart_shop && !structure.is_outlet_shop) {
    eligibilityStatus = 'blocked'
    blockCode = 'shop_not_mart_or_outlet'
    blockMessage = 'Shopee Shop API xac nhan shop nay khong phai Instant Mart mart/outlet.'
    nextAction = 'connect_instant_mart_shop'
  } else if (mappingStatus === 'api_permission_missing') {
    eligibilityStatus = 'blocked'
    blockCode = 'mapping_permission_missing'
    blockMessage = mappingProbe.mapping_error_message || 'Shopee chua cap quyen endpoint get_mart_item_by_outlet_item_id cho app/shop nay.'
    nextAction = 'request_shopee_permission'
  } else if (mappingStatus === 'confirmed') {
    eligibilityStatus = 'eligible'
    blockCode = ''
    blockMessage = ''
    nextAction = 'ready_for_outlet_mapping'
  } else if (mappingStatus === 'probe_error') {
    eligibilityStatus = 'unknown'
    blockCode = 'mapping_probe_error'
    blockMessage = mappingProbe.mapping_error_message || 'Probe mapping mart/outlet tra loi loi khac, can kiem tra them.'
    nextAction = 'retry_mapping_probe'
  }

  return {
    owner: 'Product Core',
    platform: 'shopee',
    shop: cleanOutletEligibilityText(shopRow.shop_name || shopRow.user_name || shopRow.api_shop_id),
    api_shop_id: cleanOutletEligibilityText(shopRow.api_shop_id),
    capability_mode: capabilityMode,
    snapshot_status: snapshotStatus,
    snapshot_checked_at: snapshotCheckedAt,
    is_mart_shop: structure.is_mart_shop,
    is_outlet_shop: structure.is_outlet_shop,
    shop_fulfillment_flag: structure.shop_fulfillment_flag,
    shop_structure: structure.structure,
    mapping_permission_status: mappingStatus || 'unknown',
    mapping_probe_checked_at: cleanOutletEligibilityText(mappingProbe.mapping_probe_checked_at),
    mapping_error_code: cleanOutletEligibilityText(mappingProbe.mapping_error_code),
    mapping_error_message: cleanOutletEligibilityText(mappingProbe.mapping_error_message),
    eligible: eligibilityStatus === 'eligible',
    eligibility_status: eligibilityStatus,
    block_code: blockCode,
    block_message: blockMessage,
    next_action: nextAction
  }
}

function outletCapabilityIdentityRefs(row = {}) {
  return uniqueOutletRefs([
    row.shop_name,
    row.user_name,
    row.api_shop_id,
    row.id
  ]).map(lowerOutletEligibilityText)
}

async function resolveShopeeProfileAlias(env, shopRef) {
  const needle = lowerOutletEligibilityText(shopRef)
  if (!env?.DB || !needle) return null
  const row = await env.DB.prepare(`
    SELECT shop_id, shop_display_name
    FROM shop_core_profiles
    WHERE platform = 'shopee'
      AND (
        LOWER(COALESCE(shop_id, '')) = ?
        OR LOWER(COALESCE(shop_display_name, '')) = ?
      )
    LIMIT 1
  `).bind(needle, needle).first()
  return row || null
}

async function resolveShopeeCapabilityShop(env, options = {}) {
  const refs = uniqueOutletRefs([
    options.shop,
    options.shop_name,
    options.shop_display_name,
    options.user_name,
    options.shop_id,
    options.api_shop_id
  ])
  if (!refs.length) return null

  const tried = new Set()
  let fallbackSingle = null

  for (const ref of refs) {
    const needle = lowerOutletEligibilityText(ref)
    if (!needle || tried.has(needle)) continue
    tried.add(needle)

    const rows = await listMarketplaceShopCapabilities(env, {
      platform: 'shopee',
      shop: needle,
      limit: 20
    })
    const exact = rows.find((row) => outletCapabilityIdentityRefs(row).includes(needle))
    if (exact) return exact
    if (!fallbackSingle && rows.length === 1) fallbackSingle = rows[0]

    const profileAlias = await resolveShopeeProfileAlias(env, needle)
    const profileShopId = cleanOutletEligibilityText(profileAlias?.shop_id)
    const profileNeedle = lowerOutletEligibilityText(profileShopId)
    if (!profileNeedle || tried.has(profileNeedle)) continue
    tried.add(profileNeedle)

    const profileRows = await listMarketplaceShopCapabilities(env, {
      platform: 'shopee',
      shop: profileNeedle,
      limit: 20
    })
    const profileExact = profileRows.find((row) => outletCapabilityIdentityRefs(row).includes(profileNeedle))
    if (profileExact) return profileExact
    if (!fallbackSingle && profileRows.length === 1) fallbackSingle = profileRows[0]
  }

  return fallbackSingle
}

async function loadShopeeOutletSnapshot(env, apiShopId) {
  if (!env?.DB || !cleanOutletEligibilityText(apiShopId)) {
    return { updated_at: '', shop_info: {} }
  }
  const row = await env.DB.prepare(`
    SELECT raw_profile, updated_at
    FROM shop_core_profiles
    WHERE platform = 'shopee' AND shop_id = ?
    LIMIT 1
  `).bind(cleanOutletEligibilityText(apiShopId)).first()
  const rawProfile = parseOutletEligibilityJson(row?.raw_profile)
  return {
    updated_at: cleanOutletEligibilityText(row?.updated_at),
    shop_info: readOutletSnapshotFact(rawProfile, 'shop_info')
  }
}

async function loadLatestShopeeMappingProbe(env, shopRow = {}) {
  if (!env?.DB) {
    return normalizeMappingProbe({})
  }
  const shopId = cleanOutletEligibilityText(shopRow.api_shop_id)
  const shopName = cleanOutletEligibilityText(shopRow.shop_name || shopRow.user_name || shopId)
  const row = await env.DB.prepare(`
    SELECT action_status, result_payload, created_at
    FROM marketplace_product_action_logs
    WHERE platform = 'shopee'
      AND action_type = 'get_mart_item_by_outlet_item_id'
      AND (shop_id = ? OR shop = ?)
    ORDER BY datetime(created_at) DESC
    LIMIT 1
  `).bind(shopId, shopName).first()
  return normalizeMappingProbe(row || {})
}

export async function getShopeeOutletEligibility(env, options = {}) {
  const shopRow = options.shopRow || await resolveShopeeCapabilityShop(env, options)
  if (!shopRow) {
    return {
      owner: 'Product Core',
      platform: 'shopee',
      eligible: false,
      eligibility_status: 'blocked',
      block_code: 'shop_not_found',
      block_message: 'Khong tim thay shop Shopee de danh gia mart/outlet eligibility.',
      next_action: 'check_shop_identifier'
    }
  }
  const snapshot = await loadShopeeOutletSnapshot(env, shopRow.api_shop_id)
  const mappingProbe = await loadLatestShopeeMappingProbe(env, shopRow)
  return buildOutletEligibilitySummary({ shopRow, snapshot, mappingProbe })
}

export function summarizeShopeeOutletEligibility(input = {}) {
  return buildOutletEligibilitySummary({
    shopRow: input.shopRow || {},
    snapshot: input.snapshot || {},
    mappingProbe: input.mappingProbe || {}
  })
}
