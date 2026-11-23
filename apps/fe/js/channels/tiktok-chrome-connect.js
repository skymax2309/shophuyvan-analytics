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
  const PROVIDER_LABEL = 'TikTok Shop — Seller Center (NO API)';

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
    _pendingCsvText: null,
    _lastErrorMessage: null,
    csvOrders: [],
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

  function isMobileIos() {
    const ua = navigator.userAgent || '';
    return window.innerWidth <= 768 || /(iPhone|iPad|iPod)/i.test(ua);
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
        return '<span class="r35-badge r35-badge-verified" data-provider-connection-state="CONNECTED">CONNECTED</span>';
      case 'VERIFIED':
        return '<span class="r35-badge r35-badge-verified" data-provider-connection-state="VERIFIED">VERIFIED</span>';
      case 'SYNCING':
        return '<span class="r35-badge r35-badge-verified" data-provider-connection-state="SYNCING">SYNCING</span>';
      case 'BLOCKED':
        return '<span class="r35-badge r35-badge-missing" data-provider-connection-state="BLOCKED">BLOCKED</span>';
      default:
        return '<span class="r35-badge r35-badge-warn" data-provider-connection-state="PENDING_SESSION">PENDING_SESSION</span>';
    }
  }

  function getStatusBadge(status, data) {
    const hasSyncedOrders = Boolean(data && data.lastSuccessAt);
    const syncedCount = Number((data && data.lastSyncOrdersCount) || 0);
    switch (status) {
      case 'CONNECTED_VERIFIED':
        if (hasSyncedOrders && syncedCount > 0) {
          return `<span class="r35-badge r35-badge-verified">🟢 Phiên Seller Center đã xác minh (Đã nhận ${syncedCount} đơn)</span>`;
        }
        if (hasSyncedOrders) {
          return '<span class="r35-badge r35-badge-verified">🟢 Phiên Seller Center đã xác minh (Đã nhận đơn qua Collector/CSV)</span>';
        }
        return '<span class="r35-badge r35-badge-verified">🟢 Phiên Seller Center đã xác minh (Tách biệt Official Partner API)</span>';
      case 'MANUAL_LOGIN_REPORTED_UNVERIFIED':
        if (hasSyncedOrders) {
          return '<span class="r35-badge r35-badge-warn">🟡 Đang chờ xác minh phiên TikTok (Đã nhận đơn qua Collector/CSV)</span>';
        }
        return '<span class="r35-badge r35-badge-warn">🟡 Đang chờ xác minh phiên TikTok — chưa thể đồng bộ tự động</span>';
      case 'COLLECTOR_HEARTBEAT_ONLY':
        return '<span class="r35-badge r35-badge-warn">🟡 Máy tính có tín hiệu nhưng chưa xác minh Seller Center</span>';
      case 'WAITING_USER_LOGIN':
        return '<span class="r35-badge r35-badge-warn">🟡 Đã mở Seller Center — chờ chủ shop tự đăng nhập</span>';
      case 'SYNCING_READ_ONLY':
        return '<span class="r35-badge r35-badge-verified">🔄 Đang đọc dữ liệu chỉ đọc</span>';
      case 'PAUSED_PC_OFFLINE':
        return '<span class="r35-badge r35-badge-warn">⏸️ Máy tính offline (Chờ bật Chrome & collector)</span>';
      case 'REAUTH_REQUIRED':
        return '<span class="r35-badge r35-badge-missing">⚠️ Cần đăng nhập lại trên Seller Center</span>';
      case 'SESSION_EXPIRED':
        return '<span class="r35-badge r35-badge-missing">🔴 Phiên Seller Center đã hết hạn</span>';
      case 'SYNC_STALE':
        return '<span class="r35-badge r35-badge-warn">⏳ Đồng bộ chậm (&gt;24h)</span>';
      case 'SYNC_ERROR':
        return '<span class="r35-badge r35-badge-missing">✕ Lỗi đồng bộ</span>';
      case 'DISCONNECTED':
        return '<span class="r35-badge">⚪ Đã ngắt kết nối Seller Center</span>';
      default:
        return '<span class="r35-badge">⚪ Chưa đăng nhập Seller Center</span>';
    }
  }

  function getRowStatusText(status, data) {
    const providerState = resolveProviderConnectionState(status, data);
    const hasSyncedOrders = Boolean(data && data.lastSuccessAt && Number(data.lastSyncOrdersCount || 0) > 0);
    switch (status) {
      case 'CONNECTED_VERIFIED':
        return hasSyncedOrders
          ? `${PROVIDER_LABEL} [CONNECTED] · 🟢 Đã xác minh & có đơn`
          : `${PROVIDER_LABEL} [VERIFIED] · 🟢 Phiên Seller Center đã xác minh`;
      case 'MANUAL_LOGIN_REPORTED_UNVERIFIED':
        return `${PROVIDER_LABEL} [${providerState}] · 🟡 Đang chờ xác minh phiên TikTok`;
      case 'COLLECTOR_HEARTBEAT_ONLY':
        return `${PROVIDER_LABEL} [${providerState}] · 🟡 PC có tín hiệu — chưa xác minh Seller Center`;
      case 'WAITING_USER_LOGIN':
        return `${PROVIDER_LABEL} [${providerState}] · 🟡 Đã mở Seller Center`;
      case 'SYNCING_READ_ONLY':
        return `${PROVIDER_LABEL} [SYNCING] · 🔄 Đang đọc dữ liệu chỉ đọc`;
      case 'PAUSED_PC_OFFLINE':
        return `${PROVIDER_LABEL} [BLOCKED] · ⏸️ Máy tính offline`;
      case 'REAUTH_REQUIRED':
        return `${PROVIDER_LABEL} [BLOCKED] · ⚠️ Cần đăng nhập lại Seller Center`;
      case 'SESSION_EXPIRED':
        return `${PROVIDER_LABEL} [BLOCKED] · 🔴 Phiên Seller Center hết hạn`;
      case 'SYNC_STALE':
        return `${PROVIDER_LABEL} [${providerState}] · ⏳ Đồng bộ Seller Center chậm (>24h)`;
      case 'SYNC_ERROR':
        return `${PROVIDER_LABEL} [BLOCKED] · ✕ Lỗi đồng bộ Seller Center`;
      case 'DISCONNECTED':
        return `${PROVIDER_LABEL} [BLOCKED] · ⚪ Đã ngắt kết nối Seller Center`;
      default:
        return `${PROVIDER_LABEL} [${providerState}] · ⚪ Chưa đăng nhập Seller Center`;
    }
  }

  function getOfficialApiBadge(shopRecord) {
    if (shopRecord && shopRecord.officialPartnerApiAuthorized) {
      return '<span class="r35-badge r35-badge-verified">🟢 Official Partner API (OAuth): Đã ủy quyền</span>';
    }
    return '<span class="r35-badge">⚪ Official Partner API (OAuth): Chưa ủy quyền (Tách biệt phiên trình duyệt)</span>';
  }

  function updateShopTableTikTokBadges() {
    const tbody = document.getElementById('shop-table-tbody');
    if (!tbody) return;
    const rows = tbody.querySelectorAll('tr[data-shoptype="tiktok"]');
    rows.forEach((tr) => {
      const canonicalId = (tr.getAttribute('data-canonical-shopid') || '').trim();
      const isSelected = Boolean(state.shopId && canonicalId && canonicalId === state.shopId);
      tr.style.outline = isSelected ? '2px solid #0f172a' : '';
      tr.style.background = isSelected ? '#f8fafc' : '';
      const badgeEl = tr.querySelector('.tt-row-bridge-status[data-tt-bridge-shop]');
      if (!badgeEl) return;
      if (!canonicalId) {
        badgeEl.textContent = '⚠️ Thiếu Shop ID chuẩn';
        return;
      }
      const data = Object.prototype.hasOwnProperty.call(state.statusesByShopId, canonicalId)
        ? state.statusesByShopId[canonicalId]
        : null;
      const eff = data ? (data.effectiveStatus || data.storedStatus || data.status || 'NOT_CONNECTED') : 'NOT_CONNECTED';
      badgeEl.textContent = getRowStatusText(eff, data);
    });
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
      3. Hoặc chạy collector hợp lệ trên PC đã cấp <code>TIKTOK_BRIDGE_SECRET</code>:<br/>
      <pre style="background:#1e293b;color:#e2e8f0;padding:8px;border-radius:4px;overflow-x:auto;margin:6px 0;">node ops/dev/tiktok-chrome-bridge-collector.mjs --mode launch --shop-id ${safeShopArg}
node ops/dev/tiktok-chrome-bridge-collector.mjs --mode report-manual-login --shop-id ${safeShopArg} --masked-identity &lt;email_hoac_sdt&gt; --confirm-manual-login true</pre>
      <em>Lưu ý: Chờ chủ shop đăng nhập / đang chờ xác minh phiên TikTok không phải xác minh phiên thành công và không phải ủy quyền Official Partner API (OAuth). Đồng bộ đơn chỉ thực hiện khi có chứng thực hợp lệ hoặc khi nhập CSV từ Seller Center.</em>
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
              <h3 style="margin:0;font-size:16px;color:#0f172a;">🎵 ${PROVIDER_LABEL}</h3>
              <div style="font-size:12.5px;color:#64748b;margin-top:4px;">
                Vui lòng đăng nhập tài khoản nhân viên / Chủ sở hữu OmiHub để xem đúng Shop ID TikTok và thực hiện kết nối Seller Center chính thức.
              </div>
            </div>
            <button type="button" id="r35-btn-bridge-staff-login" class="r35-btn r35-btn-primary" onclick="window.openOmihubStaffLoginModal && window.openOmihubStaffLoginModal()">
              🔑 Đăng nhập OmiHub để thao tác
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
              <h3 style="margin:0;font-size:16px;color:#0f172a;">🎵 ${PROVIDER_LABEL}</h3>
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
      sourceMode: 'SELLER_CENTER_CHROME_OR_CSV_BRIDGE',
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
    const noticeHtml = state._launchNoticeByShopId[state.shopId] || '';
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
      <div class="r35-card" id="r35-tiktok-bridge-card" data-selected-shopid="${escapeHtml(state.shopId)}" data-provider-state="${escapeHtml(providerState)}" style="border-left:4px solid #0f172a;scroll-margin-top:88px;">
        <div class="r35-header-bar">
          <div>
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
              <h3 style="margin:0;font-size:16px;color:#0f172a;">🎵 ${PROVIDER_LABEL}${activeShop ? ` — ${escapeHtml(activeShop.name)}` : ''}</h3>
              ${getProviderStatePill(providerState)}
              ${getStatusBadge(status, data)}
            </div>
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:6px;">
              ${getOfficialApiBadge(activeShop)}
              <span style="font-size:12px;color:#475569;">Shop ID chuẩn: <code id="r35-bridge-active-shop-id">${escapeHtml(state.shopId)}</code></span>
            </div>
            <div style="font-size:12px;color:#64748b;margin-top:4px;">
              Profile cô lập: <code>${escapeHtml(data.profileKey || 'Chưa khởi tạo')}</code> · Nguồn: <code id="r35-bridge-source-mode">${escapeHtml(data.sourceMode || 'SELLER_CENTER_CHROME_OR_CSV_BRIDGE')}</code> · Đăng nhập trực tiếp trên ${OFFICIAL_SELLER_CENTER_URL} (không lưu mật khẩu/cookie vào OmiHub)
            </div>
            ${shopOptionsHtml}
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            <button type="button" id="r35-btn-open-csv-modal" class="r35-btn" onclick="window.OmiHubTikTokBridge.openCsvModal()">📁 Nhập đơn bằng CSV</button>
          </div>
        </div>

        <div style="display:grid;grid-template-columns:repeat(auto-fit, minmax(200px, 1fr));gap:12px;margin:14px 0;background:#f8fafc;padding:12px;border-radius:8px;">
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
            <div style="font-weight:600;font-size:13px;color:#0f172a;">${data.lastSuccessAt ? new Date(data.lastSuccessAt).toLocaleString('vi-VN') : 'Chưa đồng bộ đơn'} (${Number(data.lastSyncOrdersCount || 0)} đơn)</div>
          </div>
          ${(data.lastError || state._lastErrorMessage) ? `
            <div style="grid-column:1/-1;color:#dc2626;font-size:12px;">
              ⚠️ Lưu ý: ${escapeHtml(data.lastError || state._lastErrorMessage)}
            </div>
          ` : ''}
        </div>

        <div class="r35-toolbar" style="margin-top:10px;">
          ${isIos ? `
            <div id="r35-mobile-collector-notice" style="flex:1 1 100%;font-size:12.5px;color:${offlineWarning ? '#92400e' : '#1e3a8a'};background:${offlineWarning ? '#fffbeb' : '#eff6ff'};border:1px solid ${offlineWarning ? '#fde68a' : '#bfdbfe'};padding:10px 12px;border-radius:6px;line-height:1.45;">
              📱 <strong>Chế độ iPhone / Di động:</strong> Phiên trình duyệt trên điện thoại <strong>không tự xác thực collector trên máy tính</strong>.
              <br/>• Heartbeat máy tính gần nhất: <strong>${escapeHtml(heartbeatTimeText)}</strong>${offlineWarning ? ' · ⚠️ <strong>Cảnh báo máy tính đang offline hoặc chưa xác minh.</strong>' : ''}
            </div>
            <a href="${OFFICIAL_SELLER_CENTER_URL}" id="r35-link-official-seller-center-mobile" target="_blank" rel="noopener noreferrer" class="r35-btn" style="text-decoration:none;display:inline-flex;align-items:center;">
              Mở Seller Center chính thức ↗
            </a>
            <button type="button" id="r35-btn-bridge-reauth-mobile" class="r35-btn r35-btn-primary" onclick="window.OmiHubTikTokBridge.requestReauthMobile()">
              Yêu cầu đăng nhập lại trên máy tính
            </button>
            <button type="button" id="r35-btn-bridge-disconnect-mobile" class="r35-btn" style="color:#dc2626;" onclick="window.OmiHubTikTokBridge.disconnect()">
              Ngắt kết nối
            </button>
          ` : `
            <button type="button" id="r35-btn-bridge-connect" class="r35-btn r35-btn-primary" onclick="window.OmiHubTikTokBridge.connect()">
              1. Đăng nhập TikTok Shop (Chrome cô lập)
            </button>
            <a href="${OFFICIAL_SELLER_CENTER_URL}" id="r35-link-official-seller-center" target="_blank" rel="noopener noreferrer" class="r35-btn" style="text-decoration:none;display:inline-flex;align-items:center;">
              2. Mở Seller Center ↗
            </a>
            <button type="button" id="r35-btn-bridge-verify" class="r35-btn" onclick="window.OmiHubTikTokBridge.verifySession()">
              3. Kiểm tra phiên
            </button>
            <button type="button" id="r35-btn-bridge-sync" class="r35-btn" onclick="window.OmiHubTikTokBridge.syncReadOnly()">
              4. Đồng bộ thử chỉ đọc
            </button>
            <button type="button" id="r35-btn-bridge-reauth" class="r35-btn" onclick="window.OmiHubTikTokBridge.reauth()">
              Đăng nhập lại
            </button>
            <button type="button" id="r35-btn-bridge-disconnect" class="r35-btn" style="color:#dc2626;" onclick="window.OmiHubTikTokBridge.disconnect()">
              Ngắt kết nối
            </button>
          `}
        </div>

        <div id="r35-bridge-launch-notice" style="${!isIos && noticeHtml ? 'display:block;' : 'display:none;'}margin-top:12px;padding:12px;background:#fffbeb;border:1px solid #fef3c7;border-radius:6px;font-size:12.5px;line-height:1.5;">${!isIos ? noticeHtml : ''}</div>
      </div>

      <div id="r35-modal-tiktok-csv" class="r35-modal-backdrop" style="display:none;">
        <div class="r35-modal-box" style="max-width:550px;">
          <div class="r35-modal-header">
            <h3 style="margin:0;font-size:16px;">Nhập đơn TikTok CSV — ${escapeHtml(activeShop ? activeShop.name : state.shopId)} (<code>${escapeHtml(state.shopId)}</code>)</h3>
            <button type="button" class="r35-btn r35-btn-sm" onclick="window.OmiHubTikTokBridge.closeCsvModal()">✕</button>
          </div>
          <div class="r35-modal-body">
            <div style="font-size:12.5px;color:#64748b;margin-bottom:12px;">
              Chọn file CSV xuất từ TikTok Shop Seller Center chính thức. Đơn sẽ nạp đúng vào Shop ID <code>${escapeHtml(state.shopId)}</code> và bỏ qua trùng lặp.
            </div>
            <input type="file" id="r35-tiktok-csv-file" accept=".csv" class="r35-input" onchange="window.OmiHubTikTokBridge.onCsvFileSelected(event)" />
            <div style="margin:10px 0 4px 0;font-size:12px;color:#64748b;">Hoặc dán trực tiếp nội dung CSV vào ô dưới:</div>
            <textarea id="tt-csv-textarea" class="r35-input" style="height:80px;font-family:monospace;font-size:12px;" placeholder="Order ID,Order Status,Seller SKU,Quantity..."></textarea>
            <button type="button" id="btn-tt-csv-preview" class="r35-btn r35-btn-sm" style="margin-top:6px;" onclick="window.OmiHubTikTokBridge.previewCsvText()">Xem trước CSV</button>
            <div id="r35-csv-preview-info" style="margin-top:12px;font-size:12.5px;"></div>
          </div>
          <div class="r35-modal-footer">
            <button type="button" class="r35-btn" onclick="window.OmiHubTikTokBridge.closeCsvModal()">Đóng</button>
            <button type="button" id="r35-btn-csv-commit" class="r35-btn r35-btn-primary" style="display:none;" onclick="window.OmiHubTikTokBridge.commitCsv()">Xác nhận nhập đơn</button>
          </div>
        </div>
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

  async function previewCsvContent(text) {
    const sid = String(state.shopId || '').trim();
    const info = document.getElementById('r35-csv-preview-info');
    const commitBtn = document.getElementById('r35-btn-csv-commit');
    if (!sid) {
      if (info) info.innerHTML = '<span style="color:#dc2626;">✕ Vui lòng chọn một gian hàng TikTok Shop hợp lệ trước khi nhập CSV.</span>';
      if (commitBtn) commitBtn.style.display = 'none';
      return;
    }
    const res = await apiRequest('POST', '/api/v1/channels/tiktok/import-csv', {
      body: { shopId: sid, csvText: text, commit: false },
    });
    if (res.ok && res.json && res.json.data) {
      const d = res.json.data;
      const validCount =
        typeof d.validCount === 'number'
          ? d.validCount
          : (typeof d.totalOrders === 'number'
            ? d.totalOrders
            : ((d.parseResult && Array.isArray(d.parseResult.validOrders)) ? d.parseResult.validOrders.length : 0));
      const rejectedCount =
        typeof d.rejectedCount === 'number'
          ? d.rejectedCount
          : ((d.parseResult && Array.isArray(d.parseResult.rejectedRows)) ? d.parseResult.rejectedRows.length : 0);
      if (validCount > 0) {
        if (info) {
          info.innerHTML = `<span style="color:#16a34a;font-weight:600;">✓ Đã đọc ${validCount} đơn hàng hợp lệ cho shop <code>${escapeHtml(sid)}</code>${rejectedCount > 0 ? ` (${rejectedCount} dòng bỏ qua)` : ''}. Sẵn sàng nhập.</span>`;
        }
        state._pendingCsvText = text;
        if (commitBtn) commitBtn.style.display = 'inline-block';
      } else {
        if (info) info.innerHTML = '<span style="color:#dc2626;">✕ Không tìm thấy đơn hàng hợp lệ trong CSV TikTok Seller Center.</span>';
        if (commitBtn) commitBtn.style.display = 'none';
      }
    } else {
      const errMsg = (res.json && res.json.error && res.json.error.message) || 'File CSV không hợp lệ hoặc không đúng mẫu TikTok Seller Center.';
      if (info) info.innerHTML = `<span style="color:#dc2626;">✕ ${escapeHtml(errMsg)}</span>`;
      if (commitBtn) commitBtn.style.display = 'none';
    }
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
        return this.connect(cleanId);
      }
      return Promise.resolve();
    },

    openShopVerify: async function (shopId) {
      const cleanId = typeof shopId === 'string' ? shopId.trim() : '';
      if (!cleanId) return;
      await this.selectShop(cleanId, { scroll: true });
      return this.verifySession(cleanId);
    },

    openShopCsv: async function (shopId) {
      const cleanId = typeof shopId === 'string' ? shopId.trim() : '';
      if (!cleanId) return;
      await this.selectShop(cleanId, { scroll: true });
      this.openCsvModal();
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

    connect: async function (explicitShopId) {
      const sid = String(explicitShopId || state.shopId || '').trim();
      if (!sid) {
        notifyToast('⚠️ Chưa chọn gian hàng TikTok Shop hợp lệ.');
        return { ok: false, status: 400, data: null, error: 'Chưa chọn gian hàng TikTok Shop hợp lệ.' };
      }
      state.shopId = sid;
      try {
        const res = await apiRequest('POST', '/api/v1/channels/tiktok/bridge/connect', {
          body: { shopId: sid },
        });
        if (res.ok && res.json && res.json.data) {
          state._launchNoticeByShopId[sid] = buildLaunchNoticeHtml(sid, res.json.data);
          state.statusesByShopId[sid] = res.json.data;
          state.bridgeData = res.json.data;
          await loadStatus(sid);
          return { ok: true, status: res.status, data: res.json.data, error: null };
        }
        const errMsg = (res.json && res.json.error && res.json.error.message) || `Lỗi khởi tạo kết nối TikTok Shop (HTTP ${res.status || 0})`;
        state._lastErrorMessage = errMsg;
        notifyToast(errMsg);
        renderCard();
        return { ok: false, status: res.status || 0, data: null, error: errMsg };
      } catch (err) {
        const errMsg = (err && err.message) || 'Không thể kết nối máy chủ OmiHub';
        state._lastErrorMessage = errMsg;
        notifyToast(errMsg);
        renderCard();
        return { ok: false, status: 0, data: null, error: errMsg };
      }
    },

    verifySession: async function (explicitShopId) {
      const sid = String(explicitShopId || state.shopId || '').trim();
      if (!sid) {
        notifyToast('⚠️ Chưa chọn gian hàng TikTok Shop hợp lệ.');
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
            ? '🟢 Phiên Seller Center đã được xác minh hợp lệ (Tách biệt Official Partner API)'
            : d.status === 'MANUAL_LOGIN_REPORTED_UNVERIFIED'
              ? '🟡 Đang chờ xác minh phiên TikTok — chưa có chứng thực máy chủ (Tách biệt Official Partner API)'
              : d.status === 'WAITING_USER_LOGIN'
                ? '🟡 Đã mở Seller Center — chờ chủ shop tự đăng nhập (Tách biệt Official Partner API)'
                : d.status === 'COLLECTOR_HEARTBEAT_ONLY'
                  ? '🟡 Máy tính có tín hiệu nhưng chưa xác minh đăng nhập Seller Center'
                  : `🟡 Chưa xác minh được phiên Seller Center (${d.reason || d.status || 'chưa có tín hiệu'})`;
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
            'Worker không tự kéo đơn trực tiếp — đồng bộ khi collector đẩy snapshot HMAC hoặc nhập CSV'
        );
      } else {
        notifyToast((res.json && res.json.error && res.json.error.message) || 'Lỗi kiểm tra đồng bộ');
      }
    },

    reauth: async function (explicitShopId) {
      const sid = String(explicitShopId || state.shopId || '').trim();
      if (!sid) return;
      const res = await apiRequest('POST', '/api/v1/channels/tiktok/bridge/reauth', {
        body: { shopId: sid, requestedFrom: 'web' },
      });
      if (res.ok && res.json && res.json.data) {
        state.statusesByShopId[sid] = res.json.data;
        state.bridgeData = res.json.data;
        await loadStatus(sid);
        notifyToast('⚠️ Đã chuyển trạng thái sang CẦN ĐĂNG NHẬP LẠI Seller Center');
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
        notifyToast('📱 Đã gửi thông báo yêu cầu đăng nhập lại trên máy tính.');
      } else {
        notifyToast((res.json && res.json.error && res.json.error.message) || 'Không thể gửi yêu cầu từ thiết bị di động');
      }
    },

    disconnect: async function (explicitShopId) {
      const sid = String(explicitShopId || state.shopId || '').trim();
      if (!sid) return;
      if (
        typeof confirm === 'function' &&
        !confirm('Bạn có chắc chắn muốn ngắt kết nối Seller Center Bridge? (Đơn hàng và tồn kho hiện tại sẽ không bị ảnh hưởng)')
      ) {
        return;
      }
      const res = await apiRequest('POST', '/api/v1/channels/tiktok/bridge/disconnect', {
        body: { shopId: sid, confirmed: true },
      });
      if (res.ok && res.json && res.json.data) {
        state.statusesByShopId[sid] = res.json.data;
        state.bridgeData = res.json.data;
        await loadStatus(sid);
        notifyToast('⚪ Đã ngắt kết nối Seller Center Bridge an toàn.');
      } else {
        notifyToast((res.json && res.json.error && res.json.error.message) || 'Lỗi ngắt kết nối');
      }
    },

    openCsvModal: function () {
      const modal = document.getElementById('r35-modal-tiktok-csv');
      const info = document.getElementById('r35-csv-preview-info');
      const commitBtn = document.getElementById('r35-btn-csv-commit');
      if (modal) {
        modal.classList.add('open');
        modal.style.display = 'flex';
      }
      if (info) info.innerHTML = '';
      if (commitBtn) commitBtn.style.display = 'none';
    },

    closeCsvModal: function () {
      const modal = document.getElementById('r35-modal-tiktok-csv');
      if (modal) {
        modal.classList.remove('open');
        modal.style.display = 'none';
      }
    },

    onCsvFileSelected: function (event) {
      const file = event && event.target && event.target.files && event.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = function (e) {
        const text = e && e.target ? String(e.target.result || '') : '';
        return previewCsvContent(text);
      };
      reader.readAsText(file);
    },

    previewCsvText: async function () {
      const text = (document.getElementById('tt-csv-textarea')?.value || '').trim();
      if (!text) return;
      return previewCsvContent(text);
    },

    commitCsv: async function () {
      const sid = String(state.shopId || '').trim();
      const text = state._pendingCsvText || (document.getElementById('tt-csv-textarea')?.value || '').trim();
      if (!sid || !text) return;
      const res = await apiRequest('POST', '/api/v1/channels/tiktok/import-csv', {
        body: { shopId: sid, csvText: text, commit: true },
      });
      if (res.ok && res.json && res.json.data) {
        const d = res.json.data;
        state._pendingCsvText = null;
        window.OmiHubTikTokBridge.closeCsvModal();
        notifyToast(`✓ Đã nhập ${d.committedCount ?? 0} đơn mới (bỏ qua ${d.duplicateCount ?? 0} đơn trùng) cho shop ${sid}.`);
        loadStatus(sid);
      } else {
        const info = document.getElementById('r35-csv-preview-info');
        const errMsg = (res.json && res.json.error && res.json.error.message) || 'Lỗi nhập đơn CSV';
        if (info) info.innerHTML = `<span style="color:#dc2626;">✕ ${escapeHtml(errMsg)}</span>`;
        notifyToast(`✕ ${errMsg}`);
      }
    },

    getOfficialSellerCenterUrl: function () {
      return OFFICIAL_SELLER_CENTER_URL;
    },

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
