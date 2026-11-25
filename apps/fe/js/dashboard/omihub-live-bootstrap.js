/**
 * OmiHub Authenticated Dashboard Bootstrap & Live Edge API Controller (R39 Slice B)
 * Runs ONLY after server-verified GET /api/v1/auth/app-shell has mounted the authorized shell.
 * Enforces allowedViews routing, removes unauthenticated public preview, tracks AbortSignals,
 * and clears session + redirects to /login on any 401/revocation.
 */
(function (window, document) {
  'use strict';

  var gate = window.OmiHubAdminGate;

  var shellMeta = window.__OMIHUB_AUTH_SHELL__ || {};
  var allowedViewsList = Array.isArray(shellMeta.navigation && shellMeta.navigation.allowedViews)
    ? shellMeta.navigation.allowedViews
    : null;
  var allowedViewsSet = allowedViewsList ? new Set(allowedViewsList) : null;
  var defaultViewId = (shellMeta.navigation && shellMeta.navigation.defaultView) || 'view-sales-statistics';

  var state = {
    deviceMode: 'desktop',
    brandTheme: 'omihub',
    sidebarCollapsed: false,
    activeView: defaultViewId,
    activeDateFilter: 'today',
    activeShop: 'Tất cả shop',
    selectedOrders: new Set(),
    metrics: {
      revenue: 0,
      profit: 0,
      returns: 0,
      orders: 0,
      goodsValue: 0,
      discount: 0,
      voucher: 0,
    },
  };
  window.state = state;

  function isViewAllowed(viewId) {
    if (!viewId) return false;
    if (allowedViewsSet && !allowedViewsSet.has(viewId)) return false;
    return Boolean(document.getElementById(viewId));
  }

  function switchMainView(viewId, title, navEl) {
    var resolvedViewId = isViewAllowed(viewId) ? viewId : (isViewAllowed(defaultViewId) ? defaultViewId : null);
    if (!resolvedViewId) {
      if (allowedViewsList && allowedViewsList.length > 0 && document.getElementById(allowedViewsList[0])) {
        resolvedViewId = allowedViewsList[0];
      } else {
        return;
      }
    }

    if (resolvedViewId !== 'view-scan-packing' && window.OmiHubScanner && typeof window.OmiHubScanner.teardown === 'function') {
      window.OmiHubScanner.teardown();
    }
    document.querySelectorAll('.view-panel').forEach(function (v) { v.style.display = 'none'; });
    var target = document.getElementById(resolvedViewId);
    if (target) {
      target.style.display = 'block';
      state.activeView = resolvedViewId;
    }

    document.querySelectorAll('.menu-item, .submenu-item').forEach(function (el) { el.classList.remove('active'); });
    if (navEl && resolvedViewId === viewId) {
      navEl.classList.add('active');
      var parentGroup = navEl.closest('.menu-group');
      if (parentGroup) parentGroup.classList.add('open');
    } else {
      var matchingLink = document.querySelector('#sidebar [onclick*="' + resolvedViewId + '"]');
      if (matchingLink) {
        matchingLink.classList.add('active');
        var pg = matchingLink.closest('.menu-group');
        if (pg) pg.classList.add('open');
      }
    }

    document.querySelectorAll('.mobile-tab-btn, .mobile-tab-item').forEach(function (b) { b.classList.remove('active'); });
    var mobBtn = document.querySelector('.mobile-bottom-tabs [onclick*="' + resolvedViewId + '"]');
    if (mobBtn) mobBtn.classList.add('active');

    if (resolvedViewId === 'view-shop-list' && window.location.hash !== '#shops') {
      try { window.history.replaceState(null, '', '#shops'); } catch (_) {}
    }

    if (resolvedViewId === 'view-sales-statistics' && window.OmiHubSalesReport && window.OmiHubSalesReport.ensureLoaded) {
      window.OmiHubSalesReport.ensureLoaded();
    } else if (resolvedViewId === 'view-product-list' && window.OmiHubWarehouseInventory && window.OmiHubWarehouseInventory.ensureLoaded) {
      window.OmiHubWarehouseInventory.ensureLoaded();
    } else if (resolvedViewId === 'view-shop-list' && window.OmiHubTikTokBridge && window.OmiHubTikTokBridge.ensureLoaded) {
      window.OmiHubTikTokBridge.ensureLoaded();
    }

    if (resolvedViewId === 'view-order-list' && window.OmiHubOrderPeriodHistory && window.OmiHubOrderPeriodHistory.init) {
      window.OmiHubOrderPeriodHistory.init();
    }
    if (resolvedViewId === 'view-organization-members' && window.OmiHubOwnerAccess && window.OmiHubOwnerAccess.refreshProfile) {
      window.OmiHubOwnerAccess.refreshProfile();
    }
    if (typeof window.showToast === 'function' && resolvedViewId === viewId) {
      window.showToast('Đang mở: ' + (title || resolvedViewId));
    }
    try { window.scrollTo({ top: 0, behavior: 'smooth' }); } catch (_) {}
  }
  window.switchMainView = switchMainView;

  function resolveViewFromHash(hash) {
    var clean = String(hash || '').toLowerCase();
    if (clean === '#shops' || clean === '#view-shop-list' || clean === '#gian-hang') return ['view-shop-list', 'Quản Lý Shop'];
    if (clean === '#order-list' || clean === '#orders' || clean === '#view-order-list' || clean === '#don-hang') return ['view-order-list', 'Quản Lý Đơn Bán TMĐT'];
    if (clean === '#product-list' || clean === '#products' || clean === '#view-product-list' || clean === '#san-pham') return ['view-product-list', 'Sản Phẩm Kho'];
    if (clean === '#pos' || clean === '#pos-list' || clean === '#view-pos-list') return ['view-pos-list', 'Đơn Hàng POS'];
    if (clean === '#pos-create' || clean === '#view-pos-create') return ['view-pos-create', 'Bán Hàng Tại Quầy'];
    if (clean === '#chat' || clean === '#view-omnichannel-chat') return ['view-omnichannel-chat', 'Chat Đa Kênh'];
    if (clean === '#staff' || clean === '#view-organization-members') return ['view-organization-members', 'Nhân Sự & Phân Quyền'];
    if (clean === '#scan' || clean === '#view-scan-packing') return ['view-scan-packing', 'Quét Mã Đóng Gói'];
    if (clean === '#video' || clean === '#recorder' || clean === '#view-recorder') return ['view-recorder', 'Quay Video Đóng Hàng'];
    if (clean === '#sales-statistics' || clean === '#view-sales-statistics') return ['view-sales-statistics', 'Báo Cáo Tổng Quan'];
    if (clean.startsWith('#view-')) return [clean.slice(1), clean.slice(1)];
    return [defaultViewId, 'Tổng Quan'];
  }

  function handleHashRouting() {
    var resolved = resolveViewFromHash(window.location.hash || '');
    switchMainView(resolved[0], resolved[1]);
  }
  window.handleHashRouting = handleHashRouting;
  window.addEventListener('hashchange', handleHashRouting);

  async function quickSyncShop(shopId) {
    var list = Array.isArray(window.shopList) ? window.shopList : [];
    var s = list.find(function (x) { return x.id === shopId; });
    var name = s ? s.name : 'Shop';
    if (!s || s.status !== 'connected') {
      if (typeof window.showToast === 'function') {
        window.showToast(`⚠️ ${name}: Gian hàng chưa được kết nối hoặc token chưa xác thực.`);
      }
      return;
    }
    if (typeof window.showToast === 'function') {
      window.showToast(`🔄 Đang gửi lệnh đồng bộ đơn hàng cho ${name}...`);
    }
    try {
      var fetchFn = window.apiRequest || apiRequest;
      var res = await fetchFn('POST', `/api/v1/shops/${encodeURIComponent(s.shopId || shopId)}/sync-orders`, {
        body: { channel: s.channel },
      });
      if (!res.ok) {
        var errMsg = (typeof res.json?.error === 'object' ? (res.json?.error?.message || res.json?.error?.code) : res.json?.error)
          || res.json?.message
          || `HTTP ${res.status}`;
        if (res.status === 401) {
          handleUnauthorizedSession();
        } else if (res.status === 403 && typeof window.showToast === 'function') {
          window.showToast('❌ Không đủ quyền đồng bộ đơn hàng (HTTP 403).');
        } else if (typeof window.showToast === 'function') {
          window.showToast(`❌ Đồng bộ thất bại (${res.status}): ${errMsg}`);
        }
        return;
      }
      var count = typeof res.json?.data?.syncedCount === 'number'
        ? res.json.data.syncedCount
        : (res.json?.data?.orders?.length || res.json?.data?.count || 0);
      if (count > 0) {
        if (typeof window.showToast === 'function') {
          window.showToast(`✅ ${name}: Đồng bộ thành công, cập nhật ${count} đơn hàng từ sàn!`);
        }
        await hydrateFromLiveApi();
      } else if (typeof window.showToast === 'function') {
        window.showToast(`ℹ️ ${name}: Đồng bộ hoàn tất, không có đơn hàng mới từ sàn.`);
      }
    } catch (err) {
      if (typeof window.showToast === 'function') {
        window.showToast(`❌ Lỗi kết nối đồng bộ: ${err.message}`);
      }
    }
  }

  function escapeHtml(str) {
    if (!str) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

  function appendShopRowToTable(s) {
    var tbody = document.getElementById('shop-table-tbody');
    if (!tbody) return;
    if (tbody.querySelector(`tr[data-shopid="${s.id}"]`)) return;

    var emptyRow = document.getElementById('empty-shops-row');
    if (emptyRow) emptyRow.remove();

    var count = tbody.querySelectorAll('tr[data-shopid]').length + 1;
    var channelBadge = s.channel === 'shopee'
      ? '<span class="channel-badge shopee">🟠 Shopee</span>'
      : (s.channel === 'lazada' ? '<span class="channel-badge lazada">🔵 Lazada</span>' : '<span class="channel-badge tiktok">⚫ TikTok</span>');
    var channelIcon = s.channel === 'shopee' ? 'SHP' : (s.channel === 'lazada' ? 'LZD' : 'TTK');
    var tr = document.createElement('tr');
    var canonicalShopId = String(s.shopId || '').trim();
    tr.setAttribute('data-shopid', s.id);
    tr.setAttribute('data-canonical-shopid', canonicalShopId);
    tr.setAttribute('data-shoptype', s.channel);
    tr.setAttribute('data-region', s.region === 'VN' ? 'domestic' : 'intl');
    var rawName = s.name || '@SHOP';
    var escapedName = escapeHtml(rawName);
    var safeName = rawName.replace(/\\/g, '\\\\').replace(/'/g, "\\'");

    var statusBadge = '<span class="status-badge warning" style="background:#fef3c7; color:#b45309; border:1px solid #fde68a; padding:2px 8px; border-radius:4px; font-size:11px; font-weight:600;">⏳ Chưa xác thực</span>';
    if (s.status === 'connected') {
      statusBadge = '<span class="status-badge success" style="background:#ecfdf5; color:#15803d; border:1px solid #a7f3d0; padding:2px 8px; border-radius:4px; font-size:11px; font-weight:600;"><span class="dot-live"></span> Đã kết nối</span>';
    } else if (s.status === 'expired') {
      statusBadge = '<span class="status-badge danger" style="background:#fef2f2; color:#b91c1c; border:1px solid #fecaca; padding:2px 8px; border-radius:4px; font-size:11px; font-weight:600;">⚠️ Hết hạn token</span>';
    } else if (s.status === 'token_stored') {
      statusBadge = '<span class="status-badge info" style="background:#eff6ff; color:#1d4ed8; border:1px solid #bfdbfe; padding:2px 8px; border-radius:4px; font-size:11px; font-weight:600;">🔑 Đã lưu token</span>';
    }
    if (s.channel === 'tiktok') {
      statusBadge += `<div class="tt-row-bridge-status" data-tt-bridge-shop="${escapeHtml(canonicalShopId)}" style="margin-top:4px; font-size:10.5px; color:#475569;">${canonicalShopId ? 'Seller Center: Chưa kiểm tra' : '⚠️ Thiếu Shop ID chuẩn'}</div>`;
    }

    var expireBadge = s.expireDate
      ? `<span style="font-size:11px; font-weight:600; color:${s.status === 'connected' ? '#15803d' : '#64748b'}; background:${s.status === 'connected' ? '#ecfdf5' : '#f1f5f9'}; border:1px solid ${s.status === 'connected' ? '#a7f3d0' : '#e2e8f0'}; padding:2px 8px; border-radius:4px;">${s.expireDate}</span>`
      : '<span style="font-size:11px; font-weight:600; color:#94a3b8; background:#f8fafc; border:1px solid #e2e8f0; padding:2px 8px; border-radius:4px;">Chưa có token</span>';

    var inhouseStatus = s.auth_status === 'ACTIVE' ? 'ACTIVE' : (s.auth_status || 'Chưa gắn');
    var adsStatus = s.adsPartnerId ? 'ACTIVE' : 'Chưa gắn';
    var videoStatus = s.videoPartnerId ? 'ACTIVE' : 'Chưa gắn';
    var tiktokActionButtons = s.channel === 'tiktok'
      ? (canonicalShopId
        ? `
          <button type="button" class="btn-api-tiktok-login" data-tiktok-login-shop="${escapeHtml(canonicalShopId)}" onclick="window.OmiHubTikTokBridge && window.OmiHubTikTokBridge.openShopLogin(this.getAttribute('data-tiktok-login-shop') || '')" style="padding:4px 9px; font-size:11px; border-radius:6px; border:1px solid #0f172a; background:#0f172a; color:#ffffff; font-weight:700; cursor:pointer;" title="Đăng nhập TikTok Shop qua Seller Center chính thức">
            🎵 Đăng nhập TikTok Shop
          </button>
          <button type="button" class="btn-api-tiktok-verify" data-tiktok-verify-shop="${escapeHtml(canonicalShopId)}" onclick="window.OmiHubTikTokBridge && window.OmiHubTikTokBridge.openShopVerify(this.getAttribute('data-tiktok-verify-shop') || '')" style="padding:4px 7px; font-size:11px; border-radius:6px; border:1px solid #cbd5e1; background:#ffffff; color:#0f172a; font-weight:600; cursor:pointer;" title="Kiểm tra phiên Seller Center">
            ✓ Phiên
          </button>
          <button type="button" class="btn-api-tiktok-csv" data-tiktok-csv-shop="${escapeHtml(canonicalShopId)}" onclick="window.OmiHubTikTokBridge && window.OmiHubTikTokBridge.openShopCsv(this.getAttribute('data-tiktok-csv-shop') || '')" style="padding:4px 7px; font-size:11px; border-radius:6px; border:1px solid #cbd5e1; background:#ffffff; color:#0f172a; font-weight:600; cursor:pointer;" title="Nhập đơn CSV từ Seller Center">
            📁 CSV
          </button>
        `
        : `
          <button type="button" class="btn-api-tiktok-login" disabled style="padding:4px 9px; font-size:11px; border-radius:6px; border:1px solid #fecaca; background:#fef2f2; color:#b91c1c; font-weight:600; cursor:not-allowed;" title="Thiếu shops.shop_id chuẩn từ máy chủ">
            ⚠️ Thiếu Shop ID
          </button>
        `)
      : '';

    tr.innerHTML = `
      <td style="font-weight:600; color:#64748b;">${count}</td>
      <td>
        <div style="display:flex; align-items:center; gap:10px;">
          <div style="width:34px; height:34px; border-radius:8px; background:#f0fdf4; border:1px solid #bbf7d0; display:flex; align-items:center; justify-content:center; font-weight:700; color:#15803d; font-size:11px;">${channelIcon}</div>
          <div>
            <div style="display:flex; align-items:center; gap:6px;">
              <strong style="color:#0f172a; font-size:13px;">${escapedName}</strong>
              <span style="font-size:10px; background:${s.status === 'connected' ? '#dcfce7' : '#f1f5f9'}; color:${s.status === 'connected' ? '#15803d' : '#475569'}; font-weight:700; padding:1px 6px; border-radius:4px;">${s.status === 'connected' ? 'Hoạt động' : (s.auth_status || 'Chưa xác thực')}</span>
            </div>
            <div style="font-size:11px; color:#64748b; margin-top:3px; display:flex; gap:6px; flex-wrap:wrap; align-items:center;">
              <span style="background:${s.auth_status === 'ACTIVE' ? '#dcfce7' : '#f1f5f9'}; color:${s.auth_status === 'ACTIVE' ? '#15803d' : '#64748b'}; font-size:10px; font-weight:700; padding:1px 6px; border-radius:3px;">📦 Bán hàng: ${inhouseStatus}</span>
              <span style="background:${s.adsPartnerId ? '#dbeafe' : '#f1f5f9'}; color:${s.adsPartnerId ? '#1d4ed8' : '#64748b'}; font-size:10px; font-weight:700; padding:1px 6px; border-radius:3px;">📢 Ads: ${adsStatus}</span>
              <span style="background:${s.videoPartnerId ? '#f3e8ff' : '#f1f5f9'}; color:${s.videoPartnerId ? '#7e22ce' : '#64748b'}; font-size:10px; font-weight:700; padding:1px 6px; border-radius:3px;">🎬 Video: ${videoStatus}</span>
              <span>•</span>
              <span>Partner: <code style="color:#0f172a; font-weight:600;">${escapeHtml(s.partnerId || '-')}</code></span>
              <span>•</span>
              <span>Shop ID: <code style="color:#0284c7; font-weight:600;">${escapeHtml(canonicalShopId || '-')}</code></span>
            </div>
          </div>
        </div>
      </td>
      <td>${channelBadge}</td>
      <td>${s.region === 'VN' ? '🇻🇳 Việt Nam' : (s.country || s.region || 'Quốc tế')}</td>
      <td style="text-align:center;">${statusBadge}</td>
      <td style="text-align:center;">
        <div class="toggle-switch-wrapper" onclick="toggleShopSync(this, 'orders', '${s.id}')" title="Bật/Tắt tự động đồng bộ đơn hàng">
          <div class="toggle-switch-track ${s.syncOrders !== false ? 'active' : ''}"><div class="toggle-switch-thumb"></div></div>
          <span class="toggle-label ${s.syncOrders !== false ? 'active' : 'inactive'}">${s.syncOrders !== false ? 'Tự động' : 'Tắt đơn'}</span>
        </div>
      </td>
      <td style="text-align:center;">
        <div class="toggle-switch-wrapper" onclick="toggleShopSync(this, 'inventory', '${s.id}')" title="Bật/Tắt tự động trừ tồn kho">
          <div class="toggle-switch-track ${s.syncInventory !== false ? 'active' : ''}"><div class="toggle-switch-thumb"></div></div>
          <span class="toggle-label ${s.syncInventory !== false ? 'active' : 'inactive'}">${s.syncInventory !== false ? 'Tự động' : 'Tắt tồn'}</span>
        </div>
      </td>
      <td>${expireBadge}</td>
      <td style="text-align:right;">
        <div style="display:inline-flex; align-items:center; gap:6px; flex-wrap:wrap; justify-content:flex-end;">
          ${tiktokActionButtons}
          <button class="btn-api-add-app" onclick="openShopApiConfigModal('${s.id}', 'ads')" style="padding:4px 8px; font-size:11px; border-radius:6px; border:1px solid #bfdbfe; background:#eff6ff; color:#1d4ed8; font-weight:600; cursor:pointer;" title="Gắn thêm App Ads hoặc Video vào gian hàng này">
            + Thêm App
          </button>
          <button class="btn-api-config" onclick="openShopApiConfigModal('${s.id}')" title="Cấu hình API gian hàng">
            ⚙️ Cấu hình
          </button>
          <button class="btn-api-sync" onclick="quickSyncShop('${s.id}')" title="Đồng bộ ngay">
            🔄 Đồng bộ
          </button>
          <button class="btn-api-delete" onclick="confirmDeleteShop('${s.id}', '${safeName}')" title="Xóa và hủy liên kết gian hàng">
            🗑️ Xóa
          </button>
        </div>
      </td>
    `;
    tbody.appendChild(tr);
    if (typeof window.updateShopTabCounters === 'function') window.updateShopTabCounters();
  }

  window.escapeHtml = escapeHtml;
  window.appendShopRowToTable = appendShopRowToTable;
  window.quickSyncShop = quickSyncShop;

  var apiBaseUrl = gate ? gate.resolveApiBaseUrl() : 'https://huyvan-worker-api.nghiemchihuy.workers.dev';
  var redirectingOn401 = false;

  function handleUnauthorizedSession() {
    if (redirectingOn401) return;
    redirectingOn401 = true;
    if (gate) {
      gate.clearSessionAndRedirectToLogin({ reason: 'session_expired' });
    }
  }

  window.__OMIHUB_LIVE_STATE__ = {
    apiBaseUrl: apiBaseUrl,
    connected: false,
    lastHealth: null,
    stats: null,
    shops: [],
    orders: [],
    bots: [],
  };

  async function apiRequest(method, pathname, options) {
    var opts = options || {};
    var res = gate
      ? await gate.apiFetch(apiBaseUrl, method, pathname, opts)
      : await (async function () {
          var headers = { Accept: 'application/json' };
          if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
          var tk = (window.localStorage.getItem('omihub_staff_token') || '').trim();
          if (tk) headers.Authorization = 'Bearer ' + tk;
          var url = new URL(pathname, apiBaseUrl + '/');
          if (opts.query) {
            Object.entries(opts.query).forEach(function (kv) {
              if (kv[1] !== undefined && kv[1] !== null && String(kv[1]) !== '') url.searchParams.set(kv[0], String(kv[1]));
            });
          }
          var r = await fetch(url.toString(), {
            method: method,
            headers: headers,
            body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
            cache: 'no-store',
            signal: opts.signal,
          });
          var j = await r.json().catch(function () { return null; });
          return { ok: Boolean(r.ok && j && j.success === true), status: r.status, json: j };
        })();

    if (res && res.status === 401 && pathname !== '/api/v1/auth/login') {
      handleUnauthorizedSession();
    }
    return res;
  }
  window.apiRequest = apiRequest;

  function updateConnectionBadge(online, labelText) {
    var pill = document.getElementById('live-status-pill');
    if (!pill) return;
    if (online) {
      pill.textContent = labelText || 'Live API: ONLINE (APAC)';
      pill.style.background = 'rgba(16, 185, 129, 0.2)';
      pill.style.borderColor = 'rgba(16, 185, 129, 0.55)';
      pill.style.color = '#34d399';
    } else {
      pill.textContent = labelText || 'Edge API: Đang mất kết nối';
      pill.style.background = 'rgba(245, 158, 11, 0.2)';
      pill.style.borderColor = 'rgba(245, 158, 11, 0.5)';
      pill.style.color = '#fbbf24';
    }
  }

  async function hydrateFromLiveApi() {
    try {
      var healthRes = await apiRequest('GET', '/health');
      if (!healthRes.ok) {
        updateConnectionBadge(false);
        return window.__OMIHUB_LIVE_STATE__;
      }

      window.__OMIHUB_LIVE_STATE__.connected = true;
      window.__OMIHUB_LIVE_STATE__.lastHealth = healthRes.json.data;
      updateConnectionBadge(true, 'Live Edge API: ONLINE (' + (healthRes.json.data.region || 'APAC') + ')');

      if (window.OmiHubOrderPeriodHistory && window.OmiHubOrderPeriodHistory.init) {
        window.OmiHubOrderPeriodHistory.init();
      }
      var periodQuery = (window.OmiHubOrderPeriodHistory && window.OmiHubOrderPeriodHistory.getActiveQuery)
        ? window.OmiHubOrderPeriodHistory.getActiveQuery()
        : { scope: 'current_month', page: 1, limit: 100 };

      var reqPromises = [
        isViewAllowed('view-sales-statistics') ? apiRequest('GET', '/api/v1/dashboard/stats') : Promise.resolve({ ok: false, skipped: true }),
        (isViewAllowed('view-shop-list') || isViewAllowed('view-order-list') || isViewAllowed('view-sales-statistics'))
          ? apiRequest('GET', '/api/v1/shops')
          : Promise.resolve({ ok: false, skipped: true }),
        isViewAllowed('view-order-list') ? apiRequest('GET', '/api/v1/orders', { query: periodQuery }) : Promise.resolve({ ok: false, skipped: true }),
        isViewAllowed('view-auto-bot') ? apiRequest('GET', '/api/v1/ai/bots') : Promise.resolve({ ok: false, skipped: true }),
      ];

      var results = await Promise.all(reqPromises);
      var statsRes = results[0];
      var shopsRes = results[1];
      var ordersRes = results[2];
      var botsRes = results[3];

      if (statsRes.status === 401 || shopsRes.status === 401 || ordersRes.status === 401 || botsRes.status === 401) {
        handleUnauthorizedSession();
        return window.__OMIHUB_LIVE_STATE__;
      }

      if (statsRes.ok && statsRes.json && statsRes.json.data) {
        window.__OMIHUB_LIVE_STATE__.stats = statsRes.json.data;
        var s = statsRes.json.data;
        var ordEl = document.getElementById('metric-orders');
        if (ordEl) ordEl.innerText = (typeof s.todayOrders === 'number' ? s.todayOrders : 0).toLocaleString('vi-VN');
        var revEl = document.getElementById('metric-revenue');
        if (revEl) revEl.innerText = (typeof s.todayGmv === 'number' ? s.todayGmv : 0).toLocaleString('vi-VN') + ' ₫';
        var profEl = document.getElementById('metric-profit');
        if (profEl) profEl.innerText = '0 ₫';
      }

      var tbody = document.getElementById('shop-table-tbody');
      var headerChipText = document.getElementById('header-shops-chip-text');
      var subtitleEl = document.getElementById('shop-list-subtitle');
      var staffBadge = document.getElementById('staff-auth-badge');

      if (!shopsRes.skipped) {
        if (!shopsRes.ok) {
          if (window.OmiHubTikTokBridge && window.OmiHubTikTokBridge.syncShops) {
            window.OmiHubTikTokBridge.syncShops([], { authenticated: false });
          }
          var is403 = shopsRes.status === 403;
          var errTitle = is403
            ? 'Tài khoản không đủ quyền truy cập danh sách shop (HTTP 403: FORBIDDEN)'
            : `Lỗi tải danh sách gian hàng (HTTP ${shopsRes.status})`;
          if (headerChipText) headerChipText.innerText = '🏪 Giới hạn quyền';
          if (subtitleEl) subtitleEl.innerText = `🔒 ${errTitle}`;
          if (tbody && isViewAllowed('view-shop-list')) {
            tbody.innerHTML = `<tr id="shops-auth-error-row"><td colspan="9" style="text-align:center; padding:28px 16px; color:#dc2626;">${escapeHtml(errTitle)}</td></tr>`;
          }
        } else if (Array.isArray(shopsRes.json && shopsRes.json.data)) {
          window.__OMIHUB_LIVE_STATE__.shops = shopsRes.json.data;
          window.shopList = window.shopList || [];
          window.shopList.length = 0;
          if (tbody) tbody.innerHTML = '';

          if (shopsRes.json.data.length === 0) {
            if (tbody) {
              tbody.innerHTML = `
                <tr id="empty-shops-row">
                  <td colspan="9" style="text-align:center; padding:48px 20px; color:#64748b;">
                    <div style="font-size:36px; margin-bottom:10px;">🏪</div>
                    <div style="font-weight:700; font-size:14px; color:#0f172a;">Chưa có gian hàng nào được kết nối</div>
                    <div style="font-size:12px; margin-top:4px; margin-bottom:14px;">Hãy bấm nút bên dưới để liên kết gian hàng Shopee, TikTok Shop hoặc Lazada đầu tiên.</div>
                    <button class="btn btn-primary" onclick="openShopApiConfigModal('new')">+ Liên kết shop mới ngay</button>
                  </td>
                </tr>
              `;
            }
          } else {
            shopsRes.json.data.forEach(function (row) {
              var hasValidToken = Boolean(row.token_expire_at && row.token_expire_at > Date.now());
              var isTokenExpired = Boolean(row.token_expire_at && row.token_expire_at <= Date.now());
              var honestStatus = 'unverified';
              if (row.auth_status === 'ACTIVE' && hasValidToken) honestStatus = 'connected';
              else if (isTokenExpired) honestStatus = 'expired';
              else if (row.auth_status === 'TOKEN_STORED') honestStatus = 'token_stored';
              else if (row.auth_status) honestStatus = String(row.auth_status).toLowerCase();

              var honestExpireDate = row.token_expire_at
                ? new Date(row.token_expire_at).toLocaleDateString('vi-VN')
                : null;

              var liveShopObj = {
                id: row.id || ('shop_' + row.channel + '_' + row.shop_id),
                name: row.shop_name || ('@' + row.shop_id),
                channel: row.channel || 'shopee',
                partnerId: row.partner_id || '',
                partnerKey: row.partner_key_masked || '',
                shopId: row.shop_id || '',
                redirectUrl: row.redirect_url || '',
                appCategory: row.app_category || 'inhouse',
                adsPartnerId: row.ads_partner_id || '',
                videoPartnerId: row.video_partner_id || '',
                environment: row.environment || 'live',
                syncOrders: row.sync_orders !== 0,
                syncInventory: row.sync_inventory !== 0,
                isMain: false,
                region: 'VN',
                country: 'Việt Nam',
                type: 'domestic',
                status: honestStatus,
                auth_status: row.auth_status || 'UNVERIFIED',
                token_expire_at: row.token_expire_at || null,
                expireDate: honestExpireDate,
              };
              window.shopList.push(liveShopObj);
              appendShopRowToTable(liveShopObj);
            });
          }

          if (typeof window.updateShopTabCounters === 'function') window.updateShopTabCounters();
          if (window.OmiHubTikTokBridge && window.OmiHubTikTokBridge.syncShops) {
            await window.OmiHubTikTokBridge.syncShops(window.shopList, { authenticated: true });
          }
        }
      }

      if (ordersRes.ok && Array.isArray(ordersRes.json && ordersRes.json.data)) {
        window.__OMIHUB_LIVE_STATE__.orders = ordersRes.json.data;
        if (typeof window.renderOrdersTable === 'function') window.renderOrdersTable(ordersRes.json.data);
        if (typeof window.updateOrderTabCounters === 'function') window.updateOrderTabCounters(ordersRes.json.data);
        if (window.OmiHubOrderPeriodHistory && window.OmiHubOrderPeriodHistory.refreshSummary) {
          window.OmiHubOrderPeriodHistory.refreshSummary(ordersRes.json.meta);
        }
      }

      if (botsRes.ok && Array.isArray(botsRes.json && botsRes.json.data)) {
        window.__OMIHUB_LIVE_STATE__.bots = botsRes.json.data;
      }

      if (window.OmiHubOwnerAccess && window.OmiHubOwnerAccess.refreshProfile) {
        await window.OmiHubOwnerAccess.refreshProfile();
      } else if (staffBadge && shellMeta.user) {
        staffBadge.textContent = '👤 ' + (shellMeta.user.role || 'STAFF');
      }
    } catch (_) {
      window.__OMIHUB_LIVE_STATE__.connected = false;
      updateConnectionBadge(false);
    }
    return window.__OMIHUB_LIVE_STATE__;
  }

  function openOmihubStaffLoginModal() {
    var profile = window.OmiHubOwnerAccess && window.OmiHubOwnerAccess.getCurrentProfile
      ? window.OmiHubOwnerAccess.getCurrentProfile()
      : shellMeta.user;
    if (!gate || !gate.getStaffToken()) {
      handleUnauthorizedSession();
      return;
    }
    if (profile && profile.role === 'ADMIN' && isViewAllowed('view-organization-members')) {
      switchMainView('view-organization-members', 'Nhân Sự & Phân Quyền');
      return;
    }
    if (typeof window.showToast === 'function' && profile) {
      window.showToast('Đang đăng nhập: ' + (profile.email || '') + ' (' + (profile.role || '') + ')');
    }
  }
  window.openOmihubStaffLoginModal = openOmihubStaffLoginModal;

  function checkOAuthReturnToast() {
    try {
      var urlParams = new URLSearchParams(window.location.search);
      if (urlParams.get('auth') === 'success') {
        var ch = (urlParams.get('channel') || 'Shopee').toUpperCase();
        var sid = urlParams.get('shop_id') || '';
        setTimeout(function () {
          if (typeof window.showToast === 'function') {
            window.showToast(`🎉 Ủy quyền ${ch} thành công! (Shop ID: ${sid})`);
          }
        }, 600);
        window.history.replaceState({}, document.title, window.location.pathname + '#shops');
      }
    } catch (_) {}
  }

  window.hydrateFromLiveApi = hydrateFromLiveApi;
  window.omihubLiveApi = {
    apiBaseUrl: apiBaseUrl,
    request: apiRequest,
    hydrate: hydrateFromLiveApi,
  };

  async function mountAndStart(authShellPayload) {
    if (authShellPayload) {
      shellMeta = authShellPayload;
      allowedViewsList = Array.isArray(shellMeta.navigation && shellMeta.navigation.allowedViews)
        ? shellMeta.navigation.allowedViews
        : null;
      allowedViewsSet = allowedViewsList ? new Set(allowedViewsList) : null;
      defaultViewId = (shellMeta.navigation && shellMeta.navigation.defaultView) || 'view-sales-statistics';
    }
    handleHashRouting();
    checkOAuthReturnToast();
    if (window.OmiHubOrderPeriodHistory && window.OmiHubOrderPeriodHistory.init) {
      window.OmiHubOrderPeriodHistory.init();
    }
    await hydrateFromLiveApi();
  }

  window.OmiHubDashboardBootstrap = {
    mountAndStart: mountAndStart,
  };
})(window, document);
