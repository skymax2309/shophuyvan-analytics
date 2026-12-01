/*
 * ShopHuyVan — ShipXanh-Style Packing Video Station (genuine MediaRecorder + ZXing WASM Camera Scanner)
 *
 * Flow: bật camera -> đưa tem đơn vào khung (hoặc bắn súng USB) -> tự nhận diện Shop & Sàn & Đơn hàng
 * từ D1 -> tự động quay video có watermark thời gian thực -> quét đơn kế tiếp tự lưu đơn cũ và quay đơn mới
 * -> upload nền lên R2 kèm xác nhận SHA-256 & byte length từ máy chủ trước khi báo thành công.
 */
(function (global) {
  'use strict'

  var TOKEN_KEY = 'shv_admin_token'
  var USER_KEY = 'shv_admin_user'
  var SCAN_MAX_GAP_MS = 80
  var SCAN_MIN_LENGTH = 4
  var CAMERA_SCAN_INTERVAL_MS = 220
  var SAME_REJECT_DEBOUNCE_MS = 3000
  var SWITCH_GRACE_MS = 1200
  var UPLOAD_MAX_ATTEMPTS = 3
  var UPLOAD_RETRY_DELAYS_MS = [2000, 5000]
  var MIN_VIDEO_BYTES = 1024
  var SCAN_FORMATS = ['qr_code', 'code_128', 'code_39', 'ean_13', 'ean_8', 'itf', 'codabar', 'upc_a', 'upc_e']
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
    altStopCode: 'SXSTOP',
    fps: 15,
    videoBitsPerSecond: 800000,
    maxCanvasWidth: 960,
    maxDurationMs: 7 * 60 * 1000,
    maxBytes: 44 * 1024 * 1024,
    libraryPageSize: 12
  }
  var VIDEO_TYPE_META = {
    packing: { label: 'Đóng gói', watermark: 'ĐÓNG GÓI' },
    unboxing: { label: 'Khui hoàn', watermark: 'KHUI HOÀN' },
    other: { label: 'Video khác', watermark: 'KHÁC' }
  }
  var CHANNEL_META = {
    shopee: { label: 'Shopee', bg: '#fff1ed', fg: '#ee4d2d', bd: '#fed7aa' },
    tiktok: { label: 'TikTok', bg: '#f1f5f9', fg: '#0f172a', bd: '#cbd5e1' },
    lazada: { label: 'Lazada', bg: '#eef2ff', fg: '#1d4ed8', bd: '#c7d2fe' }
  }

  // ISO/IEC 15417 Code-128 bar-width patterns (0..106) for offline printable stop barcode
  var C128_PATTERNS = [
    '212222','222122','222221','121223','121322','131222','122213','122312','132212','221213',
    '221312','231212','112232','122132','122231','113222','123122','123221','223211','221132',
    '221231','213212','223112','312131','311222','321122','321221','312212','322112','322211',
    '212123','212321','232121','111323','131123','131321','112313','132113','132311','211313',
    '231113','231311','112133','112331','132131','113123','113321','133121','313121','211331',
    '231131','213113','213311','213131','311123','311321','331121','312113','312311','332111',
    '314111','221411','431111','111224','111422','121124','121421','141122','141221','112214',
    '112412','122114','122411','142112','142211','241211','221114','413111','241112','134111',
    '111242','121142','121241','114212','124112','124211','411212','421112','421211','212141',
    '214121','412121','111143','111341','131141','114113','114311','411113','411311','113141',
    '114131','311141','411131','211412','211214','211232','2331112'
  ]

  var STYLE_ID = 'shv-pr-style'
  var CSS = [
    '.shv-pr{font-family:"Segoe UI",system-ui,-apple-system,sans-serif;color:#0f172a;display:grid;gap:14px;width:100%;max-width:1280px;margin:0 auto}',
    '.shv-pr *{box-sizing:border-box}',
    '.shv-pr-card{background:#fff;border:1px solid #e2e8f0;border-radius:14px;padding:14px 16px;box-shadow:0 1px 3px rgba(15,23,42,.06)}',
    '.shv-pr-topbar{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap}',
    '.shv-pr-title-group{display:flex;align-items:center;gap:10px;flex-wrap:wrap}',
    '.shv-pr-title-group h2{margin:0;font-size:18px;font-weight:700;color:#0f172a}',
    '.shv-pr-tabs{display:inline-flex;gap:4px;padding:4px;background:#f1f5f9;border-radius:10px}',
    '.shv-pr-tab{padding:7px 14px;border:0;border-radius:8px;font-size:13.5px;font-weight:600;cursor:pointer;background:transparent;color:#475569;min-height:36px}',
    '.shv-pr-tab.active{background:#fff;color:#0f172a;box-shadow:0 1px 2px rgba(15,23,42,.08)}',
    '.shv-pr-top-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap}',
    '.shv-pr-chip{padding:5px 12px;border-radius:999px;font-size:12.5px;font-weight:700;background:#e2e8f0;color:#334155;white-space:nowrap}',
    '.shv-pr-chip[data-phase=recording]{background:#fee2e2;color:#b91c1c;animation:shvPrPulse 1.3s infinite}',
    '.shv-pr-chip[data-phase=starting],.shv-pr-chip[data-phase=idle-ready]{background:#dcfce7;color:#166534}',
    '@keyframes shvPrPulse{0%,100%{opacity:1}50%{opacity:.72}}',
    '.shv-pr-modebar{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:10px;padding-top:10px;border-top:1px solid #f1f5f9}',
    '.shv-pr-modepill{padding:6px 12px;border-radius:999px;border:1px solid #cbd5e1;background:#fff;color:#334155;font-size:13px;font-weight:600;cursor:pointer;min-height:34px}',
    '.shv-pr-modepill.active{background:#0f766e;border-color:#0f766e;color:#fff}',
    '.shv-pr-desk-grid{display:grid;grid-template-columns:minmax(0,1.35fr) minmax(300px,.95fr);gap:14px;align-items:start}',
    '@media(max-width:900px){.shv-pr-desk-grid{grid-template-columns:1fr}}',
    '.shv-pr-stage{position:relative;background:#0b1220;border-radius:12px;overflow:hidden;aspect-ratio:16/9;width:100%}',
    '.shv-pr-stage canvas{width:100%;height:100%;display:block;object-fit:contain}',
    '.shv-pr-stage .shv-pr-empty{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:6px;color:#cbd5e1;padding:20px;text-align:center;font-size:14px}',
    '.shv-pr-reticle{position:absolute;inset:14% 18%;border:2px dashed rgba(56,189,248,.65);border-radius:12px;pointer-events:none;display:none}',
    '.shv-pr-stage.scanning .shv-pr-reticle{display:block}',
    '.shv-pr-stage-badges{position:absolute;left:10px;right:10px;bottom:10px;display:flex;justify-content:space-between;align-items:center;gap:6px;pointer-events:none}',
    '.shv-pr-stage-pill{padding:4px 10px;border-radius:999px;background:rgba(15,23,42,.72);color:#f8fafc;font-size:11.5px;font-weight:600;backdrop-filter:blur(4px)}',
    '.shv-pr-row{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-top:10px}',
    '.shv-pr input[type=text],.shv-pr select{flex:1;min-width:150px;padding:9px 12px;border:1px solid #cbd5e1;border-radius:10px;font-size:14px;background:#fff;color:#0f172a;min-height:40px}',
    '.shv-pr button.shv-pr-btn,.shv-pr-card > button{padding:9px 14px;border:0;border-radius:10px;font-size:13.5px;font-weight:600;cursor:pointer;background:#0f766e;color:#fff;min-height:40px;display:inline-flex;align-items:center;justify-content:center;gap:6px}',
    '.shv-pr button.shv-pr-btn.secondary{background:#f1f5f9;color:#0f172a;border:1px solid #cbd5e1}',
    '.shv-pr button.shv-pr-btn.secondary.active{background:#0f172a;color:#fff;border-color:#0f172a}',
    '.shv-pr button.shv-pr-btn.primary-blue{background:#2563eb;color:#fff}',
    '.shv-pr button.shv-pr-btn.danger{background:#dc2626;color:#fff}',
    '.shv-pr button:disabled{opacity:.48;cursor:not-allowed}',
    '.shv-pr-status{padding:11px 13px;border-radius:10px;background:#f1f5f9;font-size:13.5px;line-height:1.45;border:1px solid #e2e8f0;min-height:44px}',
    '.shv-pr-status[data-tone=error]{background:#fef2f2;color:#991b1b;border-color:#fecaca;font-weight:600}',
    '.shv-pr-status[data-tone=success]{background:#f0fdf4;color:#166534;border-color:#bbf7d0}',
    '.shv-pr-status[data-tone=warn]{background:#fefce8;color:#854d0e;border-color:#fde68a;font-weight:600}',
    '.shv-pr-order,.shv-pr-order-empty{margin-top:12px;padding:13px;background:#f8fafc;border:1px solid #cbd5e1;border-radius:12px;font-size:14px;width:100%}',
    '.shv-pr-order-head{display:flex;align-items:flex-start;justify-content:space-between;gap:8px;flex-wrap:wrap}',
    '.shv-pr-shop-badge{display:inline-flex;align-items:center;gap:5px;padding:3px 9px;border-radius:999px;font-size:12px;font-weight:700;border:1px solid #cbd5e1}',
    '.shv-pr-order-flags{display:flex;gap:6px;flex-wrap:wrap;margin-top:8px}',
    '.shv-pr-flag{padding:3px 8px;border-radius:6px;font-size:12px;font-weight:700;background:#e0f2fe;color:#0369a1}',
    '.shv-pr-flag.warn{background:#fef3c7;color:#92400e}',
    '.shv-pr-flag.danger{background:#fee2e2;color:#b91c1c}',
    '.shv-pr-order .sub{color:#475569;font-size:12.5px;margin-top:4px}',
    '.shv-pr-items{list-style:none;margin:10px 0 0;padding:0;display:grid;gap:8px}',
    '.shv-pr-items li{display:flex;gap:10px;align-items:center;background:#fff;padding:8px;border-radius:8px;border:1px solid #e2e8f0}',
    '.shv-pr-items img{width:42px;height:42px;object-fit:cover;border-radius:6px;background:#e2e8f0;flex-shrink:0}',
    '.shv-pr-items .qty{font-weight:800;min-width:34px;color:#0f766e;font-size:14px}',
    '.shv-pr-items .name{flex:1;min-width:0;font-size:13px;line-height:1.35}',
    '.shv-pr-items .sku{color:#64748b;font-size:11.5px;word-break:break-all}',
    '.shv-pr-list{list-style:none;margin:12px 0 0;padding:0;display:grid;gap:8px}',
    '.shv-pr-list li{display:flex;gap:10px;align-items:center;justify-content:space-between;flex-wrap:wrap;padding:10px 12px;border:1px solid #e2e8f0;border-radius:10px;font-size:13.5px;background:#fff}',
    '.shv-pr-list .meta{display:grid;gap:3px;min-width:0}',
    '.shv-pr-list .sub{color:#64748b;font-size:12px}',
    '.shv-pr-player{width:100%;margin-top:12px;border-radius:10px;background:#000;max-height:460px}',
    '.shv-pr label.inline{display:inline-flex;gap:6px;align-items:center;font-size:13px;color:#334155;cursor:pointer}',
    '.shv-pr h3{margin:0 0 6px;font-size:15px}',
    '.shv-pr-ambig{display:flex;gap:6px;flex-wrap:wrap;margin-top:8px}',
    '.shv-pr-stop-card{margin-top:12px;padding:14px;border:1px dashed #64748b;border-radius:12px;background:#fff;text-align:center}',
    '.shv-pr-stop-card svg{max-width:100%;height:auto;display:block;margin:8px auto}',
    '@media(max-width:768px){',
    '  .shv-pr-card{padding:12px}',
    '  .shv-pr-row > button.shv-pr-btn{flex:1 1 auto}',
    '  .shv-pr-stage{aspect-ratio:4/3}',
    '}'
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
        if (attrs[k] === undefined || attrs[k] === null) return
        if (k === 'text') el.textContent = attrs[k]
        else if (k === 'class') el.className = attrs[k]
        else el.setAttribute(k, String(attrs[k]))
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

  function ApiError(status, code, message, details) {
    var e = new Error(message)
    e.name = 'ApiError'
    e.status = status
    e.code = code || ''
    e.details = details || null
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

  function normalizeScanCode(raw) {
    var cleaned = String(raw || '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim()
    if (!cleaned) return ''
    var firstLine = cleaned.split(/\r?\n/).map(function (s) { return s.trim() }).find(Boolean) || ''
    if (!firstLine) return ''
    if (/^https?:\/\//i.test(firstLine)) {
      try {
        var u = new URL(firstLine)
        var params = ['tracking_number', 'order_sn', 'order_id', 'waybill', 'code']
        for (var i = 0; i < params.length; i++) {
          var v = u.searchParams.get(params[i])
          if (v && v.trim()) return v.trim()
        }
        var parts = u.pathname.split('/').filter(Boolean)
        if (parts.length > 0) return parts[parts.length - 1].trim()
      } catch (e) { /* keep raw string */ }
    }
    return firstLine
  }

  function buildCode128BSvg(text) {
    var ns = 'http://www.w3.org/2000/svg'
    var values = [104]
    for (var i = 0; i < text.length; i++) {
      var ch = text.charCodeAt(i)
      if (ch < 32 || ch > 126) continue
      values.push(ch - 32)
    }
    var sum = values[0]
    for (var j = 1; j < values.length; j++) sum += values[j] * j
    values.push(sum % 103)
    values.push(106)

    var modules = []
    for (var k = 0; k < values.length; k++) {
      var pat = C128_PATTERNS[values[k]]
      for (var p = 0; p < pat.length; p++) {
        modules.push({ bar: p % 2 === 0, w: Number(pat.charAt(p)) })
      }
    }
    var totalW = modules.reduce(function (acc, m) { return acc + m.w }, 0)
    var quiet = 10
    var svgW = totalW + quiet * 2
    var barH = 54
    var svg = document.createElementNS(ns, 'svg')
    svg.setAttribute('viewBox', '0 0 ' + svgW + ' ' + (barH + 22))
    svg.setAttribute('width', '280')
    svg.setAttribute('height', '86')
    svg.setAttribute('role', 'img')
    svg.setAttribute('aria-label', 'Mã dừng ' + text)

    var bg = document.createElementNS(ns, 'rect')
    bg.setAttribute('x', '0')
    bg.setAttribute('y', '0')
    bg.setAttribute('width', String(svgW))
    bg.setAttribute('height', String(barH + 22))
    bg.setAttribute('fill', '#ffffff')
    svg.appendChild(bg)

    var x = quiet
    for (var m = 0; m < modules.length; m++) {
      if (modules[m].bar) {
        var r = document.createElementNS(ns, 'rect')
        r.setAttribute('x', String(x))
        r.setAttribute('y', '4')
        r.setAttribute('width', String(modules[m].w))
        r.setAttribute('height', String(barH))
        r.setAttribute('fill', '#000000')
        svg.appendChild(r)
      }
      x += modules[m].w
    }
    var lbl = document.createElementNS(ns, 'text')
    lbl.setAttribute('x', String(svgW / 2))
    lbl.setAttribute('y', String(barH + 17))
    lbl.setAttribute('text-anchor', 'middle')
    lbl.setAttribute('font-family', 'monospace')
    lbl.setAttribute('font-size', '11')
    lbl.setAttribute('font-weight', '700')
    lbl.setAttribute('fill', '#0f172a')
    lbl.textContent = text
    svg.appendChild(lbl)
    return svg
  }

  // ---------- self-hosted ZXing WASM loader (shared safely with OmiHubScanner if loaded) ----------
  var capturedRecorderScriptHref = ''
  try {
    if (typeof document !== 'undefined' && document.currentScript && document.currentScript.src) {
      capturedRecorderScriptHref = String(document.currentScript.src)
    }
  } catch (e) {}

  var ponyfillPromise = null
  var stableWasmOverrides = null
  var stableWasmUrl = ''

  function resolveVendorUrl(fileName) {
    if (fileName === 'barcode-detector-ponyfill.min.js' && global.__OMIHUB_SCANNER_PONYFILL_URL__) {
      return String(global.__OMIHUB_SCANNER_PONYFILL_URL__)
    }
    if (fileName === 'zxing_reader.wasm' && global.__OMIHUB_SCANNER_WASM_URL__) {
      return String(global.__OMIHUB_SCANNER_WASM_URL__)
    }
    var href = capturedRecorderScriptHref
    if (!href && typeof document !== 'undefined' && typeof document.querySelectorAll === 'function') {
      try {
        var scripts = document.querySelectorAll('script[src]')
        for (var i = 0; i < scripts.length; i++) {
          var sSrc = scripts[i] && scripts[i].src ? String(scripts[i].src) : ''
          if (sSrc.indexOf('packing-recorder.js') !== -1 || sSrc.indexOf('omihub-camera-scanner.js') !== -1) {
            href = sSrc
            break
          }
        }
      } catch (e) {}
    }
    try {
      if (href) return new URL('../vendor/' + fileName, href).href
      if (global.location && global.location.href && global.location.href.indexOf('http') === 0) {
        return new URL('/js/vendor/' + fileName, global.location.href).href
      }
    } catch (e) {}
    return '/js/vendor/' + fileName
  }

  function getStableWasmOverrides() {
    var nextUrl = resolveVendorUrl('zxing_reader.wasm')
    if (!stableWasmOverrides || stableWasmUrl !== nextUrl) {
      stableWasmUrl = nextUrl
      stableWasmOverrides = {
        locateFile: function (fileName, prefix) {
          var name = String(fileName || '')
          if (name.indexOf('.wasm') !== -1) return stableWasmUrl
          return (prefix || '') + name
        }
      }
    }
    return stableWasmOverrides
  }

  function loadPonyfillApi() {
    if (global.BarcodeDetectionAPI && typeof global.BarcodeDetectionAPI.BarcodeDetector === 'function') {
      return Promise.resolve(global.BarcodeDetectionAPI)
    }
    if (typeof document === 'undefined' || !document.createElement) return Promise.resolve(null)
    if (ponyfillPromise) return ponyfillPromise

    var srcUrl = resolveVendorUrl('barcode-detector-ponyfill.min.js')
    var settled = false
    var promise = new Promise(function (resolve) {
      var existing = document.getElementById('omihub-barcode-ponyfill-script')
      if (existing) {
        if (global.BarcodeDetectionAPI && typeof global.BarcodeDetectionAPI.BarcodeDetector === 'function') {
          settled = true
          ponyfillPromise = null
          resolve(global.BarcodeDetectionAPI)
          return
        }
        if (existing.parentNode) existing.parentNode.removeChild(existing)
      }
      var parent = document.head || document.body
      if (!parent) {
        settled = true
        ponyfillPromise = null
        resolve(null)
        return
      }
      var script = document.createElement('script')
      script.id = 'omihub-barcode-ponyfill-script'
      script.src = srcUrl
      script.async = true
      script.onload = function () {
        settled = true
        ponyfillPromise = null
        resolve(global.BarcodeDetectionAPI && typeof global.BarcodeDetectionAPI.BarcodeDetector === 'function' ? global.BarcodeDetectionAPI : null)
      }
      script.onerror = function () {
        settled = true
        ponyfillPromise = null
        if (script.parentNode) script.parentNode.removeChild(script)
        resolve(null)
      }
      parent.appendChild(script)
    })
    if (!settled) ponyfillPromise = promise
    return promise
  }

  async function initCameraBarcodeDetector() {
    if (typeof global.BarcodeDetector !== 'undefined') {
      try {
        var fmts = SCAN_FORMATS
        if (typeof global.BarcodeDetector.getSupportedFormats === 'function') {
          var sup = await global.BarcodeDetector.getSupportedFormats()
          if (Array.isArray(sup) && sup.length) {
            var filtered = SCAN_FORMATS.filter(function (f) { return sup.indexOf(f) !== -1 })
            if (filtered.length) fmts = filtered
          }
        }
        return { detector: new global.BarcodeDetector({ formats: fmts }), engine: 'native' }
      } catch (e) {}
    }

    var api = null
    try {
      api = await loadPonyfillApi()
      if (!api || typeof api.BarcodeDetector !== 'function') return { detector: null, engine: 'none' }
      if (typeof api.prepareZXingModule === 'function') {
        await api.prepareZXingModule({ overrides: getStableWasmOverrides(), fireImmediately: true })
      }
      var wFmts = SCAN_FORMATS
      if (typeof api.BarcodeDetector.getSupportedFormats === 'function') {
        var wSup = await api.BarcodeDetector.getSupportedFormats()
        if (Array.isArray(wSup) && wSup.length) {
          var wFiltered = SCAN_FORMATS.filter(function (f) { return wSup.indexOf(f) !== -1 })
          if (wFiltered.length) wFmts = wFiltered
        }
      }
      return { detector: new api.BarcodeDetector({ formats: wFmts }), engine: 'zxing-wasm' }
    } catch (e) {
      try { if (api && typeof api.purgeZXingModule === 'function') api.purgeZXingModule() } catch (ignore) {}
      return { detector: null, engine: 'none' }
    }
  }

  function create(options) {
    options = options || {}
    var cfg = {}
    Object.keys(DEFAULTS).forEach(function (k) { cfg[k] = options[k] != null ? options[k] : DEFAULTS[k] })
    var container = options.container
    if (!container) throw new Error('ShvPackingRecorder.create: container is required')

    var apiBase = resolveApiBase(options)
    var presetShopId = options.shopId || ''
    var operatorName = options.operatorName || readOperatorName()
    var getToken = options.getToken || function () { return global.localStorage.getItem(TOKEN_KEY) || global.localStorage.getItem('omihub_staff_token') || '' }

    var state = {
      phase: 'idle',
      activeTab: 'station',
      videoType: 'packing',
      facingMode: 'environment',
      torchOn: false,
      autoScan: true,
      soundEnabled: true,
      stream: null,
      cameraSessionId: 0,
      detector: null,
      decoderEngine: 'none',
      session: null,
      scanBuffer: '',
      lastKeyAt: 0,
      lastRejectedCode: '',
      lastRejectedAt: 0,
      queue: [],
      queueRunning: false,
      scanChain: Promise.resolve(),
      playerUrl: null,
      libraryPage: 1,
      librarySeq: 0,
      shopsLoaded: false,
      camerasPopulated: false,
      destroyed: false
    }

    injectStyle()
    container.textContent = ''
    var root = h('div', { class: 'shv-pr' })

    // ---------- Top Station Header ----------
    var chip = h('span', { class: 'shv-pr-chip', 'data-phase': 'idle', text: 'Chưa bật camera' })
    var tabStation = h('button', { type: 'button', class: 'shv-pr-tab active', text: '🎥 Trạm quay' })
    var tabLibrary = h('button', { type: 'button', class: 'shv-pr-tab', text: '📼 Thư viện video' })
    var btnSound = h('button', { type: 'button', class: 'shv-pr-btn secondary', text: '🔊 Âm báo: Bật' })
    var btnStopQr = h('button', { type: 'button', class: 'shv-pr-btn secondary', text: '🖨️ Mã dừng' })

    var modeButtons = {}
    Object.keys(VIDEO_TYPE_META).forEach(function (key) {
      var icon = key === 'packing' ? '📦 ' : key === 'unboxing' ? '↩️ ' : '🎬 '
      modeButtons[key] = h('button', {
        type: 'button',
        class: 'shv-pr-modepill' + (key === 'packing' ? ' active' : ''),
        'data-video-type': key,
        text: icon + VIDEO_TYPE_META[key].label
      })
    })
    var modeHint = h('span', { class: 'sub', style: 'color:#475569;font-size:12.5px;', text: 'Quét mã vận đơn hoặc mã đơn — tự nhận diện Shop & Sàn' })

    var headerCard = h('section', { class: 'shv-pr-card' }, [
      h('div', { class: 'shv-pr-topbar' }, [
        h('div', { class: 'shv-pr-title-group' }, [
          h('h2', { text: '🎥 Trạm Quay Đóng Gói' }),
          h('div', { class: 'shv-pr-tabs', role: 'tablist' }, [tabStation, tabLibrary])
        ]),
        h('div', { class: 'shv-pr-top-actions' }, [btnSound, btnStopQr, chip])
      ]),
      h('div', { class: 'shv-pr-modebar' }, [modeButtons.packing, modeButtons.unboxing, modeButtons.other, modeHint])
    ])

    // ---------- Stop Barcode Card (toggleable) ----------
    var btnPrintStop = h('button', { type: 'button', class: 'shv-pr-btn primary-blue', text: '🖨️ In tem dừng' })
    var btnCloseStop = h('button', { type: 'button', class: 'shv-pr-btn secondary', text: 'Đóng' })
    var stopCard = h('div', { class: 'shv-pr-stop-card' }, [
      h('strong', { text: 'Mã vạch kết thúc quay đơn hiện tại (dán cố định tại bàn đóng gói)' }),
      buildCode128BSvg(cfg.stopCode),
      h('div', { class: 'sub', text: 'Quét mã ' + cfg.stopCode + ' hoặc mã ' + cfg.altStopCode + ' (ShipXanh) bằng camera/súng USB để kết thúc & lưu đơn cuối.' }),
      h('div', { class: 'shv-pr-row', style: 'justify-content:center;' }, [btnPrintStop, btnCloseStop])
    ])
    stopCard.style.display = 'none'

    // ---------- Station Left: Camera Viewfinder + Controls ----------
    var video = h('video', { playsinline: '', 'webkit-playsinline': '', muted: '', autoplay: '' })
    video.playsInline = true
    video.muted = true
    video.style.display = 'none'
    var canvas = h('canvas', { 'aria-label': 'Hình ảnh camera kèm watermark' })
    var emptyMsg = h('div', { class: 'shv-pr-empty' }, [
      h('div', { style: 'font-size:32px;', text: '📷' }),
      h('strong', { text: 'Bấm "Bật Camera" rồi đưa tem vận đơn vào khung hình' }),
      h('div', { style: 'font-size:12.5px;color:#94a3b8;', text: 'Hệ thống tự đọc QR/Barcode, tự nhận Shop & Sàn và tự động quay.' })
    ])
    var reticle = h('div', { class: 'shv-pr-reticle' })
    var badgeEngine = h('span', { class: 'shv-pr-stage-pill', text: 'Camera tắt' })
    var badgeAutoHint = h('span', { class: 'shv-pr-stage-pill', text: presetShopId ? 'Khoá shop: ' + presetShopId : '✨ Tự nhận Shop' })
    var stage = h('div', { class: 'shv-pr-stage' }, [
      canvas,
      reticle,
      emptyMsg,
      h('div', { class: 'shv-pr-stage-badges' }, [badgeEngine, badgeAutoHint])
    ])

    var cameraSelect = h('select', { 'aria-label': 'Chọn camera' }, [
      h('option', { value: '', text: '📷 Camera mặc định (Sau)' })
    ])
    var btnCamera = h('button', { type: 'button', class: 'shv-pr-btn', text: '▶️ Bật camera' })
    var btnFlipCam = h('button', { type: 'button', class: 'shv-pr-btn secondary', text: '🔄 Đổi camera' })
    var btnTorch = h('button', { type: 'button', class: 'shv-pr-btn secondary', text: '💡 Flash' })
    btnTorch.disabled = true

    var autoScanBox = h('input', { type: 'checkbox', id: 'shv-pr-autoscan' })
    autoScanBox.checked = true
    var autoScanLabel = h('label', { class: 'inline', for: 'shv-pr-autoscan' }, [autoScanBox, h('span', { text: '🔍 Tự quét QR / Mã vạch trên camera' })])
    var replaceBox = h('input', { type: 'checkbox', id: 'shv-pr-replace' })
    var replaceLabel = h('label', { class: 'inline', for: 'shv-pr-replace' }, [replaceBox, h('span', { text: 'Quay đè đơn đã có video (Admin/Trưởng kho)' })])

    var manualInput = h('input', { type: 'text', placeholder: 'Quét hoặc nhập mã vận đơn / mã đơn', autocomplete: 'off', 'aria-label': 'Mã vận đơn hoặc mã đơn' })
    var btnStart = h('button', { type: 'button', class: 'shv-pr-btn primary-blue', text: '▶ Quay' })
    var btnStop = h('button', { type: 'button', class: 'shv-pr-btn danger', text: '⏹ Kết thúc & Lưu' })

    var camPanel = h('section', { class: 'shv-pr-card' }, [
      stage,
      h('div', { class: 'shv-pr-row' }, [btnCamera, btnFlipCam, btnTorch, cameraSelect]),
      h('div', { class: 'shv-pr-row' }, [manualInput, btnStart, btnStop]),
      h('div', { class: 'shv-pr-row', style: 'justify-content:space-between;' }, [autoScanLabel, replaceLabel]),
      stopCard
    ])

    // ---------- Station Right: Status + Auto-Detected Order + Queue ----------
    var status = h('div', { class: 'shv-pr-status', role: 'status', 'aria-live': 'polite', text: 'Bấm "Bật camera" rồi đưa tem vận đơn vào khung để tự động nhận diện đơn.' })
    var ambigBox = h('div', { class: 'shv-pr-ambig' })
    ambigBox.style.display = 'none'
    var orderDetails = h('div', { class: 'shv-pr-order', 'aria-live': 'polite' })
    orderDetails.style.display = 'none'
    var emptyOrderHint = h('div', { class: 'shv-pr-order-empty', style: 'text-align:center;color:#64748b;' }, [
      h('strong', { style: 'color:#0f172a;display:block;margin-bottom:4px;', text: 'Chưa có đơn hàng đang quay' }),
      h('div', { class: 'sub', text: 'Khi quét tem, thông tin Sàn · Tên Shop · Mã đơn · Vận đơn · Danh sách sản phẩm cần đóng gói sẽ hiện ngay tại đây.' })
    ])
    var pendingList = h('ul', { class: 'shv-pr-list' })
    var pendingCard = h('div', { style: 'margin-top:12px;' }, [h('h3', { text: 'Video đang chờ lưu lên R2' }), pendingList])
    pendingCard.style.display = 'none'

    var infoPanel = h('section', { class: 'shv-pr-card' }, [
      h('h3', { text: 'Đơn hàng tự nhận diện' }),
      status,
      ambigBox,
      orderDetails,
      emptyOrderHint,
      pendingCard
    ])

    var stationView = h('div', { class: 'shv-pr-desk-grid' }, [camPanel, infoPanel])

    // ---------- Video Library Tab ----------
    var libraryShopSelect = h('select', { 'aria-label': 'Lọc theo gian hàng', class: 'shv-pr-shop-select' }, [
      h('option', { value: '', text: '🏪 Tất cả gian hàng' })
    ])
    var searchInput = h('input', { type: 'text', placeholder: 'Tìm theo mã đơn / mã vận đơn', 'aria-label': 'Tìm video đóng gói' })
    var btnSearch = h('button', { type: 'button', class: 'shv-pr-btn primary-blue', text: '🔍 Tìm video' })
    var btnMore = h('button', { type: 'button', class: 'shv-pr-btn secondary', text: 'Xem thêm' })
    btnMore.style.display = 'none'
    var libraryList = h('ul', { class: 'shv-pr-list' })
    var player = h('video', { class: 'shv-pr-player', controls: '', playsinline: '' })
    player.style.display = 'none'

    var libraryCard = h('section', { class: 'shv-pr-card' }, [
      h('h3', { text: 'Tra cứu video đóng gói đã lưu (R2)' }),
      h('div', { class: 'shv-pr-row' }, [searchInput, libraryShopSelect, btnSearch]),
      libraryList,
      h('div', { class: 'shv-pr-row' }, [btnMore]),
      player
    ])
    libraryCard.style.display = 'none'

    root.appendChild(video)
    root.appendChild(headerCard)
    root.appendChild(stationView)
    root.appendChild(libraryCard)
    container.appendChild(root)

    var ctx = canvas.getContext('2d')
    canvas.width = 640
    canvas.height = 360
    var cropCanvas = document.createElement('canvas')
    var cropCtx = cropCanvas.getContext('2d')

    // ---------- helpers ----------
    function isContainerVisible() {
      if (state.destroyed || !container || !container.isConnected) return false
      var viewPanel = typeof container.closest === 'function' ? container.closest('.view-panel') : null
      if (viewPanel) {
        if (viewPanel.style && viewPanel.style.display === 'none') return false
        if (global.document && global.document.body && global.document.body.dataset &&
            global.document.body.dataset.activeView && global.document.body.dataset.activeView !== viewPanel.id) {
          return false
        }
      }
      return true
    }

    function setStatus(text, tone) {
      status.textContent = text
      if (tone) status.setAttribute('data-tone', tone)
      else status.removeAttribute('data-tone')
    }

    function clearAmbiguity() {
      ambigBox.style.display = 'none'
      ambigBox.textContent = ''
    }

    function setPhase(phase, label) {
      state.phase = phase
      chip.setAttribute('data-phase', phase)
      chip.textContent = label
      var recording = phase === 'recording'
      btnStop.disabled = !recording
      btnStart.disabled = !state.stream || phase === 'starting'
      manualInput.disabled = !state.stream
      btnFlipCam.disabled = recording || phase === 'starting'
      Object.keys(modeButtons).forEach(function (k) { modeButtons[k].disabled = recording || phase === 'starting' })
    }

    function switchTab(tab) {
      state.activeTab = tab
      tabStation.classList.toggle('active', tab === 'station')
      tabLibrary.classList.toggle('active', tab === 'library')
      stationView.style.display = tab === 'station' ? '' : 'none'
      libraryCard.style.display = tab === 'library' ? '' : 'none'
      if (tab === 'library') {
        ensureShopsAndLibraryLoaded(true)
      }
    }

    function setVideoType(nextType) {
      if (!VIDEO_TYPE_META[nextType] || state.session) return
      state.videoType = nextType
      Object.keys(modeButtons).forEach(function (k) {
        modeButtons[k].classList.toggle('active', k === nextType)
      })
    }

    // ---------- audio & Vietnamese speech feedback (never blocks recording) ----------
    var audioCtx = null
    function beep(kind) {
      if (!state.soundEnabled) return
      try {
        var AC = global.AudioContext || global.webkitAudioContext
        if (!AC) return
        if (!audioCtx) audioCtx = new AC()
        if (audioCtx.state === 'suspended') audioCtx.resume()
        var osc = audioCtx.createOscillator()
        var gain = audioCtx.createGain()
        osc.frequency.value = kind === 'error' ? 240 : kind === 'stop' ? 560 : 960
        gain.gain.value = 0.09
        osc.connect(gain)
        gain.connect(audioCtx.destination)
        osc.start()
        osc.stop(audioCtx.currentTime + (kind === 'error' ? 0.34 : 0.14))
      } catch (e) {}
    }

    function speakVi(phrase) {
      if (!state.soundEnabled || !phrase) return
      try {
        if (!global.speechSynthesis || typeof global.SpeechSynthesisUtterance !== 'function') return
        global.speechSynthesis.cancel()
        var utter = new global.SpeechSynthesisUtterance(phrase)
        utter.lang = 'vi-VN'
        utter.rate = 1.12
        global.speechSynthesis.speak(utter)
      } catch (e) {}
    }

    // ---------- shops (optional filter in Video Library; auto-resolved on scan!) ----------
    function renderLibraryShopOptions(shops) {
      libraryShopSelect.textContent = ''
      var seen = {}
      var unique = (shops || []).filter(function (s) {
        var k = s.shopId + '::' + s.channel
        if (seen[k]) return false
        seen[k] = true
        return true
      })
      if (!presetShopId) {
        libraryShopSelect.appendChild(h('option', { value: '', text: '🏪 Tất cả gian hàng (' + unique.length + ')' }))
      }
      var seenIds = {}
      unique.forEach(function (s) {
        if (seenIds[s.shopId]) return
        seenIds[s.shopId] = true
        libraryShopSelect.appendChild(h('option', { value: s.shopId, text: s.shopName + ' (' + s.channel + ')' }))
      })
      if (presetShopId && seenIds[presetShopId]) {
        libraryShopSelect.value = presetShopId
        libraryShopSelect.disabled = true
      }
    }

    async function loadShops() {
      try {
        var body = await requestJson('/api/v1/packing/shops')
        renderLibraryShopOptions(body.data || [])
        state.shopsLoaded = true
      } catch (e) {
        libraryShopSelect.textContent = ''
        libraryShopSelect.appendChild(h('option', { value: '', text: '-- Lỗi tải gian hàng --' }))
      }
    }

    function ensureShopsAndLibraryLoaded(forceLibrary) {
      if (!state.shopsLoaded) {
        state.shopsLoaded = true
        loadShops()
        loadLibrary(true)
      } else if (forceLibrary) {
        loadLibrary(true)
      }
    }

    // ---------- order checklist UI ----------
    function renderOrderItems(order, optionsBanner) {
      emptyOrderHint.style.display = 'none'
      orderDetails.textContent = ''
      var ch = String(order.channel || '').toLowerCase()
      var chStyle = CHANNEL_META[ch] || { label: (order.channel || 'SÀN').toUpperCase(), bg: '#f1f5f9', fg: '#0f172a', bd: '#cbd5e1' }

      var shopBadge = h('span', {
        class: 'shv-pr-shop-badge',
        style: 'background:' + chStyle.bg + ';color:' + chStyle.fg + ';border-color:' + chStyle.bd + ';',
        text: chStyle.label + ' · ' + (order.shopName || order.shopId)
      })
      var title = h('strong', { style: 'font-size:15px;', text: 'Đơn ' + order.orderSn })
      orderDetails.appendChild(h('div', { class: 'shv-pr-order-head' }, [title, shopBadge]))

      var meta = [
        order.trackingNumber ? 'Vận đơn: ' + order.trackingNumber : 'Chưa có mã vận đơn',
        order.shippingCarrier ? order.shippingCarrier : ''
      ].filter(Boolean).join(' · ')
      orderDetails.appendChild(h('div', { class: 'sub', text: meta }))

      var flags = []
      if (order.status === 'CANCELLED') flags.push(h('span', { class: 'shv-pr-flag danger', text: '❌ ĐƠN ĐÃ HUỶ' }))
      if (order.hasVideo) flags.push(h('span', { class: 'shv-pr-flag warn', text: '⚠️ ĐÃ CÓ VIDEO' }))
      if (order.hasCombo) flags.push(h('span', { class: 'shv-pr-flag warn', text: '🧩 CÓ COMBO' }))
      else if (order.isMultiItem) flags.push(h('span', { class: 'shv-pr-flag', text: '📦 NHIỀU MÓN (' + (order.totalQuantity || '') + ')' }))
      if (order.warehouseStatus === 'DA_GIAO_HANG') flags.push(h('span', { class: 'shv-pr-flag warn', text: '🚚 ĐÃ GIAO HÀNG' }))
      if (flags.length) orderDetails.appendChild(h('div', { class: 'shv-pr-order-flags' }, flags))

      if (optionsBanner) orderDetails.appendChild(optionsBanner)

      var items = order.items || []
      if (!items.length) {
        orderDetails.appendChild(h('div', { class: 'sub', style: 'margin-top:8px;', text: 'Chưa có danh sách sản phẩm trong D1. Đối chiếu trực tiếp theo tem đơn.' }))
      } else {
        var ul = h('ul', { class: 'shv-pr-items' })
        items.forEach(function (it) {
          var li = h('li')
          if (it.imageUrl && /^https:\/\//i.test(it.imageUrl)) {
            li.appendChild(h('img', { src: it.imageUrl, alt: '', width: '42', height: '42', loading: 'lazy', referrerpolicy: 'no-referrer' }))
          }
          li.appendChild(h('span', { class: 'qty', text: 'x' + it.quantity }))
          li.appendChild(h('div', { class: 'name' }, [
            h('div', { text: it.itemName }),
            h('div', { class: 'sku', text: 'SKU: ' + (it.sku || '—') })
          ]))
          ul.appendChild(li)
        })
        orderDetails.appendChild(ul)
      }
      orderDetails.style.display = ''
    }

    function hideOrderItems() {
      orderDetails.style.display = 'none'
      orderDetails.textContent = ''
      emptyOrderHint.style.display = ''
    }

    // ---------- network ----------
    function authHeaders(extra) {
      var token = getToken()
      if (!token) throw ApiError(401, 'NO_TOKEN', 'Chưa đăng nhập. Hãy đăng nhập lại để dùng trạm quay.')
      var headers = Object.assign({}, extra || {})
      headers.Authorization = 'Bearer ' + token
      return headers
    }

    async function request(path, init) {
      if (!apiBase) throw ApiError(0, 'NO_API_BASE', 'Thiếu cấu hình API (SHV_API).')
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
        var details = err.details || null
        var code = (details && details.packingCode) || err.code || ''
        var message = res.status === 401
          ? 'Phiên đăng nhập hết hạn. Hãy đăng nhập lại.'
          : (err.message || ('Máy chủ trả lỗi HTTP ' + res.status))
        throw ApiError(res.status, code, message, details)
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
      var fs = Math.max(13, Math.round(hgt * 0.032))
      var lineH = Math.round(fs * 1.35)
      var lines = []
      if (session) {
        var modeTag = (VIDEO_TYPE_META[session.videoType] || VIDEO_TYPE_META.packing).watermark
        lines.push('[' + modeTag + '] ĐƠN: ' + session.order.orderSn)
        if (session.order.trackingNumber) lines.push('VẬN ĐƠN: ' + session.order.trackingNumber)
        var shopLbl = (session.order.channel ? String(session.order.channel).toUpperCase() + ' · ' : '') + (session.order.shopName || session.order.shopId)
        lines.push('SHOP: ' + shopLbl + (operatorName ? ' | ' + operatorName : ''))
        if (Array.isArray(session.order.items) && session.order.items.length > 0) {
          var firstIt = session.order.items[0]
          var totalQty = session.order.items.reduce(function (sum, it) { return sum + (Number(it.quantity) || 0) }, 0)
          lines.push('SP: ' + (firstIt.sku || firstIt.itemName) + ' x' + firstIt.quantity +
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
      ctx.fillStyle = 'rgba(0,0,0,0.58)'
      ctx.fillRect(pad, pad, boxW, boxH)
      ctx.fillStyle = '#ffffff'
      lines.forEach(function (t, i) { ctx.fillText(t, pad * 2, pad * 2 + i * lineH) })

      if (session) {
        var blink = Math.floor(now / 500) % 2 === 0
        var label = 'REC'
        var tw = ctx.measureText(label).width
        ctx.fillStyle = 'rgba(0,0,0,0.58)'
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

    // ---------- camera Barcode/QR detection loop ----------
    var cameraScanTimer = null
    var cameraScanBusy = false
    var scanCycle = 0

    function stopCameraScanLoop() {
      if (cameraScanTimer) clearInterval(cameraScanTimer)
      cameraScanTimer = null
      cameraScanBusy = false
      stage.classList.remove('scanning')
    }

    function startCameraScanLoop() {
      stopCameraScanLoop()
      if (!state.stream || !state.detector || !autoScanBox.checked || state.destroyed) return
      stage.classList.add('scanning')
      cameraScanTimer = setInterval(async function () {
        if (cameraScanBusy || state.destroyed || !state.stream || !state.detector || !autoScanBox.checked) return
        if (state.phase === 'starting' || !isContainerVisible()) return
        if (video.readyState < 2 || !video.videoWidth || !video.videoHeight) return

        cameraScanBusy = true
        try {
          var cycle = scanCycle++
          var source = video
          if ((cycle % 2) === 1 && cropCtx) {
            var vw = video.videoWidth
            var vh = video.videoHeight
            var cw = Math.max(160, Math.round(vw * 0.68))
            var ch = Math.max(120, Math.round(vh * 0.48))
            var sx = Math.max(0, Math.round((vw - cw) / 2))
            var sy = Math.max(0, Math.round((vh - ch) / 2))
            cropCanvas.width = cw
            cropCanvas.height = ch
            cropCtx.drawImage(video, sx, sy, cw, ch, 0, 0, cw, ch)
            source = cropCanvas
          }
          var codes = await state.detector.detect(source)
          if (codes && codes.length > 0 && codes[0] && codes[0].rawValue) {
            handleScan(codes[0].rawValue, { source: 'camera' })
          }
        } catch (e) {
          // Ignore transient empty frame errors
        } finally {
          cameraScanBusy = false
        }
      }, CAMERA_SCAN_INTERVAL_MS)
    }

    // ---------- camera lifecycle ----------
    async function listCameras() {
      try {
        var devices = await navigator.mediaDevices.enumerateDevices()
        var cams = devices.filter(function (d) { return d.kind === 'videoinput' })
        var current = cameraSelect.value
        cameraSelect.textContent = ''
        if (!cams.length) {
          cameraSelect.appendChild(h('option', { value: '', text: '📷 Camera mặc định' }))
          return
        }
        cams.forEach(function (d, i) {
          cameraSelect.appendChild(h('option', { value: d.deviceId, text: d.label || ('Camera ' + (i + 1)) }))
        })
        if (current && Array.prototype.some.call(cameraSelect.options, function (o) { return o.value === current })) {
          cameraSelect.value = current
        }
        state.camerasPopulated = true
      } catch (e) {}
    }

    function abortCameraStart(mySessionId, localStream) {
      if (!state.destroyed && mySessionId === state.cameraSessionId && isContainerVisible()) return false
      stopCameraStreamOnly()
      if (localStream && typeof localStream.getTracks === 'function') {
        localStream.getTracks().forEach(function (t) { t.stop() })
      }
      emptyMsg.style.display = 'flex'
      btnCamera.textContent = '▶️ Bật camera'
      btnCamera.classList.remove('danger')
      badgeEngine.textContent = 'Camera tắt'
      if (!state.session) setPhase('idle', 'Chưa bật camera')
      return true
    }

    async function startCamera(selectedDeviceId) {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        setStatus('Trình duyệt không hỗ trợ camera. Hãy mở bằng HTTPS trên Safari/Chrome bản mới.', 'error')
        return
      }
      if (typeof MediaRecorder === 'undefined' || !canvas.captureStream || !pickMimeType()) {
        setStatus('Trình duyệt không hỗ trợ quay video (MediaRecorder). Hãy dùng Safari (iOS 14.3+) hoặc Chrome/Edge mới.', 'error')
        return
      }
      var mySessionId = ++state.cameraSessionId
      stopCameraStreamOnly()
      setStatus('Đang mở camera và khởi tạo bộ đọc mã QR/Barcode…', null)
      badgeEngine.textContent = 'Đang khởi tạo camera…'

      var requestedDevice = selectedDeviceId !== undefined ? selectedDeviceId : cameraSelect.value
      var videoConstraints = {
        width: { ideal: 1280 },
        height: { ideal: 720 },
        frameRate: { ideal: 30 }
      }
      if (requestedDevice) videoConstraints.deviceId = { exact: requestedDevice }
      else videoConstraints.facingMode = { ideal: state.facingMode }

      var localStream = null
      try {
        try {
          localStream = await navigator.mediaDevices.getUserMedia({ audio: false, video: videoConstraints })
        } catch (ce) {
          if (ce && (ce.name === 'OverconstrainedError' || ce.name === 'ConstraintNotSatisfiedError')) {
            localStream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: state.facingMode } } })
          } else {
            throw ce
          }
        }
        if (abortCameraStart(mySessionId, localStream)) return
        state.stream = localStream
        video.srcObject = localStream
        await video.play()
        if (abortCameraStart(mySessionId, localStream)) return
        emptyMsg.style.display = 'none'
        startDrawLoop()
        await listCameras()
        if (abortCameraStart(mySessionId, localStream)) return
        if (localStream.getVideoTracks()[0]) {
          var activeId = localStream.getVideoTracks()[0].getSettings && localStream.getVideoTracks()[0].getSettings().deviceId
          if (activeId && Array.prototype.some.call(cameraSelect.options, function (o) { return o.value === activeId })) {
            cameraSelect.value = activeId
          }
        }

        var track = localStream.getVideoTracks()[0]
        if (track && typeof track.getCapabilities === 'function') {
          var caps = track.getCapabilities() || {}
          btnTorch.disabled = !caps.torch
        } else {
          btnTorch.disabled = true
        }

        var det = await initCameraBarcodeDetector()
        if (abortCameraStart(mySessionId, localStream)) return
        state.detector = det.detector
        state.decoderEngine = det.engine

        btnCamera.textContent = '⏸️ Tắt camera'
        btnCamera.classList.add('danger')
        setPhase('idle-ready', 'Sẵn sàng quét mã')
        if (det.detector) {
          badgeEngine.textContent = det.engine === 'zxing-wasm' ? '🔍 ZXing WASM' : '🔍 Tự quét mã'
          setStatus('Camera đã bật — Đưa tem vận đơn vào khung để tự nhận Shop & tự động quay.', 'success')
          startCameraScanLoop()
        } else {
          badgeEngine.textContent = 'Chỉ súng quét / nhập tay'
          setStatus('Camera đã bật (trình duyệt không giải mã khung hình). Dùng súng quét USB hoặc nhập mã bên dưới.', 'warn')
        }
      } catch (e) {
        if (localStream) localStream.getTracks().forEach(function (t) { t.stop() })
        state.stream = null
        state.detector = null
        state.decoderEngine = 'none'
        btnCamera.textContent = '▶️ Bật camera'
        btnCamera.classList.remove('danger')
        btnTorch.disabled = true
        badgeEngine.textContent = 'Camera tắt'
        var denied = e && (e.name === 'NotAllowedError' || e.name === 'SecurityError')
        setStatus(denied
          ? 'Chưa được cấp quyền camera. Hãy cho phép camera trong trình duyệt rồi bấm "Bật camera".'
          : 'Không bật được camera: ' + ((e && e.message) || 'lỗi không xác định'), 'error')
        setPhase('idle', 'Chưa bật camera')
      }
    }

    function stopCameraStreamOnly() {
      stopCameraScanLoop()
      stopDrawLoop()
      if (state.stream) state.stream.getTracks().forEach(function (t) { t.stop() })
      state.stream = null
      video.srcObject = null
      state.torchOn = false
      btnTorch.classList.remove('active')
      btnTorch.disabled = true
    }

    function stopCamera() {
      state.cameraSessionId += 1
      stopCameraStreamOnly()
      state.detector = null
      state.decoderEngine = 'none'
      emptyMsg.style.display = 'flex'
      btnCamera.textContent = '▶️ Bật camera'
      btnCamera.classList.remove('danger')
      badgeEngine.textContent = 'Camera tắt'
      if (!state.session) setPhase('idle', 'Chưa bật camera')
    }

    async function flipCamera() {
      if (state.session || state.phase === 'starting') return
      var opts = Array.prototype.slice.call(cameraSelect.options).filter(function (o) { return Boolean(o.value) })
      if (opts.length > 1) {
        var idx = opts.findIndex(function (o) { return o.value === cameraSelect.value })
        var nextOpt = opts[(idx + 1) % opts.length]
        cameraSelect.value = nextOpt.value
        if (state.stream) await startCamera(nextOpt.value)
        return
      }
      state.facingMode = state.facingMode === 'environment' ? 'user' : 'environment'
      if (state.stream) await startCamera('')
    }

    async function toggleTorch() {
      if (!state.stream) return
      var track = state.stream.getVideoTracks()[0]
      if (!track || typeof track.applyConstraints !== 'function') return
      var next = !state.torchOn
      try {
        await track.applyConstraints({ advanced: [{ torch: next }] })
        state.torchOn = next
        btnTorch.classList.toggle('active', next)
      } catch (e) {}
    }

    // ---------- recording ----------
    async function beginRecording(rawCode, shopOverride, opts) {
      opts = opts || {}
      var code = normalizeScanCode(rawCode)
      if (!code) { setStatus('Hãy quét hoặc nhập mã vận đơn / mã đơn.', 'warn'); return }
      if (!state.stream) { setStatus('Hãy bật camera trước khi quay.', 'warn'); return }
      clearAmbiguity()
      setPhase('starting', 'Đang nhận diện đơn…')

      var resolvedShopParam = shopOverride || presetShopId || ''
      var order
      try {
        var body = await requestJson('/api/v1/packing/orders/resolve' + query({ code: code, shop_id: resolvedShopParam }))
        order = body.data
      } catch (e) {
        setPhase('idle-ready', 'Sẵn sàng quét mã')
        state.lastRejectedCode = code.toLowerCase()
        state.lastRejectedAt = Date.now()
        beep('error')
        if (e.code === 'PACK_ORDER_AMBIGUOUS' && e.details && Array.isArray(e.details.candidateShops) && e.details.candidateShops.length) {
          setStatus('Mã "' + code + '" trùng ở nhiều gian hàng — bấm chọn đúng Shop bên dưới để quay:', 'warn')
          ambigBox.textContent = ''
          e.details.candidateShops.forEach(function (s) {
            var pick = h('button', { type: 'button', class: 'shv-pr-btn primary-blue', text: s.shopName + ' (' + s.channel + ')' })
            pick.addEventListener('click', function () {
              handleScan(code, { source: 'manual', shopOverride: s.shopId })
            })
            ambigBox.appendChild(pick)
          })
          ambigBox.style.display = 'flex'
          return
        }
        setStatus(e.code === 'PACK_ORDER_NOT_FOUND' || e.status === 404
          ? 'Không tìm thấy đơn với mã "' + code + '". Kiểm tra lại tem hoặc đồng bộ đơn mới.'
          : e.message, 'error')
        return
      }

      if (order.status === 'CANCELLED' && state.videoType === 'packing' && !opts.allowCancelled) {
        setPhase('idle-ready', 'Sẵn sàng quét mã')
        state.lastRejectedCode = code.toLowerCase()
        state.lastRejectedAt = Date.now()
        beep('error')
        speakVi('Cảnh báo, đơn này đã huỷ')
        var switchBtn = h('button', { type: 'button', class: 'shv-pr-btn danger', style: 'margin-top:8px;', text: '↩️ Chuyển sang Khui hoàn & quay đơn này' })
        switchBtn.addEventListener('click', function () {
          setVideoType('unboxing')
          handleScan(code, { source: 'manual', shopOverride: order.shopId })
        })
        renderOrderItems(order, switchBtn)
        setStatus('CẢNH BÁO: Đơn ' + order.orderSn + ' ĐÃ HUỶ! Dừng đóng gói hoặc chuyển sang chế độ Khui hoàn.', 'error')
        return
      }

      if (order.hasVideo && !replaceBox.checked) {
        setPhase('idle-ready', 'Sẵn sàng quét mã')
        state.lastRejectedCode = code.toLowerCase()
        state.lastRejectedAt = Date.now()
        beep('error')
        speakVi('Đơn này gói rồi')
        renderOrderItems(order)
        setStatus('Đơn ' + order.orderSn + ' đã có video đóng gói. Chỉ Quản lý kho/Admin được tick "Quay đè".', 'warn')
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
        videoType: state.videoType,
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

      try {
        recorder.start(1000)
      } catch (e) {
        if (captureStream && typeof captureStream.getTracks === 'function') {
          captureStream.getTracks().forEach(function (t) { t.stop() })
        }
        setPhase('idle-ready', 'Sẵn sàng quét mã')
        setStatus('Không bắt đầu quay được: ' + ((e && e.message) || 'lỗi MediaRecorder'), 'error')
        return
      }

      state.session = session
      session.autoStopTimer = setTimeout(function () {
        if (state.session === session) {
          setStatus('Đã quay tối đa ' + Math.round(cfg.maxDurationMs / 60000) + ' phút, tự động kết thúc và lưu.', 'warn')
          finishRecording('Đạt giới hạn thời gian')
        }
      }, cfg.maxDurationMs)

      setPhase('recording', '● Đang quay: ' + order.orderSn)
      renderOrderItems(order)
      beep('start')
      if (state.videoType === 'unboxing') speakVi('Bắt đầu quay khui hoàn')
      else if (order.hasCombo) speakVi('Bắt đầu quay, đơn hàng chứa combo')
      else if (order.isMultiItem) speakVi('Bắt đầu quay, đơn nhiều món')
      else speakVi('Bắt đầu quay')

      var shopDesc = (order.channel ? order.channel.toUpperCase() + ' · ' : '') + (order.shopName || order.shopId)
      setStatus('Đang quay [' + shopDesc + '] đơn ' + order.orderSn +
        (order.trackingNumber ? ' (vận đơn ' + order.trackingNumber + ')' : '') +
        '. Quét đơn kế tiếp hoặc mã dừng để lưu.', 'success')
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
        videoType: session.videoType || 'packing',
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

    // ---------- upload queue ----------
    function isRetryable(err) {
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
        video_type: item.videoType,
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
        throw ApiError(500, 'PACK_READBACK_MISMATCH', 'Máy chủ chưa xác nhận đã lưu đúng video (kích thước/mã băm không khớp).')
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
          if (!state.session) speakVi('Đã lưu')
          setStatus('Đã lưu video đơn ' + data.orderSn + ' (' + formatBytes(data.fileSizeBytes) + ') — máy chủ đã xác nhận' +
            (data.idempotentReplay ? ' (video này đã có trước đó, không ghi trùng).' : '.'), 'success')
          if (libraryCard.isConnected && state.shopsLoaded) loadLibrary(true)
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
          var retry = h('button', { type: 'button', class: 'shv-pr-btn', text: 'Thử lại' })
          retry.addEventListener('click', function () {
            item.attempts = 0
            item.error = ''
            item.state = 'queued'
            renderPending()
            pumpQueue()
          })
          var save = h('button', { type: 'button', class: 'shv-pr-btn secondary', text: 'Tải về máy' })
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

    // ---------- scan dispatch (camera + keyboard-wedge + manual) ----------
    function isStopToken(clean) {
      var upper = clean.toUpperCase()
      return upper === String(cfg.stopCode).toUpperCase() || upper === String(cfg.altStopCode).toUpperCase()
    }

    function handleScan(rawCode, scanMeta) {
      scanMeta = scanMeta || {}
      var clean = normalizeScanCode(rawCode)
      if (!clean) return Promise.resolve()

      var lower = clean.toLowerCase()
      if (scanMeta.source === 'camera') {
        if (!state.session && lower === state.lastRejectedCode && (Date.now() - state.lastRejectedAt) < SAME_REJECT_DEBOUNCE_MS) {
          return Promise.resolve()
        }
      }

      state.scanChain = state.scanChain.then(async function () {
        if (state.destroyed) return
        if (isStopToken(clean)) {
          if (state.session) await finishRecording('Quét mã dừng')
          else if (scanMeta.source !== 'camera') setStatus('Không có đơn nào đang quay.', 'warn')
          return
        }
        var current = state.session
        if (current) {
          var same = lower === String(current.order.orderSn).toLowerCase() ||
            (current.order.trackingNumber && lower === String(current.order.trackingNumber).toLowerCase())
          if (same) return
          if (scanMeta.source === 'camera' && (performance.now() - current.startedAt) < SWITCH_GRACE_MS) {
            return
          }
          await finishRecording('Quét đơn kế tiếp')
        }
        await beginRecording(clean, scanMeta.shopOverride)
      }).catch(function (e) {
        setStatus('Lỗi xử lý mã quét: ' + e.message, 'error')
      })
      return state.scanChain
    }

    function onKeyDown(ev) {
      if (state.destroyed || ev.ctrlKey || ev.altKey || ev.metaKey) return
      if (!isContainerVisible() || state.activeTab !== 'station') return
      if (isEditable(ev.target)) return
      var now = performance.now()
      if (ev.key === 'Enter') {
        var code = state.scanBuffer
        state.scanBuffer = ''
        if (code.length >= SCAN_MIN_LENGTH) {
          ev.preventDefault()
          handleScan(code, { source: 'keyboard' })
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
      var shopDisplay = item.shopName || item.shopId
      var play = h('button', { type: 'button', class: 'shv-pr-btn', text: 'Xem video' })
      play.addEventListener('click', function () { playVideo(item, play) })
      return h('li', null, [
        h('div', { class: 'meta' }, [
          h('strong', { text: 'Đơn ' + item.orderSn + (item.orderStatus === 'CANCELLED' ? ' (ĐÃ HUỶ)' : '') }),
          h('span', { class: 'sub', text: [item.trackingNumber ? 'Vận đơn ' + item.trackingNumber : '', String(item.channel || '').toUpperCase(), shopDisplay, when].filter(Boolean).join(' · ') })
        ]),
        play
      ])
    }

    async function loadLibrary(reset) {
      var seq = ++state.librarySeq
      if (reset) {
        state.libraryPage = 1
        libraryList.textContent = ''
      }
      try {
        var selectedShop = presetShopId || libraryShopSelect.value || ''
        var body = await requestJson('/api/v1/packing/videos' + query({
          search: normalizeScanCode(searchInput.value),
          shop_id: selectedShop,
          page: state.libraryPage,
          limit: cfg.libraryPageSize
        }))
        if (state.destroyed || seq !== state.librarySeq) return
        var items = body.data || []
        items.forEach(function (it) { libraryList.appendChild(libraryItem(it)) })
        var pg = body.meta && body.meta.pagination
        btnMore.style.display = pg && pg.hasNext ? '' : 'none'
        if (reset && items.length === 0) {
          libraryList.appendChild(h('li', { text: searchInput.value.trim() ? 'Không có video khớp từ khóa.' : 'Chưa có video đóng gói nào.' }))
        }
      } catch (e) {
        if (state.destroyed || seq !== state.librarySeq) return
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
          try { var j = await res.json(); if (j && j.error && j.error.message) msg = j.error.message } catch (e) {}
          throw new Error(msg)
        }
        var blob = await res.blob()
        if (state.playerUrl) URL.revokeObjectURL(state.playerUrl)
        state.playerUrl = URL.createObjectURL(blob)
        player.src = state.playerUrl
        player.style.display = ''
        player.play().catch(function () {})
        player.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
      } catch (e) {
        setStatus('Không mở được video đơn ' + item.orderSn + ': ' + e.message, 'error')
      } finally {
        button.disabled = false
        button.textContent = original
      }
    }

    // ---------- wiring ----------
    tabStation.addEventListener('click', function () { switchTab('station') })
    tabLibrary.addEventListener('click', function () { switchTab('library') })
    Object.keys(modeButtons).forEach(function (k) {
      modeButtons[k].addEventListener('click', function () { setVideoType(k) })
    })
    btnSound.addEventListener('click', function () {
      state.soundEnabled = !state.soundEnabled
      btnSound.textContent = state.soundEnabled ? '🔊 Âm báo: Bật' : '🔇 Âm báo: Tắt'
    })
    btnStopQr.addEventListener('click', function () {
      stopCard.style.display = stopCard.style.display === 'none' ? '' : 'none'
    })
    btnCloseStop.addEventListener('click', function () { stopCard.style.display = 'none' })
    btnPrintStop.addEventListener('click', function () {
      if (typeof global.print === 'function') global.print()
    })

    btnCamera.addEventListener('click', function () {
      if (state.stream) {
        if (state.session) finishRecording('Tắt camera').then(stopCamera)
        else stopCamera()
      } else {
        startCamera()
      }
    })
    btnFlipCam.addEventListener('click', flipCamera)
    btnTorch.addEventListener('click', toggleTorch)
    cameraSelect.addEventListener('change', function () {
      if (state.stream && !state.session && cameraSelect.value) startCamera(cameraSelect.value)
    })
    autoScanBox.addEventListener('change', function () {
      if (autoScanBox.checked && state.stream && state.detector) startCameraScanLoop()
      else stopCameraScanLoop()
    })

    btnStart.addEventListener('click', function () { handleScan(manualInput.value, { source: 'manual' }) })
    btnStop.addEventListener('click', function () { handleScan(cfg.stopCode, { source: 'manual' }) })
    manualInput.addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter') { ev.preventDefault(); handleScan(manualInput.value, { source: 'manual' }) }
    })

    libraryShopSelect.addEventListener('change', function () {
      if (state.shopsLoaded) loadLibrary(true)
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

    // Observe dashboard view transitions: defer initial fetches while hidden, auto-release camera when leaving #view-recorder
    var wasVisible = isContainerVisible()
    var viewObserver = null
    function handleViewVisibilityChange() {
      var nowVisible = isContainerVisible()
      if (nowVisible && !wasVisible) {
        ensureShopsAndLibraryLoaded(false)
      } else if (!nowVisible && wasVisible) {
        if (state.session) finishRecording('Chuyển màn hình').then(stopCamera)
        else stopCamera()
      }
      wasVisible = nowVisible
    }
    if (typeof global.MutationObserver === 'function') {
      try {
        viewObserver = new global.MutationObserver(handleViewVisibilityChange)
        var vp = typeof container.closest === 'function' ? container.closest('.view-panel') : null
        if (vp) viewObserver.observe(vp, { attributes: true, attributeFilter: ['style', 'class', 'hidden'] })
        if (document.body) viewObserver.observe(document.body, { attributes: true, attributeFilter: ['data-active-view'] })
      } catch (e) {}
    }

    setPhase('idle', 'Chưa bật camera')
    if (wasVisible) ensureShopsAndLibraryLoaded(false)

    return {
      startCamera: startCamera,
      stopCamera: stopCamera,
      flipCamera: flipCamera,
      scan: function (code) { return handleScan(code, { source: 'manual' }) },
      switchTab: switchTab,
      setVideoType: setVideoType,
      stopRecording: stopRecording,
      search: function (term) { switchTab('library'); searchInput.value = term || ''; return loadLibrary(true) },
      getState: function () {
        return {
          phase: state.phase,
          activeTab: state.activeTab,
          videoType: state.videoType,
          decoderEngine: state.decoderEngine,
          recordingOrder: state.session ? state.session.order.orderSn : null,
          recordingShopId: state.session ? state.session.order.shopId : null,
          pendingUploads: state.queue.length
        }
      },
      destroy: async function () {
        if (state.session) await finishRecording('Đóng trang')
        state.destroyed = true
        if (viewObserver) { try { viewObserver.disconnect() } catch (e) {} }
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

  global.ShvPackingRecorder = {
    create: create,
    normalizeScanCode: normalizeScanCode,
    buildCode128BSvg: buildCode128BSvg,
    version: '2.0.0'
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', autoMount)
  else autoMount()
})(window)
