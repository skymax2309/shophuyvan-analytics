/**
 * =========================================================================
 * OMIHUB ERP — SALES ANALYTICS, CASHFLOW & SETTLEMENT MODULE (R35 Phase B1 / R39 TC-2B)
 * File: analytics/apps/fe/js/analytics/sales-report.js
 * Strict Desktop + Mobile-First (0-<table>) WebApp separation.
 * Migration 0017 / 0018 source-event finance contract + TC-2A catalog COGS & estimates.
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
    mobileSection: 'overview',
    desktopBottomTab: 'orders',
    filterSheetOpen: false,
    overview: null,
    cashflow: null,
    topProducts: [],
    staffPacking: [],
    orderItems: [],
    orderTotal: 0,
    orderOffset: 0,
    orderHasMore: false,
    orderLoading: false,
    orderSearch: '',
    orderApiUnavailable: false,
    orderLoadedOnce: false,
    authority: null,
    authorityLoading: false,
    costModal: {
      open: false,
      tab: 'missing-cogs',
      loading: false,
      saving: false,
      error: null,
      saveNotice: null,
      search: '',
      includeAll: false,
      missingSummary: null,
      missingItems: [],
      draftSkuCosts: {},
      opConfig: null,
      opDraft: {
        packagingPerOrderVnd: 0,
        handlingPerOrderVnd: 0,
        monthlyFixedCostVnd: 0,
        monthlyAdsBudgetVnd: 0,
        otherDailyCostVnd: 0
      }
    },
    syncLoading: false,
    activeSyncKind: null,
    syncStatusBanner: null,
    loading: false,
    _loaded: false,
    lastUpdatedAt: null,
    apiError: null,
    loadedKeys: {
      overview: '',
      cashflow: '',
      topProducts: '',
      staffPacking: ''
    }
  };

  let lastRenderedMode = null;
  let resizeTimer = null;

  const SECTION_CACHE_TTL_MS = 45000;
  const MAX_SECTION_CACHE_ENTRIES = 32;
  const sectionCache = new Map();

  function sectionFilterKey(kind, baseQuery) {
    const q = baseQuery || buildBaseQuery();
    const tabPart =
      kind === 'topProducts'
        ? state.topStatus
        : kind === 'overview' || kind === 'cashflow'
          ? state.settlementTab
          : '';
    return [
      kind,
      q.preset || '7d',
      q.from || '',
      q.to || '',
      q.shopId || 'all',
      q.channel || 'all',
      tabPart
    ].join('|');
  }

  function getValidSectionCacheEntry(cacheKey) {
    const hit = sectionCache.get(cacheKey);
    if (!hit) return null;
    if (Date.now() - hit.cachedAt >= SECTION_CACHE_TTL_MS) {
      sectionCache.delete(cacheKey);
      return null;
    }
    return hit;
  }

  async function fetchSectionCached(cacheKey, requestFn, force) {
    if (!force) {
      const hit = getValidSectionCacheEntry(cacheKey);
      if (hit) {
        return { ok: true, status: 200, json: hit.json, _fromCache: true };
      }
    }
    const res = await requestFn();
    if (res && res.ok && res.json) {
      if (sectionCache.size >= MAX_SECTION_CACHE_ENTRIES) {
        const oldestKey = sectionCache.keys().next().value;
        if (oldestKey !== undefined) sectionCache.delete(oldestKey);
      }
      sectionCache.set(cacheKey, { json: res.json, cachedAt: Date.now() });
    }
    return res;
  }

  const SYNC_BANNER_STYLES = {
    loading: { bg: '#eff6ff', border: '#93c5fd', color: '#1e3a8a' },
    success: { bg: '#dcfce7', border: '#86efac', color: '#14532d' },
    warn: { bg: '#fef3c7', border: '#fcd34d', color: '#78350f' },
    error: { bg: '#fee2e2', border: '#fca5a5', color: '#991b1b' },
    info: { bg: '#f1f5f9', border: '#cbd5e1', color: '#334155' }
  };

  function isMobileViewport() {
    if (typeof window !== 'undefined' && typeof window.innerWidth === 'number' && window.innerWidth > 0) {
      return window.innerWidth <= 768;
    }
    return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? Boolean(window.matchMedia('(max-width: 768px)').matches)
      : false;
  }

  function notifyToast(msg, durationMs) {
    if (typeof window.showToast === 'function') {
      window.showToast(msg, durationMs);
    }
  }

  function applySyncStatusToElement(el, banner) {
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

  function applySyncStatusDom(banner) {
    if (typeof document === 'undefined' || typeof document.getElementById !== 'function') return;
    applySyncStatusToElement(document.getElementById('r35-finance-sync-status'), banner);
    applySyncStatusToElement(document.getElementById('r35-finance-sync-status-sheet'), banner);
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

  function renderSyncStatusBannerHtml(elementId) {
    const idAttr = elementId || 'r35-finance-sync-status';
    const banner = state.syncStatusBanner;
    if (!banner || !banner.text) {
      return `<div id="${idAttr}" data-tone="" role="status" aria-live="polite" style="display:none;flex:1 1 100%;align-items:center;justify-content:space-between;gap:8px;padding:8px 12px;border-radius:8px;border:1px solid #cbd5e1;font-size:12.5px;line-height:1.4;font-weight:600;"></div>`;
    }
    const tone = SYNC_BANNER_STYLES[banner.tone] ? banner.tone : 'info';
    const palette = SYNC_BANNER_STYLES[tone];
    return `<div id="${idAttr}" data-tone="${escapeHtml(tone)}" role="status" aria-live="polite" style="flex:1 1 100%;display:flex;align-items:center;justify-content:space-between;gap:8px;padding:8px 12px;border-radius:8px;background:${palette.bg};border:1px solid ${palette.border};color:${palette.color};font-size:12.5px;line-height:1.4;font-weight:600;"><span id="${idAttr}-text" style="flex:1;word-break:break-word;">${escapeHtml(banner.text)}</span><button type="button" aria-label="Đóng thông báo đồng bộ" onclick="window.OmiHubSalesReport.clearSyncStatus()" style="background:transparent;border:none;color:inherit;cursor:pointer;font-size:13px;padding:2px 6px;opacity:0.75;flex-shrink:0;">✕</button></div>`;
  }

  function extractApiError(res) {
    if (!res || res.ok) return null;
    const status = Number(res.status || 0);
    const code = String((res.json && (res.json.error || res.json.code)) || '');
    const level = String((res.json && res.json.level) || '');
    if (status === 429 || code === 'D1_QUOTA_THROTTLED' || code === 'D1_QUOTA_SHED' || code === 'D1_QUOTA_EXCEEDED') {
      return {
        kind: 'd1_quota',
        status: status || 429,
        code: code || 'D1_QUOTA_THROTTLED',
        level: level || 'THROTTLE',
        message: 'Hệ thống đang tạm giới hạn truy vấn báo cáo do hạn mức đọc D1 miễn phí trong ngày (>80%), ưu tiên giữ ổn định đơn hàng & tồn kho. Báo cáo tự mở lại lúc 07:00 VN hoặc ngay khi nâng cấp Cloudflare Workers Paid ($5/tháng).'
      };
    }
    const rawMsg = res.json && (res.json.message || (res.json.error && res.json.error.message));
    return {
      kind: 'http_error',
      status,
      code,
      message: String(rawMsg || ('Không tải được dữ liệu báo cáo (HTTP ' + status + ')'))
    };
  }

  function renderApiErrorBannerHtml() {
    if (!state.apiError) return '';
    const isQuota = state.apiError.kind === 'd1_quota';
    const title = isQuota ? '⏳ Tạm giới hạn đọc dữ liệu D1' : '⚠️ Không tải được báo cáo tài chính';
    return `<div id="r35-finance-api-error-banner" role="alert" data-error-kind="${escapeHtml(state.apiError.kind)}" style="display:flex;align-items:flex-start;justify-content:space-between;gap:10px;padding:10px 12px;margin:0 0 12px 0;border-radius:10px;background:#fffbeb;border:1px solid #f59e0b;color:#78350f;font-size:12.5px;line-height:1.45;"><div style="flex:1;min-width:0;"><div style="font-weight:700;margin-bottom:2px;">${title}</div><div>${escapeHtml(state.apiError.message)}</div></div><button type="button" class="r35-btn r35-btn-sm" style="flex-shrink:0;background:#fff;border:1px solid #d97706;color:#92400e;" onclick="window.OmiHubSalesReport.refresh({ force: true })">↻ Thử lại</button></div>`;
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
    return '-' + Math.abs(n).toLocaleString('vi-VN') + ' ₫';
  }

  function formatSignedVndClean(item) {
    if (!item || item.subtotal === null || item.subtotal === undefined) {
      return '<span class="shv-fin-muted-val">—</span>';
    }
    return escapeHtml(formatSignedVnd(item.subtotal));
  }

  function getCashflowBreakdownEntry(vm, fieldKey) {
    if (!vm) return null;
    if (fieldKey === 'totalFees' && vm.purePlatformFees && vm.purePlatformFees.knownOrders !== undefined) {
      if (state.settlementTab === 'SETTLED') {
        return {
          subtotal: vm.purePlatformFees.settledSubtotal ?? null,
          knownOrders: Number(vm.purePlatformFees.settledOrders || 0),
          estimatedOrders: 0,
        };
      }
      return {
        subtotal: vm.purePlatformFees.subtotal ?? null,
        knownOrders: Number(vm.purePlatformFees.knownOrders || 0),
        estimatedOrders: Number(vm.purePlatformFees.estimatedOrders || 0),
      };
    }
    if (state.settlementTab === 'SETTLED') {
      return (vm.sb && vm.sb[fieldKey]) || null;
    }
    return (vm.cb && vm.cb[fieldKey]) || (vm.sb && vm.sb[fieldKey]) || null;
  }

  function formatCashflowBreakdownVal(vm, fieldKey) {
    const item = getCashflowBreakdownEntry(vm, fieldKey);
    if (!item || item.subtotal === null || item.subtotal === undefined) {
      return '<span class="shv-fin-muted-val">—</span>';
    }
    const isEst = state.settlementTab !== 'SETTLED' && Number(item.estimatedOrders || 0) > 0;
    return escapeHtml(formatSignedVnd(item.subtotal)) + (isEst ? ' <span class="shv-fin-muted-val" style="font-size:10px;">(ƯT)</span>' : '');
  }

  function formatNum(n) {
    if (n === null || n === undefined || Number.isNaN(Number(n))) return '0';
    return Number(n).toLocaleString('vi-VN');
  }

  function formatRelativeSyncLabel(lastAutoSyncAt) {
    const ts = Number(lastAutoSyncAt || 0);
    if (!Number.isFinite(ts) || ts <= 0) {
      return 'Tự động mỗi 10-15p';
    }
    const diffMin = Math.max(0, Math.floor((Date.now() - ts) / 60000));
    if (diffMin < 1) return 'Tự động · Vừa xong';
    if (diffMin < 60) return `Tự động · ${diffMin}p trước`;
    const diffHours = Math.floor(diffMin / 60);
    if (diffHours < 24) return `Tự động · ${diffHours}g trước`;
    return 'Tự động · Hôm trước';
  }

  function formatShortDateTime(epochMs) {
    const n = Number(epochMs || 0);
    if (!Number.isFinite(n) || n <= 0) return '—';
    try {
      return new Date(n).toLocaleString('vi-VN', {
        timeZone: 'Asia/Ho_Chi_Minh',
        day: '2-digit',
        month: '2-digit',
        hour: '2-digit',
        minute: '2-digit'
      });
    } catch (_) {
      return new Date(n).toLocaleString('vi-VN');
    }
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

  function supportsOrderSettlementsEndpoint() {
    const ov = state.overview || {};
    const cf = state.cashflow || {};
    return (
      ov.catalogCogsSubtotal !== undefined ||
      ov.lastAutoSyncAt !== undefined ||
      ov.combinedIncomeSubtotal !== undefined ||
      ov.activeNonCancelledOrdersCount !== undefined ||
      cf.catalogCogsSubtotal !== undefined ||
      cf.combinedIncomeSubtotal !== undefined
    );
  }

  function buildBaseQuery() {
    return {
      preset: state.preset,
      from: state.from || undefined,
      to: state.to || undefined,
      shop_id: state.shopId !== 'all' ? state.shopId : undefined,
      shopId: state.shopId !== 'all' ? state.shopId : undefined,
      channel: state.channel !== 'all' ? state.channel : undefined
    };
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

  function ensureCostSettingsModal() {
    if (typeof document === 'undefined' || typeof document.getElementById !== 'function') return null;
    let modal = document.getElementById('r35-modal-cost-settings');
    if (!modal && typeof document.createElement === 'function' && document.body) {
      modal = document.createElement('div');
      modal.id = 'r35-modal-cost-settings';
      modal.className = 'modal-backdrop r35-modal-backdrop shv-fin-cost-backdrop';
      modal.innerHTML = `
        <div class="modal-box r35-modal-box shv-fin-cost-dialog" role="dialog" aria-modal="true" aria-label="Cấu hình giá vốn SKU và chi phí vận hành">
          <div class="modal-header r35-modal-header shv-fin-cost-head">
            <div>⚙️ Giá Vốn SKU & Chi Phí Vận Hành</div>
            <button type="button" class="r35-btn r35-btn-sm modal-close shv-fin-cost-close" aria-label="Đóng hộp thoại giá vốn" onclick="window.OmiHubSalesReport.closeCostSettingsModal()">✕</button>
          </div>
          <div id="r35-cost-settings-modal-body" class="modal-body r35-modal-body shv-fin-cost-body"></div>
        </div>
      `;
      if (typeof modal.addEventListener === 'function') {
        modal.addEventListener('click', (e) => {
          if (e && e.target === modal) closeCostSettingsModal();
        });
      }
      document.body.appendChild(modal);
    }
    return modal;
  }

  function renderSvgChart(series, chartHeightPx) {
    const items = Array.isArray(series) ? series : [];
    const hPx = Number(chartHeightPx) > 0 ? Number(chartHeightPx) : 240;
    if (items.length === 0) {
      return `
        <div style="padding:24px 14px;text-align:center;color:#64748b;font-size:12.5px;background:#f8fafc;border-radius:10px;">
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
      <svg viewBox="0 0 ${width} ${height}" style="width:100%;height:${hPx}px;display:block;">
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

  function collectViewModel() {
    const ov = state.overview || {};
    const cf = state.cashflow || {};

    const totalOrders = ov.totalOrders ?? cf.totalOrders ?? ov.orderCount ?? 0;
    const missingPriceCount = Number(ov.missingPriceOrderCount ?? cf.missingPriceOrderCount ?? 0);
    const unverifiedDateCount = Number(ov.unverifiedCreatedAtCount ?? cf.unverifiedCreatedAtCount ?? 0);
    const dataQualityStatus = ov.settlementStatus || cf.settlementStatus || 'MISSING_SOURCE';
    const timeSeries = ov.timeSeries || ov.series || ov.dailySeries || [];
    const byChannel = ov.byChannel || ov.channelBreakdown || cf.byChannel || [];

    const gmvVal = ov.totalGmv ?? ov.gmv ?? cf.gmvAmount ?? 0;
    const activeGmvVal = ov.activeGmv ?? cf.activeGmv ?? gmvVal;
    const cancelledGmvVal = ov.cancelledGmv ?? cf.cancelledGmv ?? 0;
    const soldOrdersCount =
      ov.soldOrdersCount !== undefined && ov.soldOrdersCount !== null
        ? Number(ov.soldOrdersCount)
        : cf.soldOrdersCount !== undefined && cf.soldOrdersCount !== null
          ? Number(cf.soldOrdersCount)
          : Number(totalOrders || 0);
    const cancelledOrdersCount = Number(ov.cancelledOrders ?? cf.cancelledOrders ?? 0);
    const purePlatformFees = cf.purePlatformFees || null;
    const missingCogsIncomeVal =
      ov.estimatedNetProfitMissingCogsIncomeSubtotal ?? cf.estimatedNetProfitMissingCogsIncomeSubtotal ?? null;
    const buyerPaidVal = cf.buyerPaidSubtotal ?? cf.buyerPaid ?? ov.buyerPaidSubtotal ?? ov.buyerPaid ?? null;
    const actualIncomeVal = cf.actualIncomeSubtotal ?? cf.netPayout ?? ov.actualIncomeSubtotal ?? ov.netPayout ?? null;
    const estimatedIncomeVal = cf.estimatedIncomeSubtotal ?? cf.estimatedIncome ?? ov.estimatedIncomeSubtotal ?? ov.estimatedIncome ?? null;
    const cogsVal = cf.cogsSubtotal ?? cf.cogsSnapshot ?? ov.cogsSubtotal ?? ov.cogsSnapshot ?? null;
    const sourceOpsVal = cf.operatingCostsSubtotal ?? cf.operatingCosts ?? ov.operatingCostsSubtotal ?? ov.operatingCosts ?? null;
    const configuredOpsVal = cf.configuredOperatingCostsSubtotal ?? ov.configuredOperatingCostsSubtotal ?? null;
    const configuredOpsMeta = cf.configuredOperatingCosts ?? ov.configuredOperatingCosts ?? null;
    const opsVal = cf.effectiveOperatingCostsSubtotal ?? ov.effectiveOperatingCostsSubtotal ?? sourceOpsVal ?? configuredOpsVal ?? null;
    const actualProfitVal = cf.actualProfitSubtotal ?? cf.netProfit ?? ov.actualProfitSubtotal ?? ov.netProfit ?? null;
    const estimatedProfitVal = cf.estimatedProfitSubtotal ?? cf.estimatedProfit ?? ov.estimatedProfitSubtotal ?? ov.estimatedProfit ?? ov.estimatedNetProfitSubtotal ?? cf.estimatedNetProfitSubtotal ?? null;

    const catalogCogsVal = ov.catalogCogsSubtotal ?? cf.catalogCogsSubtotal ?? null;
    const catalogCogsCount = Number(ov.catalogCogsCount ?? cf.catalogCogsCount ?? 0);
    const activeOrdersCount = Number(ov.activeNonCancelledOrdersCount ?? cf.activeNonCancelledOrdersCount ?? 0);
    const combinedIncomeVal = ov.combinedIncomeSubtotal ?? cf.combinedIncomeSubtotal ?? null;
    const combinedIncomeCount = Number(ov.combinedIncomeCount ?? cf.combinedIncomeCount ?? 0);
    const lastAutoSyncAt = ov.lastAutoSyncAt ?? cf.lastAutoSyncAt ?? null;

    const cov = cf.coverage || ov.coverage || {};
    const actualIncomeCount = cov.actualIncomeCount ?? ov.settledOrdersCount ?? 0;
    const estimatedIncomeCount = cov.estimatedIncomeCount ?? 0;
    const missingActualIncomeCount = cov.missingActualIncomeCount ?? Math.max(0, totalOrders - actualIncomeCount);
    const missingCogsCount =
      (ov.missingCatalogCogsCount !== null && ov.missingCatalogCogsCount !== undefined && Number.isFinite(Number(ov.missingCatalogCogsCount)))
        ? Number(ov.missingCatalogCogsCount)
        : ((cf.missingCatalogCogsCount !== null && cf.missingCatalogCogsCount !== undefined && Number.isFinite(Number(cf.missingCatalogCogsCount)))
          ? Number(cf.missingCatalogCogsCount)
          : (cov.missingCogsCount ?? 0));
    const migrationWarning = ov.migrationWarning || cf.migrationWarning;
    const sb = cf.sourceBreakdown || {};
    const eb = cf.estimatedBreakdown || {};
    const cb = cf.combinedBreakdown || {};

    return {
      ov, cf, totalOrders, soldOrdersCount, cancelledOrdersCount, missingPriceCount, unverifiedDateCount, dataQualityStatus,
      timeSeries, byChannel, gmvVal, activeGmvVal, cancelledGmvVal, purePlatformFees, missingCogsIncomeVal,
      buyerPaidVal, actualIncomeVal, estimatedIncomeVal,
      cogsVal, sourceOpsVal, configuredOpsVal, configuredOpsMeta, opsVal, actualProfitVal, estimatedProfitVal,
      catalogCogsVal, catalogCogsCount, activeOrdersCount, combinedIncomeVal, combinedIncomeCount,
      lastAutoSyncAt, cov, actualIncomeCount, estimatedIncomeCount,
      missingActualIncomeCount, missingCogsCount, migrationWarning, sb, eb, cb
    };
  }

  function buildShopOptionsHtml() {
    const shops = (window.__OMIHUB_LIVE_STATE__ && Array.isArray(window.__OMIHUB_LIVE_STATE__.shops))
      ? window.__OMIHUB_LIVE_STATE__.shops
      : [];
    return [
      `<option value="all" ${state.shopId === 'all' ? 'selected' : ''}>Tất cả gian hàng</option>`,
      ...shops.map(s => {
        const sid = s.shop_id || s.shopId || s.id;
        const sname = s.shop_name || s.shopName || sid;
        return `<option value="${escapeHtml(sid)}" ${state.shopId === sid ? 'selected' : ''}>${escapeHtml(sname)} (${escapeHtml(sid)})</option>`;
      })
    ].join('');
  }

  function getOrderStatusPillMeta(settlementState, rawStatus) {
    const st = String(settlementState || '').toUpperCase();
    if (st === 'SETTLED') return { label: 'Đã QT', cls: 'r35-badge-verified' };
    if (st === 'ESTIMATED') return { label: 'Ước tính', cls: 'r35-badge-estimated' };
    if (st === 'CANCELLED') return { label: 'Đã huỷ', cls: 'r35-badge-missing' };
    return { label: rawStatus ? `Chờ QT (${rawStatus})` : 'Chờ QT', cls: 'r35-badge-pending' };
  }

  function renderOrderSettlementsUnavailableCard() {
    return `
      <div class="shv-fin-empty-card">
        <div class="shv-fin-empty-title">📦 Bảng kê đối soát chi tiết từng đơn</div>
        <div class="shv-fin-empty-sub">
          API danh sách đơn đối soát (<code>/api/v1/analytics/order-settlements</code>) đã sẵn sàng ở bản cập nhật backend mới, đang chờ kích hoạt sau khi mở khoá hạn mức đọc D1.
        </div>
        <button type="button" class="r35-btn r35-btn-sm" onclick="window.OmiHubSalesReport.loadOrderSettlements({ force: true })">
          🔄 Kiểm tra kết nối API đơn hàng
        </button>
      </div>
    `;
  }

  function renderMobileOrderListHtml() {
    if (state.orderLoading && state.orderItems.length === 0) {
      return '<div class="shv-fin-empty-card"><div class="shv-fin-empty-sub">⏳ Đang tải danh sách đơn đối soát...</div></div>';
    }
    if (state.orderApiUnavailable && !supportsOrderSettlementsEndpoint()) {
      return renderOrderSettlementsUnavailableCard();
    }
    if (!state.orderLoadedOnce && !supportsOrderSettlementsEndpoint()) {
      return renderOrderSettlementsUnavailableCard();
    }
    if (!Array.isArray(state.orderItems) || state.orderItems.length === 0) {
      return '<div class="shv-fin-empty-card"><div class="shv-fin-empty-sub">Không có đơn hàng nào khớp bộ lọc hiện tại.</div></div>';
    }
    const cards = state.orderItems.map(item => {
      const pill = getOrderStatusPillMeta(item.settlementState, item.status);
      const primaryIncome = item.actualIncome !== null && item.actualIncome !== undefined
        ? formatVnd(item.actualIncome)
        : (item.estimatedIncome !== null && item.estimatedIncome !== undefined
          ? `${formatVnd(item.estimatedIncome)} (ƯT)`
          : 'Chờ nguồn');
      return `
        <div class="shv-fin-order-card">
          <div class="shv-fin-order-top">
            <div class="shv-fin-order-id-wrap">
              <span class="shv-fin-ch-pill">${escapeHtml(String(item.channel || '').toUpperCase())}</span>
              <code class="shv-fin-order-sn">${escapeHtml(item.orderSn)}</code>
            </div>
            <span class="r35-badge ${pill.cls}">${escapeHtml(pill.label)}</span>
          </div>
          <div class="shv-fin-order-metrics">
            <div>
              <div class="shv-fin-mini-label">GMV</div>
              <div class="shv-fin-mini-val">${escapeHtml(formatVnd(item.gmv))}</div>
            </div>
            <div>
              <div class="shv-fin-mini-label">Thực nhận / ƯT</div>
              <div class="shv-fin-mini-val is-primary">${escapeHtml(primaryIncome)}</div>
            </div>
            <div>
              <div class="shv-fin-mini-label">Lãi ước tính</div>
              <div class="shv-fin-mini-val">${escapeHtml(item.estimatedProfit !== null && item.estimatedProfit !== undefined ? formatSignedVnd(item.estimatedProfit) : '—')}</div>
            </div>
          </div>
        </div>
      `;
    }).join('');
    const moreBtn = state.orderHasMore
      ? `<button type="button" id="r35-btn-load-more-orders" class="r35-btn" style="width:100%;margin-top:8px;" ${state.orderLoading ? 'disabled' : ''} onclick="window.OmiHubSalesReport.loadOrderSettlements({ append: true })">${state.orderLoading ? '⏳ Đang tải thêm...' : `Tải thêm đơn (${state.orderItems.length}/${state.orderTotal})`}</button>`
      : '';
    return `<div class="shv-fin-order-list">${cards}</div>${moreBtn}`;
  }

  function renderDesktopOrderTabHtml() {
    if (state.orderLoading && state.orderItems.length === 0) {
      return '<div style="padding:20px;text-align:center;color:#64748b;">⏳ Đang tải danh sách đơn đối soát...</div>';
    }
    if ((state.orderApiUnavailable || !state.orderLoadedOnce) && !supportsOrderSettlementsEndpoint()) {
      return renderOrderSettlementsUnavailableCard();
    }
    if (!Array.isArray(state.orderItems) || state.orderItems.length === 0) {
      return '<div style="padding:20px;text-align:center;color:#64748b;">Chưa có đơn hàng nào khớp bộ lọc hiện tại.</div>';
    }
    const rowsHtml = state.orderItems.map(item => {
      const pill = getOrderStatusPillMeta(item.settlementState, item.status);
      return `
        <tr>
          <td><span class="shv-fin-ch-pill">${escapeHtml(String(item.channel || '').toUpperCase())}</span></td>
          <td><code>${escapeHtml(item.orderSn)}</code></td>
          <td><span class="r35-badge ${pill.cls}">${escapeHtml(pill.label)}</span></td>
          <td style="text-align:right;" class="r35-num">${escapeHtml(formatVnd(item.gmv))}</td>
          <td style="text-align:right;font-weight:700;color:#16a34a;" class="r35-num">${escapeHtml(item.actualIncome !== null && item.actualIncome !== undefined ? formatVnd(item.actualIncome) : '—')}</td>
          <td style="text-align:right;color:#d97706;" class="r35-num">${escapeHtml(item.estimatedIncome !== null && item.estimatedIncome !== undefined ? formatVnd(item.estimatedIncome) : '—')}</td>
          <td style="text-align:right;" class="r35-num">${escapeHtml(item.catalogCogs !== null && item.catalogCogs !== undefined ? formatVnd(item.catalogCogs) : '—')}</td>
          <td style="text-align:right;font-weight:700;" class="r35-num">${escapeHtml(item.estimatedProfit !== null && item.estimatedProfit !== undefined ? formatSignedVnd(item.estimatedProfit) : '—')}</td>
        </tr>
      `;
    }).join('');
    const moreBtn = state.orderHasMore
      ? `<div style="margin-top:10px;text-align:center;"><button type="button" id="r35-btn-load-more-orders" class="r35-btn r35-btn-sm" ${state.orderLoading ? 'disabled' : ''} onclick="window.OmiHubSalesReport.loadOrderSettlements({ append: true })">${state.orderLoading ? '⏳ Đang tải...' : `Tải thêm đơn (${state.orderItems.length}/${state.orderTotal})`}</button></div>`
      : '';
    return `
      <div class="r35-scroll-x">
        <table class="r35-table">
          <thead>
            <tr>
              <th>Sàn</th>
              <th>Mã đơn hàng</th>
              <th>Đối soát</th>
              <th style="text-align:right;">GMV</th>
              <th style="text-align:right;">Thực nhận QT</th>
              <th style="text-align:right;">Ước tính</th>
              <th style="text-align:right;">Giá vốn SKU</th>
              <th style="text-align:right;">Lãi ước tính</th>
            </tr>
          </thead>
          <tbody>${rowsHtml}</tbody>
        </table>
      </div>
      ${moreBtn}
    `;
  }

  function countActiveExtraFilters() {
    let count = 0;
    if (state.shopId && state.shopId !== 'all') count++;
    if (state.channel && state.channel !== 'all') count++;
    if (state.preset === 'custom' && (state.from || state.to)) count++;
    return count;
  }

  function renderMobileCashflowSectionHtml(vm) {
    const row = (icon, label, id, htmlVal, extraCls) => `
      <div class="shv-fin-row ${extraCls || ''}">
        <div class="shv-fin-row-label">${icon} ${escapeHtml(label)}</div>
        <div class="shv-fin-row-val r35-num" id="${id}">${htmlVal}</div>
      </div>
    `;
    const isStrictSettledTab = state.settlementTab === 'SETTLED';
    const estFeeOrders = Number(vm.cb?.totalFees?.estimatedOrders || 0);
    const settledFeeOrders = Number(vm.cb?.totalFees?.settledOrders ?? vm.sb?.totalFees?.knownOrders ?? vm.actualIncomeCount ?? 0);
    const hasCombinedEst = !isStrictSettledTab && (vm.estimatedIncomeCount > 0 || estFeeOrders > 0);
    const coverageStripHtml = hasCombinedEst
      ? `Dữ liệu: <strong>${formatNum(Math.max(vm.actualIncomeCount, settledFeeOrders))}</strong> đơn đã QT + <strong>${formatNum(Math.max(vm.estimatedIncomeCount, estFeeOrders))}</strong> đơn ước tính (${formatNum(vm.totalOrders)} đơn)`
      : `Dữ liệu nguồn sàn từ <strong>${formatNum(vm.actualIncomeCount)}/${formatNum(vm.totalOrders)}</strong> đơn đã quyết toán`;
    const cogsDisplay = vm.cogsVal !== null
      ? formatVnd(vm.cogsVal)
      : (!isStrictSettledTab && vm.catalogCogsVal !== null ? `${formatVnd(vm.catalogCogsVal)} (SKU)` : 'Chưa có dữ liệu');
    const payoutLabel = hasCombinedEst ? 'Thu về sàn (QT + ƯT)' : 'Thực nhận sàn (Net Payout)';
    const payoutDisplay = hasCombinedEst && vm.combinedIncomeVal !== null
      ? `${formatVnd(vm.combinedIncomeVal)}${vm.actualIncomeVal === null ? ' (ƯT)' : ' (QT+ƯT)'}`
      : (vm.actualIncomeVal !== null
          ? formatVnd(vm.actualIncomeVal)
          : (!isStrictSettledTab && vm.estimatedIncomeVal !== null ? `${formatVnd(vm.estimatedIncomeVal)} (ƯT)` : 'Chờ quyết toán'));
    const netProfitDisplay = vm.actualProfitVal !== null
      ? formatSignedVnd(vm.actualProfitVal)
      : (!isStrictSettledTab && vm.estimatedProfitVal !== null ? `${formatSignedVnd(vm.estimatedProfitVal)} (ƯT)` : 'Chưa đủ căn cứ đối soát');

    return `
      <div class="shv-fin-pill-row" role="tablist" aria-label="Trạng thái quyết toán">
        <button type="button" class="r35-tab-btn ${state.settlementTab === 'ALL' ? 'active' : ''}" data-settlement-tab="ALL" onclick="window.OmiHubSalesReport.setSettlementTab('ALL')">Tất cả</button>
        <button type="button" class="r35-tab-btn ${state.settlementTab === 'PENDING_SETTLEMENT' ? 'active' : ''}" data-settlement-tab="PENDING_SETTLEMENT" onclick="window.OmiHubSalesReport.setSettlementTab('PENDING_SETTLEMENT')">Chờ QT</button>
        <button type="button" class="r35-tab-btn ${state.settlementTab === 'SETTLED' ? 'active' : ''}" data-settlement-tab="SETTLED" onclick="window.OmiHubSalesReport.setSettlementTab('SETTLED')">Đã QT</button>
        <button type="button" class="r35-tab-btn ${state.settlementTab === 'CANCELLED' ? 'active' : ''}" data-settlement-tab="CANCELLED" onclick="window.OmiHubSalesReport.setSettlementTab('CANCELLED')">Đã huỷ</button>
      </div>

      <div class="shv-fin-cov-strip">
        ${coverageStripHtml}
      </div>

      <div class="shv-fin-group-card">
        <div class="shv-fin-group-title">Doanh thu & Khuyến mãi</div>
        ${row('🛒', 'Tiền hàng đơn bán (GMV)', 'profit-item-goods', escapeHtml(formatVnd(vm.activeGmvVal)), 'is-bold')}
        ${row('🏷️', 'Giảm giá sản phẩm', 'cf-productDiscount', formatCashflowBreakdownVal(vm, 'productDiscount'))}
        ${row('🎟️', 'Voucher của shop', 'cf-shopVoucher', formatCashflowBreakdownVal(vm, 'shopVoucher'))}
        ${row('🎁', 'Voucher sàn trợ giá', 'cf-platformVoucher', formatCashflowBreakdownVal(vm, 'platformVoucher'))}
      </div>

      <div class="shv-fin-group-card">
        <div class="shv-fin-group-title">Phí sàn TMĐT</div>
        ${row('🏛️', 'Phí cố định sàn', 'cf-fixedFee', formatCashflowBreakdownVal(vm, 'fixedFee'))}
        ${row('⚡', 'Phí dịch vụ sàn', 'cf-serviceFee', formatCashflowBreakdownVal(vm, 'serviceFee'))}
        ${row('💳', 'Phí thanh toán', 'cf-paymentFee', formatCashflowBreakdownVal(vm, 'paymentFee'))}
        ${row('🤝', 'Phí tiếp thị liên kết', 'cf-affiliateFee', formatCashflowBreakdownVal(vm, 'affiliateFee'))}
        ${row('📋', 'Phí khác của sàn', 'cf-otherFees', formatCashflowBreakdownVal(vm, 'otherFees'))}
        ${row('∑', 'Tổng các loại phí sàn', 'cf-totalFees', formatCashflowBreakdownVal(vm, 'totalFees'), 'is-highlight-warn')}
      </div>

      <div class="shv-fin-group-card">
        <div class="shv-fin-group-title">Thuế, Vận chuyển & Kết quả</div>
        ${row('🧾', 'Thuế GTGT (VAT)', 'cf-vat', formatCashflowBreakdownVal(vm, 'vat'))}
        ${row('👤', 'Thuế TNCN (PIT)', 'cf-pit', formatCashflowBreakdownVal(vm, 'pit'))}
        ${row('📑', 'Tổng thuế khấu trừ', 'cf-taxWithheld', formatCashflowBreakdownVal(vm, 'taxWithheld'))}
        ${row('🚚', 'Phí vận chuyển điều chỉnh', 'cf-shipping', formatCashflowBreakdownVal(vm, 'shipping'))}
        ${row('↩️', 'Hoàn tiền / Trả hàng', 'cf-refund', formatCashflowBreakdownVal(vm, 'refund'))}
        ${row('📦', 'Giá vốn hàng bán (COGS)', 'profit-item-cogs', escapeHtml(cogsDisplay))}
        ${row('⚙️', 'Chi phí vận hành & Ads', 'cf-operating-costs', escapeHtml(vm.opsVal !== null ? formatVnd(vm.opsVal) : 'Chưa cấu hình'))}
        ${row('💵', payoutLabel, 'profit-total-revenue', escapeHtml(payoutDisplay), 'is-highlight-blue')}
        ${row('📈', 'Lợi nhuận ròng thực', 'profit-net-profit', escapeHtml(netProfitDisplay), 'is-highlight-green')}
      </div>
    `;
  }

  function renderMobileOverviewSectionHtml(vm) {
    const heroIncome = vm.combinedIncomeVal !== null
      ? formatVnd(vm.combinedIncomeVal)
      : (vm.actualIncomeVal !== null ? formatVnd(vm.actualIncomeVal) : 'Chờ quyết toán sàn');
    const heroIncomeCaption = vm.combinedIncomeVal !== null
      ? `Thực nhận + Ước tính (${formatNum(vm.combinedIncomeCount)}/${formatNum(vm.totalOrders)} đơn)`
      : `Đã quyết toán (${formatNum(vm.actualIncomeCount)}/${formatNum(vm.totalOrders)} đơn)`;
    const displayCogs = vm.cogsVal !== null
      ? formatVnd(vm.cogsVal)
      : (vm.catalogCogsVal !== null ? formatVnd(vm.catalogCogsVal) : 'Chưa có dữ liệu');
    const cogsSub = vm.cogsVal !== null
      ? 'Giá vốn xuất kho thực tế'
      : (vm.catalogCogsVal !== null ? `Giá vốn danh mục (${formatNum(vm.catalogCogsCount)}/${formatNum(vm.activeOrdersCount)} đơn)` : 'Chưa có giá vốn SKU');
    const feeEntry = getCashflowBreakdownEntry(vm, 'totalFees');
    const hasEstFeeEntry = state.settlementTab !== 'SETTLED' && Number(feeEntry?.estimatedOrders || 0) > 0;
    const totalFeesSummary = feeEntry && feeEntry.subtotal !== null && feeEntry.subtotal !== undefined
      ? `${formatSignedVnd(feeEntry.subtotal)}${hasEstFeeEntry ? ' (ƯT)' : ''}`
      : 'Chờ quyết toán';

    return `
      <div class="shv-fin-hero-card">
        <div class="shv-fin-hero-top">
          <div>
            <div class="shv-fin-hero-label">Thu về ròng dự kiến</div>
            <div class="shv-fin-hero-val r35-num">${escapeHtml(heroIncome)}</div>
            <div class="shv-fin-hero-sub">${escapeHtml(heroIncomeCaption)}</div>
          </div>
          ${renderStatusBadge(vm.dataQualityStatus)}
        </div>
        <div class="shv-fin-hero-foot">
          <span>Lợi nhuận ước tính: <strong id="metric-estimated-profit" style="color:#475569;">${escapeHtml(vm.estimatedProfitVal !== null ? formatSignedVnd(vm.estimatedProfitVal) : 'Chưa có dữ liệu')}</strong>${vm.estimatedProfitVal !== null && vm.missingCogsIncomeVal ? ` <span class="shv-fin-muted-val">(chưa tính ${escapeHtml(formatVnd(vm.missingCogsIncomeVal))} thiếu vốn)</span>` : ''}</span>
          <span>Đơn bán: <strong>${formatNum(vm.soldOrdersCount)}</strong>${vm.cancelledOrdersCount > 0 ? ` · Huỷ ${formatNum(vm.cancelledOrdersCount)}` : ''}</span>
        </div>
      </div>

      <div class="shv-fin-kpi-2x2">
        <div class="shv-fin-kpi-card">
          <div class="shv-fin-kpi-title">Tiền hàng đơn bán (GMV)</div>
          <div class="shv-fin-kpi-val r35-num" id="metric-revenue">${escapeHtml(formatVnd(vm.activeGmvVal))}</div>
          <div class="shv-fin-kpi-sub">${formatNum(vm.soldOrdersCount)} đơn bán${vm.cancelledOrdersCount > 0 ? ` · Huỷ ${formatNum(vm.cancelledOrdersCount)} (${escapeHtml(formatVnd(vm.cancelledGmvVal))})` : ''}</div>
        </div>
        <div class="shv-fin-kpi-card">
          <div class="shv-fin-kpi-title">Đã quyết toán</div>
          <div class="shv-fin-kpi-val r35-num is-green" id="metric-net-payout">${escapeHtml(vm.actualIncomeVal !== null ? formatVnd(vm.actualIncomeVal) : 'Chờ quyết toán')}</div>
          <div class="shv-fin-kpi-sub">${formatNum(vm.actualIncomeCount)}/${formatNum(vm.totalOrders)} đơn có chứng từ</div>
        </div>
        <div class="shv-fin-kpi-card">
          <div class="shv-fin-kpi-title">Giá vốn SKU</div>
          <div class="shv-fin-kpi-val r35-num is-red" id="metric-cogs">${escapeHtml(displayCogs)}</div>
          <div class="shv-fin-kpi-sub">${escapeHtml(cogsSub)}</div>
        </div>
        <div class="shv-fin-kpi-card">
          <div class="shv-fin-kpi-title">Ước tính / Tổng phí</div>
          <div class="shv-fin-kpi-val r35-num is-amber" id="metric-estimated-income">${escapeHtml(vm.estimatedIncomeVal !== null ? formatVnd(vm.estimatedIncomeVal) : totalFeesSummary)}</div>
          <div class="shv-fin-kpi-sub">Phí sàn (${hasEstFeeEntry ? 'QT+ƯT' : 'đã QT'}): ${escapeHtml(totalFeesSummary)}</div>
        </div>
      </div>

      <div class="shv-fin-mini-strip">
        <span class="r35-badge r35-badge-pending" id="r35-coverage-badge">🎯 Đối soát: ${formatNum(vm.actualIncomeCount)}/${formatNum(vm.totalOrders)} đơn</span>
        ${vm.unverifiedDateCount > 0 ? `<span class="r35-badge r35-badge-missing" id="r35-unverified-date-badge">🕒 ${formatNum(vm.unverifiedDateCount)} chờ ngày nguồn</span>` : ''}
        ${vm.missingCogsCount > 0 ? `<button type="button" class="r35-badge r35-badge-missing shv-fin-badge-btn" id="r35-missing-cogs-badge" onclick="window.OmiHubSalesReport.openCostSettingsModal('missing-cogs')">📦 ${formatNum(vm.missingCogsCount)} thiếu giá vốn ✎</button>` : ''}
        <button type="button" id="r35-btn-mobile-cost-settings" class="r35-btn r35-btn-sm shv-fin-cost-trigger" onclick="window.OmiHubSalesReport.openCostSettingsModal('missing-cogs')">⚙️ Giá vốn & Chi phí</button>
      </div>

      <div class="shv-fin-group-card">
        <div class="shv-fin-group-head">
          <span class="shv-fin-group-title" style="margin:0;">📈 Doanh thu & Đơn theo ngày</span>
          <span class="shv-fin-muted-val">${escapeHtml(state.preset.toUpperCase())}</span>
        </div>
        <div id="chart-container">${renderSvgChart(vm.timeSeries, 175)}</div>
      </div>

      <div class="shv-fin-group-card shv-fin-secondary-metrics">
        <div class="shv-fin-row">
          <div class="shv-fin-row-label">💳 Khách thanh toán</div>
          <div class="shv-fin-row-val r35-num" id="metric-buyer-paid">${escapeHtml(vm.buyerPaidVal !== null ? formatVnd(vm.buyerPaidVal) : 'Chưa có quan sát')}</div>
        </div>
        <div class="shv-fin-row">
          <div class="shv-fin-row-label">📦 Chi phí vận hành</div>
          <div class="shv-fin-row-val r35-num" id="metric-ops-cost">${escapeHtml(vm.opsVal !== null ? formatVnd(vm.opsVal) : 'Chưa có dữ liệu')}</div>
        </div>
        <div class="shv-fin-row">
          <div class="shv-fin-row-label">📈 Lợi nhuận ròng thực</div>
          <div class="shv-fin-row-val r35-num" id="metric-profit">${escapeHtml(vm.actualProfitVal !== null ? formatSignedVnd(vm.actualProfitVal) : 'Chưa đủ dữ liệu đối soát')}</div>
        </div>
      </div>
    `;
  }

  function renderMobileMoreSectionHtml(vm) {
    const channelCards = Array.isArray(vm.byChannel) && vm.byChannel.length > 0
      ? vm.byChannel.map(ch => `
        <div class="shv-fin-order-card">
          <div class="shv-fin-order-top">
            <span class="shv-fin-ch-pill">${escapeHtml(String(ch.channel || '').toUpperCase())}</span>
            <span class="shv-fin-muted-val">${formatNum(ch.orders ?? ch.orderCount ?? 0)} đơn</span>
          </div>
          <div class="shv-fin-order-metrics">
            <div>
              <div class="shv-fin-mini-label">GMV</div>
              <div class="shv-fin-mini-val">${escapeHtml(formatVnd(ch.gmv ?? ch.revenue ?? 0))}</div>
            </div>
            <div>
              <div class="shv-fin-mini-label">Thực nhận</div>
              <div class="shv-fin-mini-val is-primary">${escapeHtml(ch.actualIncomeSubtotal !== null && ch.actualIncomeSubtotal !== undefined ? formatVnd(ch.actualIncomeSubtotal) : (ch.netPayout !== null && ch.netPayout !== undefined ? formatVnd(ch.netPayout) : 'Chưa QT'))}</div>
            </div>
            <div>
              <div class="shv-fin-mini-label">Ước tính / Vốn</div>
              <div class="shv-fin-mini-val">${escapeHtml(ch.estimatedNetProfitSubtotal !== null && ch.estimatedNetProfitSubtotal !== undefined ? formatSignedVnd(ch.estimatedNetProfitSubtotal) : '—')}</div>
            </div>
          </div>
        </div>
      `).join('')
      : '<div class="shv-fin-empty-card"><div class="shv-fin-empty-sub">Chưa có đơn phát sinh theo bộ lọc hiện tại.</div></div>';

    const topCards = Array.isArray(state.topProducts) && state.topProducts.length > 0
      ? state.topProducts.map(item => {
        const rawOrders = item.orderCount ?? item.orders ?? null;
        return `
          <div class="shv-fin-order-card">
            <div class="shv-fin-order-top">
              <code class="shv-fin-order-sn">${escapeHtml(item.sku || 'N/A')}</code>
              <span class="r35-badge r35-badge-pending">SL ${escapeHtml(formatNum(item.totalQty ?? item.totalQuantity ?? item.quantity ?? 0))}</span>
            </div>
            <div class="shv-fin-prod-title">${escapeHtml(item.itemName || item.item_name || item.title || item.sku || '')}</div>
            <div class="shv-fin-order-top" style="margin-top:4px;">
              <span class="shv-fin-muted-val">${rawOrders !== null ? `${formatNum(rawOrders)} đơn` : '—'}</span>
              <strong class="r35-num">${escapeHtml(formatVnd(item.totalGmv ?? item.totalRevenue ?? item.revenue ?? 0))}</strong>
            </div>
          </div>
        `;
      }).join('')
      : '<div class="shv-fin-empty-card"><div class="shv-fin-empty-sub">Không có sản phẩm nào ở trạng thái này trong kỳ đã chọn.</div></div>';

    const staffCards = Array.isArray(state.staffPacking) && state.staffPacking.length > 0
      ? state.staffPacking.map(st => `
        <div class="shv-fin-row">
          <div>
            <div class="shv-fin-row-label">${escapeHtml(st.operatorId || st.staffId || st.actorId || st.staffName || 'Nhân viên kho')}</div>
            <div class="shv-fin-mini-label">${st.lastPackedAt ? escapeHtml(formatShortDateTime(st.lastPackedAt)) : '—'}</div>
          </div>
          <div class="shv-fin-row-val r35-num">${escapeHtml(formatNum(st.packedCount ?? st.packedOrdersCount ?? st.videoCount ?? st.count ?? 0))} đơn</div>
        </div>
      `).join('')
      : '<div class="shv-fin-empty-sub">Chưa có lượt tải video đóng gói trong kỳ.</div>';

    return `
      <div class="shv-fin-group-card">
        <div class="shv-fin-group-title">🏪 Phân bổ theo Sàn TMĐT</div>
        <div class="shv-fin-order-list" id="channel-breakdown-list">${channelCards}</div>
      </div>

      <div class="shv-fin-group-card">
        <div class="shv-fin-group-title">🏆 Top Sản Phẩm</div>
        <div class="shv-fin-pill-row" style="margin-bottom:8px;">
          <button type="button" class="r35-tab-btn ${state.topStatus === 'DELIVERED' ? 'active' : ''}" data-top-status="DELIVERED" onclick="window.OmiHubSalesReport.setTopStatus('DELIVERED')">Đã giao</button>
          <button type="button" class="r35-tab-btn ${state.topStatus === 'READY_TO_SHIP' ? 'active' : ''}" data-top-status="READY_TO_SHIP" onclick="window.OmiHubSalesReport.setTopStatus('READY_TO_SHIP')">Chờ lấy</button>
          <button type="button" class="r35-tab-btn ${state.topStatus === 'CANCELLED' ? 'active' : ''}" data-top-status="CANCELLED" onclick="window.OmiHubSalesReport.setTopStatus('CANCELLED')">Đã huỷ</button>
          <button type="button" class="r35-tab-btn ${state.topStatus === 'RETURNED' ? 'active' : ''}" data-top-status="RETURNED" onclick="window.OmiHubSalesReport.setTopStatus('RETURNED')">Hoàn trả</button>
        </div>
        <div class="shv-fin-order-list" id="r35-top-products-list">${topCards}</div>
      </div>

      <div class="shv-fin-group-card">
        <div class="shv-fin-group-title">🎥 Nhân viên đóng gói</div>
        <div id="r35-staff-packing-list">${staffCards}</div>
      </div>
    `;
  }

  function renderMobileFilterSheetHtml() {
    const openCls = state.filterSheetOpen ? 'is-open' : '';
    const shopOptionsHtml = buildShopOptionsHtml();
    return `
      <div id="r35-mobile-filter-sheet" class="shv-fin-sheet-backdrop ${openCls}" aria-hidden="${state.filterSheetOpen ? 'false' : 'true'}" onclick="if(event.target===this)window.OmiHubSalesReport.toggleFilterSheet(false)">
        <div class="shv-fin-sheet-panel">
          <div class="shv-fin-sheet-head">
            <strong>⚙️ Bộ lọc & Đồng bộ nguồn sàn</strong>
            <button type="button" class="r35-btn r35-btn-sm" onclick="window.OmiHubSalesReport.toggleFilterSheet(false)">Đóng</button>
          </div>
          <div class="shv-fin-sheet-body">
            <div class="r35-form-group">
              <label class="r35-label" for="r35-sales-shop-filter">Gian hàng</label>
              <select id="r35-sales-shop-filter" class="r35-select" onchange="window.OmiHubSalesReport.setShopFilter(this.value)">${shopOptionsHtml}</select>
            </div>
            <div class="r35-form-group">
              <label class="r35-label" for="r35-sales-channel-filter">Sàn TMĐT</label>
              <select id="r35-sales-channel-filter" class="r35-select" onchange="window.OmiHubSalesReport.setChannelFilter(this.value)">
                <option value="all" ${state.channel === 'all' ? 'selected' : ''}>Tất cả sàn</option>
                <option value="shopee" ${state.channel === 'shopee' ? 'selected' : ''}>Shopee</option>
                <option value="lazada" ${state.channel === 'lazada' ? 'selected' : ''}>Lazada</option>
                <option value="tiktok" ${state.channel === 'tiktok' ? 'selected' : ''}>TikTok Shop</option>
              </select>
            </div>
            <div class="shv-fin-sheet-dates">
              <div class="r35-form-group" style="margin:0;">
                <label class="r35-label" for="r35-sales-from">Từ ngày</label>
                <input type="date" id="r35-sales-from" class="r35-input" value="${escapeHtml(state.from)}" />
              </div>
              <div class="r35-form-group" style="margin:0;">
                <label class="r35-label" for="r35-sales-to">Đến ngày</label>
                <input type="date" id="r35-sales-to" class="r35-input" value="${escapeHtml(state.to)}" />
              </div>
            </div>
            <button type="button" id="r35-btn-apply-dates" class="r35-btn r35-btn-primary" style="width:100%;margin:10px 0 14px;" onclick="window.OmiHubSalesReport.applyCustomDates()">Áp dụng khoảng ngày</button>

            <div class="shv-fin-sheet-sync-box">
              <div class="shv-fin-group-title">🔄 Đồng bộ thủ công (khi cần kéo ngay)</div>
              <div class="shv-fin-mini-label" style="margin-bottom:8px;">Mặc định hệ thống tự đồng bộ mỗi 10-15 phút + Webhook đơn mới.</div>
              <div class="shv-fin-sheet-actions">
                <button type="button" id="r35-btn-sync-finance" class="r35-btn r35-btn-primary" ${state.syncLoading ? 'disabled' : ''} onclick="window.OmiHubSalesReport.syncFinanceData()">
                  ${state.syncLoading && state.activeSyncKind === 'marketplace' ? '⏳ Đang đồng bộ Shopee/Lazada...' : '🔄 Đồng bộ đối soát Shopee/Lazada'}
                </button>
                <button type="button" id="r35-btn-sync-tiktok-finance" class="r35-btn" ${state.syncLoading ? 'disabled' : ''} style="background:#0f172a;color:#fff;border-color:#0f172a;" onclick="window.OmiHubSalesReport.syncTikTokLocalFinance()">
                  ${state.syncLoading && state.activeSyncKind === 'tiktok' ? '⏳ Đang đồng bộ TikTok...' : '🎵 Đồng bộ TikTok (từ xa / PC)'}
                </button>
                <button type="button" id="r35-btn-finance-authority" class="r35-btn" onclick="window.OmiHubSalesReport.openFinanceAuthorityPanel()">
                  🔎 Kiểm tra quyền đối soát
                </button>
                <button type="button" id="r35-btn-sheet-cost-settings" class="r35-btn" onclick="window.OmiHubSalesReport.toggleFilterSheet(false); window.OmiHubSalesReport.openCostSettingsModal('missing-cogs');">
                  ⚙️ Nhập giá vốn & Chi phí vận hành
                </button>
              </div>
              <div style="margin-top:8px;">${renderSyncStatusBannerHtml('r35-finance-sync-status-sheet')}</div>
            </div>
          </div>
        </div>
      </div>
    `;
  }

  function renderMobileView(vm) {
    const syncFreshLabel = formatRelativeSyncLabel(vm.lastAutoSyncAt);
    const activeExtra = countActiveExtraFilters();
    let sectionHtml = '';
    if (state.mobileSection === 'cashflow') {
      sectionHtml = renderMobileCashflowSectionHtml(vm);
    } else if (state.mobileSection === 'orders') {
      sectionHtml = `
        <div class="shv-fin-order-toolbar">
          <input type="search" id="r35-order-search-input" class="r35-input" placeholder="Tìm mã đơn hàng..." value="${escapeHtml(state.orderSearch)}" oninput="window.OmiHubSalesReport.setOrderSearch(this.value)" style="flex:1;min-width:0;" />
        </div>
        <div class="shv-fin-pill-row" role="tablist">
          <button type="button" class="r35-tab-btn ${state.settlementTab === 'ALL' ? 'active' : ''}" data-settlement-tab="ALL" onclick="window.OmiHubSalesReport.setSettlementTab('ALL')">Tất cả</button>
          <button type="button" class="r35-tab-btn ${state.settlementTab === 'PENDING_SETTLEMENT' ? 'active' : ''}" data-settlement-tab="PENDING_SETTLEMENT" onclick="window.OmiHubSalesReport.setSettlementTab('PENDING_SETTLEMENT')">Chờ QT</button>
          <button type="button" class="r35-tab-btn ${state.settlementTab === 'SETTLED' ? 'active' : ''}" data-settlement-tab="SETTLED" onclick="window.OmiHubSalesReport.setSettlementTab('SETTLED')">Đã QT</button>
          <button type="button" class="r35-tab-btn ${state.settlementTab === 'CANCELLED' ? 'active' : ''}" data-settlement-tab="CANCELLED" onclick="window.OmiHubSalesReport.setSettlementTab('CANCELLED')">Đã huỷ</button>
        </div>
        ${renderMobileOrderListHtml()}
      `;
    } else if (state.mobileSection === 'more') {
      sectionHtml = renderMobileMoreSectionHtml(vm);
    } else {
      sectionHtml = renderMobileOverviewSectionHtml(vm);
    }

    return `
      <div class="shv-fin-mobile-shell" id="r35-sales-report-root" data-viewport-mode="mobile">
        <div class="shv-fin-mobile-head">
          <div class="shv-fin-mobile-title-row">
            <h2 class="shv-fin-mobile-title">📊 Tài chính</h2>
            <span class="shv-fin-sync-pill">🟢 ${escapeHtml(syncFreshLabel)}</span>
          </div>
          <div class="shv-fin-mobile-head-actions">
            <button type="button" id="r35-btn-mobile-filter" class="r35-btn r35-btn-sm shv-fin-icon-btn" onclick="window.OmiHubSalesReport.toggleFilterSheet()">
              ⚙️ Lọc${activeExtra > 0 ? `<span class="shv-fin-filter-dot">${activeExtra}</span>` : ''}
            </button>
            <button type="button" id="r35-btn-mobile-refresh" class="r35-btn r35-btn-sm shv-fin-icon-btn" aria-label="Làm mới số liệu" onclick="window.OmiHubSalesReport.refresh({ force: true })">↻</button>
          </div>
        </div>

        <div class="shv-fin-pill-row shv-fin-preset-row" role="tablist" aria-label="Bộ lọc thời gian">
          <button type="button" class="r35-tab-btn ${state.preset === 'today' ? 'active' : ''}" data-sales-preset="today" onclick="window.OmiHubSalesReport.setPreset('today')">Hôm nay</button>
          <button type="button" class="r35-tab-btn ${state.preset === 'yesterday' ? 'active' : ''}" data-sales-preset="yesterday" onclick="window.OmiHubSalesReport.setPreset('yesterday')">Hôm qua</button>
          <button type="button" class="r35-tab-btn ${state.preset === '7d' ? 'active' : ''}" data-sales-preset="7d" onclick="window.OmiHubSalesReport.setPreset('7d')">7 ngày</button>
          <button type="button" class="r35-tab-btn ${state.preset === '30d' ? 'active' : ''}" data-sales-preset="30d" onclick="window.OmiHubSalesReport.setPreset('30d')">30 ngày</button>
        </div>

        ${renderSyncStatusBannerHtml('r35-finance-sync-status')}
        ${renderApiErrorBannerHtml()}

        <div class="shv-fin-segmented" role="tablist" aria-label="Phân mục tài chính mobile">
          <button type="button" class="shv-fin-seg-btn ${state.mobileSection === 'overview' ? 'is-active' : ''}" data-mobile-section="overview" onclick="window.OmiHubSalesReport.setMobileSection('overview')">Tổng quan</button>
          <button type="button" class="shv-fin-seg-btn ${state.mobileSection === 'cashflow' ? 'is-active' : ''}" data-mobile-section="cashflow" onclick="window.OmiHubSalesReport.setMobileSection('cashflow')">Dòng tiền</button>
          <button type="button" class="shv-fin-seg-btn ${state.mobileSection === 'orders' ? 'is-active' : ''}" data-mobile-section="orders" onclick="window.OmiHubSalesReport.setMobileSection('orders')">Đơn hàng</button>
          <button type="button" class="shv-fin-seg-btn ${state.mobileSection === 'more' ? 'is-active' : ''}" data-mobile-section="more" onclick="window.OmiHubSalesReport.setMobileSection('more')">Sàn & SP</button>
        </div>

        <div class="shv-fin-mobile-content">${sectionHtml}</div>
        ${renderMobileFilterSheetHtml()}
      </div>
    `;
  }

  function renderDesktopBottomSectionHtml() {
    if (state.desktopBottomTab === 'products') {
      return `
        <div class="r35-header-bar" style="margin-bottom:10px;">
          <div style="font-weight:700;font-size:14px;">🏆 Top Sản Phẩm Theo Trạng Thái Đơn Hàng</div>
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
      `;
    }
    if (state.desktopBottomTab === 'packing') {
      return `
        <div style="font-weight:700;font-size:14px;margin-bottom:10px;">🎥 Hiệu Suất Nhân Viên Quay Video Đóng Gói</div>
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
      `;
    }
    return `
      <div class="r35-header-bar" style="margin-bottom:10px;">
        <div style="font-weight:700;font-size:14px;">📦 Đối Soát Chi Tiết Từng Đơn Hàng</div>
        <div style="display:flex;gap:8px;align-items:center;">
          <input type="search" id="r35-order-search-input" class="r35-input" style="min-height:34px;padding:4px 10px;" placeholder="Tìm mã đơn hàng..." value="${escapeHtml(state.orderSearch)}" oninput="window.OmiHubSalesReport.setOrderSearch(this.value)" />
        </div>
      </div>
      ${renderDesktopOrderTabHtml()}
    `;
  }

  function renderDesktopView(vm) {
    const { opsVal, estimatedProfitVal } = vm;
    const shopOptionsHtml = buildShopOptionsHtml();
    const syncFreshLabel = formatRelativeSyncLabel(vm.lastAutoSyncAt);
    const isStrictSettledTab = state.settlementTab === 'SETTLED';
    const estFeeOrders = Number(vm.cb?.totalFees?.estimatedOrders || 0);
    const settledFeeOrders = Number(vm.cb?.totalFees?.settledOrders ?? vm.sb?.totalFees?.knownOrders ?? vm.actualIncomeCount ?? 0);
    const hasCombinedEst = !isStrictSettledTab && (vm.estimatedIncomeCount > 0 || estFeeOrders > 0);
    const desktopCashflowSubtitleHtml = hasCombinedEst
      ? `Dữ liệu: <strong>${formatNum(Math.max(vm.actualIncomeCount, settledFeeOrders))}</strong> đơn đã QT + <strong>${formatNum(Math.max(vm.estimatedIncomeCount, estFeeOrders))}</strong> đơn ước tính (${formatNum(vm.totalOrders)} đơn)`
      : `Nguồn sàn đã đối soát từ <strong>${formatNum(vm.actualIncomeCount)}/${formatNum(vm.totalOrders)}</strong> đơn`;
    const displayCogs = vm.cogsVal !== null
      ? formatVnd(vm.cogsVal)
      : (!isStrictSettledTab && vm.catalogCogsVal !== null ? formatVnd(vm.catalogCogsVal) : 'Chưa có dữ liệu');
    const cogsSub = vm.cogsVal !== null
      ? 'Giá vốn xuất kho SKU thực tế'
      : (vm.catalogCogsVal !== null ? `Giá vốn danh mục (${formatNum(vm.catalogCogsCount)}/${formatNum(vm.activeOrdersCount)} đơn)` : 'Giá vốn xuất kho SKU thực tế');
    const desktopPayoutLabel = hasCombinedEst ? 'THU VỀ SÀN (QT + ƯT)' : 'THỰC NHẬN SÀN (NET PAYOUT)';
    const desktopPayoutDisplay = hasCombinedEst && vm.combinedIncomeVal !== null
      ? `${formatVnd(vm.combinedIncomeVal)}${vm.actualIncomeVal === null ? ' (ƯT)' : ' (QT+ƯT)'}`
      : (vm.actualIncomeVal !== null
          ? formatVnd(vm.actualIncomeVal)
          : (!isStrictSettledTab && vm.estimatedIncomeVal !== null ? `${formatVnd(vm.estimatedIncomeVal)} (ƯT)` : 'Chờ quyết toán'));
    const desktopNetProfitDisplay = vm.actualProfitVal !== null
      ? formatSignedVnd(vm.actualProfitVal)
      : (!isStrictSettledTab && estimatedProfitVal !== null ? `${formatSignedVnd(estimatedProfitVal)} (ƯT)` : 'Chưa đủ căn cứ đối soát');

    return `
      <div class="r35-card" id="r35-sales-report-root" data-viewport-mode="desktop">
        <div class="r35-header-bar" style="flex-wrap:wrap;gap:10px;">
          <div>
            <h2 style="margin:0;font-size:18px;color:#0f172a;">📊 Báo Cáo Doanh Thu, Dòng Tiền & Đối Soát Sàn (D1 Thật)</h2>
            <div style="font-size:12.5px;color:#64748b;margin-top:2px;">
              Múi giờ chuẩn: <strong>Asia/Ho_Chi_Minh (UTC+7)</strong> · Đối soát sự kiện nguồn sàn 0017 · <span class="shv-fin-sync-pill" style="display:inline-flex;">🟢 ${escapeHtml(syncFreshLabel)}</span>
            </div>
          </div>
          <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
            ${renderStatusBadge(vm.dataQualityStatus)}
            <span class="r35-badge r35-badge-pending" data-settlement-badge="ORDER_GMV_UNRECONCILED">📋 GMV đơn sàn (chưa đối soát quyết toán)</span>
            ${vm.missingPriceCount > 0 ? `<span class="r35-badge r35-badge-missing" id="r35-missing-price-badge">⚠️ ${formatNum(vm.missingPriceCount)} đơn chỉ có trạng thái (chưa có giá)</span>` : ''}
            ${vm.unverifiedDateCount > 0 ? `<span class="r35-badge r35-badge-missing" id="r35-unverified-date-badge">🕒 ${formatNum(vm.unverifiedDateCount)} đơn chờ xác minh ngày nguồn</span>` : ''}
            ${vm.totalOrders > 0 ? `<span class="r35-badge r35-badge-info" id="r35-coverage-badge">🎯 Tiến độ đối soát: ${formatNum(vm.actualIncomeCount)}/${formatNum(vm.totalOrders)} đơn</span>` : ''}
            ${vm.missingActualIncomeCount > 0 && vm.totalOrders > 0 ? `<span class="r35-badge r35-badge-missing" id="r35-missing-income-badge">⏳ ${formatNum(vm.missingActualIncomeCount)} đơn chưa có quyết toán sàn</span>` : ''}
            ${vm.missingCogsCount > 0 ? `<button type="button" class="r35-badge r35-badge-missing shv-fin-badge-btn" id="r35-missing-cogs-badge" onclick="window.OmiHubSalesReport.openCostSettingsModal('missing-cogs')">📦 ${formatNum(vm.missingCogsCount)} đơn thiếu giá vốn SKU ✎</button>` : ''}
            ${vm.migrationWarning ? `<span class="r35-badge r35-badge-missing" id="r35-migration-warning-badge">⚠️ ${escapeHtml(vm.migrationWarning)}</span>` : ''}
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
          <select id="r35-sales-shop-filter" class="r35-select" aria-label="Lọc theo gian hàng" onchange="window.OmiHubSalesReport.setShopFilter(this.value)">${shopOptionsHtml}</select>
          <select id="r35-sales-channel-filter" class="r35-select" aria-label="Lọc theo sàn" onchange="window.OmiHubSalesReport.setChannelFilter(this.value)">
            <option value="all" ${state.channel === 'all' ? 'selected' : ''}>Tất cả sàn</option>
            <option value="shopee" ${state.channel === 'shopee' ? 'selected' : ''}>Shopee</option>
            <option value="lazada" ${state.channel === 'lazada' ? 'selected' : ''}>Lazada</option>
            <option value="tiktok" ${state.channel === 'tiktok' ? 'selected' : ''}>TikTok Shop</option>
          </select>
        </div>

        <div class="r35-finance-control-bar" style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;padding:10px 14px;margin-bottom:14px;display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px;">
          <div style="display:flex;align-items:center;gap:8px;">
            <span style="font-size:14px;">🏛️</span>
            <div>
              <strong style="font-size:13px;color:#0f172a;">Đối Soát Nguồn Sàn Tự Động (Cron 10p · Webhook · TikTok 15p)</strong>
              <div style="font-size:11.5px;color:#64748b;">Có thể bấm đồng bộ tay bất cứ lúc nào khi vừa có đơn mới hoặc đối soát ngay</div>
            </div>
          </div>
          <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
            <button type="button" id="r35-btn-cost-settings" class="r35-btn r35-btn-sm" style="background:#fff;border:1px solid #cbd5e1;" onclick="window.OmiHubSalesReport.openCostSettingsModal('missing-cogs')">⚙️ Giá vốn & Chi phí</button>
            <button type="button" id="r35-btn-finance-authority" class="r35-btn r35-btn-sm" style="background:#fff;border:1px solid #cbd5e1;" onclick="window.OmiHubSalesReport.openFinanceAuthorityPanel()">🔎 Kiểm tra quyền đối soát</button>
            <button type="button" id="r35-btn-sync-finance" class="r35-btn r35-btn-sm r35-btn-primary" ${state.syncLoading ? 'disabled' : ''} style="${state.syncLoading ? 'opacity:0.72;cursor:not-allowed;' : ''}" onclick="window.OmiHubSalesReport.syncFinanceData()">
              ${state.syncLoading && state.activeSyncKind === 'marketplace' ? '⏳ Đang đồng bộ Shopee/Lazada...' : '🔄 Đồng bộ đối soát Shopee/Lazada'}
            </button>
            <button type="button" id="r35-btn-sync-tiktok-finance" class="r35-btn r35-btn-sm" ${state.syncLoading ? 'disabled' : ''} style="background:#0f172a;color:#fff;border:none;${state.syncLoading ? 'opacity:0.72;cursor:not-allowed;' : ''}" onclick="window.OmiHubSalesReport.syncTikTokLocalFinance()">
              ${state.syncLoading && state.activeSyncKind === 'tiktok' ? '⏳ Đang đồng bộ TikTok...' : '🎵 Đồng bộ TikTok (từ xa / PC)'}
            </button>
          </div>
          ${renderSyncStatusBannerHtml('r35-finance-sync-status')}
        </div>

        ${renderApiErrorBannerHtml()}

        <div class="r35-kpi-grid" style="grid-template-columns:repeat(4, minmax(0, 1fr));gap:12px;margin-bottom:16px;">
          <div class="r35-kpi-box">
            <div class="r35-kpi-label"><span>Tiền hàng đơn bán (GMV)</span> <span class="r35-badge r35-badge-pending" style="font-size:10px;">Không tính huỷ</span></div>
            <div class="r35-kpi-val" id="metric-revenue">${escapeHtml(formatVnd(vm.activeGmvVal))}</div>
            <div class="r35-kpi-sub">${formatNum(vm.soldOrdersCount)} đơn bán${vm.cancelledOrdersCount > 0 ? ` · Huỷ/hoàn: ${formatNum(vm.cancelledOrdersCount)} (${escapeHtml(formatVnd(vm.cancelledGmvVal))})` : ' hợp lệ'}</div>
          </div>
          <div class="r35-kpi-box">
            <div class="r35-kpi-label"><span>Khách thanh toán</span></div>
            <div class="r35-kpi-val" id="metric-buyer-paid" style="color:#0284c7;">${escapeHtml(vm.buyerPaidVal !== null ? formatVnd(vm.buyerPaidVal) : 'Chưa có quan sát')}</div>
            <div class="r35-kpi-sub">Quan sát thanh toán người mua</div>
          </div>
          <div class="r35-kpi-box">
            <div class="r35-kpi-label"><span>Thực nhận sàn (Net Payout)</span>${(vm.cf.netPayout === null || vm.ov.netPayout === null) && vm.actualIncomeVal !== null && vm.missingActualIncomeCount > 0 ? `<span class="r35-badge r35-badge-pending" style="font-size:10px;">Một phần (${formatNum(vm.actualIncomeCount)}/${formatNum(vm.totalOrders)})</span>` : ''}</div>
            <div class="r35-kpi-val" id="metric-net-payout" style="color:#16a34a;font-weight:800;">${escapeHtml(vm.actualIncomeVal !== null ? formatVnd(vm.actualIncomeVal) : 'Chờ quyết toán sàn')}</div>
            <div class="r35-kpi-sub">${vm.actualIncomeCount}/${vm.totalOrders} đơn đã có chứng từ${vm.combinedIncomeVal !== null ? ` · Gộp ƯT: ${escapeHtml(formatVnd(vm.combinedIncomeVal))}` : ''}</div>
          </div>
          <div class="r35-kpi-box">
            <div class="r35-kpi-label"><span>Ước tính sàn</span></div>
            <div class="r35-kpi-val" id="metric-estimated-income" style="color:#d97706;">${escapeHtml(vm.estimatedIncomeVal !== null ? formatVnd(vm.estimatedIncomeVal) : 'Chưa có dữ liệu')}</div>
            <div class="r35-kpi-sub">Đơn chưa quyết toán (${formatNum(vm.estimatedIncomeCount)} đơn)</div>
          </div>
          <div class="r35-kpi-box">
            <div class="r35-kpi-label"><span>Giá vốn (COGS)</span></div>
            <div class="r35-kpi-val" id="metric-cogs" style="color:#dc2626;">${escapeHtml(displayCogs)}</div>
            <div class="r35-kpi-sub">${escapeHtml(cogsSub)}</div>
          </div>
          <div class="r35-kpi-box">
            <div class="r35-kpi-label"><span>Chi phí vận hành</span></div>
            <div class="r35-kpi-val" id="metric-ops-cost">${escapeHtml(opsVal !== null ? formatVnd(opsVal) : 'Chưa có dữ liệu')}</div>
            <div class="r35-kpi-sub">${vm.configuredOpsMeta && vm.configuredOpsVal !== null ? escapeHtml(`Cấu hình (${formatNum(vm.configuredOpsMeta.periodDays)} ngày · ${formatNum(vm.configuredOpsMeta.activeOrdersCount)} đơn)`) : 'Đóng gói, bao bì, xử lý'}</div>
          </div>
          <div class="r35-kpi-box">
            <div class="r35-kpi-label"><span>Lợi nhuận ròng thực</span>${(vm.cf.netProfit === null || vm.ov.netProfit === null) && vm.actualProfitVal !== null && Number(vm.cov.missingActualProfitCount ?? 0) > 0 ? `<span class="r35-badge r35-badge-pending" style="font-size:10px;">Một phần (${formatNum(Number(vm.cov.actualProfitCount ?? 0))}/${formatNum(vm.totalOrders)})</span>` : ''}</div>
            <div class="r35-kpi-val" id="metric-profit" style="color:#2563eb;font-weight:800;">${escapeHtml(vm.actualProfitVal !== null ? formatSignedVnd(vm.actualProfitVal) : 'Chưa đủ dữ liệu đối soát')}</div>
            <div class="r35-kpi-sub">Thực nhận sàn trừ COGS & CPVH</div>
          </div>
          <div class="r35-kpi-box">
            <div class="r35-kpi-label"><span>Lợi nhuận ước tính</span></div>
            <div class="r35-kpi-val" id="metric-estimated-profit" style="color:#475569;">${escapeHtml(estimatedProfitVal !== null ? formatSignedVnd(estimatedProfitVal) : 'Chưa có dữ liệu')}</div>
            <div class="r35-kpi-sub">${estimatedProfitVal !== null ? `Tính ${formatNum(vm.ov.estimatedNetProfitCount ?? vm.cf.estimatedNetProfitCount ?? 0)}/${formatNum(vm.activeOrdersCount || vm.soldOrdersCount)} đơn đủ thu & vốn${vm.missingCogsIncomeVal ? ` · Chưa tính ${escapeHtml(formatVnd(vm.missingCogsIncomeVal))} thiếu vốn` : ''}` : 'Thu về (QT+ƯT) trừ giá vốn SKU'}</div>
          </div>
        </div>
      </div>

      <div class="r35-grid-2">
        <div class="r35-card" style="margin-bottom:0;">
          <div class="r35-header-bar" style="margin-bottom:8px;">
            <div>
              <div style="font-weight:700;font-size:14.5px;">💰 Phân Tích Dòng Tiền & Quyết Toán (14 Khoản Nguồn Sàn)</div>
              <div style="font-size:11.5px;color:#64748b;margin-top:2px;">${desktopCashflowSubtitleHtml}</div>
            </div>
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
                <tr><td>🛒 <strong>Tiền hàng đơn bán (GMV)</strong></td><td style="text-align:right;font-weight:700;" id="profit-item-goods">${escapeHtml(formatVnd(vm.activeGmvVal))}</td></tr>
                <tr><td>% Giảm giá sản phẩm (productDiscount)</td><td style="text-align:right;color:#d97706;" id="cf-productDiscount">${formatCashflowBreakdownVal(vm, 'productDiscount')}</td></tr>
                <tr><td>🏷️ Voucher của shop (shopVoucher)</td><td style="text-align:right;color:#d97706;" id="cf-shopVoucher">${formatCashflowBreakdownVal(vm, 'shopVoucher')}</td></tr>
                <tr><td>🎟️ Voucher sàn trợ giá (platformVoucher)</td><td style="text-align:right;" id="cf-platformVoucher">${formatCashflowBreakdownVal(vm, 'platformVoucher')}</td></tr>
                <tr><td>🏛️ Phí cố định sàn (fixedFee)</td><td style="text-align:right;" id="cf-fixedFee">${formatCashflowBreakdownVal(vm, 'fixedFee')}</td></tr>
                <tr><td>⚡ Phí dịch vụ sàn (serviceFee)</td><td style="text-align:right;" id="cf-serviceFee">${formatCashflowBreakdownVal(vm, 'serviceFee')}</td></tr>
                <tr><td>💳 Phí thanh toán (paymentFee)</td><td style="text-align:right;" id="cf-paymentFee">${formatCashflowBreakdownVal(vm, 'paymentFee')}</td></tr>
                <tr><td>🤝 Phí tiếp thị liên kết (affiliateFee)</td><td style="text-align:right;" id="cf-affiliateFee">${formatCashflowBreakdownVal(vm, 'affiliateFee')}</td></tr>
                <tr><td>📋 Phí khác của sàn (otherFees)</td><td style="text-align:right;" id="cf-otherFees">${formatCashflowBreakdownVal(vm, 'otherFees')}</td></tr>
                <tr style="background:#f8fafc;font-weight:600;"><td>∑ <strong>Tổng các loại phí sàn (totalFees)</strong></td><td style="text-align:right;color:#dc2626;" id="cf-totalFees">${formatCashflowBreakdownVal(vm, 'totalFees')}</td></tr>
                <tr><td>🧾 Thuế GTGT (VAT)</td><td style="text-align:right;" id="cf-vat">${formatCashflowBreakdownVal(vm, 'vat')}</td></tr>
                <tr><td>👤 Thuế TNCN (PIT)</td><td style="text-align:right;" id="cf-pit">${formatCashflowBreakdownVal(vm, 'pit')}</td></tr>
                <tr><td>📑 Tổng thuế khấu trừ (taxWithheld)</td><td style="text-align:right;" id="cf-taxWithheld">${formatCashflowBreakdownVal(vm, 'taxWithheld')}</td></tr>
                <tr><td>🚚 Phí vận chuyển điều chỉnh (shipping)</td><td style="text-align:right;" id="cf-shipping">${formatCashflowBreakdownVal(vm, 'shipping')}</td></tr>
                <tr><td>↩️ Hoàn tiền / Trả hàng (refund)</td><td style="text-align:right;" id="cf-refund">${formatCashflowBreakdownVal(vm, 'refund')}</td></tr>
                <tr><td>📦 Giá vốn hàng bán (COGS)</td><td style="text-align:right;" id="profit-item-cogs">${escapeHtml(displayCogs)}</td></tr>
                <tr><td>⚙️ Chi phí vận hành & Ads</td><td style="text-align:right;" id="profit-item-ops">${escapeHtml(opsVal !== null ? formatVnd(opsVal) : 'Chưa cấu hình')}</td></tr>
                <tr style="background:#eff6ff;border-top:2px solid #bfdbfe;"><td><strong>💵 ${escapeHtml(desktopPayoutLabel)}</strong></td><td style="text-align:right;font-weight:800;color:#2563eb;" id="profit-total-revenue">${escapeHtml(desktopPayoutDisplay)}</td></tr>
                <tr style="background:#f0fdf4;"><td><strong>📈 LỢI NHUẬN RÒNG THỰC</strong></td><td style="text-align:right;font-weight:800;color:#16a34a;" id="profit-net-profit">${escapeHtml(desktopNetProfitDisplay)}</td></tr>
              </tbody>
            </table>
          </div>
        </div>

        <div style="display:flex;flex-direction:column;gap:16px;">
          <div class="r35-card" style="margin-bottom:0;">
            <div class="r35-header-bar" style="margin-bottom:8px;">
              <div style="font-weight:700;font-size:14px;">📈 Biểu Đồ Doanh Thu & Số Lượng Đơn Theo Ngày</div>
              <div style="font-size:12px;color:#64748b;" id="chart-date-subtitle">Kỳ báo cáo: ${escapeHtml(state.preset.toUpperCase())}</div>
            </div>
            <div id="chart-container">${renderSvgChart(vm.timeSeries, 210)}</div>
          </div>

          <div class="r35-card" style="margin-bottom:0;">
            <div class="r35-header-bar" style="margin-bottom:8px;">
              <div style="font-weight:700;font-size:14px;">🏪 Phân Bổ Theo Sàn TMĐT</div>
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
                  ${Array.isArray(vm.byChannel) && vm.byChannel.length > 0
                    ? vm.byChannel.map(ch => `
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
          </div>
        </div>
      </div>

      <div class="r35-card" style="margin-top:16px;">
        <div class="r35-tabs" role="tablist" aria-label="Bảng chi tiết bổ sung" style="margin-bottom:12px;width:max-content;max-width:100%;">
          <button type="button" class="r35-tab-btn ${state.desktopBottomTab === 'orders' ? 'active' : ''}" data-desktop-bottom-tab="orders" onclick="window.OmiHubSalesReport.setDesktopBottomTab('orders')">📦 Đơn hàng đối soát</button>
          <button type="button" class="r35-tab-btn ${state.desktopBottomTab === 'products' ? 'active' : ''}" data-desktop-bottom-tab="products" onclick="window.OmiHubSalesReport.setDesktopBottomTab('products')">🏆 Top sản phẩm</button>
          <button type="button" class="r35-tab-btn ${state.desktopBottomTab === 'packing' ? 'active' : ''}" data-desktop-bottom-tab="packing" onclick="window.OmiHubSalesReport.setDesktopBottomTab('packing')">🎥 Hiệu suất đóng gói</button>
        </div>
        ${renderDesktopBottomSectionHtml()}
      </div>
    `;
  }

  function renderView() {
    const root = ensureRootContainer();
    if (!root) return;
    ensureFinanceAuthorityModal();
    const vm = collectViewModel();
    const mobile = isMobileViewport();
    lastRenderedMode = mobile ? 'mobile' : 'desktop';
    root.innerHTML = mobile ? renderMobileView(vm) : renderDesktopView(vm);
  }

  async function loadOrderSettlements(opts) {
    const o = opts || {};
    const append = Boolean(o.append);
    const force = Boolean(o.force);
    const deferRender = Boolean(o.deferRender);
    if (!force && !supportsOrderSettlementsEndpoint()) {
      state.orderItems = [];
      state.orderTotal = 0;
      state.orderHasMore = false;
      state.orderLoadedOnce = true;
      state.orderApiUnavailable = true;
      if (!deferRender) renderView();
      return state.orderItems;
    }
    const baseQuery = buildBaseQuery();
    const offset = append ? state.orderOffset : 0;
    const settlementCacheKey = [
      'settlements',
      baseQuery.preset || '7d',
      baseQuery.from || '',
      baseQuery.to || '',
      baseQuery.shopId || 'all',
      baseQuery.channel || 'all',
      state.settlementTab || 'ALL',
      state.orderSearch || ''
    ].join('|');

    if (!append && !force) {
      const cached = getValidSectionCacheEntry(settlementCacheKey);
      if (cached && cached.json && cached.json.data) {
        const d = cached.json.data;
        const incoming = Array.isArray(d.items) ? d.items : [];
        state.orderItems = incoming;
        state.orderTotal = Number(d.total ?? incoming.length);
        state.orderHasMore = Boolean(d.hasMore);
        state.orderOffset = Number(d.nextOffset ?? incoming.length);
        state.orderApiUnavailable = false;
        state.orderLoadedOnce = true;
        state.orderLoading = false;
        if (!deferRender) renderView();
        return state.orderItems;
      }
    }

    state.orderLoading = true;
    if (!deferRender) renderView();
    try {
      const res = await apiRequest('GET', '/api/v1/analytics/order-settlements', {
        query: {
          ...baseQuery,
          tab: state.settlementTab,
          limit: 15,
          offset,
          search: state.orderSearch || undefined
        }
      });
      if (res.ok && res.json && res.json.data) {
        const d = res.json.data;
        const incoming = Array.isArray(d.items) ? d.items : [];
        state.orderItems = append ? [...state.orderItems, ...incoming] : incoming;
        state.orderTotal = Number(d.total ?? state.orderItems.length);
        state.orderHasMore = Boolean(d.hasMore);
        state.orderOffset = Number(d.nextOffset ?? state.orderItems.length);
        state.orderApiUnavailable = false;
        state.orderLoadedOnce = true;
        if (!append) {
          if (sectionCache.size >= MAX_SECTION_CACHE_ENTRIES) {
            const oldestKey = sectionCache.keys().next().value;
            if (oldestKey !== undefined) sectionCache.delete(oldestKey);
          }
          sectionCache.set(settlementCacheKey, { json: res.json, cachedAt: Date.now() });
        }
      } else {
        if (!append) state.orderItems = [];
        state.orderHasMore = false;
        state.orderApiUnavailable = true;
        state.orderLoadedOnce = true;
      }
    } catch (_) {
      if (!append) state.orderItems = [];
      state.orderHasMore = false;
      state.orderApiUnavailable = true;
      state.orderLoadedOnce = true;
    } finally {
      state.orderLoading = false;
      if (!deferRender) renderView();
    }
    return state.orderItems;
  }

  async function refresh(opts) {
    const force = Boolean(opts && opts.force);
    if (force) {
      sectionCache.clear();
      state.loadedKeys = {
        overview: '',
        cashflow: '',
        topProducts: '',
        staffPacking: ''
      };
    }
    state._loaded = true;
    state.loading = true;
    const baseQuery = buildBaseQuery();
    const mobile = isMobileViewport();

    const needOverview = true;
    const needCashflow = !mobile || state.mobileSection === 'cashflow';
    const needTopProducts = (mobile && state.mobileSection === 'more') || (!mobile && state.desktopBottomTab === 'products');
    const needStaffPacking = (mobile && state.mobileSection === 'more') || (!mobile && state.desktopBottomTab === 'packing');
    const viewingOrders = (mobile && state.mobileSection === 'orders') || (!mobile && state.desktopBottomTab === 'orders');
    const canProbeOrdersInParallel = Boolean(
      viewingOrders && (state.overview !== null || state.cashflow !== null) && supportsOrderSettlementsEndpoint()
    );

    const ovKey = sectionFilterKey('overview', baseQuery);
    const cfKey = sectionFilterKey('cashflow', baseQuery);
    const topKey = sectionFilterKey('topProducts', baseQuery);
    const staffKey = sectionFilterKey('staffPacking', baseQuery);

    const isFresh = (slot, key) => !force && state.loadedKeys[slot] === key && getValidSectionCacheEntry(key) !== null;

    try {
      const [ovRes, cfRes, topRes, staffRes] = await Promise.all([
        needOverview && !isFresh('overview', ovKey)
          ? fetchSectionCached(ovKey, () => apiRequest('GET', '/api/v1/analytics/overview', { query: { ...baseQuery, tab: state.settlementTab } }), force)
          : Promise.resolve(null),
        needCashflow && !isFresh('cashflow', cfKey)
          ? fetchSectionCached(cfKey, () => apiRequest('GET', '/api/v1/analytics/cashflow-breakdown', {
              query: { ...baseQuery, tab: state.settlementTab, settlement_status: state.settlementTab }
            }), force)
          : Promise.resolve(null),
        needTopProducts && !isFresh('topProducts', topKey)
          ? fetchSectionCached(topKey, () => apiRequest('GET', '/api/v1/analytics/top-products', { query: { ...baseQuery, tab: state.topStatus } }), force)
          : Promise.resolve(null),
        needStaffPacking && !isFresh('staffPacking', staffKey)
          ? fetchSectionCached(staffKey, () => apiRequest('GET', '/api/v1/analytics/staff-packing', { query: baseQuery }), force)
          : Promise.resolve(null),
        canProbeOrdersInParallel
          ? loadOrderSettlements({ append: false, force, deferRender: true })
          : Promise.resolve(null)
      ]);

      if (ovRes && ovRes.ok && ovRes.json) {
        state.overview = ovRes.json.data || ovRes.json;
        state.loadedKeys.overview = ovKey;
      }
      if (cfRes && cfRes.ok && cfRes.json) {
        state.cashflow = cfRes.json.data || cfRes.json;
        state.loadedKeys.cashflow = cfKey;
      }
      if (topRes && topRes.ok && topRes.json) {
        const d = topRes.json.data || topRes.json;
        state.topProducts = Array.isArray(d) ? d : (Array.isArray(d.items) ? d.items : (Array.isArray(d.products) ? d.products : []));
        state.loadedKeys.topProducts = topKey;
      }
      if (staffRes && staffRes.ok && staffRes.json) {
        const s = staffRes.json.data || staffRes.json;
        state.staffPacking = Array.isArray(s) ? s : (Array.isArray(s.items) ? s.items : (Array.isArray(s.staff) ? s.staff : []));
        state.loadedKeys.staffPacking = staffKey;
      }

      const failedError =
        (ovRes && !ovRes.ok ? extractApiError(ovRes) : null) ||
        (cfRes && !cfRes.ok ? extractApiError(cfRes) : null) ||
        (topRes && !topRes.ok ? extractApiError(topRes) : null) ||
        (staffRes && !staffRes.ok ? extractApiError(staffRes) : null);
      if (failedError) {
        state.apiError = failedError;
      } else if ((ovRes && ovRes.ok) || (cfRes && cfRes.ok) || (topRes && topRes.ok) || (staffRes && staffRes.ok) || state.loadedKeys.overview === ovKey) {
        state.apiError = null;
      }
      state.lastUpdatedAt = Date.now();
    } catch (err) {
      console.warn('[OmiHubSalesReport] refresh error:', err);
    } finally {
      state.loading = false;
      renderView();
    }

    if (viewingOrders && !canProbeOrdersInParallel && supportsOrderSettlementsEndpoint()) {
      await loadOrderSettlements({ append: false, force });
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
    state.filterSheetOpen = false;
    return refresh();
  }

  async function setShopFilter(shopId) {
    state.shopId = shopId || 'all';
    state.filterSheetOpen = false;
    return refresh();
  }

  async function setChannelFilter(channel) {
    state.channel = channel || 'all';
    state.filterSheetOpen = false;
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

  async function setMobileSection(section) {
    const allowed = new Set(['overview', 'cashflow', 'orders', 'more']);
    state.mobileSection = allowed.has(section) ? section : 'overview';
    renderView();
    return refresh();
  }

  async function setDesktopBottomTab(tab) {
    const allowed = new Set(['orders', 'products', 'packing']);
    state.desktopBottomTab = allowed.has(tab) ? tab : 'orders';
    renderView();
    return refresh();
  }

  function toggleFilterSheet(forceOpen) {
    state.filterSheetOpen = typeof forceOpen === 'boolean' ? forceOpen : !state.filterSheetOpen;
    renderView();
    return state.filterSheetOpen;
  }

  function setOrderSearch(val) {
    state.orderSearch = String(val || '').trim();
    if (supportsOrderSettlementsEndpoint()) {
      loadOrderSettlements({ append: false });
    }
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
          bodyEl.innerHTML = `<div style="background:#fee2e2;border:1px solid #fca5a5;border-radius:8px;padding:12px 16px;color:#991b1b;font-size:13px;">⚠️ Không lấy được thông tin quyền đối soát: <strong>${escapeHtml(errMsg)}</strong></div>`;
        }
      }
    } catch (err) {
      if (bodyEl) {
        bodyEl.innerHTML = `<div style="background:#fee2e2;border:1px solid #fca5a5;border-radius:8px;padding:12px 16px;color:#991b1b;font-size:13px;">⚠️ Lỗi kết nối kiểm tra quyền đối soát: ${escapeHtml(err.message || String(err))}</div>`;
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

  function formatCostError(res, fallbackMsg) {
    if (!res) return fallbackMsg || 'Không kết nối được máy chủ.';
    if (Number(res.status) === 404) {
      return 'API cấu hình giá vốn & chi phí vừa được bổ sung ở bản cập nhật backend mới, đang chờ kích hoạt sau khi mở khoá hạn mức đọc D1.';
    }
    const apiErr = extractApiError(res);
    if (apiErr && apiErr.kind === 'd1_quota') {
      return apiErr.message;
    }
    return (res.json && res.json.error && res.json.error.message) || (apiErr && apiErr.message) || fallbackMsg || ('Lỗi HTTP ' + res.status);
  }

  function estimateModalPeriodDays(vm) {
    if (vm.configuredOpsMeta && Number(vm.configuredOpsMeta.periodDays) > 0) {
      return Number(vm.configuredOpsMeta.periodDays);
    }
    if (state.preset === 'today' || state.preset === 'yesterday') return 1;
    if (state.preset === '30d') return 30;
    if (state.preset === 'custom' && state.from && state.to) {
      const fMs = Date.parse(state.from + 'T00:00:00Z');
      const tMs = Date.parse(state.to + 'T00:00:00Z');
      if (Number.isFinite(fMs) && Number.isFinite(tMs) && tMs >= fMs) {
        return Math.max(1, Math.round((tMs - fMs) / 86400000) + 1);
      }
    }
    return 7;
  }

  function computeOperatingPreviewHtml() {
    const vm = collectViewModel();
    const d = state.costModal.opDraft || {};
    const n = (v) => (Number.isFinite(Number(v)) && Number(v) >= 0 ? Math.round(Number(v)) : 0);
    const periodDays = estimateModalPeriodDays(vm);
    const activeOrders = Math.max(0, Number(vm.activeOrdersCount || vm.totalOrders || 0));
    const perOrderVnd = (n(d.packagingPerOrderVnd) + n(d.handlingPerOrderVnd)) * activeOrders;
    const fixedAllocatedVnd = Math.round(((n(d.monthlyFixedCostVnd) + n(d.monthlyAdsBudgetVnd)) * periodDays) / 30);
    const dailyOtherVnd = n(d.otherDailyCostVnd) * periodDays;
    const totalVnd = perOrderVnd + fixedAllocatedVnd + dailyOtherVnd;
    return `
      <div class="shv-fin-cost-preview-title">📐 Dự kiến phân bổ cho kỳ đang xem (${formatNum(periodDays)} ngày · ${formatNum(activeOrders)} đơn hợp lệ)</div>
      <div class="shv-fin-cost-preview-grid">
        <div><span>Theo đơn (đóng gói + xử lý):</span> <strong>${escapeHtml(formatVnd(perOrderVnd))}</strong></div>
        <div><span>Cố định & Ads (${formatNum(periodDays)}/30 tháng):</span> <strong>${escapeHtml(formatVnd(fixedAllocatedVnd))}</strong></div>
        <div><span>Phát sinh (${formatNum(periodDays)} ngày):</span> <strong>${escapeHtml(formatVnd(dailyOtherVnd))}</strong></div>
        <div class="is-total"><span>Tổng chi phí vận hành trừ vào Lãi ƯT:</span> <strong>${escapeHtml(formatVnd(totalVnd))}</strong></div>
      </div>
    `;
  }

  function renderCostSettingsModalBody() {
    const bodyEl = typeof document !== 'undefined' && typeof document.getElementById === 'function'
      ? document.getElementById('r35-cost-settings-modal-body')
      : null;
    if (!bodyEl) return;
    const cm = state.costModal;
    const noticeHtml = cm.saveNotice
      ? `<div class="shv-fin-cost-notice is-success" role="status">${escapeHtml(cm.saveNotice)}</div>`
      : '';
    const errHtml = cm.error
      ? `<div class="shv-fin-cost-notice is-warn" role="alert">⚠️ ${escapeHtml(cm.error)}</div>`
      : '';
    const tabBar = `
      <div class="shv-fin-cost-tabs" role="tablist" aria-label="Phân mục giá vốn và chi phí">
        <button type="button" class="shv-fin-seg-btn ${cm.tab === 'missing-cogs' ? 'is-active' : ''}" data-cost-tab="missing-cogs" onclick="window.OmiHubSalesReport.setCostModalTab('missing-cogs')">📦 Nhập giá vốn SKU</button>
        <button type="button" class="shv-fin-seg-btn ${cm.tab === 'operating-costs' ? 'is-active' : ''}" data-cost-tab="operating-costs" onclick="window.OmiHubSalesReport.setCostModalTab('operating-costs')">🏭 Chi phí vận hành & Ads</button>
      </div>
    `;

    let innerHtml = '';
    if (cm.loading) {
      innerHtml = '<div class="shv-fin-cost-loading">⏳ Đang tải dữ liệu cấu hình từ hệ thống...</div>';
    } else if (cm.tab === 'operating-costs') {
      const d = cm.opDraft || {};
      const val = (k) => String(Number(d[k] || 0));
      innerHtml = `
        <div class="shv-fin-cost-form-grid">
          <div class="r35-form-group shv-fin-cost-field">
            <label class="r35-label" for="r35-op-packaging">📦 Bao bì / đóng gói mỗi đơn (₫/đơn)</label>
            <input id="r35-op-packaging" type="number" min="0" step="500" class="r35-input shv-fin-cost-input" value="${escapeHtml(val('packagingPerOrderVnd'))}" oninput="window.OmiHubSalesReport.setOperatingCostDraft('packagingPerOrderVnd', this.value)" />
          </div>
          <div class="r35-form-group shv-fin-cost-field">
            <label class="r35-label" for="r35-op-handling">🏭 Nhân công xử lý mỗi đơn (₫/đơn)</label>
            <input id="r35-op-handling" type="number" min="0" step="500" class="r35-input shv-fin-cost-input" value="${escapeHtml(val('handlingPerOrderVnd'))}" oninput="window.OmiHubSalesReport.setOperatingCostDraft('handlingPerOrderVnd', this.value)" />
          </div>
          <div class="r35-form-group shv-fin-cost-field">
            <label class="r35-label" for="r35-op-monthly-fixed">🏢 Chi phí cố định / tháng (mặt bằng, điện nước, lương)</label>
            <input id="r35-op-monthly-fixed" type="number" min="0" step="100000" class="r35-input shv-fin-cost-input" value="${escapeHtml(val('monthlyFixedCostVnd'))}" oninput="window.OmiHubSalesReport.setOperatingCostDraft('monthlyFixedCostVnd', this.value)" />
          </div>
          <div class="r35-form-group shv-fin-cost-field">
            <label class="r35-label" for="r35-op-monthly-ads">📣 Ngân sách Ads / Marketing mỗi tháng (₫)</label>
            <input id="r35-op-monthly-ads" type="number" min="0" step="100000" class="r35-input shv-fin-cost-input" value="${escapeHtml(val('monthlyAdsBudgetVnd'))}" oninput="window.OmiHubSalesReport.setOperatingCostDraft('monthlyAdsBudgetVnd', this.value)" />
          </div>
          <div class="r35-form-group shv-fin-cost-field">
            <label class="r35-label" for="r35-op-other-daily">📋 Chi phí phát sinh khác mỗi ngày (₫/ngày)</label>
            <input id="r35-op-other-daily" type="number" min="0" step="10000" class="r35-input shv-fin-cost-input" value="${escapeHtml(val('otherDailyCostVnd'))}" oninput="window.OmiHubSalesReport.setOperatingCostDraft('otherDailyCostVnd', this.value)" />
          </div>
        </div>
        <div id="r35-op-preview" class="shv-fin-cost-preview">${computeOperatingPreviewHtml()}</div>
        <div class="shv-fin-cost-footer">
          <button type="button" class="r35-btn" onclick="window.OmiHubSalesReport.closeCostSettingsModal()">Đóng</button>
          <button type="button" id="r35-btn-save-op-costs" class="r35-btn r35-btn-primary" ${cm.saving ? 'disabled' : ''} onclick="window.OmiHubSalesReport.saveOperatingCostSettings()">
            ${cm.saving ? '⏳ Đang lưu...' : '💾 Lưu chi phí vận hành'}
          </button>
        </div>
      `;
    } else {
      const sum = cm.missingSummary || {
        totalDistinctSkus: 0,
        missingCostSkusCount: 0,
        inInventoryMissingCount: 0,
        unlinkedOrderSkusCount: 0
      };
      const items = Array.isArray(cm.missingItems) ? cm.missingItems : [];
      const cardsHtml = items.length > 0
        ? items.map(it => {
          const sku = String(it.targetSku || '');
          const draftVal = Object.prototype.hasOwnProperty.call(cm.draftSkuCosts, sku)
            ? cm.draftSkuCosts[sku]
            : (it.inventoryExists && Number(it.costPrice) > 0 ? String(it.costPrice) : '');
          const chBadges = (Array.isArray(it.channels) ? it.channels : [])
            .map(ch => `<span class="shv-fin-ch-pill">${escapeHtml(String(ch).toUpperCase())}</span>`)
            .join('');
          const controlHtml = it.inventoryExists
            ? `
              <div class="shv-fin-cost-input-row">
                <label class="shv-fin-mini-label" style="min-width:86px;">Giá vốn (₫/SP):</label>
                <input type="number" min="0" step="1000" class="r35-input shv-fin-cost-input" data-cost-sku="${escapeHtml(sku)}" placeholder="Nhập giá nhập..." value="${escapeHtml(draftVal)}" oninput="window.OmiHubSalesReport.setSkuCostDraft('${escapeHtml(sku).replace(/'/g, '&#39;')}', this.value)" />
              </div>
              ${Number(it.sellingPrice) > 0 ? `<div class="shv-fin-mini-label" style="margin-top:4px;">Giá bán tham chiếu kho: ${escapeHtml(formatVnd(it.sellingPrice))}</div>` : ''}
            `
            : `<div class="shv-fin-cost-unlinked">⚠️ Chưa có / chưa liên kết SKU <code>${escapeHtml(sku)}</code> trong Kho — tạo hoặc khớp SKU tại tab <strong>Tồn kho</strong> trước khi nhập giá vốn.</div>`;
          return `
            <div class="shv-fin-cost-card" data-inventory-exists="${it.inventoryExists ? '1' : '0'}">
              <div class="shv-fin-cost-card-top">
                <div class="shv-fin-order-id-wrap">
                  <code class="shv-fin-order-sn">${escapeHtml(sku)}</code>
                  ${chBadges}
                </div>
                <span class="r35-badge ${it.inventoryExists ? (Number(it.costPrice) > 0 ? 'r35-badge-verified' : 'r35-badge-pending') : 'r35-badge-missing'}">
                  ${escapeHtml(`${formatNum(it.orderCount)} đơn · SL ${formatNum(it.totalQty)}`)}
                </span>
              </div>
              <div class="shv-fin-prod-title">${escapeHtml(it.productName || sku)}</div>
              ${controlHtml}
            </div>
          `;
        }).join('')
        : '<div class="shv-fin-empty-card"><div class="shv-fin-empty-sub">🎉 Tất cả SKU có đơn trong kỳ lọc hiện đều đã có giá vốn, hoặc chưa có đơn phát sinh.</div></div>';

      innerHtml = `
        <div class="shv-fin-cost-toolbar">
          <input type="search" id="r35-cost-sku-search" class="r35-input" style="flex:1;min-width:0;min-height:44px;" placeholder="Tìm mã SKU hoặc tên sản phẩm..." value="${escapeHtml(cm.search)}" oninput="window.OmiHubSalesReport.setCostModalSearch(this.value)" />
          <button type="button" id="r35-cost-toggle-all" class="r35-btn" style="min-height:44px;" onclick="window.OmiHubSalesReport.toggleCostModalIncludeAll()">
            ${cm.includeAll ? '🔎 Chỉ hiện SKU thiếu giá vốn' : '📋 Xem cả SKU đã có giá vốn'}
          </button>
        </div>
        <div class="shv-fin-cov-strip" style="margin-bottom:10px;">
          Có <strong>${formatNum(sum.inInventoryMissingCount)}</strong> SKU kho cần nhập giá vốn · <strong>${formatNum(sum.unlinkedOrderSkusCount)}</strong> SKU đơn chưa liên kết kho (tổng ${formatNum(sum.totalDistinctSkus)} SKU kỳ này)
        </div>
        <div class="shv-fin-cost-list">${cardsHtml}</div>
        <div class="shv-fin-cost-footer">
          <button type="button" class="r35-btn" onclick="window.OmiHubSalesReport.closeCostSettingsModal()">Đóng</button>
          <button type="button" id="r35-btn-save-sku-costs" class="r35-btn r35-btn-primary" ${cm.saving ? 'disabled' : ''} onclick="window.OmiHubSalesReport.saveMissingSkuCosts()">
            ${cm.saving ? '⏳ Đang lưu...' : '💾 Lưu giá vốn SKU'}
          </button>
        </div>
      `;
    }
    bodyEl.innerHTML = `${tabBar}${noticeHtml}${errHtml}${innerHtml}`;
  }

  async function loadCostSettingsTabData() {
    const cm = state.costModal;
    cm.loading = true;
    cm.error = null;
    renderCostSettingsModalBody();
    try {
      if (cm.tab === 'operating-costs') {
        const res = await apiRequest('GET', '/api/v1/analytics/operating-costs');
        if (res.ok && res.json && res.json.data) {
          const d = res.json.data;
          cm.opConfig = d;
          cm.opDraft = {
            packagingPerOrderVnd: Number(d.packagingPerOrderVnd || 0),
            handlingPerOrderVnd: Number(d.handlingPerOrderVnd || 0),
            monthlyFixedCostVnd: Number(d.monthlyFixedCostVnd || 0),
            monthlyAdsBudgetVnd: Number(d.monthlyAdsBudgetVnd || 0),
            otherDailyCostVnd: Number(d.otherDailyCostVnd || 0)
          };
        } else {
          cm.error = formatCostError(res, 'Không tải được cấu hình chi phí vận hành.');
        }
      } else {
        const q = {
          ...buildBaseQuery(),
          limit: 50,
          includeAll: cm.includeAll ? '1' : undefined,
          search: cm.search || undefined
        };
        const res = await apiRequest('GET', '/api/v1/analytics/missing-cogs-skus', { query: q });
        if (res.ok && res.json && res.json.data) {
          const d = res.json.data;
          cm.missingSummary = d.summary || null;
          cm.missingItems = Array.isArray(d.items) ? d.items : [];
        } else {
          cm.error = formatCostError(res, 'Không tải được danh sách SKU thiếu giá vốn.');
        }
      }
    } catch (err) {
      cm.error = err && err.message ? err.message : 'Lỗi kết nối máy chủ.';
    } finally {
      cm.loading = false;
      renderCostSettingsModalBody();
    }
  }

  async function openCostSettingsModal(tab) {
    ensureCostSettingsModal();
    state.costModal.open = true;
    state.costModal.tab = tab === 'operating-costs' ? 'operating-costs' : 'missing-cogs';
    state.costModal.error = null;
    state.costModal.saveNotice = null;
    const modal = typeof document !== 'undefined' && typeof document.getElementById === 'function'
      ? document.getElementById('r35-modal-cost-settings')
      : null;
    if (modal) {
      if (modal.classList && typeof modal.classList.add === 'function') modal.classList.add('open');
      if (modal.style) modal.style.display = 'flex';
    }
    return loadCostSettingsTabData();
  }

  function closeCostSettingsModal() {
    state.costModal.open = false;
    const modal = typeof document !== 'undefined' && typeof document.getElementById === 'function'
      ? document.getElementById('r35-modal-cost-settings')
      : null;
    if (modal) {
      if (modal.classList && typeof modal.classList.remove === 'function') modal.classList.remove('open');
      if (modal.style) modal.style.display = 'none';
    }
  }

  async function setCostModalTab(tab) {
    state.costModal.tab = tab === 'operating-costs' ? 'operating-costs' : 'missing-cogs';
    state.costModal.error = null;
    state.costModal.saveNotice = null;
    return loadCostSettingsTabData();
  }

  let costSearchTimer = null;
  function setCostModalSearch(val) {
    state.costModal.search = String(val || '').trim();
    if (costSearchTimer) clearTimeout(costSearchTimer);
    costSearchTimer = setTimeout(() => {
      if (state.costModal.open && state.costModal.tab === 'missing-cogs') {
        loadCostSettingsTabData();
      }
    }, 220);
  }

  async function toggleCostModalIncludeAll() {
    state.costModal.includeAll = !state.costModal.includeAll;
    return loadCostSettingsTabData();
  }

  function setSkuCostDraft(sku, valueStr) {
    if (!sku) return;
    state.costModal.draftSkuCosts[String(sku)] = String(valueStr ?? '');
  }

  function setOperatingCostDraft(field, valueStr) {
    if (!state.costModal.opDraft) state.costModal.opDraft = {};
    const num = valueStr === '' || valueStr === null || valueStr === undefined ? 0 : Math.max(0, Math.round(Number(valueStr) || 0));
    state.costModal.opDraft[field] = num;
    const previewEl = typeof document !== 'undefined' && typeof document.getElementById === 'function'
      ? document.getElementById('r35-op-preview')
      : null;
    if (previewEl) {
      previewEl.innerHTML = computeOperatingPreviewHtml();
    }
  }

  async function saveMissingSkuCosts(itemsOverride) {
    const cm = state.costModal;
    let payloadItems = [];
    if (Array.isArray(itemsOverride)) {
      payloadItems = itemsOverride.map(it => ({
        sku: String(it.sku || '').trim(),
        costPrice: Math.round(Number(it.costPrice))
      }));
    } else {
      const merged = { ...(cm.draftSkuCosts || {}) };
      if (typeof document !== 'undefined' && typeof document.querySelectorAll === 'function') {
        const inputs = document.querySelectorAll('#r35-cost-settings-modal-body [data-cost-sku]');
        for (const el of inputs) {
          const skuAttr = el.getAttribute ? el.getAttribute('data-cost-sku') : '';
          if (skuAttr && el.value !== undefined) {
            merged[skuAttr] = String(el.value);
          }
        }
      }
      const existingBySku = new Map((cm.missingItems || []).map(it => [String(it.targetSku || ''), it]));
      for (const [sku, rawVal] of Object.entries(merged)) {
        const trimmed = String(rawVal ?? '').trim();
        if (trimmed === '') continue;
        const cp = Number(trimmed);
        if (!Number.isSafeInteger(cp) || cp < 0) {
          cm.error = `Giá vốn SKU ${sku} phải là số nguyên VNĐ >= 0.`;
          renderCostSettingsModalBody();
          return { ok: false, error: cm.error };
        }
        const cur = existingBySku.get(sku);
        if (cur && !cur.inventoryExists) continue;
        if (cur && Number(cur.costPrice || 0) === cp) continue;
        payloadItems.push({ sku, costPrice: cp });
      }
    }

    if (payloadItems.length === 0) {
      cm.error = 'Chưa có SKU nào được nhập hoặc thay đổi giá vốn.';
      renderCostSettingsModalBody();
      return { ok: false, error: cm.error };
    }

    cm.saving = true;
    cm.error = null;
    cm.saveNotice = null;
    renderCostSettingsModalBody();
    try {
      const res = await apiRequest('PUT', '/api/v1/analytics/sku-costs', { body: { items: payloadItems } });
      if (res.ok && res.json && res.json.data) {
        const d = res.json.data;
        for (const it of payloadItems) delete cm.draftSkuCosts[it.sku];
        const skippedCount = Array.isArray(d.skippedNotInInventory) ? d.skippedNotInInventory.length : 0;
        const msg = `✅ Đã cập nhật giá vốn cho ${formatNum(d.updatedCount ?? payloadItems.length)} SKU` + (skippedCount > 0 ? ` (bỏ qua ${skippedCount} SKU chưa có trong kho).` : '.');
        cm.saveNotice = msg;
        notifyToast(msg, 4500);
        await refresh({ force: true });
        await loadCostSettingsTabData();
        return { ok: true, data: d };
      }
      cm.error = formatCostError(res, 'Lưu giá vốn SKU thất bại.');
      renderCostSettingsModalBody();
      return { ok: false, error: cm.error };
    } catch (err) {
      cm.error = err && err.message ? err.message : 'Lỗi kết nối khi lưu giá vốn.';
      renderCostSettingsModalBody();
      return { ok: false, error: cm.error };
    } finally {
      cm.saving = false;
      renderCostSettingsModalBody();
    }
  }

  async function saveOperatingCostSettings(payloadOverride) {
    const cm = state.costModal;
    const readInputNum = (id, fallbackVal) => {
      const el = typeof document !== 'undefined' && typeof document.getElementById === 'function' ? document.getElementById(id) : null;
      const raw = el && el.value !== undefined && String(el.value).trim() !== '' ? Number(String(el.value).trim()) : Number(fallbackVal || 0);
      return Number.isSafeInteger(raw) && raw >= 0 ? raw : NaN;
    };
    const body = payloadOverride && typeof payloadOverride === 'object'
      ? {
          packagingPerOrderVnd: Math.round(Number(payloadOverride.packagingPerOrderVnd ?? 0)),
          handlingPerOrderVnd: Math.round(Number(payloadOverride.handlingPerOrderVnd ?? 0)),
          monthlyFixedCostVnd: Math.round(Number(payloadOverride.monthlyFixedCostVnd ?? 0)),
          monthlyAdsBudgetVnd: Math.round(Number(payloadOverride.monthlyAdsBudgetVnd ?? 0)),
          otherDailyCostVnd: Math.round(Number(payloadOverride.otherDailyCostVnd ?? 0))
        }
      : {
          packagingPerOrderVnd: readInputNum('r35-op-packaging', cm.opDraft?.packagingPerOrderVnd),
          handlingPerOrderVnd: readInputNum('r35-op-handling', cm.opDraft?.handlingPerOrderVnd),
          monthlyFixedCostVnd: readInputNum('r35-op-monthly-fixed', cm.opDraft?.monthlyFixedCostVnd),
          monthlyAdsBudgetVnd: readInputNum('r35-op-monthly-ads', cm.opDraft?.monthlyAdsBudgetVnd),
          otherDailyCostVnd: readInputNum('r35-op-other-daily', cm.opDraft?.otherDailyCostVnd)
        };
    for (const [k, v] of Object.entries(body)) {
      if (!Number.isSafeInteger(v) || v < 0) {
        cm.error = `Trường ${k} phải là số nguyên VNĐ >= 0.`;
        renderCostSettingsModalBody();
        return { ok: false, error: cm.error };
      }
    }
    cm.opDraft = { ...body };
    cm.saving = true;
    cm.error = null;
    cm.saveNotice = null;
    renderCostSettingsModalBody();
    try {
      const res = await apiRequest('PUT', '/api/v1/analytics/operating-costs', { body });
      if (res.ok && res.json && res.json.data) {
        cm.opConfig = res.json.data;
        cm.opDraft = {
          packagingPerOrderVnd: Number(res.json.data.packagingPerOrderVnd || 0),
          handlingPerOrderVnd: Number(res.json.data.handlingPerOrderVnd || 0),
          monthlyFixedCostVnd: Number(res.json.data.monthlyFixedCostVnd || 0),
          monthlyAdsBudgetVnd: Number(res.json.data.monthlyAdsBudgetVnd || 0),
          otherDailyCostVnd: Number(res.json.data.otherDailyCostVnd || 0)
        };
        const msg = '✅ Đã lưu cấu hình chi phí vận hành & Ads — Lợi nhuận đã được cập nhật.';
        cm.saveNotice = msg;
        notifyToast(msg, 4500);
        await refresh({ force: true });
        renderCostSettingsModalBody();
        return { ok: true, data: res.json.data };
      }
      cm.error = formatCostError(res, 'Lưu cấu hình chi phí vận hành thất bại.');
      renderCostSettingsModalBody();
      return { ok: false, error: cm.error };
    } catch (err) {
      cm.error = err && err.message ? err.message : 'Lỗi kết nối khi lưu chi phí vận hành.';
      renderCostSettingsModalBody();
      return { ok: false, error: cm.error };
    } finally {
      cm.saving = false;
      renderCostSettingsModalBody();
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

    container.innerHTML = `<div style="margin-bottom:12px;font-size:12px;color:#64748b;">Kiểm tra lúc: <strong>${escapeHtml(checkedAt)}</strong> (${escapeHtml(probeStr)})</div>${shopsHtml}`;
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
      const label = skippedTestShops.map(s => `${s.shopName || s.shopId} (${String(s.channel || '').toUpperCase()})`).join(', ');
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
      let totalEstimated = 0;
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
            includePendingEstimates: true,
            ...(cursor ? { cursor } : {}),
          };

          const res = await apiRequest('POST', '/api/v1/analytics/sync-finance', { body });
          if (res.ok && res.json && res.json.data) {
            const d = res.json.data;
            totalSynced += Number(d.syncedCount ?? 0);
            totalReplayed += Number(d.replayedCount ?? 0);
            totalSkippedAlreadySettled += Number(d.skippedAlreadySettledCount ?? 0);
            totalObservations += Number(d.observationCount ?? 0);
            totalEstimated += Number(d.estimatedSyncedCount ?? 0);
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
        const estSuffix = totalEstimated > 0 ? `, +${totalEstimated} ước tính` : '';
        const moreSuffix = hadMoreLeft ? ' — bấm lại để chạy tiếp các đơn cũ hơn.' : '.';
        const obsSuffix = totalObservations > 0 ? `, ${totalObservations} thanh toán KH` : '';
        const okMsg = `✅ Đồng bộ xong: +${totalSynced} mới, ${totalReplayed} phát lại${obsSuffix}${estSuffix}${skipSuffix}${testSkipNote}${moreSuffix}`;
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
      state.filterSheetOpen = false;
      await refresh({ force: true });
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
      let totalEstimated = 0;
      let hadReauth = false;
      let hadTimeout = false;
      let errorMsg = '';

      for (const target of targetShops) {
        const enqRes = await apiRequest('POST', '/api/v1/channels/tiktok/bridge/commands', {
          body: {
            shopId: target.shopId,
            type: 'SYNC_FINANCE',
            limit: 50,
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
        totalEstimated += Number(r.estimatedSyncedCount ?? 0);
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
        const estSuffix = totalEstimated > 0 ? ` (+${totalEstimated} ước tính)` : '';
        const okMsg = `✅ TikTok: +${totalSynced} sự kiện mới, ${totalSettled} đơn đã quyết toán, ${totalReplayed} đã khớp trước đó.${estSuffix}`;
        setSyncStatusBanner('success', okMsg);
        notifyToast(okMsg, 6000);
      }
      state.filterSheetOpen = false;
      await refresh({ force: true });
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
    return !hash || hash === '#' || hash === '#sales' || hash === '#view-sales-statistics' || hash === '#sales-statistics';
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
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('resize', () => {
        if (resizeTimer) clearTimeout(resizeTimer);
        resizeTimer = setTimeout(() => {
          const nextMode = isMobileViewport() ? 'mobile' : 'desktop';
          if (nextMode !== lastRenderedMode) {
            renderView();
            refresh();
          }
        }, 120);
      });
    }
  }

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
    setMobileSection,
    setDesktopBottomTab,
    toggleFilterSheet,
    loadOrderSettlements,
    setOrderSearch,
    openFinanceAuthorityPanel,
    closeFinanceAuthorityModal,
    openCostSettingsModal,
    closeCostSettingsModal,
    setCostModalTab,
    setCostModalSearch,
    toggleCostModalIncludeAll,
    setSkuCostDraft,
    setOperatingCostDraft,
    saveMissingSkuCosts,
    saveOperatingCostSettings,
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
