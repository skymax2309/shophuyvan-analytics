export const CHANNEL_OPTIONS = [
  { value: 'shopee', label: 'Shopee' },
  { value: 'lazada', label: 'Lazada' },
  { value: 'tiktok', label: 'TikTok' },
  { value: 'zalo', label: 'Zalo' },
  { value: 'facebook', label: 'Facebook' }
]

export const DEFAULT_CHANNELS = ['shopee']

export async function fetchJson(base, path, opt = {}) {
  const response = await fetch(base + path, {
    cache: 'no-store',
    headers: { 'Content-Type': 'application/json' },
    ...opt
  })
  const data = await response.json().catch(() => ({}))
  if (!response.ok || data.ok === false) {
    throw new Error(data.error_message || data.message || data.error || 'API lỗi')
  }
  return data
}

export function escapeHtml(text = '') {
  return String(text || '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  })[char])
}

export function cleanText(value = '') {
  return String(value || '').replace(/\u00a0/g, ' ').trim()
}

export function validChannel(value = '') {
  const channel = cleanText(value).toLowerCase()
  return CHANNEL_OPTIONS.some(item => item.value === channel) ? channel : ''
}

export function channelLabel(channel = '') {
  return CHANNEL_OPTIONS.find(item => item.value === cleanText(channel).toLowerCase())?.label || cleanText(channel)
}

export function channelsLabelFor(channels = []) {
  const labels = [...new Set((channels || []).map(channelLabel).filter(Boolean))]
  if (!labels.length) return channelLabel(DEFAULT_CHANNELS[0])
  return labels.join(', ')
}

function compactHash(value = '') {
  let hash = 2166136261
  for (const char of String(value || '')) {
    hash ^= char.charCodeAt(0)
    hash = Math.imul(hash, 16777619)
  }
  return (hash >>> 0).toString(36)
}

export function createTrainingGroupMeta(payload = {}) {
  const channels = [...new Set((payload.channels || [payload.channel]).map(validChannel).filter(Boolean))]
  if (channels.length < 2) return null
  const content = [
    payload.question_type,
    payload.question,
    payload.answer,
    payload.intent,
    payload.shop_id,
    payload.product_sku,
    payload.product_name,
    payload.order_code
  ].map(cleanText).join('\n')
  return {
    id: `train_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
    channels,
    hash: compactHash(content),
    saved_at: new Date().toISOString()
  }
}

export function trainingGroupTags(meta = null) {
  if (!meta?.channels?.length || meta.channels.length < 2) return []
  return [
    `training_group:${meta.id}`,
    `training_channels:${meta.channels.join(',')}`,
    `training_hash:${meta.hash}`,
    `training_saved_at:${meta.saved_at}`
  ]
}

export function parseTrainingGroupTags(tags = []) {
  const values = {}
  for (const tag of Array.isArray(tags) ? tags : []) {
    const raw = cleanText(tag)
    const index = raw.indexOf(':')
    if (index < 0) continue
    const key = raw.slice(0, index)
    if (!key.startsWith('training_')) continue
    values[key] = cleanText(raw.slice(index + 1))
  }
  const channels = [...new Set((values.training_channels || '')
    .split(',')
    .map(validChannel)
    .filter(Boolean))]
  if (channels.length < 2) return null
  return {
    id: values.training_group || '',
    channels,
    hash: values.training_hash || '',
    saved_at: values.training_saved_at || ''
  }
}

export function nowSortValue(value = '') {
  const stamp = Date.parse(value || '')
  return Number.isFinite(stamp) ? stamp : 0
}

export function scopeLabel(payload = {}) {
  if (payload.scope_mode === 'shop' && payload.shop_id) return `Chỉ riêng shop ${payload.shop_id}`
  return 'Dùng chung toàn hệ thống'
}

export function orderDisplayText(order = null) {
  if (!order) return ''
  return [
    cleanText(order.order_id),
    cleanText(order.customer_name),
    cleanText(order.shop)
  ].filter(Boolean).join(' · ')
}

export function orderDateDetailText(value = '') {
  return cleanText(value).replace('T', ' ').slice(0, 16)
}
