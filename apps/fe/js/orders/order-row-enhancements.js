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
          '<button type="button" class="modal-close-btn" id="shv-note-modal-close">✕</button>' +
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
    if (qtyScope !== 'all') {
      var metrics = getOrderItemMetrics(order);
      if (metrics.distinctLines === 0) return false;
      var isSingle = metrics.distinctLines === 1 && metrics.totalQty <= 1;
      if (qtyScope === 'single' && !isSingle) return false;
      if (qtyScope === 'multi' && isSingle) return false;
    }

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

    return true;
  }

  function countActiveExpandedFilters(adv) {
    if (!adv) return 0;
    var n = 0;
    if (adv.channel && adv.channel !== 'all') n += 1;
    if (adv.carrier && adv.carrier !== 'all') n += 1;
    if (adv.videoStatus && adv.videoStatus !== 'all') n += 1;
    if (adv.itemQtyScope && adv.itemQtyScope !== 'all') n += 1;
    if (adv.deadlineScope && adv.deadlineScope !== 'all') n += 1;
    if (adv.skuFilter && String(adv.skuFilter).trim()) n += 1;
    if (adv.hourSlot && adv.hourSlot !== 'all') n += 1;
    return n;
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
  };
})(window, document);
