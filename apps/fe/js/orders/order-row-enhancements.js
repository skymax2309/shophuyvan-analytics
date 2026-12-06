/**
 * OmiHub ERP — Order Row Enhancements (R39 M5 Slice 1)
 * Shared Desktop + Mobile helpers for:
 * 1) Marketplace ship_by_date deadline formatting & urgency badges
 * 2) One-click copy chips (order_sn, SKU, tracking_number)
 * 3) Internal operator notes (modal + PATCH /api/v1/orders/:orderSn/note)
 * 4) Expanded order filter predicates (1 item vs 2+ items, deadline, SKU, VN hour slot)
 */
(function (window, document) {
  'use strict';

  var NOTE_MODAL_ID = 'modal-order-internal-note';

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

  function toVnDateParts(epochMs) {
    var ms = Number(epochMs);
    if (!Number.isFinite(ms) || ms <= 0) return null;
    var shifted = new Date(Math.trunc(ms) + 7 * 3600 * 1000);
    if (Number.isNaN(shifted.getTime())) return null;
    var pad = function (n) { return n < 10 ? '0' + n : String(n); };
    return {
      year: shifted.getUTCFullYear(),
      month: shifted.getUTCMonth() + 1,
      day: shifted.getUTCDate(),
      hour: shifted.getUTCHours(),
      minute: shifted.getUTCMinutes(),
      ymd: shifted.getUTCFullYear() + '-' + pad(shifted.getUTCMonth() + 1) + '-' + pad(shifted.getUTCDate()),
      hmDm: pad(shifted.getUTCHours()) + ':' + pad(shifted.getUTCMinutes()) + ' ' + pad(shifted.getUTCDate()) + '/' + pad(shifted.getUTCMonth() + 1),
    };
  }

  function evaluateShipByDeadline(order, cls, referenceNowMs) {
    var deadlineMs = Number(order && order.ship_by_date);
    if (!Number.isFinite(deadlineMs) || deadlineMs <= 0) {
      return { hasDeadline: false, state: 'none', deadlineMs: 0, remainingMs: null, dateLabel: '', badgeText: '', toneClass: '' };
    }
    var parts = toVnDateParts(deadlineMs);
    if (!parts) {
      return { hasDeadline: false, state: 'none', deadlineMs: 0, remainingMs: null, dateLabel: '', badgeText: '', toneClass: '' };
    }
    var nowMs = Number.isFinite(Number(referenceNowMs)) ? Number(referenceNowMs) : Date.now();
    var mainStatus = cls && cls.mainStatus ? String(cls.mainStatus) : '';
    var isPendingFulfillment = mainStatus === 'cho-lay-hang';
    var diffMs = deadlineMs - nowMs;

    if (!isPendingFulfillment) {
      return {
        hasDeadline: true,
        state: 'non_pending',
        deadlineMs: deadlineMs,
        remainingMs: diffMs,
        dateLabel: parts.hmDm,
        badgeText: '',
        toneClass: 'is-muted',
      };
    }

    if (diffMs <= 0) {
      var overdueHours = Math.max(1, Math.floor(Math.abs(diffMs) / 3600000));
      var overdueText = overdueHours >= 24
        ? ('Quá hạn ' + Math.floor(overdueHours / 24) + ' ngày')
        : ('Quá hạn ' + overdueHours + ' giờ');
      return {
        hasDeadline: true,
        state: 'overdue',
        deadlineMs: deadlineMs,
        remainingMs: diffMs,
        dateLabel: parts.hmDm,
        badgeText: overdueText,
        toneClass: 'is-overdue',
      };
    }

    var remMinutes = Math.max(1, Math.ceil(diffMs / 60000));
    var remHours = Math.floor(diffMs / 3600000);
    if (diffMs <= 6 * 3600000) {
      var urgentLabel = remHours >= 1 ? ('Còn ' + remHours + ' giờ') : ('Còn ' + remMinutes + ' phút');
      return {
        hasDeadline: true,
        state: 'due_6h',
        deadlineMs: deadlineMs,
        remainingMs: diffMs,
        dateLabel: parts.hmDm,
        badgeText: urgentLabel,
        toneClass: 'is-urgent',
      };
    }
    if (diffMs <= 24 * 3600000) {
      return {
        hasDeadline: true,
        state: 'due_today',
        deadlineMs: deadlineMs,
        remainingMs: diffMs,
        dateLabel: parts.hmDm,
        badgeText: 'Còn ' + remHours + ' giờ',
        toneClass: 'is-soon',
      };
    }
    var remDays = Math.max(1, Math.floor(diffMs / (24 * 3600000)));
    return {
      hasDeadline: true,
      state: 'future',
      deadlineMs: deadlineMs,
      remainingMs: diffMs,
      dateLabel: parts.hmDm,
      badgeText: 'Còn ' + remDays + ' ngày',
      toneClass: 'is-normal',
    };
  }

  function renderDeadlineHtml(order, cls, referenceNowMs) {
    var info = evaluateShipByDeadline(order, cls, referenceNowMs);
    if (!info.hasDeadline) return '';
    return (
      '<div class="shv-deadline-row">' +
        '<span class="shv-deadline-date">Hạn giao: ' + esc(info.dateLabel) + '</span>' +
        (info.badgeText ? ' <span class="shv-deadline-badge ' + esc(info.toneClass) + '">' + esc(info.badgeText) + '</span>' : '') +
      '</div>'
    );
  }

  function renderCopyButtonHtml(value, label) {
    var cleanVal = value === undefined || value === null ? '' : String(value).trim();
    if (!cleanVal || cleanVal === 'N/A') return '';
    var cleanLabel = label ? String(label).trim() : 'mã';
    return (
      '<button type="button" class="shv-copy-btn" data-shv-copy="' + esc(cleanVal) + '" data-shv-copy-label="' + esc(cleanLabel) + '" title="Sao chép ' + esc(cleanLabel) + '" aria-label="Sao chép ' + esc(cleanLabel) + '">' +
        '<svg width="11" height="11" viewBox="0 0 16 16" fill="none" aria-hidden="true"><rect x="5" y="5" width="9" height="9" rx="1.5" stroke="currentColor" stroke-width="1.4"/><path d="M3 11V3.5A1.5 1.5 0 0 1 4.5 2H11" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>' +
        '<span>Copy</span>' +
      '</button>'
    );
  }

  function copyText(value, label) {
    var clean = String(value || '').trim();
    if (!clean) return;
    var okToast = function () {
      if (typeof window.showToast === 'function') {
        window.showToast('Đã sao chép ' + esc(label || 'mã') + ': ' + esc(clean), 2000);
      }
    };
    if (navigator && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      navigator.clipboard.writeText(clean).then(okToast).catch(function () {
        fallbackCopy(clean);
        okToast();
      });
      return;
    }
    fallbackCopy(clean);
    okToast();
  }

  function fallbackCopy(text) {
    if (!document || !document.body || typeof document.createElement !== 'function') return;
    var ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.left = '-9999px';
    document.body.appendChild(ta);
    ta.select();
    try {
      if (typeof document.execCommand === 'function') document.execCommand('copy');
    } catch (_) {}
    if (typeof document.body.removeChild === 'function') document.body.removeChild(ta);
  }

  function renderInternalNoteHtml(order, mode) {
    var sn = order && (order.order_sn || order.id) ? String(order.order_sn || order.id).trim() : '';
    if (!sn) return '';
    var noteText = order && typeof order.internal_note === 'string' ? order.internal_note.trim() : '';
    var btnLabel = noteText ? 'Sửa ghi chú' : 'Ghi chú';
    var notePill = noteText
      ? '<div class="shv-order-note-pill" title="' + esc(noteText) + '">Ghi chú: ' + esc(noteText) + '</div>'
      : '';
    var btnClass = mode === 'mobile' ? 'r35-btn r35-btn-sm shv-order-note-btn' : 'shv-order-note-btn';
    var btnHtml = '<button type="button" class="' + btnClass + '" data-shv-note-order="' + esc(sn) + '">' + esc(btnLabel) + '</button>';
    if (mode === 'mobile') {
      return notePill;
    }
    return '<div class="shv-order-note-wrap">' + notePill + btnHtml + '</div>';
  }

  function ensureNoteModalMounted() {
    if (!document || !document.body || typeof document.createElement !== 'function') return null;
    var existing = document.getElementById(NOTE_MODAL_ID);
    if (existing) return existing;
    var wrap = document.createElement('div');
    wrap.id = NOTE_MODAL_ID;
    wrap.className = 'modal-backdrop';
    wrap.innerHTML =
      '<div class="modal-box" style="max-width:460px;">' +
        '<div class="modal-header" style="border-bottom:1px solid #f1f5f9; padding:14px 20px;">' +
          '<div style="font-weight:700; font-size:15px; color:#0f172a;">Ghi chú nội bộ đơn <span id="shv-note-modal-ordersn" style="color:var(--primary); font-family:monospace;"></span></div>' +
          '<button type="button" class="modal-close-btn" id="shv-note-modal-close" aria-label="Đóng"><svg width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg></button>' +
        '</div>' +
        '<div class="modal-body" style="padding:16px 20px;">' +
          '<label for="shv-order-internal-note-input" style="display:block; font-size:12px; font-weight:600; color:#475569; margin-bottom:6px;">Nội dung dặn dò kho / CSKH (tối đa 500 ký tự):</label>' +
          '<textarea id="shv-order-internal-note-input" class="text-input" rows="4" maxlength="500" style="width:100%; font-size:13px; line-height:1.45; resize:vertical;" placeholder="VD: Khách dặn giao giờ hành chính, kiểm kỹ ron cao su trước khi gói..."></textarea>' +
          '<div id="shv-note-modal-error" style="display:none; margin-top:8px; font-size:12px; color:#dc2626;"></div>' +
        '</div>' +
        '<div class="modal-footer" style="padding:12px 20px; border-top:1px solid #f1f5f9; display:flex; justify-content:space-between; gap:8px; background:#f8fafc;">' +
          '<button type="button" class="btn btn-outline" id="shv-note-modal-clear" style="font-size:12px; color:#dc2626;">Xóa ghi chú</button>' +
          '<div style="display:flex; gap:8px;">' +
            '<button type="button" class="btn btn-outline" id="shv-note-modal-cancel" style="font-size:12px;">Đóng</button>' +
            '<button type="button" class="btn btn-primary" id="shv-note-modal-save" style="font-size:12.5px; font-weight:700;">Lưu ghi chú</button>' +
          '</div>' +
        '</div>' +
      '</div>';
    document.body.appendChild(wrap);

    var closeModalFn = function () {
      if (typeof window.closeModal === 'function') window.closeModal(NOTE_MODAL_ID);
      else wrap.classList.remove('active');
    };
    wrap.querySelector('#shv-note-modal-close')?.addEventListener('click', closeModalFn);
    wrap.querySelector('#shv-note-modal-cancel')?.addEventListener('click', closeModalFn);
    wrap.querySelector('#shv-note-modal-clear')?.addEventListener('click', function () {
      var ta = document.getElementById('shv-order-internal-note-input');
      if (ta) ta.value = '';
      saveNoteFromModal();
    });
    wrap.querySelector('#shv-note-modal-save')?.addEventListener('click', saveNoteFromModal);
    return wrap;
  }

  function findMatchingOrdersBySn(orderSn) {
    var pools = [];
    if (window.OmiHubOrderFulfillmentCore && typeof window.OmiHubOrderFulfillmentCore.getActiveOrdersPool === 'function') {
      var activePool = window.OmiHubOrderFulfillmentCore.getActiveOrdersPool();
      if (Array.isArray(activePool)) pools.push(activePool);
    }
    var baseList = window.__OMIHUB_LIVE_STATE__ && Array.isArray(window.__OMIHUB_LIVE_STATE__.orders)
      ? window.__OMIHUB_LIVE_STATE__.orders
      : [];
    pools.push(baseList);
    var hits = [];
    for (var p = 0; p < pools.length; p++) {
      var list = pools[p];
      for (var i = 0; i < list.length; i++) {
        var o = list[i];
        if (o && (String(o.order_sn || '') === orderSn || String(o.id || '') === orderSn) && hits.indexOf(o) === -1) {
          hits.push(o);
        }
      }
    }
    return hits;
  }

  function findOrderBySn(orderSn) {
    var hits = findMatchingOrdersBySn(orderSn);
    return hits.length > 0 ? hits[0] : null;
  }

  function openNoteModal(orderSn) {
    var cleanSn = String(orderSn || '').trim();
    if (!cleanSn) return;
    var modal = ensureNoteModalMounted();
    if (!modal) return;
    var order = findOrderBySn(cleanSn);
    modal.setAttribute('data-target-ordersn', cleanSn);
    modal.setAttribute('data-target-shopid', String((order && (order.shop_id || order.shopId)) || '').trim());
    var snEl = document.getElementById('shv-note-modal-ordersn');
    if (snEl) snEl.textContent = '#' + cleanSn;
    var ta = document.getElementById('shv-order-internal-note-input');
    if (ta) ta.value = order && typeof order.internal_note === 'string' ? order.internal_note : '';
    var errEl = document.getElementById('shv-note-modal-error');
    if (errEl) {
      errEl.style.display = 'none';
      errEl.textContent = '';
    }
    if (typeof window.openModal === 'function') window.openModal(NOTE_MODAL_ID);
    else modal.classList.add('active');
    if (ta && typeof ta.focus === 'function') ta.focus();
  }

  async function saveNoteFromModal() {
    var modal = document.getElementById(NOTE_MODAL_ID);
    if (!modal) return;
    var orderSn = modal.getAttribute('data-target-ordersn') || '';
    var shopId = modal.getAttribute('data-target-shopid') || '';
    var ta = document.getElementById('shv-order-internal-note-input');
    var saveBtn = document.getElementById('shv-note-modal-save');
    var errEl = document.getElementById('shv-note-modal-error');
    var noteText = ta ? String(ta.value || '').trim() : '';

    if (noteText.length > 500) {
      if (errEl) {
        errEl.textContent = 'Ghi chú tối đa 500 ký tự.';
        errEl.style.display = 'block';
      }
      return;
    }
    var req = requester();
    if (!req) {
      if (errEl) {
        errEl.textContent = 'Không tìm thấy kết nối API phiên làm việc.';
        errEl.style.display = 'block';
      }
      return;
    }

    if (saveBtn) {
      saveBtn.disabled = true;
      saveBtn.textContent = 'Đang lưu...';
    }
    if (errEl) errEl.style.display = 'none';

    try {
      var res = await req('PATCH', '/api/v1/orders/' + encodeURIComponent(orderSn) + '/note', {
        body: {
          shopId: shopId || undefined,
          note: noteText || null,
        },
      });
      if (!res || !res.ok) {
        var msg = (res && res.json && res.json.error && (res.json.error.message || res.json.error)) || 'Lưu ghi chú thất bại';
        if (errEl) {
          errEl.textContent = String(msg);
          errEl.style.display = 'block';
        }
        return;
      }
      var savedNote = res.json && res.json.data ? (res.json.data.internalNote ?? null) : (noteText || null);
      var targets = findMatchingOrdersBySn(orderSn);
      for (var ti = 0; ti < targets.length; ti++) {
        targets[ti].internal_note = savedNote;
      }
      if (typeof window.closeModal === 'function') window.closeModal(NOTE_MODAL_ID);
      else modal.classList.remove('active');

      var ordersPool = (window.OmiHubOrderFulfillmentCore && typeof window.OmiHubOrderFulfillmentCore.getActiveOrdersPool === 'function')
        ? window.OmiHubOrderFulfillmentCore.getActiveOrdersPool()
        : (window.__OMIHUB_LIVE_STATE__ && Array.isArray(window.__OMIHUB_LIVE_STATE__.orders) ? window.__OMIHUB_LIVE_STATE__.orders : []);
      if (typeof window.renderOrdersTable === 'function') window.renderOrdersTable(ordersPool);
      else if (typeof window.applyOrderFilters === 'function') window.applyOrderFilters();
      if (typeof window.showToast === 'function') {
        window.showToast(savedNote ? ('Đã lưu ghi chú đơn #' + esc(orderSn)) : ('Đã xóa ghi chú đơn #' + esc(orderSn)), 2400);
      }
    } catch (err) {
      if (errEl) {
        errEl.textContent = String((err && err.message) || 'Lỗi mạng khi lưu ghi chú');
        errEl.style.display = 'block';
      }
    } finally {
      if (saveBtn) {
        saveBtn.disabled = false;
        saveBtn.textContent = 'Lưu ghi chú';
      }
    }
  }

  var VIEW_SETTINGS_MODAL_ID = 'modal-order-view-settings';
  var VIEW_SETTINGS_KEY = 'omihub_order_view_settings_v1';
  var FILTER_PRESETS_KEY = 'omihub_order_filter_presets_v1';
  var cachedViewSettings = null;

  function safeStorageGet(key) {
    try {
      if (typeof window.localStorage !== 'undefined' && window.localStorage) {
        return window.localStorage.getItem(key);
      }
    } catch (_) {}
    return null;
  }

  function safeStorageSet(key, val) {
    try {
      if (typeof window.localStorage !== 'undefined' && window.localStorage) {
        window.localStorage.setItem(key, val);
      }
    } catch (_) {}
  }

  function getViewSettings() {
    if (cachedViewSettings) return Object.assign({}, cachedViewSettings);
    var defaults = { showWarehouseProductName: false, warnShippedUnprinted: true };
    var raw = safeStorageGet(VIEW_SETTINGS_KEY);
    if (raw) {
      try {
        var parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          defaults.showWarehouseProductName = Boolean(parsed.showWarehouseProductName);
          defaults.warnShippedUnprinted = parsed.warnShippedUnprinted !== false;
        }
      } catch (_) {}
    }
    cachedViewSettings = defaults;
    return Object.assign({}, defaults);
  }

  function saveViewSettings(next) {
    var cur = getViewSettings();
    var merged = {
      showWarehouseProductName: next && typeof next.showWarehouseProductName === 'boolean' ? next.showWarehouseProductName : cur.showWarehouseProductName,
      warnShippedUnprinted: next && typeof next.warnShippedUnprinted === 'boolean' ? next.warnShippedUnprinted : cur.warnShippedUnprinted,
    };
    cachedViewSettings = merged;
    safeStorageSet(VIEW_SETTINGS_KEY, JSON.stringify(merged));
    return Object.assign({}, merged);
  }

  function buildWarehouseProductMap() {
    var map = new Map();
    var products = window.__OMIHUB_LIVE_STATE__ && Array.isArray(window.__OMIHUB_LIVE_STATE__.products)
      ? window.__OMIHUB_LIVE_STATE__.products
      : [];
    for (var i = 0; i < products.length; i++) {
      var p = products[i];
      if (!p) continue;
      var localName = String(p.local_name || p.warehouse_name || p.internal_name || p.name || p.title || '').trim();
      if (!localName) continue;
      var skuKey = String(p.sku || p.master_sku || '').trim().toLowerCase();
      if (skuKey && !map.has(skuKey)) map.set(skuKey, localName);
    }
    return map;
  }

  function resolveOrderDisplayItemName(item, fallbackName, whMap) {
    var marketName = String((item && (item.item_name || item.name)) || fallbackName || 'Sản phẩm').trim();
    var settings = getViewSettings();
    if (!settings.showWarehouseProductName) {
      return { displayName: marketName, isWarehouseName: false, marketplaceName: marketName };
    }
    var directWh = item ? String(item.warehouse_product_name || item.local_product_name || item.internal_name || '').trim() : '';
    var sku = item && item.sku ? String(item.sku).trim().toLowerCase() : '';
    var lookupMap = whMap || buildWarehouseProductMap();
    var resolved = directWh || (sku && lookupMap.get(sku)) || '';
    if (resolved && resolved.toLowerCase() !== marketName.toLowerCase()) {
      return { displayName: resolved, isWarehouseName: true, marketplaceName: marketName };
    }
    return { displayName: marketName, isWarehouseName: false, marketplaceName: marketName };
  }

  function renderUnprintedShippedWarningHtml(order, cls, hasLabelPdf) {
    var settings = getViewSettings();
    if (!settings.warnShippedUnprinted) return '';
    if (!cls || cls.mainStatus !== 'dang-giao') return '';
    if (hasLabelPdf) return '';
    return '<span class="shv-warn-unprinted-badge" title="Đơn ở trạng thái Đang giao nhưng chưa ghi nhận lượt in phiếu sàn">Chưa in phiếu!</span>';
  }

  function ensureViewSettingsModalMounted() {
    if (!document || !document.body || typeof document.createElement !== 'function') return null;
    var existing = document.getElementById(VIEW_SETTINGS_MODAL_ID);
    if (existing) return existing;
    var wrap = document.createElement('div');
    wrap.id = VIEW_SETTINGS_MODAL_ID;
    wrap.className = 'modal-backdrop';
    wrap.innerHTML =
      '<div class="modal-box" style="max-width:460px;">' +
        '<div class="modal-header" style="border-bottom:1px solid #f1f5f9; padding:14px 20px;">' +
          '<div style="font-weight:700; font-size:15px; color:#0f172a;">Cài Đặt Hiển Thị Đơn Hàng</div>' +
          '<button type="button" class="modal-close-btn" id="shv-vs-close" aria-label="Đóng"><svg width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg></button>' +
        '</div>' +
        '<div class="modal-body" style="padding:18px 20px; display:flex; flex-direction:column; gap:14px;">' +
          '<label class="shv-vs-toggle-row">' +
            '<input type="checkbox" id="shv-vs-wh-name" />' +
            '<div>' +
              '<div class="shv-vs-title">Hiển thị tên sản phẩm kho thay cho tên trên sàn</div>' +
              '<div class="shv-vs-desc">Ưu tiên hiển thị tên hàng nội bộ theo mã SKU (nếu có trong danh mục kho), giúp nhân viên đóng gói nhận diện nhanh hơn.</div>' +
            '</div>' +
          '</label>' +
          '<label class="shv-vs-toggle-row">' +
            '<input type="checkbox" id="shv-vs-warn-unprinted" />' +
            '<div>' +
              '<div class="shv-vs-title">Cảnh báo đơn Đang giao nhưng chưa in phiếu</div>' +
              '<div class="shv-vs-desc">Gắn nhãn cảnh báo nổi bật ở cột Vận đơn &amp; Kho đối với các đơn Đang giao chưa có lượt in A6.</div>' +
            '</div>' +
          '</label>' +
        '</div>' +
        '<div class="modal-footer" style="padding:12px 20px; border-top:1px solid #f1f5f9; display:flex; justify-content:flex-end; gap:8px; background:#f8fafc;">' +
          '<button type="button" class="btn btn-outline" id="shv-vs-cancel" style="font-size:12px;">Đóng</button>' +
          '<button type="button" class="btn btn-primary" id="shv-vs-save" style="font-size:12.5px; font-weight:700;">Lưu cài đặt</button>' +
        '</div>' +
      '</div>';
    document.body.appendChild(wrap);
    var closeFn = function () {
      if (typeof window.closeModal === 'function') window.closeModal(VIEW_SETTINGS_MODAL_ID);
      else wrap.classList.remove('active');
    };
    wrap.querySelector('#shv-vs-close')?.addEventListener('click', closeFn);
    wrap.querySelector('#shv-vs-cancel')?.addEventListener('click', closeFn);
    wrap.querySelector('#shv-vs-save')?.addEventListener('click', function () {
      var whCb = document.getElementById('shv-vs-wh-name');
      var warnCb = document.getElementById('shv-vs-warn-unprinted');
      saveViewSettings({
        showWarehouseProductName: Boolean(whCb && whCb.checked),
        warnShippedUnprinted: Boolean(warnCb && warnCb.checked),
      });
      closeFn();
      var ordersPool = (window.OmiHubOrderFulfillmentCore && typeof window.OmiHubOrderFulfillmentCore.getActiveOrdersPool === 'function')
        ? window.OmiHubOrderFulfillmentCore.getActiveOrdersPool()
        : (window.__OMIHUB_LIVE_STATE__ && Array.isArray(window.__OMIHUB_LIVE_STATE__.orders) ? window.__OMIHUB_LIVE_STATE__.orders : []);
      if (typeof window.renderOrdersTable === 'function') window.renderOrdersTable(ordersPool);
      else if (typeof window.applyOrderFilters === 'function') window.applyOrderFilters();
      if (typeof window.showToast === 'function') window.showToast('Đã cập nhật cài đặt hiển thị đơn hàng.', 2200);
    });
    return wrap;
  }

  function openViewSettingsModal() {
    var modal = ensureViewSettingsModalMounted();
    if (!modal) return;
    var cur = getViewSettings();
    var whCb = document.getElementById('shv-vs-wh-name');
    var warnCb = document.getElementById('shv-vs-warn-unprinted');
    if (whCb) whCb.checked = Boolean(cur.showWarehouseProductName);
    if (warnCb) warnCb.checked = cur.warnShippedUnprinted !== false;
    if (typeof window.openModal === 'function') window.openModal(VIEW_SETTINGS_MODAL_ID);
    else modal.classList.add('active');
  }

  function ensureUnpaidMainTabMounted() {
    if (!document || typeof document.getElementById !== 'function') return;
    if (document.getElementById('order-main-tab-unpaid')) return;
    var readyCnt = document.getElementById('order-tab-cnt-ready');
    var bar = readyCnt && readyCnt.closest ? readyCnt.closest('.feature-tabs-bar') : null;
    if (!bar || typeof document.createElement !== 'function') return;
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'feature-tab-btn';
    btn.id = 'order-main-tab-unpaid';
    btn.setAttribute('data-main-tab', 'cho-thanh-toan');
    btn.setAttribute('onclick', "filterOrderMainTab(this, 'cho-thanh-toan')");
    btn.innerHTML = 'Chờ thanh toán <span class="tab-counter" id="order-tab-cnt-unpaid">0</span>';
    bar.appendChild(btn);
  }

  // Minimal deterministic QR matrix (Version 2 25x25 with Reed-Solomon L / Byte mode) + SVG builder
  var QR_EXP = new Array(512);
  var QR_LOG = new Array(256);
  (function initGf() {
    var x = 1;
    for (var i = 0; i < 255; i++) {
      QR_EXP[i] = x;
      QR_EXP[i + 255] = x;
      QR_LOG[x] = i;
      x = x << 1;
      if (x & 0x100) x ^= 0x11d;
    }
  })();

  function gfMul(a, b) {
    if (a === 0 || b === 0) return 0;
    return QR_EXP[QR_LOG[a] + QR_LOG[b]];
  }

  function rsEncodeBytes(data, ecCount) {
    var gen = [1];
    for (var i = 0; i < ecCount; i++) {
      var next = new Array(gen.length + 1).fill(0);
      var factor = QR_EXP[i];
      for (var j = 0; j < gen.length; j++) {
        next[j] ^= gen[j];
        next[j + 1] ^= gfMul(gen[j], factor);
      }
      gen = next;
    }
    var rem = new Array(ecCount).fill(0);
    for (var k = 0; k < data.length; k++) {
      var coeff = data[k] ^ rem[0];
      rem.shift();
      rem.push(0);
      if (coeff !== 0) {
        for (var m = 0; m < ecCount; m++) rem[m] ^= gfMul(gen[m + 1], coeff);
      }
    }
    return rem;
  }

  function buildQrMatrixV2(text) {
    var rawBytes = [];
    var s = String(text || '').slice(0, 32);
    for (var i = 0; i < s.length; i++) rawBytes.push(s.charCodeAt(i) & 0xff);
    // V2-L holds 34 data codewords + 10 EC codewords = 44 total codewords (25x25)
    var bits = [0, 1, 0, 0]; // Byte mode 0100
    for (var b = 7; b >= 0; b--) bits.push((rawBytes.length >> b) & 1);
    for (var c = 0; c < rawBytes.length; c++) {
      for (var cb = 7; cb >= 0; cb--) bits.push((rawBytes[c] >> cb) & 1);
    }
    var capBits = 34 * 8;
    for (var t = 0; t < 4 && bits.length < capBits; t++) bits.push(0);
    while (bits.length % 8 !== 0) bits.push(0);
    var cw = [];
    for (var bi = 0; bi < bits.length; bi += 8) {
      var val = 0;
      for (var k = 0; k < 8; k++) val = (val << 1) | bits[bi + k];
      cw.push(val);
    }
    var padIdx = 0;
    while (cw.length < 34) cw.push((padIdx++ % 2 === 0) ? 0xec : 0x11);
    var ec = rsEncodeBytes(cw, 10);
    var all = cw.concat(ec);
    var allBits = [];
    for (var ai = 0; ai < all.length; ai++) {
      for (var ab = 7; ab >= 0; ab--) allBits.push((all[ai] >> ab) & 1);
    }
    var size = 25;
    var mat = [];
    var reserved = [];
    for (var r = 0; r < size; r++) {
      mat.push(new Array(size).fill(0));
      reserved.push(new Array(size).fill(false));
    }
    var placeFinder = function (r0, c0) {
      for (var dr = -1; dr <= 7; dr++) {
        for (var dc = -1; dc <= 7; dc++) {
          var rr = r0 + dr, cc = c0 + dc;
          if (rr < 0 || rr >= size || cc < 0 || cc >= size) continue;
          reserved[rr][cc] = true;
          var on = (dr >= 0 && dr <= 6 && (dc === 0 || dc === 6)) ||
                   (dc >= 0 && dc <= 6 && (dr === 0 || dr === 6)) ||
                   (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4);
          mat[rr][cc] = on ? 1 : 0;
        }
      }
    };
    placeFinder(0, 0);
    placeFinder(0, size - 7);
    placeFinder(size - 7, 0);
    // Alignment pattern at (18, 18) for V2
    for (var ar = -2; ar <= 2; ar++) {
      for (var ac = -2; ac <= 2; ac++) {
        reserved[18 + ar][18 + ac] = true;
        mat[18 + ar][18 + ac] = (Math.abs(ar) === 2 || Math.abs(ac) === 2 || (ar === 0 && ac === 0)) ? 1 : 0;
      }
    }
    for (var k = 8; k < size - 8; k++) {
      reserved[6][k] = true; mat[6][k] = k % 2 === 0 ? 1 : 0;
      reserved[k][6] = true; mat[k][6] = k % 2 === 0 ? 1 : 0;
    }
    reserved[size - 8][8] = true; mat[size - 8][8] = 1;
    // Format reserve (L, mask 0 -> 15 bits)
    for (var fi = 0; fi < 9; fi++) {
      if (fi !== 6) { reserved[8][fi] = true; reserved[fi][8] = true; }
    }
    for (var fj = 0; fj < 8; fj++) {
      reserved[8][size - 1 - fj] = true;
      if (fj < 7) reserved[size - 1 - fj][8] = true;
    }
    // Zigzag data placement with mask 0 ((r + c) % 2 === 0)
    var bitIdx = 0;
    var dir = -1;
    for (var col = size - 1; col > 0; col -= 2) {
      if (col === 6) col--;
      for (var rowStep = 0; rowStep < size; rowStep++) {
        var rr2 = dir === -1 ? (size - 1 - rowStep) : rowStep;
        for (var dx = 0; dx < 2; dx++) {
          var cc2 = col - dx;
          if (reserved[rr2][cc2]) continue;
          var v = bitIdx < allBits.length ? allBits[bitIdx++] : 0;
          if ((rr2 + cc2) % 2 === 0) v ^= 1;
          mat[rr2][cc2] = v;
        }
      }
      dir = -dir;
    }
    // Format bits for L (01) + Mask 0 (000) -> 0x77c4 (with BCH + XOR 0x5412)
    var fmt = 0x77c4;
    var c1 = [[8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8], [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8]];
    var c2 = [[size - 1, 8], [size - 2, 8], [size - 3, 8], [size - 4, 8], [size - 5, 8], [size - 6, 8], [size - 7, 8], [8, size - 8], [8, size - 7], [8, size - 6], [8, size - 5], [8, size - 4], [8, size - 3], [8, size - 2], [8, size - 1]];
    for (var p = 0; p < 15; p++) {
      var fv = (fmt >> (14 - p)) & 1;
      mat[c1[p][0]][c1[p][1]] = fv;
      mat[c2[p][0]][c2[p][1]] = fv;
    }
    return mat;
  }

  function buildThermalQrSvg(text, pxSize) {
    var mat = buildQrMatrixV2(text);
    var n = mat.length;
    var sz = Number(pxSize) > 20 ? Number(pxSize) : 56;
    var qz = 2;
    var rects = [];
    for (var r = 0; r < n; r++) {
      for (var c = 0; c < n; c++) {
        if (mat[r][c]) rects.push('<rect x="' + (c + qz) + '" y="' + (r + qz) + '" width="1" height="1" fill="#000"/>');
      }
    }
    return '<svg xmlns="http://www.w3.org/2000/svg" width="' + sz + '" height="' + sz + '" viewBox="0 0 ' + (n + qz * 2) + ' ' + (n + qz * 2) + '" shape-rendering="crispEdges"><rect width="100%" height="100%" fill="#fff"/>' + rects.join('') + '</svg>';
  }

  function buildThermalMiniTagsHtml(orders, opts) {
    var o = opts || {};
    var widthMm = Math.max(20, Math.min(100, Number(o.widthMm) || 35));
    var heightMm = Math.max(15, Math.min(150, Number(o.heightMm) || 22));
    var useQr = o.useQr !== false;
    var list = Array.isArray(orders) ? orders : [];
    var printable = list.filter(function (ord) {
      var trk = ord && ord.tracking_number ? String(ord.tracking_number).trim() : '';
      return Boolean(trk && !/^OFG/i.test(trk));
    });
    if (printable.length === 0) return '';
    var tagsHtml = printable.map(function (ord) {
      var trk = String(ord.tracking_number || '').trim();
      var sn = String(ord.order_sn || ord.id || '').trim();
      var first = Array.isArray(ord.items) && ord.items[0] ? ord.items[0] : null;
      var sku = String((first && first.sku) || ord.sku || sn).trim();
      var carrier = String(ord.shipping_carrier || '').trim();
      var qrPx = Math.round(Math.min(heightMm - 3, widthMm * 0.45) * 3.1);
      var visual = useQr
        ? buildThermalQrSvg(trk, qrPx)
        : '<div style="font-family:monospace;font-size:10px;font-weight:800;letter-spacing:1px;border-bottom:2px solid #000;padding-bottom:2px;">||| ' + esc(trk) + ' |||</div>';
      return (
        '<section class="shv-mini-tag">' +
          '<div class="shv-mini-tag-visual">' + visual + '</div>' +
          '<div class="shv-mini-tag-info">' +
            '<div class="shv-mini-tag-trk">' + esc(trk) + '</div>' +
            '<div class="shv-mini-tag-sku">SKU: ' + esc(sku) + '</div>' +
            (carrier ? '<div class="shv-mini-tag-meta">' + esc(carrier) + '</div>' : '') +
            '<div class="shv-mini-tag-meta">#' + esc(sn) + '</div>' +
          '</div>' +
        '</section>'
      );
    }).join('');
    return (
      '<!DOCTYPE html><html lang="vi"><head><meta charset="utf-8"><title>In Tem Nhãn Mini (' + printable.length + ' tem)</title>' +
      '<style>@page{size:' + widthMm + 'mm ' + heightMm + 'mm;margin:0}body{margin:0;font-family:Arial,sans-serif;background:#fff}.shv-mini-tag{width:' + widthMm + 'mm;height:' + heightMm + 'mm;box-sizing:border-box;padding:1.5mm 2mm;display:flex;align-items:center;gap:2mm;page-break-after:always;overflow:hidden;border-bottom:1px dashed #e2e8f0}.shv-mini-tag:last-child{page-break-after:auto;border-bottom:none}.shv-mini-tag-info{flex:1;min-width:0;line-height:1.2}.shv-mini-tag-trk{font-family:monospace;font-size:8.5pt;font-weight:800;word-break:break-all;color:#000}.shv-mini-tag-sku{font-size:7pt;font-weight:700;color:#111;margin-top:1px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.shv-mini-tag-meta{font-size:6.5pt;color:#475569}@media print{.shv-mini-tag{border-bottom:none}}</style>' +
      '</head><body>' + tagsHtml + '</body></html>'
    );
  }

  function executeThermalPrint(selectedOrders, opts) {
    var html = buildThermalMiniTagsHtml(selectedOrders, opts);
    if (!html) {
      if (typeof window.showToast === 'function') {
        window.showToast('Vui lòng chọn ít nhất 1 đơn hàng đã có mã vận đơn thật để in tem QR.', 2800);
      }
      return { ok: false, reason: 'NO_TRACKING_ORDERS' };
    }
    if (typeof window.closeModal === 'function') window.closeModal('modal-thermal-barcode-config');
    var openedUrl = null;
    if (typeof Blob !== 'undefined' && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
      var blob = new Blob([html], { type: 'text/html;charset=utf-8' });
      openedUrl = URL.createObjectURL(blob);
      var win = typeof window.open === 'function' ? window.open(openedUrl, '_blank', 'noopener') : null;
      if (win && typeof win.focus === 'function') {
        try { win.focus(); } catch (_) {}
      }
      if (typeof setTimeout === 'function' && typeof URL.revokeObjectURL === 'function') {
        setTimeout(function () { try { URL.revokeObjectURL(openedUrl); } catch (_) {} }, 60000);
      }
    }
    if (typeof window.showToast === 'function') {
      window.showToast('Đã tạo phiếu tem QR mini sẵn sàng in nhiệt.', 2500);
    }
    return { ok: true, blobUrl: openedUrl, htmlLength: html.length };
  }

  function getSavedFilterPresets() {
    var raw = safeStorageGet(FILTER_PRESETS_KEY);
    if (!raw) return [];
    try {
      var parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed.filter(function (p) { return p && typeof p.name === 'string' && p.filters && typeof p.filters === 'object'; }) : [];
    } catch (_) {
      return [];
    }
  }

  function saveFilterPreset(name, filters) {
    var cleanName = String(name || '').trim().slice(0, 60);
    if (!cleanName) return { ok: false, reason: 'EMPTY_NAME' };
    var list = getSavedFilterPresets().filter(function (p) { return p.name.toLowerCase() !== cleanName.toLowerCase(); });
    list.unshift({ id: 'preset_' + Date.now(), name: cleanName, filters: Object.assign({}, filters || {}) });
    if (list.length > 20) list = list.slice(0, 20);
    safeStorageSet(FILTER_PRESETS_KEY, JSON.stringify(list));
    return { ok: true, presets: list };
  }

  function deleteFilterPreset(nameOrId) {
    var key = String(nameOrId || '').trim();
    if (!key) return getSavedFilterPresets();
    var list = getSavedFilterPresets().filter(function (p) { return p.id !== key && p.name !== key; });
    safeStorageSet(FILTER_PRESETS_KEY, JSON.stringify(list));
    return list;
  }

  function isOrderPrintedCheck(order) {
    var pm = window.OmiHubPrintManager;
    if (pm && typeof pm.hasOrderPrinted === 'function') return Boolean(pm.hasOrderPrinted(order));
    return Boolean(order && ((order.printed_at && Number(order.printed_at) > 0) || Number(order.print_count || 0) > 0 || (order.label_r2_key && String(order.label_r2_key).trim()) || String(order.warehouse_status || '').toUpperCase() === 'DA_IN_DON'));
  }

  function getOrderItemMetrics(order) {
    var items = Array.isArray(order && order.items) ? order.items : [];
    var distinctLines = items.length;
    var totalQty = 0;
    for (var i = 0; i < items.length; i++) {
      var q = Number(items[i] && items[i].quantity != null ? items[i].quantity : 1);
      totalQty += Number.isFinite(q) && q > 0 ? q : 1;
    }
    return { distinctLines: distinctLines, totalQty: totalQty };
  }

  function matchesExpandedOrderFilters(order, filters, cls, referenceNowMs) {
    if (!order || !filters) return true;
    var nowMs = Number.isFinite(Number(referenceNowMs)) ? Number(referenceNowMs) : Date.now();

    var qtyScope = String(filters.itemQtyScope || 'all');
    var metrics = getOrderItemMetrics(order);
    if (qtyScope !== 'all') {
      if (metrics.distinctLines === 0) return false;
      var isSingle = metrics.distinctLines === 1 && metrics.totalQty <= 1;
      if (qtyScope === 'single' && !isSingle) return false;
      if (qtyScope === 'multi' && isSingle) return false;
    }

    var lMin = filters.lineCountMin !== '' && filters.lineCountMin !== undefined && filters.lineCountMin !== null ? Number(filters.lineCountMin) : NaN;
    var lMax = filters.lineCountMax !== '' && filters.lineCountMax !== undefined && filters.lineCountMax !== null ? Number(filters.lineCountMax) : NaN;
    if (Number.isFinite(lMin) && lMin > 0 && metrics.distinctLines < lMin) return false;
    if (Number.isFinite(lMax) && lMax > 0 && metrics.distinctLines > lMax) return false;

    var qMin = filters.totalQtyMin !== '' && filters.totalQtyMin !== undefined && filters.totalQtyMin !== null ? Number(filters.totalQtyMin) : NaN;
    var qMax = filters.totalQtyMax !== '' && filters.totalQtyMax !== undefined && filters.totalQtyMax !== null ? Number(filters.totalQtyMax) : NaN;
    if (Number.isFinite(qMin) && qMin > 0 && metrics.totalQty < qMin) return false;
    if (Number.isFinite(qMax) && qMax > 0 && metrics.totalQty > qMax) return false;

    var deadlineScope = String(filters.deadlineScope || 'all');
    if (deadlineScope !== 'all') {
      var info = evaluateShipByDeadline(order, cls, nowMs);
      if (!info.hasDeadline) return false;
      if (deadlineScope === 'overdue' && info.state !== 'overdue') return false;
      if (deadlineScope === 'due_6h' && info.state !== 'due_6h' && info.state !== 'overdue') return false;
      if (deadlineScope === 'due_today') {
        var dlParts = toVnDateParts(info.deadlineMs);
        var nowParts = toVnDateParts(nowMs);
        if (!dlParts || !nowParts || dlParts.ymd !== nowParts.ymd || (cls && cls.mainStatus !== 'cho-lay-hang')) {
          return false;
        }
      }
    }

    var skuQuery = String(filters.skuFilter || '').trim().toLowerCase();
    if (skuQuery) {
      var items = Array.isArray(order.items) ? order.items : [];
      var hit = false;
      for (var i = 0; i < items.length; i++) {
        var it = items[i] || {};
        var skuText = String(it.sku || '').toLowerCase();
        var nameText = String(it.item_name || '').toLowerCase();
        if (skuText.includes(skuQuery) || nameText.includes(skuQuery)) {
          hit = true;
          break;
        }
      }
      if (!hit && String(order.sku || '').toLowerCase().includes(skuQuery)) hit = true;
      if (!hit) return false;
    }

    var hourSlot = String(filters.hourSlot || 'all');
    if (hourSlot !== 'all') {
      var createdParts = toVnDateParts(order.created_at);
      if (!createdParts) return false;
      var h = createdParts.hour;
      if (hourSlot === '00_12' && !(h >= 0 && h < 12)) return false;
      if (hourSlot === '12_18' && !(h >= 12 && h < 18)) return false;
      if (hourSlot === '00_18' && !(h >= 0 && h < 18)) return false;
      if (hourSlot === '18_24' && !(h >= 18 && h <= 23)) return false;
    }

    var shipType = String(filters.shippingType || 'all');
    if (shipType !== 'all') {
      var carrierStr = String(order.shipping_carrier || '').toLowerCase();
      var isExpress = /instant|hỏa tốc|hoa toc|trong ngày|trong ngay|now|grab|aha/i.test(carrierStr);
      var isFast24 = !isExpress && /nhanh|24h|express|spx|ghn|j&t|lex|viettel/i.test(carrierStr);
      if (shipType === 'express' && !isExpress) return false;
      if (shipType === 'fast24h' && !isFast24) return false;
      if (shipType === 'standard' && (isExpress || isFast24)) return false;
    }

    var printState = String(filters.printState || 'all');
    if (printState !== 'all') {
      var printed = isOrderPrintedCheck(order);
      if (printState === 'printed' && !printed) return false;
      if (printState === 'unprinted' && printed) return false;
    }

    var datePreset = String(filters.createdDatePreset || 'all');
    if (datePreset !== 'all') {
      var cParts = toVnDateParts(order.created_at);
      if (!cParts) return false;
      var nowYmd = toVnDateParts(nowMs);
      var yestYmd = toVnDateParts(nowMs - 86400000);
      if (datePreset === 'today' && (!nowYmd || cParts.ymd !== nowYmd.ymd)) return false;
      if (datePreset === 'yesterday' && (!yestYmd || cParts.ymd !== yestYmd.ymd)) return false;
      if (datePreset === 'last7d') {
        var cutParts = toVnDateParts(nowMs - 6 * 86400000);
        if (!cutParts || !nowYmd || cParts.ymd < cutParts.ymd || cParts.ymd > nowYmd.ymd) return false;
      }
      if (datePreset === 'custom') {
        var dFrom = String(filters.dateFrom || '').trim();
        var dTo = String(filters.dateTo || '').trim();
        if (dFrom && cParts.ymd < dFrom) return false;
        if (dTo && cParts.ymd > dTo) return false;
      }
    }

    var whStatus = String(order.warehouse_status || '').toUpperCase();
    var mktStatus = String(order.status || '').toUpperCase();
    var pickState = String(filters.pickState || 'all');
    if (pickState !== 'all') {
      var isPicked = Boolean(order.pick_list_id) || ['DANG_NHAT', 'DA_NHAT', 'DA_IN_DON', 'DA_DONG_GOI'].indexOf(whStatus) >= 0;
      if (pickState === 'assigned' && !isPicked) return false;
      if (pickState === 'unassigned' && isPicked) return false;
    }

    var packedState = String(filters.packedState || 'all');
    if (packedState !== 'all') {
      var isPacked = whStatus === 'DA_DONG_GOI' || mktStatus === 'PACKED';
      if (packedState === 'packed' && !isPacked) return false;
      if (packedState === 'unpacked' && isPacked) return false;
    }

    var handoverState = String(filters.handoverState || 'all');
    if (handoverState !== 'all') {
      var isHanded = Boolean(order.handover_manifest_id) || whStatus === 'DA_BAN_GIAO' || ['SHIPPED', 'COMPLETED', 'DELIVERED'].indexOf(mktStatus) >= 0;
      if (handoverState === 'handed' && !isHanded) return false;
      if (handoverState === 'not_handed' && isHanded) return false;
    }

    var noteState = String(filters.noteState || 'all');
    if (noteState !== 'all') {
      var hasShopNote = Boolean(order.internal_note && String(order.internal_note).trim());
      var hasBuyerNote = Boolean((order.buyer_note && String(order.buyer_note).trim()) || (order.note && String(order.note).trim()));
      if (noteState === 'has_shop_note' && !hasShopNote) return false;
      if (noteState === 'has_buyer_note' && !hasBuyerNote) return false;
      if (noteState === 'any_note' && !hasShopNote && !hasBuyerNote) return false;
    }

    var preOrderState = String(filters.preOrderState || 'all');
    if (preOrderState !== 'all') {
      var isPreOrder = Boolean(order.is_pre_order || order.is_preorder || (Number(order.days_to_ship || 0) > 2));
      if (preOrderState === 'preorder' && !isPreOrder) return false;
      if (preOrderState === 'ready_stock' && isPreOrder) return false;
    }

    return true;
  }

  function sortOrdersList(orders, sortOrder) {
    var list = Array.isArray(orders) ? orders.slice() : [];
    var mode = String(sortOrder || 'newest');
    if (mode === 'updated_desc') {
      return list.sort(function (a, b) {
        return Number((b && (b.updated_at || b.created_at)) || 0) - Number((a && (a.updated_at || a.created_at)) || 0);
      });
    }
    if (mode === 'newest' || mode === 'created_desc') {
      return list.sort(function (a, b) { return Number(b && b.created_at || 0) - Number(a && a.created_at || 0); });
    }
    if (mode === 'oldest' || mode === 'created_asc' || mode === 'updated_asc') {
      return list.sort(function (a, b) { return Number(a && a.created_at || 0) - Number(b && b.created_at || 0); });
    }
    if (mode === 'deadline_asc') {
      return list.sort(function (a, b) {
        var da = Number(a && a.ship_by_date || 0);
        var db = Number(b && b.ship_by_date || 0);
        if (da > 0 && db > 0) return da - db;
        if (da > 0) return -1;
        if (db > 0) return 1;
        return Number(b && b.created_at || 0) - Number(a && a.created_at || 0);
      });
    }
    if (mode === 'amount_desc') {
      return list.sort(function (a, b) { return Number(b && b.total_amount || 0) - Number(a && a.total_amount || 0); });
    }
    if (mode === 'amount_asc') {
      return list.sort(function (a, b) { return Number(a && a.total_amount || 0) - Number(b && b.total_amount || 0); });
    }
    return list;
  }

  function countActiveExpandedFilters(adv) {
    if (!adv) return 0;
    var n = 0;
    var allKeys = ['channel', 'carrier', 'videoStatus', 'itemQtyScope', 'deadlineScope', 'hourSlot', 'shippingType', 'printState', 'createdDatePreset', 'pickState', 'packedState', 'handoverState', 'noteState', 'preOrderState'];
    for (var i = 0; i < allKeys.length; i++) {
      var val = adv[allKeys[i]];
      if (val && val !== 'all') n += 1;
    }
    if (adv.skuFilter && String(adv.skuFilter).trim()) n += 1;
    if (adv.lineCountMin || adv.lineCountMax || adv.totalQtyMin || adv.totalQtyMax) n += 1;
    return n;
  }

  function renderFilterPresetOptions(selectEl) {
    if (!selectEl) return;
    var presets = getSavedFilterPresets();
    var opts = ['<option value="">-- Chọn mẫu bộ lọc đã lưu (' + presets.length + ') --</option>'];
    for (var i = 0; i < presets.length; i++) {
      opts.push('<option value="' + esc(presets[i].id) + '">' + esc(presets[i].name) + '</option>');
    }
    selectEl.innerHTML = opts.join('');
  }

  function enhanceAdvancedFilterModal(getFiltersFn, setFiltersFn) {
    var modal = typeof document.getElementById === 'function' ? document.getElementById('modal-order-advanced-filter') : null;
    if (!modal) return;
    var body = modal.querySelector ? modal.querySelector('.modal-body') : null;
    if (!body) return;
    if (!document.getElementById('shv-adv-t4-extra-sec') && typeof document.createElement === 'function') {
      var sec = document.createElement('div');
      sec.id = 'shv-adv-t4-extra-sec';
      sec.className = 'shv-adv-t4-grid';
      sec.innerHTML =
        '<div class="shv-adv-preset-box">' +
          '<label style="font-weight:700; font-size:12px; color:#0f172a; display:block; margin-bottom:6px;">Mẫu bộ lọc (Presets):</label>' +
          '<div style="display:flex; gap:6px; align-items:center; flex-wrap:wrap;">' +
            '<select id="adv-filter-preset-select" class="select-input" style="flex:1; min-width:150px; height:34px; font-size:12px;"></select>' +
            '<button type="button" class="btn btn-outline" id="adv-filter-preset-del" style="height:34px; padding:0 10px; font-size:11.5px; color:#dc2626;">Xóa mẫu</button>' +
          '</div>' +
          '<div style="display:flex; gap:6px; align-items:center; margin-top:6px;">' +
            '<input type="text" id="adv-filter-preset-name" class="text-input" style="flex:1; height:32px; font-size:12px;" placeholder="Đặt tên mẫu mới (VD: Shopee Hỏa tốc chưa in)..." />' +
            '<button type="button" class="btn btn-outline" id="adv-filter-preset-save" style="height:32px; padding:0 10px; font-size:11.5px; font-weight:600;">Lưu mẫu</button>' +
          '</div>' +
        '</div>' +
        '<div><label class="shv-adv-lbl">Loại vận chuyển:</label><select id="adv-filter-shipping-type" class="select-input shv-adv-sel"><option value="all">Tất cả</option><option value="express">Hỏa tốc</option><option value="fast24h">Giao nhanh 24h / Nhanh</option><option value="standard">Đơn thường</option></select></div>' +
        '<div><label class="shv-adv-lbl">Trạng thái in đơn:</label><select id="adv-filter-print-state" class="select-input shv-adv-sel"><option value="all">Tất cả</option><option value="unprinted">Chưa in phiếu</option><option value="printed">Đã in phiếu</option></select></div>' +
        '<div><label class="shv-adv-lbl">Ngày phát sinh đơn:</label><select id="adv-filter-date-preset" class="select-input shv-adv-sel"><option value="all">Tất cả trong kỳ</option><option value="today">Hôm nay</option><option value="yesterday">Hôm qua</option><option value="last7d">7 ngày gần đây</option><option value="custom">Tùy chọn khoảng ngày</option></select></div>' +
        '<div id="adv-filter-custom-date-row" style="display:none; grid-template-columns:1fr 1fr; gap:8px;">' +
          '<input type="date" id="adv-filter-date-from" class="text-input" style="height:34px; font-size:12px;" />' +
          '<input type="date" id="adv-filter-date-to" class="text-input" style="height:34px; font-size:12px;" />' +
        '</div>' +
        '<div style="display:grid; grid-template-columns:1fr 1fr; gap:8px;">' +
          '<div><label class="shv-adv-lbl">Số mặt hàng từ:</label><input type="number" min="1" id="adv-filter-line-min" class="text-input shv-adv-inp" placeholder="VD: 1" /></div>' +
          '<div><label class="shv-adv-lbl">Số mặt hàng đến:</label><input type="number" min="1" id="adv-filter-line-max" class="text-input shv-adv-inp" placeholder="VD: 5" /></div>' +
        '</div>' +
        '<div style="display:grid; grid-template-columns:1fr 1fr; gap:8px;">' +
          '<div><label class="shv-adv-lbl">Tổng SL sản phẩm từ:</label><input type="number" min="1" id="adv-filter-qty-min" class="text-input shv-adv-inp" placeholder="VD: 2" /></div>' +
          '<div><label class="shv-adv-lbl">Tổng SL sản phẩm đến:</label><input type="number" min="1" id="adv-filter-qty-max" class="text-input shv-adv-inp" placeholder="VD: 20" /></div>' +
        '</div>' +
        '<div style="display:grid; grid-template-columns:1fr 1fr; gap:8px;">' +
          '<div><label class="shv-adv-lbl">Phân đơn đi nhặt:</label><select id="adv-filter-pick-state" class="select-input shv-adv-sel"><option value="all">Tất cả</option><option value="assigned">Đã phân / Đã nhặt</option><option value="unassigned">Chưa phân nhặt</option></select></div>' +
          '<div><label class="shv-adv-lbl">Trạng thái đóng gói:</label><select id="adv-filter-packed-state" class="select-input shv-adv-sel"><option value="all">Tất cả</option><option value="packed">Đã đóng gói</option><option value="unpacked">Chưa đóng gói</option></select></div>' +
        '</div>' +
        '<div style="display:grid; grid-template-columns:1fr 1fr; gap:8px;">' +
          '<div><label class="shv-adv-lbl">Phiếu bàn giao:</label><select id="adv-filter-handover-state" class="select-input shv-adv-sel"><option value="all">Tất cả</option><option value="handed">Đã bàn giao / Gửi</option><option value="not_handed">Chưa tạo phiếu giao</option></select></div>' +
          '<div><label class="shv-adv-lbl">Hàng đặt trước:</label><select id="adv-filter-preorder-state" class="select-input shv-adv-sel"><option value="all">Tất cả</option><option value="preorder">Hàng đặt trước</option><option value="ready_stock">Hàng có sẵn</option></select></div>' +
        '</div>' +
        '<div><label class="shv-adv-lbl">Ghi chú đơn:</label><select id="adv-filter-note-state" class="select-input shv-adv-sel"><option value="all">Tất cả</option><option value="has_shop_note">Có ghi chú shop</option><option value="has_buyer_note">Có ghi chú khách</option><option value="any_note">Có ghi chú bất kỳ</option></select></div>' +
        '<div><label class="shv-adv-lbl">Sắp xếp danh sách đơn:</label><select id="adv-filter-sort-order" class="select-input shv-adv-sel"><option value="newest">Mới nhất trước</option><option value="oldest">Cũ nhất trước</option><option value="deadline_asc">Hạn giao gấp nhất trước</option><option value="amount_desc">Giá trị đơn cao nhất trước</option></select></div>';
      body.appendChild(sec);

      var datePresetEl = document.getElementById('adv-filter-date-preset');
      var customRow = document.getElementById('adv-filter-custom-date-row');
      if (datePresetEl && customRow) {
        datePresetEl.addEventListener('change', function () {
          customRow.style.display = datePresetEl.value === 'custom' ? 'grid' : 'none';
        });
      }
      var presetSel = document.getElementById('adv-filter-preset-select');
      if (presetSel) {
        presetSel.addEventListener('change', function () {
          var pid = presetSel.value;
          if (!pid) return;
          var found = getSavedFilterPresets().find(function (p) { return p.id === pid; });
          if (found && typeof setFiltersFn === 'function') {
            setFiltersFn(found.filters);
            syncFilterModalInputs(found.filters);
          }
        });
      }
      document.getElementById('adv-filter-preset-save')?.addEventListener('click', function () {
        var nameInp = document.getElementById('adv-filter-preset-name');
        var nameVal = nameInp ? String(nameInp.value || '').trim() : '';
        if (!nameVal) {
          if (typeof window.showToast === 'function') window.showToast('Vui lòng nhập tên mẫu bộ lọc trước khi lưu.', 2200);
          return;
        }
        var cur = typeof getFiltersFn === 'function' ? collectFilterModalInputs(getFiltersFn()) : collectFilterModalInputs({});
        saveFilterPreset(nameVal, cur);
        if (nameInp) nameInp.value = '';
        renderFilterPresetOptions(document.getElementById('adv-filter-preset-select'));
        if (typeof window.showToast === 'function') window.showToast('Đã lưu mẫu bộ lọc: ' + esc(nameVal), 2200);
      });
      document.getElementById('adv-filter-preset-del')?.addEventListener('click', function () {
        var sel = document.getElementById('adv-filter-preset-select');
        var pid = sel ? sel.value : '';
        if (!pid) return;
        deleteFilterPreset(pid);
        renderFilterPresetOptions(sel);
        if (typeof window.showToast === 'function') window.showToast('Đã xóa mẫu bộ lọc.', 2000);
      });
    }
    renderFilterPresetOptions(document.getElementById('adv-filter-preset-select'));
    if (typeof getFiltersFn === 'function') {
      syncFilterModalInputs(getFiltersFn());
    }
  }

  function syncFilterModalInputs(f) {
    var cur = f || {};
    var setVal = function (id, val) {
      var el = typeof document.getElementById === 'function' ? document.getElementById(id) : null;
      if (el) el.value = val;
    };
    setVal('adv-filter-shipping-type', cur.shippingType || 'all');
    setVal('adv-filter-print-state', cur.printState || 'all');
    setVal('adv-filter-date-preset', cur.createdDatePreset || 'all');
    setVal('adv-filter-date-from', cur.dateFrom || '');
    setVal('adv-filter-date-to', cur.dateTo || '');
    setVal('adv-filter-line-min', cur.lineCountMin || '');
    setVal('adv-filter-line-max', cur.lineCountMax || '');
    setVal('adv-filter-qty-min', cur.totalQtyMin || '');
    setVal('adv-filter-qty-max', cur.totalQtyMax || '');
    setVal('adv-filter-pick-state', cur.pickState || 'all');
    setVal('adv-filter-packed-state', cur.packedState || 'all');
    setVal('adv-filter-handover-state', cur.handoverState || 'all');
    setVal('adv-filter-note-state', cur.noteState || 'all');
    setVal('adv-filter-preorder-state', cur.preOrderState || 'all');
    setVal('adv-filter-sort-order', cur.sortOrder || 'newest');
    var customRow = typeof document.getElementById === 'function' ? document.getElementById('adv-filter-custom-date-row') : null;
    if (customRow) customRow.style.display = (cur.createdDatePreset === 'custom') ? 'grid' : 'none';
  }

  function collectFilterModalInputs(baseFilters) {
    var getVal = function (id, def) {
      var el = typeof document.getElementById === 'function' ? document.getElementById(id) : null;
      return el ? String(el.value || def) : def;
    };
    return Object.assign({}, baseFilters || {}, {
      shippingType: getVal('adv-filter-shipping-type', 'all'),
      printState: getVal('adv-filter-print-state', 'all'),
      createdDatePreset: getVal('adv-filter-date-preset', 'all'),
      dateFrom: getVal('adv-filter-date-from', ''),
      dateTo: getVal('adv-filter-date-to', ''),
      lineCountMin: getVal('adv-filter-line-min', ''),
      lineCountMax: getVal('adv-filter-line-max', ''),
      totalQtyMin: getVal('adv-filter-qty-min', ''),
      totalQtyMax: getVal('adv-filter-qty-max', ''),
      pickState: getVal('adv-filter-pick-state', 'all'),
      packedState: getVal('adv-filter-packed-state', 'all'),
      handoverState: getVal('adv-filter-handover-state', 'all'),
      noteState: getVal('adv-filter-note-state', 'all'),
      preOrderState: getVal('adv-filter-preorder-state', 'all'),
      sortOrder: getVal('adv-filter-sort-order', 'newest'),
    });
  }

  if (document && typeof document.addEventListener === 'function' && !window.__shvOrderRowEnhancementsBound) {
    window.__shvOrderRowEnhancementsBound = true;
    document.addEventListener('click', function (ev) {
      var t = ev && ev.target;
      if (!t || typeof t.closest !== 'function') return;
      var copyBtn = t.closest('[data-shv-copy]');
      if (copyBtn) {
        if (typeof ev.stopPropagation === 'function') ev.stopPropagation();
        copyText(copyBtn.getAttribute('data-shv-copy'), copyBtn.getAttribute('data-shv-copy-label'));
        return;
      }
      var noteBtn = t.closest('[data-shv-note-order]');
      if (noteBtn) {
        if (typeof ev.stopPropagation === 'function') ev.stopPropagation();
        openNoteModal(noteBtn.getAttribute('data-shv-note-order'));
      }
    });
  }

  window.OmiHubOrderRowEnhancements = {
    evaluateShipByDeadline: evaluateShipByDeadline,
    renderDeadlineHtml: renderDeadlineHtml,
    renderCopyButtonHtml: renderCopyButtonHtml,
    renderInternalNoteHtml: renderInternalNoteHtml,
    openNoteModal: openNoteModal,
    saveNoteFromModal: saveNoteFromModal,
    copyText: copyText,
    matchesExpandedOrderFilters: matchesExpandedOrderFilters,
    countActiveExpandedFilters: countActiveExpandedFilters,
    getViewSettings: getViewSettings,
    saveViewSettings: saveViewSettings,
    openViewSettingsModal: openViewSettingsModal,
    buildWarehouseProductMap: buildWarehouseProductMap,
    resolveOrderDisplayItemName: resolveOrderDisplayItemName,
    renderUnprintedShippedWarningHtml: renderUnprintedShippedWarningHtml,
    ensureUnpaidMainTabMounted: ensureUnpaidMainTabMounted,
    buildQrMatrixV2: buildQrMatrixV2,
    buildThermalQrSvg: buildThermalQrSvg,
    buildThermalMiniTagsHtml: buildThermalMiniTagsHtml,
    executeThermalPrint: executeThermalPrint,
    getSavedFilterPresets: getSavedFilterPresets,
    saveFilterPreset: saveFilterPreset,
    deleteFilterPreset: deleteFilterPreset,
    sortOrdersList: sortOrdersList,
    enhanceAdvancedFilterModal: enhanceAdvancedFilterModal,
    syncFilterModalInputs: syncFilterModalInputs,
    collectFilterModalInputs: collectFilterModalInputs,
  };
})(window, document);
