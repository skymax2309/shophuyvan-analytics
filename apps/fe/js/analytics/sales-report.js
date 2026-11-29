/**
 * =========================================================================
 * OMIHUB ERP — SALES ANALYTICS, CASHFLOW & SETTLEMENT MODULE (R35 Phase B1 / R39)
 * File: analytics/apps/fe/js/analytics/sales-report.js
 * Zero hardcoded metrics, zero fabricated fee percentages, D1 verified vs estimated badges.
 * Migration 0017 / 0018 source-event finance contract.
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
    settlementTab: 'ALL',
    topStatus: 'DELIVERED',
    overview: null,
    cashflow: null,
    topProducts: [],
    staffPacking: [],
    authority: null,
    authorityLoading: false,
    syncLoading: false,
    activeSyncKind: null,
    syncStatusBanner: null,
    loading: false,
    _loaded: false,
    lastUpdatedAt: null
  };

  const SYNC_BANNER_STYLES = {
    loading: { bg: '#eff6ff', border: '#93c5fd', color: '#1e3a8a' },
    success: { bg: '#dcfce7', border: '#86efac', color: '#14532d' },
    warn: { bg: '#fef3c7', border: '#fcd34d', color: '#78350f' },
    error: { bg: '#fee2e2', border: '#fca5a5', color: '#991b1b' },
    info: { bg: '#f1f5f9', border: '#cbd5e1', color: '#334155' }
  };

  function notifyToast(msg, durationMs) {
    if (typeof window.showToast === 'function') {
      window.showToast(msg, durationMs);
    }
  }

  function applySyncStatusDom(banner) {
    const el = typeof document !== 'undefined' && typeof document.getElementById === 'function'
      ? document.getElementById('r35-finance-sync-status')
      : null;
    if (!el) return;
    if (!banner || !banner.text) {
      if (typeof el.setAttribute === 'function') el.setAttribute('data-tone', '');
      if (el.style) el.style.display = 'none';
      el.innerHTML = '';
      return;
    }
    const tone = SYNC_BANNER_STYLES[banner.tone] ? banner.tone : 'info';
    const palette = SYNC_BANNER_STYLES[tone];
    if (typeof el.setAttribute === 'function') el.setAttribute('data-tone', tone);
    if (el.style) {
      el.style.display = 'flex';
      el.style.background = palette.bg;
      el.style.borderColor = palette.border;
      el.style.color = palette.color;
    }
    el.innerHTML = `<span id="r35-finance-sync-status-text" style="flex:1;word-break:break-word;">${escapeHtml(banner.text)}</span><button type="button" aria-label="Đóng thông báo đồng bộ" onclick="window.OmiHubSalesReport.clearSyncStatus()" style="background:transparent;border:none;color:inherit;cursor:pointer;font-size:13px;padding:2px 6px;opacity:0.75;flex-shrink:0;">✕</button>`;
  }

  function setSyncStatusBanner(tone, text) {
    state.syncStatusBanner = text ? { tone: tone || 'info', text: String(text), updatedAt: Date.now() } : null;
    applySyncStatusDom(state.syncStatusBanner);
  }

  function clearSyncStatus() {
    state.syncStatusBanner = null;
    applySyncStatusDom(null);
  }

  function updateSyncButtonsUi() {
    if (typeof document === 'undefined' || typeof document.getElementById !== 'function') return;
    const busy = Boolean(state.syncLoading);
    const configs = [
      {
        id: 'r35-btn-sync-finance',
        activeKind: 'marketplace',
        busyLabel: '⏳ Đang đồng bộ Shopee/Lazada...',
        idleLabel: '🔄 Đồng bộ đối soát Shopee/Lazada'
      },
      {
        id: 'r35-btn-sync-tiktok-finance',
        activeKind: 'tiktok',
        busyLabel: '⏳ Đang đồng bộ TikTok...',
        idleLabel: '🎵 Đồng bộ TikTok (từ xa / PC)'
      }
    ];
    for (const cfg of configs) {
      const btn = document.getElementById(cfg.id);
      if (!btn) continue;
      btn.disabled = busy;
      if (btn.style) {
        btn.style.opacity = busy ? '0.72' : '1';
        btn.style.cursor = busy ? 'not-allowed' : 'pointer';
      }
      btn.textContent = busy && state.activeSyncKind === cfg.activeKind ? cfg.busyLabel : cfg.idleLabel;
    }
  }

  function renderSyncStatusBannerHtml() {
    const banner = state.syncStatusBanner;
    if (!banner || !banner.text) {
      return '<div id="r35-finance-sync-status" data-tone="" role="status" aria-live="polite" style="display:none;flex:1 1 100%;align-items:center;justify-content:space-between;gap:8px;padding:8px 12px;border-radius:6px;border:1px solid #cbd5e1;font-size:12.5px;line-height:1.4;font-weight:600;"></div>';
    }
    const tone = SYNC_BANNER_STYLES[banner.tone] ? banner.tone : 'info';
    const palette = SYNC_BANNER_STYLES[tone];
    return `<div id="r35-finance-sync-status" data-tone="${escapeHtml(tone)}" role="status" aria-live="polite" style="flex:1 1 100%;display:flex;align-items:center;justify-content:space-between;gap:8px;padding:8px 12px;border-radius:6px;background:${palette.bg};border:1px solid ${palette.border};color:${palette.color};font-size:12.5px;line-height:1.4;font-weight:600;"><span id="r35-finance-sync-status-text" style="flex:1;word-break:break-word;">${escapeHtml(banner.text)}</span><button type="button" aria-label="Đóng thông báo đồng bộ" onclick="window.OmiHubSalesReport.clearSyncStatus()" style="background:transparent;border:none;color:inherit;cursor:pointer;font-size:13px;padding:2px 6px;opacity:0.75;flex-shrink:0;">✕</button></div>`;
  }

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

  function formatSignedVnd(amount) {
    if (amount === null || amount === undefined || Number.isNaN(Number(amount))) {
      return 'Chưa có dữ liệu đối soát';
    }
    const n = Number(amount);
    if (n === 0) return '0 ₫';
    if (n > 0) return '+' + n.toLocaleString('vi-VN') + ' ₫';
    // Signed seller convention: negative numbers render with a single negative sign
    return '-' + Math.abs(n).toLocaleString('vi-VN') + ' ₫';
  }

  function formatSignedVndOrPending(item, totalOrders) {
    if (!item) return 'Chưa có dữ liệu đối soát';
    if (item.subtotal === null || item.subtotal === undefined) {
      if (item.knownOrders === 0 && totalOrders > 0) {
        return `Chưa đồng bộ (còn ${item.missingOrders ?? totalOrders}/${totalOrders} đơn thiếu nguồn)`;
      }
      return 'Chưa có dữ liệu đối soát';
    }
    const n = Number(item.subtotal);
    let formatted = '';
    if (n === 0) formatted = '0 ₫';
    else if (n > 0) formatted = '+' + n.toLocaleString('vi-VN') + ' ₫';
    else formatted = '-' + Math.abs(n).toLocaleString('vi-VN') + ' ₫';

    if (item.missingOrders > 0 && totalOrders > 0) {
      return `${formatted} <span style="font-size:11px;color:#64748b;font-weight:normal;">(còn ${item.missingOrders}/${totalOrders} đơn thiếu nguồn)</span>`;
    }
    return formatted;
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
    if (st === 'PENDING' || st === 'PENDING_SETTLEMENT') {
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

  function ensureFinanceAuthorityModal() {
    let modal = document.getElementById('r35-modal-finance-authority');
    if (!modal) {
      modal = document.createElement('div');
      modal.id = 'r35-modal-finance-authority';
      modal.className = 'modal-backdrop r35-modal-backdrop';
      modal.innerHTML = `
        <div class="modal-box r35-modal-box" style="max-width:680px; width:92vw;">
          <div class="modal-header r35-modal-header" style="display:flex;justify-content:space-between;align-items:center;">
            <div>🔎 Quyền Đối Soát Nguồn Sàn TMĐT (Finance Authority)</div>
            <button type="button" class="r35-btn r35-btn-sm modal-close" onclick="window.OmiHubSalesReport.closeFinanceAuthorityModal()">✕</button>
          </div>
          <div class="modal-body r35-modal-body" id="r35-finance-authority-modal-body" style="max-height:70vh; overflow-y:auto; padding:16px;">
            <div style="text-align:center;padding:24px;color:#64748b;">Đang tải thông tin quyền đối soát...</div>
          </div>
          <div class="modal-footer r35-modal-footer" style="display:flex;justify-content:flex-end;gap:8px;">
            <button type="button" class="r35-btn" onclick="window.OmiHubSalesReport.closeFinanceAuthorityModal()">Đóng</button>
            <button type="button" class="r35-btn r35-btn-primary" onclick="window.OmiHubSalesReport.openFinanceAuthorityPanel(true)">⚡ Kiểm tra quyền lại (Probe)</button>
          </div>
        </div>
      `;
      document.body.appendChild(modal);
    }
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
    ensureFinanceAuthorityModal();

    const ov = state.overview || {};
    const cf = state.cashflow || {};

    const totalOrders = ov.totalOrders ?? cf.totalOrders ?? ov.orderCount ?? 0;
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

    // Metrics for the 8 cards
    const gmvVal = ov.totalGmv ?? ov.gmv ?? cf.gmvAmount ?? 0;
    const buyerPaidVal = cf.buyerPaidSubtotal ?? cf.buyerPaid ?? ov.buyerPaidSubtotal ?? ov.buyerPaid ?? null;
    const actualIncomeVal = cf.actualIncomeSubtotal ?? cf.netPayout ?? ov.actualIncomeSubtotal ?? ov.netPayout ?? null;
    const estimatedIncomeVal = cf.estimatedIncomeSubtotal ?? cf.estimatedIncome ?? ov.estimatedIncomeSubtotal ?? ov.estimatedIncome ?? null;
    const cogsVal = cf.cogsSubtotal ?? cf.cogsSnapshot ?? ov.cogsSubtotal ?? ov.cogsSnapshot ?? null;
    const opsVal = cf.operatingCostsSubtotal ?? cf.operatingCosts ?? ov.operatingCostsSubtotal ?? ov.operatingCosts ?? null;
    const actualProfitVal = cf.actualProfitSubtotal ?? cf.netProfit ?? ov.actualProfitSubtotal ?? ov.netProfit ?? null;
    const estimatedProfitVal = cf.estimatedProfitSubtotal ?? cf.estimatedProfit ?? ov.estimatedProfitSubtotal ?? ov.estimatedProfit ?? null;

    // Coverage & provenance
    const cov = cf.coverage || ov.coverage || {};
    const actualIncomeCount = cov.actualIncomeCount ?? ov.settledOrdersCount ?? 0;
    const missingActualIncomeCount = cov.missingActualIncomeCount ?? Math.max(0, totalOrders - actualIncomeCount);
    const missingCogsCount = cov.missingCogsCount ?? 0;
    const migrationWarning = ov.migrationWarning || cf.migrationWarning;

    // 14 fields of cashflow.sourceBreakdown
    const sb = cf.sourceBreakdown || {};

    root.innerHTML = `
      <div class="r35-card" id="r35-sales-report-root">
        <div class="r35-header-bar" style="flex-wrap:wrap;gap:10px;">
          <div>
            <h2 style="margin:0;font-size:18px;color:#0f172a;">📊 Báo Cáo Doanh Thu, Dòng Tiền & Đối Soát Sàn (D1 Thật)</h2>
            <div style="font-size:12.5px;color:#64748b;margin-top:2px;">
              Múi giờ chuẩn: <strong>Asia/Ho_Chi_Minh (UTC+7)</strong> · Đối soát sự kiện nguồn sàn 0017, không nhân % phí giả định
            </div>
          </div>
          <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
            ${renderStatusBadge(dataQualityStatus)}
            <span class="r35-badge r35-badge-pending" data-settlement-badge="ORDER_GMV_UNRECONCILED">📋 GMV đơn sàn (chưa đối soát quyết toán)</span>
            ${missingPriceCount > 0
              ? `<span class="r35-badge r35-badge-missing" id="r35-missing-price-badge">⚠️ ${formatNum(missingPriceCount)} đơn chỉ có trạng thái (chưa có giá)</span>`
              : ''}
            ${unverifiedDateCount > 0
              ? `<span class="r35-badge r35-badge-missing" id="r35-unverified-date-badge">🕒 ${formatNum(unverifiedDateCount)} đơn chờ xác minh ngày nguồn</span>`
              : ''}
            ${totalOrders > 0
              ? `<span class="r35-badge r35-badge-info" id="r35-coverage-badge">🎯 Tiến độ đối soát: ${formatNum(actualIncomeCount)}/${formatNum(totalOrders)} đơn</span>`
              : ''}
            ${missingActualIncomeCount > 0 && totalOrders > 0
              ? `<span class="r35-badge r35-badge-missing" id="r35-missing-income-badge">⏳ ${formatNum(missingActualIncomeCount)} đơn chưa có quyết toán sàn</span>`
              : ''}
            ${missingCogsCount > 0
              ? `<span class="r35-badge r35-badge-missing" id="r35-missing-cogs-badge">📦 ${formatNum(missingCogsCount)} đơn thiếu giá vốn SKU</span>`
              : ''}
            ${migrationWarning
              ? `<span class="r35-badge r35-badge-missing" id="r35-migration-warning-badge">⚠️ ${escapeHtml(migrationWarning)}</span>`
              : ''}
          </div>
        </div>

        <!-- Toolbar bộ lọc thời gian & sàn -->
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

        <!-- Thanh điều khiển đối soát nguồn sàn TMĐT (Finance Control Bar) -->
        <div class="r35-finance-control-bar" style="background:#f1f5f9;border:1px solid #e2e8f0;border-radius:8px;padding:10px 14px;margin-bottom:14px;display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px;">
          <div style="display:flex;align-items:center;gap:8px;">
            <span style="font-size:14px;">🏛️</span>
            <div>
              <strong style="font-size:13px;color:#0f172a;">Đối Soát Nguồn Sàn (D1 Authority & Sync)</strong>
              <div style="font-size:11.5px;color:#64748b;">Nguồn D1 chính thức: Shopee (phân trang), Lazada & TikTok từ xa (Bridge :19510)</div>
            </div>
          </div>
          <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
            <button type="button" id="r35-btn-finance-authority" class="r35-btn r35-btn-sm" style="background:#fff;border:1px solid #cbd5e1;" onclick="window.OmiHubSalesReport.openFinanceAuthorityPanel()">
              🔎 Kiểm tra quyền đối soát
            </button>
            <button type="button" id="r35-btn-sync-finance" class="r35-btn r35-btn-sm r35-btn-primary" ${state.syncLoading ? 'disabled' : ''} style="${state.syncLoading ? 'opacity:0.72;cursor:not-allowed;' : ''}" onclick="window.OmiHubSalesReport.syncFinanceData()">
              ${state.syncLoading && state.activeSyncKind === 'marketplace' ? '⏳ Đang đồng bộ Shopee/Lazada...' : '🔄 Đồng bộ đối soát Shopee/Lazada'}
            </button>
            <button type="button" id="r35-btn-sync-tiktok-finance" class="r35-btn r35-btn-sm" ${state.syncLoading ? 'disabled' : ''} style="background:#000;color:#fff;border:none;${state.syncLoading ? 'opacity:0.72;cursor:not-allowed;' : ''}" onclick="window.OmiHubSalesReport.syncTikTokLocalFinance()">
              ${state.syncLoading && state.activeSyncKind === 'tiktok' ? '⏳ Đang đồng bộ TikTok...' : '🎵 Đồng bộ TikTok (từ xa / PC)'}
            </button>
          </div>
          ${renderSyncStatusBannerHtml()}
        </div>

        <!-- Lưới 8 Card Tài Chính Độc Lập -->
        <div class="r35-kpi-grid" style="grid-template-columns:repeat(auto-fit, minmax(220px, 1fr));gap:12px;margin-bottom:16px;">
          <!-- 1. GMV -->
          <div class="r35-kpi-box">
            <div class="r35-kpi-label"><span>Tiền hàng (GMV)</span> <span class="r35-badge r35-badge-pending" style="font-size:10px;">Chưa đối soát</span></div>
            <div class="r35-kpi-val" id="metric-revenue">${escapeHtml(formatVnd(gmvVal))}</div>
            <div class="r35-kpi-sub">Tổng tiền hàng đơn hợp lệ</div>
          </div>
          <!-- 2. Khách thanh toán -->
          <div class="r35-kpi-box">
            <div class="r35-kpi-label"><span>Khách thanh toán</span></div>
            <div class="r35-kpi-val" id="metric-buyer-paid" style="color:#0284c7;">${escapeHtml(buyerPaidVal !== null ? formatVnd(buyerPaidVal) : 'Chưa có quan sát')}</div>
            <div class="r35-kpi-sub">Quan sát thanh toán người mua</div>
          </div>
          <!-- 3. Thực nhận đã quyết toán (Net Payout) -->
          <div class="r35-kpi-box">
            <div class="r35-kpi-label"><span>Thực nhận sàn (Net Payout)</span>${(cf.netPayout === null || ov.netPayout === null) && actualIncomeVal !== null && missingActualIncomeCount > 0 ? `<span class="r35-badge r35-badge-pending" style="font-size:10px;">Một phần (${formatNum(actualIncomeCount)}/${formatNum(totalOrders)})</span>` : ''}</div>
            <div class="r35-kpi-val" id="metric-net-payout" style="color:#16a34a;font-weight:800;">${escapeHtml(actualIncomeVal !== null ? formatVnd(actualIncomeVal) : 'Chờ quyết toán sàn')}</div>
            <div class="r35-kpi-sub">${actualIncomeCount}/${totalOrders} đơn đã có chứng từ</div>
          </div>
          <!-- 4. Ước tính sàn -->
          <div class="r35-kpi-box">
            <div class="r35-kpi-label"><span>Ước tính sàn</span></div>
            <div class="r35-kpi-val" id="metric-estimated-income" style="color:#d97706;">${escapeHtml(estimatedIncomeVal !== null ? formatVnd(estimatedIncomeVal) : 'Chưa có dữ liệu')}</div>
            <div class="r35-kpi-sub">Ước tính chưa trừ phí thực tế</div>
          </div>
          <!-- 5. Giá vốn hàng bán (COGS) -->
          <div class="r35-kpi-box">
            <div class="r35-kpi-label"><span>Giá vốn thực (COGS)</span></div>
            <div class="r35-kpi-val" id="metric-cogs" style="color:#dc2626;">${escapeHtml(cogsVal !== null ? formatVnd(cogsVal) : 'Chưa có dữ liệu')}</div>
            <div class="r35-kpi-sub">Giá vốn xuất kho SKU thực tế</div>
          </div>
          <!-- 6. Chi phí vận hành -->
          <div class="r35-kpi-box">
            <div class="r35-kpi-label"><span>Chi phí vận hành</span></div>
            <div class="r35-kpi-val" id="metric-ops-cost">${escapeHtml(opsVal !== null ? formatVnd(opsVal) : 'Chưa có dữ liệu')}</div>
            <div class="r35-kpi-sub">Đóng gói, bao bì, xử lý</div>
          </div>
          <!-- 7. Lợi nhuận ròng thực -->
          <div class="r35-kpi-box">
            <div class="r35-kpi-label"><span>Lợi nhuận ròng thực</span>${(cf.netProfit === null || ov.netProfit === null) && actualProfitVal !== null && Number(cov.missingActualProfitCount ?? 0) > 0 ? `<span class="r35-badge r35-badge-pending" style="font-size:10px;">Một phần (${formatNum(Number(cov.actualProfitCount ?? 0))}/${formatNum(totalOrders)})</span>` : ''}</div>
            <div class="r35-kpi-val" id="metric-profit" style="color:#2563eb;font-weight:800;">${escapeHtml(actualProfitVal !== null ? formatSignedVnd(actualProfitVal) : 'Chưa đủ dữ liệu đối soát')}</div>
            <div class="r35-kpi-sub">Thực nhận sàn trừ COGS & CPVH</div>
          </div>
          <!-- 8. Lợi nhuận ước tính -->
          <div class="r35-kpi-box">
            <div class="r35-kpi-label"><span>Lợi nhuận ước tính</span></div>
            <div class="r35-kpi-val" id="metric-estimated-profit" style="color:#475569;">${escapeHtml(estimatedProfitVal !== null ? formatSignedVnd(estimatedProfitVal) : 'Chưa có dữ liệu')}</div>
            <div class="r35-kpi-sub">Ước tính sàn trừ COGS & CPVH</div>
          </div>
        </div>

        <!-- Biểu đồ -->
        <div class="r35-card" style="margin-bottom:0;">
          <div class="r35-header-bar">
            <div style="font-weight:700;font-size:14px;">📈 Biểu Đồ Doanh Thu & Số Lượng Đơn Theo Ngày</div>
            <div style="font-size:12px;color:#64748b;" id="chart-date-subtitle">Kỳ báo cáo: ${escapeHtml(state.preset.toUpperCase())}</div>
          </div>
          <div id="chart-container">${renderSvgChart(timeSeries)}</div>
        </div>
      </div>

      <div class="r35-grid-2">
        <!-- Bảng 14 trường chi tiết dòng tiền (Cashflow Source Breakdown) -->
        <div class="r35-card" style="margin-bottom:0;">
          <div class="r35-header-bar">
            <div style="font-weight:700;font-size:14.5px;">💰 Phân Tích Dòng Tiền & Quyết Toán (14 Khoản Nguồn Sàn)</div>
            <div class="r35-tabs" role="tablist">
              <button type="button" class="r35-tab-btn ${state.settlementTab === 'ALL' ? 'active' : ''}" data-settlement-tab="ALL" onclick="window.OmiHubSalesReport.setSettlementTab('ALL')">Tất cả</button>
              <button type="button" class="r35-tab-btn ${state.settlementTab === 'PENDING_SETTLEMENT' ? 'active' : ''}" data-settlement-tab="PENDING_SETTLEMENT" onclick="window.OmiHubSalesReport.setSettlementTab('PENDING_SETTLEMENT')">Chờ quyết toán</button>
              <button type="button" class="r35-tab-btn ${state.settlementTab === 'SETTLED' ? 'active' : ''}" data-settlement-tab="SETTLED" onclick="window.OmiHubSalesReport.setSettlementTab('SETTLED')">Đã quyết toán</button>
              <button type="button" class="r35-tab-btn ${state.settlementTab === 'CANCELLED' ? 'active' : ''}" data-settlement-tab="CANCELLED" onclick="window.OmiHubSalesReport.setSettlementTab('CANCELLED')">Đã huỷ</button>
            </div>
          </div>
          <div class="r35-scroll-x">
            <table class="r35-table" style="font-size:12.5px;">
              <tbody>
                <tr>
                  <td>🛒 <strong>Tiền hàng (GMV)</strong></td>
                  <td style="text-align:right;font-weight:700;" id="profit-item-goods">${escapeHtml(formatVnd(gmvVal))}</td>
                </tr>
                <tr>
                  <td>% Giảm giá sản phẩm (productDiscount)</td>
                  <td style="text-align:right;color:#d97706;" id="cf-productDiscount">${formatSignedVndOrPending(sb.productDiscount, totalOrders)}</td>
                </tr>
                <tr>
                  <td>🏷️ Voucher của shop (shopVoucher)</td>
                  <td style="text-align:right;color:#d97706;" id="cf-shopVoucher">${formatSignedVndOrPending(sb.shopVoucher, totalOrders)}</td>
                </tr>
                <tr>
                  <td>🎟️ Voucher sàn trợ giá (platformVoucher)</td>
                  <td style="text-align:right;" id="cf-platformVoucher">${formatSignedVndOrPending(sb.platformVoucher, totalOrders)}</td>
                </tr>
                <tr>
                  <td>🏛️ Phí cố định sàn (fixedFee)</td>
                  <td style="text-align:right;" id="cf-fixedFee">${formatSignedVndOrPending(sb.fixedFee, totalOrders)}</td>
                </tr>
                <tr>
                  <td>⚡ Phí dịch vụ sàn (serviceFee)</td>
                  <td style="text-align:right;" id="cf-serviceFee">${formatSignedVndOrPending(sb.serviceFee, totalOrders)}</td>
                </tr>
                <tr>
                  <td>💳 Phí thanh toán (paymentFee)</td>
                  <td style="text-align:right;" id="cf-paymentFee">${formatSignedVndOrPending(sb.paymentFee, totalOrders)}</td>
                </tr>
                <tr>
                  <td>🤝 Phí tiếp thị liên kết (affiliateFee)</td>
                  <td style="text-align:right;" id="cf-affiliateFee">${formatSignedVndOrPending(sb.affiliateFee, totalOrders)}</td>
                </tr>
                <tr>
                  <td>📋 Phí khác của sàn (otherFees)</td>
                  <td style="text-align:right;" id="cf-otherFees">${formatSignedVndOrPending(sb.otherFees, totalOrders)}</td>
                </tr>
                <tr style="background:#f8fafc;font-weight:600;">
                  <td>∑ <strong>Tổng các loại phí sàn (totalFees)</strong></td>
                  <td style="text-align:right;color:#dc2626;" id="cf-totalFees">${formatSignedVndOrPending(sb.totalFees, totalOrders)}</td>
                </tr>
                <tr>
                  <td>🧾 Thuế GTGT (VAT)</td>
                  <td style="text-align:right;" id="cf-vat">${formatSignedVndOrPending(sb.vat, totalOrders)}</td>
                </tr>
                <tr>
                  <td>👤 Thuế TNCN (PIT)</td>
                  <td style="text-align:right;" id="cf-pit">${formatSignedVndOrPending(sb.pit, totalOrders)}</td>
                </tr>
                <tr>
                  <td>📑 Tổng thuế khấu trừ (taxWithheld)</td>
                  <td style="text-align:right;" id="cf-taxWithheld">${formatSignedVndOrPending(sb.taxWithheld, totalOrders)}</td>
                </tr>
                <tr>
                  <td>🚚 Phí vận chuyển điều chỉnh (shipping)</td>
                  <td style="text-align:right;" id="cf-shipping">${formatSignedVndOrPending(sb.shipping, totalOrders)}</td>
                </tr>
                <tr>
                  <td>↩️ Hoàn tiền / Trả hàng (refund)</td>
                  <td style="text-align:right;" id="cf-refund">${formatSignedVndOrPending(sb.refund, totalOrders)}</td>
                </tr>
                <tr>
                  <td>📦 Giá vốn hàng bán (COGS)</td>
                  <td style="text-align:right;" id="profit-item-cogs">${escapeHtml(cogsVal !== null ? formatVnd(cogsVal) : 'Chưa có dữ liệu')}</td>
                </tr>
                <tr style="background:#eff6ff;border-top:2px solid #bfdbfe;">
                  <td><strong>💵 THỰC NHẬN SÀN (NET PAYOUT)</strong></td>
                  <td style="text-align:right;font-weight:800;color:#2563eb;" id="profit-total-revenue">${escapeHtml(actualIncomeVal !== null ? formatVnd(actualIncomeVal) : 'Chờ quyết toán')}</td>
                </tr>
                <tr style="background:#f0fdf4;">
                  <td><strong>📈 LỢI NHUẬN RÒNG THỰC</strong></td>
                  <td style="text-align:right;font-weight:800;color:#16a34a;" id="profit-net-profit">${escapeHtml(actualProfitVal !== null ? formatSignedVnd(actualProfitVal) : 'Chưa đủ căn cứ đối soát')}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>

        <!-- Phân bổ theo sàn TMĐT & Nhân viên đóng gói -->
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
                      <td style="text-align:right;">${escapeHtml(ch.actualIncomeSubtotal !== null && ch.actualIncomeSubtotal !== undefined ? formatVnd(ch.actualIncomeSubtotal) : (ch.netPayout === null || ch.netPayout === undefined ? 'Chưa có dữ liệu đối soát' : formatVnd(ch.netPayout)))}</td>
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
                      <td>${escapeHtml(st.operatorId || st.staffId || st.actorId || st.staffName || 'Nhân viên kho')}</td>
                      <td style="text-align:center;font-weight:700;">${escapeHtml(formatNum(st.packedCount ?? st.packedOrdersCount ?? st.videoCount ?? st.count ?? 0))}</td>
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
                ? state.topProducts.map(item => {
                  const rawOrders = item.orderCount ?? item.orders ?? null;
                  return `
                  <tr>
                    <td><code>${escapeHtml(item.sku || 'N/A')}</code></td>
                    <td>${escapeHtml(item.itemName || item.item_name || item.title || item.sku || '')}</td>
                    <td style="text-align:center;font-weight:700;">${escapeHtml(formatNum(item.totalQty ?? item.totalQuantity ?? item.quantity ?? 0))}</td>
                    <td style="text-align:center;">${escapeHtml(rawOrders !== null ? formatNum(rawOrders) : '—')}</td>
                    <td style="text-align:right;font-weight:700;">${escapeHtml(formatVnd(item.totalGmv ?? item.totalRevenue ?? item.revenue ?? 0))}</td>
                  </tr>
                `;
                }).join('')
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
        apiRequest('GET', '/api/v1/analytics/overview', { query: { ...baseQuery, tab: state.settlementTab } }),
        apiRequest('GET', '/api/v1/analytics/cashflow-breakdown', {
          query: { ...baseQuery, tab: state.settlementTab, settlement_status: state.settlementTab }
        }),
        apiRequest('GET', '/api/v1/analytics/top-products', {
          query: { ...baseQuery, tab: state.topStatus }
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

  function normalizePreset(preset) {
    const map = {
      'hom-nay': 'today',
      'hom-qua': 'yesterday',
      '7-ngay': '7d',
      '7days': '7d',
      '30-ngay': '30d',
      '30days': '30d',
      'today': 'today',
      'yesterday': 'yesterday',
      '7d': '7d',
      '30d': '30d',
      'custom': 'custom'
    };
    return map[preset] || preset || '7d';
  }

  async function setPreset(preset) {
    state.preset = normalizePreset(preset);
    if (state.preset !== 'custom') {
      state.from = '';
      state.to = '';
    }
    return refresh();
  }

  async function applyCustomDates(fromVal, toVal) {
    const fInput = document.getElementById('r35-sales-from') || document.getElementById('input-date-from') || document.getElementById('filter-date-start');
    const tInput = document.getElementById('r35-sales-to') || document.getElementById('input-date-to') || document.getElementById('filter-date-end');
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

  function normalizeSettlementTab(tab) {
    if (!tab) return 'ALL';
    const t = String(tab).trim().toUpperCase();
    if (t === 'ALL' || t === 'TAT-CA' || t === 'TẤT CẢ') return 'ALL';
    if (t === 'PENDING' || t === 'PENDING_SETTLEMENT' || t === 'CHO-QUYET-TOAN' || t === 'CHỜ QUYẾT TOÁN') return 'PENDING_SETTLEMENT';
    if (t === 'SETTLED' || t === 'DA-QUYET-TOAN' || t === 'ĐÃ QUYẾT TOÁN') return 'SETTLED';
    if (t === 'CANCELLED' || t === 'CANCELED' || t === 'DA-HUY' || t === 'ĐÃ HUỶ') return 'CANCELLED';
    return 'ALL';
  }

  async function setSettlementTab(tab) {
    state.settlementTab = normalizeSettlementTab(tab);
    return refresh();
  }

  async function setTopStatus(status) {
    state.topStatus = status || 'DELIVERED';
    return refresh();
  }

  async function openFinanceAuthorityPanel(probe = false) {
    ensureFinanceAuthorityModal();
    const modal = document.getElementById('r35-modal-finance-authority');
    const bodyEl = document.getElementById('r35-finance-authority-modal-body');
    if (modal) {
      modal.classList.add('open');
      modal.style.display = 'flex';
    }
    if (bodyEl) {
      bodyEl.innerHTML = '<div style="text-align:center;padding:24px;color:#64748b;">⏳ Đang kiểm tra quyền đối soát...</div>';
    }

    state.authorityLoading = true;
    try {
      const q = probe ? { probe: '1' } : {};
      if (state.shopId !== 'all') q.shopId = state.shopId;
      if (state.channel !== 'all') q.channel = state.channel;

      const res = await apiRequest('GET', '/api/v1/analytics/finance-authority', { query: q });
      if (res.ok && res.json && res.json.data) {
        state.authority = res.json.data;
        renderFinanceAuthorityBody(bodyEl, res.json.data);
      } else {
        const errMsg = (res.json && res.json.error?.message) || ('Lỗi HTTP ' + res.status);
        if (bodyEl) {
          bodyEl.innerHTML = `
            <div style="background:#fee2e2;border:1px solid #fca5a5;border-radius:8px;padding:12px 16px;color:#991b1b;font-size:13px;">
              ⚠️ Không lấy được thông tin quyền đối soát: <strong>${escapeHtml(errMsg)}</strong>
            </div>
          `;
        }
      }
    } catch (err) {
      if (bodyEl) {
        bodyEl.innerHTML = `
          <div style="background:#fee2e2;border:1px solid #fca5a5;border-radius:8px;padding:12px 16px;color:#991b1b;font-size:13px;">
            ⚠️ Lỗi kết nối kiểm tra quyền đối soát: ${escapeHtml(err.message || String(err))}
          </div>
        `;
      }
    } finally {
      state.authorityLoading = false;
    }
  }

  function closeFinanceAuthorityModal() {
    const modal = document.getElementById('r35-modal-finance-authority');
    if (modal) {
      modal.classList.remove('open');
      modal.style.display = 'none';
    }
  }

  function renderFinanceAuthorityBody(container, data) {
    if (!container) return;
    const shops = Array.isArray(data.shops) ? data.shops : [];
    const checkedAt = data.checkedAtEpochMs ? new Date(data.checkedAtEpochMs).toLocaleString('vi-VN') : '—';
    const probeStr = data.probeExecuted ? 'Đã thực hiện probe trực tiếp' : 'Dữ liệu cấu hình (chưa probe)';

    let shopsHtml = '';
    if (shops.length === 0) {
      shopsHtml = '<div style="padding:16px;text-align:center;color:#64748b;">Chưa có gian hàng nào được cấu hình trong phạm vi.</div>';
    } else {
      shopsHtml = shops.map(s => {
        const isGranted = s.granted === true || s.authorityStatus === 'GRANTED' || s.authorityStatus === 'READY_LOCAL_BRIDGE';
        const badgeColor = isGranted ? '#16a34a' : '#dc2626';
        const badgeBg = isGranted ? '#dcfce7' : '#fee2e2';
        return `
          <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:12px 14px;margin-bottom:10px;">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">
              <div>
                <strong>${escapeHtml(s.shopName || s.shopId)}</strong>
                <span style="font-size:11px;color:#64748b;font-family:monospace;margin-left:6px;">[${escapeHtml(s.channel?.toUpperCase())} · ${escapeHtml(s.shopId)}]</span>
              </div>
              <span style="background:${badgeBg};color:${badgeColor};font-size:11.5px;font-weight:700;padding:2px 8px;border-radius:4px;">
                ${escapeHtml(s.authorityStatus || (isGranted ? 'GRANTED' : 'BLOCKED'))}
              </span>
            </div>
            <div style="font-size:12px;color:#475569;line-height:1.4;">
              <div>Môi trường: <strong>${escapeHtml(s.environment || 'production')}</strong> · Probe: <code>${escapeHtml(s.probeMethod || 'NONE')}</code></div>
              ${s.missingPermission ? `<div style="color:#dc2626;margin-top:3px;">Thiếu quyền sàn: <code>${escapeHtml(s.missingPermission)}</code></div>` : ''}
              ${s.blockerCode ? `<div style="color:#b91c1c;margin-top:2px;">Mã chặn: <code>${escapeHtml(s.blockerCode)}</code></div>` : ''}
              ${s.message ? `<div style="color:#334155;margin-top:2px;font-style:italic;">${escapeHtml(s.message)}</div>` : ''}
            </div>
          </div>
        `;
      }).join('');
    }

    container.innerHTML = `
      <div style="margin-bottom:12px;font-size:12px;color:#64748b;">
        Kiểm tra lúc: <strong>${escapeHtml(checkedAt)}</strong> (${escapeHtml(probeStr)})
      </div>
      ${shopsHtml}
    `;
  }

  function resolveTargetShops(allowedChannels) {
    const allowedSet = new Set((allowedChannels || []).map(ch => String(ch).trim().toLowerCase()));
    const liveShops = (window.__OMIHUB_LIVE_STATE__ && Array.isArray(window.__OMIHUB_LIVE_STATE__.shops))
      ? window.__OMIHUB_LIVE_STATE__.shops
      : (Array.isArray(state.authority?.shops) ? state.authority.shops : []);
    if (state.shopId && state.shopId !== 'all') {
      const found = liveShops.find(s => String(s.shop_id || s.shopId || s.id || '').trim() === state.shopId);
      const foundCh = String(found?.channel || (state.channel !== 'all' ? state.channel : '')).trim().toLowerCase();
      return [{
        shopId: state.shopId,
        channel: foundCh || undefined,
        environment: String(found?.environment || 'live').trim().toLowerCase(),
        shopName: String(found?.shop_name || found?.shopName || found?.name || state.shopId).trim(),
      }];
    }
    const matched = [];
    const seen = new Set();
    for (const s of liveShops) {
      const sid = String(s.shop_id || s.shopId || s.id || '').trim();
      const ch = String(s.channel || '').trim().toLowerCase();
      if (!sid || seen.has(sid)) continue;
      if (allowedSet.size > 0 && ch && !allowedSet.has(ch)) continue;
      if (state.channel !== 'all' && ch && ch !== String(state.channel).toLowerCase()) continue;
      seen.add(sid);
      matched.push({
        shopId: sid,
        channel: ch || undefined,
        environment: String(s.environment || 'live').trim().toLowerCase(),
        shopName: String(s.shop_name || s.shopName || s.name || sid).trim(),
      });
    }
    return matched;
  }

  async function syncFinanceData() {
    if (state.syncLoading) {
      notifyToast('⏳ Đang có tiến trình đồng bộ khác đang chạy, vui lòng đợi xong...', 3500);
      return;
    }
    if (state.channel === 'tiktok') {
      const tipMsg = '🎵 Kênh TikTok dùng nút "Đồng bộ TikTok (từ xa / PC)".';
      setSyncStatusBanner('info', tipMsg);
      notifyToast(tipMsg, 4000);
      return;
    }
    const allowedChannels = state.channel !== 'all' ? [state.channel] : ['shopee', 'lazada'];
    const targetShops = resolveTargetShops(allowedChannels);
    if (targetShops.length === 0) {
      const emptyMsg = '⚠️ Vui lòng chọn một gian hàng Shopee/Lazada cụ thể để đồng bộ đối soát.';
      setSyncStatusBanner('warn', emptyMsg);
      notifyToast(emptyMsg, 4500);
      return;
    }

    const liveTargets = targetShops.filter(t => t.environment !== 'test');
    const skippedTestShops = targetShops.filter(t => t.environment === 'test');
    if (liveTargets.length === 0 && skippedTestShops.length > 0) {
      const label = skippedTestShops
        .map(s => `${s.shopName || s.shopId} (${String(s.channel || '').toUpperCase()})`)
        .join(', ');
      const sandboxMsg = `ℹ️ Gian hàng ${label} đang ở chế độ Test (sandbox) nên chưa đồng bộ quyết toán thật.`;
      setSyncStatusBanner('warn', sandboxMsg);
      notifyToast(sandboxMsg, 5000);
      return;
    }

    state.syncLoading = true;
    state.activeSyncKind = 'marketplace';
    updateSyncButtonsUi();
    const startMsg = `🔄 Đang đồng bộ đối soát Shopee/Lazada cho ${liveTargets.length} gian hàng...`;
    setSyncStatusBanner('loading', startMsg);
    notifyToast(startMsg, 4000);

    try {
      let totalSynced = 0;
      let totalReplayed = 0;
      let totalSkippedAlreadySettled = 0;
      let totalObservations = 0;
      const allBlockers = [];
      const allMissingPerms = [];
      let hadFailure = false;
      let hadMoreLeft = false;
      let lastStatus = 'OK';
      let lastError = '';

      for (const target of liveTargets) {
        let cursor = null;
        let batchCount = 0;
        const maxBatches = 25;
        let shopMore = true;

        while (shopMore && batchCount < maxBatches) {
          batchCount++;
          const body = {
            shopId: target.shopId,
            channel: target.channel || (state.channel !== 'all' ? state.channel : undefined),
            preset: state.preset,
            from: state.from || undefined,
            to: state.to || undefined,
            limit: 20,
            skipExistingSettled: true,
            ...(cursor ? { cursor } : {}),
          };

          const res = await apiRequest('POST', '/api/v1/analytics/sync-finance', { body });
          if (res.ok && res.json && res.json.data) {
            const d = res.json.data;
            totalSynced += Number(d.syncedCount ?? 0);
            totalReplayed += Number(d.replayedCount ?? 0);
            totalSkippedAlreadySettled += Number(d.skippedAlreadySettledCount ?? 0);
            totalObservations += Number(d.observationCount ?? 0);
            if (Array.isArray(d.blockers)) allBlockers.push(...d.blockers);
            if (Array.isArray(d.missingPermissions)) allMissingPerms.push(...d.missingPermissions);
            if (d.syncStatus && d.syncStatus !== 'OK') lastStatus = d.syncStatus;

            if (d.hasMore === true && d.nextCursor) {
              cursor = d.nextCursor;
              const batchMsg = `🔄 ${target.shopName || target.shopId}: xong đợt ${batchCount} (+${totalSynced} mới, ${totalReplayed} đã khớp)...`;
              setSyncStatusBanner('loading', batchMsg);
              notifyToast(batchMsg, 3500);
            } else {
              shopMore = false;
            }
          } else {
            hadFailure = true;
            lastError = (res.json && res.json.error?.message) || ('Lỗi HTTP ' + res.status);
            shopMore = false;
          }
        }
        if (shopMore) {
          hadMoreLeft = true;
        }
      }

      const testSkipNote = skippedTestShops.length > 0
        ? ` (Bỏ qua ${skippedTestShops.length} shop chế độ Test: ${skippedTestShops.map(s => String(s.channel || s.shopId).toUpperCase()).join(', ')})`
        : '';

      if (!hadFailure && lastStatus === 'OK') {
        const skipSuffix = totalSkippedAlreadySettled > 0 ? ` (${totalSkippedAlreadySettled} đã có sẵn)` : '';
        const moreSuffix = hadMoreLeft ? ' — bấm lại để chạy tiếp các đơn cũ hơn.' : '.';
        const obsSuffix = totalObservations > 0 ? `, ${totalObservations} thanh toán KH` : '';
        const okMsg = `✅ Đồng bộ xong: +${totalSynced} mới, ${totalReplayed} phát lại${obsSuffix}${skipSuffix}${testSkipNote}${moreSuffix}`;
        setSyncStatusBanner('success', okMsg);
        notifyToast(okMsg, 5500);
      } else if (totalSynced > 0 || totalReplayed > 0 || lastStatus === 'PARTIAL') {
        const partialMsg = `⚠️ Đồng bộ một phần (+${totalSynced} mới, ${totalReplayed} đã khớp)${testSkipNote}. ${lastError || allBlockers[0]?.message || 'Một số đơn/shop cần kiểm tra quyền.'}`;
        setSyncStatusBanner('warn', partialMsg);
        notifyToast(partialMsg, 6000);
      } else if (hadFailure) {
        const errMsg = `❌ Đồng bộ thất bại: ${lastError}`;
        setSyncStatusBanner('error', errMsg);
        notifyToast(errMsg, 6000);
      } else {
        const blockerMsg = allBlockers[0]?.message || allMissingPerms.join(', ') || lastStatus;
        const infoMsg = `ℹ️ Trạng thái đồng bộ: ${lastStatus} — ${blockerMsg}${testSkipNote}`;
        setSyncStatusBanner('info', infoMsg);
        notifyToast(infoMsg, 5500);
      }
      await refresh();
    } catch (err) {
      const errMsg = `❌ Lỗi đồng bộ: ${err.message || String(err)}`;
      setSyncStatusBanner('error', errMsg);
      notifyToast(errMsg, 6000);
    } finally {
      state.syncLoading = false;
      state.activeSyncKind = null;
      updateSyncButtonsUi();
    }
  }

  async function syncTikTokLocalFinance(opts) {
    if (state.syncLoading) {
      notifyToast('⏳ Đang có tiến trình đồng bộ khác đang chạy, vui lòng đợi xong...', 3500);
      return;
    }
    const targetShops = resolveTargetShops(['tiktok']);
    if (targetShops.length === 0) {
      const noShopMsg = '⚠️ Vui lòng chọn một gian hàng TikTok cụ thể để đồng bộ từ xa / PC (hiện bộ lọc đang chọn sàn khác hoặc chưa có shop TikTok).';
      setSyncStatusBanner('warn', noShopMsg);
      notifyToast(noShopMsg, 4500);
      return;
    }

    const pollIntervalMs = Number.isInteger(opts?.pollIntervalMs) && opts.pollIntervalMs >= 0 ? opts.pollIntervalMs : 2500;
    const maxPolls = Number.isInteger(opts?.maxPolls) && opts.maxPolls > 0 ? opts.maxPolls : 36;
    const requestedFrom =
      typeof window !== 'undefined' && typeof window.innerWidth === 'number' && window.innerWidth <= 768
        ? 'mobile_web'
        : 'desktop_web';

    state.syncLoading = true;
    state.activeSyncKind = 'tiktok';
    updateSyncButtonsUi();
    const initialMsg = '⏳ Đang gửi lệnh đồng bộ tài chính TikTok lên máy chủ...';
    setSyncStatusBanner('loading', initialMsg);
    notifyToast(initialMsg, 4000);

    try {
      let totalSynced = 0;
      let totalReplayed = 0;
      let totalSettled = 0;
      let hadReauth = false;
      let hadTimeout = false;
      let errorMsg = '';

      for (const target of targetShops) {
        const enqRes = await apiRequest('POST', '/api/v1/channels/tiktok/bridge/commands', {
          body: {
            shopId: target.shopId,
            type: 'SYNC_FINANCE',
            limit: 30,
            requestedFrom,
          },
        });
        const cmd = enqRes.ok ? (enqRes.json?.data?.command || null) : null;
        if (!enqRes.ok || !cmd || !cmd.id) {
          errorMsg = (enqRes.json && (enqRes.json.error?.message || enqRes.json.error?.code)) || ('Lỗi HTTP ' + enqRes.status);
          continue;
        }

        const cmdStartMs = Date.now();
        const shopDisplay = target.shopName || target.shopId;
        setSyncStatusBanner('loading', `⏳ Đã gửi lệnh TikTok (${shopDisplay}) — đang chờ máy tính (:19510) nhận lệnh...`);
        notifyToast(`⏳ Đã gửi lệnh đồng bộ tài chính TikTok (${target.shopId}) — chờ PC xử lý...`, 4500);

        let terminalCmd = null;
        for (let attempt = 0; attempt < maxPolls; attempt++) {
          if (pollIntervalMs > 0) {
            await new Promise((r) => setTimeout(r, pollIntervalMs));
          }
          const pollRes = await apiRequest(
            'GET',
            `/api/v1/channels/tiktok/bridge/commands/${encodeURIComponent(cmd.id)}`,
            { query: { shopId: target.shopId } }
          );
          const cur = pollRes.ok ? (pollRes.json?.data?.command || null) : null;
          if (!cur) continue;
          const elapsedSec = Math.max(1, Math.round((Date.now() - cmdStartMs) / 1000));
          if (cur.status === 'QUEUED') {
            setSyncStatusBanner('loading', `⏳ Lệnh TikTok đang chờ PC nhận (${elapsedSec}s) — đảm bảo máy tính bật bridge :19510...`);
          } else if (cur.status === 'RUNNING') {
            setSyncStatusBanner('loading', `🔄 Máy tính đang đọc dữ liệu tài chính TikTok Seller Center (${elapsedSec}s)...`);
          } else if (cur.status === 'COMPLETED' || cur.status === 'FAILED' || cur.status === 'REAUTH_REQUIRED') {
            terminalCmd = cur;
            break;
          }
        }

        if (!terminalCmd) {
          hadTimeout = true;
          continue;
        }
        if (terminalCmd.status === 'REAUTH_REQUIRED') {
          hadReauth = true;
          continue;
        }
        if (terminalCmd.status === 'FAILED') {
          errorMsg = terminalCmd.errorMessage || terminalCmd.errorCode || 'Lệnh TikTok thất bại';
          continue;
        }
        const r = terminalCmd.result || {};
        totalSynced += Number(r.syncedCount ?? 0);
        totalReplayed += Number(r.replayedCount ?? 0);
        totalSettled += Number(r.settledCount ?? 0);
      }

      if (hadReauth) {
        const reauthMsg = '⚠️ Phiên TikTok Seller Center trên Chrome máy tính cần đăng nhập lại hoặc vượt CAPTCHA.';
        setSyncStatusBanner('warn', reauthMsg);
        notifyToast(reauthMsg, 6000);
      } else if (errorMsg) {
        const failMsg = `❌ Đồng bộ TikTok chưa xong: ${errorMsg}`;
        setSyncStatusBanner('error', failMsg);
        notifyToast(failMsg, 6000);
      } else if (hadTimeout) {
        const timeoutMsg = '⏳ Đã gửi lệnh TikTok nhưng máy tính chưa phản hồi trong 90s — kiểm tra PC đang bật bridge :19510.';
        setSyncStatusBanner('warn', timeoutMsg);
        notifyToast(timeoutMsg, 6000);
      } else {
        const okMsg = `✅ TikTok: +${totalSynced} sự kiện mới, ${totalSettled} đơn đã quyết toán, ${totalReplayed} đã khớp trước đó.`;
        setSyncStatusBanner('success', okMsg);
        notifyToast(okMsg, 6000);
      }
      await refresh();
    } catch (err) {
      const catchMsg = `❌ Lỗi gửi lệnh đồng bộ TikTok: ${err.message || String(err)}`;
      setSyncStatusBanner('error', catchMsg);
      notifyToast(catchMsg, 6000);
    } finally {
      state.syncLoading = false;
      state.activeSyncKind = null;
      updateSyncButtonsUi();
    }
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

  // Hook legacy dashboard globals so topbar buttons trigger real D1 queries safely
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
    openFinanceAuthorityPanel,
    closeFinanceAuthorityModal,
    syncFinanceData,
    syncTikTokLocalFinance,
    clearSyncStatus,
    getState: () => ({ ...state })
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})(typeof window !== 'undefined' ? window : globalThis);
