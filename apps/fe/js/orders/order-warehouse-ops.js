/**
 * OmiHub ERP — Warehouse Pick Lists & Carrier Handover Manifests Workspace (M5 Slice 4 + C3)
 * Physically separates Desktop Table Workbench (#orders-desktop-workbench-host) from
 * Mobile WebApp 0-<table> Cards + Bottom Sheet (#orders-mobile-webapp-host),
 * with ownerScope pick list filtering, Pick List A4 PDF export, manifestType & DRAFT delete.
 */
(function (window, document) {
  'use strict';

  var WORKSPACE_ID = 'shv-warehouse-ops-workspace';
  var PICK_DETAIL_MODAL_ID = 'modal-pick-list-detail';
  var HANDOVER_CREATE_MODAL_ID = 'modal-create-handover';
  var DRAFT_DELETE_MODAL_ID = 'modal-wh-delete-draft';
  var searchDebounceTimer = null;

  var SVG = {
    close: '<svg width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>',
    plus: '<svg width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>',
    printer: '<svg width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" viewBox="0 0 24 24"><polyline points="6 9 6 2 18 2 18 9"/><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><rect x="6" y="14" width="12" height="8"/></svg>',
    trash: '<svg width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" viewBox="0 0 24 24"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></svg>',
    refresh: '<svg width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" viewBox="0 0 24 24"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>',
  };

  var state = {
    open: false,
    activeTab: 'pick', // 'pick' | 'handover'
    surfaceOverride: null,
    loading: false,
    submitting: false,
    pickStatus: 'all',
    pickOwnerScope: 'all', // 'all' | 'mine'
    handoverStatus: 'all',
    handoverCarrier: 'all',
    handoverManifestType: 'all', // 'all' | 'DELIVERY' | 'RETURN_RECEIPT'
    search: '',
    pickLists: [],
    manifests: [],
    activePickDetail: null,
    pendingDeleteManifestCode: null,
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

  function esc(str) {
    if (str === undefined || str === null) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function setSheetMode(modal, isMob) {
    if (!modal || !modal.classList) return;
    if (typeof modal.classList.toggle === 'function') {
      modal.classList.toggle('shv-mob-sheet-mode', Boolean(isMob));
    } else if (isMob && typeof modal.classList.add === 'function') {
      modal.classList.add('shv-mob-sheet-mode');
    } else if (!isMob && typeof modal.classList.remove === 'function') {
      modal.classList.remove('shv-mob-sheet-mode');
    }
  }

  function requester() {
    return window.apiRequest || (window.omihubLiveApi && window.omihubLiveApi.request) || null;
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

  function pickStatusBadgeHtml(status) {
    var st = String(status || 'PICKING').toUpperCase();
    if (st === 'COMPLETED') return '<span class="shv-prn-status is-ok">Đã nhặt xong</span>';
    if (st === 'CANCELLED') return '<span class="shv-prn-status is-fail">Đã huỷ</span>';
    return '<span class="shv-prn-status is-partial">Đang nhặt</span>';
  }

  function handoverStatusBadgeHtml(status) {
    var st = String(status || 'CONFIRMED').toUpperCase();
    if (st === 'HANDED_OVER') return '<span class="shv-prn-status is-ok">Đã bàn giao</span>';
    if (st === 'DRAFT') return '<span class="shv-prn-status shv-wh-draft-badge">Bản nháp</span>';
    return '<span class="shv-prn-status is-partial">Đã lập phiếu</span>';
  }

  function manifestTypeBadgeHtml(mType) {
    if (String(mType || '').toUpperCase() === 'RETURN_RECEIPT') {
      return '<span class="shv-wh-type-badge is-return">Phiếu nhận hoàn</span>';
    }
    return '<span class="shv-wh-type-badge is-delivery">Phiếu giao đi</span>';
  }

  function getSelectedOrderPool() {
    if (typeof window.getSelectedOrders === 'function') {
      var sel = window.getSelectedOrders();
      if (Array.isArray(sel) && sel.length > 0) return sel;
    }
    return [];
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
        el.id === 'shv-print-history-workspace' ||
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
        rootInHost.className = 'shv-wh-workspace';
        targetParent.appendChild(rootInHost);
        bindWorkspaceEvents(rootInHost);
      }
      return rootInHost;
    }

    // Legacy standalone DOM fallback (for TC-M5S4-03 VM test without OmiHubOrderRouter hosts)
    var orderView = document.getElementById('view-order-list');
    if (!orderView) return null;
    var root = document.getElementById(WORKSPACE_ID);
    if (!root) {
      root = document.createElement('section');
      root.id = WORKSPACE_ID;
      root.className = 'shv-wh-workspace';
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

  function renderPickListsSection(surface) {
    if (state.loading && state.pickLists.length === 0) {
      return '<div class="shv-ret-empty">Đang tải danh sách phiếu nhặt hàng...</div>';
    }
    if (state.pickLists.length === 0) {
      return '<div class="shv-ret-empty">Chưa có phiếu nhặt hàng nào khớp bộ lọc. Chọn đơn từ danh sách rồi bấm "Phân công nhặt" để tạo phiếu gom SKU.</div>';
    }

    if (surface === 'mobile') {
      var mobCards = state.pickLists.map(function (pl) {
        var st = String(pl.status || 'PICKING').toUpperCase();
        var canComplete = st === 'PICKING' || st === 'DRAFT';
        return (
          '<div class="shv-ret-mob-card">' +
            '<div class="shv-ret-mob-head">' +
              '<strong style="font-family:monospace; color:var(--primary);">' + esc(pl.batch_code) + '</strong>' +
              '<span style="font-size:11px; color:#64748b;">' + esc(formatTimeVn(pl.created_at)) + '</span>' +
            '</div>' +
            '<div style="display:flex; align-items:center; justify-content:space-between; gap:8px; margin:4px 0;">' +
              '<span>' + esc(pl.assignee || pl.operator_id || 'Kho chính') + '</span>' +
              pickStatusBadgeHtml(st) +
            '</div>' +
            '<div style="font-size:12px; font-weight:700; margin:4px 0;">' + Number(pl.order_count || 0) + ' đơn · ' + Number(pl.total_items || 0) + ' sản phẩm</div>' +
            (pl.note ? '<div class="shv-ret-reason">' + esc(pl.note) + '</div>' : '') +
            '<div class="shv-ret-mob-foot" style="gap:6px;">' +
              '<button type="button" class="r35-btn" style="flex:1;" data-wh-action="view-pick-detail" data-code="' + esc(pl.batch_code) + '">Chi tiết SKU</button>' +
              '<button type="button" class="r35-btn" data-wh-action="print-pick-pdf" data-code="' + esc(pl.batch_code) + '">' + SVG.printer + ' <span>PDF</span></button>' +
              (canComplete
                ? '<button type="button" class="r35-btn r35-btn-primary" style="flex:1;" data-wh-action="complete-pick" data-code="' + esc(pl.batch_code) + '">Hoàn tất</button>'
                : '') +
            '</div>' +
          '</div>'
        );
      }).join('');
      return '<div class="shv-ret-mob-cards">' + mobCards + '</div>';
    }

    var deskRows = state.pickLists.map(function (pl) {
      var st = String(pl.status || 'PICKING').toUpperCase();
      var canComplete = st === 'PICKING' || st === 'DRAFT';
      var actions =
        '<div style="display:flex; gap:6px; justify-content:flex-end; flex-wrap:wrap;">' +
          '<button type="button" class="btn btn-outline" style="padding:4px 9px; font-size:11.5px; font-weight:700;" data-wh-action="view-pick-detail" data-code="' + esc(pl.batch_code) + '">Chi tiết SKU</button>' +
          '<button type="button" class="btn btn-outline" style="padding:4px 9px; font-size:11.5px; font-weight:700;" data-wh-action="print-pick-pdf" data-code="' + esc(pl.batch_code) + '">' + SVG.printer + ' In PDF</button>' +
          (canComplete
            ? '<button type="button" class="btn btn-primary" style="padding:4px 10px; font-size:11.5px; font-weight:700;" data-wh-action="complete-pick" data-code="' + esc(pl.batch_code) + '">Hoàn tất nhặt</button>' +
              '<button type="button" class="btn btn-outline" style="padding:4px 8px; font-size:11.5px; color:#b91c1c;" data-wh-action="cancel-pick" data-code="' + esc(pl.batch_code) + '">Huỷ</button>'
            : '') +
        '</div>';

      var previewSkus = (Array.isArray(pl.items) ? pl.items : []).slice(0, 3).map(function (it) {
        return '<span class="shv-prn-order-chip">' + esc(it.sku) + ' ×' + Number(it.totalQuantity || 0) + '</span>';
      }).join('');
      var moreSkus = (pl.items && pl.items.length > 3) ? (' <span class="shv-prn-more-txt">+' + (pl.items.length - 3) + ' SKU</span>') : '';

      return (
        '<tr>' +
          '<td>' +
            '<div style="font-weight:700; font-family:monospace; color:var(--primary);">' + esc(pl.batch_code) + '</div>' +
            '<div style="font-size:11px; color:#64748b; margin-top:2px;">' + esc(formatTimeVn(pl.created_at)) + '</div>' +
          '</td>' +
          '<td>' +
            '<div style="font-weight:600; color:#0f172a;">' + esc(pl.assignee || pl.operator_id || 'Kho chính') + '</div>' +
            (pl.note ? '<div style="font-size:11px; color:#64748b; margin-top:2px;">' + esc(pl.note) + '</div>' : '') +
          '</td>' +
          '<td>' +
            '<div style="font-weight:700;">' + Number(pl.order_count || 0) + ' đơn · ' + Number(pl.total_items || 0) + ' SP</div>' +
            '<div class="shv-prn-order-chips" style="margin-top:4px;">' + previewSkus + moreSkus + '</div>' +
          '</td>' +
          '<td>' + pickStatusBadgeHtml(st) + '</td>' +
          '<td style="text-align:right;">' + actions + '</td>' +
        '</tr>'
      );
    }).join('');

    return (
      '<div class="card shv-ret-desk-card">' +
        '<table class="data-table shv-ret-table">' +
          '<thead>' +
            '<tr>' +
              '<th>Mã phiếu &amp; Thời gian</th>' +
              '<th>Nhân viên &amp; Ghi chú</th>' +
              '<th>Khối lượng &amp; SKU gom</th>' +
              '<th>Trạng thái</th>' +
              '<th style="text-align:right;">Thao tác</th>' +
            '</tr>' +
          '</thead>' +
          '<tbody>' + deskRows + '</tbody>' +
        '</table>' +
      '</div>'
    );
  }

  function renderHandoversSection(surface) {
    if (state.loading && state.manifests.length === 0) {
      return '<div class="shv-ret-empty">Đang tải danh sách phiếu giao / nhận...</div>';
    }
    if (state.manifests.length === 0) {
      return '<div class="shv-ret-empty">Chưa có phiếu giao / nhận nào khớp bộ lọc. Bấm "+ Tạo phiếu" để lập biên bản ký nhận shipper.</div>';
    }

    if (surface === 'mobile') {
      var mobCards = state.manifests.map(function (mnf) {
        var st = String(mnf.status || 'CONFIRMED').toUpperCase();
        var isDraft = st === 'DRAFT';
        var canHandover = st !== 'HANDED_OVER';
        return (
          '<div class="shv-ret-mob-card">' +
            '<div class="shv-ret-mob-head">' +
              '<strong style="font-family:monospace; color:var(--primary);">' + esc(mnf.manifest_code) + '</strong>' +
              '<span style="font-size:11px; color:#64748b;">' + esc(formatTimeVn(mnf.created_at)) + '</span>' +
            '</div>' +
            '<div style="display:flex; align-items:center; justify-content:space-between; gap:6px; flex-wrap:wrap; margin:4px 0;">' +
              '<strong>' + esc(mnf.shipping_carrier) + ' · ' + Number(mnf.package_count || 0) + ' kiện</strong>' +
              manifestTypeBadgeHtml(mnf.manifest_type) +
              handoverStatusBadgeHtml(st) +
            '</div>' +
            '<div style="font-size:12px; color:#475569; margin:4px 0;">Bưu tá: ' + esc(mnf.driver_name || 'Chưa cập nhật') + (mnf.driver_phone ? (' · ' + esc(mnf.driver_phone)) : '') + '</div>' +
            '<div class="shv-ret-mob-foot" style="gap:6px;">' +
              '<button type="button" class="r35-btn" style="flex:1;" data-wh-action="view-handover-pdf" data-code="' + esc(mnf.manifest_code) + '">Xem PDF</button>' +
              (isDraft
                ? '<button type="button" class="r35-btn" style="color:#b91c1c;" data-wh-action="confirm-delete-draft" data-code="' + esc(mnf.manifest_code) + '">' + SVG.trash + '</button>'
                : '') +
              (canHandover
                ? '<button type="button" class="r35-btn r35-btn-primary" style="flex:1;" data-wh-action="mark-handed-over" data-code="' + esc(mnf.manifest_code) + '">Đã bàn giao</button>'
                : '') +
            '</div>' +
          '</div>'
        );
      }).join('');
      return '<div class="shv-ret-mob-cards">' + mobCards + '</div>';
    }

    var deskRows = state.manifests.map(function (mnf) {
      var st = String(mnf.status || 'CONFIRMED').toUpperCase();
      var isDraft = st === 'DRAFT';
      var canHandover = st !== 'HANDED_OVER';
      var orderChips = (Array.isArray(mnf.orders) ? mnf.orders : []).slice(0, 4).map(function (o) {
        return '<span class="shv-prn-order-chip">#' + esc(o.orderSn) + '</span>';
      }).join('');
      var moreOrd = (mnf.orders && mnf.orders.length > 4) ? (' <span class="shv-prn-more-txt">+' + (mnf.orders.length - 4) + ' đơn</span>') : '';

      return (
        '<tr>' +
          '<td>' +
            '<div style="font-weight:700; font-family:monospace; color:var(--primary);">' + esc(mnf.manifest_code) + '</div>' +
            '<div style="font-size:11px; color:#64748b; margin-top:2px;">' + esc(formatTimeVn(mnf.created_at)) + '</div>' +
            '<div style="margin-top:4px;">' + manifestTypeBadgeHtml(mnf.manifest_type) + '</div>' +
          '</td>' +
          '<td>' +
            '<div style="font-weight:700; color:#0f172a;">' + esc(mnf.shipping_carrier) + '</div>' +
            '<div style="font-size:11.5px; color:#475569;">' + Number(mnf.package_count || 0) + ' kiện hàng</div>' +
          '</td>' +
          '<td>' +
            '<div style="font-size:12px; font-weight:600; color:#0f172a;">' + esc(mnf.driver_name || 'Chưa nhập tên bưu tá') + '</div>' +
            (mnf.driver_phone ? '<div style="font-size:11px; color:#64748b;">' + esc(mnf.driver_phone) + '</div>' : '') +
            '<div class="shv-prn-order-chips" style="margin-top:4px;">' + orderChips + moreOrd + '</div>' +
          '</td>' +
          '<td>' + handoverStatusBadgeHtml(st) + '</td>' +
          '<td style="text-align:right;">' +
            '<div style="display:flex; gap:6px; justify-content:flex-end; flex-wrap:wrap;">' +
              '<button type="button" class="btn btn-outline" style="padding:4px 9px; font-size:11.5px; font-weight:700;" data-wh-action="view-handover-pdf" data-code="' + esc(mnf.manifest_code) + '">Xem / In PDF</button>' +
              (isDraft
                ? '<button type="button" class="btn btn-outline" style="padding:4px 8px; font-size:11.5px; color:#b91c1c;" data-wh-action="confirm-delete-draft" data-code="' + esc(mnf.manifest_code) + '">Xoá nháp</button>'
                : '') +
              (canHandover
                ? '<button type="button" class="btn btn-primary" style="padding:4px 10px; font-size:11.5px; font-weight:700;" data-wh-action="mark-handed-over" data-code="' + esc(mnf.manifest_code) + '">Xác nhận bàn giao</button>'
                : '') +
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
              '<th>Mã phiếu &amp; Loại</th>' +
              '<th>Đơn vị VC &amp; Số kiện</th>' +
              '<th>Bưu tá &amp; Danh sách đơn</th>' +
              '<th>Trạng thái</th>' +
              '<th style="text-align:right;">Thao tác</th>' +
            '</tr>' +
          '</thead>' +
          '<tbody>' + deskRows + '</tbody>' +
        '</table>' +
      '</div>'
    );
  }

  function renderSubFilterPillsHtml() {
    if (state.activeTab === 'pick') {
      return (
        '<div class="shv-wh-pill-group">' +
          '<button type="button" class="shv-wh-pill' + (state.pickOwnerScope !== 'mine' ? ' is-active' : '') + '" data-wh-action="set-owner-scope" data-val="all">Tất cả phiếu</button>' +
          '<button type="button" class="shv-wh-pill' + (state.pickOwnerScope === 'mine' ? ' is-active' : '') + '" data-wh-action="set-owner-scope" data-val="mine">Của tôi</button>' +
        '</div>'
      );
    }
    return (
      '<div class="shv-wh-pill-group">' +
        '<button type="button" class="shv-wh-pill' + (state.handoverManifestType === 'all' ? ' is-active' : '') + '" data-wh-action="set-manifest-type" data-val="all">Tất cả</button>' +
        '<button type="button" class="shv-wh-pill' + (state.handoverManifestType === 'DELIVERY' ? ' is-active' : '') + '" data-wh-action="set-manifest-type" data-val="DELIVERY">Phiếu giao đi</button>' +
        '<button type="button" class="shv-wh-pill' + (state.handoverManifestType === 'RETURN_RECEIPT' ? ' is-active' : '') + '" data-wh-action="set-manifest-type" data-val="RETURN_RECEIPT">Phiếu nhận hoàn</button>' +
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
    var bodyHtml = state.activeTab === 'handover' ? renderHandoversSection(surface) : renderPickListsSection(surface);
    var pickTabCls = 'feature-tab-btn' + (state.activeTab === 'pick' ? ' active' : '');
    var handoverTabCls = 'feature-tab-btn' + (state.activeTab === 'handover' ? ' active' : '');

    var primaryCreateBtn = state.activeTab === 'handover'
      ? '<button type="button" class="' + (surface === 'mobile' ? 'r35-btn r35-btn-sm r35-btn-primary' : 'btn btn-primary') + '" data-wh-action="open-create-handover">' + SVG.plus + ' <span>' + (surface === 'mobile' ? 'Tạo phiếu' : 'Tạo phiếu bàn giao') + '</span></button>'
      : '<button type="button" class="' + (surface === 'mobile' ? 'r35-btn r35-btn-sm r35-btn-primary' : 'btn btn-primary') + '" data-wh-action="open-create-pick">' + SVG.plus + ' <span>' + (surface === 'mobile' ? 'Tạo nhặt' : 'Tạo phiếu nhặt') + '</span></button>';

    var tabsHtml =
      '<div class="feature-tabs-bar shv-prn-type-tabs">' +
        '<button type="button" class="' + pickTabCls + '" data-wh-action="switch-tab" data-tab="pick">Nhặt hàng <span class="tab-counter">' + state.pickLists.length + '</span></button>' +
        '<button type="button" class="' + handoverTabCls + '" data-wh-action="switch-tab" data-tab="handover">Phiếu giao / nhận <span class="tab-counter">' + state.manifests.length + '</span></button>' +
      '</div>';

    var existingResults = document.getElementById('shv-wh-results-wrap');
    var tabsWrap = document.getElementById('shv-wh-tabs-wrap');
    var filterSlot = document.getElementById('shv-wh-filter-slot');
    if (existingResults && tabsWrap && document.getElementById('shv-wh-search-input')) {
      var mobTitle = document.getElementById('shv-wh-mob-title');
      if (mobTitle) mobTitle.textContent = state.activeTab === 'handover' ? 'Phiếu giao / nhận' : 'Nhặt hàng kho';
      tabsWrap.innerHTML = tabsHtml;
      var createSlot = document.getElementById('shv-wh-create-slot');
      if (createSlot) createSlot.innerHTML = primaryCreateBtn;
      if (filterSlot) filterSlot.innerHTML = renderSubFilterPillsHtml();
      existingResults.innerHTML = bodyHtml;
      return;
    }

    if (surface === 'mobile') {
      root.innerHTML =
        '<div class="shv-wh-mob-topbar">' +
          '<div id="shv-wh-mob-title" style="font-weight:700; font-size:15px; color:#0f172a;">' + (state.activeTab === 'handover' ? 'Phiếu giao / nhận' : 'Nhặt hàng kho') + '</div>' +
          '<div style="display:flex; gap:6px; align-items:center;">' +
            '<span id="shv-wh-create-slot">' + primaryCreateBtn + '</span>' +
            '<button type="button" class="r35-btn r35-btn-sm" data-wh-action="refresh" aria-label="Làm mới">' + SVG.refresh + '</button>' +
          '</div>' +
        '</div>' +
        '<div id="shv-wh-tabs-wrap">' + tabsHtml + '</div>' +
        '<div id="shv-wh-filter-slot" class="shv-wh-mob-pills-scroll">' + renderSubFilterPillsHtml() + '</div>' +
        '<div class="shv-mob-toolbar-bar">' +
          '<input type="search" id="shv-wh-search-input" class="shv-mob-search-inp" style="padding-left:12px;" placeholder="Tìm mã phiếu, nhân viên, bưu tá, đơn, SKU..." value="' + esc(state.search) + '" />' +
        '</div>' +
        '<div id="shv-wh-results-wrap">' + bodyHtml + '</div>';
      return;
    }

    root.innerHTML =
      '<div class="shv-ret-header">' +
        '<div>' +
          '<h3 style="margin:0; font-size:16px; color:#0f172a;">Kho Vận: Nhặt Hàng &amp; Phiếu Giao / Nhận Shipper</h3>' +
          '<div style="font-size:12px; color:#64748b; margin-top:2px;">Gom tổng SKU để nhặt hàng nhanh theo đợt và xuất biên bản PDF bàn giao / nhận hoàn.</div>' +
        '</div>' +
        '<div style="display:flex; gap:8px; flex-wrap:wrap;">' +
          '<span id="shv-wh-create-slot">' + primaryCreateBtn + '</span>' +
          '<button type="button" class="btn btn-outline" data-wh-action="refresh">' + SVG.refresh + ' Làm mới</button>' +
          '<button type="button" class="btn btn-outline" data-wh-action="close">Quay lại đơn hàng</button>' +
        '</div>' +
      '</div>' +
      '<div id="shv-wh-tabs-wrap">' + tabsHtml + '</div>' +
      '<div class="card shv-ret-toolbar shv-wh-filter-bar">' +
        '<input type="search" id="shv-wh-search-input" class="search-input" style="flex:1 1 260px;" placeholder="Tìm mã phiếu, nhân viên, bưu tá, mã đơn, SKU..." value="' + esc(state.search) + '" />' +
        '<div id="shv-wh-filter-slot">' + renderSubFilterPillsHtml() + '</div>' +
      '</div>' +
      '<div id="shv-wh-results-wrap">' + bodyHtml + '</div>';
  }

  async function loadCurrentTabData(options) {
    var opts = options || {};
    var reqFn = requester();
    if (!reqFn) return;
    if (!opts.silent) {
      state.loading = true;
      renderWorkspace();
    }
    try {
      var pickReq = reqFn('GET', '/api/v1/orders/pick-lists', {
        query: {
          status: state.pickStatus,
          ownerScope: state.pickOwnerScope,
          limit: 30,
          ...(state.search ? { search: state.search } : {}),
        },
      });
      var mnfReq = reqFn('GET', '/api/v1/orders/handover-manifests', {
        query: {
          status: state.handoverStatus,
          carrier: state.handoverCarrier,
          manifestType: state.handoverManifestType,
          limit: 30,
          ...(state.search ? { search: state.search } : {}),
        },
      });
      var results = await Promise.all([pickReq, mnfReq]);
      var pRes = results[0];
      var mRes = results[1];
      if (pRes && pRes.ok && pRes.json && pRes.json.success && pRes.json.data) {
        state.pickLists = Array.isArray(pRes.json.data.pickLists) ? pRes.json.data.pickLists : [];
      }
      if (mRes && mRes.ok && mRes.json && mRes.json.success && mRes.json.data) {
        state.manifests = Array.isArray(mRes.json.data.manifests) ? mRes.json.data.manifests : [];
      }
    } finally {
      state.loading = false;
      renderWorkspace();
    }
  }

  function ensurePickDetailModalMounted() {
    var existing = document.getElementById(PICK_DETAIL_MODAL_ID);
    if (existing) return existing;
    var wrap = document.createElement('div');
    wrap.className = 'modal-backdrop';
    wrap.id = PICK_DETAIL_MODAL_ID;
    wrap.innerHTML =
      '<div class="modal-box" style="max-width:640px; width:95vw;">' +
        '<div class="modal-header" style="border-bottom:1px solid #f1f5f9; padding:12px 18px;">' +
          '<div>' +
            '<div style="font-weight:700; font-size:15px; color:#0f172a;">Chi Tiết Phiếu Nhặt Hàng (Gom SKU)</div>' +
            '<div id="shv-pick-detail-sub" style="font-size:11.5px; color:#64748b; margin-top:2px;"></div>' +
          '</div>' +
          '<button type="button" class="modal-close-btn" id="shv-pick-detail-x" aria-label="Đóng">' + SVG.close + '</button>' +
        '</div>' +
        '<div class="modal-body" id="shv-pick-detail-body" style="padding:16px 18px; max-height:65vh; overflow-y:auto;"></div>' +
        '<div class="modal-footer" style="padding:12px 18px; border-top:1px solid #f1f5f9; display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap; background:#f8fafc;">' +
          '<div style="display:flex; gap:8px; flex-wrap:wrap;">' +
            '<button type="button" class="btn btn-outline" id="shv-pick-detail-pdf" style="font-size:12px;">' + SVG.printer + ' In danh sách nhặt (PDF)</button>' +
            '<button type="button" class="btn btn-primary" id="shv-pick-detail-done" style="font-size:12px; font-weight:700;">Hoàn tất nhặt</button>' +
          '</div>' +
          '<button type="button" class="btn btn-outline" id="shv-pick-detail-close" style="font-size:12px;">Đóng</button>' +
        '</div>' +
      '</div>';
    document.body.appendChild(wrap);
    var closeFn = function () {
      if (typeof window.closeModal === 'function') window.closeModal(PICK_DETAIL_MODAL_ID);
      else wrap.classList.remove('active');
    };
    wrap.querySelector('#shv-pick-detail-x')?.addEventListener('click', closeFn);
    wrap.querySelector('#shv-pick-detail-close')?.addEventListener('click', closeFn);
    wrap.querySelector('#shv-pick-detail-pdf')?.addEventListener('click', function () {
      if (state.activePickDetail && state.activePickDetail.batch_code) {
        openPickListPdf(state.activePickDetail.batch_code);
      }
    });
    wrap.querySelector('#shv-pick-detail-done')?.addEventListener('click', function () {
      if (state.activePickDetail && state.activePickDetail.batch_code) {
        updatePickStatus(state.activePickDetail.batch_code, 'COMPLETED').then(closeFn);
      }
    });
    return wrap;
  }

  async function openPickDetailModal(batchCode) {
    var reqFn = requester();
    if (!reqFn || !batchCode) return;
    var modal = ensurePickDetailModalMounted();
    var surface = resolveSurface();
    setSheetMode(modal, surface === 'mobile');
    var res = await reqFn('GET', '/api/v1/orders/pick-lists/' + encodeURIComponent(batchCode));
    if (!res || !res.ok || !res.json || !res.json.success) {
      if (typeof window.showToast === 'function') window.showToast('Không tải được chi tiết phiếu nhặt.', 3000);
      return;
    }
    var pl = res.json.data;
    state.activePickDetail = pl;
    var subEl = document.getElementById('shv-pick-detail-sub');
    var bodyEl = document.getElementById('shv-pick-detail-body');
    var doneBtn = document.getElementById('shv-pick-detail-done');

    if (subEl) {
      subEl.textContent = pl.batch_code + ' · Nhân viên: ' + (pl.assignee || pl.operator_id) + ' · ' + pl.order_count + ' đơn / ' + pl.total_items + ' SP';
    }
    if (doneBtn) {
      var pickSt = String(pl.status || '').toUpperCase();
      doneBtn.style.display = (pickSt === 'COMPLETED' || pickSt === 'CANCELLED') ? 'none' : 'inline-flex';
    }
    if (bodyEl) {
      var noteHtml = pl.note
        ? '<div style="margin-bottom:10px; font-size:12px; color:#334155; background:#f8fafc; padding:8px 10px; border-radius:6px;">Ghi chú: ' + esc(pl.note) + '</div>'
        : '';
      var itemsList = Array.isArray(pl.items) ? pl.items : [];
      if (surface === 'mobile') {
        var mobRows = itemsList.map(function (it, idx) {
          var sns = (it.orderSns || []).slice(0, 6).map(function (sn) { return '#' + esc(sn); }).join(', ');
          return (
            '<div class="shv-mob-sku-summary-card">' +
              '<div style="min-width:0; flex:1;">' +
                '<div style="font-weight:700; font-family:monospace; color:#0f172a;">' + (idx + 1) + '. ' + esc(it.sku) + '</div>' +
                '<div style="font-size:12px; color:#475569; margin-top:2px;">' + esc(it.itemName) + '</div>' +
                (sns ? '<div style="font-size:11px; color:#64748b; margin-top:3px;">Đơn: ' + sns + '</div>' : '') +
              '</div>' +
              '<div class="shv-mob-sku-qty-col">' +
                '<strong style="color:var(--primary); font-size:15px;">x' + Number(it.totalQuantity || 0) + '</strong>' +
              '</div>' +
            '</div>'
          );
        }).join('');
        bodyEl.innerHTML = noteHtml + '<div class="shv-mob-sku-summary-list">' + (mobRows || '<div class="shv-ret-empty-sku">Không có dòng SKU chi tiết.</div>') + '</div>';
      } else {
        var itemRows = itemsList.map(function (it, idx) {
          return (
            '<tr>' +
              '<td>' + (idx + 1) + '</td>' +
              '<td><strong style="font-family:monospace;">' + esc(it.sku) + '</strong><div style="font-size:11.5px; color:#475569;">' + esc(it.itemName) + '</div></td>' +
              '<td style="font-weight:800; color:var(--primary); font-size:14px;">' + Number(it.totalQuantity || 0) + '</td>' +
              '<td style="font-size:11px; color:#475569;">' + (it.orderSns || []).map(function (sn) { return '#' + esc(sn); }).join(', ') + '</td>' +
            '</tr>'
          );
        }).join('');
        bodyEl.innerHTML =
          noteHtml +
          '<table class="data-table"><thead><tr><th>STT</th><th>SKU / Sản phẩm</th><th>SL cần nhặt</th><th>Thuộc đơn</th></tr></thead><tbody>' +
          (itemRows || '<tr><td colspan="4" style="text-align:center; color:#64748b;">Không có dòng SKU chi tiết.</td></tr>') +
          '</tbody></table>';
      }
    }
    if (typeof window.openModal === 'function') window.openModal(PICK_DETAIL_MODAL_ID);
    else modal.classList.add('active');
  }

  function ensureHandoverCreateModalMounted() {
    var existing = document.getElementById(HANDOVER_CREATE_MODAL_ID);
    if (existing) return existing;
    var wrap = document.createElement('div');
    wrap.className = 'modal-backdrop';
    wrap.id = HANDOVER_CREATE_MODAL_ID;
    wrap.innerHTML =
      '<div class="modal-box" style="max-width:520px; width:95vw;">' +
        '<div class="modal-header" style="border-bottom:1px solid #f1f5f9; padding:12px 18px;">' +
          '<div style="font-weight:700; font-size:15px; color:#0f172a;">Tạo Phiếu Giao / Nhận Shipper (PDF)</div>' +
          '<button type="button" class="modal-close-btn" id="shv-ho-create-x" aria-label="Đóng">' + SVG.close + '</button>' +
        '</div>' +
        '<div class="modal-body" style="padding:16px 18px;">' +
          '<div style="background:#eff6ff; border:1px solid #bfdbfe; border-radius:8px; padding:10px 12px; margin-bottom:12px; font-size:12.5px; color:#1e40af;">' +
            'Số đơn được chọn/gộp: <strong id="shv-ho-order-count">0</strong> đơn' +
          '</div>' +
          '<div style="display:grid; grid-template-columns:1fr 1fr; gap:10px; margin-bottom:10px;">' +
            '<div>' +
              '<label style="font-weight:600; font-size:12px; color:#475569; display:block; margin-bottom:4px;">Loại phiếu:</label>' +
              '<select id="shv-ho-type-select" class="text-input" style="width:100%;">' +
                '<option value="DELIVERY">Phiếu giao đi</option>' +
                '<option value="RETURN_RECEIPT">Phiếu nhận hoàn</option>' +
              '</select>' +
            '</div>' +
            '<div>' +
              '<label style="font-weight:600; font-size:12px; color:#475569; display:block; margin-bottom:4px;">Đơn vị vận chuyển:</label>' +
              '<input type="text" id="shv-ho-carrier-input" class="text-input" style="width:100%;" placeholder="VD: SPX Express, J&T..." />' +
            '</div>' +
          '</div>' +
          '<div style="display:grid; grid-template-columns:1fr 1fr; gap:10px; margin-bottom:10px;">' +
            '<div>' +
              '<label style="font-weight:600; font-size:12px; color:#475569; display:block; margin-bottom:4px;">Tên tài xế / bưu tá:</label>' +
              '<input type="text" id="shv-ho-driver-input" class="text-input" style="width:100%;" placeholder="Nguyễn Văn B..." />' +
            '</div>' +
            '<div>' +
              '<label style="font-weight:600; font-size:12px; color:#475569; display:block; margin-bottom:4px;">SĐT tài xế:</label>' +
              '<input type="text" id="shv-ho-phone-input" class="text-input" style="width:100%;" placeholder="09..." />' +
            '</div>' +
          '</div>' +
          '<div style="margin-bottom:10px;">' +
            '<label style="font-weight:600; font-size:12px; color:#475569; display:block; margin-bottom:4px;">Mã đơn hàng (mỗi mã cách nhau dấu phẩy hoặc xuống dòng):</label>' +
            '<textarea id="shv-ho-orders-textarea" class="text-input" style="width:100%; height:70px; font-family:monospace; font-size:12px;"></textarea>' +
          '</div>' +
          '<div>' +
            '<label style="font-weight:600; font-size:12px; color:#475569; display:block; margin-bottom:4px;">Ghi chú bàn giao:</label>' +
            '<input type="text" id="shv-ho-note-input" class="text-input" style="width:100%;" placeholder="VD: Đủ túi niêm phong, lấy hàng ca chiều..." />' +
          '</div>' +
        '</div>' +
        '<div class="modal-footer" style="padding:12px 18px; border-top:1px solid #f1f5f9; display:flex; justify-content:flex-end; gap:8px; flex-wrap:wrap; background:#f8fafc;">' +
          '<button type="button" class="btn btn-outline" id="shv-ho-create-cancel" style="font-size:12px;">Đóng</button>' +
          '<button type="button" class="btn btn-outline" id="shv-ho-draft-submit" style="font-size:12px; font-weight:700;">Lưu nháp</button>' +
          '<button type="button" class="btn btn-primary" id="shv-ho-create-submit" style="font-size:12.5px; font-weight:700;">Lập &amp; Xuất PDF Bàn Giao</button>' +
        '</div>' +
      '</div>';
    document.body.appendChild(wrap);
    var closeFn = function () {
      if (typeof window.closeModal === 'function') window.closeModal(HANDOVER_CREATE_MODAL_ID);
      else wrap.classList.remove('active');
    };
    wrap.querySelector('#shv-ho-create-x')?.addEventListener('click', closeFn);
    wrap.querySelector('#shv-ho-create-cancel')?.addEventListener('click', closeFn);
    wrap.querySelector('#shv-ho-draft-submit')?.addEventListener('click', function () { submitCreateHandover('DRAFT'); });
    wrap.querySelector('#shv-ho-create-submit')?.addEventListener('click', function () { submitCreateHandover('CONFIRMED'); });
    return wrap;
  }

  function openCreateHandoverModal(overrideOrderSns) {
    var modal = ensureHandoverCreateModalMounted();
    setSheetMode(modal, resolveSurface() === 'mobile');
    var overrideList = Array.isArray(overrideOrderSns)
      ? overrideOrderSns.map(function (s) { return String(s || '').trim(); }).filter(Boolean)
      : [];
    var pool = (window.__OMIHUB_LIVE_STATE__ && Array.isArray(window.__OMIHUB_LIVE_STATE__.orders))
      ? window.__OMIHUB_LIVE_STATE__.orders
      : [];
    var selected = [];
    if (overrideList.length > 0) {
      var overrideSet = new Set(overrideList);
      selected = pool.filter(function (o) {
        return o && (overrideSet.has(o.order_sn) || (o.tracking_number && overrideSet.has(o.tracking_number)));
      });
    } else {
      selected = getSelectedOrderPool();
      if (selected.length === 0 && pool.length > 0) {
        selected = pool.filter(function (o) {
          return o && o.tracking_number && !/^(N\/A|CHUA|NONE|-)/i.test(o.tracking_number) && String(o.status || '').toUpperCase() !== 'CANCELLED';
        }).slice(0, 10);
      }
    }
    var sns = overrideList.length > 0
      ? (selected.length > 0 ? Array.from(new Set(selected.map(function (o) { return o.order_sn; }).filter(Boolean))) : overrideList)
      : selected.map(function (o) { return o.order_sn; }).filter(Boolean);
    var firstCarrier = (selected.find(function (o) { return o && o.shipping_carrier; }) || {}).shipping_carrier || 'SPX Express';
    var cntEl = document.getElementById('shv-ho-order-count');
    var typeSel = document.getElementById('shv-ho-type-select');
    var carrierInp = document.getElementById('shv-ho-carrier-input');
    var driverInp = document.getElementById('shv-ho-driver-input');
    var phoneInp = document.getElementById('shv-ho-phone-input');
    var noteInp = document.getElementById('shv-ho-note-input');
    var ordersArea = document.getElementById('shv-ho-orders-textarea');
    if (cntEl) cntEl.textContent = String(sns.length);
    if (typeSel) typeSel.value = state.handoverManifestType === 'RETURN_RECEIPT' ? 'RETURN_RECEIPT' : 'DELIVERY';
    if (carrierInp) carrierInp.value = firstCarrier;
    if (driverInp) driverInp.value = '';
    if (phoneInp) phoneInp.value = '';
    if (noteInp) noteInp.value = '';
    if (ordersArea) ordersArea.value = sns.join('\n');

    if (typeof window.openModal === 'function') window.openModal(HANDOVER_CREATE_MODAL_ID);
    else modal.classList.add('active');
  }

  async function submitCreateHandover(statusArg) {
    if (state.submitting) return;
    var reqFn = requester();
    if (!reqFn) return;
    var initialStatus = statusArg === 'DRAFT' ? 'DRAFT' : 'CONFIRMED';
    var manifestType = document.getElementById('shv-ho-type-select')?.value === 'RETURN_RECEIPT' ? 'RETURN_RECEIPT' : 'DELIVERY';
    var carrier = String(document.getElementById('shv-ho-carrier-input')?.value || '').trim() || 'VAN CHUYEN';
    var driverName = String(document.getElementById('shv-ho-driver-input')?.value || '').trim();
    var driverPhone = String(document.getElementById('shv-ho-phone-input')?.value || '').trim();
    var note = String(document.getElementById('shv-ho-note-input')?.value || '').trim();
    var rawOrders = String(document.getElementById('shv-ho-orders-textarea')?.value || '');
    var orderSns = rawOrders.split(/[\s,;]+/).map(function (s) { return s.trim(); }).filter(Boolean);

    if (orderSns.length === 0) {
      if (typeof window.showToast === 'function') window.showToast('Vui lòng nhập hoặc chọn ít nhất 1 mã đơn để bàn giao.', 3000);
      return;
    }

    var snSet = new Set(orderSns);
    var liveOrders = window.__OMIHUB_LIVE_STATE__ && Array.isArray(window.__OMIHUB_LIVE_STATE__.orders)
      ? window.__OMIHUB_LIVE_STATE__.orders
      : [];
    var knownOrders = getSelectedOrderPool().concat(liveOrders);
    var shopIds = new Set(
      knownOrders
        .filter(function (o) { return o && snSet.has(o.order_sn) && o.shop_id; })
        .map(function (o) { return o.shop_id; })
    );

    var btn = document.getElementById(initialStatus === 'DRAFT' ? 'shv-ho-draft-submit' : 'shv-ho-create-submit');
    state.submitting = true;
    if (btn) { btn.disabled = true; btn.textContent = 'Đang lưu...'; }
    try {
      var res = await reqFn('POST', '/api/v1/orders/handover-manifests', {
        body: {
          carrier: carrier,
          orderSns: orderSns,
          ...(shopIds.size === 1 ? { shopId: Array.from(shopIds)[0] } : {}),
          driverName: driverName,
          driverPhone: driverPhone,
          note: note,
          manifestType: manifestType,
          initialStatus: initialStatus,
        },
      });
      if (!res || !res.ok || !res.json || !res.json.success) {
        var msg = (res && res.json && res.json.error && res.json.error.message) || 'Không thể lập phiếu bàn giao.';
        if (typeof window.showToast === 'function') window.showToast(esc(msg), 3500);
        return;
      }
      if (typeof window.closeModal === 'function') window.closeModal(HANDOVER_CREATE_MODAL_ID);
      else document.getElementById(HANDOVER_CREATE_MODAL_ID)?.classList.remove('active');

      var created = res.json.data;
      if (typeof window.showToast === 'function') {
        var prefixTxt = initialStatus === 'DRAFT' ? 'Đã lưu nháp phiếu ' : 'Đã lập phiếu ';
        window.showToast(prefixTxt + esc(created.manifestCode) + ' (' + Number(created.packageCount || 0) + ' kiện)', 3200);
      }
      state.activeTab = 'handover';
      if (hasRouterHost() && typeof window.switchOrderSubRoute === 'function') {
        await window.switchOrderSubRoute('handover-bills');
      } else {
        await openWarehouseWorkspace('handover', { fromRouter: true });
      }
      if (initialStatus !== 'DRAFT' && created && created.manifestCode) {
        openHandoverPdf(created.manifestCode);
      }
    } finally {
      state.submitting = false;
      if (btn) {
        btn.disabled = false;
        btn.textContent = initialStatus === 'DRAFT' ? 'Lưu nháp' : 'Lập & Xuất PDF Bàn Giao';
      }
    }
  }

  async function submitPickAssignment() {
    var selected = getSelectedOrderPool();
    if (typeof window.closeModal === 'function') window.closeModal('modal-assign-picking');
    if (selected.length === 0) {
      if (typeof window.showToast === 'function') window.showToast('Hãy chọn ít nhất 1 đơn hàng để tạo phiếu nhặt.', 2800);
      return null;
    }
    var reqFn = requester();
    if (!reqFn) return null;

    var selEl = document.getElementById('pick-assignee-select') || document.querySelector('#modal-assign-picking select');
    var noteEl = document.getElementById('pick-note-input') || document.querySelector('#modal-assign-picking textarea');
    var assignee = selEl ? String(selEl.value || '').trim() : '';
    var note = noteEl ? String(noteEl.value || '').trim() : '';

    var shopIds = new Set(selected.map(function (o) { return o && o.shop_id; }).filter(Boolean));
    var orderSns = selected.map(function (o) { return o && o.order_sn; }).filter(Boolean);
    var res = await reqFn('POST', '/api/v1/orders/pick-lists', {
      body: {
        orderSns: orderSns,
        ...(shopIds.size === 1 ? { shopId: Array.from(shopIds)[0] } : {}),
        assignee: assignee || undefined,
        note: note || undefined,
      },
    });
    if (!res || !res.ok || !res.json || !res.json.success) {
      var msg = (res && res.json && res.json.error && res.json.error.message) || 'Không thể tạo phiếu nhặt hàng.';
      if (typeof window.showToast === 'function') window.showToast(esc(msg), 3500);
      return null;
    }
    var created = res.json.data || {};
    if (typeof window.showToast === 'function') {
      window.showToast('Đã tạo phiếu nhặt ' + esc(created.batchCode || '') + ' (' + Number(created.totalOrders || 0) + ' đơn / ' + Number(created.totalItems || 0) + ' SP)', 3200);
    }
    if (hasRouterHost() && typeof window.switchOrderSubRoute === 'function') {
      await window.switchOrderSubRoute('pick-lists');
    } else {
      await openWarehouseWorkspace('pick');
    }
    return created;
  }

  async function updatePickStatus(batchCode, nextStatus) {
    var reqFn = requester();
    if (!reqFn || !batchCode) return;
    var res = await reqFn('PATCH', '/api/v1/orders/pick-lists/' + encodeURIComponent(batchCode) + '/status', {
      body: { status: nextStatus },
    });
    if (res && res.ok && res.json && res.json.success) {
      if (typeof window.showToast === 'function') {
        window.showToast(nextStatus === 'COMPLETED' ? ('Đã hoàn tất nhặt phiếu ' + esc(batchCode)) : ('Đã cập nhật phiếu ' + esc(batchCode)), 2500);
      }
      await loadCurrentTabData({ silent: true });
    } else {
      var pickErr = (res && res.json && res.json.error && res.json.error.message) || 'Không thể cập nhật trạng thái phiếu nhặt.';
      if (typeof window.showToast === 'function') window.showToast(esc(pickErr), 3500);
    }
  }

  async function markHandedOver(manifestCode) {
    var reqFn = requester();
    if (!reqFn || !manifestCode) return;
    var res = await reqFn('PATCH', '/api/v1/orders/handover-manifests/' + encodeURIComponent(manifestCode) + '/status', {
      body: { status: 'HANDED_OVER' },
    });
    if (res && res.ok && res.json && res.json.success) {
      if (typeof window.showToast === 'function') {
        window.showToast('Đã xác nhận bàn giao shipper (' + esc(manifestCode) + ')', 2600);
      }
      await loadCurrentTabData({ silent: true });
    } else {
      var hoErr = (res && res.json && res.json.error && res.json.error.message) || 'Không thể xác nhận bàn giao shipper.';
      if (typeof window.showToast === 'function') window.showToast(esc(hoErr), 3500);
    }
  }

  function openPickListPdf(batchCode) {
    if (!batchCode) return;
    var url = '/api/v1/orders/pick-lists/' + encodeURIComponent(batchCode) + '/pdf';
    if (window.OmiHubPrintManager && typeof window.OmiHubPrintManager.openPdfViewer === 'function') {
      window.OmiHubPrintManager.openPdfViewer([
        {
          ok: true,
          orderSn: batchCode,
          shopId: '',
          source: 'R2_CACHE',
          labelUrl: url,
        },
      ], batchCode);
    }
  }

  function ensureDraftDeleteModalMounted() {
    var existing = document.getElementById(DRAFT_DELETE_MODAL_ID);
    if (existing) return existing;
    var wrap = document.createElement('div');
    wrap.id = DRAFT_DELETE_MODAL_ID;
    wrap.className = 'modal-backdrop';
    wrap.innerHTML =
      '<div class="modal-box" style="max-width:400px; width:92vw;">' +
        '<div class="modal-header" style="border-bottom:1px solid #f1f5f9; padding:12px 18px;">' +
          '<div style="font-weight:700; font-size:15px; color:#0f172a;">Xoá phiếu nháp</div>' +
          '<button type="button" class="modal-close-btn" id="shv-wh-del-draft-x" aria-label="Đóng">' + SVG.close + '</button>' +
        '</div>' +
        '<div class="modal-body" style="padding:16px 18px; font-size:13px; color:#334155;">' +
          'Bạn chắc chắn muốn xoá phiếu nháp <strong id="shv-wh-del-draft-code" style="font-family:monospace;"></strong>? Thao tác này không ảnh hưởng đến các phiếu đã xác nhận.' +
        '</div>' +
        '<div class="modal-footer" style="padding:12px 18px; border-top:1px solid #f1f5f9; display:flex; justify-content:flex-end; gap:8px; background:#f8fafc;">' +
          '<button type="button" class="btn btn-outline" id="shv-wh-del-draft-cancel">Đóng</button>' +
          '<button type="button" class="btn btn-primary" style="background:#dc2626; border-color:#dc2626;" id="shv-wh-del-draft-confirm">Xoá phiếu nháp</button>' +
        '</div>' +
      '</div>';
    document.body.appendChild(wrap);
    var closeFn = function () {
      state.pendingDeleteManifestCode = null;
      if (typeof window.closeModal === 'function') window.closeModal(DRAFT_DELETE_MODAL_ID);
      else wrap.classList.remove('active');
    };
    wrap.querySelector('#shv-wh-del-draft-x')?.addEventListener('click', closeFn);
    wrap.querySelector('#shv-wh-del-draft-cancel')?.addEventListener('click', closeFn);
    wrap.querySelector('#shv-wh-del-draft-confirm')?.addEventListener('click', function () {
      var code = state.pendingDeleteManifestCode;
      closeFn();
      if (code) executeDeleteDraftHandover(code);
    });
    return wrap;
  }

  function confirmDeleteDraftHandover(manifestCode) {
    if (!manifestCode) return;
    state.pendingDeleteManifestCode = manifestCode;
    var modal = ensureDraftDeleteModalMounted();
    setSheetMode(modal, resolveSurface() === 'mobile');
    var codeEl = document.getElementById('shv-wh-del-draft-code');
    if (codeEl) codeEl.textContent = manifestCode;
    if (typeof window.openModal === 'function') window.openModal(DRAFT_DELETE_MODAL_ID);
    else modal.classList.add('active');
  }

  async function executeDeleteDraftHandover(manifestCode) {
    var reqFn = requester();
    if (!reqFn || !manifestCode) return null;
    try {
      var res = await reqFn('DELETE', '/api/v1/orders/handover-manifests/' + encodeURIComponent(manifestCode));
      if (!res || !res.ok || !res.json || !res.json.success) {
        var msg = (res && res.json && res.json.error && res.json.error.message) || 'Không thể xoá phiếu nháp.';
        if (typeof window.showToast === 'function') window.showToast(esc(msg), 3500);
        return null;
      }
      if (typeof window.showToast === 'function') {
        window.showToast('Đã xoá phiếu nháp ' + esc(manifestCode), 2600);
      }
      await loadCurrentTabData({ silent: true });
      return res.json.data;
    } catch (err) {
      if (typeof window.showToast === 'function') {
        window.showToast(esc((err && err.message) || 'Lỗi kết nối khi xoá phiếu nháp.'), 3500);
      }
      return null;
    }
  }

  function openHandoverPdf(manifestCode) {
    if (!manifestCode) return;
    var url = '/api/v1/orders/handover-manifests/' + encodeURIComponent(manifestCode) + '/pdf';
    if (window.OmiHubPrintManager && typeof window.OmiHubPrintManager.openPdfViewer === 'function') {
      window.OmiHubPrintManager.openPdfViewer([
        {
          ok: true,
          orderSn: manifestCode,
          shopId: '',
          source: 'R2_CACHE',
          labelUrl: url,
        },
      ], manifestCode);
    }
  }

  function bindWorkspaceEvents(root) {
    if (!root || root.__shvWhBound) return;
    root.__shvWhBound = true;
    root.addEventListener('click', function (ev) {
      var btn = ev.target && typeof ev.target.closest === 'function' ? ev.target.closest('[data-wh-action]') : null;
      if (!btn) return;
      var action = btn.getAttribute('data-wh-action');
      var code = btn.getAttribute('data-code') || '';
      var val = btn.getAttribute('data-val') || '';
      if (action === 'close') {
        if (hasRouterHost() && typeof window.switchOrderSubRoute === 'function') {
          window.switchOrderSubRoute('orders');
        } else {
          closeWarehouseWorkspace();
        }
      } else if (action === 'refresh') {
        loadCurrentTabData();
      } else if (action === 'switch-tab') {
        state.activeTab = btn.getAttribute('data-tab') === 'handover' ? 'handover' : 'pick';
        renderWorkspace();
      } else if (action === 'set-owner-scope') {
        state.pickOwnerScope = val === 'mine' ? 'mine' : 'all';
        loadCurrentTabData();
      } else if (action === 'set-manifest-type') {
        state.handoverManifestType = (val === 'DELIVERY' || val === 'RETURN_RECEIPT') ? val : 'all';
        loadCurrentTabData();
      } else if (action === 'open-create-pick') {
        if (getSelectedOrderPool().length > 0 && typeof window.openModalAssignPick === 'function') {
          window.openModalAssignPick();
        } else if (typeof window.showToast === 'function') {
          window.showToast('Hãy chọn đơn ở danh sách đơn hàng rồi bấm "Phân công nhặt".', 3000);
        }
      } else if (action === 'open-create-handover') {
        openCreateHandoverModal();
      } else if (action === 'view-pick-detail') {
        openPickDetailModal(code);
      } else if (action === 'print-pick-pdf') {
        openPickListPdf(code);
      } else if (action === 'complete-pick') {
        updatePickStatus(code, 'COMPLETED');
      } else if (action === 'cancel-pick') {
        updatePickStatus(code, 'CANCELLED');
      } else if (action === 'view-handover-pdf') {
        openHandoverPdf(code);
      } else if (action === 'confirm-delete-draft') {
        confirmDeleteDraftHandover(code);
      } else if (action === 'mark-handed-over') {
        markHandedOver(code);
      }
    });
    root.addEventListener('input', function (ev) {
      if (ev.target && ev.target.id === 'shv-wh-search-input') {
        state.search = String(ev.target.value || '').trim();
        if (searchDebounceTimer) clearTimeout(searchDebounceTimer);
        searchDebounceTimer = setTimeout(function () {
          loadCurrentTabData({ silent: true });
        }, 250);
      }
    });
  }

  function openWarehouseWorkspace(tab, opts) {
    var options = opts || {};
    if (options.surface === 'mobile' || options.surface === 'desktop') {
      state.surfaceOverride = options.surface;
    } else if (!options.fromRouter) {
      state.surfaceOverride = null;
    }

    if (!options.fromRouter) {
      if (window.OmiHubReturnsManager && typeof window.OmiHubReturnsManager.isReturnsWorkspaceOpen === 'function' && window.OmiHubReturnsManager.isReturnsWorkspaceOpen()) {
        window.OmiHubReturnsManager.closeReturnsWorkspace();
      }
      if (window.OmiHubPrintManager && typeof window.OmiHubPrintManager.isPrintHistoryOpen === 'function' && window.OmiHubPrintManager.isPrintHistoryOpen()) {
        window.OmiHubPrintManager.closePrintHistoryWorkspace();
      }
    }
    if (tab === 'handover' || tab === 'pick') {
      state.activeTab = tab;
    }
    state.open = true;
    toggleNormalOrderContainers(true);
    ensureWorkspaceRoot();
    var btn = document.getElementById('btn-period-warehouse-ops');
    if (btn) btn.classList.add('active');
    return loadCurrentTabData();
  }

  function closeWarehouseWorkspace() {
    if (!state.open) return;
    state.open = false;
    toggleNormalOrderContainers(false);
    renderWorkspace();
    var btn = document.getElementById('btn-period-warehouse-ops');
    if (btn) btn.classList.remove('active');
    if (window.OmiHubOrdersMobile && typeof window.OmiHubOrdersMobile.sync === 'function') {
      window.OmiHubOrdersMobile.sync();
    }
  }

  var batchPrepareInFlight = false;
  var batchPackInFlight = false;

  function checkOrderIncompleteBasic(order) {
    if (typeof window.isOrderIncomplete === 'function') {
      return Boolean(window.isOrderIncomplete(order)?.incomplete);
    }
    if (!order || typeof order !== 'object') return true;
    var items = Array.isArray(order.items) ? order.items : [];
    var st = String(order.status || '').trim().toUpperCase();
    return items.length === 0 || !st || st === 'PENDING_SOURCE_VERIFICATION' || st === 'UNVERIFIED';
  }

  function refreshOrderViewsAfterBatchMutation() {
    var pool = (window.__OMIHUB_LIVE_STATE__ && Array.isArray(window.__OMIHUB_LIVE_STATE__.orders))
      ? window.__OMIHUB_LIVE_STATE__.orders
      : [];
    if (typeof window.renderOrdersTable === 'function') {
      window.renderOrdersTable(pool);
    } else if (typeof window.renderOrdersRows === 'function') {
      window.renderOrdersRows(pool);
    }
    if (typeof window.updateOrderTabCounters === 'function') {
      window.updateOrderTabCounters(pool);
    }
    if (window.OmiHubOrdersMobile && typeof window.OmiHubOrdersMobile.sync === 'function') {
      window.OmiHubOrdersMobile.sync();
    }
  }

  async function confirmBatchPrepareOrders(selectedOrders) {
    var reqFn = requester();
    var selected = Array.isArray(selectedOrders) ? selectedOrders : [];
    if (typeof window.closeModal === 'function') window.closeModal('modal-prepare-orders');

    if (selected.length === 0) {
      if (typeof window.showToast === 'function') window.showToast('Vui lòng chọn ít nhất 1 đơn hàng để chuẩn bị.');
      return null;
    }
    if (!reqFn) {
      if (typeof window.showToast === 'function') window.showToast('API Client OmiHub chưa được khởi tạo.');
      return null;
    }
    if (batchPrepareInFlight) {
      if (typeof window.showToast === 'function') window.showToast('Đang thực hiện chuẩn bị hàng loạt, vui lòng đợi...');
      return null;
    }

    var excludePreorder = Boolean(document.getElementById('prep-opt-preorder')?.checked);
    var singleItemOnly = Boolean(document.getElementById('prep-opt-single')?.checked);
    var nowMs = Date.now();
    var skipped = [];
    var groupMap = new Map();

    for (var i = 0; i < selected.length; i++) {
      var ord = selected[i];
      if (!ord || !ord.order_sn) continue;
      var sn = String(ord.order_sn).trim();
      var shopId = String(ord.shop_id || ord.shopId || '').trim();
      var channelId = String(ord.channel || ord.channelId || '').trim().toLowerCase();

      if (!shopId || !channelId) {
        skipped.push({ orderSn: sn, reason: 'Thiếu Shop ID hoặc Sàn TMĐT' });
        continue;
      }
      if (checkOrderIncompleteBasic(ord)) {
        skipped.push({ orderSn: sn, reason: 'Chưa đủ dữ liệu đối soát' });
        continue;
      }
      var trk = ord.tracking_number ? String(ord.tracking_number).trim() : '';
      var hasGenuineTrack = Boolean(trk && !/^OFG/i.test(trk) && trk !== 'MVD_OK');
      var whUpper = String(ord.warehouse_status || '').toUpperCase();
      var mktUpper = String(ord.status || '').toUpperCase();
      if (['CANCELLED', 'CANCELED', 'IN_CANCEL', 'UNPAID', 'RETURNED', 'REFUNDED', 'COMPLETED', 'SHIPPED', 'DELIVERED'].indexOf(mktUpper) >= 0) {
        skipped.push({ orderSn: sn, reason: 'Trạng thái đơn (' + mktUpper + ') không thể chuẩn bị' });
        continue;
      }
      if (hasGenuineTrack || (whUpper && whUpper !== 'CHO_XAC_NHAN')) {
        skipped.push({ orderSn: sn, reason: 'Đã có MVĐ hoặc đã qua bước chuẩn bị' });
        continue;
      }
      if (excludePreorder && (ord.is_preorder === true || ord.pre_order === true || (Number(ord.ship_by_date || 0) > nowMs + 5 * 86400 * 1000))) {
        skipped.push({ orderSn: sn, reason: 'Bỏ qua đơn Đặt trước (Pre-order)' });
        continue;
      }
      if (singleItemOnly) {
        var items = Array.isArray(ord.items) ? ord.items : [];
        var qtySum = items.reduce(function (acc, it) { return acc + Number(it && it.quantity ? it.quantity : 1); }, 0);
        if (items.length > 1 || qtySum > 1) {
          skipped.push({ orderSn: sn, reason: 'Bỏ qua đơn nhiều hơn 1 sản phẩm' });
          continue;
        }
      }

      var gk = shopId + '::' + channelId;
      if (!groupMap.has(gk)) groupMap.set(gk, { shopId: shopId, channelId: channelId, orderSns: [] });
      groupMap.get(gk).orderSns.push(sn);
    }

    var groups = Array.from(groupMap.values());
    var eligibleTotal = groups.reduce(function (s, g) { return s + g.orderSns.length; }, 0);
    if (eligibleTotal === 0) {
      var skipHint = skipped[0] ? (' (' + skipped[0].reason + ')') : '';
      if (typeof window.showToast === 'function') {
        window.showToast('Không có đơn hợp lệ để chuẩn bị hàng' + skipHint, 3500);
      }
      return { succeeded: [], failed: [], skipped: skipped };
    }

    batchPrepareInFlight = true;
    var allSucceeded = [];
    var allFailed = [];
    if (typeof window.showToast === 'function') {
      window.showToast('Đang gọi API sàn chuẩn bị ' + eligibleTotal + ' đơn (' + groups.length + ' gian hàng)...', 2600);
    }

    try {
      for (var gIdx = 0; gIdx < groups.length; gIdx++) {
        var grp = groups[gIdx];
        for (var offset = 0; offset < grp.orderSns.length; offset += 25) {
          var chunk = grp.orderSns.slice(offset, offset + 25);
          var res = await reqFn('POST', '/api/v1/orders/arrange-shipment', {
            body: { shopId: grp.shopId, channelId: grp.channelId, orderSns: chunk },
          });
          if (res && res.ok && res.json && res.json.success && res.json.data) {
            var succ = Array.isArray(res.json.data.succeeded) ? res.json.data.succeeded : [];
            var fail = Array.isArray(res.json.data.failed) ? res.json.data.failed : [];
            succ.forEach(function (it) { allSucceeded.push({ ...it, shopId: grp.shopId }); });
            fail.forEach(function (it) { allFailed.push(it); });
          } else {
            var errMsg = (res && res.json && res.json.error && res.json.error.message) || 'Lỗi gọi API chuẩn bị hàng';
            chunk.forEach(function (sn) { allFailed.push({ orderSn: sn, reason: errMsg }); });
          }
        }
      }

      if (allSucceeded.length > 0 && window.__OMIHUB_LIVE_STATE__ && Array.isArray(window.__OMIHUB_LIVE_STATE__.orders)) {
        var succByKey = new Map();
        allSucceeded.forEach(function (s) { succByKey.set(String(s.orderSn || '') + '::' + String(s.shopId || ''), s); });
        window.__OMIHUB_LIVE_STATE__.orders.forEach(function (o) {
          if (!o) return;
          var hit = succByKey.get(String(o.order_sn || '') + '::' + String(o.shop_id || o.shopId || ''));
          if (!hit) return;
          if (hit.trackingNumber) o.tracking_number = hit.trackingNumber;
          if (hit.carrier) o.shipping_carrier = hit.carrier;
          o.warehouse_status = 'CHO_IN_DON';
        });
        refreshOrderViewsAfterBatchMutation();
      }

      if (typeof window.showToast === 'function') {
        window.showToast(
          'Chuẩn bị hàng loạt: ' + allSucceeded.length + ' thành công' +
          (allFailed.length > 0 ? ', ' + allFailed.length + ' lỗi' : '') +
          (skipped.length > 0 ? ', ' + skipped.length + ' bỏ qua' : ''),
          4200
        );
      }
      return { succeeded: allSucceeded, failed: allFailed, skipped: skipped };
    } finally {
      batchPrepareInFlight = false;
    }
  }

  function resolveBatchPackActiveTab() {
    var activeBtn = document.querySelector('#drawer-batch-packing .batch-tab-btn.active');
    if (activeBtn && activeBtn.id === 'batch-tab-tao-phieu') return 'tao-phieu';
    if (activeBtn && activeBtn.id === 'batch-tab-hoan-hang') return 'hoan-hang';
    return 'dong-goi';
  }

  function renderBatchPackResultBox(html) {
    var box = document.getElementById('shv-batch-pack-result');
    var drawerBody = document.querySelector('#drawer-batch-packing textarea#batch-pack-textarea')?.closest('div');
    if (!box && drawerBody && drawerBody.parentElement) {
      box = document.createElement('div');
      box.id = 'shv-batch-pack-result';
      box.style.cssText = 'margin-top:12px; padding:10px 12px; border-radius:8px; font-size:12px; border:1px solid #cbd5e1; background:#f8fafc;';
      drawerBody.parentElement.appendChild(box);
    }
    if (box) {
      box.style.display = html ? 'block' : 'none';
      box.innerHTML = html || '';
    }
  }

  function getActiveShopFilterSafe() {
    var sel = document.getElementById('filter-shop-select');
    var v = sel ? String(sel.value || '').trim() : '';
    if (!v && window.activeGlobalShopId) {
      v = String(window.activeGlobalShopId).trim();
    }
    return v && v !== 'all' ? v : undefined;
  }

  function resolveCodesToOrderSns(codes) {
    var pool = (window.__OMIHUB_LIVE_STATE__ && Array.isArray(window.__OMIHUB_LIVE_STATE__.orders))
      ? window.__OMIHUB_LIVE_STATE__.orders
      : [];
    var resolved = [];
    codes.forEach(function (c) {
      var found = pool.find(function (o) {
        return o && (o.order_sn === c || (o.tracking_number && String(o.tracking_number).trim() === c));
      });
      if (found && found.order_sn) resolved.push(String(found.order_sn));
      else if (c) resolved.push(String(c));
    });
    return Array.from(new Set(resolved));
  }

  async function executeBatchPacking(options) {
    var opts = options || {};
    var tab = opts.tab || resolveBatchPackActiveTab();
    var ta = document.getElementById('batch-pack-textarea');
    var rawText = opts.codesText !== undefined ? String(opts.codesText) : (ta ? String(ta.value || '') : '');
    var codes = Array.from(new Set(rawText.split(/[\r\n,;]+/).map(function (s) { return s.trim(); }).filter(Boolean)));

    if (tab === 'tao-phieu') {
      if (typeof window.closeDrawerBatchPacking === 'function') window.closeDrawerBatchPacking();
      var resolvedSns = resolveCodesToOrderSns(codes);
      openCreateHandoverModal(resolvedSns);
      return { mode: 'tao-phieu', codes: codes, orderSns: resolvedSns };
    }
    if (tab === 'hoan-hang') {
      if (typeof window.closeDrawerBatchPacking === 'function') window.closeDrawerBatchPacking();
      if (window.OmiHubReturnsManager && typeof window.OmiHubReturnsManager.openReturnsWorkspace === 'function') {
        window.OmiHubReturnsManager.openReturnsWorkspace();
      } else if (typeof window.showToast === 'function') {
        window.showToast('Mở Quản lý trả hàng để đối soát đơn hoàn.', 2800);
      }
      return { mode: 'hoan-hang', codes: codes };
    }

    if (codes.length === 0) {
      if (typeof window.showToast === 'function') window.showToast('Vui lòng nhập hoặc chọn ít nhất 1 mã đơn / MVĐ.');
      return null;
    }
    var reqFn = requester();
    if (!reqFn) {
      if (typeof window.showToast === 'function') window.showToast('API Client OmiHub chưa sẵn sàng.');
      return null;
    }
    if (batchPackInFlight) return null;

    batchPackInFlight = true;
    try {
      var shopId = getActiveShopFilterSafe();
      var res = await reqFn('POST', '/api/v1/orders/batch-pack', {
        body: { codes: codes, ...(shopId ? { shopId: shopId } : {}) },
      });
      if (!res || !res.ok || !res.json || !res.json.success) {
        var msg = (res && res.json && res.json.error && res.json.error.message) || 'Không thể xử lý đóng gói hàng loạt.';
        renderBatchPackResultBox('<span style="color:#dc2626; font-weight:700;">' + esc(msg) + '</span>');
        if (typeof window.showToast === 'function') window.showToast(msg, 3500);
        return null;
      }

      var data = res.json.data || {};
      var succ = Array.isArray(data.succeeded) ? data.succeeded : [];
      var already = Array.isArray(data.alreadyPacked) ? data.alreadyPacked : [];
      var fail = Array.isArray(data.failed) ? data.failed : [];

      if ((succ.length > 0 || already.length > 0) && window.__OMIHUB_LIVE_STATE__ && Array.isArray(window.__OMIHUB_LIVE_STATE__.orders)) {
        var packedMap = new Map();
        succ.concat(already).forEach(function (it) { packedMap.set(String(it.orderSn || '') + '::' + String(it.shopId || ''), true); });
        window.__OMIHUB_LIVE_STATE__.orders.forEach(function (o) {
          if (o && packedMap.get(String(o.order_sn || '') + '::' + String(o.shop_id || o.shopId || ''))) {
            o.warehouse_status = 'DA_DONG_GOI';
          }
        });
        refreshOrderViewsAfterBatchMutation();
      }

      var failHtml = fail.length > 0
        ? '<div style="margin-top:6px; color:#b91c1c;">Lỗi/Bỏ qua (' + fail.length + '): ' + fail.slice(0, 5).map(function (f) { return esc(f.code) + ' (' + esc(f.reason) + ')'; }).join(', ') + '</div>'
        : '';
      renderBatchPackResultBox(
        '<div style="font-weight:700; color:#15803d;">Đã đóng gói ' + succ.length + ' đơn' +
        (already.length > 0 ? ' · ' + already.length + ' đã đóng gói trước đó' : '') + '</div>' + failHtml
      );
      if (typeof window.showToast === 'function') {
        window.showToast('Đóng gói hàng loạt: ' + succ.length + ' đơn chuyển sang Đã đóng gói' + (already.length ? ' (+' + already.length + ' sẵn sàng)' : ''), 3800);
      }
      return data;
    } finally {
      batchPackInFlight = false;
    }
  }

  window.OmiHubWarehouseOps = {
    openWarehouseWorkspace: openWarehouseWorkspace,
    closeWarehouseWorkspace: closeWarehouseWorkspace,
    isWarehouseWorkspaceOpen: function () { return state.open; },
    submitPickAssignment: submitPickAssignment,
    openCreateHandoverModal: openCreateHandoverModal,
    openPickDetailModal: openPickDetailModal,
    openPickListPdf: openPickListPdf,
    openHandoverPdf: openHandoverPdf,
    confirmDeleteDraftHandover: confirmDeleteDraftHandover,
    confirmBatchPrepareOrders: confirmBatchPrepareOrders,
    executeBatchPacking: executeBatchPacking,
    resetBatchPackFeedback: function () { renderBatchPackResultBox(''); },
  };
})(window, document);
