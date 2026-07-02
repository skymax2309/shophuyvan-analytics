function text(value = '') {
  return String(value || '').replace(/\u00a0/g, ' ').trim()
}

export function productChoiceName(item = {}) {
  return text(item.product_name || item.name || item.title || item.variation_name || item.sku || item.platform_sku)
}

export function productDisplayText(product = null) {
  if (!product) return ''
  const name = text(product.name || product.product_name || product.title || product.variation_name)
  const sku = text(product.sku || product.platform_sku)
  if (text(product.binding_mode) === 'product_name') return name
  if (name && sku) return `${name} · SKU ${sku}`
  if (sku) return `SKU ${sku}`
  return name
}

export function productChoiceDetailText(item = {}) {
  const parts = []
  const shops = Array.isArray(item.shops) ? item.shops.filter(Boolean) : []
  const matchCount = Number(item.match_count || 0)
  if (shops.length === 1) parts.push(shops[0])
  else if (shops.length > 1) parts.push(`${shops.length} shop`)
  if (matchCount > 1) parts.push(`${matchCount} biến thể gần đúng`)
  return parts.join(' · ')
}

export function groupProductResults(items = []) {
  const grouped = new Map()
  for (const rawItem of items || []) {
    const name = productChoiceName(rawItem)
    if (!name) continue
    const key = name.toLowerCase()
    const shop = text(rawItem.shop)
    const current = grouped.get(key)
    if (!current) {
      grouped.set(key, {
        ...rawItem,
        name,
        sku: '',
        binding_mode: 'product_name',
        shops: shop ? [shop] : [],
        match_count: 1
      })
      continue
    }
    current.match_count += 1
    if (shop && !current.shops.includes(shop)) current.shops.push(shop)
  }
  return [...grouped.values()].slice(0, 8)
}

export function parseSourceTags(entry = {}) {
  const tags = Array.isArray(entry.source_tags) ? entry.source_tags : []
  const skuTag = tags.find(tag => /^SKU:/i.test(tag))
  const modelTag = tags.find(tag => /^(Mẫu|Tên SP|Ten SP):/i.test(tag))
  return {
    product: skuTag || modelTag
      ? {
        sku: text(String(skuTag || '').replace(/^SKU:/i, '')),
        name: text(String(modelTag || '').replace(/^(Mẫu|Tên SP|Ten SP):/i, '')),
        binding_mode: skuTag ? 'sku' : 'product_name'
      }
      : null
  }
}

export function recentMetaLine(entry = {}) {
  const parts = []
  if (entry.shop_id) parts.push(`Shop ${text(entry.shop_id)}`)
  const tags = Array.isArray(entry.source_tags) ? entry.source_tags : []
  const skuTag = tags.find(tag => /^SKU:/i.test(tag))
  const modelTag = tags.find(tag => /^(Mẫu|Tên SP|Ten SP):/i.test(tag))
  if (skuTag) parts.push(text(skuTag))
  else if (modelTag) parts.push(text(modelTag))
  return parts.join(' · ') || 'Dùng chung toàn hệ thống'
}
