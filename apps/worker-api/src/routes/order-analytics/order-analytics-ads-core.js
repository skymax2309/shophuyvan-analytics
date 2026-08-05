import {
  cleanText,
  mapKey,
  normalizeSku,
  num,
  round2,
  tableExists
} from '../../core/orders/analytics-shared-core.js'
import { resolveAdsDatabase } from '../../core/ads/ads-database-core.js'

function parseJsonSafe(value) {
  try {
    return JSON.parse(value || '{}')
  } catch {
    return {}
  }
}

function collectItemIdsFromAdRaw(raw) {
  const ids = new Set()
  const add = value => {
    const text = cleanText(value)
    if (/^\d+$/.test(text)) ids.add(text)
  }
  const scan = value => {
    if (!value || typeof value !== 'object') return
    if (Array.isArray(value)) {
      value.forEach(scan)
      return
    }
    if (Array.isArray(value.item_id_list)) value.item_id_list.forEach(add)
    if (Array.isArray(value.item_ids)) value.item_ids.forEach(add)
    if (value.item_id) add(value.item_id)
    if (value.itemId) add(value.itemId)
    for (const key of ['setting_summary', 'raw_setting', 'common_info', 'auto_product_ads_info', 'raw_metric']) {
      if (value[key]) scan(value[key])
    }
  }
  scan(raw)
  return [...ids]
}

export async function loadItemSkuMap(env) {
  const map = new Map()
  if (!await tableExists(env, 'product_variations')) return map
  const rows = await env.DB.prepare(`
    SELECT platform, shop, platform_item_id, platform_sku, internal_sku
    FROM product_variations
    WHERE COALESCE(platform_item_id, '') != ''
  `).all()
  for (const row of rows.results || []) {
    const sku = normalizeSku(row.internal_sku || row.platform_sku)
    if (!sku) continue
    map.set(mapKey(row.platform, row.shop, row.platform_item_id), sku)
  }
  return map
}

function resolveAdsSku(row, itemSkuMap) {
  const direct = normalizeSku(row.product_sku)
  if (direct) return direct
  const itemIds = collectItemIdsFromAdRaw(parseJsonSafe(row.raw_data))
  if (itemIds.length !== 1) return ''
  return itemSkuMap.get(mapKey(row.platform, row.shop, itemIds[0])) || ''
}

export async function loadAdsSpend(env, options, itemSkuMap) {
  const conds = ['snapshot_date BETWEEN ? AND ?', 'COALESCE(spend, 0) > 0']
  const params = [options.from, options.to]
  if (options.platform) {
    conds.push('platform = ?')
    params.push(options.platform)
  }
  const shops = options.shops?.length ? options.shops : (options.shop ? [options.shop] : [])
  if (shops.length) {
    conds.push(`shop IN (${shops.map(() => '?').join(',')})`)
    params.push(...shops)
  }

  const dailyRows = await resolveAdsDatabase(env).prepare(`
    SELECT platform, shop, snapshot_date, product_sku, product_name, campaign_id, campaign_name, campaign_type,
           spend, raw_data
    FROM marketplace_ads_campaign_snapshots
    WHERE ${conds.join(' AND ')}
  `).bind(...params).all()

  const hourlyRows = await resolveAdsDatabase(env).prepare(`
    SELECT platform, shop, snapshot_date, hour, SUM(COALESCE(spend, 0)) AS spend
    FROM marketplace_ads_hourly_snapshots
    WHERE ${conds.join(' AND ')}
    GROUP BY platform, shop, snapshot_date, hour
  `).bind(...params).all()

  const productSpend = new Map()
  const shopDailySpend = new Map()
  const shopHourlySpend = new Map()
  const productDays = new Set()
  let realDailySnapshots = 0
  let realHourlySnapshots = 0

  for (const row of dailyRows.results || []) {
    const spend = num(row.spend)
    if (spend <= 0) continue
    realDailySnapshots += 1
    const sku = resolveAdsSku(row, itemSkuMap)
    const dayKey = mapKey(row.platform, row.shop, row.snapshot_date)
    if (sku) {
      const key = mapKey(row.platform, row.shop, row.snapshot_date, sku)
      productSpend.set(key, round2((productSpend.get(key) || 0) + spend))
      productDays.add(dayKey)
    } else {
      shopDailySpend.set(dayKey, round2((shopDailySpend.get(dayKey) || 0) + spend))
    }
  }

  for (const row of hourlyRows.results || []) {
    const spend = num(row.spend)
    if (spend <= 0) continue
    realHourlySnapshots += 1
    const key = mapKey(row.platform, row.shop, row.snapshot_date, String(Number(row.hour || 0)))
    shopHourlySpend.set(key, round2((shopHourlySpend.get(key) || 0) + spend))
  }

  return { productSpend, shopDailySpend, shopHourlySpend, productDays, realDailySnapshots, realHourlySnapshots }
}

export function allocateAdsForOrder(order, items, maps) {
  if (!maps.eligibleOrders.has(cleanText(order.order_id))) {
    return {
      amount: 0,
      method: 'ads_cpo_reallocated_order_not_successful',
      basis: 'excluded_cancel_return_or_failed',
      denominator: 0,
      totalSpend: 0,
      components: []
    }
  }
  const dayKey = mapKey(order.platform, order.shop, order.order_date)
  let amount = 0
  let method = ''
  let basis = ''
  let denominator = 0
  let totalSpend = 0
  const components = []

  if (maps.ads.productDays.has(dayKey)) {
    const orderSkus = [...new Set(items.map(item => normalizeSku(item.sku)).filter(Boolean))]
    for (const sku of orderSkus) {
      if (!sku) continue
      const key = mapKey(order.platform, order.shop, order.order_date, sku)
      const totalOrders = maps.skuOrderCount.get(key) || 0
      const spend = maps.ads.productSpend.get(key) || 0
      if (spend > 0 && totalOrders > 0) {
        const cpo = spend / totalOrders
        amount += cpo
        totalSpend += spend
        denominator += totalOrders
        components.push({ sku, spend: round2(spend), orders: totalOrders, cpo: round2(cpo) })
      }
    }
    method = amount > 0 ? 'ads_api_product_sku_daily' : 'ads_api_product_day_no_matching_sku'
    basis = amount > 0 ? 'sku_daily_orders' : 'product_day_no_matching_sku'
  } else {
    const hourKey = mapKey(order.platform, order.shop, order.order_date, String(Number(order.order_hour || 0)))
    const hourSpend = maps.ads.shopHourlySpend.get(hourKey) || 0
    const hourOrders = maps.shopHourOrders.get(hourKey) || 0
    if (hourSpend > 0 && hourOrders > 0) {
      amount = hourSpend / hourOrders
      method = 'ads_api_shop_hourly'
      basis = 'shop_hour_orders'
      denominator = hourOrders
      totalSpend = hourSpend
    } else {
      const dailySpend = maps.ads.shopDailySpend.get(dayKey) || 0
      const dailyOrders = maps.shopDayOrders.get(dayKey) || 0
      if (dailySpend > 0 && dailyOrders > 0) {
        amount = dailySpend / dailyOrders
        method = 'ads_api_shop_daily'
        basis = 'shop_day_orders'
        denominator = dailyOrders
        totalSpend = dailySpend
      }
    }
  }

  return {
    amount: round2(amount),
    method,
    basis: basis || 'no_real_ads_spend_for_order',
    denominator,
    totalSpend: round2(totalSpend),
    components
  }
}
