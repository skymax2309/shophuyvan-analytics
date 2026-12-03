/**
 * =========================================================================
 * OMIHUB ERP — STOCK LEDGER & BOUNDED PERIOD MOVEMENTS MODULE
 * File: analytics/apps/fe/js/inventory/inventory-ledger.js
 * Implements Contract 1 (GET /api/v1/inventory/ledger) and
 * Contract 2 (GET /api/v1/inventory/reports/period-movements) with strict
 * fail-closed validation, null-redaction fidelity, out-of-order protection,
 * and Desktop vs Mobile WebApp UI separation.
 * =========================================================================
 */
(function (window) {
  'use strict';

  var DAY_MS = 86400000;
  var MAX_LEDGER_LIMIT = 200;
  var MAX_LEDGER_OFFSET = 10000;
  var MAX_PERIOD_DAYS = 31;
  var LIMIT_CHOICES = [20, 50, 100, 200];

  var MOVEMENT_TYPE_OPTIONS = [
    ['', 'Tất cả loại biến động'],
    ['IMPORT_RECEIPT', 'Nhập hàng PO'],
    ['MANUAL_EDIT', 'Điều chỉnh tay'],
    ['BULK_ADJUST', 'Sửa hàng loạt'],
    ['BULK_ROLLBACK', 'Hoàn tác hàng loạt'],
    ['RESERVE', 'Giữ hàng đơn'],
    ['FULFILL_DEDUCT', 'Xuất kho đóng hàng'],
    ['CANCEL_RELEASE', 'Hủy giữ hàng'],
    ['RETURN_RESTOCK', 'Hoàn hàng nhập lại'],
  ];

  var MOVEMENT_TYPE_LABELS = {
    IMPORT_RECEIPT: 'Nhập hàng PO',
    MANUAL_EDIT: 'Điều chỉnh tay',
    MANUAL_ADJUST: 'Điều chỉnh tay',
    BULK_ADJUST: 'Sửa hàng loạt',
    BULK_ROLLBACK: 'Hoàn tác hàng loạt',
    RESERVE: 'Giữ hàng đơn',
    ORDER_RESERVE: 'Giữ hàng đơn',
    FULFILL_DEDUCT: 'Xuất kho đóng hàng',
    ORDER_DEDUCT: 'Xuất kho đóng hàng',
    CANCEL_RELEASE: 'Hủy giữ hàng',
    ORDER_RELEASE: 'Hủy giữ hàng',
    RETURN_RESTOCK: 'Hoàn hàng nhập lại',
    ORDER_RETURN: 'Hoàn hàng nhập lại',
    POS_DEDUCT: 'Bán tại quầy',
    POOL_TRANSFER: 'Chuyển kho',
    INITIAL_SYNC: 'Đồng bộ ban đầu',
  };

  function formatMovementTypeLabel(raw) {
    var code = String(raw || '').trim().toUpperCase();
    return MOVEMENT_TYPE_LABELS[code] || String(raw || 'Khác');
  }

  var BOUNDARY_LABELS = {
    NO_MOVEMENTS: 'Không ghi nhận biến động nào trong kỳ',
    RECORDED_CHAIN_CONSISTENT: 'Chuỗi bản ghi liên tục (chưa chốt tồn đầu/cuối kỳ)',
    LEDGER_GAP: 'Phát hiện gián đoạn chuỗi bản ghi trong kỳ',
    AMBIGUOUS_EVENT_ORDER: 'Có bản ghi trùng mốc thời gian nên chưa xác định thứ tự',
  };

  var EXTRA_ERROR_MESSAGES = {
    LEDGER_POOL_SCHEMA_UNAVAILABLE: 'Thiếu cột phân bổ kho (503).',
    LEDGER_READ_UNAVAILABLE: 'Không đọc được nhật ký DB (503).',
    LEDGER_INVALID_PAYLOAD: 'Dữ liệu nhật ký không hợp lệ.',
    LEDGER_INVALID_META: 'Thông tin phân trang/phạm vi nhật ký không hợp lệ.',
    INVALID_LEDGER_FILTER: 'Bộ lọc nhật ký không hợp lệ hoặc bị trùng lặp.',
    INVALID_LEDGER_PAGINATION: 'Tham số phân trang nhật ký không hợp lệ (limit 1..200, offset 0..10000).',
    LEDGER_SHOP_FORBIDDEN: 'Gian hàng này nằm ngoài phạm vi nhật ký được cấp quyền.',
    LEDGER_SCOPE_UNAVAILABLE: 'Không xác minh được phạm vi gian hàng cho nhật ký.',
    INVALID_REPORT_FILTER: 'Chỉ hỗ trợ lọc một mã SKU chính xác và một khoảng ngày duy nhất.',
    INVALID_REPORT_PERIOD: 'Khoảng ngày báo cáo không hợp lệ (tối đa 31 ngày, YYYY-MM-DD, Từ ngày < Đến trước ngày).',
    REPORT_PERIOD_TOO_DENSE: 'Khoảng thời gian có quá nhiều biến động — hãy thu hẹp khoảng ngày; không hiển thị số liệu bán phần.',
    REPORT_MOVEMENT_UNRECONCILED: 'Phát hiện dòng biến động chưa đối soát hợp lệ — không tổng hợp số liệu kỳ.',
    PERIOD_REPORT_INVALID_PAYLOAD: 'Dữ liệu báo cáo nhập/xuất theo kỳ không hợp lệ.',
    UNAUTHORIZED: 'Hết phiên đăng nhập (401).',
    FORBIDDEN: 'Không có quyền truy cập chức năng này (403).',
    SERVICE_UNAVAILABLE: 'Dịch vụ nhật ký gián đoạn (503).',
  };

  var PERIOD_TOTAL_FIELDS = [
    ['receipts', 'Nhập hàng PO (receipts)'],
    ['fulfilled', 'Xuất kho đóng hàng (fulfilled)'],
    ['returns', 'Hoàn hàng nhập lại (returns)'],
    ['adjustmentIn', 'Điều chỉnh tăng (adjustmentIn)'],
    ['adjustmentOut', 'Điều chỉnh giảm (adjustmentOut)'],
    ['reservedAdded', 'Tăng giữ đơn (reservedAdded)'],
    ['reservedReleased', 'Giải phóng giữ đơn (reservedReleased)'],
    ['physicalDelta', 'Biến động vật lý ròng (physicalDelta)'],
    ['reservedDelta', 'Biến động giữ đơn ròng (reservedDelta)'],
  ];

  function isPlainObject(val) {
    return Boolean(val) && typeof val === 'object' && !Array.isArray(val);
  }

  function applyDefaults(target, defaults) {
    var keys = Object.keys(defaults);
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i];
      if (target[k] === undefined) target[k] = defaults[k];
    }
    return target;
  }

  function hasControlChars(str) {
    for (var i = 0; i < str.length; i++) {
      var c = str.charCodeAt(i);
      if (c < 0x20 || c === 0x7f) return true;
    }
    return false;
  }

  function parseCalendarDateUtcMs(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return NaN;
    var parts = value.split('-');
    var y = Number(parts[0]);
    var m = Number(parts[1]);
    var d = Number(parts[2]);
    if (!Number.isSafeInteger(y) || !Number.isSafeInteger(m) || !Number.isSafeInteger(d)) return NaN;
    var ms = Date.UTC(y, m - 1, d);
    if (!Number.isFinite(ms)) return NaN;
    var check = new Date(ms);
    if (check.getUTCFullYear() !== y || check.getUTCMonth() + 1 !== m || check.getUTCDate() !== d) return NaN;
    return ms;
  }

  function buildQueryString(pairs) {
    var seen = Object.create(null);
    var parts = [];
    for (var i = 0; i < pairs.length; i++) {
      var k = String(pairs[i][0]);
      if (Object.prototype.hasOwnProperty.call(seen, k)) continue;
      seen[k] = true;
      parts.push(encodeURIComponent(k) + '=' + encodeURIComponent(String(pairs[i][1])));
    }
    return parts.join('&');
  }

  function hashOpaqueString(str) {
    var h = 0x811c9dc5;
    for (var i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    return (h >>> 0).toString(16);
  }

  /**
   * Create the inventory ledger and observed period movement module bound to host dependencies.
   */
  function createLedgerModule(deps) {
    if (!isPlainObject(deps) || !isPlainObject(deps.core) || !isPlainObject(deps.state)) {
      throw new Error('OmiHubInventoryLedger.createLedgerModule requires deps.state and deps.core');
    }

    var state = deps.state;
    var core = deps.core;
    var renderView = typeof deps.renderView === 'function' ? deps.renderView : function () {};
    var fetchPoolsPage = typeof deps.fetchPoolsPage === 'function' ? deps.fetchPoolsPage : null;

    var toFiniteNumber = core.toFiniteNumber;
    var formatNum = core.formatNum;
    var formatDateTimeVn = core.formatDateTimeVn;
    var escapeHtml = core.escapeHtml;
    var sanitizeOperatorText = core.sanitizeOperatorText;
    var apiRequest = core.apiRequest;
    var extractErrorInfo = core.extractErrorInfo;
    var invErrMsgs = core.INVENTORY_ERROR_MESSAGES || {};

    var ledgerLastMob = null;
    var ledgerResizeBound = false;

    function getActivePools() {
      return typeof core.getActivePools === 'function' ? core.getActivePools(state) : [];
    }

    function getPoolDisplayName(poolId) {
      return typeof core.getPoolDisplayName === 'function'
        ? core.getPoolDisplayName(state, poolId)
        : (poolId || 'Kho chung (chưa phân bổ)');
    }

    function getCurrentStaffRole() {
      if (typeof core.getCurrentStaffRole !== 'function') return null;
      var raw = core.getCurrentStaffRole();
      if (typeof raw !== 'string') return null;
      var trimmed = raw.trim().toUpperCase();
      return trimmed || null;
    }

    function getCurrentAuthUser() {
      if (typeof window === 'undefined') return null;
      if (isPlainObject(window.__OMIHUB_AUTH_SHELL__) && isPlainObject(window.__OMIHUB_AUTH_SHELL__.user)) {
        return window.__OMIHUB_AUTH_SHELL__.user;
      }
      if (window.OmiHubOwnerAccess && typeof window.OmiHubOwnerAccess.getCurrentProfile === 'function') {
        try {
          var profile = window.OmiHubOwnerAccess.getCurrentProfile();
          if (isPlainObject(profile)) return profile;
        } catch (_) {}
      }
      return null;
    }

    function resolveKnownAuthScope() {
      var user = getCurrentAuthUser();
      var shellRole = user && typeof user.role === 'string' ? user.role.trim().toUpperCase() : '';
      var role = shellRole || getCurrentStaffRole();
      if (!user || !role) {
        return { known: false, canReadGlobal: false, role: role || null };
      }
      if (role === 'ADMIN') {
        return { known: true, canReadGlobal: true, role: role };
      }
      var rawShops = Array.isArray(user.allowedShopIds)
        ? user.allowedShopIds
        : (Array.isArray(user.allowed_shop_ids) ? user.allowed_shop_ids : null);
      if (!rawShops) {
        return { known: false, canReadGlobal: false, role: role };
      }
      var hasWildcard = false;
      for (var i = 0; i < rawShops.length; i++) {
        if (typeof rawShops[i] === 'string' && rawShops[i].trim() === '*') {
          hasWildcard = true;
          break;
        }
      }
      return { known: true, canReadGlobal: hasWildcard, role: role };
    }

    function getAuthContextSignature() {
      var user = getCurrentAuthUser();
      var shellRole = user && typeof user.role === 'string' ? user.role.trim().toUpperCase() : '';
      var role = shellRole || getCurrentStaffRole() || '';
      var token = '';
      if (typeof core.getAuthToken === 'function') {
        token = String(core.getAuthToken() || '');
      } else if (typeof window !== 'undefined' && window.localStorage && typeof window.localStorage.getItem === 'function') {
        try {
          token = String(window.localStorage.getItem('omihub_staff_token') || window.localStorage.getItem('shv_admin_token') || '');
        } catch (_) {}
      }
      var tokenSig = token ? hashOpaqueString(token) : '';
      var uid = user ? String(user.id || user.email || '').trim() : '';
      var rawShops = user
        ? (Array.isArray(user.allowedShopIds) ? user.allowedShopIds : (Array.isArray(user.allowed_shop_ids) ? user.allowed_shop_ids : null))
        : null;
      var shopsSig = '?';
      if (rawShops) {
        var shopSet = Object.create(null);
        var shops = [];
        for (var i = 0; i < rawShops.length; i++) {
          var s = String(rawShops[i] == null ? '' : rawShops[i]).trim();
          if (s && !Object.prototype.hasOwnProperty.call(shopSet, s)) {
            shopSet[s] = true;
            shops.push(s);
          }
        }
        shops.sort();
        shopsSig = '[' + shops.join(',') + ']';
      }
      return [uid, role, shopsSig, tokenSig].join('|');
    }

    function isAuthOrScopeError(status, code) {
      return status === 401 || status === 403 ||
        code === 'UNAUTHORIZED' || code === 'FORBIDDEN' ||
        code === 'LEDGER_SHOP_FORBIDDEN' || code === 'LEDGER_SCOPE_UNAVAILABLE' ||
        code === 'SESSION_REVOKED' || code === 'TOKEN_REVOKED' || code === 'AUTH_REQUIRED';
    }

    function isSessionExpiredError(status, code) {
      return status === 401 || code === 'UNAUTHORIZED' || code === 'SESSION_REVOKED' || code === 'TOKEN_REVOKED' || code === 'AUTH_REQUIRED';
    }

    function isTransientSameScopeError(status, code) {
      if (isAuthOrScopeError(status, code)) return false;
      return code === 'NETWORK_ERROR' || status === 503 || status === 502 || status === 504 || status === 429 ||
        code === 'SERVICE_UNAVAILABLE' || code === 'LEDGER_READ_UNAVAILABLE' || code === 'LEDGER_POOL_SCHEMA_UNAVAILABLE';
    }

    function clampInt(val, fallback, min, max) {
      var i = Math.trunc(toFiniteNumber(val, fallback));
      if (!Number.isSafeInteger(i)) return fallback;
      if (i < min) return min;
      if (i > max) return max;
      return i;
    }

    function clampLimit(val) { return clampInt(val, 50, 1, MAX_LEDGER_LIMIT); }
    function clampOffset(val) { return clampInt(val, 0, 0, MAX_LEDGER_OFFSET); }

    function defaultLedgerMeta(limit, offset) {
      return {
        ledgerScope: null,
        balanceScope: null,
        ledgerPage: { limit: limit, offset: offset, hasMore: false, nextOffset: null, limitReached: false },
      };
    }

    function ensureLedgerState() {
      if (!isPlainObject(state.ledger)) state.ledger = {};
      var lg = applyDefaults(state.ledger, {
        loaded: false, loading: false, status: 'idle', stale: false, needsLogin: false,
        errorCode: null, requestSeq: 0, abortCtrl: null, loadedFilterKey: '', loadedScopeLabel: '',
        loadedAuthSig: '', mobileFilterOpen: false, poolId: '', sku: '', movementType: '',
        limit: 50, offset: 0, items: [], error: null, subTab: 'entries', meta: null,
      });
      lg.poolId = typeof lg.poolId === 'string' ? lg.poolId : '';
      lg.sku = typeof lg.sku === 'string' ? lg.sku : '';
      lg.movementType = typeof lg.movementType === 'string' ? lg.movementType : '';
      lg.loadedAuthSig = typeof lg.loadedAuthSig === 'string' ? lg.loadedAuthSig : '';
      lg.limit = clampLimit(lg.limit);
      lg.offset = clampOffset(lg.offset);
      if (!Array.isArray(lg.items)) lg.items = [];
      if (lg.subTab !== 'entries' && lg.subTab !== 'period') lg.subTab = 'entries';
      return lg;
    }

    function ensurePeriodState() {
      if (!isPlainObject(state.periodReport)) state.periodReport = {};
      var pr = applyDefaults(state.periodReport, {
        sku: '', from: '', to: '', loading: false, loaded: false, status: 'idle',
        error: null, errorCode: null, needsLogin: false, requestSeq: 0, abortCtrl: null,
        mobileFilterOpen: false, data: null, loadedFilterKey: '', loadedAuthSig: '',
      });
      pr.sku = typeof pr.sku === 'string' ? pr.sku : '';
      pr.from = typeof pr.from === 'string' ? pr.from : '';
      pr.to = typeof pr.to === 'string' ? pr.to : '';
      pr.loadedAuthSig = typeof pr.loadedAuthSig === 'string' ? pr.loadedAuthSig : '';
      return pr;
    }

    function clearSensitiveLedgerData(lg, limit, offset) {
      lg.items = [];
      lg.loaded = false;
      lg.stale = false;
      lg.loadedFilterKey = '';
      lg.loadedScopeLabel = '';
      lg.loadedAuthSig = '';
      lg.meta = defaultLedgerMeta(
        clampLimit(limit !== undefined ? limit : lg.limit),
        clampOffset(offset !== undefined ? offset : lg.offset)
      );
    }

    function clearSensitivePeriodData(pr) {
      pr.data = null;
      pr.loaded = false;
      pr.loadedFilterKey = '';
      pr.loadedAuthSig = '';
    }

    function enforceAuthContextFreshness(lg, pr) {
      var curSig = getAuthContextSignature();
      var authScope = resolveKnownAuthScope();
      if (
        (lg.loadedAuthSig && lg.loadedAuthSig !== curSig) ||
        ((lg.loaded || lg.items.length > 0) && !validateLedgerMeta(lg.meta, lg.limit, lg.offset, authScope).ok)
      ) {
        lg.requestSeq = toFiniteNumber(lg.requestSeq, 0) + 1;
        abortInFlight(lg);
        clearSensitiveLedgerData(lg);
        lg.loading = false;
        lg.status = lg.error ? 'error' : 'idle';
      }
      var role = getCurrentStaffRole();
      if ((pr.loadedAuthSig && pr.loadedAuthSig !== curSig) || (role !== null && role !== 'ADMIN' && pr.data)) {
        pr.requestSeq = toFiniteNumber(pr.requestSeq, 0) + 1;
        abortInFlight(pr);
        clearSensitivePeriodData(pr);
        pr.loading = false;
        pr.status = (role !== null && role !== 'ADMIN') ? 'restricted' : (pr.error ? 'error' : 'idle');
      }
      return curSig;
    }

    function clearSensitiveCache() {
      var lg = ensureLedgerState();
      var pr = ensurePeriodState();
      lg.requestSeq = toFiniteNumber(lg.requestSeq, 0) + 1;
      abortInFlight(lg);
      clearSensitiveLedgerData(lg);
      lg.loading = false;
      lg.error = null;
      lg.errorCode = null;
      lg.needsLogin = false;
      lg.status = 'idle';

      pr.requestSeq = toFiniteNumber(pr.requestSeq, 0) + 1;
      abortInFlight(pr);
      clearSensitivePeriodData(pr);
      pr.loading = false;
      pr.error = null;
      pr.errorCode = null;
      pr.needsLogin = false;
      pr.status = 'idle';
      renderView();
    }

    function ledgerFilterKey(src) {
      return [
        String(src.poolId || '').trim(),
        String(src.sku || '').trim(),
        String(src.movementType || '').trim(),
        clampLimit(src.limit),
        clampOffset(src.offset),
      ].join('|');
    }

    function buildScopeLabel(reqF, meta) {
      var parts = [];
      if (reqF.poolId === 'UNALLOCATED' || reqF.poolId === '__UNALLOCATED__') {
        parts.push('Kho: Kho chung (chưa phân bổ)');
      } else if (reqF.poolId) {
        parts.push('Kho: ' + getPoolDisplayName(reqF.poolId));
      } else {
        parts.push('Kho: Tất cả');
      }
      if (reqF.sku) parts.push('SKU: ' + reqF.sku);
      if (reqF.movementType) parts.push('Loại: ' + reqF.movementType);
      parts.push('offset ' + reqF.offset + ', limit ' + reqF.limit);
      if (meta && meta.ledgerScope) parts.push('Phạm vi: ' + meta.ledgerScope);
      return parts.join(' · ');
    }

    function resolveError(res, fallbackMsg) {
      var info = typeof extractErrorInfo === 'function' ? (extractErrorInfo(res, fallbackMsg) || {}) : {};
      var status = typeof info.status === 'number' ? info.status : (res && typeof res.status === 'number' ? res.status : 0);
      var code = String(info.code || 'API_ERROR');
      var friendly = invErrMsgs[code] || EXTRA_ERROR_MESSAGES[code];
      var msg = info.message || fallbackMsg || 'Lỗi thao tác API kho.';
      if (!invErrMsgs[code] && EXTRA_ERROR_MESSAGES[code]) {
        msg = EXTRA_ERROR_MESSAGES[code] + ' (' + code + (status ? ' · HTTP ' + status : '') + ')';
      } else if (friendly && msg.indexOf(code) === -1) {
        msg = friendly + ' (' + code + (status ? ' · HTTP ' + status : '') + ')';
      }
      return { status: status, code: code, message: sanitizeOperatorText(msg, fallbackMsg + ' (' + code + ')') };
    }

    function abortInFlight(target) {
      if (target && target.abortCtrl && typeof target.abortCtrl.abort === 'function') {
        try { target.abortCtrl.abort(); } catch (_) {}
      }
      target.abortCtrl = typeof AbortController === 'function' ? new AbortController() : null;
    }

    function validateLedgerMeta(rawMeta, reqLimit, reqOffset, authScope) {
      if (!authScope || authScope.known !== true) {
        return { ok: false, code: 'LEDGER_SCOPE_UNAVAILABLE' };
      }
      if (!isPlainObject(rawMeta)) {
        return { ok: false, code: 'LEDGER_INVALID_META' };
      }

      if (typeof rawMeta.ledgerScope !== 'string' || typeof rawMeta.balanceScope !== 'string') {
        return { ok: false, code: 'LEDGER_INVALID_META' };
      }
      var ledgerScope = rawMeta.ledgerScope.trim();
      var balanceScope = rawMeta.balanceScope.trim();
      var isGlobalPair = ledgerScope === 'GLOBAL' && balanceScope === 'GLOBAL_SKU';
      var isScopedPair = ledgerScope === 'SHOP_SCOPED' && balanceScope === 'REDACTED';
      if (!isGlobalPair && !isScopedPair) {
        return { ok: false, code: 'LEDGER_INVALID_META' };
      }
      if (isGlobalPair && !authScope.canReadGlobal) {
        return { ok: false, code: 'LEDGER_SCOPE_UNAVAILABLE' };
      }

      var lp = rawMeta.ledgerPage;
      if (!isPlainObject(lp)) return { ok: false, code: 'LEDGER_INVALID_META' };
      if (typeof lp.hasMore !== 'boolean' || typeof lp.limitReached !== 'boolean') return { ok: false, code: 'LEDGER_INVALID_META' };
      if (!Number.isSafeInteger(lp.limit) || lp.limit < 1 || lp.limit > MAX_LEDGER_LIMIT) return { ok: false, code: 'LEDGER_INVALID_META' };
      if (!Number.isSafeInteger(lp.offset) || lp.offset < 0 || lp.offset > MAX_LEDGER_OFFSET) return { ok: false, code: 'LEDGER_INVALID_META' };

      var nextOffset = null;
      if (lp.hasMore && !lp.limitReached) {
        if (!Number.isSafeInteger(lp.nextOffset) || lp.nextOffset <= lp.offset || lp.nextOffset > MAX_LEDGER_OFFSET) {
          return { ok: false, code: 'LEDGER_INVALID_META' };
        }
        nextOffset = lp.nextOffset;
      } else if (lp.nextOffset !== null && lp.nextOffset !== undefined) {
        return { ok: false, code: 'LEDGER_INVALID_META' };
      }

      return {
        ok: true,
        meta: {
          ledgerScope: ledgerScope,
          balanceScope: balanceScope,
          ledgerPage: {
            limit: lp.limit, offset: lp.offset, hasMore: lp.hasMore,
            nextOffset: nextOffset, limitReached: lp.limitReached,
          },
        },
      };
    }

    function validatePeriodPayload(res) {
      if (!res || !res.ok || !isPlainObject(res.json) || res.json.success !== true) return null;
      var d = res.json.data;
      if (!isPlainObject(d) || typeof d.sku !== 'string' || !d.sku.trim()) return null;
      if (d.scope !== undefined && d.scope !== 'GLOBAL_SKU') return null;
      if (d.status !== 'OBSERVED_MOVEMENTS_ONLY' || d.coverageVerified !== false) return null;
      if (!Number.isSafeInteger(d.ledgerRows) || d.ledgerRows < 0) return null;

      var nullableKeys = ['openingPhysical', 'closingPhysical', 'openingReserved', 'closingReserved', 'closingAvailable'];
      for (var i = 0; i < nullableKeys.length; i++) {
        var k = nullableKeys[i];
        if (!Object.prototype.hasOwnProperty.call(d, k) || d[k] !== null) return null;
      }
      if (!isPlainObject(d.totals)) return null;
      for (var j = 0; j < PERIOD_TOTAL_FIELDS.length; j++) {
        if (!Number.isSafeInteger(d.totals[PERIOD_TOTAL_FIELDS[j][0]])) return null;
      }
      var b = d.observedBoundary;
      var p = d.period;
      if (!isPlainObject(b) || !Object.prototype.hasOwnProperty.call(BOUNDARY_LABELS, b.state)) return null;
      if (!isPlainObject(p) || typeof p.from !== 'string' || !p.from || typeof p.toExclusive !== 'string' || !p.toExclusive) return null;
      if (p.timeZone !== undefined && p.timeZone !== null && typeof p.timeZone !== 'string') return null;
      return d;
    }

    function isMobileLedgerViewport() {
      if (typeof window === 'undefined') return false;
      if (typeof window.innerWidth === 'number' && window.innerWidth > 0) return window.innerWidth <= 768;
      return typeof window.matchMedia === 'function' ? !!window.matchMedia('(max-width:768px)').matches : false;
    }

    function bindResizeListener() {
      if (!ledgerResizeBound && typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
        ledgerResizeBound = true;
        window.addEventListener('resize', function () {
          if (state.workspace === 'ledger' && isMobileLedgerViewport() !== ledgerLastMob) renderView();
        });
      }
    }

    function formatNullableNumber(val, nullText) {
      if (val === null || val === undefined || val === '') return nullText;
      var n = Number(val);
      return Number.isFinite(n) ? formatNum(n) : nullText;
    }

    function formatLedgerAfterBalance(val, balanceScope) {
      if (balanceScope === 'REDACTED') return '— (Ẩn theo quyền)';
      return formatNullableNumber(val, '—');
    }

    function formatLedgerNote(r, balanceScope) {
      if (balanceScope === 'REDACTED') return '— (Ẩn theo quyền)';
      var rawNote = r.note !== undefined ? r.note : (r.order_sn || r.batch_id || null);
      return (rawNote === null || rawNote === undefined || rawNote === '')
        ? (r.order_sn || r.batch_id || '—')
        : String(rawNote);
    }

    function formatNullableBalance(val) {
      return formatNullableNumber(val, 'Chưa xác nhận (null)');
    }

    function canGoNextPage(lg) {
      if (lg.loading || lg.error || !lg.loaded || lg.stale) return false;
      if (lg.loadedFilterKey && ledgerFilterKey(lg) !== lg.loadedFilterKey) return false;
      var lp = lg.meta && lg.meta.ledgerPage;
      return Boolean(
        lp && lp.hasMore === true && lp.limitReached !== true &&
        Number.isInteger(lp.nextOffset) && lp.nextOffset > lg.offset && lp.nextOffset <= MAX_LEDGER_OFFSET
      );
    }

    function syncLedgerPagerDom(lg) {
      var nb = typeof core.el === 'function' ? core.el('r35-btn-ledger-next') : null;
      if (nb) nb.disabled = !canGoNextPage(lg);
      var pb = typeof core.el === 'function' ? core.el('r35-btn-ledger-prev') : null;
      if (pb) pb.disabled = Boolean(lg.loading || clampOffset(lg.offset) <= 0);
    }

    async function fetchLedgerEntries() {
      var lg = ensureLedgerState();
      var pr = ensurePeriodState();
      var reqF = {
        poolId: String(lg.poolId || '').trim(),
        sku: String(lg.sku || '').trim(),
        movementType: String(lg.movementType || '').trim(),
        limit: clampLimit(lg.limit),
        offset: clampOffset(lg.offset),
      };
      var reqKey = ledgerFilterKey(reqF);
      var reqAuthSig = getAuthContextSignature();
      var reqAuthScope = resolveKnownAuthScope();
      var seq = (lg.requestSeq = toFiniteNumber(lg.requestSeq, 0) + 1);

      var setErr = function (code, msg, status) {
        var nl = isSessionExpiredError(status, code);
        var authDenied = isAuthOrScopeError(status, code);
        var allowStale = !authDenied && isTransientSameScopeError(status, code) && lg.loadedAuthSig === reqAuthSig;
        lg.errorCode = code || null;
        lg.needsLogin = nl;
        lg.error = msg;
        lg.stale = Boolean(allowStale && lg.items.length > 0);
        if (lg.stale) {
          var prevMeta = isPlainObject(lg.meta) ? lg.meta : {};
          lg.meta = {
            ledgerScope: prevMeta.ledgerScope || null,
            balanceScope: prevMeta.balanceScope || null,
            ledgerPage: { limit: reqF.limit, offset: reqF.offset, hasMore: false, nextOffset: null, limitReached: false },
          };
          lg.status = 'stale';
        } else {
          clearSensitiveLedgerData(lg, reqF.limit, reqF.offset);
          lg.status = 'error';
        }
        if (authDenied) {
          pr.requestSeq = toFiniteNumber(pr.requestSeq, 0) + 1;
          abortInFlight(pr);
          clearSensitivePeriodData(pr);
          pr.loading = false;
          if (!pr.error) pr.status = 'idle';
        }
      };

      abortInFlight(lg);
      if (lg.loadedAuthSig && lg.loadedAuthSig !== reqAuthSig) {
        clearSensitiveLedgerData(lg, reqF.limit, reqF.offset);
        clearSensitivePeriodData(pr);
      }
      if (!reqAuthScope.known) {
        setErr('LEDGER_SCOPE_UNAVAILABLE', EXTRA_ERROR_MESSAGES.LEDGER_SCOPE_UNAVAILABLE + ' (LEDGER_SCOPE_UNAVAILABLE)', 0);
        lg.loading = false;
        renderView();
        return;
      }
      lg.loading = true;
      lg.error = null;
      lg.errorCode = null;
      lg.needsLogin = false;
      lg.status = lg.items.length ? 'stale' : 'loading';
      renderView();

      if (reqAuthScope.role === 'ADMIN' && fetchPoolsPage && state.pools && !state.pools.loaded && !state.pools.loading && !state.pools.error) {
        try { await fetchPoolsPage(null); } catch (_) {}
      }
      if (lg.requestSeq !== seq) return;
      var poolAfterScope = resolveKnownAuthScope();
      if (getAuthContextSignature() !== reqAuthSig || !poolAfterScope.known) {
        clearSensitiveLedgerData(lg, reqF.limit, reqF.offset);
        clearSensitivePeriodData(pr);
        lg.status = 'idle';
        lg.loading = false;
        renderView();
        return;
      }

      try {
        var pairs = [['limit', reqF.limit], ['offset', reqF.offset]];
        if (reqF.poolId) pairs.push(['poolId', reqF.poolId]);
        if (reqF.sku) pairs.push(['sku', reqF.sku]);
        if (reqF.movementType) pairs.push(['movementType', reqF.movementType]);

        var res = await apiRequest(
          'GET',
          '/api/v1/inventory/ledger?' + buildQueryString(pairs),
          lg.abortCtrl ? { signal: lg.abortCtrl.signal } : {}
        );
        if (lg.requestSeq !== seq) return;
        var curAuthScope = resolveKnownAuthScope();
        if (getAuthContextSignature() !== reqAuthSig || !curAuthScope.known) {
          clearSensitiveLedgerData(lg, reqF.limit, reqF.offset);
          clearSensitivePeriodData(pr);
          lg.status = 'idle';
          return;
        }

        if (res && res.ok === true) {
          if (isPlainObject(res.json) && res.json.success === false) {
            var dErr = resolveError(res, 'Không tải được nhật ký biến động tồn kho.');
            setErr(dErr.code, dErr.message, dErr.status);
          } else {
            var validJson = isPlainObject(res.json) && res.json.success === true;
            var raw = validJson ? res.json.data : null;
            var arr = Array.isArray(raw) ? raw : (isPlainObject(raw) && Array.isArray(raw.items) ? raw.items : null);
            if (!validJson || !arr || arr.some(function (r) { return !isPlainObject(r); })) {
              setErr('LEDGER_INVALID_PAYLOAD', EXTRA_ERROR_MESSAGES.LEDGER_INVALID_PAYLOAD + ' (LEDGER_INVALID_PAYLOAD)', 200);
            } else {
              var metaCheck = validateLedgerMeta(res.json.meta, reqF.limit, reqF.offset, curAuthScope);
              if (!metaCheck.ok) {
                var metaErrCode = metaCheck.code || 'LEDGER_INVALID_META';
                var metaErrMsg = EXTRA_ERROR_MESSAGES[metaErrCode] || EXTRA_ERROR_MESSAGES.LEDGER_INVALID_META;
                setErr(metaErrCode, metaErrMsg + ' (' + metaErrCode + ')', 200);
              } else {
                lg.items = arr;
                lg.meta = metaCheck.meta;
                lg.loaded = true;
                lg.loadedFilterKey = reqKey;
                lg.loadedScopeLabel = buildScopeLabel(reqF, metaCheck.meta);
                lg.loadedAuthSig = reqAuthSig;
                lg.stale = reqKey !== ledgerFilterKey(lg);
                lg.error = null;
                lg.errorCode = null;
                lg.needsLogin = false;
                lg.status = lg.stale ? 'stale' : (arr.length ? 'loaded' : 'loaded-empty');
              }
            }
          }
        } else if (res && res.status === 200 && (!res.json || res.json.success !== false)) {
          setErr('LEDGER_INVALID_PAYLOAD', EXTRA_ERROR_MESSAGES.LEDGER_INVALID_PAYLOAD + ' (LEDGER_INVALID_PAYLOAD)', 200);
        } else {
          var errInfo = resolveError(res, 'Không tải được nhật ký biến động tồn kho.');
          setErr(errInfo.code, errInfo.message, errInfo.status);
        }
      } catch (err) {
        if (lg.requestSeq !== seq || (err && err.name === 'AbortError')) return;
        if (getAuthContextSignature() !== reqAuthSig) {
          clearSensitiveLedgerData(lg, reqF.limit, reqF.offset);
          clearSensitivePeriodData(pr);
          lg.status = 'idle';
          return;
        }
        setErr('NETWORK_ERROR', 'Mất kết nối máy chủ khi tải nhật ký kho (NETWORK_ERROR).', 0);
      } finally {
        if (lg.requestSeq === seq) {
          lg.loading = false;
          renderView();
        }
      }
    }

    function openLedgerForPool(poolId) {
      var lg = ensureLedgerState();
      lg.subTab = 'entries';
      lg.poolId = String(poolId || '').trim();
      lg.offset = 0;
      lg.stale = Boolean(lg.loaded && ledgerFilterKey(lg) !== lg.loadedFilterKey);
      state.workspace = 'ledger';
      renderView();
      return fetchLedgerEntries();
    }

    function setLedgerFilter(field, val) {
      var lg = ensureLedgerState();
      if (field === 'poolId' || field === 'sku' || field === 'movementType') {
        lg[field] = field === 'sku' ? String(val == null ? '' : val) : String(val == null ? '' : val).trim();
        lg.offset = 0;
        lg.stale = Boolean(lg.loaded && ledgerFilterKey(lg) !== lg.loadedFilterKey);
        syncLedgerPagerDom(lg);
        if (field === 'poolId' || field === 'movementType') return fetchLedgerEntries();
      }
    }

    function setLedgerLimit(limit) {
      var lg = ensureLedgerState();
      lg.limit = clampLimit(limit);
      lg.offset = 0;
      lg.stale = Boolean(lg.loaded && ledgerFilterKey(lg) !== lg.loadedFilterKey);
      return fetchLedgerEntries();
    }

    function nextLedgerPage() {
      var lg = ensureLedgerState();
      if (!canGoNextPage(lg)) return Promise.resolve(false);
      lg.offset = lg.meta.ledgerPage.nextOffset;
      lg.stale = Boolean(lg.loaded && ledgerFilterKey(lg) !== lg.loadedFilterKey);
      return fetchLedgerEntries();
    }

    function prevLedgerPage() {
      var lg = ensureLedgerState();
      if (lg.loading) return Promise.resolve(false);
      var cur = clampOffset(lg.offset);
      if (cur <= 0) return Promise.resolve(false);
      lg.offset = Math.max(0, cur - clampLimit(lg.limit));
      lg.stale = Boolean(lg.loaded && ledgerFilterKey(lg) !== lg.loadedFilterKey);
      return fetchLedgerEntries();
    }

    function loadLedger() { return fetchLedgerEntries(); }
    function retryLedger() { return fetchLedgerEntries(); }

    function toggleLedgerMobileFilter(open) {
      var lg = ensureLedgerState();
      lg.mobileFilterOpen = typeof open === 'boolean' ? open : !lg.mobileFilterOpen;
      renderView();
    }

    function resetLedgerFilters() {
      var lg = ensureLedgerState();
      lg.poolId = '';
      lg.sku = '';
      lg.movementType = '';
      lg.offset = 0;
      lg.stale = Boolean(lg.loaded && ledgerFilterKey(lg) !== lg.loadedFilterKey);
      return fetchLedgerEntries();
    }

    function setLedgerSubTab(subTab) {
      var lg = ensureLedgerState();
      lg.subTab = subTab === 'period' ? 'period' : 'entries';
      renderView();
    }

    function setPeriodFilter(field, val) {
      var pr = ensurePeriodState();
      if (field === 'sku') pr.sku = String(val == null ? '' : val);
      else if (field === 'from' || field === 'to') pr[field] = String(val == null ? '' : val).trim();
    }

    function setPeriodError(pr, code, msg, statusName, status) {
      var numStatus = typeof status === 'number' ? status : 0;
      pr.loading = false;
      clearSensitivePeriodData(pr);
      pr.needsLogin = isSessionExpiredError(numStatus, code);
      pr.errorCode = code;
      pr.error = msg;
      pr.status = statusName || 'error';
      if (isAuthOrScopeError(numStatus, code)) {
        var lg = ensureLedgerState();
        lg.requestSeq = toFiniteNumber(lg.requestSeq, 0) + 1;
        abortInFlight(lg);
        clearSensitiveLedgerData(lg);
        lg.loading = false;
        if (!lg.error) lg.status = 'idle';
      }
    }

    function failPeriodValidation(pr, code, msg, statusName) {
      pr.requestSeq = toFiniteNumber(pr.requestSeq, 0) + 1;
      abortInFlight(pr);
      setPeriodError(pr, code, msg, statusName || 'error', 0);
      renderView();
      return Promise.resolve(null);
    }

    async function loadPeriodMovements() {
      var pr = ensurePeriodState();
      var lg = ensureLedgerState();
      var role = getCurrentStaffRole();
      if (role !== null && role !== 'ADMIN') {
        return failPeriodValidation(
          pr,
          'FORBIDDEN',
          'Báo cáo nhập/xuất theo kỳ toàn kho chỉ dành cho quản trị viên (ADMIN). Vai trò hiện tại: ' + role + '.',
          'restricted'
        );
      }

      var sku = String(pr.sku || '').trim();
      var from = String(pr.from || '').trim();
      var to = String(pr.to || '').trim();

      if (!sku || sku.length > 256 || hasControlChars(sku)) {
        return failPeriodValidation(pr, 'INVALID_REPORT_FILTER', 'Vui lòng nhập chính xác 1 mã SKU hợp lệ (không quét toàn bộ SKU). (INVALID_REPORT_FILTER)');
      }
      if (Boolean(from) !== Boolean(to)) {
        return failPeriodValidation(pr, 'INVALID_REPORT_PERIOD', 'Nhập đủ Từ ngày và Đến trước ngày (toExclusive), hoặc để trống cả hai để mặc định tháng hiện tại (giờ VN). (INVALID_REPORT_PERIOD)');
      }
      if (from && to) {
        var utcFrom = parseCalendarDateUtcMs(from);
        var utcTo = parseCalendarDateUtcMs(to);
        if (!Number.isFinite(utcFrom) || !Number.isFinite(utcTo) || utcFrom < 0) {
          return failPeriodValidation(pr, 'INVALID_REPORT_PERIOD', 'Ngày báo cáo không hợp lệ trên lịch — yêu cầu định dạng YYYY-MM-DD từ năm 1970 trở đi. (INVALID_REPORT_PERIOD)');
        }
        if (utcFrom >= utcTo) {
          return failPeriodValidation(pr, 'INVALID_REPORT_PERIOD', 'Từ ngày phải nhỏ hơn Đến trước ngày (toExclusive). (INVALID_REPORT_PERIOD)');
        }
        if (utcTo - utcFrom > MAX_PERIOD_DAYS * DAY_MS) {
          return failPeriodValidation(pr, 'INVALID_REPORT_PERIOD', 'Khoảng thời gian báo cáo tối đa 31 ngày mỗi lượt tra cứu. (INVALID_REPORT_PERIOD)');
        }
      }

      var reqAuthSig = getAuthContextSignature();
      if (pr.loadedAuthSig && pr.loadedAuthSig !== reqAuthSig) {
        clearSensitivePeriodData(pr);
        clearSensitiveLedgerData(lg);
      }
      var seq = (pr.requestSeq = toFiniteNumber(pr.requestSeq, 0) + 1);
      abortInFlight(pr);
      pr.loading = true;
      pr.error = null;
      pr.errorCode = null;
      pr.needsLogin = false;
      pr.data = null;
      pr.status = 'loading';
      renderView();

      try {
        var pairs = [['sku', sku]];
        if (from && to) {
          pairs.push(['from', from], ['to', to]);
        }
        var res = await apiRequest(
          'GET',
          '/api/v1/inventory/reports/period-movements?' + buildQueryString(pairs),
          pr.abortCtrl ? { signal: pr.abortCtrl.signal } : {}
        );
        if (pr.requestSeq !== seq) return null;
        if (getAuthContextSignature() !== reqAuthSig) {
          clearSensitivePeriodData(pr);
          clearSensitiveLedgerData(lg);
          pr.status = 'idle';
          return null;
        }

        if (res && res.ok === true) {
          if (isPlainObject(res.json) && res.json.success === false) {
            var dErr = resolveError(res, 'Không tải được báo cáo nhập/xuất theo kỳ.');
            setPeriodError(pr, dErr.code, dErr.message, 'error', dErr.status);
            return null;
          }
          var parsed = validatePeriodPayload(res);
          if (!parsed) {
            setPeriodError(pr, 'PERIOD_REPORT_INVALID_PAYLOAD', EXTRA_ERROR_MESSAGES.PERIOD_REPORT_INVALID_PAYLOAD + ' (PERIOD_REPORT_INVALID_PAYLOAD)', 'error', 200);
            return null;
          }
          pr.data = parsed;
          pr.loaded = true;
          pr.loadedFilterKey = [sku, from, to].join('|');
          pr.loadedAuthSig = reqAuthSig;
          pr.error = null;
          pr.errorCode = null;
          pr.needsLogin = false;
          pr.status = 'loaded';
          return parsed;
        }

        if (res && res.status === 200 && (!res.json || res.json.success !== false)) {
          setPeriodError(pr, 'PERIOD_REPORT_INVALID_PAYLOAD', EXTRA_ERROR_MESSAGES.PERIOD_REPORT_INVALID_PAYLOAD + ' (PERIOD_REPORT_INVALID_PAYLOAD)', 'error', 200);
          return null;
        }

        var sErr = resolveError(res, 'Không tải được báo cáo nhập/xuất theo kỳ.');
        setPeriodError(pr, sErr.code, sErr.message, 'error', sErr.status);
        return null;
      } catch (err) {
        if (pr.requestSeq !== seq || (err && err.name === 'AbortError')) return null;
        if (getAuthContextSignature() !== reqAuthSig) {
          clearSensitivePeriodData(pr);
          clearSensitiveLedgerData(lg);
          pr.status = 'idle';
          return null;
        }
        setPeriodError(pr, 'NETWORK_ERROR', 'Mất kết nối máy chủ khi tải báo cáo kỳ (NETWORK_ERROR).', 'error', 0);
        return null;
      } finally {
        if (pr.requestSeq === seq) {
          pr.loading = false;
          renderView();
        }
      }
    }

    function retryPeriodMovements() { return loadPeriodMovements(); }

    function resetPeriodFilters() {
      var pr = ensurePeriodState();
      pr.requestSeq = toFiniteNumber(pr.requestSeq, 0) + 1;
      abortInFlight(pr);
      pr.sku = '';
      pr.from = '';
      pr.to = '';
      pr.loading = false;
      pr.loaded = false;
      pr.loadedFilterKey = '';
      pr.data = null;
      pr.error = null;
      pr.errorCode = null;
      pr.needsLogin = false;
      pr.status = 'idle';
      renderView();
    }

    function togglePeriodMobileSheet(open) {
      var pr = ensurePeriodState();
      pr.mobileFilterOpen = typeof open === 'boolean' ? open : !pr.mobileFilterOpen;
      renderView();
    }

    function renderErrorBanner(opts) {
      if (!opts.error) return '';
      return '<div id="' + opts.id + '" data-state="error" class="r35-banner r35-banner-err"><div style="flex:1">' +
        escapeHtml(opts.error) +
        ' <button type="button" id="' + opts.retryId + '" class="r35-btn r35-btn-sm r35-btn-primary" style="min-height:44px;margin-left:6px" onclick="' + opts.retryCall + '">Thử lại</button>' +
        (opts.needsLogin ? ' <a id="' + opts.reloginId + '" href="/login" class="r35-btn r35-btn-sm" style="min-height:44px">Đăng nhập</a>' : '') +
        '</div></div>';
    }

    function renderSubTabs(subTab, mob) {
      var btnS = mob ? ' style="min-height:44px;flex:1"' : '';
      return '<div id="r35-ledger-subtabs" class="r35-flex-wrap" role="tablist" aria-label="Phân hệ nhật ký kho" style="margin-bottom:10px">' +
        '<button type="button" id="r35-ledger-subtab-entries" role="tab" aria-selected="' + (subTab === 'entries') + '" class="r35-btn ' + (subTab === 'entries' ? 'r35-btn-primary' : '') + '"' + btnS + ' onclick="OmiHubInventory.setLedgerSubTab(\'entries\')">Nhật ký biến động</button>' +
        '<button type="button" id="r35-ledger-subtab-period" role="tab" aria-selected="' + (subTab === 'period') + '" class="r35-btn ' + (subTab === 'period' ? 'r35-btn-primary' : '') + '"' + btnS + ' onclick="OmiHubInventory.setLedgerSubTab(\'period\')">Nhập / Xuất theo kỳ (SKU)</button>' +
        '</div>';
    }

    function renderLedgerBanners(lg) {
      var html = '';
      var meta = lg.meta;
      if (meta && (meta.ledgerScope || meta.balanceScope)) {
        var isScoped = meta.ledgerScope === 'SHOP_SCOPED';
        var desc = isScoped ? 'Theo gian hàng được cấp quyền' : 'Toàn hệ thống';
        var balNote = meta.balanceScope === 'REDACTED'
          ? ' · Số dư sau biến động được ẩn theo quyền truy cập.'
          : '';
        html += '<div id="r35-ledger-scope-banner" class="r35-banner r35-banner-info">Phạm vi nhật ký: <strong>' + desc + '</strong>' + balNote + '</div>';
      }
      if (meta && meta.ledgerPage && meta.ledgerPage.limitReached === true) {
        html += '<div id="r35-ledger-limit-reached-banner" class="r35-banner r35-banner-warn">Đã chạm giới hạn phân trang tối đa (offset + limit &gt; 10.000). Vui lòng thu hẹp bộ lọc để xem thêm.</div>';
      }
      return html;
    }

    function renderLedgerPagination(lg, mob) {
      var curOffset = clampOffset(lg.offset);
      var curLimit = clampLimit(lg.limit);
      var lp = lg.meta && lg.meta.ledgerPage ? lg.meta.ledgerPage : null;
      var choices = LIMIT_CHOICES.indexOf(curLimit) === -1 ? LIMIT_CHOICES.concat([curLimit]).sort(function (a, b) { return a - b; }) : LIMIT_CHOICES;
      var opts = choices.map(function (n) {
        return '<option value="' + n + '"' + (curLimit === n ? ' selected' : '') + '>' + n + ' dòng/trang</option>';
      }).join('');
      var btnS = mob ? ' style="min-height:44px;flex:1"' : '';
      var selS = mob ? ' style="font-size:16px;min-height:44px;width:100%"' : '';
      return '<div id="r35-ledger-pagination" class="r35-flex-between r35-sub" style="margin-top:12px;gap:8px">' +
        '<div>Hiển thị <strong>' + escapeHtml(formatNum(lg.items.length)) + '</strong> dòng · Vị trí <strong>' + escapeHtml(formatNum(curOffset)) + '</strong>' + (lp && lp.hasMore ? ' (còn trang sau)' : '') + '</div>' +
        '<div class="r35-flex-wrap" style="' + (mob ? 'width:100%' : '') + '">' +
        '<select id="r35-ledger-limit-filter" class="r35-select" aria-label="Số dòng mỗi trang"' + selS + ' onchange="OmiHubInventory.setLedgerLimit(Number(this.value))">' + opts + '</select>' +
        '<button type="button" id="r35-btn-ledger-prev" class="r35-btn r35-btn-sm"' + btnS + (!lg.loading && curOffset > 0 ? '' : ' disabled') + ' onclick="OmiHubInventory.prevLedgerPage()">← Trang trước</button>' +
        '<button type="button" id="r35-btn-ledger-next" class="r35-btn r35-btn-sm r35-btn-primary"' + btnS + (canGoNextPage(lg) ? '' : ' disabled') + ' onclick="OmiHubInventory.nextLedgerPage()">Trang sau →</button>' +
        '</div></div>';
    }

    function renderEntriesBody(lg, mob, vs) {
      var has = lg.items.length > 0;
      var renderAuthScope = resolveKnownAuthScope();
      var bScope = (
        renderAuthScope.known &&
        renderAuthScope.canReadGlobal &&
        lg.meta &&
        lg.meta.ledgerScope === 'GLOBAL' &&
        lg.meta.balanceScope === 'GLOBAL_SKU'
      ) ? 'GLOBAL_SKU' : 'REDACTED';
      var poolOpts = [
        '<option value=""' + (!lg.poolId ? ' selected' : '') + '>Tất cả kho</option>',
        '<option value="UNALLOCATED"' + (lg.poolId === 'UNALLOCATED' ? ' selected' : '') + '>Kho chung (chưa phân bổ)</option>',
      ].concat(getActivePools().map(function (p) {
        return '<option value="' + escapeHtml(p.id) + '"' + (lg.poolId === p.id ? ' selected' : '') + '>' + escapeHtml(p.name) + '</option>';
      })).join('');
      var typeOpts = MOVEMENT_TYPE_OPTIONS.map(function (o) {
        return '<option value="' + o[0] + '"' + (lg.movementType === o[0] ? ' selected' : '') + '>' + o[1] + '</option>';
      }).join('');

      var errBox = renderErrorBanner({
        id: 'r35-ledger-error', retryId: 'r35-btn-ledger-retry', retryCall: 'OmiHubInventory.retryLedger()',
        reloginId: 'r35-btn-ledger-relogin', error: lg.error, needsLogin: lg.needsLogin,
      });
      var scopeLbl = lg.loadedScopeLabel || buildScopeLabel(lg, lg.meta);
      var staleBox = lg.stale && has
        ? '<div id="r35-ledger-stale-banner" data-state="stale" class="r35-banner r35-banner-warn">Dữ liệu cũ (' + escapeHtml(scopeLbl) + ') — bấm Tải nhật ký để làm mới.</div>'
        : '';
      var banners = renderLedgerBanners(lg);
      var emptyMsg = lg.loading ? 'Đang tải nhật ký biến động tồn kho...'
        : lg.error ? 'Không thể tải nhật ký tồn kho. Bấm "Thử lại" ở trên.'
        : !lg.loaded ? 'Nhấn "Tải nhật ký" hoặc chọn bộ lọc để xem biến động tồn kho.'
        : 'Chưa có giao dịch biến động tồn kho phù hợp bộ lọc.';

      var listHtml = !has
        ? (mob
            ? '<div id="r35-ledger-empty-state" data-state="' + vs + '" class="r35-card" style="padding:18px;text-align:center">' + emptyMsg + '</div>'
            : '<tr id="r35-ledger-empty-state" data-state="' + vs + '"><td colspan="9" class="r35-tc r35-sub" style="padding:26px">' + emptyMsg + '</td></tr>')
        : lg.items.map(function (r) {
            var pid = r.pool_id !== undefined ? r.pool_id : r.poolId;
            var dP = toFiniteNumber(r.delta_physical !== undefined ? r.delta_physical : r.deltaPhysical, 0);
            var dR = toFiniteNumber(r.delta_reserved !== undefined ? r.delta_reserved : r.deltaReserved, 0);
            var pTxt = (dP > 0 ? '+' : '') + formatNum(dP);
            var rTxt = (dR > 0 ? '+' : '') + formatNum(dR);
            var pCol = dP > 0 ? '#15803d' : dP < 0 ? '#dc2626' : '#64748b';
            var rCol = dR !== 0 ? '#d97706' : '#64748b';
            var physAfterE = escapeHtml(formatLedgerAfterBalance(r.physical_after !== undefined ? r.physical_after : r.physicalAfter, bScope));
            var resAfterE = escapeHtml(formatLedgerAfterBalance(r.reserved_after !== undefined ? r.reserved_after : r.reservedAfter, bScope));
            var poolB = '<span class="r35-badge ' + (pid ? 'r35-badge-draft' : 'r35-badge-neutral') + '">' + escapeHtml(getPoolDisplayName(pid)) + '</span>';
            var typeB = '<span class="r35-badge r35-badge-pending">' + escapeHtml(formatMovementTypeLabel(r.movement_type || r.movementType)) + '</span>';
            var skuE = escapeHtml(r.sku || '');
            var timeE = escapeHtml(formatDateTimeVn(r.created_at !== undefined ? r.created_at : r.createdAt));
            var noteE = escapeHtml(formatLedgerNote(r, bScope));

            if (mob) {
              return '<div class="r35-card r35-ledger-mcard" style="padding:10px;margin-bottom:8px">' +
                '<div style="display:flex;justify-content:space-between;gap:8px"><code>' + skuE + '</code><b style="color:' + pCol + '">Tồn ' + escapeHtml(pTxt) + '</b></div>' +
                '<div style="display:flex;flex-wrap:wrap;gap:6px;margin:6px 0">' + poolB + typeB + '<span class="r35-num" style="font-size:12px;color:' + rCol + '">Giữ ' + escapeHtml(rTxt) + '</span></div>' +
                '<div class="r35-sub" style="font-size:12px;margin-bottom:4px">Tồn sau cùng: <strong>' + physAfterE + '</strong> · Đang giữ sau: <strong>' + resAfterE + '</strong></div>' +
                '<div class="r35-muted" style="font-size:12px">' + timeE + ' · ' + noteE + '</div></div>';
            }
            return '<tr><td class="r35-muted" style="white-space:nowrap">' + timeE + '</td><td><code>' + skuE + '</code></td><td>' + poolB + '</td><td>' + typeB + '</td>' +
              '<td class="r35-tc r35-num" style="font-weight:700;color:' + pCol + '">' + escapeHtml(pTxt) + '</td><td class="r35-tc r35-num">' + physAfterE + '</td>' +
              '<td class="r35-tc r35-num" style="color:' + rCol + '">' + escapeHtml(rTxt) + '</td><td class="r35-tc r35-num">' + resAfterE + '</td>' +
              '<td class="r35-sub">' + noteE + '</td></tr>';
          }).join('');

      var mAttr = mob ? ' style="font-size:16px;min-height:44px;width:100%"' : '';
      var fHtml = '<select id="r35-ledger-pool-filter" class="r35-select"' + mAttr + ' onchange="OmiHubInventory.setLedgerFilter(\'poolId\',this.value)">' + poolOpts + '</select>' +
        '<input type="text" id="r35-ledger-sku-filter" class="r35-input" style="' + (mob ? 'font-size:16px;min-height:44px;width:100%' : 'min-width:150px;flex:1') + '" placeholder="Lọc mã SKU..." value="' + escapeHtml(lg.sku) + '" oninput="OmiHubInventory.setLedgerFilter(\'sku\',this.value)"/>' +
        '<select id="r35-ledger-type-filter" class="r35-select"' + mAttr + ' onchange="OmiHubInventory.setLedgerFilter(\'movementType\',this.value)">' + typeOpts + '</select>';
      var rBtn = '<button type="button" id="r35-btn-ledger-reset" class="r35-btn" style="' + (mob ? 'min-height:44px;flex:1;font-size:15px' : '') + '" onclick="OmiHubInventory.resetLedgerFilters()">Đặt lại</button>';
      var cnt = (lg.poolId ? 1 : 0) + (String(lg.sku || '').trim() ? 1 : 0) + (lg.movementType ? 1 : 0);
      var pager = renderLedgerPagination(lg, mob);

      if (mob) {
        return '<div id="r35-ledger-mobile-shell">' +
          '<div style="display:flex;gap:8px;margin-bottom:8px">' +
          '<button type="button" id="r35-btn-ledger-mobile-filter" class="r35-btn" style="min-height:44px;flex:1;font-size:15px" onclick="OmiHubInventory.toggleLedgerMobileFilter()">Bộ lọc' + (cnt ? ' (' + cnt + ')' : '') + '</button>' +
          '<button type="button" id="r35-btn-ledger-load" class="r35-btn r35-btn-primary" style="min-height:44px;min-width:108px;font-size:15px" onclick="OmiHubInventory.loadLedger()">' + (lg.loading ? '' : '') + ' Tải</button>' +
          '</div>' +
          '<div id="r35-ledger-mobile-sheet" style="display:' + (lg.mobileFilterOpen ? 'flex' : 'none') + ';flex-direction:column;gap:8px;padding:10px;background:#f8fafc;border:1px solid #cbd5e1;border-radius:10px;margin-bottom:10px">' +
          fHtml + '<div style="display:flex;gap:8px">' + rBtn +
          '<button type="button" id="r35-btn-ledger-mobile-apply" class="r35-btn r35-btn-primary" style="min-height:44px;flex:1;font-size:15px" onclick="OmiHubInventory.toggleLedgerMobileFilter(false);OmiHubInventory.loadLedger()">Áp dụng</button>' +
          '</div></div>' + errBox + staleBox + banners +
          '<div id="r35-ledger-mobile-cards">' + listHtml + '</div>' + pager + '</div>';
      }

      return '<div class="r35-toolbar r35-ledger-toolbar" id="r35-ledger-toolbar">' + fHtml +
        '<button type="button" id="r35-btn-ledger-load" class="r35-btn r35-btn-primary" onclick="OmiHubInventory.loadLedger()">Tải nhật ký</button>' + rBtn + '</div>' +
        errBox + staleBox + banners +
        '<div class="r35-scroll-x" style="margin-top:12px"><table class="r35-table" id="r35-ledger-table"><thead><tr>' +
        '<th>Thời gian</th><th>SKU</th><th>Kho</th><th>Loại biến động</th><th class="r35-tc">Thay đổi tồn</th><th class="r35-tc">Tồn sau cùng</th><th class="r35-tc">Thay đổi giữ</th><th class="r35-tc">Đang giữ sau</th><th>Ghi chú</th>' +
        '</tr></thead><tbody>' + listHtml + '</tbody></table></div>' + pager;
    }

    function renderPeriodResult(pr, mob) {
      var d = pr.data;
      if (!d) {
        var idleMsg = pr.loading ? 'Đang tổng hợp biến động trong kỳ...'
          : pr.error ? 'Không hiển thị số liệu tổng hợp vì yêu cầu chưa thành công hoặc chưa hợp lệ.'
          : 'Nhập chính xác 1 mã SKU và chọn khoảng ngày muốn xem (tối đa 31 ngày, bỏ trống cả 2 để xem tháng hiện tại).';
        return mob
          ? '<div id="r35-period-mobile-cards"><div id="r35-period-empty-state" class="r35-card" style="padding:18px;text-align:center">' + idleMsg + '</div></div>'
          : '<div id="r35-period-empty-state" class="r35-card" style="padding:20px;margin-top:12px;text-align:center">' + idleMsg + '</div>';
      }

      var p = d.period;
      var windowText = escapeHtml(p.from) + ' → ' + escapeHtml(p.toExclusive) + ' (Giờ VN UTC+7)';
      var honestyBanner = '<div id="r35-period-honesty-banner" class="r35-banner r35-banner-info">' +
        '<strong>Chỉ tổng hợp các biến động ghi nhận trong kỳ</strong> — ' +
        'Không tự suy diễn tồn đầu/cuối kỳ toàn kho; số dư chưa có số liệu hiển thị <code>Chưa xác nhận</code>.</div>';

      var b = d.observedBoundary;
      var bDetail = b.state === 'RECORDED_CHAIN_CONSISTENT'
        ? ' · Trước bản ghi đầu (Tồn/Giữ): <strong>' + escapeHtml(formatNullableBalance(b.beforeFirstPhysical)) + ' / ' + escapeHtml(formatNullableBalance(b.beforeFirstReserved)) + '</strong>' +
          ' · Sau bản ghi cuối (Tồn/Giữ): <strong>' + escapeHtml(formatNullableBalance(b.afterLastPhysical)) + ' / ' + escapeHtml(formatNullableBalance(b.afterLastReserved)) + '</strong>'
        : (b.state === 'LEDGER_GAP' ? ' · Số điểm gián đoạn: <strong>' + escapeHtml(formatNum(b.discontinuities || 0)) + '</strong>' : '');
      var boundaryBanner = '<div id="r35-period-boundary-banner" class="r35-banner ' + (b.state === 'RECORDED_CHAIN_CONSISTENT' || b.state === 'NO_MOVEMENTS' ? 'r35-banner-ok' : 'r35-banner-warn') + '">' +
        'Trạng thái chuỗi bản ghi: <strong>' + escapeHtml(BOUNDARY_LABELS[b.state] || b.state) + '</strong>' + bDetail + '</div>';

      var balances = [
        ['Tồn vật lý đầu kỳ', formatNullableBalance(d.openingPhysical)],
        ['Tồn vật lý cuối kỳ', formatNullableBalance(d.closingPhysical)],
        ['Đang giữ đầu kỳ', formatNullableBalance(d.openingReserved)],
        ['Đang giữ cuối kỳ', formatNullableBalance(d.closingReserved)],
        ['Khả dụng cuối kỳ', formatNullableBalance(d.closingAvailable)],
      ];

      if (mob) {
        var metaCard = '<div class="r35-card" style="padding:12px;margin-bottom:8px">' +
          '<div style="display:flex;justify-content:space-between;gap:8px"><code>' + escapeHtml(d.sku) + '</code><span><strong>' + escapeHtml(formatNum(d.ledgerRows)) + '</strong> dòng lịch sử</span></div>' +
          '<div class="r35-sub" style="margin-top:6px">Kỳ thống kê: <strong>' + windowText + '</strong></div></div>';
        var renderCardList = function (title, rows) {
          return '<div class="r35-card" style="padding:12px;margin-bottom:8px"><div style="font-weight:700;margin-bottom:6px">' + title + '</div>' +
            rows.map(function (r) {
              return '<div style="display:flex;justify-content:space-between;padding:4px 0;border-bottom:1px solid #f1f5f9"><span>' + escapeHtml(r[0]) + '</span><strong>' + escapeHtml(r[1]) + '</strong></div>';
            }).join('') + '</div>';
        };
        var tRows = PERIOD_TOTAL_FIELDS.map(function (f) { return [f[1], formatNum(d.totals[f[0]])]; });
        return honestyBanner + boundaryBanner + '<div id="r35-period-mobile-cards">' + metaCard + renderCardList('Tổng hợp biến động (9 chỉ tiêu)', tRows) + renderCardList('Số dư đầu/cuối kỳ (nếu có)', balances) + '</div>';
      }

      var summaryHdr = '<div class="r35-card" style="padding:10px 12px;margin-top:8px;margin-bottom:8px;display:flex;flex-wrap:wrap;gap:14px;align-items:center">' +
        '<div>SKU: <code>' + escapeHtml(d.sku) + '</code></div><div>Kỳ thống kê: <strong>' + windowText + '</strong></div>' +
        '<div>Số dòng lịch sử: <strong>' + escapeHtml(formatNum(d.ledgerRows)) + '</strong></div><div>Phạm vi: <strong>Toàn hệ thống</strong></div></div>';
      var tableRows = PERIOD_TOTAL_FIELDS.map(function (f) {
        return '<tr><td>' + escapeHtml(f[1]) + '</td><td class="r35-tr r35-num"><strong>' + escapeHtml(formatNum(d.totals[f[0]])) + '</strong></td></tr>';
      }).join('') + balances.map(function (row) {
        return '<tr><td>' + escapeHtml(row[0]) + '</td><td class="r35-tr r35-muted">' + escapeHtml(row[1]) + '</td></tr>';
      }).join('');

      return honestyBanner + boundaryBanner + summaryHdr +
        '<div class="r35-scroll-x" style="margin-top:8px"><table class="r35-table" id="r35-period-report-desktop-table">' +
        '<thead><tr><th>Chỉ tiêu kỳ quan sát</th><th class="r35-tr">Giá trị</th></tr></thead><tbody>' + tableRows + '</tbody></table></div>';
    }

    function renderPeriodBody(pr, mob) {
      var role = getCurrentStaffRole();
      if (role !== null && role !== 'ADMIN') {
        return '<div id="r35-period-role-restricted" class="r35-banner r35-banner-warn" data-state="restricted">' +
          'Báo cáo nhập/xuất theo kỳ toàn kho chỉ dành cho quản trị viên (<strong>ADMIN</strong>). Vai trò hiện tại: <code>' + escapeHtml(role) + '</code>.</div>';
      }

      var errBox = renderErrorBanner({
        id: 'r35-period-error', retryId: 'r35-btn-period-retry', retryCall: 'OmiHubInventory.retryPeriodMovements()',
        reloginId: 'r35-btn-period-relogin', error: pr.error, needsLogin: pr.needsLogin,
      });
      var mIn = mob ? 'font-size:16px;min-height:44px;width:100%' : 'min-width:150px';
      var skuInput = '<input type="text" id="r35-period-sku-input" class="r35-input" style="' + (mob ? mIn : 'min-width:170px;flex:1') + '" placeholder="Nhập chính xác 1 mã SKU..." value="' + escapeHtml(pr.sku) + '" oninput="OmiHubInventory.setPeriodFilter(\'sku\',this.value)"/>';
      var fromInput = '<input type="date" id="r35-period-from-input" class="r35-input" aria-label="Từ ngày" style="' + mIn + '" value="' + escapeHtml(pr.from) + '" onchange="OmiHubInventory.setPeriodFilter(\'from\',this.value)" oninput="OmiHubInventory.setPeriodFilter(\'from\',this.value)"/>';
      var toInput = '<input type="date" id="r35-period-to-input" class="r35-input" aria-label="Đến trước ngày (toExclusive)" style="' + mIn + '" value="' + escapeHtml(pr.to) + '" onchange="OmiHubInventory.setPeriodFilter(\'to\',this.value)" oninput="OmiHubInventory.setPeriodFilter(\'to\',this.value)"/>';
      var resetBtn = '<button type="button" id="r35-btn-period-reset" class="r35-btn" style="' + (mob ? 'min-height:44px;flex:1;font-size:15px' : '') + '" onclick="OmiHubInventory.resetPeriodFilters()">Đặt lại</button>';
      var resultHtml = renderPeriodResult(pr, mob);

      if (mob) {
        var fCnt = (String(pr.sku || '').trim() ? 1 : 0) + (pr.from ? 1 : 0) + (pr.to ? 1 : 0);
        return '<div id="r35-period-mobile-shell">' +
          '<div style="display:flex;gap:8px;margin-bottom:8px">' +
          '<button type="button" id="r35-btn-period-mobile-filter" class="r35-btn" style="min-height:44px;flex:1;font-size:15px" onclick="OmiHubInventory.togglePeriodMobileSheet()">Bộ lọc kỳ' + (fCnt ? ' (' + fCnt + ')' : '') + '</button>' +
          '<button type="button" id="r35-btn-period-load" class="r35-btn r35-btn-primary" style="min-height:44px;min-width:116px;font-size:15px" onclick="OmiHubInventory.loadPeriodMovements()">' + (pr.loading ? '' : '') + ' Xem kỳ</button>' +
          '</div>' +
          '<div id="r35-period-mobile-sheet" style="display:' + (pr.mobileFilterOpen ? 'flex' : 'none') + ';flex-direction:column;gap:8px;padding:10px;background:#f8fafc;border:1px solid #cbd5e1;border-radius:10px;margin-bottom:10px">' +
          '<label class="r35-label" for="r35-period-sku-input">Mã SKU chính xác</label>' + skuInput +
          '<label class="r35-label" for="r35-period-from-input">Từ ngày (bao gồm)</label>' + fromInput +
          '<label class="r35-label" for="r35-period-to-input">Đến trước ngày (toExclusive)</label>' + toInput +
          '<div style="display:flex;gap:8px">' + resetBtn +
          '<button type="button" id="r35-btn-period-mobile-apply" class="r35-btn r35-btn-primary" style="min-height:44px;flex:1;font-size:15px" onclick="OmiHubInventory.togglePeriodMobileSheet(false);OmiHubInventory.loadPeriodMovements()">Áp dụng</button>' +
          '</div></div>' + errBox + resultHtml + '</div>';
      }

      return '<div class="r35-toolbar r35-ledger-toolbar" id="r35-period-toolbar">' + skuInput +
        '<label class="r35-sub" for="r35-period-from-input">Từ ngày</label>' + fromInput +
        '<label class="r35-sub" for="r35-period-to-input">Đến trước ngày (toExclusive)</label>' + toInput +
        '<button type="button" id="r35-btn-period-load" class="r35-btn r35-btn-primary" onclick="OmiHubInventory.loadPeriodMovements()">' + (pr.loading ? 'Đang tải...' : 'Xem báo cáo kỳ') + '</button>' +
        resetBtn + '</div>' + errBox + resultHtml;
    }

    function renderLedgerWorkspace() {
      var lg = ensureLedgerState();
      var pr = ensurePeriodState();
      enforceAuthContextFreshness(lg, pr);
      var mob = isMobileLedgerViewport();
      ledgerLastMob = mob;

      var subTab = lg.subTab === 'period' ? 'period' : 'entries';
      var vs;
      if (subTab === 'period') {
        var role = getCurrentStaffRole();
        vs = (role !== null && role !== 'ADMIN') ? 'restricted' : pr.loading ? 'loading' : pr.error ? 'error' : pr.data ? 'loaded' : 'idle';
      } else {
        var has = lg.items.length > 0;
        vs = lg.loading && !has ? 'loading' : lg.error && !has ? 'error' : !lg.loaded ? 'idle' : !has ? 'loaded-empty' : lg.stale ? 'stale' : 'loaded';
      }

      var contentHtml = subTab === 'period' ? renderPeriodBody(pr, mob) : renderEntriesBody(lg, mob, vs);
      return '<div id="r35-ledger-workspace-panel" data-ledger-surface="' + (mob ? 'mobile' : 'desktop') + '" data-state="' + vs + '" style="margin-top:14px">' +
        renderSubTabs(subTab, mob) + contentHtml + '</div>';
    }

    return {
      isMobileLedgerViewport: isMobileLedgerViewport,
      bindResizeListener: bindResizeListener,
      renderLedgerWorkspace: renderLedgerWorkspace,
      fetchLedgerEntries: fetchLedgerEntries,
      openLedgerForPool: openLedgerForPool,
      setLedgerFilter: setLedgerFilter,
      setLedgerLimit: setLedgerLimit,
      nextLedgerPage: nextLedgerPage,
      prevLedgerPage: prevLedgerPage,
      loadLedger: loadLedger,
      retryLedger: retryLedger,
      toggleLedgerMobileFilter: toggleLedgerMobileFilter,
      resetLedgerFilters: resetLedgerFilters,
      setLedgerSubTab: setLedgerSubTab,
      setPeriodFilter: setPeriodFilter,
      loadPeriodMovements: loadPeriodMovements,
      retryPeriodMovements: retryPeriodMovements,
      resetPeriodFilters: resetPeriodFilters,
      togglePeriodMobileSheet: togglePeriodMobileSheet,
      clearSensitiveCache: clearSensitiveCache,
    };
  }

  window.OmiHubInventoryLedger = { createLedgerModule: createLedgerModule };
})(typeof window !== 'undefined' ? window : globalThis);
