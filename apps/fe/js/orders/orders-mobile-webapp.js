/**
 * OmiHub Orders Mobile WebApp Renderer (Slice C1 — Rule 0F + Core-First)
 * Dedicated mobile-first WebApp interface mounted inside #orders-mobile-webapp-host.
 * Strictly zero <table> tags across the mobile DOM surface, 44px+ touch targets,
 * 5-route sub-navigation bar, 3-tier Finance Core card strip & fee bottom sheet,
 * server bucket counters, and server pagination.
 */
(function (window, document) {
  'use strict';

  var SVG = {
    search: '<svg width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.75" viewBox="0 0 24 24"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>',
    filter: '<svg width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.75" viewBox="0 0 24 24"><polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3"/></svg>',
    flame: '<svg width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.8" viewBox="0 0 24 24"><path d="M12 2c1 4 4 6 4 10a4 4 0 11-8 0c0-2 1-4 2-5 0 2 1 3 2 3z"/></svg>',
    dots: '<svg width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><circle cx="5" cy="12" r="1.5"/><circle cx="12" cy="12" r="1.5"/><circle cx="19" cy="12" r="1.5"/></svg>',
    copy: '<svg width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.75" viewBox="0 0 24 24"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1"/></svg>',
    wallet: '<svg width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.75" viewBox="0 0 24 24"><rect x="2" y="5" width="20" height="14" rx="2"/><path d="M16 12h6"/></svg>',
    percent: '<svg width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.75" viewBox="0 0 24 24"><line x1="19" y1="5" x2="5" y2="19"/><circle cx="6.5" cy="6.5" r="2.5"/><circle cx="17.5" cy="17.5" r="2.5"/></svg>',
    chevronDown: '<svg width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.8" viewBox="0 0 24 24"><polyline points="6 9 12 15 18 9"/></svg>',
    close: '<svg width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" viewBox="0 0 24 24"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>',
    truck: '<svg width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.75" viewBox="0 0 24 24"><rect x="1" y="3" width="15" height="13"/><polygon points="16 8 20 8 23 11 23 16 16 16 16 8"/><circle cx="5.5" cy="18.5" r="2.5"/><circle cx="18.5" cy="18.5" r="2.5"/></svg>',
    clock: '<svg width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.75" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>',
    note: '<svg width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.75" viewBox="0 0 24 24"><path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 113 3L7 19l-4 1 1-4L16.5 3.5z"/></svg>',
    user: '<svg width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.75" viewBox="0 0 24 24"><path d="M20 21v-2a4 4 0 00-4-4H8a4 4 0 00-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>',
    ext: '<svg width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.75" viewBox="0 0 24 24"><path d="M18 13v6a2 2 0 01-2 2H5a2 2 0 01-2-2V8a2 2 0 012-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>',
  };

  var SUBNAV_ITEMS = [
    { route: 'orders', label: 'Đơn bán' },
    { route: 'returns', label: 'Trả hàng' },
    { route: 'print-history', label: 'Lịch sử in' },
    { route: 'pick-lists', label: 'Nhặt hàng' },
    { route: 'handover-bills', label: 'Giao / nhận' },
  ];

  var mobState = {
    filterSheetOpen: false,
    actionsSheetOpen: false,
    feeSheetOrderSn: null,
    activeHost: null,
  };

  function byId(id) {
    return document && typeof document.getElementById === 'function' ? document.getElementById(id) : null;
  }

  function esc(val) {
    if (val === undefined || val === null) return '';
    return String(val)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function fmtMoney(val) {
    if (val === null || val === undefined || !Number.isFinite(Number(val))) return '—';
    return Math.round(Number(val)).toLocaleString('vi-VN') + ' đ';
  }

  function getHostEl(explicitHost) {
    if (explicitHost) return explicitHost;
    return byId('orders-mobile-webapp-host');
  }

  function getOrdersPool() {
    if (window.OmiHubOrderFulfillmentCore && typeof window.OmiHubOrderFulfillmentCore.getActiveOrdersPool === 'function') {
      return window.OmiHubOrderFulfillmentCore.getActiveOrdersPool() || [];
    }
    if (window.__OMIHUB_LIVE_STATE__ && Array.isArray(window.__OMIHUB_LIVE_STATE__.orders)) {
      return window.__OMIHUB_LIVE_STATE__.orders.filter(function (o) {
        return !/^(SHP_|LZD_|TTS_)\d+$/.test(String((o && o.order_sn) || ''));
      });
    }
    return [];
  }

  function getPeriodApi() {
    return window.OmiHubOrderPeriodHistory || null;
  }

  function getLegacyMobileApi() {
    return window.OmiHubOrdersMobile || null;
  }

  function getPeriodState() {
    var p = getPeriodApi();
    return p && typeof p.getPaginationState === 'function' ? p.getPaginationState() : {};
  }

  function getServerBucketCounts() {
    var pState = getPeriodState();
    if (pState && pState.bucketCounts) return pState.bucketCounts;
    if (window.__OMIHUB_LIVE_STATE__ && window.__OMIHUB_LIVE_STATE__.bucketCounts) {
      return window.__OMIHUB_LIVE_STATE__.bucketCounts;
    }
    return null;
  }

  function getCoreApi() {
    return window.OmiHubOrderFulfillmentCore || null;
  }

  function getAdvancedFilters() {
    var core = getCoreApi();
    if (core && typeof core.getActiveAdvancedFilters === 'function') {
      return core.getActiveAdvancedFilters() || {};
    }
    return {};
  }

  function resolveChannelBadge(channel) {
    var ch = String(channel || '').trim().toLowerCase();
    if (ch === 'shopee') return '<span class="shv-mob-ch-badge is-shopee">Shopee</span>';
    if (ch === 'tiktok') return '<span class="shv-mob-ch-badge is-tiktok">TikTok</span>';
    if (ch === 'lazada') return '<span class="shv-mob-ch-badge is-lazada">Lazada</span>';
    return ch ? '<span class="shv-mob-ch-badge">' + esc(ch.toUpperCase()) + '</span>' : '<span class="shv-mob-ch-badge">Sàn</span>';
  }

  function resolveMobileFinance(order) {
    var fin = (order && order.finance_summary) || {};
    var buyerPaid = fin.buyer_paid_vnd !== undefined && fin.buyer_paid_vnd !== null
      ? Number(fin.buyer_paid_vnd)
      : (Number(order && order.total_amount) > 0 ? Number(order.total_amount) : null);
    var netIncome = fin.net_income_vnd !== undefined && fin.net_income_vnd !== null
      ? Number(fin.net_income_vnd)
      : null;
    var pureFees = fin.pure_platform_fees_vnd !== undefined && fin.pure_platform_fees_vnd !== null
      ? Number(fin.pure_platform_fees_vnd)
      : null;
    var feePct = fin.fee_rate_pct !== undefined && fin.fee_rate_pct !== null
      ? Number(fin.fee_rate_pct)
      : null;
    var st = fin.settlement_status || fin.status || 'PENDING';
    var sourceLabel = st === 'VERIFIED_SETTLED'
      ? 'Đã quyết toán'
      : (st === 'ESTIMATED' ? 'Dự kiến sàn' : (st === 'CANCELLED' ? 'Đã huỷ' : 'Chờ đối soát'));
    return {
      buyerPaid: buyerPaid,
      netIncome: netIncome,
      pureFees: pureFees,
      feePct: feePct,
      status: st,
      sourceLabel: sourceLabel,
      breakdown: fin.fee_breakdown || fin.breakdown || {},
    };
  }

  function mapCoreBucketToMainStatus(mainBucket) {
    var b = String(mainBucket || '').toUpperCase();
    if (b === 'UNPAID') return 'cho-thanh-toan';
    if (b === 'READY_TO_SHIP') return 'cho-lay-hang';
    if (b === 'SHIPPING') return 'dang-giao';
    if (b === 'DELIVERED') return 'da-giao';
    if (b === 'COMPLETED') return 'hoan-thanh';
    if (b === 'CANCELLED' || b === 'RETURN') return 'da-huy';
    return '';
  }

  function mapCoreBucketToSubStatus(subBucket) {
    var s = String(subBucket || '').toUpperCase();
    if (s === 'UNPAID') return 'cho-thanh-toan';
    if (s === 'PENDING_ARRANGE') return 'chua-xu-ly';
    if (s === 'PROCESSED') return 'da-xu-ly';
    if (s === 'PACKED') return 'da-dong-goi';
    return '';
  }

  function buildSubNavHtml(activeRoute) {
    var counts = getServerBucketCounts();
    return SUBNAV_ITEMS.map(function (item) {
      var isActive = item.route === activeRoute;
      var badgeHtml = '';
      if (item.route === 'returns' && counts) {
        badgeHtml = '<span class="shv-mob-subnav-cnt">' + Number(counts.returnsActionable || 0) + '</span>';
      } else if (item.route === 'orders' && counts) {
        badgeHtml = '<span class="shv-mob-subnav-cnt">' + Number(counts.all || 0) + '</span>';
      }
      return (
        '<button type="button" class="shv-mob-subnav-pill' + (isActive ? ' active' : '') + '" data-mob-route="' + esc(item.route) + '">' +
          '<span>' + esc(item.label) + '</span>' +
          badgeHtml +
        '</button>'
      );
    }).join('');
  }

  function getFilteredOrdersList() {
    var leg = getLegacyMobileApi();
    if (leg && typeof leg.getFilteredOrders === 'function') {
      return leg.getFilteredOrders();
    }
    return getOrdersPool();
  }

  function buildMainTabsHtml(allOrders) {
    var server = getServerBucketCounts();
    var currentMain = window.currentOrderMainStatus || 'cho-lay-hang';
    var counts = {
      all: server ? Number(server.all || 0) : allOrders.length,
      unpaid: server ? Number(server.unpaid || 0) : 0,
      ready: server ? Number(server.readyToShip || 0) : 0,
      expressReady: server ? Number(server.expressReady || 0) : 0,
      shipping: server ? Number(server.shipping || 0) : 0,
      delivered: server ? Number(server.delivered || 0) : 0,
      completed: server ? Number(server.completed || 0) : 0,
      cancelled: server ? Number(server.cancelled || 0) : 0,
    };
    if (!server) {
      var core = getCoreApi();
      allOrders.forEach(function (o) {
        var bucket = (o.oms && mapCoreBucketToMainStatus(o.oms.main_bucket)) || (core && core.resolveOrderPresentation ? core.resolveOrderPresentation(o).cls.mainStatus : '');
        var sub = (o.oms && mapCoreBucketToSubStatus(o.oms.sub_bucket)) || '';
        if (sub === 'cho-thanh-toan') counts.unpaid += 1;
        if (bucket === 'cho-lay-hang') {
          counts.ready += 1;
          if (/instant|hỏa tốc|trong ngày|now|grab|aha/i.test(String(o.shipping_carrier || ''))) counts.expressReady += 1;
        } else if (bucket === 'dang-giao') counts.shipping += 1;
        else if (bucket === 'da-giao') counts.delivered += 1;
        else if (bucket === 'hoan-thanh') counts.completed += 1;
        else if (bucket === 'da-huy') counts.cancelled += 1;
      });
    }

    var defs = [
      { key: 'all', label: 'Tất cả', cnt: counts.all },
      { key: 'cho-thanh-toan', label: 'Chờ TT', cnt: counts.unpaid },
      { key: 'cho-lay-hang', label: 'Chờ lấy hàng', cnt: counts.ready, hot: counts.expressReady },
      { key: 'dang-giao', label: 'Đang giao', cnt: counts.shipping },
      { key: 'da-giao', label: 'Đã giao', cnt: counts.delivered },
      { key: 'hoan-thanh', label: 'Hoàn thành', cnt: counts.completed },
      { key: 'da-huy', label: 'Đã huỷ', cnt: counts.cancelled },
    ];
    return defs.map(function (d) {
      var activeCls = currentMain === d.key ? ' active' : '';
      var hotHtml = d.hot > 0 ? ' <span class="shv-mob-tab-hot">' + d.hot + '</span>' : '';
      return (
        '<button type="button" class="r35-tab-btn shv-ord-mob-pill' + activeCls + '" data-mob-action="select-main-tab" data-tab="' + d.key + '">' +
          esc(d.label) + ' <span class="shv-ord-pill-cnt">' + d.cnt + '</span>' + hotHtml +
        '</button>'
      );
    }).join('');
  }

  function buildSubTabsHtml(allOrders) {
    var currentMain = window.currentOrderMainStatus || 'cho-lay-hang';
    if (currentMain !== 'cho-lay-hang') return '';
    var currentSub = window.currentOrderSubStatus || 'all';
    var server = getServerBucketCounts();
    var c = {
      all: server ? Number(server.readyToShip || 0) : 0,
      unpaid: server ? Number(server.subUnpaid || 0) : 0,
      pending: server ? Number(server.subPendingArrange || 0) : 0,
      processed: server ? Number(server.subProcessed || 0) : 0,
      packed: server ? Number(server.subPacked || 0) : 0,
    };
    if (!server) {
      var core = getCoreApi();
      allOrders.forEach(function (o) {
        var bucket = (o.oms && mapCoreBucketToMainStatus(o.oms.main_bucket)) || (core && core.resolveOrderPresentation ? core.resolveOrderPresentation(o).cls.mainStatus : '');
        if (bucket !== 'cho-lay-hang') return;
        c.all += 1;
        var sub = (o.oms && mapCoreBucketToSubStatus(o.oms.sub_bucket)) || (core && core.resolveOrderPresentation ? core.resolveOrderPresentation(o).cls.subStatus : 'chua-xu-ly');
        if (sub === 'cho-thanh-toan') c.unpaid += 1;
        else if (sub === 'da-xu-ly') c.processed += 1;
        else if (sub === 'da-dong-goi') c.packed += 1;
        else c.pending += 1;
      });
    }
    var defs = [
      { key: 'all', label: 'Tất cả', cnt: c.all },
      { key: 'cho-thanh-toan', label: 'Chờ TT', cnt: c.unpaid },
      { key: 'chua-xu-ly', label: 'Chưa xử lý', cnt: c.pending },
      { key: 'da-xu-ly', label: 'Đã xử lý', cnt: c.processed },
      { key: 'da-dong-goi', label: 'Đã đóng gói', cnt: c.packed },
    ];
    return defs.map(function (d) {
      return (
        '<button type="button" class="r35-tab-btn shv-ord-mob-subpill' + (currentSub === d.key ? ' active' : '') + '" data-mob-action="select-sub-tab" data-subtab="' + d.key + '">' +
          esc(d.label) + ' <span>' + d.cnt + '</span>' +
        '</button>'
      );
    }).join('');
  }

  function buildOrderCardHtml(order, shopMap, checkedSet, whMap) {
    var core = getCoreApi();
    var enh = window.OmiHubOrderRowEnhancements;
    var pres = core && typeof core.resolveOrderPresentation === 'function'
      ? core.resolveOrderPresentation(order, shopMap)
      : null;
    var orderId = String((order && (order.order_sn || order.id)) || '');
    var cls = pres ? pres.cls : { mainStatus: 'cho-lay-hang', subStatus: 'chua-xu-ly', statusLabel: order.status || '', statusBadge: '', tracking: order.tracking_number || '', packageNumber: order.package_number || '', hasRealTracking: Boolean(order.tracking_number), canPrepare: false, warehouseLabel: 'Chưa xử lý', isIncomplete: false };
    var channel = pres ? pres.channel : String((order && order.channel) || '').toLowerCase();
    var shopName = pres ? pres.shopName : (order.shop_name || 'Shop');
    var buyerName = String((order && (order.buyer_username || order.buyer_name)) || '').trim();
    var carrier = order && order.shipping_carrier ? String(order.shipping_carrier).trim() : '';
    var isExpress = (order && order.oms && order.oms.shipping_speed === 'EXPRESS') || /instant|hỏa tốc|trong ngày|now|grab|aha/i.test(carrier);
    var items = Array.isArray(order && order.items) ? order.items : [];
    var firstItem = items[0] || null;
    var rawItemName = firstItem ? String(firstItem.item_name || '') : ('Đơn #' + orderId);
    var itemSku = firstItem ? String(firstItem.sku || firstItem.item_name || 'N/A') : String((order && order.sku) || 'N/A');
    var itemQty = firstItem ? Number(firstItem.quantity || 1) : 1;
    var resolvedItem = enh && typeof enh.resolveOrderDisplayItemName === 'function'
      ? enh.resolveOrderDisplayItemName(firstItem, rawItemName, whMap)
      : { displayName: rawItemName, isWarehouseName: false };
    var thumbHtml = typeof window.renderSafeOrderThumbHtml === 'function'
      ? window.renderSafeOrderThumbHtml(firstItem && firstItem.image_url, 20)
      : '';
    var fin = resolveMobileFinance(order);
    var pm = window.OmiHubPrintManager;
    var hasPrinted = (order && order.oms && order.oms.label_state)
      ? order.oms.label_state === 'PRINTED'
      : (pm && typeof pm.hasOrderPrinted === 'function'
        ? pm.hasOrderPrinted(order)
        : String((order && order.warehouse_status) || '').toUpperCase() === 'DA_IN_DON');
    var canPrepare = (order && order.oms && order.oms.actions && typeof order.oms.actions.can_arrange === 'boolean')
      ? order.oms.actions.can_arrange
      : cls.canPrepare;
    var canPrint = (order && order.oms && order.oms.actions && typeof order.oms.actions.can_print === 'boolean')
      ? order.oms.actions.can_print
      : (!cls.isIncomplete && cls.hasRealTracking && cls.mainStatus !== 'da-huy');
    var pickSt = order && order.pick_summary ? order.pick_summary.pick_state : 'UNASSIGNED';
    var pickLabel = pickSt === 'COMPLETED' ? 'Đã nhặt' : (pickSt === 'PICKING' ? 'Đã chia nhặt' : 'Chưa chia nhặt');
    var isChecked = checkedSet.has(orderId);
    var payLabel = (fin && fin.buyerPaid !== null && order.finance_summary && order.finance_summary.payment_method_label)
      ? order.finance_summary.payment_method_label
      : ((pres && pres.pay && pres.pay.label) ? pres.pay.label : (order.payment_method_raw || 'COD'));

    return (
      '<article class="shv-ord-card shv-mob-order-card" data-ordersn="' + esc(orderId) + '" data-channel="' + esc(channel) + '">' +
        '<div class="shv-ord-card-head">' +
          '<div class="shv-ord-head-left">' +
            '<input type="checkbox" class="shv-ord-mob-cb" data-mob-ordersn="' + esc(orderId) + '" aria-label="Chọn đơn ' + esc(orderId) + '"' + (isChecked ? ' checked' : '') + ' />' +
            resolveChannelBadge(channel) +
            '<span class="shv-ord-shop-name">' + esc(shopName) + '</span>' +
            (isExpress ? '<span class="shv-mob-exp-pill">' + SVG.flame + ' HỎA TỐC</span>' : '') +
          '</div>' +
          '<div class="shv-ord-head-time">' +
            '<span>' + esc((pres && pres.createdDisplay) || '') + '</span>' +
            (pres && pres.relAge ? '<span class="shv-ord-rel-age">' + esc(pres.relAge) + '</span>' : '') +
          '</div>' +
        '</div>' +

        '<div class="shv-mob-id-row">' +
          '<div class="shv-ord-sn shv-copyable-line">' +
            '<button type="button" class="shv-mob-sn-link" data-mob-action="view-detail" data-ordersn="' + esc(orderId) + '">' + esc(orderId) + '</button>' +
            (enh && orderId ? enh.renderCopyButtonHtml(orderId, 'mã đơn') : '') +
          '</div>' +
          '<div class="shv-mob-buyer-pill">' + SVG.user + '<span>' + esc(buyerName || 'Chưa có tên khách') + '</span></div>' +
        '</div>' +

        '<button type="button" class="shv-mob-fin-strip" data-mob-action="open-fee-sheet" data-ordersn="' + esc(orderId) + '">' +
          '<div class="shv-mob-fin-cell">' +
            '<span class="shv-mob-fin-lbl">' + esc(payLabel) + '</span>' +
            '<strong class="shv-mob-fin-val is-buyer">' + fmtMoney(fin.buyerPaid) + '</strong>' +
          '</div>' +
          '<div class="shv-mob-fin-cell">' +
            '<span class="shv-mob-fin-lbl">' + SVG.wallet + ' Thực nhận</span>' +
            '<strong class="shv-mob-fin-val is-net">' + fmtMoney(fin.netIncome) + '</strong>' +
          '</div>' +
          '<div class="shv-mob-fin-cell">' +
            '<span class="shv-mob-fin-lbl">' + SVG.percent + ' Phí sàn' + (fin.feePct !== null ? ' (' + fin.feePct.toFixed(0) + '%)' : '') + '</span>' +
            '<strong class="shv-mob-fin-val is-fee">' + fmtMoney(fin.pureFees) + '</strong>' +
          '</div>' +
        '</button>' +

        '<div class="shv-ord-item-row">' +
          '<div class="shv-ord-item-thumb">' + thumbHtml + '</div>' +
          '<div class="shv-ord-item-info">' +
            '<div class="shv-ord-item-name">' + esc(resolvedItem.displayName) + (items.length > 1 ? ' (+' + (items.length - 1) + ' SP)' : '') + '</div>' +
            '<div class="shv-ord-item-meta">SKU: <span>' + esc(itemSku) + '</span> · × ' + itemQty + '</div>' +
          '</div>' +
        '</div>' +

        '<div class="shv-mob-logistics-row">' +
          '<div class="shv-mob-log-badges">' +
            (cls.statusBadge || '') +
            '<span class="shv-ord-wh-badge">' + (hasPrinted ? 'Đã in' : 'Chưa in') + '</span>' +
            '<span class="shv-ord-wh-badge">' + esc(pickLabel) + '</span>' +
          '</div>' +
          '<div class="shv-mob-mvd-line">' +
            SVG.truck +
            '<span>' + (cls.hasRealTracking ? esc(cls.tracking) : 'Chưa có MVĐ') + (carrier ? ' · ' + esc(carrier) : '') + '</span>' +
          '</div>' +
        '</div>' +

        (enh ? enh.renderDeadlineHtml(order, cls) : '') +
        (enh ? enh.renderInternalNoteHtml(order, 'mobile') : '') +

        '<div class="shv-ord-card-actions">' +
          (canPrepare ? '<button type="button" class="r35-btn r35-btn-sm r35-btn-primary" data-mob-action="prepare-order" data-ordersn="' + esc(orderId) + '">Chuẩn bị</button>' : '') +
          (canPrint ? '<button type="button" class="r35-btn r35-btn-sm" data-mob-action="print-order" data-ordersn="' + esc(orderId) + '">' + (hasPrinted ? 'In lại' : 'In phiếu') + '</button>' : '') +
          '<button type="button" class="r35-btn r35-btn-sm" data-mob-action="view-detail" data-ordersn="' + esc(orderId) + '">Chi tiết</button>' +
          (order && order.oms && order.oms.seller_center_url ? '<a class="r35-btn r35-btn-sm" href="' + esc(order.oms.seller_center_url) + '" target="_blank" rel="noopener noreferrer">' + SVG.ext + ' Sàn</a>' : '') +
        '</div>' +
      '</article>'
    );
  }

  function renderServerPagerHtml() {
    var pState = getPeriodState();
    var page = Number(pState.loadedPage || 1);
    var total = Number(pState.totalServer || 0);
    var limit = Number(pState.limit || 200);
    var totalPages = Math.max(1, Math.ceil(total / limit));
    var hasPrev = page > 1;
    var hasNext = Boolean(pState.hasNext) || page < totalPages;
    return (
      '<div class="shv-mob-pager-bar">' +
        '<button type="button" class="r35-btn r35-btn-sm" data-mob-page="' + (page - 1) + '"' + (hasPrev ? '' : ' disabled') + '>Trước</button>' +
        '<span class="shv-mob-pager-info">Trang <strong>' + page + '</strong> / ' + totalPages + ' (' + total + ' đơn)</span>' +
        '<button type="button" class="r35-btn r35-btn-sm" data-mob-page="' + (page + 1) + '"' + (hasNext ? '' : ' disabled') + '>Sau</button>' +
      '</div>'
    );
  }

  function renderFeeSheetHtml() {
    if (!mobState.feeSheetOrderSn) return '';
    var order = getOrdersPool().find(function (o) {
      return String((o && (o.order_sn || o.id)) || '') === String(mobState.feeSheetOrderSn);
    });
    if (!order) return '';
    var fin = resolveMobileFinance(order);
    var b = fin.breakdown || {};
    var rows = [
      ['Phí cố định sàn', b.fixedFee],
      ['Phí dịch vụ / Xtra', b.serviceFee],
      ['Phí thanh toán', b.paymentFee],
      ['Phí hỗ trợ VC / Tiếp thị', b.affiliateFee],
      ['Thuế sàn thu hộ', b.taxWithheld],
      ['Phí sàn khác', b.otherFees],
    ].filter(function (r) { return r[1] !== null && r[1] !== undefined && Number(r[1]) !== 0; });

    return (
      '<div class="shv-fin-sheet-backdrop is-open" data-mob-action="close-fee-sheet">' +
        '<div class="shv-fin-sheet-panel">' +
          '<div class="shv-fin-sheet-head">' +
            '<strong>Doanh thu đơn #' + esc(mobState.feeSheetOrderSn) + '</strong>' +
            '<button type="button" class="r35-btn r35-btn-sm" data-mob-action="close-fee-sheet">' + SVG.close + ' Đóng</button>' +
          '</div>' +
          '<div class="shv-fin-sheet-body">' +
            '<div class="shv-mob-fee-sheet-row"><span>Trạng thái</span><strong>' + esc(fin.sourceLabel) + '</strong></div>' +
            '<div class="shv-mob-fee-sheet-row"><span>Khách thanh toán</span><strong>' + fmtMoney(fin.buyerPaid) + '</strong></div>' +
            rows.map(function (r) {
              return '<div class="shv-mob-fee-sheet-row"><span>' + esc(r[0]) + '</span><span class="is-neg">' + fmtMoney(r[1]) + '</span></div>';
            }).join('') +
            '<div class="shv-mob-fee-sheet-row"><span>Tổng phí sàn thuần</span><strong class="is-neg">' + fmtMoney(fin.pureFees) + '</strong></div>' +
            (b.shopVoucher !== null && b.shopVoucher !== undefined && Number(b.shopVoucher) !== 0
              ? '<div class="shv-mob-fee-sheet-row"><span>Mã giảm giá shop (tách riêng)</span><span>' + fmtMoney(b.shopVoucher) + '</span></div>'
              : '') +
            '<div class="shv-mob-fee-sheet-row is-total"><strong>Thực nhận ròng</strong><strong class="is-pos">' + fmtMoney(fin.netIncome) + '</strong></div>' +
          '</div>' +
        '</div>' +
      '</div>'
    );
  }

  function renderFilterSheetHtml() {
    if (!mobState.filterSheetOpen) return '';
    var adv = getAdvancedFilters();
    var pState = getPeriodState();
    return (
      '<div class="shv-fin-sheet-backdrop is-open" data-mob-action="close-filter-sheet">' +
        '<div class="shv-fin-sheet-panel">' +
          '<div class="shv-fin-sheet-head">' +
            '<strong>Bộ lọc đơn hàng</strong>' +
            '<button type="button" class="r35-btn r35-btn-sm" data-mob-action="close-filter-sheet">' + SVG.close + ' Đóng</button>' +
          '</div>' +
          '<div class="shv-fin-sheet-body">' +
            '<div class="r35-form-group"><label class="r35-label" for="shv-mob-inp-ch">Sàn TMĐT</label>' +
              '<select id="shv-mob-inp-ch" class="r35-select">' +
                '<option value="all">Tất cả sàn</option>' +
                '<option value="shopee"' + (adv.channel === 'shopee' ? ' selected' : '') + '>Shopee</option>' +
                '<option value="tiktok"' + (adv.channel === 'tiktok' ? ' selected' : '') + '>TikTok</option>' +
                '<option value="lazada"' + (adv.channel === 'lazada' ? ' selected' : '') + '>Lazada</option>' +
              '</select></div>' +
            '<div class="r35-form-group"><label class="r35-label" for="shv-mob-inp-print">Trạng thái in</label>' +
              '<select id="shv-mob-inp-print" class="r35-select">' +
                '<option value="all">Tất cả</option>' +
                '<option value="unprinted"' + (adv.printState === 'unprinted' ? ' selected' : '') + '>Chưa in phiếu</option>' +
                '<option value="printed"' + (adv.printState === 'printed' ? ' selected' : '') + '>Đã in phiếu</option>' +
              '</select></div>' +
            '<div class="r35-form-group"><label class="r35-label" for="shv-mob-inp-speed">Loại vận chuyển</label>' +
              '<select id="shv-mob-inp-speed" class="r35-select">' +
                '<option value="all">Tất cả</option>' +
                '<option value="express"' + (adv.shippingType === 'express' ? ' selected' : '') + '>Hoả tốc</option>' +
                '<option value="fast24h"' + (adv.shippingType === 'fast24h' ? ' selected' : '') + '>Giao nhanh 24h</option>' +
                '<option value="standard"' + (adv.shippingType === 'standard' ? ' selected' : '') + '>Đơn thường</option>' +
              '</select></div>' +
            '<div class="r35-form-group"><label class="r35-label" for="shv-mob-inp-limit">Số đơn / trang</label>' +
              '<select id="shv-mob-inp-limit" class="r35-select">' +
                '<option value="50"' + (Number(pState.limit) === 50 ? ' selected' : '') + '>50 đơn / trang</option>' +
                '<option value="100"' + (Number(pState.limit) === 100 ? ' selected' : '') + '>100 đơn / trang</option>' +
                '<option value="200"' + (Number(pState.limit || 200) === 200 ? ' selected' : '') + '>200 đơn / trang</option>' +
              '</select></div>' +
            '<div class="shv-ord-sheet-footer">' +
              '<button type="button" class="r35-btn" data-mob-action="reset-filter-sheet">Đặt lại</button>' +
              '<button type="button" class="r35-btn r35-btn-primary" data-mob-action="apply-filter-sheet">Áp dụng</button>' +
            '</div>' +
          '</div>' +
        '</div>' +
      '</div>'
    );
  }

  function renderActionsSheetHtml() {
    if (!mobState.actionsSheetOpen) return '';
    return (
      '<div class="shv-fin-sheet-backdrop is-open" data-mob-action="close-actions-sheet">' +
        '<div class="shv-fin-sheet-panel">' +
          '<div class="shv-fin-sheet-head">' +
            '<strong>Thao tác đơn hàng</strong>' +
            '<button type="button" class="r35-btn r35-btn-sm" data-mob-action="close-actions-sheet">' + SVG.close + ' Đóng</button>' +
          '</div>' +
          '<div class="shv-fin-sheet-body shv-fin-sheet-actions">' +
            '<button type="button" class="r35-btn r35-btn-primary" data-mob-action="act-prepare">Chuẩn bị hàng loạt</button>' +
            '<button type="button" class="r35-btn" data-mob-action="act-print">In phiếu giao (A6)</button>' +
            '<button type="button" class="r35-btn" data-mob-action="act-print-instant">In đơn hoả tốc</button>' +
            '<button type="button" class="r35-btn" data-mob-action="act-view-items">Xem hàng cần nhặt</button>' +
            '<button type="button" class="r35-btn" data-mob-action="act-sync-tiktok">Đồng bộ TikTok</button>' +
            '<button type="button" class="r35-btn" data-mob-action="act-sync-orders">Làm mới danh sách</button>' +
          '</div>' +
        '</div>' +
      '</div>'
    );
  }

  function renderInto(hostEl) {
    var host = getHostEl(hostEl);
    if (!host) return;
    mobState.activeHost = host;
    var activeRoute = window.OmiHubOrderRouter && typeof window.OmiHubOrderRouter.getActiveRoute === 'function'
      ? window.OmiHubOrderRouter.getActiveRoute()
      : 'orders';

    if (activeRoute !== 'orders') {
      // Other 4 sub-routes mount their dedicated Mobile WebApp UIs (Slice C2/C3), always keeping SubNav on top
      var navOnly = byId('shv-mob-subnav-bar');
      if (!navOnly) {
        host.innerHTML =
          '<nav class="shv-mob-subnav" id="shv-mob-subnav-bar" aria-label="Điều hướng Đơn hàng TMĐT">' +
            buildSubNavHtml(activeRoute) +
          '</nav>' +
          '<div id="shv-mob-subroute-body"></div>';
        bindHostEvents(host);
      } else {
        navOnly.innerHTML = buildSubNavHtml(activeRoute);
      }
      return;
    }

    var allOrders = getOrdersPool();
    var filtered = getFilteredOrdersList();
    var core = getCoreApi();
    var enh = window.OmiHubOrderRowEnhancements;
    var shopMap = core && typeof core.buildOrderShopNameMap === 'function' ? core.buildOrderShopNameMap() : new Map();
    var whMap = enh && typeof enh.buildWarehouseProductMap === 'function' ? enh.buildWarehouseProductMap() : null;
    var checkedSet = new Set();
    if (document && typeof document.querySelectorAll === 'function') {
      Array.prototype.forEach.call(document.querySelectorAll('.shv-ord-mob-cb:checked'), function (cb) {
        var sn = cb.getAttribute('data-mob-ordersn');
        if (sn) checkedSet.add(String(sn));
      });
    }

    var searchVal = (byId('shv-mob-search-input') && byId('shv-mob-search-input').value) ||
      (byId('order-search-input') && byId('order-search-input').value) || '';
    var cardsHtml = filtered.length > 0
      ? filtered.map(function (o) { return buildOrderCardHtml(o, shopMap, checkedSet, whMap); }).join('')
      : '<div class="shv-mob-empty-state">Không có đơn hàng nào khớp bộ lọc hiện tại.</div>';

    var existingList = byId('shv-mob-orders-list');
    if (!existingList) {
      host.innerHTML =
        '<nav class="shv-mob-subnav" id="shv-mob-subnav-bar" aria-label="Điều hướng Đơn hàng TMĐT">' +
          buildSubNavHtml('orders') +
        '</nav>' +
        '<div class="shv-mob-toolbar-bar">' +
          '<div class="shv-mob-search-wrap">' +
            '<span class="shv-mob-search-icon">' + SVG.search + '</span>' +
            '<input type="search" id="shv-mob-search-input" class="shv-mob-search-inp" placeholder="Tìm mã đơn, MVĐ, SKU, khách..." value="' + esc(searchVal) + '" />' +
          '</div>' +
          '<button type="button" class="r35-btn r35-btn-sm shv-mob-tool-btn" data-mob-action="open-filter-sheet">' + SVG.filter + ' <span>Lọc</span></button>' +
          '<button type="button" class="r35-btn r35-btn-sm shv-mob-tool-btn" data-mob-action="open-actions-sheet">' + SVG.dots + '</button>' +
        '</div>' +
        '<div class="shv-ord-mob-pills" id="shv-mob-main-tabs"></div>' +
        '<div class="shv-ord-mob-subpills" id="shv-mob-sub-tabs"></div>' +
        '<div class="shv-mob-cards-list" id="shv-mob-orders-list"></div>' +
        '<div id="shv-mob-pager-slot"></div>' +
        '<div id="shv-mob-sheets-slot"></div>';
      bindHostEvents(host);
    } else {
      var navBar = byId('shv-mob-subnav-bar');
      if (navBar) navBar.innerHTML = buildSubNavHtml('orders');
    }

    var mainTabsEl = byId('shv-mob-main-tabs');
    if (mainTabsEl) mainTabsEl.innerHTML = buildMainTabsHtml(allOrders);
    var subTabsEl = byId('shv-mob-sub-tabs');
    if (subTabsEl) {
      var subHtml = buildSubTabsHtml(allOrders);
      subTabsEl.innerHTML = subHtml;
      subTabsEl.style.display = subHtml ? 'flex' : 'none';
    }
    var listEl = byId('shv-mob-orders-list');
    if (listEl) listEl.innerHTML = cardsHtml;
    var pagerEl = byId('shv-mob-pager-slot');
    if (pagerEl) pagerEl.innerHTML = renderServerPagerHtml();
    var sheetsEl = byId('shv-mob-sheets-slot');
    if (sheetsEl) {
      sheetsEl.innerHTML = renderFeeSheetHtml() + renderFilterSheetHtml() + renderActionsSheetHtml();
    }
  }

  function bindHostEvents(host) {
    if (!host || host.__shvMobWebAppBound) return;
    host.__shvMobWebAppBound = true;

    host.addEventListener('input', function (ev) {
      var t = ev && ev.target;
      if (t && t.id === 'shv-mob-search-input') {
        var deskSearch = byId('order-search-input');
        if (deskSearch) deskSearch.value = t.value;
        var pApi = getPeriodApi();
        if (pApi && typeof pApi.scheduleServerSearch === 'function') {
          pApi.scheduleServerSearch(t.value);
        } else if (typeof window.applyOrderFilters === 'function') {
          window.applyOrderFilters();
        }
        renderInto(host);
      }
    });

    host.addEventListener('click', function (ev) {
      var t = ev && ev.target;
      if (!t || typeof t.closest !== 'function') return;

      var routeBtn = t.closest('[data-mob-route]');
      if (routeBtn) {
        var nextRoute = routeBtn.getAttribute('data-mob-route') || 'orders';
        if (typeof window.switchOrderSubRoute === 'function') {
          window.switchOrderSubRoute(nextRoute);
        }
        return;
      }

      var pageBtn = t.closest('[data-mob-page]');
      if (pageBtn && !pageBtn.disabled) {
        var nextP = Number(pageBtn.getAttribute('data-mob-page') || 1);
        var pApi = getPeriodApi();
        if (pApi && typeof pApi.goToServerPage === 'function') {
          pApi.goToServerPage(nextP);
        }
        return;
      }

      var actBtn = t.closest('[data-mob-action]');
      if (!actBtn) return;
      var act = actBtn.getAttribute('data-mob-action');
      var sn = actBtn.getAttribute('data-ordersn') || '';
      var leg = getLegacyMobileApi();

      if (act === 'open-fee-sheet' && sn) {
        mobState.feeSheetOrderSn = sn;
        renderInto(host);
      } else if (act === 'close-fee-sheet') {
        if (t !== actBtn && t.closest('.shv-fin-sheet-panel') && t.tagName !== 'BUTTON' && !t.closest('button')) return;
        mobState.feeSheetOrderSn = null;
        renderInto(host);
      } else if (act === 'open-filter-sheet') {
        mobState.filterSheetOpen = true;
        renderInto(host);
      } else if (act === 'close-filter-sheet') {
        if (t !== actBtn && t.closest('.shv-fin-sheet-panel') && t.tagName !== 'BUTTON' && !t.closest('button')) return;
        mobState.filterSheetOpen = false;
        renderInto(host);
      } else if (act === 'apply-filter-sheet') {
        var chSel = byId('shv-mob-inp-ch');
        var prSel = byId('shv-mob-inp-print');
        var spSel = byId('shv-mob-inp-speed');
        var limSel = byId('shv-mob-inp-limit');
        var core = getCoreApi();
        var nextAdv = Object.assign({}, getAdvancedFilters(), {
          channel: chSel ? chSel.value : 'all',
          printState: prSel ? prSel.value : 'all',
          shippingType: spSel ? spSel.value : 'all',
        });
        if (core && typeof core.setActiveAdvancedFilters === 'function') {
          core.setActiveAdvancedFilters(nextAdv);
        }
        mobState.filterSheetOpen = false;
        var pApi = getPeriodApi();
        var limVal = limSel ? Number(limSel.value || 200) : 200;
        if (pApi && typeof pApi.applyServerFilters === 'function') {
          pApi.applyServerFilters({
            printState: nextAdv.printState === 'all' ? '' : nextAdv.printState,
            shippingSpeed: nextAdv.shippingType === 'all' ? '' : nextAdv.shippingType,
            limit: limVal,
          });
        } else if (pApi && typeof pApi.setServerLimit === 'function') {
          pApi.setServerLimit(limVal);
        }
        renderInto(host);
      } else if (act === 'reset-filter-sheet') {
        if (typeof window.resetOrderAdvancedFilter === 'function') window.resetOrderAdvancedFilter();
        mobState.filterSheetOpen = false;
        renderInto(host);
      } else if (act === 'open-actions-sheet') {
        mobState.actionsSheetOpen = true;
        renderInto(host);
      } else if (act === 'close-actions-sheet') {
        if (t !== actBtn && t.closest('.shv-fin-sheet-panel') && t.tagName !== 'BUTTON' && !t.closest('button')) return;
        mobState.actionsSheetOpen = false;
        renderInto(host);
      } else if (act === 'select-main-tab') {
        var tab = actBtn.getAttribute('data-tab') || 'all';
        window.currentOrderMainStatus = tab;
        var pApiMain = getPeriodApi();
        if (pApiMain && typeof pApiMain.selectServerBucket === 'function') {
          pApiMain.selectServerBucket(tab, window.currentOrderSubStatus || 'all');
        }
        renderInto(host);
      } else if (act === 'select-sub-tab') {
        var subTab = actBtn.getAttribute('data-subtab') || 'all';
        window.currentOrderSubStatus = subTab;
        var pApiSub = getPeriodApi();
        if (pApiSub && typeof pApiSub.selectServerBucket === 'function') {
          pApiSub.selectServerBucket(window.currentOrderMainStatus || 'cho-lay-hang', subTab);
        }
        renderInto(host);
      } else if (act === 'view-detail' && sn && typeof window.viewOrderDetail === 'function') {
        window.viewOrderDetail(sn);
      } else if (act === 'prepare-order' && sn && typeof window.singlePrepareOrder === 'function') {
        window.singlePrepareOrder(sn, actBtn);
      } else if (act === 'print-order' && sn && typeof window.openSingleOrderPrint === 'function') {
        window.openSingleOrderPrint(sn);
      } else if (act === 'act-prepare') {
        mobState.actionsSheetOpen = false;
        if (typeof window.openModalPrepareOrders === 'function') window.openModalPrepareOrders();
      } else if (act === 'act-print') {
        mobState.actionsSheetOpen = false;
        if (typeof window.openModalPrintLabel === 'function') window.openModalPrintLabel();
      } else if (act === 'act-print-instant') {
        mobState.actionsSheetOpen = false;
        if (typeof window.printInstantOrders === 'function') window.printInstantOrders();
      } else if (act === 'act-view-items') {
        mobState.actionsSheetOpen = false;
        if (typeof window.openModalViewItems === 'function') window.openModalViewItems();
      } else if (act === 'act-sync-tiktok' && leg && typeof leg.syncTikTokOrders === 'function') {
        mobState.actionsSheetOpen = false;
        leg.syncTikTokOrders(actBtn);
      } else if (act === 'act-sync-orders') {
        mobState.actionsSheetOpen = false;
        if (typeof window.triggerOrdersSync === 'function') window.triggerOrdersSync(actBtn);
      }
    });
  }

  function renderAuthNotice() {
    var host = getHostEl();
    if (!host) return;
    host.innerHTML =
      '<div class="shv-mob-empty-state">Phiên đăng nhập chưa được xác thực. Vui lòng đăng nhập lại để xem đơn hàng.</div>';
  }

  window.OmiHubOrdersMobileWebApp = {
    mount: renderInto,
    sync: function () { renderInto(); },
    renderAuthNotice: renderAuthNotice,
    openFeeSheet: function (sn) { mobState.feeSheetOrderSn = sn; renderInto(); },
    openFilterSheet: function () { mobState.filterSheetOpen = true; renderInto(); },
    openActionsSheet: function () { mobState.actionsSheetOpen = true; renderInto(); },
  };
})(typeof window !== 'undefined' ? window : globalThis, typeof document !== 'undefined' ? document : {});
