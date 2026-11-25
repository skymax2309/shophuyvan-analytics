/**
 * Legacy /pages/login.html Compatibility Redirector (R39 Slice B)
 * Forwards to standalone /login route while preserving safe same-origin return paths
 * and optional one-time owner setup tokens; uses canonical /api/v1/auth/* only.
 */
(function (window) {
  'use strict';

  var gate = window.OmiHubAdminGate;
  var curUrl = new URL(window.location.href);
  var target = new URL('/login', window.location.origin);

  var nextParam = curUrl.searchParams.get('next');
  if (nextParam && gate && typeof gate.sanitizeReturnPath === 'function') {
    var safe = gate.sanitizeReturnPath(nextParam);
    if (safe && safe !== '/dashboard') {
      target.searchParams.set('next', safe);
    }
  }

  ['reason', 'owner_setup_token', 'api_base'].forEach(function (key) {
    var val = (curUrl.searchParams.get(key) || '').trim();
    if (!val) return;
    if (key === 'api_base' && !/^http:\/\/(127\.0\.0\.1|localhost):\d{2,5}$/.test(val)) return;
    target.searchParams.set(key, val);
  });

  window.location.replace(target.pathname + target.search + (window.location.hash || ''));
})(window);
