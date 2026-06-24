function cleanShopeeWriteText(value) {
  return String(value ?? '').trim()
}

function lowerShopeeWriteText(value) {
  return cleanShopeeWriteText(value).toLowerCase()
}

function uniqueList(values = [], limit = 10) {
  const seen = new Set()
  const rows = []
  for (const value of values) {
    const text = cleanShopeeWriteText(value)
    if (!text || seen.has(text)) continue
    seen.add(text)
    rows.push(text)
    if (rows.length >= limit) break
  }
  return rows
}

function shopeeDirectEndpoint(actionType) {
  return actionType === 'update_stock'
    ? 'v2.product.update_stock'
    : 'v2.product.update_price'
}

function isOutletPublishRequest(options = {}) {
  const actionType = lowerShopeeWriteText(options.actionType)
  const shopStructure = lowerShopeeWriteText(options.shopStructure)
  return Boolean(
    cleanShopeeWriteText(options.outletItemId)
    || actionType.includes('outlet')
    || actionType.includes('mart')
    || shopStructure.includes('outlet')
    || shopStructure.includes('mart')
  )
}

export function buildShopeeCatalogWriteLane(options = {}) {
  const actionType = lowerShopeeWriteText(options.actionType || 'update_price')
  const rows = Array.isArray(options.rows) ? options.rows : []
  const directEndpoint = shopeeDirectEndpoint(actionType)
  const groupMap = new Map()

  for (const row of rows) {
    const itemId = cleanShopeeWriteText(row?.platform_item_id)
    const modelId = cleanShopeeWriteText(row?.model_id)
    const sku = cleanShopeeWriteText(row?.platform_sku)
    const key = itemId || `unresolved:${sku || modelId || groupMap.size + 1}`
    if (!groupMap.has(key)) {
      groupMap.set(key, {
        platform_item_id: itemId,
        row_count: 0,
        model_ids: [],
        platform_skus: []
      })
    }
    const group = groupMap.get(key)
    group.row_count += 1
    if (modelId) group.model_ids.push(modelId)
    if (sku) group.platform_skus.push(sku)
  }

  const itemGroups = [...groupMap.values()].map(group => ({
    platform_item_id: group.platform_item_id,
    row_count: group.row_count,
    model_count: uniqueList(group.model_ids, 50).length,
    sample_platform_skus: uniqueList(group.platform_skus, 5)
  }))
  const resolvedGroups = itemGroups.filter(group => group.platform_item_id)
  const unresolvedGroups = itemGroups.filter(group => !group.platform_item_id)
  const outletPublish = isOutletPublishRequest(options)

  let routeMode = 'single_item_direct_call'
  if (outletPublish) routeMode = 'outlet_batch_task_required'
  else if (unresolvedGroups.length) routeMode = 'mapping_resolution_required'
  else if (resolvedGroups.length > 1) routeMode = 'grouped_direct_calls_required'

  return {
    owner: 'Product Core',
    platform: 'shopee',
    action_type: actionType,
    route_mode: routeMode,
    direct_endpoint: directEndpoint,
    direct_endpoint_scope: 'one_item_id_per_call_multi_model_supported',
    grouped_writes_required: routeMode === 'grouped_direct_calls_required' ? 1 : 0,
    direct_call_ready: routeMode === 'single_item_direct_call' ? 1 : 0,
    distinct_item_count: resolvedGroups.length,
    unresolved_group_count: unresolvedGroups.length,
    item_groups: itemGroups.slice(0, 20),
    official_outlet_contract: {
      mart_mapping_endpoint: 'v2.product.get_mart_item_by_outlet_item_id',
      outlet_publish_endpoint: 'v2.product.batch_publish_item_to_outlet_shop',
      batch_task_result_endpoint: 'v2.product.get_batch_task_result',
      publish_stock_rule: 'stock_ignored_by_shopee_when_publish_to_outlet_shop'
    }
  }
}
