function text(value = '') {
  return String(value || '').replace(/\u00a0/g, ' ').trim()
}

function plainLabel(value = '') {
  return text(value)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[đĐ]/g, 'd')
    .toLowerCase()
}

function tagValue(tags = [], acceptedLabels = []) {
  for (const tag of tags) {
    const raw = text(tag)
    const colonIndex = raw.indexOf(':')
    if (colonIndex < 0) continue
    const label = plainLabel(raw.slice(0, colonIndex))
    if (acceptedLabels.includes(label)) return text(raw.slice(colonIndex + 1))
  }
  return ''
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
  const sku = tagValue(tags, ['sku'])
  const model = tagValue(tags, ['mau', 'ten sp'])
  const orderCode = tagValue(tags, ['don', 'ma don', 'van don', 'ma van don', 'tracking'])
  return {
    product: sku || model
      ? {
        sku,
        name: model,
        binding_mode: sku ? 'sku' : 'product_name'
      }
      : null,
    order: orderCode ? { order_id: orderCode } : null
  }
}

export function questionTypeLabel(type = 'general_faq') {
  if (type === 'product') return 'Theo sản phẩm'
  if (type === 'order_tracking') return 'Theo đơn / vận chuyển'
  return 'FAQ chung'
}

export function questionTypeFromEntry(entry = {}) {
  const explicit = text(entry.question_type)
  if (['general_faq', 'product', 'order_tracking'].includes(explicit)) return explicit
  const tags = Array.isArray(entry.source_tags) ? entry.source_tags : []
  const typeText = plainLabel(tagValue(tags, ['loai']))
  if (typeText.includes('san pham')) return 'product'
  if (typeText.includes('don') || typeText.includes('van chuyen')) return 'order_tracking'
  const sourceTags = parseSourceTags(entry)
  if (sourceTags.order) return 'order_tracking'
  if (sourceTags.product) return 'product'
  return 'general_faq'
}

export function recentMetaLine(entry = {}) {
  const parts = []
  parts.push(questionTypeLabel(questionTypeFromEntry(entry)))
  if (entry.shop_id) parts.push(`Shop ${text(entry.shop_id)}`)
  const tags = Array.isArray(entry.source_tags) ? entry.source_tags : []
  const sku = tagValue(tags, ['sku'])
  const model = tagValue(tags, ['mau', 'ten sp'])
  const orderCode = tagValue(tags, ['don', 'ma don', 'van don', 'ma van don', 'tracking'])
  if (sku) parts.push(`SKU: ${sku}`)
  else if (model) parts.push(`Mẫu: ${model}`)
  if (orderCode) parts.push(`Đơn: ${orderCode}`)
  return parts.join(' · ') || 'FAQ chung'
}
