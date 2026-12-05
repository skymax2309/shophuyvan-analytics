/**
 * OmiHub Orders Desktop Workbench Renderer (Slice C1 — Non-AI Operator UI)
 * Owns Desktop DOM inside #orders-desktop-workbench-host, mounts 6-column
 * ShipXanh-parity table, 3-tier Finance Core cell & breakdown popover, server
 * bucket counters, 1-line filter chips & server pagination (50/100/200/trang).
 * Strictly zero mobile cards rendered on desktop surface.
 */
(function (window, document) {
  'use strict';

  var SVG = {
    search: '<svg width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.75" viewBox="0 0 24 24"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>',
    filter: '<svg width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.75" viewBox="0 0 24 24"><polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3"/></svg>',
    gear: '<svg width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.75" viewBox="0 0 24 24"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 00.33 1.82l.06.06a2 2 0 010 2.83 2 2 0 01-2.83 0l-.06-.06a1.65 1.65 0 00-1.82-.33 1.65 1.65 0 00-1 1.51V21a2 2 0 01-4 0v-.09a1.65 1.65 0 00-1-1.51 1.65 1.65 0 00-1.82.33l-.06.06a2 2 0 01-2.83-2.83l.06-.06a1.65 1.65 0 00.33-1.82 1.65 1.65 0 00-1.51-1H3a2 2 0 010-4h.09a1.65 1.65 0 001.51-1 1.65 1.65 0 00-.33-1.82l-.06-.06a2 2 0 012.83-2.83l.06.06a1.65 1.65 0 001.82.33H9a1.65 1.65 0 001-1.51V3a2 2 0 014 0v.09a1.65 1.65 0 001 1.51 1.65 1.65 0 001.82-.33l.06-.06a2 2 0 012.83 2.83l-.06.06a1.65 1.65 0 00-.33 1.82V9a1.65 1.65 0 001.51 1H21a2 2 0 010 4h-.09a1.65 1.65 0 00-1.51 1z"/></svg>',
    print: '<svg width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.75" viewBox="0 0 24 24"><path d="M6 9V2h12v7M6 18H4a2 2 0 01-2-2v-5a2 2 0 012-2h16a2 2 0 012 2v5a2 2 0 01-2 2h-2"/><rect x="6" y="14" width="12" height="8"/></svg>',
    box: '<svg width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.75" viewBox="0 0 24 24"><path d="M21 16V8a2 2 0 00-1-1.73l-7-4a2 2 0 00-2 0l-7 4A2 2 0 003 8v8a2 2 0 001 1.73l7 4a2 2 0 002 0l7-4A2 2 0 0021 16z"/></svg>',
    truck: '<svg width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.75" viewBox="0 0 24 24"><rect x="1" y="3" width="15" height="13"/><polygon points="16 8 20 8 23 11 23 16 16 16 16 8"/><circle cx="5.5" cy="18.5" r="2.5"/><circle cx="18.5" cy="18.5" r="2.5"/></svg>',
    wallet: '<svg width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.75" viewBox="0 0 24 24"><rect x="2" y="5" width="20" height="14" rx="2"/><path d="M16 12h6"/></svg>',
    percent: '<svg width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.75" viewBox="0 0 24 24"><line x1="19" y1="5" x2="5" y2="19"/><circle cx="6.5" cy="6.5" r="2.5"/><circle cx="17.5" cy="17.5" r="2.5"/></svg>',
    note: '<svg width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.75" viewBox="0 0 24 24"><path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 113 3L7 19l-4 1 1-4L16.5 3.5z"/></svg>',
    user: '<svg width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.75" viewBox="0 0 24 24"><path d="M20 21v-2a4 4 0 00-4-4H8a4 4 0 00-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>',
    ext: '<svg width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.75" viewBox="0 0 24 24"><path d="M18 13v6a2 2 0 01-2 2H5a2 2 0 01-2-2V8a2 2 0 012-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>',
    flame: '<svg width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.75" viewBox="0 0 24 24"><path d="M12 2c1 4 4 6 4 10a4 4 0 11-8 0c0-2 1-4 2-5 0 2 1 3 2 3z"/></svg>',
    copy: '<svg width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.75" viewBox="0 0 24 24"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1"/></svg>',
    clock: '<svg width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.75" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>',
  };

  var expandedOrders = new Set();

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

  function closeFeePopover() {
    var existing = document.getElementById('shv-oms-fee-popover');
    if (existing) existing.remove();
  }

  function buildDesktopShellMarkup() {
    return (
      '<div class="shv-oms-top-tabs-row">' +
        '<div class="shv-oms-main-tabs" id="orders-main-tabs-bar">' +
          '<button type="button" class="feature-tab-btn shv-oms-main-tab" data-main-tab="all" onclick="filterOrderMainTab(this, \'all\')">Tất cả <span class="shv-oms-tab-cnt" id="order-tab-cnt-all">0</span></button>' +
          '<button type="button" class="feature-tab-btn shv-oms-main-tab" id="order-main-tab-unpaid" data-main-tab="cho-thanh-toan" onclick="filterOrderMainTab(this, \'cho-thanh-toan\')">Chờ thanh toán <span class="shv-oms-tab-cnt" id="order-tab-cnt-unpaid">0</span></button>' +
          '<button type="button" class="feature-tab-btn shv-oms-main-tab active" data-main-tab="cho-lay-hang" onclick="filterOrderMainTab(this, \'cho-lay-hang\')">Chờ lấy hàng <span class="shv-oms-tab-cnt" id="order-tab-cnt-ready">0</span></button>' +
          '<button type="button" class="feature-tab-btn shv-oms-main-tab" data-main-tab="dang-giao" onclick="filterOrderMainTab(this, \'dang-giao\')">Đang giao <span class="shv-oms-tab-cnt" id="order-tab-cnt-shipping">0</span></button>' +
          '<button type="button" class="feature-tab-btn shv-oms-main-tab" data-main-tab="da-giao" onclick="filterOrderMainTab(this, \'da-giao\')">Đã giao <span class="shv-oms-tab-cnt" id="order-tab-cnt-delivered">0</span></button>' +
          '<button type="button" class="feature-tab-btn shv-oms-main-tab" data-main-tab="hoan-thanh" onclick="filterOrderMainTab(this, \'hoan-thanh\')">Hoàn thành <span class="shv-oms-tab-cnt" id="order-tab-cnt-completed">0</span></button>' +
          '<button type="button" class="feature-tab-btn shv-oms-main-tab" data-main-tab="da-huy" onclick="filterOrderMainTab(this, \'da-huy\')">Đã huỷ <span class="shv-oms-tab-cnt" id="order-tab-cnt-cancelled">0</span></button>' +
        '</div>' +
        '<div class="shv-oms-top-right-tools">' +
          '<button type="button" class="shv-oms-returns-shortcut" id="btn-top-returns-shortcut" onclick="if(window.switchOrderSubRoute){window.switchOrderSubRoute(\'returns\');}">' +
            '<span>Quản lý trả hàng</span>' +
            '<span class="shv-oms-ret-pair" id="shv-top-returns-pair">[ 0 | 0 ]</span>' +
          '</button>' +
        '</div>' +
      '</div>' +

      '<div class="shv-oms-subtabs-search-row">' +
        '<div class="shv-oms-subtabs-strip" id="order-sub-tabs-bar">' +
          '<button type="button" class="feature-tab-btn shv-oms-subtab-btn" id="btn-sub-unpaid" onclick="filterOrderSubTab(this, \'cho-thanh-toan\')">Chờ Thanh Toán <span class="shv-oms-sub-cnt" id="sub-cnt-unpaid">0</span></button>' +
          '<button type="button" class="feature-tab-btn shv-oms-subtab-btn active" id="btn-sub-pending" onclick="filterOrderSubTab(this, \'chua-xu-ly\')">Chưa Xử Lý <span class="shv-oms-sub-cnt" id="sub-cnt-pending">0</span></button>' +
          '<button type="button" class="feature-tab-btn shv-oms-subtab-btn" id="btn-sub-processed" onclick="filterOrderSubTab(this, \'da-xu-ly\')">Đã Xử Lý <span class="shv-oms-sub-cnt" id="sub-cnt-processed">0</span></button>' +
          '<button type="button" class="feature-tab-btn shv-oms-subtab-btn" id="btn-sub-packed" onclick="filterOrderSubTab(this, \'da-dong-goi\')">Đã Đóng Gói <span class="shv-oms-sub-cnt" id="sub-cnt-packed">0</span></button>' +
        '</div>' +
        '<div class="shv-oms-search-box">' +
          '<span class="shv-oms-search-icon">' + SVG.search + '</span>' +
          '<input type="search" class="shv-oms-search-input" id="order-search-input" name="order_search_filter" autocomplete="new-password" placeholder="Tìm mã đơn hàng, mã vận đơn, tên khách, SKU..." />' +
        '</div>' +
      '</div>' +

      '<div class="shv-oms-toolbar-card">' +
        '<div class="shv-oms-actions-row">' +
          '<div class="shv-oms-actions-left" id="order-fulfillment-actions-container">' +
            '<div id="order-subtab-dynamic-buttons" style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">' +
              '<button type="button" class="shv-oms-btn shv-oms-btn-primary" onclick="openModalPrepareOrders()">' + SVG.box + '<span>Chuẩn bị hàng</span></button>' +
              '<button type="button" class="shv-oms-btn" onclick="printInstantOrders()">' + SVG.print + '<span>In đơn hoả tốc</span></button>' +
              '<button type="button" class="shv-oms-btn" onclick="openModalViewItems()">' + SVG.box + '<span>Xem hàng</span></button>' +
              '<button type="button" class="shv-oms-btn" onclick="openModalAssignPick()">' + SVG.box + '<span>Nhặt hàng</span></button>' +
            '</div>' +
          '</div>' +
          '<div class="shv-oms-actions-right">' +
            '<span class="shv-oms-selected-pill">Đã chọn: <strong id="selected-orders-count">0</strong> đơn</span>' +
            '<button type="button" class="shv-oms-btn" onclick="openModalOrderViewSettings()">' + SVG.gear + '<span>Cài đặt</span></button>' +
            '<button type="button" class="shv-oms-btn" id="btn-desktop-order-more" aria-label="Thêm thao tác" onclick="toggleMoreOrderMenu(event)">⋮</button>' +
            '<div class="floating-dropdown-menu" id="dropdown-more-order-menu">' +
              '<div class="floating-dropdown-item" onclick="triggerOrdersSync(this); return false;">Đồng bộ đơn mới</div>' +
              '<div class="floating-dropdown-item" onclick="if(window.OmiHubOrdersMobile && window.OmiHubOrdersMobile.syncTikTokOrders) window.OmiHubOrdersMobile.syncTikTokOrders(this); return false;">Đồng bộ TikTok Seller Center</div>' +
              '<div class="floating-dropdown-item" onclick="openModalThermalConfig()">In tem phụ QR</div>' +
              '<div class="floating-dropdown-item" onclick="exportOrdersCsv()">Xuất file Excel</div>' +
              '<div class="floating-dropdown-item" onclick="if(window.OmiHubOrderPeriodHistory && window.OmiHubOrderPeriodHistory.toggleArchivePanel) window.OmiHubOrderPeriodHistory.toggleArchivePanel();">Lưu trữ đơn &gt; 60 ngày</div>' +
              '<div class="floating-dropdown-item" onclick="switchMainView(\'view-recorder\', \'Video đóng hàng\')">Tra cứu video đóng gói</div>' +
            '</div>' +
          '</div>' +
        '</div>' +

        '<div class="shv-oms-filter-paging-row">' +
          '<div class="shv-oms-filter-left">' +
            '<div class="shv-oms-date-pair">' +
              '<input type="date" id="oms-filter-date-from" class="shv-oms-date-inp" aria-label="Từ ngày" />' +
              '<span style="color:#94a3b8;">–</span>' +
              '<input type="date" id="oms-filter-date-to" class="shv-oms-date-inp" aria-label="Đến ngày" />' +
            '</div>' +
            '<button type="button" class="shv-oms-btn shv-oms-btn-dark" onclick="openModalOrderFilter()">' + SVG.filter + '<span>Lọc</span></button>' +
            '<label class="shv-oms-btn" style="cursor:pointer;">' +
              '<input type="checkbox" id="cb-filter-instant" onchange="toggleFilterInstant(this.checked)" />' +
              '<span>Hoả tốc</span>' +
            '</label>' +
            '<div class="shv-oms-active-chips" id="shv-oms-active-chips"></div>' +
          '</div>' +
          '<div class="shv-oms-paging-right">' +
            '<div class="shv-oms-pager" id="shv-oms-pager"></div>' +
            '<select id="shv-oms-page-limit" class="shv-oms-select-compact" aria-label="Số đơn mỗi trang">' +
              '<option value="50">50 / trang</option>' +
              '<option value="100">100 / trang</option>' +
              '<option value="200" selected>200 / trang</option>' +
            '</select>' +
            '<select id="order-quick-sort-select" class="shv-oms-select-compact" aria-label="Sắp xếp đơn hàng">' +
              '<option value="updated_desc">Cập nhật mới -&gt; cũ</option>' +
              '<option value="created_desc">Đơn mới -&gt; cũ</option>' +
              '<option value="deadline_asc">Hạn giao gấp nhất</option>' +
              '<option value="amount_desc">Giá trị cao -&gt; thấp</option>' +
            '</select>' +
          '</div>' +
        '</div>' +
      '</div>' +

      '<div class="data-card shv-oms-table-card">' +
        '<table class="data-table shv-oms-table">' +
          '<thead>' +
            '<tr>' +
              '<th style="width:42px; text-align:center;"><input type="checkbox" id="cb-select-all-orders" onchange="toggleSelectAllOrders(this)" /></th>' +
              '<th style="width:31%;"><div class="shv-oms-th-items-wrap"><span>Mặt Hàng</span><input type="search" id="shv-oms-col-sku-search" class="shv-oms-col-sku-inp" placeholder="Tìm SKU..." aria-label="Tìm nhanh SKU trong trang" /></div></th>' +
              '<th style="width:18%;">Mã Đơn Hàng</th>' +
              '<th style="width:15%;">Doanh Thu</th>' +
              '<th style="width:14%;">Mã Vận Đơn</th>' +
              '<th style="width:11%; text-align:right;">Thời Gian</th>' +
              '<th style="width:11%;">Nguồn</th>' +
            '</tr>' +
          '</thead>' +
          '<tbody id="orders-table-tbody">' +
            '<tr id="empty-orders-row">' +
              '<td colspan="7" style="text-align:center; padding:44px 20px; color:#64748b;">' +
                '<div style="font-weight:700; font-size:14px; color:#0f172a;">Chưa có đơn hàng nào trong bộ lọc này</div>' +
                '<div style="font-size:12px; margin-top:4px; margin-bottom:14px;">Đơn hàng Shopee, TikTok Shop và Lazada được đồng bộ tự động từ hệ thống.</div>' +
                '<button type="button" class="btn btn-secondary" onclick="hydrateFromLiveApi()">Tải lại danh sách</button>' +
              '</td>' +
            '</tr>' +
            '<tr id="filter-empty-orders-row" style="display:none;">' +
              '<td colspan="7" style="text-align:center; padding:36px 20px; color:#64748b;">' +
                '<div style="font-weight:600; font-size:13px; color:#0f172a;">Không có đơn hàng khớp bộ lọc</div>' +
                '<div style="font-size:12px; margin-top:4px;">Hãy thử xóa bớt điều kiện lọc hoặc đổi trạng thái đơn.</div>' +
              '</td>' +
            '</tr>' +
          '</tbody>' +
        '</table>' +
      '</div>'
    );
  }

  function renderOrderRowHtml(order, idx, ctx) {
    var sn = String(order.order_sn || order.id || '').trim();
    var channel = String(order.channel || '').trim().toLowerCase();
    var oms = order.oms || null;
    var fin = order.finance_summary || null;
    var pick = order.pick_summary || null;
    var coreCls = ctx.coreCls;
    var mainStatusVi = (oms && oms.display_status_vi) || coreCls.warehouseLabel || '';
    var isExpress = (oms && oms.shipping_speed === 'EXPRESS') || coreCls.isExpress;
    var isPrinted = oms ? oms.label_state === 'PRINTED' : coreCls.hasLabelPdf;
    var printCount = oms ? Number(oms.print_count || 0) : Number(order.print_count || 0);
    var unprintedShipWarn = oms
      ? Boolean(oms.unprinted_shipping_warning)
      : (coreCls.mainStatus === 'dang-giao' && !isPrinted);

    var shopIdKey = order.shop_id != null ? String(order.shop_id).trim() : '';
    var shopName = (shopIdKey && ctx.shopMap.get(shopIdKey)) || order.shop_name || (shopIdKey ? ('Shop #' + shopIdKey) : 'Chưa rõ shop');
    var buyerName = String(order.buyer_username || order.buyer_name || '').trim();
    var sellerCenterUrl = (oms && oms.seller_center_url) || (channel === 'shopee'
      ? 'https://banhang.shopee.vn/portal/sale/order'
      : channel === 'tiktok'
        ? 'https://seller-vn.tiktok.com/order/detail?order_no=' + encodeURIComponent(sn)
        : channel === 'lazada'
          ? 'https://sellercenter.lazada.vn/apps/order/detail?tradeOrderId=' + encodeURIComponent(sn)
          : '#');

    var items = Array.isArray(order.items) ? order.items : [];
    var isExpanded = expandedOrders.has(sn);
    var visibleLimit = isExpanded ? items.length : 3;
    var visibleItems = items.slice(0, visibleLimit);
    var itemsHtml = visibleItems.map(function (it) {
      var rawTitle = String(it.item_name || ('Đơn #' + sn));
      var resolved = ctx.resolveItemName(it, rawTitle);
      var sku = String(it.sku || it.item_name || 'N/A');
      var qty = Number(it.quantity || 1);
      var price = Number(it.price ?? it.item_price ?? 0);
      var thumbHtml = typeof window.renderSafeOrderThumbHtml === 'function'
        ? window.renderSafeOrderThumbHtml(it.image_url, 18)
        : '';
      return (
        '<div class="shv-oms-item-row">' +
          '<div class="shv-oms-item-thumb">' + thumbHtml + '</div>' +
          '<div class="shv-oms-item-meta">' +
            '<div class="shv-oms-item-title" title="' + esc(resolved.marketplaceName || rawTitle) + '">' +
              (resolved.isWarehouseName ? '<span class="shv-wh-name-badge">Kho</span> ' : '') +
              esc(resolved.displayName || rawTitle) +
            '</div>' +
            '<div class="shv-oms-item-sku-line">' +
              '<span>SKU:</span>' +
              '<span class="shv-oms-item-sku-code" title="' + esc(sku) + '">' + esc(sku) + '</span>' +
              '<button type="button" class="shv-copy-btn" data-shv-copy="' + esc(sku) + '" data-shv-copy-label="SKU" title="Sao chép SKU">' + SVG.copy + '</button>' +
            '</div>' +
            '<div class="shv-oms-item-price-qty">' +
              '<span>' + fmtMoney(price) + '</span>' +
              '<span class="shv-oms-qty-badge' + (qty > 1 ? ' is-multi' : '') + '">&times; ' + esc(qty) + '</span>' +
            '</div>' +
          '</div>' +
        '</div>'
      );
    }).join('');
    if (items.length > 3) {
      itemsHtml +=
        '<button type="button" class="shv-oms-items-toggle-btn" data-oms-toggle-items="' + esc(sn) + '">' +
          (isExpanded ? 'Thu gọn sản phẩm' : ('Xem thêm ' + (items.length - 3) + ' mặt hàng')) +
        '</button>';
    }

    var pickState = pick ? pick.pick_state : 'UNASSIGNED';
    var pickLabel = pickState === 'COMPLETED' ? 'Đã nhặt xong' : pickState === 'PICKING' ? 'Đã chia nhặt' : 'Chưa chia nhặt';
    var pickCls = pickState === 'UNASSIGNED' ? 'is-pick-none' : 'is-pick-done';

    var payMethodLbl = (fin && fin.payment_method_label) || (ctx.pay && ctx.pay.label) || 'Chưa rõ';
    var buyerPaidVal = fin ? fin.buyer_paid_vnd : Number(order.total_amount ?? 0);
    var netIncomeVal = fin ? fin.net_income_vnd : null;
    var pureFeesVal = fin ? fin.pure_platform_fees_vnd : null;
    var feeRatePct = fin ? fin.fee_rate_pct : null;
    var isEstimated = fin && fin.settlement_status === 'ESTIMATED';
    var netMissing = netIncomeVal === null || netIncomeVal === undefined;
    var feeMissing = pureFeesVal === null || pureFeesVal === undefined;
    var feePayloadAttr = fin && fin.fee_breakdown ? esc(JSON.stringify({
      sn: sn,
      status: fin.settlement_status,
      buyerPaid: buyerPaidVal,
      netIncome: netIncomeVal,
      pureFees: pureFeesVal,
      breakdown: fin.fee_breakdown,
    })) : '';

    var trackingDisplay = coreCls.hasRealTracking
      ? '<div class="shv-copyable-line" style="font-family:monospace; font-size:11.5px; color:#334155; margin-top:2px;"><span>' + esc(order.tracking_number) + '</span><button type="button" class="shv-copy-btn" data-shv-copy="' + esc(order.tracking_number) + '" data-shv-copy-label="MVĐ">' + SVG.copy + '</button></div>'
      : '<div style="font-size:11px; color:#94a3b8; margin-top:2px;">Chưa có mã vận đơn</div>';

    var canArrange = oms ? oms.actions.can_arrange : coreCls.canPrepare;
    var canConfirmPacked = oms ? oms.actions.can_confirm_packed : (coreCls.mainStatus === 'cho-lay-hang' && coreCls.subStatus === 'da-xu-ly');
    var canPrint = oms ? oms.actions.can_print : (!coreCls.isIncomplete && coreCls.hasRealTracking && coreCls.mainStatus !== 'da-huy');

    var rowCtaHtml = '';
    if (canArrange) {
      rowCtaHtml = '<button type="button" class="shv-oms-row-cta" data-oms-action="prepare" data-ordersn="' + esc(sn) + '">Chuẩn bị hàng</button>';
    } else if (canConfirmPacked) {
      rowCtaHtml = '<button type="button" class="shv-oms-row-cta is-pack" data-oms-confirm-packed="' + esc(sn) + '" data-shopid="' + esc(shopIdKey) + '">Xác nhận đã đóng</button>';
    } else if (canPrint && !isPrinted) {
      rowCtaHtml = '<button type="button" class="shv-oms-row-cta" data-oms-action="print" data-ordersn="' + esc(sn) + '">In đơn hàng</button>';
    } else if (isPrinted) {
      rowCtaHtml = '<button type="button" class="shv-oms-row-cta shv-btn-preview-label" data-ordersn="' + esc(sn) + '" data-shopid="' + esc(shopIdKey) + '">Xem phiếu in</button>';
    }

    var createdMs = Number(order.created_at || 0);
    var createdObj = createdMs > 0 ? new Date(createdMs) : null;
    var createdStr = createdObj && !Number.isNaN(createdObj.getTime())
      ? createdObj.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Ho_Chi_Minh' }) + ' ' + createdObj.toLocaleDateString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' })
      : 'Chờ xác minh';
    var relAge = createdMs > 0 && typeof ctx.formatRelAge === 'function' ? ctx.formatRelAge(createdMs) : '';

    var deadlineHtml = '';
    if (order.ship_by_date && Number(order.ship_by_date) > 0 && window.OmiHubOrderRowEnhancements) {
      var dl = window.OmiHubOrderRowEnhancements.evaluateShipByDeadline(order, coreCls);
      if (dl && dl.hasDeadline) {
        deadlineHtml = '<div class="shv-oms-time-dl' + (dl.state === 'overdue' ? ' is-overdue' : '') + '">' + SVG.clock + ' ' + esc(dl.countdownLabel) + '</div>';
      }
    }

    var notePreview = order.internal_note
      ? '<div style="font-size:11px; color:#b45309; background:#fffbeb; border:1px solid #fde68a; border-radius:4px; padding:2px 6px; margin-top:4px;">' + esc(order.internal_note) + '</div>'
      : '';

    var warnTag = unprintedShipWarn && ctx.warnUnprinted
      ? '<span class="shv-oms-soft-tag is-express">Đang giao chưa in</span>'
      : '';

    return (
      '<td><div style="display:flex; flex-direction:column; align-items:center; gap:4px;">' +
        '<input type="checkbox" class="order-cb" data-ordersn="' + esc(sn) + '" onchange="if(typeof updateSelectedOrdersCount===\'function\') updateSelectedOrdersCount();" />' +
        '<span style="font-size:10.5px; color:#94a3b8; font-variant-numeric:tabular-nums;">' + (ctx.startRowNum + idx) + '</span>' +
      '</div></td>' +
      '<td><div class="shv-oms-item-list">' + (itemsHtml || '<span style="color:#94a3b8;">Chưa có dữ liệu sản phẩm</span>') + '</div></td>' +
      '<td>' +
        (isExpress ? '<div style="margin-bottom:3px;"><span class="shv-oms-soft-tag is-express">' + SVG.flame + ' Hoả tốc</span></div>' : '') +
        '<div>' +
          '<button type="button" class="shv-oms-sn-link" data-oms-action="detail" data-ordersn="' + esc(sn) + '">' + esc(sn || 'Chưa có mã') + '</button>' +
          (sn ? ' <button type="button" class="shv-copy-btn" data-shv-copy="' + esc(sn) + '" data-shv-copy-label="mã đơn">' + SVG.copy + '</button>' : '') +
        '</div>' +
        '<div class="shv-oms-tag-row">' +
          '<span class="shv-oms-soft-tag ' + (isPrinted ? 'is-printed' : 'is-unprinted') + '">' + (isPrinted ? ('Đã in' + (printCount > 1 ? ' (' + printCount + ')' : '')) : 'Chưa in') + '</span>' +
          '<span class="shv-oms-soft-tag ' + pickCls + '">' + esc(pickLabel) + '</span>' +
          warnTag +
        '</div>' +
        '<div class="shv-oms-row-icon-tools">' +
          '<button type="button" class="shv-oms-icon-btn" data-shv-note-order="' + esc(sn) + '" title="Ghi chú nội bộ">' + SVG.note + '<span>Ghi chú</span></button>' +
          '<button type="button" class="shv-oms-icon-btn" data-oms-action="detail" data-ordersn="' + esc(sn) + '" title="Thông tin khách hàng">' + SVG.user + '</button>' +
          (sellerCenterUrl !== '#' ? '<a class="shv-oms-icon-btn" href="' + esc(sellerCenterUrl) + '" target="_blank" rel="noopener noreferrer" title="Mở trên kênh bán">' + SVG.ext + '</a>' : '') +
        '</div>' +
        notePreview +
      '</td>' +
      '<td><div class="shv-oms-fin-stack">' +
        '<div class="shv-oms-fin-row"><span class="shv-oms-fin-lbl">' + esc(payMethodLbl) + '</span><span class="shv-oms-fin-buyer">' + fmtMoney(buyerPaidVal) + '</span></div>' +
        '<div class="shv-oms-fin-row"><span class="shv-oms-fin-lbl">' + SVG.wallet + (isEstimated ? '<span class="shv-oms-est-chip">Ước tính</span>' : '') + '</span><span class="shv-oms-fin-net' + (netMissing ? ' is-missing' : '') + '">' + (netMissing ? 'Chưa đối soát' : fmtMoney(netIncomeVal)) + '</span></div>' +
        '<div class="shv-oms-fin-row"><span class="shv-oms-fin-lbl">' + SVG.percent + (feeRatePct !== null && feeRatePct !== undefined ? ' ' + esc(feeRatePct) + '%' : '') + '</span>' +
          (feeMissing
            ? '<span class="shv-oms-fin-fee-btn is-missing">—</span>'
            : '<button type="button" class="shv-oms-fin-fee-btn" data-oms-fee-pop="' + feePayloadAttr + '">' + fmtMoney(pureFeesVal) + '</button>') +
        '</div>' +
      '</div></td>' +
      '<td>' +
        '<div class="shv-oms-carrier-name">' + esc(order.shipping_carrier || 'Chưa phân bổ ĐVVC') + '</div>' +
        trackingDisplay +
        (rowCtaHtml ? '<div>' + rowCtaHtml + '</div>' : '') +
      '</td>' +
      '<td>' +
        '<div class="shv-oms-time-main">' + esc(createdStr) + '</div>' +
        (relAge ? '<div class="shv-oms-time-rel">' + esc(relAge) + '</div>' : '') +
        deadlineHtml +
      '</td>' +
      '<td>' +
        '<div class="shv-oms-source-shop"><span class="shv-oms-ch-pill ' + esc(channel) + '">' + esc(channel || 'sàn') + '</span><span title="' + esc(shopName) + '" style="overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">' + esc(shopName) + '</span></div>' +
        '<div class="shv-oms-buyer-link">' + esc(buyerName || mainStatusVi || 'Khách TMĐT') + '</div>' +
      '</td>'
    );
  }

  function showFeePopover(anchorBtn, rawJson) {
    closeFeePopover();
    if (!rawJson) return;
    var parsed;
    try { parsed = JSON.parse(rawJson); } catch (_) { return; }
    var b = parsed.breakdown || {};
    var rows = [
      ['Phí cố định sàn', b.fixedFee],
      ['Phí dịch vụ / Freeship', b.serviceFee],
      ['Phí thanh toán', b.paymentFee],
      ['Phí tiếp thị liên kết', b.affiliateFee],
      ['Phí sàn khác', b.otherFees],
    ].filter(function (r) { return r[1] !== null && r[1] !== undefined && Number(r[1]) !== 0; });

    var pop = document.createElement('div');
    pop.id = 'shv-oms-fee-popover';
    pop.className = 'shv-oms-fee-popover';
    pop.innerHTML =
      '<div class="shv-oms-fee-pop-hdr">' +
        '<span>Chi tiết doanh thu #' + esc(parsed.sn) + '</span>' +
        '<button type="button" style="border:none; background:none; cursor:pointer; color:#64748b;" onclick="document.getElementById(\'shv-oms-fee-popover\')?.remove()">✕</button>' +
      '</div>' +
      '<div class="shv-oms-fee-pop-row"><span>Khách thanh toán</span><strong>' + fmtMoney(parsed.buyerPaid) + '</strong></div>' +
      (rows.length > 0
        ? '<div class="shv-oms-fee-pop-sep">' + rows.map(function (r) {
            return '<div class="shv-oms-fee-pop-row"><span>' + esc(r[0]) + '</span><span style="color:#dc2626;">' + fmtMoney(r[1]) + '</span></div>';
          }).join('') + '</div>'
        : '') +
      '<div class="shv-oms-fee-pop-row"><span>Tổng phí sàn thuần</span><strong style="color:#dc2626;">' + fmtMoney(parsed.pureFees) + '</strong></div>' +
      (b.shopVoucher !== null && b.shopVoucher !== undefined && Number(b.shopVoucher) !== 0
        ? '<div class="shv-oms-fee-pop-row"><span>Mã giảm giá shop (tách riêng)</span><span>' + fmtMoney(b.shopVoucher) + '</span></div>'
        : '') +
      '<div class="shv-oms-fee-pop-sep shv-oms-fee-pop-row"><strong>Thực nhận ròng</strong><strong style="color:#15803d;">' + fmtMoney(parsed.netIncome) + '</strong></div>';

    document.body.appendChild(pop);
    var rect = anchorBtn.getBoundingClientRect ? anchorBtn.getBoundingClientRect() : { left: 200, bottom: 200 };
    pop.style.left = Math.max(12, Math.min(window.innerWidth - 296, rect.left - 120)) + 'px';
    pop.style.top = Math.min(window.innerHeight - 260, rect.bottom + 6) + 'px';
  }

  function renderServerPager(meta) {
    var pagerEl = document.getElementById('shv-oms-pager');
    if (!pagerEl) return;
    var curPage = Number((meta && meta.page) || 1);
    var totalPages = Number((meta && meta.totalPages) || 1);
    if (!Number.isFinite(totalPages) || totalPages < 1) totalPages = 1;
    var hasPrev = curPage > 1;
    var hasNext = meta && typeof meta.hasNext === 'boolean' ? meta.hasNext : (curPage < totalPages);

    var buttons = [];
    buttons.push('<button type="button" class="shv-oms-page-btn" data-oms-page="' + (curPage - 1) + '"' + (hasPrev ? '' : ' disabled') + '>&lt;</button>');
    var startP = Math.max(1, curPage - 1);
    var endP = Math.min(totalPages, curPage + 1);
    for (var p = startP; p <= endP; p++) {
      buttons.push('<button type="button" class="shv-oms-page-btn' + (p === curPage ? ' active' : '') + '" data-oms-page="' + p + '">' + p + '</button>');
    }
    buttons.push('<button type="button" class="shv-oms-page-btn" data-oms-page="' + (curPage + 1) + '"' + (hasNext ? '' : ' disabled') + '>&gt;</button>');
    pagerEl.innerHTML = buttons.join('');
  }

  function applyBucketCounts(counts) {
    if (!counts || typeof counts !== 'object') return;
    var setText = function (id, val) {
      var el = document.getElementById(id);
      if (el && val !== undefined && val !== null) el.textContent = String(val);
    };
    setText('order-tab-cnt-all', counts.all);
    setText('order-tab-cnt-unpaid', counts.unpaid);
    setText('order-tab-cnt-shipping', counts.shipping);
    setText('order-tab-cnt-delivered', counts.delivered);
    setText('order-tab-cnt-completed', counts.completed);
    setText('order-tab-cnt-cancelled', counts.cancelled);
    setText('sub-cnt-unpaid', counts.subUnpaid);
    setText('sub-cnt-pending', counts.subPendingArrange);
    setText('sub-cnt-processed', counts.subProcessed);
    setText('sub-cnt-packed', counts.subPacked);

    var readyEl = document.getElementById('order-tab-cnt-ready');
    if (readyEl) {
      var rVal = Number(counts.readyToShip || 0);
      var eVal = Number(counts.expressReady || 0);
      readyEl.innerHTML = eVal > 0
        ? (String(rVal) + ' <span class="shv-oms-tab-exp">' + eVal + '</span>')
        : String(rVal);
    }
    var retPairEl = document.getElementById('shv-top-returns-pair');
    if (retPairEl) {
      retPairEl.textContent = '[ ' + Number(counts.returnsInTransit || 0) + ' | ' + Number(counts.returnsActionable || 0) + ' ]';
    }
  }

  function renderFilterChips(filters) {
    var box = document.getElementById('shv-oms-active-chips');
    if (!box) return;
    var f = filters || {};
    var chips = [];
    if (f.isInstant) chips.push({ key: 'instant', label: 'Hoả tốc' });
    if (f.channel && f.channel !== 'all') chips.push({ key: 'channel', label: 'Sàn: ' + f.channel });
    if (f.shippingType && f.shippingType !== 'all') chips.push({ key: 'shippingType', label: 'Vận chuyển: ' + f.shippingType });
    if (f.printState && f.printState !== 'all') chips.push({ key: 'printState', label: f.printState === 'unprinted' ? 'Chưa in phiếu' : 'Đã in phiếu' });
    if (f.skuFilter) chips.push({ key: 'skuFilter', label: 'SKU: ' + f.skuFilter });
    if (f.shopId && f.shopId !== 'all') chips.push({ key: 'shopId', label: 'Shop: ' + f.shopId });

    box.innerHTML = chips.map(function (c) {
      return '<span class="shv-oms-chip"><span>' + esc(c.label) + '</span><button type="button" class="shv-oms-chip-x" data-oms-clear-chip="' + esc(c.key) + '">&times;</button></span>';
    }).join('');
  }

  function bindDesktopEvents(host) {
    if (!host || host.__shvOmsDesktopBound) return;
    host.__shvOmsDesktopBound = true;

    host.addEventListener('click', function (ev) {
      var t = ev && ev.target;
      if (!t || typeof t.closest !== 'function') return;

      var feeBtn = t.closest('[data-oms-fee-pop]');
      if (feeBtn) {
        ev.stopPropagation();
        showFeePopover(feeBtn, feeBtn.getAttribute('data-oms-fee-pop'));
        return;
      }

      var mainTabBtn = t.closest('[data-main-tab]');
      if (mainTabBtn && window.OmiHubOrderPeriodHistory && typeof window.OmiHubOrderPeriodHistory.selectServerBucket === 'function') {
        var nextMainTab = mainTabBtn.getAttribute('data-main-tab') || 'all';
        setTimeout(function () {
          window.OmiHubOrderPeriodHistory.selectServerBucket(nextMainTab, window.currentOrderSubStatus || 'all');
        }, 0);
      }

      var subTabBtn = t.closest('.shv-oms-subtab-btn');
      if (subTabBtn && window.OmiHubOrderPeriodHistory && typeof window.OmiHubOrderPeriodHistory.selectServerBucket === 'function') {
        setTimeout(function () {
          window.OmiHubOrderPeriodHistory.selectServerBucket(window.currentOrderMainStatus || 'cho-lay-hang', window.currentOrderSubStatus || 'all');
        }, 0);
      }

      var omsActionBtn = t.closest('[data-oms-action]');
      if (omsActionBtn) {
        var omsAct = omsActionBtn.getAttribute('data-oms-action');
        var omsSn = omsActionBtn.getAttribute('data-ordersn') || '';
        if (omsAct === 'detail' && omsSn && typeof window.viewOrderDetail === 'function') {
          window.viewOrderDetail(omsSn);
        } else if (omsAct === 'prepare' && omsSn && typeof window.singlePrepareOrder === 'function') {
          window.singlePrepareOrder(omsSn, omsActionBtn);
        } else if (omsAct === 'print' && omsSn && typeof window.openSingleOrderPrint === 'function') {
          window.openSingleOrderPrint(omsSn);
        }
        return;
      }

      var toggleItemsBtn = t.closest('[data-oms-toggle-items]');
      if (toggleItemsBtn) {
        var snToggle = toggleItemsBtn.getAttribute('data-oms-toggle-items');
        if (snToggle) {
          if (expandedOrders.has(snToggle)) expandedOrders.delete(snToggle);
          else expandedOrders.add(snToggle);
          if (typeof window.renderOrdersTable === 'function' && window.__OMIHUB_LIVE_STATE__) {
            window.renderOrdersTable(window.__OMIHUB_LIVE_STATE__.orders || []);
          }
        }
        return;
      }

      var confirmPackBtn = t.closest('[data-oms-confirm-packed]');
      if (confirmPackBtn) {
        var snPack = confirmPackBtn.getAttribute('data-oms-confirm-packed');
        var shopPack = confirmPackBtn.getAttribute('data-shopid') || '';
        if (snPack) handleSingleConfirmPacked(snPack, shopPack, confirmPackBtn);
        return;
      }

      var pageBtn = t.closest('[data-oms-page]');
      if (pageBtn && !pageBtn.disabled) {
        var nextPage = Number(pageBtn.getAttribute('data-oms-page') || 1);
        if (window.OmiHubOrderPeriodHistory && typeof window.OmiHubOrderPeriodHistory.goToServerPage === 'function') {
          window.OmiHubOrderPeriodHistory.goToServerPage(nextPage);
        }
        return;
      }

      var clearChip = t.closest('[data-oms-clear-chip]');
      if (clearChip) {
        var key = clearChip.getAttribute('data-oms-clear-chip');
        if (key === 'instant') {
          var instCb = document.getElementById('cb-filter-instant');
          if (instCb) instCb.checked = false;
          if (typeof window.toggleFilterInstant === 'function') window.toggleFilterInstant(false);
        } else if (window.OmiHubOrderFulfillmentCore && typeof window.OmiHubOrderFulfillmentCore.setActiveAdvancedFilters === 'function') {
          var patch = {};
          patch[key] = key === 'skuFilter' ? '' : 'all';
          window.OmiHubOrderFulfillmentCore.setActiveAdvancedFilters(patch);
        }
      }
    });

    host.addEventListener('change', function (ev) {
      var t = ev && ev.target;
      if (!t) return;
      var pApi = window.OmiHubOrderPeriodHistory;
      if (t.id === 'shv-oms-page-limit' && pApi && typeof pApi.setServerLimit === 'function') {
        pApi.setServerLimit(Number(t.value || 200));
      } else if (t.id === 'order-quick-sort-select') {
        var sortVal = t.value || 'updated_desc';
        if (window.OmiHubOrderFulfillmentCore && typeof window.OmiHubOrderFulfillmentCore.setActiveAdvancedFilters === 'function') {
          window.OmiHubOrderFulfillmentCore.setActiveAdvancedFilters({ sortOrder: sortVal });
        }
        if (pApi && typeof pApi.applyServerFilters === 'function') {
          pApi.applyServerFilters({ sort: sortVal });
        }
      } else if (t.id === 'oms-filter-date-from' || t.id === 'oms-filter-date-to') {
        var dfEl = document.getElementById('oms-filter-date-from');
        var dtEl = document.getElementById('oms-filter-date-to');
        var dfVal = dfEl ? String(dfEl.value || '').trim() : '';
        var dtVal = dtEl ? String(dtEl.value || '').trim() : '';
        if (window.OmiHubOrderFulfillmentCore && typeof window.OmiHubOrderFulfillmentCore.setActiveAdvancedFilters === 'function') {
          window.OmiHubOrderFulfillmentCore.setActiveAdvancedFilters({
            createdDatePreset: (dfVal || dtVal) ? 'custom' : 'all',
            dateFrom: dfVal,
            dateTo: dtVal,
          });
        }
      }
    });

    host.addEventListener('input', function (ev) {
      var t = ev && ev.target;
      if (!t) return;
      if (t.id === 'order-search-input') {
        if (typeof window.filterOrderSearch === 'function') window.filterOrderSearch(t.value);
      } else if (t.id === 'shv-oms-col-sku-search') {
        if (window.OmiHubOrderFulfillmentCore && typeof window.OmiHubOrderFulfillmentCore.setActiveAdvancedFilters === 'function') {
          window.OmiHubOrderFulfillmentCore.setActiveAdvancedFilters({ skuFilter: t.value || '' });
        }
      }
    });

    if (!window.__shvOmsFeeOutsideBound && typeof document.addEventListener === 'function') {
      window.__shvOmsFeeOutsideBound = true;
      document.addEventListener('click', function (ev) {
        if (!ev || !ev.target || !ev.target.closest || !ev.target.closest('#shv-oms-fee-popover')) {
          closeFeePopover();
        }
      });
    }
  }

  async function handleSingleConfirmPacked(orderSn, shopId, btn) {
    var req = window.apiRequest || (window.omihubLiveApi && window.omihubLiveApi.request);
    if (!req || !orderSn) return;
    var prevText = btn ? btn.textContent : '';
    if (btn) { btn.disabled = true; btn.textContent = 'Đang xác nhận...'; }
    try {
      var res = await req('POST', '/api/v1/orders/batch-pack', {
        body: { codes: [orderSn], shopId: shopId || undefined },
      });
      if (res && res.ok && res.json && res.json.data && Number(res.json.data.packedCount || 0) > 0) {
        if (typeof window.showToast === 'function') window.showToast('Đã xác nhận đóng gói đơn #' + esc(orderSn), 'success');
        if (typeof window.hydrateFromLiveApi === 'function') await window.hydrateFromLiveApi();
      } else {
        var msg = (res && res.json && res.json.error && res.json.error.message) || 'Không thể xác nhận đóng gói.';
        if (typeof window.showToast === 'function') window.showToast(msg, 'warning');
      }
    } catch (err) {
      if (typeof window.showToast === 'function') window.showToast('Lỗi xác nhận đóng gói: ' + (err && err.message ? err.message : ''), 'error');
    } finally {
      if (btn && btn.isConnected) { btn.disabled = false; btn.textContent = prevText || 'Xác nhận đã đóng'; }
    }
  }

  function mount(hostEl) {
    var host = hostEl || document.getElementById('orders-desktop-workbench-host');
    if (!host) return null;
    if (!document.getElementById('orders-table-tbody')) {
      host.innerHTML = buildDesktopShellMarkup();
    }
    bindDesktopEvents(host);
    return host;
  }

  window.OmiHubOrdersDesktop = {
    mount: mount,
    renderOrderRowHtml: renderOrderRowHtml,
    renderServerPager: renderServerPager,
    applyBucketCounts: applyBucketCounts,
    renderFilterChips: renderFilterChips,
    closeFeePopover: closeFeePopover,
  };
})(window, document);
