/*
 * ShopHuyVan — Packing Recorder (genuine MediaRecorder)
 *
 * Flow: scan label -> server resolves the real order -> camera frames are drawn onto a canvas
 * with a real-time watermark (order, tracking, shop, operator, live clock) -> MediaRecorder records
 * the CANVAS stream -> upload to the Worker (R2 + D1 pack_proof_video_key) -> the server read-back
 * confirmation (`verified: true`, exact byte size) is required before any success is shown.
 * Playback / lookup are authenticated fetches; nothing is served from a public URL.
 *
 * Usage:
 *   <div data-shv-packing-recorder data-shop-id="..."></div>   (auto-mounts), or
 *   ShvPackingRecorder.create({ container, shopId, apiBase, operatorName })
 */
(function (global) {
  'use strict'

  var TOKEN_KEY = 'shv_admin_token'
  var USER_KEY = 'shv_admin_user'
  var SCAN_MAX_GAP_MS = 80
  var SCAN_MIN_LENGTH = 4
  var UPLOAD_MAX_ATTEMPTS = 3
  var UPLOAD_RETRY_DELAYS_MS = [2000, 5000]
  var MIN_VIDEO_BYTES = 1024
  var MIME_CANDIDATES = [
    'video/webm;codecs=vp9',
    'video/webm;codecs=vp8',
    'video/webm',
    'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
    'video/mp4;codecs=avc1',
    'video/mp4'
  ]
  var IOS_MIME_CANDIDATES = [
    'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
    'video/mp4;codecs=avc1',
    'video/mp4',
    'video/webm;codecs=vp9',
    'video/webm;codecs=vp8',
    'video/webm'
  ]
  var DEFAULTS = {
    stopCode: 'SHV_STOP_PACKING',
    fps: 15,
    videoBitsPerSecond: 800000,
    maxCanvasWidth: 960,
    maxDurationMs: 7 * 60 * 1000,
    maxBytes: 44 * 1024 * 1024,
    libraryPageSize: 10
  }

  var STYLE_ID = 'shv-pr-style'
  var CSS = [
    '.shv-pr{font-family:"Segoe UI",system-ui,sans-serif;color:#0f172a;display:grid;gap:16px;max-width:980px}',
    '.shv-pr *{box-sizing:border-box}',
    '.shv-pr-card{background:#fff;border:1px solid #e2e8f0;border-radius:14px;padding:16px;box-shadow:0 1px 3px rgba(15,23,42,.06)}',
    '.shv-pr-head{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}',
    '.shv-pr-head h2{margin:0;font-size:18px}',
    '.shv-pr-chip{padding:4px 12px;border-radius:999px;font-size:13px;font-weight:600;background:#e2e8f0;color:#334155}',
    '.shv-pr-chip[data-phase=recording]{background:#fee2e2;color:#b91c1c}',
    '.shv-pr-chip[data-phase=starting],.shv-pr-chip[data-phase=idle-ready]{background:#dcfce7;color:#166534}',
    '.shv-pr-stage{position:relative;background:#0f172a;border-radius:10px;overflow:hidden;aspect-ratio:16/9}',
    '.shv-pr-stage canvas{width:100%;height:100%;display:block;object-fit:contain}',
    '.shv-pr-stage .shv-pr-empty{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;color:#cbd5e1;padding:24px;text-align:center}',
    '.shv-pr-row{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-top:12px}',
    '.shv-pr input[type=text],.shv-pr select{flex:1;min-width:180px;padding:10px 12px;border:1px solid #cbd5e1;border-radius:10px;font-size:15px}',
    '.shv-pr button{padding:10px 16px;border:0;border-radius:10px;font-size:15px;font-weight:600;cursor:pointer;background:#0f766e;color:#fff}',
    '.shv-pr button.secondary{background:#e2e8f0;color:#0f172a}',
    '.shv-pr button.danger{background:#dc2626}',
    '.shv-pr button:disabled{opacity:.5;cursor:not-allowed}',
    '.shv-pr-status{margin-top:12px;padding:10px 12px;border-radius:10px;background:#f1f5f9;font-size:14px;min-height:40px}',
    '.shv-pr-status[data-tone=error]{background:#fee2e2;color:#991b1b}',
    '.shv-pr-status[data-tone=success]{background:#dcfce7;color:#166534}',
    '.shv-pr-status[data-tone=warn]{background:#fef9c3;color:#854d0e}',
    '.shv-pr-list{list-style:none;margin:12px 0 0;padding:0;display:grid;gap:8px}',
    '.shv-pr-list li{display:flex;gap:8px;align-items:center;justify-content:space-between;flex-wrap:wrap;padding:10px 12px;border:1px solid #e2e8f0;border-radius:10px;font-size:14px}',
    '.shv-pr-list .meta{display:grid;gap:2px}',
    '.shv-pr-list .sub{color:#64748b;font-size:12px}',
    '.shv-pr-player{width:100%;margin-top:12px;border-radius:10px;background:#000;max-height:420px}',
    '.shv-pr label.inline{display:flex;gap:6px;align-items:center;font-size:14px;color:#334155}',
    '.shv-pr h3{margin:0 0 4px;font-size:15px}',
    '.shv-pr-order{margin-top:12px;padding:12px 14px;background:#f8fafc;border:1px solid #cbd5e1;border-radius:10px;font-size:14px;width:100%}',
    '.shv-pr-order .sub{color:#64748b;font-size:12px;margin-top:2px}',
    '.shv-pr-items{list-style:none;margin:8px 0 0;padding:0;display:grid;gap:6px}',
    '.shv-pr-items li{display:flex;gap:10px;align-items:center}',
    '.shv-pr-items img{width:40px;height:40px;object-fit:cover;border-radius:6px;background:#e2e8f0}',
    '.shv-pr-items .qty{font-weight:700;min-width:32px;color:#0f766e}',
    '.shv-pr-items .name{flex:1}',
    '.shv-pr-items .sku{color:#64748b;font-size:12px}'
  ].join('\n')

  function injectStyle() {
    if (document.getElementById(STYLE_ID)) return
    var el = document.createElement('style')
    el.id = STYLE_ID
    el.textContent = CSS
    document.head.appendChild(el)
  }

  function h(tag, attrs, children) {
    var el = document.createElement(tag)
    if (attrs) {
      Object.keys(attrs).forEach(function (k) {
        if (k === 'text') el.textContent = attrs[k]
        else if (k === 'class') el.className = attrs[k]
        else el.setAttribute(k, attrs[k])
      })
    }
    ;(children || []).forEach(function (c) { if (c) el.appendChild(c) })
    return el
  }

  function pad2(n) { return n < 10 ? '0' + n : String(n) }

  function formatClock(ts) {
    var d = new Date(ts)
    return pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds()) +
      '  ' + pad2(d.getDate()) + '/' + pad2(d.getMonth() + 1) + '/' + d.getFullYear()
  }

  function formatElapsed(ms) {
    var s = Math.floor(ms / 1000)
    return pad2(Math.floor(s / 60)) + ':' + pad2(s % 60)
  }

  function formatBytes(n) {
    if (n >= 1048576) return (n / 1048576).toFixed(1) + ' MB'
    return Math.max(1, Math.round(n / 1024)) + ' KB'
  }

  function delay(ms) { return new Promise(function (r) { setTimeout(r, ms) }) }

  function ApiError(status, code, message) {
    var e = new Error(message)
    e.name = 'ApiError'
    e.status = status
    e.code = code || ''
    return e
  }

  function isIosOrSafari() {
    var ua = (global.navigator && global.navigator.userAgent) || ''
    if (/(iPhone|iPad|iPod)/i.test(ua)) return true
    if (/Safari/i.test(ua) && !/(Chrome|Chromium|CriOS|Edg)/i.test(ua)) return true
    return false
  }

  function pickMimeType() {
    if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') return ''
    var list = isIosOrSafari() ? IOS_MIME_CANDIDATES : MIME_CANDIDATES
    for (var i = 0; i < list.length; i++) {
      if (MediaRecorder.isTypeSupported(list[i])) return list[i]
    }
    return ''
  }

  function isEditable(el) {
    if (!el || !el.tagName) return false
    var tag = el.tagName.toUpperCase()
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable === true
  }

  function resolveApiBase(options) {
    if (options && options.apiBase) return String(options.apiBase).replace(/\/+$/, '')
    if (global.SHV_API) return String(global.SHV_API).replace(/\/+$/, '')
    if (global.__OMIHUB_API_BASE__) return String(global.__OMIHUB_API_BASE__).replace(/\/+$/, '')
    if (global.__OMIHUB_LIVE_STATE__ && global.__OMIHUB_LIVE_STATE__.apiBaseUrl) return String(global.__OMIHUB_LIVE_STATE__.apiBaseUrl).replace(/\/+$/, '')
    if (typeof global.API === 'string' && global.API) return global.API.replace(/\/+$/, '')
    return ''
  }

  function readOperatorName() {
    try {
      var u = JSON.parse(global.localStorage.getItem(USER_KEY) || 'null')
      return (u && (u.full_name || u.fullName || u.username || u.email)) || ''
    } catch (e) {
      return ''
    }
  }

  function create(options) {
    options = options || {}
    var cfg = {}
    Object.keys(DEFAULTS).forEach(function (k) { cfg[k] = options[k] != null ? options[k] : DEFAULTS[k] })
    var container = options.container
    if (!container) throw new Error('ShvPackingRecorder.create: container is required')

    var apiBase = resolveApiBase(options)
    var shopId = ''
    var operatorName = options.operatorName || readOperatorName()
    var getToken = options.getToken || function () { return global.localStorage.getItem(TOKEN_KEY) || global.localStorage.getItem('omihub_staff_token') || '' }

    var state = {
      phase: 'idle',
      stream: null,
      session: null,
      scanBuffer: '',
      lastKeyAt: 0,
      queue: [],
      queueRunning: false,
      scanChain: Promise.resolve(),
      playerUrl: null,
      libraryPage: 1,
      destroyed: false
    }

    // ---------- DOM ----------
    injectStyle()
    container.textContent = ''
    var root = h('div', { class: 'shv-pr' })
    var chip = h('span', { class: 'shv-pr-chip', 'data-phase': 'idle', text: 'Chưa bật camera' })
    var video = h('video', { playsinline: '', muted: '', autoplay: '' })
    video.muted = true
    video.style.display = 'none'
    var canvas = h('canvas', { 'aria-label': 'Hình ảnh camera kèm watermark' })
    var emptyMsg = h('div', { class: 'shv-pr-empty', text: 'Bật camera để bắt đầu. Sau đó quét mã vận đơn trên tem để tự động quay.' })
    var stage = h('div', { class: 'shv-pr-stage' }, [canvas, emptyMsg])
    var cameraSelect = h('select', { 'aria-label': 'Chọn camera' })
    var shopSelect = h('select', { 'aria-label': 'Chọn gian hàng đóng gói', class: 'shv-pr-shop-select' })
    var btnCamera = h('button', { type: 'button', text: 'Bật camera' })
    var manualInput = h('input', { type: 'text', placeholder: 'Quét hoặc nhập mã vận đơn / mã đơn', autocomplete: 'off', 'aria-label': 'Mã vận đơn hoặc mã đơn' })
    var btnStart = h('button', { type: 'button', text: 'Bắt đầu quay' })
    var btnStop = h('button', { type: 'button', class: 'danger', text: 'Kết thúc & lưu' })
    var replaceBox = h('input', { type: 'checkbox', id: 'shv-pr-replace' })
    var replaceLabel = h('label', { class: 'inline', for: 'shv-pr-replace' }, [replaceBox, h('span', { text: 'Quay lại đơn đã có video (chỉ quản lý kho)' })])
    var status = h('div', { class: 'shv-pr-status', role: 'status', 'aria-live': 'polite', text: 'Chưa bật camera.' })
    var orderDetails = h('div', { class: 'shv-pr-order', 'aria-live': 'polite' })
    orderDetails.style.display = 'none'
    var pendingList = h('ul', { class: 'shv-pr-list' })
    var pendingTitle = h('h3', { text: 'Video đang chờ lưu' })
    var pendingCard = h('section', { class: 'shv-pr-card' }, [pendingTitle, pendingList])
    pendingCard.style.display = 'none'
    var searchInput = h('input', { type: 'text', placeholder: 'Tìm theo mã đơn / mã vận đơn', 'aria-label': 'Tìm video đóng gói' })
    var btnSearch = h('button', { type: 'button', class: 'secondary', text: 'Tìm video' })
    var btnMore = h('button', { type: 'button', class: 'secondary', text: 'Xem thêm' })
    btnMore.style.display = 'none'
    var libraryList = h('ul', { class: 'shv-pr-list' })
    var player = h('video', { class: 'shv-pr-player', controls: '', playsinline: '' })
    player.style.display = 'none'

    var recorderCard = h('section', { class: 'shv-pr-card' }, [
      h('div', { class: 'shv-pr-head' }, [h('h2', { text: 'Ghi hình đóng gói' }), chip]),
      h('div', { class: 'shv-pr-row' }, [shopSelect, cameraSelect, btnCamera]),
      h('div', { class: 'shv-pr-row' }, [stage]),
      orderDetails,
      h('div', { class: 'shv-pr-row' }, [manualInput, btnStart, btnStop]),
      h('div', { class: 'shv-pr-row' }, [replaceLabel]),
      status
    ])
    var libraryCard = h('section', { class: 'shv-pr-card' }, [
      h('h2', { text: 'Tra cứu video đóng gói' }),
      h('div', { class: 'shv-pr-row' }, [searchInput, btnSearch]),
      libraryList,
      h('div', { class: 'shv-pr-row' }, [btnMore]),
      player
    ])
    root.appendChild(video)
    root.appendChild(recorderCard)
    root.appendChild(pendingCard)
    root.appendChild(libraryCard)
    container.appendChild(root)

    var ctx = canvas.getContext('2d')
    canvas.width = 640
    canvas.height = 360

    // ---------- shop selector (server-scoped; explicit choice, never a silent default) ----------
    var presetShopId = options.shopId || ''
    var shopsLoaded = false

    function renderShopOptions(shops) {
      shopSelect.textContent = ''
      var seen = {}
      var unique = shops.filter(function (s) {
        if (seen[s.shopId]) return false
        seen[s.shopId] = true
        return true
      })
      if (unique.length !== 1) {
        shopSelect.appendChild(h('option', { value: '', text: unique.length ? '-- Chọn gian hàng đóng gói --' : '-- Không có gian hàng được phép --' }))
      }
      unique.forEach(function (s) {
        shopSelect.appendChild(h('option', { value: s.shopId, text: s.shopName + ' (' + s.channel + ')' }))
      })
      var preset = presetShopId && seen[presetShopId] ? presetShopId : ''
      if (preset) {
        shopSelect.value = preset
        shopSelect.disabled = true
      } else if (unique.length === 1) {
        shopSelect.value = unique[0].shopId
      }
      shopId = shopSelect.value
    }

    async function loadShops() {
      try {
        var body = await requestJson('/api/v1/packing/shops')
        renderShopOptions(body.data || [])
        shopsLoaded = true
        if (shopId) setStatus('Gian hàng: ' + shopSelect.selectedOptions[0].text + '. Bật camera để bắt đầu.', null)
        else if (shopSelect.options.length > 1) setStatus('Hãy chọn gian hàng đóng gói trước khi quét mã.', 'warn')
        else setStatus('Tài khoản chưa được cấp quyền gian hàng nào để ghi hình đóng gói.', 'error')
        loadLibrary(true)
      } catch (e) {
        shopSelect.textContent = ''
        shopSelect.appendChild(h('option', { value: '', text: '-- Không tải được danh sách gian hàng --' }))
        setStatus('Không tải được danh sách gian hàng: ' + e.message, 'error')
      }
    }

    shopSelect.addEventListener('change', function () {
      shopId = shopSelect.value
      setStatus(shopId ? 'Đã chọn gian hàng: ' + shopSelect.selectedOptions[0].text : 'Hãy chọn gian hàng đóng gói trước khi quét mã.', shopId ? null : 'warn')
      if (shopsLoaded) loadLibrary(true)
    })

    // ---------- helpers ----------
    function setStatus(text, tone) {
      status.textContent = text
      if (tone) status.setAttribute('data-tone', tone)
      else status.removeAttribute('data-tone')
    }

    function setPhase(phase, label) {
      state.phase = phase
      chip.setAttribute('data-phase', phase)
      chip.textContent = label
      var recording = phase === 'recording'
      btnStop.disabled = !recording
      btnStart.disabled = !state.stream || phase === 'starting'
      manualInput.disabled = !state.stream
      shopSelect.disabled = presetLocked() || recording || phase === 'starting'
    }

    function presetLocked() {
      return Boolean(presetShopId && shopId === presetShopId)
    }

    // ---------- feedback beep (best effort, never blocks recording) ----------
    var audioCtx = null
    function beep(kind) {
      try {
        var AC = global.AudioContext || global.webkitAudioContext
        if (!AC) return
        if (!audioCtx) audioCtx = new AC()
        var osc = audioCtx.createOscillator()
        var gain = audioCtx.createGain()
        osc.frequency.value = kind === 'error' ? 220 : kind === 'stop' ? 520 : 880
        gain.gain.value = 0.08
        osc.connect(gain)
        gain.connect(audioCtx.destination)
        osc.start()
        osc.stop(audioCtx.currentTime + (kind === 'error' ? 0.35 : 0.12))
      } catch (e) { /* audio is optional */ }
    }

    // ---------- order checklist (real D1 order_items) ----------
    function renderOrderItems(order) {
      orderDetails.textContent = ''
      var title = h('strong', { text: 'Hàng cần đóng gói — đơn ' + order.orderSn })
      orderDetails.appendChild(title)
      var meta = [order.shopName, order.channel, order.trackingNumber ? 'Vận đơn ' + order.trackingNumber : ''].filter(Boolean).join(' · ')
      orderDetails.appendChild(h('div', { class: 'sub', text: meta }))
      var items = order.items || []
      if (!items.length) {
        orderDetails.appendChild(h('div', { class: 'sub', text: 'Đơn này chưa có dòng hàng trong kho dữ liệu. Đối chiếu trực tiếp trên tem / đơn sàn.' }))
      } else {
        var ul = h('ul', { class: 'shv-pr-items' })
        items.forEach(function (it) {
          var li = h('li')
          if (it.imageUrl && /^https:\/\//i.test(it.imageUrl)) {
            var img = h('img', { src: it.imageUrl, alt: '', width: '40', height: '40', loading: 'lazy', referrerpolicy: 'no-referrer' })
            li.appendChild(img)
          }
          li.appendChild(h('span', { class: 'qty', text: 'x' + it.quantity }))
          li.appendChild(h('span', { class: 'name', text: it.itemName }))
          li.appendChild(h('span', { class: 'sku', text: it.sku }))
          ul.appendChild(li)
        })
        orderDetails.appendChild(ul)
      }
      orderDetails.style.display = ''
    }

    function hideOrderItems() {
      orderDetails.style.display = 'none'
      orderDetails.textContent = ''
    }

    function authHeaders(extra) {
      var token = getToken()
      if (!token) throw ApiError(401, 'NO_TOKEN', 'Chưa đăng nhập. Hãy đăng nhập lại để dùng chức năng ghi hình.')
      var headers = Object.assign({}, extra || {})
      headers.Authorization = 'Bearer ' + token
      return headers
    }

    async function request(path, init) {
      if (!apiBase) throw ApiError(0, 'NO_API_BASE', 'Thiếu cấu hình địa chỉ API (SHV_API).')
      init = init || {}
      init.headers = authHeaders(init.headers)
      var res
      try {
        res = await global.fetch(apiBase + path, init)
      } catch (e) {
        throw ApiError(0, 'NETWORK', 'Không kết nối được máy chủ. Kiểm tra mạng rồi thử lại.')
      }
      return res
    }

    async function requestJson(path, init) {
      var res = await request(path, init)
      var body = null
      try { body = await res.json() } catch (e) { body = null }
      if (!res.ok || !body || body.success !== true) {
        var err = body && body.error ? body.error : {}
        var code = (err.details && err.details.packingCode) || err.code || ''
        var message = res.status === 401
          ? 'Phiên đăng nhập hết hạn. Hãy đăng nhập lại.'
          : (err.message || ('Máy chủ trả lỗi HTTP ' + res.status))
        throw ApiError(res.status, code, message)
      }
      return body
    }

    function query(params) {
      var parts = []
      Object.keys(params).forEach(function (k) {
        if (params[k] !== undefined && params[k] !== null && params[k] !== '') {
          parts.push(encodeURIComponent(k) + '=' + encodeURIComponent(params[k]))
        }
      })
      return parts.length ? '?' + parts.join('&') : ''
    }

    // ---------- canvas drawing + live watermark ----------
    var drawTimer = null

    function drawFrame() {
      if (state.destroyed) return
      var vw = video.videoWidth
      var vh = video.videoHeight
      if (!vw || !vh) return
      var scale = Math.min(1, cfg.maxCanvasWidth / vw)
      var cw = Math.round(vw * scale)
      var ch = Math.round(vh * scale)
      if (canvas.width !== cw || canvas.height !== ch) {
        canvas.width = cw
        canvas.height = ch
      }
      ctx.drawImage(video, 0, 0, cw, ch)
      drawWatermark(cw, ch)
    }

    function drawWatermark(w, hgt) {
      var now = Date.now()
      var session = state.session
      var pad = Math.max(6, Math.round(hgt * 0.018))
      var fs = Math.max(13, Math.round(hgt * 0.034))
      var lineH = Math.round(fs * 1.35)
      var lines = []
      if (session) {
        lines.push('ĐƠN: ' + session.order.orderSn)
        if (session.order.trackingNumber) lines.push('VẬN ĐƠN: ' + session.order.trackingNumber)
        lines.push('SHOP: ' + (session.order.shopName || session.order.shopId) + (operatorName ? '  |  ' + operatorName : ''))
        if (Array.isArray(session.order.items) && session.order.items.length > 0) {
          var firstIt = session.order.items[0]
          var totalQty = session.order.items.reduce(function (sum, it) { return sum + (Number(it.quantity) || 0) }, 0)
          lines.push('SP: ' + firstIt.sku + ' x' + firstIt.quantity +
            (session.order.items.length > 1 ? ' (+' + (session.order.items.length - 1) + ' dòng, tổng ' + totalQty + ')' : ''))
        }
        lines.push('THỜI LƯỢNG: ' + formatElapsed(now - session.startedAtWall))
      }
      lines.push(formatClock(now))

      ctx.save()
      ctx.font = '600 ' + fs + 'px "Segoe UI", system-ui, sans-serif'
      ctx.textBaseline = 'top'
      var maxW = 0
      lines.forEach(function (t) { maxW = Math.max(maxW, ctx.measureText(t).width) })
      var boxW = Math.ceil(maxW + pad * 2)
      var boxH = lines.length * lineH + pad * 2
      ctx.fillStyle = 'rgba(0,0,0,0.55)'
      ctx.fillRect(pad, pad, boxW, boxH)
      ctx.fillStyle = '#ffffff'
      lines.forEach(function (t, i) { ctx.fillText(t, pad * 2, pad * 2 + i * lineH) })

      if (session) {
        var blink = Math.floor(now / 500) % 2 === 0
        var label = 'REC'
        var tw = ctx.measureText(label).width
        ctx.fillStyle = 'rgba(0,0,0,0.55)'
        ctx.fillRect(w - tw - fs * 2.6 - pad, pad, tw + fs * 2.6, lineH + pad)
        ctx.fillStyle = blink ? '#ef4444' : '#7f1d1d'
        ctx.beginPath()
        ctx.arc(w - tw - fs * 1.6 - pad + fs * 0.4, pad + (lineH + pad) / 2, fs * 0.35, 0, Math.PI * 2)
        ctx.fill()
        ctx.fillStyle = '#ffffff'
        ctx.fillText(label, w - tw - fs * 0.8 - pad, pad + pad / 2)
      }
      ctx.restore()
    }

    function startDrawLoop() {
      if (drawTimer) return
      drawTimer = setInterval(drawFrame, Math.round(1000 / cfg.fps))
    }

    function stopDrawLoop() {
      if (drawTimer) clearInterval(drawTimer)
      drawTimer = null
    }

    // ---------- camera ----------
    async function listCameras() {
      try {
        var devices = await navigator.mediaDevices.enumerateDevices()
        var cams = devices.filter(function (d) { return d.kind === 'videoinput' })
        var current = cameraSelect.value
        cameraSelect.textContent = ''
        cams.forEach(function (d, i) {
          var opt = h('option', { value: d.deviceId, text: d.label || ('Camera ' + (i + 1)) })
          cameraSelect.appendChild(opt)
        })
        if (current) cameraSelect.value = current
      } catch (e) { /* label list is cosmetic */ }
    }

    async function startCamera() {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        setStatus('Trình duyệt không hỗ trợ camera. Hãy dùng Chrome hoặc Edge bản mới, mở bằng HTTPS.', 'error')
        return
      }
      if (typeof MediaRecorder === 'undefined' || !canvas.captureStream || !pickMimeType()) {
        setStatus('Trình duyệt không hỗ trợ quay video (MediaRecorder). Hãy dùng Chrome hoặc Edge bản mới.', 'error')
        return
      }
      stopCamera()
      try {
        var constraints = {
          audio: false,
          video: {
            width: { ideal: 1280 },
            height: { ideal: 720 },
            frameRate: { ideal: 30 }
          }
        }
        if (cameraSelect.value) constraints.video.deviceId = { exact: cameraSelect.value }
        state.stream = await navigator.mediaDevices.getUserMedia(constraints)
        video.srcObject = state.stream
        await video.play()
        emptyMsg.style.display = 'none'
        startDrawLoop()
        await listCameras()
        btnCamera.textContent = 'Đổi camera / bật lại'
        setPhase('idle-ready', 'Sẵn sàng quét mã')
        setStatus('Camera đã bật. Quét mã vận đơn trên tem để bắt đầu quay.', 'success')
        manualInput.focus()
      } catch (e) {
        state.stream = null
        var denied = e && (e.name === 'NotAllowedError' || e.name === 'SecurityError')
        setStatus(denied
          ? 'Chưa được cấp quyền camera. Hãy cho phép camera trong trình duyệt rồi bấm "Bật camera".'
          : 'Không bật được camera: ' + ((e && e.message) || 'lỗi không xác định'), 'error')
        setPhase('idle', 'Chưa bật camera')
      }
    }

    function stopCamera() {
      stopDrawLoop()
      if (state.stream) state.stream.getTracks().forEach(function (t) { t.stop() })
      state.stream = null
      video.srcObject = null
    }

    // ---------- recording ----------
    async function beginRecording(rawCode) {
      var code = String(rawCode || '').trim()
      if (!code) { setStatus('Hãy quét hoặc nhập mã vận đơn / mã đơn.', 'warn'); return }
      if (!state.stream) { setStatus('Hãy bật camera trước khi quay.', 'warn'); return }
      if (!shopId) { setStatus('Hãy chọn gian hàng đóng gói trước khi quét mã.', 'warn'); beep('error'); return }
      setPhase('starting', 'Đang kiểm tra đơn…')
      var order
      try {
        var body = await requestJson('/api/v1/packing/orders/resolve' + query({ code: code, shop_id: shopId }))
        order = body.data
      } catch (e) {
        setPhase('idle-ready', 'Sẵn sàng quét mã')
        beep('error')
        setStatus(e.code === 'PACK_ORDER_NOT_FOUND' || e.status === 404
          ? 'Không tìm thấy đơn với mã "' + code + '" trong gian hàng đã chọn. Không quay video.'
          : e.message, 'error')
        return
      }
      if (order.hasVideo && !replaceBox.checked) {
        setPhase('idle-ready', 'Sẵn sàng quét mã')
        beep('error')
        renderOrderItems(order)
        setStatus('Đơn ' + order.orderSn + ' đã có video đóng gói. Chỉ quản lý kho được quay lại (tick "Quay lại đơn đã có video").', 'warn')
        return
      }

      var mimeType = pickMimeType()
      var captureStream = canvas.captureStream(cfg.fps)
      var recorder
      try {
        recorder = new MediaRecorder(captureStream, { mimeType: mimeType, videoBitsPerSecond: cfg.videoBitsPerSecond })
      } catch (e) {
        setPhase('idle-ready', 'Sẵn sàng quét mã')
        setStatus('Không khởi tạo được bộ quay video: ' + e.message, 'error')
        return
      }

      var session = {
        order: order,
        code: code,
        replace: Boolean(order.hasVideo && replaceBox.checked),
        recorder: recorder,
        mimeType: recorder.mimeType || mimeType,
        chunks: [],
        bytes: 0,
        startedAt: performance.now(),
        startedAtWall: Date.now(),
        autoStopTimer: null,
        stopped: null,
        failed: null
      }
      recorder.ondataavailable = function (ev) {
        if (ev.data && ev.data.size > 0) {
          session.chunks.push(ev.data)
          session.bytes += ev.data.size
          if (session.bytes >= cfg.maxBytes && state.session === session) {
            setStatus('Video đạt dung lượng tối đa, tự động kết thúc và lưu.', 'warn')
            finishRecording('Đạt giới hạn dung lượng')
          }
        }
      }
      recorder.onerror = function (ev) {
        session.failed = (ev && ev.error && ev.error.message) || 'Lỗi bộ quay video'
        if (state.session === session) finishRecording('Lỗi bộ quay video')
      }
      session.stopped = new Promise(function (resolve) { recorder.onstop = resolve })

      state.session = session
      recorder.start(1000)
      session.autoStopTimer = setTimeout(function () {
        if (state.session === session) {
          setStatus('Đã quay tối đa ' + Math.round(cfg.maxDurationMs / 60000) + ' phút, tự động kết thúc và lưu.', 'warn')
          finishRecording('Đạt giới hạn thời gian')
        }
      }, cfg.maxDurationMs)
      setPhase('recording', 'Đang quay: ' + order.orderSn)
      renderOrderItems(order)
      beep('start')
      setStatus('Đang quay đơn ' + order.orderSn + (order.trackingNumber ? ' (vận đơn ' + order.trackingNumber + ')' : '') +
        '. Quét mã đơn kế tiếp hoặc mã "' + cfg.stopCode + '" để kết thúc.', 'success')
      manualInput.value = ''
    }

    async function finishRecording(reason) {
      var session = state.session
      if (!session) return null
      state.session = null
      hideOrderItems()
      beep('stop')
      if (session.autoStopTimer) clearTimeout(session.autoStopTimer)
      try {
        if (session.recorder.state !== 'inactive') session.recorder.stop()
      } catch (e) { session.failed = session.failed || e.message }
      await session.stopped
      session.recorder.stream.getTracks().forEach(function (t) { t.stop() })

      var durationMs = Math.round(performance.now() - session.startedAt)
      var blob = new Blob(session.chunks, { type: session.mimeType.split(';')[0] })
      setPhase(state.stream ? 'idle-ready' : 'idle', state.stream ? 'Sẵn sàng quét mã' : 'Chưa bật camera')
      if (session.failed || blob.size < MIN_VIDEO_BYTES) {
        setStatus('Video đơn ' + session.order.orderSn + ' không hợp lệ (' + (session.failed || 'dữ liệu quá nhỏ') + '). Không lưu. Hãy quay lại.', 'error')
        return null
      }
      var item = {
        id: 'u' + Date.now() + '_' + Math.random().toString(36).slice(2, 7),
        orderSn: session.order.orderSn,
        shopId: session.order.shopId,
        code: session.order.orderSn,
        replace: session.replace,
        blob: blob,
        durationMs: durationMs,
        attempts: 0,
        state: 'queued',
        error: ''
      }
      state.queue.push(item)
      renderPending()
      setStatus('Đã kết thúc đơn ' + item.orderSn + (reason ? ' (' + reason + ')' : '') + '. Đang tải video lên…', null)
      pumpQueue()
      return item
    }

    // ---------- upload queue (sequential, bounded retries, verified by server read-back) ----------
    function isRetryable(err) {
      // Server failures roll back (or replay idempotently), so re-sending the same bytes is always safe.
      return err.status === 0 || err.status >= 500
    }

    async function sha256Hex(blob) {
      var digest = await global.crypto.subtle.digest('SHA-256', await blob.arrayBuffer())
      return Array.prototype.map.call(new Uint8Array(digest), function (b) { return ('0' + b.toString(16)).slice(-2) }).join('')
    }

    async function uploadOnce(item) {
      if (!item.sha256) item.sha256 = await sha256Hex(item.blob)
      var path = '/api/v1/packing/videos' + query({
        code: item.code,
        shop_id: item.shopId,
        duration_ms: item.durationMs,
        replace: item.replace ? 'true' : '',
        sha256: item.sha256
      })
      var res = await request(path, {
        method: 'POST',
        headers: { 'Content-Type': item.blob.type || 'video/webm' },
        body: item.blob
      })
      var body = null
      try { body = await res.json() } catch (e) { body = null }
      if (!res.ok || !body || body.success !== true) {
        var err = body && body.error ? body.error : {}
        throw ApiError(res.status, (err.details && err.details.packingCode) || err.code,
          res.status === 401 ? 'Phiên đăng nhập hết hạn. Hãy đăng nhập lại rồi bấm "Thử lại".' : (err.message || 'Tải video thất bại (HTTP ' + res.status + ')'))
      }
      var data = body.data || {}
      if (data.verified !== true || data.fileSizeBytes !== item.blob.size || data.sha256 !== item.sha256) {
        throw ApiError(500, 'PACK_READBACK_MISMATCH', 'Máy chủ chưa xác nhận đã lưu đúng video (kích thước/mã băm không khớp). Video CHƯA được tính là đã lưu.')
      }
      return data
    }

    async function processItem(item) {
      item.state = 'uploading'
      renderPending()
      while (item.attempts < UPLOAD_MAX_ATTEMPTS) {
        item.attempts += 1
        try {
          var data = await uploadOnce(item)
          state.queue = state.queue.filter(function (q) { return q !== item })
          renderPending()
          beep('stop')
          setStatus('Đã lưu video đơn ' + data.orderSn + ' (' + formatBytes(data.fileSizeBytes) + ') — máy chủ đã xác nhận' +
            (data.idempotentReplay ? ' (video này đã được lưu ở lần gửi trước, không ghi trùng).' : '.'), 'success')
          if (libraryCard.isConnected) loadLibrary(true)
          return
        } catch (e) {
          item.error = e.message
          if (!isRetryable(e) || item.attempts >= UPLOAD_MAX_ATTEMPTS) {
            item.state = 'failed'
            renderPending()
            setStatus('Chưa lưu được video đơn ' + item.orderSn + ': ' + e.message, 'error')
            return
          }
          renderPending()
          await delay(UPLOAD_RETRY_DELAYS_MS[Math.min(item.attempts - 1, UPLOAD_RETRY_DELAYS_MS.length - 1)])
        }
      }
    }

    async function pumpQueue() {
      if (state.queueRunning) return
      state.queueRunning = true
      try {
        var next
        while ((next = state.queue.find(function (q) { return q.state === 'queued' })) && !state.destroyed) {
          await processItem(next)
        }
      } finally {
        state.queueRunning = false
      }
    }

    function renderPending() {
      pendingList.textContent = ''
      pendingCard.style.display = state.queue.length ? '' : 'none'
      state.queue.forEach(function (item) {
        var label = item.state === 'uploading' ? 'Đang tải lên (lần ' + item.attempts + '/' + UPLOAD_MAX_ATTEMPTS + ')'
          : item.state === 'failed' ? 'Lỗi: ' + item.error
            : 'Đang chờ tải lên'
        var li = h('li', null, [
          h('div', { class: 'meta' }, [
            h('strong', { text: 'Đơn ' + item.orderSn }),
            h('span', { class: 'sub', text: formatBytes(item.blob.size) + ' · ' + formatElapsed(item.durationMs) + ' · ' + label })
          ])
        ])
        if (item.state === 'failed') {
          var retry = h('button', { type: 'button', text: 'Thử lại' })
          retry.addEventListener('click', function () {
            item.attempts = 0
            item.error = ''
            item.state = 'queued'
            renderPending()
            pumpQueue()
          })
          var save = h('button', { type: 'button', class: 'secondary', text: 'Tải về máy' })
          save.addEventListener('click', function () { downloadLocal(item) })
          li.appendChild(h('div', { class: 'shv-pr-row' }, [retry, save]))
        }
        pendingList.appendChild(li)
      })
    }

    function downloadLocal(item) {
      var url = URL.createObjectURL(item.blob)
      var ext = (item.blob.type || '').indexOf('mp4') >= 0 ? 'mp4' : 'webm'
      var a = h('a', { href: url, download: 'packing-' + item.orderSn + '.' + ext })
      document.body.appendChild(a)
      a.click()
      a.remove()
      setTimeout(function () { URL.revokeObjectURL(url) }, 10000)
    }

    // ---------- scanner (keyboard-wedge) ----------
    function handleScan(code) {
      var clean = String(code || '').trim()
      if (!clean) return
      state.scanChain = state.scanChain.then(async function () {
        if (state.destroyed) return
        if (clean === cfg.stopCode) {
          if (state.session) await finishRecording('Quét mã dừng')
          else setStatus('Không có đơn nào đang quay.', 'warn')
          return
        }
        var current = state.session
        if (current) {
          var same = clean.toLowerCase() === String(current.order.orderSn).toLowerCase() ||
            clean.toLowerCase() === String(current.order.trackingNumber || '').toLowerCase()
          if (same) return // duplicate scan of the order already being recorded
          await finishRecording('Quét đơn kế tiếp')
        }
        await beginRecording(clean)
      }).catch(function (e) {
        setStatus('Lỗi xử lý mã quét: ' + e.message, 'error')
      })
    }

    function onKeyDown(ev) {
      if (state.destroyed || ev.ctrlKey || ev.altKey || ev.metaKey) return
      if (isEditable(ev.target)) return
      var now = performance.now()
      if (ev.key === 'Enter') {
        var code = state.scanBuffer
        state.scanBuffer = ''
        if (code.length >= SCAN_MIN_LENGTH) {
          ev.preventDefault()
          handleScan(code)
        }
        return
      }
      if (ev.key.length !== 1) return
      if (now - state.lastKeyAt > SCAN_MAX_GAP_MS) state.scanBuffer = ''
      state.lastKeyAt = now
      state.scanBuffer += ev.key
    }

    // ---------- library / playback ----------
    function libraryItem(item) {
      var when = item.recordedAtEpochMs ? formatClock(item.recordedAtEpochMs) : ''
      var play = h('button', { type: 'button', text: 'Xem video' })
      play.addEventListener('click', function () { playVideo(item, play) })
      return h('li', null, [
        h('div', { class: 'meta' }, [
          h('strong', { text: item.orderSn }),
          h('span', { class: 'sub', text: [item.trackingNumber ? 'Vận đơn ' + item.trackingNumber : '', item.channel, item.shopId, when].filter(Boolean).join(' · ') })
        ]),
        play
      ])
    }

    async function loadLibrary(reset) {
      if (reset) {
        state.libraryPage = 1
        libraryList.textContent = ''
      }
      try {
        var body = await requestJson('/api/v1/packing/videos' + query({
          search: searchInput.value.trim(),
          shop_id: shopId,
          page: state.libraryPage,
          limit: cfg.libraryPageSize
        }))
        var items = body.data || []
        items.forEach(function (it) { libraryList.appendChild(libraryItem(it)) })
        var pg = body.meta && body.meta.pagination
        btnMore.style.display = pg && pg.hasNext ? '' : 'none'
        if (reset && items.length === 0) {
          libraryList.appendChild(h('li', { text: searchInput.value.trim() ? 'Không có video khớp từ khóa.' : 'Chưa có video đóng gói nào.' }))
        }
      } catch (e) {
        libraryList.appendChild(h('li', { text: 'Không tải được danh sách: ' + e.message }))
      }
    }

    async function playVideo(item, button) {
      var original = button.textContent
      button.disabled = true
      button.textContent = 'Đang tải…'
      try {
        var res = await request(item.playbackPath, { method: 'GET' })
        if (!res.ok) {
          var msg = 'Không mở được video (HTTP ' + res.status + ').'
          try { var j = await res.json(); if (j && j.error && j.error.message) msg = j.error.message } catch (e) { /* keep default */ }
          throw new Error(msg)
        }
        var blob = await res.blob()
        if (state.playerUrl) URL.revokeObjectURL(state.playerUrl)
        state.playerUrl = URL.createObjectURL(blob)
        player.src = state.playerUrl
        player.style.display = ''
        player.play().catch(function () { /* user can press play */ })
        player.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
      } catch (e) {
        setStatus('Không mở được video đơn ' + item.orderSn + ': ' + e.message, 'error')
      } finally {
        button.disabled = false
        button.textContent = original
      }
    }

    // ---------- wiring ----------
    btnCamera.addEventListener('click', startCamera)
    btnStart.addEventListener('click', function () { handleScan(manualInput.value) })
    btnStop.addEventListener('click', function () { handleScan(cfg.stopCode) })
    manualInput.addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter') { ev.preventDefault(); handleScan(manualInput.value) }
    })
    btnSearch.addEventListener('click', function () { loadLibrary(true) })
    searchInput.addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter') { ev.preventDefault(); loadLibrary(true) }
    })
    btnMore.addEventListener('click', function () { state.libraryPage += 1; loadLibrary(false) })
    document.addEventListener('keydown', onKeyDown, true)

    function stopRecording(reason) {
      return finishRecording(reason || 'Dừng thủ công')
    }
    function onBeforeUnload(ev) {
      var busy = state.session || state.queue.length > 0
      if (busy) { ev.preventDefault(); ev.returnValue = '' }
    }
    function onVisibility() {
      if (document.hidden && state.session) {
        if (isIosOrSafari() && state.phase === 'recording') {
          setStatus('Ứng dụng chuyển sang nền trên iOS Safari (PAGE_BACKGROUNDED) — tự động kết thúc & lưu video.', 'warn')
          stopRecording('PAGE_BACKGROUNDED')
          return
        }
        setStatus('Tab đang bị ẩn — hãy giữ tab này hiển thị khi đang quay để video không bị giật.', 'warn')
      }
    }
    function onPageHide() {
      if (state.session && state.phase === 'recording') {
        setStatus('Trang chuyển sang nền (PAGE_BACKGROUNDED) — tự động kết thúc & lưu video.', 'warn')
        stopRecording('PAGE_BACKGROUNDED')
      }
    }
    global.addEventListener('beforeunload', onBeforeUnload)
    global.addEventListener('pagehide', onPageHide)
    document.addEventListener('visibilitychange', onVisibility)

    setPhase('idle', 'Chưa bật camera')
    loadShops()

    return {
      startCamera: startCamera,
      stopCamera: stopCamera,
      scan: handleScan,
      stopRecording: stopRecording,
      search: function (term) { searchInput.value = term || ''; return loadLibrary(true) },
      getState: function () {
        return {
          phase: state.phase,
          recordingOrder: state.session ? state.session.order.orderSn : null,
          pendingUploads: state.queue.length
        }
      },
      destroy: async function () {
        if (state.session) await finishRecording('Đóng trang')
        state.destroyed = true
        document.removeEventListener('keydown', onKeyDown, true)
        document.removeEventListener('visibilitychange', onVisibility)
        global.removeEventListener('pagehide', onPageHide)
        global.removeEventListener('beforeunload', onBeforeUnload)
        stopCamera()
        if (state.playerUrl) URL.revokeObjectURL(state.playerUrl)
        container.textContent = ''
      }
    }
  }

  function autoMount() {
    var nodes = document.querySelectorAll('[data-shv-packing-recorder]')
    Array.prototype.forEach.call(nodes, function (node) {
      if (node.__shvPackingRecorder) return
      node.__shvPackingRecorder = create({
        container: node,
        shopId: node.getAttribute('data-shop-id') || '',
        apiBase: node.getAttribute('data-api-base') || resolveApiBase({}),
        operatorName: node.getAttribute('data-operator') || ''
      })
    })
  }

  global.ShvPackingRecorder = { create: create, version: '1.0.0' }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', autoMount)
  else autoMount()
})(window)
