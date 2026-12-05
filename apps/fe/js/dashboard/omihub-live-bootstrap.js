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

  var SHELL_SVG = {
    chart: '<svg width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.75" viewBox="0 0 24 24"><path d="M3 3v18h18M18 9l-5 5-4-4-3 3"/></svg>',
    orders: '<svg width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.75" viewBox="0 0 24 24"><path d="M6 2L3 6v14a2 2 0 002 2h14a2 2 0 002-2V6l-3-4zM3 6h18M16 10a4 4 0 01-8 0"/></svg>',
    box: '<svg width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.75" viewBox="0 0 24 24"><path d="M21 16V8a2 2 0 00-1-1.73l-7-4a2 2 0 00-2 0l-7 4A2 2 0 003 8v8a2 2 0 001 1.73l7 4a2 2 0 002 0l7-4A2 2 0 0021 16z"/></svg>',
    warn: '<svg width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.75" viewBox="0 0 24 24"><path d="M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>',
    scan: '<svg width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.75" viewBox="0 0 24 24"><rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/><path d="M14 14h3v3h-3zM20 14v3M14 20h6"/></svg>',
    video: '<svg width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.75" viewBox="0 0 24 24"><polygon points="23 7 16 12 23 17 23 7"/><rect x="1" y="5" width="15" height="14" rx="2"/></svg>',
    shop: '<svg width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.75" viewBox="0 0 24 24"><path d="M3 21h18M3 7v1a3 3 0 006 0V7m0 1a3 3 0 006 0V7m0 1a3 3 0 006 0V7H3l2-4h14l2 4M5 21V10.85M19 21V10.85M9 21v-4a2 2 0 012-2h2a2 2 0 012 2v4"/></svg>',
    staff: '<svg width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.75" viewBox="0 0 24 24"><path d="M20 21v-2a4 4 0 00-4-4H8a4 4 0 00-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>',
    menu: '<svg width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.75" viewBox="0 0 24 24"><path d="M4 6h16M4 12h16M4 18h16"/></svg>',
    bell: '<svg width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.75" viewBox="0 0 24 24"><path d="M18 8A6 6 0 006 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 01-3.46 0"/></svg>',
  };

  var SHELL_VIEW_META = {
    'view-sales-statistics': { hash: '#sales-statistics', shortTitle: 'Báo cáo', title: 'Báo cáo hiệu suất', icon: SHELL_SVG.chart },
    'view-order-list': { hash: '#order-list', shortTitle: 'Đơn hàng', title: 'Quản lý đơn hàng', icon: SHELL_SVG.orders },
    'view-product-list': { hash: '#products', shortTitle: 'Kho hàng', title: 'Sản phẩm kho', icon: SHELL_SVG.box },
    'view-stock-warning': { hash: '#stock-warning', shortTitle: 'Cảnh báo', title: 'Cảnh báo tồn kho', icon: SHELL_SVG.warn },
    'view-scan-packing': { hash: '#scan', shortTitle: 'Quét mã', title: 'Quét mã đóng gói', icon: SHELL_SVG.scan },
    'view-recorder': { hash: '#video', shortTitle: 'Video', title: 'Video đóng hàng', icon: SHELL_SVG.video },
    'view-shop-list': { hash: '#shops', shortTitle: 'Gian hàng', title: 'Gian hàng liên kết', icon: SHELL_SVG.shop },
    'view-organization-members': { hash: '#staff', shortTitle: 'Nhân sự', title: 'Nhân sự & Phân quyền', icon: SHELL_SVG.staff },
  };

  var MOBILE_TAB_PRIORITY = [
    'view-sales-statistics',
    'view-order-list',
    'view-scan-packing',
    'view-product-list',
    'view-shop-list',
    'view-stock-warning',
    'view-recorder',
    'view-organization-members',
  ];

  var lastRoutedHash = null;
  var lastRoutedOrderSub = null;

  function queryAllSafe(selector) {
    return (document && typeof document.querySelectorAll === 'function')
      ? document.querySelectorAll(selector)
      : [];
  }

  function queryOneSafe(selector) {
    return (document && typeof document.querySelector === 'function')
      ? document.querySelector(selector)
      : null;
  }

  function getElSafe(id) {
    return (document && typeof document.getElementById === 'function')
      ? document.getElementById(id)
      : null;
  }

  function escapeShellHtml(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function computeShellSurface() {
    var w = Number(window && window.innerWidth ? window.innerWidth : 0);
    return (w > 0 && w <= 1024) ? 'mobile' : 'desktop';
  }

  function toggleMobileDrawerSurface(forceState) {
    var surface = computeShellSurface();
    var drawer = getElSafe('mobile-drawer');
    var overlay = getElSafe('mobile-drawer-overlay');
    if (!drawer) return false;
    var nextOpen = surface === 'mobile'
      ? (typeof forceState === 'boolean' ? forceState : !(drawer.classList && drawer.classList.contains('active')))
      : false;
    if (drawer.classList) {
      if (nextOpen) drawer.classList.add('active');
      else drawer.classList.remove('active');
    }
    if (typeof drawer.setAttribute === 'function') {
      drawer.setAttribute('aria-hidden', nextOpen ? 'false' : 'true');
    }
    if (overlay && overlay.classList) {
      if (nextOpen) overlay.classList.add('active');
      else overlay.classList.remove('active');
    }
    if (document.body && document.body.classList) {
      if (nextOpen) document.body.classList.add('shv-drawer-open');
      else document.body.classList.remove('shv-drawer-open');
    }
    return nextOpen;
  }

  function syncShellSurface() {
    var surface = computeShellSurface();
    state.deviceMode = surface;
    if (document.body && typeof document.body.setAttribute === 'function') {
      document.body.setAttribute('data-shell-surface', surface);
    }
    var stage = getElSafe('canvas-stage');
    if (stage && stage.classList) {
      stage.classList.remove('mobile-frame-active');
      stage.classList.remove('fluid-mode');
    }
    var desktopNodes = [queryOneSafe('.view-control-bar'), getElSafe('sidebar')];
    for (var i = 0; i < desktopNodes.length; i++) {
      var dn = desktopNodes[i];
      if (dn && typeof dn.setAttribute === 'function') {
        dn.setAttribute('data-surface', 'desktop');
        dn.setAttribute('aria-hidden', surface === 'desktop' ? 'false' : 'true');
      }
    }
    var mobileNodes = [queryOneSafe('.mobile-header'), queryOneSafe('.mobile-bottom-tabs')];
    for (var j = 0; j < mobileNodes.length; j++) {
      var mn = mobileNodes[j];
      if (mn && typeof mn.setAttribute === 'function') {
        mn.setAttribute('data-surface', 'mobile');
        mn.setAttribute('aria-hidden', surface === 'mobile' ? 'false' : 'true');
      }
    }
    if (surface !== 'mobile') {
      toggleMobileDrawerSurface(false);
      if (document.body && document.body.classList) {
        document.body.classList.remove('shv-keyboard-open');
      }
    }
    return surface;
  }

  function getAllowedRenderedViews() {
    var result = [];
    var seen = Object.create(null);
    var sourceList = Array.isArray(allowedViewsList) ? allowedViewsList : [];
    for (var i = 0; i < sourceList.length; i++) {
      var vid = String(sourceList[i] || '').trim();
      if (vid && !seen[vid] && getElSafe(vid)) {
        seen[vid] = true;
        result.push(vid);
      }
    }
    if (result.length === 0) {
      var links = queryAllSafe('#sidebar-menu-nav [onclick*="switchMainView"]');
      for (var k = 0; k < links.length; k++) {
        var oc = String(links[k].getAttribute ? (links[k].getAttribute('onclick') || '') : '');
        var m = oc.match(/switchMainView\(\s*['"]([^'"]+)['"]/);
        if (m && m[1] && !seen[m[1]] && (!allowedViewsSet || allowedViewsSet.has(m[1])) && getElSafe(m[1])) {
          seen[m[1]] = true;
          result.push(m[1]);
        }
      }
    }
    return result;
  }

  function resolveShellMeta(viewId) {
    if (SHELL_VIEW_META[viewId]) return SHELL_VIEW_META[viewId];
    return { hash: '#' + viewId, shortTitle: viewId.replace(/^view-/, ''), title: viewId, icon: SHELL_SVG.box };
  }

  function syncTopbarViewContext(viewId, title, meta) {
    var dateGroup = getElSafe('topbar-date-filter-group');
    var headingEl = getElSafe('topbar-view-heading');
    var isStats = viewId === 'view-sales-statistics';
    if (dateGroup && dateGroup.style) {
      dateGroup.style.display = isStats ? 'flex' : 'none';
    }
    if (headingEl && headingEl.style) {
      headingEl.textContent = (meta && meta.title) || title || '';
      headingEl.style.display = isStats ? 'none' : 'block';
    }
  }

  function syncRoleFilteredMobileNav() {
    var allowedRendered = getAllowedRenderedViews();
    if (allowedRendered.length === 0) return;

    var tabViews = [];
    for (var i = 0; i < MOBILE_TAB_PRIORITY.length && tabViews.length < 4; i++) {
      var candidate = MOBILE_TAB_PRIORITY[i];
      if (allowedRendered.indexOf(candidate) !== -1) {
        tabViews.push(candidate);
      }
    }
    for (var j = 0; j < allowedRendered.length && tabViews.length < 4; j++) {
      if (tabViews.indexOf(allowedRendered[j]) === -1) {
        tabViews.push(allowedRendered[j]);
      }
    }

    var bottomTabs = queryOneSafe('.mobile-bottom-tabs');
    if (bottomTabs) {
      var colCount = tabViews.length + 1;
      if (bottomTabs.style && typeof bottomTabs.style.setProperty === 'function') {
        bottomTabs.style.setProperty('--shv-mobile-tab-cols', String(colCount));
      }
      var tabHtml = tabViews.map(function (vid) {
        var meta = resolveShellMeta(vid);
        var activeCls = state.activeView === vid ? ' active' : '';
        return '<button type="button" class="mobile-tab-item mobile-tab-btn' + activeCls + '" data-mobile-nav-view="' + escapeShellHtml(vid) + '" aria-label="' + escapeShellHtml(meta.title) + '" onclick="switchMainView(\'' + escapeShellHtml(vid) + '\',\'' + escapeShellHtml(meta.title) + '\');return false;">' +
          '<span class="mobile-tab-icon">' + meta.icon + '</span>' +
          '<span class="mobile-tab-label">' + escapeShellHtml(meta.shortTitle) + '</span>' +
          '</button>';
      }).join('');
      tabHtml += '<button type="button" class="mobile-tab-item mobile-tab-btn" id="btn-mobile-tab-menu" data-mobile-nav-action="drawer" aria-label="Menu" onclick="toggleMobileDrawer();return false;">' +
        '<span class="mobile-tab-icon">' + SHELL_SVG.menu + '</span><span class="mobile-tab-label">Menu</span></button>';
      bottomTabs.innerHTML = tabHtml;
    }

    var drawer = getElSafe('mobile-drawer');
    if (drawer) {
      var drawerBody = queryOneSafe('#mobile-drawer [data-mobile-drawer-list]');
      if (!drawerBody && drawer.children && drawer.children.length >= 2) {
        for (var dc = 1; dc < drawer.children.length; dc++) {
          var child = drawer.children[dc];
          if (child && child.classList && !child.classList.contains('sidebar-footer')) {
            drawerBody = child;
            break;
          }
        }
      }
      if (drawerBody) {
        drawerBody.setAttribute('data-mobile-drawer-list', 'true');
        drawerBody.innerHTML = allowedRendered.map(function (vid) {
          var meta = resolveShellMeta(vid);
          var activeCls = state.activeView === vid ? ' active' : '';
          if (vid === 'view-order-list') {
            var orderSubs = [
              ['orders', 'Quản lý đơn bán'],
              ['returns', 'Quản lý trả hàng'],
              ['print-history', 'Lịch sử in đơn'],
              ['pick-lists', 'Nhặt hàng'],
              ['handover-bills', 'Phiếu giao / nhận'],
            ];
            return '<div class="mobile-drawer-orders-group" data-mobile-drawer-view="view-order-list">' +
              '<div class="mobile-drawer-group-title">' + meta.icon + ' <span>Đơn hàng TMĐT</span></div>' +
              orderSubs.map(function (entry) {
                return '<button type="button" class="mobile-drawer-link menu-item" data-mobile-drawer-subroute="' + entry[0] + '" onclick="if(window.switchOrderSubRoute){window.switchOrderSubRoute(\'' + entry[0] + '\',this);}else{switchMainView(\'view-order-list\',\'' + entry[1] + '\');}if(typeof toggleMobileDrawer===\'function\')toggleMobileDrawer(false);return false;" style="width:100%;text-align:left;background:transparent;border:none;cursor:pointer;display:flex;align-items:center;gap:10px;padding:9px 12px 9px 28px;border-radius:8px;min-height:44px;color:#0f172a;font-size:13.5px;font-weight:600;">' +
                  '<span class="menu-title">' + escapeShellHtml(entry[1]) + '</span>' +
                '</button>';
              }).join('') +
            '</div>';
          }
          return '<button type="button" class="mobile-drawer-link menu-item' + activeCls + '" data-mobile-drawer-view="' + escapeShellHtml(vid) + '" onclick="switchMainView(\'' + escapeShellHtml(vid) + '\',\'' + escapeShellHtml(meta.title) + '\');if(typeof toggleMobileDrawer===\'function\')toggleMobileDrawer(false);return false;" style="width:100%;text-align:left;background:transparent;border:none;cursor:pointer;display:flex;align-items:center;gap:10px;padding:10px 12px;border-radius:8px;min-height:44px;color:#0f172a;font-size:14px;font-weight:600;">' +
            '<span class="menu-icon">' + meta.icon + '</span>' +
            '<span class="menu-title">' + escapeShellHtml(meta.title) + '</span>' +
            '</button>';
        }).join('');
      }
    }
  }

  var keyboardCloseTimer = null;

  function updateKeyboardViewportState(deferClose) {
    if (keyboardCloseTimer) {
      clearTimeout(keyboardCloseTimer);
      keyboardCloseTimer = null;
    }
    if (!document.body || !document.body.classList) return;
    if (computeShellSurface() !== 'mobile') {
      document.body.classList.remove('shv-keyboard-open');
      return;
    }
    var ae = document.activeElement;
    var tag = ae && ae.tagName ? String(ae.tagName).toUpperCase() : '';
    var inputType = ae && ae.type ? String(ae.type).toLowerCase() : '';
    var isTextInput = (tag === 'TEXTAREA') || (tag === 'INPUT' && inputType !== 'checkbox' && inputType !== 'radio' && inputType !== 'button' && inputType !== 'submit' && inputType !== 'hidden' && inputType !== 'file');
    var vv = window && window.visualViewport;
    var vvCompressed = Boolean(vv && Number(window.innerHeight) > 0 && (Number(window.innerHeight) - Number(vv.height)) > 140);
    if (isTextInput || vvCompressed) {
      document.body.classList.add('shv-keyboard-open');
    } else if (deferClose && document.body.classList.contains('shv-keyboard-open')) {
      keyboardCloseTimer = setTimeout(function () {
        keyboardCloseTimer = null;
        updateKeyboardViewportState(false);
      }, 120);
    } else {
      document.body.classList.remove('shv-keyboard-open');
    }
  }

  function bindShellSurfaceLifecycle() {
    syncShellSurface();
    window.setDeviceMode = function () { return syncShellSurface(); };
    window.toggleMobileDrawer = toggleMobileDrawerSurface;
    if (window.__OMIHUB_SHELL_SURFACE_BOUND__) return;
    window.__OMIHUB_SHELL_SURFACE_BOUND__ = true;

    if (typeof window.addEventListener === 'function') {
      window.addEventListener('resize', function () {
        syncShellSurface();
        updateKeyboardViewportState(false);
      });
      window.addEventListener('popstate', handleHashRouting);
    }
    if (window && window.visualViewport && typeof window.visualViewport.addEventListener === 'function') {
      window.visualViewport.addEventListener('resize', function () {
        updateKeyboardViewportState(false);
      });
    }
    if (document && typeof document.addEventListener === 'function') {
      document.addEventListener('focusin', function () {
        updateKeyboardViewportState(true);
      });
      document.addEventListener('focusout', function () {
        updateKeyboardViewportState(true);
      });
    }
  }

  function isViewAllowed(viewId) {
    if (!viewId) return false;
    if (allowedViewsSet && !allowedViewsSet.has(viewId)) return false;
    return Boolean(getElSafe(viewId));
  }

  function switchMainView(viewId, title, navEl, routeOpts) {
    var resolvedViewId = isViewAllowed(viewId) ? viewId : (isViewAllowed(defaultViewId) ? defaultViewId : null);
    if (!resolvedViewId) {
      if (allowedViewsList && allowedViewsList.length > 0 && getElSafe(allowedViewsList[0])) {
        resolvedViewId = allowedViewsList[0];
      } else {
        return;
      }
    }

    if (resolvedViewId !== 'view-scan-packing' && window.OmiHubScanner && typeof window.OmiHubScanner.teardown === 'function') {
      window.OmiHubScanner.teardown();
    }
    queryAllSafe('.view-panel').forEach(function (v) { v.style.display = 'none'; });
    var target = getElSafe(resolvedViewId);
    if (target) {
      target.style.display = 'block';
      state.activeView = resolvedViewId;
      if (document.body && typeof document.body.setAttribute === 'function') {
        document.body.setAttribute('data-active-view', resolvedViewId);
      }
    }

    var meta = resolveShellMeta(resolvedViewId);
    syncTopbarViewContext(resolvedViewId, title, meta);
    var headerTitleEl = getElSafe('mobile-active-view-title');
    if (headerTitleEl) {
      headerTitleEl.textContent = meta.shortTitle || title || meta.title;
    }

    queryAllSafe('.menu-item, .submenu-item, .mobile-drawer-link').forEach(function (el) {
      if (el.classList) el.classList.remove('active');
    });
    if (navEl && resolvedViewId === viewId && navEl.classList) {
      navEl.classList.add('active');
      var parentGroup = typeof navEl.closest === 'function' ? navEl.closest('.menu-group') : null;
      if (parentGroup && parentGroup.classList) parentGroup.classList.add('open');
    } else {
      var matchingLink = queryOneSafe('#sidebar [onclick*="' + resolvedViewId + '"]');
      if (matchingLink && matchingLink.classList) {
        matchingLink.classList.add('active');
        var pg = typeof matchingLink.closest === 'function' ? matchingLink.closest('.menu-group') : null;
        if (pg && pg.classList) pg.classList.add('open');
      }
    }

    queryAllSafe('#mobile-drawer [data-mobile-drawer-view]').forEach(function (dl) {
      var dv = dl.getAttribute && dl.getAttribute('data-mobile-drawer-view');
      if (dl.classList) {
        if (dv === resolvedViewId) dl.classList.add('active');
        else dl.classList.remove('active');
      }
    });

    queryAllSafe('.mobile-tab-btn, .mobile-tab-item').forEach(function (b) {
      var mv = b.getAttribute && b.getAttribute('data-mobile-nav-view');
      var matchFallback = !mv && b.getAttribute && String(b.getAttribute('onclick') || '').indexOf(resolvedViewId) !== -1;
      if (b.classList) {
        if (mv === resolvedViewId || matchFallback) b.classList.add('active');
        else b.classList.remove('active');
      }
    });

    toggleMobileDrawerSurface(false);

    var orderSubHash = (routeOpts && routeOpts.orderSubRoute && resolvedViewId === 'view-order-list')
      ? resolveOrderHashForSubRoute(routeOpts.orderSubRoute)
      : meta.hash;

    if (routeOpts && routeOpts.fromHistory) {
      if (resolvedViewId !== viewId && window.history && typeof window.history.replaceState === 'function') {
        try { window.history.replaceState({ viewId: resolvedViewId }, '', orderSubHash); } catch (_) {}
      }
      lastRoutedHash = String(window.location.hash || '');
    } else if (window.location.hash !== orderSubHash) {
      if (window.history && typeof window.history.pushState === 'function') {
        try { window.history.pushState({ viewId: resolvedViewId }, '', orderSubHash); } catch (_) {}
      }
      lastRoutedHash = String(window.location.hash || orderSubHash);
    } else {
      lastRoutedHash = String(window.location.hash || '');
    }

    if (resolvedViewId === 'view-sales-statistics' && window.OmiHubSalesReport && window.OmiHubSalesReport.ensureLoaded) {
      window.OmiHubSalesReport.ensureLoaded();
    } else if (resolvedViewId === 'view-product-list' && window.OmiHubWarehouseInventory && window.OmiHubWarehouseInventory.ensureLoaded) {
      window.OmiHubWarehouseInventory.ensureLoaded();
    } else if (resolvedViewId === 'view-stock-warning' && window.OmiHubWarehouseInventory && window.OmiHubWarehouseInventory.ensureStockWarningLoaded) {
      window.OmiHubWarehouseInventory.ensureStockWarningLoaded();
    } else if (resolvedViewId === 'view-shop-list') {
      if (window.OmiHubTikTokBridge && window.OmiHubTikTokBridge.ensureLoaded) {
        window.OmiHubTikTokBridge.ensureLoaded();
      }
      if (window.OmiHubShopCatalogSync && window.OmiHubShopCatalogSync.ensureSection) {
        window.OmiHubShopCatalogSync.ensureSection();
      }
      if (window.OmiHubWarehouseInventory && window.OmiHubWarehouseInventory.ensureShopPoolSection) {
        window.OmiHubWarehouseInventory.ensureShopPoolSection();
      }
    }

    if (resolvedViewId === 'view-order-list') {
      var activeOrderSub = (routeOpts && routeOpts.orderSubRoute)
        || resolveOrderSubRouteFromHash(window.location.hash || '')
        || 'orders';
      lastRoutedOrderSub = activeOrderSub;
      if (window.OmiHubOrderRouter && typeof window.OmiHubOrderRouter.activate === 'function') {
        window.OmiHubOrderRouter.activate(activeOrderSub, { fromShell: true });
      } else {
        if (window.OmiHubOrderPeriodHistory) {
          if (typeof window.OmiHubOrderPeriodHistory.init === 'function') {
            window.OmiHubOrderPeriodHistory.init();
          }
          if (typeof window.OmiHubOrderPeriodHistory.ensureLoaded === 'function') {
            window.OmiHubOrderPeriodHistory.ensureLoaded();
          }
        }
      }
      syncOrderSubNavActive(activeOrderSub);
    } else {
      lastRoutedOrderSub = null;
    }
    if (resolvedViewId === 'view-organization-members' && window.OmiHubOwnerAccess && window.OmiHubOwnerAccess.refreshProfile) {
      window.OmiHubOwnerAccess.refreshProfile();
    }
    if (routeOpts && routeOpts.fromHistory && typeof window.showToast === 'function' && resolvedViewId === viewId) {
      window.showToast('Đang mở: ' + (title || meta.title || resolvedViewId));
    }
    try { if (typeof window.scrollTo === 'function') window.scrollTo(0, 0); } catch (_) {}
  }
  window.switchMainView = switchMainView;

  var ORDER_SUBROUTE_META = {
    'orders': { hash: '#orders', title: 'Quản lý đơn bán', navId: 'nav-order-list' },
    'returns': { hash: '#order-returns', title: 'Quản lý trả hàng', navId: 'nav-order-returns' },
    'print-history': { hash: '#print-history', title: 'Lịch sử in đơn', navId: 'nav-order-print-history' },
    'pick-lists': { hash: '#pick-lists', title: 'Nhặt hàng', navId: 'nav-order-pick-lists' },
    'handover-bills': { hash: '#handover-bills', title: 'Phiếu giao / nhận', navId: 'nav-order-handover-bills' },
  };

  function resolveOrderSubRouteFromHash(hash) {
    var clean = String(hash || '').toLowerCase();
    if (clean === '#order-returns' || clean === '#returns' || clean === '#tra-hang') return 'returns';
    if (clean === '#print-history' || clean === '#lich-su-in') return 'print-history';
    if (clean === '#pick-lists' || clean === '#nhat-hang') return 'pick-lists';
    if (clean === '#handover-bills' || clean === '#phieu-giao-nhan') return 'handover-bills';
    if (clean === '#orders' || clean === '#order-list' || clean === '#view-order-list' || clean === '#don-hang') return 'orders';
    return null;
  }

  function resolveOrderHashForSubRoute(subRoute) {
    return (ORDER_SUBROUTE_META[subRoute] && ORDER_SUBROUTE_META[subRoute].hash) || '#orders';
  }

  function syncOrderSubNavActive(subRoute) {
    var subKey = ORDER_SUBROUTE_META[subRoute] ? subRoute : 'orders';
    var meta = ORDER_SUBROUTE_META[subKey];
    var navEl = getElSafe(meta.navId);
    queryAllSafe('#nav-group-orders .submenu-item').forEach(function (el) {
      if (el.classList) el.classList.remove('active');
    });
    if (navEl && navEl.classList) {
      navEl.classList.add('active');
    }
    var headingEl = getElSafe('topbar-view-heading');
    if (headingEl && state.activeView === 'view-order-list') {
      headingEl.textContent = meta.title;
    }
    var headerTitleEl = getElSafe('mobile-active-view-title');
    if (headerTitleEl && state.activeView === 'view-order-list') {
      headerTitleEl.textContent = meta.title;
    }
  }

  window.switchOrderSubRoute = function (subRoute, navEl) {
    var key = ORDER_SUBROUTE_META[subRoute] ? subRoute : 'orders';
    var meta = ORDER_SUBROUTE_META[key];
    switchMainView('view-order-list', meta.title, navEl || getElSafe(meta.navId), { orderSubRoute: key });
    syncOrderSubNavActive(key);
  };

  function resolveViewFromHash(hash) {
    var clean = String(hash || '').toLowerCase();
    var orderSub = resolveOrderSubRouteFromHash(clean);
    if (orderSub) {
      return ['view-order-list', ORDER_SUBROUTE_META[orderSub].title, orderSub];
    }
    if (clean === '#shops' || clean === '#shop-list' || clean === '#view-shop-list' || clean === '#gian-hang') return ['view-shop-list', 'Gian hàng liên kết'];
    if (clean === '#product-list' || clean === '#products' || clean === '#view-product-list' || clean === '#san-pham') return ['view-product-list', 'Sản phẩm kho'];
    if (clean === '#stock-warning' || clean === '#view-stock-warning') return ['view-stock-warning', 'Cảnh báo tồn kho'];
    if (clean === '#staff' || clean === '#organization-members' || clean === '#view-organization-members') return ['view-organization-members', 'Nhân sự & Phân quyền'];
    if (clean === '#scan' || clean === '#scan-packing' || clean === '#view-scan-packing') return ['view-scan-packing', 'Quét mã đóng gói'];
    if (clean === '#video' || clean === '#recorder' || clean === '#view-recorder') return ['view-recorder', 'Video đóng hàng'];
    if (clean === '#sales-statistics' || clean === '#view-sales-statistics') return ['view-sales-statistics', 'Báo cáo hiệu suất'];
    if (clean.startsWith('#view-') && isViewAllowed(clean.slice(1))) return [clean.slice(1), clean.slice(1)];
    var defMeta = resolveShellMeta(defaultViewId);
    return [defaultViewId, defMeta.title || 'Báo cáo hiệu suất'];
  }

  function handleHashRouting() {
    var curHash = String(window.location.hash || '');
    var resolved = resolveViewFromHash(curHash);
    var targetView = isViewAllowed(resolved[0]) ? resolved[0] : (isViewAllowed(defaultViewId) ? defaultViewId : resolved[0]);
    if (lastRoutedHash === curHash && state.activeView === targetView && (!resolved[2] || lastRoutedOrderSub === resolved[2])) return;
    lastRoutedHash = curHash;
    switchMainView(resolved[0], resolved[1], null, { fromHistory: true, orderSubRoute: resolved[2] || undefined });
  }

  function applyInitialShellFromHash() {
    syncShellSurface();
    syncRoleFilteredMobileNav();
    var resolved = resolveViewFromHash(window.location.hash || '');
    var initialView = isViewAllowed(resolved[0]) ? resolved[0] : (isViewAllowed(defaultViewId) ? defaultViewId : null);
    if (initialView) {
      queryAllSafe('.view-panel').forEach(function (v) { v.style.display = 'none'; });
      var panel = getElSafe(initialView);
      if (panel) {
        panel.style.display = 'block';
        state.activeView = initialView;
        if (document.body && typeof document.body.setAttribute === 'function') {
          document.body.setAttribute('data-active-view', initialView);
        }
      }
      var m = resolveShellMeta(initialView);
      syncTopbarViewContext(initialView, resolved[1], m);
      var titleEl = getElSafe('mobile-active-view-title');
      if (titleEl) {
        titleEl.textContent = m.shortTitle || resolved[1] || m.title;
      }
      if (initialView === 'view-order-list') {
        syncOrderSubNavActive(resolved[2] || 'orders');
      }
    }
  }
  applyInitialShellFromHash();

  window.handleHashRouting = handleHashRouting;
  window.setDeviceMode = function () { return syncShellSurface(); };
  window.toggleMobileDrawer = toggleMobileDrawerSurface;
  if (!window.__OMIHUB_HASHCHANGE_BOUND__ && typeof window.addEventListener === 'function') {
    window.__OMIHUB_HASHCHANGE_BOUND__ = true;
    window.addEventListener('hashchange', handleHashRouting);
  }

  async function quickSyncShop(shopId) {
    var list = Array.isArray(window.shopList) ? window.shopList : [];
    var s = list.find(function (x) { return x.id === shopId; });
    var name = s ? s.name : 'Shop';
    if (!s || s.status !== 'connected') {
      if (typeof window.showToast === 'function') {
        window.showToast(`${name}: Gian hàng chưa được kết nối hoặc token chưa xác thực.`);
      }
      return;
    }
    if (typeof window.showToast === 'function') {
      window.showToast(`Đang gửi lệnh đồng bộ đơn hàng cho ${name}...`);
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
          window.showToast('Không đủ quyền đồng bộ đơn hàng (HTTP 403).');
        } else if (typeof window.showToast === 'function') {
          window.showToast(`Đồng bộ thất bại (${res.status}): ${errMsg}`);
        }
        return;
      }
      var count = typeof res.json?.data?.syncedCount === 'number'
        ? res.json.data.syncedCount
        : (res.json?.data?.orders?.length || res.json?.data?.count || 0);
      if (count > 0) {
        if (typeof window.showToast === 'function') {
          window.showToast(`${name}: Đồng bộ thành công, cập nhật ${count} đơn hàng từ sàn.`);
        }
        await hydrateFromLiveApi();
      } else if (typeof window.showToast === 'function') {
        window.showToast(`${name}: Đồng bộ hoàn tất, không có đơn hàng mới.`);
      }
    } catch (err) {
      if (typeof window.showToast === 'function') {
        window.showToast(`Lỗi kết nối đồng bộ: ${err.message}`);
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
      ? '<span class="channel-badge shopee">Shopee</span>'
      : (s.channel === 'lazada' ? '<span class="channel-badge lazada">Lazada</span>' : '<span class="channel-badge tiktok">TikTok</span>');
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

    var isTikTok = s.channel === 'tiktok';
    var statusBadge = isTikTok
      ? '<span class="status-badge info" style="background:#eff6ff; color:#1d4ed8; border:1px solid #bfdbfe; padding:2px 8px; border-radius:4px; font-size:11px; font-weight:600;">Đang kiểm tra</span>'
      : '<span class="status-badge warning" style="background:#fef3c7; color:#b45309; border:1px solid #fde68a; padding:2px 8px; border-radius:4px; font-size:11px; font-weight:600;">Chưa xác thực</span>';
    if (s.status === 'connected') {
      statusBadge = '<span class="status-badge success" style="background:#ecfdf5; color:#15803d; border:1px solid #a7f3d0; padding:2px 8px; border-radius:4px; font-size:11px; font-weight:600;"><span class="dot-live"></span> Đã kết nối</span>';
    } else if (s.status === 'expired') {
      statusBadge = '<span class="status-badge danger" style="background:#fef2f2; color:#b91c1c; border:1px solid #fecaca; padding:2px 8px; border-radius:4px; font-size:11px; font-weight:600;">Hết hạn token</span>';
    } else if (s.status === 'token_stored') {
      statusBadge = '<span class="status-badge info" style="background:#eff6ff; color:#1d4ed8; border:1px solid #bfdbfe; padding:2px 8px; border-radius:4px; font-size:11px; font-weight:600;">Đã lưu token</span>';
    }
    if (isTikTok) {
      statusBadge += `<div class="tt-row-bridge-status" data-tt-bridge-shop="${escapeHtml(canonicalShopId)}" style="margin-top:4px; font-size:10.5px; color:#475569;">${canonicalShopId ? 'Seller Center: Đang kiểm tra' : 'Thiếu Shop ID'}</div>`;
    }

    var expireBadge = s.expireDate
      ? `<span style="font-size:11px; font-weight:600; color:${s.status === 'connected' ? '#15803d' : '#64748b'}; background:${s.status === 'connected' ? '#ecfdf5' : '#f1f5f9'}; border:1px solid ${s.status === 'connected' ? '#a7f3d0' : '#e2e8f0'}; padding:2px 8px; border-radius:4px;">${s.expireDate}</span>`
      : (isTikTok
          ? '<span style="font-size:11px; font-weight:600; color:#1d4ed8; background:#eff6ff; border:1px solid #bfdbfe; padding:2px 8px; border-radius:4px;">Phiên Chrome</span>'
          : '<span style="font-size:11px; font-weight:600; color:#94a3b8; background:#f8fafc; border:1px solid #e2e8f0; padding:2px 8px; border-radius:4px;">Chưa có token</span>');

    var tiktokActionButtons = isTikTok
      ? (canonicalShopId
        ? `
          <button type="button" class="btn-api-tiktok-login" data-tiktok-login-shop="${escapeHtml(canonicalShopId)}" onclick="window.OmiHubTikTokBridge && window.OmiHubTikTokBridge.openShopLogin(this.getAttribute('data-tiktok-login-shop') || '')" style="padding:4px 9px; font-size:11px; border-radius:6px; border:1px solid #0f172a; background:#0f172a; color:#ffffff; font-weight:700; cursor:pointer;" title="Mở Chrome Seller Center cho shop này">
            Đăng nhập TikTok
          </button>
        `
        : `
          <button type="button" class="btn-api-tiktok-login" disabled style="padding:4px 9px; font-size:11px; border-radius:6px; border:1px solid #fecaca; background:#fef2f2; color:#b91c1c; font-weight:600; cursor:not-allowed;" title="Thiếu mã gian hàng từ máy chủ">
            Thiếu Shop ID
          </button>
        `)
      : '';

    var catalogSyncButton = canonicalShopId
      ? `
          <button type="button" class="btn-api-catalog-sync" data-catalog-channel="${escapeHtml(s.channel)}" data-catalog-shopid="${escapeHtml(canonicalShopId)}" onclick="(window.OmiHubShopCatalogSync || window.OmiHubWarehouseInventory) && (window.OmiHubShopCatalogSync || window.OmiHubWarehouseInventory).syncShopCatalog(this.getAttribute('data-catalog-channel') || '', this.getAttribute('data-catalog-shopid') || '')" style="padding:4px 8px; font-size:11px; border-radius:6px; border:1px solid #cbd5e1; background:#f8fafc; color:#0f172a; font-weight:600; cursor:pointer;" title="Đồng bộ danh mục sản phẩm">
            Đồng bộ sản phẩm
          </button>
        `
      : `
          <button type="button" class="btn-api-catalog-sync" disabled style="padding:4px 8px; font-size:11px; border-radius:6px; border:1px solid #e2e8f0; background:#f8fafc; color:#94a3b8; font-weight:600; cursor:not-allowed;" title="Thiếu mã gian hàng để đồng bộ danh mục">
            Đồng bộ sản phẩm
          </button>
        `;

    tr.innerHTML = `
      <td style="font-weight:600; color:#64748b;">${count}</td>
      <td>
        <div style="display:flex; align-items:center; gap:10px;">
          <div style="width:34px; height:34px; border-radius:8px; background:#f0fdf4; border:1px solid #bbf7d0; display:flex; align-items:center; justify-content:center; font-weight:700; color:#15803d; font-size:11px;">${channelIcon}</div>
          <div>
            <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
              <strong style="color:#0f172a; font-size:13px;">${escapedName}</strong>
            </div>
            <div style="font-size:11px; color:#64748b; margin-top:3px; display:flex; gap:6px; flex-wrap:wrap; align-items:center;">
              <span>Mã gian hàng: <code style="color:#0284c7; font-weight:600;">${escapeHtml(canonicalShopId || '-')}</code></span>
            </div>
          </div>
        </div>
      </td>
      <td>${channelBadge}</td>
      <td>${s.region === 'VN' ? 'Việt Nam' : (s.country || s.region || 'Quốc tế')}</td>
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
        <div class="shv-shop-pool-badge-slot" data-pool-channel="${escapeHtml(s.channel)}" data-pool-shopid="${escapeHtml(canonicalShopId)}" style="margin-top:4px; font-size:10.5px; color:#475569;"></div>
        <div class="shv-shop-catalog-status-slot" data-catalog-status-channel="${escapeHtml(s.channel)}" data-catalog-status-shopid="${escapeHtml(canonicalShopId)}" style="margin-top:3px; font-size:10.5px; color:#64748b;"></div>
      </td>
      <td>${expireBadge}</td>
      <td style="text-align:right;">
        <div class="shop-row-actions" style="display:flex; align-items:center; gap:6px; flex-wrap:wrap; justify-content:flex-end; width:100%;">
          ${tiktokActionButtons}
          ${catalogSyncButton}
          <button class="btn-api-add-app" onclick="openShopApiConfigModal('${s.id}', 'ads')" style="padding:4px 8px; font-size:11px; border-radius:6px; border:1px solid #bfdbfe; background:#eff6ff; color:#1d4ed8; font-weight:600; cursor:pointer;" title="Gắn thêm ứng dụng Ads hoặc Video">
            + Thêm App
          </button>
          <button class="btn-api-config" onclick="openShopApiConfigModal('${s.id}')" title="Cấu hình gian hàng">
            Cấu hình
          </button>
          <button class="btn-api-sync" onclick="quickSyncShop('${s.id}')" title="Đồng bộ ngay">
            Đồng bộ
          </button>
          <button class="btn-api-delete" onclick="confirmDeleteShop('${s.id}', '${safeName}')" title="Xóa và hủy liên kết gian hàng">
            Xóa
          </button>
        </div>
      </td>
    `;
    tbody.appendChild(tr);
    if (typeof window.updateShopTabCounters === 'function') window.updateShopTabCounters();
  }

  function renderShopsMobileCards(list, filterType) {
    var host = document.getElementById('shv-shops-mobile-cards');
    if (!host) return;
    var items = Array.isArray(list) ? list : (Array.isArray(window.shopList) ? window.shopList : []);
    var ft = String(filterType || 'all').toLowerCase();
    var filtered = items.filter(function (s) {
      if (ft === 'all') return true;
      var ch = String(s.channel || '').toLowerCase();
      var reg = s.region === 'VN' ? 'domestic' : 'intl';
      return ch === ft || reg === ft;
    });

    if (filtered.length === 0) {
      host.innerHTML = items.length === 0
        ? '<div class="shv-mob-empty-card"><div style="font-weight:700;color:#0f172a;margin-bottom:6px;">Chưa có gian hàng nào</div><div style="margin-bottom:12px;">Kết nối gian hàng Shopee, TikTok Shop hoặc Lazada để đồng bộ đơn.</div><button type="button" class="btn btn-primary" style="min-height:44px;" onclick="openShopApiConfigModal(\'new\')">+ Liên kết shop mới</button></div>'
        : '<div class="shv-mob-empty-card">Không có gian hàng nào khớp bộ lọc đang chọn.</div>';
      return;
    }

    host.innerHTML = filtered.map(function (s) {
      var sid = String(s.id || '');
      var canonicalId = String(s.shopId || '').trim();
      var ch = String(s.channel || 'shopee').toLowerCase();
      var chLabel = ch === 'shopee' ? 'Shopee' : (ch === 'lazada' ? 'Lazada' : 'TikTok Shop');
      var stLabel = s.status === 'connected' ? 'Đã kết nối' : (s.status === 'expired' ? 'Hết hạn token' : (s.status === 'token_stored' ? 'Đã lưu token' : (ch === 'tiktok' ? 'Đang kiểm tra' : 'Chưa xác thực')));
      var stCls = s.status === 'connected' ? 'success' : (s.status === 'expired' ? 'danger' : (ch === 'tiktok' ? 'info' : 'warning'));
      var safeIdAttr = escapeHtml(sid);
      var safeNameAttr = escapeHtml(String(s.name || '@SHOP'));
      var ttBtn = ch === 'tiktok' && canonicalId
        ? '<button type="button" class="btn btn-primary" data-tiktok-login-shop="' + escapeHtml(canonicalId) + '" onclick="window.OmiHubTikTokBridge && window.OmiHubTikTokBridge.openShopLogin(this.getAttribute(\'data-tiktok-login-shop\') || \'\')">Đăng nhập TikTok</button>'
        : '';
      return '<div class="shv-mob-card shv-shop-mob-card" data-shopid="' + safeIdAttr + '" data-shoptype="' + escapeHtml(ch) + '" data-region="' + (s.region === 'VN' ? 'domestic' : 'intl') + '">' +
        '<div class="shv-mob-card-head">' +
          '<div><div class="shv-mob-card-title">' + safeNameAttr + '</div><div class="shv-mob-card-sub">' + escapeHtml(chLabel) + ' · ID: ' + escapeHtml(canonicalId || '-') + '</div></div>' +
          '<span class="status-badge ' + stCls + '">' + escapeHtml(stLabel) + '</span>' +
        '</div>' +
        '<div class="shv-mob-card-meta">' +
          '<div><span class="shv-mob-meta-label">Khu vực</span><span class="shv-mob-meta-val">' + (s.region === 'VN' ? 'Việt Nam' : escapeHtml(s.country || s.region || 'Quốc tế')) + '</span></div>' +
          '<div><span class="shv-mob-meta-label">Hạn kết nối</span><span class="shv-mob-meta-val" data-tt-mob-expiry="' + escapeHtml(canonicalId) + '">' + escapeHtml(s.expireDate || (ch === 'tiktok' ? 'Phiên Chrome' : 'Chưa có')) + '</span></div>' +
        '</div>' +
        '<div class="shv-mob-card-actions">' +
          ttBtn +
          '<button type="button" class="btn btn-outline" data-shop-id="' + safeIdAttr + '" onclick="openShopApiConfigModal(this.getAttribute(\'data-shop-id\') || \'\')">Cấu hình</button>' +
          '<button type="button" class="btn btn-secondary" data-shop-id="' + safeIdAttr + '" onclick="quickSyncShop(this.getAttribute(\'data-shop-id\') || \'\')">Đồng bộ</button>' +
          '<button type="button" class="btn btn-outline" style="color:#dc2626;border-color:#fecaca;" data-shop-id="' + safeIdAttr + '" data-shop-name="' + safeNameAttr + '" onclick="confirmDeleteShop(this.getAttribute(\'data-shop-id\') || \'\', this.getAttribute(\'data-shop-name\') || \'\')">Xóa</button>' +
        '</div>' +
      '</div>';
    }).join('');
    if (window.OmiHubTikTokBridge && typeof window.OmiHubTikTokBridge.updateRowBadges === 'function') {
      window.OmiHubTikTokBridge.updateRowBadges();
    }
  }

  window.escapeHtml = escapeHtml;
  window.appendShopRowToTable = appendShopRowToTable;
  window.renderShopsMobileCards = renderShopsMobileCards;
  window.quickSyncShop = quickSyncShop;

  var apiBaseUrl = gate ? gate.resolveApiBaseUrl() : 'https://huyvan-worker-api.nghiemchihuy.workers.dev';
  var redirectingOn401 = false;

  function handleUnauthorizedSession() {
    if (redirectingOn401) return;
    redirectingOn401 = true;
    try {
      if (window.OmiHubOrderNotifications && typeof window.OmiHubOrderNotifications.stop === 'function') {
        window.OmiHubOrderNotifications.stop();
      }
    } catch (_) {}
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
      pill.textContent = labelText || 'Hệ thống trực tuyến';
      pill.style.background = 'rgba(16, 185, 129, 0.2)';
      pill.style.borderColor = 'rgba(16, 185, 129, 0.55)';
      pill.style.color = '#34d399';
    } else {
      pill.textContent = labelText || 'Mất kết nối máy chủ';
      pill.style.background = 'rgba(245, 158, 11, 0.2)';
      pill.style.borderColor = 'rgba(245, 158, 11, 0.5)';
      pill.style.color = '#fbbf24';
    }
  }

  async function hydrateFromLiveApi(options) {
    var hydrateOpts = options && typeof options === 'object' ? options : {};
    try {
      var ordersAllowed = isViewAllowed('view-order-list');
      var periodHistoryLoading = Boolean(
        window.OmiHubOrderPeriodHistory &&
        typeof window.OmiHubOrderPeriodHistory.isLoading === 'function' &&
        window.OmiHubOrderPeriodHistory.isLoading()
      );
      var shouldFetchOrders = Boolean(
        ordersAllowed &&
        !periodHistoryLoading &&
        (hydrateOpts.includeOrders || state.activeView === 'view-order-list' || window.__OMIHUB_LIVE_STATE__?.ordersLoadedOnce)
      );
      if (ordersAllowed && state.activeView === 'view-order-list' && window.OmiHubOrderPeriodHistory && window.OmiHubOrderPeriodHistory.init) {
        window.OmiHubOrderPeriodHistory.init();
      }
      var periodQuery = (window.OmiHubOrderPeriodHistory && window.OmiHubOrderPeriodHistory.getActiveQuery)
        ? window.OmiHubOrderPeriodHistory.getActiveQuery()
        : { scope: 'current_month', page: 1, limit: 100 };

      var safeReq = function (promise) {
        return Promise.resolve(promise).catch(function (err) {
          return {
            ok: false,
            status: 0,
            rejected: true,
            json: {
              error: {
                code: 'NETWORK_ERROR',
                message: (err && err.message) ? String(err.message) : 'Lỗi kết nối mạng',
              },
            },
          };
        });
      };

      var reqPromises = [
        safeReq(apiRequest('GET', '/health')),
        isViewAllowed('view-sales-statistics') ? safeReq(apiRequest('GET', '/api/v1/dashboard/stats')) : Promise.resolve({ ok: false, skipped: true }),
        (isViewAllowed('view-shop-list') || isViewAllowed('view-order-list') || isViewAllowed('view-sales-statistics'))
          ? safeReq(apiRequest('GET', '/api/v1/shops'))
          : Promise.resolve({ ok: false, skipped: true }),
        shouldFetchOrders ? safeReq(apiRequest('GET', '/api/v1/orders', { query: periodQuery })) : Promise.resolve({ ok: false, skipped: true }),
        isViewAllowed('view-auto-bot') ? safeReq(apiRequest('GET', '/api/v1/ai/bots')) : Promise.resolve({ ok: false, skipped: true }),
      ];

      var results = await Promise.all(reqPromises);
      var healthRes = results[0];
      var statsRes = results[1];
      var shopsRes = results[2];
      var ordersRes = results[3];
      var botsRes = results[4];

      if (healthRes && healthRes.ok && healthRes.json && healthRes.json.data) {
        window.__OMIHUB_LIVE_STATE__.connected = true;
        window.__OMIHUB_LIVE_STATE__.lastHealth = healthRes.json.data;
        updateConnectionBadge(true, 'Hệ thống trực tuyến');
      } else {
        window.__OMIHUB_LIVE_STATE__.connected = Boolean(statsRes.ok || shopsRes.ok || ordersRes.ok);
        updateConnectionBadge(window.__OMIHUB_LIVE_STATE__.connected);
      }

      if (statsRes.status === 401 || shopsRes.status === 401 || ordersRes.status === 401 || botsRes.status === 401) {
        handleUnauthorizedSession();
        return window.__OMIHUB_LIVE_STATE__;
      }

      if (statsRes.ok && statsRes.json && statsRes.json.data) {
        window.__OMIHUB_LIVE_STATE__.stats = statsRes.json.data;
        var salesReportOwned = Boolean(
          window.OmiHubSalesReport ||
          document.getElementById('r35-sales-report-root')
        );
        if (!salesReportOwned) {
          var s = statsRes.json.data;
          var ordEl = document.getElementById('metric-orders');
          if (ordEl) ordEl.innerText = (typeof s.todayOrders === 'number' ? s.todayOrders : 0).toLocaleString('vi-VN');
          var revEl = document.getElementById('metric-revenue');
          if (revEl) revEl.innerText = (typeof s.todayGmv === 'number' ? s.todayGmv : 0).toLocaleString('vi-VN') + ' ₫';
          var profEl = document.getElementById('metric-profit');
          if (profEl) profEl.innerText = '0 ₫';
        }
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
          if (headerChipText) headerChipText.innerText = 'Giới hạn quyền';
          if (subtitleEl) subtitleEl.innerText = errTitle;
          if (tbody && isViewAllowed('view-shop-list')) {
            tbody.innerHTML = `<tr id="shops-auth-error-row"><td colspan="9" style="text-align:center; padding:28px 16px; color:#dc2626;">${escapeHtml(errTitle)}</td></tr>`;
          }
          renderShopsMobileCards([], 'all');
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
                    <div style="font-weight:700; font-size:14px; color:#0f172a;">Chưa có gian hàng nào được kết nối</div>
                    <div style="font-size:12px; margin-top:4px; margin-bottom:14px;">Bấm nút bên dưới để liên kết gian hàng Shopee, TikTok Shop hoặc Lazada.</div>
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
          renderShopsMobileCards(window.shopList, 'all');
          if (window.OmiHubTikTokBridge && window.OmiHubTikTokBridge.syncShops) {
            await window.OmiHubTikTokBridge.syncShops(window.shopList, { authenticated: true });
          }
          if (window.OmiHubShopCatalogSync) {
            if (state.activeView === 'view-shop-list' && window.OmiHubShopCatalogSync.ensureSection) {
              window.OmiHubShopCatalogSync.ensureSection();
            } else if (window.OmiHubShopCatalogSync.refreshBadges) {
              window.OmiHubShopCatalogSync.refreshBadges();
            }
          }
          if (window.OmiHubWarehouseInventory) {
            if (state.activeView === 'view-shop-list' && window.OmiHubWarehouseInventory.ensureShopPoolSection) {
              window.OmiHubWarehouseInventory.ensureShopPoolSection();
            } else if (window.OmiHubWarehouseInventory.refreshShopPoolBadges) {
              window.OmiHubWarehouseInventory.refreshShopPoolBadges();
            }
          }
        }
      }

      if (ordersRes.ok && Array.isArray(ordersRes.json && ordersRes.json.data)) {
        window.__OMIHUB_LIVE_STATE__.orders = ordersRes.json.data;
        window.__OMIHUB_LIVE_STATE__.ordersLoadedOnce = true;
        window.__OMIHUB_LIVE_STATE__.ordersLoadError = null;
        if (typeof window.renderOrdersTable === 'function') window.renderOrdersTable(ordersRes.json.data);
        if (typeof window.updateOrderTabCounters === 'function') window.updateOrderTabCounters(ordersRes.json.data);
        if (window.OmiHubOrderPeriodHistory && window.OmiHubOrderPeriodHistory.refreshSummary) {
          window.OmiHubOrderPeriodHistory.refreshSummary(ordersRes.json.meta);
        }
      } else if (ordersRes && !ordersRes.skipped && ordersRes.status !== 401) {
        var oJson = ordersRes.json || {};
        var oErrObj = oJson.error && typeof oJson.error === 'object' ? oJson.error : null;
        var retryHeader = ordersRes.headers && typeof ordersRes.headers.get === 'function' ? ordersRes.headers.get('Retry-After') : '';
        var retrySec = Number((oErrObj && oErrObj.retryAfterSeconds) || oJson.retryAfterSeconds || retryHeader || 0) || 0;
        var loadErrInfo = {
          status: Number(ordersRes.status || 0),
          code: String((oErrObj && oErrObj.code) || oJson.code || (ordersRes.status === 429 ? 'D1_QUOTA_SHED' : ordersRes.status === 507 ? 'D1_QUOTA_EXCEEDED' : Number(ordersRes.status || 0) === 0 ? 'NETWORK_ERROR' : 'ORDERS_LOAD_FAILED')),
          message: String((oErrObj && oErrObj.message) || oJson.message || (typeof oJson.error === 'string' ? oJson.error : '') || ('HTTP ' + (ordersRes.status || 'ERROR'))),
          retryAfterSec: retrySec > 0 ? Math.ceil(retrySec) : 0,
          at: Date.now(),
        };
        window.__OMIHUB_LIVE_STATE__.ordersLoadError = loadErrInfo;
        if (typeof window.renderOrdersLoadError === 'function') {
          window.renderOrdersLoadError(loadErrInfo);
        }
        if (window.OmiHubOrdersMobile && typeof window.OmiHubOrdersMobile.sync === 'function') {
          window.OmiHubOrdersMobile.sync();
        }
      }

      if (botsRes.ok && Array.isArray(botsRes.json && botsRes.json.data)) {
        window.__OMIHUB_LIVE_STATE__.bots = botsRes.json.data;
      }

      if (window.OmiHubOwnerAccess && window.OmiHubOwnerAccess.refreshProfile) {
        await window.OmiHubOwnerAccess.refreshProfile();
      } else if (staffBadge && shellMeta.user) {
        staffBadge.textContent = shellMeta.user.role || 'STAFF';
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
            window.showToast(`Ủy quyền ${ch} thành công (Shop ID: ${sid}).`);
          }
        }, 600);
        window.history.replaceState({}, document.title, window.location.pathname + '#shops');
      }
    } catch (_) {}
  }

  // =========================================================================
  // Shop List Catalog Sync UI Controller (Spec §7.1 — #view-shop-list)
  // =========================================================================
  var CATALOG_ERROR_MAP = {
    CATALOG_CHECKPOINT_CONFLICT: 'Tiến độ đồng bộ danh mục vừa thay đổi trên máy chủ. Đã tự tải lại tiến độ mới nhất.',
    CATALOG_RESTART_REQUIRED: 'Lượt quét trước đã hoàn tất — hãy bấm Đồng bộ sản phẩm để bắt đầu lượt quét mới.',
    CATALOG_CONNECTOR_UNAVAILABLE: 'Kênh bán hàng chưa hỗ trợ hoặc chưa bật kết nối đồng bộ danh mục.',
    CATALOG_PROVIDER_READ_FAILED: 'Không đọc được danh mục từ sàn lúc này. Vui lòng kiểm tra ủy quyền gian hàng và thử lại.',
    CATALOG_PROVIDER_IDENTITY_MISMATCH: 'Dữ liệu danh mục trả về không khớp gian hàng đã chọn.',
    TIKTOK_CATALOG_BRIDGE_REQUIRED: 'TikTok Shop chỉ đồng bộ danh mục qua phiên Seller Center đã xác minh trên trình duyệt cục bộ.',
    MIGRATION_0016_REQUIRED: 'Hệ thống kho danh mục chưa sẵn sàng nâng cấp cơ sở dữ liệu.',
  };

  var catalogSyncState = {
    shops: [],
    selectedKeys: new Set(),
    checkpoints: {},
    progress: {},
    batchRunning: false,
    batchSummary: null,
    globalError: null,
    loadingCheckpoints: false,
  };

  function catKey(channel, shopId) {
    return String(channel || '').trim().toLowerCase() + '::' + String(shopId || '').trim();
  }

  function isCatEligible(shop) {
    if (!shop) return false;
    var ch = String(shop.channel || '').trim().toLowerCase();
    var sid = String(shop.shop_id || shop.shopId || '').trim();
    return (ch === 'shopee' || ch === 'lazada' || ch === 'tiktok') && Boolean(sid);
  }

  function catNum(v, fb) {
    var n = Number(v);
    return Number.isFinite(n) ? n : fb;
  }

  function catFmtTime(ts) {
    var n = Number(ts);
    if (!Number.isFinite(n) || n <= 0) return 'Chưa đồng bộ';
    try { return new Date(n).toLocaleString('vi-VN'); } catch (_) { return 'Đã cập nhật'; }
  }

  function sanitizeCatText(text, fallback) {
    var raw = String(text || '').trim();
    if (!raw) return fallback || 'Thao tác chưa hoàn tất — vui lòng thử lại.';
    if (/https?:\/\/|\/api\/|bearer\s+|request[_-]?id|trace[_-]?id|\{[\s\S]*":/i.test(raw)) {
      return fallback || 'Thao tác chưa hoàn tất — vui lòng kiểm tra kết nối gian hàng rồi thử lại.';
    }
    return raw.length > 240 ? raw.slice(0, 240) + '…' : raw;
  }

  async function catalogApiRequest(method, pathname, options) {
    var opts = options || {};
    if (gate && typeof gate.apiFetch === 'function') {
      return gate.apiFetch(apiBaseUrl, method, pathname, opts);
    }
    var headers = { Accept: 'application/json' };
    if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
    var tk = '';
    try { tk = (window.localStorage.getItem('omihub_staff_token') || '').trim(); } catch (_) {}
    if (tk) headers.Authorization = 'Bearer ' + tk;
    var url = new URL(pathname, apiBaseUrl + '/');
    var r = await fetch(url.toString(), {
      method: method,
      headers: headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      cache: 'no-store',
    });
    var j = await r.json().catch(function () { return null; });
    return { ok: Boolean(r.ok && j && j.success === true), status: r.status, json: j };
  }

  function getCatalogShops() {
    if (Array.isArray(catalogSyncState.shops) && catalogSyncState.shops.length > 0) {
      return catalogSyncState.shops.filter(isCatEligible);
    }
    var live = Array.isArray(window.__OMIHUB_LIVE_STATE__ && window.__OMIHUB_LIVE_STATE__.shops)
      ? window.__OMIHUB_LIVE_STATE__.shops
      : (Array.isArray(window.shopList) ? window.shopList : []);
    return live.filter(isCatEligible);
  }

  function formatCatBadge(prog, cp) {
    var st = prog && prog.status ? prog.status : (cp && cp.completed ? 'COMPLETED' : (cp && cp.revision > 0 ? 'IN_PROGRESS' : 'IDLE'));
    if (st === 'SYNCING') return '<span class="r35-badge r35-badge-pending">Đang đồng bộ</span>';
    if (st === 'COMPLETED') return '<span class="r35-badge r35-badge-verified">Hoàn tất</span>';
    if (st === 'IN_PROGRESS') return '<span class="r35-badge r35-badge-draft">Đang quét dở</span>';
    if (st === 'REAUTH_REQUIRED') return '<span class="r35-badge r35-badge-missing">Cần đăng nhập lại</span>';
    if (st === 'CONFIG_REQUIRED') return '<span class="r35-badge r35-badge-warn">Thiếu cấu hình</span>';
    if (st === 'DEGRADED') return '<span class="r35-badge r35-badge-warn">Hạn chế</span>';
    if (st === 'ERROR') return '<span class="r35-badge r35-badge-missing">Lỗi đồng bộ</span>';
    return '<span class="r35-badge r35-badge-neutral">Chưa đồng bộ</span>';
  }

  function renderShopCatalogBadges() {
    if (typeof document.querySelectorAll !== 'function') return;
    document.querySelectorAll('.shv-shop-catalog-status-slot').forEach(function (slot) {
      var ch = String(slot.getAttribute('data-catalog-status-channel') || '').trim().toLowerCase();
      var sid = String(slot.getAttribute('data-catalog-status-shopid') || '').trim();
      if (!ch || !sid) return;
      var k = catKey(ch, sid);
      var prog = catalogSyncState.progress[k] || null;
      var cp = catalogSyncState.checkpoints[k] || null;
      if (!prog && !cp) {
        slot.innerHTML = '<span class="r35-muted">Danh mục: chưa kiểm tra</span>';
        return;
      }
      var syncText = prog && prog.status === 'SYNCING'
        ? 'Đang quét trang ' + (prog.pages + 1) + '...'
        : prog && prog.status === 'REAUTH_REQUIRED'
          ? 'Cần đăng nhập lại'
          : prog && prog.status === 'CONFIG_REQUIRED'
            ? 'Thiếu cấu hình cầu nối'
            : prog && prog.status === 'DEGRADED'
              ? 'Trạng thái hạn chế'
              : cp && cp.completed
                ? 'Đã đồng bộ danh mục'
                : cp && cp.revision > 0
                  ? 'Đang đồng bộ danh mục'
                  : 'Chưa đồng bộ';
      slot.innerHTML = '<span style="color:' + (prog && (prog.reauthRequired || prog.status === 'ERROR') ? '#b91c1c' : '#475569') + ';">' + escapeHtml(syncText) + '</span>';
    });
  }

  function renderShopCatalogSyncCard() {
    var shopView = document.getElementById('view-shop-list');
    if (!shopView) return;
    var host = document.getElementById('shv-shop-catalog-sync-card');
    if (!host) {
      host = document.createElement('div');
      host.id = 'shv-shop-catalog-sync-card';
      host.className = 'r35-catalog-sync-card';
      var poolCard = document.getElementById('shv-shop-pool-assignment-card');
      if (poolCard && poolCard.parentNode === shopView && typeof shopView.insertBefore === 'function') {
        shopView.insertBefore(host, poolCard);
      } else {
        shopView.appendChild(host);
      }
    }

    var cs = catalogSyncState;
    var eligible = getCatalogShops();
    var selectedCount = 0;
    eligible.forEach(function (s) {
      if (cs.selectedKeys.has(catKey(s.channel, s.shop_id || s.shopId))) selectedCount += 1;
    });

    var rowsHtml = eligible.length
      ? eligible.map(function (s) {
          var ch = String(s.channel || '').trim().toLowerCase();
          var sid = String(s.shop_id || s.shopId || '').trim();
          var k = catKey(ch, sid);
          var cp = cs.checkpoints[k] || null;
          var prog = cs.progress[k] || null;
          var isBusy = Boolean((prog && prog.status === 'SYNCING') || cs.batchRunning);
          var lastTs = (prog && prog.lastSyncAt) || (cp && cp.updatedAt) || null;
          var checked = cs.selectedKeys.has(k);
          var reauthAlert = prog && prog.reauthRequired
            ? '<div class="r35-reauth-alert" data-reauth-shop="' + escapeHtml(sid) + '">' + escapeHtml(prog.message || 'Phiên đăng nhập gian hàng đã hết hạn. Vui lòng đăng nhập lại trên Seller Center hoặc ủy quyền lại.') + '</div>'
            : prog && (prog.configRequired || prog.status === 'DEGRADED' || prog.status === 'ERROR')
              ? '<div class="r35-msg-warn">' + escapeHtml(prog.message || 'Đồng bộ danh mục chưa hoàn tất.') + '</div>'
              : prog && prog.message && prog.status === 'COMPLETED'
                ? '<div class="r35-msg-ok">' + escapeHtml(prog.message) + '</div>'
                : '';

          return '<div class="r35-catalog-sync-row" data-sync-channel="' + escapeHtml(ch) + '" data-sync-shopid="' + escapeHtml(sid) + '">'
            + '<div class="r35-flex-wrap" style="flex:1;min-width:210px;">'
            + '<input type="checkbox" class="shv-catalog-sync-select" data-shop-key="' + escapeHtml(k) + '" ' + (checked ? 'checked' : '') + ' ' + (cs.batchRunning ? 'disabled' : '') + ' onchange="window.OmiHubShopCatalogSync && window.OmiHubShopCatalogSync.toggleShopSelect(this.getAttribute(\'data-shop-key\'), this.checked)" />'
            + '<div style="min-width:0;flex:1;">'
            + '<div class="r35-flex-wrap"><strong>' + escapeHtml(s.shop_name || s.name || sid) + '</strong>'
            + '<span class="r35-badge r35-badge-neutral">' + escapeHtml(ch.toUpperCase()) + '</span>'
            + formatCatBadge(prog, cp) + '</div>'
            + '<div class="r35-catalog-metrics">'
            + '<span>Mốc tiến độ: <strong>#' + (cp ? cp.revision : 0) + '</strong></span>'
            + '<span>Trang: <strong>' + (prog ? prog.pages : 0) + '</strong></span>'
            + '<span>Biến thể: <strong>' + (prog ? prog.variants : 0) + '</strong></span>'
            + '<span>Cập nhật: <strong>' + (prog ? prog.changed : 0) + '</strong></span>'
            + '<span>Bỏ qua: <strong>' + (prog ? prog.skipped : 0) + '</strong></span>'
            + '<span>Lần cuối: <strong>' + escapeHtml(catFmtTime(lastTs)) + '</strong></span>'
            + '</div>' + reauthAlert + '</div></div>'
            + '<div><button type="button" class="r35-btn r35-btn-sm r35-btn-primary shv-btn-sync-catalog-single" data-channel="' + escapeHtml(ch) + '" data-shopid="' + escapeHtml(sid) + '" ' + (isBusy ? 'disabled' : '') + ' onclick="window.OmiHubShopCatalogSync && window.OmiHubShopCatalogSync.syncShopCatalog(this.getAttribute(\'data-channel\'), this.getAttribute(\'data-shopid\'))">' + (prog && prog.status === 'SYNCING' ? 'Đang đồng bộ...' : 'Đồng bộ sản phẩm') + '</button></div>'
            + '</div>';
        }).join('')
      : '<div class="r35-sub" style="padding:8px 0;">Chưa có gian hàng Shopee / Lazada / TikTok đủ điều kiện đồng bộ danh mục.</div>';

    var batchBox = cs.batchSummary
      ? '<div id="shv-catalog-batch-summary" class="' + (cs.batchSummary.failedShops > 0 ? 'r35-banner-warn' : 'r35-banner-ok') + '">Tiến độ lô: <strong>' + cs.batchSummary.doneShops + '/' + cs.batchSummary.totalShops + '</strong> gian hàng · Trang: <strong>' + cs.batchSummary.pages + '</strong> · Biến thể: <strong>' + cs.batchSummary.variants + '</strong> · Cập nhật: <strong>' + cs.batchSummary.changed + '</strong> · Bỏ qua: <strong>' + cs.batchSummary.skipped + '</strong>' + (cs.batchSummary.failedShops > 0 ? ' · Lỗi/Cần kiểm tra: <strong>' + cs.batchSummary.failedShops + '</strong>' : '') + '</div>'
      : '';

    host.innerHTML = '<div class="r35-catalog-sync-bar">'
      + '<div><div style="font-weight:700;font-size:14px;color:#0f172a;">Đồng bộ danh mục sản phẩm về OmiHub</div>'
      + '<div class="r35-sub" style="margin-top:2px;">Shopee/Lazada đồng bộ từng trang theo mốc tiến độ · TikTok Shop đọc qua phiên Seller Center đã đăng nhập.</div></div>'
      + '<div class="r35-flex-wrap">'
      + '<button type="button" id="shv-btn-catalog-check-cp" class="r35-btn r35-btn-sm" ' + (cs.loadingCheckpoints || cs.batchRunning ? 'disabled' : '') + ' onclick="window.OmiHubShopCatalogSync && window.OmiHubShopCatalogSync.loadCheckpoints()">Tải tiến độ</button>'
      + '<button type="button" id="shv-btn-catalog-select-all" class="r35-btn r35-btn-sm" ' + (cs.batchRunning || eligible.length === 0 ? 'disabled' : '') + ' onclick="window.OmiHubShopCatalogSync && window.OmiHubShopCatalogSync.toggleSelectAll()">' + (selectedCount === eligible.length && eligible.length > 0 ? 'Bỏ chọn tất cả' : 'Chọn tất cả (' + eligible.length + ')') + '</button>'
      + '<button type="button" id="shv-btn-catalog-sync-selected" class="r35-btn r35-btn-sm" ' + (cs.batchRunning || selectedCount === 0 ? 'disabled' : '') + ' onclick="window.OmiHubShopCatalogSync && window.OmiHubShopCatalogSync.syncSelectedShopsCatalog()">Đồng bộ shop đã chọn (' + selectedCount + ')</button>'
      + '<button type="button" id="shv-btn-catalog-sync-all" class="r35-btn r35-btn-sm r35-btn-primary" ' + (cs.batchRunning || eligible.length === 0 ? 'disabled' : '') + ' onclick="window.OmiHubShopCatalogSync && window.OmiHubShopCatalogSync.syncAllEligibleShopsCatalog()">' + (cs.batchRunning ? 'Đang đồng bộ hàng loạt...' : 'Đồng bộ tất cả shop đủ điều kiện') + '</button>'
      + '</div></div>'
      + (cs.globalError ? '<div id="shv-catalog-sync-global-error" class="r35-banner-err">' + escapeHtml(cs.globalError) + '</div>' : '')
      + batchBox
      + '<div id="shv-catalog-sync-shop-list" style="margin-top:8px;">' + rowsHtml + '</div>';

    renderShopCatalogBadges();
  }

  async function fetchShopCatalogCheckpoint(channel, shopId) {
    var ch = String(channel || '').trim().toLowerCase();
    var sid = String(shopId || '').trim();
    if (!ch || !sid) return null;
    var k = catKey(ch, sid);
    try {
      var res = await catalogApiRequest(
        'GET',
        '/api/v1/inventory/catalog/checkpoint?channel=' + encodeURIComponent(ch) + '&shopId=' + encodeURIComponent(sid)
      );
      if (res && res.ok) {
        var d = (res.json && res.json.data) || {};
        var cp = {
          channel: ch,
          shopId: sid,
          revision: catNum(d.revision, 0),
          nextCursor: d.nextCursor === undefined ? null : d.nextCursor,
          completed: Boolean(d.completed),
          updatedAt: d.updatedAt ? catNum(d.updatedAt, 0) : null,
          error: null,
          reauthRequired: false,
        };
        catalogSyncState.checkpoints[k] = cp;
        if (!catalogSyncState.progress[k]) {
          catalogSyncState.progress[k] = {
            status: cp.completed ? 'COMPLETED' : (cp.revision > 0 ? 'IN_PROGRESS' : 'IDLE'),
            pages: 0, variants: 0, changed: 0, skipped: 0,
            lastSyncAt: cp.updatedAt, message: null, reauthRequired: false, configRequired: false,
          };
        } else if (cp.updatedAt && !catalogSyncState.progress[k].lastSyncAt) {
          catalogSyncState.progress[k].lastSyncAt = cp.updatedAt;
        }
        return cp;
      }
      var isReauth = Boolean(res && (res.status === 401 || res.status === 403));
      var errCode = String(res && res.json && res.json.error && ((res.json.error.details && res.json.error.details.inventoryCode) || res.json.error.code) || '').toUpperCase();
      catalogSyncState.checkpoints[k] = {
        channel: ch, shopId: sid, revision: 0, nextCursor: null, completed: false, updatedAt: null,
        error: isReauth
          ? 'Phiên làm việc hoặc quyền truy cập gian hàng đã hết hạn. Vui lòng đăng nhập lại.'
          : sanitizeCatText(CATALOG_ERROR_MAP[errCode] || (res && res.json && res.json.error && res.json.error.message), 'Không đọc được tiến độ đồng bộ danh mục.'),
        reauthRequired: isReauth,
      };
      return null;
    } catch (_) {
      catalogSyncState.checkpoints[k] = {
        channel: ch, shopId: sid, revision: 0, nextCursor: null, completed: false, updatedAt: null,
        error: 'Mất kết nối máy chủ khi đọc tiến độ danh mục.', reauthRequired: false,
      };
      return null;
    }
  }

  async function invokeTikTokCatalogSync(shopId, restart, expectedRevision, nextCursor) {
    var cleanCursor = !restart && nextCursor !== undefined && nextCursor !== null && String(nextCursor).trim() !== ''
      ? String(nextCursor).trim()
      : undefined;
    if (window.OmiHubTikTokBridge && typeof window.OmiHubTikTokBridge.syncShopCatalog === 'function') {
      return window.OmiHubTikTokBridge.syncShopCatalog(shopId, {
        restart: Boolean(restart),
        expectedRevision: Number.isSafeInteger(expectedRevision) ? expectedRevision : undefined,
        nextCursor: cleanCursor,
      });
    }
    var base = String(window.__OMIHUB_TIKTOK_LOCAL_BRIDGE_BASE__ || 'http://127.0.0.1:19510').replace(/\/+$/, '');
    var zero = { pages: 0, variants: 0, changed: 0, skipped: 0 };
    try {
      var bodyPayload = { shopId: shopId, restart: Boolean(restart) };
      if (Number.isSafeInteger(expectedRevision) && expectedRevision >= 0) bodyPayload.expectedRevision = expectedRevision;
      if (cleanCursor !== undefined) bodyPayload.nextCursor = cleanCursor;
      var res = await fetch(base + '/api/local/tiktok/sync-catalog', {
        method: 'POST', mode: 'cors', credentials: 'omit',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(bodyPayload),
      });
      var json = await res.json().catch(function () { return {}; });
      var d = (json && json.data) || {};
      var code = String((json && json.error && json.error.code) || d.code || d.errorCode || d.degradedReason || d.status || '').toUpperCase();
      if (code === 'CATALOG_COLLECTOR_NOT_CONFIGURED' || code === 'CONFIG_REQUIRED' || d.configRequired === true || d.collectorConfigured === false) {
        return Object.assign({
          ok: false, state: 'CONFIG_REQUIRED', code: 'CATALOG_COLLECTOR_NOT_CONFIGURED',
          reauthRequired: false, configRequired: true,
          message: 'Chưa cấu hình khóa đồng bộ danh mục trên trình kết nối cục bộ. Vui lòng hoàn tất cấu hình rồi thử lại.',
        }, zero);
      }
      if (
        res.status === 401 || res.status === 403 || d.reauthRequired === true ||
        ['REAUTH_REQUIRED', 'CATALOG_SESSION_REAUTH_REQUIRED', 'SESSION_EXPIRED', 'CAPTCHA_REQUIRED', 'LOGIN_REDIRECT', 'SHOP_IDENTITY_MISMATCH', 'NO_SELLER_TAB'].indexOf(code) >= 0
      ) {
        return Object.assign({
          ok: false, state: 'REAUTH_REQUIRED', code: code || 'REAUTH_REQUIRED',
          reauthRequired: true, configRequired: false,
          message: 'Phiên đăng nhập TikTok Seller Center đã hết hạn hoặc cần xác minh. Vui lòng đăng nhập lại trên Seller Center rồi thử lại.',
        }, zero);
      }
      if (!res.ok || json.ok === false || json.success === false || d.degraded === true || code === 'DEGRADED') {
        return Object.assign({
          ok: false, state: 'DEGRADED', code: code || 'CATALOG_SYNC_FAILED',
          reauthRequired: false, configRequired: false,
          message: 'Đồng bộ danh mục TikTok Shop đang bị gián đoạn hoặc chưa xác minh được phiên Seller Center.',
        }, zero);
      }
      return {
        ok: true, state: d.completed === false ? 'IN_PROGRESS' : 'COMPLETED', code: 'OK',
        reauthRequired: false, configRequired: false,
        pages: Number(d.pagesSynced || d.pagesProcessed || d.pages || 0) || 0,
        variants: Number(d.variantsSynced || d.variantCount || d.variants || 0) || 0,
        changed: Number(d.changedCount || d.upsertedCount || d.changed || 0) || 0,
        skipped: Number(d.skippedCount || d.unchangedCount || d.skipped || 0) || 0,
        completed: d.completed !== false,
        updatedAt: Number(d.syncedAt || d.updatedAt || Date.now()),
        message: 'Đồng bộ danh mục TikTok Shop hoàn tất.',
      };
    } catch (_) {
      return Object.assign({
        ok: false, state: 'DEGRADED', code: 'LOCAL_BRIDGE_OFFLINE',
        reauthRequired: false, configRequired: false,
        message: 'Trình kết nối Chrome cục bộ chưa chạy trên máy tính. Vui lòng khởi chạy công cụ kết nối cục bộ rồi thử lại.',
      }, zero);
    }
  }

  async function syncShopCatalogSingle(channel, shopId) {
    var ch = String(channel || '').trim().toLowerCase();
    var sid = String(shopId || '').trim();
    if (!ch || !sid) return { ok: false, pages: 0, variants: 0, changed: 0, skipped: 0 };
    var k = catKey(ch, sid);
    var cs = catalogSyncState;
    var prog = {
      status: 'SYNCING', pages: 0, variants: 0, changed: 0, skipped: 0,
      lastSyncAt: (cs.progress[k] && cs.progress[k].lastSyncAt) || (cs.checkpoints[k] && cs.checkpoints[k].updatedAt) || null,
      message: 'Đang đồng bộ danh mục sản phẩm...',
      reauthRequired: false, configRequired: false,
    };
    cs.progress[k] = prog;
    cs.globalError = null;
    renderShopCatalogSyncCard();

    if (ch === 'tiktok') {
      var cpTt = await fetchShopCatalogCheckpoint('tiktok', sid);
      var resTt = await invokeTikTokCatalogSync(
        sid,
        Boolean(cpTt && cpTt.completed),
        cpTt ? cpTt.revision : undefined,
        cpTt && !cpTt.completed ? cpTt.nextCursor : undefined
      );
      prog.pages = catNum(resTt.pages, 0);
      prog.variants = catNum(resTt.variants, 0);
      prog.changed = catNum(resTt.changed, 0);
      prog.skipped = catNum(resTt.skipped, 0);
      prog.reauthRequired = Boolean(resTt.reauthRequired);
      prog.configRequired = Boolean(resTt.configRequired);
      prog.status = resTt.ok ? (resTt.completed === false ? 'IN_PROGRESS' : 'COMPLETED') : (resTt.state || 'ERROR');
      prog.message = sanitizeCatText(resTt.message, resTt.ok ? 'Đồng bộ danh mục hoàn tất.' : 'Đồng bộ danh mục chưa hoàn tất.');
      if (resTt.ok) {
        prog.lastSyncAt = resTt.updatedAt || Date.now();
        await fetchShopCatalogCheckpoint('tiktok', sid);
      }
      renderShopCatalogSyncCard();
      return Object.assign({ ok: Boolean(resTt.ok) }, prog);
    }

    var MAX_PAGES = 50;
    var cp = await fetchShopCatalogCheckpoint(ch, sid);
    if (!cp) {
      prog.reauthRequired = Boolean(cs.checkpoints[k] && cs.checkpoints[k].reauthRequired);
      prog.status = prog.reauthRequired ? 'REAUTH_REQUIRED' : 'ERROR';
      prog.message = (cs.checkpoints[k] && cs.checkpoints[k].error) || 'Không đọc được mốc tiến độ danh mục hiện tại.';
      renderShopCatalogSyncCard();
      return Object.assign({ ok: false }, prog);
    }

    var expectedRevision = catNum(cp.revision, 0);
    var completed = Boolean(cp.completed);
    var okAll = false;

    for (var step = 0; step < MAX_PAGES; step++) {
      var body = { channel: ch, shopId: sid, expectedRevision: expectedRevision };
      if (completed) body.restart = true;
      var res;
      try {
        res = await catalogApiRequest('POST', '/api/v1/inventory/catalog/sync-page', { body: body });
      } catch (_) {
        prog.status = 'ERROR';
        prog.message = 'Mất kết nối máy chủ trong lúc đồng bộ trang danh mục. Tiến độ trước đó vẫn được lưu.';
        renderShopCatalogSyncCard();
        return Object.assign({ ok: false }, prog);
      }
      if (!res || !res.ok) {
        var st = res && typeof res.status === 'number' ? res.status : 0;
        var errCode = String(res && res.json && res.json.error && ((res.json.error.details && res.json.error.details.inventoryCode) || res.json.error.code) || '').toUpperCase();
        var isReauth = st === 401 || st === 403 || ['UNAUTHORIZED', 'FORBIDDEN', 'REAUTH_REQUIRED', 'TOKEN_EXPIRED', 'OAUTH_REQUIRED'].indexOf(errCode) >= 0;
        prog.reauthRequired = isReauth;
        prog.status = isReauth ? 'REAUTH_REQUIRED' : 'ERROR';
        prog.message = isReauth
          ? 'Ủy quyền OAuth của gian hàng đã hết hạn hoặc bị từ chối truy cập. Vui lòng vào Cấu hình để ủy quyền lại gian hàng rồi đồng bộ tiếp.'
          : sanitizeCatText(CATALOG_ERROR_MAP[errCode] || 'Không thể đọc trang danh mục từ sàn lúc này. Vui lòng kiểm tra kết nối gian hàng rồi thử lại.');
        if (st === 409) await fetchShopCatalogCheckpoint(ch, sid);
        renderShopCatalogSyncCard();
        return Object.assign({ ok: false }, prog);
      }

      var d = (res.json && res.json.data) || {};
      var vCount = catNum(d.variantCount, 0);
      var changedDelta = d.changedCount !== undefined
        ? catNum(d.changedCount, 0)
        : (d.upsertedCount !== undefined ? catNum(d.upsertedCount, 0) : (d.replayed ? 0 : vCount));
      var skippedDelta = d.skippedCount !== undefined
        ? catNum(d.skippedCount, 0)
        : (d.unchangedCount !== undefined ? catNum(d.unchangedCount, 0) : (d.replayed ? vCount : Math.max(0, vCount - changedDelta)));

      prog.pages += 1;
      prog.variants += vCount;
      prog.changed += changedDelta;
      prog.skipped += skippedDelta;
      prog.lastSyncAt = Date.now();
      expectedRevision = catNum(d.revision, expectedRevision + 1);
      completed = Boolean(d.completed);
      var nextCursor = d.nextCursor === undefined ? null : d.nextCursor;
      cs.checkpoints[k] = {
        channel: ch, shopId: sid, revision: expectedRevision, nextCursor: nextCursor,
        completed: completed, updatedAt: prog.lastSyncAt, error: null, reauthRequired: false,
      };
      renderShopCatalogSyncCard();
      if (completed || !nextCursor) {
        okAll = true;
        break;
      }
    }

    prog.status = okAll ? 'COMPLETED' : 'IN_PROGRESS';
    prog.message = okAll
      ? 'Đồng bộ xong ' + prog.pages + ' trang (' + prog.variants + ' biến thể, cập nhật ' + prog.changed + ', bỏ qua ' + prog.skipped + ').'
      : 'Đã đồng bộ tạm ' + prog.pages + ' trang — bấm Đồng bộ sản phẩm lần nữa để chạy tiếp các trang còn lại.';
    renderShopCatalogSyncCard();
    return Object.assign({ ok: true }, prog);
  }

  async function runBatchCatalogSync(targets) {
    var cs = catalogSyncState;
    if (cs.batchRunning) return;
    if (!targets.length) {
      cs.globalError = 'Chưa có gian hàng nào phù hợp để đồng bộ danh mục.';
      renderShopCatalogSyncCard();
      return;
    }
    cs.batchRunning = true;
    cs.globalError = null;
    cs.batchSummary = { totalShops: targets.length, doneShops: 0, failedShops: 0, pages: 0, variants: 0, changed: 0, skipped: 0 };
    renderShopCatalogSyncCard();
    try {
      for (var i = 0; i < targets.length; i++) {
        var r = await syncShopCatalogSingle(targets[i].channel, targets[i].shop_id || targets[i].shopId);
        cs.batchSummary.doneShops += 1;
        cs.batchSummary.pages += catNum(r && r.pages, 0);
        cs.batchSummary.variants += catNum(r && r.variants, 0);
        cs.batchSummary.changed += catNum(r && r.changed, 0);
        cs.batchSummary.skipped += catNum(r && r.skipped, 0);
        if (!r || !r.ok) cs.batchSummary.failedShops += 1;
        renderShopCatalogSyncCard();
      }
    } finally {
      cs.batchRunning = false;
      renderShopCatalogSyncCard();
    }
  }

  window.OmiHubShopCatalogSync = {
    setShops: function (shopsList) {
      catalogSyncState.shops = Array.isArray(shopsList) ? shopsList.filter(isCatEligible) : [];
      renderShopCatalogSyncCard();
    },
    ensureSection: async function (forceRefresh) {
      var list = getCatalogShops();
      if (list.length === 0 || forceRefresh) {
        try {
          var res = await catalogApiRequest('GET', '/api/v1/shops');
          if (res && res.ok && res.json && res.json.data) {
            var arr = Array.isArray(res.json.data) ? res.json.data : (Array.isArray(res.json.data.items) ? res.json.data.items : []);
            catalogSyncState.shops = arr.filter(isCatEligible);
          }
        } catch (_) {}
      }
      renderShopCatalogSyncCard();
      if (forceRefresh || Object.keys(catalogSyncState.checkpoints).length === 0) {
        await window.OmiHubShopCatalogSync.loadCheckpoints();
      }
    },
    refreshBadges: function () {
      renderShopCatalogBadges();
    },
    loadCheckpoints: async function () {
      var cs = catalogSyncState;
      cs.loadingCheckpoints = true;
      renderShopCatalogSyncCard();
      try {
        var eligible = getCatalogShops();
        await Promise.all(eligible.map(function (s) {
          return fetchShopCatalogCheckpoint(s.channel, s.shop_id || s.shopId);
        }));
      } finally {
        cs.loadingCheckpoints = false;
        renderShopCatalogSyncCard();
      }
    },
    toggleShopSelect: function (key, checked) {
      if (!key) return;
      if (checked) catalogSyncState.selectedKeys.add(key);
      else catalogSyncState.selectedKeys.delete(key);
      renderShopCatalogSyncCard();
    },
    toggleSelectAll: function () {
      var eligible = getCatalogShops();
      var allSelected = eligible.length > 0 && eligible.every(function (s) {
        return catalogSyncState.selectedKeys.has(catKey(s.channel, s.shop_id || s.shopId));
      });
      if (allSelected) catalogSyncState.selectedKeys.clear();
      else eligible.forEach(function (s) { catalogSyncState.selectedKeys.add(catKey(s.channel, s.shop_id || s.shopId)); });
      renderShopCatalogSyncCard();
    },
    syncShopCatalog: function (channel, shopId) {
      return syncShopCatalogSingle(channel, shopId);
    },
    syncSelectedShopsCatalog: function () {
      var targets = getCatalogShops().filter(function (s) {
        return catalogSyncState.selectedKeys.has(catKey(s.channel, s.shop_id || s.shopId));
      });
      return runBatchCatalogSync(targets);
    },
    syncAllEligibleShopsCatalog: function () {
      return runBatchCatalogSync(getCatalogShops());
    },
    getState: function () {
      return Object.assign({}, catalogSyncState);
    },
  };

  window.hydrateFromLiveApi = hydrateFromLiveApi;
  window.omihubLiveApi = {
    apiBaseUrl: apiBaseUrl,
    request: apiRequest,
    hydrate: hydrateFromLiveApi,
  };

  // ═══════════════════════════════════════════════════════════════════════════
  // OMIHUB CORE NATIVE ORDER & STATUS NOTIFICATION FEED (SLICE 2)
  // ═══════════════════════════════════════════════════════════════════════════
  var notifState = {
    initialized: false,
    panelOpen: false,
    loading: false,
    activeCategory: 'important',
    requestSeq: 0,
    items: [],
    importantItems: [],
    seenIds: new Set(),
    latestCursorMs: 0,
    latestCursorEventId: null,
    hasCompletedInitialFetch: false,
    lastReadMs: 0,
    soundEnabled: true,
    pollTimer: null,
    outsideBound: false,
    visBound: false,
  };

  function loadNotifPrefs() {
    try {
      var rawSound = window.localStorage.getItem('omihub_notif_sound');
      notifState.soundEnabled = rawSound !== 'off';
      var rawRead = Number(window.localStorage.getItem('omihub_notif_last_read_ms') || 0);
      if (Number.isFinite(rawRead) && rawRead > 0) {
        notifState.lastReadMs = rawRead;
      } else {
        notifState.lastReadMs = Date.now() - 24 * 60 * 60 * 1000;
        window.localStorage.setItem('omihub_notif_last_read_ms', String(notifState.lastReadMs));
      }
    } catch (_) {
      notifState.soundEnabled = true;
      notifState.lastReadMs = Date.now() - 24 * 60 * 60 * 1000;
    }
  }

  function saveLastReadMs(ts) {
    if (!Number.isFinite(ts) || ts <= notifState.lastReadMs) return;
    notifState.lastReadMs = ts;
    try { window.localStorage.setItem('omihub_notif_last_read_ms', String(ts)); } catch (_) {}
  }

  function playNotifChime() {
    if (!notifState.soundEnabled) return;
    try {
      var Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      var ctx = new Ctx();
      var osc = ctx.createOscillator();
      var gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(880, ctx.currentTime);
      osc.frequency.exponentialRampToValueAtTime(1174.66, ctx.currentTime + 0.09);
      gain.gain.setValueAtTime(0.06, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.22);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.23);
      osc.onended = function () { try { ctx.close(); } catch (_) {} };
    } catch (_) {}
  }

  function notifKindClass(kind) {
    if (kind === 'NEW_ORDER') return 'kind-new';
    if (kind === 'SHIPPED' || kind === 'DELIVERED' || kind === 'READY_TO_SHIP') return 'kind-ship';
    if (kind === 'CANCELLED' || kind === 'RETURN_REFUND') return 'kind-cancel';
    if (kind === 'COMPLETED') return 'kind-done';
    return '';
  }

  function formatNotifTime(ts) {
    if (!ts) return '';
    try {
      var d = new Date(ts);
      var diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
      if (diffSec < 60) return 'Vừa xong';
      if (diffSec < 3600) return Math.floor(diffSec / 60) + ' phút trước';
      return d.toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit' });
    } catch (_) {
      return '';
    }
  }

  function countUnreadInList(list) {
    var count = 0;
    if (!Array.isArray(list)) return 0;
    for (var i = 0; i < list.length; i++) {
      if ((list[i].createdAt || 0) > notifState.lastReadMs) count++;
    }
    return count;
  }

  function computeUnreadCount() {
    var curCount = countUnreadInList(notifState.items);
    if (
      (notifState.activeCategory || 'important') !== 'important' &&
      Array.isArray(notifState.importantItems) &&
      notifState.importantItems.length > 0
    ) {
      var impCount = countUnreadInList(notifState.importantItems);
      return impCount > curCount ? impCount : curCount;
    }
    return curCount;
  }

  function ensureMobileNotifButton() {
    if (!isViewAllowed('view-order-list')) return;
    if (getElSafe('btn-order-notif-mobile')) return;
    if (!document || typeof document.createElement !== 'function') return;
    var actions = queryOneSafe('.mobile-header-actions');
    if (!actions || typeof actions.insertBefore !== 'function') return;
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.id = 'btn-order-notif-mobile';
    btn.className = 'sidebar-collapse-btn shv-notif-bell-btn shv-notif-bell-btn-mob';
    btn.setAttribute('aria-label', 'Thông báo đơn hàng');
    btn.setAttribute('title', 'Thông báo đơn hàng & trạng thái');
    btn.innerHTML = '<span class="shv-notif-bell-ico" aria-hidden="true">' + SHELL_SVG.bell + '</span><span class="shv-notif-badge hidden" id="notif-unread-badge-mobile">0</span>';
    btn.addEventListener('click', function (ev) {
      if (ev && ev.stopPropagation) ev.stopPropagation();
      window.OmiHubOrderNotifications.togglePanel(btn);
    });
    var shopSel = getElSafe('btn-mobile-shop-selector');
    if (shopSel && shopSel.parentNode === actions) actions.insertBefore(btn, shopSel);
    else actions.insertBefore(btn, actions.firstChild);
  }

  function ensureNotifPanel() {
    var panel = getElSafe('shv-order-notif-panel');
    if (panel) return panel;
    if (!document || typeof document.createElement !== 'function' || !document.body || typeof document.body.appendChild !== 'function') return null;
    panel = document.createElement('div');
    panel.id = 'shv-order-notif-panel';
    panel.className = 'shv-notif-panel hidden';
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', 'Thông báo đơn hàng và trạng thái');
    if (typeof panel.addEventListener === 'function') {
      panel.addEventListener('click', function (ev) {
        if (ev && typeof ev.stopPropagation === 'function') ev.stopPropagation();
      });
    }
    document.body.appendChild(panel);
    return panel;
  }

  function renderNotifBadges() {
    var unread = computeUnreadCount();
    var text = unread > 99 ? '99+' : String(unread);
    var ids = ['notif-unread-badge-desktop', 'notif-unread-badge-mobile'];
    for (var i = 0; i < ids.length; i++) {
      var el = getElSafe(ids[i]);
      if (!el) continue;
      el.textContent = text;
      if (unread > 0) el.classList.remove('hidden');
      else el.classList.add('hidden');
    }
  }

  function renderNotifPanel() {
    renderNotifBadges();
    var panel = getElSafe('shv-order-notif-panel');
    if (!panel || !notifState.panelOpen) return;
    var unread = computeUnreadCount();
    var hasBrowserApi = typeof window.Notification === 'function';
    var browserPerm = hasBrowserApi ? String(window.Notification.permission || 'default') : 'unsupported';
    var browserLabel = browserPerm === 'granted' ? 'Thông báo trình duyệt: Bật' : (browserPerm === 'denied' ? 'Thông báo trình duyệt: Chặn' : 'Bật thông báo trình duyệt');

    var activeCat = notifState.activeCategory || 'important';
    var catTabs = [
      ['important', 'Quan trọng'],
      ['new', 'Đơn mới'],
      ['cancel_return', 'Huỷ & Hoàn'],
      ['all', 'Tất cả'],
    ];
    var tabsHtml = '<div class="shv-notif-tabs" role="tablist" aria-label="Phân loại thông báo">' +
      catTabs.map(function (t) {
        return '<button type="button" role="tab" aria-selected="' + (activeCat === t[0] ? 'true' : 'false') + '" data-notif-cat="' + t[0] + '" class="shv-notif-tab-btn ' + (activeCat === t[0] ? 'active' : '') + '" onclick="window.OmiHubOrderNotifications.setCategory(\'' + t[0] + '\')">' + t[1] + '</button>';
      }).join('') + '</div>';

    var emptyText = activeCat === 'cancel_return'
      ? 'Chưa có đơn huỷ hoặc hoàn trả nào.'
      : (activeCat === 'new'
        ? 'Chưa có đơn hàng mới nào.'
        : (activeCat === 'important'
          ? 'Chưa có đơn mới, đơn huỷ hoặc hoàn trả nào.'
          : 'Chưa có cập nhật đơn hàng mới.'));

    var itemsHtml = '';
    if (notifState.loading && notifState.items.length === 0) {
      itemsHtml = '<div class="shv-notif-empty">Đang tải thông báo đơn hàng...</div>';
    } else if (notifState.items.length === 0) {
      itemsHtml = '<div class="shv-notif-empty">' + emptyText + '</div>';
    } else {
      itemsHtml = notifState.items.map(function (it) {
        var isUnread = (it.createdAt || 0) > notifState.lastReadMs;
        return '<button type="button" class="shv-notif-item ' + (isUnread ? 'unread' : '') + '" data-notif-order="' + escapeHtml(it.orderSn || '') + '" data-notif-ts="' + escapeHtml(String(it.createdAt || 0)) + '" onclick="window.OmiHubOrderNotifications.openOrder(this.getAttribute(\'data-notif-order\'), Number(this.getAttribute(\'data-notif-ts\') || 0))">' +
          '<div class="shv-notif-item-top">' +
            '<span class="shv-notif-item-title">' + escapeHtml(it.title || ('#' + (it.orderSn || ''))) + '</span>' +
            '<span class="shv-notif-kind-pill ' + notifKindClass(it.kind) + '">' + escapeHtml(it.badge || it.status || '') + '</span>' +
          '</div>' +
          '<div class="shv-notif-item-msg">' + escapeHtml(it.message || '') + '</div>' +
          '<div class="shv-notif-item-time">' + escapeHtml(formatNotifTime(it.createdAt)) + '</div>' +
        '</button>';
      }).join('');
    }

    panel.innerHTML =
      '<div class="shv-notif-panel-head">' +
        '<span class="shv-notif-panel-title">Thông báo đơn hàng (' + escapeHtml(String(unread)) + ' mới)</span>' +
        '<div style="display:flex;gap:6px;align-items:center;">' +
          '<button type="button" class="shv-notif-ctrl-btn" onclick="window.OmiHubOrderNotifications.refresh(true)">Làm mới</button>' +
          '<button type="button" class="shv-notif-ctrl-btn" onclick="window.OmiHubOrderNotifications.closePanel()" aria-label="Đóng thông báo">✕</button>' +
        '</div>' +
      '</div>' +
      tabsHtml +
      '<div class="shv-notif-panel-controls">' +
        '<button type="button" id="btn-notif-mark-read" class="shv-notif-ctrl-btn" onclick="window.OmiHubOrderNotifications.markAllRead()">Đã đọc hết</button>' +
        '<button type="button" id="btn-notif-sound-toggle" class="shv-notif-ctrl-btn ' + (notifState.soundEnabled ? 'active' : '') + '" onclick="window.OmiHubOrderNotifications.toggleSound()">' + (notifState.soundEnabled ? 'Chuông: Bật' : 'Tắt tiếng') + '</button>' +
        (hasBrowserApi ? '<button type="button" id="btn-notif-browser-perm" class="shv-notif-ctrl-btn ' + (browserPerm === 'granted' ? 'active' : '') + '" onclick="window.OmiHubOrderNotifications.requestBrowserPermission()">' + escapeHtml(browserLabel) + '</button>' : '') +
      '</div>' +
      '<div class="shv-notif-list">' + itemsHtml + '</div>';
  }

  function dispatchForegroundAlerts(newItems) {
    if (!Array.isArray(newItems) || newItems.length === 0) return;
    playNotifChime();
    if (typeof window.showToast === 'function') {
      if (newItems.length <= 2) {
        for (var i = 0; i < newItems.length; i++) {
          var safeTitle = escapeHtml(newItems[i].title || ('#' + (newItems[i].orderSn || '')));
          var safeMsg = escapeHtml(newItems[i].message || '');
          window.showToast(safeTitle + ' — ' + safeMsg, 5000);
        }
      } else {
        window.showToast('Có ' + newItems.length + ' cập nhật đơn hàng mới', 5000);
      }
    }
    if (typeof window.Notification === 'function' && window.Notification.permission === 'granted') {
      try {
        var top = newItems[0];
        var body = newItems.length === 1
          ? top.message
          : (top.title + ' (+' + (newItems.length - 1) + ' cập nhật khác)');
        new window.Notification(newItems.length === 1 ? top.title : 'OmiHub: Cập nhật đơn hàng mới', {
          body: body,
          tag: 'omihub-order-' + (top.eventId || top.orderSn || 'feed'),
        });
      } catch (_) {}
    }
  }

  async function fetchOrderNotifications(isIncremental, forceFetch) {
    if (!isViewAllowed('view-order-list') || redirectingOn401) return;
    if (notifState.loading && !forceFetch) return;
    var reqSeq = ++notifState.requestSeq;
    var reqCat = notifState.activeCategory || 'important';
    notifState.loading = true;
    try {
      var query = { limit: 30, category: reqCat };
      if (isIncremental && notifState.latestCursorMs > 0) {
        query.since = notifState.latestCursorMs;
        if (notifState.latestCursorEventId) {
          query.since_event_id = notifState.latestCursorEventId;
        }
      }
      var res = await apiRequest('GET', '/api/v1/notifications/orders', { query: query });
      if (reqSeq !== notifState.requestSeq) return;
      if (!res || res.status === 401) {
        if (res && res.status === 401) handleUnauthorizedSession();
        return;
      }
      if (!res.ok || !res.json || !res.json.data) return;
      notifState.hasCompletedInitialFetch = true;
      var data = res.json.data;
      var incoming = Array.isArray(data.items) ? data.items : [];
      var cursorNext = Number(data.latestCursorMs || 0);
      var cursorEventNext = typeof data.latestCursorEventId === 'string' ? data.latestCursorEventId : null;
      if (cursorNext > notifState.latestCursorMs) {
        notifState.latestCursorMs = cursorNext;
        notifState.latestCursorEventId = cursorEventNext;
      } else if (cursorNext === notifState.latestCursorMs && cursorEventNext && (!notifState.latestCursorEventId || cursorEventNext > notifState.latestCursorEventId)) {
        notifState.latestCursorEventId = cursorEventNext;
      }

      var newlyArrived = [];
      for (var i = 0; i < incoming.length; i++) {
        var it = incoming[i];
        if (!it || !it.eventId) continue;
        if (!notifState.seenIds.has(it.eventId)) {
          notifState.seenIds.add(it.eventId);
          newlyArrived.push(it);
        }
      }

      if (newlyArrived.length > 0) {
        var merged = newlyArrived.concat(notifState.items);
        notifState.items = merged.slice(0, 50);
        if (isIncremental) {
          dispatchForegroundAlerts(newlyArrived);
          if (state.activeView === 'view-order-list' && window.OmiHubOrderPeriodHistory) {
            if (typeof window.OmiHubOrderPeriodHistory.silentRefreshCurrentPeriod === 'function') {
              try { window.OmiHubOrderPeriodHistory.silentRefreshCurrentPeriod({ minIntervalMs: 15000 }); } catch (_) {}
            } else if (typeof window.OmiHubOrderPeriodHistory.refresh === 'function') {
              try { window.OmiHubOrderPeriodHistory.refresh(); } catch (_) {}
            }
          }
        }
      }
      if (reqCat === 'important') {
        notifState.importantItems = notifState.items.slice(0, 50);
      }
    } catch (_) {
      // Non-blocking background feed: never break main view
    } finally {
      if (reqSeq === notifState.requestSeq) {
        notifState.loading = false;
        notifState.lastFetchAtMs = Date.now();
        renderNotifBadges();
        if (notifState.panelOpen) renderNotifPanel();
      }
    }
  }

  window.OmiHubOrderNotifications = {
    init: function () {
      if (!isViewAllowed('view-order-list')) return;
      loadNotifPrefs();
      ensureMobileNotifButton();
      ensureNotifPanel();
      if (!notifState.outsideBound && document && typeof document.addEventListener === 'function') {
        notifState.outsideBound = true;
        document.addEventListener('click', function (ev) {
          if (!notifState.panelOpen) return;
          var panel = getElSafe('shv-order-notif-panel');
          var btnDesk = getElSafe('btn-order-notif-desktop');
          var btnMob = getElSafe('btn-order-notif-mobile');
          var t = ev && ev.target;
          if (!t || t.isConnected === false) return;
          if (panel && panel.contains && panel.contains(t)) return;
          if (btnDesk && btnDesk.contains && btnDesk.contains(t)) return;
          if (btnMob && btnMob.contains && btnMob.contains(t)) return;
          window.OmiHubOrderNotifications.closePanel();
        });
        document.addEventListener('keydown', function (ev) {
          if (ev && ev.key === 'Escape' && notifState.panelOpen) {
            window.OmiHubOrderNotifications.closePanel();
          }
        });
      }
      if (!notifState.visBound && document && typeof document.addEventListener === 'function') {
        notifState.visBound = true;
        document.addEventListener('visibilitychange', function () {
          if (document.visibilityState === 'visible' && notifState.initialized) {
            fetchOrderNotifications(Boolean(notifState.hasCompletedInitialFetch));
          }
        });
      }
      if (!notifState.pollTimer && typeof window.setInterval === 'function') {
        notifState.pollTimer = window.setInterval(function () {
          if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
          fetchOrderNotifications(Boolean(notifState.hasCompletedInitialFetch));
        }, 30000);
        if (notifState.pollTimer && typeof notifState.pollTimer.unref === 'function') {
          notifState.pollTimer.unref();
        }
      }
      notifState.initialized = true;
      fetchOrderNotifications(false);
    },
    refresh: function (manual) {
      return fetchOrderNotifications(!manual && Boolean(notifState.hasCompletedInitialFetch));
    },
    setCategory: function (cat) {
      var clean = String(cat || 'important').trim().toLowerCase();
      var next = (clean === 'new' || clean === 'cancel_return' || clean === 'all') ? clean : 'important';
      if (notifState.activeCategory === next && notifState.hasCompletedInitialFetch) {
        if (notifState.panelOpen) renderNotifPanel();
        return Promise.resolve();
      }
      notifState.activeCategory = next;
      notifState.items = [];
      notifState.seenIds = new Set();
      notifState.latestCursorMs = 0;
      notifState.latestCursorEventId = null;
      notifState.hasCompletedInitialFetch = false;
      notifState.loading = true;
      if (notifState.panelOpen) renderNotifPanel();
      return fetchOrderNotifications(false, true);
    },
    togglePanel: function () {
      ensureNotifPanel();
      notifState.panelOpen = !notifState.panelOpen;
      var panel = getElSafe('shv-order-notif-panel');
      if (panel) {
        if (notifState.panelOpen) {
          panel.classList.remove('hidden');
          renderNotifPanel();
          if (!notifState.loading && Date.now() - (notifState.lastFetchAtMs || 0) > 5000) {
            fetchOrderNotifications(Boolean(notifState.hasCompletedInitialFetch));
          }
        } else {
          panel.classList.add('hidden');
        }
      }
    },
    closePanel: function () {
      notifState.panelOpen = false;
      var panel = getElSafe('shv-order-notif-panel');
      if (panel) panel.classList.add('hidden');
    },
    markAllRead: function () {
      var latest = notifState.latestCursorMs || Date.now();
      saveLastReadMs(Math.max(latest, Date.now()));
      renderNotifBadges();
      if (notifState.panelOpen) renderNotifPanel();
    },
    toggleSound: function () {
      notifState.soundEnabled = !notifState.soundEnabled;
      try { window.localStorage.setItem('omihub_notif_sound', notifState.soundEnabled ? 'on' : 'off'); } catch (_) {}
      if (notifState.soundEnabled) playNotifChime();
      renderNotifPanel();
    },
    requestBrowserPermission: async function () {
      if (typeof window.Notification !== 'function') return;
      try {
        var perm = await window.Notification.requestPermission();
        if (typeof window.showToast === 'function') {
          window.showToast(perm === 'granted' ? 'Đã bật thông báo trình duyệt.' : 'Trình duyệt chưa cấp quyền thông báo.');
        }
      } catch (_) {}
      renderNotifPanel();
    },
    openOrder: async function (orderSn, itemTs) {
      if (itemTs > notifState.lastReadMs) saveLastReadMs(itemTs);
      window.OmiHubOrderNotifications.closePanel();
      renderNotifBadges();
      switchMainView('view-order-list', 'Quản Lý Đơn Bán TMĐT');
      if (!orderSn) return;
      if (window.OmiHubOrderPeriodHistory && typeof window.OmiHubOrderPeriodHistory.ensureLoaded === 'function') {
        try { await window.OmiHubOrderPeriodHistory.ensureLoaded(); } catch (_) {}
      }
      var input = getElSafe('order-search-input');
      if (input) input.value = orderSn;
      if (typeof window.filterOrderSearch === 'function') {
        try { window.filterOrderSearch(orderSn); } catch (_) {}
      }
      if (typeof window.viewOrderDetail === 'function') {
        try { window.viewOrderDetail(orderSn); } catch (_) {}
      }
    },
    stop: function () {
      if (notifState.pollTimer) {
        clearInterval(notifState.pollTimer);
        notifState.pollTimer = null;
      }
      notifState.initialized = false;
    },
    getState: function () {
      return {
        initialized: notifState.initialized,
        panelOpen: notifState.panelOpen,
        activeCategory: notifState.activeCategory,
        items: notifState.items.slice(),
        unreadCount: computeUnreadCount(),
        latestCursorMs: notifState.latestCursorMs,
        soundEnabled: notifState.soundEnabled,
      };
    },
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
    syncRoleFilteredMobileNav();
    bindShellSurfaceLifecycle();
    lastRoutedHash = null;
    handleHashRouting();
    if (document.body && typeof document.body.setAttribute === 'function') {
      document.body.setAttribute('data-shell-ready', 'true');
    }
    checkOAuthReturnToast();
    if (window.OmiHubOrderPeriodHistory && window.OmiHubOrderPeriodHistory.init) {
      window.OmiHubOrderPeriodHistory.init();
    }
    await hydrateFromLiveApi();
    if (window.OmiHubOrderNotifications && typeof window.OmiHubOrderNotifications.init === 'function') {
      window.OmiHubOrderNotifications.init();
    }
  }

  window.OmiHubDashboardBootstrap = {
    mountAndStart: mountAndStart,
    syncShellSurface: syncShellSurface,
    syncRoleFilteredMobileNav: syncRoleFilteredMobileNav,
    resolveViewFromHash: resolveViewFromHash,
    toggleMobileDrawerSurface: toggleMobileDrawerSurface,
  };
})(window, document);
