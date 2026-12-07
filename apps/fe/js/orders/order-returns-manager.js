/**
 * OmiHub ERP — Returns & Failed-Delivery Management Workspace (M5 Slice 2 + C2 Separation)
 * Physically separates Desktop Table Workbench (#orders-desktop-workbench-host) from
 * Mobile WebApp 0-<table> Cards + Bottom Sheet (#orders-mobile-webapp-host),
 * with batch receipt confirmation and SKU aggregation ("Xem hàng").
 */
(function (window, document) {
  'use strict';

  var WORKSPACE_ID = 'shv-returns-workspace';
  var MODAL_ID = 'modal-confirm-return-receipt';
  var SKU_MODAL_ID = 'modal-ret-sku-summary';
  var AUTO_REFRESH_INTERVAL_MS = 30000;
  var searchDebounceTimer = null;
  var autoRefreshTimer = null;
  var visibilityHandler = null;
  var inFlightLoad = false;
  var loadRequestSeq = 0;

  var SVG = {
    close: '<svg width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>',
    refresh: '<svg width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" viewBox="0 0 24 24"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>',
    check: '<svg width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><polyline points="20 6 9 17 4 12"/></svg>',
    box: '<svg width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" viewBox="0 0 24 24"><path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/><polyline points="3.27 6.96 12 12.01 20.73 6.96"/><line x1="12" y1="22.08" x2="12" y2="12"/></svg>',
  };

  function toVnDateInputStr(epochMs) {
    var ms = Number(epochMs || 0);
    if (!Number.isFinite(ms) || ms <= 0) return '';
    var d = new Date(ms + 7 * 3600 * 1000);
    if (Number.isNaN(d.getTime())) return '';
    return d.toISOString().slice(0, 10);
  }

  function parseVnDateBoundaryMs(dateStr, endOfDay) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(dateStr || '').trim())) return 0;
    var iso = String(dateStr).trim() + (endOfDay ? 'T23:59:59.999+07:00' : 'T00:00:00.000+07:00');
    var ms = Date.parse(iso);
    return Number.isFinite(ms) ? ms : 0;
  }

  function defaultDatesForPreset(preset) {
    var nowMs = Date.now();
    var daysBack = preset === '7d' ? 6 : preset === '90d' ? 89 : 29;
    return {
      fromDate: toVnDateInputStr(nowMs - daysBack * 86400000),
      toDate: toVnDateInputStr(nowMs),
    };
  }

  var initDates = defaultDatesForPreset('30d');

  var state = {
    open: false,
    loading: false,
    syncing: false,
    confirming: false,
    surfaceOverride: null,
    returnType: 'all',
    status: 'all',
    channel: 'all',
    datePreset: '30d',
    fromDate: initDates.fromDate,
    toDate: initDates.toDate,
    sort: 'updated_desc',
    search: '',
    lastRefreshedAt: 0,
    items: [],
    selectedIds: new Set(),
    counts: {
      all: 0,
      failedDelivery: 0,
      returnRefund: 0,
      lost: 0,
      pending: 0,
      requested: 0,
      waitingShip: 0,
      inTransit: 0,
      shipperReturned: 0,
      restocked: 0,
    },
    channelCounts: {
      all: 0,
      shopee: 0,
      lazada: 0,
      tiktok: 0,
    },
    confirmTarget: null,
    confirmBatchIds: [],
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

  function formatShortTimeVn(epochMs) {
    var ms = Number(epochMs || 0);
    if (!Number.isFinite(ms) || ms <= 0) return '';
    var d = new Date(ms + 7 * 3600 * 1000);
    if (Number.isNaN(d.getTime())) return '';
    var pad = function (n) { return n < 10 ? '0' + n : String(n); };
    return pad(d.getUTCHours()) + ':' + pad(d.getUTCMinutes()) + ' - ' + pad(d.getUTCDate()) + '/' + pad(d.getUTCMonth() + 1) + '/' + d.getUTCFullYear();
  }

  function formatRelativeAgeVi(epochMs) {
    var ms = Number(epochMs || 0);
    if (!Number.isFinite(ms) || ms <= 0) return '';
    var diffDays = Math.floor((Date.now() - ms) / 86400000);
    if (diffDays <= 0) return 'Hôm nay';
    if (diffDays === 1) return '1 ngày trước';
    return diffDays + ' ngày trước';
  }

  function renderOrderStateChipsHtml(row) {
    var chips = [];
    if (Number(row && row.print_count ? row.print_count : 0) > 0) {
      chips.push('<span class="shv-ret-wh-chip is-printed">Đã in</span>');
    }
    var wh = String(row && row.warehouse_status ? row.warehouse_status : '').toUpperCase();
    if (wh === 'DA_DONG_GOI' || wh === 'CHO_GIAO_HANG' || wh === 'DA_GIAO_HANG') {
      chips.push('<span class="shv-ret-wh-chip is-packed">[ ĐÃ ĐÓNG GÓI ]</span>');
    }
    return chips.length ? '<div class="shv-ret-wh-chips">' + chips.join('') + '</div>' : '';
  }

  function renderTrackingPreviewHtml(events, mobileMode) {
    if (!Array.isArray(events) || events.length === 0) return '';
    var wrapCls = mobileMode ? 'shv-ret-mob-timeline' : 'shv-ret-timeline-list';
    return (
      '<div class="' + wrapCls + '">' +
        events.slice(0, 2).map(function (ev, idx) {
          var label = String((ev && (ev.description || ev.title)) || '').trim();
          if (!label) return '';
          var t = formatShortTimeVn(ev.timeMs);
          return (
            '<div class="shv-ret-timeline-item' + (idx === 0 ? ' is-latest' : '') + '">' +
              '<span class="shv-ret-timeline-dot" aria-hidden="true"></span>' +
              '<div class="shv-ret-timeline-body">' +
                '<div class="shv-ret-timeline-text" title="' + esc(label) + '">' + esc(label) + '</div>' +
                (t ? '<div class="shv-ret-timeline-time">' + esc(t) + '</div>' : '') +
              '</div>' +
            '</div>'
          );
        }).join('') +
      '</div>'
    );
  }

  function renderDualTimestampsHtml(row, mobileMode) {
    var createdTs = Number((row && (row.order_created_at || row.created_at)) || 0);
    var updatedTs = Number((row && (row.updated_at || row.created_at)) || 0);
    if (!createdTs && !updatedTs) {
      return '<div class="' + (mobileMode ? 'shv-ret-mob-time' : 'shv-ret-time') + '">Chưa rõ ngày sàn</div>';
    }
    var createdStr = formatTimeVn(createdTs);
    var updatedStr = formatTimeVn(updatedTs);
    var createdRel = formatRelativeAgeVi(createdTs);
    var updatedRel = formatRelativeAgeVi(updatedTs);
    if (mobileMode) {
      return (
        '<div class="shv-ret-mob-times">' +
          (createdStr ? '<span>Tạo: <strong>' + esc(createdStr) + '</strong>' + (createdRel ? ' (' + esc(createdRel) + ')' : '') + '</span>' : '') +
          (updatedStr ? '<span>Cập nhật: <strong>' + esc(updatedStr) + '</strong>' + (updatedRel ? ' (' + esc(updatedRel) + ')' : '') + '</span>' : '') +
        '</div>'
      );
    }
    return (
      '<div class="shv-ret-time-stack">' +
        (createdStr
          ? '<div class="shv-ret-time-row"><span class="shv-ret-time-lbl">Tạo:</span> <span>' + esc(createdStr) + '</span>' + (createdRel ? '<div class="shv-ret-time-rel">' + esc(createdRel) + '</div>' : '') + '</div>'
          : '') +
        (updatedStr
          ? '<div class="shv-ret-time-row"><span class="shv-ret-time-lbl">Cập nhật:</span> <span>' + esc(updatedStr) + '</span>' + (updatedRel ? '<div class="shv-ret-time-rel">' + esc(updatedRel) + '</div>' : '') + '</div>'
          : '') +
      '</div>'
    );
  }

  function isRowNeedsReconcile(row) {
    return Boolean(row && row.ui_status === 'RESTOCKED' && row.needs_restock_reconcile);
  }

  function isRowDone(row) {
    return Boolean(row && ((row.ui_status === 'RESTOCKED' && !row.needs_restock_reconcile) || row.ui_status === 'DAMAGED'));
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

  function uiStatusBadgeHtml(uiStatus, needsReconcile) {
    if (uiStatus === 'RESTOCKED') {
      if (needsReconcile) {
        return '<span class="shv-ret-status-badge is-reconcile-warn">Đã nhận · Chưa cộng sổ kho</span>';
      }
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
    var btnReturns = document.getElementById('btn-period-returns');
    if (btnReturns) btnReturns.classList.toggle('active', Boolean(showReturns));
    var mobRetBtn = document.getElementById('shv-ord-mob-returns-btn');
    if (mobRetBtn) mobRetBtn.classList.toggle('is-active', Boolean(showReturns));

    if (hasRouterHost()) {
      return;
    }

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
        if (rootInHost && rootInHost.parentNode) {
          rootInHost.parentNode.removeChild(rootInHost);
        }
        targetParent.innerHTML = '';
        rootInHost = document.createElement('div');
        rootInHost.id = WORKSPACE_ID;
        rootInHost.className = 'shv-ret-workspace';
        targetParent.appendChild(rootInHost);
        bindWorkspaceEvents(rootInHost);
      }
      return rootInHost;
    }

    // Legacy standalone DOM fallback (for TC-M5S2-04 VM test without OmiHubOrderRouter hosts)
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

  function sanitizeReturnImageUrl(rawUrl) {
    if (typeof window !== 'undefined' && typeof window.sanitizeOrderImageUrl === 'function') {
      return window.sanitizeOrderImageUrl(rawUrl);
    }
    if (typeof rawUrl !== 'string') return '';
    var trimmed = rawUrl.trim();
    if (!trimmed || trimmed.length > 2048 || /[\u0000-\u001f\u007f\s\\"']/.test(trimmed)) {
      return '';
    }
    if (/^\/assets\/[A-Za-z0-9._\-\/]+$/.test(trimmed) && trimmed.indexOf('..') === -1 && trimmed.indexOf('//') !== 0) {
      return trimmed;
    }
    if (!/^https:\/\/[^\s/$.?#].[^\s]*$/i.test(trimmed)) {
      return '';
    }
    try {
      var parsed = new URL(trimmed);
      if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
        return '';
      }
      return parsed.href;
    } catch (_) {
      return '';
    }
  }

  function renderItemThumbHtml(imageUrl, altName) {
    var src = sanitizeReturnImageUrl(imageUrl);
    if (!src) {
      return '<div class="shv-ret-item-thumb-fallback" aria-hidden="true">' + SVG.box + '</div>';
    }
    return (
      '<div class="shv-ret-item-thumb-wrap">' +
        '<img class="shv-ret-item-thumb" src="' + esc(src) + '" alt="' + esc(altName || 'Sản phẩm') + '" loading="lazy" onerror="this.style.display=\'none\';if(this.nextElementSibling)this.nextElementSibling.style.display=\'flex\';" />' +
        '<div class="shv-ret-item-thumb-fallback" style="display:none;" aria-hidden="true">' + SVG.box + '</div>' +
      '</div>'
    );
  }

  function renderItemsSummaryHtml(items) {
    if (!Array.isArray(items) || items.length === 0) {
      return '<div class="shv-ret-empty-sku">Chưa có chi tiết sản phẩm</div>';
    }
    var visible = items.slice(0, 3).map(function (it) {
      var itemName = String(it.item_name || it.sku || '');
      var whName = String(it.warehouse_product_name || '').trim();
      var variantName = String(it.variant_name || '').trim();
      var unitPrice = Number(it.price || 0);
      var qty = Number(it.quantity || 1);
      var showWhLine = whName && whName.toLowerCase() !== itemName.toLowerCase();
      var stockBadge = it.warehouse_linked
        ? '<span class="shv-ret-sku-link is-linked">Kho: <strong>' + esc(it.master_sku) + '</strong>' + (it.available_stock !== null && it.available_stock !== undefined ? (' · Tồn ' + Number(it.available_stock)) : '') + '</span>'
        : '<span class="shv-ret-sku-link is-unlinked">Chưa nối SKU kho</span>';

      return (
        '<div class="shv-ret-item-row is-enriched">' +
          renderItemThumbHtml(it.image_url, itemName) +
          '<div class="shv-ret-item-body">' +
            '<div class="shv-ret-item-name" title="' + esc(itemName) + '">' + esc(itemName) + '</div>' +
            (variantName ? '<div class="shv-ret-item-variant">Phân loại: ' + esc(variantName) + '</div>' : '') +
            (showWhLine ? '<div class="shv-ret-item-whname" title="' + esc(whName) + '">SP kho: ' + esc(whName) + '</div>' : '') +
            '<div class="shv-ret-item-meta">' +
              '<span>SKU: <strong>' + esc(it.sku) + '</strong></span>' +
              copyChipHtml(it.sku, 'SKU') +
              '<span class="shv-ret-item-price">' + (unitPrice > 0 ? esc(formatMoney(unitPrice)) + ' × ' : 'x') + qty + '</span>' +
            '</div>' +
            '<div class="shv-ret-item-core">' + stockBadge + '</div>' +
          '</div>' +
        '</div>'
      );
    }).join('');

    if (items.length > 3) {
      visible += '<div class="shv-ret-muted" style="margin-top:4px;">+' + (items.length - 3) + ' sản phẩm khác trong đơn</div>';
    }
    return visible;
  }

  function renderFinanceCoreHtml(row) {
    var fin = row && row.finance_summary ? row.finance_summary : null;
    var buyerPaid = fin && fin.buyer_paid_vnd !== null && fin.buyer_paid_vnd !== undefined
      ? Number(fin.buyer_paid_vnd)
      : Number(row.total_amount || 0);
    var refundAmt = Number(row.refund_amount || buyerPaid || 0);
    var payLabel = fin && fin.payment_method_label ? (' (' + fin.payment_method_label + ')') : '';
    var st = fin && fin.settlement_status ? String(fin.settlement_status) : 'MISSING';
    var badgeHtml = '';
    if (st === 'VERIFIED_SETTLED') {
      badgeHtml = '<span class="shv-ret-fin-badge is-settled">Đã đối soát</span>';
    } else if (st === 'ESTIMATED') {
      badgeHtml = '<span class="shv-ret-fin-badge is-est">Tạm tính</span>';
    } else if (st === 'CANCELLED') {
      badgeHtml = '<span class="shv-ret-fin-badge is-cancel">Hoàn / Huỷ</span>';
    } else {
      badgeHtml = '<span class="shv-ret-fin-badge is-missing">Chờ đối soát</span>';
    }
    var netLine = '';
    if (fin && fin.net_income_vnd !== null && fin.net_income_vnd !== undefined) {
      netLine =
        '<div class="shv-ret-fin-sub">Thực nhận: <strong>' + esc(formatMoney(fin.net_income_vnd)) + '</strong>' +
        (fin.pure_platform_fees_vnd !== null && fin.pure_platform_fees_vnd !== undefined
          ? (' · Phí sàn: ' + esc(formatMoney(Math.abs(fin.pure_platform_fees_vnd))))
          : '') +
        '</div>';
    }
    return (
      '<div class="shv-ret-fin-block">' +
        (buyerPaid > 0 ? '<div class="shv-ret-fin-row"><span>Đơn gốc:</span><strong>' + esc(formatMoney(buyerPaid)) + '</strong>' + (payLabel ? '<span class="shv-ret-muted">' + esc(payLabel) + '</span>' : '') + '</div>' : '') +
        '<div class="shv-ret-refund-amt">Hoàn: ' + esc(formatMoney(refundAmt)) + ' ' + badgeHtml + '</div>' +
        netLine +
      '</div>'
    );
  }

  function renderChannelFilterPillsHtml() {
    var cc = state.channelCounts || { all: 0, shopee: 0, lazada: 0, tiktok: 0 };
    var defs = [
      { key: 'all', label: 'Tất cả sàn', cnt: cc.all },
      { key: 'shopee', label: 'Shopee', cnt: cc.shopee },
      { key: 'lazada', label: 'Lazada', cnt: cc.lazada },
      { key: 'tiktok', label: 'TikTok Shop', cnt: cc.tiktok },
    ];
    return (
      '<div class="shv-ret-ch-pills">' +
        defs.map(function (d) {
          return '<button type="button" class="shv-ret-ch-pill' + (state.channel === d.key ? ' active' : '') + '" data-ret-action="set-channel" data-ret-val="' + d.key + '">' + esc(d.label) + ' <span>(' + Number(d.cnt || 0) + ')</span></button>';
        }).join('') +
      '</div>'
    );
  }

  function getSelectableItems() {
    return state.items.filter(function (row) { return row && !isRowDone(row); });
  }

  function syncSelectedIdsWithItems() {
    var existing = new Set(getSelectableItems().map(function (r) { return r.id; }));
    var next = new Set();
    state.selectedIds.forEach(function (id) {
      if (existing.has(id)) next.add(id);
    });
    state.selectedIds = next;
  }

  function renderDesktopTableHtml() {
    if (state.loading) {
      return '<div class="shv-ret-empty">Đang tải danh sách trả hàng / giao không thành công...</div>';
    }
    if (!state.items.length) {
      return (
        '<div class="shv-ret-empty">' +
          '<div class="shv-ret-empty-title">Chưa có đơn nào trong mục này</div>' +
          '<div class="shv-ret-empty-sub">Hệ thống tự động đồng bộ realtime từ Shopee, Lazada và TikTok Shop. Bạn có thể chuyển tab hoặc đổi khoảng ngày để xem thêm.</div>' +
          '<button type="button" class="btn btn-outline btn-sm" data-ret-action="sync">Kiểm tra đồng bộ ngay</button>' +
        '</div>'
      );
    }

    var selectable = getSelectableItems();
    var allChecked = selectable.length > 0 && selectable.every(function (r) { return state.selectedIds.has(r.id); });

    var rowsHtml = state.items.map(function (row) {
      var needsReconcile = isRowNeedsReconcile(row);
      var done = isRowDone(row);
      var checked = !done && state.selectedIds.has(row.id);
      var checkboxCell = done
        ? '<td class="shv-ret-cb-cell"><span class="shv-ret-cb-done">-</span></td>'
        : '<td class="shv-ret-cb-cell"><input type="checkbox" class="shv-ret-row-cb" data-ret-select="' + esc(row.id) + '" aria-label="Chọn đơn ' + esc(row.order_sn) + '"' + (checked ? ' checked' : '') + ' /></td>';
      var qtyNote = Number(row.restocked_ledger_qty || 0) > 0 ? (' (+' + Number(row.restocked_ledger_qty) + ')') : '';
      var actionHtml = needsReconcile
        ? '<div class="shv-ret-reconcile-wrap"><div class="shv-ret-reconcile-warn">Chưa cộng sổ kho (0 SKU)</div><button type="button" class="btn btn-primary btn-sm shv-ret-confirm-btn" data-ret-action="open-confirm" data-ret-id="' + esc(row.id) + '">Nhập kho bổ sung</button></div>'
        : done
          ? '<span class="shv-ret-confirmed-note">' + (row.ui_status === 'RESTOCKED' ? ('Đã nhập kho' + qtyNote) : 'Đã nhận (Hỏng)') + '</span>'
          : '<button type="button" class="btn btn-primary btn-sm shv-ret-confirm-btn" data-ret-action="open-confirm" data-ret-id="' + esc(row.id) + '">Xác nhận đã nhận hoàn</button>';
      var returnIdLine = row.return_sn && row.return_sn !== row.order_sn
        ? '<div class="shv-ret-subcode">Mã hoàn: <span>' + esc(row.return_sn) + '</span> ' + copyChipHtml(row.return_sn, 'mã hoàn') + '</div>'
        : '';
      var trackingLine = row.tracking_number
        ? '<div><strong>' + esc(row.tracking_number) + '</strong> ' + copyChipHtml(row.tracking_number, 'mã vận đơn') + '</div>'
        : '<div class="shv-ret-muted">Chưa có MVĐ</div>';

      var reasonDisplay = row.reason_vi || row.reason;
      return (
        '<tr>' +
          checkboxCell +
          '<td>' + renderItemsSummaryHtml(row.items) + '</td>' +
          '<td>' +
            '<div class="shv-ret-ordersn">#' + esc(row.order_sn) + ' ' + copyChipHtml(row.order_sn, 'mã đơn') + '</div>' +
            renderOrderStateChipsHtml(row) +
            returnIdLine +
            (row.buyer_name ? '<div class="shv-ret-buyer">Khách: ' + esc(row.buyer_name) + '</div>' : '') +
          '</td>' +
          '<td>' +
            '<div class="shv-ret-type-wrap">' + typeBadgeHtml(row.return_type) + '</div>' +
            renderFinanceCoreHtml(row) +
            (reasonDisplay ? '<div class="shv-ret-reason" title="' + esc(reasonDisplay) + '">' + esc(reasonDisplay) + '</div>' : '') +
          '</td>' +
          '<td>' +
            trackingLine +
            (row.shipping_carrier ? '<div class="shv-ret-carrier">' + esc(row.shipping_carrier) + '</div>' : '') +
            '<div class="shv-ret-status-wrap">' + uiStatusBadgeHtml(row.ui_status, needsReconcile) + '</div>' +
            renderTrackingPreviewHtml(row.tracking_events, false) +
          '</td>' +
          '<td>' +
            '<div class="shv-ret-ch-wrap">' + channelBadgeHtml(row.channel) + '</div>' +
            '<div class="shv-ret-shop-name">' + esc(row.shop_name) + '</div>' +
            renderDualTimestampsHtml(row, false) +
          '</td>' +
          '<td class="shv-ret-act-cell">' + actionHtml + '</td>' +
        '</tr>'
      );
    }).join('');

    return (
      '<div class="data-card shv-ret-desk-card">' +
        '<table class="data-table shv-ret-table">' +
          '<thead>' +
            '<tr>' +
              '<th class="shv-ret-cb-th"><input type="checkbox" id="shv-ret-select-all" aria-label="Chọn tất cả đơn hoàn chưa xác nhận"' + (allChecked ? ' checked' : '') + ' /></th>' +
              '<th>Sản phẩm &amp; SKU</th>' +
              '<th>Mã đơn &amp; Mã hoàn</th>' +
              '<th>Phân loại &amp; Lý do</th>' +
              '<th>Vận đơn &amp; Hành trình</th>' +
              '<th>Gian hàng &amp; Thời gian</th>' +
              '<th style="text-align:right;">Thao tác kho</th>' +
            '</tr>' +
          '</thead>' +
          '<tbody>' + rowsHtml + '</tbody>' +
        '</table>' +
      '</div>'
    );
  }

  function renderMobileCardsHtml() {
    if (state.loading) {
      return '<div class="shv-mob-empty-state">Đang tải danh sách trả hàng...</div>';
    }
    if (!state.items.length) {
      return (
        '<div class="shv-mob-empty-state">' +
          '<div class="shv-ret-empty-title">Chưa có đơn nào trong mục này</div>' +
          '<div class="shv-ret-muted" style="margin-top:4px;">Tự động đồng bộ realtime từ các sàn.</div>' +
          '<button type="button" class="r35-btn r35-btn-sm" style="margin-top:10px;" data-ret-action="sync">Kiểm tra ngay</button>' +
        '</div>'
      );
    }

    var cards = state.items.map(function (row) {
      var needsReconcile = isRowNeedsReconcile(row);
      var done = isRowDone(row);
      var checked = !done && state.selectedIds.has(row.id);
      var cbHtml = done
        ? ''
        : '<input type="checkbox" class="shv-ord-mob-cb shv-ret-mob-cb" data-ret-select="' + esc(row.id) + '" aria-label="Chọn đơn hoàn ' + esc(row.order_sn) + '"' + (checked ? ' checked' : '') + ' />';
      var qtyNote = Number(row.restocked_ledger_qty || 0) > 0 ? (' (+' + Number(row.restocked_ledger_qty) + ')') : '';
      var btnHtml = needsReconcile
        ? '<div class="shv-ret-reconcile-wrap"><div class="shv-ret-reconcile-warn">Chưa cộng sổ kho (0 SKU)</div><button type="button" class="r35-btn r35-btn-primary shv-ret-mob-confirm" data-ret-action="open-confirm" data-ret-id="' + esc(row.id) + '">Nhập kho bổ sung</button></div>'
        : done
          ? '<span class="shv-ret-confirmed-note">' + (row.ui_status === 'RESTOCKED' ? ('Đã nhập lại kho' + qtyNote) : 'Đã nhận (Hàng hỏng)') + '</span>'
          : '<button type="button" class="r35-btn r35-btn-primary shv-ret-mob-confirm" data-ret-action="open-confirm" data-ret-id="' + esc(row.id) + '">Xác nhận đã nhận hoàn</button>';

      var reasonDisplayMob = row.reason_vi || row.reason;
      return (
        '<div class="shv-ret-mob-card' + (checked ? ' is-selected' : '') + '">' +
          '<div class="shv-ret-mob-head">' +
            '<div class="shv-ret-mob-head-left">' + cbHtml + channelBadgeHtml(row.channel) + ' <strong class="shv-ret-mob-shop">' + esc(row.shop_name) + '</strong></div>' +
          '</div>' +
          renderDualTimestampsHtml(row, true) +
          '<div class="shv-ret-mob-codes">' +
            '<span class="shv-ret-mob-sn">#' + esc(row.order_sn) + '</span> ' + copyChipHtml(row.order_sn, 'mã đơn') +
          '</div>' +
          renderOrderStateChipsHtml(row) +
          '<div class="shv-ret-mob-badges">' +
            typeBadgeHtml(row.return_type) +
            uiStatusBadgeHtml(row.ui_status, needsReconcile) +
          '</div>' +
          renderFinanceCoreHtml(row) +
          (row.tracking_number ? '<div class="shv-ret-mob-trk">MVĐ: <strong>' + esc(row.tracking_number) + '</strong>' + (row.shipping_carrier ? (' · ' + esc(row.shipping_carrier)) : '') + '</div>' : '') +
          renderTrackingPreviewHtml(row.tracking_events, true) +
          (reasonDisplayMob ? '<div class="shv-ret-reason">' + esc(reasonDisplayMob) + '</div>' : '') +
          '<div class="shv-ret-mob-items">' + renderItemsSummaryHtml(row.items) + '</div>' +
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
    syncSelectedIdsWithItems();

    var surface = resolveSurface();
    var c = state.counts;
    var typeTabs = [
      { key: 'all', label: 'Tất cả đơn hoàn', cnt: c.all },
      { key: 'FAILED_DELIVERY', label: 'Giao không thành công', cnt: c.failedDelivery },
      { key: 'RETURN_REFUND', label: 'Trả hàng / Hoàn tiền', cnt: c.returnRefund },
    ];
    var subAllCount =
      state.returnType === 'RETURN_REFUND'
        ? c.returnRefund
        : state.returnType === 'FAILED_DELIVERY'
          ? c.failedDelivery
          : c.all;
    var statusTabs = state.returnType === 'RETURN_REFUND'
      ? [
          { key: 'all', label: 'Tất cả trạng thái', cnt: subAllCount },
          { key: 'REQUESTED', label: 'Yêu cầu trả hàng', cnt: c.requested || 0 },
          { key: 'WAITING_SHIP', label: 'Khách trả, chờ gửi', cnt: c.waitingShip || 0 },
          { key: 'IN_TRANSIT', label: 'Khách trả, đang hoàn', cnt: c.inTransit || 0 },
          { key: 'SHIPPER_RETURNED', label: 'Shipper đã trả', cnt: c.shipperReturned },
          { key: 'RESTOCKED', label: 'Đã nhận hàng hoàn', cnt: c.restocked },
          { key: 'LOST', label: 'Thất lạc / Hư hỏng', cnt: c.lost },
        ]
      : [
          { key: 'all', label: 'Tất cả trạng thái', cnt: subAllCount },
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
      '</div>' +
      renderChannelFilterPillsHtml();

    var selCount = state.selectedIds.size;
    var bodyContent = surface === 'mobile' ? renderMobileCardsHtml() : renderDesktopTableHtml();
    var batchBtnHtml = selCount > 0
      ? '<button type="button" class="btn btn-primary" data-ret-action="open-batch-confirm">' + SVG.check + ' <span>Xác nhận hoàn hàng loạt (' + selCount + ')</span></button>'
      : '<button type="button" class="btn btn-outline" data-ret-action="open-batch-confirm" disabled>' + SVG.check + ' <span>Xác nhận hoàn hàng loạt (0)</span></button>';
    var skuBtnHtml = '<button type="button" class="btn btn-outline" data-ret-action="open-sku-summary">' + SVG.box + ' <span>Xem hàng' + (selCount > 0 ? (' (' + selCount + ' đơn)') : '') + '</span></button>';

    var existingBody = root.querySelector('#shv-ret-results-wrap');
    if (existingBody && root.querySelector('#shv-ret-tabs-wrap')) {
      root.querySelector('#shv-ret-tabs-wrap').innerHTML = headerTabsHtml;
      var actionSlot = root.querySelector('#shv-ret-batch-slot');
      if (actionSlot) {
        actionSlot.innerHTML = batchBtnHtml + skuBtnHtml;
      }
      var syncBtn = root.querySelector('[data-ret-action="sync"]');
      if (syncBtn) {
        syncBtn.disabled = Boolean(state.syncing);
        syncBtn.textContent = state.syncing ? 'Đang đồng bộ...' : (surface === 'mobile' ? 'Đồng bộ' : 'Đồng bộ ngay');
      }
      var subEl = root.querySelector('.shv-ret-sub');
      if (subEl) {
        subEl.textContent = formatAutoSyncStatusText();
      }
      var dpSel = root.querySelector('#shv-ret-date-preset');
      if (dpSel) dpSel.value = state.datePreset;
      var sortSel = root.querySelector('#shv-ret-sort-select');
      if (sortSel) sortSel.value = state.sort;
      var customWrap = root.querySelector('.shv-ret-custom-dates');
      if (customWrap) customWrap.style.display = state.datePreset === 'custom' ? (surface === 'mobile' ? 'flex' : 'inline-flex') : 'none';
      existingBody.innerHTML = bodyContent;
      return;
    }

    var datePresetOptionsHtml =
      '<option value="7d"' + (state.datePreset === '7d' ? ' selected' : '') + '>7 ngày gần nhất</option>' +
      '<option value="30d"' + (state.datePreset === '30d' ? ' selected' : '') + '>30 ngày gần nhất</option>' +
      '<option value="90d"' + (state.datePreset === '90d' ? ' selected' : '') + '>90 ngày gần nhất</option>' +
      '<option value="all"' + (state.datePreset === 'all' ? ' selected' : '') + '>Tất cả thời gian</option>' +
      '<option value="custom"' + (state.datePreset === 'custom' ? ' selected' : '') + '>Tuỳ chọn ngày</option>';

    var sortOptionsHtml =
      '<option value="updated_desc"' + (state.sort === 'updated_desc' ? ' selected' : '') + '>Cập nhật mới -> cũ</option>' +
      '<option value="updated_asc"' + (state.sort === 'updated_asc' ? ' selected' : '') + '>Cập nhật cũ -> mới</option>' +
      '<option value="created_desc"' + (state.sort === 'created_desc' ? ' selected' : '') + '>Tạo đơn mới -> cũ</option>' +
      '<option value="created_asc"' + (state.sort === 'created_asc' ? ' selected' : '') + '>Tạo đơn cũ -> mới</option>';

    if (surface === 'mobile') {
      root.innerHTML =
        '<div class="shv-ret-mob-topbar">' +
          '<div class="shv-ret-mob-title">Quản lý trả hàng</div>' +
          '<div class="shv-ret-mob-top-actions">' +
            '<button type="button" class="r35-btn r35-btn-sm" data-ret-action="open-sku-summary">' + SVG.box + ' <span>Xem hàng</span></button>' +
            '<button type="button" class="r35-btn r35-btn-sm" data-ret-action="sync"' + (state.syncing ? ' disabled' : '') + '>' + (state.syncing ? 'Đang đồng bộ...' : 'Đồng bộ') + '</button>' +
          '</div>' +
        '</div>' +
        '<div id="shv-ret-tabs-wrap">' + headerTabsHtml + '</div>' +
        '<div class="shv-mob-toolbar-bar shv-ret-mob-search-row">' +
          '<input type="search" id="shv-ret-search-input" class="shv-mob-search-inp" style="padding-left:12px;" placeholder="Tìm mã đơn, mã hoàn, MVĐ, SKU..." value="' + esc(state.search) + '" />' +
          '<select id="shv-ret-channel-select" class="r35-select shv-ret-mob-ch-sel" aria-label="Lọc sàn trả hàng">' +
            '<option value="all"' + (state.channel === 'all' ? ' selected' : '') + '>Mọi sàn</option>' +
            '<option value="shopee"' + (state.channel === 'shopee' ? ' selected' : '') + '>Shopee</option>' +
            '<option value="lazada"' + (state.channel === 'lazada' ? ' selected' : '') + '>Lazada</option>' +
            '<option value="tiktok"' + (state.channel === 'tiktok' ? ' selected' : '') + '>TikTok</option>' +
          '</select>' +
        '</div>' +
        '<div class="shv-ret-mob-filter-row">' +
          '<select id="shv-ret-date-preset" class="r35-select shv-ret-mob-date-sel" aria-label="Khoảng ngày">' + datePresetOptionsHtml + '</select>' +
          '<select id="shv-ret-sort-select" class="r35-select shv-ret-mob-sort-sel" aria-label="Sắp xếp">' + sortOptionsHtml + '</select>' +
          '<div class="shv-ret-custom-dates shv-ret-mob-custom-dates" style="display:' + (state.datePreset === 'custom' ? 'flex' : 'none') + ';">' +
            '<input type="date" id="shv-ret-from-date" class="r35-select shv-ret-date-inp" aria-label="Từ ngày" value="' + esc(state.fromDate) + '" />' +
            '<span class="shv-ret-date-sep">→</span>' +
            '<input type="date" id="shv-ret-to-date" class="r35-select shv-ret-date-inp" aria-label="Đến ngày" value="' + esc(state.toDate) + '" />' +
          '</div>' +
        '</div>' +
        '<div id="shv-ret-batch-slot" class="shv-ret-mob-batch-bar">' + batchBtnHtml + skuBtnHtml + '</div>' +
        '<div id="shv-ret-results-wrap">' + bodyContent + '</div>';
      return;
    }

    root.innerHTML =
      '<div class="shv-ret-header">' +
        '<div>' +
          '<div class="shv-ret-title">Quản lý trả hàng &amp; Giao không thành công</div>' +
          '<div class="shv-ret-sub">' + esc(formatAutoSyncStatusText()) + '</div>' +
        '</div>' +
        '<div class="shv-ret-header-actions">' +
          '<span id="shv-ret-batch-slot" class="shv-ret-batch-slot">' + batchBtnHtml + skuBtnHtml + '</span>' +
          '<button type="button" class="btn btn-outline" data-ret-action="close">Quay lại đơn bán hàng</button>' +
          '<button type="button" class="btn btn-outline" data-ret-action="sync"' + (state.syncing ? ' disabled' : '') + '>' +
            (state.syncing ? 'Đang đồng bộ...' : 'Đồng bộ ngay') +
          '</button>' +
        '</div>' +
      '</div>' +
      '<div id="shv-ret-tabs-wrap">' + headerTabsHtml + '</div>' +
      '<div class="feature-card shv-ret-toolbar">' +
        '<input type="search" id="shv-ret-search-input" class="search-input" placeholder="Tìm mã đơn, mã trả hàng, vận đơn, SKU..." value="' + esc(state.search) + '" />' +
        '<select id="shv-ret-date-preset" class="select-input shv-ret-date-sel" aria-label="Khoảng ngày">' + datePresetOptionsHtml + '</select>' +
        '<div class="shv-ret-custom-dates" style="display:' + (state.datePreset === 'custom' ? 'inline-flex' : 'none') + ';">' +
          '<input type="date" id="shv-ret-from-date" class="select-input shv-ret-date-inp" aria-label="Từ ngày" value="' + esc(state.fromDate) + '" />' +
          '<span class="shv-ret-date-sep">→</span>' +
          '<input type="date" id="shv-ret-to-date" class="select-input shv-ret-date-inp" aria-label="Đến ngày" value="' + esc(state.toDate) + '" />' +
        '</div>' +
        '<select id="shv-ret-channel-select" class="select-input" aria-label="Lọc sàn trả hàng">' +
          '<option value="all"' + (state.channel === 'all' ? ' selected' : '') + '>Tất cả sàn</option>' +
          '<option value="shopee"' + (state.channel === 'shopee' ? ' selected' : '') + '>Shopee</option>' +
          '<option value="lazada"' + (state.channel === 'lazada' ? ' selected' : '') + '>Lazada</option>' +
          '<option value="tiktok"' + (state.channel === 'tiktok' ? ' selected' : '') + '>TikTok Shop</option>' +
        '</select>' +
        '<select id="shv-ret-sort-select" class="select-input shv-ret-sort-sel" aria-label="Sắp xếp đơn hoàn">' + sortOptionsHtml + '</select>' +
      '</div>' +
      '<div id="shv-ret-results-wrap">' + bodyContent + '</div>';
  }

  function ensureConfirmModalMounted() {
    var existing = document.getElementById(MODAL_ID);
    if (existing) return existing;
    var wrap = document.createElement('div');
    wrap.id = MODAL_ID;
    wrap.className = 'modal-backdrop';
    wrap.innerHTML =
      '<div class="modal-box shv-ret-confirm-box">' +
        '<div class="modal-header shv-ret-modal-hdr">' +
          '<div class="shv-ret-modal-title">Xác nhận đã nhận hàng hoàn <span id="shv-ret-modal-ordersn" class="shv-ret-modal-sn"></span></div>' +
          '<button type="button" class="modal-close-btn" id="shv-ret-modal-close" aria-label="Đóng">' + SVG.close + '</button>' +
        '</div>' +
        '<div class="modal-body shv-ret-modal-body">' +
          '<div id="shv-ret-modal-items" class="shv-ret-modal-items"></div>' +
          '<div id="shv-ret-modal-warn" class="shv-ret-modal-warn" style="display:none;"></div>' +
          '<div id="shv-ret-modal-error" class="shv-ret-modal-error" style="display:none;"></div>' +
          '<div class="shv-ret-radio-group">' +
            '<label class="shv-ret-radio-opt">' +
              '<input type="radio" name="shv_ret_condition" value="SELLABLE" checked />' +
              '<span><strong>Hàng còn tốt</strong> — Cộng lại số lượng vào tồn kho bán</span>' +
            '</label>' +
            '<label class="shv-ret-radio-opt">' +
              '<input type="radio" name="shv_ret_condition" value="DAMAGED" />' +
              '<span><strong>Hàng lỗi / Hư hỏng</strong> — Chỉ ghi nhận đã nhận hoàn, không cộng tồn bán</span>' +
            '</label>' +
          '</div>' +
          '<label for="shv-ret-modal-note" class="shv-ret-note-lbl">Ghi chú kiểm hàng (tuỳ chọn):</label>' +
          '<textarea id="shv-ret-modal-note" class="text-input shv-ret-note-ta" rows="2" maxlength="200" placeholder="VD: Hộp móp nhẹ nhưng sản phẩm còn nguyên..."></textarea>' +
        '</div>' +
        '<div class="modal-footer shv-ret-modal-ftr">' +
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

  function renderModalUnmappedWarning(unmappedSkus) {
    var warnEl = document.getElementById('shv-ret-modal-warn');
    if (!warnEl) return;
    if (!Array.isArray(unmappedSkus) || unmappedSkus.length === 0) {
      warnEl.style.display = 'none';
      warnEl.textContent = '';
      return;
    }
    warnEl.style.display = 'block';
    warnEl.textContent = 'Lưu ý: Đơn có SKU chưa liên kết kho (' + unmappedSkus.join(', ') + '). Nếu chọn Hàng còn tốt và không có SKU nào nối kho, hệ thống sẽ giữ nguyên đơn chưa nhập kho cho tới khi bạn liên kết SKU.';
  }

  function clearModalError() {
    var errEl = document.getElementById('shv-ret-modal-error');
    if (!errEl) return;
    errEl.style.display = 'none';
    errEl.textContent = '';
  }

  function openConfirmModal(returnId) {
    var target = state.items.find(function (x) { return x.id === returnId; });
    if (!target) return;
    state.confirmTarget = target;
    state.confirmBatchIds = [];
    var modal = ensureConfirmModalMounted();
    modal.classList.toggle('shv-mob-sheet-mode', resolveSurface() === 'mobile');
    var snEl = document.getElementById('shv-ret-modal-ordersn');
    if (snEl) snEl.textContent = '#' + target.order_sn;
    var itemsEl = document.getElementById('shv-ret-modal-items');
    if (itemsEl) itemsEl.innerHTML = renderItemsSummaryHtml(target.items);
    var unmappedInTarget = (Array.isArray(target.items) ? target.items : [])
      .filter(function (it) { return !it.warehouse_linked && !it.master_sku; })
      .map(function (it) { return String(it.sku || it.item_name || '').trim(); })
      .filter(Boolean);
    renderModalUnmappedWarning(unmappedInTarget);
    clearModalError();
    var radios = modal.querySelectorAll('input[name="shv_ret_condition"]');
    for (var i = 0; i < radios.length; i++) radios[i].checked = radios[i].value === 'SELLABLE';
    var noteEl = document.getElementById('shv-ret-modal-note');
    if (noteEl) noteEl.value = '';
    if (typeof window.openModal === 'function') window.openModal(MODAL_ID);
    else modal.classList.add('active');
  }

  function openBatchConfirmModal() {
    var ids = Array.from(state.selectedIds);
    if (ids.length === 0) {
      if (typeof window.showToast === 'function') window.showToast('Vui lòng chọn ít nhất 1 đơn hoàn chưa xác nhận.', 2600);
      return;
    }
    state.confirmTarget = null;
    state.confirmBatchIds = ids;
    var modal = ensureConfirmModalMounted();
    modal.classList.toggle('shv-mob-sheet-mode', resolveSurface() === 'mobile');
    var snEl = document.getElementById('shv-ret-modal-ordersn');
    if (snEl) snEl.textContent = '(' + ids.length + ' đơn hàng loạt)';
    var selectedRows = state.items.filter(function (x) { return state.selectedIds.has(x.id); });
    var itemsEl = document.getElementById('shv-ret-modal-items');
    if (itemsEl) {
      itemsEl.innerHTML = selectedRows.slice(0, 8).map(function (r) {
        return '<div class="shv-ret-batch-preview-row"><strong>#' + esc(r.order_sn) + '</strong> · ' + esc(r.shop_name) + '</div>';
      }).join('') + (selectedRows.length > 8 ? '<div class="shv-ret-muted">+' + (selectedRows.length - 8) + ' đơn khác</div>' : '');
    }
    var unmappedSet = [];
    selectedRows.forEach(function (r) {
      (Array.isArray(r.items) ? r.items : []).forEach(function (it) {
        if (!it.warehouse_linked && !it.master_sku) {
          var s = String(it.sku || '').trim();
          if (s && unmappedSet.indexOf(s) === -1) unmappedSet.push(s);
        }
      });
    });
    renderModalUnmappedWarning(unmappedSet);
    clearModalError();
    var radios = modal.querySelectorAll('input[name="shv_ret_condition"]');
    for (var i = 0; i < radios.length; i++) radios[i].checked = radios[i].value === 'SELLABLE';
    var noteEl = document.getElementById('shv-ret-modal-note');
    if (noteEl) noteEl.value = '';
    if (typeof window.openModal === 'function') window.openModal(MODAL_ID);
    else modal.classList.add('active');
  }

  function ensureSkuSummaryModalMounted() {
    var existing = document.getElementById(SKU_MODAL_ID);
    if (existing) return existing;
    var wrap = document.createElement('div');
    wrap.id = SKU_MODAL_ID;
    wrap.className = 'modal-backdrop';
    wrap.innerHTML =
      '<div class="modal-box" style="max-width:640px;">' +
        '<div class="modal-header shv-ret-modal-hdr">' +
          '<div class="shv-ret-modal-title">Tổng hợp sản phẩm hoàn (<span id="shv-ret-sku-order-cnt">0</span> đơn)</div>' +
          '<button type="button" class="modal-close-btn" id="shv-ret-sku-close" aria-label="Đóng">' + SVG.close + '</button>' +
        '</div>' +
        '<div class="modal-body shv-ret-modal-body" id="shv-ret-sku-body"></div>' +
        '<div class="modal-footer shv-ret-modal-ftr">' +
          '<button type="button" class="btn btn-outline" id="shv-ret-sku-done">Đóng</button>' +
        '</div>' +
      '</div>';
    document.body.appendChild(wrap);
    var closeFn = function () {
      if (typeof window.closeModal === 'function') window.closeModal(SKU_MODAL_ID);
      else wrap.classList.remove('active');
    };
    wrap.querySelector('#shv-ret-sku-close')?.addEventListener('click', closeFn);
    wrap.querySelector('#shv-ret-sku-done')?.addEventListener('click', closeFn);
    return wrap;
  }

  function openSkuSummaryModal() {
    var sourceRows = state.selectedIds.size > 0
      ? state.items.filter(function (x) { return state.selectedIds.has(x.id); })
      : state.items;
    var skuMap = new Map();
    sourceRows.forEach(function (row) {
      (Array.isArray(row.items) ? row.items : []).forEach(function (it) {
        var key = String(it.sku || it.item_name || 'NOSKU').trim();
        var prev = skuMap.get(key);
        var qty = Number(it.quantity || 1);
        if (prev) {
          prev.qty += qty;
          prev.orderSet.add(row.order_sn);
          if (!prev.imageUrl && it.image_url) prev.imageUrl = it.image_url;
          if (!prev.masterSku && it.master_sku) prev.masterSku = it.master_sku;
          if (prev.availableStock === null && it.available_stock !== null && it.available_stock !== undefined) {
            prev.availableStock = it.available_stock;
          }
        } else {
          skuMap.set(key, {
            sku: key,
            name: String(it.warehouse_product_name || it.item_name || key),
            imageUrl: it.image_url || null,
            masterSku: it.master_sku || null,
            availableStock: it.available_stock !== undefined ? it.available_stock : null,
            price: Number(it.price || 0),
            qty: qty,
            orderSet: new Set([row.order_sn]),
          });
        }
      });
    });

    var list = Array.from(skuMap.values()).sort(function (a, b) { return b.qty - a.qty; });
    var modal = ensureSkuSummaryModalMounted();
    var isMob = resolveSurface() === 'mobile';
    modal.classList.toggle('shv-mob-sheet-mode', isMob);
    var cntEl = document.getElementById('shv-ret-sku-order-cnt');
    if (cntEl) cntEl.textContent = String(sourceRows.length);
    var bodyEl = document.getElementById('shv-ret-sku-body');
    if (bodyEl) {
      if (list.length === 0) {
        bodyEl.innerHTML = '<div class="shv-ret-empty">Không có dữ liệu SKU trong các đơn hoàn đã chọn.</div>';
      } else if (isMob) {
        // Strictly 0 <table> tags on Mobile surface
        bodyEl.innerHTML = '<div class="shv-mob-sku-summary-list">' + list.map(function (item) {
          var khoTag = item.masterSku
            ? ('Kho: ' + esc(item.masterSku) + (item.availableStock !== null ? (' · Tồn: ' + Number(item.availableStock)) : ''))
            : 'Chưa nối SKU kho';
          return (
            '<div class="shv-mob-sku-summary-card">' +
              renderItemThumbHtml(item.imageUrl, item.name) +
              '<div style="flex:1;min-width:0;"><strong>' + esc(item.sku) + '</strong><div class="shv-ret-muted">' + esc(item.name) + '</div><div class="shv-ret-muted">' + khoTag + '</div></div>' +
              '<div class="shv-mob-sku-qty-col"><strong>x' + item.qty + '</strong><span>' + item.orderSet.size + ' đơn</span></div>' +
            '</div>'
          );
        }).join('') + '</div>';
      } else {
        bodyEl.innerHTML =
          '<table class="data-table shv-ret-sku-table"><thead><tr><th>Sản phẩm &amp; SKU</th><th>Liên kết kho</th><th>Số đơn</th><th style="text-align:right;">Tổng SL</th></tr></thead><tbody>' +
            list.map(function (item) {
              var linkCell = item.masterSku
                ? '<span class="shv-ret-sku-link is-linked">' + esc(item.masterSku) + (item.availableStock !== null ? (' (Tồn ' + Number(item.availableStock) + ')') : '') + '</span>'
                : '<span class="shv-ret-sku-link is-unlinked">Chưa nối kho</span>';
              return (
                '<tr>' +
                  '<td><div class="shv-ret-item-row is-enriched">' + renderItemThumbHtml(item.imageUrl, item.name) + '<div class="shv-ret-item-body"><strong>' + esc(item.sku) + '</strong><div class="shv-ret-item-name">' + esc(item.name) + '</div></div></div></td>' +
                  '<td>' + linkCell + '</td>' +
                  '<td>' + item.orderSet.size + '</td>' +
                  '<td style="text-align:right;font-weight:700;">' + item.qty + '</td>' +
                '</tr>'
              );
            }).join('') +
          '</tbody></table>';
      }
    }
    if (typeof window.openModal === 'function') window.openModal(SKU_MODAL_ID);
    else modal.classList.add('active');
  }

  async function submitConfirmReceipt() {
    var isBatch = Array.isArray(state.confirmBatchIds) && state.confirmBatchIds.length > 0;
    var target = state.confirmTarget;
    if ((!target && !isBatch) || state.confirming) return;
    var reqFn = requester();
    if (!reqFn) return;
    var modal = document.getElementById(MODAL_ID);
    var checked = modal ? modal.querySelector('input[name="shv_ret_condition"]:checked') : null;
    var condition = checked && checked.value === 'DAMAGED' ? 'DAMAGED' : 'SELLABLE';
    var noteEl = document.getElementById('shv-ret-modal-note');
    var note = noteEl ? String(noteEl.value || '').trim() : '';
    var submitBtn = document.getElementById('shv-ret-modal-submit');

    state.confirming = true;
    clearModalError();
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = 'Đang xử lý...';
    }
    try {
      var res = isBatch
        ? await reqFn('POST', '/api/v1/returns/batch-confirm-receipt', {
            body: { returnIds: state.confirmBatchIds, condition: condition, note: note },
          })
        : await reqFn('POST', '/api/v1/returns/' + encodeURIComponent(target.id) + '/confirm-receipt', {
            body: { shopId: target.shop_id, condition: condition, note: note },
          });
      if (!res || !res.ok || !res.json || !res.json.success) {
        var errMsg = (res && res.json && res.json.error && res.json.error.message) || 'Không thể xác nhận nhận hoàn';
        var errEl = document.getElementById('shv-ret-modal-error');
        if (errEl) {
          errEl.style.display = 'block';
          errEl.textContent = errMsg;
        }
        if (typeof window.showToast === 'function') window.showToast(esc(errMsg), 5000);
        return;
      }
      var data = res.json.data || {};
      if (typeof window.closeModal === 'function') window.closeModal(MODAL_ID);
      else if (modal) modal.classList.remove('active');

      var detailsText = Array.isArray(data.restockedDetails) && data.restockedDetails.length
        ? data.restockedDetails.map(function (d) { return d.masterSku + ' +' + Number(d.quantity || 0); }).join(', ')
        : ((data.restockedSkus ? data.restockedSkus.length : 0) + ' SKU');
      var unmappedWarn = Array.isArray(data.unmappedSkus) && data.unmappedSkus.length
        ? (' · Chưa nối kho: ' + data.unmappedSkus.join(', '))
        : '';

      if (isBatch) {
        state.selectedIds.clear();
        state.confirmBatchIds = [];
        var batchUnmapped = Number(data.unmappedCount || 0) > 0 ? (' · Bỏ qua ' + Number(data.unmappedCount) + ' đơn chưa nối SKU') : '';
        var batchMsg = 'Đã xác nhận nhận hoàn ' + Number(data.confirmedCount || 0) + ' đơn' +
          (condition === 'SELLABLE' ? (' (+kho ' + detailsText + ')') : ' (Hàng hỏng)') + batchUnmapped + unmappedWarn;
        if (typeof window.showToast === 'function') window.showToast(esc(batchMsg), 4800);
      } else {
        var actionLabel = data.reconciled ? 'Đã nhập kho bổ sung đơn #' : 'Đã nhận hoàn đơn #';
        var msg = condition === 'DAMAGED'
          ? ('Đã ghi nhận nhận hàng hỏng đơn #' + esc(target.order_sn))
          : (actionLabel + esc(target.order_sn) + ' (+kho ' + esc(detailsText) + esc(unmappedWarn) + ')');
        if (typeof window.showToast === 'function') window.showToast(msg, 4500);
      }
      await loadReturns();
    } catch (err) {
      if (typeof window.showToast === 'function') {
        window.showToast(esc((err && err.message) || 'Lỗi kết nối khi xác nhận nhận hoàn'), 3500);
      }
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
    if (silent && inFlightLoad) return;
    inFlightLoad = true;
    var reqSeq = ++loadRequestSeq;
    if (!silent) {
      state.loading = true;
      renderWorkspace();
    }
    try {
      var shopFilter = getActiveShopFilter();
      var fromMsQuery;
      var toMsQuery;
      if (state.datePreset === '7d' || state.datePreset === '30d' || state.datePreset === '90d') {
        var dRange = defaultDatesForPreset(state.datePreset);
        fromMsQuery = parseVnDateBoundaryMs(dRange.fromDate, false) || undefined;
        toMsQuery = parseVnDateBoundaryMs(dRange.toDate, true) || undefined;
      } else if (state.datePreset === 'custom') {
        fromMsQuery = parseVnDateBoundaryMs(state.fromDate, false) || undefined;
        toMsQuery = parseVnDateBoundaryMs(state.toDate, true) || undefined;
      }
      var res = await reqFn('GET', '/api/v1/returns', {
        query: {
          shop_id: shopFilter || undefined,
          channel: state.channel,
          return_type: state.returnType,
          status: state.status,
          search: state.search || undefined,
          from_ms: fromMsQuery,
          to_ms: toMsQuery,
          sort: state.sort,
          limit: 100,
        },
      });
      if (reqSeq !== loadRequestSeq) return;
      if (!res || !res.ok || !res.json || !res.json.success) {
        var loadErr = (res && res.json && res.json.error && res.json.error.message) || 'Không tải được danh sách trả hàng';
        if (!silent && typeof window.showToast === 'function') window.showToast(esc(loadErr), 3500);
        return;
      }
      if (res.json.data) {
        state.lastRefreshedAt = Date.now();
        state.items = Array.isArray(res.json.data.items) ? res.json.data.items : [];
        if (res.json.data.counts) {
          state.counts = res.json.data.counts;
          updateReturnsBadge(state.counts.all);
        }
        if (res.json.data.channelCounts) {
          state.channelCounts = res.json.data.channelCounts;
        }
      }
    } finally {
      if (reqSeq === loadRequestSeq) {
        inFlightLoad = false;
        state.loading = false;
        renderWorkspace();
      }
    }
  }

  async function triggerLocalTikTokReturnsSync(shopFilter) {
    if (typeof fetch !== 'function') return null;
    var controller = typeof AbortController === 'function' ? new AbortController() : null;
    var timer = controller
      ? setTimeout(function () {
          try {
            controller.abort();
          } catch (_) {}
        }, 15000)
      : null;
    try {
      var res = await fetch('http://127.0.0.1:19510/api/local/tiktok/returns/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(shopFilter && shopFilter !== 'all' ? { shopId: shopFilter } : {}),
        ...(controller ? { signal: controller.signal } : {}),
      });
      var json = await res.json().catch(function () {
        return null;
      });
      if (!res || !res.ok || !json || json.success === false) return null;
      return json.data || null;
    } catch (_) {
      return null;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async function syncReturnsNow() {
    var reqFn = requester();
    if (!reqFn || state.syncing) return;
    state.syncing = true;
    renderWorkspace();
    try {
      var shopFilter = getActiveShopFilter();
      var corePromise = reqFn('POST', '/api/v1/returns/sync', {
        body: shopFilter ? { shopId: shopFilter } : {},
      });
      var tiktokLocalPromise = triggerLocalTikTokReturnsSync(shopFilter);
      var results = await Promise.all([corePromise, tiktokLocalPromise]);
      var res = results[0];
      var ttsData = results[1];

      if (!res || !res.ok || !res.json || !res.json.success) {
        if (!ttsData) {
          var syncErr = (res && res.json && res.json.error && res.json.error.message) || 'Không đồng bộ được đơn hoàn';
          if (typeof window.showToast === 'function') window.showToast(esc(syncErr), 3500);
          return;
        }
      }
      var d = (res && res.json && res.json.data) || {};
      var added =
        Number(d.upsertedLive || 0) +
        Number(d.upsertedFromLedger || 0) +
        Number(d.upsertedFromOrders || 0) +
        Number((ttsData && ttsData.syncedReturnsCount) || 0);
      var hydrated = Number(d.hydratedOrders || 0) + Number((ttsData && ttsData.hydratedOrdersCount) || 0);
      var syncedShopCount = Number(d.polledShops || 0) + Number((ttsData && ttsData.shopsSynced) || 0);
      if (typeof window.showToast === 'function') {
        var summaryMsg =
          'Đã đồng bộ ' +
          syncedShopCount +
          ' gian hàng (' +
          added +
          ' cập nhật hoàn, ' +
          hydrated +
          ' đơn bổ sung chi tiết SP)';
        if ((!ttsData || Number(ttsData.shopsSynced || 0) === 0) && Number(d.tiktokQueuedShops || 0) > 0) {
          summaryMsg += ' · TikTok Shop đang chờ đồng bộ từ máy tính';
        }
        window.showToast(summaryMsg, 3400);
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
        if (hasRouterHost() && typeof window.switchOrderSubRoute === 'function') {
          window.switchOrderSubRoute('orders');
        } else {
          closeReturnsWorkspace();
        }
      } else if (action === 'sync') {
        syncReturnsNow();
      } else if (action === 'set-type') {
        state.returnType = val || 'all';
        if (
          state.returnType !== 'RETURN_REFUND' &&
          (state.status === 'REQUESTED' || state.status === 'WAITING_SHIP' || state.status === 'IN_TRANSIT')
        ) {
          state.status = 'all';
        } else if (state.returnType === 'RETURN_REFUND' && state.status === 'PENDING') {
          state.status = 'all';
        }
        loadReturns();
      } else if (action === 'set-status') {
        state.status = val || 'all';
        loadReturns();
      } else if (action === 'set-channel') {
        state.channel = val || 'all';
        var chSel = document.getElementById('shv-ret-channel-select');
        if (chSel) chSel.value = state.channel;
        loadReturns();
      } else if (action === 'open-confirm') {
        openConfirmModal(btn.getAttribute('data-ret-id') || '');
      } else if (action === 'open-batch-confirm') {
        openBatchConfirmModal();
      } else if (action === 'open-sku-summary') {
        openSkuSummaryModal();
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
      var t = ev.target;
      if (!t) return;
      if (t.id === 'shv-ret-channel-select') {
        state.channel = String(t.value || 'all');
        loadReturns();
      } else if (t.id === 'shv-ret-date-preset') {
        state.datePreset = String(t.value || '30d');
        if (state.datePreset === '7d' || state.datePreset === '30d' || state.datePreset === '90d') {
          var nextDates = defaultDatesForPreset(state.datePreset);
          state.fromDate = nextDates.fromDate;
          state.toDate = nextDates.toDate;
        }
        loadReturns();
      } else if (t.id === 'shv-ret-from-date') {
        state.fromDate = String(t.value || '');
        state.datePreset = 'custom';
        loadReturns();
      } else if (t.id === 'shv-ret-to-date') {
        state.toDate = String(t.value || '');
        state.datePreset = 'custom';
        loadReturns();
      } else if (t.id === 'shv-ret-sort-select') {
        state.sort = String(t.value || 'updated_desc');
        loadReturns();
      } else if (t.id === 'shv-ret-select-all') {
        var selAll = Boolean(t.checked);
        getSelectableItems().forEach(function (r) {
          if (selAll) state.selectedIds.add(r.id);
          else state.selectedIds.delete(r.id);
        });
        renderWorkspace();
      } else if (t.hasAttribute && t.hasAttribute('data-ret-select')) {
        var rid = t.getAttribute('data-ret-select');
        if (rid) {
          if (t.checked) state.selectedIds.add(rid);
          else state.selectedIds.delete(rid);
          renderWorkspace();
        }
      }
    });
  }

  function formatAutoSyncStatusText() {
    var base = 'Tự động đồng bộ realtime từ Shopee, Lazada, TikTok Shop';
    if (!state.lastRefreshedAt) return base;
    var d = new Date(state.lastRefreshedAt + 7 * 3600 * 1000);
    if (Number.isNaN(d.getTime())) return base;
    var pad = function (n) { return n < 10 ? '0' + n : String(n); };
    return base + ' · Cập nhật lúc ' + pad(d.getUTCHours()) + ':' + pad(d.getUTCMinutes()) + ':' + pad(d.getUTCSeconds());
  }

  function isSingleModalVisible(el) {
    if (!el || !el.classList) return false;
    if (el.classList.contains('hidden')) return false;
    return Boolean(
      el.classList.contains('open') ||
      el.classList.contains('active') ||
      (el.style && el.style.display === 'flex')
    );
  }

  function isAnyReturnModalOpen() {
    var m1 = document.getElementById(MODAL_ID);
    var m2 = document.getElementById(SKU_MODAL_ID);
    return isSingleModalVisible(m1) || isSingleModalVisible(m2);
  }

  function maybeSilentAutoRefresh() {
    if (!state.open || inFlightLoad || state.loading || state.syncing || state.confirming) return;
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    if (isAnyReturnModalOpen()) return;
    loadReturns({ silent: true });
  }

  function startAutoRefresh() {
    if (!autoRefreshTimer && typeof window.setInterval === 'function') {
      autoRefreshTimer = window.setInterval(maybeSilentAutoRefresh, AUTO_REFRESH_INTERVAL_MS);
      if (autoRefreshTimer && typeof autoRefreshTimer.unref === 'function') {
        autoRefreshTimer.unref();
      }
    }
    if (!visibilityHandler && document && typeof document.addEventListener === 'function') {
      visibilityHandler = function () {
        if (document.visibilityState === 'visible') {
          maybeSilentAutoRefresh();
        }
      };
      document.addEventListener('visibilitychange', visibilityHandler);
    }
  }

  function stopAutoRefresh() {
    if (autoRefreshTimer && typeof window.clearInterval === 'function') {
      window.clearInterval(autoRefreshTimer);
    }
    autoRefreshTimer = null;
    if (visibilityHandler && document && typeof document.removeEventListener === 'function') {
      document.removeEventListener('visibilitychange', visibilityHandler);
    }
    visibilityHandler = null;
  }

  function openReturnsWorkspace(typePreset, opts) {
    if (window.OmiHubPrintManager && typeof window.OmiHubPrintManager.isPrintHistoryOpen === 'function' && window.OmiHubPrintManager.isPrintHistoryOpen()) {
      window.OmiHubPrintManager.closePrintHistoryWorkspace();
    }
    if (window.OmiHubWarehouseOps && typeof window.OmiHubWarehouseOps.isWarehouseWorkspaceOpen === 'function' && window.OmiHubWarehouseOps.isWarehouseWorkspaceOpen()) {
      window.OmiHubWarehouseOps.closeWarehouseWorkspace();
    }
    state.surfaceOverride = opts && opts.surface ? opts.surface : null;
    if (typeof typePreset === 'string' && typePreset && typePreset !== 'all') {
      state.returnType = typePreset;
    }
    state.open = true;
    toggleNormalOrderContainers(true);
    ensureWorkspaceRoot();
    startAutoRefresh();
    loadReturns();
  }

  function closeReturnsWorkspace() {
    if (!state.open) return;
    state.open = false;
    state.surfaceOverride = null;
    stopAutoRefresh();
    toggleNormalOrderContainers(false);
    renderWorkspace();
    if (!hasRouterHost() && window.OmiHubOrdersMobile && typeof window.OmiHubOrdersMobile.sync === 'function') {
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
    openBatchConfirmModal: openBatchConfirmModal,
    openSkuSummaryModal: openSkuSummaryModal,
  };
})(window, document);
