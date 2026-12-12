/**
 * =========================================================================
 * OMIHUB ERP — ORDERS MOBILE WEBAPP MODULE (RULE 0F, ZERO-TABLE)
 * File: analytics/apps/fe/js/orders/order-fulfillment-mobile.js
 * Responsibility: Independent mobile-first order list, filters, actions,
 *                 and card layout on <=768px / mobile preview surface.
 * =========================================================================
 */
(function (window, document) {
  'use strict';

  var MOBILE_BREAKPOINT_PX = 768;
  var ROOT_ID = 'shv-orders-mobile-root';
  var DESK_CHANNEL_BAR_ID = 'shv-ord-desk-channel-bar';
  var LIST_ID = 'shv-ord-mob-list';
  var FILTER_SHEET_ID = 'shv-ord-filter-sheet';
  var ACTIONS_SHEET_ID = 'shv-ord-actions-sheet';

  var mobileState = {
    shopId: 'all',
    filterSheetOpen: false,
    actionsSheetOpen: false,
    authRequired: false,
    tiktokSyncInFlight: false,
    resizeTimer: null,
  };

  function reqApi() {
    return window.apiRequest || (window.omihubLiveApi && window.omihubLiveApi.request) || null;
  }

  function coreApi() {
    return window.OmiHubOrderFulfillmentCore || null;
  }

  function periodApi() {
    return window.OmiHubOrderPeriodHistory || null;
  }

  function esc(val) {
    var core = coreApi();
    if (core && typeof core.escapeHtml === 'function') {
      return core.escapeHtml(val);
    }
    if (val === undefined || val === null) return '';
    return String(val)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function byId(id) {
    return document && typeof document.getElementById === 'function'
      ? document.getElementById(id)
      : null;
  }

  function isMobileSurface() {
    if (typeof document !== 'undefined') {
      var stage = byId('canvas-stage');
      if (stage && stage.classList && stage.classList.contains('mobile-frame-active')) {
        return true;
      }
    }
    if (typeof window !== 'undefined' && typeof window.innerWidth === 'number' && window.innerWidth > 0) {
      return window.innerWidth <= MOBILE_BREAKPOINT_PX;
    }
    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      try {
        return Boolean(window.matchMedia('(max-width: ' + MOBILE_BREAKPOINT_PX + 'px)').matches);
      } catch (_) {}
    }
    return false;
  }

  function getOrdersPool() {
    var core = coreApi();
    var raw = core && typeof core.getActiveOrdersPool === 'function'
      ? core.getActiveOrdersPool()
      : (window.__OMIHUB_LIVE_STATE__ && Array.isArray(window.__OMIHUB_LIVE_STATE__.orders)
          ? window.__OMIHUB_LIVE_STATE__.orders
          : []);
    if (!Array.isArray(raw)) return [];
    return raw.filter(function (o) {
      return o && !/^(SHP_|LZD_|TTS_)\d+$/.test(o.order_sn || '');
    });
  }

  function getClassify(order) {
    if (typeof window.classifyOrderDisplayState === 'function') {
      return window.classifyOrderDisplayState(order);
    }
    return {
      mainStatus: 'chua-phan-loai',
      subStatus: 'chua-phan-loai',
      statusLabel: order && order.status ? String(order.status) : 'Chưa xác minh',
      statusBadge: '<span class="status-badge">' + esc((order && order.status) || 'Chưa xác minh') + '</span>',
      warehouseLabel: (order && order.warehouse_status) || 'Chưa đồng bộ kho',
      canPrepare: false,
      canPrint: false,
      isIncomplete: false,
      isReturn: false,
      tracking: (order && order.tracking_number) || '',
      packageNumber: (order && order.package_number) || '',
      hasRealTracking: false,
    };
  }

  function getPresentation(order, shopMap) {
    var core = coreApi();
    if (core && typeof core.resolveOrderPresentation === 'function') {
      return core.resolveOrderPresentation(order, shopMap);
    }
    var cls = getClassify(order);
    var pay = typeof window.formatOrderPaymentDisplay === 'function'
      ? window.formatOrderPaymentDisplay(order)
      : { status: 'UNKNOWN', label: 'Chưa rõ phương thức', html: '<div style="font-size:11px; color:#94a3b8;">Chưa rõ phương thức</div>' };
    var channel = order && order.channel ? String(order.channel).trim().toLowerCase() : '';
    var sid = order && order.shop_id != null ? String(order.shop_id).trim() : (order && order.shopId != null ? String(order.shopId).trim() : '');
    var shopName = (sid && shopMap && shopMap.get(sid)) || (order && order.shop_name) || (sid ? ('Shop #' + sid) : 'Chưa rõ shop');
    var itemsArray = Array.isArray(order && order.items) ? order.items : [];
    var calcItemsTotal = itemsArray.reduce(function (sum, it) {
      return sum + (Number((it && (it.price != null ? it.price : it.item_price)) || 0) * Number((it && it.quantity) || 1));
    }, 0);
    var rawOrderTotal = Number((order && order.total_amount) || 0);
    var effectiveTotal = rawOrderTotal > 0 ? rawOrderTotal : calcItemsTotal;
    var totalAmountHtml = '<div style="font-weight:700; font-size:12.5px; color:#0f172a;">' + effectiveTotal.toLocaleString('vi-VN') + ' đ</div>';
    var createdMs = Number((order && order.created_at) || 0);
    var isPendingDate = createdMs <= 0 || String((order && order.source_created_at_status) || '') === 'PENDING_SOURCE_VERIFICATION';
    var createdDateObj = !isPendingDate ? new Date(createdMs) : null;
    var validDate = Boolean(createdDateObj && !Number.isNaN(createdDateObj.getTime()));
    var createdDisplay = validDate
      ? createdDateObj.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Ho_Chi_Minh' }) + ' - ' + createdDateObj.toLocaleDateString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' })
      : 'Chờ xác minh ngày nguồn';
    var relAge = validDate && core && typeof core.formatRelativeOrderAge === 'function'
      ? core.formatRelativeOrderAge(createdMs)
      : '';
    return {
      cls: cls,
      pay: pay,
      channel: channel,
      shopIdKey: sid,
      shopName: shopName,
      itemsArray: itemsArray,
      calcItemsTotal: calcItemsTotal,
      rawOrderTotal: rawOrderTotal,
      effectiveTotal: effectiveTotal,
      totalAmountHtml: totalAmountHtml,
      createdMs: createdMs,
      createdDisplay: createdDisplay,
      relAge: relAge,
    };
  }

  function buildShopMap() {
    var core = coreApi();
    if (core && typeof core.buildOrderShopNameMap === 'function') {
      return core.buildOrderShopNameMap();
    }
    var map = new Map();
    var shops = window.__OMIHUB_LIVE_STATE__ && window.__OMIHUB_LIVE_STATE__.shops;
    if (Array.isArray(shops)) {
      shops.forEach(function (s) {
        var sid = s && (s.shop_id != null ? s.shop_id : s.shopId);
        if (sid !== undefined && sid !== null && String(sid).trim() !== '') {
          map.set(String(sid).trim(), s.shop_name || s.name || String(sid));
        }
      });
    }
    return map;
  }

  function getSelectedShopId() {
    var domSel = byId('filter-shop-select');
    if (domSel && typeof domSel.value === 'string' && domSel.value.trim()) {
      return domSel.value.trim();
    }
    return mobileState.shopId || 'all';
  }

  function getAdvancedFilters() {
    var core = coreApi();
    if (core && typeof core.getActiveAdvancedFilters === 'function') {
      return core.getActiveAdvancedFilters();
    }
    return { channel: 'all', carrier: 'all', videoStatus: 'all' };
  }

  function getSearchQuery() {
    var desktopInput = byId('order-search-input');
    var mobInput = byId('shv-ord-mob-search-input');
    if (desktopInput && typeof desktopInput.value === 'string' && desktopInput.value.trim()) {
      return desktopInput.value.trim();
    }
    if (mobInput && typeof mobInput.value === 'string') {
      return mobInput.value.trim();
    }
    return '';
  }

  function isInstantFilterActive() {
    var cb = byId('cb-filter-instant');
    return Boolean(cb && cb.checked);
  }

  function computeStatusCounts(validOrders) {
    var counts = {
      all: validOrders.length,
      ready: 0,
      expressReady: 0,
      shipping: 0,
      delivered: 0,
      completed: 0,
      cancelled: 0,
      returned: 0,
      unpaid: 0,
      pending: 0,
      processed: 0,
      packed: 0,
    };
    validOrders.forEach(function (order) {
      var carrier = String((order && order.shipping_carrier) || '');
      var isExpress = /instant|hỏa tốc|trong ngày|now|grab|aha/i.test(carrier);
      var cls = getClassify(order);
      if (cls.isReturn) counts.returned += 1;
      if (cls.mainStatus === 'cho-lay-hang') {
        counts.ready += 1;
        if (isExpress) counts.expressReady += 1;
        if (cls.subStatus === 'cho-thanh-toan') counts.unpaid += 1;
        else if (cls.subStatus === 'da-dong-goi') counts.packed += 1;
        else if (cls.subStatus === 'da-xu-ly') counts.processed += 1;
        else counts.pending += 1;
      } else if (cls.mainStatus === 'dang-giao') {
        counts.shipping += 1;
      } else if (cls.mainStatus === 'da-giao') {
        counts.delivered += 1;
      } else if (cls.mainStatus === 'hoan-thanh') {
        counts.completed += 1;
      } else if (cls.mainStatus === 'da-huy') {
        counts.cancelled += 1;
      }
    });
    return counts;
  }

  function buildOrderSearchText(order, pres) {
    var firstItem = pres.itemsArray.length > 0 ? pres.itemsArray[0] : null;
    var itemName = firstItem ? firstItem.item_name : '';
    var itemSku = firstItem ? (firstItem.sku || firstItem.item_name || '') : (order.sku || '');
    var carrier = order.shipping_carrier ? String(order.shipping_carrier).trim() : '';
    var buyerNameRaw = order.buyer_username || order.buyer_name || '';
    return (
      String(order.order_sn || order.id || '') + ' ' +
      pres.channel + ' ' +
      pres.shopName + ' ' +
      carrier + ' ' +
      pres.cls.tracking + ' ' +
      pres.cls.packageNumber + ' ' +
      itemName + ' ' +
      itemSku + ' ' +
      buyerNameRaw + ' ' +
      pres.cls.statusLabel + ' ' +
      pres.pay.label + ' ' +
      String(order.payment_method_raw || '')
    ).toLowerCase();
  }

  function getFilteredOrders() {
    var orders = getOrdersPool();
    var shopMap = buildShopMap();
    var mainStatus = window.currentOrderMainStatus || 'cho-lay-hang';
    var subStatus = window.currentOrderSubStatus || 'all';
    var instantOnly = isInstantFilterActive();
    var q = getSearchQuery().toLowerCase();
    var adv = getAdvancedFilters();
    var selectedShop = getSelectedShopId();

    var filtered = orders.filter(function (order) {
      var pres = getPresentation(order, shopMap);
      var cls = pres.cls;

      if (mainStatus !== 'all') {
        if (mainStatus === 'cho-thanh-toan') {
          if (cls.subStatus !== 'cho-thanh-toan') return false;
        } else if (mainStatus === 'cho-lay-hang') {
          if (cls.mainStatus !== 'cho-lay-hang') return false;
          if (subStatus !== 'all' && cls.subStatus !== subStatus) return false;
        } else if (cls.mainStatus !== mainStatus) {
          return false;
        }
      }

      if (selectedShop && selectedShop !== 'all' && pres.shopIdKey !== selectedShop) {
        return false;
      }

      var carrier = order.shipping_carrier ? String(order.shipping_carrier).trim() : '';
      var isExpress = carrier ? /instant|hỏa tốc|trong ngày|now|grab|aha/i.test(carrier) : false;
      if (instantOnly && !isExpress) return false;

      if (adv.channel && adv.channel !== 'all' && pres.channel !== String(adv.channel).toLowerCase()) {
        return false;
      }

      if (adv.carrier && adv.carrier !== 'all' && !carrier.toLowerCase().includes(String(adv.carrier).toLowerCase())) {
        return false;
      }

      if (adv.videoStatus && adv.videoStatus !== 'all') {
        var hasVideo = Boolean(order.pack_proof_video_key && String(order.pack_proof_video_key).trim());
        var rowVd = hasVideo ? 'has-video' : 'no-video';
        if (rowVd !== adv.videoStatus) return false;
      }

      var enhApi = window.OmiHubOrderRowEnhancements;
      if (enhApi && typeof enhApi.matchesExpandedOrderFilters === 'function') {
        if (!enhApi.matchesExpandedOrderFilters(order, adv, pres.cls)) return false;
      }

      if (q && !buildOrderSearchText(order, pres).includes(q)) {
        return false;
      }

      return true;
    });
    var enhSort = window.OmiHubOrderRowEnhancements;
    if (enhSort && typeof enhSort.sortOrdersList === 'function') {
      return enhSort.sortOrdersList(filtered, adv.sortOrder);
    }
    return filtered;
  }

  function getCheckedOrderSns() {
    var set = new Set();
    if (!document || typeof document.querySelectorAll !== 'function') return set;
    var cbs = document.querySelectorAll('.order-cb:checked');
    Array.prototype.forEach.call(cbs, function (cb) {
      var sn = (typeof cb.getAttribute === 'function' ? cb.getAttribute('data-ordersn') : null) ||
        (cb.closest && cb.closest('[data-ordersn]') && cb.closest('[data-ordersn]').getAttribute('data-ordersn'));
      if (sn) set.add(String(sn));
    });
    return set;
  }

  function formatTimelineTime(ms) {
    if (typeof window.formatVietnamTimelineTime === 'function') {
      return window.formatVietnamTimelineTime(ms);
    }
    var n = Number(ms);
    if (!Number.isFinite(n) || n <= 0) return '—';
    try {
      return new Date(n).toLocaleString('vi-VN', {
        timeZone: 'Asia/Ho_Chi_Minh',
        hour: '2-digit',
        minute: '2-digit',
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
      });
    } catch (_) {
      return '—';
    }
  }

  function renderMobileTimelineStrip(order) {
    var tl = order && order.logistics_timeline;
    var rawEvents = Array.isArray(tl && tl.events) ? tl.events : [];
    var events = rawEvents.filter(function (ev) {
      return ev && !ev.isWarehouseEvent;
    });
    var syncStatus = String((tl && tl.syncStatus) || (events.length > 0 ? 'OK' : 'MISSING')).toUpperCase();
    var isStale = syncStatus === 'STALE' || Boolean(tl && tl.isStale);

    if (events.length > 0) {
      var latest = events[0];
      var titleText = latest.title || latest.description || 'Cập nhật vận chuyển';
      var descSuffix = latest.description && latest.description !== latest.title ? (' — ' + latest.description) : '';
      var timeText = formatTimelineTime(latest.timestampMs);
      var locText = latest.location ? (' · ' + latest.location) : '';
      var totalEvents = Number((tl && tl.eventsCount) || events.length);
      var moreBadge = totalEvents > 1 ? (' (+' + (totalEvents - 1) + ' mốc)') : '';
      return (
        '<div class="shv-ord-card-timeline is-synced">' +
          '<div class="shv-ord-tl-row">' +
            '<span class="shv-ord-tl-dot is-active"></span>' +
            '<div class="shv-ord-tl-text">' +
              '<div class="shv-ord-tl-title">' + esc(titleText) +
                (descSuffix ? '<span class="shv-ord-tl-desc">' + esc(descSuffix) + '</span>' : '') +
              '</div>' +
              '<div class="shv-ord-tl-meta">' + esc(timeText + locText + moreBadge) +
                (isStale ? ' <span class="shv-ord-tl-stale">Chậm cập nhật</span>' : '') +
              '</div>' +
            '</div>' +
          '</div>' +
        '</div>'
      );
    }

    if (syncStatus === 'ERROR') {
      return '<div class="shv-ord-card-timeline is-error">Lỗi đồng bộ hành trình</div>';
    }
    if (syncStatus === 'SCHEMA_PENDING') {
      return '<div class="shv-ord-card-timeline is-muted">Chờ kích hoạt hành trình</div>';
    }
    if (isStale) {
      return '<div class="shv-ord-card-timeline is-warn">Chậm cập nhật hành trình</div>';
    }
    return '<div class="shv-ord-card-timeline is-muted">Chưa có hành trình vận chuyển</div>';
  }

  function renderChannelPill(channel) {
    if (channel === 'shopee') return '<span class="shv-ord-ch-badge is-shopee">Shopee</span>';
    if (channel === 'lazada') return '<span class="shv-ord-ch-badge is-lazada">Lazada</span>';
    if (channel === 'tiktok') return '<span class="shv-ord-ch-badge is-tiktok">TikTok</span>';
    if (channel) return '<span class="shv-ord-ch-badge">' + esc(channel.toUpperCase()) + '</span>';
    return '<span class="shv-ord-ch-badge">Chưa rõ sàn</span>';
  }

  function renderOrderCard(order, shopMap, checkedSet, prebuiltWhMap) {
    var pres = getPresentation(order, shopMap);
    var cls = pres.cls;
    var orderId = order.order_sn || order.id || '';
    var carrier = order.shipping_carrier ? String(order.shipping_carrier).trim() : '';
    var isExpress = carrier ? /instant|hỏa tốc|trong ngày|now|grab|aha/i.test(carrier) : false;
    var hasPackVideo = Boolean(order.pack_proof_video_key && String(order.pack_proof_video_key).trim());
    var buyerNameRaw = order.buyer_username || order.buyer_name || '';
    var firstItem = pres.itemsArray.length > 0 ? pres.itemsArray[0] : null;
    var itemName = firstItem ? firstItem.item_name : (orderId ? ('Đơn hàng #' + orderId) : 'Đơn hàng');
    var itemSku = firstItem ? (firstItem.sku || firstItem.item_name || 'N/A') : (order.sku || 'N/A');
    var itemQty = firstItem ? (firstItem.quantity || 1) : 1;
    var itemPrice = firstItem ? Number(firstItem.price != null ? firstItem.price : (firstItem.item_price || 0)) : 0;
    var extraItemsCount = pres.itemsArray.length > 1 ? (' (+' + (pres.itemsArray.length - 1) + ' món)') : '';
    var rawVariant = firstItem ? String(firstItem.variant_name || firstItem.model_name || firstItem.variation_name || '').trim() : '';
    var variantName = rawVariant && rawVariant.toLowerCase() !== String(itemName || '').trim().toLowerCase() ? rawVariant : '';
    var qtyHtml = Number(itemQty) > 1
      ? ('<span class="shv-ord-qty-hot">× ' + esc(itemQty) + '</span>')
      : ('× ' + esc(itemQty));
    var pm = window.OmiHubPrintManager;
    var hasLabelPdf = (pm && typeof pm.hasOrderPrinted === 'function')
      ? pm.hasOrderPrinted(order)
      : (Boolean(order.label_r2_key && String(order.label_r2_key).trim()) || String(order.warehouse_status || '').toUpperCase() === 'DA_IN_DON');
    var printCount = (pm && typeof pm.getOrderPrintCount === 'function')
      ? pm.getOrderPrintCount(order)
      : (hasLabelPdf ? 1 : 0);
    var thumbHtml = typeof window.renderSafeOrderThumbHtml === 'function'
      ? window.renderSafeOrderThumbHtml(firstItem && firstItem.image_url, 18)
      : '<span style="font-size:18px;"></span>';
    var isChecked = checkedSet.has(String(orderId));

    var carrierText = carrier ? ('' + esc(carrier)) : 'Chưa gán đơn vị VC';
    var enh = window.OmiHubOrderRowEnhancements;
    var resolvedMobItem = (enh && typeof enh.resolveOrderDisplayItemName === 'function')
      ? enh.resolveOrderDisplayItemName(firstItem, itemName, prebuiltWhMap)
      : { displayName: itemName, isWarehouseName: false, marketplaceName: itemName };
    var unprintedMobWarn = (enh && typeof enh.renderUnprintedShippedWarningHtml === 'function')
      ? enh.renderUnprintedShippedWarningHtml(order, cls, hasLabelPdf)
      : '';
    var trackingText = cls.hasRealTracking
      ? ('<span class="shv-ord-mvd-val">' + esc(cls.tracking) + '</span>' + (enh ? enh.renderCopyButtonHtml(cls.tracking, 'mã vận đơn') : ''))
      : '<span class="shv-ord-mvd-empty">Chưa có MVĐ</span>';
    var pkgHtml = cls.packageNumber && (!cls.hasRealTracking || cls.packageNumber !== cls.tracking)
      ? '<span class="shv-ord-pkg-tag">Kiện: ' + esc(cls.packageNumber) + '</span>'
      : '';

    var canPrint = !cls.isIncomplete && cls.hasRealTracking && cls.mainStatus !== 'da-huy';
    var whRaw = String(cls.warehouseLabel || '').trim();
    var whBadgeText = /^Kho:/i.test(whRaw) ? whRaw : ('Kho: ' + whRaw);

    return (
      '<article class="shv-ord-card" data-ordersn="' + esc(orderId) + '" data-channel="' + esc(pres.channel) + '">' +
        '<div class="shv-ord-card-head">' +
          '<div class="shv-ord-head-left">' +
            '<input type="checkbox" class="shv-ord-mob-cb" data-mob-ordersn="' + esc(orderId) + '" aria-label="Chọn đơn ' + esc(orderId) + '"' + (isChecked ? ' checked' : '') + ' />' +
            renderChannelPill(pres.channel) +
            '<span class="shv-ord-shop-name" title="' + esc(pres.shopName) + '">' + esc(pres.shopName) + '</span>' +
            (isExpress ? '<span class="shv-ord-exp-badge">HỎA TỐC</span>' : '') +
            (hasPackVideo ? '<span class="shv-ord-vid-badge">Video</span>' : '') +
          '</div>' +
          '<div class="shv-ord-head-time">' +
            '<span>' + esc(pres.createdDisplay) + '</span>' +
            (pres.relAge ? '<span class="shv-ord-rel-age">' + esc(pres.relAge) + '</span>' : '') +
          '</div>' +
        '</div>' +

        '<div class="shv-ord-hero-row">' +
          '<div class="shv-ord-sn-col">' +
            '<div class="shv-ord-sn shv-copyable-line"><span>' + (orderId ? ('#' + esc(orderId)) : 'Chưa có mã') + '</span>' + (enh && orderId ? enh.renderCopyButtonHtml(orderId, 'mã đơn') : '') + '</div>' +
            (buyerNameRaw ? '<div class="shv-ord-buyer">' + esc(buyerNameRaw) + '</div>' : '<div class="shv-ord-buyer is-muted">Chưa có tên khách</div>') +
          '</div>' +
          '<div class="shv-ord-money-col">' +
            '<div class="shv-ord-total">' + pres.totalAmountHtml + '</div>' +
            '<div class="shv-ord-pay">' + pres.pay.html + '</div>' +
          '</div>' +
        '</div>' +

        (enh ? enh.renderDeadlineHtml(order, cls) : '') +
        (enh ? enh.renderInternalNoteHtml(order, 'mobile') : '') +

        '<div class="shv-ord-status-row">' +
          '<div class="shv-ord-badges">' +
            cls.statusBadge +
            unprintedMobWarn +
            '<span class="shv-ord-wh-badge">' + esc(whBadgeText) + '</span>' +
            (hasLabelPdf ? '<span class="shv-ord-label-badge">Đã in' + (printCount > 1 ? (' (' + printCount + ')') : '') + '</span>' : '') +
          '</div>' +
          '<div class="shv-ord-logistics-line">' +
            trackingText + pkgHtml +
            '<span class="shv-ord-carrier">' + carrierText + '</span>' +
          '</div>' +
        '</div>' +

        renderMobileTimelineStrip(order) +

        '<div class="shv-ord-item-row">' +
          '<div class="shv-ord-item-thumb">' + thumbHtml + '</div>' +
          '<div class="shv-ord-item-info">' +
            (variantName ? ('<div class="shv-ord-variant-pill">' + esc(variantName) + '</div>') : '') +
            '<div class="shv-ord-item-name" title="' + esc(resolvedMobItem.marketplaceName) + '">' + (resolvedMobItem.isWarehouseName ? '<span class="shv-wh-name-badge">Kho</span> ' : '') + esc(resolvedMobItem.displayName) + esc(extraItemsCount) + '</div>' +
            '<div class="shv-ord-item-meta shv-copyable-line">SKU: <span>' + esc(itemSku) + '</span>' + (enh ? enh.renderCopyButtonHtml(itemSku, 'SKU') : '') +
              (itemPrice > 0 ? (' · ' + itemPrice.toLocaleString('vi-VN') + ' đ') : '') +
              ' ' + qtyHtml +
            '</div>' +
          '</div>' +
        '</div>' +

        '<div class="shv-ord-card-actions">' +
          '<button type="button" class="r35-btn r35-btn-sm shv-ord-btn-detail" data-mob-action="detail" data-ordersn="' + esc(orderId) + '">Chi tiết &amp; Tài chính</button>' +
          '<button type="button" class="r35-btn r35-btn-sm shv-order-note-btn" data-mob-action="note" data-ordersn="' + esc(orderId) + '">' + (order && order.internal_note ? 'Sửa ghi chú' : 'Ghi chú') + '</button>' +
          (cls.canPrepare ? '<button type="button" class="r35-btn r35-btn-sm r35-btn-primary shv-ord-btn-prep" data-mob-action="prepare" data-ordersn="' + esc(orderId) + '">Chuẩn bị</button>' : '') +
          (canPrint ? '<button type="button" class="r35-btn r35-btn-sm shv-ord-btn-print" data-mob-action="print" data-ordersn="' + esc(orderId) + '">' + (hasLabelPdf ? 'In lại' : 'In') + '</button>' : '') +
          (hasLabelPdf && order.label_r2_key ? '<button type="button" class="r35-btn r35-btn-sm" data-mob-action="view-label" data-ordersn="' + esc(orderId) + '" data-shopid="' + esc(order.shop_id || '') + '">Xem tem</button>' : '') +
        '</div>' +
      '</article>'
    );
  }

  function getPeriodLabel() {
    var pApi = periodApi();
    var pState = pApi && typeof pApi.getPaginationState === 'function' ? pApi.getPaginationState() : null;
    var summary = pApi && typeof pApi.getSummary === 'function' ? pApi.getSummary() : null;
    var lastMeta = pApi && typeof pApi.getLastPeriodMeta === 'function' ? pApi.getLastPeriodMeta() : null;
    var scope = pState ? pState.scope : 'current_month';
    var monthVal = (pState && pState.month) || (lastMeta && lastMeta.month) || (summary && summary.currentMonth) || '';
    var title = 'Tháng hiện tại';
    if (scope === 'current_month') title = monthVal ? ('Tháng ' + monthVal) : 'Tháng hiện tại';
    else if (scope === 'month') title = monthVal ? ('Tháng ' + monthVal) : 'Theo tháng';
    else if (scope === 'history') title = 'Lịch sử đơn';
    else if (scope === 'old_pending') title = 'Đơn cũ chờ xử lý';
    else if (scope === 'old_complaints') title = 'Đơn cũ khiếu nại';
    else if (scope === 'all') title = 'Tất cả thời gian';

    var loaded = getOrdersPool().length;
    var totalServer = pState && typeof pState.totalServer === 'number' && Number.isFinite(pState.totalServer) ? pState.totalServer : null;
    var ratio = totalServer !== null && totalServer > loaded ? (loaded + '/' + totalServer) : String(totalServer !== null ? totalServer : loaded);
    return '' + title + ' · ' + ratio + ' ▾';
  }

  function countActiveFilters() {
    var adv = getAdvancedFilters();
    var enh = window.OmiHubOrderRowEnhancements;
    var n = enh && typeof enh.countActiveExpandedFilters === 'function'
      ? enh.countActiveExpandedFilters(adv)
      : ((adv.channel && adv.channel !== 'all' ? 1 : 0) + (adv.carrier && adv.carrier !== 'all' ? 1 : 0) + (adv.videoStatus && adv.videoStatus !== 'all' ? 1 : 0));
    if (getSelectedShopId() !== 'all') n += 1;
    if (isInstantFilterActive()) n += 1;
    return n;
  }

  function computeChannelCounts(validOrders) {
    var counts = { all: validOrders.length, shopee: 0, tiktok: 0, lazada: 0 };
    validOrders.forEach(function (o) {
      var ch = String((o && o.channel) || '').trim().toLowerCase();
      if (ch === 'shopee') counts.shopee += 1;
      else if (ch === 'tiktok') counts.tiktok += 1;
      else if (ch === 'lazada') counts.lazada += 1;
    });
    return counts;
  }

  function getActiveChannelFilter() {
    var adv = getAdvancedFilters();
    var ch = String((adv && adv.channel) || 'all').trim().toLowerCase();
    return (ch === 'shopee' || ch === 'tiktok' || ch === 'lazada') ? ch : 'all';
  }

  function ensureDesktopChannelBarMounted() {
    var view = byId('view-order-list');
    if (!view) return null;
    var bar = byId(DESK_CHANNEL_BAR_ID);
    if (!bar && typeof document.createElement === 'function') {
      bar = document.createElement('div');
      bar.id = DESK_CHANNEL_BAR_ID;
      bar.className = 'shv-ord-desk-channel-bar';
      var dataCard = typeof view.querySelector === 'function' ? view.querySelector('.data-card') : null;
      if (dataCard && dataCard.parentNode === view && typeof view.insertBefore === 'function') {
        view.insertBefore(bar, dataCard);
      } else if (typeof view.insertBefore === 'function') {
        view.insertBefore(bar, null);
      } else if (typeof view.appendChild === 'function') {
        view.appendChild(bar);
      }
    }
    if (bar && !bar.__shvDeskChBound && typeof bar.addEventListener === 'function') {
      bar.__shvDeskChBound = true;
      bar.addEventListener('click', function (event) {
        var target = event && event.target;
        if (!target) return;
        var chBtn = typeof target.closest === 'function' ? target.closest('[data-desk-channel]') : null;
        if (chBtn) {
          if (typeof event.stopPropagation === 'function') event.stopPropagation();
          selectChannelFilter(chBtn.getAttribute('data-desk-channel') || 'all');
          return;
        }
        var syncBtn = typeof target.closest === 'function' ? target.closest('[data-desk-action="sync-tiktok-orders"]') : null;
        if (syncBtn) {
          if (typeof event.stopPropagation === 'function') event.stopPropagation();
          syncTikTokOrdersFromUi(syncBtn);
        }
      });
    }
    return bar;
  }

  function syncDesktopChannelBar(defs, activeChannel) {
    if (byId('orders-desktop-workbench-host')) return;
    if (window.OmiHubOrderRouter && typeof window.OmiHubOrderRouter.getActiveSurface === 'function' && window.OmiHubOrderRouter.getActiveSurface() === 'mobile') {
      return;
    }
    var bar = ensureDesktopChannelBarMounted();
    if (!bar) return;
    var pillsHtml = defs.map(function (d) {
      var activeCls = activeChannel === d.key ? ' active' : '';
      return (
        '<button type="button" class="r35-tab-btn shv-ord-desk-ch-pill' + activeCls + '" data-desk-channel="' + d.key + '">' +
          esc(d.label) + ' <span class="shv-ord-pill-cnt">' + d.cnt + '</span>' +
        '</button>'
      );
    }).join('');
    var syncDisabled = mobileState.tiktokSyncInFlight ? ' disabled' : '';
    var syncLabel = mobileState.tiktokSyncInFlight ? 'Đang đồng bộ TikTok...' : 'Đồng bộ TikTok';
    bar.innerHTML =
      '<div class="shv-ord-desk-ch-pills" role="tablist" aria-label="Lọc nhanh theo sàn">' + pillsHtml + '</div>' +
      '<button type="button" id="btn-sync-tiktok-orders-desk" class="r35-btn r35-btn-sm shv-ord-desk-tt-sync" data-desk-action="sync-tiktok-orders"' + syncDisabled + '>' +
        syncLabel +
      '</button>';
  }

  function syncChannelPills(validOrders) {
    var counts = computeChannelCounts(validOrders);
    var activeChannel = getActiveChannelFilter();
    var defs = [
      { key: 'all', label: 'Tất cả', cnt: counts.all },
      { key: 'shopee', label: 'Shopee', cnt: counts.shopee },
      { key: 'tiktok', label: 'TikTok', cnt: counts.tiktok },
      { key: 'lazada', label: 'Lazada', cnt: counts.lazada },
    ];
    var mobEl = byId('shv-ord-mob-channel-pills');
    if (mobEl) {
      var prevScroll = mobEl.scrollLeft || 0;
      mobEl.innerHTML = defs.map(function (d) {
        var activeCls = activeChannel === d.key ? ' active' : '';
        return (
          '<button type="button" class="r35-tab-btn shv-ord-ch-pill' + activeCls + '" data-mob-action="select-channel" data-channel="' + d.key + '">' +
            esc(d.label) + ' <span class="shv-ord-pill-cnt">' + d.cnt + '</span>' +
          '</button>'
        );
      }).join('');
      if (prevScroll > 0) mobEl.scrollLeft = prevScroll;
    }
    syncDesktopChannelBar(defs, activeChannel);
  }

  function ensureScaffold(root) {
    if (!root) return null;
    if (byId(LIST_ID) && byId('shv-ord-mob-search-input') && byId('shv-ord-mob-channel-pills')) {
      return root;
    }
    root.innerHTML =
      '<div class="shv-ord-mob-top" id="shv-ord-mob-top">' +
        '<button type="button" class="r35-btn r35-btn-sm shv-ord-mob-period-btn" id="shv-ord-mob-period-btn" data-mob-action="open-filter-sheet">Tháng hiện tại ▾</button>' +
        '<div class="shv-ord-mob-top-actions">' +
          '<button type="button" class="r35-btn r35-btn-sm" id="shv-ord-mob-filter-btn" data-mob-action="open-filter-sheet" aria-label="Bộ lọc">Lọc</button>' +
          '<button type="button" class="r35-btn r35-btn-sm" id="shv-ord-mob-returns-btn" data-mob-action="open-returns-workspace" aria-label="Quản lý trả hàng">Trả hàng</button>' +
          '<button type="button" class="r35-btn r35-btn-sm" id="shv-ord-mob-instant-btn" data-mob-action="toggle-instant" aria-label="Đơn hỏa tốc">Hỏa tốc</button>' +
          '<button type="button" class="r35-btn r35-btn-sm" id="shv-ord-mob-actions-btn" data-mob-action="open-actions-sheet" aria-label="Thao tác đơn hàng">⋯</button>' +
        '</div>' +
      '</div>' +
      '<div class="shv-ord-mob-search-wrap">' +
        '<input type="search" id="shv-ord-mob-search-input" class="r35-input shv-ord-mob-search" placeholder="Tìm mã đơn, MVĐ, SKU, tên khách..." autocomplete="off" />' +
        '<button type="button" id="shv-ord-mob-search-clear" class="shv-ord-mob-clear" data-mob-action="clear-search" style="display:none;" aria-label="Xóa tìm kiếm">✕</button>' +
      '</div>' +
      '<div class="shv-ord-mob-channels" id="shv-ord-mob-channel-pills"></div>' +
      '<div class="shv-ord-mob-pills" id="shv-ord-mob-main-tabs"></div>' +
      '<div class="shv-ord-mob-subpills" id="shv-ord-mob-sub-tabs" style="display:none;"></div>' +
      '<div class="shv-ord-mob-selection" id="shv-ord-mob-selection-bar" style="display:none;"></div>' +
      '<div class="shv-ord-mob-kpi" id="shv-ord-mob-kpi-bar"></div>' +
      '<div class="shv-ord-mob-list" id="' + LIST_ID + '"></div>' +
      '<div class="shv-ord-mob-load-more" id="shv-ord-mob-load-more" style="display:none;"></div>' +
      '<div id="shv-ord-mob-sheets"></div>';
    bindEvents(root);
    return root;
  }

  function ensureMountedRoot() {
    if (window.OmiHubOrderRouter && typeof window.OmiHubOrderRouter.getActiveSurface === 'function') {
      var activeSurface = window.OmiHubOrderRouter.getActiveSurface();
      if (activeSurface !== 'mobile') {
        var staleMob = byId(ROOT_ID);
        if (staleMob && typeof staleMob.remove === 'function') staleMob.remove();
        return null;
      }
      if (window.OmiHubOrdersMobileWebApp) {
        var staleLegacy = byId(ROOT_ID);
        if (staleLegacy && typeof staleLegacy.remove === 'function') staleLegacy.remove();
        return byId('orders-mobile-webapp-host');
      }
    }
    var view = byId('view-order-list');
    if (!view) return null;
    var root = byId(ROOT_ID);
    if (!root && typeof document.createElement === 'function') {
      root = document.createElement('div');
      root.id = ROOT_ID;
      root.className = 'shv-ord-mob-root';
      if (view.firstChild && typeof view.insertBefore === 'function') {
        view.insertBefore(root, view.firstChild);
      } else if (typeof view.appendChild === 'function') {
        view.appendChild(root);
      }
    }
    if (root) {
      ensureScaffold(root);
    }
    return root;
  }

  function syncTopBarAndSearch() {
    var periodBtn = byId('shv-ord-mob-period-btn');
    if (periodBtn) periodBtn.textContent = getPeriodLabel();

    var filterBtn = byId('shv-ord-mob-filter-btn');
    if (filterBtn) {
      var activeCount = countActiveFilters();
      filterBtn.innerHTML = activeCount > 0
        ? ('Lọc <span class="shv-fin-filter-dot">' + activeCount + '</span>')
        : 'Lọc';
    }

    var instantBtn = byId('shv-ord-mob-instant-btn');
    if (instantBtn) {
      var instantOn = isInstantFilterActive();
      if (instantBtn.classList) instantBtn.classList.toggle('is-active', instantOn);
    }

    var searchInput = byId('shv-ord-mob-search-input');
    var clearBtn = byId('shv-ord-mob-search-clear');
    var q = getSearchQuery();
    if (searchInput && document.activeElement !== searchInput && searchInput.value !== q) {
      searchInput.value = q;
    }
    if (clearBtn) {
      clearBtn.style.display = (searchInput && searchInput.value) || q ? 'inline-flex' : 'none';
    }
  }

  function syncStatusPills(counts) {
    var mainEl = byId('shv-ord-mob-main-tabs');
    var currentMain = window.currentOrderMainStatus || 'cho-lay-hang';
    if (mainEl) {
      var prevScroll = mainEl.scrollLeft || 0;
      var defs = [
        { key: 'all', label: 'Tất cả', cnt: counts.all },
        { key: 'cho-lay-hang', label: 'Chờ lấy', cnt: counts.ready, express: counts.expressReady },
        { key: 'dang-giao', label: 'Đang giao', cnt: counts.shipping },
        { key: 'da-giao', label: 'Đã giao', cnt: counts.delivered },
        { key: 'hoan-thanh', label: 'Hoàn thành', cnt: counts.completed },
        { key: 'da-huy', label: 'Đã huỷ', cnt: counts.cancelled },
        { key: 'cho-thanh-toan', label: 'Chờ TT', cnt: counts.unpaid },
        { key: 'tra-hang', label: 'Trả hàng', cnt: counts.returned },
      ];
      mainEl.innerHTML = defs.map(function (d) {
        var active = currentMain === d.key ? ' active' : '';
        var expHtml = d.express > 0 ? ('<span class="shv-ord-pill-exp">' + d.express + '</span>') : '';
        return (
          '<button type="button" class="r35-tab-btn shv-ord-pill' + active + '" data-mob-action="select-main-tab" data-status="' + d.key + '">' +
            esc(d.label) + ' <span class="shv-ord-pill-cnt">' + d.cnt + '</span>' + expHtml +
          '</button>'
        );
      }).join('');
      if (prevScroll > 0) mainEl.scrollLeft = prevScroll;
    }

    var subEl = byId('shv-ord-mob-sub-tabs');
    if (subEl) {
      if (currentMain !== 'cho-lay-hang') {
        subEl.style.display = 'none';
        subEl.innerHTML = '';
      } else {
        var currentSub = window.currentOrderSubStatus || 'all';
        var subDefs = [
          { key: 'all', label: 'Tất cả', cnt: counts.ready },
          { key: 'chua-xu-ly', label: 'Chưa xử lý', cnt: counts.pending },
          { key: 'da-xu-ly', label: 'Đã xử lý', cnt: counts.processed },
          { key: 'da-dong-goi', label: 'Đã đóng gói', cnt: counts.packed },
          { key: 'cho-thanh-toan', label: 'Chờ TT', cnt: counts.unpaid },
        ];
        subEl.style.display = 'flex';
        subEl.innerHTML = subDefs.map(function (s) {
          var active = currentSub === s.key ? ' active' : '';
          return (
            '<button type="button" class="shv-ord-subpill' + active + '" data-mob-action="select-sub-tab" data-substatus="' + s.key + '">' +
              esc(s.label) + ' <span>(' + s.cnt + ')</span>' +
            '</button>'
          );
        }).join('');
      }
    }
  }

  function syncSelectionBar(checkedSet) {
    var bar = byId('shv-ord-mob-selection-bar');
    if (!bar) return;
    var count = checkedSet.size;
    if (count === 0) {
      bar.style.display = 'none';
      bar.innerHTML = '';
      return;
    }
    var core = coreApi();
    var summary = core && typeof core.getPartialPageSelectionSummary === 'function'
      ? core.getPartialPageSelectionSummary()
      : null;
    var scopeNote = summary
      ? ' (trong ' + (summary.totalServer !== null ? (summary.loadedCount + '/' + summary.totalServer) : (summary.loadedCount + '+')) + ' đã tải)'
      : '';
    var currentSub = window.currentOrderSubStatus || 'chua-xu-ly';
    var primaryCta = (currentSub === 'da-xu-ly' || currentSub === 'da-dong-goi')
      ? '<button type="button" class="r35-btn r35-btn-sm r35-btn-primary" data-mob-action="bulk-print">In phiếu</button>'
      : '<button type="button" class="r35-btn r35-btn-sm r35-btn-primary" data-mob-action="bulk-prepare">Chuẩn bị</button>';
    bar.style.display = 'flex';
    bar.innerHTML =
      '<div class="shv-ord-sel-info">Đã chọn <strong>' + count + '</strong> đơn' + esc(scopeNote) + '</div>' +
      '<div class="shv-ord-sel-btns">' +
        '<button type="button" class="r35-btn r35-btn-sm" data-mob-action="clear-selection">Bỏ chọn</button>' +
        '<button type="button" class="r35-btn r35-btn-sm" data-mob-action="bulk-view-items">Xem</button>' +
        primaryCta +
      '</div>';
  }

  function syncKpiBar(filteredOrders, shopMap) {
    var bar = byId('shv-ord-mob-kpi-bar');
    if (!bar) return;
    var gmv = 0;
    filteredOrders.forEach(function (o) {
      var p = getPresentation(o, shopMap);
      gmv += p.effectiveTotal;
    });
    var activeFilters = countActiveFilters();
    var pApi = periodApi();
    var lastSyncMs = pApi && typeof pApi.getLastSyncAt === 'function' ? Number(pApi.getLastSyncAt() || 0) : 0;
    var syncText = '';
    if (lastSyncMs > 0) {
      try {
        var hhmm = new Date(lastSyncMs).toLocaleTimeString('vi-VN', {
          hour: '2-digit',
          minute: '2-digit',
          timeZone: 'Asia/Ho_Chi_Minh',
        });
        syncText = ' · Đồng bộ ' + hhmm;
      } catch (_) {}
    }
    bar.innerHTML =
      '<div class="shv-ord-kpi-text">Hiển thị <strong>' + filteredOrders.length + '</strong> đơn · Doanh thu <strong>' + gmv.toLocaleString('vi-VN') + ' ₫</strong>' + esc(syncText) + '</div>' +
      (activeFilters > 0 ? '<button type="button" class="shv-ord-kpi-reset" data-mob-action="reset-filters">Xóa lọc (' + activeFilters + ')</button>' : '');
  }

  function syncLoadMoreFooter() {
    var el = byId('shv-ord-mob-load-more');
    if (!el) return;
    var pApi = periodApi();
    if (!pApi || typeof pApi.hasMorePages !== 'function' || !pApi.hasMorePages()) {
      el.style.display = 'none';
      el.innerHTML = '';
      return;
    }
    var pState = typeof pApi.getPaginationState === 'function' ? pApi.getPaginationState() : {};
    var loaded = getOrdersPool().length;
    var total = typeof pState.totalServer === 'number' && Number.isFinite(pState.totalServer) ? pState.totalServer : null;
    var limit = pState.limit || 200;
    var nextBatch = total !== null && total > loaded ? Math.min(limit, total - loaded) : limit;
    var ratio = total !== null ? (loaded + '/' + total) : (loaded + '+');
    var busy = Boolean(pState.loadingMore);
    el.style.display = 'flex';
    el.innerHTML =
      '<div class="shv-ord-lm-info">' + (total !== null ? ('Đang xem <strong>' + loaded + '</strong> / <strong>' + total + '</strong> đơn') : ('Đang xem <strong>' + loaded + '</strong> đơn')) + '</div>' +
      '<div class="shv-ord-lm-btns">' +
        '<button type="button" class="r35-btn r35-btn-sm" data-mob-action="load-more"' + (busy ? ' disabled' : '') + '>' + (busy ? 'Đang tải...' : ('Tải thêm ' + nextBatch)) + '</button>' +
        '<button type="button" class="r35-btn r35-btn-sm" data-mob-action="load-all"' + (busy ? ' disabled' : '') + '>Tất cả (' + esc(ratio) + ')</button>' +
      '</div>';
  }

  function renderCards(filteredOrders, totalValidOrders, shopMap, checkedSet) {
    var listEl = byId(LIST_ID);
    if (!listEl) return;

    if (mobileState.authRequired) {
      listEl.innerHTML =
        '<div class="shv-ord-state-card is-auth">' +
          '<div class="shv-ord-state-icon"></div>' +
          '<div class="shv-ord-state-title">Chưa xác thực phiên nhân viên OmiHub</div>' +
          '<div class="shv-ord-state-sub">Vui lòng đăng nhập tài khoản Quản trị / Nhân viên để quản lý đơn bán sàn TMĐT.</div>' +
          '<button type="button" class="r35-btn r35-btn-primary" data-mob-action="open-login">Đăng Nhập Nhân Viên OmiHub</button>' +
        '</div>';
      return;
    }

    var loadErr = window.__OMIHUB_LIVE_STATE__ && window.__OMIHUB_LIVE_STATE__.ordersLoadError;
    var errStatus = loadErr ? Number(loadErr.status || 0) : 0;
    var errCode = loadErr ? String(loadErr.code || '') : '';
    var isQuotaErr = Boolean(loadErr && (errStatus === 429 || errStatus === 507 || /D1_QUOTA/i.test(errCode)));
    var errIcon = isQuotaErr ? '' : '';
    var errTitle = isQuotaErr
      ? ('Tạm giới hạn tải dữ liệu hệ thống (HTTP ' + (errStatus || 429) + ')')
      : ('Không tải được đơn hàng' + (errStatus ? (' (HTTP ' + errStatus + ')') : ''));
    var errRetry = loadErr && Number(loadErr.retryAfterSec || 0) > 0
      ? ('Thử lại sau ~' + Number(loadErr.retryAfterSec) + ' giây. ')
      : '';
    var errSub = loadErr
      ? (errRetry + String(loadErr.message || (isQuotaErr ? 'Hệ thống bảo vệ hạn mức hệ thống.' : 'Vui lòng thử lại.')))
      : '';

    if (loadErr && totalValidOrders === 0) {
      listEl.innerHTML =
        '<div class="shv-ord-state-card is-error">' +
          '<div class="shv-ord-state-icon">' + errIcon + '</div>' +
          '<div class="shv-ord-state-title">' + esc(errTitle) + '</div>' +
          '<div class="shv-ord-state-sub">' + esc(errSub) + '</div>' +
          '<button type="button" class="r35-btn r35-btn-primary" data-mob-action="retry-load-orders">Thử tải lại</button>' +
        '</div>';
      return;
    }

    var errBannerHtml = loadErr
      ? '<div class="shv-ord-mob-err-banner"><div><strong>' + errIcon + ' ' + esc(errTitle) + '</strong><div>' + esc(errSub) + '</div></div><button type="button" class="r35-btn" data-mob-action="retry-load-orders">Thử lại</button></div>'
      : '';

    if (totalValidOrders === 0) {
      listEl.innerHTML =
        '<div class="shv-ord-state-card">' +
          '<div class="shv-ord-state-icon"></div>' +
          '<div class="shv-ord-state-title">Chưa có đơn hàng nào phát sinh</div>' +
          '<div class="shv-ord-state-sub">Đơn hàng mới từ Shopee, TikTok Shop và Lazada sẽ đồng bộ về đây.</div>' +
          '<button type="button" class="r35-btn r35-btn-primary" data-mob-action="refresh-orders">Kiểm tra &amp; Đồng bộ đơn mới</button>' +
        '</div>';
      return;
    }

    if (filteredOrders.length === 0) {
      var activeChannel = getActiveChannelFilter();
      var extraTikTokBtn = activeChannel === 'tiktok'
        ? '<button type="button" class="r35-btn" data-mob-action="sync-tiktok-orders"' + (mobileState.tiktokSyncInFlight ? ' disabled' : '') + '>' +
            (mobileState.tiktokSyncInFlight ? 'Đang đồng bộ TikTok...' : 'Đồng bộ đơn TikTok') +
          '</button>'
        : '';
      listEl.innerHTML =
        errBannerHtml +
        '<div class="shv-ord-state-card">' +
          '<div class="shv-ord-state-icon"></div>' +
          '<div class="shv-ord-state-title">Không có đơn hàng nào phù hợp bộ lọc</div>' +
          '<div class="shv-ord-state-sub">Hãy chuyển sang tab "Tất cả" hoặc xóa bộ lọc để xem toàn bộ danh sách.</div>' +
          '<div class="shv-ord-state-btns">' +
            '<button type="button" class="r35-btn r35-btn-primary" data-mob-action="show-all-orders">Xem tất cả đơn</button>' +
            extraTikTokBtn +
            '<button type="button" class="r35-btn" data-mob-action="reset-filters">Đặt lại lọc</button>' +
          '</div>' +
        '</div>';
      return;
    }

    var enhMob = window.OmiHubOrderRowEnhancements;
    var whMap = (enhMob && typeof enhMob.buildWarehouseProductMap === 'function') ? enhMob.buildWarehouseProductMap() : null;
    listEl.innerHTML = errBannerHtml + filteredOrders.map(function (o) {
      return renderOrderCard(o, shopMap, checkedSet, whMap);
    }).join('');
  }

  function renderSheets() {
    var host = byId('shv-ord-mob-sheets');
    if (!host) return;
    var pApi = periodApi();
    var pState = pApi && typeof pApi.getPaginationState === 'function' ? pApi.getPaginationState() : { scope: 'current_month', month: '' };
    var summary = pApi && typeof pApi.getSummary === 'function' ? pApi.getSummary() : null;
    var adv = getAdvancedFilters();
    var shops = (window.__OMIHUB_LIVE_STATE__ && Array.isArray(window.__OMIHUB_LIVE_STATE__.shops)) ? window.__OMIHUB_LIVE_STATE__.shops : [];
    var selShop = getSelectedShopId();
    var instantOn = isInstantFilterActive();

    var shopOpts = ['<option value="all">Tất cả gian hàng</option>'];
    shops.forEach(function (s) {
      var sid = String((s && (s.shop_id != null ? s.shop_id : s.shopId)) || '').trim();
      if (!sid) return;
      var sname = String((s && (s.shop_name || s.name)) || sid);
      var ch = s && s.channel ? (' (' + String(s.channel).toUpperCase() + ')') : '';
      shopOpts.push('<option value="' + esc(sid) + '"' + (selShop === sid ? ' selected' : '') + '>' + esc(sname + ch) + '</option>');
    });

    var periodChoices = [
      { key: 'current_month', label: 'Tháng hiện tại' + (summary && summary.currentMonth ? ' (' + summary.currentMonth + ')' : ''), cnt: summary ? summary.currentMonthOrders : null },
      { key: 'history', label: 'Lịch sử đơn hàng', cnt: summary ? summary.historyOrders : null },
      { key: 'old_pending', label: 'Đơn cũ chờ xử lý', cnt: summary ? summary.oldPendingCount : null },
      { key: 'old_complaints', label: 'Đơn cũ khiếu nại', cnt: summary ? summary.oldComplaintsCount : null },
    ];

    var filterSheetHtml =
      '<div id="' + FILTER_SHEET_ID + '" class="shv-fin-sheet-backdrop shv-ord-sheet-backdrop' + (mobileState.filterSheetOpen ? ' is-open' : '') + '" aria-hidden="' + (mobileState.filterSheetOpen ? 'false' : 'true') + '" data-mob-action="backdrop-close-filter">' +
        '<div class="shv-fin-sheet-panel">' +
          '<div class="shv-fin-sheet-head">' +
            '<strong>Kỳ đơn hàng &amp; Bộ lọc</strong>' +
            '<button type="button" class="r35-btn r35-btn-sm" data-mob-action="close-filter-sheet">Đóng</button>' +
          '</div>' +
          '<div class="shv-fin-sheet-body">' +
            '<div class="shv-ord-sheet-sec-title">Kỳ hiển thị đơn hàng</div>' +
            '<div class="shv-ord-period-grid">' +
              periodChoices.map(function (pc) {
                var activeCls = pState.scope === pc.key ? ' r35-btn-primary' : '';
                var cntHtml = pc.cnt !== null && pc.cnt !== undefined ? (' <span>(' + esc(pc.cnt) + ')</span>') : '';
                return '<button type="button" class="r35-btn r35-btn-sm shv-ord-period-opt' + activeCls + '" data-mob-action="select-period" data-period-scope="' + esc(pc.key) + '">' + esc(pc.label) + cntHtml + '</button>';
              }).join('') +
            '</div>' +
            '<div class="r35-form-group" style="margin-top:10px;">' +
              '<label class="r35-label" for="shv-ord-mob-month-input">Hoặc chọn tháng cụ thể:</label>' +
              '<input type="month" id="shv-ord-mob-month-input" class="r35-input" value="' + esc(pState.scope === 'month' ? (pState.month || '') : '') + '" />' +
            '</div>' +
            '<div class="shv-ord-sheet-sec-title" style="margin-top:12px;">Lọc chi tiết</div>' +
            '<div class="r35-form-group">' +
              '<label class="r35-label" for="shv-ord-mob-shop-sel">Gian hàng (Shop)</label>' +
              '<select id="shv-ord-mob-shop-sel" class="r35-select">' + shopOpts.join('') + '</select>' +
            '</div>' +
            '<div class="r35-form-group">' +
              '<label class="r35-label" for="shv-ord-mob-ch-sel">Sàn TMĐT</label>' +
              '<select id="shv-ord-mob-ch-sel" class="r35-select">' +
                '<option value="all"' + (adv.channel === 'all' ? ' selected' : '') + '>Tất cả sàn TMĐT</option>' +
                '<option value="shopee"' + (adv.channel === 'shopee' ? ' selected' : '') + '>Shopee</option>' +
                '<option value="lazada"' + (adv.channel === 'lazada' ? ' selected' : '') + '>Lazada</option>' +
                '<option value="tiktok"' + (adv.channel === 'tiktok' ? ' selected' : '') + '>TikTok Shop</option>' +
              '</select>' +
            '</div>' +
            '<div class="r35-form-group">' +
              '<label class="r35-label" for="shv-ord-mob-carrier-sel">Đơn vị vận chuyển</label>' +
              '<select id="shv-ord-mob-carrier-sel" class="r35-select">' +
                '<option value="all"' + (adv.carrier === 'all' ? ' selected' : '') + '>Tất cả ĐVVC</option>' +
                '<option value="spx"' + (adv.carrier === 'spx' ? ' selected' : '') + '>SPX</option>' +
                '<option value="ghn"' + (adv.carrier === 'ghn' ? ' selected' : '') + '>GHN</option>' +
                '<option value="ghtk"' + (adv.carrier === 'ghtk' ? ' selected' : '') + '>GHTK</option>' +
                '<option value="j&t"' + (adv.carrier === 'j&t' ? ' selected' : '') + '>J&amp;T</option>' +
                '<option value="lex"' + (adv.carrier === 'lex' ? ' selected' : '') + '>LEX</option>' +
                '<option value="viettel"' + (adv.carrier === 'viettel' ? ' selected' : '') + '>Viettel</option>' +
                '<option value="hỏa tốc"' + (adv.carrier === 'hỏa tốc' ? ' selected' : '') + '>Hỏa tốc</option>' +
              '</select>' +
            '</div>' +
            '<div class="r35-form-group">' +
              '<label class="r35-label" for="shv-ord-mob-video-sel">Video đóng gói</label>' +
              '<select id="shv-ord-mob-video-sel" class="r35-select">' +
                '<option value="all"' + (adv.videoStatus === 'all' ? ' selected' : '') + '>Tất cả</option>' +
                '<option value="has-video"' + (adv.videoStatus === 'has-video' ? ' selected' : '') + '>Đã có video đóng gói</option>' +
                '<option value="no-video"' + (adv.videoStatus === 'no-video' ? ' selected' : '') + '>Chưa có video đóng gói</option>' +
              '</select>' +
            '</div>' +
            '<div class="r35-form-group">' +
              '<label class="r35-label" for="shv-ord-mob-qty-sel">Số lượng mặt hàng</label>' +
              '<select id="shv-ord-mob-qty-sel" class="r35-select">' +
                '<option value="all"' + ((adv.itemQtyScope || 'all') === 'all' ? ' selected' : '') + '>Tất cả</option>' +
                '<option value="single"' + (adv.itemQtyScope === 'single' ? ' selected' : '') + '>Đơn 1 món</option>' +
                '<option value="multi"' + (adv.itemQtyScope === 'multi' ? ' selected' : '') + '>Đơn từ 2 món trở lên</option>' +
              '</select>' +
            '</div>' +
            '<div class="r35-form-group">' +
              '<label class="r35-label" for="shv-ord-mob-deadline-sel">Hạn giao hàng</label>' +
              '<select id="shv-ord-mob-deadline-sel" class="r35-select">' +
                '<option value="all"' + ((adv.deadlineScope || 'all') === 'all' ? ' selected' : '') + '>Tất cả hạn giao</option>' +
                '<option value="overdue"' + (adv.deadlineScope === 'overdue' ? ' selected' : '') + '>Đã quá hạn giao</option>' +
                '<option value="due_6h"' + (adv.deadlineScope === 'due_6h' ? ' selected' : '') + '>Sắp hạn (&le; 6 giờ)</option>' +
                '<option value="due_today"' + (adv.deadlineScope === 'due_today' ? ' selected' : '') + '>Hạn trong hôm nay</option>' +
                '<option value="has_deadline"' + (adv.deadlineScope === 'has_deadline' ? ' selected' : '') + '>Có hạn giao sàn</option>' +
              '</select>' +
            '</div>' +
            '<div class="r35-form-group">' +
              '<label class="r35-label" for="shv-ord-mob-hour-sel">Khung giờ phát sinh</label>' +
              '<select id="shv-ord-mob-hour-sel" class="r35-select">' +
                '<option value="all"' + ((adv.hourSlot || 'all') === 'all' ? ' selected' : '') + '>Cả ngày</option>' +
                '<option value="00_12"' + (adv.hourSlot === '00_12' ? ' selected' : '') + '>00:00 – 11:59 (Sáng)</option>' +
                '<option value="12_18"' + (adv.hourSlot === '12_18' ? ' selected' : '') + '>12:00 – 17:59 (Chiều)</option>' +
                '<option value="00_18"' + (adv.hourSlot === '00_18' ? ' selected' : '') + '>00:00 – 17:59</option>' +
                '<option value="18_24"' + (adv.hourSlot === '18_24' ? ' selected' : '') + '>18:00 – 23:59 (Tối)</option>' +
              '</select>' +
            '</div>' +
            '<div class="r35-form-group">' +
              '<label class="r35-label" for="shv-ord-mob-sku-input">Lọc theo mã SKU / Tên SP</label>' +
              '<input type="text" id="shv-ord-mob-sku-input" class="r35-input" value="' + esc(adv.skuFilter || '') + '" placeholder="Nhập mã SKU hoặc tên SP..." />' +
            '</div>' +
            '<div class="r35-form-group">' +
              '<label class="r35-label" for="shv-ord-mob-shiptype-sel">Loại vận chuyển</label>' +
              '<select id="shv-ord-mob-shiptype-sel" class="r35-select">' +
                '<option value="all"' + ((adv.shippingType || 'all') === 'all' ? ' selected' : '') + '>Tất cả</option>' +
                '<option value="express"' + (adv.shippingType === 'express' ? ' selected' : '') + '>Hỏa tốc</option>' +
                '<option value="fast24h"' + (adv.shippingType === 'fast24h' ? ' selected' : '') + '>Giao nhanh 24h</option>' +
                '<option value="standard"' + (adv.shippingType === 'standard' ? ' selected' : '') + '>Đơn thường</option>' +
              '</select>' +
            '</div>' +
            '<div class="r35-form-group">' +
              '<label class="r35-label" for="shv-ord-mob-printstate-sel">Trạng thái in đơn</label>' +
              '<select id="shv-ord-mob-printstate-sel" class="r35-select">' +
                '<option value="all"' + ((adv.printState || 'all') === 'all' ? ' selected' : '') + '>Tất cả</option>' +
                '<option value="unprinted"' + (adv.printState === 'unprinted' ? ' selected' : '') + '>Chưa in phiếu</option>' +
                '<option value="printed"' + (adv.printState === 'printed' ? ' selected' : '') + '>Đã in phiếu</option>' +
              '</select>' +
            '</div>' +
            '<div class="r35-form-group">' +
              '<label class="r35-label" for="shv-ord-mob-datepreset-sel">Ngày phát sinh đơn</label>' +
              '<select id="shv-ord-mob-datepreset-sel" class="r35-select">' +
                '<option value="all"' + ((adv.createdDatePreset || 'all') === 'all' ? ' selected' : '') + '>Tất cả trong kỳ</option>' +
                '<option value="today"' + (adv.createdDatePreset === 'today' ? ' selected' : '') + '>Hôm nay</option>' +
                '<option value="yesterday"' + (adv.createdDatePreset === 'yesterday' ? ' selected' : '') + '>Hôm qua</option>' +
                '<option value="last7d"' + (adv.createdDatePreset === 'last7d' ? ' selected' : '') + '>7 ngày gần đây</option>' +
              '</select>' +
            '</div>' +
            '<div class="r35-form-group">' +
              '<label class="r35-label" for="shv-ord-mob-sort-sel">Sắp xếp đơn hàng</label>' +
              '<select id="shv-ord-mob-sort-sel" class="r35-select">' +
                '<option value="newest"' + ((adv.sortOrder || 'newest') === 'newest' ? ' selected' : '') + '>Mới nhất trước</option>' +
                '<option value="oldest"' + (adv.sortOrder === 'oldest' ? ' selected' : '') + '>Cũ nhất trước</option>' +
                '<option value="deadline_asc"' + (adv.sortOrder === 'deadline_asc' ? ' selected' : '') + '>Hạn giao gấp nhất trước</option>' +
                '<option value="amount_desc"' + (adv.sortOrder === 'amount_desc' ? ' selected' : '') + '>Giá trị đơn cao nhất</option>' +
              '</select>' +
            '</div>' +
            '<label class="shv-ord-sheet-check">' +
              '<input type="checkbox" id="shv-ord-mob-instant-cb"' + (instantOn ? ' checked' : '') + ' />' +
              '<span>Chỉ hiển thị đơn HỎA TỐC</span>' +
            '</label>' +
            '<div class="shv-ord-sheet-footer">' +
              '<button type="button" class="r35-btn" data-mob-action="reset-filters-sheet">Đặt lại</button>' +
              '<button type="button" class="r35-btn r35-btn-primary" data-mob-action="apply-filters-sheet">Áp dụng bộ lọc</button>' +
            '</div>' +
          '</div>' +
        '</div>' +
      '</div>';

    var actionsSheetHtml =
      '<div id="' + ACTIONS_SHEET_ID + '" class="shv-fin-sheet-backdrop shv-ord-sheet-backdrop' + (mobileState.actionsSheetOpen ? ' is-open' : '') + '" aria-hidden="' + (mobileState.actionsSheetOpen ? 'false' : 'true') + '" data-mob-action="backdrop-close-actions">' +
        '<div class="shv-fin-sheet-panel">' +
          '<div class="shv-fin-sheet-head">' +
            '<strong>Thao tác xử lý đơn hàng</strong>' +
            '<button type="button" class="r35-btn r35-btn-sm" data-mob-action="close-actions-sheet">Đóng</button>' +
          '</div>' +
          '<div class="shv-fin-sheet-body shv-fin-sheet-actions">' +
            '<button type="button" class="r35-btn r35-btn-primary" data-mob-action="act-prepare-batch">Chuẩn bị hàng loạt</button>' +
            '<button type="button" class="r35-btn" data-mob-action="act-print-label">In phiếu sàn (A6)</button>' +
            '<button type="button" class="r35-btn" data-mob-action="open-print-history">Lịch sử in đơn</button>' +
            '<button type="button" class="r35-btn" data-mob-action="open-pick-lists">Nhặt hàng (Gom SKU)</button>' +
            '<button type="button" class="r35-btn" data-mob-action="open-handover-manifests">Phiếu bàn giao shipper</button>' +
            '<button type="button" class="r35-btn" data-mob-action="act-print-instant">In đơn hỏa tốc</button>' +
            '<button type="button" class="r35-btn" data-mob-action="act-view-items">Xem sản phẩm cần nhặt</button>' +
            '<button type="button" class="r35-btn" data-mob-action="act-assign-pick">Phân công nhặt hàng</button>' +
            '<button type="button" class="r35-btn" data-mob-action="act-batch-pack">Đóng gói hàng loạt</button>' +
            '<button type="button" class="r35-btn" data-mob-action="act-thermal-cfg">In tem QR mini</button>' +
            '<button type="button" class="r35-btn" data-mob-action="act-view-settings">Cài đặt hiển thị đơn</button>' +
            '<button type="button" class="r35-btn" data-mob-action="act-export-csv">Xuất Excel (CSV)</button>' +
            '<button type="button" class="r35-btn" data-mob-action="act-archive">Lưu trữ &gt;60 ngày</button>' +
            '<button type="button" class="r35-btn" data-mob-action="sync-tiktok-orders"' + (mobileState.tiktokSyncInFlight ? ' disabled' : '') + '>' + (mobileState.tiktokSyncInFlight ? 'Đang đồng bộ TikTok...' : 'Đồng bộ đơn TikTok') + '</button>' +
            '<button type="button" class="r35-btn" data-mob-action="refresh-orders">Đồng bộ đơn mới</button>' +
          '</div>' +
        '</div>' +
      '</div>';

    host.innerHTML = filterSheetHtml + actionsSheetHtml;
  }

  function sync() {
    if (window.OmiHubReturnsManager && typeof window.OmiHubReturnsManager.isReturnsWorkspaceOpen === 'function' && window.OmiHubReturnsManager.isReturnsWorkspaceOpen()) {
      return;
    }
    if (window.OmiHubPrintManager && typeof window.OmiHubPrintManager.isPrintHistoryOpen === 'function' && window.OmiHubPrintManager.isPrintHistoryOpen()) {
      return;
    }
    if (window.OmiHubWarehouseOps && typeof window.OmiHubWarehouseOps.isWarehouseWorkspaceOpen === 'function' && window.OmiHubWarehouseOps.isWarehouseWorkspaceOpen()) {
      return;
    }
    if (window.OmiHubOrderRouter && typeof window.OmiHubOrderRouter.getActiveSurface === 'function') {
      if (window.OmiHubOrderRouter.getActiveSurface() !== 'mobile') {
        var staleMobRoot = byId(ROOT_ID);
        if (staleMobRoot && typeof staleMobRoot.remove === 'function') staleMobRoot.remove();
        return;
      }
      if (window.OmiHubOrdersMobileWebApp && typeof window.OmiHubOrdersMobileWebApp.sync === 'function') {
        window.OmiHubOrdersMobileWebApp.sync();
        return;
      }
    }
    var root = ensureMountedRoot();
    if (!root) return;
    mobileState.authRequired = Boolean(byId('orders-auth-error-row'));
    var validOrders = getOrdersPool();
    var counts = computeStatusCounts(validOrders);
    var shopMap = buildShopMap();
    var checkedSet = getCheckedOrderSns();
    var filteredOrders = getFilteredOrders();

    syncTopBarAndSearch();
    syncChannelPills(validOrders);
    syncStatusPills(counts);
    syncSelectionBar(checkedSet);
    syncKpiBar(filteredOrders, shopMap);
    renderCards(filteredOrders, validOrders.length, shopMap, checkedSet);
    syncLoadMoreFooter();
  }

  function renderAuthNotice() {
    if (window.OmiHubOrderRouter && window.OmiHubOrderRouter.getActiveSurface && window.OmiHubOrderRouter.getActiveSurface() === 'mobile' && window.OmiHubOrdersMobileWebApp && typeof window.OmiHubOrdersMobileWebApp.renderAuthNotice === 'function') {
      window.OmiHubOrdersMobileWebApp.renderAuthNotice();
      return;
    }
    mobileState.authRequired = true;
    var root = ensureMountedRoot();
    if (!root) return;
    syncTopBarAndSearch();
    renderCards([], 0, buildShopMap(), new Set());
  }

  function openFilterSheet() {
    ensureMountedRoot();
    mobileState.actionsSheetOpen = false;
    mobileState.filterSheetOpen = true;
    renderSheets();
  }

  function closeFilterSheet() {
    mobileState.filterSheetOpen = false;
    renderSheets();
  }

  function openActionsSheet() {
    ensureMountedRoot();
    mobileState.filterSheetOpen = false;
    mobileState.actionsSheetOpen = true;
    renderSheets();
  }

  function closeActionsSheet() {
    mobileState.actionsSheetOpen = false;
    renderSheets();
  }

  function selectMainTab(statusKey) {
    var view = byId('view-order-list');
    var targetBtn = null;
    if (view && typeof view.querySelectorAll === 'function') {
      var btns = view.querySelectorAll('.feature-tabs-bar .feature-tab-btn');
      Array.prototype.forEach.call(btns, function (b) {
        var oc = typeof b.getAttribute === 'function' ? String(b.getAttribute('onclick') || '') : '';
        if (oc.includes("'" + statusKey + "'")) targetBtn = b;
      });
    }
    if (targetBtn && typeof window.filterOrderMainTab === 'function') {
      window.filterOrderMainTab(targetBtn, statusKey);
      return;
    }
    window.currentOrderMainStatus = statusKey;
    if (typeof window.applyOrderFilters === 'function') {
      window.applyOrderFilters();
    } else {
      sync();
    }
  }

  function selectSubTab(subKey) {
    var subBar = byId('order-sub-tabs-bar');
    var targetBtn = null;
    if (subBar && typeof subBar.querySelectorAll === 'function') {
      var btns = subBar.querySelectorAll('.feature-tab-btn');
      Array.prototype.forEach.call(btns, function (b) {
        var oc = typeof b.getAttribute === 'function' ? String(b.getAttribute('onclick') || '') : '';
        if (oc.includes("'" + subKey + "'")) targetBtn = b;
      });
    }
    if (subKey === 'all') {
      if (subBar && typeof subBar.querySelectorAll === 'function') {
        Array.prototype.forEach.call(subBar.querySelectorAll('.feature-tab-btn'), function (b) {
          if (b.classList) b.classList.remove('active');
        });
      }
      window.currentOrderSubStatus = 'all';
      if (typeof window.applyOrderFilters === 'function') {
        window.applyOrderFilters();
      } else {
        sync();
      }
      return;
    }
    if (targetBtn && typeof window.filterOrderSubTab === 'function') {
      window.filterOrderSubTab(targetBtn, subKey);
      return;
    }
    window.currentOrderSubStatus = subKey;
    if (typeof window.renderOrderFulfillmentToolbar === 'function') {
      window.renderOrderFulfillmentToolbar(subKey);
    }
    if (typeof window.applyOrderFilters === 'function') {
      window.applyOrderFilters();
    } else {
      sync();
    }
  }

  function selectChannelFilter(nextChannel) {
    var cleanRaw = String(nextChannel || '').trim().toLowerCase();
    var clean = (cleanRaw === 'shopee' || cleanRaw === 'tiktok' || cleanRaw === 'lazada') ? cleanRaw : 'all';
    var selEl = byId('adv-filter-channel');
    if (selEl) selEl.value = clean;
    var core = coreApi();
    var adv = getAdvancedFilters();
    if (core && typeof core.setActiveAdvancedFilters === 'function') {
      core.setActiveAdvancedFilters(Object.assign({}, adv, {
        channel: clean,
        carrier: adv.carrier || 'all',
        videoStatus: adv.videoStatus || 'all',
      }));
    } else if (typeof window.applyOrderFilters === 'function') {
      window.applyOrderFilters();
    } else {
      sync();
    }
    if (clean !== 'all') {
      var currentMain = window.currentOrderMainStatus || 'cho-lay-hang';
      if (currentMain !== 'all' && getFilteredOrders().length === 0) {
        var hasChOrders = getOrdersPool().some(function (o) {
          return String((o && o.channel) || '').trim().toLowerCase() === clean;
        });
        if (hasChOrders) {
          selectMainTab('all');
        }
      }
    }
  }

  async function refreshOrdersAfterTikTokSync() {
    var pApi = periodApi();
    var pState = pApi && typeof pApi.getPaginationState === 'function' ? pApi.getPaginationState() : null;
    if (pApi && pState && pState.scope === 'current_month' && pState.loadedPage === 1 && typeof pApi.silentRefreshCurrentPeriod === 'function') {
      var res = await pApi.silentRefreshCurrentPeriod({ force: true });
      if (res && res.ok) return res;
    }
    if (pApi && typeof pApi.selectPeriod === 'function') {
      await pApi.selectPeriod((pState && pState.scope) || 'current_month', (pState && pState.month) || '');
      return { ok: true };
    }
    if (typeof window.hydrateFromLiveApi === 'function') {
      await window.hydrateFromLiveApi();
      return { ok: true };
    }
    sync();
    return { ok: true };
  }

  async function syncTikTokOrdersFromUi(triggerEl) {
    if (mobileState.tiktokSyncInFlight) {
      if (typeof window.showToast === 'function') {
        window.showToast('Đang đồng bộ đơn TikTok trên cầu nối PC...', 3000);
      }
      return { ok: false, error: 'IN_FLIGHT' };
    }
    var reqFn = reqApi();
    if (!reqFn) {
      if (typeof window.showToast === 'function') {
        window.showToast('Chưa có kết nối API để đồng bộ TikTok.', 4500);
      }
      return { ok: false, error: 'NO_REQUESTER' };
    }
    var shops = (window.__OMIHUB_LIVE_STATE__ && Array.isArray(window.__OMIHUB_LIVE_STATE__.shops))
      ? window.__OMIHUB_LIVE_STATE__.shops
      : [];
    var preferredShopId = getSelectedShopId();
    var ttShop =
      (preferredShopId && preferredShopId !== 'all'
        ? shops.find(function (s) {
            var sid = s ? String(s.shop_id != null ? s.shop_id : (s.shopId || s.id || '')).trim() : '';
            return sid === preferredShopId && String(s.channel || '').trim().toLowerCase() === 'tiktok';
          })
        : null) ||
      shops.find(function (s) {
        return s && String(s.channel || '').trim().toLowerCase() === 'tiktok';
      });
    var shopId = ttShop ? String(ttShop.shop_id != null ? ttShop.shop_id : (ttShop.shopId || ttShop.id || '')).trim() : '';
    if (!shopId) {
      if (typeof window.showToast === 'function') {
        window.showToast('Chưa có gian hàng TikTok Shop đang kết nối.', 4500);
      }
      return { ok: false, error: 'NO_TIKTOK_SHOP' };
    }

    var isDomBtn = Boolean(triggerEl && typeof triggerEl.tagName === 'string');
    var prevHtml = isDomBtn ? triggerEl.innerHTML : '';
    mobileState.tiktokSyncInFlight = true;
    if (isDomBtn) {
      triggerEl.disabled = true;
      triggerEl.innerHTML = 'Đang đồng bộ TikTok...';
    }
    sync();
    if (typeof window.showToast === 'function') {
      window.showToast('Đang gửi lệnh đồng bộ đơn TikTok tới cầu nối PC...', 4000);
    }

    try {
      var enqRes = await reqFn('POST', '/api/v1/channels/tiktok/bridge/commands', {
        body: {
          shopId: shopId,
          type: 'SYNC_ORDERS',
          requestedFrom: 'orders_ui',
          maxPages: 5,
          limit: 100,
        },
      });
      if (!enqRes || !enqRes.ok || !enqRes.json || !enqRes.json.data || !enqRes.json.data.command || !enqRes.json.data.command.id) {
        var enqErr = (enqRes && enqRes.json && enqRes.json.error && enqRes.json.error.message) || ('HTTP ' + (enqRes ? enqRes.status : 0));
        if (typeof window.showToast === 'function') {
          window.showToast('Không gửi được lệnh đồng bộ TikTok: ' + enqErr, 4500);
        }
        return { ok: false, error: enqErr };
      }

      var finalCmd = enqRes.json.data.command;
      var cmdId = finalCmd.id;
      for (var attempt = 0; attempt < 18; attempt++) {
        if (finalCmd && (finalCmd.status === 'COMPLETED' || finalCmd.status === 'FAILED' || finalCmd.status === 'REAUTH_REQUIRED' || finalCmd.status === 'EXPIRED')) {
          break;
        }
        await new Promise(function (resolve) {
          var timerFn = typeof window.setTimeout === 'function' ? window.setTimeout : setTimeout;
          timerFn(resolve, 2500);
        });
        var pollRes = await reqFn(
          'GET',
          '/api/v1/channels/tiktok/bridge/commands/' + encodeURIComponent(cmdId) + '?shopId=' + encodeURIComponent(shopId)
        );
        if (!pollRes) {
          if (typeof window.showToast === 'function') {
            window.showToast('Mất kết nối mạng khi kiểm tra trạng thái đồng bộ TikTok.', 4500);
          }
          return { ok: false, error: 'NETWORK_ERROR' };
        }
        var pollStatus = Number(pollRes.status || 0);
        if (pollStatus === 401 || pollStatus === 403 || pollStatus === 404 || pollStatus === 429 || pollStatus === 507) {
          var abortMsg = (pollRes.json && pollRes.json.error && pollRes.json.error.message) || ('HTTP ' + pollStatus);
          if (typeof window.showToast === 'function') {
            window.showToast('Dừng chờ đồng bộ TikTok: ' + abortMsg, 4500);
          }
          return { ok: false, error: abortMsg, httpStatus: pollStatus };
        }
        if (pollRes.ok && pollRes.json && pollRes.json.data && pollRes.json.data.command) {
          finalCmd = pollRes.json.data.command;
        }
      }

      if (finalCmd && finalCmd.status === 'COMPLETED') {
        await refreshOrdersAfterTikTokSync();
        var doneMsg = (finalCmd.result && finalCmd.result.message) || 'Đã đồng bộ đơn TikTok mới nhất.';
        if (typeof window.showToast === 'function') {
          window.showToast('' + doneMsg, 4500);
        }
        return { ok: true, command: finalCmd };
      }
      if (finalCmd && finalCmd.status === 'REAUTH_REQUIRED') {
        var reauthMsg = (finalCmd && finalCmd.errorMessage) || 'Phiên TikTok Seller Center trên PC cần đăng nhập lại hoặc xử lý CAPTCHA.';
        if (typeof window.showToast === 'function') {
          window.showToast('' + reauthMsg, 5500);
        }
        return { ok: false, error: reauthMsg, command: finalCmd };
      }
      var errMsg = (finalCmd && finalCmd.errorMessage) || 'Cầu nối PC chưa hoàn tất đồng bộ đơn TikTok trong thời gian chờ.';
      if (typeof window.showToast === 'function') {
        window.showToast('' + errMsg, 5000);
      }
      return { ok: false, error: errMsg, command: finalCmd };
    } catch (err) {
      var msg = (err && err.message) || String(err);
      if (typeof window.showToast === 'function') {
        window.showToast('Lỗi đồng bộ TikTok: ' + msg, 4500);
      }
      return { ok: false, error: msg };
    } finally {
      mobileState.tiktokSyncInFlight = false;
      if (isDomBtn && triggerEl.isConnected) {
        triggerEl.disabled = false;
        triggerEl.innerHTML = prevHtml || 'Đồng bộ TikTok';
      }
      sync();
    }
  }

  function setInstantChecked(nextVal) {
    var cb = byId('cb-filter-instant');
    if (cb) cb.checked = Boolean(nextVal);
    if (typeof window.toggleFilterInstant === 'function') {
      window.toggleFilterInstant(Boolean(nextVal));
    } else if (typeof window.applyOrderFilters === 'function') {
      window.applyOrderFilters();
    } else {
      sync();
    }
  }

  function clearSelection() {
    if (document && typeof document.querySelectorAll === 'function') {
      Array.prototype.forEach.call(document.querySelectorAll('.order-cb:checked'), function (cb) {
        cb.checked = false;
      });
    }
    if (typeof window.updateSelectedOrdersCount === 'function') {
      window.updateSelectedOrdersCount();
    }
    var core = coreApi();
    if (core && typeof core.syncSelectionScopeTransparency === 'function') {
      core.syncSelectionScopeTransparency();
    } else {
      sync();
    }
  }

  function resetAllFilters() {
    mobileState.shopId = 'all';
    var shopDom = byId('filter-shop-select');
    if (shopDom) shopDom.value = 'all';
    var cb = byId('cb-filter-instant');
    if (cb) cb.checked = false;
    var desktopSearch = byId('order-search-input');
    if (desktopSearch) desktopSearch.value = '';
    var mobSearch = byId('shv-ord-mob-search-input');
    if (mobSearch) mobSearch.value = '';
    var core = coreApi();
    if (core && typeof core.resetOrderAdvancedFilter === 'function') {
      core.resetOrderAdvancedFilter();
    } else if (typeof window.resetOrderAdvancedFilter === 'function') {
      window.resetOrderAdvancedFilter();
    } else if (typeof window.applyOrderFilters === 'function') {
      window.applyOrderFilters();
    } else {
      sync();
    }
  }

  function syncRowCheckbox(orderSn, checked) {
    if (!orderSn || !document || typeof document.querySelectorAll !== 'function') return;
    var rows = document.querySelectorAll('#orders-table-tbody .order-cb');
    Array.prototype.forEach.call(rows, function (cb) {
      var sn = (typeof cb.getAttribute === 'function' ? cb.getAttribute('data-ordersn') : null) ||
        (cb.closest && cb.closest('tr') && cb.closest('tr').getAttribute('data-ordersn'));
      if (sn === orderSn) {
        cb.checked = Boolean(checked);
      }
    });
    if (typeof window.updateSelectedOrdersCount === 'function') {
      window.updateSelectedOrdersCount();
    }
    var core = coreApi();
    if (core && typeof core.syncSelectionScopeTransparency === 'function') {
      core.syncSelectionScopeTransparency();
    } else {
      sync();
    }
  }

  function bindEvents(root) {
    if (!root || root.__shvOrdMobBound) return;
    root.__shvOrdMobBound = true;

    if (typeof root.addEventListener !== 'function') return;

    root.addEventListener('input', function (event) {
      var target = event && event.target;
      if (!target) return;
      if (target.id === 'shv-ord-mob-search-input') {
        var desktopSearch = byId('order-search-input');
        if (desktopSearch) desktopSearch.value = target.value;
        var clearBtn = byId('shv-ord-mob-search-clear');
        if (clearBtn) clearBtn.style.display = target.value ? 'inline-flex' : 'none';
        if (typeof window.filterOrderSearch === 'function') {
          window.filterOrderSearch(target.value);
        } else if (typeof window.applyOrderFilters === 'function') {
          window.applyOrderFilters();
        } else {
          sync();
        }
      }
    });

    root.addEventListener('change', function (event) {
      var target = event && event.target;
      if (!target) return;
      if (target.classList && target.classList.contains('shv-ord-mob-cb')) {
        var orderSn = typeof target.getAttribute === 'function' ? target.getAttribute('data-mob-ordersn') : '';
        syncRowCheckbox(orderSn, Boolean(target.checked));
        return;
      }
      if (target.id === 'shv-ord-mob-month-input' && target.value) {
        var pApi = periodApi();
        closeFilterSheet();
        if (pApi && typeof pApi.selectPeriod === 'function') {
          pApi.selectPeriod('month', target.value);
        }
      }
    });

    root.addEventListener('click', function (event) {
      var target = event && event.target;
      if (!target) return;

      if (target.classList && target.classList.contains('shv-ord-mob-cb')) {
        if (typeof event.stopPropagation === 'function') event.stopPropagation();
        return;
      }

      var actionEl = typeof target.closest === 'function' ? target.closest('[data-mob-action]') : null;
      if (actionEl) {
        var action = actionEl.getAttribute('data-mob-action');
        if (action === 'backdrop-close-filter' && target !== actionEl) return;
        if (action === 'backdrop-close-actions' && target !== actionEl) return;
        if (typeof event.stopPropagation === 'function') event.stopPropagation();

        var sn = actionEl.getAttribute('data-ordersn') || '';
        var core = coreApi();
        var pApi = periodApi();

        switch (action) {
          case 'open-filter-sheet':
            openFilterSheet();
            return;
          case 'close-filter-sheet':
          case 'backdrop-close-filter':
            closeFilterSheet();
            return;
          case 'open-actions-sheet':
            openActionsSheet();
            return;
          case 'close-actions-sheet':
          case 'backdrop-close-actions':
            closeActionsSheet();
            return;
          case 'toggle-instant':
            setInstantChecked(!isInstantFilterActive());
            return;
          case 'open-returns-workspace':
            if (window.OmiHubReturnsManager && typeof window.OmiHubReturnsManager.openReturnsWorkspace === 'function') {
              if (window.OmiHubReturnsManager.isReturnsWorkspaceOpen && window.OmiHubReturnsManager.isReturnsWorkspaceOpen()) {
                window.OmiHubReturnsManager.closeReturnsWorkspace();
              } else {
                window.OmiHubReturnsManager.openReturnsWorkspace();
              }
            }
            return;
          case 'open-print-history':
            closeActionsSheet();
            if (window.OmiHubPrintManager && typeof window.OmiHubPrintManager.openPrintHistoryWorkspace === 'function') {
              if (window.OmiHubPrintManager.isPrintHistoryOpen && window.OmiHubPrintManager.isPrintHistoryOpen()) {
                window.OmiHubPrintManager.closePrintHistoryWorkspace();
              } else {
                window.OmiHubPrintManager.openPrintHistoryWorkspace();
              }
            }
            return;
          case 'open-pick-lists':
            closeActionsSheet();
            if (window.OmiHubWarehouseOps && typeof window.OmiHubWarehouseOps.openWarehouseWorkspace === 'function') {
              window.OmiHubWarehouseOps.openWarehouseWorkspace('pick');
            }
            return;
          case 'open-handover-manifests':
            closeActionsSheet();
            if (window.OmiHubWarehouseOps && typeof window.OmiHubWarehouseOps.openWarehouseWorkspace === 'function') {
              window.OmiHubWarehouseOps.openWarehouseWorkspace('handover');
            }
            return;
          case 'view-label':
            if (sn && window.OmiHubPrintManager && typeof window.OmiHubPrintManager.previewOrderLabel === 'function') {
              window.OmiHubPrintManager.previewOrderLabel(sn, actionEl.getAttribute('data-shopid') || '');
            }
            return;
          case 'clear-search': {
            var mobSearch = byId('shv-ord-mob-search-input');
            var desktopSearch = byId('order-search-input');
            if (mobSearch) mobSearch.value = '';
            if (desktopSearch) desktopSearch.value = '';
            if (typeof window.filterOrderSearch === 'function') window.filterOrderSearch('');
            else if (typeof window.applyOrderFilters === 'function') window.applyOrderFilters();
            else sync();
            return;
          }
          case 'select-channel':
            selectChannelFilter(actionEl.getAttribute('data-channel') || 'all');
            return;
          case 'sync-tiktok-orders':
            closeActionsSheet();
            syncTikTokOrdersFromUi(actionEl);
            return;
          case 'select-main-tab':
            selectMainTab(actionEl.getAttribute('data-status') || 'all');
            return;
          case 'select-sub-tab':
            selectSubTab(actionEl.getAttribute('data-substatus') || 'all');
            return;
          case 'detail':
            if (sn && typeof window.viewOrderDetail === 'function') window.viewOrderDetail(sn);
            return;
          case 'note':
            if (sn && window.OmiHubOrderRowEnhancements && typeof window.OmiHubOrderRowEnhancements.openNoteModal === 'function') {
              window.OmiHubOrderRowEnhancements.openNoteModal(sn);
            }
            return;
          case 'prepare':
            if (sn && typeof window.singlePrepareOrder === 'function') window.singlePrepareOrder(sn, actionEl);
            return;
          case 'print':
            if (sn && typeof window.openSingleOrderPrint === 'function') window.openSingleOrderPrint(sn);
            return;
          case 'clear-selection':
            clearSelection();
            return;
          case 'bulk-view-items':
            if (typeof window.openModalViewItems === 'function') window.openModalViewItems();
            return;
          case 'bulk-prepare':
            if (typeof window.openModalPrepareOrders === 'function') window.openModalPrepareOrders();
            else if (typeof window.openModal === 'function') window.openModal('modal-prepare-orders');
            return;
          case 'bulk-print':
            if (typeof window.openModalPrintLabel === 'function') window.openModalPrintLabel();
            return;
          case 'reset-filters':
            resetAllFilters();
            return;
          case 'reset-filters-sheet':
            resetAllFilters();
            closeFilterSheet();
            return;
          case 'apply-filters-sheet': {
            var shopSel = byId('shv-ord-mob-shop-sel');
            var chSel = byId('shv-ord-mob-ch-sel');
            var crSel = byId('shv-ord-mob-carrier-sel');
            var vdSel = byId('shv-ord-mob-video-sel');
            var qtySel = byId('shv-ord-mob-qty-sel');
            var dlSel = byId('shv-ord-mob-deadline-sel');
            var hrSel = byId('shv-ord-mob-hour-sel');
            var skuInp = byId('shv-ord-mob-sku-input');
            var instCb = byId('shv-ord-mob-instant-cb');
            mobileState.shopId = shopSel ? (shopSel.value || 'all') : 'all';
            var deskShop = byId('filter-shop-select');
            if (deskShop) deskShop.value = mobileState.shopId;
            var deskInstant = byId('cb-filter-instant');
            if (deskInstant && instCb) deskInstant.checked = Boolean(instCb.checked);
            if (core && typeof core.setActiveAdvancedFilters === 'function') {
              var shipSel = byId('shv-ord-mob-shiptype-sel');
              var prnSel = byId('shv-ord-mob-printstate-sel');
              var dateSel = byId('shv-ord-mob-datepreset-sel');
              var sortSel = byId('shv-ord-mob-sort-sel');
              core.setActiveAdvancedFilters({
                channel: chSel ? chSel.value : 'all',
                carrier: crSel ? crSel.value : 'all',
                videoStatus: vdSel ? vdSel.value : 'all',
                itemQtyScope: qtySel ? qtySel.value : 'all',
                deadlineScope: dlSel ? dlSel.value : 'all',
                hourSlot: hrSel ? hrSel.value : 'all',
                skuFilter: skuInp ? String(skuInp.value || '').trim() : '',
                shippingType: shipSel ? shipSel.value : 'all',
                printState: prnSel ? prnSel.value : 'all',
                createdDatePreset: dateSel ? dateSel.value : 'all',
                sortOrder: sortSel ? sortSel.value : 'newest',
              });
            } else {
              sync();
            }
            closeFilterSheet();
            if (typeof window.showToast === 'function') {
              window.showToast('Đã áp dụng bộ lọc đơn hàng.');
            }
            return;
          }
          case 'select-period': {
            var sc = actionEl.getAttribute('data-period-scope') || 'current_month';
            closeFilterSheet();
            if (pApi && typeof pApi.selectPeriod === 'function') {
              pApi.selectPeriod(sc, '');
            }
            return;
          }
          case 'show-all-orders':
            resetAllFilters();
            selectMainTab('all');
            return;
          case 'refresh-orders':
            closeActionsSheet();
            if (typeof window.hydrateFromLiveApi === 'function') {
              window.hydrateFromLiveApi();
            }
            return;
          case 'retry-load-orders':
            if (typeof window.retryLoadOrdersFromError === 'function') {
              window.retryLoadOrdersFromError();
            } else if (pApi && typeof pApi.selectPeriod === 'function') {
              var retryPState = typeof pApi.getPaginationState === 'function' ? pApi.getPaginationState() : null;
              pApi.selectPeriod((retryPState && retryPState.scope) || 'current_month', (retryPState && retryPState.month) || '');
            } else if (typeof window.hydrateFromLiveApi === 'function') {
              window.hydrateFromLiveApi({ includeOrders: true });
            }
            return;
          case 'open-login':
            if (typeof window.openOmihubStaffLoginModal === 'function') {
              window.openOmihubStaffLoginModal();
            }
            return;
          case 'load-more':
            if (pApi && typeof pApi.loadNextPage === 'function') pApi.loadNextPage();
            return;
          case 'load-all':
            if (pApi && typeof pApi.ensureAllLoaded === 'function') {
              pApi.ensureAllLoaded({ maxPages: 25, reason: 'mobile_load_all' });
            }
            return;
          case 'act-prepare-batch':
            closeActionsSheet();
            if (typeof window.openModalPrepareOrders === 'function') window.openModalPrepareOrders();
            else if (typeof window.openModal === 'function') window.openModal('modal-prepare-orders');
            return;
          case 'act-print-label':
            closeActionsSheet();
            if (typeof window.openModalPrintLabel === 'function') window.openModalPrintLabel();
            return;
          case 'act-print-instant':
            closeActionsSheet();
            if (typeof window.printInstantOrders === 'function') window.printInstantOrders();
            return;
          case 'act-view-items':
            closeActionsSheet();
            if (typeof window.openModalViewItems === 'function') window.openModalViewItems();
            return;
          case 'act-assign-pick':
            closeActionsSheet();
            if (typeof window.openModalAssignPick === 'function') window.openModalAssignPick();
            return;
          case 'act-batch-pack':
            closeActionsSheet();
            if (typeof window.openDrawerBatchPacking === 'function') window.openDrawerBatchPacking();
            return;
          case 'act-thermal-cfg':
            closeActionsSheet();
            if (typeof window.openModalThermalConfig === 'function') window.openModalThermalConfig();
            return;
          case 'act-view-settings':
            closeActionsSheet();
            if (typeof window.openModalOrderViewSettings === 'function') window.openModalOrderViewSettings();
            else if (window.OmiHubOrderRowEnhancements && typeof window.OmiHubOrderRowEnhancements.openViewSettingsModal === 'function') window.OmiHubOrderRowEnhancements.openViewSettingsModal();
            return;
          case 'act-export-csv':
            closeActionsSheet();
            if (typeof window.exportOrdersCsv === 'function') window.exportOrdersCsv();
            return;
          case 'act-archive': {
            closeActionsSheet();
            var archiveRes = pApi && typeof pApi.toggleArchivePanel === 'function' ? pApi.toggleArchivePanel() : null;
            var scrollArchiveIntoView = function () {
              var archPanel = byId('monthly-archive-panel');
              if (archPanel && (!archPanel.style || archPanel.style.display !== 'none') && typeof archPanel.scrollIntoView === 'function') {
                archPanel.scrollIntoView({ behavior: 'smooth', block: 'start' });
              }
            };
            if (archiveRes && typeof archiveRes.then === 'function') {
              archiveRes.then(scrollArchiveIntoView, function () {});
            } else {
              scrollArchiveIntoView();
            }
            return;
          }
          default:
            return;
        }
      }

      var card = typeof target.closest === 'function' ? target.closest('.shv-ord-card') : null;
      if (card && typeof window.viewOrderDetail === 'function') {
        var cardSn = card.getAttribute('data-ordersn') || '';
        if (cardSn) window.viewOrderDetail(cardSn);
      }
    });
  }

  function init() {
    ensureMountedRoot();
    sync();
    if (typeof window.addEventListener === 'function' && !window.__shvOrdMobResizeBound) {
      window.__shvOrdMobResizeBound = true;
      window.addEventListener('resize', function () {
        if (mobileState.resizeTimer) clearTimeout(mobileState.resizeTimer);
        mobileState.resizeTimer = setTimeout(function () {
          mobileState.resizeTimer = null;
          sync();
        }, 120);
      });
    }
  }

  window.OmiHubOrdersMobile = {
    init: init,
    mount: function (hostEl) {
      if (window.OmiHubOrdersMobileWebApp && typeof window.OmiHubOrdersMobileWebApp.mount === 'function') {
        return window.OmiHubOrdersMobileWebApp.mount(hostEl);
      }
      return ensureMountedRoot();
    },
    sync: sync,
    renderAuthNotice: renderAuthNotice,
    openFilterSheet: openFilterSheet,
    closeFilterSheet: closeFilterSheet,
    openActionsSheet: openActionsSheet,
    closeActionsSheet: closeActionsSheet,
    getFilteredOrders: getFilteredOrders,
    selectChannel: selectChannelFilter,
    syncTikTokOrders: syncTikTokOrdersFromUi,
    computeChannelCounts: computeChannelCounts,
    isMobileSurface: isMobileSurface,
  };

  if (document && document.readyState === 'loading' && typeof document.addEventListener === 'function') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})(typeof window !== 'undefined' ? window : globalThis, typeof document !== 'undefined' ? document : {});
