/**
 * =========================================================================
 * OMIHUB ERP — SALES ANALYTICS, CASHFLOW & SETTLEMENT MODULE (R35 Phase B1)
 * File: analytics/apps/fe/js/analytics/sales-report.js
 * Zero hardcoded metrics, zero fabricated fee percentages, D1 verified vs estimated badges.
 * =========================================================================
 */
(function (window) {
  'use strict';

  const state = {
    preset: '7d',
    from: '',
    to: '',
    shopId: 'all',
    channel: 'all',
    settlementTab: 'pending',
    topStatus: 'DELIVERED',
    overview: null,
    cashflow: null,
    topProducts: [],
    staffPacking: [],
    loading: false,
    _loaded: false,
    lastUpdatedAt: null
  };

  function escapeHtml(val) {
    if (val === null || val === undefined) return '';
    return String(val)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatVnd(amount) {
    if (amount === null || amount === undefined || Number.isNaN(Number(amount))) {
      return 'Chưa có dữ liệu đối soát';
    }
    return Number(amount).toLocaleString('vi-VN') + ' ₫';
  }

  function formatNum(n) {
    if (n === null || n === undefined || Number.isNaN(Number(n))) return '0';
    return Number(n).toLocaleString('vi-VN');
  }

  function getAuthToken() {
    try {
      return (
        window.localStorage.getItem('omihub_staff_token') ||
        window.localStorage.getItem('shv_admin_token') ||
        ''
      );
    } catch (_) {
      return '';
    }
  }

  async function apiRequest(method, path, options) {
    const opts = options || {};
    if (window.omihubLiveApi && typeof window.omihubLiveApi.request === 'function') {
      return window.omihubLiveApi.request(method, path, opts);
    }
    const base =
      window.__OMIHUB_API_BASE__ ||
      (window.__OMIHUB_LIVE_STATE__ && window.__OMIHUB_LIVE_STATE__.apiBaseUrl) ||
      'https://huyvan-worker-api.nghiemchihuy.workers.dev';
    const url = new URL(path, base);
    if (opts.query) {
      Object.entries(opts.query).forEach(([k, v]) => {
        if (v !== undefined && v !== null && v !== '' && v !== 'all') {
          url.searchParams.set(k, String(v));
        }
      });
    }
    const headers = { Accept: 'application/json' };
    const token = getAuthToken();
    if (token) headers.Authorization = 'Bearer ' + token;
    let body;
    if (opts.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(opts.body);
    }
    const res = await fetch(url.toString(), { method, headers, body });
    let json = null;
    try {
      json = await res.json();
    } catch (_) {
      json = null;
    }
    return { ok: res.ok, status: res.status, json };
  }

  function renderStatusBadge(status) {
    const st = String(status || 'MISSING_SOURCE').toUpperCase();
    if (st === 'VERIFIED_SETTLED') {
      return '<span class="r35-badge r35-badge-verified" data-settlement-badge="VERIFIED_SETTLED">✓ Đã đối soát</span>';
    }
    if (st === 'ORDER_GMV_UNRECONCILED') {
      return '<span class="r35-badge r35-badge-pending" data-settlement-badge="ORDER_GMV_UNRECONCILED">📋 GMV đơn sàn (chưa đối soát quyết toán)</span>';
    }
    if (st === 'MANUALLY_ENTERED_UNVERIFIED') {
      return '<span class="r35-badge r35-badge-estimated" data-settlement-badge="MANUALLY_ENTERED_UNVERIFIED">✍️ Nhập thủ công (chưa đối soát sàn)</span>';
    }
    if (st === 'ESTIMATED') {
      return '<span class="r35-badge r35-badge-estimated" data-settlement-badge="ESTIMATED">≈ Ước tính</span>';
    }
    if (st === 'PENDING') {
      return '<span class="r35-badge r35-badge-pending" data-settlement-badge="PENDING">⏳ Chờ đối soát</span>';
    }
    return '<span class="r35-badge r35-badge-missing" data-settlement-badge="MISSING_SOURCE">⚠️ Thiếu nguồn dữ liệu</span>';
  }

  function ensureRootContainer() {
    let dyn = document.getElementById('sales-report-dynamic-root');
    if (dyn) return dyn;
    const panel = document.getElementById('view-sales-statistics');
    if (!panel) return null;
    panel.innerHTML = '<div id="sales-report-dynamic-root" class="r35-module-root"></div>';
    return document.getElementById('sales-report-dynamic-root');
  }

  function ensureSettlementModal() {
    if (document.getElementById('r35-modal-settlement')) return;
    const modal = document.createElement('div');
    modal.id = 'r35-modal-settlement';
    modal.className = 'modal-backdrop r35-modal-backdrop';
    modal.innerHTML = `
      <div class="modal-box r35-modal-box" style="max-width:560px;">
        <div class="modal-header r35-modal-header">
          <div>🧾 Nhập / Đối Soát Tài Chính Đơn Hàng (Settlement D1)</div>
          <button type="button" class="r35-btn r35-btn-sm modal-close" onclick="const m = document.getElementById('r35-modal-settlement'); if(m){ m.classList.remove('open'); m.style.display='none'; }">✕</button>
        </div>
        <div class="modal-body r35-modal-body">
          <div style="background:#eff6ff;border:1px solid #bfdbfe;border-radius:8px;padding:10px 12px;font-size:12px;color:#1e40af;margin-bottom:14px;">
            Hệ thống không tự nhân tỷ lệ % phí sàn giả định. Nhập tay không có chứng từ sàn/ngân hàng sẽ được lưu dưới trạng thái <strong>Nhập thủ công (MANUALLY_ENTERED_UNVERIFIED)</strong>; chọn <strong>Đã đối soát (VERIFIED_SETTLED)</strong> bắt buộc có mã chứng từ (<code>sourceRef</code>), thời điểm đối soát và thực nhận khớp khấu trừ.
          </div>
          <div class="r35-grid-2">
            <div>
              <label style="font-size:12px;font-weight:600;display:block;margin-bottom:4px;">Mã đơn hàng (order_sn) *</label>
              <input type="text" id="r35-settle-order-sn" class="r35-input" style="width:100%;" placeholder="VD: SN-A-001" />
            </div>
            <div>
              <label style="font-size:12px;font-weight:600;display:block;margin-bottom:4px;">Gian hàng (shop_id) *</label>
              <input type="text" id="r35-settle-shop-id" class="r35-input" style="width:100%;" placeholder="VD: shopA" />
            </div>
            <div>
              <label style="font-size:12px;font-weight:600;display:block;margin-bottom:4px;">Sàn TMĐT *</label>
              <select id="r35-settle-channel" class="r35-select" style="width:100%;">
                <option value="shopee">Shopee</option>
                <option value="lazada">Lazada</option>
                <option value="tiktok">TikTok Shop</option>
              </select>
            </div>
            <div>
              <label style="font-size:12px;font-weight:600;display:block;margin-bottom:4px;">Trạng thái đối soát *</label>
              <select id="r35-settle-status" class="r35-select" style="width:100%;">
                <option value="MANUALLY_ENTERED_UNVERIFIED" selected>Nhập thủ công - Chưa có chứng từ sàn (MANUALLY_ENTERED_UNVERIFIED)</option>
                <option value="VERIFIED_SETTLED">Đã đối soát (VERIFIED_SETTLED)</option>
                <option value="ESTIMATED">Ước tính (ESTIMATED)</option>
                <option value="PENDING">Chờ quyết toán (PENDING)</option>
              </select>
            </div>
            <div>
              <label style="font-size:12px;font-weight:600;display:block;margin-bottom:4px;">Tiền hàng GMV (₫)</label>
              <input type="number" id="r35-settle-gmv" class="r35-input" style="width:100%;" value="250000" />
            </div>
            <div>
              <label style="font-size:12px;font-weight:600;display:block;margin-bottom:4px;">Giảm giá / Voucher Shop (₫)</label>
              <input type="number" id="r35-settle-voucher" class="r35-input" style="width:100%;" value="10000" />
            </div>
            <div>
              <label style="font-size:12px;font-weight:600;display:block;margin-bottom:4px;">Phí cố định sàn (₫)</label>
              <input type="number" id="r35-settle-fixed-fee" class="r35-input" style="width:100%;" value="12000" />
            </div>
            <div>
              <label style="font-size:12px;font-weight:600;display:block;margin-bottom:4px;">Phí dịch vụ / thanh toán (₫)</label>
              <input type="number" id="r35-settle-service-fee" class="r35-input" style="width:100%;" value="8000" />
            </div>
            <div>
              <label style="font-size:12px;font-weight:600;display:block;margin-bottom:4px;">Phí khác (₫)</label>
              <input type="number" id="r35-settle-other-fees" class="r35-input" style="width:100%;" value="0" />
            </div>
            <div>
              <label style="font-size:12px;font-weight:600;display:block;margin-bottom:4px;">Thực nhận (Net Payout ₫)</label>
              <input type="number" id="r35-settle-net-payout" class="r35-input" style="width:100%;" value="220000" />
            </div>
            <div>
              <label style="font-size:12px;font-weight:600;display:block;margin-bottom:4px;">Giá vốn COGS (₫)</label>
              <input type="number" id="r35-settle-cogs" class="r35-input" style="width:100%;" value="140000" />
            </div>
            <div>
              <label style="font-size:12px;font-weight:600;display:block;margin-bottom:4px;">Thời điểm đối soát (bắt buộc cho Đã đối soát)</label>
              <input type="text" id="r35-settle-settled-at" class="r35-input" style="width:100%;" placeholder="YYYY-MM-DD hoặc epoch ms (trống nếu nhập tay)" />
            </div>
            <div style="grid-column: 1 / -1;">
              <label style="font-size:12px;font-weight:600;display:block;margin-bottom:4px;">Mã chứng từ sàn / sao kê ngân hàng — bắt buộc cho Đã đối soát</label>
              <input type="text" id="r35-settle-source-ref" class="r35-input" style="width:100%;" placeholder="shopee_payout:PAYOUT-20261122-001" />
            </div>
          </div>
          <div id="r35-settle-feedback" style="margin-top:10px;font-size:12.5px;"></div>
        </div>
        <div class="modal-footer r35-modal-footer">
          <button type="button" class="r35-btn" onclick="const m = document.getElementById('r35-modal-settlement'); if(m){ m.classList.remove('open'); m.style.display='none'; }">Đóng</button>
          <button type="button" id="r35-btn-save-settlement" class="r35-btn r35-btn-primary" onclick="window.OmiHubSalesReport.submitSettlement()">💾 Lưu đối soát D1</button>
        </div>
      </div>
    `;
    document.body.appendChild(modal);
  }

  function renderSvgChart(series) {
    const items = Array.isArray(series) ? series : [];
    if (items.length === 0) {
      return `
        <div style="padding:36px 16px;text-align:center;color:#64748b;font-size:13px;background:#f8fafc;border-radius:10px;">
          Chưa có dữ liệu chuỗi thời gian thực tế trong khoảng ngày đã chọn.
        </div>
      `;
    }
    const maxGmv = Math.max(1, ...items.map(d => Number(d.gmv ?? d.revenue ?? d.totalGmv ?? 0)));
    const maxOrders = Math.max(1, ...items.map(d => Number(d.orders ?? d.orderCount ?? d.totalOrders ?? 0)));
    const width = 920;
    const height = 250;
    const leftPad = 65;
    const rightPad = 50;
    const topPad = 24;
    const bottomPad = 40;
    const plotW = width - leftPad - rightPad;
    const plotH = height - topPad - bottomPad;
    const stepX = plotW / Math.max(1, items.length);

    let barsHtml = '';
    const linePoints = [];

    items.forEach((pt, idx) => {
      const gmv = Number(pt.gmv ?? pt.revenue ?? pt.totalGmv ?? 0);
      const orders = Number(pt.orders ?? pt.orderCount ?? pt.totalOrders ?? 0);
      const cancelled = Number(pt.cancelled ?? pt.cancelledOrders ?? pt.cancelledCount ?? 0);
      const label = String(pt.date || pt.bucket || pt.label || '').slice(-5);
      const cx = Math.round(leftPad + idx * stepX + stepX / 2);
      const barW = Math.min(28, Math.max(10, Math.floor(stepX * 0.42)));

      const orderBarH = Math.round((orders / maxOrders) * plotH);
      const cancelBarH = Math.round((cancelled / maxOrders) * plotH);
      const orderY = topPad + plotH - orderBarH;
      const cancelY = topPad + plotH - cancelBarH;

      const gmvY = Math.round(topPad + plotH - (gmv / maxGmv) * plotH);
      linePoints.push(`${cx},${gmvY}`);

      barsHtml += `
        <g class="r35-chart-point" data-date="${escapeHtml(pt.date || label)}" data-gmv="${gmv}" data-orders="${orders}">
          <rect x="${cx - barW / 2}" y="${orderY}" width="${barW}" height="${Math.max(2, orderBarH)}" fill="#2563eb" rx="3" opacity="0.85"></rect>
          ${cancelled > 0 ? `<rect x="${cx - barW / 2}" y="${cancelY}" width="${barW}" height="${Math.max(2, cancelBarH)}" fill="#dc2626" rx="2"></rect>` : ''}
          <circle cx="${cx}" cy="${gmvY}" r="4.5" fill="#ffffff" stroke="#16a34a" stroke-width="2.5"></circle>
          <text x="${cx}" y="${height - 12}" text-anchor="middle" fill="#64748b" font-size="11">${escapeHtml(label)}</text>
        </g>
      `;
    });

    const polyline = linePoints.length > 1
      ? `<polyline fill="none" stroke="#16a34a" stroke-width="2.8" points="${linePoints.join(' ')}" />`
      : '';

    return `
      <svg viewBox="0 0 ${width} ${height}" style="width:100%;height:240px;display:block;">
        <line x1="${leftPad}" y1="${topPad}" x2="${width - rightPad}" y2="${topPad}" stroke="#f1f5f9" />
        <line x1="${leftPad}" y1="${topPad + plotH / 2}" x2="${width - rightPad}" y2="${topPad + plotH / 2}" stroke="#f1f5f9" />
        <line x1="${leftPad}" y1="${topPad + plotH}" x2="${width - rightPad}" y2="${topPad + plotH}" stroke="#cbd5e1" />
        <text x="${leftPad - 8}" y="${topPad + 8}" text-anchor="end" fill="#64748b" font-size="10.5">${escapeHtml(formatNum(maxGmv))}₫</text>
        <text x="${leftPad - 8}" y="${topPad + plotH}" text-anchor="end" fill="#64748b" font-size="10.5">0₫</text>
        <text x="${width - rightPad + 8}" y="${topPad + 8}" text-anchor="start" fill="#2563eb" font-size="10.5">${escapeHtml(formatNum(maxOrders))} đơn</text>
        ${barsHtml}
        ${polyline}
      </svg>
    `;
  }

  function renderView() {
    const root = ensureRootContainer();
    if (!root) return;
    ensureSettlementModal();

    const ov = state.overview || {};
    const cf = state.cashflow || {};

    const gmv = ov.gmv ?? ov.totalGmv ?? ov.revenue ?? 0;
    const netRevenue = ov.netRevenue ?? ov.totalRevenue ?? gmv;
    const netProfit = ov.netProfit !== undefined ? ov.netProfit : (cf.netProfit !== undefined ? cf.netProfit : null);
    const totalOrders = ov.totalOrders ?? ov.orderCount ?? 0;
    const cancelledOrders = ov.cancelledOrders ?? ov.cancelledAndReturnedOrders ?? ov.returnCancelCount ?? 0;
    const missingPriceCount = Number(ov.missingPriceOrderCount ?? cf.missingPriceOrderCount ?? 0);
    const unverifiedDateCount = Number(ov.unverifiedCreatedAtCount ?? cf.unverifiedCreatedAtCount ?? 0);
    const dataQualityStatus = ov.settlementStatus || cf.settlementStatus || 'MISSING_SOURCE';
    const timeSeries = ov.timeSeries || ov.series || ov.dailySeries || [];
    const byChannel = ov.byChannel || ov.channelBreakdown || cf.byChannel || [];

    const shops = (window.__OMIHUB_LIVE_STATE__ && Array.isArray(window.__OMIHUB_LIVE_STATE__.shops))
      ? window.__OMIHUB_LIVE_STATE__.shops
      : [];

    const shopOptionsHtml = [
      `<option value="all" ${state.shopId === 'all' ? 'selected' : ''}>Tất cả gian hàng</option>`,
      ...shops.map(s => {
        const sid = s.shop_id || s.shopId || s.id;
        const sname = s.shop_name || s.shopName || sid;
        return `<option value="${escapeHtml(sid)}" ${state.shopId === sid ? 'selected' : ''}>${escapeHtml(sname)} (${escapeHtml(sid)})</option>`;
      })
    ].join('');

    const goodsAmount = cf.gmvAmount ?? cf.goodsAmount ?? gmv;
    const productDiscount = cf.productDiscount ?? 0;
    const shopVoucher = cf.shopVoucher ?? 0;
    const platformFees = cf.totalFees !== undefined ? cf.totalFees : (cf.fixedFee !== undefined && cf.fixedFee !== null ? Number(cf.fixedFee || 0) + Number(cf.serviceFee || 0) + Number(cf.paymentFee || 0) + Number(cf.affiliateFee || 0) + Number(cf.otherFees || 0) : null);
    const taxWithheld = cf.taxWithheld !== undefined ? cf.taxWithheld : null;
    const netPayout = cf.netPayout !== undefined ? cf.netPayout : (ov.netPayout !== undefined ? ov.netPayout : null);
    const cogsTotal = cf.cogsSnapshot !== undefined ? cf.cogsSnapshot : (cf.totalCogs !== undefined ? cf.totalCogs : null);

    root.innerHTML = `
      <div class="r35-card">
        <div class="r35-header-bar">
          <div>
            <h2 style="margin:0;font-size:18px;color:#0f172a;">📊 Báo Cáo Doanh Thu, Dòng Tiền & Đối Soát Sàn (D1 Thật)</h2>
            <div style="font-size:12.5px;color:#64748b;margin-top:2px;">
              Múi giờ chuẩn: <strong>Asia/Ho_Chi_Minh (UTC+7)</strong> · Tách biệt quyết toán thật và ước tính, không nhân % phí giả định
            </div>
          </div>
          <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
            ${renderStatusBadge(dataQualityStatus)}
            ${missingPriceCount > 0
              ? `<span class="r35-badge r35-badge-missing" id="r35-missing-price-badge">⚠️ ${formatNum(missingPriceCount)} đơn chỉ có trạng thái (chưa có giá)</span>`
              : ''}
            ${unverifiedDateCount > 0
              ? `<span class="r35-badge r35-badge-missing" id="r35-unverified-date-badge">🕒 ${formatNum(unverifiedDateCount)} đơn chờ xác minh ngày nguồn</span>`
              : ''}
            <button type="button" id="r35-btn-open-settlement" class="r35-btn r35-btn-primary" onclick="window.OmiHubSalesReport.openSettlementModal()">
              🧾 Nhập / Đối soát đơn
            </button>
          </div>
        </div>

        <div class="r35-toolbar">
          <div class="r35-tabs" role="tablist" aria-label="Bộ lọc thời gian">
            <button type="button" class="r35-tab-btn ${state.preset === 'today' ? 'active' : ''}" data-sales-preset="today" onclick="window.OmiHubSalesReport.setPreset('today')">Hôm nay</button>
            <button type="button" class="r35-tab-btn ${state.preset === 'yesterday' ? 'active' : ''}" data-sales-preset="yesterday" onclick="window.OmiHubSalesReport.setPreset('yesterday')">Hôm qua</button>
            <button type="button" class="r35-tab-btn ${state.preset === '7d' ? 'active' : ''}" data-sales-preset="7d" onclick="window.OmiHubSalesReport.setPreset('7d')">7 ngày qua</button>
            <button type="button" class="r35-tab-btn ${state.preset === '30d' ? 'active' : ''}" data-sales-preset="30d" onclick="window.OmiHubSalesReport.setPreset('30d')">30 ngày qua</button>
          </div>
          <input type="date" id="r35-sales-from" class="r35-input" value="${escapeHtml(state.from)}" aria-label="Từ ngày" />
          <input type="date" id="r35-sales-to" class="r35-input" value="${escapeHtml(state.to)}" aria-label="Đến ngày" />
          <button type="button" id="r35-btn-apply-dates" class="r35-btn" onclick="window.OmiHubSalesReport.applyCustomDates()">Áp dụng ngày</button>
          <select id="r35-sales-shop-filter" class="r35-select" aria-label="Lọc theo gian hàng" onchange="window.OmiHubSalesReport.setShopFilter(this.value)">
            ${shopOptionsHtml}
          </select>
          <select id="r35-sales-channel-filter" class="r35-select" aria-label="Lọc theo sàn" onchange="window.OmiHubSalesReport.setChannelFilter(this.value)">
            <option value="all" ${state.channel === 'all' ? 'selected' : ''}>Tất cả sàn</option>
            <option value="shopee" ${state.channel === 'shopee' ? 'selected' : ''}>Shopee</option>
            <option value="lazada" ${state.channel === 'lazada' ? 'selected' : ''}>Lazada</option>
            <option value="tiktok" ${state.channel === 'tiktok' ? 'selected' : ''}>TikTok Shop</option>
          </select>
        </div>

        <div class="r35-kpi-grid">
          <div class="r35-kpi-box">
            <div class="r35-kpi-label"><span>Doanh thu (GMV)</span> ${renderStatusBadge(ov.gmvSourceStatus || 'MISSING_SOURCE')}</div>
            <div class="r35-kpi-val" id="metric-revenue">${escapeHtml(formatVnd(netRevenue))}</div>
            <div class="r35-kpi-sub">Tổng giá trị đơn hợp lệ</div>
          </div>
          <div class="r35-kpi-box">
            <div class="r35-kpi-label"><span>Lợi nhuận ròng</span> ${renderStatusBadge(dataQualityStatus)}</div>
            <div class="r35-kpi-val" id="metric-profit">${escapeHtml(netProfit === null ? 'Chưa có dữ liệu đối soát' : formatVnd(netProfit))}</div>
            <div class="r35-kpi-sub">Thực nhận trừ giá vốn SKU</div>
          </div>
          <div class="r35-kpi-box">
            <div class="r35-kpi-label"><span>Đơn hoàn / huỷ</span></div>
            <div class="r35-kpi-val" id="metric-returns">${escapeHtml(formatNum(cancelledOrders))}</div>
            <div class="r35-kpi-sub">Đơn huỷ & trả hàng</div>
          </div>
          <div class="r35-kpi-box">
            <div class="r35-kpi-label"><span>Đơn đã bán</span></div>
            <div class="r35-kpi-val" id="metric-orders">${escapeHtml(formatNum(totalOrders))}</div>
            <div class="r35-kpi-sub">Đơn phát sinh trong kỳ</div>
          </div>
        </div>

        <div class="r35-card" style="margin-bottom:0;">
          <div class="r35-header-bar">
            <div style="font-weight:700;font-size:14px;">📈 Biểu Đồ Doanh Thu & Số Lượng Đơn Theo Ngày</div>
            <div style="font-size:12px;color:#64748b;" id="chart-date-subtitle">Kỳ báo cáo: ${escapeHtml(state.preset.toUpperCase())}</div>
          </div>
          <div id="chart-container">${renderSvgChart(timeSeries)}</div>
        </div>
      </div>

      <div class="r35-grid-2">
        <div class="r35-card" style="margin-bottom:0;">
          <div class="r35-header-bar">
            <div style="font-weight:700;font-size:14.5px;">💰 Phân Tích Dòng Tiền & Quyết Toán</div>
            <div class="r35-tabs">
              <button type="button" class="r35-tab-btn ${state.settlementTab === 'pending' ? 'active' : ''}" data-settlement-tab="pending" onclick="window.OmiHubSalesReport.setSettlementTab('pending')">Chờ quyết toán</button>
              <button type="button" class="r35-tab-btn ${state.settlementTab === 'settled' ? 'active' : ''}" data-settlement-tab="settled" onclick="window.OmiHubSalesReport.setSettlementTab('settled')">Đã quyết toán</button>
              <button type="button" class="r35-tab-btn ${state.settlementTab === 'cancelled' ? 'active' : ''}" data-settlement-tab="cancelled" onclick="window.OmiHubSalesReport.setSettlementTab('cancelled')">Đã huỷ</button>
            </div>
          </div>
          <div class="r35-scroll-x">
            <table class="r35-table">
              <tbody>
                <tr>
                  <td>🛒 Tiền hàng (GMV)</td>
                  <td style="text-align:right;font-weight:700;" id="profit-item-goods">${escapeHtml(formatVnd(goodsAmount))}</td>
                </tr>
                <tr>
                  <td>% Giảm giá sản phẩm</td>
                  <td style="text-align:right;color:#d97706;" id="profit-item-discount">- ${escapeHtml(formatVnd(productDiscount))}</td>
                </tr>
                <tr>
                  <td>🏷️ Voucher của shop</td>
                  <td style="text-align:right;color:#d97706;" id="profit-item-voucher">- ${escapeHtml(formatVnd(shopVoucher))}</td>
                </tr>
                <tr>
                  <td>🏛️ Phí sàn & thanh toán (từ bảng đối soát)</td>
                  <td style="text-align:right;" id="profit-item-fees">${escapeHtml(platformFees === null ? 'Chưa có dữ liệu đối soát' : formatVnd(platformFees))}</td>
                </tr>
                <tr>
                  <td>📑 Thuế khấu trừ</td>
                  <td style="text-align:right;" id="profit-item-tax">${escapeHtml(taxWithheld === null ? 'Chưa có dữ liệu đối soát' : formatVnd(taxWithheld))}</td>
                </tr>
                <tr>
                  <td>📦 Giá vốn hàng bán (COGS)</td>
                  <td style="text-align:right;" id="profit-item-cogs">${escapeHtml(cogsTotal === null ? 'Chưa có dữ liệu đối soát' : formatVnd(cogsTotal))}</td>
                </tr>
                <tr style="background:#f8fafc;">
                  <td><strong>💵 THỰC NHẬN (NET PAYOUT)</strong></td>
                  <td style="text-align:right;font-weight:800;color:#2563eb;" id="profit-total-revenue">${escapeHtml(netPayout === null ? 'Chưa có dữ liệu đối soát' : formatVnd(netPayout))}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>

        <div class="r35-card" style="margin-bottom:0;">
          <div class="r35-header-bar">
            <div style="font-weight:700;font-size:14.5px;">🏪 Phân Bổ Theo Sàn TMĐT & Hiệu Suất Đóng Gói</div>
          </div>
          <div class="r35-scroll-x">
            <table class="r35-table">
              <thead>
                <tr>
                  <th>Sàn</th>
                  <th style="text-align:center;">Số đơn</th>
                  <th style="text-align:right;">Doanh thu GMV</th>
                  <th style="text-align:right;">Thực nhận</th>
                </tr>
              </thead>
              <tbody id="channel-breakdown-tbody">
                ${Array.isArray(byChannel) && byChannel.length > 0
                  ? byChannel.map(ch => `
                    <tr>
                      <td><strong>${escapeHtml(String(ch.channel || '').toUpperCase())}</strong></td>
                      <td style="text-align:center;">${escapeHtml(formatNum(ch.orders ?? ch.orderCount ?? 0))}</td>
                      <td style="text-align:right;font-weight:600;">${escapeHtml(formatVnd(ch.gmv ?? ch.revenue ?? 0))}</td>
                      <td style="text-align:right;">${escapeHtml(ch.netPayout === null || ch.netPayout === undefined ? 'Chưa có dữ liệu đối soát' : formatVnd(ch.netPayout))}</td>
                    </tr>
                  `).join('')
                  : '<tr><td colspan="4" style="text-align:center;color:#64748b;">Chưa có đơn phát sinh theo bộ lọc hiện tại.</td></tr>'}
              </tbody>
            </table>
          </div>

          <div style="font-weight:700;font-size:13.5px;margin:14px 0 8px;">🎥 Hiệu Suất Nhân Viên Quay Video Đóng Gói</div>
          <div class="r35-scroll-x">
            <table class="r35-table">
              <thead>
                <tr>
                  <th>Nhân viên</th>
                  <th style="text-align:center;">Số đơn đã quay</th>
                  <th style="text-align:right;">Cập nhật gần nhất</th>
                </tr>
              </thead>
              <tbody id="r35-staff-packing-tbody">
                ${Array.isArray(state.staffPacking) && state.staffPacking.length > 0
                  ? state.staffPacking.map(st => `
                    <tr>
                      <td>${escapeHtml(st.operatorId || st.actorId || st.staffName || 'Nhân viên kho')}</td>
                      <td style="text-align:center;font-weight:700;">${escapeHtml(formatNum(st.packedOrdersCount ?? st.videoCount ?? st.count ?? 0))}</td>
                      <td style="text-align:right;color:#64748b;">${st.lastPackedAt ? escapeHtml(new Date(Number(st.lastPackedAt)).toLocaleString('vi-VN')) : '—'}</td>
                    </tr>
                  `).join('')
                  : '<tr><td colspan="3" style="text-align:center;color:#64748b;">Chưa có lượt tải video đóng gói trong kỳ.</td></tr>'}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      <div class="r35-card">
        <div class="r35-header-bar">
          <div style="font-weight:700;font-size:14.5px;">🏆 Top Sản Phẩm Theo Trạng Thái Đơn Hàng</div>
          <div class="r35-tabs">
            <button type="button" class="r35-tab-btn ${state.topStatus === 'DELIVERED' ? 'active' : ''}" data-top-status="DELIVERED" onclick="window.OmiHubSalesReport.setTopStatus('DELIVERED')">Đã giao (DELIVERED)</button>
            <button type="button" class="r35-tab-btn ${state.topStatus === 'READY_TO_SHIP' ? 'active' : ''}" data-top-status="READY_TO_SHIP" onclick="window.OmiHubSalesReport.setTopStatus('READY_TO_SHIP')">Chờ lấy hàng (READY_TO_SHIP)</button>
            <button type="button" class="r35-tab-btn ${state.topStatus === 'CANCELLED' ? 'active' : ''}" data-top-status="CANCELLED" onclick="window.OmiHubSalesReport.setTopStatus('CANCELLED')">Đã huỷ (CANCELLED)</button>
            <button type="button" class="r35-tab-btn ${state.topStatus === 'RETURNED' ? 'active' : ''}" data-top-status="RETURNED" onclick="window.OmiHubSalesReport.setTopStatus('RETURNED')">Hoàn trả (RETURNED)</button>
          </div>
        </div>
        <div class="r35-scroll-x">
          <table class="r35-table">
            <thead>
              <tr>
                <th>Mã SKU</th>
                <th>Tên sản phẩm</th>
                <th style="text-align:center;">Số lượng</th>
                <th style="text-align:center;">Số đơn</th>
                <th style="text-align:right;">Doanh thu SKU</th>
              </tr>
            </thead>
            <tbody id="r35-top-products-tbody">
              ${Array.isArray(state.topProducts) && state.topProducts.length > 0
                ? state.topProducts.map(item => `
                  <tr>
                    <td><code>${escapeHtml(item.sku || 'N/A')}</code></td>
                    <td>${escapeHtml(item.itemName || item.item_name || item.title || item.sku || '')}</td>
                    <td style="text-align:center;font-weight:700;">${escapeHtml(formatNum(item.totalQuantity ?? item.quantity ?? 0))}</td>
                    <td style="text-align:center;">${escapeHtml(formatNum(item.orderCount ?? item.orders ?? 0))}</td>
                    <td style="text-align:right;font-weight:700;">${escapeHtml(formatVnd(item.totalRevenue ?? item.revenue ?? 0))}</td>
                  </tr>
                `).join('')
                : '<tr><td colspan="5" style="text-align:center;color:#64748b;">Không có sản phẩm nào ở trạng thái này trong kỳ đã chọn.</td></tr>'}
            </tbody>
          </table>
        </div>
      </div>
    `;
  }

  async function refresh() {
    state._loaded = true;
    state.loading = true;
    const baseQuery = {
      preset: state.preset,
      from: state.from || undefined,
      to: state.to || undefined,
      shop_id: state.shopId !== 'all' ? state.shopId : undefined,
      shopId: state.shopId !== 'all' ? state.shopId : undefined,
      channel: state.channel !== 'all' ? state.channel : undefined
    };

    try {
      const [ovRes, cfRes, topRes, staffRes] = await Promise.all([
        apiRequest('GET', '/api/v1/analytics/overview', { query: baseQuery }),
        apiRequest('GET', '/api/v1/analytics/cashflow-breakdown', {
          query: { ...baseQuery, tab: state.settlementTab, settlement_status: state.settlementTab }
        }),
        apiRequest('GET', '/api/v1/analytics/top-products', {
          query: { ...baseQuery, status: state.topStatus }
        }),
        apiRequest('GET', '/api/v1/analytics/staff-packing', { query: baseQuery })
      ]);

      if (ovRes.ok && ovRes.json) {
        state.overview = ovRes.json.data || ovRes.json;
      }
      if (cfRes.ok && cfRes.json) {
        state.cashflow = cfRes.json.data || cfRes.json;
      }
      if (topRes.ok && topRes.json) {
        const d = topRes.json.data || topRes.json;
        state.topProducts = Array.isArray(d) ? d : (Array.isArray(d.items) ? d.items : (Array.isArray(d.products) ? d.products : []));
      }
      if (staffRes.ok && staffRes.json) {
        const s = staffRes.json.data || staffRes.json;
        state.staffPacking = Array.isArray(s) ? s : (Array.isArray(s.items) ? s.items : (Array.isArray(s.staff) ? s.staff : []));
      }
      state.lastUpdatedAt = Date.now();
    } catch (err) {
      console.warn('[OmiHubSalesReport] refresh error:', err);
    } finally {
      state.loading = false;
      renderView();
    }
    return state;
  }

  async function setPreset(preset) {
    const map = {
      'hom-nay': 'today',
      'hom-qua': 'yesterday',
      '7-ngay': '7d',
      '30-ngay': '30d'
    };
    state.preset = map[preset] || preset || '7d';
    if (state.preset !== 'custom') {
      state.from = '';
      state.to = '';
    }
    return refresh();
  }

  async function applyCustomDates(fromVal, toVal) {
    const fInput = document.getElementById('r35-sales-from') || document.getElementById('filter-date-start');
    const tInput = document.getElementById('r35-sales-to') || document.getElementById('filter-date-end');
    state.from = fromVal || (fInput && fInput.value) || '';
    state.to = toVal || (tInput && tInput.value) || '';
    state.preset = 'custom';
    return refresh();
  }

  async function setShopFilter(shopId) {
    state.shopId = shopId || 'all';
    return refresh();
  }

  async function setChannelFilter(channel) {
    state.channel = channel || 'all';
    return refresh();
  }

  async function setSettlementTab(tab) {
    const map = {
      'cho-quyet-toan': 'pending',
      'da-quyet-toan': 'settled',
      'da-huy': 'cancelled'
    };
    state.settlementTab = map[tab] || tab || 'pending';
    return refresh();
  }

  async function setTopStatus(status) {
    state.topStatus = status || 'DELIVERED';
    return refresh();
  }

  function openSettlementModal() {
    ensureSettlementModal();
    const modal = document.getElementById('r35-modal-settlement');
    const orders = (window.__OMIHUB_LIVE_STATE__ && window.__OMIHUB_LIVE_STATE__.orders) || [];
    const firstOrder = orders[0];
    const snEl = document.getElementById('r35-settle-order-sn');
    const shopEl = document.getElementById('r35-settle-shop-id');
    const chEl = document.getElementById('r35-settle-channel');
    const fb = document.getElementById('r35-settle-feedback');
    if (fb) fb.innerHTML = '';
    if (firstOrder) {
      if (snEl && !snEl.value) snEl.value = firstOrder.order_sn || '';
      if (shopEl && !shopEl.value) shopEl.value = firstOrder.shop_id || 'shopA';
      if (chEl && firstOrder.channel) chEl.value = firstOrder.channel;
    }
    if (modal) {
      modal.classList.add('open');
      modal.style.display = 'flex';
    }
  }

  function parseSettledAtInput(raw) {
    const trimmed = String(raw || '').trim();
    if (!trimmed) return null;
    if (/^\d+$/.test(trimmed)) {
      const num = Number(trimmed);
      return Number.isFinite(num) && num > 0 ? num : NaN;
    }
    const parsed = Date.parse(trimmed);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : NaN;
  }

  async function submitSettlement() {
    const orderSn = (document.getElementById('r35-settle-order-sn')?.value || '').trim();
    const shopId = (document.getElementById('r35-settle-shop-id')?.value || '').trim();
    const channel = (document.getElementById('r35-settle-channel')?.value || 'shopee').trim();
    const settlementStatus = (document.getElementById('r35-settle-status')?.value || 'MANUALLY_ENTERED_UNVERIFIED').trim();
    const gmvAmount = Number(document.getElementById('r35-settle-gmv')?.value || 0);
    const shopVoucher = Number(document.getElementById('r35-settle-voucher')?.value || 0);
    const fixedFee = Number(document.getElementById('r35-settle-fixed-fee')?.value || 0);
    const serviceFee = Number(document.getElementById('r35-settle-service-fee')?.value || 0);
    const otherFees = Number(document.getElementById('r35-settle-other-fees')?.value || 0);
    const rawNetPayout = (document.getElementById('r35-settle-net-payout')?.value || '').trim();
    const netPayout = rawNetPayout === '' ? null : Number(rawNetPayout);
    const rawCogs = (document.getElementById('r35-settle-cogs')?.value || '').trim();
    const cogsSnapshot = rawCogs === '' ? null : Number(rawCogs);
    const sourceRef = (document.getElementById('r35-settle-source-ref')?.value || '').trim();
    const settledAtRaw = document.getElementById('r35-settle-settled-at')?.value || '';
    const settledAtEpochMs = parseSettledAtInput(settledAtRaw);
    const fb = document.getElementById('r35-settle-feedback');

    if (!orderSn || !shopId) {
      if (fb) fb.innerHTML = '<span style="color:#dc2626;">⚠️ Vui lòng nhập đầy đủ Mã đơn hàng và Gian hàng.</span>';
      return { ok: false };
    }
    if (Number.isNaN(settledAtEpochMs)) {
      if (fb) fb.innerHTML = '<span style="color:#dc2626;">⚠️ Thời điểm đối soát không hợp lệ. Nhập ngày YYYY-MM-DD, ISO datetime hoặc epoch ms.</span>';
      return { ok: false };
    }
    if (settlementStatus === 'VERIFIED_SETTLED') {
      if (!sourceRef) {
        if (fb) fb.innerHTML = '<span style="color:#dc2626;">⚠️ Trạng thái Đã đối soát (VERIFIED_SETTLED) bắt buộc phải có Mã chứng từ sàn / sao kê ngân hàng (sourceRef).</span>';
        return { ok: false };
      }
      if (settledAtEpochMs === null || !Number.isFinite(settledAtEpochMs) || settledAtEpochMs <= 0) {
        if (fb) fb.innerHTML = '<span style="color:#dc2626;">⚠️ Trạng thái Đã đối soát (VERIFIED_SETTLED) bắt buộc phải có Thời điểm đối soát hợp lệ (settledAt).</span>';
        return { ok: false };
      }
      if (netPayout === null || !Number.isFinite(netPayout)) {
        if (fb) fb.innerHTML = '<span style="color:#dc2626;">⚠️ Trạng thái Đã đối soát (VERIFIED_SETTLED) bắt buộc phải có số tiền Thực nhận (Net Payout).</span>';
        return { ok: false };
      }
    }

    const res = await apiRequest('POST', '/api/v1/analytics/settlements', {
      body: {
        orderSn,
        order_sn: orderSn,
        shopId,
        shop_id: shopId,
        channel,
        settlementStatus,
        settlement_status: settlementStatus,
        gmvAmount,
        gmv_amount: gmvAmount,
        shopVoucher,
        shop_voucher: shopVoucher,
        fixedFee,
        fixed_fee: fixedFee,
        serviceFee,
        service_fee: serviceFee,
        otherFees,
        other_fees: otherFees,
        netPayout,
        net_payout: netPayout,
        cogsSnapshot,
        cogs_snapshot: cogsSnapshot,
        sourceRef: sourceRef || null,
        source_ref: sourceRef || null,
        settledAtEpochMs,
        settled_at: settledAtEpochMs
      }
    });

    if (res.ok) {
      const modal = document.getElementById('r35-modal-settlement');
      if (modal) {
        modal.classList.remove('open');
        modal.style.display = 'none';
      }
      if (typeof window.showToast === 'function') {
        const statusLabels = {
          VERIFIED_SETTLED: 'đối soát tài chính',
          MANUALLY_ENTERED_UNVERIFIED: 'nhập thủ công (chưa đối soát sàn)',
          ESTIMATED: 'ước tính tài chính',
          PENDING: 'chờ quyết toán',
        };
        const statusLabel = statusLabels[settlementStatus] || 'dữ liệu tài chính';
        window.showToast(`✅ Đã lưu ${statusLabel} đơn #${orderSn} vào D1`);
      }
      await refresh();
    } else if (fb) {
      const msg = (res.json && (res.json.error?.message || res.json.error)) || ('Lỗi HTTP ' + res.status);
      fb.innerHTML = `<span style="color:#dc2626;">❌ Không lưu được đối soát: ${escapeHtml(msg)}</span>`;
    }
    return res;
  }

  function isSalesViewActiveOnBoot() {
    const panel = document.getElementById('view-sales-statistics');
    if (!panel || panel.style.display === 'none') return false;
    const hash = String(window.location.hash || '').toLowerCase();
    return !hash || hash === '#' || hash === '#sales' || hash === '#view-sales-statistics';
  }

  function ensureLoaded() {
    if (!state._loaded && !state.loading) {
      state._loaded = true;
      return refresh();
    }
    return Promise.resolve(state);
  }

  function init() {
    renderView();
    if (isSalesViewActiveOnBoot()) {
      refresh();
    }
  }

  // Hook legacy dashboard globals so topbar buttons trigger real D1 queries
  window.setDateFilter = function (_btn, key) {
    return setPreset(key);
  };
  window.switchProfitTab = function (_btn, tabKey) {
    return setSettlementTab(tabKey);
  };
  window.switchShopFilter = function (shopVal) {
    return setShopFilter(shopVal);
  };
  window.applyCustomDate = function () {
    return applyCustomDates();
  };

  window.OmiHubSalesReport = {
    init,
    ensureLoaded,
    refresh,
    setPreset,
    applyCustomDates,
    setShopFilter,
    setChannelFilter,
    setSettlementTab,
    setTopStatus,
    openSettlementModal,
    submitSettlement,
    getState: () => ({ ...state })
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})(typeof window !== 'undefined' ? window : globalThis);
