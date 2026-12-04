/**
 * OmiHub ERP — Returns & Failed-Delivery Management Workspace (M5 Slice 2)
 * Separates Failed Delivery (Giao không thành công) vs Return/Refund (Trả hàng / Hoàn tiền)
 * and wires "Xác nhận đã nhận hàng hoàn" to inventory restock.
 */
(function (window, document) {
  'use strict';

  var WORKSPACE_ID = 'shv-returns-workspace';
  var MODAL_ID = 'modal-confirm-return-receipt';
  var searchDebounceTimer = null;

  var state = {
    open: false,
    loading: false,
    syncing: false,
    confirming: false,
    returnType: 'all',
    status: 'all',
    channel: 'all',
    search: '',
    items: [],
    counts: {
      all: 0,
      failedDelivery: 0,
      returnRefund: 0,
      lost: 0,
      pending: 0,
      shipperReturned: 0,
      restocked: 0,
    },
    confirmTarget: null,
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

  function formatMoney(v) {
    var num = Number(v || 0);
    if (!Number.isFinite(num) || num <= 0) return '0 đ';
    return Math.round(num).toLocaleString('vi-VN') + ' đ';
  }

  function formatTimeVn(epochMs) {
    var ms = Number(epochMs || 0);
    if (!Number.isFinite(ms) || ms <= 0) return '';
    var d = new Date(ms + 7 * 3600 * 1000);
    if (Number.isNaN(d.getTime())) return '';
    var pad = function (n) { return n < 10 ? '0' + n : String(n); };
    return pad(d.getUTCHours()) + ':' + pad(d.getUTCMinutes()) + ' ' + pad(d.getUTCDate()) + '/' + pad(d.getUTCMonth() + 1) + '/' + d.getUTCFullYear();
  }

  function channelBadgeHtml(channel) {
    var ch = String(channel || '').toLowerCase();
    if (ch === 'shopee') return '<span class="shv-ret-ch-badge is-shopee">Shopee</span>';
    if (ch === 'lazada') return '<span class="shv-ret-ch-badge is-lazada">Lazada</span>';
    if (ch === 'tiktok') return '<span class="shv-ret-ch-badge is-tiktok">TikTok</span>';
    return '<span class="shv-ret-ch-badge">' + esc(ch || 'TMĐT') + '</span>';
  }

  function typeBadgeHtml(returnType) {
    if (returnType === 'FAILED_DELIVERY') {
      return '<span class="shv-ret-type-badge is-failed">Giao không thành công</span>';
    }
    if (returnType === 'LOST') {
      return '<span class="shv-ret-type-badge is-lost">Thất lạc / Hư hỏng</span>';
    }
    return '<span class="shv-ret-type-badge is-refund">Trả hàng / Hoàn tiền</span>';
  }

  function uiStatusBadgeHtml(uiStatus) {
    if (uiStatus === 'RESTOCKED') {
      return '<span class="shv-ret-status-badge is-restocked">Đã nhận hàng hoàn (Đã cộng kho)</span>';
    }
    if (uiStatus === 'DAMAGED') {
      return '<span class="shv-ret-status-badge is-damaged">Đã nhận hoàn (Hàng hỏng)</span>';
    }
    if (uiStatus === 'SHIPPER_RETURNED') {
      return '<span class="shv-ret-status-badge is-shipper">Shipper đã trả</span>';
    }
    if (uiStatus === 'LOST') {
      return '<span class="shv-ret-status-badge is-lost">Thất lạc / Hư hỏng 3PL</span>';
    }
    return '<span class="shv-ret-status-badge is-pending">Đang hoàn về kho</span>';
  }

  function copyChipHtml(val, label) {
    if (window.OmiHubOrderRowEnhancements && typeof window.OmiHubOrderRowEnhancements.renderCopyButtonHtml === 'function') {
      return window.OmiHubOrderRowEnhancements.renderCopyButtonHtml(val, label);
    }
    return '';
  }

  function updateReturnsBadge(cnt) {
    var desktopBadge = document.getElementById('badge-returns-count');
    if (desktopBadge) desktopBadge.textContent = String(Number(cnt || 0));
    var mobBtn = document.getElementById('shv-ord-mob-returns-btn');
    if (mobBtn) {
      mobBtn.textContent = Number(cnt || 0) > 0 ? ('Trả hàng (' + Number(cnt || 0) + ')') : 'Trả hàng';
    }
  }

  function toggleNormalOrderContainers(showReturns) {
    var orderView = document.getElementById('view-order-list');
    if (!orderView) return;

    var selectors = [
      '#view-order-list > .feature-tabs-bar',
      '#order-sub-tabs-bar',
      '#shv-ord-desk-channel-bar',
      '#monthly-archive-panel',
      '#order-period-load-more-bar',
      '#view-order-list > .data-card',
      '#shv-orders-mobile-root .shv-ord-mob-search-wrap',
      '#shv-ord-mob-channel-pills',
      '#shv-ord-mob-main-tabs',
      '#shv-ord-mob-sub-tabs',
      '#shv-ord-mob-selection-bar',
      '#shv-ord-mob-kpi-bar',
      '#shv-ord-mob-list',
      '#shv-ord-mob-load-more',
    ];

    for (var i = 0; i < selectors.length; i++) {
      var el = document.querySelector(selectors[i]);
      if (el) {
        if (showReturns) {
          if (el.dataset.shvPrevDisplay === undefined) {
            el.dataset.shvPrevDisplay = el.style.display || '';
          }
          el.style.display = 'none';
        } else if (el.dataset.shvPrevDisplay !== undefined) {
          el.style.display = el.dataset.shvPrevDisplay;
          delete el.dataset.shvPrevDisplay;
        }
      }
    }

    var actionBarContainer = document.getElementById('order-fulfillment-actions-container');
    var actionCard = actionBarContainer && typeof actionBarContainer.closest === 'function'
      ? actionBarContainer.closest('.feature-card')
      : null;
    if (actionCard) {
      if (showReturns) {
        if (actionCard.dataset.shvPrevDisplay === undefined) {
          actionCard.dataset.shvPrevDisplay = actionCard.style.display || '';
        }
        actionCard.style.display = 'none';
      } else if (actionCard.dataset.shvPrevDisplay !== undefined) {
        actionCard.style.display = actionCard.dataset.shvPrevDisplay;
        delete actionCard.dataset.shvPrevDisplay;
      }
    }

    var btnReturns = document.getElementById('btn-period-returns');
    if (btnReturns) btnReturns.classList.toggle('active', Boolean(showReturns));
    var mobRetBtn = document.getElementById('shv-ord-mob-returns-btn');
    if (mobRetBtn) mobRetBtn.classList.toggle('is-active', Boolean(showReturns));
  }

  function ensureWorkspaceRoot() {
    var orderView = document.getElementById('view-order-list');
    if (!orderView) return null;
    var root = document.getElementById(WORKSPACE_ID);
    if (!root) {
      root = document.createElement('div');
      root.id = WORKSPACE_ID;
      root.className = 'shv-ret-workspace';
      root.style.display = 'none';
      var anchor = document.getElementById('order-period-toolbar');
      if (anchor && anchor.nextSibling) {
        orderView.insertBefore(root, anchor.nextSibling);
      } else {
        orderView.appendChild(root);
      }
      bindWorkspaceEvents(root);
    }
    return root;
  }

  function renderItemsSummaryHtml(items) {
    if (!Array.isArray(items) || items.length === 0) {
      return '<div style="font-size:12px; color:#64748b;">Chưa có chi tiết sản phẩm</div>';
    }
    return items.slice(0, 3).map(function (it) {
      return (
        '<div class="shv-ret-item-row">' +
          '<div class="shv-ret-item-name">' + esc(it.item_name || it.sku) + '</div>' +
          '<div class="shv-ret-item-meta">' +
            '<span>SKU: <strong>' + esc(it.sku) + '</strong></span>' +
            copyChipHtml(it.sku, 'SKU') +
            '<span class="shv-ret-item-qty">x' + Number(it.quantity || 1) + '</span>' +
          '</div>' +
        '</div>'
      );
    }).join('');
  }

  function renderDesktopTableHtml() {
    if (state.loading) {
      return '<div class="shv-ret-empty">Đang tải danh sách trả hàng / giao không thành công...</div>';
    }
    if (!state.items.length) {
      return (
        '<div class="shv-ret-empty">' +
          '<div style="font-weight:700; color:#0f172a; margin-bottom:4px;">Chưa có đơn trả hàng / hoàn tiền nào khớp bộ lọc</div>' +
          '<div style="font-size:12px; color:#64748b; margin-bottom:12px;">Bấm "Đồng bộ đơn hoàn" để lấy dữ liệu mới nhất từ Shopee, Lazada và TikTok Shop.</div>' +
          '<button type="button" class="btn btn-primary" data-ret-action="sync">Đồng bộ đơn hoàn ngay</button>' +
        '</div>'
      );
    }

    var rowsHtml = state.items.map(function (row) {
      var isDone = row.ui_status === 'RESTOCKED' || row.ui_status === 'DAMAGED';
      var actionHtml = isDone
        ? '<span class="shv-ret-confirmed-note">' + (row.ui_status === 'RESTOCKED' ? 'Đã nhập kho' : 'Đã nhận (Hỏng)') + '</span>'
        : '<button type="button" class="btn btn-primary btn-sm shv-ret-confirm-btn" data-ret-action="open-confirm" data-ret-id="' + esc(row.id) + '">Xác nhận đã nhận hoàn</button>';
      var returnIdLine = row.return_sn && row.return_sn !== row.order_sn
        ? '<div class="shv-ret-subcode">Mã hoàn: <span>' + esc(row.return_sn) + '</span> ' + copyChipHtml(row.return_sn, 'mã hoàn') + '</div>'
        : '';
      var trackingLine = row.tracking_number
        ? '<div><strong>' + esc(row.tracking_number) + '</strong> ' + copyChipHtml(row.tracking_number, 'mã vận đơn') + '</div>'
        : '<div style="color:#94a3b8; font-size:11.5px;">Chưa có MVĐ</div>';

      return (
        '<tr>' +
          '<td>' + renderItemsSummaryHtml(row.items) + '</td>' +
          '<td>' +
            '<div style="font-weight:700; color:var(--primary); font-family:monospace;">#' + esc(row.order_sn) + ' ' + copyChipHtml(row.order_sn, 'mã đơn') + '</div>' +
            returnIdLine +
            (row.buyer_name ? '<div style="font-size:11.5px; color:#475569; margin-top:2px;">Khách: ' + esc(row.buyer_name) + '</div>' : '') +
          '</td>' +
          '<td>' +
            '<div style="margin-bottom:4px;">' + typeBadgeHtml(row.return_type) + '</div>' +
            '<div style="font-size:12px; color:#0f172a; font-weight:600;">Hoàn: ' + esc(formatMoney(row.refund_amount || row.total_amount)) + '</div>' +
            (row.reason ? '<div class="shv-ret-reason" title="' + esc(row.reason) + '">' + esc(row.reason) + '</div>' : '') +
          '</td>' +
          '<td>' +
            trackingLine +
            (row.shipping_carrier ? '<div style="font-size:11.5px; color:#64748b;">' + esc(row.shipping_carrier) + '</div>' : '') +
            '<div style="margin-top:4px;">' + uiStatusBadgeHtml(row.ui_status) + '</div>' +
          '</td>' +
          '<td>' +
            '<div style="margin-bottom:4px;">' + channelBadgeHtml(row.channel) + '</div>' +
            '<div style="font-size:12px; font-weight:600; color:#334155;">' + esc(row.shop_name) + '</div>' +
            '<div style="font-size:11px; color:#64748b; margin-top:2px;">' + esc(formatTimeVn(row.updated_at || row.created_at)) + '</div>' +
          '</td>' +
          '<td style="text-align:right;">' + actionHtml + '</td>' +
        '</tr>'
      );
    }).join('');

    return (
      '<div class="data-card shv-ret-desk-card">' +
        '<table class="data-table">' +
          '<thead>' +
            '<tr>' +
              '<th>Sản phẩm &amp; SKU</th>' +
              '<th>Mã đơn &amp; Mã hoàn</th>' +
              '<th>Phân loại &amp; Lý do</th>' +
              '<th>Vận đơn &amp; Trạng thái kho</th>' +
              '<th>Gian hàng &amp; Cập nhật</th>' +
              '<th style="text-align:right;">Thao tác kho</th>' +
            '</tr>' +
          '</thead>' +
          '<tbody>' + rowsHtml + '</tbody>' +
        '</table>' +
      '</div>'
    );
  }

  function renderMobileCardsHtml() {
    if (state.loading || !state.items.length) return '';
    var cards = state.items.map(function (row) {
      var isDone = row.ui_status === 'RESTOCKED' || row.ui_status === 'DAMAGED';
      var btnHtml = isDone
        ? '<span class="shv-ret-confirmed-note">' + (row.ui_status === 'RESTOCKED' ? 'Đã nhập lại kho' : 'Đã nhận (Hàng hỏng)') + '</span>'
        : '<button type="button" class="r35-btn r35-btn-primary shv-ret-mob-confirm" data-ret-action="open-confirm" data-ret-id="' + esc(row.id) + '">Xác nhận đã nhận hoàn</button>';

      return (
        '<div class="shv-ret-mob-card">' +
          '<div class="shv-ret-mob-head">' +
            '<div>' + channelBadgeHtml(row.channel) + ' <strong style="font-size:12px;">' + esc(row.shop_name) + '</strong></div>' +
            '<span style="font-size:11px; color:#64748b;">' + esc(formatTimeVn(row.updated_at || row.created_at)) + '</span>' +
          '</div>' +
          '<div class="shv-ret-mob-codes">' +
            '<span style="font-weight:700; color:var(--primary); font-family:monospace;">#' + esc(row.order_sn) + '</span> ' + copyChipHtml(row.order_sn, 'mã đơn') +
            '<span style="margin-left:auto; font-weight:700;">' + esc(formatMoney(row.refund_amount || row.total_amount)) + '</span>' +
          '</div>' +
          '<div style="display:flex; flex-wrap:wrap; gap:6px; margin:6px 0;">' +
            typeBadgeHtml(row.return_type) +
            uiStatusBadgeHtml(row.ui_status) +
          '</div>' +
          (row.reason ? '<div class="shv-ret-reason">' + esc(row.reason) + '</div>' : '') +
          '<div style="margin:6px 0;">' + renderItemsSummaryHtml(row.items) + '</div>' +
          '<div class="shv-ret-mob-foot">' + btnHtml + '</div>' +
        '</div>'
      );
    }).join('');
    return '<div class="shv-ret-mob-cards">' + cards + '</div>';
  }

  function renderWorkspace() {
    var root = ensureWorkspaceRoot();
    if (!root) return;
    if (!state.open) {
      root.style.display = 'none';
      return;
    }
    root.style.display = 'block';

    var c = state.counts;
    var typeTabs = [
      { key: 'all', label: 'Tất cả đơn hoàn', cnt: c.all },
      { key: 'FAILED_DELIVERY', label: 'Giao không thành công', cnt: c.failedDelivery },
      { key: 'RETURN_REFUND', label: 'Trả hàng / Hoàn tiền', cnt: c.returnRefund },
    ];
    var statusTabs = [
      { key: 'all', label: 'Tất cả trạng thái', cnt: c.all },
      { key: 'PENDING', label: 'Đang hoàn', cnt: c.pending },
      { key: 'SHIPPER_RETURNED', label: 'Shipper đã trả', cnt: c.shipperReturned },
      { key: 'RESTOCKED', label: 'Đã nhận hàng hoàn', cnt: c.restocked },
      { key: 'LOST', label: 'Thất lạc / Hư hỏng', cnt: c.lost },
    ];

    var headerTabsHtml =
      '<div class="feature-tabs-bar shv-ret-type-tabs">' +
        typeTabs.map(function (t) {
          return '<button type="button" class="feature-tab-btn' + (state.returnType === t.key ? ' active' : '') + '" data-ret-action="set-type" data-ret-val="' + t.key + '">' + esc(t.label) + ' <span class="tab-counter">' + Number(t.cnt || 0) + '</span></button>';
        }).join('') +
      '</div>' +
      '<div class="feature-tabs shv-ret-status-tabs">' +
        statusTabs.map(function (s) {
          return '<button type="button" class="feature-tab-btn' + (state.status === s.key ? ' active' : '') + '" data-ret-action="set-status" data-ret-val="' + s.key + '">' + esc(s.label) + ' (' + Number(s.cnt || 0) + ')</button>';
        }).join('') +
      '</div>';

    var existingBody = root.querySelector('#shv-ret-results-wrap');
    if (existingBody && root.querySelector('#shv-ret-tabs-wrap')) {
      root.querySelector('#shv-ret-tabs-wrap').innerHTML = headerTabsHtml;
      var syncBtn = root.querySelector('[data-ret-action="sync"]');
      if (syncBtn) {
        syncBtn.disabled = Boolean(state.syncing);
        syncBtn.textContent = state.syncing ? 'Đang đồng bộ...' : 'Đồng bộ đơn hoàn';
      }
      existingBody.innerHTML = renderDesktopTableHtml() + renderMobileCardsHtml();
      return;
    }

    root.innerHTML =
      '<div class="shv-ret-header">' +
        '<div>' +
          '<div class="shv-ret-title">Quản lý trả hàng &amp; Giao không thành công</div>' +
          '<div class="shv-ret-sub">Theo dõi đơn hoàn Shopee, Lazada, TikTok Shop và xác nhận nhập lại tồn kho.</div>' +
        '</div>' +
        '<div class="shv-ret-header-actions">' +
          '<button type="button" class="btn btn-outline" data-ret-action="close">Quay lại đơn bán hàng</button>' +
          '<button type="button" class="btn btn-primary" data-ret-action="sync"' + (state.syncing ? ' disabled' : '') + '>' +
            (state.syncing ? 'Đang đồng bộ...' : 'Đồng bộ đơn hoàn') +
          '</button>' +
        '</div>' +
      '</div>' +
      '<div id="shv-ret-tabs-wrap">' + headerTabsHtml + '</div>' +
      '<div class="feature-card shv-ret-toolbar">' +
        '<input type="search" id="shv-ret-search-input" class="search-input" placeholder="Tìm mã đơn, mã trả hàng, vận đơn, SKU..." value="' + esc(state.search) + '" />' +
        '<select id="shv-ret-channel-select" class="select-input" aria-label="Lọc sàn trả hàng">' +
          '<option value="all"' + (state.channel === 'all' ? ' selected' : '') + '>Tất cả sàn</option>' +
          '<option value="shopee"' + (state.channel === 'shopee' ? ' selected' : '') + '>Shopee</option>' +
          '<option value="lazada"' + (state.channel === 'lazada' ? ' selected' : '') + '>Lazada</option>' +
          '<option value="tiktok"' + (state.channel === 'tiktok' ? ' selected' : '') + '>TikTok Shop</option>' +
        '</select>' +
      '</div>' +
      '<div id="shv-ret-results-wrap">' + renderDesktopTableHtml() + renderMobileCardsHtml() + '</div>';
  }

  function ensureConfirmModalMounted() {
    var existing = document.getElementById(MODAL_ID);
    if (existing) return existing;
    var wrap = document.createElement('div');
    wrap.id = MODAL_ID;
    wrap.className = 'modal-backdrop';
    wrap.innerHTML =
      '<div class="modal-box" style="max-width:460px;">' +
        '<div class="modal-header" style="border-bottom:1px solid #f1f5f9; padding:14px 20px;">' +
          '<div style="font-weight:700; font-size:15px; color:#0f172a;">Xác nhận đã nhận hàng hoàn <span id="shv-ret-modal-ordersn" style="color:var(--primary); font-family:monospace;"></span></div>' +
          '<button type="button" class="modal-close-btn" id="shv-ret-modal-close" aria-label="Đóng">✕</button>' +
        '</div>' +
        '<div class="modal-body" style="padding:16px 20px;">' +
          '<div id="shv-ret-modal-items" style="font-size:12.5px; color:#334155; background:#f8fafc; border:1px solid #e2e8f0; border-radius:8px; padding:10px 12px; margin-bottom:12px;"></div>' +
          '<div style="display:flex; flex-direction:column; gap:8px; margin-bottom:12px;">' +
            '<label class="shv-ret-radio-opt">' +
              '<input type="radio" name="shv_ret_condition" value="SELLABLE" checked />' +
              '<span><strong>Hàng còn tốt</strong> — Cộng lại số lượng vào tồn kho bán</span>' +
            '</label>' +
            '<label class="shv-ret-radio-opt">' +
              '<input type="radio" name="shv_ret_condition" value="DAMAGED" />' +
              '<span><strong>Hàng lỗi / Hư hỏng</strong> — Chỉ ghi nhận đã nhận hoàn, không cộng tồn bán</span>' +
            '</label>' +
          '</div>' +
          '<label for="shv-ret-modal-note" style="display:block; font-size:12px; font-weight:600; color:#475569; margin-bottom:6px;">Ghi chú kiểm hàng (tuỳ chọn):</label>' +
          '<textarea id="shv-ret-modal-note" class="text-input" rows="2" maxlength="200" style="width:100%; font-size:12.5px;" placeholder="VD: Hộp móp nhẹ nhưng sản phẩm còn nguyên..."></textarea>' +
        '</div>' +
        '<div class="modal-footer" style="padding:12px 20px; border-top:1px solid #f1f5f9; display:flex; justify-content:flex-end; gap:8px; background:#f8fafc;">' +
          '<button type="button" class="btn btn-outline" id="shv-ret-modal-cancel">Đóng</button>' +
          '<button type="button" class="btn btn-primary" id="shv-ret-modal-submit">Xác nhận nhận hoàn</button>' +
        '</div>' +
      '</div>';
    document.body.appendChild(wrap);

    var closeFn = function () {
      if (typeof window.closeModal === 'function') window.closeModal(MODAL_ID);
      else wrap.classList.remove('active');
    };
    wrap.querySelector('#shv-ret-modal-close')?.addEventListener('click', closeFn);
    wrap.querySelector('#shv-ret-modal-cancel')?.addEventListener('click', closeFn);
    wrap.querySelector('#shv-ret-modal-submit')?.addEventListener('click', submitConfirmReceipt);
    return wrap;
  }

  function openConfirmModal(returnId) {
    var target = state.items.find(function (x) { return x.id === returnId; });
    if (!target) return;
    state.confirmTarget = target;
    var modal = ensureConfirmModalMounted();
    var snEl = document.getElementById('shv-ret-modal-ordersn');
    if (snEl) snEl.textContent = '#' + target.order_sn;
    var itemsEl = document.getElementById('shv-ret-modal-items');
    if (itemsEl) {
      itemsEl.innerHTML = renderItemsSummaryHtml(target.items);
    }
    var radios = modal.querySelectorAll('input[name="shv_ret_condition"]');
    for (var i = 0; i < radios.length; i++) {
      radios[i].checked = radios[i].value === 'SELLABLE';
    }
    var noteEl = document.getElementById('shv-ret-modal-note');
    if (noteEl) noteEl.value = '';
    if (typeof window.openModal === 'function') window.openModal(MODAL_ID);
    else modal.classList.add('active');
  }

  async function submitConfirmReceipt() {
    var target = state.confirmTarget;
    if (!target || state.confirming) return;
    var reqFn = requester();
    if (!reqFn) return;
    var modal = document.getElementById(MODAL_ID);
    var checked = modal ? modal.querySelector('input[name="shv_ret_condition"]:checked') : null;
    var condition = checked && checked.value === 'DAMAGED' ? 'DAMAGED' : 'SELLABLE';
    var noteEl = document.getElementById('shv-ret-modal-note');
    var note = noteEl ? String(noteEl.value || '').trim() : '';

    var submitBtn = document.getElementById('shv-ret-modal-submit');
    state.confirming = true;
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = 'Đang xử lý...';
    }
    try {
      var res = await reqFn('POST', '/api/v1/returns/' + encodeURIComponent(target.id) + '/confirm-receipt', {
        body: { shopId: target.shop_id, condition: condition, note: note },
      });
      if (!res || !res.ok || !res.json || !res.json.success) {
        var errMsg = (res && res.json && res.json.error && res.json.error.message) || 'Không thể xác nhận nhận hoàn';
        if (typeof window.showToast === 'function') window.showToast(esc(errMsg), 3500);
        return;
      }
      var data = res.json.data || {};
      if (typeof window.closeModal === 'function') window.closeModal(MODAL_ID);
      else if (modal) modal.classList.remove('active');

      var msg = condition === 'DAMAGED'
        ? ('Đã ghi nhận nhận hàng hỏng đơn #' + esc(target.order_sn))
        : ('Đã nhận hoàn đơn #' + esc(target.order_sn) + ' (+kho ' + (data.restockedSkus ? data.restockedSkus.length : 0) + ' SKU)');
      if (typeof window.showToast === 'function') window.showToast(msg, 3500);
      await loadReturns();
    } finally {
      state.confirming = false;
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = 'Xác nhận nhận hoàn';
      }
    }
  }

  function getActiveShopFilter() {
    var sel = document.getElementById('filter-shop-select');
    var selVal = sel && sel.value ? String(sel.value).trim() : '';
    if (selVal && selVal !== 'all' && selVal !== 'ALL') return selVal;
    var g = window.activeGlobalShopId ? String(window.activeGlobalShopId).trim() : '';
    if (g && g !== 'all' && g !== 'ALL') return g;
    return '';
  }

  async function loadReturns(options) {
    var reqFn = requester();
    if (!reqFn) return;
    var silent = Boolean(options && options.silent);
    if (!silent) {
      state.loading = true;
      renderWorkspace();
    }
    try {
      var shopFilter = getActiveShopFilter();
      var res = await reqFn('GET', '/api/v1/returns', {
        query: {
          shop_id: shopFilter || undefined,
          channel: state.channel,
          return_type: state.returnType,
          status: state.status,
          search: state.search || undefined,
          limit: 100,
        },
      });
      if (!res || !res.ok || !res.json || !res.json.success) {
        var loadErr = (res && res.json && res.json.error && res.json.error.message) || 'Không tải được danh sách trả hàng';
        if (!silent && typeof window.showToast === 'function') window.showToast(esc(loadErr), 3500);
        return;
      }
      if (res.json.data) {
        state.items = Array.isArray(res.json.data.items) ? res.json.data.items : [];
        if (res.json.data.counts) {
          state.counts = res.json.data.counts;
          updateReturnsBadge(state.counts.all);
        }
      }
    } finally {
      state.loading = false;
      renderWorkspace();
    }
  }

  async function syncReturnsNow() {
    var reqFn = requester();
    if (!reqFn || state.syncing) return;
    state.syncing = true;
    renderWorkspace();
    try {
      var shopFilter = getActiveShopFilter();
      var res = await reqFn('POST', '/api/v1/returns/sync', {
        body: shopFilter ? { shopId: shopFilter } : {},
      });
      if (!res || !res.ok || !res.json || !res.json.success) {
        var syncErr = (res && res.json && res.json.error && res.json.error.message) || 'Không đồng bộ được đơn hoàn';
        if (typeof window.showToast === 'function') window.showToast(esc(syncErr), 3500);
        return;
      }
      if (res.json.data) {
        var d = res.json.data;
        var added = Number(d.upsertedLive || 0) + Number(d.upsertedFromLedger || 0) + Number(d.upsertedFromOrders || 0);
        if (typeof window.showToast === 'function') {
          window.showToast('Đã đồng bộ ' + Number(d.polledShops || 0) + ' gian hàng (' + added + ' cập nhật hoàn)', 3000);
        }
      }
      await loadReturns({ silent: true });
    } finally {
      state.syncing = false;
      renderWorkspace();
    }
  }

  function bindWorkspaceEvents(root) {
    if (!root || root.__shvRetBound) return;
    root.__shvRetBound = true;
    root.addEventListener('click', function (ev) {
      var btn = ev.target && typeof ev.target.closest === 'function' ? ev.target.closest('[data-ret-action]') : null;
      if (!btn) return;
      var action = btn.getAttribute('data-ret-action');
      var val = btn.getAttribute('data-ret-val') || '';
      if (action === 'close') {
        closeReturnsWorkspace();
      } else if (action === 'sync') {
        syncReturnsNow();
      } else if (action === 'set-type') {
        state.returnType = val || 'all';
        loadReturns();
      } else if (action === 'set-status') {
        state.status = val || 'all';
        loadReturns();
      } else if (action === 'open-confirm') {
        openConfirmModal(btn.getAttribute('data-ret-id') || '');
      }
    });
    root.addEventListener('input', function (ev) {
      if (ev.target && ev.target.id === 'shv-ret-search-input') {
        state.search = String(ev.target.value || '').trim();
        if (searchDebounceTimer) clearTimeout(searchDebounceTimer);
        searchDebounceTimer = setTimeout(function () {
          loadReturns({ silent: true });
        }, 250);
      }
    });
    root.addEventListener('change', function (ev) {
      if (ev.target && ev.target.id === 'shv-ret-channel-select') {
        state.channel = String(ev.target.value || 'all');
        loadReturns();
      }
    });
  }

  function openReturnsWorkspace() {
    if (window.OmiHubPrintManager && typeof window.OmiHubPrintManager.isPrintHistoryOpen === 'function' && window.OmiHubPrintManager.isPrintHistoryOpen()) {
      window.OmiHubPrintManager.closePrintHistoryWorkspace();
    }
    if (window.OmiHubWarehouseOps && typeof window.OmiHubWarehouseOps.isWarehouseWorkspaceOpen === 'function' && window.OmiHubWarehouseOps.isWarehouseWorkspaceOpen()) {
      window.OmiHubWarehouseOps.closeWarehouseWorkspace();
    }
    state.open = true;
    toggleNormalOrderContainers(true);
    ensureWorkspaceRoot();
    loadReturns();
  }

  function closeReturnsWorkspace() {
    if (!state.open) return;
    state.open = false;
    toggleNormalOrderContainers(false);
    renderWorkspace();
    if (window.OmiHubOrdersMobile && typeof window.OmiHubOrdersMobile.sync === 'function') {
      window.OmiHubOrdersMobile.sync();
    }
  }

  function isReturnsWorkspaceOpen() {
    return state.open;
  }

  window.OmiHubReturnsManager = {
    openReturnsWorkspace: openReturnsWorkspace,
    closeReturnsWorkspace: closeReturnsWorkspace,
    isReturnsWorkspaceOpen: isReturnsWorkspaceOpen,
    loadReturns: loadReturns,
    syncReturnsNow: syncReturnsNow,
    updateReturnsBadge: updateReturnsBadge,
  };
})(window, document);
