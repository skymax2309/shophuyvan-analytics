import { normalizeOrderStatusCore } from './status-core.js'

function cleanOrderReadText(value) {
  return String(value ?? '').replace(/\u00a0/g, ' ').trim()
}

function lowerOrderReadText(value) {
  return cleanOrderReadText(value).toLowerCase()
}

function numberOrderRead(value) {
  const n = Number(value)
  return Number.isFinite(n) ? n : 0
}

function labelUrlFromStorage(orderId, storageKey = '') {
  const key = cleanOrderReadText(storageKey)
  if (!key) return ''
  const lower = key.toLowerCase()
  const ext = lower.endsWith('.html') || lower.endsWith('.htm') ? 'html' : 'pdf'
  return `/api/label/${encodeURIComponent(cleanOrderReadText(orderId))}.${ext}`
}

function isValidLabelDocument(row = {}, storageKey = '', explicitUrl = '') {
  const path = cleanOrderReadText(storageKey || explicitUrl).toLowerCase()
  const contentType = cleanOrderReadText(row.label_content_type || row.content_type || row.label_mime_type).toLowerCase()
  if (!path && !contentType) return false
  if (path.endsWith('.html') || path.endsWith('.htm') || contentType.includes('html')) return false
  if (path.endsWith('.pdf') || contentType.includes('application/pdf')) return true
  return false
}

function truthyOrderReadFlag(value) {
  return value === true || value === 1 || value === '1'
}

function deriveLabelDownloadCapability(row = {}, platform = '') {
  const explicitMode = lowerOrderReadText(row.label_download_mode)
  if (explicitMode) {
    return {
      label_download_mode: explicitMode,
      label_download_supported: truthyOrderReadFlag(row.label_download_supported),
      label_download_source: cleanOrderReadText(row.label_download_source),
      label_download_reason: cleanOrderReadText(row.label_download_reason),
      label_download_read_only: truthyOrderReadFlag(row.label_download_read_only),
      label_download_requires_manual: truthyOrderReadFlag(row.label_download_requires_manual)
    }
  }

  const refreshMode = lowerOrderReadText(row.label_refresh_mode || row.refresh_mode)
  const apiConnected = numberOrderRead(row.label_api_connected ?? row.api_connected) > 0
  if (['shopee', 'lazada'].includes(platform) && apiConnected && (refreshMode === 'api' || !refreshMode)) {
    const isLazada = platform === 'lazada'
    return {
      label_download_mode: isLazada ? 'api_print_awb_read_only' : 'api_document_generation_then_download',
      label_download_supported: true,
      label_download_source: isLazada
        ? 'lazada_fulfillment:order.package.document.get'
        : 'shopee_open_platform:logistics.create_shipping_document>get_shipping_document_result>download_shipping_document',
      label_download_reason: isLazada
        ? 'Shop có API tem read-only qua PrintAWB/package document.'
        : 'Shop có API tem qua flow chứng từ in chính thức: tạo chứng từ in, kiểm READY rồi tải PDF. Không gọi endpoint đổi trạng thái giao hàng.',
      label_download_read_only: true,
      label_download_requires_manual: false
    }
  }

  if (['shopee', 'lazada', 'tiktok'].includes(platform)) {
    return {
      label_download_mode: 'manual_required',
      label_download_supported: false,
      label_download_source: platform === 'tiktok' ? 'tiktok_no_official_label_api_in_core' : `${platform}_manual_or_browser`,
      label_download_reason: platform === 'tiktok'
        ? 'TikTok chưa có API tải tem chính thức trong Core.'
        : 'Shop chưa có capability tải tem read-only đã xác minh.',
      label_download_read_only: false,
      label_download_requires_manual: true
    }
  }

  return {
    label_download_mode: 'not_supported',
    label_download_supported: false,
    label_download_source: 'unsupported_platform',
    label_download_reason: 'Sàn/shop này chưa hỗ trợ tải tem trong OMS.',
    label_download_read_only: false,
    label_download_requires_manual: false
  }
}

export function buildOrderLabelState(row = {}, statusCore = null) {
  const core = statusCore || normalizeOrderStatusCore(row)
  const orderId = cleanOrderReadText(row.order_id || row.platform_order_id)
  const storageKey = cleanOrderReadText(
    row.label_file_path ||
    row.label_storage_key ||
    row.shipping_label_path ||
    row.storage_key
  )
  const explicitUrl = cleanOrderReadText(row.shipping_label_url || row.label_url)
  const lastError = cleanOrderReadText(row.last_label_error || row.label_error || row.error)
  const lastDownloadedAt = cleanOrderReadText(row.last_label_download_at || row.label_refreshed_at || row.refreshed_at)
  const platform = lowerOrderReadText(row.platform)
  const labelCapability = deriveLabelDownloadCapability(row, platform)
  const labelDocumentValid = isValidLabelDocument(row, storageKey, explicitUrl)
  const trackingNumber = cleanOrderReadText(row.tracking_number || row.tracking_core_tracking_number || row.core_tracking_number)
  const labelValid = Boolean(labelDocumentValid && trackingNumber && !lastError)
  const supportedPlatform = ['shopee', 'lazada', 'tiktok'].includes(platform)
  const terminal = Boolean(core.terminal_status)
  const fulfillment = cleanOrderReadText(core.fulfillment_status_core).toUpperCase()
  const readyForLabel = [
    'READY_TO_SHIP',
    'PROCESSED',
    'LOGISTICS_REQUEST_CREATED',
    'LOGISTICS_PACKAGED',
    'ADVANCE_FULFILMENT',
    'SHIPPED',
    'TO_CONFIRM_RECEIVE'
  ].includes(fulfillment)

  const lowerLastError = lowerOrderReadText(lastError)
  const retryLabelState = (() => {
    if (!lowerLastError || lowerLastError === 'not_found') return null
    if (
      lowerLastError.includes('pending_document_generation') ||
      lowerLastError.includes('shopee_pdf_not_ready') ||
      lowerLastError.includes('package should print first') ||
      lowerLastError.includes('shipping document') && lowerLastError.includes('ready')
    ) {
      return {
        label_status: 'pending_document_generation',
        label_reason: 'Chưa có file tem, hệ thống đang tạo chứng từ in và sẽ thử lại.'
      }
    }
    if (
      lowerLastError.includes('pending_retry') ||
      lowerLastError.includes('lazada_batch_requeued') ||
      lowerLastError.includes('subrequest') ||
      lowerLastError.includes('too many')
    ) {
      return {
        label_status: 'pending_retry',
        label_reason: 'Batch tải tem quá lớn, hệ thống sẽ tự chia nhỏ và thử lại.'
      }
    }
    return null
  })()

  if (['manual_required', 'label_download_blocked', 'tiktok_label_not_saved_before_packed'].includes(lastError)) {
    return {
      label_eligible: false,
      label_status: 'manual_required',
      label_reason: lastError === 'tiktok_label_not_saved_before_packed' ? lastError : (labelCapability.label_download_reason || lastError),
      label_valid: false,
      shipping_label_url: explicitUrl || labelUrlFromStorage(orderId, storageKey),
      label_file_path: storageKey,
      last_label_download_at: lastDownloadedAt,
      last_label_error: lastError,
      ...labelCapability
    }
  }

  if (retryLabelState) {
    return {
      label_eligible: false,
      label_status: retryLabelState.label_status,
      label_reason: retryLabelState.label_reason,
      label_valid: false,
      shipping_label_url: explicitUrl || labelUrlFromStorage(orderId, storageKey),
      label_file_path: storageKey,
      last_label_download_at: lastDownloadedAt,
      last_label_error: lastError,
      ...labelCapability
    }
  }

  if (lastError && lastError !== 'not_found' && !labelDocumentValid && (terminal || !readyForLabel)) {
    return {
      label_eligible: false,
      label_status: 'not_ready',
      label_reason: terminal ? 'Đơn đã ở trạng thái kết thúc.' : 'Đơn chưa tới bước có thể tải tem.',
      label_valid: false,
      shipping_label_url: '',
      label_file_path: storageKey,
      label_content_type: cleanOrderReadText(row.label_content_type || row.content_type || row.label_mime_type),
      last_label_download_at: lastDownloadedAt,
      last_label_error: lastError,
      ...labelCapability
    }
  }

  if (lastError && lastError !== 'not_found') {
    return {
      label_eligible: false,
      label_status: 'error',
      label_reason: lastError,
      label_valid: false,
      shipping_label_url: explicitUrl || labelUrlFromStorage(orderId, storageKey),
      label_file_path: storageKey,
      last_label_download_at: lastDownloadedAt,
      last_label_error: lastError,
      ...labelCapability
    }
  }

  if (storageKey || explicitUrl) {
    if (!labelValid) {
      const reason = !trackingNumber
        ? 'Chưa có tracking thật nên file tem chưa được coi là hợp lệ.'
        : (!labelDocumentValid ? 'File tem không phải PDF hợp lệ, cần tải lại tem.' : 'Tem chưa hợp lệ.')
      return {
        label_eligible: Boolean(trackingNumber && labelCapability.label_download_supported),
        label_status: trackingNumber ? 'missing_file' : 'missing',
        label_reason: reason,
        label_valid: false,
        shipping_label_url: '',
        label_file_path: storageKey,
        label_content_type: cleanOrderReadText(row.label_content_type || row.content_type || row.label_mime_type),
        last_label_download_at: lastDownloadedAt,
        last_label_error: !trackingNumber ? 'tracking_number_missing' : 'invalid_label_file',
        ...labelCapability
      }
    }
    return {
      label_eligible: true,
      label_status: 'downloaded',
      label_reason: 'Đã có tem trong kho.',
      label_valid: true,
      shipping_label_url: explicitUrl || labelUrlFromStorage(orderId, storageKey),
      label_file_path: storageKey,
      label_content_type: cleanOrderReadText(row.label_content_type || row.content_type || row.label_mime_type),
      last_label_download_at: lastDownloadedAt,
      last_label_error: '',
      ...labelCapability
    }
  }

  if (!supportedPlatform) {
    return {
      label_eligible: false,
      label_status: 'not_supported',
      label_reason: 'Sàn này chưa hỗ trợ tem trong OMS.',
      label_valid: false,
      shipping_label_url: '',
      label_file_path: '',
      last_label_download_at: lastDownloadedAt,
      last_label_error: lastError === 'not_found' ? '' : lastError,
      ...labelCapability
    }
  }

  if (core.order_status_core === 'UNKNOWN') {
    return {
      label_eligible: false,
      label_status: 'not_ready',
      label_reason: 'Trạng thái đơn chưa được Order Status Core nhận diện.',
      label_valid: false,
      shipping_label_url: '',
      label_file_path: '',
      last_label_download_at: lastDownloadedAt,
      last_label_error: lastError === 'not_found' ? '' : lastError,
      ...labelCapability
    }
  }

  if (terminal || !readyForLabel) {
    return {
      label_eligible: false,
      label_status: 'not_ready',
      label_reason: terminal ? 'Đơn đã ở trạng thái kết thúc.' : 'Đơn chưa tới bước có thể tải tem.',
      label_valid: false,
      shipping_label_url: '',
      label_file_path: '',
      last_label_download_at: lastDownloadedAt,
      last_label_error: lastError === 'not_found' ? '' : lastError,
      ...labelCapability
    }
  }

  if (!labelCapability.label_download_supported || !labelCapability.label_download_read_only || labelCapability.label_download_requires_manual) {
    return {
      label_eligible: false,
      label_status: labelCapability.label_download_mode === 'not_supported' ? 'not_supported' : 'manual_required',
      label_reason: labelCapability.label_download_reason || 'Shop/sàn chưa có capability tải tem read-only đã xác minh.',
      label_valid: false,
      shipping_label_url: '',
      label_file_path: '',
      last_label_download_at: lastDownloadedAt,
      last_label_error: lastError === 'not_found' ? '' : lastError,
      ...labelCapability
    }
  }

  return {
    label_eligible: true,
    label_status: 'eligible',
    label_reason: 'Đơn đủ điều kiện tải tem, chưa có file trong kho.',
    label_valid: false,
    shipping_label_url: '',
    label_file_path: '',
    last_label_download_at: lastDownloadedAt,
    last_label_error: lastError === 'not_found' ? '' : lastError,
    ...labelCapability
  }
}
