/**
 * OmiHub Dashboard Server-Gate Bootloader (R39 Slice B)
 * Verifies session on server via GET /api/v1/auth/app-shell BEFORE loading protected HTML or feature modules.
 */
(function (window, document) {
  'use strict';

  var gate = window.OmiHubAdminGate;
  if (!gate) return;

  gate.installLogoutLifecycleGuards({ allowUnauthenticated: false });

  function ensureMobileWebAppMeta() {
    if (!document || !document.head || typeof document.createElement !== 'function') return;
    var tags = [
      { name: 'apple-mobile-web-app-capable', content: 'yes' },
      { name: 'theme-color', content: '#0B1A33' },
    ];
    for (var i = 0; i < tags.length; i++) {
      var selector = 'meta[name="' + tags[i].name + '"]';
      if (!document.head.querySelector || !document.head.querySelector(selector)) {
        var meta = document.createElement('meta');
        meta.setAttribute('name', tags[i].name);
        meta.setAttribute('content', tags[i].content);
        document.head.appendChild(meta);
      }
    }
    var resolvedApi = gate && typeof gate.resolveApiBaseUrl === 'function' ? gate.resolveApiBaseUrl() : '';
    if (resolvedApi && (!document.head.querySelector || !document.head.querySelector('link[rel="preconnect"][href="' + resolvedApi + '"]'))) {
      var preconnect = document.createElement('link');
      preconnect.setAttribute('rel', 'preconnect');
      preconnect.setAttribute('href', resolvedApi);
      preconnect.setAttribute('crossorigin', 'anonymous');
      document.head.appendChild(preconnect);
    }
  }
  ensureMobileWebAppMeta();

  var apiBaseUrl = gate.resolveApiBaseUrl();
  window.__OMIHUB_API_BASE__ = apiBaseUrl;
  window.SHV_API = apiBaseUrl;
  window.__OMIHUB_LIVE_STATE__ = window.__OMIHUB_LIVE_STATE__ || {
    apiBaseUrl: apiBaseUrl,
    connected: false,
    lastHealth: null,
    stats: null,
    shops: [],
    orders: [],
    bots: [],
  };

  var AUTHENTICATED_SCRIPTS = [
    './js/dashboard/omihub-live-bootstrap.js',
    './js/orders/orders-router.js',
    './js/orders/orders-desktop-view.js',
    './js/orders/orders-mobile-webapp.js',
    './js/orders/order-row-enhancements.js',
    './js/orders/order-returns-manager.js',
    './js/orders/order-print-manager.js',
    './js/orders/order-warehouse-ops.js',
    './js/orders/order-finance-detail.js',
    './js/orders/order-fulfillment.js',
    './js/packing-recorder/packing-recorder.js',
    './js/analytics/sales-report.js',
    './js/inventory/inventory-core-state.js',
    './js/inventory/inventory-ledger.js',
    './js/inventory/inventory-subtabs-mobile.js',
    './js/inventory/inventory-shop-pool-view.js',
    './js/inventory/warehouse-inventory.js',
    './js/channels/tiktok-chrome-connect.js',
    './js/auth/owner-access.js',
    './js/orders/order-period-history.js',
    './js/orders/order-fulfillment-mobile.js',
    './js/scanner/omihub-camera-scanner.js',
    './js/dashboard/omihub-live-hydrate.js',
  ];

  function loadScriptsParallelOrdered(sources) {
    return Promise.all(
      sources.map(function (src) {
        return new Promise(function (resolve, reject) {
          var script = document.createElement('script');
          script.src = src;
          script.async = false;
          script.onload = function () { resolve(); };
          script.onerror = function () { reject(new Error('Failed to load module: ' + src)); };
          document.body.appendChild(script);
        });
      })
    );
  }

  function showBootFailure(message) {
    var bootScreen = document.getElementById('omihub-auth-boot-screen');
    if (!bootScreen) return;
    var sub = bootScreen.querySelector('.omihub-auth-boot-sub');
    if (sub) sub.textContent = message;
    if (!document.getElementById('omihub-boot-retry-actions')) {
      var wrap = document.createElement('div');
      wrap.id = 'omihub-boot-retry-actions';
      wrap.style.cssText = 'display:flex; gap:8px; justify-content:center; margin-top:16px;';
      var retryBtn = document.createElement('button');
      retryBtn.type = 'button';
      retryBtn.textContent = 'Thử lại';
      retryBtn.style.cssText = 'padding:8px 14px; border-radius:8px; border:0; background:#FF6B00; color:#fff; font-weight:700; cursor:pointer;';
      retryBtn.addEventListener('click', function () { window.location.reload(); });
      var loginBtn = document.createElement('button');
      loginBtn.type = 'button';
      loginBtn.textContent = 'Về trang đăng nhập';
      loginBtn.style.cssText = 'padding:8px 14px; border-radius:8px; border:1px solid #475569; background:transparent; color:#e2e8f0; font-weight:600; cursor:pointer;';
      loginBtn.addEventListener('click', function () { gate.clearSessionAndRedirectToLogin({ reason: 'session_required' }); });
      wrap.appendChild(retryBtn);
      wrap.appendChild(loginBtn);
      var card = bootScreen.querySelector('.omihub-auth-boot-card');
      if (card) card.appendChild(wrap);
    }
  }

  async function bootDashboardGate() {
    var rawSearch = window.location.search || '';
    var rawHash = window.location.hash || '';
    if (rawSearch.indexOf('owner_setup_token=') !== -1 || rawHash.indexOf('owner_setup_token=') !== -1) {
      window.location.replace('/login' + rawSearch + rawHash);
      return;
    }

    var token = gate.getStaffToken();
    if (!token) {
      gate.clearAllSessionData();
      gate.redirectToLogin({ reason: 'session_required' });
      return;
    }

    var res;
    try {
      res = await gate.apiFetch(apiBaseUrl, 'GET', '/api/v1/auth/app-shell', { token: token });
    } catch (_) {
      showBootFailure('Không thể kết nối máy chủ xác thực OmiHub. Vui lòng kiểm tra mạng.');
      return;
    }

    if (!res.ok || !res.json || !res.json.data || typeof res.json.data.shellHtml !== 'string') {
      var reason = res.status === 401 ? 'expired' : 'session_required';
      gate.clearSessionAndRedirectToLogin({ reason: reason });
      return;
    }

    var payload = res.json.data;
    window.__OMIHUB_AUTH_SHELL__ = {
      user: payload.user || null,
      navigation: payload.navigation || null,
      features: payload.features || null,
      shellVersion: payload.shellVersion || 'r39-auth-shell-v1',
    };

    var host = document.getElementById('omihub-app-host');
    if (!host) {
      showBootFailure('Không tìm thấy vùng hiển thị ứng dụng.');
      return;
    }

    if (document.body && typeof document.body.setAttribute === 'function') {
      document.body.setAttribute('data-shell-surface', window.innerWidth <= 1024 ? 'mobile' : 'desktop');
    }
    host.innerHTML = payload.shellHtml;

    var bootScreen = document.getElementById('omihub-auth-boot-screen');
    if (bootScreen) bootScreen.remove();
    host.hidden = false;

    try {
      await loadScriptsParallelOrdered(AUTHENTICATED_SCRIPTS);
      if (
        window.OmiHubDashboardBootstrap &&
        typeof window.OmiHubDashboardBootstrap.mountAndStart === 'function'
      ) {
        await window.OmiHubDashboardBootstrap.mountAndStart(window.__OMIHUB_AUTH_SHELL__);
      }
    } catch (err) {
      showBootFailure('Không thể khởi tạo giao diện vận hành: ' + (err && err.message ? err.message : 'Lỗi tải module'));
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bootDashboardGate);
  } else {
    bootDashboardGate();
  }
})(window, document);
