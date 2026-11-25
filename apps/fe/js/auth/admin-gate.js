/**
 * OmiHub Admin Gate Utilities (R39 Slice B)
 * Shared session guard, safe same-origin return path sanitizer, abort registry,
 * and cross-tab / bfcache invalidation for unauthenticated-safe pages.
 */
(function (window) {
  'use strict';

  var DEFAULT_EDGE_WORKER = 'https://huyvan-worker-api.nghiemchihuy.workers.dev';
  var STAFF_TOKEN_KEY = 'omihub_staff_token';
  var LEGACY_TOKEN_KEY = 'shv_admin_token';
  var LEGACY_USER_KEY = 'shv_admin_user';
  var LOGOUT_BROADCAST_KEY = 'omihub_auth_logout_event';
  var trackedControllers = new Set();

  function resolveApiBaseUrl() {
    var params = new URLSearchParams(window.location.search);
    var queryApi = (params.get('api_base') || params.get('api') || '').trim();
    var configuredApi = (window.__OMIHUB_API_BASE__ || '').trim();
    var storedApi = '';
    try {
      storedApi = (window.localStorage.getItem('omihub_api_base_url') || '').trim();
    } catch (_) {}

    var requestedApi = (queryApi || configuredApi || storedApi || '').replace(/\/+$/, '');
    var host = (window.location && window.location.hostname) || '';
    var isLoopbackOrigin = host === '127.0.0.1' || host === 'localhost';

    if (
      requestedApi === DEFAULT_EDGE_WORKER ||
      (isLoopbackOrigin && requestedApi && (
        requestedApi === window.location.origin ||
        /^http:\/\/(127\.0\.0\.1|localhost):\d{2,5}$/.test(requestedApi)
      ))
    ) {
      return requestedApi;
    }
    return DEFAULT_EDGE_WORKER;
  }

  function getStaffToken() {
    try {
      return (window.localStorage.getItem(STAFF_TOKEN_KEY) || '').trim();
    } catch (_) {
      return '';
    }
  }

  function setStaffToken(token) {
    try {
      if (token) {
        window.localStorage.setItem(STAFF_TOKEN_KEY, String(token).trim());
      } else {
        window.localStorage.removeItem(STAFF_TOKEN_KEY);
      }
    } catch (_) {}
  }

  function clearAllSessionData() {
    abortAllPendingRequests();
    try {
      window.localStorage.removeItem(STAFF_TOKEN_KEY);
      window.localStorage.removeItem(LEGACY_TOKEN_KEY);
      window.localStorage.removeItem(LEGACY_USER_KEY);
    } catch (_) {}
    try {
      window.sessionStorage.clear();
    } catch (_) {}

    window.__OMIHUB_AUTH_SHELL__ = null;
    if (window.__OMIHUB_LIVE_STATE__) {
      window.__OMIHUB_LIVE_STATE__.shops = [];
      window.__OMIHUB_LIVE_STATE__.orders = [];
      window.__OMIHUB_LIVE_STATE__.stats = null;
      window.__OMIHUB_LIVE_STATE__.bots = [];
      window.__OMIHUB_LIVE_STATE__.connected = false;
    }
    if (Array.isArray(window.shopList)) {
      window.shopList.length = 0;
    }
    var appHost = document.getElementById('omihub-app-host');
    if (appHost) {
      appHost.hidden = true;
      appHost.innerHTML = '';
    }
  }

  function sanitizeReturnPath(raw) {
    if (typeof raw !== 'string') return '/dashboard';
    var trimmed = raw.trim();
    if (!trimmed) return '/dashboard';

    for (var i = 0; i < trimmed.length; i++) {
      var code = trimmed.charCodeAt(i);
      if (code < 0x20 || code === 0x7f) return '/dashboard';
    }
    if (!trimmed.startsWith('/')) return '/dashboard';
    if (trimmed.startsWith('//') || trimmed.startsWith('/\\') || trimmed.includes('\\')) {
      return '/dashboard';
    }

    var parsed;
    try {
      parsed = new URL(trimmed, window.location.origin);
    } catch (_) {
      return '/dashboard';
    }
    if (parsed.origin !== window.location.origin) {
      return '/dashboard';
    }

    var normalizedPath = parsed.pathname || '/dashboard';
    if (
      !normalizedPath.startsWith('/') ||
      normalizedPath.startsWith('//') ||
      normalizedPath.includes('\\') ||
      /^\/{2,}/.test(normalizedPath)
    ) {
      return '/dashboard';
    }

    var canonicalPath = normalizedPath.replace(/\/+$/, '').toLowerCase() || '/';
    if (
      canonicalPath === '/login' ||
      canonicalPath === '/login.html' ||
      canonicalPath === '/pages/login' ||
      canonicalPath === '/pages/login.html'
    ) {
      return '/dashboard';
    }
    if (canonicalPath === '/' || canonicalPath === '/index.html') {
      normalizedPath = '/dashboard';
    }

    return normalizedPath + (parsed.search || '') + (parsed.hash || '');
  }

  function buildLoginUrl(options) {
    var opts = options || {};
    var intended = opts.next !== undefined
      ? opts.next
      : (window.location.pathname + window.location.search + window.location.hash);
    var safeNext = sanitizeReturnPath(intended);
    var target = new URL('/login', window.location.origin);
    if (safeNext && safeNext !== '/dashboard') {
      target.searchParams.set('next', safeNext);
    } else if (safeNext === '/dashboard' && opts.includeDefaultNext) {
      target.searchParams.set('next', '/dashboard');
    }
    if (opts.reason) {
      target.searchParams.set('reason', String(opts.reason));
    }
    var curParams = new URLSearchParams(window.location.search);
    var apiBaseParam = (curParams.get('api_base') || '').trim();
    if (apiBaseParam && /^http:\/\/(127\.0\.0\.1|localhost):\d{2,5}$/.test(apiBaseParam)) {
      target.searchParams.set('api_base', apiBaseParam);
    }
    return target.pathname + target.search;
  }

  function redirectToLogin(options) {
    window.location.replace(buildLoginUrl(options));
  }

  function clearSessionAndRedirectToLogin(options) {
    clearAllSessionData();
    try {
      window.localStorage.setItem(LOGOUT_BROADCAST_KEY, String(Date.now()));
    } catch (_) {}
    redirectToLogin(options);
  }

  function createTrackedSignal(externalSignal) {
    if (typeof AbortController === 'undefined') return externalSignal;
    var controller = new AbortController();
    trackedControllers.add(controller);

    if (externalSignal) {
      if (externalSignal.aborted) {
        controller.abort();
      } else {
        externalSignal.addEventListener('abort', function () {
          controller.abort();
        }, { once: true });
      }
    }

    return {
      signal: controller.signal,
      release: function () {
        trackedControllers.delete(controller);
      },
    };
  }

  function abortAllPendingRequests() {
    trackedControllers.forEach(function (controller) {
      try {
        controller.abort();
      } catch (_) {}
    });
    trackedControllers.clear();
  }

  function installLogoutLifecycleGuards(opts) {
    var options = opts || {};
    var onInvalidate = typeof options.onInvalidate === 'function' ? options.onInvalidate : null;
    var mountedTokenSnapshot = getStaffToken();

    window.addEventListener('pageshow', function (event) {
      var token = getStaffToken();
      if (!token && !options.allowUnauthenticated) {
        clearAllSessionData();
        if (onInvalidate) onInvalidate('session_missing');
        else redirectToLogin({ reason: 'session_required' });
        return;
      }
      if (event && event.persisted && !options.allowUnauthenticated && !getStaffToken()) {
        clearAllSessionData();
        redirectToLogin({ reason: 'logged_out' });
      }
    });

    window.addEventListener('storage', function (event) {
      if (!event || options.allowUnauthenticated) return;
      if (event.key === LOGOUT_BROADCAST_KEY || (event.key === STAFF_TOKEN_KEY && !event.newValue)) {
        clearAllSessionData();
        if (onInvalidate) onInvalidate('logged_out');
        else redirectToLogin({ reason: 'logged_out' });
        return;
      }
      if (event.key === STAFF_TOKEN_KEY && event.newValue && event.newValue !== mountedTokenSnapshot) {
        mountedTokenSnapshot = event.newValue;
        abortAllPendingRequests();
        window.__OMIHUB_AUTH_SHELL__ = null;
        var host = document.getElementById('omihub-app-host');
        if (host) {
          host.hidden = true;
          host.innerHTML = '';
        }
        window.location.reload();
      }
    });
  }

  async function apiFetch(apiBase, method, pathname, options) {
    var opts = options || {};
    var url = new URL(pathname, apiBase.replace(/\/+$/, '') + '/');
    if (opts.query) {
      Object.entries(opts.query).forEach(function (pair) {
        if (pair[1] !== undefined && pair[1] !== null && String(pair[1]) !== '') {
          url.searchParams.set(pair[0], String(pair[1]));
        }
      });
    }

    var headers = { Accept: 'application/json' };
    if (opts.body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }
    var token = opts.token !== undefined ? opts.token : getStaffToken();
    if (token) {
      headers.Authorization = 'Bearer ' + token;
    }

    var tracked = createTrackedSignal(opts.signal);
    var signal = tracked && tracked.signal ? tracked.signal : opts.signal;
    try {
      var res = await window.fetch(url.toString(), {
        method: method,
        headers: headers,
        body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
        cache: 'no-store',
        signal: signal,
      });
      var json = await res.json().catch(function () { return null; });
      return {
        ok: Boolean(res.ok && json && json.success === true),
        status: res.status,
        json: json,
      };
    } finally {
      if (tracked && typeof tracked.release === 'function') {
        tracked.release();
      }
    }
  }

  window.OmiHubAdminGate = {
    STAFF_TOKEN_KEY: STAFF_TOKEN_KEY,
    LEGACY_TOKEN_KEY: LEGACY_TOKEN_KEY,
    resolveApiBaseUrl: resolveApiBaseUrl,
    getStaffToken: getStaffToken,
    setStaffToken: setStaffToken,
    clearAllSessionData: clearAllSessionData,
    sanitizeReturnPath: sanitizeReturnPath,
    buildLoginUrl: buildLoginUrl,
    redirectToLogin: redirectToLogin,
    clearSessionAndRedirectToLogin: clearSessionAndRedirectToLogin,
    createTrackedSignal: createTrackedSignal,
    abortAllPendingRequests: abortAllPendingRequests,
    installLogoutLifecycleGuards: installLogoutLifecycleGuards,
    apiFetch: apiFetch,
  };
})(window);
