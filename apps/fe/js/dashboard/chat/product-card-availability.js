function cleanText(value, fallback = '') {
  if (value === 0) return '0'
  if (value === null || value === undefined) return fallback
  const text = String(value).trim()
  return text || fallback
}

function lower(value) {
  return cleanText(value).toLowerCase()
}

export function productCardAvailabilityForConversation(conversation = {}) {
  const channel = lower(conversation.channel)
  const mode = lower(conversation.shop_chat_mode)
  const sendCapability = lower(conversation.send_capability)
  const syncCapability = lower(conversation.sync_capability)
  const supported = channel === 'shopee' || channel === 'lazada'

  if (!supported) {
    return {
      source: 'chat_capability',
      supported: false,
      eligible: false,
      availability_status: 'not_supported',
      send_capability: sendCapability,
      block_message: ''
    }
  }

  if (sendCapability === 'official_api' || sendCapability === 'bridge') {
    return {
      source: 'chat_capability',
      supported: true,
      eligible: true,
      availability_status: 'eligible',
      send_capability: sendCapability,
      block_message: ''
    }
  }

  if (sendCapability === 'manual_only' || mode === 'manual') {
    return {
      source: 'chat_capability',
      supported: true,
      eligible: false,
      availability_status: 'manual_only',
      send_capability: sendCapability,
      block_message: 'Shop này đang ở chế độ gửi tay. Có thể chèn thông tin sản phẩm vào bản nháp.'
    }
  }

  if (mode === 'browser_helper' || syncCapability === 'browser_helper') {
    return {
      source: 'chat_capability',
      supported: true,
      eligible: false,
      availability_status: 'helper_required',
      send_capability: sendCapability,
      block_message: 'Shop này cần helper trình duyệt để thao tác trên sàn. Có thể chèn thông tin sản phẩm vào bản nháp.'
    }
  }

  return {
    source: 'chat_capability',
    supported: true,
    eligible: false,
    availability_status: 'blocked',
    send_capability: sendCapability,
    block_message: 'Shop này chưa bật gửi thẻ sản phẩm tự động trong Chat.'
  }
}

export function canSendProductCardDirect(availability = {}) {
  const sendCapability = lower(availability.send_capability)
  return availability.eligible === true && (sendCapability === 'official_api' || sendCapability === 'bridge')
}

export function canInsertProductSummary(availability = {}) {
  return availability.supported !== false && !canSendProductCardDirect(availability)
}

export function productCardAvailabilityTone(availability = {}) {
  const status = lower(availability.availability_status)
  if (status === 'eligible') return 'ok'
  if (status === 'manual_only' || status === 'helper_required') return 'warn'
  if (status === 'blocked') return 'danger'
  if (status === 'unknown') return 'warn'
  return ''
}

export function productCardAvailabilityBadge(availability = {}) {
  const status = lower(availability.availability_status)
  if (status === 'eligible') return 'Có thể gửi'
  if (status === 'manual_only' || status === 'helper_required') return 'Gửi tay'
  if (status === 'blocked') return 'Chưa bật gửi'
  if (status === 'unknown') return 'Chờ kiểm tra'
  return ''
}

export function productCardAvailabilitySummary(availability = {}) {
  const status = lower(availability.availability_status)
  if (status === 'eligible') return ''
  if (status === 'manual_only' || status === 'helper_required' || status === 'blocked' || status === 'unknown') {
    return cleanText(availability.block_message, 'Chưa thể gửi thẻ sản phẩm trực tiếp. Có thể chèn thông tin sản phẩm vào bản nháp.')
  }
  return ''
}
