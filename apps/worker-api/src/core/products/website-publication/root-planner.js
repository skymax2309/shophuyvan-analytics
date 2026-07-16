function cleanText(value) {
  return String(value ?? '').replace(/\u00a0/g, ' ').trim()
}

export function normalizeWebsiteSku(value) {
  return cleanText(value).replace(/\s+/g, ' ').toUpperCase()
}

export function warehouseSkuKey(value) {
  return cleanText(value)
}

function parseArray(value) {
  if (Array.isArray(value)) return value
  if (!value) return []
  try {
    const parsed = JSON.parse(value)
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

async function rootIdForGroup(groupKey) {
  const bytes = new TextEncoder().encode(`shv-product-root:${groupKey}`)
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  const hex = [...new Uint8Array(digest)].map(value => value.toString(16).padStart(2, '0')).join('')
  return `root_${hex.slice(0, 24)}`
}

async function membershipIdFor(rootId, sku) {
  const exactSku = warehouseSkuKey(sku)
  const bytes = new TextEncoder().encode(`shv-product-member:${rootId}:${exactSku}`)
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  const hex = [...new Uint8Array(digest)].map(value => value.toString(16).padStart(2, '0')).join('')
  return `member_${hex.slice(0, 32)}`
}

function productGroupKey(product = {}) {
  const sku = normalizeWebsiteSku(product.sku)
  const parentSku = normalizeWebsiteSku(product.parent_sku)
  if (parentSku) return `parent:${parentSku}`
  if (Number(product.is_parent || 0) === 1) return `parent:${sku}`
  return `sku:${sku}`
}

function memberRole(product = {}, groupSize = 1) {
  if (Number(product.is_parent || 0) === 1) return 'parent'
  if (cleanText(product.parent_sku) || groupSize > 1) return 'variant'
  return 'primary'
}

function rootKind(products = []) {
  if (products.some(product => Number(product.is_parent || 0) === 1) || products.length > 1) return 'merged_group'
  return Number(products[0]?.is_combo || 0) === 1 ? 'combo' : 'single'
}

export async function buildProductRootBackfillPlan(products = [], existingMemberships = []) {
  const rows = products.filter(product => warehouseSkuKey(product?.sku))
  const activeBySku = new Map()
  for (const membership of existingMemberships) {
    if (cleanText(membership?.status || 'active').toLowerCase() !== 'active') continue
    const sku = warehouseSkuKey(membership?.sku)
    if (sku) activeBySku.set(sku, membership)
  }

  const grouped = new Map()
  for (const product of rows) {
    const key = productGroupKey(product)
    if (!grouped.has(key)) grouped.set(key, [])
    grouped.get(key).push(product)
  }

  const groups = []
  const members = []
  const conflicts = []
  let alreadyMapped = 0

  for (const [groupKey, groupProducts] of grouped.entries()) {
    const existingRoots = [...new Set(groupProducts
      .map(product => activeBySku.get(warehouseSkuKey(product.sku))?.root_id)
      .filter(Boolean))]
    const unmapped = groupProducts.filter(product => !activeBySku.has(warehouseSkuKey(product.sku)))
    alreadyMapped += groupProducts.length - unmapped.length
    if (!unmapped.length) continue
    if (existingRoots.length > 1) {
      conflicts.push({
        group_key: groupKey,
        root_ids: existingRoots,
        unmapped_skus: unmapped.map(product => cleanText(product.sku))
      })
      continue
    }

    const rootId = existingRoots[0] || await rootIdForGroup(groupKey)
    const kind = rootKind(groupProducts)
    if (!existingRoots.length) {
      groups.push({
        root_id: rootId,
        root_kind: kind,
        group_key: groupKey,
        member_skus: groupProducts.map(product => cleanText(product.sku))
      })
    }
    for (const product of unmapped) {
      members.push({
        membership_id: await membershipIdFor(rootId, product.sku),
        root_id: rootId,
        sku: cleanText(product.sku),
        member_role: memberRole(product, groupProducts.length),
        status: 'active'
      })
    }
  }

  return {
    groups,
    members,
    conflicts,
    already_mapped: alreadyMapped,
    total_products: rows.length
  }
}

function directStock(product = {}) {
  const main = Number(product.stock_main || 0) || 0
  const sub = Number(product.stock_sub || 0) || 0
  if (main || sub) return Math.max(0, main + sub)
  return Math.max(0, Number(product.stock || 0) || 0)
}

function buildProductLookup(products = []) {
  const exact = new Map()
  for (const product of products) {
    const exactSku = warehouseSkuKey(product?.sku)
    if (!exactSku) continue
    exact.set(exactSku, product)
  }
  return exact
}

function resolveComboComponent(productLookup, sku) {
  return productLookup.get(warehouseSkuKey(sku)) || null
}

function productStock(product, productLookup, stack = new Set()) {
  const sku = warehouseSkuKey(product?.sku)
  if (!sku || stack.has(sku)) return 0
  if (Number(product?.is_combo || 0) !== 1) return directStock(product)
  const items = parseArray(product.combo_items)
  if (!items.length) return 0
  const nextStack = new Set(stack)
  nextStack.add(sku)
  const capacities = []
  for (const item of items) {
    const component = resolveComboComponent(productLookup, item?.sku)
    const quantity = Math.max(1, Number(item?.qty || item?.quantity || 1) || 1)
    if (!component) return 0
    capacities.push(Math.floor(productStock(component, productLookup, nextStack) / quantity))
  }
  return capacities.length ? Math.max(0, Math.min(...capacities)) : 0
}

export function computeRootInventory(products = [], memberships = []) {
  const productLookup = buildProductLookup(products)
  const byRoot = new Map()
  for (const membership of memberships) {
    if (cleanText(membership?.status || 'active').toLowerCase() !== 'active') continue
    if (!byRoot.has(membership.root_id)) byRoot.set(membership.root_id, [])
    byRoot.get(membership.root_id).push(membership)
  }

  const result = {}
  for (const [rootId, rootMembers] of byRoot.entries()) {
    const stockBearingMembers = rootMembers.filter(member => !['parent', 'alias'].includes(cleanText(member.member_role).toLowerCase()))
    const selected = stockBearingMembers.length ? stockBearingMembers : rootMembers
    const rows = selected
      .map(member => productLookup.get(warehouseSkuKey(member.sku)))
      .filter(Boolean)
    const memberStock = rows.map(product => ({
      sku: cleanText(product.sku),
      stock: productStock(product, productLookup)
    }))
    result[rootId] = {
      available_stock: memberStock.reduce((sum, item) => sum + item.stock, 0),
      member_stock: memberStock
    }
  }
  return result
}

export function collectListingSkus(listing = {}) {
  const variations = parseArray(listing.variations || listing.models || listing.model_list)
  const values = [
    listing.item_sku,
    listing.seller_sku,
    ...variations.flatMap(variation => [
      variation?.sku,
      variation?.platform_sku,
      variation?.seller_sku,
      variation?.model_sku
    ])
  ]
  return [...new Set(values.map(normalizeWebsiteSku).filter(Boolean))]
}

export function planSourceLink(listing = {}, memberships = []) {
  const rootsBySku = new Map()
  for (const membership of memberships) {
    if (cleanText(membership?.status || 'active').toLowerCase() !== 'active') continue
    const sku = normalizeWebsiteSku(membership?.sku)
    if (!sku) continue
    if (!rootsBySku.has(sku)) rootsBySku.set(sku, new Set())
    rootsBySku.get(sku).add(membership.root_id)
  }
  const listingSkus = collectListingSkus(listing)
  const candidateRootIds = [...new Set(listingSkus.flatMap(sku => [...(rootsBySku.get(sku) || [])]))]
  if (candidateRootIds.length === 1) {
    return {
      root_id: candidateRootIds[0],
      relationship_status: 'linked',
      candidate_root_ids: candidateRootIds,
      matched_skus: listingSkus.filter(sku => rootsBySku.get(sku)?.has(candidateRootIds[0]))
    }
  }
  return {
    root_id: null,
    relationship_status: candidateRootIds.length > 1 ? 'ambiguous' : 'pending',
    candidate_root_ids: candidateRootIds,
    matched_skus: listingSkus.filter(sku => rootsBySku.has(sku))
  }
}
