function text(value) {
  return String(value ?? '').trim()
}

function numberOrNull(value) {
  if (value === null || value === undefined || text(value) === '') return null
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

function booleanFlag(value) {
  return Number(value) === 1 || value === true || value === 'true'
}

function arrayFromJson(value) {
  if (Array.isArray(value)) return value
  try {
    const parsed = JSON.parse(text(value) || '[]')
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

function uniqueText(values = []) {
  const seen = new Set()
  return values.map(text).filter(value => {
    const key = value.toLocaleLowerCase('vi-VN')
    if (!value || seen.has(key)) return false
    seen.add(key)
    return true
  })
}

function rowStock(row) {
  const direct = numberOrNull(row.stock)
  if (direct !== null) return direct
  const stockMain = numberOrNull(row.stock_main)
  const stockSub = numberOrNull(row.stock_sub)
  return stockMain !== null && stockSub !== null ? stockMain + stockSub : null
}

function parseComboItems(value) {
  return arrayFromJson(value).map(item => ({
    sku: text(item?.sku),
    qty: Math.max(1, numberOrNull(item?.qty) || 1)
  })).filter(item => item.sku)
}

function catalogRow(row = {}) {
  return {
    sku: text(row.sku),
    parent_sku: text(row.parent_sku),
    product_name: text(row.product_name),
    description: text(row.description),
    image_url: text(row.image_url) || text(arrayFromJson(row.images)[0]),
    sale_price: numberOrNull(row.sale_price),
    cost_invoice: numberOrNull(row.cost_invoice),
    cost_real: numberOrNull(row.cost_real),
    stock: rowStock(row),
    min_stock: numberOrNull(row.min_stock),
    is_parent: booleanFlag(row.is_parent),
    is_combo: booleanFlag(row.is_combo),
    hidden: booleanFlag(row.hidden_from_mapping),
    combo_items: parseComboItems(row.combo_items),
    tags: uniqueText(arrayFromJson(row.tags_json))
  }
}

function numberRange(values = []) {
  const known = values.filter(value => value !== null)
  return {
    min: known.length ? Math.min(...known) : null,
    max: known.length ? Math.max(...known) : null
  }
}

function aggregateKnown(values = []) {
  return values.length && values.every(value => value !== null)
    ? values.reduce((total, value) => total + value, 0)
    : null
}

function resolveCombo(row, productBySku, cache, stack = new Set()) {
  if (!row.is_combo) {
    return { stock: row.stock, sale_price: row.sale_price, cost_invoice: row.cost_invoice, cost_real: row.cost_real }
  }
  if (cache.has(row.sku)) return cache.get(row.sku)
  if (stack.has(row.sku) || !row.combo_items.length) {
    return { stock: null, sale_price: null, cost_invoice: null, cost_real: null }
  }

  const nextStack = new Set(stack)
  nextStack.add(row.sku)
  const resolvedItems = row.combo_items.map(item => {
    const component = productBySku.get(item.sku)
    return component ? { item, result: resolveCombo(component, productBySku, cache, nextStack) } : null
  })
  if (resolvedItems.some(item => !item)) {
    return { stock: null, sale_price: null, cost_invoice: null, cost_real: null }
  }

  const stockValues = resolvedItems.map(({ item, result }) => result.stock === null ? null : Math.floor(result.stock / item.qty))
  const salePriceValues = resolvedItems.map(({ item, result }) => result.sale_price === null ? null : result.sale_price * item.qty)
  const invoiceValues = resolvedItems.map(({ item, result }) => result.cost_invoice === null ? null : result.cost_invoice * item.qty)
  const realValues = resolvedItems.map(({ item, result }) => result.cost_real === null ? null : result.cost_real * item.qty)
  const output = {
    stock: stockValues.every(value => value !== null) ? Math.min(...stockValues) : null,
    sale_price: row.sale_price ?? aggregateKnown(salePriceValues),
    cost_invoice: aggregateKnown(invoiceValues),
    cost_real: aggregateKnown(realValues)
  }
  cache.set(row.sku, output)
  return output
}

function statusFor({ hidden, stock, minStock }) {
  if (hidden) return 'hidden'
  if (stock !== null && stock <= 0) return 'out_of_stock'
  if (stock !== null && minStock !== null && stock <= minStock) return 'low_stock'
  return 'active'
}

function normalizeStatus(value) {
  return ['all', 'active', 'low_stock', 'out_of_stock', 'hidden'].includes(value) ? value : 'all'
}

function makeCard(root, members, productBySku, comboCache) {
  const resolvedMembers = members.map(member => {
    const combo = resolveCombo(member, productBySku, comboCache)
    return {
      ...member,
      stock: member.is_combo ? combo.stock : member.stock,
      sale_price: member.is_combo ? combo.sale_price : member.sale_price,
      cost_invoice: member.is_combo ? combo.cost_invoice : member.cost_invoice,
      cost_real: member.is_combo ? combo.cost_real : member.cost_real
    }
  })
  const childRows = resolvedMembers.filter(member => member.sku !== root.sku)
  const displayRows = childRows.length ? childRows : resolvedMembers
  const allHidden = displayRows.length > 0 && displayRows.every(member => member.hidden)
  const stockTotal = root.is_combo
    ? resolvedMembers[0]?.stock ?? null
    : aggregateKnown(displayRows.map(member => member.stock))
  const minStock = root.is_combo
    ? root.min_stock
    : root.min_stock ?? aggregateKnown(displayRows.map(member => member.min_stock))
  const price = numberRange(displayRows.map(member => member.sale_price))
  const costInvoice = root.is_combo ? resolvedMembers[0]?.cost_invoice ?? null : root.cost_invoice
  const costReal = root.is_combo ? resolvedMembers[0]?.cost_real ?? null : root.cost_real
  const tags = uniqueText(displayRows.flatMap(member => member.tags))
  const isCombo = resolvedMembers.some(member => member.is_combo)
  const status = statusFor({ hidden: root.hidden || allHidden, stock: stockTotal, minStock })

  return {
    sku: root.sku,
    parent_sku: root.parent_sku || null,
    product_name: root.product_name || displayRows[0]?.product_name || root.sku,
    description: root.description || null,
    image_url: root.image_url || displayRows.find(member => member.image_url)?.image_url || null,
    sale_price: displayRows.length === 1 ? displayRows[0].sale_price : null,
    price_min: price.min,
    price_max: price.max,
    cost_invoice: costInvoice,
    cost_real: costReal,
    stock_total: stockTotal,
    min_stock: minStock,
    status,
    is_combo: isCombo,
    variant_count: childRows.length,
    member_skus: resolvedMembers.map(member => member.sku),
    tags
  }
}

function cardMatchesQuery(card, query) {
  if (!query) return true
  const haystack = [card.sku, card.product_name, ...card.member_skus, ...card.tags]
    .join(' ')
    .toLocaleLowerCase('vi-VN')
  return haystack.includes(query.toLocaleLowerCase('vi-VN'))
}

export function buildSkuListReadModel(rows = [], { status = 'all', query = '', page = 1, perPage = 20 } = {}) {
  const products = rows.map(catalogRow).filter(row => row.sku)
  const productBySku = new Map(products.map(row => [row.sku, row]))
  const childrenByRoot = new Map()
  const rootRows = []

  for (const row of products) {
    const parent = row.parent_sku && productBySku.get(row.parent_sku)
    if (parent) {
      const members = childrenByRoot.get(parent.sku) || []
      members.push(row)
      childrenByRoot.set(parent.sku, members)
    } else {
      rootRows.push(row)
    }
  }

  const comboCache = new Map()
  const allItems = rootRows.map(root => makeCard(root, [root, ...(childrenByRoot.get(root.sku) || [])], productBySku, comboCache))
  const counts = { total: allItems.length, active: 0, low_stock: 0, out_of_stock: 0, hidden: 0 }
  for (const item of allItems) counts[item.status] += 1

  const activeStatus = normalizeStatus(status)
  const cleanQuery = text(query).slice(0, 160)
  const filtered = allItems.filter(item => (activeStatus === 'all' || item.status === activeStatus) && cardMatchesQuery(item, cleanQuery))
  const safePerPage = Math.min(Math.max(Number(perPage) || 20, 1), 100)
  const totalPages = Math.max(1, Math.ceil(filtered.length / safePerPage))
  const safePage = Math.min(Math.max(Number(page) || 1, 1), totalPages)
  const offset = (safePage - 1) * safePerPage

  return {
    items: filtered.slice(offset, offset + safePerPage),
    counts,
    page: safePage,
    per_page: safePerPage,
    total_items: filtered.length,
    total_pages: totalPages,
    filters: { status: activeStatus, query: cleanQuery }
  }
}
