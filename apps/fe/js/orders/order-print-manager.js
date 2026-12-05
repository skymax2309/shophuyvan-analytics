/**
 * OmiHub ERP — Shipping Label A6 Print Controller & Print History Workspace (M5 Slice 3)
 * Calls POST /api/v1/orders/print-labels, renders authenticated R2 A6 PDF preview/print modal,
 * updates local printed_at / print_count state, and renders `Lịch sử in đơn` (label_print_jobs).
 */
(function (window, document) {
  'use strict';

  var WORKSPACE_ID = 'shv-print-history-workspace';
  var PDF_MODAL_ID = 'modal-a6-pdf-viewer';
  var searchDebounceTimer = null;
  var currentBlobUrl = null;

  var state = {
    open: false,
    loading: false,
    printing: false,
    surfaceOverride: null,
    search: '',
    jobs: [],
    schemaReady: true,
    viewerItems: [],
    viewerActiveIndex: 0,
    viewerJobCode: '',
    modalExcludedGroups: new Set(),
    detailOpen: false,
    detailLoading: false,
    detailJob: null,
    detailError: '',
  };

  function esc(str) {
    if (str === undefined || str === null) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function requester() {
    return window.apiRequest || (window.omihubLiveApi && window.omihubLiveApi.request) || null;
  }

  function resolveApiBase() {
    if (typeof window.__OMIHUB_API_BASE__ === 'string' && window.__OMIHUB_API_BASE__) {
      return window.__OMIHUB_API_BASE__.replace(/\/+$/, '');
    }
    if (typeof window.SHV_API === 'string' && window.SHV_API) {
      return window.SHV_API.replace(/\/+$/, '');
    }
    return '';
  }

  function readAuthToken() {
    try {
      if (window.OmiHubAdminGate && typeof window.OmiHubAdminGate.getToken === 'function') {
        var t = window.OmiHubAdminGate.getToken();
        if (t) return String(t).trim();
      }
      if (window.localStorage) {
        return String(window.localStorage.getItem('omihub_staff_token') || '').trim();
      }
    } catch (_) {
      // Ignore storage access restrictions
    }
    return '';
  }

  function hasOrderPrinted(order) {
    if (!order || typeof order !== 'object') return false;
    if (order.printed_at && Number(order.printed_at) > 0) return true;
    if (order.print_count && Number(order.print_count) > 0) return true;
    if (order.label_r2_key && String(order.label_r2_key).trim()) return true;
    if (String(order.warehouse_status || '').toUpperCase() === 'DA_IN_DON') return true;
    return false;
  }

  function getOrderPrintCount(order) {
    if (!order || typeof order !== 'object') return 0;
    var n = Number(order.print_count || 0);
    if (Number.isFinite(n) && n > 0) return Math.trunc(n);
    return hasOrderPrinted(order) ? 1 : 0;
  }

  var viewerLoadSeq = 0;

  function readSavedWatermarkText() {
    try {
      var msgInp = document.getElementById('watermark-input-message');
      var hotlineInp = document.getElementById('watermark-input-hotline');
      var parts = [];
      if (msgInp && msgInp.value && String(msgInp.value).trim()) {
        parts.push(String(msgInp.value).trim());
      }
      if (hotlineInp && hotlineInp.value && String(hotlineInp.value).trim()) {
        parts.push('Hotline: ' + String(hotlineInp.value).trim());
      }
      if (parts.length > 0) return parts.join(' - ');
    } catch (_) {}
    return null;
  }

  function formatTimeVn(epochMs) {
    var num = Number(epochMs || 0);
    if (!Number.isFinite(num) || num <= 0) return '—';
    var d = new Date(num + 7 * 3600 * 1000);
    var dd = String(d.getUTCDate()).padStart(2, '0');
    var mm = String(d.getUTCMonth() + 1).padStart(2, '0');
    var yyyy = d.getUTCFullYear();
    var hh = String(d.getUTCHours()).padStart(2, '0');
    var mi = String(d.getUTCMinutes()).padStart(2, '0');
    return dd + '/' + mm + '/' + yyyy + ' ' + hh + ':' + mi;
  }

  var SVG = {
    close: '<svg width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>',
    printer: '<svg width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" viewBox="0 0 24 24"><polyline points="6 9 6 2 18 2 18 9"/><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><rect x="6" y="14" width="12" height="8"/></svg>',
    eye: '<svg width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" viewBox="0 0 24 24"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>',
  };

  function resolveSurface() {
    if (state.surfaceOverride === 'mobile' || state.surfaceOverride === 'desktop') {
      return state.surfaceOverride;
    }
    if (window.OmiHubOrderRouter && typeof window.OmiHubOrderRouter.getActiveSurface === 'function') {
      return window.OmiHubOrderRouter.getActiveSurface();
    }
    var w = Number(window && window.innerWidth ? window.innerWidth : 0);
    return (w > 0 && w <= 768) ? 'mobile' : 'desktop';
  }

  function hasRouterHost() {
    if (!document || typeof document.getElementById !== 'function') return false;
    return Boolean(document.getElementById('orders-desktop-workbench-host') || document.getElementById('orders-mobile-webapp-host'));
  }

  function formatSourceShortLabel(source) {
    var s = String(source || '').toUpperCase();
    if (s === 'MARKETPLACE_PDF') return 'Tem sàn';
    if (s === 'R2_CACHE') return 'Bản lưu';
    if (s === 'OMIHUB_THERMAL_A6') return 'A6 OmiHub';
    if (s === 'OMIHUB_THERMAL_FALLBACK') return 'A6 chuẩn';
    if (s === 'MERGED_BATCH') return 'Gộp A6';
    return source ? String(source) : 'A6';
  }

  function formatSourceSummaryHuman(summary) {
    if (!summary) return '';
    return String(summary)
      .replace(/R2_CACHE/g, 'Bản lưu')
      .replace(/MARKETPLACE_PDF/g, 'Tem gốc sàn')
      .replace(/OMIHUB_THERMAL_A6/g, 'OmiHub A6')
      .replace(/OMIHUB_THERMAL_FALLBACK/g, 'A6 chuẩn');
  }

  function sourceBadgeHtml(source) {
    var s = String(source || '').toUpperCase();
    if (s === 'MARKETPLACE_PDF') {
      return '<span class="shv-prn-src-badge is-market">Tem gốc sàn</span>';
    }
    if (s === 'R2_CACHE') {
      return '<span class="shv-prn-src-badge is-r2">Đã lưu sẵn</span>';
    }
    if (s === 'OMIHUB_THERMAL_A6') {
      return '<span class="shv-prn-src-badge is-a6">A6 OmiHub</span>';
    }
    if (s === 'OMIHUB_THERMAL_FALLBACK') {
      return '<span class="shv-prn-src-badge is-fallback">A6 chuẩn hóa</span>';
    }
    return '<span class="shv-prn-src-badge">' + esc(formatSourceShortLabel(source)) + '</span>';
  }

  function jobStatusBadgeHtml(status) {
    var st = String(status || '').toUpperCase();
    if (st === 'COMPLETED') {
      return '<span class="shv-prn-status is-ok">Thành công</span>';
    }
    if (st === 'PARTIAL') {
      return '<span class="shv-prn-status is-partial">Thành công một phần</span>';
    }
    return '<span class="shv-prn-status is-fail">Thất bại</span>';
  }

  function revokeCurrentBlobUrl() {
    if (currentBlobUrl && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
      try {
        URL.revokeObjectURL(currentBlobUrl);
      } catch (_) {}
    }
    currentBlobUrl = null;
  }

  function ensurePdfViewerModalMounted() {
    var existing = document.getElementById(PDF_MODAL_ID);
    if (existing) return existing;
    var wrap = document.createElement('div');
    wrap.className = 'modal-backdrop';
    wrap.id = PDF_MODAL_ID;
    wrap.innerHTML =
      '<div class="modal-box" style="max-width:760px; width:96vw;">' +
        '<div class="modal-header" style="border-bottom:1px solid #f1f5f9; padding:12px 18px;">' +
          '<div>' +
            '<div style="font-weight:700; font-size:15px; color:#0f172a;">Phiếu Giao Hàng Chuẩn A6 (100×150mm)</div>' +
            '<div id="shv-a6-viewer-sub" style="font-size:11.5px; color:#64748b; margin-top:2px;">Đang chuẩn bị bản xem trước PDF...</div>' +
          '</div>' +
          '<button type="button" class="modal-close-btn" id="shv-a6-viewer-close" aria-label="Đóng">' + SVG.close + '</button>' +
        '</div>' +
        '<div class="modal-body" style="padding:14px 18px;">' +
          '<div id="shv-a6-viewer-tabs" class="shv-a6-viewer-tabs"></div>' +
          '<div id="shv-a6-viewer-frame-wrap" class="shv-a6-viewer-frame-wrap">' +
            '<div id="shv-a6-viewer-status" class="shv-a6-viewer-status">Đang tải bản xem trước PDF...</div>' +
            '<iframe id="shv-a6-pdf-iframe" title="Xem phiếu in A6" style="width:100%; height:440px; border:1px solid #e2e8f0; border-radius:8px; background:#f8fafc; display:none;"></iframe>' +
          '</div>' +
        '</div>' +
        '<div class="modal-footer" style="padding:12px 18px; border-top:1px solid #f1f5f9; display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px; background:#f8fafc;">' +
          '<div style="display:flex; gap:8px; flex-wrap:wrap;">' +
            '<button type="button" class="btn btn-outline" id="shv-a6-open-tab" style="font-size:12px;" disabled>Mở tab PDF</button>' +
            '<a class="btn btn-outline" id="shv-a6-download-link" href="#" download="label-A6.pdf" style="font-size:12px; display:none;">Tải về (.pdf)</a>' +
          '</div>' +
          '<div style="display:flex; gap:8px;">' +
            '<button type="button" class="btn btn-primary" id="shv-a6-print-now" style="font-size:12.5px; font-weight:700;" disabled>In phiếu ngay</button>' +
            '<button type="button" class="btn btn-outline" id="shv-a6-viewer-close-btn" style="font-size:12px;">Đóng</button>' +
          '</div>' +
        '</div>' +
      '</div>';

    document.body.appendChild(wrap);

    var closeModalFn = function () {
      if (typeof window.closeModal === 'function') window.closeModal(PDF_MODAL_ID);
      else wrap.classList.remove('active');
      revokeCurrentBlobUrl();
    };
    wrap.querySelector('#shv-a6-viewer-close')?.addEventListener('click', closeModalFn);
    wrap.querySelector('#shv-a6-viewer-close-btn')?.addEventListener('click', closeModalFn);
    wrap.querySelector('#shv-a6-open-tab')?.addEventListener('click', function () {
      if (currentBlobUrl) window.open(currentBlobUrl, '_blank', 'noopener');
    });
    wrap.querySelector('#shv-a6-print-now')?.addEventListener('click', function () {
      var frame = document.getElementById('shv-a6-pdf-iframe');
      if (frame && frame.contentWindow && typeof frame.contentWindow.print === 'function') {
        try {
          frame.contentWindow.focus();
          frame.contentWindow.print();
          return;
        } catch (_) {}
      }
      if (currentBlobUrl) {
        window.open(currentBlobUrl, '_blank', 'noopener');
      }
    });
    wrap.querySelector('#shv-a6-viewer-tabs')?.addEventListener('click', function (ev) {
      var btn = ev.target && typeof ev.target.closest === 'function' ? ev.target.closest('[data-a6-idx]') : null;
      if (!btn) return;
      var idx = Number(btn.getAttribute('data-a6-idx'));
      if (Number.isFinite(idx) && idx >= 0 && idx < state.viewerItems.length) {
        loadViewerItem(idx);
      }
    });
    return wrap;
  }

  async function loadViewerItem(index) {
    state.viewerActiveIndex = index;
    var reqSeq = ++viewerLoadSeq;
    var item = state.viewerItems[index];
    if (!item) return;

    var tabsEl = document.getElementById('shv-a6-viewer-tabs');
    if (tabsEl) {
      tabsEl.innerHTML = state.viewerItems.map(function (it, idx) {
        var cls = 'shv-a6-tab-pill' + (idx === index ? ' active' : '') + (it.ok === false ? ' is-fail' : '') + (it.isBatchMerged ? ' is-merged' : '');
        var pillLabel = it.isBatchMerged
          ? ('Tất cả (' + (it.pageCount || state.viewerItems.filter(function (x) { return !x.isBatchMerged && x.ok !== false; }).length) + ' đơn gộp)')
          : ('#' + esc(it.orderSn) + (it.source ? ' · ' + esc(formatSourceShortLabel(it.source)) : ''));
        return '<button type="button" class="' + cls + '" data-a6-idx="' + idx + '">' + pillLabel + '</button>';
      }).join('');
    }

    var subEl = document.getElementById('shv-a6-viewer-sub');
    var statusEl = document.getElementById('shv-a6-viewer-status');
    var iframeEl = document.getElementById('shv-a6-pdf-iframe');
    var openTabBtn = document.getElementById('shv-a6-open-tab');
    var printBtn = document.getElementById('shv-a6-print-now');
    var dlLink = document.getElementById('shv-a6-download-link');

    if (printBtn) {
      printBtn.textContent = item.isBatchMerged
        ? ('In tất cả (' + Number(item.pageCount || 1) + ' đơn)')
        : 'In phiếu ngay';
    }

    if (subEl) {
      var jobPrefix = state.viewerJobCode ? ('Lô ' + state.viewerJobCode + ' · ') : '';
      if (item.isBatchMerged) {
        subEl.innerHTML = esc(jobPrefix + 'Gộp ' + Number(item.pageCount || 1) + ' phiếu A6 thành 1 file PDF') +
          ' <span class="shv-prn-src-badge is-market">LÔ PDF GỘP</span>';
      } else {
        subEl.innerHTML = esc(jobPrefix + 'Đơn #' + item.orderSn) + ' ' + sourceBadgeHtml(item.source || '') +
          (item.warning ? ' <span style="color:#b45309;">(' + esc(item.warning) + ')</span>' : '');
      }
    }

    if (item.ok === false) {
      revokeCurrentBlobUrl();
      if (iframeEl) iframeEl.style.display = 'none';
      if (statusEl) {
        statusEl.style.display = 'block';
        statusEl.innerHTML = '<span style="color:#dc2626; font-weight:700;">' + esc(item.error || 'Không tạo được phiếu in') + '</span>';
      }
      if (openTabBtn) openTabBtn.disabled = true;
      if (printBtn) printBtn.disabled = true;
      if (dlLink) dlLink.style.display = 'none';
      return;
    }

    if (iframeEl) iframeEl.style.display = 'none';
    if (statusEl) {
      statusEl.style.display = 'block';
      statusEl.textContent = item.isBatchMerged
        ? ('Đang tải file PDF gộp (' + Number(item.pageCount || 1) + ' đơn)...')
        : ('Đang tải tem PDF #' + item.orderSn + '...');
    }
    if (openTabBtn) openTabBtn.disabled = true;
    if (printBtn) printBtn.disabled = true;

    try {
      var labelPath = item.labelUrl || ('/api/v1/orders/' + encodeURIComponent(item.orderSn) + '/label' + (item.shopId ? ('?shop_id=' + encodeURIComponent(item.shopId)) : ''));
      var fullUrl = resolveApiBase() + labelPath;
      var token = readAuthToken();
      var headers = {};
      if (token) headers.Authorization = 'Bearer ' + token;

      var resp = await fetch(fullUrl, {
        method: 'GET',
        headers: headers,
        credentials: 'same-origin',
        cache: 'no-store',
      });

      if (!resp.ok) {
        var errJson = await resp.json().catch(function () { return null; });
        var errTxt = (errJson && errJson.error && errJson.error.message) || ('HTTP ' + resp.status);
        throw new Error(errTxt);
      }

      var blob = await resp.blob();
      if (reqSeq !== viewerLoadSeq) {
        return;
      }
      var nextBlobUrl = URL.createObjectURL(blob);
      revokeCurrentBlobUrl();
      currentBlobUrl = nextBlobUrl;

      if (iframeEl) {
        iframeEl.src = currentBlobUrl;
        iframeEl.style.display = 'block';
      }
      if (statusEl) statusEl.style.display = 'none';
      if (openTabBtn) openTabBtn.disabled = false;
      if (printBtn) printBtn.disabled = false;
      if (dlLink) {
        dlLink.href = currentBlobUrl;
        var dlName = item.isBatchMerged
          ? (String(state.viewerJobCode || 'OMIHUB-BATCH').replace(/[^a-zA-Z0-9_-]/g, '_') + '-BATCH-A6.pdf')
          : (String(item.orderSn).replace(/[^a-zA-Z0-9_-]/g, '_') + '-A6.pdf');
        dlLink.setAttribute('download', dlName);
        dlLink.style.display = 'inline-flex';
      }
    } catch (err) {
      if (reqSeq !== viewerLoadSeq) return;
      revokeCurrentBlobUrl();
      if (iframeEl) iframeEl.style.display = 'none';
      if (statusEl) {
        statusEl.style.display = 'block';
        statusEl.innerHTML = '<span style="color:#dc2626; font-weight:700;">Lỗi tải PDF: ' + esc(err && err.message ? err.message : 'Không xác định') + '</span>';
      }
      if (openTabBtn) openTabBtn.disabled = true;
      if (printBtn) printBtn.disabled = true;
      if (dlLink) dlLink.style.display = 'none';
    }
  }

  function openPdfViewer(items, jobCode, options) {
    if (!Array.isArray(items) || items.length === 0) return;
    var opts = options || {};
    var normalizedCode = jobCode || '';
    var okItems = items.filter(function (x) { return x && x.ok !== false && !x.isBatchMerged; });
    var resolvedMergedUrl = opts.mergedPdfUrl || (normalizedCode && okItems.length >= 2 ? ('/api/v1/orders/print-jobs/' + encodeURIComponent(normalizedCode) + '/pdf') : '');
    var finalItems = items.filter(function (x) { return x && !x.isBatchMerged; });
    if (resolvedMergedUrl && okItems.length >= 2) {
      finalItems = [{
        isBatchMerged: true,
        ok: true,
        orderSn: 'BATCH_' + (normalizedCode || 'ALL'),
        labelUrl: resolvedMergedUrl,
        source: 'MERGED_BATCH',
        pageCount: okItems.length,
      }].concat(finalItems);
    }

    state.viewerItems = finalItems;
    state.viewerJobCode = normalizedCode;
    var modal = ensurePdfViewerModalMounted();
    if (typeof window.closeModal === 'function' && !window.closeModal.__shvA6CleanupWrapped) {
      var origCloseModal = window.closeModal;
      var wrappedCloseModal = function (id) {
        if (id === PDF_MODAL_ID) revokeCurrentBlobUrl();
        return origCloseModal.apply(this, arguments);
      };
      wrappedCloseModal.__shvA6CleanupWrapped = true;
      window.closeModal = wrappedCloseModal;
    }
    if (typeof window.openModal === 'function') window.openModal(PDF_MODAL_ID);
    else modal.classList.add('active');
    var firstOkIdx = finalItems.findIndex(function (x) { return x && x.ok !== false; });
    loadViewerItem(firstOkIdx >= 0 ? firstOkIdx : 0);
  }

  function applyPrintOutcomesToLocalState(results) {
    if (!Array.isArray(results) || results.length === 0) return;
    var pool = window.__OMIHUB_LIVE_STATE__ && Array.isArray(window.__OMIHUB_LIVE_STATE__.orders)
      ? window.__OMIHUB_LIVE_STATE__.orders
      : [];
    if (pool.length === 0) return;

    var byKey = new Map();
    for (var i = 0; i < results.length; i++) {
      var r = results[i];
      if (!r || !r.ok) continue;
      byKey.set(r.orderSn + '::' + r.shopId, r);
      if (!byKey.has(r.orderSn)) byKey.set(r.orderSn, r);
    }

    var changed = false;
    for (var j = 0; j < pool.length; j++) {
      var ord = pool[j];
      if (!ord) continue;
      var matched = byKey.get(ord.order_sn + '::' + ord.shop_id) || byKey.get(ord.order_sn);
      if (!matched) continue;
      if (matched.r2Key) ord.label_r2_key = matched.r2Key;
      if (matched.printedAt) ord.printed_at = matched.printedAt;
      if (matched.printCount) ord.print_count = matched.printCount;
      changed = true;
    }

    if (changed) {
      if (typeof window.renderOrdersTable === 'function') {
        window.renderOrdersTable(pool);
      } else if (typeof window.renderOrdersRows === 'function') {
        window.renderOrdersRows(pool);
      } else if (window.OmiHubOrdersMobile && typeof window.OmiHubOrdersMobile.sync === 'function') {
        window.OmiHubOrdersMobile.sync();
      }
    }
  }

  async function executeBatchPrint(ordersOrSns, options) {
    var opts = options || {};
    var reqFn = requester();
    if (!reqFn) {
      if (typeof window.showToast === 'function') window.showToast('Chưa kết nối API Core để in phiếu.', 3000);
      return null;
    }
    if (state.printing) {
      if (typeof window.showToast === 'function') window.showToast('Đang tạo phiếu in, vui lòng đợi...', 2000);
      return null;
    }

    var list = Array.isArray(ordersOrSns) ? ordersOrSns : [];
    var orderSns = [];
    var shopIds = new Set();
    var tiktokByShop = new Map();
    for (var i = 0; i < list.length; i++) {
      var entry = list[i];
      if (typeof entry === 'string') {
        if (entry.trim()) orderSns.push(entry.trim());
      } else if (entry && entry.order_sn) {
        var cleanSn = String(entry.order_sn).trim();
        orderSns.push(cleanSn);
        if (entry.shop_id) shopIds.add(String(entry.shop_id).trim());
        if (String(entry.channel || '').toLowerCase() === 'tiktok' && entry.shop_id) {
          var sid = String(entry.shop_id).trim();
          if (!tiktokByShop.has(sid)) tiktokByShop.set(sid, []);
          tiktokByShop.get(sid).push(cleanSn);
        }
      }
    }
    orderSns = Array.from(new Set(orderSns));

    if (orderSns.length === 0) {
      if (typeof window.showToast === 'function') window.showToast('Không có đơn hàng phù hợp để in phiếu.', 2800);
      return null;
    }

    state.printing = true;
    try {
      // Best-effort prefetch of official TikTok Seller Center PDF labels via local PC bridge before merging
      if (tiktokByShop.size > 0 && typeof window.fetch === 'function') {
        for (var _pair of tiktokByShop.entries()) {
          var ttShopId = _pair[0];
          var ttSns = Array.from(new Set(_pair[1])).slice(0, 20);
          if (ttSns.length === 0) continue;
          var ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
          var tmr = ctrl ? setTimeout(function () { try { ctrl.abort(); } catch (_) {} }, 8000) : null;
          try {
            await window.fetch('http://127.0.0.1:19510/api/local/tiktok/fetch-labels', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ shopId: ttShopId, orderSns: ttSns }),
              ...(ctrl ? { signal: ctrl.signal } : {}),
            });
          } catch (_) {
            // Local PC bridge unavailable or pre-TTS error: print-labels falls back to R2/Code128 A6 cleanly
          } finally {
            if (tmr) clearTimeout(tmr);
          }
        }
      }

      var shopIdParam = opts.shopId || (shopIds.size === 1 ? Array.from(shopIds)[0] : undefined);
      var res = await reqFn('POST', '/api/v1/orders/print-labels', {
        body: {
          orderSns: orderSns,
          ...(shopIdParam ? { shopId: shopIdParam } : {}),
          forceRefresh: Boolean(opts.forceRefresh),
          watermarkText: opts.watermarkText || readSavedWatermarkText(),
          printerName: opts.printerName || null,
          note: opts.note || (opts.isReprint ? 'In lại từ OmiHub' : null),
        },
      });

      if (!res || !res.ok || !res.json || !res.json.success) {
        var msg = (res && res.json && res.json.error && res.json.error.message) || 'Không thể xuất phiếu in A6.';
        if (typeof window.showToast === 'function') window.showToast(esc(msg), 3500);
        return null;
      }

      var data = res.json.data || {};
      var results = Array.isArray(data.results) ? data.results : [];
      var job = data.job || null;
      applyPrintOutcomesToLocalState(results);

      var okCount = results.filter(function (r) { return r && r.ok; }).length;
      if (typeof window.showToast === 'function') {
        window.showToast(
          'Đã chuẩn bị ' + okCount + '/' + results.length + ' tem A6' + (job && job.job_code ? ' (Lô ' + esc(job.job_code) + ')' : ''),
          3200
        );
      }

      if (results.length > 0) {
        openPdfViewer(results, job ? job.job_code : '', {
          mergedPdfUrl: job && job.merged_pdf_url ? job.merged_pdf_url : undefined,
        });
      }

      if (state.open) {
        loadPrintJobs({ silent: true });
      }
      return data;
    } finally {
      state.printing = false;
    }
  }

  function previewOrderLabel(orderSn, shopId) {
    if (!orderSn) return;
    var resolvedShopId = shopId;
    if (!resolvedShopId && window.__OMIHUB_LIVE_STATE__ && Array.isArray(window.__OMIHUB_LIVE_STATE__.orders)) {
      var matched = window.__OMIHUB_LIVE_STATE__.orders.find(function (o) { return o && o.order_sn === orderSn; });
      if (matched && matched.shop_id) resolvedShopId = matched.shop_id;
    }
    openPdfViewer([
      {
        ok: true,
        orderSn: orderSn,
        shopId: resolvedShopId || '',
        source: 'R2_CACHE',
        labelUrl: '/api/v1/orders/' + encodeURIComponent(orderSn) + '/label' + (resolvedShopId ? ('?shop_id=' + encodeURIComponent(resolvedShopId)) : ''),
      },
    ], '');
  }

  function toggleNormalOrderContainers(hidden) {
    if (hasRouterHost()) {
      return;
    }
    var orderView = document.getElementById('view-order-list');
    if (!orderView) return;
    var children = orderView.children;
    for (var i = 0; i < children.length; i++) {
      var el = children[i];
      if (
        !el ||
        el.id === WORKSPACE_ID ||
        el.id === 'shv-returns-workspace' ||
        el.id === 'shv-warehouse-ops-workspace' ||
        el.id === 'order-period-toolbar' ||
        el.id === 'order-period-history-toolbar'
      ) {
        continue;
      }
      if (hidden) {
        if (!el.hasAttribute('data-shv-prev-display')) {
          el.setAttribute('data-shv-prev-display', el.style.display || '');
        }
        el.style.display = 'none';
      } else if (el.hasAttribute('data-shv-prev-display')) {
        el.style.display = el.getAttribute('data-shv-prev-display') || '';
        el.removeAttribute('data-shv-prev-display');
      }
    }
  }

  function getActiveShopFilter() {
    var deskSel = document.getElementById('filter-shop-select');
    if (deskSel && deskSel.value && deskSel.value !== 'all') return deskSel.value;
    return undefined;
  }

  function ensureWorkspaceRoot() {
    var surface = resolveSurface();
    var targetParent = null;
    if (surface === 'mobile') {
      var mobSubBody = document.getElementById('shv-mob-subroute-body');
      var mobHost = document.getElementById('orders-mobile-webapp-host');
      if (mobSubBody) targetParent = mobSubBody;
      else if (mobHost) targetParent = mobHost;
    } else {
      var deskHost = document.getElementById('orders-desktop-workbench-host');
      if (deskHost) targetParent = deskHost;
    }

    if (targetParent) {
      var rootInHost = document.getElementById(WORKSPACE_ID);
      if (!rootInHost || rootInHost.parentNode !== targetParent) {
        targetParent.innerHTML = '';
        rootInHost = document.createElement('section');
        rootInHost.id = WORKSPACE_ID;
        rootInHost.className = 'shv-prn-workspace';
        targetParent.appendChild(rootInHost);
        bindWorkspaceEvents(rootInHost);
      }
      return rootInHost;
    }

    // Legacy standalone fallback (TC-M5S3-03 VM test without router hosts)
    var orderView = document.getElementById('view-order-list');
    if (!orderView) return null;
    var root = document.getElementById(WORKSPACE_ID);
    if (!root) {
      root = document.createElement('section');
      root.id = WORKSPACE_ID;
      root.className = 'shv-prn-workspace';
      root.style.display = 'none';
      var toolbar = document.getElementById('order-period-toolbar') || document.getElementById('order-period-history-toolbar');
      if (toolbar && toolbar.parentNode === orderView) {
        orderView.insertBefore(root, toolbar.nextSibling);
      } else {
        orderView.appendChild(root);
      }
    }
    bindWorkspaceEvents(root);
    return root;
  }

  function formatMoneyVnd(v) {
    var n = Number(v || 0);
    if (!Number.isFinite(n) || n <= 0) return '0 đ';
    return Math.round(n).toLocaleString('vi-VN') + ' đ';
  }

  function renderJobDetailPanelHtml(surface) {
    if (!state.detailOpen) return '';
    var isMob = surface === 'mobile';
    var panelId = isMob ? 'shv-prn-mob-detail-sheet' : 'shv-prn-job-detail-drawer';
    var inner = '';
    if (state.detailLoading) {
      inner = '<div class="shv-ret-empty">Đang tải chi tiết lô in...</div>';
    } else if (state.detailError) {
      inner = '<div class="shv-ret-empty" style="color:#dc2626;">' + esc(state.detailError) + '</div>';
    } else if (state.detailJob) {
      var j = state.detailJob;
      var orders = Array.isArray(j.orders) ? j.orders : [];
      var ordersHtml = orders.map(function (o) {
        var items = Array.isArray(o.items) ? o.items : [];
        var skuRows = items.length > 0
          ? items.map(function (it) {
              return (
                '<div class="shv-prn-detail-sku-line">' +
                  '<span class="shv-prn-detail-sku">' + esc(it.sku || it.itemName) + '</span>' +
                  '<span class="shv-prn-detail-sku-name">' + esc(it.itemName || '') + '</span>' +
                  '<span class="shv-prn-detail-sku-qty">×' + Number(it.quantity || 1) + '</span>' +
                '</div>'
              );
            }).join('')
          : '<div class="shv-ret-muted">Chưa có chi tiết SKU</div>';
        return (
          '<div class="shv-prn-detail-order-card">' +
            '<div class="shv-prn-detail-ord-head">' +
              '<div>' +
                '<strong class="shv-prn-detail-sn">#' + esc(o.orderSn) + '</strong> ' +
                sourceBadgeHtml(o.source || '') +
              '</div>' +
              (o.ok
                ? '<button type="button" class="btn btn-outline btn-sm shv-prn-reprint-one" data-prn-action="view-order-label" data-ordersn="' + esc(o.orderSn) + '" data-shopid="' + esc(o.shopId || '') + '">In lại</button>'
                : '<span class="shv-prn-status is-fail">' + esc(o.error || 'Lỗi in') + '</span>') +
            '</div>' +
            '<div class="shv-prn-detail-ord-meta">' +
              (o.trackingNumber ? ('MVĐ: <strong>' + esc(o.trackingNumber) + '</strong>') : 'Chưa có MVĐ') +
              (o.shippingCarrier ? (' · ' + esc(o.shippingCarrier)) : '') +
              (o.buyerName ? (' · Khách: ' + esc(o.buyerName)) : '') +
              (o.totalAmount > 0 ? (' · ' + esc(formatMoneyVnd(o.totalAmount))) : '') +
            '</div>' +
            '<div class="shv-prn-detail-skus">' + skuRows + '</div>' +
          '</div>'
        );
      }).join('');

      inner =
        '<div class="shv-prn-detail-summary">' +
          '<div class="shv-prn-detail-sum-row">' +
            '<span>Mã lô: <strong>' + esc(j.job_code) + '</strong></span>' +
            jobStatusBadgeHtml(j.status) +
          '</div>' +
          '<div class="shv-prn-detail-sum-meta">' +
            'Thời gian: ' + esc(formatTimeVn(j.created_at)) +
            ' · Nhân viên: ' + esc(j.operator_id || 'operator') +
            ' · ' + Number(j.success_count || 0) + '/' + Number(j.total_orders || 0) + ' đơn đạt' +
          '</div>' +
          (j.note ? '<div class="shv-prn-detail-note">Ghi chú: ' + esc(j.note) + '</div>' : '') +
        '</div>' +
        '<div class="shv-prn-detail-orders-list">' + ordersHtml + '</div>' +
        '<div class="shv-prn-detail-footer">' +
          '<button type="button" class="btn btn-primary" data-prn-action="reprint-detail-job" data-jobcode="' + esc(j.job_code) + '">' + SVG.printer + ' <span>In lại cả lô (A6)</span></button>' +
          '<button type="button" class="btn btn-outline" data-prn-action="close-detail">Đóng</button>' +
        '</div>';
    }

    if (isMob) {
      return (
        '<div id="' + panelId + '" class="shv-fin-sheet-backdrop is-open">' +
          '<div class="shv-fin-sheet-panel shv-prn-mob-sheet-panel">' +
            '<div class="shv-fin-sheet-head">' +
              '<strong>Chi tiết lô in phiếu</strong>' +
              '<button type="button" class="r35-btn r35-btn-sm" data-prn-action="close-detail" aria-label="Đóng">' + SVG.close + ' Đóng</button>' +
            '</div>' +
            '<div class="shv-fin-sheet-body shv-prn-mob-sheet-body">' + inner + '</div>' +
          '</div>' +
        '</div>'
      );
    }

    return (
      '<aside id="' + panelId + '" class="shv-prn-detail-drawer" aria-label="Chi tiết lô in">' +
        '<div class="shv-prn-drawer-backdrop" data-prn-action="close-detail"></div>' +
        '<div class="shv-prn-drawer-panel">' +
          '<div class="shv-prn-drawer-head">' +
            '<div>' +
              '<div class="shv-prn-drawer-title">Chi tiết lô in phiếu (A6)</div>' +
              '<div class="shv-prn-drawer-sub">Xem từng đơn hàng, SKU sản phẩm và in lại phiếu khi cần.</div>' +
            '</div>' +
            '<button type="button" class="modal-close-btn" data-prn-action="close-detail" aria-label="Đóng">' + SVG.close + '</button>' +
          '</div>' +
          '<div class="shv-prn-drawer-body">' + inner + '</div>' +
        '</div>' +
      '</aside>'
    );
  }

  function renderJobsBody(surface) {
    if (state.loading && state.jobs.length === 0) {
      return '<div class="shv-ret-empty">Đang tải lịch sử các lượt in tem A6...</div>';
    }
    if (!state.schemaReady) {
      return '<div class="shv-ret-empty">Dữ liệu lịch sử in đơn đang được khởi tạo.</div>';
    }
    if (state.jobs.length === 0) {
      return '<div class="shv-ret-empty">Chưa có lượt in phiếu nào khớp bộ lọc. Hãy chọn đơn và bấm "In phiếu sàn (A6)" để tạo lô in đầu tiên.</div>';
    }

    if (surface === 'mobile') {
      // Strictly 0 <table> tags on Mobile surface
      var mobCards = state.jobs.map(function (job) {
        var orders = Array.isArray(job.orders) ? job.orders : [];
        var chips = orders.slice(0, 4).map(function (o) {
          return '<button type="button" class="shv-prn-order-chip" data-prn-action="view-order-label" data-ordersn="' + esc(o.orderSn) + '" data-shopid="' + esc(o.shopId || '') + '">#' + esc(o.orderSn) + '</button>';
        }).join('');
        return (
          '<div class="shv-ret-mob-card">' +
            '<div class="shv-ret-mob-head">' +
              '<strong style="font-family:monospace; color:var(--primary);">' + esc(job.job_code) + '</strong>' +
              '<span style="font-size:11px; color:#64748b;">' + esc(formatTimeVn(job.created_at)) + '</span>' +
            '</div>' +
            '<div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap; margin:4px 0;">' +
              jobStatusBadgeHtml(job.status) +
              '<span style="font-size:12px; font-weight:700;">' + Number(job.success_count || 0) + '/' + Number(job.total_orders || 0) + ' đơn</span>' +
            '</div>' +
            (job.source_summary ? '<div class="shv-ret-muted" style="margin-bottom:4px;">' + esc(formatSourceSummaryHuman(job.source_summary)) + '</div>' : '') +
            '<div class="shv-prn-order-chips" style="margin:6px 0;">' + chips + (orders.length > 4 ? '<span class="shv-prn-more-txt">+' + (orders.length - 4) + '</span>' : '') + '</div>' +
            '<div class="shv-ret-mob-foot" style="gap:8px;">' +
              '<button type="button" class="r35-btn" style="flex:1;" data-prn-action="open-detail" data-jobcode="' + esc(job.job_code) + '">' + SVG.eye + ' <span>Chi tiết</span></button>' +
              '<button type="button" class="r35-btn r35-btn-primary shv-ret-mob-confirm" style="flex:1;" data-prn-action="reprint-job" data-jobid="' + esc(job.id) + '">' + (Number(job.success_count || 0) >= 2 ? ('In cả lô (' + Number(job.success_count) + ')') : 'Xem &amp; In lại') + '</button>' +
            '</div>' +
          '</div>'
        );
      }).join('');
      return '<div class="shv-ret-mob-cards">' + mobCards + '</div>';
    }

    var deskRows = state.jobs.map(function (job) {
      var orders = Array.isArray(job.orders) ? job.orders : [];
      var chips = orders.slice(0, 6).map(function (o) {
        return (
          '<button type="button" class="shv-prn-order-chip' + (o.ok === false ? ' is-fail' : '') + '" data-prn-action="view-order-label" data-ordersn="' + esc(o.orderSn) + '" data-shopid="' + esc(o.shopId || '') + '">' +
            '#' + esc(o.orderSn) +
          '</button>'
        );
      }).join('');
      var moreHtml = orders.length > 6 ? '<span class="shv-prn-more-txt">+' + (orders.length - 6) + ' đơn</span>' : '';

      return (
        '<tr>' +
          '<td>' +
            '<div style="font-weight:700; font-family:monospace; color:var(--primary);">' + esc(job.job_code) + '</div>' +
            '<div style="font-size:11px; color:#64748b; margin-top:2px;">' + esc(formatTimeVn(job.created_at)) + '</div>' +
          '</td>' +
          '<td>' +
            jobStatusBadgeHtml(job.status) +
            '<div style="font-size:11.5px; color:#334155; font-weight:600; margin-top:4px;">' + Number(job.success_count || 0) + '/' + Number(job.total_orders || 0) + ' đơn thành công</div>' +
          '</td>' +
          '<td>' +
            '<div class="shv-prn-order-chips">' + chips + moreHtml + '</div>' +
            (job.source_summary ? '<div style="font-size:11px; color:#64748b; margin-top:4px;">' + esc(formatSourceSummaryHuman(job.source_summary)) + '</div>' : '') +
          '</td>' +
          '<td>' +
            '<div style="font-size:12px; font-weight:600; color:#0f172a;">' + esc(job.operator_id || 'operator') + '</div>' +
            (job.note ? '<div style="font-size:11px; color:#64748b; margin-top:2px;">' + esc(job.note) + '</div>' : '') +
          '</td>' +
          '<td style="text-align:right;">' +
            '<div style="display:flex; gap:6px; justify-content:flex-end; flex-wrap:wrap;">' +
              '<button type="button" class="btn btn-outline" style="padding:5px 10px; font-size:12px; font-weight:600;" data-prn-action="open-detail" data-jobcode="' + esc(job.job_code) + '">Chi tiết lô</button>' +
              '<button type="button" class="btn btn-outline" style="padding:5px 10px; font-size:12px; font-weight:700;" data-prn-action="reprint-job" data-jobid="' + esc(job.id) + '">' + (Number(job.success_count || 0) >= 2 ? ('In cả lô (' + Number(job.success_count) + ' đơn)') : 'Xem / In lại lô') + '</button>' +
            '</div>' +
          '</td>' +
        '</tr>'
      );
    }).join('');

    return (
      '<div class="card shv-ret-desk-card">' +
        '<table class="data-table shv-ret-table">' +
          '<thead>' +
            '<tr>' +
              '<th>Mã lô &amp; Thời gian</th>' +
              '<th>Kết quả in</th>' +
              '<th>Danh sách đơn &amp; Loại phiếu</th>' +
              '<th>Nhân viên &amp; Ghi chú</th>' +
              '<th style="text-align:right;">Thao tác</th>' +
            '</tr>' +
          '</thead>' +
          '<tbody>' + deskRows + '</tbody>' +
        '</table>' +
      '</div>'
    );
  }

  function renderWorkspace() {
    var root = ensureWorkspaceRoot();
    if (!root) return;
    if (!state.open) {
      root.style.display = 'none';
      return;
    }
    root.style.display = 'block';
    var surface = resolveSurface();

    var existingResults = document.getElementById('shv-prn-results-wrap');
    var detailSlot = document.getElementById('shv-prn-detail-slot');
    if (existingResults && document.getElementById('shv-prn-search-input')) {
      existingResults.innerHTML = renderJobsBody(surface);
      if (detailSlot) detailSlot.innerHTML = renderJobDetailPanelHtml(surface);
      return;
    }

    if (surface === 'mobile') {
      root.innerHTML =
        '<div class="shv-ret-mob-topbar">' +
          '<div class="shv-ret-mob-title">Lịch sử in đơn (Khổ A6)</div>' +
          '<div class="shv-ret-mob-top-actions">' +
            '<button type="button" class="r35-btn r35-btn-sm" data-prn-action="export-csv">Xuất Excel</button>' +
            '<button type="button" class="r35-btn r35-btn-sm r35-btn-primary" data-prn-action="refresh">Làm mới</button>' +
          '</div>' +
        '</div>' +
        '<div class="shv-mob-toolbar-bar shv-ret-mob-search-row">' +
          '<input type="search" id="shv-prn-search-input" class="shv-mob-search-inp" style="padding-left:12px;" placeholder="Tìm mã lô IN-, mã đơn, nhân viên..." value="' + esc(state.search) + '" />' +
        '</div>' +
        '<div id="shv-prn-results-wrap">' + renderJobsBody('mobile') + '</div>' +
        '<div id="shv-prn-detail-slot">' + renderJobDetailPanelHtml('mobile') + '</div>';
      return;
    }

    root.innerHTML =
      '<div class="shv-ret-header">' +
        '<div>' +
          '<h3 style="margin:0; font-size:16px; color:#0f172a;">Lịch sử in đơn (Khổ A6)</h3>' +
          '<div style="font-size:12px; color:#64748b; margin-top:2px;">Theo dõi lịch sử các lô in phiếu giao hàng A6; bấm từng mã đơn hoặc Chi tiết lô để xem SKU và in lại.</div>' +
        '</div>' +
        '<div style="display:flex; gap:8px; flex-wrap:wrap;">' +
          '<button type="button" class="btn btn-outline" data-prn-action="export-csv">Xuất Excel</button>' +
          '<button type="button" class="btn btn-primary" data-prn-action="refresh">Làm mới</button>' +
          '<button type="button" class="btn btn-outline" data-prn-action="close">Quay lại đơn hàng</button>' +
        '</div>' +
      '</div>' +
      '<div class="card shv-ret-toolbar">' +
        '<input type="search" id="shv-prn-search-input" class="search-input" placeholder="Tìm mã lô IN-, mã đơn hàng, nhân viên..." value="' + esc(state.search) + '" />' +
      '</div>' +
      '<div id="shv-prn-results-wrap">' + renderJobsBody('desktop') + '</div>' +
      '<div id="shv-prn-detail-slot">' + renderJobDetailPanelHtml('desktop') + '</div>';
  }

  async function openJobDetailDrawer(jobCode) {
    var cleanCode = String(jobCode || '').trim();
    if (!cleanCode) return;
    var reqFn = requester();
    if (!reqFn) return;
    state.detailOpen = true;
    state.detailLoading = true;
    state.detailError = '';
    state.detailJob = null;
    renderWorkspace();
    try {
      var res = await reqFn('GET', '/api/v1/orders/print-jobs/' + encodeURIComponent(cleanCode));
      if (!res || !res.ok || !res.json || !res.json.success || !res.json.data) {
        state.detailError = (res && res.json && res.json.error && res.json.error.message) || 'Không tải được chi tiết lô in.';
      } else {
        state.detailJob = res.json.data;
      }
    } catch (err) {
      state.detailError = (err && err.message) || 'Không tải được chi tiết lô in.';
    } finally {
      state.detailLoading = false;
      renderWorkspace();
    }
  }

  function closeJobDetailDrawer() {
    state.detailOpen = false;
    state.detailLoading = false;
    state.detailError = '';
    renderWorkspace();
  }

  async function loadPrintJobs(options) {
    var opts = options || {};
    var reqFn = requester();
    if (!reqFn) return;
    if (!opts.silent) {
      state.loading = true;
      renderWorkspace();
    }
    try {
      var shopFilter = getActiveShopFilter();
      var res = await reqFn('GET', '/api/v1/orders/print-jobs', {
        query: {
          limit: 30,
          ...(shopFilter ? { shop_id: shopFilter } : {}),
          ...(state.search ? { search: state.search } : {}),
        },
      });
      if (res && res.ok && res.json && res.json.success && res.json.data) {
        state.jobs = Array.isArray(res.json.data.jobs) ? res.json.data.jobs : [];
        state.schemaReady = res.json.data.schemaReady !== false;
      }
    } finally {
      state.loading = false;
      renderWorkspace();
    }
  }

  function bindWorkspaceEvents(root) {
    if (!root || root.__shvPrnBound) return;
    root.__shvPrnBound = true;
    root.addEventListener('click', function (ev) {
      var btn = ev.target && typeof ev.target.closest === 'function' ? ev.target.closest('[data-prn-action]') : null;
      if (!btn) return;
      var action = btn.getAttribute('data-prn-action');
      if (action === 'close') {
        if (hasRouterHost() && typeof window.switchOrderSubRoute === 'function') {
          window.switchOrderSubRoute('orders');
        } else {
          closePrintHistoryWorkspace();
        }
      } else if (action === 'refresh') {
        loadPrintJobs();
      } else if (action === 'export-csv') {
        exportPrintJobsCsv();
      } else if (action === 'open-detail') {
        openJobDetailDrawer(btn.getAttribute('data-jobcode') || '');
      } else if (action === 'close-detail') {
        closeJobDetailDrawer();
      } else if (action === 'reprint-detail-job') {
        var detailCode = btn.getAttribute('data-jobcode') || '';
        var matchedByCode = state.jobs.find(function (j) { return j.job_code === detailCode; }) || state.detailJob;
        if (matchedByCode && Array.isArray(matchedByCode.orders) && matchedByCode.orders.length > 0) {
          openPdfViewer(
            matchedByCode.orders.map(function (o) {
              return {
                ok: o.ok !== false,
                orderSn: o.orderSn,
                shopId: o.shopId || '',
                source: o.source || 'R2_CACHE',
                error: o.error,
                labelUrl: '/api/v1/orders/' + encodeURIComponent(o.orderSn) + '/label' + (o.shopId ? ('?shop_id=' + encodeURIComponent(o.shopId)) : ''),
              };
            }),
            matchedByCode.job_code,
            {
              mergedPdfUrl: matchedByCode.merged_pdf_url || ('/api/v1/orders/print-jobs/' + encodeURIComponent(matchedByCode.job_code) + '/pdf'),
            }
          );
        }
      } else if (action === 'view-order-label') {
        var orderSn = btn.getAttribute('data-ordersn') || '';
        var shopId = btn.getAttribute('data-shopid') || '';
        if (orderSn) previewOrderLabel(orderSn, shopId);
      } else if (action === 'reprint-job') {
        var jobId = btn.getAttribute('data-jobid') || '';
        var matchedJob = state.jobs.find(function (j) { return j.id === jobId; });
        if (matchedJob && Array.isArray(matchedJob.orders) && matchedJob.orders.length > 0) {
          var viewerItems = matchedJob.orders.map(function (o) {
            return {
              ok: o.ok !== false,
              orderSn: o.orderSn,
              shopId: o.shopId || '',
              source: o.source || 'R2_CACHE',
              error: o.error,
              labelUrl: '/api/v1/orders/' + encodeURIComponent(o.orderSn) + '/label' + (o.shopId ? ('?shop_id=' + encodeURIComponent(o.shopId)) : ''),
            };
          });
          openPdfViewer(viewerItems, matchedJob.job_code, {
            mergedPdfUrl: matchedJob.merged_pdf_url || (matchedJob.job_code ? ('/api/v1/orders/print-jobs/' + encodeURIComponent(matchedJob.job_code) + '/pdf') : undefined),
          });
        }
      }
    });
    root.addEventListener('input', function (ev) {
      if (ev.target && ev.target.id === 'shv-prn-search-input') {
        state.search = String(ev.target.value || '').trim();
        if (searchDebounceTimer) clearTimeout(searchDebounceTimer);
        searchDebounceTimer = setTimeout(function () {
          loadPrintJobs({ silent: true });
        }, 250);
      }
    });
  }

  function openPrintHistoryWorkspace(opts) {
    if (window.OmiHubReturnsManager && typeof window.OmiHubReturnsManager.isReturnsWorkspaceOpen === 'function' && window.OmiHubReturnsManager.isReturnsWorkspaceOpen()) {
      window.OmiHubReturnsManager.closeReturnsWorkspace();
    }
    if (window.OmiHubWarehouseOps && typeof window.OmiHubWarehouseOps.isWarehouseWorkspaceOpen === 'function' && window.OmiHubWarehouseOps.isWarehouseWorkspaceOpen()) {
      window.OmiHubWarehouseOps.closeWarehouseWorkspace();
    }
    state.surfaceOverride = opts && opts.surface ? opts.surface : null;
    state.open = true;
    state.detailOpen = false;
    toggleNormalOrderContainers(true);
    ensureWorkspaceRoot();
    var btn = document.getElementById('btn-period-print-history');
    if (btn) btn.classList.add('active');
    return loadPrintJobs();
  }

  function closePrintHistoryWorkspace() {
    if (!state.open) return;
    state.open = false;
    state.surfaceOverride = null;
    state.detailOpen = false;
    toggleNormalOrderContainers(false);
    renderWorkspace();
    var btn = document.getElementById('btn-period-print-history');
    if (btn) btn.classList.remove('active');
    if (!hasRouterHost() && window.OmiHubOrdersMobile && typeof window.OmiHubOrdersMobile.sync === 'function') {
      window.OmiHubOrdersMobile.sync();
    }
  }

  function normalizeChannelLabel(ch) {
    var lower = String(ch || '').trim().toLowerCase();
    if (lower === 'shopee') return 'Shopee';
    if (lower === 'lazada') return 'Lazada';
    if (lower === 'tiktok') return 'TikTok';
    if (lower === 'manual') return 'Đơn thủ công';
    return lower ? lower.toUpperCase() : 'Kênh khác';
  }

  function buildOrderGroupKeys(order) {
    var ch = String((order && order.channel) || 'other').trim().toLowerCase() || 'other';
    var carrier = String((order && order.shipping_carrier) || 'Chưa rõ ĐVVC').trim() || 'Chưa rõ ĐVVC';
    return {
      ch: ch,
      chLabel: normalizeChannelLabel(ch),
      carrier: carrier,
      groupKey: ch + '::' + carrier,
    };
  }

  function resetModalGroupSelection() {
    state.modalExcludedGroups.clear();
  }

  function getModalCheckedPrintableOrders(printableOrders) {
    var list = Array.isArray(printableOrders) ? printableOrders : [];
    return list.filter(function (o) {
      var keys = buildOrderGroupKeys(o);
      return !state.modalExcludedGroups.has(keys.groupKey);
    });
  }

  function renderPrintModalTree(allSelectedOrders, activeTab, printableOrders, hooks) {
    var treeEl = document.getElementById('print-modal-channel-tree');
    var previewEl = document.getElementById('print-modal-order-preview');
    var list = Array.isArray(printableOrders) ? printableOrders : [];

    var channelMap = new Map();
    for (var i = 0; i < list.length; i++) {
      var ord = list[i];
      var k = buildOrderGroupKeys(ord);
      if (!channelMap.has(k.ch)) {
        channelMap.set(k.ch, { ch: k.ch, label: k.chLabel, total: 0, carriers: new Map() });
      }
      var chObj = channelMap.get(k.ch);
      chObj.total += 1;
      if (!chObj.carriers.has(k.carrier)) {
        chObj.carriers.set(k.carrier, { carrier: k.carrier, groupKey: k.groupKey, count: 0 });
      }
      chObj.carriers.get(k.carrier).count += 1;
    }

    if (treeEl) {
      if (!treeEl.__shvTreeBound) {
        treeEl.__shvTreeBound = true;
        treeEl.addEventListener('change', function (ev) {
          var target = ev.target;
          if (!target || target.tagName !== 'INPUT') return;
          var chAttr = target.getAttribute('data-prn-ch');
          var gkAttr = target.getAttribute('data-prn-gk');
          var checked = Boolean(target.checked);
          if (gkAttr) {
            if (checked) state.modalExcludedGroups.delete(gkAttr);
            else state.modalExcludedGroups.add(gkAttr);
          } else if (chAttr) {
            treeEl.querySelectorAll('input[data-prn-gk]').forEach(function (cb) {
              if (cb.getAttribute('data-prn-parent-ch') !== chAttr) return;
              var gk = cb.getAttribute('data-prn-gk');
              if (!gk) return;
              if (checked) state.modalExcludedGroups.delete(gk);
              else state.modalExcludedGroups.add(gk);
            });
          }
          if (typeof window.refreshPrintModalSummary === 'function') {
            window.refreshPrintModalSummary();
          }
        });
      }

      if (list.length === 0) {
        treeEl.innerHTML =
          '<div style="font-size:12px; color:#64748b; padding:14px; text-align:center;">' +
            'Không có đơn hàng đủ điều kiện trong tab này.' +
          '</div>';
      } else {
        var treeHtml = '';
        channelMap.forEach(function (chObj) {
          var carriers = Array.from(chObj.carriers.values());
          var allChecked = carriers.every(function (c) { return !state.modalExcludedGroups.has(c.groupKey); });
          var someChecked = carriers.some(function (c) { return !state.modalExcludedGroups.has(c.groupKey); });
          var childrenHtml = carriers.map(function (c) {
            var isChecked = !state.modalExcludedGroups.has(c.groupKey);
            return (
              '<label class="shv-prn-tree-carrier">' +
                '<input type="checkbox" data-prn-gk="' + esc(c.groupKey) + '" data-prn-parent-ch="' + esc(chObj.ch) + '"' + (isChecked ? ' checked' : '') + ' />' +
                '<span class="shv-prn-tree-name">' + esc(c.carrier) + '</span>' +
                '<span class="shv-prn-tree-cnt">[' + c.count + ']</span>' +
              '</label>'
            );
          }).join('');

          treeHtml +=
            '<div class="shv-prn-tree-group">' +
              '<label class="shv-prn-tree-channel">' +
                '<input type="checkbox" data-prn-ch="' + esc(chObj.ch) + '"' + (allChecked ? ' checked' : '') + ' />' +
                '<span class="shv-prn-tree-ch-label">' + esc(chObj.label) + '</span>' +
                '<span class="shv-prn-tree-cnt">[' + chObj.total + ']</span>' +
              '</label>' +
              '<div class="shv-prn-tree-children">' + childrenHtml + '</div>' +
            '</div>';
        });
        treeEl.innerHTML =
          '<div class="shv-prn-tree-title">Chọn sàn &amp; ĐVVC muốn in</div>' +
          treeHtml;
        var chInputs = treeEl.querySelectorAll('input[data-prn-ch]');
        channelMap.forEach(function (chObj) {
          var carriers = Array.from(chObj.carriers.values());
          var checkedCount = carriers.filter(function (c) { return !state.modalExcludedGroups.has(c.groupKey); }).length;
          chInputs.forEach(function (chInput) {
            if (chInput.getAttribute('data-prn-ch') === chObj.ch) {
              chInput.indeterminate = checkedCount > 0 && checkedCount < carriers.length;
            }
          });
        });
      }
    }

    var activeOrders = getModalCheckedPrintableOrders(list);
    if (previewEl) {
      if (activeOrders.length === 0) {
        previewEl.innerHTML = '<div style="font-size:12px; color:#64748b;">Chưa tick nhóm vận chuyển nào.</div>';
      } else {
        var slice = activeOrders.slice(0, 12);
        previewEl.innerHTML =
          '<div class="shv-prn-preview-head">Danh sách gộp 1 file PDF (' + activeOrders.length + ' đơn):</div>' +
          '<div class="shv-prn-preview-list">' +
            slice.map(function (o) {
              return '<span class="shv-prn-preview-chip">#' + esc(o.order_sn) + ' · ' + esc(o.shipping_carrier || 'A6') + '</span>';
            }).join('') +
            (activeOrders.length > 12 ? '<span class="shv-prn-more-txt">+' + (activeOrders.length - 12) + ' đơn nữa</span>' : '') +
          '</div>';
      }
    }

    if (hooks && typeof hooks.onCountUpdate === 'function') {
      hooks.onCountUpdate(activeOrders);
    }
    return { activeCount: activeOrders.length, activeOrders: activeOrders };
  }

  function sanitizeCsvCell(v) {
    var s = String(v === undefined || v === null ? '' : v);
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
    return '"' + s.replace(/"/g, '""') + '"';
  }

  function buildPrintJobsCsvContent(jobsList) {
    var list = Array.isArray(jobsList) ? jobsList : state.jobs;
    var headers = ['Mã lô in', 'Thời gian (VN)', 'Trạng thái', 'Thành công', 'Tổng đơn', 'Danh sách mã đơn', 'Loại phiếu in', 'Nhân viên', 'Ghi chú'];
    var rows = [headers.map(sanitizeCsvCell).join(',')];
    for (var i = 0; i < list.length; i++) {
      var job = list[i] || {};
      var ordSns = (Array.isArray(job.orders) ? job.orders : []).map(function (o) { return o && o.orderSn ? o.orderSn : ''; }).filter(Boolean).join('; ');
      rows.push([
        job.job_code || job.id || '',
        formatTimeVn(job.created_at),
        job.status || '',
        Number(job.success_count || 0),
        Number(job.total_orders || 0),
        ordSns,
        formatSourceSummaryHuman(job.source_summary || ''),
        job.operator_id || '',
        job.note || '',
      ].map(sanitizeCsvCell).join(','));
    }
    return '\uFEFF' + rows.join('\r\n');
  }

  function exportPrintJobsCsv() {
    var jobs = Array.isArray(state.jobs) ? state.jobs : [];
    if (jobs.length === 0) {
      if (typeof window.showToast === 'function') window.showToast('Chưa có lịch sử in đơn để xuất Excel.', 2400);
      return '';
    }
    var csv = buildPrintJobsCsvContent(jobs);
    if (typeof Blob !== 'undefined' && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function' && document && document.body && typeof document.createElement === 'function') {
      var blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
      var dlUrl = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = dlUrl;
      a.download = 'lich-su-in-don-' + new Date().toISOString().slice(0, 10) + '.csv';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(function () { try { URL.revokeObjectURL(dlUrl); } catch (_) {} }, 1000);
    }
    if (typeof window.showToast === 'function') window.showToast('Đã xuất file Excel lịch sử in đơn (' + jobs.length + ' lô).', 2500);
    return csv;
  }

  window.OmiHubPrintManager = {
    hasOrderPrinted: hasOrderPrinted,
    getOrderPrintCount: getOrderPrintCount,
    executeBatchPrint: executeBatchPrint,
    previewOrderLabel: previewOrderLabel,
    openPdfViewer: openPdfViewer,
    openPrintHistoryWorkspace: openPrintHistoryWorkspace,
    closePrintHistoryWorkspace: closePrintHistoryWorkspace,
    openJobDetailDrawer: openJobDetailDrawer,
    closeJobDetailDrawer: closeJobDetailDrawer,
    exportPrintJobsCsv: exportPrintJobsCsv,
    buildPrintJobsCsvContent: buildPrintJobsCsvContent,
    isPrintHistoryOpen: function () { return state.open; },
    resetModalGroupSelection: resetModalGroupSelection,
    getModalCheckedPrintableOrders: getModalCheckedPrintableOrders,
    renderPrintModalTree: renderPrintModalTree,
  };
})(window, document);
