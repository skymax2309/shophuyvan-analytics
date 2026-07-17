function normalizeShopList(url) {
  return url.searchParams.getAll('shop')
    .flatMap(value => String(value || '').split(','))
    .map(value => value.trim())
    .filter(Boolean)
}

function clean(value) {
  return String(value ?? '').trim()
}

function number(value) {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : 0
}

function allocationMonths(from, to) {
  if (!from || !to) return 1
  const totalDays = Math.round((new Date(to) - new Date(from)) / (1000 * 60 * 60 * 24)) + 1
  return totalDays > 0 ? totalDays / 30 : 1
}

export function calculateCustomOperationCost(cost, context = {}) {
  const totalOrders = number(context.total_orders)
  const months = number(context.months) || 1
  const shopRatio = number(context.shop_ratio) || 0
  const amount = number(cost.cost_value)
  if (clean(cost.calc_type) === 'per_month') {
    const baseAmount = amount * months
    return Math.round(clean(cost.shop) ? baseAmount : baseAmount * shopRatio)
  }
  return Math.round(amount * totalOrders)
}

// NEO: Phí Cài đặt chi phí được phân bổ một lần tại Operations Core theo tháng-shop và số đơn bán hợp lệ.
async function calculateOperationCostsByScopes(env, rawScopes = []) {
  const scopes = [...new Map((rawScopes || []).map(scope => {
    const month = clean(scope.report_month)
    const platform = clean(scope.platform).toLowerCase()
    const shop = clean(scope.shop)
    return [`${month}|${platform}|${shop.toLowerCase()}`, { ...scope, report_month: month, platform, shop }]
  })).values()].filter(scope => scope.report_month && scope.platform && scope.shop)
  if (!scopes.length) return []
  const from = scopes.map(scope => clean(scope.from)).filter(Boolean).sort()[0]
  const to = scopes.map(scope => clean(scope.to)).filter(Boolean).sort().at(-1)
  const costsResult = await env.DB.prepare(`
    SELECT cost_key, cost_value, cost_name, calc_type, platform, shop
    FROM cost_settings WHERE cost_key LIKE 'custom_%' ORDER BY cost_name
  `).all()
  const orderParams = []
  const orderFilters = ["order_type = 'normal'"]
  if (from) { orderFilters.push('date(order_date) >= ?'); orderParams.push(from) }
  if (to) { orderFilters.push('date(order_date) <= ?'); orderParams.push(to) }
  const ordersResult = await env.DB.prepare(`
    SELECT substr(COALESCE(order_date, ''), 1, 7) AS report_month,
           LOWER(COALESCE(platform, '')) AS platform, COALESCE(shop, '') AS shop,
           COUNT(DISTINCT order_id) AS order_count
    FROM orders_v2 WHERE ${orderFilters.join(' AND ')}
    GROUP BY substr(COALESCE(order_date, ''), 1, 7), LOWER(COALESCE(platform, '')), COALESCE(shop, '')
  `).bind(...orderParams).all()
  const ordersByScope = new Map((ordersResult.results || []).map(row => [
    `${clean(row.report_month)}|${clean(row.platform).toLowerCase()}|${clean(row.shop).toLowerCase()}`,
    number(row.order_count)
  ]))
  const shopsByMonth = new Map()
  for (const row of ordersResult.results || []) {
    const month = clean(row.report_month)
    if (!shopsByMonth.has(month)) shopsByMonth.set(month, new Set())
    shopsByMonth.get(month).add(`${clean(row.platform).toLowerCase()}|${clean(row.shop).toLowerCase()}`)
  }
  const costs = costsResult.results || []
  return scopes.map(scope => {
    const key = `${scope.report_month}|${scope.platform}|${scope.shop.toLowerCase()}`
    const orderCount = ordersByScope.get(key) || 0
    const totalShops = shopsByMonth.get(scope.report_month)?.size || 1
    const applicableCosts = costs.filter(cost => {
      const platform = clean(cost.platform).toLowerCase()
      const shop = clean(cost.shop).toLowerCase()
      return (!platform || platform === scope.platform) && (!shop || shop === scope.shop.toLowerCase())
    })
    const customOperationCost = applicableCosts.reduce((total, cost) => total + calculateCustomOperationCost(cost, {
      total_orders: orderCount,
      months: allocationMonths(scope.from, scope.to),
      shop_ratio: 1 / totalShops
    }), 0)
    return {
      report_month: scope.report_month,
      platform: scope.platform,
      shop: scope.shop,
      order_count: orderCount,
      custom_operation_cost: Math.round(customOperationCost)
    }
  })
}

async function calculateOperationCosts(env, inputUrl) {
  const url = inputUrl instanceof URL ? inputUrl : new URL(inputUrl)
  const from = url.searchParams.get('from') || ''
  const to = url.searchParams.get('to') || ''
  const platform = url.searchParams.get('platform') || ''
  const shopList = normalizeShopList(url)
  const shop = shopList.join(',')

  const rows = await env.DB.prepare(`
    SELECT cost_key, cost_value, cost_name, calc_type, platform, shop
    FROM cost_settings
    WHERE cost_key LIKE 'custom_%'
    ORDER BY cost_name
  `).all()

  // Chi phí theo đơn phải dùng cùng bộ đơn bán hợp lệ với Dashboard để không tính lên đơn hủy/hoàn.
  const orderConds = ["order_type = 'normal'"]
  const orderParams = []
  if (from) { orderConds.push('date(order_date) >= ?'); orderParams.push(from) }
  if (to) { orderConds.push('date(order_date) <= ?'); orderParams.push(to) }
  if (platform) { orderConds.push('platform = ?'); orderParams.push(platform) }
  if (shopList.length === 1) {
    orderConds.push('shop = ?')
    orderParams.push(shopList[0])
  } else if (shopList.length > 1) {
    orderConds.push(`shop IN (${shopList.map(() => '?').join(',')})`)
    shopList.forEach(item => orderParams.push(item))
  }

  const orderRow = await env.DB.prepare(`
    SELECT COUNT(DISTINCT order_id) AS total_orders
    FROM orders_v2 WHERE ${orderConds.join(' AND ')}
  `).bind(...orderParams).first()
  const totalOrders = orderRow?.total_orders || 0

  const months = allocationMonths(from, to)

  const allShopCountParams = []
  const allShopCountConds = ["order_type = 'normal'"]
  if (from) { allShopCountConds.push('date(order_date) >= ?'); allShopCountParams.push(from) }
  if (to) { allShopCountConds.push('date(order_date) <= ?'); allShopCountParams.push(to) }
  const allShopCountRow = await env.DB.prepare(`
    SELECT COUNT(DISTINCT shop || '|' || platform) AS total FROM orders_v2
    WHERE ${allShopCountConds.join(' AND ')}
  `).bind(...allShopCountParams).first()
  const totalShops = allShopCountRow?.total || 1

  let shopRatio = 1
  if (shopList.length > 0) {
    shopRatio = shopList.length / totalShops
  } else if (platform) {
    const platShopConds = ["order_type = 'normal'", 'platform = ?']
    const platShopParams = [platform]
    if (from) { platShopConds.push('date(order_date) >= ?'); platShopParams.push(from) }
    if (to) { platShopConds.push('date(order_date) <= ?'); platShopParams.push(to) }
    const platShopRow = await env.DB.prepare(`
      SELECT COUNT(DISTINCT shop) AS total FROM orders_v2
      WHERE ${platShopConds.join(' AND ')}
    `).bind(...platShopParams).first()
    const platShops = platShopRow?.total || 1
    shopRatio = platShops / totalShops
  }

  const allOrdConds = ["order_type = 'normal'"]
  const allOrdParams = []
  if (from) { allOrdConds.push('date(order_date) >= ?'); allOrdParams.push(from) }
  if (to) { allOrdConds.push('date(order_date) <= ?'); allOrdParams.push(to) }
  const allOrdRow = await env.DB.prepare(`
    SELECT COUNT(DISTINCT order_id) AS total FROM orders_v2
    WHERE ${allOrdConds.join(' AND ')}
  `).bind(...allOrdParams).first()
  const totalOrdersAll = allOrdRow?.total || totalOrders

  const costs = (rows.results || []).map(cost => {
    const costHasShop = cost.shop && cost.shop !== ''
    const costHasPlatform = cost.platform && cost.platform !== ''
    if (costHasPlatform && platform && cost.platform !== platform) return null
    if (costHasShop && shopList.length > 0 && !shopList.includes(cost.shop)) return null

    let actualAmount = 0
    let note = ''

    if (costHasShop) {
      actualAmount = calculateCustomOperationCost(cost, { total_orders: totalOrders, months, shop_ratio: 1 })
      note = 'riêng shop này'
    } else if (cost.calc_type === 'per_month') {
      actualAmount = calculateCustomOperationCost(cost, { total_orders: totalOrders, months, shop_ratio: shop ? shopRatio : 1 })
      note = shop ? `chia đều ${totalShops} shop` : 'toàn bộ'
    } else {
      const ordersForCalc = shop ? totalOrders : totalOrdersAll
      actualAmount = calculateCustomOperationCost(cost, { total_orders: ordersForCalc, months, shop_ratio: 1 })
      note = shop ? `${totalOrders} đơn shop này` : `${totalOrdersAll} đơn tổng`
    }

    return { ...cost, actual_amount: actualAmount, total_orders: costHasShop ? totalOrders : totalOrdersAll, months, note, shop_ratio: shopRatio }
  }).filter(Boolean)

  return { costs, total_orders: totalOrders, months }
}

export { calculateOperationCosts, calculateOperationCostsByScopes }
