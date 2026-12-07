/**
 * =========================================================================
 * OMIHUB ERP — TIKTOK CHROME SELLER CENTER BRIDGE UI (R35 -> R39)
 * File: analytics/apps/fe/js/channels/tiktok-chrome-connect.js
 * Canonical shopId binding (no hardcoded shopB / no credential storage)
 * Separate status lanes: Seller Center Browser Session vs Official Partner API
 * =========================================================================
 */
(function (window) {
  'use strict';

  const OFFICIAL_SELLER_CENTER_URL = 'https://seller-vn.tiktok.com';
  const PROVIDER_LABEL = 'TikTok Shop — Seller Center';
  const DEFAULT_LOCAL_BRIDGE_BASE = 'http://127.0.0.1:19510';
  const DEFAULT_POLL_SCHEDULE_MS = [400, 700, 1000, 1500, 2000, 3000];
  const MAX_ONE_CLICK_WAIT_MS = 330000;

  const state = {
    shopId: null,
    tiktokShops: [],
    statusesByShopId: {},
    bridgeData: null,
    authenticated: false,
    authExplicitlyDenied: false,
    loading: false,
    _loaded: false,
    _listedAllLoaded: false,
    _launchNoticeByShopId: {},
    _progressByShopId: {},
    _inFlightByShopId: {},
    _catalogSyncInFlightByShopId: {},
    _catalogSyncByShopId: {},
    _remoteCmdInFlightByShopId: {},
    _localBridgeOnline: null,
    _localBridgeMeta: null,
    _pendingCsvText: null,
    _lastErrorMessage: null,
    csvOrders: [],
  };

  function getLocalBridgeBase() {
    const raw = (typeof window !== 'undefined' && window.__OMIHUB_TIKTOK_LOCAL_BRIDGE_BASE__) || DEFAULT_LOCAL_BRIDGE_BASE;
    return String(raw).replace(/\/+$/, '');
  }

  function getPollScheduleMs() {
    if (typeof window !== 'undefined' && window.__OMIHUB_TIKTOK_POLL_MS__ !== undefined) {
      const custom = window.__OMIHUB_TIKTOK_POLL_MS__;
      if (Array.isArray(custom) && custom.length > 0) return custom;
      const n = Number(custom);
      if (Number.isFinite(n) && n >= 20) return [n];
    }
    return DEFAULT_POLL_SCHEDULE_MS;
  }

  function delayMs(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  async function localLauncherRequest(method, path, body, timeoutMs) {
    if (isMobileIos()) {
      return { reachable: false, status: 0, ok: false, mobileBlocked: true, json: {} };
    }
    const url = `${getLocalBridgeBase()}${path}`;
    const opts = {
      method: method,
      mode: 'cors',
      credentials: 'omit',
      headers: method === 'POST' ? { 'Content-Type': 'application/json' } : {},
    };
    if (body !== undefined && method !== 'GET') {
      opts.body = typeof body === 'string' ? body : JSON.stringify(body);
    }
    let timer = null;
    try {
      if (typeof AbortController === 'function') {
        const ctrl = new AbortController();
        opts.signal = ctrl.signal;
        timer = setTimeout(() => ctrl.abort(), timeoutMs || 4000);
      }
      const res = await fetch(url, opts);
      const json = await res.json().catch(() => ({}));
      return {
        reachable: true,
        status: res.status,
        ok: Boolean(res.ok && json && json.ok !== false && json.success !== false),
        json: json,
      };
    } catch (_) {
      return { reachable: false, status: 0, ok: false, json: {} };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async function probeLocalBridge(timeoutMs) {
    if (isMobileIos()) {
      state._localBridgeOnline = false;
      return false;
    }
    const res = await localLauncherRequest('GET', '/health', undefined, timeoutMs || 650);
    if (res.reachable && res.ok && res.json && res.json.data) {
      state._localBridgeOnline = true;
      state._localBridgeMeta = res.json.data;
      return true;
    }
    state._localBridgeOnline = false;
    state._localBridgeMeta = null;
    return false;
  }

  function setProgressState(shopId, tone, phase, message) {
    if (!shopId) return;
    state._progressByShopId[shopId] = { tone: tone || 'info', phase: phase || '', message: message || '' };
    renderCard();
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

  function isMobileIos() {
    const ua = navigator.userAgent || '';
    return window.innerWidth <= 768 || /(iPhone|iPad|iPod|Android|Mobile)/i.test(ua);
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

  function hasStaffSession() {
    if (state.authenticated === true) return true;
    if (state.authExplicitlyDenied) return false;
    return Boolean(getAuthToken());
  }

  function notifyToast(message) {
    if (typeof window.showToast === 'function') {
      window.showToast(message);
    }
  }

  function normalizeShopRecord(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const channel = String(raw.channel || '').trim().toLowerCase();
    if (channel !== 'tiktok') return null;
    const shopId = String(raw.shopId || raw.shop_id || '').trim();
    if (!shopId) return null;
    const name = String(raw.name || raw.shop_name || shopId).trim();
    const authStatus = String(raw.auth_status || raw.authStatus || 'UNVERIFIED').trim();
    const appCategory = String(raw.appCategory || raw.app_category || '').trim().toLowerCase();
    const tokenExpireAt = raw.token_expire_at ?? raw.tokenExpireAt ?? null;
    const partnerId = String(raw.partnerId || raw.partner_id || '').trim();
    const hasPartnerApp = Boolean(partnerId);
    const hasValidToken = Boolean(tokenExpireAt && Number(tokenExpireAt) > Date.now());
    const officialPartnerApiAuthorized = Boolean(
      appCategory === 'official_partner' && hasPartnerApp && authStatus === 'ACTIVE' && hasValidToken
    );
    return {
      id: String(raw.id || '').trim(),
      shopId,
      name,
      channel: 'tiktok',
      authStatus,
      appCategory,
      tokenExpireAt,
      officialPartnerApiAuthorized,
    };
  }

  function getSelectedShopRecord() {
    if (!state.shopId) return null;
    return state.tiktokShops.find((s) => s.shopId === state.shopId) || null;
  }

  function syncActiveBridgeDataFromMap() {
    if (!state.shopId) {
      state.bridgeData = null;
      return;
    }
    state.bridgeData = Object.prototype.hasOwnProperty.call(state.statusesByShopId, state.shopId)
      ? state.statusesByShopId[state.shopId]
      : null;
  }

  async function apiRequest(method, path, options) {
    const opts = options || {};
    if (window.omihubLiveApi && typeof window.omihubLiveApi.request === 'function') {
      return window.omihubLiveApi.request(method, path, opts);
    }
    const base = window.__OMIHUB_API_BASE__ || '';
    const url = `${base}${path}`;
    const headers = Object.assign(
      {
        'Content-Type': 'application/json',
      },
      opts.headers || {}
    );
    const token = getAuthToken();
    if (token && !headers.Authorization) {
      headers.Authorization = `Bearer ${token}`;
    }

    const init = {
      method: method,
      headers: headers,
    };
    if (opts.body !== undefined) {
      init.body = typeof opts.body === 'string' ? opts.body : JSON.stringify(opts.body);
    }

    const res = await fetch(url, init);
    const json = await res.json().catch(() => ({}));
    return { status: res.status, ok: res.ok && json && json.success !== false, json: json };
  }

  function ensureMount() {
    let mount = document.getElementById('tiktok-chrome-connect-mount');
    if (mount) return mount;
    const viewShop = document.getElementById('view-shop-list');
    if (!viewShop) return null;
    mount = document.createElement('div');
    mount.id = 'tiktok-chrome-connect-mount';
    mount.className = 'r35-module-root';
    viewShop.insertBefore(mount, viewShop.firstChild);
    return mount;
  }

  function resolveProviderConnectionState(status, data) {
    if (
      status === 'REAUTH_REQUIRED' ||
      status === 'SESSION_EXPIRED' ||
      status === 'PAUSED_PC_OFFLINE' ||
      status === 'SYNC_ERROR' ||
      status === 'DISCONNECTED'
    ) {
      return 'BLOCKED';
    }
    if (status === 'SYNCING_READ_ONLY') {
      return 'SYNCING';
    }
    if (status === 'CONNECTED_VERIFIED') {
      const hasSyncedOrders = Boolean(data && data.lastSuccessAt && Number(data.lastSyncOrdersCount || 0) > 0);
      return hasSyncedOrders ? 'CONNECTED' : 'VERIFIED';
    }
    return 'PENDING_SESSION';
  }

  function getProviderStatePill(providerState) {
    switch (providerState) {
      case 'CONNECTED':
        return '<span class="r35-badge r35-badge-verified" data-provider-connection-state="CONNECTED">Đã kết nối</span>';
      case 'VERIFIED':
        return '<span class="r35-badge r35-badge-verified" data-provider-connection-state="VERIFIED">Đã xác minh</span>';
      case 'SYNCING':
        return '<span class="r35-badge r35-badge-verified" data-provider-connection-state="SYNCING">Đang đồng bộ</span>';
      case 'BLOCKED':
        return '<span class="r35-badge r35-badge-missing" data-provider-connection-state="BLOCKED">Cần đăng nhập lại</span>';
      default:
        return '<span class="r35-badge r35-badge-warn" data-provider-connection-state="PENDING_SESSION">Chờ đăng nhập</span>';
    }
  }

  function getStatusBadge(status, data) {
    const hasSyncedOrders = Boolean(data && data.lastSuccessAt);
    const syncedCount = Number((data && data.lastSyncOrdersCount) || 0);
    switch (status) {
      case 'CONNECTED_VERIFIED':
        if (hasSyncedOrders && syncedCount > 0) {
          return `<span class="r35-badge r35-badge-verified">Phiên Seller Center đã xác minh (Đã nhận ${syncedCount} đơn)</span>`;
        }
        if (hasSyncedOrders) {
          return '<span class="r35-badge r35-badge-verified">Phiên Seller Center đã xác minh (Đã nhận đơn từ Seller Center)</span>';
        }
        return '<span class="r35-badge r35-badge-verified">Phiên Seller Center đã xác minh</span>';
      case 'MANUAL_LOGIN_REPORTED_UNVERIFIED':
        if (hasSyncedOrders) {
          return '<span class="r35-badge r35-badge-warn">Đang chờ xác minh phiên TikTok (Đã nhận dữ liệu tạm thời)</span>';
        }
        return '<span class="r35-badge r35-badge-warn">Đang chờ xác minh phiên TikTok — chưa thể đồng bộ tự động</span>';
      case 'COLLECTOR_HEARTBEAT_ONLY':
        return '<span class="r35-badge r35-badge-warn">Máy tính có tín hiệu nhưng chưa xác minh Seller Center</span>';
      case 'WAITING_USER_LOGIN':
        return '<span class="r35-badge r35-badge-warn">Đã mở Seller Center — chờ chủ shop tự đăng nhập</span>';
      case 'SYNCING_READ_ONLY':
        return '<span class="r35-badge r35-badge-verified">Đang đọc dữ liệu chỉ đọc</span>';
      case 'PAUSED_PC_OFFLINE':
        return '<span class="r35-badge r35-badge-warn">Máy tính offline (Chờ kết nối Chrome Seller Center)</span>';
      case 'REAUTH_REQUIRED':
        return '<span class="r35-badge r35-badge-missing">Cần đăng nhập lại trên Seller Center</span>';
      case 'SESSION_EXPIRED':
        return '<span class="r35-badge r35-badge-missing">Phiên Seller Center đã hết hạn</span>';
      case 'SYNC_STALE':
        return '<span class="r35-badge r35-badge-warn">Đồng bộ chậm (&gt;24h)</span>';
      case 'SYNC_ERROR':
        return '<span class="r35-badge r35-badge-missing">✕ Lỗi đồng bộ</span>';
      case 'DISCONNECTED':
        return '<span class="r35-badge">Đã ngắt kết nối Seller Center</span>';
      default:
        return '<span class="r35-badge">Chưa đăng nhập Seller Center</span>';
    }
  }

  function getRowStatusText(status, data) {
    const providerState = resolveProviderConnectionState(status, data);
    const hasSyncedOrders = Boolean(data && data.lastSuccessAt && Number(data.lastSyncOrdersCount || 0) > 0);
    switch (status) {
      case 'CONNECTED_VERIFIED':
        return hasSyncedOrders
          ? `${PROVIDER_LABEL} · Đã xác minh & có đơn`
          : `${PROVIDER_LABEL} · Phiên đã xác minh`;
      case 'MANUAL_LOGIN_REPORTED_UNVERIFIED':
        return `${PROVIDER_LABEL} · Đang chờ xác minh phiên TikTok`;
      case 'COLLECTOR_HEARTBEAT_ONLY':
        return `${PROVIDER_LABEL} · PC có tín hiệu — chưa xác minh`;
      case 'WAITING_USER_LOGIN':
        return `${PROVIDER_LABEL} · Đã mở Seller Center`;
      case 'SYNCING_READ_ONLY':
        return `${PROVIDER_LABEL} · Đang đồng bộ dữ liệu`;
      case 'PAUSED_PC_OFFLINE':
        return `${PROVIDER_LABEL} · Máy tính đang tắt`;
      case 'REAUTH_REQUIRED':
        return `${PROVIDER_LABEL} · Cần đăng nhập lại`;
      case 'SESSION_EXPIRED':
        return `${PROVIDER_LABEL} · Phiên đã hết hạn`;
      case 'SYNC_STALE':
        return `${PROVIDER_LABEL} · Chưa đồng bộ hơn 24 giờ`;
      case 'SYNC_ERROR':
        return `${PROVIDER_LABEL} · Lỗi đồng bộ`;
      case 'DISCONNECTED':
        return `${PROVIDER_LABEL} · Đã ngắt kết nối`;
      default:
        return `${PROVIDER_LABEL} · Chưa đăng nhập`;
    }
  }

  function resolveMainBadgeStyle(eff) {
    if (eff === 'CONNECTED_VERIFIED' || eff === 'SYNCING_READ_ONLY') {
      return {
        cls: 'status-badge success',
        html: eff === 'SYNCING_READ_ONLY'
          ? '<span class="dot-live"></span> Đang đồng bộ'
          : '<span class="dot-live"></span> Đã kết nối',
        css: 'background:#ecfdf5; color:#15803d; border:1px solid #a7f3d0; padding:2px 8px; border-radius:4px; font-size:11px; font-weight:600;',
        expiryText: 'Phiên Chrome',
        expiryStyle: 'font-size:11px; font-weight:600; color:#15803d; background:#ecfdf5; border:1px solid #a7f3d0; padding:2px 8px; border-radius:4px;',
      };
    }
    if (eff === 'REAUTH_REQUIRED' || eff === 'SESSION_EXPIRED' || eff === 'SYNC_ERROR') {
      return {
        cls: 'status-badge danger',
        html: 'Cần đăng nhập lại',
        css: 'background:#fef2f2; color:#b91c1c; border:1px solid #fecaca; padding:2px 8px; border-radius:4px; font-size:11px; font-weight:600;',
        expiryText: 'Hết hạn phiên',
        expiryStyle: 'font-size:11px; font-weight:600; color:#b91c1c; background:#fef2f2; border:1px solid #fecaca; padding:2px 8px; border-radius:4px;',
      };
    }
    if (eff === 'DISCONNECTED') {
      return {
        cls: 'status-badge warning',
        html: 'Đã ngắt kết nối',
        css: 'background:#f1f5f9; color:#475569; border:1px solid #cbd5e1; padding:2px 8px; border-radius:4px; font-size:11px; font-weight:600;',
        expiryText: 'Chưa kết nối',
        expiryStyle: 'font-size:11px; font-weight:600; color:#64748b; background:#f8fafc; border:1px solid #e2e8f0; padding:2px 8px; border-radius:4px;',
      };
    }
    return {
      cls: 'status-badge warning',
      html: eff === 'WAITING_USER_LOGIN' || eff === 'MANUAL_LOGIN_REPORTED_UNVERIFIED' ? 'Chờ xác minh' : 'Chưa kết nối',
      css: 'background:#fef3c7; color:#b45309; border:1px solid #fde68a; padding:2px 8px; border-radius:4px; font-size:11px; font-weight:600;',
      expiryText: 'Phiên Chrome',
      expiryStyle: 'font-size:11px; font-weight:600; color:#1d4ed8; background:#eff6ff; border:1px solid #bfdbfe; padding:2px 8px; border-radius:4px;',
    };
  }

  function getOfficialApiBadge() {
    return '';
  }

  function updateShopTableTikTokBadges() {
    const tbody = document.getElementById('shop-table-tbody');
    if (tbody) {
      const rows = tbody.querySelectorAll('tr[data-shoptype="tiktok"]');
      rows.forEach((tr) => {
        if (typeof tr.querySelectorAll === 'function') {
          tr.querySelectorAll('.btn-api-tiktok-csv, .btn-api-add-app').forEach((btn) => {
            btn.style.display = 'none';
            btn.setAttribute('aria-hidden', 'true');
            btn.tabIndex = -1;
          });
        }
        const canonicalId = (tr.getAttribute('data-canonical-shopid') || '').trim();
        const isSelected = Boolean(state.shopId && canonicalId && canonicalId === state.shopId);
        tr.style.outline = isSelected ? '2px solid #0f172a' : '';
        tr.style.background = isSelected ? '#f8fafc' : '';
        const badgeEl = tr.querySelector('.tt-row-bridge-status[data-tt-bridge-shop]');
        if (!badgeEl) return;
        if (!canonicalId) {
          badgeEl.textContent = 'Thiếu Shop ID chuẩn';
          return;
        }
        const data = Object.prototype.hasOwnProperty.call(state.statusesByShopId, canonicalId)
          ? state.statusesByShopId[canonicalId]
          : null;
        const eff = data ? (data.effectiveStatus || data.storedStatus || data.status || 'NOT_CONNECTED') : 'NOT_CONNECTED';
        badgeEl.textContent = getRowStatusText(eff, data);
        const mainInfo = resolveMainBadgeStyle(eff);
        const mainBadge = tr.querySelector('td:nth-child(5) .status-badge');
        if (mainBadge) {
          mainBadge.className = mainInfo.cls;
          mainBadge.setAttribute('style', mainInfo.css);
          mainBadge.innerHTML = mainInfo.html;
        }
        const expCell = tr.querySelector('td:nth-child(8) span');
        if (expCell) {
          expCell.setAttribute('style', mainInfo.expiryStyle);
          expCell.textContent = mainInfo.expiryText;
        }
      });
    }
    const mobHost = document.getElementById('shv-shops-mobile-cards');
    if (mobHost) {
      mobHost.querySelectorAll('.shv-shop-mob-card[data-shoptype="tiktok"]').forEach((card) => {
        const sub = card.querySelector('.shv-mob-card-sub');
        const m = sub && sub.textContent ? sub.textContent.match(/ID:\s*(\S+)/) : null;
        const canonicalId = m ? m[1] : '';
        if (!canonicalId || canonicalId === '-') return;
        const data = Object.prototype.hasOwnProperty.call(state.statusesByShopId, canonicalId)
          ? state.statusesByShopId[canonicalId]
          : null;
        const eff = data ? (data.effectiveStatus || data.storedStatus || data.status || 'NOT_CONNECTED') : 'NOT_CONNECTED';
        const mainInfo = resolveMainBadgeStyle(eff);
        const mobBadge = card.querySelector('.status-badge');
        if (mobBadge) {
          mobBadge.className = mainInfo.cls;
          mobBadge.setAttribute('style', mainInfo.css);
          mobBadge.innerHTML = mainInfo.html;
        }
        const mobExp = card.querySelector('[data-tt-mob-expiry]');
        if (mobExp) {
          mobExp.textContent = mainInfo.expiryText;
        }
      });
    }
  }

  function buildLaunchNoticeHtml(shopId, launchPayload) {
    const spec = (launchPayload && (launchPayload.launchSpec || launchPayload)) || {};
    const chromeArgs = Array.isArray(spec.chromeArgs) ? spec.chromeArgs : [];
    const argsText = escapeHtml(chromeArgs.join(' '));
    const profileKeyText = escapeHtml((launchPayload && launchPayload.profileKey) || spec.profileKey || '');
    const safeShopArg = escapeHtml(shopId || '');
    return `
      <strong>Hướng dẫn đăng nhập TikTok Shop qua Seller Center chính thức:</strong><br/>
      1. Trình duyệt web & Cloudflare Worker <strong>không tự khởi chạy Chrome cá nhân</strong> và OmiHub <strong>không thu thập mật khẩu / cookie / OTP</strong>.<br/>
      2. Tự nhập tài khoản/mật khẩu + CAPTCHA/2FA trực tiếp trên <a href="${OFFICIAL_SELLER_CENTER_URL}" target="_blank" rel="noopener noreferrer"><strong>${OFFICIAL_SELLER_CENTER_URL}</strong></a> bằng profile Chrome cô lập${profileKeyText ? ` (<code>${profileKeyText}</code>)` : ''}:<br/>
      <pre style="background:#0f172a;color:#f8fafc;padding:8px;border-radius:4px;overflow-x:auto;margin:6px 0;">google-chrome / chrome.exe ${argsText}</pre>
      3. Sau khi đăng nhập xong trên Chrome, xác minh phiên và đồng bộ đơn tự động qua <strong>${PROVIDER_LABEL}</strong>:<br/>
      <div style="margin:6px 0;padding:8px;background:#f8fafc;border:1px solid #cbd5e1;border-radius:4px;color:#0f172a;">
        Shop ID đang kết nối: <code>${safeShopArg}</code> · Trạng thái mục tiêu: <code>VERIFIED</code> → <code>CONNECTED</code>.
      </div>
      <em>Lưu ý: Trạng thái chờ chủ shop đăng nhập / đang chờ xác minh phiên TikTok chưa phải xác minh phiên thành công. Hệ thống chỉ đồng bộ trực tiếp qua Seller Center, không dùng Partner API OAuth và không nhập CSV thủ công.</em>
    `;
  }

  function getProgressBannerHtml(shopId) {
    const progress = shopId && state._progressByShopId[shopId];
    if (!progress || !progress.message) return '';
    const palette = {
      ok: { bg: '#ecfdf5', fg: '#065f46', bd: '#a7f3d0' },
      warn: { bg: '#fffbeb', fg: '#92400e', bd: '#fde68a' },
      error: { bg: '#fef2f2', fg: '#991b1b', bd: '#fecaca' },
      info: { bg: '#eff6ff', fg: '#1e40af', bd: '#bfdbfe' },
    }[progress.tone] || { bg: '#eff6ff', fg: '#1e40af', bd: '#bfdbfe' };
    return `
      <div id="r35-one-click-progress" data-one-click-phase="${escapeHtml(progress.phase || '')}" style="margin-top:10px;padding:10px 12px;border-radius:8px;font-size:12.5px;line-height:1.45;background:${palette.bg};color:${palette.fg};border:1px solid ${palette.bd};font-weight:600;">
        ${escapeHtml(progress.message)}
      </div>
    `;
  }

  function renderCard() {
    const root = ensureMount();
    if (!root) return;

    if (!hasStaffSession() && !state.shopId) {
      root.innerHTML = `
        <div class="r35-card" style="border-left:4px solid #64748b;">
          <div class="r35-header-bar">
            <div>
              <h3 style="margin:0;font-size:16px;color:#0f172a;">${PROVIDER_LABEL}</h3>
              <div style="font-size:12.5px;color:#64748b;margin-top:4px;">
                Vui lòng đăng nhập tài khoản nhân viên / Chủ sở hữu OmiHub để xem đúng Shop ID TikTok và thực hiện kết nối Seller Center chính thức.
              </div>
            </div>
            <button type="button" id="r35-btn-bridge-staff-login" class="r35-btn r35-btn-primary" onclick="window.openOmihubStaffLoginModal && window.openOmihubStaffLoginModal()">
              Đăng nhập OmiHub để thao tác
            </button>
          </div>
        </div>
      `;
      updateShopTableTikTokBadges();
      return;
    }

    if (!state.shopId && state.tiktokShops.length === 0) {
      root.innerHTML = `
        <div class="r35-card" style="border-left:4px solid #0f172a;">
          <div class="r35-header-bar">
            <div>
              <h3 style="margin:0;font-size:16px;color:#0f172a;">${PROVIDER_LABEL}</h3>
              <div style="font-size:12.5px;color:#64748b;margin-top:4px;">
                Chưa có gian hàng TikTok Shop nào được phân quyền trong danh sách shop hiện tại.
              </div>
            </div>
          </div>
        </div>
      `;
      updateShopTableTikTokBadges();
      return;
    }

    const activeShop = getSelectedShopRecord();
    const data = state.bridgeData || {
      shopId: state.shopId,
      storedStatus: 'NOT_CONNECTED',
      effectiveStatus: 'NOT_CONNECTED',
      sessionVerified: false,
      dataSynced: false,
      hasSyncedData: false,
      sourceMode: 'TIKTOK_SELLER_CENTER_PRIVATE_ENDPOINT',
      profileKey: 'Chưa khởi tạo',
      maskedAccountIdentity: null,
      lastHeartbeatAt: null,
      lastSuccessAt: null,
      lastSyncOrdersCount: 0,
      lastError: state._lastErrorMessage,
    };

    const isIos = isMobileIos();
    const status = data.effectiveStatus || data.storedStatus || data.status || 'NOT_CONNECTED';
    const providerState = resolveProviderConnectionState(status, data);
    const sessionVerified = typeof data.sessionVerified === 'boolean'
      ? data.sessionVerified
      : (status === 'CONNECTED_VERIFIED' || status === 'SYNCING_READ_ONLY');
    const syncedCount = Number(data.lastSyncOrdersCount || 0);
    const hasPriorSynced = Boolean(data.lastSuccessAt && syncedCount > 0);
    const dataSynced = typeof data.dataSynced === 'boolean'
      ? data.dataSynced
      : Boolean(sessionVerified && hasPriorSynced);
    const isBusy = Boolean(state.shopId && state._inFlightByShopId[state.shopId]);
    const noticeHtml = state._launchNoticeByShopId[state.shopId] || '';
    const progressBannerHtml = getProgressBannerHtml(state.shopId);

    const sessionLaneBadgeHtml = sessionVerified
      ? '<span id="r35-session-verified-badge" class="r35-badge r35-badge-verified" data-session-verified="true">Phiên đã xác minh</span>'
      : status === 'WAITING_USER_LOGIN' || status === 'MANUAL_LOGIN_REPORTED_UNVERIFIED' || status === 'COLLECTOR_HEARTBEAT_ONLY'
        ? '<span id="r35-session-verified-badge" class="r35-badge r35-badge-warn" data-session-verified="false">Chưa xác minh phiên</span>'
        : status === 'REAUTH_REQUIRED' || status === 'SESSION_EXPIRED' || status === 'SYNC_ERROR'
          ? '<span id="r35-session-verified-badge" class="r35-badge r35-badge-missing" data-session-verified="false">Cần đăng nhập lại</span>'
          : '<span id="r35-session-verified-badge" class="r35-badge" data-session-verified="false">Chưa đăng nhập</span>';

    const dataLaneBadgeHtml = dataSynced
      ? `<span id="r35-data-synced-badge" class="r35-badge r35-badge-verified" data-data-synced="true">Đã đồng bộ (${syncedCount} đơn)</span>`
      : sessionVerified
        ? '<span id="r35-data-synced-badge" class="r35-badge r35-badge-warn" data-data-synced="false">Đã xác minh — chưa đồng bộ</span>'
        : hasPriorSynced
          ? `<span id="r35-data-synced-badge" class="r35-badge r35-badge-warn" data-data-synced="false" data-has-synced-data="true">Giữ nguyên ${syncedCount} đơn gần nhất</span>`
          : '<span id="r35-data-synced-badge" class="r35-badge" data-data-synced="false">Chưa đồng bộ</span>';

    const primaryBtnText = isBusy
      ? 'Đang mở Chrome & đồng bộ...'
      : status === 'CONNECTED_VERIFIED'
        ? 'Mở lại Chrome & đồng bộ ngay'
        : status === 'REAUTH_REQUIRED' || status === 'SESSION_EXPIRED' || status === 'SYNC_ERROR'
          ? 'Đăng nhập lại TikTok Shop'
          : 'Đăng nhập TikTok Shop';

    const shopOptionsHtml = state.tiktokShops.length > 1
      ? `
        <div style="margin-top:8px;display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          <label for="r35-tiktok-shop-selector" style="font-size:12px;font-weight:600;color:#334155;">Chọn gian hàng TikTok:</label>
          <select id="r35-tiktok-shop-selector" class="select-input" style="min-width:220px;height:34px;font-size:12.5px;" onchange="window.OmiHubTikTokBridge.selectShop(this.value)">
            ${state.tiktokShops.map((s) => `<option value="${escapeHtml(s.shopId)}"${s.shopId === state.shopId ? ' selected' : ''}>${escapeHtml(s.name)} (${escapeHtml(s.shopId)})</option>`).join('')}
          </select>
        </div>
      `
      : '';

    const hasDesktopHeartbeat = Boolean(data.lastHeartbeatAt);
    const heartbeatTimeText = data.lastHeartbeatAt
      ? new Date(data.lastHeartbeatAt).toLocaleString('vi-VN')
      : 'Chưa có tín hiệu từ máy tính';
    const offlineWarning =
      !hasDesktopHeartbeat ||
      status === 'PAUSED_PC_OFFLINE' ||
      status === 'NOT_CONNECTED' ||
      status === 'WAITING_USER_LOGIN' ||
      status === 'MANUAL_LOGIN_REPORTED_UNVERIFIED' ||
      status === 'REAUTH_REQUIRED' ||
      status === 'SESSION_EXPIRED' ||
      status === 'DISCONNECTED';

    root.innerHTML = `
      <div class="r35-card" id="r35-tiktok-bridge-card" data-selected-shopid="${escapeHtml(state.shopId)}" data-provider-state="${escapeHtml(providerState)}" data-session-verified="${sessionVerified ? 'true' : 'false'}" data-data-synced="${dataSynced ? 'true' : 'false'}" style="border-left:4px solid #0f172a;scroll-margin-top:88px;">
        <div class="r35-header-bar">
          <div>
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
              <h3 style="margin:0;font-size:16px;color:#0f172a;">${PROVIDER_LABEL}${activeShop ? ` — ${escapeHtml(activeShop.name)}` : ''}</h3>
              ${getProviderStatePill(providerState)}
              ${getStatusBadge(status, data)}
            </div>
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:6px;">
              <span style="font-size:12px;color:#475569;">Shop ID chuẩn: <code id="r35-bridge-active-shop-id">${escapeHtml(state.shopId)}</code></span>
              <span style="font-size:12px;color:#64748b;">· Một chạm tự mở hồ sơ Chrome riêng, tự xác minh shop &amp; đồng bộ chỉ đọc từ ${OFFICIAL_SELLER_CENTER_URL}</span>
            </div>
            ${shopOptionsHtml}
          </div>
        </div>

        <div style="display:grid;grid-template-columns:repeat(auto-fit, minmax(190px, 1fr));gap:12px;margin:14px 0;background:#f8fafc;padding:12px;border-radius:8px;">
          <div>
            <div style="font-size:11.5px;color:#64748b;margin-bottom:4px;">Phiên Seller Center</div>
            <div>${sessionLaneBadgeHtml}</div>
          </div>
          <div>
            <div style="font-size:11.5px;color:#64748b;margin-bottom:4px;">Đồng bộ dữ liệu</div>
            <div>${dataLaneBadgeHtml}</div>
          </div>
          <div>
            <div style="font-size:11.5px;color:#64748b;">Tài khoản Seller Center (đã ẩn danh)</div>
            <div style="font-weight:600;font-size:13px;color:#0f172a;">${escapeHtml(data.maskedAccountIdentity || 'Chưa nhận diện')}</div>
          </div>
          <div>
            <div style="font-size:11.5px;color:#64748b;">Tín hiệu kiểm tra gần nhất</div>
            <div id="r35-bridge-last-heartbeat" style="font-weight:600;font-size:13px;color:#0f172a;">${escapeHtml(heartbeatTimeText)}</div>
          </div>
          <div>
            <div style="font-size:11.5px;color:#64748b;">Lần nhận đơn thành công gần nhất</div>
            <div style="font-weight:600;font-size:13px;color:#0f172a;">${data.lastSuccessAt ? new Date(data.lastSuccessAt).toLocaleString('vi-VN') : 'Chưa đồng bộ đơn'} (${syncedCount} đơn)</div>
          </div>
          ${(data.lastError || state._lastErrorMessage) ? `
            <div style="grid-column:1/-1;color:#dc2626;font-size:12px;">
              Lưu ý: ${escapeHtml(data.lastError || state._lastErrorMessage)}
            </div>
          ` : ''}
        </div>

        ${progressBannerHtml}

        <div class="r35-toolbar" style="margin-top:10px;">
          ${isIos ? `
            <div id="r35-mobile-collector-notice" style="flex:1 1 100%;font-size:12.5px;color:${offlineWarning ? '#92400e' : '#065f46'};background:${offlineWarning ? '#fffbeb' : '#ecfdf5'};border:1px solid ${offlineWarning ? '#fde68a' : '#a7f3d0'};padding:10px 12px;border-radius:6px;line-height:1.45;">
              <strong>Chế độ iPhone / Di động:</strong> ${offlineWarning
                ? 'Phiên trình duyệt trên điện thoại gửi lệnh qua Cloud Worker tới Chrome máy tính.'
                : 'Máy tính đang trực tuyến — có thể <strong>Đồng bộ SP</strong> &amp; <strong>Đẩy tồn kho TikTok</strong> trực tiếp từ iPhone.'}
              <br/>• Heartbeat máy tính gần nhất: <strong>${escapeHtml(heartbeatTimeText)}</strong>${offlineWarning ? ' · <strong>Cảnh báo máy tính đang offline hoặc cần xác minh phiên.</strong>' : ' · <strong>Sẵn sàng nhận lệnh từ xa</strong>'}
            </div>
            <button type="button" id="r35-btn-bridge-sync-catalog-mobile" data-shop-id="${escapeHtml(state.shopId)}" class="r35-btn r35-btn-primary" onclick="window.OmiHubTikTokBridge.syncShopCatalog(this.getAttribute('data-shop-id'))">
              Đồng bộ SP TikTok
            </button>
            <button type="button" id="r35-btn-bridge-push-stock-mobile" data-shop-id="${escapeHtml(state.shopId)}" class="r35-btn r35-btn-primary" onclick="window.OmiHubTikTokBridge.pushStockRemote(this.getAttribute('data-shop-id'))">
              Đẩy tồn kho TikTok
            </button>
            <button type="button" id="r35-btn-bridge-verify-mobile" data-shop-id="${escapeHtml(state.shopId)}" class="r35-btn" onclick="window.OmiHubTikTokBridge.verifySessionRemote(this.getAttribute('data-shop-id'))">
              Kiểm tra phiên PC
            </button>
            <a href="${OFFICIAL_SELLER_CENTER_URL}" id="r35-link-official-seller-center-mobile" target="_blank" rel="noopener noreferrer" class="r35-btn" style="text-decoration:none;display:inline-flex;align-items:center;">
              Mở Seller Center chính thức ↗
            </a>
            <button type="button" id="r35-btn-bridge-reauth-mobile" class="r35-btn" onclick="window.OmiHubTikTokBridge.requestReauthMobile()">
              Yêu cầu đăng nhập lại trên máy tính
            </button>
            <button type="button" id="r35-btn-bridge-disconnect-mobile" class="r35-btn" style="color:#dc2626;" onclick="window.OmiHubTikTokBridge.disconnect()">
              Ngắt kết nối
            </button>
          ` : `
            <button type="button" id="r35-btn-bridge-connect" class="r35-btn r35-btn-primary" data-busy="${isBusy ? 'true' : 'false'}" onclick="window.OmiHubTikTokBridge.connect()">
              ${primaryBtnText}
            </button>
            <button type="button" id="r35-btn-bridge-sync-catalog" data-shop-id="${escapeHtml(state.shopId)}" class="r35-btn" onclick="(function(sid){ if(window.OmiHubShopCatalogSync&&window.OmiHubShopCatalogSync.syncShopCatalog){window.OmiHubShopCatalogSync.syncShopCatalog('tiktok',sid);}else if(window.OmiHubWarehouseInventory&&window.OmiHubWarehouseInventory.syncShopCatalog){window.OmiHubWarehouseInventory.syncShopCatalog('tiktok',sid);}else{window.OmiHubTikTokBridge.syncShopCatalog(sid);} })(this.getAttribute('data-shop-id'))">
              Đồng bộ sản phẩm
            </button>
            <button type="button" id="r35-btn-bridge-push-stock" data-shop-id="${escapeHtml(state.shopId)}" class="r35-btn" onclick="window.OmiHubTikTokBridge.pushStockRemote(this.getAttribute('data-shop-id'))">
              Đẩy tồn kho TikTok
            </button>
            <button type="button" id="r35-btn-bridge-reauth" class="r35-btn" onclick="window.OmiHubTikTokBridge.reauth()">
              Đăng nhập lại
            </button>
            <button type="button" id="r35-btn-bridge-disconnect" class="r35-btn" style="color:#dc2626;" onclick="window.OmiHubTikTokBridge.disconnect()">
              Ngắt kết nối
            </button>
          `}
        </div>

        ${!isIos ? `
          <details id="r35-tiktok-diagnostics-details" style="margin-top:10px;padding:8px 12px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;font-size:12px;">
            <summary style="cursor:pointer;font-weight:600;color:#475569;user-select:none;">Chẩn đoán kỹ thuật &amp; thao tác thủ công (Tùy chọn)</summary>
            <div style="margin-top:10px;display:flex;flex-direction:column;gap:8px;">
              <div style="color:#64748b;">
                Profile cô lập: <code>${escapeHtml(data.profileKey || 'Chưa khởi tạo')}</code> · Nguồn: <code id="r35-bridge-source-mode">${escapeHtml(data.sourceMode || 'TIKTOK_SELLER_CENTER_PRIVATE_ENDPOINT')}</code> · Local Launcher: <code>${escapeHtml(getLocalBridgeBase())}</code> (${state._localBridgeOnline === true ? 'Online' : state._localBridgeOnline === false ? 'Offline' : 'Chưa kiểm tra'})
              </div>
              <div class="r35-toolbar">
                <a href="${OFFICIAL_SELLER_CENTER_URL}" id="r35-link-official-seller-center" target="_blank" rel="noopener noreferrer" class="r35-btn" style="text-decoration:none;display:inline-flex;align-items:center;">
                  Mở Seller Center ↗
                </a>
                <button type="button" id="r35-btn-bridge-verify" class="r35-btn" onclick="window.OmiHubTikTokBridge.verifySession()">
                  Kiểm tra phiên
                </button>
                <button type="button" id="r35-btn-bridge-sync" class="r35-btn" onclick="window.OmiHubTikTokBridge.syncReadOnly()">
                  Kiểm tra trạng thái đồng bộ
                </button>
              </div>
              <div id="r35-bridge-launch-notice" style="${noticeHtml ? 'display:block;' : 'display:none;'}padding:10px;background:#fffbeb;border:1px solid #fef3c7;border-radius:6px;font-size:12px;line-height:1.5;">${noticeHtml}</div>
            </div>
          </details>
        ` : `<div id="r35-bridge-launch-notice" style="display:none;"></div>`}
      </div>
    `;

    updateShopTableTikTokBadges();
    try {
      window.dispatchEvent(
        new CustomEvent('omihub:tiktok-bridge-updated', {
          detail: { shopId: state.shopId || null },
        })
      );
    } catch (_) {
      // Ignore CustomEvent failure in non-DOM test environments
    }
  }

  async function loadAllStatuses() {
    if (!hasStaffSession()) return false;
    try {
      const res = await apiRequest('GET', '/api/v1/channels/tiktok/bridge/status');
      if (res.ok && res.json && res.json.data) {
        if (Array.isArray(res.json.data)) {
          const nextMap = {};
          res.json.data.forEach((item) => {
            const sid = String(item && (item.shopId || item.shop_id) ? (item.shopId || item.shop_id) : '').trim();
            if (sid) nextMap[sid] = item;
          });
          state.statusesByShopId = nextMap;
          state._listedAllLoaded = true;
          return true;
        }
        if (typeof res.json.data === 'object') {
          const item = res.json.data;
          const sid = String(item.shopId || item.shop_id || state.shopId || '').trim();
          if (sid) state.statusesByShopId[sid] = item;
          state._listedAllLoaded = false;
          return false;
        }
      }
    } catch (_) {
      // Keep honest disconnected/unloaded status without leaking unhandled errors
    }
    return false;
  }

  async function loadStatus(targetShopId) {
    const sid = String(targetShopId || state.shopId || '').trim();
    if (!sid || !hasStaffSession()) {
      syncActiveBridgeDataFromMap();
      renderCard();
      return;
    }

    state._loaded = true;
    state.loading = true;
    try {
      const res = await apiRequest('GET', `/api/v1/channels/tiktok/bridge/status?shopId=${encodeURIComponent(sid)}`);
      if (res.ok && res.json && res.json.data) {
        const item = Array.isArray(res.json.data)
          ? res.json.data.find((x) => x && (x.shopId === sid || x.shop_id === sid)) || res.json.data[0] || null
          : res.json.data;
        state.statusesByShopId[sid] = item;
        state._lastErrorMessage = null;
      } else if (res.status === 404) {
        state.statusesByShopId[sid] = null;
        state._lastErrorMessage = null;
      } else if (res.status === 401 || res.status === 403) {
        state._lastErrorMessage = (res.json && res.json.error && res.json.error.message) || `HTTP ${res.status}`;
      }
    } catch (err) {
      state._lastErrorMessage = err && err.message ? err.message : 'Không thể tải trạng thái TikTok Bridge';
    } finally {
      state.loading = false;
      syncActiveBridgeDataFromMap();
      renderCard();
    }
  }

  async function executeRemoteCommandInternal(shopId, type, options) {
    const sid = String(shopId || state.shopId || '').trim();
    const opts = options || {};
    if (!sid) {
      return { ok: false, state: 'ERROR', code: 'INVALID_SHOP_ID', enqueueFailed: true, message: 'Chưa chọn gian hàng TikTok Shop hợp lệ.' };
    }
    const isPush = type === 'PUSH_STOCK';
    const enqueueUrl = isPush ? '/api/v1/channels/tiktok/bridge/commands/push-stock' : '/api/v1/channels/tiktok/bridge/commands';
    const body = isPush
      ? {
          shopId: sid,
          requestedFrom: opts.requestedFrom || (isMobileIos() ? 'iphone_safari' : 'web_desktop'),
          ...(Array.isArray(opts.masterSkus) ? { masterSkus: opts.masterSkus } : {}),
          ...(Number.isInteger(opts.limit) ? { limit: opts.limit } : {}),
          ...(typeof opts.afterItemId === 'string' && opts.afterItemId ? { afterItemId: opts.afterItemId } : {}),
          ...(typeof opts.afterVariantId === 'string' && opts.afterVariantId ? { afterVariantId: opts.afterVariantId } : {}),
        }
      : {
          shopId: sid,
          type,
          requestedFrom: opts.requestedFrom || (isMobileIos() ? 'iphone_safari' : 'web_desktop'),
          ...(type === 'SYNC_CATALOG' && opts.restart !== undefined ? { restart: Boolean(opts.restart) } : {}),
          ...(type === 'SYNC_CATALOG' && Number.isInteger(opts.maxPages) ? { maxPages: opts.maxPages } : {}),
        };

    setProgressState(sid, 'info', 'REMOTE_QUEUED', 'Đang gửi lệnh tới cầu nối máy tính qua Cloud Worker...');
    let enqRes;
    try {
      enqRes = await apiRequest('POST', enqueueUrl, { body });
    } catch (_) {
      return { ok: false, enqueueFailed: true, state: 'DEGRADED', code: 'REMOTE_ENQUEUE_FAILED' };
    }
    if (!enqRes || !enqRes.ok || !enqRes.json || !enqRes.json.data) {
      const errCode = (enqRes && enqRes.json && enqRes.json.error && enqRes.json.error.code) || 'REMOTE_ENQUEUE_FAILED';
      const errMsg = (enqRes && enqRes.json && enqRes.json.error && enqRes.json.error.message) || `Lỗi gửi lệnh (${enqRes ? enqRes.status : 0})`;
      if (!enqRes || enqRes.status === 404 || enqRes.status === 0) {
        return { ok: false, enqueueFailed: true, state: 'DEGRADED', code: errCode, message: errMsg };
      }
      setProgressState(sid, 'error', 'ERROR', `${errMsg}`);
      notifyToast(errMsg);
      return { ok: false, state: 'ERROR', code: errCode, message: errMsg };
    }

    const d = enqRes.json.data;
    if (isPush && (!d.command || d.targetCount === 0)) {
      const msg = d.message || 'Chưa có SKU TikTok nào được kích hoạt liên kết để đẩy tồn kho.';
      setProgressState(sid, 'warn', 'NO_TARGETS', `${msg}`);
      notifyToast(msg);
      return { ok: false, state: 'NO_TARGETS', code: 'NO_TARGETS', pushedCount: 0, skippedUnchangedCount: 0, failedCount: 0, message: msg };
    }

    let cmd = d.command;
    const cmdLabel = isPush ? 'đẩy tồn kho TikTok' : type === 'SYNC_CATALOG' ? 'đồng bộ sản phẩm TikTok' : 'kiểm tra phiên Seller Center';
    const maxWaitMs = Number(opts.maxWaitMs) > 0 ? Number(opts.maxWaitMs) : 90000;
    const pollEveryMs = (typeof window !== 'undefined' && Number(window.__OMIHUB_TIKTOK_REMOTE_POLL_MS__) >= 20)
      ? Number(window.__OMIHUB_TIKTOK_REMOTE_POLL_MS__)
      : 2500;
    const deadline = Date.now() + maxWaitMs;
    let lastShownPhase = '';

    while (cmd && (cmd.status === 'QUEUED' || cmd.status === 'RUNNING') && Date.now() < deadline) {
      if (cmd.status !== lastShownPhase) {
        lastShownPhase = cmd.status;
        setProgressState(
          sid,
          'info',
          `REMOTE_${cmd.status}`,
          cmd.status === 'RUNNING'
            ? `Máy tính đang thực hiện ${cmdLabel}...`
            : `Đã xếp hàng lệnh ${cmdLabel} — đang chờ cầu nối máy tính nhận xử lý...`
        );
      }
      await delayMs(pollEveryMs);
      const getRes = await apiRequest(
        'GET',
        `/api/v1/channels/tiktok/bridge/commands/${encodeURIComponent(cmd.id)}?shopId=${encodeURIComponent(sid)}`
      ).catch(() => null);
      if (getRes && getRes.ok && getRes.json && getRes.json.data && getRes.json.data.command) {
        cmd = getRes.json.data.command;
      }
    }

    if (!cmd || cmd.status === 'QUEUED' || cmd.status === 'RUNNING') {
      const msg = 'Máy tính chưa phản hồi trong 90 giây. Hãy kiểm tra máy tính đang bật và cầu nối Chrome đang chạy.';
      setProgressState(sid, 'warn', 'REMOTE_COMMAND_TIMEOUT', `${msg}`);
      notifyToast(msg);
      return {
        ok: false,
        state: 'DEGRADED',
        code: 'REMOTE_COMMAND_TIMEOUT',
        reauthRequired: false,
        configRequired: false,
        pages: 0,
        variants: 0,
        changed: 0,
        skipped: 0,
        completed: false,
        pushedCount: 0,
        skippedUnchangedCount: 0,
        failedCount: 0,
        message: msg,
      };
    }

    await loadStatus(sid).catch(() => {});
    const resObj = cmd.result || {};
    if (cmd.status === 'REAUTH_REQUIRED') {
      const msg = cmd.errorMessage || 'Phiên TikTok Seller Center trên máy tính cần đăng nhập lại hoặc xác minh CAPTCHA.';
      setProgressState(sid, 'error', 'REAUTH_REQUIRED', `${msg}`);
      notifyToast(msg);
      return {
        ok: false,
        state: 'REAUTH_REQUIRED',
        code: cmd.errorCode || 'REAUTH_REQUIRED',
        reauthRequired: true,
        configRequired: false,
        pages: Number(resObj.pagesSynced || 0) || 0,
        variants: Number(resObj.variantsSynced || 0) || 0,
        changed: 0,
        skipped: 0,
        completed: false,
        message: msg,
      };
    }

    if (cmd.status === 'FAILED') {
      const msg = cmd.errorMessage || resObj.message || `Không thể ${cmdLabel} lúc này.`;
      setProgressState(sid, 'error', 'ERROR', `${msg}`);
      notifyToast(msg);
      return {
        ok: false,
        state: 'ERROR',
        code: cmd.errorCode || 'REMOTE_COMMAND_FAILED',
        reauthRequired: false,
        configRequired: false,
        pages: Number(resObj.pagesSynced || 0) || 0,
        variants: Number(resObj.variantsSynced || 0) || 0,
        changed: 0,
        skipped: 0,
        completed: false,
        pushedCount: Number(resObj.pushedCount || 0) || 0,
        skippedUnchangedCount: Number(resObj.skippedUnchangedCount || 0) || 0,
        failedCount: Number(resObj.failedCount || 0) || 0,
        message: msg,
      };
    }

    const changedVal = Number(resObj.changedCount ?? resObj.upsertedCount ?? resObj.changed ?? 0) || 0;
    const skippedVal = Number(resObj.skippedCount ?? resObj.unchangedCount ?? resObj.skipped ?? 0) || 0;
    const okMsg =
      resObj.message ||
      (isPush
        ? `Đã đẩy tồn TikTok xong (${Number(resObj.pushedCount || 0)} cập nhật, ${Number(resObj.skippedUnchangedCount || 0)} khớp sẵn).`
        : type === 'SYNC_CATALOG'
          ? `Đồng bộ danh mục TikTok hoàn tất (${Number(resObj.variantsSynced || 0)} biến thể, cập nhật ${changedVal}, bỏ qua ${skippedVal}).`
          : 'Đã xác minh phiên TikTok Seller Center trên máy tính.');
    setProgressState(sid, 'ok', 'COMPLETED', okMsg);
    notifyToast(okMsg);
    return {
      ok: true,
      state: resObj.completed === false ? 'IN_PROGRESS' : 'COMPLETED',
      code: 'OK',
      reauthRequired: false,
      configRequired: false,
      pages: Number(resObj.pagesSynced || 0) || 0,
      variants: Number(resObj.variantsSynced || 0) || 0,
      changed: changedVal,
      skipped: skippedVal,
      completed: resObj.completed !== false,
      revision: Number.isFinite(Number(resObj.revision)) ? Number(resObj.revision) : null,
      updatedAt: Number(cmd.completedAt || Date.now()),
      pushedCount: Number(resObj.pushedCount || 0) || 0,
      skippedUnchangedCount: Number(resObj.skippedUnchangedCount || 0) || 0,
      failedCount: Number(resObj.failedCount || 0) || 0,
      details: Array.isArray(resObj.details) ? resObj.details : [],
      hasMore: Boolean(d.hasMore),
      nextCursor: d.nextCursor || null,
      message: okMsg,
    };
  }

  window.OmiHubTikTokBridge = {
    init: function (shopId) {
      if (typeof shopId === 'string' && shopId.trim()) {
        state.shopId = shopId.trim();
        state.authenticated = true;
        state.authExplicitlyDenied = false;
      }
      syncActiveBridgeDataFromMap();
      renderCard();
      const panel = document.getElementById('view-shop-list');
      if (state.shopId && hasStaffSession() && panel && panel.style.display !== 'none') {
        state._loaded = true;
        return loadStatus(state.shopId);
      }
      return Promise.resolve();
    },

    syncShops: async function (liveShops, opts) {
      const options = opts || {};
      if (typeof options.authenticated === 'boolean') {
        state.authenticated = options.authenticated;
        state.authExplicitlyDenied = !options.authenticated;
      }
      if (!state.authenticated) {
        state.tiktokShops = [];
        state.shopId = null;
        state.statusesByShopId = {};
        state._listedAllLoaded = false;
        state.bridgeData = null;
        state._lastErrorMessage = null;
        renderCard();
        return;
      }
      state.authExplicitlyDenied = false;
      const list = Array.isArray(liveShops) ? liveShops.map(normalizeShopRecord).filter(Boolean) : [];
      state.tiktokShops = list;
      if (list.length === 0) {
        state.shopId = null;
        state.bridgeData = null;
        renderCard();
        return;
      }
      if (!state.shopId || !list.some((s) => s.shopId === state.shopId)) {
        state.shopId = list[0].shopId;
      }
      const listedAll = await loadAllStatuses();
      syncActiveBridgeDataFromMap();
      renderCard();
      if (state.shopId && (!listedAll || Object.prototype.hasOwnProperty.call(state.statusesByShopId, state.shopId))) {
        await loadStatus(state.shopId);
      }
    },

    selectShop: async function (shopId, opts) {
      const cleanId = typeof shopId === 'string' ? shopId.trim() : '';
      if (!cleanId) return;
      state.shopId = cleanId;
      state.authenticated = true;
      state.authExplicitlyDenied = false;
      syncActiveBridgeDataFromMap();
      renderCard();
      if (opts && opts.scroll) {
        const card = document.getElementById('r35-tiktok-bridge-card') || document.getElementById('tiktok-chrome-connect-mount');
        if (card && typeof card.scrollIntoView === 'function') {
          card.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
      }
      const hasCachedStatus = Object.prototype.hasOwnProperty.call(state.statusesByShopId, cleanId);
      const shouldSkipUncreated = Boolean(opts && opts.skipStatusIfUncreated && !hasCachedStatus);
      if (!shouldSkipUncreated && (!state._listedAllLoaded || hasCachedStatus || (opts && opts.forceRefresh))) {
        await loadStatus(cleanId);
      }
    },

    openShopLogin: async function (shopId) {
      const cleanId = typeof shopId === 'string' ? shopId.trim() : '';
      if (!cleanId) return;
      await this.selectShop(cleanId, { scroll: true, skipStatusIfUncreated: true });
      if (!isMobileIos()) {
        return this.oneClickLogin(cleanId);
      }
      return Promise.resolve();
    },

    openShopVerify: async function (shopId) {
      const cleanId = typeof shopId === 'string' ? shopId.trim() : '';
      if (!cleanId) return;
      await this.selectShop(cleanId, { scroll: true });
      return this.verifySession(cleanId);
    },

    openShopCsv: async function () {
      notifyToast('TikTok Shop dùng đồng bộ trực tiếp từ Seller Center — đã ngừng nhập CSV thủ công.');
      return { ok: false, retired: true };
    },

    ensureLoaded: function () {
      if (!hasStaffSession() || !state.shopId) {
        renderCard();
        return Promise.resolve();
      }
      if (!state._loaded && !state.loading) {
        state._loaded = true;
        return loadStatus(state.shopId);
      }
      return Promise.resolve();
    },

    refresh: function () {
      if (!hasStaffSession()) {
        renderCard();
        return Promise.resolve();
      }
      if (!state.shopId && state.tiktokShops.length > 0) {
        state.shopId = state.tiktokShops[0].shopId;
      }
      return loadStatus(state.shopId);
    },

    oneClickLogin: async function (explicitShopId, opts) {
      const sid = String(explicitShopId || state.shopId || '').trim();
      const options = opts || {};
      const isReauth = Boolean(options.isReauth);
      if (!sid) {
        notifyToast('Chưa chọn gian hàng TikTok Shop hợp lệ.');
        return { ok: false, status: 400, data: null, error: 'Chưa chọn gian hàng TikTok Shop hợp lệ.' };
      }
      state.shopId = sid;

      if (state._inFlightByShopId[sid]) {
        localLauncherRequest('POST', '/api/local/tiktok/one-click', {
          shopId: sid,
          action: isReauth ? 'reauth' : 'connect',
        }).catch(() => {});
        notifyToast('Đang mở hoặc đồng bộ TikTok Shop — đang chuyển tới cửa sổ Chrome của shop.');
        return state._inFlightByShopId[sid];
      }

      const runPromise = (async () => {
        try {
          setProgressState(
            sid,
            'info',
            'OPENING_PROFILE',
            isReauth
              ? 'Đang chuyển sang chế độ đăng nhập lại & mở hồ sơ Chrome riêng của shop...'
              : 'Đang khởi tạo & mở hồ sơ Chrome riêng cho TikTok Shop...'
          );

          const endpoint = isReauth
            ? '/api/v1/channels/tiktok/bridge/reauth'
            : '/api/v1/channels/tiktok/bridge/connect';
          const reqBody = isReauth
            ? { shopId: sid, requestedFrom: 'web_one_click' }
            : { shopId: sid };
          const serverRes = await apiRequest('POST', endpoint, { body: reqBody });

          if (!serverRes.ok || !serverRes.json || !serverRes.json.data) {
            const errMsg =
              (serverRes.json && serverRes.json.error && serverRes.json.error.message) ||
              `Lỗi khởi tạo kết nối TikTok Shop (HTTP ${serverRes.status || 0})`;
            state._lastErrorMessage = errMsg;
            setProgressState(sid, 'error', 'ERROR', `${errMsg}`);
            notifyToast(errMsg);
            return { ok: false, status: serverRes.status || 0, data: null, error: errMsg };
          }

          const serverData = serverRes.json.data;
          state._launchNoticeByShopId[sid] = buildLaunchNoticeHtml(sid, serverData);
          if (serverData.alreadyConnected) {
            state.statusesByShopId[sid] = Object.assign({}, state.statusesByShopId[sid] || {}, serverData, {
              effectiveStatus: serverData.status || 'CONNECTED_VERIFIED',
              storedStatus: serverData.status || 'CONNECTED_VERIFIED',
            });
            state.bridgeData = state.statusesByShopId[sid];
          }

          if (isMobileIos() || options.skipLocalLauncher === true) {
            await loadStatus(sid);
            if (isMobileIos() && options.skipLocalLauncher !== true) {
              setProgressState(
                sid,
                'info',
                'MOBILE_BRIDGE_NOTICE',
                'Trên điện thoại chỉ thao tác từ xa qua hàng đợi máy chủ. Hãy mở OmiHub trên máy tính để xác thực phiên Chrome nếu cần đăng nhập mới.'
              );
            }
            return {
              ok: true,
              localBridgeOffline: state._localBridgeOnline !== true,
              skippedLocalLauncher: true,
              status: serverRes.status,
              data: serverData,
              error: null,
            };
          }

          const localRes = await localLauncherRequest(
            'POST',
            isReauth ? '/api/local/tiktok/reauth' : '/api/local/tiktok/one-click',
            { shopId: sid, action: isReauth ? 'reauth' : 'connect', maxPages: 2, maxOrders: 20, pageDelayMs: 800 },
            5000
          );

          if (!localRes.reachable || !localRes.ok || !localRes.json || !localRes.json.data) {
            state._localBridgeOnline = false;
            setProgressState(
              sid,
              'warn',
              'LOCAL_BRIDGE_OFFLINE',
              'Trình kết nối Chrome trên máy tính chưa bật. Vui lòng mở ứng dụng kết nối TikTok Shop trên máy tính rồi bấm thử lại.'
            );
            await loadStatus(sid);
            return {
              ok: true,
              localBridgeOffline: true,
              status: serverRes.status,
              data: serverData,
              error: null,
            };
          }

          state._localBridgeOnline = true;
          let job = localRes.json.data;
          let lastRenderedSig = '';
          const describePhase = (j) => {
            if (!j) return 'Đang xử lý...';
            switch (j.phase) {
              case 'OPENING_PROFILE':
                return 'Đang mở hồ sơ Chrome riêng của shop...';
              case 'CHECKING_SESSION':
                return 'Đang kiểm tra phiên TikTok Seller Center...';
              case 'WAITING_USER_LOGIN':
                return 'Đã mở Seller Center trên Chrome riêng — chờ chủ shop tự đăng nhập (hệ thống tự xác minh ngay sau khi xong)...';
              case 'VERIFYING_IDENTITY':
                return 'Đã nhận diện phiên đăng nhập — đang xác minh đúng Shop ID...';
              case 'SYNCING_ORDERS':
                return 'Đã xác minh shop — đang đồng bộ đơn hàng chỉ đọc từ Seller Center...';
              default:
                return `Trạng thái: ${j.phase || 'đang xử lý'}`;
            }
          };

          const deadline = Date.now() + MAX_ONE_CLICK_WAIT_MS;
          const schedule = getPollScheduleMs();
          let pollIdx = 0;

          while (
            job &&
            (job.phase === 'OPENING_PROFILE' ||
              job.phase === 'CHECKING_SESSION' ||
              job.phase === 'WAITING_USER_LOGIN' ||
              job.phase === 'VERIFYING_IDENTITY' ||
              job.phase === 'SYNCING_ORDERS') &&
            Date.now() < deadline
          ) {
            const sig = `${job.phase}:${job.pollAttempt || 0}`;
            if (sig !== lastRenderedSig) {
              lastRenderedSig = sig;
              setProgressState(
                sid,
                job.phase === 'WAITING_USER_LOGIN' ? 'warn' : 'info',
                job.phase,
                describePhase(job)
              );
            }
            const stepMs = schedule[Math.min(pollIdx, schedule.length - 1)] || 1000;
            pollIdx++;
            await delayMs(stepMs);
            const stRes = await localLauncherRequest(
              'GET',
              `/api/local/tiktok/state?shopId=${encodeURIComponent(sid)}`,
              undefined,
              4000
            );
            if (!stRes.reachable) {
              job = { phase: 'ERROR', errorCode: 'LOCAL_BRIDGE_OFFLINE', errorMessage: 'Trình kết nối Chrome cục bộ đã dừng giữa chừng.' };
              break;
            }
            if (stRes.ok && stRes.json && stRes.json.data && stRes.json.data.job) {
              job = stRes.json.data.job;
            }
          }

          if (!job || (job.phase !== 'SYNC_READY' && job.phase !== 'CAPTCHA_REQUIRED' && job.phase !== 'WRONG_SHOP' && job.phase !== 'ERROR')) {
            job = {
              jobId: job && job.jobId,
              phase: 'ERROR',
              errorCode: 'LOGIN_TIMEOUT',
              errorMessage: 'Hết thời gian chờ xác minh phiên TikTok Seller Center. Dữ liệu đã đồng bộ trước đó vẫn được giữ nguyên.',
            };
          }

          if (job.phase === 'SYNC_READY' && job.commitPayload) {
            const cp = job.commitPayload;
            setProgressState(sid, 'info', 'SYNCING_ORDERS', 'Đang xác thực chứng thực & lưu đơn hàng vào hệ thống...');

            const attestRes = await apiRequest('POST', '/api/v1/channels/tiktok/bridge/attest-seller-center', {
              body: {
                shopId: sid,
                attestation: cp.attestation,
                hostLabel: cp.hostLabel || 'OWNER_LOCAL_CHROME_BRIDGE',
                recoverBlockedSession: true,
              },
            });

            if (!attestRes.ok) {
              const errCode = (attestRes.json && attestRes.json.error && attestRes.json.error.code) || 'ATTESTATION_FAILED';
              const errMsg = (attestRes.json && attestRes.json.error && attestRes.json.error.message) || errCode;
              await localLauncherRequest('POST', '/api/local/tiktok/ack', {
                shopId: sid,
                jobId: job.jobId,
                committed: false,
                errorCode: errCode,
                errorMessage: errMsg,
              });
              await apiRequest('POST', '/api/v1/channels/tiktok/bridge/record-sync-error', {
                body: { shopId: sid, errorCode: errCode, errorMessage: errMsg, hostLabel: cp.hostLabel },
              }).catch(() => {});
              await loadStatus(sid);
              setProgressState(sid, 'error', 'ERROR', `Xác minh shop thất bại: ${errMsg}`);
              return { ok: false, status: attestRes.status || 400, data: state.statusesByShopId[sid], error: errMsg };
            }

            let totalIngested = 0;
            let totalDuplicate = 0;
            const batches = Array.isArray(cp.syncBatches) ? cp.syncBatches : [];
            for (let idx = 0; idx < batches.length; idx++) {
              const b = batches[idx];
              const syncRes = await apiRequest('POST', '/api/v1/channels/tiktok/bridge/sync-seller-center-orders', {
                body: {
                  shopId: sid,
                  hostLabel: cp.hostLabel || 'OWNER_LOCAL_CHROME_BRIDGE',
                  attestation: b.attestation,
                  page: b.page,
                },
              });
              if (!syncRes.ok) {
                const errCode = (syncRes.json && syncRes.json.error && syncRes.json.error.code) || 'SELLER_ORDER_SYNC_FAILED';
                const errMsg = (syncRes.json && syncRes.json.error && syncRes.json.error.message) || errCode;
                await localLauncherRequest('POST', '/api/local/tiktok/ack', {
                  shopId: sid,
                  jobId: job.jobId,
                  committed: false,
                  errorCode: errCode,
                  errorMessage: errMsg,
                });
                await apiRequest('POST', '/api/v1/channels/tiktok/bridge/record-sync-error', {
                  body: { shopId: sid, errorCode: errCode, errorMessage: errMsg, hostLabel: cp.hostLabel },
                }).catch(() => {});
                await loadStatus(sid);
                setProgressState(sid, 'error', 'ERROR', `Lỗi đồng bộ đơn: ${errMsg}`);
                return { ok: false, status: syncRes.status || 500, data: state.statusesByShopId[sid], error: errMsg };
              }
              const sd = (syncRes.json && syncRes.json.data) || {};
              totalIngested += Number(sd.d1Ingested || 0);
              totalDuplicate += Number(sd.d1Duplicate || 0);
            }

            await localLauncherRequest('POST', '/api/local/tiktok/ack', {
              shopId: sid,
              jobId: job.jobId,
              committed: true,
            });
            delete state._launchNoticeByShopId[sid];
            await loadStatus(sid);
            if (typeof window.hydrateFromLiveApi === 'function') {
              await window.hydrateFromLiveApi().catch(() => {});
            }
            const readyData = state.statusesByShopId[sid] || null;
            const summaryMsg = totalIngested > 0 || totalDuplicate > 0
              ? `Đã kết nối & đồng bộ xong (${totalIngested} đơn mới, ${totalDuplicate} đơn không đổi).`
              : 'Phiên Seller Center đã xác minh thành công (chưa có đơn mới trong kỳ đọc).';
            setProgressState(sid, 'ok', 'CONNECTED', summaryMsg);
            notifyToast(summaryMsg);
            return {
              ok: true,
              connected: Boolean(readyData && readyData.dataSynced),
              sessionVerified: Boolean(readyData && readyData.sessionVerified),
              dataSynced: Boolean(readyData && readyData.dataSynced),
              status: 200,
              data: readyData,
              ingested: totalIngested,
              duplicate: totalDuplicate,
              error: null,
            };
          }

          if (job.phase === 'CAPTCHA_REQUIRED') {
            await apiRequest('POST', '/api/v1/channels/tiktok/bridge/report-session-blocked', {
              body: {
                shopId: sid,
                reason: 'CAPTCHA_REQUIRED',
                hostLabel: job.hostLabel || 'OWNER_LOCAL_CHROME_BRIDGE',
              },
            }).catch(() => {});
            await loadStatus(sid);
            const msg = job.errorMessage || 'Phát hiện CAPTCHA/xác minh bảo mật trên Seller Center — vui lòng xử lý trực tiếp trên Chrome.';
            setProgressState(sid, 'error', 'CAPTCHA_REQUIRED', msg);
            notifyToast(msg);
            return { ok: false, blocked: true, reason: 'CAPTCHA_REQUIRED', status: 200, data: state.statusesByShopId[sid], error: msg };
          }

          if (job.phase === 'WRONG_SHOP') {
            await apiRequest('POST', '/api/v1/channels/tiktok/bridge/record-sync-error', {
              body: {
                shopId: sid,
                errorCode: 'SHOP_IDENTITY_MISMATCH',
                errorMessage: job.errorMessage || 'Sai tài khoản Seller Center so với Shop ID đã chọn',
                hostLabel: job.hostLabel || 'OWNER_LOCAL_CHROME_BRIDGE',
              },
            }).catch(() => {});
            await loadStatus(sid);
            const msg = job.errorMessage || 'Sai tài khoản TikTok Seller Center cho Shop ID này.';
            setProgressState(sid, 'error', 'WRONG_SHOP', msg);
            notifyToast(msg);
            return { ok: false, blocked: true, reason: 'SHOP_IDENTITY_MISMATCH', status: 200, data: state.statusesByShopId[sid], error: msg };
          }

          const errCode = job.errorCode || 'SYNC_ERROR';
          const errMsg = job.errorMessage || 'Đồng bộ thất bại — dữ liệu đã đồng bộ trước đó vẫn được giữ nguyên.';
          await apiRequest('POST', '/api/v1/channels/tiktok/bridge/record-sync-error', {
            body: {
              shopId: sid,
              errorCode: errCode,
              errorMessage: errMsg,
              hostLabel: job.hostLabel || 'OWNER_LOCAL_CHROME_BRIDGE',
            },
          }).catch(() => {});
          await loadStatus(sid);
          setProgressState(sid, 'error', 'ERROR', `${errMsg}`);
          notifyToast(`${errMsg}`);
          return { ok: false, status: 500, data: state.statusesByShopId[sid], error: errMsg };
        } catch (err) {
          const errMsg = (err && err.message) || 'Không thể kết nối máy chủ OmiHub';
          state._lastErrorMessage = errMsg;
          setProgressState(sid, 'error', 'ERROR', `${errMsg}`);
          notifyToast(errMsg);
          return { ok: false, status: 0, data: null, error: errMsg };
        } finally {
          delete state._inFlightByShopId[sid];
          renderCard();
        }
      })();

      state._inFlightByShopId[sid] = runPromise;
      renderCard();
      return runPromise;
    },

    connect: async function (explicitShopId, opts) {
      return this.oneClickLogin(explicitShopId, Object.assign({}, opts || {}, { isReauth: false }));
    },

    verifySession: async function (explicitShopId) {
      const sid = String(explicitShopId || state.shopId || '').trim();
      if (!sid) {
        notifyToast('Chưa chọn gian hàng TikTok Shop hợp lệ.');
        return { ok: false, status: 400, data: null, error: 'Chưa chọn gian hàng TikTok Shop hợp lệ.' };
      }
      try {
        const res = await apiRequest('POST', '/api/v1/channels/tiktok/bridge/verify-session', {
          body: { shopId: sid },
        });
        if (res.ok && res.json && res.json.data) {
          const d = res.json.data;
          await loadStatus(sid);
          const msg = d.verified
            ? 'Phiên Seller Center đã được xác minh hợp lệ qua chứng thực máy chủ.'
            : d.status === 'MANUAL_LOGIN_REPORTED_UNVERIFIED'
              ? 'Đang chờ xác minh phiên TikTok — chưa có chứng thực máy chủ.'
              : d.status === 'WAITING_USER_LOGIN'
                ? 'Đã mở Seller Center — chờ chủ shop tự đăng nhập trực tiếp.'
                : d.status === 'COLLECTOR_HEARTBEAT_ONLY'
                  ? 'Máy tính có tín hiệu nhưng chưa xác minh đăng nhập Seller Center'
                  : `Chưa xác minh được phiên Seller Center (${d.reason || d.status || 'chưa có tín hiệu'})`;
          notifyToast(msg);
          return { ok: true, status: res.status, data: d, error: null, message: msg };
        }
        const errMsg = (res.json && res.json.error && res.json.error.message) || `Lỗi kiểm tra phiên Seller Center (HTTP ${res.status || 0})`;
        state._lastErrorMessage = errMsg;
        notifyToast(errMsg);
        renderCard();
        return { ok: false, status: res.status || 0, data: null, error: errMsg };
      } catch (err) {
        const errMsg = (err && err.message) || 'Không thể kiểm tra phiên Seller Center lúc này';
        state._lastErrorMessage = errMsg;
        notifyToast(errMsg);
        renderCard();
        return { ok: false, status: 0, data: null, error: errMsg };
      }
    },

    syncShopCatalog: async function (explicitShopId, opts) {
      const sid = String(explicitShopId || state.shopId || '').trim();
      const options = opts || {};
      if (!sid) {
        return {
          ok: false,
          state: 'ERROR',
          code: 'INVALID_SHOP_ID',
          reauthRequired: false,
          configRequired: false,
          message: 'Chưa chọn gian hàng TikTok Shop hợp lệ để đồng bộ sản phẩm.',
        };
      }
      if (state._catalogSyncInFlightByShopId[sid]) {
        return state._catalogSyncInFlightByShopId[sid];
      }

      const runPromise = (async () => {
        try {
          // Endpoint First via local launcher on existing Chrome session (ZERO tab creation/clicking)
          const payload = { shopId: sid };
          if (Number.isSafeInteger(options.expectedRevision) && options.expectedRevision >= 0) {
            payload.expectedRevision = options.expectedRevision;
          }
          if (options.restart === true) payload.restart = true;
          if (options.restart !== true && options.nextCursor !== undefined && options.nextCursor !== null && String(options.nextCursor).trim() !== '') {
            payload.nextCursor = String(options.nextCursor).trim();
          }
          if (Number.isSafeInteger(options.expectedPage) && options.expectedPage >= 1) {
            payload.expectedPage = options.expectedPage;
          }
          if (Number.isInteger(options.maxPages) && options.maxPages > 0) payload.maxPages = options.maxPages;

          const executeRemoteQueueSync = async () => {
            const remoteRes = await executeRemoteCommandInternal(sid, 'SYNC_CATALOG', {
              restart: Boolean(options.restart),
              maxPages: options.maxPages,
              requestedFrom: options.requestedFrom || (isMobileIos() ? 'iphone_safari' : 'web_desktop'),
              maxWaitMs: options.remoteTimeoutMs || 90000,
            });
            if (!remoteRes || remoteRes.enqueueFailed) {
              return null;
            }
            state._catalogSyncByShopId[sid] = remoteRes;
            return remoteRes;
          };

          if (isMobileIos() || options.forceRemote === true) {
            const remoteOut = await executeRemoteQueueSync();
            if (remoteOut) return remoteOut;
            const enqErr = {
              ok: false,
              state: 'DEGRADED',
              code: 'REMOTE_ENQUEUE_FAILED',
              reauthRequired: false,
              configRequired: false,
              pages: 0,
              variants: 0,
              changed: 0,
              skipped: 0,
              completed: false,
              message: 'Không thể gửi lệnh đồng bộ qua Cloud Worker. Vui lòng thử lại.',
            };
            state._catalogSyncByShopId[sid] = enqErr;
            setProgressState(sid, 'warn', 'DEGRADED', '' + enqErr.message);
            notifyToast(enqErr.message);
            return enqErr;
          }

          const res = await localLauncherRequest(
            'POST',
            '/api/local/tiktok/sync-catalog',
            payload,
            Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : 30000
          );

          if (!res.reachable) {
            state._localBridgeOnline = false;
            const remoteOut = await executeRemoteQueueSync();
            if (remoteOut) return remoteOut;
            const out = {
              ok: false,
              state: 'DEGRADED',
              code: 'LOCAL_BRIDGE_OFFLINE',
              reauthRequired: false,
              configRequired: false,
              pages: 0,
              variants: 0,
              changed: 0,
              skipped: 0,
              completed: false,
              message: 'Trình kết nối Chrome cục bộ chưa hoạt động trên máy tính. Vui lòng khởi chạy công cụ kết nối cục bộ rồi thử lại.',
            };
            state._catalogSyncByShopId[sid] = out;
            setProgressState(sid, 'warn', 'DEGRADED', '' + out.message);
            return out;
          }

          state._localBridgeOnline = true;
          const json = res.json && typeof res.json === 'object' ? res.json : {};
          const errObj = json.error && typeof json.error === 'object' ? json.error : {};
          const dataObj = json.data && typeof json.data === 'object' ? json.data : {};
          const rawCode = String(
            errObj.code ||
              dataObj.code ||
              dataObj.errorCode ||
              dataObj.degradedReason ||
              dataObj.status ||
              ''
          ).trim().toUpperCase();

          const isConfigRequired =
            rawCode === 'CATALOG_COLLECTOR_NOT_CONFIGURED' ||
            rawCode === 'COLLECTOR_KEY_NOT_CONFIGURED' ||
            rawCode === 'CONFIG_REQUIRED' ||
            dataObj.configRequired === true ||
            dataObj.collectorConfigured === false;

          if (isConfigRequired) {
            const out = {
              ok: false,
              state: 'CONFIG_REQUIRED',
              code: 'CATALOG_COLLECTOR_NOT_CONFIGURED',
              reauthRequired: false,
              configRequired: true,
              pages: Number(dataObj.pagesSynced ?? dataObj.pagesProcessed ?? dataObj.pages ?? 0) || 0,
              variants: Number(dataObj.variantsSynced ?? dataObj.variantCount ?? dataObj.variants ?? 0) || 0,
              changed: Number(dataObj.changedCount ?? dataObj.changed ?? 0) || 0,
              skipped: Number(dataObj.skippedCount ?? dataObj.skipped ?? 0) || 0,
              completed: false,
              message: 'Chưa cấu hình khóa đồng bộ danh mục trên trình kết nối cục bộ. Vui lòng cấu hình khóa đồng bộ trước khi chạy lại.',
            };
            state._catalogSyncByShopId[sid] = out;
            setProgressState(sid, 'warn', 'CONFIG_REQUIRED', '' + out.message);
            return out;
          }

          const isReauth =
            res.status === 401 ||
            res.status === 403 ||
            rawCode === 'REAUTH_REQUIRED' ||
            rawCode === 'CATALOG_SESSION_REAUTH_REQUIRED' ||
            rawCode === 'SESSION_EXPIRED' ||
            rawCode === 'LOGIN_REDIRECT' ||
            rawCode === 'CAPTCHA_REQUIRED' ||
            rawCode === 'UNAUTHORIZED' ||
            rawCode === 'FORBIDDEN' ||
            rawCode === 'SELLER_SESSION_UNVERIFIED' ||
            rawCode === 'SHOP_IDENTITY_MISMATCH' ||
            rawCode === 'NO_SELLER_TAB' ||
            dataObj.reauthRequired === true;

          if (isReauth) {
            const out = {
              ok: false,
              state: 'REAUTH_REQUIRED',
              code: rawCode || (res.status === 403 ? 'FORBIDDEN' : 'REAUTH_REQUIRED'),
              reauthRequired: true,
              configRequired: false,
              pages: Number(dataObj.pagesSynced ?? dataObj.pagesProcessed ?? dataObj.pages ?? 0) || 0,
              variants: Number(dataObj.variantsSynced ?? dataObj.variantCount ?? dataObj.variants ?? 0) || 0,
              changed: Number(dataObj.changedCount ?? dataObj.changed ?? 0) || 0,
              skipped: Number(dataObj.skippedCount ?? dataObj.skipped ?? 0) || 0,
              completed: false,
              message: 'Phiên đăng nhập TikTok Seller Center đã hết hạn hoặc cần xác minh bảo mật. Vui lòng đăng nhập lại Seller Center trên Chrome rồi đồng bộ lại.',
            };
            state._catalogSyncByShopId[sid] = out;
            setProgressState(sid, 'error', 'REAUTH_REQUIRED', '' + out.message);
            return out;
          }

          const isDegraded =
            rawCode === 'DEGRADED' ||
            dataObj.degraded === true ||
            dataObj.status === 'DEGRADED';

          if (!res.ok || isDegraded) {
            const out = {
              ok: false,
              state: isDegraded ? 'DEGRADED' : 'ERROR',
              code: rawCode || 'CATALOG_SYNC_FAILED',
              reauthRequired: false,
              configRequired: false,
              pages: Number(dataObj.pagesSynced ?? dataObj.pagesProcessed ?? dataObj.pages ?? 0) || 0,
              variants: Number(dataObj.variantsSynced ?? dataObj.variantCount ?? dataObj.variants ?? 0) || 0,
              changed: Number(dataObj.changedCount ?? dataObj.changed ?? 0) || 0,
              skipped: Number(dataObj.skippedCount ?? dataObj.skipped ?? 0) || 0,
              completed: false,
              message: isDegraded
                ? 'Đồng bộ danh mục TikTok Shop đang ở trạng thái hạn chế, chưa ghi nhận hoàn tất. Vui lòng kiểm tra phiên Seller Center và thử lại.'
                : 'Không thể đồng bộ danh mục sản phẩm TikTok Shop lúc này. Vui lòng kiểm tra kết nối Seller Center và thử lại.',
            };
            state._catalogSyncByShopId[sid] = out;
            setProgressState(sid, 'error', out.state, '' + out.message);
            return out;
          }

          const pages = Number(dataObj.pagesSynced ?? dataObj.pagesProcessed ?? dataObj.pages ?? 0) || 0;
          const variants = Number(dataObj.variantsSynced ?? dataObj.variantCount ?? dataObj.totalVariants ?? dataObj.variants ?? 0) || 0;
          const changed = Number(dataObj.changedCount ?? dataObj.upsertedCount ?? dataObj.changed ?? 0) || 0;
          const skipped = Number(dataObj.skippedCount ?? dataObj.unchangedCount ?? dataObj.skipped ?? 0) || 0;
          const completed = dataObj.completed !== false;
          const revision = Number.isFinite(Number(dataObj.revision)) ? Number(dataObj.revision) : null;
          const out = {
            ok: true,
            state: completed ? 'COMPLETED' : 'IN_PROGRESS',
            code: 'OK',
            reauthRequired: false,
            configRequired: false,
            pages,
            variants,
            changed,
            skipped,
            completed,
            revision,
            updatedAt: Number(dataObj.updatedAt || Date.now()),
            message: completed
              ? `Đồng bộ danh mục TikTok Shop hoàn tất (${pages} trang, ${variants} biến thể, cập nhật ${changed}, bỏ qua ${skipped}).`
              : `Đã đồng bộ tạm ${pages} trang (${variants} biến thể, cập nhật ${changed}, bỏ qua ${skipped}) — bấm tiếp để đọc các trang còn lại.`,
          };
          state._catalogSyncByShopId[sid] = out;
          setProgressState(sid, 'ok', out.state, '' + out.message);
          return out;
        } catch (_) {
          const out = {
            ok: false,
            state: 'DEGRADED',
            code: 'LOCAL_BRIDGE_ERROR',
            reauthRequired: false,
            configRequired: false,
            pages: 0,
            variants: 0,
            changed: 0,
            skipped: 0,
            completed: false,
            message: 'Mất kết nối tới trình kết nối Chrome cục bộ khi đang đồng bộ danh mục TikTok Shop.',
          };
          state._catalogSyncByShopId[sid] = out;
          setProgressState(sid, 'error', 'DEGRADED', '' + out.message);
          return out;
        } finally {
          delete state._catalogSyncInFlightByShopId[sid];
          try {
            window.dispatchEvent(
              new CustomEvent('omihub:tiktok-catalog-sync-updated', {
                detail: { shopId: sid, result: state._catalogSyncByShopId[sid] || null },
              })
            );
          } catch (_) {}
        }
      })();

      state._catalogSyncInFlightByShopId[sid] = runPromise;
      return runPromise;
    },

    syncReadOnly: async function (explicitShopId) {
      const sid = String(explicitShopId || state.shopId || '').trim();
      if (!sid) return;
      const res = await apiRequest('POST', '/api/v1/channels/tiktok/bridge/sync-readonly', {
        body: { shopId: sid },
      });
      if (res.ok && res.json && res.json.data) {
        await loadStatus(sid);
        notifyToast(
          res.json.data.note ||
            'Đồng bộ đơn TikTok Shop thực hiện qua TikTok Shop — Seller Center từ phiên Chrome đã xác minh.'
        );
      } else {
        notifyToast((res.json && res.json.error && res.json.error.message) || 'Lỗi kiểm tra đồng bộ');
      }
    },

    reauth: async function (explicitShopId) {
      const sid = String(explicitShopId || state.shopId || '').trim();
      if (!sid) return;
      if (!isMobileIos()) {
        return this.oneClickLogin(sid, { isReauth: true });
      }
      const res = await apiRequest('POST', '/api/v1/channels/tiktok/bridge/reauth', {
        body: { shopId: sid, requestedFrom: 'web' },
      });
      if (res.ok && res.json && res.json.data) {
        state.statusesByShopId[sid] = res.json.data;
        state.bridgeData = res.json.data;
        await loadStatus(sid);
        notifyToast('Đã chuyển trạng thái sang CẦN ĐĂNG NHẬP LẠI Seller Center');
      } else {
        notifyToast((res.json && res.json.error && res.json.error.message) || 'Không thể yêu cầu đăng nhập lại');
      }
    },

    requestReauthMobile: async function (explicitShopId) {
      const sid = String(explicitShopId || state.shopId || '').trim();
      if (!sid) return;
      const res = await apiRequest('POST', '/api/v1/channels/tiktok/bridge/reauth', {
        body: { shopId: sid, requestedFrom: 'iphone_safari' },
      });
      if (res.ok && res.json && res.json.data) {
        state.statusesByShopId[sid] = res.json.data;
        state.bridgeData = res.json.data;
        await loadStatus(sid);
        notifyToast('Đã gửi thông báo yêu cầu đăng nhập lại trên máy tính.');
      } else {
        notifyToast((res.json && res.json.error && res.json.error.message) || 'Không thể gửi yêu cầu từ thiết bị di động');
      }
    },

    disconnect: async function (explicitShopId) {
      const sid = String(explicitShopId || state.shopId || '').trim();
      if (!sid) return;
      const now = Date.now();
      state._pendingDisconnect = state._pendingDisconnect || {};
      const lastArm = Number(state._pendingDisconnect[sid] || 0);
      if (!lastArm || now - lastArm > 5000) {
        state._pendingDisconnect[sid] = now;
        notifyToast('Nhấn Ngắt kết nối thêm lần nữa trong 5 giây để xác nhận.', 'warn');
        return;
      }
      delete state._pendingDisconnect[sid];
      const res = await apiRequest('POST', '/api/v1/channels/tiktok/bridge/disconnect', {
        body: { shopId: sid, confirmed: true },
      });
      if (res.ok && res.json && res.json.data) {
        state.statusesByShopId[sid] = res.json.data;
        state.bridgeData = res.json.data;
        await loadStatus(sid);
        notifyToast('Đã ngắt kết nối Seller Center an toàn.');
      } else {
        notifyToast((res.json && res.json.error && res.json.error.message) || 'Lỗi ngắt kết nối');
      }
    },

    openCsvModal: function () {
      notifyToast('TikTok Shop dùng đồng bộ trực tiếp từ Seller Center — đã ngừng nhập CSV thủ công.');
      return { ok: false, retired: true };
    },

    closeCsvModal: function () {},

    getOfficialSellerCenterUrl: function () {
      return OFFICIAL_SELLER_CENTER_URL;
    },
    updateRowBadges: updateShopTableTikTokBadges,

    getStatusBadgeHtml: function (status, data) {
      return getStatusBadge(status, data);
    },

    getProviderConnectionState: function (status, data) {
      return resolveProviderConnectionState(status, data);
    },

    getProviderLabel: function () {
      return PROVIDER_LABEL;
    },

    getOfficialApiBadgeHtml: function (shopRecord) {
      return getOfficialApiBadge(shopRecord);
    },

    getLaunchNoticeHtml: function (shopId) {
      const sid = String(shopId || state.shopId || '').trim();
      return (sid && state._launchNoticeByShopId[sid]) || '';
    },

    probeLocalBridge: function (timeoutMs) {
      return probeLocalBridge(timeoutMs);
    },

    isLocalBridgeOnline: function () {
      return state._localBridgeOnline === true;
    },

    verifySessionRemote: async function (explicitShopId, opts) {
      const sid = String(explicitShopId || state.shopId || '').trim();
      return executeRemoteCommandInternal(sid, 'VERIFY_SESSION', opts || {});
    },

    pushStockRemote: async function (explicitShopId, opts) {
      const sid = String(explicitShopId || state.shopId || '').trim();
      const options = opts || {};
      if (!sid) {
        notifyToast('Chưa chọn gian hàng TikTok Shop hợp lệ.');
        return { ok: false, state: 'ERROR', code: 'INVALID_SHOP_ID', message: 'Chưa chọn gian hàng TikTok Shop hợp lệ.' };
      }
      if (state._remoteCmdInFlightByShopId[sid]) {
        return state._remoteCmdInFlightByShopId[sid];
      }
      const p = (async function () {
        let totalPushed = 0;
        let totalUnchanged = 0;
        let totalFailed = 0;
        const allDetails = [];
        let cursor = (typeof options.afterItemId === 'string' && typeof options.afterVariantId === 'string')
          ? { afterItemId: options.afterItemId, afterVariantId: options.afterVariantId }
          : null;
        let lastRes = null;
        const maxBatches = 20;
        for (let batchIdx = 1; batchIdx <= maxBatches; batchIdx++) {
          if (batchIdx > 1) {
            setProgressState(sid, 'info', 'REMOTE_QUEUED', `Đang đẩy tồn kho TikTok đợt ${batchIdx}...`);
          }
          const batchOpts = Object.assign({}, options, cursor ? { afterItemId: cursor.afterItemId, afterVariantId: cursor.afterVariantId } : {});
          lastRes = await executeRemoteCommandInternal(sid, 'PUSH_STOCK', batchOpts);
          if (!lastRes) {
            return { ok: false, state: 'ERROR', code: 'REMOTE_ENQUEUE_FAILED', pushedCount: totalPushed, skippedUnchangedCount: totalUnchanged, failedCount: totalFailed, details: allDetails, message: 'Không gửi được lệnh đẩy tồn kho TikTok.' };
          }
          totalPushed += Number(lastRes.pushedCount || 0);
          totalUnchanged += Number(lastRes.skippedUnchangedCount || 0);
          totalFailed += Number(lastRes.failedCount || 0);
          if (Array.isArray(lastRes.details)) {
            for (let k = 0; k < lastRes.details.length; k++) allDetails.push(lastRes.details[k]);
          }
          if (!lastRes.ok) {
            return Object.assign({}, lastRes, {
              pushedCount: totalPushed,
              skippedUnchangedCount: totalUnchanged,
              failedCount: totalFailed,
              details: allDetails,
            });
          }
          if (!lastRes.hasMore || !lastRes.nextCursor || typeof options.afterItemId === 'string') {
            break;
          }
          cursor = lastRes.nextCursor;
        }
        const aggMsg = `Đã đẩy tồn TikTok xong (${totalPushed} cập nhật, ${totalUnchanged} đã khớp sẵn${totalFailed > 0 ? `, ${totalFailed} lỗi` : ''}).`;
        setProgressState(sid, 'ok', 'COMPLETED', aggMsg);
        notifyToast(aggMsg);
        return Object.assign({}, lastRes || {}, {
          ok: true,
          pushedCount: totalPushed,
          skippedUnchangedCount: totalUnchanged,
          failedCount: totalFailed,
          details: allDetails,
          message: aggMsg,
        });
      })().finally(function () {
        delete state._remoteCmdInFlightByShopId[sid];
      });
      state._remoteCmdInFlightByShopId[sid] = p;
      return p;
    },

    getState: function () {
      return Object.assign({}, state, {
        tiktokShops: state.tiktokShops.slice(),
        statusesByShopId: Object.assign({}, state.statusesByShopId),
      });
    },
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () {
      if (document.getElementById('view-shop-list')) {
        window.OmiHubTikTokBridge.init();
      }
    });
  } else {
    if (document.getElementById('view-shop-list')) {
      window.OmiHubTikTokBridge.init();
    }
  }
})(typeof window !== 'undefined' ? window : globalThis);
