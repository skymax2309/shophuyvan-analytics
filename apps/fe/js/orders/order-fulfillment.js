/**
 * =========================================================================
 * OMIHUB ERP - ORDER FULFILLMENT FEATURE MODULE (Diátaxis Modular Component)
 * File: analytics/apps/fe/js/orders/order-fulfillment.js
 * Responsibility: order-fulfillment-controller
 * Domain: order-fulfillment-logic
 * =========================================================================
 */

(function (window) {
  'use strict';

  // Feature State
  let currentWatermarkPlatform = 'Shopee';
  let currentWatermarkTemplate = 'mau-7';
  let isWatermarkEnabled = true;
  let isGroupSkuQuickView = false;
  let activeAdvancedFilters = {
    channel: 'all',
    carrier: 'all',
    videoStatus: 'all',
    itemQtyScope: 'all',
    deadlineScope: 'all',
    skuFilter: '',
    hourSlot: 'all',
  };

  function escapeHtml(str) {
    if (typeof str !== 'string') return String(str || '');
    return str
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function getApiRequester() {
    return window.apiRequest || (window.omihubLiveApi && window.omihubLiveApi.request) || null;
  }

  function notifyOrdersMobile(mode) {
    const webApp = window.OmiHubOrdersMobileWebApp;
    const api = (window.OmiHubOrderRouter && window.OmiHubOrderRouter.getActiveSurface && window.OmiHubOrderRouter.getActiveSurface() === 'mobile' && webApp)
      ? webApp
      : window.OmiHubOrdersMobile;
    if (!api) return;
    if (mode === 'auth' && typeof api.renderAuthNotice === 'function') {
      api.renderAuthNotice();
    } else if (typeof api.sync === 'function') {
      api.sync();
    }
  }

  function buildOrderShopNameMap() {
    const shopMap = new Map();
    const shops = window.__OMIHUB_LIVE_STATE__?.shops;
    if (Array.isArray(shops)) {
      shops.forEach(s => {
        const sid = s?.shop_id ?? s?.shopId;
        if (sid !== undefined && sid !== null && String(sid).trim() !== '') {
          shopMap.set(String(sid).trim(), s.shop_name || s.name || String(sid));
        }
      });
    }
    return shopMap;
  }

  function resolveOrderPresentation(order, shopMap) {
    const cls = classifyOrderDisplayState(order);
    const pay = formatOrderPaymentDisplay(order);
    const channel = order?.channel ? String(order.channel).trim().toLowerCase() : '';
    const shopIdKey = order?.shop_id != null ? String(order.shop_id).trim() : (order?.shopId != null ? String(order.shopId).trim() : '');
    const mapToUse = shopMap || buildOrderShopNameMap();
    const shopName = (shopIdKey && mapToUse.get(shopIdKey)) || order?.shop_name || (shopIdKey ? `Shop #${shopIdKey}` : 'Chưa rõ shop');
    const itemsArray = Array.isArray(order?.items) ? order.items : [];
    const calcItemsTotal = itemsArray.reduce((sum, it) => sum + (Number(it?.price ?? it?.item_price ?? 0) * Number(it?.quantity || 1)), 0);
    const rawOrderTotal = Number(order?.total_amount ?? 0);
    const effectiveTotal = rawOrderTotal > 0 ? rawOrderTotal : calcItemsTotal;
    const totalAmountHtml = (cls.isIncomplete && rawOrderTotal <= 0 && itemsArray.length === 0)
      ? `<div style="font-weight:700; font-size:12px; color:#b45309;">Chưa xác minh giá</div>`
      : (cls.isIncomplete && rawOrderTotal <= 0 && calcItemsTotal > 0)
      ? `<div style="font-weight:700; font-size:12px; color:#b45309;">0 đ <span style="font-size:10px; font-weight:600;">(SP: ${calcItemsTotal.toLocaleString('vi-VN')} đ)</span></div>`
      : `<div style="font-weight:700; font-size:12.5px; color:#0f172a;">${effectiveTotal.toLocaleString('vi-VN')} đ</div>`;
    const createdMs = Number(order?.created_at || 0);
    const isPendingSourceDate =
      createdMs <= 0 || String(order?.source_created_at_status || '') === 'PENDING_SOURCE_VERIFICATION';
    const createdDateObj = !isPendingSourceDate ? new Date(createdMs) : null;
    const isValidCreatedDate = Boolean(createdDateObj && !Number.isNaN(createdDateObj.getTime()));
    const createdDisplay = isValidCreatedDate
      ? `${createdDateObj.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Ho_Chi_Minh' })} - ${createdDateObj.toLocaleDateString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' })}`
      : 'Chờ xác minh ngày nguồn';
    const relAge = isValidCreatedDate ? formatRelativeOrderAge(createdMs) : '';
    return {
      cls,
      pay,
      channel,
      shopIdKey,
      shopName,
      itemsArray,
      calcItemsTotal,
      rawOrderTotal,
      effectiveTotal,
      totalAmountHtml,
      createdMs,
      createdDisplay,
      relAge,
    };
  }

  // 1. DYNAMIC TOOLBAR RENDERING BASED ON SUBSTATUS
  function renderOrderFulfillmentToolbar(subStatus) {
    const container = document.getElementById('order-subtab-dynamic-buttons');
    if (!container) return;

    if (subStatus === 'da-xu-ly') {
      container.innerHTML = `
        <button class="btn btn-primary" style="height:34px; padding:0 14px; font-size:12px; font-weight:700;" onclick="openModalPrintLabel()">
          In phiếu sàn
        </button>
        <button class="btn btn-outline" style="height:34px; padding:0 12px; font-size:12px;" onclick="openModalAssignPick()">
          Nhặt hàng
        </button>
        <button class="btn btn-outline" style="height:34px; padding:0 12px; font-size:12px;" onclick="openModalViewItems()">
          Xem hàng
        </button>
        <button class="btn btn-outline" style="height:34px; padding:0 12px; font-size:12px;" onclick="openDrawerBatchPacking()">
          Đóng gói hàng loạt
        </button>
        <button class="btn btn-outline" style="height:34px; padding:0 10px; font-size:12px;" onclick="openModalThermalConfig()">
          In QR
        </button>
        <button class="btn btn-outline" style="height:34px; padding:0 10px; font-size:12px;" onclick="openModalOrderViewSettings()">
          Cài đặt
        </button>
        <button class="btn btn-outline" style="height:34px; padding:0 10px; font-size:12px; font-weight:700;" onclick="toggleMoreOrderMenu(event)">
          ⋮
        </button>
      `;
    } else if (subStatus === 'da-dong-goi') {
      container.innerHTML = `
        <button class="btn btn-primary" style="height:34px; padding:0 14px; font-size:12px; font-weight:700;" onclick="window.OmiHubWarehouseOps ? window.OmiHubWarehouseOps.openCreateHandoverModal() : window.showToast('Module Kho Vận chưa sẵn sàng.')">
          Tạo phiếu giao
        </button>
        <button class="btn btn-outline" style="height:34px; padding:0 12px; font-size:12px;" onclick="openModalPrintLabel()">
          In lại phiếu
        </button>
        <button class="btn btn-outline" style="height:34px; padding:0 12px; font-size:12px;" onclick="openModalViewItems()">
          Xem hàng
        </button>
        <button class="btn btn-outline" style="height:34px; padding:0 12px; font-size:12px;" onclick="switchMainView('view-recorder', 'Tra Cứu Video Đóng Gói')">
          Xem video đóng gói
        </button>
        <button class="btn btn-outline" style="height:34px; padding:0 10px; font-size:12px;" onclick="openModalOrderViewSettings()">
          Cài đặt
        </button>
        <button class="btn btn-outline" style="height:34px; padding:0 10px; font-size:12px; font-weight:700;" onclick="toggleMoreOrderMenu(event)">
          ⋮
        </button>
      `;
    } else {
      // chua-xu-ly or cho-thanh-toan
      container.innerHTML = `
        <button class="btn btn-primary" style="height:34px; padding:0 12px; font-size:12px;" onclick="openModalPrepareOrders()">
          Chuẩn bị hàng
        </button>
        <button class="btn btn-outline" style="height:34px; padding:0 12px; font-size:12px;" onclick="printInstantOrders()">
          In đơn hoả tốc
        </button>
        <button class="btn btn-outline" style="height:34px; padding:0 12px; font-size:12px;" onclick="openModalViewItems()">
          Xem hàng
        </button>
        <button class="btn btn-outline" style="height:34px; padding:0 12px; font-size:12px;" onclick="openModalAssignPick()">
          Nhặt hàng
        </button>
        <button class="btn btn-outline" style="height:34px; padding:0 10px; font-size:12px;" onclick="openModalOrderViewSettings()">
          Cài đặt
        </button>
        <button class="btn btn-outline" style="height:34px; padding:0 10px; font-size:12px; font-weight:700;" onclick="toggleMoreOrderMenu(event)">
          ⋮
        </button>
      `;
    }
  }

  // 2. GET SELECTED ORDERS HELPER
  function getActiveOrdersPool() {
    const baseOrders = window.__OMIHUB_LIVE_STATE__?.orders || [];
    if (
      transientServerSearchState &&
      Array.isArray(transientServerSearchState.orders) &&
      transientServerSearchState.orders.length > 0
    ) {
      return mergeOrderRowsByKey(baseOrders, transientServerSearchState.orders);
    }
    return baseOrders;
  }

  function getSelectedOrders() {
    const orders = getActiveOrdersPool();
    const cbs = Array.from(document.querySelectorAll('.order-cb:checked, .shv-ord-mob-cb:checked'));
    const selectedSns = Array.from(new Set(
      cbs.map(cb =>
        (typeof cb?.getAttribute === 'function' ? (cb.getAttribute('data-ordersn') || cb.getAttribute('data-mob-ordersn')) : null) ||
        cb?.closest?.('tr')?.getAttribute?.('data-ordersn')
      ).filter(Boolean)
    ));
    return orders.filter(o => selectedSns.includes(o.order_sn));
  }

  // 3. ARRANGE SHIPMENT (ONE VERTICAL CRITICAL ACTION TO HONO CORE)
  async function singlePrepareOrder(orderId, btn) {
    if (btn) {
      btn.innerHTML = 'Đang gọi sàn...';
      btn.disabled = true;
    }
    try {
      const allOrders = window.__OMIHUB_LIVE_STATE__?.orders || [];
      const matchedOrder = allOrders.find(o => o.order_sn === orderId || o.id === orderId);

      if (!matchedOrder) {
        window.showToast(`Không tìm thấy đơn hàng #${escapeHtml(orderId)} trong dữ liệu phiên hiện tại.`);
        if (btn) { btn.innerHTML = 'Chuẩn bị'; btn.disabled = false; }
        return;
      }

      const shopId = matchedOrder.shop_id || matchedOrder.shopId;
      const channelId = matchedOrder.channel || matchedOrder.channelId;

      if (!shopId) {
        window.showToast(`Không tìm thấy Shop ID hợp lệ gắn với đơn hàng #${escapeHtml(orderId)}. Vui lòng kiểm tra liên kết Shop.`);
        if (btn) { btn.innerHTML = 'Chuẩn bị'; btn.disabled = false; }
        return;
      }

      // Strict Anti-Hardcode: NEVER default to 'shopee' or any vendor; fail closed
      if (!channelId) {
        window.showToast(`Không xác định được sàn TMĐT (Shopee/TikTok/Lazada) của đơn hàng #${escapeHtml(orderId)}. Hủy gọi sàn để tránh sai lệch.`);
        if (btn) { btn.innerHTML = 'Chuẩn bị'; btn.disabled = false; }
        return;
      }

      // Incomplete Order Guard: Block prepare when order lacks verified items, status, or Core price reconciliation
      const integrityCheck = isOrderIncomplete(matchedOrder);
      if (integrityCheck.incomplete) {
        window.showToast(`Đơn #${escapeHtml(orderId)} chưa đủ dữ liệu (${escapeHtml(integrityCheck.reason)}). Vui lòng đối soát trước khi chuẩn bị.`);
        if (btn) { btn.innerHTML = 'Cần đối soát'; btn.disabled = true; }
        return;
      }

      // Anti-Duplicate Booking Pre-check: Check if order already has genuine carrier tracking or transitioned beyond initial confirmation/package ID
      const matchedTracking = matchedOrder.tracking_number ? String(matchedOrder.tracking_number).trim() : '';
      const hasGenuineTracking = Boolean(matchedTracking && !/^OFG/i.test(matchedTracking));
      if (hasGenuineTracking) {
        window.showToast(`Đơn #${escapeHtml(orderId)} đã có MVĐ (${matchedTracking}). Không gọi sàn trùng lặp.`);
        if (btn) { btn.innerHTML = 'Đã chuẩn bị'; btn.disabled = true; }
        return;
      }
      const currentSt = String(matchedOrder.status || '').toUpperCase();
      const currentWh = String(matchedOrder.warehouse_status || '').toUpperCase();
      const isAlreadyPreparedWh = (
        currentWh === 'CHO_IN_DON' ||
        currentWh === 'DA_IN_DON' ||
        currentWh === 'DA_DONG_GOI' ||
        currentWh === 'LOGISTICS_PACKAGED' ||
        currentWh === 'CHO_GIAO_HANG' ||
        currentWh === 'DA_XU_LY' ||
        (currentWh === 'CHO_DONG_GOI' && currentSt === 'PROCESSED')
      );
      if (isAlreadyPreparedWh) {
        window.showToast(`Đơn #${escapeHtml(orderId)} đã ở trạng thái '${currentWh}' (đã qua bước chuẩn bị hàng).`);
        if (btn) { btn.innerHTML = 'Đã chuẩn bị'; btn.disabled = true; }
        return;
      }

      // Canonical Hono /api/v1/orders/arrange-shipment Contract
      const payload = {
        shopId: String(shopId),
        channelId: String(channelId),
        orderSns: [String(orderId)]
      };

      const fetchFn = getApiRequester();
      if (!fetchFn) {
        throw new Error('API Client OmiHub chưa được khởi tạo');
      }

      const res = await fetchFn('POST', '/api/v1/orders/arrange-shipment', {
        body: payload
      });

      if (res.ok && res.json?.data?.succeeded?.length > 0) {
        const succ = res.json.data.succeeded[0];

        // Fail-Closed R28-F02: Represent unknown carrier result or explicit NEEDS_RECONCILIATION without fake success toast
        const carrierResult = String(succ?.carrier || succ?.shippingCarrier || succ?.shipping_carrier || '').trim().toUpperCase();
        if (carrierResult === 'UNKNOWN' || succ?.status === 'NEEDS_RECONCILIATION') {
          window.showToast(`Kết quả từ sàn chưa xác định đơn vị vận chuyển (NEEDS_RECONCILIATION): Đơn #${escapeHtml(orderId)} cần đối soát.`);
          if (btn) {
            btn.innerHTML = 'Cần đối soát';
            btn.disabled = false;
          }
          return;
        }

        const genuineTracking = succ?.trackingNumber && String(succ.trackingNumber).trim();

        // Strict Anti-Mock: Reject empty tracking or placeholder MVD_OK
        if (!genuineTracking || genuineTracking === 'MVD_OK') {
          window.showToast(`Sàn chưa cấp mã vận đơn thật cho đơn #${escapeHtml(orderId)}. Yêu cầu đồng bộ lại.`);
          if (btn) { btn.innerHTML = 'Chuẩn bị'; btn.disabled = false; }
          return;
        }

        // Authoritative D1 Readback: Require exact match of shop_id, channel, order_sn, tracking_number, and warehouse_status transition
        let readbackSuccess = false;
        let readbackFailureReason = '';
        let verifiedD1Order = null;
        try {
          const verifyUrl = `/api/v1/orders?order_sn=${encodeURIComponent(orderId)}&shop_id=${encodeURIComponent(shopId)}&channel=${encodeURIComponent(channelId)}`;
          const verifyRes = await fetchFn('GET', verifyUrl);
          if (verifyRes.ok && Array.isArray(verifyRes.json?.data)) {
            const persisted = verifyRes.json.data.find(o => o.order_sn === orderId || o.id === orderId);
            const persistedTracking = persisted?.tracking_number ? String(persisted.tracking_number).trim() : '';
            const persistedShop = persisted?.shop_id ? String(persisted.shop_id).trim() : '';
            const persistedChannel = persisted?.channel ? String(persisted.channel).trim() : '';
            const validStatusTransitions = ['CHO_IN_DON', 'CHO_DONG_GOI', 'CHO_GIAO_HANG', 'DA_XU_LY'];

            if (!persisted) {
              readbackFailureReason = `Không tìm thấy đơn #${orderId} trong cơ sở dữ liệu hệ thống`;
            } else if (!persistedShop) {
              readbackFailureReason = `Hệ thống thiếu trường shop_id (cần đối soát lại)`;
            } else if (persistedShop !== String(shopId)) {
              readbackFailureReason = `Sai lệch Shop ID trong hệ thống (${persistedShop}) so với đơn chuẩn bị (${shopId})`;
            } else if (!persistedChannel) {
              readbackFailureReason = `Hệ thống thiếu trường channel (cần đối soát lại)`;
            } else if (persistedChannel !== String(channelId)) {
              readbackFailureReason = `Sai lệch Kênh sàn trong hệ thống (${persistedChannel}) so với đơn chuẩn bị (${channelId})`;
            } else if (!persisted.warehouse_status) {
              readbackFailureReason = `Hệ thống thiếu trường trạng thái kho (cần đối soát lại)`;
            } else if (!validStatusTransitions.includes(persisted.warehouse_status)) {
              readbackFailureReason = `Trạng thái kho chưa chuyển dịch hợp lệ (hiện tại: ${persisted.warehouse_status || 'chưa rõ'})`;
            } else if (!persistedTracking) {
              readbackFailureReason = `Hệ thống thiếu mã vận đơn (cần đối soát lại)`;
            } else if (persistedTracking !== genuineTracking) {
              readbackFailureReason = `MVĐ trong hệ thống (${persistedTracking || 'trống'}) không khớp với MVĐ sàn cấp (${genuineTracking})`;
            } else if (persistedTracking === genuineTracking) {
              readbackSuccess = true;
              verifiedD1Order = persisted;
            }
          } else {
            readbackFailureReason = 'Không nhận được dữ liệu hợp lệ khi đối soát hệ thống';
          }
        } catch (readErr) {
          console.warn('[Readback Notice]', readErr);
          readbackFailureReason = readErr.message || 'Lỗi kết nối khi đối soát hệ thống';
        }

        // Prevent false success toasts: if readback does not match exactly, fail closed
        if (!readbackSuccess) {
          window.showToast(`Không thể xác nhận chuẩn bị hàng: ${readbackFailureReason}.`);
          if (btn) {
            btn.innerHTML = 'Chuẩn bị';
            btn.disabled = false;
          }
          return;
        }

        // Synchronize authoritative D1 readback state into live session & re-render
        if (verifiedD1Order && matchedOrder) {
          Object.assign(matchedOrder, verifiedD1Order);
        }
        if (typeof window.hydrateFromLiveApi === 'function') {
          await window.hydrateFromLiveApi();
        } else {
          if (typeof renderOrdersTable === 'function' && Array.isArray(window.__OMIHUB_LIVE_STATE__?.orders)) {
            renderOrdersTable(window.__OMIHUB_LIVE_STATE__.orders);
          }
          if (typeof updateOrderTabCounters === 'function' && Array.isArray(window.__OMIHUB_LIVE_STATE__?.orders)) {
            updateOrderTabCounters(window.__OMIHUB_LIVE_STATE__.orders);
          }
          if (typeof window.applyOrderFilters === 'function') {
            window.applyOrderFilters();
          }
        }

        window.showToast(`Chuẩn bị hàng thành công. Mã vận đơn: ${genuineTracking}`);
        if (btn) {
          btn.innerHTML = 'Đã chuẩn bị';
          btn.disabled = true;
        }
      } else {
        const failedItem = res.json?.data?.failed?.[0];
        const failStatus = failedItem?.status || '';
        const failCarrier = String(failedItem?.carrier || failedItem?.shippingCarrier || '').trim().toUpperCase();
        if (failStatus === 'NEEDS_RECONCILIATION' || failCarrier === 'UNKNOWN') {
          window.showToast(`Kết quả từ sàn chưa xác định đơn vị vận chuyển (NEEDS_RECONCILIATION): Đơn #${escapeHtml(orderId)} cần đối soát.`);
          if (btn) {
            btn.innerHTML = 'Cần đối soát';
            btn.disabled = false;
          }
          return;
        }
        const errMsg = failedItem?.reason || (typeof res.json?.error === 'object' ? (res.json?.error?.message || res.json?.error?.code) : res.json?.error) || 'Sàn từ chối cấp mã vận đơn.';
        window.showToast(`Không thể chuẩn bị hàng: ${errMsg}`);
        if (btn) {
          btn.innerHTML = 'Chuẩn bị';
          btn.disabled = false;
        }
      }
    } catch (err) {
      // Reconcile timeout or network drop with read-only D1 check before blind retry
      try {
        const fetchFn = getApiRequester();
        const allOrders = window.__OMIHUB_LIVE_STATE__?.orders || [];
        const matchedOrder = allOrders.find(o => o.order_sn === orderId || o.id === orderId);
        const sId = matchedOrder?.shop_id || matchedOrder?.shopId;
        const cId = matchedOrder?.channel || matchedOrder?.channelId;
        if (fetchFn && sId && cId) {
          const recUrl = `/api/v1/orders?shop_id=${encodeURIComponent(sId)}&channel=${encodeURIComponent(cId)}&order_sn=${encodeURIComponent(orderId)}`;
          const recRes = await fetchFn('GET', recUrl);
          if (recRes.ok && Array.isArray(recRes.json?.data)) {
            const recOrder = recRes.json.data.find(o => o.order_sn === orderId || o.id === orderId);
            const recShop = recOrder?.shop_id ? String(recOrder.shop_id).trim() : '';
            const recChannel = recOrder?.channel ? String(recOrder.channel).trim() : '';
            const recWh = recOrder?.warehouse_status ? String(recOrder.warehouse_status).trim() : '';
            const recTracking = recOrder?.tracking_number ? String(recOrder.tracking_number).trim() : '';
            if (recOrder && recShop === String(sId) && recChannel === String(cId) && ['CHO_IN_DON', 'CHO_DONG_GOI', 'CHO_GIAO_HANG', 'DA_XU_LY'].includes(recWh) && recTracking && !/^OFG/i.test(recTracking)) {
              window.showToast(`Đã ghi nhận mã vận đơn ${recTracking}`);
              if (typeof window.hydrateFromLiveApi === 'function') await window.hydrateFromLiveApi();
              if (btn) { btn.innerHTML = 'Đã chuẩn bị'; btn.disabled = true; }
              return;
            }
          }
        }
      } catch (_recErr) {
        // Fall through to display error toast
      }
      window.showToast('Lỗi kết nối khi chuẩn bị hàng: ' + err.message);
      if (btn) {
        btn.innerHTML = 'Chuẩn bị';
        btn.disabled = false;
      }
    }
  }

  // 4. CONTROLLED BATCH PREPARATION (DELEGATED TO OMIHUB WAREHOUSE OPS MULTI-GROUP ENGINE)
  function confirmBatchPrepareOrders() {
    const selected = getSelectedOrders();
    if (window.OmiHubWarehouseOps && typeof window.OmiHubWarehouseOps.confirmBatchPrepareOrders === 'function') {
      return window.OmiHubWarehouseOps.confirmBatchPrepareOrders(selected);
    }
    window.closeModal('modal-prepare-orders');
    if (selected.length === 0) {
      window.showToast('Vui lòng chọn ít nhất 1 đơn hàng để chuẩn bị.');
      return;
    }
    singlePrepareOrder(selected[0].order_sn, null);
  }

  // 5. PRINT SHIPPING LABELS (CONNECTED TO OMIHUB CLOUD CORE & R2)
  function printInstantOrders() {
    const instantRows = Array.from(document.querySelectorAll('tr[data-isexpress="true"]'));
    openModalPrintLabel();
    const summaryEl = document.getElementById('print-modal-summary-box');
    if (instantRows.length === 0) {
      if (summaryEl) {
        summaryEl.innerHTML = 'Hiện tại không có đơn hàng hỏa tốc nào trong danh sách đang hiển thị (0 đơn hỏa tốc).';
      }
      window.showToast('Hiện tại không có đơn hàng hỏa tốc trong danh sách.');
      return;
    }
    window.showToast(`Đang chuẩn bị in ${instantRows.length} đơn hỏa tốc...`);
  }

  let currentPrintFilterTab = 'unprinted';

  function filterSelectedOrdersForPrint(selected, tab) {
    const pm = window.OmiHubPrintManager;
    const isPrintedFn = (o) => (pm && typeof pm.hasOrderPrinted === 'function')
      ? pm.hasOrderPrinted(o)
      : Boolean(o && (o.printed_at || Number(o.print_count || 0) > 0 || (o.label_r2_key && String(o.label_r2_key).trim())));
    if (tab === 'unprinted') {
      return selected.filter((o) => !isOrderIncomplete(o).incomplete && !isPrintedFn(o));
    }
    if (tab === 'printed') {
      return selected.filter((o) => !isOrderIncomplete(o).incomplete && isPrintedFn(o));
    }
    return selected.filter((o) => !isOrderIncomplete(o).incomplete);
  }

  function refreshPrintModalSummary() {
    const selected = getSelectedOrders();
    const count = selected.length;
    const incompleteSelected = selected.filter(o => isOrderIncomplete(o).incomplete);
    const printableList = filterSelectedOrdersForPrint(selected, currentPrintFilterTab);
    const pm = window.OmiHubPrintManager;
    const filteredList = (pm && typeof pm.renderPrintModalTree === 'function')
      ? pm.renderPrintModalTree(selected, currentPrintFilterTab, printableList).activeOrders
      : printableList;
    const printableCount = filteredList.length;
    const countEl = document.getElementById('print-selected-count');
    const willPrintEl = document.getElementById('print-will-print-count');
    const summaryEl = document.getElementById('print-modal-summary-box');
    if (countEl) countEl.innerText = count;
    if (willPrintEl) willPrintEl.innerText = printableCount;
    const scopeSummary = getPartialPageSelectionSummary();
    const partialScopeNote = (scopeSummary && count > 0)
      ? `<div style="margin-top:6px; font-size:11.5px; color:#92400e;">Phạm vi chọn: chỉ trong <strong>${scopeSummary.loadedCount}${scopeSummary.totalServer !== null ? '/' + scopeSummary.totalServer : '+'}</strong> đơn đã tải.</div>`
      : '';
    if (summaryEl) {
      if (count === 0) {
        summaryEl.innerHTML = 'Chưa có đơn hàng nào được chọn. Hãy chọn ít nhất 1 đơn hàng để in phiếu.';
      } else if (incompleteSelected.length > 0) {
        summaryEl.innerHTML = `Có <strong>${incompleteSelected.length}</strong>/${count} đơn chưa đủ dữ liệu sẽ bị bỏ qua. Đủ điều kiện in: <strong>${printableCount}</strong> đơn.${partialScopeNote}`;
      } else if (printableCount === 0 && currentPrintFilterTab === 'unprinted') {
        summaryEl.innerHTML = `Cả <strong>${count}</strong> đơn đã chọn đều đã in hoặc chưa tick ĐVVC. Chọn tab <strong>Đã in</strong> / <strong>Tất cả</strong> hoặc bấm <strong>In lại</strong>.${partialScopeNote}`;
      } else {
        summaryEl.innerHTML = `Đã chọn <strong>${count}</strong> đơn — Gộp chung <strong>${printableCount}</strong> phiếu A6 vào 1 file PDF &amp; lưu trữ đám mây.${partialScopeNote}`;
      }
    }
  }

  function openModalPrintLabel() {
    if (!document.getElementById('modal-print-shipping-label')) {
      mountOrderFulfillmentModals();
    }
    if (window.OmiHubPrintManager && typeof window.OmiHubPrintManager.resetModalGroupSelection === 'function') {
      window.OmiHubPrintManager.resetModalGroupSelection();
    }
    const noteEl = document.getElementById('print-batch-note-input');
    if (noteEl) noteEl.value = '';
    switchPrintFilterTab(currentPrintFilterTab || 'unprinted');
    window.openModal('modal-print-shipping-label');
  }

  // 5B. EXPORT ORDERS CSV & ADVANCED FILTER MODAL
  let exportOrdersCsvInFlight = null;

  function csvCell(val) {
    const str = val == null ? '' : String(val);
    return `"${str.replace(/"/g, '""')}"`;
  }

  function finalizeOrdersCsvExport() {
    const selected = getSelectedOrders();
    const allOrders = (window.__OMIHUB_LIVE_STATE__?.orders || []).filter(o => !/^(SHP_|LZD_|TTS_)\d+$/.test(o.order_sn || ''));
    const sourceOrders = selected.length > 0 ? selected : allOrders;
    const headers = [
      'order_sn',
      'shop_id',
      'channel',
      'status',
      'warehouse_status',
      'tracking_number',
      'package_number',
      'shipping_carrier',
      'payment_method',
      'payment_status',
      'total_amount',
      'buyer_username',
      'pack_proof_video_key'
    ];
    const lines = [headers.join(',')];
    sourceOrders.forEach(o => {
      const cls = classifyOrderDisplayState(o);
      const pay = formatOrderPaymentDisplay(o);
      lines.push([
        o.order_sn || o.id || '',
        o.shop_id || o.shopId || '',
        o.channel || o.channelId || '',
        o.status || '',
        o.warehouse_status || '',
        cls.hasRealTracking ? cls.tracking : '',
        cls.packageNumber || '',
        o.shipping_carrier || '',
        pay.status === 'UNKNOWN' ? '' : pay.label,
        o.payment_status || pay.status,
        o.total_amount ?? 0,
        o.buyer_username || '',
        o.pack_proof_video_key || ''
      ].map(csvCell).join(','));
    });
    const csvContent = '\uFEFF' + lines.join('\r\n');
    const filename = 'omihub-orders-' + new Date().toISOString().slice(0, 10) + '.csv';
    window.__OMIHUB_LAST_CSV_EXPORT__ = {
      filename,
      rowCount: sourceOrders.length,
      csvContent,
      exportedAt: new Date().toISOString()
    };
    try {
      if (typeof Blob !== 'undefined' && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
        const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.setAttribute('href', url);
        link.setAttribute('download', filename);
        if (link.style) link.style.display = 'none';
        if (document.body && typeof document.body.appendChild === 'function') {
          document.body.appendChild(link);
          if (typeof link.click === 'function') link.click();
          if (typeof link.remove === 'function') link.remove();
        }
        setTimeout(() => {
          if (typeof URL.revokeObjectURL === 'function') URL.revokeObjectURL(url);
        }, 1000);
      }
    } catch (_dlErr) {
      // Safe fallback in headless or non-DOM test contexts
    }
    window.showToast(`Đã xuất ${sourceOrders.length} đơn hàng ra file CSV (${filename})`);
    return window.__OMIHUB_LAST_CSV_EXPORT__;
  }

  function openModalPrepareOrders() {
    syncSelectionScopeTransparency();
    if (typeof window.openModal === 'function') {
      window.openModal('modal-prepare-orders');
    }
  }

  function exportOrdersCsv() {
    const selected = getSelectedOrders();
    const periodApi = window.OmiHubOrderPeriodHistory;
    if (
      selected.length === 0 &&
      periodApi &&
      typeof periodApi.hasMorePages === 'function' &&
      periodApi.hasMorePages() &&
      typeof periodApi.ensureAllLoaded === 'function'
    ) {
      if (exportOrdersCsvInFlight) return exportOrdersCsvInFlight;
      if (typeof window.showToast === 'function') {
        window.showToast('Đang tải đủ dữ liệu các trang còn lại trước khi xuất CSV...');
      }
      exportOrdersCsvInFlight = Promise.resolve(periodApi.ensureAllLoaded({ maxPages: 500, reason: 'export_csv' }))
        .then(() => {
          if (typeof periodApi.hasMorePages === 'function' && periodApi.hasMorePages()) {
            const loaded = (window.__OMIHUB_LIVE_STATE__?.orders || []).length;
            if (typeof window.showToast === 'function') {
              window.showToast(`Chưa thể tải đủ toàn bộ đơn để xuất CSV (mới tải ${loaded} đơn). Vui lòng thu hẹp bộ lọc tháng rồi thử lại.`);
            }
            return null;
          }
          return finalizeOrdersCsvExport();
        })
        .finally(() => {
          exportOrdersCsvInFlight = null;
        });
      return exportOrdersCsvInFlight;
    }
    return finalizeOrdersCsvExport();
  }

  function openModalOrderViewSettings() {
    const enh = window.OmiHubOrderRowEnhancements;
    if (enh && typeof enh.openViewSettingsModal === 'function') {
      enh.openViewSettingsModal();
    } else {
      openModalThermalConfig();
    }
  }

  function openModalOrderFilter() {
    if (!document.getElementById('modal-order-advanced-filter')) {
      mountOrderFulfillmentModals();
    }
    const enh = window.OmiHubOrderRowEnhancements;
    if (enh && typeof enh.enhanceAdvancedFilterModal === 'function') {
      enh.enhanceAdvancedFilterModal(() => activeAdvancedFilters, (next) => { activeAdvancedFilters = { ...activeAdvancedFilters, ...next }; });
    }
    const chEl = document.getElementById('adv-filter-channel');
    const crEl = document.getElementById('adv-filter-carrier');
    const vdEl = document.getElementById('adv-filter-video');
    const qtyEl = document.getElementById('adv-filter-item-qty');
    const dlEl = document.getElementById('adv-filter-deadline');
    const skuEl = document.getElementById('adv-filter-sku');
    const hrEl = document.getElementById('adv-filter-hour-slot');
    if (chEl) chEl.value = activeAdvancedFilters.channel || 'all';
    if (crEl) crEl.value = activeAdvancedFilters.carrier || 'all';
    if (vdEl) vdEl.value = activeAdvancedFilters.videoStatus || 'all';
    if (qtyEl) qtyEl.value = activeAdvancedFilters.itemQtyScope || 'all';
    if (dlEl) dlEl.value = activeAdvancedFilters.deadlineScope || 'all';
    if (skuEl) skuEl.value = activeAdvancedFilters.skuFilter || '';
    if (hrEl) hrEl.value = activeAdvancedFilters.hourSlot || 'all';
    window.openModal('modal-order-advanced-filter');
  }

  function applyOrderAdvancedFilter() {
    const chEl = document.getElementById('adv-filter-channel');
    const crEl = document.getElementById('adv-filter-carrier');
    const vdEl = document.getElementById('adv-filter-video');
    const qtyEl = document.getElementById('adv-filter-item-qty');
    const dlEl = document.getElementById('adv-filter-deadline');
    const skuEl = document.getElementById('adv-filter-sku');
    const hrEl = document.getElementById('adv-filter-hour-slot');
    const baseFilters = {
      channel: chEl ? chEl.value : 'all',
      carrier: crEl ? crEl.value : 'all',
      videoStatus: vdEl ? vdEl.value : 'all',
      itemQtyScope: qtyEl ? qtyEl.value : 'all',
      deadlineScope: dlEl ? dlEl.value : 'all',
      skuFilter: skuEl ? String(skuEl.value || '').trim() : '',
      hourSlot: hrEl ? hrEl.value : 'all',
    };
    const enh = window.OmiHubOrderRowEnhancements;
    const prevSort = activeAdvancedFilters.sortOrder || 'newest';
    activeAdvancedFilters = (enh && typeof enh.collectFilterModalInputs === 'function')
      ? enh.collectFilterModalInputs(baseFilters)
      : baseFilters;
    const qsEl = document.getElementById('order-quick-sort-select');
    if (qsEl) qsEl.value = activeAdvancedFilters.sortOrder || 'newest';
    window.closeModal('modal-order-advanced-filter');
    if ((activeAdvancedFilters.sortOrder || 'newest') !== prevSort && typeof window.renderOrdersTable === 'function') {
      window.renderOrdersTable(getActiveOrdersPool());
    } else {
      applyOrderFilters();
    }
    window.showToast('Đã áp dụng bộ lọc đơn hàng nâng cao.');
  }

  function resetOrderAdvancedFilter() {
    const prevSort = activeAdvancedFilters.sortOrder || 'newest';
    activeAdvancedFilters = {
      channel: 'all',
      carrier: 'all',
      videoStatus: 'all',
      itemQtyScope: 'all',
      deadlineScope: 'all',
      skuFilter: '',
      hourSlot: 'all',
      shippingType: 'all',
      printState: 'all',
      createdDatePreset: 'all',
      dateFrom: '',
      dateTo: '',
      lineCountMin: '',
      lineCountMax: '',
      totalQtyMin: '',
      totalQtyMax: '',
      pickState: 'all',
      packedState: 'all',
      handoverState: 'all',
      noteState: 'all',
      preOrderState: 'all',
      sortOrder: 'newest',
    };
    const chEl = document.getElementById('adv-filter-channel');
    const crEl = document.getElementById('adv-filter-carrier');
    const vdEl = document.getElementById('adv-filter-video');
    const qtyEl = document.getElementById('adv-filter-item-qty');
    const dlEl = document.getElementById('adv-filter-deadline');
    const skuEl = document.getElementById('adv-filter-sku');
    const hrEl = document.getElementById('adv-filter-hour-slot');
    if (chEl) chEl.value = 'all';
    if (crEl) crEl.value = 'all';
    if (vdEl) vdEl.value = 'all';
    if (qtyEl) qtyEl.value = 'all';
    if (dlEl) dlEl.value = 'all';
    if (skuEl) skuEl.value = '';
    if (hrEl) hrEl.value = 'all';
    const enh = window.OmiHubOrderRowEnhancements;
    if (enh && typeof enh.syncFilterModalInputs === 'function') enh.syncFilterModalInputs(activeAdvancedFilters);
    const qsEl = document.getElementById('order-quick-sort-select');
    if (qsEl) qsEl.value = 'newest';
    if (prevSort !== 'newest' && typeof window.renderOrdersTable === 'function') {
      window.renderOrdersTable(getActiveOrdersPool());
    } else {
      applyOrderFilters();
    }
    window.showToast('Đã đặt lại bộ lọc đơn hàng.');
  }

  function switchPrintFilterTab(tab) {
    currentPrintFilterTab = tab || 'unprinted';
    document.querySelectorAll('#modal-print-shipping-label .feature-tab-btn').forEach(b => b.classList.remove('active'));
    const btn = document.getElementById('print-tab-' + currentPrintFilterTab);
    if (btn) btn.classList.add('active');
    refreshPrintModalSummary();
  }

  function executePrintShippingLabels(isReprint) {
    const selected = getSelectedOrders();
    if (selected.length === 0) {
      window.closeModal('modal-print-shipping-label');
      window.showToast('Không có đơn hàng nào được chọn để in.');
      return;
    }
    const pm = window.OmiHubPrintManager;
    const tabForRun = isReprint ? 'all' : currentPrintFilterTab;
    const basePrintable = filterSelectedOrdersForPrint(selected, tabForRun);
    const printable = (pm && typeof pm.getModalCheckedPrintableOrders === 'function')
      ? pm.getModalCheckedPrintableOrders(basePrintable)
      : basePrintable;
    const noteEl = document.getElementById('print-batch-note-input');
    const noteText = noteEl ? String(noteEl.value || '').trim() : '';
    window.closeModal('modal-print-shipping-label');
    if (printable.length === 0) {
      window.showToast(
        basePrintable.length > 0
          ? 'Vui lòng chọn ít nhất 1 đơn vị vận chuyển muốn in.'
          : currentPrintFilterTab === 'unprinted'
            ? 'Các đơn đã chọn đều đã in trước đó. Hãy bấm "In lại" hoặc chuyển tab "Tất cả".'
            : 'Không có đơn hàng đủ dữ liệu để in phiếu.'
      );
      return;
    }
    if (pm && typeof pm.executeBatchPrint === 'function') {
      pm.executeBatchPrint(printable, { isReprint: Boolean(isReprint), note: noteText || undefined });
    } else {
      window.showToast('Module in phiếu A6 chưa sẵn sàng. Vui lòng tải lại trang.');
    }
  }

  // 6. WATERMARK DRAWER CONTROLLER
  function openDrawerWatermark() {
    const drawer = document.getElementById('drawer-edit-watermark');
    if (drawer) {
      drawer.classList.add('active');
      updateWatermarkPreview();
    }
  }

  function closeDrawerWatermark() {
    const drawer = document.getElementById('drawer-edit-watermark');
    if (drawer) drawer.classList.remove('active');
  }

  function switchWatermarkPlatform(platform) {
    currentWatermarkPlatform = platform;
    document.querySelectorAll('#drawer-edit-watermark .feature-tab-btn').forEach(btn => {
      btn.classList.remove('active');
      if (btn.innerText.trim().toLowerCase() === platform.toLowerCase()) {
        btn.classList.add('active');
      }
    });
    const titleEl = document.getElementById('watermark-preview-platform-title');
    if (titleEl) {
      titleEl.innerText = platform;
    }
    updateWatermarkPreview();
  }

  function selectWatermarkTemplate(tmpl) {
    currentWatermarkTemplate = tmpl;
    updateWatermarkPreview();
  }

  function toggleWatermarkActive() {
    isWatermarkEnabled = !isWatermarkEnabled;
    const btn = document.getElementById('btn-watermark-status-toggle');
    if (btn) {
      btn.innerText = isWatermarkEnabled ? 'Đang bật' : 'Đang tắt';
      btn.style.background = isWatermarkEnabled ? '#2563eb' : '#94a3b8';
    }
    updateWatermarkPreview();
  }

  function updateWatermarkPreview() {
    const message = document.getElementById('watermark-input-message')?.value || '';
    const hotline = document.getElementById('watermark-input-hotline')?.value || '';
    const previewBox = document.getElementById('watermark-live-preview-box');
    const footerHotline = document.getElementById('watermark-preview-hotline-footer');
    if (footerHotline) {
      footerHotline.innerText = hotline ? `Hotline khiếu nại & đổi trả sản phẩm: ${hotline}` : 'Hotline khiếu nại & đổi trả sản phẩm: Chưa thiết lập';
    }
    if (!previewBox) return;

    if (!isWatermarkEnabled) {
      previewBox.innerHTML = `
        <div style="text-align:center; padding:40px 10px; color:#94a3b8; font-size:12px;">
          (Watermark đang tắt - Phiếu gửi A6 sẽ không in dập watermark)
        </div>
      `;
      return;
    }

    const platformLabel = escapeHtml(currentWatermarkPlatform || 'TMĐT');
    const templateLabel = escapeHtml(currentWatermarkTemplate || 'Mẫu chuẩn');

    previewBox.innerHTML = `
      <div style="border:2px dashed #0284c7; padding:8px; border-radius:6px; background:#f0f9ff;">
        <div style="font-weight:800; font-size:11px; color:#0369a1; text-transform:uppercase;">[${platformLabel} - ${templateLabel}]</div>
        ${message ? `<div style="font-size:11px; font-weight:700; color:#0f172a; margin-top:4px;">${escapeHtml(message)}</div>` : '<div style="font-size:11px; color:#94a3b8; font-style:italic; margin-top:4px;">(Chưa có lời nhắn)</div>'}
        ${hotline ? `<div style="font-size:10.5px; color:#dc2626; font-weight:700; margin-top:2px;">Hotline: ${escapeHtml(hotline)}</div>` : ''}
      </div>
    `;
  }

  // 7. PICKING ASSIGNMENT MODAL
  function openModalAssignPick() {
    const selected = getSelectedOrders();
    const countEl = document.getElementById('pick-selected-count');
    if (countEl) countEl.innerText = selected.length;
    syncSelectionScopeTransparency();
    window.openModal('modal-assign-picking');
  }

  function savePickAssignment() {
    if (window.OmiHubWarehouseOps && typeof window.OmiHubWarehouseOps.submitPickAssignment === 'function') {
      window.OmiHubWarehouseOps.submitPickAssignment();
    } else {
      window.closeModal('modal-assign-picking');
      window.showToast('Module Nhặt hàng chưa sẵn sàng. Vui lòng tải lại trang.');
    }
  }

  // 8. QUICK VIEW ITEMS MODAL (TRUTHFUL RENDERING - ZERO FAKE DATA)
  function openModalViewItems() {
    const selected = getSelectedOrders();
    const all = window.__OMIHUB_LIVE_STATE__?.orders || [];
    const targetOrders = selected.length > 0 ? selected : all;
    renderItemsInQuickView(targetOrders, isGroupSkuQuickView);
    window.openModal('modal-view-items');
  }

  function openDrawerOrderItems() {
    openModalViewItems();
  }

  const orderFinanceCache = new Map();

  function formatFinanceSignedVnd(val) {
    if (val === null || val === undefined || Number.isNaN(Number(val))) return '—';
    const n = Number(val);
    if (n === 0) return '0 ₫';
    if (n > 0) return '+' + n.toLocaleString('vi-VN') + ' ₫';
    return '-' + Math.abs(n).toLocaleString('vi-VN') + ' ₫';
  }

  function formatFinanceVnd(val) {
    if (val === null || val === undefined || Number.isNaN(Number(val))) return '—';
    return Number(val).toLocaleString('vi-VN') + ' ₫';
  }

  function getOrderFinanceCacheKey(orderSn, shopId, channel) {
    const ch = String(channel || '').trim().toLowerCase();
    const sid = String(shopId || '').trim();
    const sn = String(orderSn || '').trim();
    return `${ch}:${sid}:${sn}`;
  }

  function renderOrderDetailFinanceCard(order) {
    if (!order) return '';
    const orderSn = String(order.order_sn || order.id || '');
    const shopId = String(order.shop_id || order.shopId || '');
    const channel = String(order.channel || order.channelId || '').trim().toLowerCase();

    return `
      <div class="order-detail-timeline-card order-detail-finance-card" id="finance-card-${escapeHtml(orderSn)}" style="background:#fff; border:1px solid #e2e8f0; border-radius:8px; margin-bottom:12px; width:100%; max-width:100%; min-width:0; box-sizing:border-box; overflow:hidden; padding:0;">
        <div data-fin-action="toggle" data-order-sn="${escapeHtml(orderSn)}" data-shop-id="${escapeHtml(shopId)}" data-channel="${escapeHtml(channel)}" style="background:#f8fafc; border-bottom:1px solid #e2e8f0; padding:10px 12px; display:flex; flex-wrap:wrap; justify-content:space-between; align-items:center; gap:8px; width:100%; max-width:100%; min-width:0; box-sizing:border-box; cursor:pointer;">
          <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap; min-width:0; flex:1 1 auto;">
            <span style="font-size:15px; flex-shrink:0;"></span>
            <strong style="font-size:13px; color:#0f172a; word-break:break-word;">Tài chính đơn hàng</strong>
            <span class="r35-badge r35-badge-info" style="font-size:10px; white-space:nowrap;">Dữ liệu đồng bộ</span>
          </div>
          <button type="button" class="btn btn-sm btn-outline" id="btn-toggle-finance-${escapeHtml(orderSn)}" data-fin-action="toggle" data-order-sn="${escapeHtml(orderSn)}" data-shop-id="${escapeHtml(shopId)}" data-channel="${escapeHtml(channel)}" style="font-size:11px; padding:2px 8px; flex-shrink:0;">
            Xem chi tiết tài chính ▾
          </button>
        </div>
        <div id="finance-panel-content-${escapeHtml(orderSn)}" style="display:none; padding:10px 12px; width:100%; max-width:100%; min-width:0; box-sizing:border-box; overflow-x:hidden;">
          <div style="text-align:center; padding:16px; color:#64748b; font-size:12px;">
            ${channel
              ? `<button type="button" class="btn btn-sm btn-primary" data-fin-action="load" data-order-sn="${escapeHtml(orderSn)}" data-shop-id="${escapeHtml(shopId)}" data-channel="${escapeHtml(channel)}">
              Tải đối soát tài chính
            </button>`
              : `<span style="color:#b91c1c;">Thiếu dữ liệu kênh sàn (channel) của đơn hàng để tải đối soát hệ thống.</span>`}
          </div>
        </div>
      </div>
    `;
  }

  async function toggleOrderFinancePanel(orderSn, shopId, channel) {
    const content = document.getElementById(`finance-panel-content-${orderSn}`);
    const btn = document.getElementById(`btn-toggle-finance-${orderSn}`);
    if (!content) return;
    if (content.style.display === 'none' || !content.style.display) {
      content.style.display = 'block';
      if (btn) btn.innerText = 'Thu gọn ▲';
      const cacheKey = getOrderFinanceCacheKey(orderSn, shopId, channel);
      if (!orderFinanceCache.has(cacheKey)) {
        if (!String(channel || '').trim()) {
          content.innerHTML = `<div style="padding:12px; color:#b91c1c; font-size:12px;">Thiếu dữ liệu kênh sàn (channel) của đơn hàng để tải đối soát hệ thống.</div>`;
          return;
        }
        await loadOrderFinanceDetail(orderSn, shopId, channel);
      } else {
        renderOrderFinanceContent(orderSn, shopId, channel, orderFinanceCache.get(cacheKey), content);
      }
    } else {
      content.style.display = 'none';
      if (btn) btn.innerText = 'Xem chi tiết tài chính ▾';
    }
  }

  async function loadOrderFinanceDetail(orderSn, shopId, channel, beforeRevision) {
    const content = document.getElementById(`finance-panel-content-${orderSn}`);
    if (!content) return;
    const ch = String(channel || '').trim().toLowerCase();
    const cacheKey = getOrderFinanceCacheKey(orderSn, shopId, ch);
    const prevCached = beforeRevision ? orderFinanceCache.get(cacheKey) : null;
    if (!prevCached) {
      content.innerHTML = '<div style="text-align:center; padding:16px; color:#64748b; font-size:12px;">Đang đọc dữ liệu đối soát tài chính...</div>';
    }

    const requester = getApiRequester();
    const params = [
      `channel=${encodeURIComponent(ch)}`,
      `shopId=${encodeURIComponent(shopId)}`,
      `orderSn=${encodeURIComponent(orderSn)}`
    ];
    if (beforeRevision) params.push(`beforeRevision=${encodeURIComponent(beforeRevision)}`);
    const url = `/api/v1/analytics/order-finance-detail?${params.join('&')}`;

    try {
      let res;
      if (requester) {
        res = await requester('GET', url);
      } else {
        const base = window.__OMIHUB_API_BASE__ || '';
        const token = (typeof window.localStorage !== 'undefined' && (window.localStorage.getItem('omihub_staff_token') || window.localStorage.getItem('shv_admin_token'))) || '';
        const fetchRes = await fetch(`${base}${url}`, {
          headers: { Accept: 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }
        });
        const json = await fetchRes.json().catch(() => null);
        res = { ok: fetchRes.ok, status: fetchRes.status, json };
      }

      if (res && res.ok && res.json && res.json.data) {
        const incoming = res.json.data;
        let merged = incoming;
        if (beforeRevision && prevCached) {
          const prevEvents = Array.isArray(prevCached.events) ? prevCached.events : [];
          const newEvents = Array.isArray(incoming.events) ? incoming.events : [];
          const seenKeys = new Set(prevEvents.map(ev => `${ev.revision}:${ev.sourceEventId || ''}`));
          const appended = newEvents.filter(ev => !seenKeys.has(`${ev.revision}:${ev.sourceEventId || ''}`));
          merged = {
            ...prevCached,
            events: [...prevEvents, ...appended],
            nextBeforeRevision: incoming.nextBeforeRevision ?? null,
          };
        }
        orderFinanceCache.set(cacheKey, merged);
        renderOrderFinanceContent(orderSn, shopId, ch, merged, content);
      } else if (res && res.status === 403) {
        content.innerHTML = `
          <div style="background:#fffbeb; border:1px solid #fef3c7; border-radius:6px; padding:12px 14px; font-size:12.5px; color:#92400e;">
            Chi tiết đối soát tài chính yêu cầu quyền Quản trị viên (ADMIN).
          </div>
        `;
      } else if (res && res.status === 404) {
        content.innerHTML = `
          <div style="background:#f8fafc; border:1px solid #e2e8f0; border-radius:6px; padding:12px 14px; font-size:12.5px; color:#64748b;">
            Chưa có bản ghi đối soát tài chính sàn cho đơn hàng #${escapeHtml(orderSn)}.
          </div>
        `;
      } else if (res && res.status === 503) {
        content.innerHTML = `
          <div style="background:#fee2e2; border:1px solid #fca5a5; border-radius:6px; padding:12px 14px; font-size:12.5px; color:#991b1b;">
            Dữ liệu đối soát tài chính tạm thời chưa khả dụng cho đơn này.
          </div>
        `;
      } else {
        const errMsg = (res && res.json && res.json.error?.message) || `Lỗi HTTP ${res ? res.status : 'mạng'}`;
        content.innerHTML = `
          <div style="background:#fee2e2; border:1px solid #fca5a5; border-radius:6px; padding:12px 14px; font-size:12.5px; color:#991b1b;">
            Không tải được tài chính đơn hàng: ${escapeHtml(errMsg)}
          </div>
        `;
      }
    } catch (err) {
      content.innerHTML = `
        <div style="background:#fee2e2; border:1px solid #fca5a5; border-radius:6px; padding:12px 14px; font-size:12.5px; color:#991b1b;">
          Lỗi kết nối tài chính: ${escapeHtml(err.message || String(err))}
        </div>
      `;
    }
  }

  function switchOrderFinanceTab(orderSn, tabName) {
    const buyerTabBtn = document.getElementById(`btn-fin-tab-buyer-${orderSn}`);
    const settleTabBtn = document.getElementById(`btn-fin-tab-settle-${orderSn}`);
    const buyerSection = document.getElementById(`section-fin-buyer-${orderSn}`);
    const settleSection = document.getElementById(`section-fin-settle-${orderSn}`);

    if (tabName === 'buyer') {
      if (buyerTabBtn) buyerTabBtn.classList.add('active');
      if (settleTabBtn) settleTabBtn.classList.remove('active');
      if (buyerSection) buyerSection.style.display = 'block';
      if (settleSection) settleSection.style.display = 'none';
    } else {
      if (buyerTabBtn) buyerTabBtn.classList.remove('active');
      if (settleTabBtn) settleTabBtn.classList.add('active');
      if (buyerSection) buyerSection.style.display = 'none';
      if (settleSection) settleSection.style.display = 'block';
    }
  }

  function renderOrderFinanceContent(orderSn, shopId, channel, d, container) {
    const buyerObs = d.buyerObservation;
    const estObs = d.estimateObservation;
    const settledDetails = d.details || {};
    const estDetails = d.estimatedDetails || {};
    const isSettled = d.actualIncome !== null && d.actualIncome !== undefined;
    const hasEstDetails = Object.values(estDetails).some((val) => val !== null && val !== undefined);
    const activeDetails = isSettled ? settledDetails : (hasEstDetails ? estDetails : settledDetails);
    const events = Array.isArray(d.events) ? d.events : [];
    const cogsComponents =
      Array.isArray(d.fulfillmentCostSnapshot?.components) && d.fulfillmentCostSnapshot.components.length > 0
        ? d.fulfillmentCostSnapshot.components
        : (Array.isArray(d.catalogCogs?.components) ? d.catalogCogs.components : []);
    const effectiveCogsVal = d.cogsSnapshot ?? d.effectiveCogs ?? d.catalogCogs?.amountVnd ?? null;
    const effectiveOpsVal = d.operatingCosts ?? d.effectiveOperatingCost ?? d.configuredOperatingCost?.totalPerOrderVnd ?? null;
    const effectiveEstProfitVal = d.estimatedProfit ?? d.effectiveEstimatedProfit ?? null;
    const cogsBadge = d.costProvenance === 'FULFILLMENT_COST_EVIDENCE'
      ? { cls: 'r35-badge-verified', style: '', label: '✓ Xuất kho thực tế' }
      : (d.costProvenance === 'RETURN_COST_RECONCILIATION_REQUIRED'
          ? { cls: 'r35-badge-missing', style: '', label: 'Chờ đối soát hoàn vốn' }
          : (effectiveCogsVal !== null
              ? { cls: '', style: 'background:#eff6ff;color:#1d4ed8;border:1px solid #bfdbfe;', label: 'Theo giá vốn SKU' }
              : { cls: 'r35-badge-missing', style: '', label: 'Chưa có giá vốn SKU' }));

    const detailEntries = Object.entries(activeDetails).filter(([, val]) => val !== null && val !== undefined);

    const feeLabels = {
      productDiscount: '% Giảm giá sản phẩm',
      shopVoucher: 'Voucher của shop',
      platformVoucher: 'Voucher sàn trợ giá',
      fixedFee: 'Phí cố định sàn',
      serviceFee: 'Phí dịch vụ sàn',
      paymentFee: 'Phí thanh toán',
      affiliateFee: 'Phí tiếp thị liên kết',
      otherFees: 'Phí khác của sàn',
      totalFees: '∑ Tổng các loại phí sàn',
      vat: 'Thuế GTGT (VAT)',
      pit: 'Thuế TNCN (PIT)',
      taxWithheld: 'Tổng thuế khấu trừ',
      shipping: 'Phí vận chuyển điều chỉnh',
      refund: 'Hoàn tiền / Trả hàng'
    };

    container.innerHTML = `
      <div style="border-bottom:1px solid #e2e8f0; margin-bottom:10px; display:flex; flex-wrap:wrap; gap:6px; width:100%; max-width:100%; min-width:0; box-sizing:border-box;">
        <button type="button" class="btn btn-sm feature-tab-btn active" id="btn-fin-tab-buyer-${escapeHtml(orderSn)}" data-fin-action="tab" data-order-sn="${escapeHtml(orderSn)}" data-fin-tab="buyer" style="font-size:11.5px; padding:4px 8px; min-width:0;">
          Khách thanh toán
        </button>
        <button type="button" class="btn btn-sm feature-tab-btn" id="btn-fin-tab-settle-${escapeHtml(orderSn)}" data-fin-action="tab" data-order-sn="${escapeHtml(orderSn)}" data-fin-tab="settle" style="font-size:11.5px; padding:4px 8px; min-width:0;">
          Sàn thanh toán & Đối soát
        </button>
      </div>

      <!-- Tab 1: Khách thanh toán -->
      <div id="section-fin-buyer-${escapeHtml(orderSn)}" style="display:block; width:100%; max-width:100%; min-width:0; box-sizing:border-box; overflow-x:hidden;">
        <table class="r35-table" style="font-size:11.5px; margin-bottom:10px; width:100%; max-width:100%; min-width:0; box-sizing:border-box; table-layout:fixed;">
          <tbody>
            <tr>
              <td style="width:45%; font-weight:600; overflow-wrap:break-word; word-break:break-word;">Tiền hàng (GMV)</td>
              <td style="font-weight:700; color:#0f172a; overflow-wrap:break-word; word-break:break-word;">${formatFinanceVnd(d.orderGmv)}</td>
            </tr>
            <tr>
              <td style="font-weight:600; overflow-wrap:break-word; word-break:break-word;">Trạng thái đơn</td>
              <td style="overflow-wrap:break-word; word-break:break-word;"><span class="r35-badge" style="background:#e0f2fe;color:#0369a1;">${escapeHtml(d.orderStatus || 'N/A')}</span></td>
            </tr>
            <tr>
              <td style="font-weight:600; overflow-wrap:break-word; word-break:break-word;">Khách thanh toán (từ sàn)</td>
              <td style="font-weight:700; color:#0284c7; overflow-wrap:break-word; word-break:break-word;">
                ${buyerObs ? formatFinanceVnd(buyerObs.amountVnd) : (d.buyerPaid !== null && d.buyerPaid !== undefined ? formatFinanceVnd(d.buyerPaid) : 'Chờ dữ liệu sàn')}
              </td>
            </tr>
            ${buyerObs ? `
              <tr>
                <td style="font-weight:600; overflow-wrap:break-word; word-break:break-word;">Mã tham chiếu thanh toán</td>
                <td style="overflow-wrap:break-word; word-break:break-word;"><code style="word-break:break-all;">${escapeHtml(buyerObs.sourceRef || '—')}</code> (Rev ${buyerObs.revision || 1})</td>
              </tr>
              <tr>
                <td style="font-weight:600; overflow-wrap:break-word; word-break:break-word;">Thời điểm ghi nhận</td>
                <td style="color:#64748b; overflow-wrap:break-word; word-break:break-word;">${buyerObs.observedAt ? new Date(buyerObs.observedAt).toLocaleString('vi-VN') : '—'}</td>
              </tr>
            ` : ''}
          </tbody>
        </table>
      </div>

      <!-- Tab 2: Sàn thanh toán & Đối soát -->
      <div id="section-fin-settle-${escapeHtml(orderSn)}" style="display:none; width:100%; max-width:100%; min-width:0; box-sizing:border-box; overflow-x:hidden;">
        <div style="background:#f8fafc; border:1px solid #e2e8f0; border-radius:6px; padding:10px; margin-bottom:12px; width:100%; max-width:100%; min-width:0; box-sizing:border-box;">
          <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(135px, 1fr)); gap:8px; font-size:11.5px; width:100%; max-width:100%; min-width:0; box-sizing:border-box;">
            <div style="min-width:0; overflow-wrap:break-word; word-break:break-word; box-sizing:border-box;">
              <div style="color:#64748b; font-size:11px;">Thực nhận sàn (Net Payout)</div>
              <div style="font-size:13px; font-weight:800; color:${d.actualIncome !== null ? '#16a34a' : '#d97706'};">
                ${d.actualIncome !== null ? formatFinanceVnd(d.actualIncome) : 'Chờ nguồn quyết toán'}
              </div>
              <span class="r35-badge ${d.incomeProvenance === 'SOURCE_EVENT' ? 'r35-badge-verified' : 'r35-badge-pending'}" style="font-size:9.5px; margin-top:2px; display:inline-block;">
                ${d.incomeProvenance === 'SOURCE_EVENT' ? '✓ Đã đối soát sàn' : 'Chờ sự kiện nguồn'}
              </span>
            </div>
            <div style="min-width:0; overflow-wrap:break-word; word-break:break-word; box-sizing:border-box;">
              <div style="color:#64748b; font-size:11px;">Ước tính sàn</div>
              <div style="font-size:12.5px; font-weight:700; color:#d97706;">
                ${formatFinanceVnd(d.estimatedIncome)}
              </div>
              ${estObs ? `<div style="font-size:10px; color:#64748b; word-break:break-all;">Ref: ${escapeHtml(estObs.sourceRef || '')}</div>` : ''}
            </div>
            <div style="min-width:0; overflow-wrap:break-word; word-break:break-word; box-sizing:border-box;">
              <div style="color:#64748b; font-size:11px;">Giá vốn hàng bán (COGS)</div>
              <div style="font-size:12.5px; font-weight:700; color:#dc2626;">
                ${formatFinanceVnd(effectiveCogsVal)}
              </div>
              <span class="r35-badge ${cogsBadge.cls}" style="${cogsBadge.style} font-size:9.5px; margin-top:2px; display:inline-block;">
                ${escapeHtml(cogsBadge.label)}
              </span>
            </div>
            <div style="min-width:0; overflow-wrap:break-word; word-break:break-word; box-sizing:border-box;">
              <div style="color:#64748b; font-size:11px;">Chi phí vận hành</div>
              <div style="font-size:12.5px; font-weight:700; color:#475569;">
                ${formatFinanceVnd(effectiveOpsVal)}
              </div>
              ${d.operatingCosts === null && effectiveOpsVal !== null ? '<div style="font-size:10px; color:#64748b;">Cấu hình/đơn</div>' : ''}
            </div>
            <div style="min-width:0; overflow-wrap:break-word; word-break:break-word; box-sizing:border-box;">
              <div style="color:#64748b; font-size:11px;">Lợi nhuận ròng thực</div>
              <div style="font-size:13px; font-weight:800; color:${d.netProfit !== null && d.netProfit >= 0 ? '#16a34a' : '#dc2626'};">
                ${formatFinanceSignedVnd(d.netProfit)}
              </div>
            </div>
            <div style="min-width:0; overflow-wrap:break-word; word-break:break-word; box-sizing:border-box;">
              <div style="color:#64748b; font-size:11px;">Lợi nhuận ước tính</div>
              <div style="font-size:12.5px; font-weight:700; color:${effectiveEstProfitVal !== null && effectiveEstProfitVal < 0 ? '#dc2626' : '#475569'};">
                ${formatFinanceSignedVnd(effectiveEstProfitVal)}
              </div>
            </div>
          </div>
        </div>

        ${cogsComponents && cogsComponents.length > 0 ? `
          <div style="margin-bottom:12px; width:100%; max-width:100%; min-width:0; box-sizing:border-box;">
            <div style="font-size:11.5px; font-weight:700; color:#475569; margin-bottom:4px;">Thành phần giá vốn SKU:</div>
            <div style="display:flex; flex-wrap:wrap; gap:4px; width:100%; max-width:100%; min-width:0; box-sizing:border-box;">
              ${cogsComponents.map(c => {
                const skuLabel = c.masterSku || c.sku || 'SKU';
                const qty = Number(c.quantity ?? 1);
                const computedCost = c.lineCostVnd ?? (Number.isFinite(Number(c.unitCostVnd)) ? Number(c.unitCostVnd) * qty : null);
                return `
                <span style="background:#f1f5f9; border:1px solid #cbd5e1; border-radius:4px; padding:2px 6px; font-size:10.5px; word-break:break-all;">
                  <code>${escapeHtml(skuLabel)}</code> x${escapeHtml(qty)}: <strong>${formatFinanceVnd(computedCost)}</strong>
                </span>
              `;
              }).join('')}
            </div>
          </div>
        ` : ''}

        ${detailEntries.length > 0 ? `
          <div style="margin-bottom:12px; width:100%; max-width:100%; min-width:0; box-sizing:border-box; overflow-x:hidden;">
            <div style="font-size:11.5px; font-weight:700; color:#475569; margin-bottom:4px;">${isSettled ? 'Các khoản khấu trừ sàn (14 chỉ số nguồn):' : 'Chi tiết phí & trợ giá ước tính từ sàn (14 chỉ số):'}</div>
            <table class="r35-table" style="font-size:11px; width:100%; max-width:100%; min-width:0; box-sizing:border-box; table-layout:fixed;">
              <tbody>
                ${detailEntries.map(([k, rawV]) => ((v) => `
                  <tr>
                    <td style="color:#334155; width:65%; overflow-wrap:break-word; word-break:break-word;">${escapeHtml(feeLabels[k] || k)}</td>
                    <td style="text-align:right; font-weight:600; color:${v < 0 ? '#dc2626' : (v > 0 ? '#16a34a' : '#475569')}; width:35%; overflow-wrap:break-word; word-break:break-word;">
                      ${formatFinanceSignedVnd(v)}
                    </td>
                  </tr>
                `)(k === 'totalFees' && d.pureTotalFees !== null && d.pureTotalFees !== undefined ? d.pureTotalFees : rawV)).join('')}
              </tbody>
            </table>
          </div>
        ` : ''}

        <!-- Lịch sử sự kiện đối soát bất biến (Events & FeeTree) -->
        <div style="width:100%; max-width:100%; min-width:0; box-sizing:border-box; overflow-x:hidden;">
          <div style="font-size:11.5px; font-weight:700; color:#475569; margin-bottom:6px;">Lịch sử sự kiện đối soát (Immutable Revisions):</div>
          ${events.length === 0 ? '<div style="font-size:11px; color:#64748b;">Chưa có sự kiện đối soát nguồn nào.</div>' : `
            <div style="display:flex; flex-direction:column; gap:6px; width:100%; max-width:100%; min-width:0; box-sizing:border-box;">
              ${events.map(ev => `
                <div style="border:1px solid #e2e8f0; border-radius:6px; padding:6px 10px; background:#fff; font-size:11px; width:100%; max-width:100%; min-width:0; box-sizing:border-box; overflow-x:hidden;">
                  <div style="display:flex; flex-wrap:wrap; justify-content:space-between; align-items:center; gap:4px; margin-bottom:4px; width:100%; max-width:100%; min-width:0; box-sizing:border-box;">
                    <div style="min-width:0; overflow-wrap:break-word; word-break:break-word;">
                      <strong style="color:#0f172a;">Revision #${escapeHtml(ev.revision)}: ${escapeHtml(ev.eventKind)}</strong>
                      <span style="color:#64748b; margin-left:4px;">Ref: <code style="word-break:break-all;">${escapeHtml(ev.sourceRef || ev.sourceEventId || '—')}</code></span>
                    </div>
                    <div style="font-weight:800; color:${ev.amountVnd >= 0 ? '#16a34a' : '#dc2626'}; flex-shrink:0;">
                      ${formatFinanceSignedVnd(ev.amountVnd)}
                    </div>
                  </div>
                  <div style="font-size:10px; color:#64748b;">
                    Thời gian: ${ev.occurredAt ? new Date(ev.occurredAt).toLocaleString('vi-VN') : '—'}
                  </div>
                  ${Array.isArray(ev.feeTree) && ev.feeTree.length > 0 ? `
                    <div style="margin-top:4px; padding-top:4px; border-top:1px dashed #e2e8f0; width:100%; max-width:100%; min-width:0; box-sizing:border-box;">
                      <div style="font-size:10.5px; font-weight:600; color:#64748b; margin-bottom:2px;">Cây phân cấp phí (FeeTree):</div>
                      <div style="display:flex; flex-direction:column; gap:2px; width:100%; max-width:100%; min-width:0; box-sizing:border-box;">
                        ${ev.feeTree.map(node => `
                          <div style="padding-left:${node.parentId ? '12px' : '0'}; color:#475569; font-size:10.5px; overflow-wrap:break-word; word-break:break-word;">
                            ${node.parentId ? '↳ ' : '• '}<strong>${escapeHtml(node.sourceCode)}</strong>: ${formatFinanceSignedVnd(node.amountVnd)}
                          </div>
                        `).join('')}
                      </div>
                    </div>
                  ` : ''}
                </div>
              `).join('')}
            </div>
          `}
          ${d.nextBeforeRevision ? `
            <div style="margin-top:8px; text-align:center; width:100%; max-width:100%; min-width:0; box-sizing:border-box;">
              <button type="button" class="btn btn-sm btn-outline" data-fin-action="load-more" data-order-sn="${escapeHtml(orderSn)}" data-shop-id="${escapeHtml(shopId)}" data-channel="${escapeHtml(channel)}" data-before-revision="${escapeHtml(d.nextBeforeRevision)}" style="font-size:11px; width:100%; max-width:100%; box-sizing:border-box;">
                Tải thêm lịch sử cũ (trước Rev ${escapeHtml(d.nextBeforeRevision)})
              </button>
            </div>
          ` : ''}
        </div>
      </div>
    `;
  }

  function filterQuickViewItems(query) {
    const q = (query || '').toLowerCase().trim();
    document.querySelectorAll('#modal-view-items-list .quick-item-card').forEach(card => {
      const text = card.innerText.toLowerCase();
      card.style.display = (!q || text.includes(q)) ? 'flex' : 'none';
    });
  }

  function renderItemsInQuickView(orders, groupBySku) {
    const listEl = document.getElementById('modal-view-items-list');
    const searchInput = document.getElementById('modal-view-search-input');
    if (!listEl) return;

    const rawItems = [];
    const ordersWithoutItems = [];
    let totalQty = 0;

    orders.forEach(o => {
      if (Array.isArray(o.items) && o.items.length > 0) {
        o.items.forEach(it => {
          rawItems.push({ ...it, order_sn: o.order_sn });
          totalQty += (it.quantity || 1);
        });
      } else {
        ordersWithoutItems.push(o.order_sn);
      }
    });

    let displayItems = [];
    if (groupBySku) {
      const skuMap = new Map();
      rawItems.forEach(it => {
        const key = it.sku || it.item_name;
        if (!skuMap.has(key)) {
          skuMap.set(key, { ...it, totalQuantity: it.quantity || 1, orderSet: new Set(it.order_sn ? [it.order_sn] : []) });
        } else {
          const existing = skuMap.get(key);
          existing.totalQuantity += (it.quantity || 1);
          if (it.order_sn) existing.orderSet.add(it.order_sn);
        }
      });
      displayItems = Array.from(skuMap.values()).map(v => ({ ...v, orderCount: v.orderSet ? v.orderSet.size : 1 }));
    } else {
      displayItems = rawItems.map(it => ({ ...it, totalQuantity: it.quantity || 1, orderCount: 1 }));
    }

    if (searchInput) {
      searchInput.placeholder = `Tìm kiếm trong ${displayItems.length} mặt hàng, ${totalQty} sản phẩm, ${orders.length} đơn hàng`;
    }

    let metaHtml = '';
    if (orders.length === 1) {
      const singleOrder = orders[0];
      const pres = resolveOrderPresentation(singleOrder);
      const { cls, pay, channel, shopName, totalAmountHtml, createdDisplay, relAge } = pres;
      const buyerNameRaw = singleOrder.buyer_username || singleOrder.buyer_name || '';
      const rawMethodSuffix =
        pay.rawMethod && pay.rawMethod.toLowerCase() !== pay.label.toLowerCase()
          ? ` (${escapeHtml(pay.rawMethod)})`
          : '';
      const channelLabel = channel === 'shopee'
        ? 'Shopee'
        : channel === 'lazada'
        ? 'Lazada'
        : channel === 'tiktok'
        ? 'TikTok Shop'
        : (channel ? channel.toUpperCase() : 'Chưa rõ sàn');
      const modalWhLabel = String(cls.warehouseLabel || '').replace(/^Kho:\s*/i, '') || cls.warehouseLabel;
      metaHtml = `
        <div class="order-detail-meta-strip" style="background:#f8fafc; border:1px solid #e2e8f0; border-radius:8px; padding:10px 14px; margin-bottom:12px; display:flex; flex-wrap:wrap; gap:10px 18px; font-size:12px; color:#334155;">
          <div><strong>Đơn:</strong> <span style="font-family:monospace;">#${escapeHtml(singleOrder.order_sn || singleOrder.id || '')}</span></div>
          <div><strong>Trạng thái sàn:</strong> ${cls.statusBadge}</div>
          <div><strong>Trạng thái kho:</strong> <span style="background:#f1f5f9; padding:2px 6px; border-radius:4px; font-weight:600;">${escapeHtml(modalWhLabel)}</span></div>
          <div><strong>Doanh thu đơn:</strong> ${totalAmountHtml}</div>
          <div><strong>Sàn &amp; Shop:</strong> ${escapeHtml(channelLabel)} · ${escapeHtml(shopName)}</div>
          <div><strong>Khách hàng:</strong> ${buyerNameRaw ? escapeHtml(buyerNameRaw) : '<span style="color:#94a3b8;">Chưa có tên khách</span>'}</div>
          <div><strong>Thời gian đặt:</strong> ${escapeHtml(createdDisplay)}${relAge ? ` (${escapeHtml(relAge)})` : ''}</div>
          <div><strong>MVĐ:</strong> <span style="font-family:monospace; font-weight:700; color:${cls.hasRealTracking ? '#0f172a' : '#94a3b8'};">${cls.hasRealTracking ? escapeHtml(cls.tracking) : 'Chưa có MVĐ'}</span></div>
          ${cls.packageNumber ? `<div><strong>Mã kiện sàn:</strong> <span style="font-family:monospace;">${escapeHtml(cls.packageNumber)}</span></div>` : ''}
          <div><strong>Đơn vị vận chuyển:</strong> ${singleOrder.shipping_carrier && String(singleOrder.shipping_carrier).trim() ? escapeHtml(String(singleOrder.shipping_carrier).trim()) : 'Chưa gán đơn vị VC'}</div>
          <div><strong>Thanh toán:</strong> ${escapeHtml(pay.label)}${rawMethodSuffix}</div>
        </div>
        ${renderOrderDetailTimelineCard(singleOrder)}
        ${renderOrderDetailFinanceCard(singleOrder)}
      `;
    }

    if (displayItems.length === 0 && ordersWithoutItems.length === 0) {
      listEl.innerHTML = metaHtml + `
        <div style="display:flex; flex-direction:column; align-items:center; justify-content:center; padding:32px 16px; color:#64748b;">
          <div style="font-size:32px; margin-bottom:8px;"></div>
          <div style="font-weight:600; font-size:13px;">Không có sản phẩm nào trong các đơn hàng đã chọn</div>
        </div>
      `;
      return;
    }

    let bannerHtml = '';
    if (ordersWithoutItems.length > 0) {
      bannerHtml = `
        <div style="background:#fffbeb; border:1px solid #fef3c7; border-radius:6px; padding:10px 14px; margin-bottom:12px; font-size:12px; color:#92400e;">
          Có <strong>${ordersWithoutItems.length}</strong> đơn hàng (${ordersWithoutItems.map(s => '#' + escapeHtml(s)).join(', ')}) chưa đồng bộ danh sách sản phẩm chi tiết từ sàn TMĐT.
        </div>
      `;
    }

    const summaryStripHtml = orders.length > 1
      ? `<div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;padding:8px 12px;margin-bottom:8px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;font-size:12px;color:#334155;"><span>Tổng hợp <strong>${orders.length}</strong> đơn · <strong>${displayItems.length}</strong> dòng SKU · <strong>${totalQty}</strong> sản phẩm</span><span>${groupBySku ? 'Đang bật: Gộp SKU' : 'Đang xem từng dòng đơn'}</span></div>`
      : '';

    const itemsHtml = displayItems.map(item => `
      <div class="quick-item-card" style="display:flex; align-items:center; justify-content:space-between; padding:12px 16px; border-bottom:1px solid #f1f5f9; gap:12px;">
        <div style="display:flex; align-items:center; gap:12px; flex:1;">
          <div style="width:48px; height:48px; border-radius:6px; background:#f1f5f9; border:1px solid #e2e8f0; display:flex; align-items:center; justify-content:center; overflow:hidden; flex-shrink:0;">
            ${renderSafeOrderThumbHtml(item.image_url, 20)}
          </div>
          <div>
            <div style="font-weight:600; font-size:12.5px; color:#0f172a; line-height:1.3;">${escapeHtml(item.item_name || 'Sản phẩm')}</div>
            <div style="font-size:11px; color:#64748b; margin-top:2px; font-family:monospace;">SKU: ${escapeHtml(item.sku || 'N/A')}</div>
            ${!groupBySku && item.order_sn ? `<div style="font-size:10.5px; color:#94a3b8; margin-top:1px;">Đơn: #${escapeHtml(item.order_sn)}</div>` : ''}
          </div>
        </div>
        <div style="text-align:right; display:flex; flex-direction:column; align-items:flex-end; gap:4px;">
          ${groupBySku ? `<span class="shv-qv-order-cnt">${Number(item.orderCount || 1)} đơn</span>` : ''}
          <div style="font-weight:800; font-size:14px; color:var(--primary);">x${item.totalQuantity}</div>
          ${item.price ? `<div style="font-size:11px; color:#64748b; margin-top:2px;">${Number(item.price).toLocaleString('vi-VN')} đ</div>` : ''}
        </div>
      </div>
    `).join('');

    listEl.innerHTML = metaHtml + summaryStripHtml + bannerHtml + itemsHtml;
  }

  // 9. BATCH PACKING DRAWER
  function openDrawerBatchPacking() {
    const selected = getSelectedOrders();
    const textarea = document.getElementById('batch-pack-textarea');
    if (textarea) {
      textarea.value = selected.map(o => o.tracking_number || o.order_sn).filter(Boolean).join('\n');
    }
    if (window.OmiHubWarehouseOps && typeof window.OmiHubWarehouseOps.resetBatchPackFeedback === 'function') {
      window.OmiHubWarehouseOps.resetBatchPackFeedback();
    }
    const drawer = document.getElementById('drawer-batch-packing');
    if (drawer) drawer.classList.add('active');
  }

  function closeDrawerBatchPacking() {
    const drawer = document.getElementById('drawer-batch-packing');
    if (drawer) drawer.classList.remove('active');
  }

  function switchBatchPackMode(mode) {
    document.querySelectorAll('.batch-mode-btn').forEach(b => b.classList.remove('active'));
    const target = document.getElementById('batch-mode-' + mode);
    if (target) target.classList.add('active');
  }

  function switchBatchPackTab(tab) {
    document.querySelectorAll('.batch-tab-btn').forEach(b => b.classList.remove('active'));
    const target = document.getElementById('batch-tab-' + tab);
    if (target) target.classList.add('active');
  }

  function executeBatchPacking() {
    if (window.OmiHubWarehouseOps && typeof window.OmiHubWarehouseOps.executeBatchPacking === 'function') {
      return window.OmiHubWarehouseOps.executeBatchPacking();
    }
    closeDrawerBatchPacking();
    window.showToast('Module Kho Vận chưa sẵn sàng để đóng gói hàng loạt.');
  }

  // 10. THERMAL BARCODE & QR CONFIG MODAL (STRICT: ZERO HARDCODED SAMPLE TRACKING)
  function openModalThermalConfig() {
    window.openModal('modal-thermal-barcode-config');
    updateThermalBarcodePreview();
  }

  function updateThermalBarcodePreview() {
    const selectedOrders = getSelectedOrders();
    const orderWithTracking = selectedOrders.find(o => o.tracking_number && String(o.tracking_number).trim() && !/^OFG/i.test(o.tracking_number));
    const realTracking = orderWithTracking ? String(orderWithTracking.tracking_number).trim() : null;
    const carrier = orderWithTracking && orderWithTracking.shipping_carrier ? String(orderWithTracking.shipping_carrier).trim() : '';

    const width = document.getElementById('thermal-width-input')?.value || 35;
    const height = document.getElementById('thermal-height-input')?.value || 22;
    const qrChecked = document.getElementById('thermal-qr-checkbox')?.checked ?? true;
    const previewBarcode = document.getElementById('thermal-preview-barcode-area');
    const previewDim = document.getElementById('thermal-preview-dim');

    if (previewDim) previewDim.innerText = `${width}mm × ${height}mm`;
    if (previewBarcode) {
      if (!realTracking) {
        previewBarcode.innerHTML = `
          <div style="font-size:11px; color:#94a3b8; text-align:center; padding:12px 8px; line-height:1.4;">
            <div>Chưa có mã vận đơn thật</div>
            <div style="font-size:10px; color:#cbd5e1; margin-top:4px;">(Vui lòng chọn đơn hàng đã cấp MVĐ từ sàn để xem trước tem nhiệt)</div>
          </div>
        `;
        return;
      }

      if (qrChecked) {
        const enhQr = window.OmiHubOrderRowEnhancements;
        const qrHtml = (enhQr && typeof enhQr.buildThermalQrSvg === 'function')
          ? enhQr.buildThermalQrSvg(realTracking, 48)
          : '<div style="width:48px;height:48px;background:#000;border-radius:4px;display:flex;align-items:center;justify-content:center;color:#fff;font-size:10px;font-weight:800;">QR</div>';
        previewBarcode.innerHTML = `
          <div style="display:flex; align-items:center; gap:8px;">
            ${qrHtml}
            <div style="font-size:10px; color:#1e293b; line-height:1.2;">
              <div style="font-weight:700; font-family:monospace;">${escapeHtml(realTracking)}</div>
              ${carrier ? `<div style="color:#64748b;">${escapeHtml(carrier)}</div>` : ''}
            </div>
          </div>
        `;
      } else {
        previewBarcode.innerHTML = `
          <div style="display:flex; flex-direction:column; align-items:center; gap:2px;">
            <div style="width:140px; height:32px; background:repeating-linear-gradient(90deg, #000 0px, #000 2px, transparent 2px, transparent 4px);"></div>
            <div style="font-size:9.5px; font-weight:700; font-family:monospace; color:#0f172a;">${escapeHtml(realTracking)}</div>
            ${carrier ? `<div style="font-size:9px; color:#64748b; margin-top:2px;">${escapeHtml(carrier)}</div>` : ''}
          </div>
        `;
      }
    }
  }

  function executeThermalPrint() {
    const selectedOrders = getSelectedOrders();
    const pool = selectedOrders.length > 0 ? selectedOrders : getActiveOrdersPool();
    const widthMm = Number(document.getElementById('thermal-width-input')?.value || 35);
    const heightMm = Number(document.getElementById('thermal-height-input')?.value || 22);
    const useQr = document.getElementById('thermal-qr-checkbox')?.checked ?? true;
    const enh = window.OmiHubOrderRowEnhancements;
    if (enh && typeof enh.executeThermalPrint === 'function') {
      return enh.executeThermalPrint(pool, { widthMm, heightMm, useQr });
    }
    window.closeModal('modal-thermal-barcode-config');
  }

  // 11. FLOATING MORE DROPDOWN MENU (⋮)
  function toggleMoreOrderMenu(e) {
    if (e) e.stopPropagation();
    const menu = document.getElementById('dropdown-more-order-menu');
    if (!menu) return;
    const isVisible = menu.style.display === 'block';
    menu.style.display = isVisible ? 'none' : 'block';
    if (!isVisible && e) {
      const btnRect = e.target.getBoundingClientRect();
      menu.style.top = (btnRect.bottom + window.scrollY + 4) + 'px';
      menu.style.left = Math.max(10, (btnRect.right - 210 + window.scrollX)) + 'px';
    }
  }

  // Close floating menu on document click
  document.addEventListener('click', (e) => {
    const menu = document.getElementById('dropdown-more-order-menu');
    if (menu && !menu.contains(e.target)) {
      menu.style.display = 'none';
    }
  });

  // 12. PREPARATION MODAL HELPERS
  function selectPrepMethod(m) {
    document.querySelectorAll('.prep-method-box').forEach(b => {
      b.style.borderColor = '#cbd5e1';
      b.style.background = '#fff';
    });
    const active = document.getElementById('method-' + m);
    if (active) {
      active.style.borderColor = 'var(--primary)';
      active.style.background = '#eff6ff';
    }
  }

  function switchPrepMode(btn, mode) {
    const container = btn?.closest('.feature-tabs');
    if (container) {
      container.querySelectorAll('.feature-tab-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
    }
  }

  function toggleFilterInstant(checked) {
    applyOrderFilters();
    if (checked) {
      window.showToast('Đang lọc riêng các đơn HỎA TỐC');
    } else {
      window.showToast('Hiển thị tất cả đơn hàng');
    }
  }

  function makeOrderStatusBadge(bg, color, text) {
    return `<span class="status-badge" style="font-size:10px; padding:2px 8px; border-radius:4px; background:${bg}; color:${color}; font-weight:600; display:inline-block;">${text}</span>`;
  }

  function isOrderIncomplete(order) {
    if (!order || typeof order !== 'object') {
      return { incomplete: true, reason: 'Thiếu dữ liệu đơn hàng', code: 'INCOMPLETE_MISSING_ORDER' };
    }
    const st = order.status ? String(order.status).trim().toUpperCase() : '';
    const integrity = order.data_integrity_status ? String(order.data_integrity_status).trim().toUpperCase() : '';
    const terminalSet = new Set([
      'CANCELLED', 'CANCELED', 'IN_CANCEL',
      'RETURN', 'RETURNED', 'TO_RETURN', 'REVERSE_ORDER', 'REFUNDED',
      'FAILED_DELIVERY', 'DELIVERY_FAILED', 'LOST_BY_3PL', 'DAMAGED_BY_3PL'
    ]);

    if (
      st === 'UNVERIFIED_PENDING_ITEMS' ||
      st === 'UNVERIFIED_STATUS' ||
      st === 'INCOMPLETE_ORDER' ||
      integrity === 'INCOMPLETE_UNVERIFIED_STATUS'
    ) {
      return { incomplete: true, reason: 'Chưa xác minh trạng thái từ sàn', code: 'INCOMPLETE_UNVERIFIED_STATUS' };
    }

    if (integrity === 'INCOMPLETE_MISSING_ITEMS' && !terminalSet.has(st)) {
      return { incomplete: true, reason: 'Chưa đồng bộ sản phẩm chi tiết', code: 'INCOMPLETE_MISSING_ITEMS' };
    }

    if (Array.isArray(order.items)) {
      if (order.items.length === 0 && !terminalSet.has(st)) {
        return { incomplete: true, reason: 'Chưa đồng bộ sản phẩm chi tiết', code: 'INCOMPLETE_MISSING_ITEMS' };
      }
      const calcItemsTotal = order.items.reduce(
        (sum, it) => sum + (Number(it?.price ?? it?.item_price ?? 0) * Number(it?.quantity || 1)),
        0
      );
      if (
        !terminalSet.has(st) &&
        order.total_amount !== undefined &&
        order.total_amount !== null &&
        Number(order.total_amount) <= 0 &&
        order.items.length > 0 &&
        calcItemsTotal > 0
      ) {
        return { incomplete: true, reason: 'Lệch tổng tiền Core (0 đ) so với sản phẩm', code: 'INCOMPLETE_UNVERIFIED_PRICE' };
      }
    }

    if (integrity === 'INCOMPLETE_UNVERIFIED_PRICE' && !terminalSet.has(st)) {
      return { incomplete: true, reason: 'Lệch tổng tiền Core (0 đ) so với sản phẩm', code: 'INCOMPLETE_UNVERIFIED_PRICE' };
    }

    return { incomplete: false, reason: '', code: 'COMPLETE' };
  }

  function formatOrderPaymentDisplay(order) {
    const rawMethod = order?.payment_method ? String(order.payment_method).trim() : '';
    const rawOriginal = order?.payment_method_raw ? String(order.payment_method_raw).trim() : '';
    const rawStatus = order?.payment_status ? String(order.payment_status).trim().toUpperCase() : '';
    const lowerMethod = rawMethod.toLowerCase();
    const isUnknownToken = !rawMethod || ['unknown', 'n/a', 'na', 'none', 'null', '-', '--', 'tbd', 'other'].includes(lowerMethod);

    if (
      rawStatus === 'COD' ||
      lowerMethod === 'cod' ||
      lowerMethod.includes('cash on delivery') ||
      lowerMethod.includes('thanh toán khi')
    ) {
      return {
        status: 'COD',
        label: 'COD',
        rawMethod: rawOriginal || rawMethod,
        html: '<div style="font-size:11px; color:#0f766e; font-weight:600; margin-top:2px;">COD</div>',
      };
    }

    if (rawStatus === 'UNPAID') {
      return {
        status: 'UNPAID',
        label: 'Chưa thanh toán',
        rawMethod: rawOriginal || rawMethod,
        html: '<div style="font-size:11px; color:#b45309; margin-top:2px;">Chưa thanh toán</div>',
      };
    }

    if (!isUnknownToken) {
      return {
        status: rawStatus && rawStatus !== 'UNKNOWN' ? rawStatus : 'PAID',
        label: rawMethod,
        rawMethod: rawOriginal || rawMethod,
        html: `<div style="font-size:11px; color:#1d4ed8; font-weight:600; margin-top:2px;">${escapeHtml(rawMethod)}</div>`,
      };
    }

    if (rawStatus === 'PAID') {
      return {
        status: 'PAID',
        label: 'Đã thanh toán trước',
        rawMethod: rawOriginal || '',
        html: '<div style="font-size:11px; color:#1d4ed8; font-weight:600; margin-top:2px;">Đã thanh toán trước</div>',
      };
    }

    return {
      status: 'UNKNOWN',
      label: 'Chưa rõ phương thức',
      rawMethod: rawOriginal || '',
      html: '<div style="font-size:11px; color:#94a3b8; margin-top:2px; font-style:italic;">Chưa rõ phương thức</div>',
    };
  }

  function classifyOrderDisplayState(order) {
    const status = order?.status ? String(order.status).trim().toUpperCase() : '';
    const whStatus = order?.warehouse_status ? String(order.warehouse_status).trim().toUpperCase() : '';
    const orderSnClean = order?.order_sn ? String(order.order_sn).trim() : '';
    const tracking = order?.tracking_number ? String(order.tracking_number).trim() : '';
    const isShopeePackageId = Boolean(tracking && /^OFG/i.test(tracking));
    const isFabricatedTracking = Boolean(
      tracking &&
      orderSnClean &&
      tracking.toUpperCase() === `SPX${orderSnClean.toUpperCase()}`
    );
    const packageNumberRaw = order?.package_number ? String(order.package_number).trim() : '';
    const packageNumber = packageNumberRaw || (isShopeePackageId ? tracking : '');
    const hasRealTracking = Boolean(tracking && !isShopeePackageId && !isFabricatedTracking);

    const packedWhStatuses = new Set(['DA_DONG_GOI', 'LOGISTICS_PACKAGED', 'CHO_GIAO_HANG']);
    const processedWhStatuses = new Set(['CHO_IN_DON', 'DA_IN_DON', 'DA_XU_LY']);

    const integrityCheck = isOrderIncomplete(order);
    let mainStatus = 'chua-phan-loai';
    let subStatus = 'chua-phan-loai';
    let statusLabel = 'Chưa xác minh';
    let statusBadge = makeOrderStatusBadge('#f1f5f9', '#475569', `Chưa xác minh (${escapeHtml(status || 'N/A')})`);
    let canPrepare = false;
    let isReturn = whStatus === 'KHIEU_NAI';

    if (integrityCheck.incomplete) {
      const shortBadgeText = integrityCheck.code === 'INCOMPLETE_UNVERIFIED_PRICE'
        ? 'Lệch tổng tiền Core — cần đối soát'
        : 'Chưa đủ dữ liệu — cần đối soát';
      return {
        mainStatus: 'chua-phan-loai',
        subStatus: 'chua-phan-loai',
        statusLabel: integrityCheck.reason,
        statusBadge: makeOrderStatusBadge('#fef3c7', '#b45309', shortBadgeText),
        warehouseLabel: 'Kho: Chặn xử lý (thiếu dữ liệu)',
        canPrepare: false,
        canPrint: false,
        isIncomplete: true,
        incompleteReason: integrityCheck.reason,
        incompleteCode: integrityCheck.code,
        isReturn,
        tracking,
        packageNumber,
        hasRealTracking,
        isShopeePackageId,
        isFabricatedTracking,
      };
    }

    const readyToShipStatuses = new Set(['READY_TO_SHIP', 'PENDING', 'AWAITING_SHIPMENT', 'PARTIALLY_SHIPPING', 'ON_HOLD']);
    const packedOrderStatuses = new Set(['PACKED', 'REPACKED', 'AWAITING_COLLECTION']);

    if (status === 'UNPAID') {
      mainStatus = 'cho-lay-hang';
      subStatus = 'cho-thanh-toan';
      statusLabel = 'Chờ thanh toán';
      statusBadge = makeOrderStatusBadge('#fef3c7', '#92400e', 'Chờ thanh toán');
    } else if (packedOrderStatuses.has(status)) {
      mainStatus = 'cho-lay-hang';
      subStatus = 'da-dong-goi';
      statusLabel = 'Đã đóng gói';
      statusBadge = makeOrderStatusBadge('#f3e8ff', '#7e22ce', 'Đã đóng gói');
    } else if (readyToShipStatuses.has(status)) {
      mainStatus = 'cho-lay-hang';
      if (packedWhStatuses.has(whStatus)) {
        subStatus = 'da-dong-goi';
        statusLabel = 'Đã đóng gói';
        statusBadge = makeOrderStatusBadge('#f3e8ff', '#7e22ce', 'Đã đóng gói');
      } else if (processedWhStatuses.has(whStatus) || hasRealTracking) {
        subStatus = 'da-xu-ly';
        statusLabel = 'Đã xử lý (Có MVĐ)';
        statusBadge = makeOrderStatusBadge('#dbeafe', '#1e40af', 'Đã xử lý (Có MVĐ)');
      } else {
        subStatus = 'chua-xu-ly';
        statusLabel = 'Chưa xử lý';
        statusBadge = makeOrderStatusBadge('#fef9c3', '#854d0e', 'Chưa xử lý');
        canPrepare = true;
      }
    } else if (status === 'PROCESSED') {
      mainStatus = 'cho-lay-hang';
      if (packedWhStatuses.has(whStatus)) {
        subStatus = 'da-dong-goi';
        statusLabel = 'Đã đóng gói';
        statusBadge = makeOrderStatusBadge('#f3e8ff', '#7e22ce', 'Đã đóng gói');
      } else {
        subStatus = 'da-xu-ly';
        statusLabel = hasRealTracking ? 'Đã xử lý (Có MVĐ)' : 'Đã xử lý';
        statusBadge = makeOrderStatusBadge('#dbeafe', '#1e40af', `${statusLabel}`);
      }
    } else if (status === 'SHIPPED' || status === 'TO_CONFIRM_RECEIVE' || status === 'IN_TRANSIT') {
      mainStatus = 'dang-giao';
      subStatus = 'dang-giao';
      statusLabel = 'Đang giao hàng';
      statusBadge = makeOrderStatusBadge('#e0f2fe', '#0369a1', 'Đang giao hàng');
    } else if (status === 'DELIVERED') {
      mainStatus = 'da-giao';
      subStatus = 'da-giao';
      statusLabel = 'Đã giao hàng';
      statusBadge = makeOrderStatusBadge('#ecfdf5', '#065f46', 'Đã giao hàng');
    } else if (status === 'COMPLETED' || status === 'CONFIRMED' || status === 'FINISHED') {
      mainStatus = 'hoan-thanh';
      subStatus = 'hoan-thanh';
      statusLabel = 'Hoàn thành';
      statusBadge = makeOrderStatusBadge('#dcfce7', '#15803d', 'Hoàn thành');
    } else if (status === 'CANCELLED' || status === 'CANCELED' || status === 'IN_CANCEL') {
      mainStatus = 'da-huy';
      subStatus = 'da-huy';
      statusLabel = 'Đã huỷ';
      statusBadge = makeOrderStatusBadge('#fee2e2', '#b91c1c', 'Đã huỷ');
    } else if (
      status === 'RETURN' ||
      status === 'RETURNED' ||
      status === 'TO_RETURN' ||
      status === 'REVERSE_ORDER' ||
      status === 'REFUNDED' ||
      status === 'FAILED_DELIVERY' ||
      status === 'DELIVERY_FAILED'
    ) {
      mainStatus = 'tra-hang';
      subStatus = 'tra-hang';
      isReturn = true;
      statusLabel = 'Hoàn / Trả hàng';
      statusBadge = makeOrderStatusBadge('#ffedd5', '#c2410c', 'Hoàn / Trả hàng');
    } else if (!status && whStatus) {
      if (packedWhStatuses.has(whStatus)) {
        mainStatus = 'cho-lay-hang';
        subStatus = 'da-dong-goi';
      } else if (processedWhStatuses.has(whStatus) || (whStatus === 'CHO_DONG_GOI' && hasRealTracking)) {
        mainStatus = 'cho-lay-hang';
        subStatus = 'da-xu-ly';
      } else if (whStatus === 'DA_GIAO_HANG') {
        mainStatus = 'dang-giao';
        subStatus = 'dang-giao';
      } else if (whStatus === 'KHIEU_NAI') {
        mainStatus = 'tra-hang';
        subStatus = 'tra-hang';
        isReturn = true;
      } else {
        mainStatus = 'cho-lay-hang';
        subStatus = 'chua-xu-ly';
        canPrepare = true;
      }
      statusLabel = `Chưa rõ trạng thái sàn (${whStatus})`;
      statusBadge = makeOrderStatusBadge('#f1f5f9', '#475569', `${escapeHtml(statusLabel)}`);
    } else if (status) {
      statusLabel = `Chưa xác minh (${status})`;
      statusBadge = makeOrderStatusBadge('#f1f5f9', '#475569', `Chưa xác minh (${escapeHtml(status)})`);
    }

    let warehouseLabel = 'Chưa đồng bộ kho';
    if (mainStatus === 'dang-giao' || mainStatus === 'da-giao' || mainStatus === 'hoan-thanh') {
      warehouseLabel = whStatus === 'KHIEU_NAI' ? 'Kho: Khiếu nại' : 'Kho: Đã xuất kho';
    } else if (mainStatus === 'da-huy') {
      warehouseLabel = 'Kho: Đã huỷ';
    } else if (mainStatus === 'tra-hang') {
      warehouseLabel = 'Kho: Hoàn / Trả hàng';
    } else if (whStatus === 'CHO_XAC_NHAN') {
      warehouseLabel = 'Chờ xác nhận';
    } else if (whStatus === 'CHO_IN_DON') {
      warehouseLabel = 'Chờ in đơn';
    } else if (whStatus === 'DA_IN_DON') {
      warehouseLabel = 'Đã in đơn';
    } else if (whStatus === 'DA_XU_LY') {
      warehouseLabel = 'Đã xử lý';
    } else if (whStatus === 'CHO_DONG_GOI') {
      warehouseLabel = (!hasRealTracking && readyToShipStatuses.has(status)) ? 'Chờ chuẩn bị MVĐ' : 'Chờ đóng gói';
    } else if (whStatus === 'DA_DONG_GOI' || whStatus === 'LOGISTICS_PACKAGED' || packedOrderStatuses.has(status)) {
      warehouseLabel = 'Đã đóng gói';
    } else if (whStatus === 'CHO_GIAO_HANG') {
      warehouseLabel = 'Chờ bàn giao vận chuyển';
    } else if (whStatus === 'DA_GIAO_HANG') {
      warehouseLabel = 'Đã bàn giao vận chuyển';
    } else if (whStatus === 'KHIEU_NAI') {
      warehouseLabel = 'Khiếu nại';
    } else if (whStatus) {
      warehouseLabel = whStatus;
    }

    return {
      mainStatus,
      subStatus,
      statusLabel,
      statusBadge,
      warehouseLabel,
      canPrepare,
      canPrint: Boolean(hasRealTracking && mainStatus !== 'da-huy'),
      isIncomplete: false,
      incompleteReason: '',
      incompleteCode: 'COMPLETE',
      isReturn,
      tracking,
      packageNumber,
      hasRealTracking,
      isShopeePackageId,
      isFabricatedTracking,
    };
  }

  // 13. ORDER TABLE RENDERING & FILTERING CONTROLLERS
  const SERVER_SEARCH_DEBOUNCE_MS = 350;
  const SERVER_SEARCH_CACHE_TTL_MS = 30000;
  let serverSearchTimer = null;
  let serverSearchSeq = 0;
  let serverSearchInFlightQuery = '';
  let isRenderingServerSearchResults = false;
  let transientServerSearchState = null;
  const completedServerSearches = new Map();

  function mergeOrderRowsByKey(baseList, extraList) {
    const seen = new Set();
    const merged = [];
    const pushOrder = (o) => {
      if (!o) return;
      const k = String(o.id || '') + '::' + String(o.shop_id || o.shopId || '') + '::' + String(o.order_sn || '');
      if (seen.has(k)) return;
      seen.add(k);
      merged.push(o);
    };
    (Array.isArray(baseList) ? baseList : []).forEach(pushOrder);
    (Array.isArray(extraList) ? extraList : []).forEach(pushOrder);
    return merged;
  }

  function getScopedServerSearchCacheKey(rawQuery) {
    const periodApi = window.OmiHubOrderPeriodHistory;
    const pState = periodApi && typeof periodApi.getPaginationState === 'function'
      ? periodApi.getPaginationState()
      : null;
    const scopePart = pState ? `${pState.scope || ''}:${pState.month || ''}` : 'default';
    const shopSel = typeof document.getElementById === 'function' ? document.getElementById('filter-shop-select') : null;
    const selectedShop = shopSel && typeof shopSel.value === 'string' ? shopSel.value.trim() : '';
    const shopPart = selectedShop && selectedShop !== 'all' ? selectedShop : '*';
    return `${scopePart}|${shopPart}|${String(rawQuery || '').trim().toLowerCase()}`;
  }

  function cancelPendingServerSearch() {
    if (serverSearchTimer) {
      clearTimeout(serverSearchTimer);
      serverSearchTimer = null;
    }
  }

  function renderTransientServerSearchOverlay(cacheKey, matchedOrders) {
    const baseLoaded = Array.isArray(window.__OMIHUB_LIVE_STATE__?.orders)
      ? window.__OMIHUB_LIVE_STATE__.orders
      : [];
    const displayOrders = mergeOrderRowsByKey(baseLoaded, matchedOrders);
    transientServerSearchState = { cacheKey, orders: matchedOrders };
    isRenderingServerSearchResults = true;
    try {
      const renderFn = typeof window.renderOrdersTable === 'function' ? window.renderOrdersTable : renderOrdersTable;
      if (typeof renderFn === 'function') {
        renderFn(displayOrders);
      }
    } finally {
      isRenderingServerSearchResults = false;
    }
  }

  async function executeScopedOrderServerSearch(rawQuery, seq) {
    const reqFn = getApiRequester();
    const periodApi = window.OmiHubOrderPeriodHistory;
    if (!reqFn || !periodApi || typeof periodApi.hasMorePages !== 'function' || !periodApi.hasMorePages()) {
      return;
    }
    const trimmed = String(rawQuery || '').trim();
    if (trimmed.length < 4) return;
    const cacheKey = getScopedServerSearchCacheKey(trimmed);
    if (serverSearchInFlightQuery === cacheKey) return;

    const pState = typeof periodApi.getPaginationState === 'function' ? periodApi.getPaginationState() : null;
    const queryPairs = [
      'search=' + encodeURIComponent(trimmed),
      'limit=20',
      'include_total=false',
    ];
    if (pState && pState.scope) {
      queryPairs.push('scope=' + encodeURIComponent(pState.scope));
      if (pState.scope !== 'all') {
        queryPairs.push('enforce_period=1');
      }
    }
    if (pState && pState.scope === 'month' && pState.month) {
      queryPairs.push('month=' + encodeURIComponent(pState.month));
    }
    const shopSel = typeof document.getElementById === 'function' ? document.getElementById('filter-shop-select') : null;
    const selectedShop = shopSel && typeof shopSel.value === 'string' ? shopSel.value.trim() : '';
    if (selectedShop && selectedShop !== 'all') {
      queryPairs.push('shop_id=' + encodeURIComponent(selectedShop));
    }

    serverSearchInFlightQuery = cacheKey;
    try {
      const url = `/api/v1/orders?${queryPairs.join('&')}`;
      const res = await reqFn('GET', url);
      const fetchedOrders = res && res.ok && res.json && Array.isArray(res.json.data) ? res.json.data : [];
      completedServerSearches.set(cacheKey, { fetchedAt: Date.now(), orders: fetchedOrders });
      if (completedServerSearches.size > 50) {
        const firstKey = completedServerSearches.keys().next().value;
        if (firstKey !== undefined) completedServerSearches.delete(firstKey);
      }
      if (seq !== serverSearchSeq) return;
      const currentInput = typeof document.getElementById === 'function' ? document.getElementById('order-search-input') : null;
      const currentVal = (currentInput?.value || '').trim();
      if (currentVal.toLowerCase() !== trimmed.toLowerCase()) return;

      if (fetchedOrders.length > 0) {
        renderTransientServerSearchOverlay(cacheKey, fetchedOrders);
      }
    } catch (_searchErr) {
      // Non-blocking fallback failure
    } finally {
      if (serverSearchInFlightQuery === cacheKey) {
        serverSearchInFlightQuery = '';
      }
    }
  }

  function maybeScheduleOrderServerSearch(rawQuery, visibleCount) {
    if (isRenderingServerSearchResults) return;
    const trimmed = String(rawQuery || '').trim();
    const periodApi = window.OmiHubOrderPeriodHistory;
    const hasMore = Boolean(periodApi && typeof periodApi.hasMorePages === 'function' && periodApi.hasMorePages());
    if (!hasMore || trimmed.length < 4 || visibleCount > 0) {
      cancelPendingServerSearch();
      return;
    }
    const cacheKey = getScopedServerSearchCacheKey(trimmed);
    if (serverSearchInFlightQuery === cacheKey) return;
    const cached = completedServerSearches.get(cacheKey);
    if (cached && (Date.now() - cached.fetchedAt) < SERVER_SEARCH_CACHE_TTL_MS) {
      if (cached.orders.length > 0) {
        renderTransientServerSearchOverlay(cacheKey, cached.orders);
      }
      return;
    }
    cancelPendingServerSearch();
    const seq = ++serverSearchSeq;
    serverSearchTimer = setTimeout(() => {
      serverSearchTimer = null;
      executeScopedOrderServerSearch(trimmed, seq);
    }, SERVER_SEARCH_DEBOUNCE_MS);
  }

  function getPartialPageSelectionSummary() {
    const periodApi = window.OmiHubOrderPeriodHistory;
    const hasMore = Boolean(periodApi && typeof periodApi.hasMorePages === 'function' && periodApi.hasMorePages());
    if (!hasMore) return null;
    const pState = typeof periodApi.getPaginationState === 'function' ? periodApi.getPaginationState() : null;
    const validLoaded = (window.__OMIHUB_LIVE_STATE__?.orders || []).filter(o => !/^(SHP_|LZD_|TTS_)\d+$/.test(o.order_sn || '')).length;
    const totalServer = pState && typeof pState.totalServer === 'number' && Number.isFinite(pState.totalServer)
      ? pState.totalServer
      : null;
    const selectedCount = typeof document.querySelectorAll === 'function'
      ? document.querySelectorAll('.order-cb:checked').length
      : 0;
    return {
      hasMore: true,
      loadedCount: validLoaded,
      totalServer,
      selectedCount,
    };
  }

  function syncSelectionScopeTransparency() {
    const summary = getPartialPageSelectionSummary();
    const selCountEl = typeof document.getElementById === 'function'
      ? document.getElementById('selected-orders-count')
      : null;
    const parent = selCountEl && selCountEl.parentElement;
    if (parent && typeof document.getElementById === 'function') {
      let hintEl = document.getElementById('selected-orders-scope-hint');
      if (summary && summary.selectedCount > 0) {
        const ratioText = summary.totalServer !== null
          ? `${summary.loadedCount}/${summary.totalServer}`
          : `${summary.loadedCount}+`;
        if (!hintEl && typeof document.createElement === 'function' && typeof parent.appendChild === 'function') {
          hintEl = document.createElement('span');
          hintEl.id = 'selected-orders-scope-hint';
          hintEl.style.color = '#d97706';
          hintEl.style.fontWeight = '600';
          hintEl.style.marginLeft = '4px';
          parent.appendChild(hintEl);
        }
        if (hintEl) {
          hintEl.textContent = `(chỉ trong ${ratioText} đơn đã tải)`;
          hintEl.style.display = 'inline';
        }
      } else if (hintEl) {
        hintEl.style.display = 'none';
        hintEl.textContent = '';
      }
    }

    const ratioText = summary
      ? (summary.totalServer !== null ? `${summary.loadedCount}/${summary.totalServer}` : `${summary.loadedCount}+`)
      : '';
    ['prepare-partial-scope-warning', 'pick-partial-scope-warning'].forEach((warnId) => {
      const warnEl = typeof document.getElementById === 'function' ? document.getElementById(warnId) : null;
      if (!warnEl) return;
      if (summary && summary.selectedCount > 0) {
        warnEl.style.display = 'block';
        warnEl.textContent = `Đang chọn ${summary.selectedCount} đơn trong ${ratioText} đơn đã tải của kỳ hiện tại (chỉ tác động các đơn đã tải & chọn).`;
      } else {
        warnEl.style.display = 'none';
      }
    });
    notifyOrdersMobile('sync');
  }

  function applyOrderFilters() {
    const searchInput = document.getElementById('order-search-input');
    const rawSearchQuery = (searchInput?.value || '').trim();
    const currentSearchKey = getScopedServerSearchCacheKey(rawSearchQuery);
    if (!isRenderingServerSearchResults && transientServerSearchState && transientServerSearchState.cacheKey !== currentSearchKey) {
      transientServerSearchState = null;
      const baseOrders = Array.isArray(window.__OMIHUB_LIVE_STATE__?.orders)
        ? window.__OMIHUB_LIVE_STATE__.orders
        : [];
      const renderFn = typeof window.renderOrdersTable === 'function' ? window.renderOrdersTable : renderOrdersTable;
      if (typeof renderFn === 'function') {
        renderFn(baseOrders);
      }
      const counterFn = typeof window.updateOrderTabCounters === 'function' ? window.updateOrderTabCounters : updateOrderTabCounters;
      if (typeof counterFn === 'function') {
        counterFn(baseOrders);
      }
      return;
    }

    const rows = document.querySelectorAll('#orders-table-tbody tr');
    const emptyRow = document.getElementById('empty-orders-row');
    const filterEmptyRow = document.getElementById('filter-empty-orders-row');
    const authRow = document.getElementById('orders-auth-error-row');
    if (authRow) {
      notifyOrdersMobile('auth');
      return;
    }
    const loadErrRow = document.getElementById('orders-load-error-row');
    if (loadErrRow) {
      if (emptyRow) emptyRow.style.display = 'none';
      if (filterEmptyRow) filterEmptyRow.style.display = 'none';
      notifyOrdersMobile('sync');
      return;
    }

    const hasOrders = (window.__OMIHUB_LIVE_STATE__?.orders || []).length > 0;
    if (!hasOrders) {
      if (emptyRow) emptyRow.style.display = 'table-row';
      if (filterEmptyRow) filterEmptyRow.style.display = 'none';
      cancelPendingServerSearch();
      notifyOrdersMobile('sync');
      return;
    }
    if (emptyRow) emptyRow.style.display = 'none';

    const q = rawSearchQuery.toLowerCase();
    const instantOnly = Boolean(document.getElementById('cb-filter-instant')?.checked);
    const enhApi = window.OmiHubOrderRowEnhancements;
    const orderBySn = new Map();
    getActiveOrdersPool().forEach((o) => {
      if (o && (o.order_sn || o.id)) orderBySn.set(String(o.order_sn || o.id), o);
    });

    const currentOrderMainStatus = window.currentOrderMainStatus || 'cho-lay-hang';
    const currentOrderSubStatus = window.currentOrderSubStatus || 'all';

    let visibleCount = 0;
    rows.forEach(r => {
      if (r.id === 'empty-orders-row' || r.id === 'filter-empty-orders-row' || r.id === 'orders-auth-error-row') return;
      const ms = r.getAttribute('data-mainstatus');
      const ss = r.getAttribute('data-substatus');
      const searchTxt = (r.getAttribute('data-search') || '').toLowerCase();

      let match = false;
      if (currentOrderMainStatus === 'all') {
        match = true;
      } else if (currentOrderMainStatus === 'cho-thanh-toan') {
        match = (ss === 'cho-thanh-toan');
      } else if (currentOrderMainStatus === 'cho-lay-hang') {
        match = (ms === 'cho-lay-hang') && (currentOrderSubStatus === 'all' || ss === currentOrderSubStatus);
      } else {
        match = (ms === currentOrderMainStatus);
      }

      if (match && instantOnly) {
        match = r.getAttribute('data-isexpress') === 'true';
      }

      if (match && q) {
        match = searchTxt.includes(q);
      }

      if (match && activeAdvancedFilters.channel && activeAdvancedFilters.channel !== 'all') {
        const rowCh = (r.getAttribute('data-channel') || '').toLowerCase();
        match = rowCh === activeAdvancedFilters.channel.toLowerCase();
      }

      if (match && activeAdvancedFilters.carrier && activeAdvancedFilters.carrier !== 'all') {
        const rowCr = (r.getAttribute('data-carrier') || '').toLowerCase();
        match = rowCr.includes(activeAdvancedFilters.carrier.toLowerCase());
      }

      if (match && activeAdvancedFilters.videoStatus && activeAdvancedFilters.videoStatus !== 'all') {
        const rowVd = r.getAttribute('data-hasvideo') || 'no-video';
        match = rowVd === activeAdvancedFilters.videoStatus;
      }

      if (match && enhApi && typeof enhApi.matchesExpandedOrderFilters === 'function') {
        const rowOrder = orderBySn.get(String(r.getAttribute('data-ordersn') || ''));
        if (rowOrder) {
          match = enhApi.matchesExpandedOrderFilters(rowOrder, activeAdvancedFilters, { mainStatus: ms, subStatus: ss });
        }
      }

      if (match) {
        if (r.style.display !== 'table-row') r.style.display = 'table-row';
        visibleCount++;
      } else {
        if (r.style.display !== 'none') r.style.display = 'none';
      }
    });

    if (filterEmptyRow) {
      const nextEmptyDisp = visibleCount === 0 ? 'table-row' : 'none';
      if (filterEmptyRow.style.display !== nextEmptyDisp) {
        filterEmptyRow.style.display = nextEmptyDisp;
      }
    }
    maybeScheduleOrderServerSearch(rawSearchQuery, visibleCount);
    notifyOrdersMobile('sync');
  }

  function openSingleOrderPrint(orderId) {
    const orders = getActiveOrdersPool();
    const matched = orders.find(o => o.order_sn === orderId || o.id === orderId);
    if (matched) {
      const check = isOrderIncomplete(matched);
      if (check.incomplete) {
        window.showToast(`Đơn #${escapeHtml(orderId)} chưa đủ dữ liệu (${escapeHtml(check.reason)}). Không thể in phiếu.`);
        return;
      }
    }
    const row = document.querySelector(`tr[data-ordersn="${orderId}"]`);
    const cb = row?.querySelector('.order-cb');
    const mobCb = document.querySelector(`.shv-ord-mob-cb[data-mob-ordersn="${orderId}"]`);
    if (cb || mobCb) {
      document.querySelectorAll('.order-cb, .shv-ord-mob-cb').forEach(c => { c.checked = false; });
      if (cb) cb.checked = true;
      if (mobCb) mobCb.checked = true;
      if (typeof window.updateSelectedOrdersCount === 'function') {
        window.updateSelectedOrdersCount();
      }
      syncSelectionScopeTransparency();
    }
    openModalPrintLabel();
  }

  function formatVietnamTimelineTime(epochMs) {
    const n = Number(epochMs);
    if (!Number.isFinite(n) || n <= 0) return '—';
    const vnDate = new Date(Math.trunc(n) + 7 * 3600 * 1000);
    const dd = String(vnDate.getUTCDate()).padStart(2, '0');
    const mm = String(vnDate.getUTCMonth() + 1).padStart(2, '0');
    const hh = String(vnDate.getUTCHours()).padStart(2, '0');
    const mi = String(vnDate.getUTCMinutes()).padStart(2, '0');
    return `${dd}/${mm} ${hh}:${mi}`;
  }

  function ensureOrdersTimelineColumnHeader(tbody) {
    if (typeof document.getElementById === 'function' && document.getElementById('orders-desktop-workbench-host')) {
      return;
    }
    try {
      const table =
        tbody && typeof tbody.closest === 'function'
          ? tbody.closest('table')
          : tbody?.parentElement;
      const headerRow =
        table && typeof table.querySelector === 'function'
          ? table.querySelector('thead tr')
          : null;
      if (headerRow && typeof headerRow.querySelector === 'function' && !headerRow.querySelector('[data-col="logistics-timeline"]')) {
        const ths = typeof headerRow.querySelectorAll === 'function' ? Array.from(headerRow.querySelectorAll('th')) : [];
        const anchorTh = ths.find((el) => /mã vận đơn/i.test(el?.textContent || el?.innerText || ''));
        if (anchorTh && typeof document.createElement === 'function') {
          const timelineTh = document.createElement('th');
          if (typeof timelineTh.setAttribute === 'function') {
            timelineTh.setAttribute('data-col', 'logistics-timeline');
            timelineTh.setAttribute('class', 'order-timeline-col-head');
          }
          timelineTh.innerText = 'Hành Trình';
          timelineTh.textContent = 'Hành Trình';
          if (typeof anchorTh.insertAdjacentElement === 'function') {
            anchorTh.insertAdjacentElement('afterend', timelineTh);
          } else if (typeof headerRow.insertBefore === 'function') {
            headerRow.insertBefore(timelineTh, anchorTh.nextSibling || null);
          }
        }
      }
      if (typeof document.querySelectorAll === 'function') {
        ['empty-orders-row', 'filter-empty-orders-row', 'orders-auth-error-row'].forEach((rowId) => {
          const row = typeof document.getElementById === 'function' ? document.getElementById(rowId) : null;
          const td = row && typeof row.querySelector === 'function' ? row.querySelector('td[colspan]') : null;
          if (td && typeof td.setAttribute === 'function') {
            td.setAttribute('colspan', '9');
          }
        });
      }
    } catch (_) {
      // Safe fallback in minimal DOM mocks
    }
  }

  function renderOrderTimelinePreviewCell(order) {
    const tl = order && order.logistics_timeline;
    const rawEvents = Array.isArray(tl?.events) ? tl.events : [];
    const events = rawEvents.filter((ev) => ev && !ev.isWarehouseEvent).slice(0, 2);
    const syncStatus = String(tl?.syncStatus || (events.length > 0 ? 'OK' : 'MISSING')).toUpperCase();
    const isStale = syncStatus === 'STALE' || Boolean(tl?.isStale);

    if (events.length > 0) {
      const staleBadge = isStale
        ? '<div class="order-timeline-status-row"><span class="order-timeline-badge-stale">Chậm cập nhật</span></div>'
        : '';
      const rowsHtml = events
        .map((ev, i) => {
          const isLatest = i === 0;
          const titleText = ev.title || ev.description || 'Cập nhật vận chuyển';
          const descSuffix =
            ev.description && ev.description !== ev.title
              ? ` — ${ev.description}`
              : '';
          const timeText = formatVietnamTimelineTime(ev.timestampMs);
          const locText = ev.location ? ` · ${ev.location}` : '';
          return `
            <div class="order-timeline-item ${isLatest ? 'order-timeline-item-latest' : 'order-timeline-item-prev'}">
              <span class="order-timeline-dot ${isLatest ? 'order-timeline-dot-active' : 'order-timeline-dot-muted'}"></span>
              <div class="order-timeline-body">
                <div class="order-timeline-title">${escapeHtml(titleText)}${descSuffix ? `<span class="order-timeline-desc-inline">${escapeHtml(descSuffix)}</span>` : ''}</div>
                <div class="order-timeline-meta">${escapeHtml(timeText)}${locText ? escapeHtml(locText) : ''}</div>
              </div>
            </div>
          `;
        })
        .join('');
      const totalEvents = Number(tl?.eventsCount || events.length);
      const moreHtml = totalEvents > 2
        ? `<div class="order-timeline-more">+${totalEvents - 2} mốc trước · Xem chi tiết</div>`
        : '';
      return `<div class="order-timeline-preview">${staleBadge}${rowsHtml}${moreHtml}</div>`;
    }

    if (syncStatus === 'ERROR') {
      return '<div class="order-timeline-empty order-timeline-error">Lỗi đồng bộ hành trình</div>';
    }
    if (syncStatus === 'SCHEMA_PENDING') {
      return '<div class="order-timeline-empty">Chờ kích hoạt hành trình</div>';
    }
    return '<div class="order-timeline-empty">Chưa có hành trình vận chuyển</div>';
  }

  function renderOrderDetailTimelineCard(order) {
    const tl = order && order.logistics_timeline;
    const rawEvents = Array.isArray(tl?.events) ? tl.events : [];
    const events = rawEvents.filter((ev) => ev && !ev.isWarehouseEvent);
    const syncStatus = String(tl?.syncStatus || (events.length > 0 ? 'OK' : 'MISSING')).toUpperCase();
    let statusBadgeHtml = '<span class="order-timeline-detail-badge">Chưa đồng bộ</span>';
    if (syncStatus === 'OK') {
      statusBadgeHtml = '<span class="order-timeline-detail-badge order-timeline-detail-badge-ok">Đã đồng bộ</span>';
    } else if (syncStatus === 'STALE' || tl?.isStale) {
      statusBadgeHtml = '<span class="order-timeline-detail-badge order-timeline-detail-badge-stale">Chậm cập nhật</span>';
    } else if (syncStatus === 'ERROR') {
      statusBadgeHtml = '<span class="order-timeline-detail-badge order-timeline-detail-badge-error">Lỗi đồng bộ</span>';
    } else if (syncStatus === 'SCHEMA_PENDING') {
      statusBadgeHtml = '<span class="order-timeline-detail-badge">Đang đồng bộ hành trình</span>';
    }

    const bodyHtml =
      events.length > 0
        ? `<div class="order-timeline-detail-list">${events
            .map((ev, i) => {
              const isLatest = i === 0;
              const titleText = ev.title || ev.description || 'Cập nhật vận chuyển';
              const descHtml =
                ev.description && ev.description !== ev.title
                  ? `<div class="order-timeline-detail-desc">${escapeHtml(ev.description)}</div>`
                  : '';
              const locHtml = ev.location ? ` · ${escapeHtml(ev.location)}` : '';
              return `
                <div class="order-timeline-item ${isLatest ? 'order-timeline-item-latest' : 'order-timeline-item-prev'}">
                  <span class="order-timeline-dot ${isLatest ? 'order-timeline-dot-active' : 'order-timeline-dot-muted'}"></span>
                  <div class="order-timeline-body">
                    <div class="order-timeline-title">${escapeHtml(titleText)}</div>
                    ${descHtml}
                    <div class="order-timeline-meta">${escapeHtml(formatVietnamTimelineTime(ev.timestampMs))}${locHtml}</div>
                  </div>
                </div>
              `;
            })
            .join('')}</div>`
        : `<div class="order-timeline-empty">${
            syncStatus === 'ERROR'
              ? 'Lỗi đồng bộ hành trình từ ĐVVC'
              : 'Chưa có hành trình vận chuyển thực tế từ ĐVVC'
          }</div>`;

    const lastSyncText = tl?.lastSyncedAt
      ? `Cập nhật lúc ${escapeHtml(formatVietnamTimelineTime(tl.lastSyncedAt))}`
      : 'Tách biệt với trạng thái kho nội bộ';

    const orderSn = String(order?.order_sn || order?.id || '').trim();
    const shopId =
      order?.shop_id != null
        ? String(order.shop_id).trim()
        : order?.shopId != null
          ? String(order.shopId).trim()
          : '';
    const channel = order?.channel ? String(order.channel).trim().toLowerCase() : '';
    const canManualRefresh = Boolean(
      orderSn && shopId && (channel === 'shopee' || channel === 'lazada' || channel === 'tiktok')
    );
    const refreshBtnHtml = canManualRefresh
      ? `<button type="button" class="order-timeline-refresh-btn" data-order-sn="${escapeHtml(orderSn)}" data-shop-id="${escapeHtml(shopId)}" data-channel="${escapeHtml(channel)}" onclick="window.refreshOrderDetailTimeline && window.refreshOrderDetailTimeline(this); return false;">Cập nhật</button>`
      : '';

    return `
      <div class="order-detail-timeline-card" data-order-sn="${escapeHtml(orderSn)}">
        <div class="order-timeline-detail-header">
          <div class="order-timeline-detail-title">Hành Trình Vận Chuyển Thực Tế</div>
          <div class="order-timeline-detail-actions">
            ${statusBadgeHtml}
            ${refreshBtnHtml}
          </div>
        </div>
        ${bodyHtml}
        <div class="order-timeline-detail-foot">${lastSyncText}</div>
      </div>
    `;
  }

  let orderDetailTimelineRequestSeq = 0;
  const refreshingTimelineKeys = new Set();

  function waitTimelineMs(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function isOrderDetailModalStillActive(expectedOrderSn) {
    if (document.body && typeof document.body.getAttribute === 'function') {
      const activeView = document.body.getAttribute('data-active-view');
      if (activeView && activeView !== 'view-order-list') {
        return false;
      }
    }
    const modal = typeof document.getElementById === 'function' ? document.getElementById('modal-view-items') : null;
    if (modal) {
      const inlineDisp = modal.style && modal.style.display;
      const hasOpenClass = Boolean(modal.classList && typeof modal.classList.contains === 'function' && modal.classList.contains('open'));
      if (inlineDisp === 'none' && !hasOpenClass) return false;
      if (inlineDisp !== 'flex' && inlineDisp !== 'block' && !hasOpenClass && typeof window.getComputedStyle === 'function') {
        const compDisp = window.getComputedStyle(modal).display;
        if (compDisp === 'none') return false;
      }
    }
    const listEl = typeof document.getElementById === 'function' ? document.getElementById('modal-view-items-list') : null;
    const existingCard =
      listEl && typeof listEl.querySelector === 'function'
        ? listEl.querySelector('.order-detail-timeline-card')
        : null;
    if (existingCard && expectedOrderSn) {
      const cardOrderSn = existingCard.getAttribute('data-order-sn');
      if (cardOrderSn && cardOrderSn !== expectedOrderSn) {
        return false;
      }
    }
    return true;
  }

  function updateDesktopOrderTimelineRow(orderSn, orderObj) {
    const tbody = typeof document.getElementById === 'function' ? document.getElementById('orders-table-tbody') : null;
    if (!tbody || typeof tbody.querySelectorAll !== 'function') return;
    const checkboxes = tbody.querySelectorAll('input.order-cb');
    for (const cb of checkboxes) {
      if (!cb || typeof cb.getAttribute !== 'function') continue;
      if (cb.getAttribute('data-ordersn') !== orderSn) continue;
      const row = typeof cb.closest === 'function' ? cb.closest('tr') : null;
      const cell = row && typeof row.querySelector === 'function' ? row.querySelector('.order-timeline-cell') : null;
      if (cell) {
        cell.innerHTML = renderOrderTimelinePreviewCell(orderObj);
      }
      break;
    }
  }

  async function refreshOrderDetailTimeline(triggerEl) {
    const isDomBtn = Boolean(triggerEl && typeof triggerEl.getAttribute === 'function');
    const orderSn = String(
      (isDomBtn ? triggerEl.getAttribute('data-order-sn') : triggerEl?.orderSn || triggerEl?.order_sn) || ''
    ).trim();
    const shopId = String(
      (isDomBtn ? triggerEl.getAttribute('data-shop-id') : triggerEl?.shopId || triggerEl?.shop_id) || ''
    ).trim();
    const channel = String(
      (isDomBtn ? triggerEl.getAttribute('data-channel') : triggerEl?.channel) || ''
    )
      .trim()
      .toLowerCase();
    if (!orderSn || !shopId || !channel) {
      return { ok: false, error: 'MISSING_ORDER_IDENTITY' };
    }
    const requester = getApiRequester();
    if (!requester) {
      return { ok: false, error: 'NO_REQUESTER' };
    }
    const lockKey = `${channel}:${shopId}:${orderSn}`;
    if (refreshingTimelineKeys.has(lockKey)) {
      return { ok: false, skipped: 'IN_FLIGHT' };
    }
    refreshingTimelineKeys.add(lockKey);
    const reqSeq = ++orderDetailTimelineRequestSeq;
    const prevBtnHtml = isDomBtn ? triggerEl.innerHTML : '';
    if (isDomBtn) {
      triggerEl.disabled = true;
      triggerEl.innerHTML = 'Đang cập nhật...';
    }
    try {
      if (channel === 'tiktok') {
        const cmdRes = await requester('POST', '/api/v1/channels/tiktok/bridge/commands', {
          body: {
            shopId,
            type: 'SYNC_ORDERS',
            orderSns: [orderSn],
            maxPages: 1,
            limit: 20,
            requestedFrom: 'order_detail_timeline',
          },
        });
        const cmdId = cmdRes?.json?.data?.command?.id;
        if (!cmdRes || !cmdRes.ok || !cmdId) {
          const errMsg = cmdRes?.json?.error?.message || `HTTP ${cmdRes?.status || 0}`;
          if (typeof window.showToast === 'function' && (!isDomBtn || isOrderDetailModalStillActive(orderSn))) {
            window.showToast(`Không gửi được lệnh đồng bộ TikTok: ${errMsg}`, 'error');
          }
          return { ok: false, error: errMsg };
        }
        if (typeof window.showToast === 'function' && (!isDomBtn || isOrderDetailModalStillActive(orderSn))) {
          window.showToast('Đã gửi lệnh đồng bộ hành trình TikTok tới cầu nối PC...', 'info', 4000);
        }
        let finalCmd = cmdRes.json.data.command;
        for (let attempt = 0; attempt < 26; attempt++) {
          if (reqSeq !== orderDetailTimelineRequestSeq || (isDomBtn && !isOrderDetailModalStillActive(orderSn))) {
            return { ok: false, skipped: 'MODAL_CLOSED_OR_SUPERSEDED' };
          }
          if (finalCmd && (finalCmd.status === 'COMPLETED' || finalCmd.status === 'FAILED' || finalCmd.status === 'REAUTH_REQUIRED')) {
            break;
          }
          await waitTimelineMs(1500);
          if (reqSeq !== orderDetailTimelineRequestSeq || (isDomBtn && !isOrderDetailModalStillActive(orderSn))) {
            return { ok: false, skipped: 'MODAL_CLOSED_OR_SUPERSEDED' };
          }
          const pollRes = await requester(
            'GET',
            `/api/v1/channels/tiktok/bridge/commands/${encodeURIComponent(cmdId)}?shopId=${encodeURIComponent(shopId)}`
          );
          if (!pollRes) {
            return { ok: false, error: 'NETWORK_ERROR' };
          }
          const pollStatus = Number(pollRes.status || 0);
          if (pollStatus === 401 || pollStatus === 403 || pollStatus === 404 || pollStatus === 429 || pollStatus === 507) {
            const abortMsg = pollRes?.json?.error?.message || `HTTP ${pollStatus}`;
            if (typeof window.showToast === 'function' && (!isDomBtn || isOrderDetailModalStillActive(orderSn))) {
              window.showToast(`Dừng chờ đồng bộ TikTok: ${abortMsg}`, 'warning', 4500);
            }
            return { ok: false, error: abortMsg, httpStatus: pollStatus };
          }
          if (pollRes.ok && pollRes.json?.data?.command) {
            finalCmd = pollRes.json.data.command;
          }
        }
        if (reqSeq !== orderDetailTimelineRequestSeq || (isDomBtn && !isOrderDetailModalStillActive(orderSn))) {
          return { ok: false, skipped: 'MODAL_CLOSED_OR_SUPERSEDED' };
        }
        if (!finalCmd || finalCmd.status !== 'COMPLETED') {
          const errMsg =
            finalCmd?.status === 'REAUTH_REQUIRED'
              ? 'Phiên TikTok Seller Center trên PC cần đăng nhập lại hoặc xử lý CAPTCHA.'
              : finalCmd?.errorMessage || 'Cầu nối PC chưa hoàn tất đồng bộ TikTok trong thời gian chờ.';
          if (typeof window.showToast === 'function') {
            window.showToast(`${errMsg}`, 'warning', 5000);
          }
          return { ok: false, error: errMsg };
        }
      } else {
        const recRes = await requester('POST', '/api/v1/orders/reconcile-logistics-timeline', {
          body: {
            shopId,
            channel,
            orderSns: [orderSn],
            limit: 1,
            dryRun: false,
            forceRefresh: true,
          },
        });
        if (!recRes || !recRes.ok) {
          const errMsg = recRes?.json?.error?.message || `HTTP ${recRes?.status || 0}`;
          if (typeof window.showToast === 'function' && (!isDomBtn || isOrderDetailModalStillActive(orderSn))) {
            window.showToast(`Lỗi cập nhật hành trình: ${errMsg}`, 'error');
          }
          return { ok: false, error: errMsg };
        }
      }

      if (reqSeq !== orderDetailTimelineRequestSeq) {
        return { ok: false, skipped: 'SUPERSEDED' };
      }
      const qs = `?shop_id=${encodeURIComponent(shopId)}&channel=${encodeURIComponent(channel)}`;
      const detailRes = await requester('GET', `/api/v1/orders/${encodeURIComponent(orderSn)}/logistics-timeline${qs}`);
      if (!detailRes || !detailRes.ok || !detailRes.json?.data?.timeline) {
        const errMsg = detailRes?.json?.error?.message || `HTTP ${detailRes?.status || 0}`;
        if (typeof window.showToast === 'function' && (!isDomBtn || isOrderDetailModalStillActive(orderSn))) {
          window.showToast(`Chưa đọc được hành trình mới: ${errMsg}`, 'warning');
        }
        return { ok: false, error: errMsg };
      }

      const nextData = detailRes.json.data;
      const nextTimeline = nextData.timeline;
      const updateOrderObj = (ord) => {
        if (!ord) return;
        const ordSn = String(ord.order_sn || ord.id || '').trim();
        if (ordSn !== orderSn) return;
        ord.logistics_timeline = nextTimeline;
        if (
          nextData.trackingNumber &&
          (!ord.tracking_number ||
            /^OFG\d{8,}$/i.test(String(ord.tracking_number || '').trim()) ||
            !classifyOrderDisplayState(ord).hasRealTracking)
        ) {
          ord.tracking_number = nextData.trackingNumber;
        }
        if (nextData.shippingCarrier && !ord.shipping_carrier) {
          ord.shipping_carrier = nextData.shippingCarrier;
        }
      };
      const baseOrders = Array.isArray(window.__OMIHUB_LIVE_STATE__?.orders) ? window.__OMIHUB_LIVE_STATE__.orders : [];
      baseOrders.forEach(updateOrderObj);
      getActiveOrdersPool().forEach(updateOrderObj);
      const matched =
        getActiveOrdersPool().find((o) => String(o?.order_sn || o?.id || '').trim() === orderSn) ||
        baseOrders.find((o) => String(o?.order_sn || o?.id || '').trim() === orderSn) ||
        { order_sn: orderSn, shop_id: shopId, channel, logistics_timeline: nextTimeline };

      updateDesktopOrderTimelineRow(orderSn, matched);
      notifyOrdersMobile('sync');

      const stillActive = reqSeq === orderDetailTimelineRequestSeq && (!isDomBtn || isOrderDetailModalStillActive(orderSn));
      if (!stillActive) {
        return { ok: true, timeline: nextTimeline, skippedUiUpdate: true };
      }

      const listEl = document.getElementById('modal-view-items-list');
      const existingCard =
        listEl && typeof listEl.querySelector === 'function'
          ? listEl.querySelector('.order-detail-timeline-card')
          : null;
      if (existingCard && existingCard.getAttribute('data-order-sn') === orderSn) {
        existingCard.outerHTML = renderOrderDetailTimelineCard(matched);
      }

      if (typeof window.showToast === 'function') {
        if (Number(nextTimeline.eventsCount || 0) > 0) {
          window.showToast(`Đã cập nhật hành trình (${Number(nextTimeline.eventsCount)} mốc)`, 'success', 3500);
        } else {
          window.showToast('Đã kiểm tra ĐVVC — chưa có mốc hành trình mới', 'info', 3500);
        }
      }
      return { ok: true, timeline: nextTimeline };
    } catch (err) {
      const msg = err?.message || 'Lỗi không xác định';
      if (typeof window.showToast === 'function' && (!isDomBtn || isOrderDetailModalStillActive(orderSn))) {
        window.showToast(`Lỗi cập nhật hành trình: ${msg}`, 'error');
      }
      return { ok: false, error: msg };
    } finally {
      refreshingTimelineKeys.delete(lockKey);
      if (isDomBtn && triggerEl.isConnected) {
        triggerEl.disabled = false;
        triggerEl.innerHTML = prevBtnHtml || 'Cập nhật';
      }
    }
  }

  function viewOrderDetail(orderId) {
    const orders = getActiveOrdersPool();
    const matched = orders.find(o => o.order_sn === orderId || o.id === orderId);
    if (matched) {
      renderItemsInQuickView([matched], false);
      window.openModal('modal-view-items');

      const requester = getApiRequester();
      const tl = matched.logistics_timeline;
      const needsHydrate =
        !tl || (Number(tl.eventsCount || 0) > (Array.isArray(tl.events) ? tl.events.length : 0));
      if (requester && needsHydrate && matched.order_sn) {
        const reqSeq = ++orderDetailTimelineRequestSeq;
        const expectedOrderSn = String(matched.order_sn || matched.id || '');
        const params = [];
        if (matched.shop_id) params.push(`shop_id=${encodeURIComponent(matched.shop_id)}`);
        if (matched.channel) params.push(`channel=${encodeURIComponent(matched.channel)}`);
        const qs = params.length > 0 ? `?${params.join('&')}` : '';
        Promise.resolve(
          requester('GET', `/api/v1/orders/${encodeURIComponent(matched.order_sn)}/logistics-timeline${qs}`)
        )
          .then((res) => {
            if (reqSeq !== orderDetailTimelineRequestSeq) return;
            if (res && res.ok && res.json && res.json.data && res.json.data.timeline) {
              matched.logistics_timeline = res.json.data.timeline;
              const listEl = document.getElementById('modal-view-items-list');
              const existingCard =
                listEl && typeof listEl.querySelector === 'function'
                  ? listEl.querySelector('.order-detail-timeline-card')
                  : null;
              if (
                existingCard &&
                existingCard.getAttribute('data-order-sn') === expectedOrderSn
              ) {
                existingCard.outerHTML = renderOrderDetailTimelineCard(matched);
              }
            }
          })
          .catch(() => {});
      }
    } else {
      window.showToast(`Chi tiết đơn hàng #${escapeHtml(orderId)}`);
    }
  }

  function formatRelativeOrderAge(epochMs) {
    if (!Number.isFinite(epochMs) || epochMs <= 0) return '—';
    const diffMins = Math.max(1, Math.floor((Date.now() - epochMs) / 60000));
    if (diffMins < 60) return `${diffMins} phút trước`;
    const diffHours = Math.floor(diffMins / 60);
    if (diffHours < 24) return `${diffHours} giờ trước`;
    return `${Math.floor(diffHours / 24)} ngày trước`;
  }

  function renderOrdersTable(orders) {
    const tbody = document.getElementById('orders-table-tbody');
    if (!tbody) return;
    if (!tbody.__shvPreviewLabelBound && typeof tbody.addEventListener === 'function') {
      tbody.__shvPreviewLabelBound = true;
      tbody.addEventListener('click', (ev) => {
        const previewBtn = ev?.target?.closest?.('.shv-btn-preview-label');
        if (!previewBtn) return;
        const orderSn = previewBtn.getAttribute('data-ordersn') || '';
        const shopId = previewBtn.getAttribute('data-shopid') || '';
        if (orderSn && window.OmiHubPrintManager && typeof window.OmiHubPrintManager.previewOrderLabel === 'function') {
          window.OmiHubPrintManager.previewOrderLabel(orderSn, shopId);
        }
      });
    }
    ensureOrdersTimelineColumnHeader(tbody);

    const existingRows = tbody.querySelectorAll('tr:not(#empty-orders-row):not(#filter-empty-orders-row):not(#orders-auth-error-row)');
    existingRows.forEach(r => r.remove());

    const emptyRow = document.getElementById('empty-orders-row');
    const filterEmptyRow = document.getElementById('filter-empty-orders-row');
    const authRow = document.getElementById('orders-auth-error-row');
    if (authRow) authRow.remove();

    const validOrders = Array.isArray(orders)
      ? orders.filter(o => !/^(SHP_|LZD_|TTS_)\d+$/.test(o.order_sn || ''))
      : [];
    if (validOrders.length > 0 && window.__OMIHUB_LIVE_STATE__) {
      window.__OMIHUB_LIVE_STATE__.ordersLoadedOnce = true;
    }

    const selCountEl = document.getElementById('selected-orders-count');
    if (selCountEl && selCountEl.closest && selCountEl.closest('.shv-oms-selected-pill')) {
      selCountEl.textContent = '0';
    } else if (selCountEl && selCountEl.parentElement) {
      selCountEl.parentElement.innerHTML = `Đã chọn: <strong id="selected-orders-count" style="color:var(--primary);">0</strong> / ${validOrders.length} đơn`;
    }

    if (validOrders.length === 0) {
      const loadErr = window.__OMIHUB_LIVE_STATE__ && window.__OMIHUB_LIVE_STATE__.ordersLoadError;
      if (loadErr) {
        renderOrdersLoadError(loadErr);
        return;
      }
      document.getElementById('orders-load-error-row')?.remove();
      clearOrdersLoadErrorBanner();
      if (emptyRow) emptyRow.style.display = 'table-row';
      if (filterEmptyRow) filterEmptyRow.style.display = 'none';
      notifyOrdersMobile('sync');
      return;
    }
    document.getElementById('orders-load-error-row')?.remove();
    if (!(window.__OMIHUB_LIVE_STATE__ && window.__OMIHUB_LIVE_STATE__.ordersLoadError)) {
      clearOrdersLoadErrorBanner();
    }
    if (emptyRow) emptyRow.style.display = 'none';

    const shopMap = buildOrderShopNameMap();
    const enh = window.OmiHubOrderRowEnhancements;
    const whMap = enh && typeof enh.buildWarehouseProductMap === 'function' ? enh.buildWarehouseProductMap() : null;
    const orderedRows = enh && typeof enh.sortOrdersList === 'function'
      ? enh.sortOrdersList(validOrders, activeAdvancedFilters.sortOrder)
      : validOrders;
    const rowBatchContainer = typeof document.createDocumentFragment === 'function'
      ? document.createDocumentFragment()
      : tbody;

    orderedRows.forEach((order, idx) => {
      const tr = document.createElement('tr');
      const orderId = order.order_sn || order.id || '';
      const channel = order.channel ? String(order.channel).trim().toLowerCase() : '';
      const carrier = order.shipping_carrier ? String(order.shipping_carrier).trim() : '';
      const isExpress = carrier ? /instant|hỏa tốc|trong ngày|now|grab|aha/i.test(carrier) : false;
      const cls = classifyOrderDisplayState(order);

      const shopIdKey = order.shop_id != null ? String(order.shop_id).trim() : (order.shopId != null ? String(order.shopId).trim() : '');
      const resolvedShopName = (shopIdKey && shopMap.get(shopIdKey)) || order.shop_name || (shopIdKey ? `Shop #${shopIdKey}` : 'Chưa rõ shop');
      const buyerNameRaw = order.buyer_username || order.buyer_name || '';

      const firstItem = Array.isArray(order.items) && order.items.length > 0 ? order.items[0] : null;
      const itemName = firstItem ? firstItem.item_name : (orderId ? `Đơn hàng #${orderId}` : 'Đơn hàng');
      const itemSku = firstItem ? (firstItem.sku || firstItem.item_name || 'N/A') : (order.sku || 'N/A');
      const itemQty = firstItem ? (firstItem.quantity || 1) : 1;
      const itemPrice = firstItem ? Number(firstItem.price ?? firstItem.item_price ?? 0) : 0;
      const extraItemsCount = Array.isArray(order.items) && order.items.length > 1 ? ` (+${order.items.length - 1} món)` : '';

      const hasPackVideo = Boolean(order.pack_proof_video_key && String(order.pack_proof_video_key).trim());
      const payInfo = formatOrderPaymentDisplay(order);
      tr.setAttribute('data-mainstatus', cls.mainStatus);
      tr.setAttribute('data-substatus', cls.subStatus);
      tr.setAttribute('data-ordersn', orderId);
      tr.setAttribute('data-channel', channel);
      tr.setAttribute('data-carrier', carrier.toLowerCase());
      tr.setAttribute('data-hasvideo', hasPackVideo ? 'has-video' : 'no-video');
      tr.setAttribute('data-isexpress', isExpress ? 'true' : 'false');
      tr.setAttribute(
        'data-search',
        `${orderId} ${channel} ${resolvedShopName} ${carrier} ${cls.tracking} ${cls.packageNumber} ${itemName} ${itemSku} ${buyerNameRaw} ${cls.statusLabel} ${payInfo.label} ${order.payment_method_raw || ''}`
      );

      const channelBadge = channel === 'shopee'
        ? '<span class="status-badge" style="background:#ff5722; color:#fff; font-size:10px; padding:2px 6px; border-radius:4px;">Shopee</span>'
        : channel === 'lazada'
        ? '<span class="status-badge" style="background:#0f146d; color:#fff; font-size:10px; padding:2px 6px; border-radius:4px;">Lazada</span>'
        : channel === 'tiktok'
        ? '<span class="status-badge" style="background:#000; color:#fff; font-size:10px; padding:2px 6px; border-radius:4px;">TikTok</span>'
        : (channel ? `<span class="status-badge" style="background:#64748b; color:#fff; font-size:10px; padding:2px 6px; border-radius:4px;">${escapeHtml(channel.toUpperCase())}</span>` : '<span class="status-badge" style="background:#94a3b8; color:#fff; font-size:10px; padding:2px 6px; border-radius:4px;">Chưa rõ sàn</span>');

      const expressBadge = isExpress
        ? '<span class="status-badge" style="background:#fee2e2; color:#dc2626; font-size:10px; font-weight:700; border:1px solid #fecaca; padding:1px 6px; border-radius:4px;">HỎA TỐC</span>'
        : '';

      const carrierDisplay = carrier
        ? `<div style="font-size:11px; color:#64748b; margin-top:2px;">${escapeHtml(carrier)}</div>`
        : `<div style="font-size:11px; color:#94a3b8; margin-top:2px; font-style:italic;">Chưa gán đơn vị VC</div>`;

      const packageSubline = cls.packageNumber && (!cls.hasRealTracking || cls.packageNumber !== cls.tracking)
        ? `<div style="font-size:10.5px; color:#64748b; font-family:monospace; margin-top:2px;">Mã kiện sàn: ${escapeHtml(cls.packageNumber)}</div>`
        : '';

      const enh = window.OmiHubOrderRowEnhancements;
      const pm = window.OmiHubPrintManager;
      const hasLabelPdf = pm && typeof pm.hasOrderPrinted === 'function'
        ? pm.hasOrderPrinted(order)
        : (Boolean(order.label_r2_key && String(order.label_r2_key).trim()) || String(order.warehouse_status || '').toUpperCase() === 'DA_IN_DON');
      const printCount = pm && typeof pm.getOrderPrintCount === 'function'
        ? pm.getOrderPrintCount(order)
        : (hasLabelPdf ? 1 : 0);
      const unprintedWarnHtml = enh && typeof enh.renderUnprintedShippedWarningHtml === 'function'
        ? enh.renderUnprintedShippedWarningHtml(order, cls, hasLabelPdf)
        : '';
      const trackingCopyBtn = enh ? enh.renderCopyButtonHtml(cls.tracking, 'mã vận đơn') : '';
      const trackingLine = cls.hasRealTracking
        ? `<div class="shv-copyable-line" style="font-weight:700; font-size:12px; color:#0f172a; font-family:monospace; margin-top:4px;"><span>${escapeHtml(cls.tracking)}</span>${trackingCopyBtn}</div>${packageSubline}`
        : cls.packageNumber
        ? `<div style="color:#94a3b8; font-size:11.5px; font-style:italic; margin-top:4px;">Chưa có MVĐ</div>${packageSubline}`
        : `<div style="color:#94a3b8; font-size:11.5px; font-style:italic; margin-top:4px;">Chưa có MVĐ</div>`;

      const logisticsCellHtml = `
        <div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;">${cls.statusBadge}${unprintedWarnHtml}</div>
        ${trackingLine}
        ${carrierDisplay}
      `;

      const itemsArray = Array.isArray(order.items) ? order.items : [];
      const calcItemsTotal = itemsArray.reduce((sum, it) => sum + (Number(it?.price ?? it?.item_price ?? 0) * Number(it?.quantity || 1)), 0);
      const rawOrderTotal = Number(order.total_amount ?? 0);
      const totalAmountHtml = (cls.isIncomplete && rawOrderTotal <= 0 && itemsArray.length === 0)
        ? `<div style="font-weight:700; font-size:12px; color:#b45309;">Chưa xác minh giá</div>`
        : (cls.isIncomplete && rawOrderTotal <= 0 && calcItemsTotal > 0)
        ? `<div style="font-weight:700; font-size:12px; color:#b45309;">0 đ <span style="font-size:10px; font-weight:600;">(SP: ${calcItemsTotal.toLocaleString('vi-VN')} đ)</span></div>`
        : `<div style="font-weight:700; font-size:12.5px; color:#0f172a;">${(rawOrderTotal > 0 ? rawOrderTotal : calcItemsTotal).toLocaleString('vi-VN')} đ</div>`;

      const paymentDisplay = payInfo.html;

      const buyerDisplay = buyerNameRaw
        ? `<div style="font-size:11.5px; color:#2563eb; font-weight:600; margin-top:3px;">${escapeHtml(buyerNameRaw)}</div>`
        : `<div style="font-size:11px; color:#94a3b8; font-style:italic; margin-top:3px;">Chưa có tên khách</div>`;

      const createdMs = Number(order.created_at || 0);
      const isPendingSourceDate =
        createdMs <= 0 || String(order.source_created_at_status || '') === 'PENDING_SOURCE_VERIFICATION';
      const createdDateObj = !isPendingSourceDate ? new Date(createdMs) : null;
      const isValidCreatedDate = Boolean(createdDateObj && !Number.isNaN(createdDateObj.getTime()));
      const createdDisplay = isValidCreatedDate
        ? `${createdDateObj.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Ho_Chi_Minh' })} - ${createdDateObj.toLocaleDateString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' })}`
        : 'Chờ xác minh ngày nguồn';
      const relAge = isValidCreatedDate ? formatRelativeOrderAge(createdMs) : '';
      const rawVariant = firstItem ? String(firstItem.variant_name || firstItem.model_name || firstItem.variation_name || '').trim() : '';
      const variantName = rawVariant && rawVariant.toLowerCase() !== String(itemName || '').trim().toLowerCase() ? rawVariant : '';
      const qtyHtml = Number(itemQty) > 1
        ? `<span class="shv-ord-qty-hot">× ${escapeHtml(itemQty)}</span>`
        : `× ${escapeHtml(itemQty)}`;
      const resolvedItemInfo = enh && typeof enh.resolveOrderDisplayItemName === 'function'
        ? enh.resolveOrderDisplayItemName(firstItem, itemName, whMap)
        : { displayName: itemName, isWarehouseName: false, marketplaceName: itemName };

      if (document.getElementById('orders-desktop-workbench-host') && window.OmiHubOrdersDesktop && typeof window.OmiHubOrdersDesktop.renderOrderRowHtml === 'function') {
        const pSt = window.OmiHubOrderPeriodHistory && typeof window.OmiHubOrderPeriodHistory.getPaginationState === 'function'
          ? window.OmiHubOrderPeriodHistory.getPaginationState()
          : null;
        const startRow = pSt ? (((Number(pSt.loadedPage || 1) - 1) * Number(pSt.limit || 200)) + 1) : 1;
        tr.innerHTML = window.OmiHubOrdersDesktop.renderOrderRowHtml(order, idx, {
          coreCls: cls,
          pay: payInfo,
          shopMap,
          resolveItemName: (it, fb) => (enh && typeof enh.resolveOrderDisplayItemName === 'function'
            ? enh.resolveOrderDisplayItemName(it, fb, whMap)
            : { displayName: fb, isWarehouseName: false, marketplaceName: fb }),
          formatRelAge: formatRelativeOrderAge,
          startRowNum: startRow,
          warnUnprinted: unprintedWarnHtml,
        });
        rowBatchContainer.appendChild(tr);
        return;
      }

      const actionButtonsHtml = `
        <div style="display:flex; gap:4px; justify-content:flex-end; align-items:center; flex-wrap:wrap;">
          ${cls.canPrepare
            ? `<button class="btn btn-primary" style="padding:4px 10px; font-size:11.5px; font-weight:700; border-radius:6px;" onclick="singlePrepareOrder('${escapeHtml(orderId)}', this)">Chuẩn bị</button>`
            : ''}
          ${(!cls.isIncomplete && cls.hasRealTracking && cls.mainStatus !== 'da-huy')
            ? `<button class="btn btn-outline" style="padding:4px 8px; font-size:11.5px; font-weight:600;" onclick="openSingleOrderPrint('${escapeHtml(orderId)}')">${hasLabelPdf ? 'In lại' : 'In'}</button>`
            : ''}
          ${(hasLabelPdf && order.label_r2_key)
            ? `<button type="button" class="btn btn-outline shv-btn-preview-label" style="padding:4px 8px; font-size:11.5px; font-weight:600; color:#15803d; border-color:#86efac;" data-ordersn="${escapeHtml(orderId)}" data-shopid="${escapeHtml(order.shop_id || '')}">Xem tem</button>`
            : ''}
          <button class="btn btn-secondary" style="padding:4px 8px; font-size:11.5px;" onclick="viewOrderDetail('${escapeHtml(orderId)}')">Chi tiết</button>
        </div>
      `;

      tr.innerHTML = `
        <td style="width:40px; text-align:center;">
          <div style="display:flex; flex-direction:column; align-items:center; gap:4px;">
            <input type="checkbox" class="order-cb" data-ordersn="${escapeHtml(orderId)}" style="cursor:pointer;" onchange="if(typeof updateSelectedOrdersCount==='function') updateSelectedOrdersCount();"/>
            <span style="font-size:10.5px; font-weight:600; color:#94a3b8;">${idx + 1}</span>
          </div>
        </td>
        <td>
          <div style="display:flex; align-items:flex-start; gap:10px;">
            <div style="width:40px; height:40px; border-radius:6px; background:#f1f5f9; border:1px solid #e2e8f0; display:flex; align-items:center; justify-content:center; overflow:hidden; flex-shrink:0;">
              ${renderSafeOrderThumbHtml(firstItem && firstItem.image_url, 18)}
            </div>
            <div>
              ${variantName ? `<div class="shv-ord-variant-pill">${escapeHtml(variantName)}</div>` : ''}
              <div style="font-weight:600; font-size:12.5px; color:#0f172a; line-height:1.3;" title="${escapeHtml(resolvedItemInfo.marketplaceName)}">${resolvedItemInfo.isWarehouseName ? '<span class="shv-wh-name-badge">Kho</span> ' : ''}${escapeHtml(resolvedItemInfo.displayName)}${extraItemsCount}</div>
              <div style="font-size:11px; color:#64748b; margin-top:2px;" class="shv-copyable-line">SKU: <span style="font-family:monospace; color:#334155;">${escapeHtml(itemSku)}</span>${enh ? enh.renderCopyButtonHtml(itemSku, 'SKU') : ''}${itemPrice > 0 ? ` · ${itemPrice.toLocaleString('vi-VN')} đ` : ''} ${qtyHtml}</div>
            </div>
          </div>
        </td>
        <td>
          <div class="shv-copyable-line" style="font-weight:700; font-size:12.5px; color:var(--primary); font-family:monospace;"><span>${orderId ? escapeHtml(orderId) : '<span style="color:#94a3b8; font-style:italic;">Chưa có mã</span>'}</span>${enh && orderId ? enh.renderCopyButtonHtml(orderId, 'mã đơn') : ''}</div>
          <div style="display:flex; align-items:center; gap:4px; flex-wrap:wrap; margin-top:4px;">
            ${expressBadge}
            <span style="font-size:10.5px; color:#475569; background:#f1f5f9; padding:1px 6px; border-radius:4px;">${escapeHtml(cls.warehouseLabel)}</span>
            ${hasLabelPdf ? `<span class="shv-ord-label-badge">Đã in${printCount > 1 ? ` (${printCount})` : ''}</span>` : ''}
            ${hasPackVideo ? '<span style="font-size:10.5px; color:#047857; background:#ecfdf5; padding:1px 6px; border-radius:4px;">Video</span>' : ''}
          </div>
          ${enh ? enh.renderInternalNoteHtml(order, 'desktop') : ''}
        </td>
        <td>
          ${totalAmountHtml}
          ${paymentDisplay}
        </td>
        <td>
          ${logisticsCellHtml}
        </td>
        <td class="order-timeline-cell" data-label="Hành Trình">
          ${enh ? enh.renderDeadlineHtml(order, cls) : ''}
          ${renderOrderTimelinePreviewCell(order)}
        </td>
        <td>
          <div style="font-size:12px; font-weight:700; color:#0f172a;">${escapeHtml(relAge || createdDisplay)}</div>
          ${relAge ? `<div style="font-size:11px; color:#64748b; margin-top:2px;">${createdDisplay}</div>` : ''}
        </td>
        <td>
          <div style="display:flex; align-items:center; gap:4px; flex-wrap:wrap;">
            ${channelBadge}
            <span style="font-size:11.5px; font-weight:700; color:#0f172a; max-width:140px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;" title="${escapeHtml(resolvedShopName)}">${escapeHtml(resolvedShopName)}</span>
          </div>
          ${buyerDisplay}
        </td>
        <td style="text-align:right;">
          ${actionButtonsHtml}
        </td>
      `;

      rowBatchContainer.appendChild(tr);
    });

    if (rowBatchContainer !== tbody) {
      tbody.appendChild(rowBatchContainer);
    }

    applyOrderFilters();
    syncSelectionScopeTransparency();
    if (document.getElementById('orders-desktop-workbench-host') && window.OmiHubOrdersDesktop) {
      const pSt = window.OmiHubOrderPeriodHistory && typeof window.OmiHubOrderPeriodHistory.getPaginationState === 'function'
        ? window.OmiHubOrderPeriodHistory.getPaginationState()
        : null;
      if (typeof window.OmiHubOrdersDesktop.renderServerPager === 'function') {
        const lim = Number((pSt && pSt.limit) || 200);
        const tot = Number((pSt && pSt.totalServer !== null ? pSt.totalServer : validOrders.length) || 0);
        window.OmiHubOrdersDesktop.renderServerPager({
          page: Number((pSt && pSt.loadedPage) || 1),
          totalPages: Math.max(1, Math.ceil(tot / lim)),
          hasNext: Boolean(pSt && pSt.hasNext),
        });
      }
      if (typeof window.OmiHubOrdersDesktop.renderFilterChips === 'function') {
        window.OmiHubOrdersDesktop.renderFilterChips({
          ...activeAdvancedFilters,
          isInstant: Boolean(document.getElementById('cb-filter-instant')?.checked),
        });
      }
    }
  }

  function updateOrderTabCounters(orders) {
    if (!Array.isArray(orders)) return;
    const validOrders = orders.filter(o => !/^(SHP_|LZD_|TTS_)\d+$/.test(o.order_sn || ''));

    let allCount = validOrders.length;
    let readyCount = 0;
    let shippingCount = 0;
    let deliveredCount = 0;
    let completedCount = 0;
    let cancelledCount = 0;
    let returnCount = 0;

    let unpaidCount = 0;
    let pendingCount = 0;
    let processedCount = 0;
    let packedCount = 0;
    let expressCount = 0;

    validOrders.forEach(order => {
      const carrier = String(order.shipping_carrier || '');
      const isExpress = /instant|hỏa tốc|trong ngày|now|grab|aha/i.test(carrier);
      const cls = classifyOrderDisplayState(order);

      if (cls.isReturn) {
        returnCount++;
      }
      if (cls.mainStatus === 'cho-lay-hang') {
        readyCount++;
        if (isExpress) expressCount++;
        if (cls.subStatus === 'cho-thanh-toan') {
          unpaidCount++;
        } else if (cls.subStatus === 'da-dong-goi') {
          packedCount++;
        } else if (cls.subStatus === 'da-xu-ly') {
          processedCount++;
        } else {
          pendingCount++;
        }
      } else if (cls.mainStatus === 'dang-giao') {
        shippingCount++;
      } else if (cls.mainStatus === 'da-giao') {
        deliveredCount++;
      } else if (cls.mainStatus === 'hoan-thanh') {
        completedCount++;
      } else if (cls.mainStatus === 'da-huy') {
        cancelledCount++;
      }
    });

    const setEl = (id, val) => {
      const el = document.getElementById(id);
      if (el) el.innerText = val;
    };

    const enhTab = window.OmiHubOrderRowEnhancements;
    if (enhTab && typeof enhTab.ensureUnpaidMainTabMounted === 'function') {
      enhTab.ensureUnpaidMainTabMounted();
    }
    const actionsWrap = typeof document.getElementById === 'function' ? document.getElementById('order-fulfillment-actions-container') : null;
    if (actionsWrap && typeof document.getElementById === 'function' && !document.getElementById('order-quick-sort-select') && typeof document.createElement === 'function') {
      const sortSel = document.createElement('select');
      sortSel.id = 'order-quick-sort-select';
      sortSel.className = 'select-input shv-ord-sort-select';
      sortSel.setAttribute('aria-label', 'Sắp xếp đơn hàng');
      sortSel.innerHTML = '<option value="newest">Sắp xếp: Mới nhất</option><option value="oldest">Cũ nhất</option><option value="deadline_asc">Hạn giao gấp</option><option value="amount_desc">Giá trị cao</option>';
      sortSel.value = activeAdvancedFilters.sortOrder || 'newest';
      sortSel.addEventListener('change', () => {
        activeAdvancedFilters.sortOrder = sortSel.value || 'newest';
        if (typeof window.renderOrdersTable === 'function') window.renderOrdersTable(getActiveOrdersPool());
        else applyOrderFilters();
      });
      actionsWrap.appendChild(sortSel);
    }

    setEl('order-tab-cnt-all', allCount);
    setEl('order-tab-cnt-unpaid', unpaidCount);
    const elReady = document.getElementById('order-tab-cnt-ready');
    if (elReady) {
      if (expressCount > 0) {
        elReady.innerHTML = `${readyCount} <span style="color:#ea580c; font-weight:800; margin-left:3px;">${expressCount}</span>`;
      } else {
        elReady.innerText = readyCount;
      }
    }
    setEl('order-tab-cnt-shipping', shippingCount);
    setEl('order-tab-cnt-delivered', deliveredCount);
    setEl('order-tab-cnt-completed', completedCount);
    setEl('order-tab-cnt-cancelled', cancelledCount);
    setEl('order-tab-cnt-return', returnCount);

    setEl('sub-cnt-unpaid', unpaidCount);
    setEl('sub-cnt-pending', pendingCount);
    setEl('sub-cnt-processed', processedCount);
    setEl('sub-cnt-packed', packedCount);

    const btnUnpaid = document.getElementById('btn-sub-unpaid');
    if (btnUnpaid) {
      btnUnpaid.style.display = 'inline-flex';
    }
    const pStCnt = window.OmiHubOrderPeriodHistory && typeof window.OmiHubOrderPeriodHistory.getPaginationState === 'function'
      ? window.OmiHubOrderPeriodHistory.getPaginationState()
      : null;
    if (pStCnt && pStCnt.bucketCounts && window.OmiHubOrdersDesktop && typeof window.OmiHubOrdersDesktop.applyBucketCounts === 'function') {
      window.OmiHubOrdersDesktop.applyBucketCounts(pStCnt.bucketCounts);
    }
    notifyOrdersMobile('sync');
  }

  function renderOrdersAuthNotice() {
    const tbody = document.getElementById('orders-table-tbody');
    if (tbody) {
      ensureOrdersTimelineColumnHeader(tbody);
      tbody.innerHTML = `
      <tr id="orders-auth-error-row">
        <td colspan="9" style="text-align:center; padding:36px 20px; background:rgba(239, 68, 68, 0.05); border:1px dashed #ef4444; border-radius:8px;">
          <div style="font-size:32px; margin-bottom:8px;"></div>
          <div style="font-weight:700; font-size:15px; color:#ef4444; margin-bottom:6px;">Chưa xác thực phiên nhân viên OmiHub</div>
          <div style="font-size:13px; color:#64748b; max-width:540px; margin:0 auto 16px; line-height:1.5;">Vui lòng đăng nhập tài khoản Quản trị / Nhân viên để quản lý đơn bán sàn TMĐT.</div>
          <button class="btn btn-primary" onclick="if(typeof openOmihubStaffLoginModal==='function') openOmihubStaffLoginModal();" style="font-weight:700; padding:8px 20px;">Đăng Nhập Nhân Viên OmiHub</button>
        </td>
      </tr>
    `;
    }
    notifyOrdersMobile('auth');
  }

  function clearOrdersLoadErrorBanner() {
    document.getElementById('orders-quota-alert-banner')?.remove();
    document.getElementById('orders-load-error-row')?.remove();
  }

  function describeOrdersLoadError(errInfo) {
    const status = Number(errInfo && errInfo.status ? errInfo.status : 0);
    const code = String((errInfo && errInfo.code) || '');
    const retryAfterSec = Number(errInfo && errInfo.retryAfterSec ? errInfo.retryAfterSec : 0);
    const isQuota = status === 429 || status === 507 || /D1_QUOTA/i.test(code);
    const title = isQuota
      ? `Tạm giới hạn tải đơn hàng để bảo vệ hạn mức hệ thống (HTTP ${status || 429})`
      : `Không tải được danh sách đơn hàng${status ? ` (HTTP ${status})` : ''}`;
    const rawDetail = String((errInfo && errInfo.message) || '').trim();
    const retryText = retryAfterSec > 0
      ? `Thử lại sau khoảng ${retryAfterSec} giây.`
      : (isQuota ? 'Hệ thống đang giảm tải truy vấn. Bấm Thử tải lại sau ít phút hoặc khi qua chu kỳ reset UTC+0.' : 'Kiểm tra kết nối máy chủ OmiHub rồi bấm Thử tải lại.');
    return { isQuota, icon: isQuota ? '' : '', title, detail: rawDetail, retryText };
  }

  function renderOrdersLoadError(errInfo) {
    const desc = describeOrdersLoadError(errInfo || {});
    const existingOrders = Array.isArray(window.__OMIHUB_LIVE_STATE__?.orders) ? window.__OMIHUB_LIVE_STATE__.orders : [];
    const tbody = document.getElementById('orders-table-tbody');
    const emptyRow = document.getElementById('empty-orders-row');
    const filterEmptyRow = document.getElementById('filter-empty-orders-row');

    if (existingOrders.length > 0) {
      document.getElementById('orders-load-error-row')?.remove();
      const view = document.getElementById('view-order-list');
      const dataCard = view && typeof view.querySelector === 'function' ? view.querySelector('.data-card') : null;
      let banner = document.getElementById('orders-quota-alert-banner');
      if (!banner && view && typeof document.createElement === 'function') {
        banner = document.createElement('div');
        banner.id = 'orders-quota-alert-banner';
        if (dataCard && dataCard.parentNode === view) view.insertBefore(banner, dataCard);
        else view.appendChild(banner);
      }
      if (banner) {
        banner.className = `shv-ord-alert-banner${desc.isQuota ? ' is-quota' : ''}`;
        banner.innerHTML = `
          <div>
            <strong>${desc.icon} ${escapeHtml(desc.title)}</strong>
            <div class="shv-ord-err-detail">${escapeHtml(desc.retryText)}${desc.detail ? ` (${escapeHtml(desc.detail)})` : ''}</div>
          </div>
          <button type="button" class="btn btn-primary" style="font-size:12px; padding:6px 12px;" onclick="retryLoadOrdersFromError()">Thử tải lại</button>
        `;
      }
    } else if (tbody) {
      ensureOrdersTimelineColumnHeader(tbody);
      document.getElementById('orders-quota-alert-banner')?.remove();
      if (emptyRow) emptyRow.style.display = 'none';
      if (filterEmptyRow) filterEmptyRow.style.display = 'none';
      Array.from(tbody.querySelectorAll('tr')).forEach((r) => {
        if (r.id !== 'empty-orders-row' && r.id !== 'filter-empty-orders-row') r.remove();
      });
      const row = document.createElement('tr');
      row.id = 'orders-load-error-row';
      row.innerHTML = `
        <td colspan="9" style="text-align:center; padding:34px 20px; background:${desc.isQuota ? '#fffbeb' : '#fff7ed'}; border:1px dashed ${desc.isQuota ? '#f59e0b' : '#fb923c'}; border-radius:8px;">
          <div style="font-size:30px; margin-bottom:8px;">${desc.icon}</div>
          <div style="font-weight:700; font-size:14.5px; color:#92400e; margin-bottom:6px;">${escapeHtml(desc.title)}</div>
          <div style="font-size:12.5px; color:#64748b; max-width:580px; margin:0 auto 14px; line-height:1.5;">
            ${escapeHtml(desc.retryText)}${desc.detail ? `<div class="shv-ord-err-detail">${escapeHtml(desc.detail)}</div>` : ''}
          </div>
          <button type="button" class="btn btn-primary" onclick="retryLoadOrdersFromError()" style="font-weight:700; padding:7px 18px;">Thử tải lại</button>
        </td>
      `;
      tbody.appendChild(row);
    }
    notifyOrdersMobile('sync');
  }

  async function retryLoadOrdersFromError() {
    if (window.OmiHubOrderPeriodHistory && typeof window.OmiHubOrderPeriodHistory.selectPeriod === 'function') {
      const pState = typeof window.OmiHubOrderPeriodHistory.getPaginationState === 'function'
        ? window.OmiHubOrderPeriodHistory.getPaginationState()
        : { scope: 'current_month', month: '' };
      return window.OmiHubOrderPeriodHistory.selectPeriod(pState.scope || 'current_month', pState.month || '', { force: true });
    }
    if (typeof window.hydrateFromLiveApi === 'function') {
      return window.hydrateFromLiveApi({ includeOrders: true });
    }
    return null;
  }

  // 14. DYNAMIC MODAL MOUNTER (EXTRACTS 7 MODALS OUT OF DASHBOARD.HTML)
  function mountOrderFulfillmentModals() {
    if (document.getElementById('modal-print-shipping-label')) return;

    const container = document.createElement('div');
    container.id = 'omihub-order-fulfillment-modals-root';
    container.innerHTML = `<div class="modal-backdrop" id="modal-prepare-orders">
<div class="modal-box" style="max-width:540px;">
<div class="modal-header" style="border-bottom:1px solid #f1f5f9; padding:16px 20px;">
<div style="font-weight:700; font-size:15px; color:#0f172a;">Chuẩn Bị Hàng (Gọi API Sàn Cấp MVĐ)</div>
<button class="modal-close-btn" onclick="window.closeModal('modal-prepare-orders')">✕</button>
</div>
<div class="modal-body" style="padding:20px;">
<div class="feature-tabs" style="margin-bottom:16px; background:#f1f5f9; padding:3px; border-radius:8px;">
<button class="feature-tab-btn active" style="font-size:12.5px; padding:6px 14px; flex:1;" onclick="switchPrepMode(this, 'manual')">Chuẩn Bị Hàng Thủ Công</button>
<button class="feature-tab-btn" style="font-size:12.5px; padding:6px 14px; flex:1;" onclick="switchPrepMode(this, 'auto')">Chuẩn Bị Hàng Tự Động</button>
</div>
<div id="prepare-partial-scope-warning" style="display:none; background:#fffbeb; border:1px solid #fde68a; border-radius:8px; padding:10px 12px; margin-bottom:12px; font-size:12px; color:#92400e;"></div>
<div style="background:#eff6ff; border:1px solid #bfdbfe; border-radius:8px; padding:12px; margin-bottom:16px; font-size:12.5px; color:#1e40af;">Chuẩn bị hàng cho đơn đã chọn. Hệ thống sẽ gọi API sàn để nhận mã Tracking ngay lập tức và lưu hệ thống.</div>
<div style="display:flex; flex-direction:column; gap:12px; font-size:13px;">
<label style="display:flex; align-items:center; gap:8px; cursor:pointer;"><input type="checkbox" id="prep-opt-preorder" checked/><span>Không chuẩn bị đơn <strong>ĐẶT TRƯỚC (Pre-order)</strong></span></label>
<label style="display:flex; align-items:center; gap:8px; cursor:pointer;"><input type="checkbox" id="prep-opt-single" /><span>Chỉ chuẩn bị đơn có <strong>1 mặt hàng</strong></span></label>
<div style="border-top:1px solid #f1f5f9; padding-top:12px;">
<div style="font-weight:600; font-size:12px; color:#475569; margin-bottom:8px;">Thời gian lấy hàng mong muốn:</div>
<div style="display:flex; gap:16px;">
<label style="display:flex; align-items:center; gap:6px; cursor:pointer;"><input type="radio" name="prep-time" value="earliest" checked/><span>Sớm nhất (Ca sáng)</span></label>
<label style="display:flex; align-items:center; gap:6px; cursor:pointer;"><input type="radio" name="prep-time" value="latest"/><span>Muộn nhất (Ca chiều)</span></label>
</div>
</div>
<div style="border-top:1px solid #f1f5f9; padding-top:12px;">
<div style="font-weight:600; font-size:12px; color:#475569; margin-bottom:8px;">Hình thức bàn giao cho bưu tá:</div>
<div style="display:grid; grid-template-columns:1fr 1fr; gap:10px;">
<div class="prep-method-box active" id="method-pickup" onclick="selectPrepMethod('pickup')" style="border:2px solid var(--primary); padding:10px; border-radius:8px; cursor:pointer; background:#eff6ff;"><div style="font-weight:700; color:var(--primary); font-size:12.5px;">Yêu cầu lấy hàng (Pick-up)</div><div style="font-size:11px; color:#64748b; margin-top:2px;">Bưu tá shipper đến tận kho lấy</div></div>
<div class="prep-method-box" id="method-dropoff" onclick="selectPrepMethod('dropoff')" style="border:1px solid #cbd5e1; padding:10px; border-radius:8px; cursor:pointer; background:#fff;"><div style="font-weight:700; color:#334155; font-size:12.5px;">Gửi tại bưu cục (Drop-off)</div><div style="font-size:11px; color:#64748b; margin-top:2px;">Shop tự mang ra bưu cục gửi</div></div>
</div>
</div>
</div>
</div>
<div class="modal-footer" style="padding:14px 20px; border-top:1px solid #f1f5f9; display:flex; justify-content:flex-end; gap:10px;">
<button class="btn btn-outline" onclick="window.closeModal('modal-prepare-orders')">Huỷ bỏ</button>
<button class="btn btn-primary" onclick="confirmBatchPrepareOrders()">Xác nhận chuẩn bị hàng</button>
</div>
</div>
</div>
<div class="modal-backdrop" id="modal-print-shipping-label">
<div class="modal-box" style="max-width:760px; width:96vw;">
<div class="modal-header" style="border-bottom:1px solid #f1f5f9; padding:14px 20px;">
<div style="font-weight:700; font-size:15px; color:#0f172a;">In Phiếu Giao Hàng Chuẩn Sàn (A6 · Gộp Lô PDF)</div>
<button class="modal-close-btn" onclick="window.closeModal('modal-print-shipping-label')">✕</button>
</div>
<div class="modal-body" style="padding:16px 20px;">
<div id="print-live-core-banner" data-scope-status="LIVE_CORE_A6_PRINT" style="background:#f0fdf4; border:1px solid #bbf7d0; border-radius:8px; padding:10px 12px; margin-bottom:12px; font-size:12px; color:#166534;">Tự động tải tem A6 Shopee/Lazada hoặc chuẩn A6 TikTok, lưu trữ an toàn và gộp toàn bộ đơn đã chọn thành <strong>1 file PDF nhiều trang</strong> để in hàng loạt.</div>
<input type="text" id="print-batch-note-input" class="input" placeholder="Ghi chú lô in (nếu có)..." style="width:100%; font-size:12.5px; margin-bottom:12px;" />
<div class="feature-tabs" style="margin-bottom:12px; background:#f1f5f9; padding:3px; border-radius:8px; display:flex;">
<button class="feature-tab-btn active" id="print-tab-unprinted" onclick="switchPrintFilterTab('unprinted')" style="font-size:12px; flex:1;">Chưa in</button>
<button class="feature-tab-btn" id="print-tab-printed" onclick="switchPrintFilterTab('printed')" style="font-size:12px; flex:1;">Đã in</button>
<button class="feature-tab-btn" id="print-tab-all" onclick="switchPrintFilterTab('all')" style="font-size:12px; flex:1;">Tất cả</button>
</div>
<div class="shv-prn-modal-grid">
<div id="print-modal-channel-tree" class="shv-prn-tree-box"></div>
<div class="shv-prn-right-col">
<div id="print-modal-summary-box" style="background:#eff6ff; border:1px solid #bfdbfe; border-radius:8px; padding:10px 12px; font-size:12.5px; color:#1e40af; margin-bottom:10px;">Bạn đang chọn <strong id="print-selected-count">0</strong> đơn.</div>
<div id="print-modal-order-preview" class="shv-prn-preview-box"></div>
</div>
</div>
<div style="display:flex; justify-content:space-between; align-items:center; padding-top:14px; border-top:1px solid #f1f5f9; margin-top:12px; flex-wrap:wrap; gap:8px;">
<div style="font-size:13px; font-weight:600; color:#334155;">Số đơn sẽ in: <span id="print-will-print-count" style="color:var(--primary); font-size:18px; font-weight:800; margin-left:4px;">0</span></div>
<div style="display:flex; gap:8px;">
<button class="btn btn-outline" style="font-size:12px;" onclick="executePrintShippingLabels(true)">In lại</button>
<button class="btn btn-primary" style="font-size:12.5px; font-weight:700; padding:6px 18px;" onclick="executePrintShippingLabels(false)">Bắt đầu IN</button>
</div>
</div>
</div>
<div class="modal-footer" style="padding:12px 20px; border-top:1px solid #f1f5f9; display:flex; justify-content:space-between; align-items:center; background:#f8fafc;">
<div style="display:flex; gap:14px; font-size:12px; flex-wrap:wrap;">
<a href="javascript:void(0)" onclick="window.closeModal('modal-print-shipping-label'); openDrawerWatermark();" style="color:#0284c7; text-decoration:none; font-weight:700;">Tuỳ chỉnh phiếu giao hàng</a>
<a href="javascript:void(0)" onclick="window.closeModal('modal-print-shipping-label'); if(window.OmiHubPrintManager) window.OmiHubPrintManager.openPrintHistoryWorkspace();" style="color:#0f172a; text-decoration:none; font-weight:700;">Lịch sử in đơn</a>
</div>
<button class="btn btn-outline" style="font-size:12px;" onclick="window.closeModal('modal-print-shipping-label')">Đóng</button>
</div>
</div>
</div>
<div class="drawer-backdrop" id="drawer-edit-watermark">
<div class="drawer-box" style="max-width:760px;">
<div style="padding:14px 20px; border-bottom:1px solid #e2e8f0; display:flex; align-items:center; justify-content:space-between; background:#ffffff;">
<div style="display:flex; align-items:center; gap:12px;">
<button style="background:none; border:none; font-size:18px; cursor:pointer; color:#64748b;" onclick="closeDrawerWatermark()">✕</button>
<div style="font-weight:700; font-size:15px; color:#0f172a;">Chỉnh sửa watermark</div>
</div>
<div style="display:flex; align-items:center; gap:8px;">
              <button id="btn-watermark-status-toggle" onclick="toggleWatermarkActive()" style="background:#2563eb; color:#fff; border:none; padding:4px 12px; border-radius:20px; font-size:11.5px; font-weight:700; cursor:pointer;">
                Đang bật
              </button>
<button class="btn btn-primary" style="font-size:12px; padding:6px 14px;" onclick="window.showToast('Trình tạo watermark tùy biến đang hoàn thiện.');">+ Tạo watermark</button>
</div>
</div>
<div style="display:flex; height:calc(100vh - 65px);">
<div style="flex:1; border-right:1px solid #e2e8f0; padding:16px 20px; overflow-y:auto;">
<div class="feature-tabs" style="margin-bottom:16px; background:#f1f5f9; padding:3px; border-radius:8px;">
<button class="feature-tab-btn active" onclick="switchWatermarkPlatform('Shopee')">Shopee</button>
<button class="feature-tab-btn" onclick="switchWatermarkPlatform('Tiktok')">Tiktok</button>
<button class="feature-tab-btn" onclick="switchWatermarkPlatform('Lazada')">Lazada</button>
</div>
<div style="display:flex; flex-direction:column; gap:10px; margin-bottom:20px;">
<div class="watermark-item-card" onclick="selectWatermarkTemplate('mau-7')" style="border:1px solid #cbd5e1; border-radius:8px; padding:10px 14px; cursor:pointer; display:flex; justify-content:space-between; align-items:center;">
<div><div style="font-weight:700; font-size:13px; color:#0f172a;">› Mẫu 7 </div><div style="font-size:11px; color:#64748b; margin-top:2px;">Lời nhắn mẫu: Quay video khi khui hàng</div></div>
<span style="background:#ecfdf5; color:#059669; font-size:10px; font-weight:700; padding:2px 6px; border-radius:4px;">Hình ảnh</span>
</div>
<div class="watermark-item-card" onclick="selectWatermarkTemplate('mau-6')" style="border:1px solid #cbd5e1; border-radius:8px; padding:10px 14px; cursor:pointer; display:flex; justify-content:space-between; align-items:center;">
<div><div style="font-weight:700; font-size:13px; color:#0f172a;">› Mẫu 6 </div><div style="font-size:11px; color:#64748b; margin-top:2px;">Dập chìm thông tin mã đơn & hotline</div></div>
<span style="background:#fff7ed; color:#c2410c; font-size:10px; font-weight:700; padding:2px 6px; border-radius:4px;">Thông tin đơn</span>
</div>
</div>
<div style="border-top:1px solid #e2e8f0; padding-top:16px;">
<div style="font-weight:700; font-size:13px; margin-bottom:12px;">Tùy Chỉnh Lời Nhắn & Hotline:</div>
<div style="margin-bottom:12px;">
<label style="font-weight:600; font-size:11.5px; color:#475569; display:block; margin-bottom:4px;">Lời nhắn Watermark:</label>
<input type="text" id="watermark-input-message" class="text-input" style="width:100%; font-size:12px;" placeholder="Nhập lời nhắn watermark (VD: Quay video khi khui hàng)..." oninput="updateWatermarkPreview()"/>
</div>
<div>
<label style="font-weight:600; font-size:11.5px; color:#475569; display:block; margin-bottom:4px;">Hotline khiếu nại & đổi trả:</label>
<input type="text" id="watermark-input-hotline" class="text-input" style="width:100%; font-size:12px;" placeholder="Nhập số điện thoại hotline hỗ trợ..." oninput="updateWatermarkPreview()"/>
</div>
</div>
</div>
<div style="width:340px; background:#f8fafc; padding:20px; display:flex; flex-direction:column; align-items:center; justify-content:center;">
<div style="font-size:11px; font-weight:700; color:#64748b; margin-bottom:10px; text-transform:uppercase;">Xem Trước Tem A6 (100×150mm)</div>
<div style="width:230px; height:340px; background:#ffffff; border:1px solid #cbd5e1; border-radius:4px; box-shadow:0 4px 12px rgba(0,0,0,0.06); padding:10px; display:flex; flex-direction:column; justify-content:space-between;">
<div>
<div style="display:flex; justify-content:space-between; align-items:center; border-bottom:1px solid #000; padding-bottom:6px;">
<div id="watermark-preview-platform-title" style="font-weight:900; font-size:13px; color:var(--primary);">Shopee</div>
<div id="watermark-preview-carrier-title" style="font-size:9px; font-family:monospace; color:#64748b;">Phiếu giao hàng</div>
</div>
<div style="padding:10px 0; text-align:center;">
<div style="font-size:16px; font-weight:900; font-family:monospace;">17-HY-101-C2</div>
<div style="width:140px; height:32px; background:repeating-linear-gradient(90deg, #000 0px, #000 2px, transparent 2px, transparent 4px); margin:8px auto;"></div>
</div>
</div>
<div id="watermark-live-preview-box"></div>
<div id="watermark-preview-hotline-footer" style="border-top:1px solid #e2e8f0; padding-top:6px; font-size:9.5px; color:#64748b; text-align:center;">Hotline khiếu nại & đổi trả sản phẩm: Chưa thiết lập</div>
</div>
</div>
</div>
</div>
</div>
<div class="modal-backdrop" id="modal-assign-picking">
<div class="modal-box" style="max-width:500px;">
<div class="modal-header" style="border-bottom:1px solid #f1f5f9; padding:14px 20px;">
<div style="font-weight:700; font-size:15px; color:#0f172a;">Phân Công Nhặt Hàng</div>
<button class="modal-close-btn" onclick="window.closeModal('modal-assign-picking')">✕</button>
</div>
<div class="modal-body" style="padding:20px;">
<div style="background:#f8fafc; border:1px solid #e2e8f0; border-radius:8px; padding:12px; margin-bottom:16px; font-size:12.5px; color:#334155;">Bạn đang chọn <strong id="pick-selected-count" style="color:var(--primary);">0</strong> đơn hàng để gom nhặt.</div>
<div id="pick-partial-scope-warning" style="display:none; background:#fffbeb; border:1px solid #fde68a; border-radius:8px; padding:10px 12px; margin-bottom:12px; font-size:12px; color:#92400e;"></div>
<div style="margin-bottom:14px;">
<label style="font-weight:600; font-size:12px; color:#475569; display:block; margin-bottom:6px;">Nhân viên kho phụ trách nhặt hàng:</label>
<select id="pick-assignee-select" class="select-input" style="width:100%; height:36px; font-size:12.5px;"><option>Huy Vân (Kho Chính)</option><option>Nhân viên kho 01</option><option>Nhân viên kho 02</option></select>
</div>
<div>
<label style="font-weight:600; font-size:12px; color:#475569; display:block; margin-bottom:6px;">Ghi chú đợt nhặt hàng:</label>
<textarea id="pick-note-input" class="text-input" style="width:100%; height:60px; font-size:12px;" placeholder="Ví dụ: Đợt nhặt ca sáng Shopee + TikTok..."></textarea>
</div>
</div>
<div class="modal-footer" style="padding:12px 20px; border-top:1px solid #f1f5f9; display:flex; justify-content:space-between; align-items:center; background:#f8fafc;">
<span style="font-size:12px; color:#64748b;">Gom nhặt hàng theo vị trí kệ kho</span>
<div style="display:flex; gap:8px;">
<button class="btn btn-outline" style="font-size:12px;" onclick="window.closeModal('modal-assign-picking')">Đóng</button>
<button class="btn btn-primary" style="font-size:12.5px; font-weight:700;" onclick="savePickAssignment()">Xác nhận phân công</button>
</div>
</div>
</div>
</div>

      <!-- MODAL XEM HÀNG (QUICK VIEW ITEMS) -->
      <div class="modal-backdrop" id="modal-view-items">
        <div class="modal-box" style="max-width:720px; width:100%; max-height:85vh; display:flex; flex-direction:column; box-sizing:border-box; overflow:hidden;">
          <div class="modal-header" style="border-bottom:1px solid #f1f5f9; padding:12px 16px; display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:8px; width:100%; box-sizing:border-box;">
            <div style="display:flex; align-items:center; gap:12px;">
              <button class="modal-close-btn" onclick="window.closeModal('modal-view-items')">✕</button>
              <div style="font-weight:700; font-size:15px; color:#0f172a;">Danh Sách Sản Phẩm Cần Nhặt</div>
            </div>
            <div style="display:flex; align-items:center; gap:10px; flex-wrap:wrap;">
              <button class="btn btn-primary" style="height:32px; padding:0 12px; font-size:12px;" onclick="window.closeModal('modal-view-items'); openModalPrintLabel();">In phiếu sàn</button>
              <label style="display:flex; align-items:center; gap:6px; font-size:12px; font-weight:600; color:#334155; cursor:pointer;">
                <input type="checkbox" id="modal-view-group-sku" onchange="isGroupSkuQuickView = this.checked; renderItemsInQuickView(getSelectedOrders().length > 0 ? getSelectedOrders() : (window.__OMIHUB_LIVE_STATE__?.orders || []), isGroupSkuQuickView);"/>
                <span>Gộp SKU</span>
              </label>
            </div>
          </div>
          <div style="padding:10px 16px; border-bottom:1px solid #f1f5f9; background:#f8fafc; box-sizing:border-box;">
            <input type="text" id="modal-view-search-input" class="text-input" style="width:100%; font-size:12px; box-sizing:border-box;" placeholder="Tìm kiếm nhanh sản phẩm hoặc SKU..." oninput="filterQuickViewItems(this.value)"/>
          </div>
          <div class="modal-body" id="modal-view-items-list" style="padding:10px 12px; flex:1; overflow-y:auto; overflow-x:hidden; max-height:calc(85vh - 160px); width:100%; max-width:100%; box-sizing:border-box;"></div>
          <div class="modal-footer" style="padding:12px 16px; border-top:1px solid #f1f5f9; display:flex; justify-content:flex-end; gap:10px; box-sizing:border-box;">
            <button class="btn btn-outline" style="font-size:12px;" onclick="window.closeModal('modal-view-items')">Đóng</button>
            <button class="btn btn-primary" style="font-size:12px;" onclick="window.closeModal('modal-view-items'); openModalAssignPick();">Phân công nhặt</button>
          </div>
        </div>
      </div>

      <!-- DRAWER ĐÓNG GÓI HÀNG LOẠT -->
      <div class="drawer-backdrop" id="drawer-batch-packing">
        <div class="drawer-box" style="max-width:540px;">
          <div style="padding:14px 20px; border-bottom:1px solid #e2e8f0; display:flex; align-items:center; justify-content:space-between;">
            <div style="font-weight:700; font-size:15px; color:#0f172a;">Đóng Gói Hàng Loạt</div>
            <button style="background:none; border:none; font-size:18px; cursor:pointer; color:#64748b;" onclick="closeDrawerBatchPacking()">✕</button>
          </div>
          <div style="padding:20px; overflow-y:auto; height:calc(100vh - 65px);">
            <div class="feature-tabs" style="margin-bottom:14px; background:#f1f5f9; padding:3px; border-radius:8px;">
              <button class="feature-tab-btn active batch-tab-btn" id="batch-tab-dong-goi" onclick="switchBatchPackTab('dong-goi')">Đóng gói</button>
              <button class="feature-tab-btn batch-tab-btn" id="batch-tab-hoan-hang" onclick="switchBatchPackTab('hoan-hang')">Hoàn hàng</button>
              <button class="feature-tab-btn batch-tab-btn" id="batch-tab-tao-phieu" onclick="switchBatchPackTab('tao-phieu')">Tạo phiếu giao</button>
            </div>
            <div style="display:flex; gap:8px; margin-bottom:14px;">
              <button class="btn btn-outline batch-mode-btn active" id="batch-mode-search" onclick="switchBatchPackMode('search')" style="font-size:11.5px; padding:4px 10px;">Tìm kiếm đơn</button>
              <button class="btn btn-outline batch-mode-btn" id="batch-mode-fast" onclick="switchBatchPackMode('fast')" style="font-size:11.5px; padding:4px 10px;">Nhập nhanh</button>
              <button class="btn btn-outline batch-mode-btn" id="batch-mode-list" onclick="switchBatchPackMode('list')" style="font-size:11.5px; padding:4px 10px;">Nhập danh sách</button>
            </div>
            <div>
              <label style="font-weight:600; font-size:12px; color:#475569; display:block; margin-bottom:6px;">Danh sách Mã đơn / Mã vận đơn:</label>
              <textarea id="batch-pack-textarea" class="text-input" style="width:100%; height:180px; font-family:monospace; font-size:12px; line-height:1.5;" placeholder="Nhập mỗi mã đơn hoặc mã vận đơn trên một dòng..."></textarea>
            </div>
            <div style="margin-top:16px;">
              <button class="btn btn-primary" style="width:100%; height:38px; font-weight:700;" onclick="executeBatchPacking()">Xử Lý Đóng Gói</button>
            </div>
          </div>
        </div>
      </div>

      <!-- MODAL CẤU HÌNH IN TEM NHIỆT / IN QR -->
      <div class="modal-backdrop" id="modal-thermal-barcode-config">
        <div class="modal-box" style="max-width:580px;">
          <div class="modal-header" style="border-bottom:1px solid #f1f5f9; padding:14px 20px;">
            <div style="font-weight:700; font-size:15px; color:#0f172a;">Cấu Hình In Tem Nhãn Mini (QR / Barcode)</div>
            <button class="modal-close-btn" onclick="window.closeModal('modal-thermal-barcode-config')">✕</button>
          </div>
          <div class="modal-body" style="padding:20px; display:flex; gap:20px;">
            <div style="flex:1; display:flex; flex-direction:column; gap:12px;">
              <div>
                <label style="font-weight:600; font-size:12px; color:#475569; display:block; margin-bottom:4px;">Kích thước tem (Rộng × Dài mm):</label>
                <div style="display:flex; gap:8px;">
                  <input type="number" id="thermal-width-input" class="text-input" style="width:80px; font-size:12px;" value="35" onchange="updateThermalBarcodePreview()"/>
                  <span style="display:flex; align-items:center;">×</span>
                  <input type="number" id="thermal-height-input" class="text-input" style="width:80px; font-size:12px;" value="22" onchange="updateThermalBarcodePreview()"/>
                  <span style="display:flex; align-items:center; font-size:11px; color:#64748b;">mm</span>
                </div>
              </div>
              <label style="display:flex; align-items:center; gap:8px; cursor:pointer;">
                <input type="checkbox" id="thermal-qr-checkbox" checked onchange="updateThermalBarcodePreview()"/>
                <span style="font-size:12.5px;">In mã QR (thay Barcode dài)</span>
              </label>
            </div>
            <div style="width:230px; background:#f8fafc; border:1px solid #cbd5e1; border-radius:8px; padding:12px; display:flex; flex-direction:column; align-items:center; justify-content:center;">
              <div style="font-size:10.5px; font-weight:700; color:#64748b; margin-bottom:8px;" id="thermal-preview-dim">35mm × 22mm</div>
              <div id="thermal-preview-barcode-area" style="width:190px; min-height:85px; background:#fff; border:1px dashed #94a3b8; border-radius:4px; padding:8px; display:flex; align-items:center; justify-content:center;"></div>
            </div>
          </div>
          <div class="modal-footer" style="padding:12px 20px; border-top:1px solid #f1f5f9; display:flex; justify-content:flex-end; gap:10px;">
            <button class="btn btn-outline" style="font-size:12px;" onclick="window.closeModal('modal-thermal-barcode-config')">Đóng</button>
            <button class="btn btn-primary" style="font-size:12.5px; font-weight:700;" onclick="executeThermalPrint()">Bắt đầu in</button>
          </div>
        </div>
      </div>

      <!-- MODAL BỘ LỌC ĐƠN HÀNG NÂNG CAO -->
      <div class="modal-backdrop" id="modal-order-advanced-filter">
        <div class="modal-box" style="max-width:480px;">
          <div class="modal-header" style="border-bottom:1px solid #f1f5f9; padding:14px 20px;">
            <div style="font-weight:700; font-size:15px; color:#0f172a;">Bộ Lọc Đơn Hàng Nâng Cao</div>
            <button class="modal-close-btn" onclick="window.closeModal('modal-order-advanced-filter')">✕</button>
          </div>
          <div class="modal-body" style="padding:20px; display:flex; flex-direction:column; gap:14px;">
            <div>
              <label style="font-weight:600; font-size:12px; color:#475569; display:block; margin-bottom:6px;">Sàn TMĐT (Channel):</label>
              <select id="adv-filter-channel" class="select-input" style="width:100%; height:36px; font-size:12.5px;">
                <option value="all">Tất cả sàn TMĐT</option>
                <option value="shopee">Shopee</option>
                <option value="lazada">Lazada</option>
                <option value="tiktok">TikTok Shop</option>
              </select>
            </div>
            <div>
              <label style="font-weight:600; font-size:12px; color:#475569; display:block; margin-bottom:6px;">Đơn vị vận chuyển (Carrier):</label>
              <select id="adv-filter-carrier" class="select-input" style="width:100%; height:36px; font-size:12.5px;">
                <option value="all">Tất cả ĐVVC</option>
                <option value="spx">SPX</option>
                <option value="ghn">GHN</option>
                <option value="j&amp;t">J&amp;T</option>
                <option value="lex">LEX</option>
                <option value="viettel">Viettel</option>
              </select>
            </div>
            <div>
              <label style="font-weight:600; font-size:12px; color:#475569; display:block; margin-bottom:6px;">Trạng thái Video đóng gói:</label>
              <select id="adv-filter-video" class="select-input" style="width:100%; height:36px; font-size:12.5px;">
                <option value="all">Tất cả trạng thái video</option>
                <option value="has-video">Đã có video đóng gói</option>
                <option value="no-video">Chưa có video đóng gói</option>
              </select>
            </div>
            <div>
              <label style="font-weight:600; font-size:12px; color:#475569; display:block; margin-bottom:6px;">Số lượng mặt hàng trong đơn:</label>
              <select id="adv-filter-item-qty" class="select-input" style="width:100%; height:36px; font-size:12.5px;">
                <option value="all">Tất cả</option>
                <option value="single">Đơn 1 món</option>
                <option value="multi">Đơn từ 2 món trở lên</option>
              </select>
            </div>
            <div>
              <label style="font-weight:600; font-size:12px; color:#475569; display:block; margin-bottom:6px;">Hạn giao hàng:</label>
              <select id="adv-filter-deadline" class="select-input" style="width:100%; height:36px; font-size:12.5px;">
                <option value="all">Tất cả hạn giao</option>
                <option value="overdue">Đã quá hạn giao</option>
                <option value="due_6h">Sắp hạn (&le; 6 giờ)</option>
                <option value="due_today">Hạn trong hôm nay</option>
                <option value="has_deadline">Có hạn giao sàn</option>
              </select>
            </div>
            <div>
              <label style="font-weight:600; font-size:12px; color:#475569; display:block; margin-bottom:6px;">Khung giờ phát sinh đơn:</label>
              <select id="adv-filter-hour-slot" class="select-input" style="width:100%; height:36px; font-size:12.5px;">
                <option value="all">Cả ngày</option>
                <option value="00_12">00:00 – 11:59 (Sáng)</option>
                <option value="12_18">12:00 – 17:59 (Chiều)</option>
                <option value="00_18">00:00 – 17:59</option>
                <option value="18_24">18:00 – 23:59 (Tối)</option>
              </select>
            </div>
            <div>
              <label style="font-weight:600; font-size:12px; color:#475569; display:block; margin-bottom:6px;">Lọc theo mã SKU hoặc tên sản phẩm:</label>
              <input type="text" id="adv-filter-sku" class="text-input" style="width:100%; height:36px; font-size:12.5px;" placeholder="Nhập mã SKU hoặc tên SP..." />
            </div>
          </div>
          <div class="modal-footer" style="padding:12px 20px; border-top:1px solid #f1f5f9; display:flex; justify-content:space-between; align-items:center; background:#f8fafc;">
            <button class="btn btn-outline" style="font-size:12px;" onclick="resetOrderAdvancedFilter()">Đặt lại</button>
            <div style="display:flex; gap:8px;">
              <button class="btn btn-outline" style="font-size:12px;" onclick="window.closeModal('modal-order-advanced-filter')">Đóng</button>
              <button class="btn btn-primary" style="font-size:12.5px; font-weight:700;" onclick="applyOrderAdvancedFilter()">Áp dụng lọc</button>
            </div>
          </div>
        </div>
      </div>
    `;

    document.body.appendChild(container);
  }

  // Auto-mount modals when DOM is ready
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', mountOrderFulfillmentModals);
  } else {
    mountOrderFulfillmentModals();
  }

  // 15. EXPOSE PUBLIC INTERFACES ON WINDOW FOR COMPATIBILITY & TEST HARNESS
  window.renderOrderFulfillmentToolbar = renderOrderFulfillmentToolbar;
  window.getSelectedOrders = getSelectedOrders;
  window.isOrderIncomplete = isOrderIncomplete;
  window.singlePrepareOrder = singlePrepareOrder;
  window.confirmBatchPrepareOrders = confirmBatchPrepareOrders;
  window.executeBatchPacking = executeBatchPacking;
  window.closeDrawerBatchPacking = closeDrawerBatchPacking;
  window.switchBatchPackTab = switchBatchPackTab;
  window.printInstantOrders = printInstantOrders;
  window.openModalPrintLabel = openModalPrintLabel;
  window.refreshPrintModalSummary = refreshPrintModalSummary;
  window.switchPrintFilterTab = switchPrintFilterTab;
  window.executePrintShippingLabels = executePrintShippingLabels;
  window.exportOrdersCsv = exportOrdersCsv;
  window.openModalOrderViewSettings = openModalOrderViewSettings;
  window.openModalOrderFilter = openModalOrderFilter;
  window.applyOrderAdvancedFilter = applyOrderAdvancedFilter;
  window.resetOrderAdvancedFilter = resetOrderAdvancedFilter;
  window.openDrawerWatermark = openDrawerWatermark;
  window.closeDrawerWatermark = closeDrawerWatermark;
  window.switchWatermarkPlatform = switchWatermarkPlatform;
  window.selectWatermarkTemplate = selectWatermarkTemplate;
  window.toggleWatermarkActive = toggleWatermarkActive;
  window.updateWatermarkPreview = updateWatermarkPreview;
  window.openModalAssignPick = openModalAssignPick;
  window.savePickAssignment = savePickAssignment;
  window.openModalViewItems = openModalViewItems;
  window.openDrawerOrderItems = openDrawerOrderItems;
  window.filterQuickViewItems = filterQuickViewItems;
  window.renderItemsInQuickView = renderItemsInQuickView;
  window.openDrawerBatchPacking = openDrawerBatchPacking;
  window.switchBatchPackMode = switchBatchPackMode;
  window.openModalThermalConfig = openModalThermalConfig;
  window.updateThermalBarcodePreview = updateThermalBarcodePreview;
  window.executeThermalPrint = executeThermalPrint;
  window.toggleMoreOrderMenu = toggleMoreOrderMenu;
  window.selectPrepMethod = selectPrepMethod;
  window.switchPrepMode = switchPrepMode;
  window.toggleFilterInstant = toggleFilterInstant;
  window.applyOrderFilters = applyOrderFilters;
  function sanitizeOrderImageUrl(rawUrl) {
    if (typeof rawUrl !== 'string') return '';
    const trimmed = rawUrl.trim();
    if (!trimmed || trimmed.length > 2048 || /[\s\u0000-\u001F\u007F"'<>`\\]/.test(trimmed)) {
      return '';
    }
    if (trimmed.startsWith('/') && !trimmed.startsWith('//')) {
      return trimmed;
    }
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
        return '';
      }
      return parsed.href;
    } catch (_) {
      return '';
    }
  }

  function renderSafeOrderThumbHtml(rawUrl, fallbackFontPx) {
    const safeUrl = sanitizeOrderImageUrl(rawUrl);
    const fontPx = Number.isFinite(Number(fallbackFontPx)) ? Number(fallbackFontPx) : 18;
    const iconSvg = '<svg width="16" height="16" fill="none" stroke="#94a3b8" stroke-width="1.75" viewBox="0 0 24 24" aria-hidden="true"><path d="M21 16V8a2 2 0 00-1-1.73l-7-4a2 2 0 00-2 0l-7 4A2 2 0 003 8v8a2 2 0 001 1.73l7 4a2 2 0 002 0l7-4A2 2 0 0021 16z"/></svg>';
    const fallbackSpan = '<span style="display:inline-flex;align-items:center;justify-content:center;font-size:' + fontPx + 'px;">' + iconSvg + '</span>';
    if (!safeUrl) {
      return fallbackSpan;
    }
    return (
      '<img src="' + escapeHtml(safeUrl) + '" loading="lazy" referrerpolicy="no-referrer" data-order-thumb-fallback="1" ' +
      'style="width:100%; height:100%; object-fit:cover;" />' +
      '<span data-order-thumb-emoji="1" style="display:none; align-items:center; justify-content:center; font-size:' + fontPx + 'px;">' + iconSvg + '</span>'
    );
  }

  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function' && !globalThis.__shvOrderSelectionScopeBound) {
    globalThis.__shvOrderSelectionScopeBound = true;
    document.addEventListener('change', function (event) {
      const target = event && event.target;
      if (!target) return;
      const isRowCb = Boolean(target.classList && target.classList.contains('order-cb'));
      const onChangeAttr = typeof target.getAttribute === 'function' ? String(target.getAttribute('onchange') || '') : '';
      const isMasterCb = onChangeAttr.includes('toggleSelectAllOrders');
      if (isRowCb || isMasterCb) {
        syncSelectionScopeTransparency();
      }
    });
  }

  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function' && !globalThis.__shvOrderThumbFallbackBound) {
    globalThis.__shvOrderThumbFallbackBound = true;
    document.addEventListener('error', function (event) {
      const target = event && event.target;
      if (target && target.tagName === 'IMG' && target.getAttribute && target.getAttribute('data-order-thumb-fallback') === '1') {
        target.style.display = 'none';
        const fallback = target.nextElementSibling;
        if (fallback && fallback.getAttribute && fallback.getAttribute('data-order-thumb-emoji') === '1') {
          fallback.style.display = 'inline';
        }
      }
    }, true);
  }

  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function' && !globalThis.__shvOrderFinanceClickBound) {
    globalThis.__shvOrderFinanceClickBound = true;
    document.addEventListener('click', function (event) {
      const el = event && event.target && typeof event.target.closest === 'function'
        ? event.target.closest('[data-fin-action]')
        : null;
      if (!el) return;
      const action = el.getAttribute('data-fin-action');
      const orderSn = el.getAttribute('data-order-sn') || '';
      const shopId = el.getAttribute('data-shop-id') || '';
      const channel = el.getAttribute('data-channel') || '';
      if (action === 'toggle') {
        event.stopPropagation();
        toggleOrderFinancePanel(orderSn, shopId, channel);
      } else if (action === 'load') {
        loadOrderFinanceDetail(orderSn, shopId, channel);
      } else if (action === 'tab') {
        const tab = el.getAttribute('data-fin-tab') || 'buyer';
        switchOrderFinanceTab(orderSn, tab);
      } else if (action === 'load-more') {
        const beforeRev = Number(el.getAttribute('data-before-revision') || 0);
        loadOrderFinanceDetail(orderSn, shopId, channel, beforeRev > 0 ? beforeRev : undefined);
      }
    });
  }

  window.isOrderIncomplete = isOrderIncomplete;
  window.formatOrderPaymentDisplay = formatOrderPaymentDisplay;
  window.classifyOrderDisplayState = classifyOrderDisplayState;
  window.sanitizeOrderImageUrl = sanitizeOrderImageUrl;
  window.renderSafeOrderThumbHtml = renderSafeOrderThumbHtml;
  window.formatVietnamTimelineTime = formatVietnamTimelineTime;
  window.ensureOrdersTimelineColumnHeader = ensureOrdersTimelineColumnHeader;
  window.renderOrderTimelinePreviewCell = renderOrderTimelinePreviewCell;
  window.renderOrderDetailTimelineCard = renderOrderDetailTimelineCard;
  window.renderOrdersTable = renderOrdersTable;
  window.updateOrderTabCounters = updateOrderTabCounters;
  window.renderOrdersAuthNotice = renderOrdersAuthNotice;
  window.renderOrdersLoadError = renderOrdersLoadError;
  window.clearOrdersLoadErrorBanner = clearOrdersLoadErrorBanner;
  window.retryLoadOrdersFromError = retryLoadOrdersFromError;
  window.mountOrderFulfillmentModals = mountOrderFulfillmentModals;
  window.openModalPrepareOrders = openModalPrepareOrders;
  window.openSingleOrderPrint = openSingleOrderPrint;
  window.viewOrderDetail = viewOrderDetail;
  window.refreshOrderDetailTimeline = refreshOrderDetailTimeline;
  window.toggleOrderFinancePanel = toggleOrderFinancePanel;
  window.loadOrderFinanceDetail = loadOrderFinanceDetail;
  window.switchOrderFinanceTab = switchOrderFinanceTab;
  window.renderOrderDetailFinanceCard = renderOrderDetailFinanceCard;
  window.OmiHubOrderFulfillmentCore = {
    getActiveOrdersPool,
    getActiveAdvancedFilters: () => ({ ...activeAdvancedFilters }),
    setActiveAdvancedFilters: (next) => {
      const prevSort = activeAdvancedFilters.sortOrder || 'newest';
      activeAdvancedFilters = {
        ...activeAdvancedFilters,
        ...(next && typeof next === 'object' ? next : {}),
      };
      if ('channel' in (next || {})) activeAdvancedFilters.channel = activeAdvancedFilters.channel || 'all';
      if ('carrier' in (next || {})) activeAdvancedFilters.carrier = activeAdvancedFilters.carrier || 'all';
      if ('videoStatus' in (next || {})) activeAdvancedFilters.videoStatus = activeAdvancedFilters.videoStatus || 'all';
      if ('skuFilter' in (next || {})) activeAdvancedFilters.skuFilter = String(activeAdvancedFilters.skuFilter || '').trim();
      const nextSort = activeAdvancedFilters.sortOrder || 'newest';
      const qsEl = typeof document.getElementById === 'function' ? document.getElementById('order-quick-sort-select') : null;
      if (qsEl) qsEl.value = nextSort;
      if (nextSort !== prevSort && typeof window.renderOrdersTable === 'function') {
        window.renderOrdersTable(getActiveOrdersPool());
      } else {
        applyOrderFilters();
      }
    },
    resetOrderAdvancedFilter,
    formatRelativeOrderAge,
    escapeHtml,
    syncSelectionScopeTransparency,
    buildOrderShopNameMap,
    resolveOrderPresentation,
    getPartialPageSelectionSummary,
    refreshOrderDetailTimeline,
  };

})(typeof window !== 'undefined' ? window : globalThis);
