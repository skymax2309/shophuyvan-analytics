/**
 * OmiHub Order Sub-Router & Strict Surface Separator (Rule 0F + Core-First)
 * Physically mounts ONLY the active surface ('desktop' OR 'mobile') inside
 * #orders-module-dynamic-root, eliminating dual hidden DOM trees and ensuring
 * Mobile WebApp maintains strictly 0 <table> tags across all 5 sub-screens.
 */
(function (window, document) {
  'use strict';

  var VALID_ROUTES = {
    'orders': { title: 'Quản lý đơn bán', navId: 'nav-order-list' },
    'returns': { title: 'Quản lý trả hàng', navId: 'nav-order-returns' },
    'print-history': { title: 'Lịch sử in đơn', navId: 'nav-order-print-history' },
    'pick-lists': { title: 'Nhặt hàng', navId: 'nav-order-pick-lists' },
    'handover-bills': { title: 'Phiếu giao / nhận', navId: 'nav-order-handover-bills' },
  };

  var routerState = {
    activeSubRoute: 'orders',
    activeSurface: null,
    mountedRoot: null,
  };

  function resolveSurface() {
    var w = Number(window && window.innerWidth ? window.innerWidth : 0);
    return (w > 0 && w <= 768) ? 'mobile' : 'desktop';
  }

  function resolveInitialRoute() {
    var h = String((window.location && window.location.hash) || '').toLowerCase();
    if (h === '#order-returns' || h === '#returns' || h === '#tra-hang') return 'returns';
    if (h === '#print-history' || h === '#lich-su-in') return 'print-history';
    if (h === '#pick-lists' || h === '#nhat-hang') return 'pick-lists';
    if (h === '#handover-bills' || h === '#phieu-giao-nhan') return 'handover-bills';
    return 'orders';
  }

  function unmountLegacySubOverlays(targetSubRoute) {
    if (
      targetSubRoute !== 'returns' &&
      window.OmiHubReturnsManager &&
      typeof window.OmiHubReturnsManager.isReturnsWorkspaceOpen === 'function' &&
      window.OmiHubReturnsManager.isReturnsWorkspaceOpen() &&
      typeof window.OmiHubReturnsManager.closeReturnsWorkspace === 'function'
    ) {
      window.OmiHubReturnsManager.closeReturnsWorkspace();
    }
    if (
      targetSubRoute !== 'print-history' &&
      window.OmiHubPrintManager &&
      typeof window.OmiHubPrintManager.isPrintHistoryOpen === 'function' &&
      window.OmiHubPrintManager.isPrintHistoryOpen() &&
      typeof window.OmiHubPrintManager.closePrintHistoryWorkspace === 'function'
    ) {
      window.OmiHubPrintManager.closePrintHistoryWorkspace();
    }
    if (
      targetSubRoute !== 'pick-lists' &&
      targetSubRoute !== 'handover-bills' &&
      window.OmiHubWarehouseOps &&
      typeof window.OmiHubWarehouseOps.isWarehouseWorkspaceOpen === 'function' &&
      window.OmiHubWarehouseOps.isWarehouseWorkspaceOpen() &&
      typeof window.OmiHubWarehouseOps.closeWarehouseWorkspace === 'function'
    ) {
      window.OmiHubWarehouseOps.closeWarehouseWorkspace();
    }
    var legacyIds = [
      'shv-returns-workspace',
      'shv-print-history-workspace',
      'shv-warehouse-ops-workspace',
    ];
    for (var i = 0; i < legacyIds.length; i++) {
      var el = document.getElementById(legacyIds[i]);
      if (el && el.style) el.style.display = 'none';
    }
    var dynRoot = document.getElementById('orders-module-dynamic-root');
    if (dynRoot && dynRoot.style && dynRoot.style.display === 'none') {
      dynRoot.style.display = '';
    }
  }

  function activateSubWorkspaceAdapter(subRoute, surface) {
    unmountLegacySubOverlays(subRoute);

    if (subRoute === 'orders') {
      if (surface === 'mobile') {
        var mobHost = document.getElementById('orders-mobile-webapp-host');
        if (window.OmiHubOrdersMobileWebApp && typeof window.OmiHubOrdersMobileWebApp.mount === 'function') {
          window.OmiHubOrdersMobileWebApp.mount(mobHost);
        } else if (window.OmiHubOrdersMobile && typeof window.OmiHubOrdersMobile.mount === 'function') {
          window.OmiHubOrdersMobile.mount(mobHost);
        }
        if (window.OmiHubOrderPeriodHistory) {
          if (typeof window.OmiHubOrderPeriodHistory.init === 'function') window.OmiHubOrderPeriodHistory.init();
          if (typeof window.OmiHubOrderPeriodHistory.ensureLoaded === 'function') window.OmiHubOrderPeriodHistory.ensureLoaded();
        }
      } else {
        var deskHost = document.getElementById('orders-desktop-workbench-host');
        if (deskHost && !deskHost.querySelector('#shv-oms-desk-root')) {
          deskHost.innerHTML = '';
        }
        if (window.OmiHubOrdersDesktop && typeof window.OmiHubOrdersDesktop.mount === 'function') {
          window.OmiHubOrdersDesktop.mount(deskHost);
        }
        if (window.OmiHubOrderPeriodHistory) {
          if (typeof window.OmiHubOrderPeriodHistory.init === 'function') window.OmiHubOrderPeriodHistory.init();
          if (typeof window.OmiHubOrderPeriodHistory.ensureLoaded === 'function') window.OmiHubOrderPeriodHistory.ensureLoaded();
        } else if (typeof window.renderOrdersTable === 'function') {
          var liveOrders = window.__OMIHUB_LIVE_STATE__ && window.__OMIHUB_LIVE_STATE__.orders;
          if (Array.isArray(liveOrders)) window.renderOrdersTable(liveOrders);
        }
      }
      return;
    }

    if (surface === 'mobile') {
      var mobSubHost = document.getElementById('orders-mobile-webapp-host');
      if (mobSubHost && window.OmiHubOrdersMobileWebApp && typeof window.OmiHubOrdersMobileWebApp.mount === 'function') {
        if (!document.getElementById('shv-mob-subroute-body')) {
          mobSubHost.innerHTML = '';
        }
        window.OmiHubOrdersMobileWebApp.mount(mobSubHost);
      }
    }

    if (subRoute === 'returns') {
      if (window.OmiHubReturnsManager && typeof window.OmiHubReturnsManager.openReturnsWorkspace === 'function') {
        window.OmiHubReturnsManager.openReturnsWorkspace('all', { fromRouter: true, surface: surface });
      }
      return;
    }

    if (subRoute === 'print-history') {
      if (window.OmiHubPrintManager && typeof window.OmiHubPrintManager.openPrintHistoryWorkspace === 'function') {
        window.OmiHubPrintManager.openPrintHistoryWorkspace({ fromRouter: true, surface: surface });
      }
      return;
    }

    if (subRoute === 'pick-lists') {
      if (window.OmiHubWarehouseOps && typeof window.OmiHubWarehouseOps.openWarehouseWorkspace === 'function') {
        window.OmiHubWarehouseOps.openWarehouseWorkspace('pick', { fromRouter: true, surface: surface });
      }
      return;
    }

    if (subRoute === 'handover-bills') {
      if (window.OmiHubWarehouseOps && typeof window.OmiHubWarehouseOps.openWarehouseWorkspace === 'function') {
        window.OmiHubWarehouseOps.openWarehouseWorkspace('handover', { fromRouter: true, surface: surface });
      }
    }
  }

  function ensureSurfaceMounted(forceRemount) {
    var root = document && typeof document.getElementById === 'function'
      ? document.getElementById('orders-module-dynamic-root')
      : null;
    if (!root) return null;

    var surface = resolveSurface();
    var existingChild = root.querySelector('[data-oms-surface="' + surface + '"]');
    if (!forceRemount && routerState.activeSurface === surface && existingChild) {
      return { root: root, surface: surface, host: existingChild };
    }

    // Physical separation: clear opposing surface DOM completely before mounting active surface
    root.innerHTML = '';
    root.setAttribute('data-active-oms-surface', surface);
    var host = document.createElement('div');
    host.id = surface === 'mobile' ? 'orders-mobile-webapp-host' : 'orders-desktop-workbench-host';
    host.className = surface === 'mobile' ? 'shv-oms-mobile-shell' : 'shv-oms-desktop-shell';
    host.setAttribute('data-oms-surface', surface);
    host.setAttribute('data-oms-route', routerState.activeSubRoute);
    root.appendChild(host);

    routerState.activeSurface = surface;
    routerState.mountedRoot = host;

    if (surface === 'mobile') {
      if (window.OmiHubOrdersMobileWebApp && typeof window.OmiHubOrdersMobileWebApp.mount === 'function') {
        window.OmiHubOrdersMobileWebApp.mount(host);
      } else if (window.OmiHubOrdersMobile && typeof window.OmiHubOrdersMobile.mount === 'function') {
        window.OmiHubOrdersMobile.mount(host);
      }
    } else {
      if (window.OmiHubOrdersDesktop && typeof window.OmiHubOrdersDesktop.mount === 'function') {
        window.OmiHubOrdersDesktop.mount(host);
      }
    }

    return { root: root, surface: surface, host: host };
  }

  function activate(subRoute, opts) {
    var target = VALID_ROUTES[subRoute] ? subRoute : resolveInitialRoute();
    routerState.activeSubRoute = target;
    var mounted = ensureSurfaceMounted(Boolean(opts && opts.forceRemount));
    if (!mounted) return;
    mounted.host.setAttribute('data-oms-route', target);
    activateSubWorkspaceAdapter(target, mounted.surface);
  }

  function handleSurfaceViewportChange() {
    var nextSurface = resolveSurface();
    if (routerState.activeSurface === nextSurface) return;
    var viewEl = document.getElementById('view-order-list');
    var mounted = ensureSurfaceMounted(true);
    if (mounted && (!viewEl || viewEl.style.display !== 'none')) {
      activateSubWorkspaceAdapter(routerState.activeSubRoute, mounted.surface);
    }
  }

  if (typeof window.addEventListener === 'function') {
    window.addEventListener('resize', handleSurfaceViewportChange);
  }
  if (typeof window.matchMedia === 'function') {
    try {
      var mq = window.matchMedia('(max-width: 768px)');
      if (mq && typeof mq.addEventListener === 'function') {
        mq.addEventListener('change', handleSurfaceViewportChange);
      }
    } catch (_) {}
  }

  window.OmiHubOrderRouter = {
    activate: activate,
    ensureSurfaceMounted: ensureSurfaceMounted,
    getActiveRoute: function () { return routerState.activeSubRoute; },
    getActiveSurface: function () { return resolveSurface(); },
    handleViewportChange: handleSurfaceViewportChange,
  };
})(window, document);
