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

  // 1. DYNAMIC TOOLBAR RENDERING BASED ON SUBSTATUS
  function renderOrderFulfillmentToolbar(subStatus) {
    const container = document.getElementById('order-subtab-dynamic-buttons');
    if (!container) return;

    if (subStatus === 'da-xu-ly') {
      container.innerHTML = `
        <button class="btn btn-primary" style="height:34px; padding:0 14px; font-size:12px; font-weight:700;" onclick="openModalPrintLabel()">
          🖨️ In phiếu sàn
        </button>
        <button class="btn btn-outline" style="height:34px; padding:0 12px; font-size:12px;" onclick="openModalAssignPick()">
          📋 Nhặt hàng
        </button>
        <button class="btn btn-outline" style="height:34px; padding:0 12px; font-size:12px;" onclick="openModalViewItems()">
          👁️ Xem hàng
        </button>
        <button class="btn btn-outline" style="height:34px; padding:0 12px; font-size:12px;" onclick="openDrawerBatchPacking()">
          📦 Đóng gói hàng loạt
        </button>
        <button class="btn btn-outline" style="height:34px; padding:0 10px; font-size:12px;" onclick="openModalThermalConfig()">
          📱 In QR
        </button>
        <button class="btn btn-outline" style="height:34px; padding:0 10px; font-size:12px;" onclick="openModalThermalConfig()">
          ⚙️ Cài đặt
        </button>
        <button class="btn btn-outline" style="height:34px; padding:0 10px; font-size:12px; font-weight:700;" onclick="toggleMoreOrderMenu(event)">
          ⋮
        </button>
      `;
    } else if (subStatus === 'da-dong-goi') {
      container.innerHTML = `
        <button class="btn btn-primary" style="height:34px; padding:0 14px; font-size:12px; font-weight:700;" onclick="showToast('🚚 Đang hoàn thiện kết nối ManifestService để tạo phiếu bàn giao...', 'info')">
          🚚 Tạo phiếu giao
        </button>
        <button class="btn btn-outline" style="height:34px; padding:0 12px; font-size:12px;" onclick="openModalPrintLabel()">
          🖨️ In lại phiếu
        </button>
        <button class="btn btn-outline" style="height:34px; padding:0 12px; font-size:12px;" onclick="openModalViewItems()">
          👁️ Xem hàng
        </button>
        <button class="btn btn-outline" style="height:34px; padding:0 12px; font-size:12px;" onclick="switchMainView('view-recorder-list', 'Tra Cứu Video Đóng Gói')">
          🎥 Xem video đóng gói
        </button>
        <button class="btn btn-outline" style="height:34px; padding:0 10px; font-size:12px;" onclick="openModalThermalConfig()">
          ⚙️ Cài đặt
        </button>
        <button class="btn btn-outline" style="height:34px; padding:0 10px; font-size:12px; font-weight:700;" onclick="toggleMoreOrderMenu(event)">
          ⋮
        </button>
      `;
    } else {
      // chua-xu-ly or cho-thanh-toan
      container.innerHTML = `
        <button class="btn btn-primary" style="height:34px; padding:0 12px; font-size:12px;" onclick="openModal('modal-prepare-orders')">
          📦 Chuẩn bị hàng
        </button>
        <button class="btn btn-outline" style="height:34px; padding:0 12px; font-size:12px;" onclick="printInstantOrders()">
          ⚡ In đơn hoả tốc
        </button>
        <button class="btn btn-outline" style="height:34px; padding:0 12px; font-size:12px;" onclick="openModalViewItems()">
          👁️ Xem hàng
        </button>
        <button class="btn btn-outline" style="height:34px; padding:0 12px; font-size:12px;" onclick="openModalAssignPick()">
          📋 Nhặt hàng
        </button>
        <button class="btn btn-outline" style="height:34px; padding:0 10px; font-size:12px;" onclick="openModalThermalConfig()">
          ⚙️ Cài đặt
        </button>
      `;
    }
  }

  // 2. SELECTED ORDERS LOOKUP
  function getSelectedOrders() {
    const cbs = Array.from(document.querySelectorAll('.order-cb:checked'));
    const orders = window.__OMIHUB_LIVE_STATE__?.orders || [];
    if (cbs.length === 0) return [];
    const selectedSns = cbs.map(cb => cb.closest('tr')?.getAttribute('data-ordersn')).filter(Boolean);
    return orders.filter(o => selectedSns.includes(o.order_sn));
  }

  // 3. ARRANGE SHIPMENT (ONE VERTICAL CRITICAL ACTION TO HONO CORE)
  async function singlePrepareOrder(orderId, btn) {
    if (btn) {
      btn.innerHTML = '⏳ Đang gọi sàn...';
      btn.disabled = true;
    }
    try {
      const allOrders = window.__OMIHUB_LIVE_STATE__?.orders || [];
      const matchedOrder = allOrders.find(o => o.order_sn === orderId || o.id === orderId);

      const shopId = matchedOrder?.shop_id || matchedOrder?.shopId;
      const channelId = matchedOrder?.channel || matchedOrder?.channelId || 'shopee';

      if (!shopId) {
        window.showToast('⚠️ Không tìm thấy Shop ID hợp lệ gắn với đơn hàng. Vui lòng kiểm tra liên kết Shop.');
        if (btn) { btn.innerHTML = '📦 Chuẩn bị'; btn.disabled = false; }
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

      const tr = btn ? btn.closest('tr') : document.querySelector(`tr[data-ordersn="${orderId}"]`);
      if (res.ok && res.json?.data?.succeeded?.length > 0) {
        const succ = res.json.data.succeeded[0];
        if (tr) {
          tr.setAttribute('data-substatus', 'da-xu-ly');
          const trackingTd = tr.querySelectorAll('td')[4];
          if (trackingTd) {
            trackingTd.innerHTML = `
              <div style="font-weight:700; font-size:12px; color:#0f172a; font-family:monospace;">${escapeHtml(succ.trackingNumber || 'MVD_OK')}</div>
              <div style="font-size:11px; color:#64748b; margin-top:2px;">🚚 ${escapeHtml(succ.carrier || 'ĐVVC')}</div>
              <div style="margin-top:4px;"><span class="status-badge" style="font-size:10px; padding:2px 8px; border-radius:4px; background:#dbeafe; color:#1e40af; font-weight:600;">Đã xử lý (Có MVĐ)</span></div>
            `;
          }
          const actionTd = tr.querySelectorAll('td')[7];
          if (actionTd) {
            actionTd.innerHTML = `
              <div style="display:flex; gap:4px; justify-content:flex-end; align-items:center;">
                <button class="btn btn-outline" style="padding:4px 8px; font-size:11.5px; font-weight:600;" onclick="window.showToast('🖨️ In phiếu gửi A6 đơn #${escapeHtml(orderId)}')">🖨️ In phiếu</button>
                <button class="btn btn-secondary" style="padding:4px 8px; font-size:11.5px;" onclick="window.showToast('ℹ️ Đơn đã cấp mã vận đơn')">Chi tiết</button>
              </div>
            `;
          }
        }
        window.showToast(`✅ Đã chuẩn bị hàng thành công! Mã vận đơn: ${succ.trackingNumber || ''}`);
      } else {
        const errMsg = res.json?.data?.failed?.[0]?.reason || (typeof res.json?.error === 'object' ? (res.json?.error?.message || res.json?.error?.code) : res.json?.error) || 'Sàn từ chối cấp mã vận đơn.';
        window.showToast(`⚠️ Không thể chuẩn bị hàng: ${errMsg}`);
        if (btn) {
          btn.innerHTML = '📦 Chuẩn bị';
          btn.disabled = false;
        }
      }
    } catch (err) {
      window.showToast('❌ Lỗi kết nối khi chuẩn bị hàng: ' + err.message);
      if (btn) {
        btn.innerHTML = '📦 Chuẩn bị';
        btn.disabled = false;
      }
    }
    if (typeof window.applyOrderFilters === 'function') window.applyOrderFilters();
  }

  function confirmBatchPrepareOrders() {
    window.closeModal('modal-prepare-orders');
    window.showToast('🚀 Đang gọi API sàn để sinh mã vận đơn cho các đơn hàng...');
    const selected = getSelectedOrders();
    if (selected.length > 0) {
      selected.forEach(o => {
        const row = document.querySelector(`tr[data-ordersn="${o.order_sn}"]`);
        const btn = row?.querySelector('button.btn-primary');
        singlePrepareOrder(o.order_sn, btn);
      });
    } else {
      const row = document.querySelector('tr[data-substatus="chua-xu-ly"]');
      if (row) {
        const orderId = row.getAttribute('data-ordersn');
        const btn = row.querySelector('button.btn-primary');
        if (orderId && btn) singlePrepareOrder(orderId, btn);
      }
    }
  }

  // 4. PRINT SHIPPING LABELS (HONEST CONTRACT — NO FAKE SUCCESS OR CLIENT-ONLY STATUS)
  function printInstantOrders() {
    const instantRows = Array.from(document.querySelectorAll('tr[data-isexpress="true"]'));
    if (instantRows.length === 0) {
      window.showToast('ℹ️ Hiện tại không có đơn hàng hỏa tốc trong danh sách.');
      return;
    }
    window.showToast(`⚡ Đang chuẩn bị in ${instantRows.length} đơn hỏa tốc (SPX Instant, Grab, Aha)...`);
    openModalPrintLabel();
  }

  function openModalPrintLabel() {
    const selected = getSelectedOrders();
    const count = selected.length;
    const countEl = document.getElementById('print-selected-count');
    const willPrintEl = document.getElementById('print-will-print-count');
    const summaryEl = document.getElementById('print-modal-summary-box');
    if (countEl) countEl.innerText = count;
    if (willPrintEl) willPrintEl.innerText = count;
    if (summaryEl) {
      if (count === 0) {
        summaryEl.innerHTML = '⚠️ Chưa có đơn hàng nào được chọn. Hãy chọn ít nhất 1 đơn hàng để in phiếu.';
      } else {
        summaryEl.innerHTML = `Bạn đang chọn <strong>${count}</strong> đơn hàng. Hệ thống sẽ in tem A6 kèm Watermark & Hotline đã lưu.`;
      }
    }
    window.openModal('modal-print-shipping-label');
  }

  function switchPrintFilterTab(tab) {
    document.querySelectorAll('#modal-print-shipping-label .feature-tab-btn').forEach(b => b.classList.remove('active'));
    const activeBtn = document.getElementById('print-tab-' + tab);
    if (activeBtn) activeBtn.classList.add('active');
    const selected = getSelectedOrders();
    const willPrintEl = document.getElementById('print-will-print-count');
    if (tab === 'unprinted') {
      const unprinted = selected.filter(o => o.warehouse_status !== 'DA_IN_DON');
      if (willPrintEl) willPrintEl.innerText = unprinted.length;
    } else if (tab === 'printed') {
      const printed = selected.filter(o => o.warehouse_status === 'DA_IN_DON');
      if (willPrintEl) willPrintEl.innerText = printed.length;
    } else {
      if (willPrintEl) willPrintEl.innerText = selected.length;
    }
  }

  function executePrintShippingLabels(isReprint) {
    const selected = getSelectedOrders();
    const willPrintCount = parseInt(document.getElementById('print-will-print-count')?.innerText || '0', 10);
    if (willPrintCount === 0 && selected.length === 0) {
      window.showToast('⚠️ Vui lòng tick chọn ít nhất một đơn hàng để in phiếu!');
      return;
    }
    window.closeModal('modal-print-shipping-label');
    // HONEST STATUS: No fake client warehouse_status mutation without server confirmation
    window.showToast(`ℹ️ Lệnh in ${willPrintCount || selected.length} phiếu sàn đang kết nối ShippingLabelService Core (Chưa hỗ trợ máy in thật).`);
  }

  // 5. WATERMARK DRAWER
  function openDrawerWatermark() {
    document.getElementById('drawer-edit-watermark')?.classList.add('open');
    updateWatermarkPreview();
  }
  function closeDrawerWatermark() {
    document.getElementById('drawer-edit-watermark')?.classList.remove('open');
  }
  function toggleWatermarkSwitch(el) {
    isWatermarkEnabled = el.checked;
    const statusLabel = document.getElementById('watermark-status-label');
    if (statusLabel) statusLabel.innerText = isWatermarkEnabled ? 'Đang bật' : 'Đang tắt';
    updateWatermarkPreview();
    window.showToast(isWatermarkEnabled ? '✅ Đã BẬT đóng dấu Watermark trên phiếu in' : '⚠️ Đã TẮT đóng dấu Watermark');
  }
  function switchWatermarkPlatform(platform) {
    currentWatermarkPlatform = platform;
    document.querySelectorAll('#watermark-platform-tabs .feature-tab-btn').forEach(b => b.classList.remove('active'));
    const activeBtn = document.getElementById('wm-tab-' + platform.toLowerCase());
    if (activeBtn) activeBtn.classList.add('active');
    updateWatermarkPreview();
  }
  function selectWatermarkTemplate(tmplId) {
    currentWatermarkTemplate = tmplId;
    document.querySelectorAll('.wm-template-item').forEach(it => it.style.borderColor = '#e2e8f0');
    const active = document.getElementById('wm-item-' + tmplId);
    if (active) active.style.borderColor = '#0284c7';
    const textInput = document.getElementById('wm-input-note');
    if (tmplId === 'mau-7' && textInput) textInput.value = 'Lời nhắn mẫu: Vui lòng quay video mở kiện hàng để được hỗ trợ khiếu nại!';
    if (tmplId === 'mau-6' && textInput) textInput.value = 'Shop Huy Vân — Phục vụ từ tâm, cam kết chính hãng 100%';
    if (tmplId === 'mau-3' && textInput) textInput.value = 'Sản phẩm dễ vỡ, xin nhẹ tay!';
    if (tmplId === 'mau-2' && textInput) textInput.value = 'Giao hàng giờ hành chính, gọi trước khi giao.';
    updateWatermarkPreview();
  }
  function updateWatermarkPreview() {
    const carrierLogo = document.getElementById('wm-prev-carrier-logo');
    const watermarkBox = document.getElementById('wm-prev-watermark-box');
    const hotlineBanner = document.getElementById('wm-prev-hotline-banner');
    const textInput = document.getElementById('wm-input-note');
    const hotlineInput = document.getElementById('wm-input-hotline');

    if (carrierLogo) {
      if (currentWatermarkPlatform === 'Tiktok') carrierLogo.innerText = '🎵 TikTok Shop Express';
      else if (currentWatermarkPlatform === 'Lazada') carrierLogo.innerText = '💜 Lazada Logistics';
      else carrierLogo.innerText = '🟠 Shopee Express (SPX)';
    }

    if (!isWatermarkEnabled) {
      if (watermarkBox) watermarkBox.style.display = 'none';
      if (hotlineBanner) hotlineBanner.style.display = 'none';
      return;
    }

    if (watermarkBox) {
      watermarkBox.style.display = 'block';
      watermarkBox.innerText = (textInput?.value || 'Lời nhắn mẫu: Shop Huy Vân cảm ơn quý khách!');
    }
    if (hotlineBanner) {
      hotlineBanner.style.display = 'block';
      hotlineBanner.innerText = `Hotline khiếu nại và đổi trả sản phẩm | ${hotlineInput?.value || '0909 128 999'}`;
    }
  }

  // 6. PICKING ASSIGNMENT
  function openModalAssignPick() {
    const selected = getSelectedOrders();
    const count = selected.length;
    const subtitle = document.getElementById('assign-pick-subtitle');
    if (subtitle) {
      subtitle.innerText = `Gom hàng của ${count > 0 ? count : 'tất cả'} đơn chưa phân công rồi phân công cho người đi lấy trong kho`;
    }
    window.openModal('modal-assign-picking');
  }
  function savePickAssignment() {
    const picker = document.getElementById('assign-pick-staff-select')?.value || 'Nhân viên kho 1';
    window.closeModal('modal-assign-picking');
    // HONEST STATUS: No fake toast claiming D1 write until ManifestService endpoint is wired
    window.showToast(`ℹ️ Phân công nhặt hàng cho "${picker}" đang kết nối ManifestService Core.`);
  }

  // 7. QUICK VIEW ITEMS (TRUTHFUL DATA EXTRACTION — NO INVENTED SKUS OR PRICES)
  function openModalViewItems() {
    const selected = getSelectedOrders();
    const allOrders = window.__OMIHUB_LIVE_STATE__?.orders || [];
    const targetOrders = selected.length > 0 ? selected : allOrders.slice(0, 10);
    renderItemsInQuickView(targetOrders, isGroupSkuQuickView);
    window.openModal('modal-view-items');
  }
  function toggleViewItemsGroupSku(cb) {
    isGroupSkuQuickView = cb.checked;
    openModalViewItems();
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
    let totalQty = 0;
    orders.forEach(o => {
      if (Array.isArray(o.items) && o.items.length > 0) {
        o.items.forEach(it => {
          rawItems.push({ ...it, order_sn: o.order_sn });
          totalQty += (it.quantity || 1);
        });
      } else {
        // Truthful: No fake SKU or fake 50,000 VND
        rawItems.push({
          item_name: 'Đơn hàng #' + o.order_sn + ' (Chưa có dữ liệu SKU chi tiết từ sàn)',
          sku: 'CHUA_DONG_BO',
          quantity: 1,
          price: o.total_amount || 0,
          image_url: '',
          order_sn: o.order_sn
        });
        totalQty += 1;
      }
    });

    let displayItems = [];
    if (groupBySku) {
      const skuMap = new Map();
      rawItems.forEach(it => {
        const key = it.sku || it.item_name;
        if (!skuMap.has(key)) {
          skuMap.set(key, { ...it, totalQuantity: it.quantity || 1, orderCount: 1 });
        } else {
          const existing = skuMap.get(key);
          existing.totalQuantity += (it.quantity || 1);
          existing.orderCount += 1;
        }
      });
      displayItems = Array.from(skuMap.values());
    } else {
      displayItems = rawItems.map(it => ({ ...it, totalQuantity: it.quantity || 1, orderCount: 1 }));
    }

    if (searchInput) {
      searchInput.placeholder = `Tìm kiếm trong ${displayItems.length} mặt hàng, ${totalQty} sản phẩm, ${orders.length} đơn hàng`;
    }

    if (displayItems.length === 0) {
      listEl.innerHTML = `
        <div style="display:flex; flex-direction:column; align-items:center; justify-content:center; padding:32px 16px; color:#64748b;">
          <div style="font-size:32px; margin-bottom:8px;">📦</div>
          <div style="font-weight:700; font-size:14px; color:#0f172a;">Không có mặt hàng nào để hiển thị</div>
        </div>
      `;
      return;
    }

    let html = '';
    displayItems.forEach((it, idx) => {
      const thumb = it.image_url ? `<img src="${escapeHtml(it.image_url)}" style="width:48px; height:48px; object-fit:cover; border-radius:6px; border:1px solid #e2e8f0;"/>` :
        `<div style="width:48px; height:48px; border-radius:6px; background:#f1f5f9; display:flex; align-items:center; justify-content:center; font-size:20px; border:1px solid #cbd5e1;">📦</div>`;
      html += `
        <div class="quick-item-card" style="display:flex; align-items:center; justify-content:space-between; padding:10px 14px; border-bottom:1px solid #f1f5f9; gap:12px;">
          <div style="display:flex; align-items:center; gap:12px; flex:1;">
            <span style="font-size:12px; font-weight:700; color:#94a3b8; width:18px;">${idx + 1}</span>
            ${thumb}
            <div style="display:flex; flex-direction:column; gap:2px; flex:1;">
              <div style="font-size:12.5px; font-weight:700; color:#0f172a;">${escapeHtml(it.model_name || it.item_name)}</div>
              <div style="font-size:11px; color:#64748b; font-family:monospace;">SKU: <strong style="color:#0284c7;">${escapeHtml(it.sku || 'N/A')}</strong></div>
            </div>
          </div>
          <div style="display:flex; align-items:center; gap:12px;">
            <span class="status-badge" style="background:#eff6ff; color:#1d4ed8; font-size:11px; padding:3px 8px; border-radius:4px; font-weight:600;">${it.orderCount || 1} đơn</span>
            <span style="font-size:14px; font-weight:800; color:#ea580c; min-width:32px; text-align:right;">x ${it.totalQuantity}</span>
          </div>
        </div>
      `;
    });
    listEl.innerHTML = html;
  }

  // 8. BATCH PACKING DRAWER (HONEST STATUS)
  function openDrawerBatchPacking() {
    const selected = getSelectedOrders();
    const textarea = document.getElementById('batch-pack-textarea');
    const countEl = document.getElementById('batch-pack-count-display');
    const trackingCodes = selected.map(o => o.tracking_number || o.order_sn).filter(Boolean);
    if (textarea) textarea.value = trackingCodes.join('\n');
    if (countEl) countEl.innerText = `${trackingCodes.length} mã đơn hàng / vận đơn`;
    document.getElementById('drawer-batch-packing')?.classList.add('open');
  }
  function closeDrawerBatchPacking() {
    document.getElementById('drawer-batch-packing')?.classList.remove('open');
  }
  function switchBatchPackAction(actionBtn, action) {
    document.querySelectorAll('#batch-pack-action-tabs .feature-tab-btn').forEach(b => b.classList.remove('active'));
    actionBtn.classList.add('active');
    window.showToast(`Chế độ xử lý hàng loạt: ${actionBtn.innerText.trim()}`);
  }
  function executeBatchPacking() {
    const textarea = document.getElementById('batch-pack-textarea');
    const codes = (textarea?.value || '').split('\n').map(s => s.trim()).filter(Boolean);
    if (codes.length === 0) {
      window.showToast('⚠️ Vui lòng dán danh sách mã đơn hàng hoặc mã vận đơn cần đóng gói!');
      return;
    }
    closeDrawerBatchPacking();
    // HONEST STATUS: No client-side state mutation without server video proof
    window.showToast(`ℹ️ Đóng gói ${codes.length} đơn yêu cầu quay video bằng chứng qua PackingProofService (Chưa kết nối Core đầy đủ).`);
  }

  // 9. THERMAL BARCODE & QR CONFIG MODAL
  function openModalThermalConfig() {
    window.openModal('modal-thermal-barcode-config');
    updateThermalPreview();
  }
  function updateThermalPreview() {
    const width = document.getElementById('thermal-input-width')?.value || '35';
    const height = document.getElementById('thermal-input-height')?.value || '22';
    const qrChecked = document.getElementById('thermal-radio-qr')?.checked;
    const previewBarcode = document.getElementById('thermal-preview-barcode-area');
    const previewDim = document.getElementById('thermal-preview-dim');
    if (previewDim) previewDim.innerText = `${width}mm × ${height}mm`;
    if (previewBarcode) {
      if (qrChecked) {
        previewBarcode.innerHTML = `
          <div style="display:flex; align-items:center; gap:8px;">
            <div style="width:48px; height:48px; background:#000; border-radius:4px; display:flex; align-items:center; justify-content:center; color:#fff; font-size:10px; font-weight:800;">QR</div>
            <div style="font-size:10px; color:#1e293b; line-height:1.2;">
              <div style="font-weight:700; font-family:monospace;">SPXVN06189855781B</div>
              <div style="color:#64748b;">******06 (TP.HCM)</div>
            </div>
          </div>
        `;
      } else {
        previewBarcode.innerHTML = `
          <div style="display:flex; flex-direction:column; align-items:center; gap:2px;">
            <div style="width:140px; height:32px; background:repeating-linear-gradient(90deg, #000 0px, #000 2px, transparent 2px, transparent 4px);"></div>
            <div style="font-size:9.5px; font-weight:700; font-family:monospace; color:#0f172a;">SPXVN06189855781B</div>
          </div>
        `;
      }
    }
  }
  function executeThermalPrint() {
    window.closeModal('modal-thermal-barcode-config');
    window.showToast('ℹ️ In tem nhiệt mini đang kết nối driver máy in nhiệt (Chưa kết nối Core).');
  }

  // 10. FLOATING MORE DROPDOWN MENU (⋮)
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

  function selectPrepMethod(m) {
    document.querySelectorAll('.prep-method-box').forEach(b => {
      b.style.borderColor = '#cbd5e1';
      b.style.background = '#fff';
    });
    const active = document.getElementById('method-' + m);
    if (active) {
      active.style.borderColor = 'var(--primary, #FF6B00)';
      active.style.background = '#eff6ff';
    }
  }

  // Export to global window scope for backwards compatibility with existing button onclicks
  window.selectPrepMethod = selectPrepMethod;
  window.renderOrderFulfillmentToolbar = renderOrderFulfillmentToolbar;
  window.singlePrepareOrder = singlePrepareOrder;
  window.confirmBatchPrepareOrders = confirmBatchPrepareOrders;
  window.printInstantOrders = printInstantOrders;
  window.openModalPrintLabel = openModalPrintLabel;
  window.switchPrintFilterTab = switchPrintFilterTab;
  window.executePrintShippingLabels = executePrintShippingLabels;
  window.openDrawerWatermark = openDrawerWatermark;
  window.closeDrawerWatermark = closeDrawerWatermark;
  window.toggleWatermarkSwitch = toggleWatermarkSwitch;
  window.switchWatermarkPlatform = switchWatermarkPlatform;
  window.selectWatermarkTemplate = selectWatermarkTemplate;
  window.updateWatermarkPreview = updateWatermarkPreview;
  window.openModalAssignPick = openModalAssignPick;
  window.savePickAssignment = savePickAssignment;
  window.openModalViewItems = openModalViewItems;
  window.toggleViewItemsGroupSku = toggleViewItemsGroupSku;
  window.filterQuickViewItems = filterQuickViewItems;
  window.renderItemsInQuickView = renderItemsInQuickView;
  window.openDrawerBatchPacking = openDrawerBatchPacking;
  window.closeDrawerBatchPacking = closeDrawerBatchPacking;
  window.switchBatchPackAction = switchBatchPackAction;
  window.executeBatchPacking = executeBatchPacking;
  window.openModalThermalConfig = openModalThermalConfig;
  window.updateThermalPreview = updateThermalPreview;
  window.executeThermalPrint = executeThermalPrint;
  window.toggleMoreOrderMenu = toggleMoreOrderMenu;

})(typeof window !== 'undefined' ? window : globalThis);
