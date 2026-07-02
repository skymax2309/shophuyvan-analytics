(function bootstrapPackingVideoLibrary() {
  const API_BASE = window.SHV_AUTH?.API || 'https://huyvan-worker-api.nghiemchihuy.workers.dev'
  const FIELD_HINTS = new Set([
    'orderid',
    'ordersn',
    'orderno',
    'ordernumber',
    'trackingnumber',
    'trackingno',
    'waybill',
    'waybillno',
    'logisticsno',
    'shippingcode',
    'packagenumber',
    'packageno'
  ])

  function cleanText(value) {
    return String(value ?? '').trim()
  }

  function escapeHtml(value) {
    return cleanText(value)
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
      .replaceAll("'", '&#39;')
  }

  function shortDateTime(value) {
    const text = cleanText(value)
    if (!text) return '--'
    const date = new Date(text)
    if (Number.isNaN(date.getTime())) return text
    return date.toLocaleString('vi-VN', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit'
    })
  }

  function addScanCandidate(list, seen, value) {
    const token = cleanText(value).replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9._-]+$/g, '')
    if (!token || token.length < 6 || token.length > 50) return
    if (!/[0-9]/.test(token)) return
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(token)) return
    if (/^(HTTPS?|WWW|SELLER|SHOPEE|LAZADA|TIKTOK|ORDER|TRACKING|WAYBILL|NUMBER)$/i.test(token)) return
    const key = token.toUpperCase()
    if (seen.has(key)) return
    seen.add(key)
    list.push(token)
  }

  function normalizePackingScanInput(rawValue) {
    const raw = cleanText(rawValue)
    if (!raw) return { raw: '', code: '', candidates: [] }
    const seen = new Set()
    const candidates = []
    const texts = [raw]

    try {
      const decoded = decodeURIComponent(raw)
      if (decoded && decoded !== raw) texts.push(decoded)
    } catch {}

    texts.forEach((text) => {
      try {
        const parsedUrl = /^https?:\/\//i.test(text) ? new URL(text) : null
        if (parsedUrl) {
          for (const [key, value] of parsedUrl.searchParams.entries()) {
            const normalizedKey = cleanText(key).replace(/[^a-z0-9]/gi, '').toLowerCase()
            if (FIELD_HINTS.has(normalizedKey)) addScanCandidate(candidates, seen, value)
          }
          parsedUrl.pathname.split(/[\/\s]+/).forEach((part) => addScanCandidate(candidates, seen, part))
        }
      } catch {}

      try {
        const params = new URLSearchParams(text.replace(/^[?#]/, ''))
        for (const [key, value] of params.entries()) {
          const normalizedKey = cleanText(key).replace(/[^a-z0-9]/gi, '').toLowerCase()
          if (FIELD_HINTS.has(normalizedKey)) addScanCandidate(candidates, seen, value)
        }
      } catch {}

      if (/^[\[{]/.test(text)) {
        try {
          const parsed = JSON.parse(text)
          Object.entries(parsed || {}).forEach(([key, value]) => {
            const normalizedKey = cleanText(key).replace(/[^a-z0-9]/gi, '').toLowerCase()
            if (FIELD_HINTS.has(normalizedKey)) addScanCandidate(candidates, seen, value)
          })
        } catch {}
      }

      const keyedPattern = /(?:order|tracking|waybill|logistics|package|shipping)[_\-\s]*(?:id|sn|no|number|code)?\s*[:=]\s*["']?([A-Za-z0-9._-]{6,50})/gi
      for (const match of text.matchAll(keyedPattern)) addScanCandidate(candidates, seen, match[1])
      addScanCandidate(candidates, seen, text)
      for (const match of text.matchAll(/[A-Za-z0-9][A-Za-z0-9._-]{5,49}/g)) addScanCandidate(candidates, seen, match[0])
    })

    return { raw, code: candidates[0] || raw, candidates }
  }

  function packingQuantityText(data) {
    const summary = data?.item_summary || {}
    const order = data?.order || {}
    const totalQty = Number(summary.total_qty || order.total_qty || 0)
    const skuCount = Number(summary.sku_count || order.sku_count || 0)
    if (!data?.found) return cleanText(data?.advice || 'Không tìm thấy đơn trong OMS.')
    if (totalQty > 0) return `Đơn này có ${totalQty} sản phẩm${skuCount > 1 ? `, ${skuCount} mã hàng` : ''}.`
    return 'Đơn này chưa có dữ liệu sản phẩm trong OMS.'
  }

  function speakPackingQuantity(data) {
    const message = cleanText(data?.speech_text || packingQuantityText(data))
    if (!message || !('speechSynthesis' in window)) return
    try {
      window.speechSynthesis.cancel()
      const utterance = new SpeechSynthesisUtterance(message)
      utterance.lang = 'vi-VN'
      utterance.rate = 1.02
      utterance.pitch = 1
      utterance.volume = 1
      window.speechSynthesis.speak(utterance)
    } catch {}
  }

  async function fetchJson(url, options) {
    const response = await fetch(url, options)
    const data = await response.json().catch(() => ({}))
    if (!response.ok || data?.status === 'error') {
      throw new Error(cleanText(data?.message || data?.error) || `Lỗi HTTP ${response.status}`)
    }
    return data
  }

  function renderPackingScanStatus(data, tone = '') {
    const box = document.getElementById('packingScanStatus')
    if (!box) return
    const label = data?.label || {}
    const order = data?.order || {}
    const quantityText = packingQuantityText(data)
    const latestVideo = data?.latest_video || null
    const evidence = data?.evidence || {}
    const videoUrl = latestVideo?.video_url ? `${API_BASE}/api/file/${encodeURIComponent(cleanText(latestVideo.video_url))}` : ''
    const labelUrl = label.valid && order.order_id ? `${API_BASE}/api/label/${encodeURIComponent(cleanText(order.order_id))}.pdf` : ''
    const statusClass = tone || (data?.found && label.valid ? 'success' : data?.found ? 'warning' : 'error')
    box.className = `video-status-box compact ${statusClass}`.trim()
    box.innerHTML = `
      <strong>${data?.found ? `Đơn ${escapeHtml(order.order_id || '')}` : 'Chưa tìm thấy đơn trong OMS'}</strong><br>
      ${data?.found ? `${escapeHtml(order.platform || '')} · ${escapeHtml(order.shop || '')} · ${escapeHtml(order.shipping_status || order.oms_status || 'Chưa rõ trạng thái')}` : escapeHtml(data?.advice || 'Cần đồng bộ/import đơn trước khi chốt kho.')}<br>
      Sản phẩm: ${escapeHtml(quantityText)}<br>
      Tem: ${label.valid ? 'hợp lệ' : `chưa hợp lệ${label.error ? ` (${escapeHtml(label.error)})` : ''}`} ·
      Video: ${latestVideo ? `đã có lúc ${escapeHtml(shortDateTime(latestVideo.created_at))}` : 'chưa có'}<br>
      ${order.is_return_refund ? `Khiếu nại hoàn/trả: ${evidence.complaint_ready ? 'có video để tải lên sàn' : 'thiếu video đóng gói'}` : 'Đóng gói thường: dùng để kiểm tra tem và video nội bộ.'}
      ${(videoUrl || labelUrl) ? `<div class="video-inline-actions">${videoUrl ? `<a class="video-link-btn" href="${videoUrl}" download="video-${escapeHtml(cleanText(order.order_id || 'dong-goi'))}">Tải video</a>` : ''}${labelUrl ? `<a class="video-link-btn secondary" href="${labelUrl}" target="_blank" rel="noopener">Mở tem</a>` : ''}</div>` : ''}
    `
  }

  async function verifyPackingScan() {
    const input = document.getElementById('packingSearchInput')
    const scan = normalizePackingScanInput(input?.value || '')
    const query = scan.code
    if (!query) {
      renderPackingScanStatus({ found: false, advice: 'Chưa nhập mã đơn hoặc mã vận đơn.' }, 'warning')
      return null
    }
    if (input && scan.raw && scan.raw !== query) input.value = query
    try {
      const data = await fetchJson(`${API_BASE}/api/cctv/scan-order?code=${encodeURIComponent(query)}`)
      renderPackingScanStatus(data)
      speakPackingQuantity(data)
      return data
    } catch (error) {
      renderPackingScanStatus({ found: false, advice: error.message }, 'error')
      return null
    }
  }

  async function loadPackingVideos() {
    const query = cleanText(document.getElementById('packingSearchInput')?.value || '')
    const list = document.getElementById('packingVideoList')
    if (!list) return
    list.innerHTML = '<div class="video-empty"><strong>Đang tải kho video đóng gói...</strong></div>'
    try {
      const data = await fetchJson(`${API_BASE}/api/cctv/videos?search=${encodeURIComponent(query)}`)
      const rows = Array.isArray(data) ? data : []
      if (!rows.length) {
        list.innerHTML = '<div class="video-empty"><strong>Không tìm thấy video đóng gói phù hợp.</strong></div>'
        return
      }
      list.innerHTML = rows.map((row) => {
        const fileUrl = `${API_BASE}/api/file/${encodeURIComponent(cleanText(row.video_url))}`
        const mimeType = cleanText(row.video_url).toLowerCase().endsWith('.webm') ? 'video/webm' : 'video/mp4'
        return `
          <article class="video-packing-card">
            <strong>Mã đơn: ${escapeHtml(cleanText(row.order_id))}</strong>
            <span class="video-mini-label">Quét lúc: ${escapeHtml(shortDateTime(row.created_at))}</span>
            <span class="video-mini-label">${escapeHtml(cleanText(row.platform || ''))}${row.shop ? ` · ${escapeHtml(cleanText(row.shop))}` : ''}${row.shipping_status ? ` · ${escapeHtml(cleanText(row.shipping_status))}` : ''}</span>
            <span class="video-mini-label">Tem: ${row.label_storage_key && !row.label_error ? 'đã có' : 'chưa rõ/chưa hợp lệ'}</span>
            <span class="video-mini-label">Bằng chứng khiếu nại: dùng video này nếu đơn bị trả hàng/hoàn tiền.</span>
            <video controls preload="metadata">
              <source src="${fileUrl}" type="${mimeType}">
            </video>
            <a class="video-link-btn" href="${fileUrl}" download="video-${escapeHtml(cleanText(row.order_id))}">Tải video</a>
          </article>
        `
      }).join('')
    } catch (error) {
      list.innerHTML = `<div class="video-status-box error">${escapeHtml(error.message)}</div>`
    }
  }

  function applyInitialSearch() {
    const params = new URLSearchParams(window.location.search)
    const initialValue = cleanText(params.get('search') || params.get('code'))
    const input = document.getElementById('packingSearchInput')
    if (input && initialValue) input.value = initialValue
    return initialValue
  }

  function bindEvents() {
    document.getElementById('packingVerifyBtn')?.addEventListener('click', verifyPackingScan)
    document.getElementById('packingSearchBtn')?.addEventListener('click', loadPackingVideos)
    document.getElementById('packingSearchInput')?.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        verifyPackingScan().then(() => loadPackingVideos())
      }
    })
  }

  async function init() {
    const initialValue = applyInitialSearch()
    bindEvents()
    if (initialValue) {
      await verifyPackingScan()
      await loadPackingVideos()
    }
  }

  if (document.readyState === 'loading') {
    window.addEventListener('DOMContentLoaded', init)
  } else {
    init()
  }
})()
