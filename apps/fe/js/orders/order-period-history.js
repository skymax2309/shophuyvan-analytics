/**
 * OmiHub ERP — Server-Side VN Calendar Month, History, Exception Queues & Monthly 60-Day Archive UI (R39 P1 + P2)
 * Lazy Pagination & Period Summary Deduplication (R39 D1 Performance Remediation)
 */
(function (window, document) {
  'use strict';

  var INITIAL_AUTO_PAGES = 1;
  var DEFAULT_LIMIT = 200;
  var MAX_LAZY_LOAD_ALL_PAGES = 25;
  var SUMMARY_COALESCE_MS = 10000;

  var activeState = {
    scope: 'current_month',
    month: '',
    loading: false,
    summary: null,
    requestSeq: 0,
    totalServer: null,
    loadedPage: INITIAL_AUTO_PAGES,
    limit: DEFAULT_LIMIT,
    hasNext: false,
    nextCursor: null,
    loadingMore: false,
    loadMorePromise: null,
    ensureAllPromise: null,
    summaryInFlight: null,
    lastSummaryAt: 0,
    lastSummaryScopeKey: '',
    lastSummaryToken: '',
    lastPeriodMeta: null,
    lastSilentRefreshAt: 0,
    initialLoaded: false,
    mainBucket: '',
    subBucket: '',
    printState: '',
    shippingSpeed: '',
    skuSearch: '',
    sort: '',
    bucketCounts: null,
    searchTimer: null,
  };
  var silentRefreshInFlight = false;
  var silentRefreshBackoffUntil = 0;

  function esc(str) {
    if (str === undefined || str === null) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

  function requester() {
    return window.apiRequest || (window.omihubLiveApi && window.omihubLiveApi.request);
  }

  function extractErr(res, fallback) {
    var json = res && res.json;
    if (json && json.error) {
      if (typeof json.error === 'object') {
        return json.error.message || json.error.code || fallback;
      }
      return String(json.error);
    }
    return (json && json.message) || fallback;
  }

  function normalizeOrdersLoadError(resOrErr) {
    if (!resOrErr) {
      return { status: 0, code: 'ORDERS_LOAD_FAILED', message: 'Không rõ lỗi tải đơn hàng', retryAfterSec: 0, at: Date.now() };
    }
    if (resOrErr instanceof Error || (typeof resOrErr.message === 'string' && resOrErr.status === undefined && !resOrErr.json)) {
      return {
        status: 0,
        code: 'NETWORK_ERROR',
        message: String(resOrErr.message || 'Lỗi kết nối mạng'),
        retryAfterSec: 0,
        at: Date.now(),
      };
    }
    var status = Number(resOrErr.status || 0);
    var json = resOrErr.json || {};
    var errObj = json.error && typeof json.error === 'object' ? json.error : null;
    var retryHeader = resOrErr.headers && typeof resOrErr.headers.get === 'function' ? resOrErr.headers.get('Retry-After') : '';
    var retrySec = Number((errObj && errObj.retryAfterSeconds) || json.retryAfterSeconds || retryHeader || resOrErr.retryAfterSec || 0) || 0;
    return {
      status: status,
      code: String((errObj && errObj.code) || json.code || resOrErr.code || (status === 429 ? 'D1_QUOTA_SHED' : status === 507 ? 'D1_QUOTA_EXCEEDED' : 'ORDERS_LOAD_FAILED')),
      message: String(extractErr(resOrErr, status ? ('HTTP ' + status) : 'Không tải được dữ liệu')),
      retryAfterSec: retrySec > 0 ? Math.ceil(retrySec) : 0,
      at: Date.now(),
    };
  }

  function setOrdersLoadError(resOrErr) {
    var errInfo = normalizeOrdersLoadError(resOrErr);
    if (!window.__OMIHUB_LIVE_STATE__) window.__OMIHUB_LIVE_STATE__ = {};
    window.__OMIHUB_LIVE_STATE__.ordersLoadError = errInfo;
    if (typeof window.renderOrdersLoadError === 'function') {
      window.renderOrdersLoadError(errInfo);
    }
    return errInfo;
  }

  function clearOrdersLoadError() {
    if (window.__OMIHUB_LIVE_STATE__) {
      window.__OMIHUB_LIVE_STATE__.ordersLoadError = null;
    }
    if (typeof window.clearOrdersLoadErrorBanner === 'function') {
      window.clearOrdersLoadErrorBanner();
    }
  }

  function getLoadedOrders() {
    return window.__OMIHUB_LIVE_STATE__ && Array.isArray(window.__OMIHUB_LIVE_STATE__.orders)
      ? window.__OMIHUB_LIVE_STATE__.orders
      : [];
  }

  function getActiveQuery(extra) {
    var query = {
      scope: activeState.scope,
      page: INITIAL_AUTO_PAGES,
      limit: activeState.limit || DEFAULT_LIMIT,
      cache_total: '1',
    };
    if (activeState.scope === 'month' && activeState.month) {
      query.month = activeState.month;
    }
    if (activeState.mainBucket && activeState.mainBucket !== 'all') query.main_bucket = activeState.mainBucket;
    if (activeState.subBucket && activeState.subBucket !== 'all') query.sub_bucket = activeState.subBucket;
    if (activeState.printState && activeState.printState !== 'all') query.print_state = activeState.printState;
    if (activeState.shippingSpeed && activeState.shippingSpeed !== 'all') query.shipping_speed = activeState.shippingSpeed;
    if (activeState.skuSearch) query.sku_search = activeState.skuSearch;
    if (activeState.sort) query.sort = activeState.sort;
    if (extra && typeof extra === 'object') {
      Object.keys(extra).forEach(function (k) {
        if (extra[k] !== undefined && extra[k] !== null && extra[k] !== '') {
          query[k] = extra[k];
        }
      });
    }
    return query;
  }

  function hasMorePages() {
    return Boolean(activeState.hasNext || activeState.nextCursor);
  }

  function getPaginationState() {
    return {
      scope: activeState.scope,
      month: activeState.month,
      totalServer: activeState.totalServer,
      loadedPage: activeState.loadedPage,
      limit: activeState.limit,
      hasNext: activeState.hasNext,
      nextCursor: activeState.nextCursor,
      loading: activeState.loading,
      loadingMore: activeState.loadingMore,
      hasMore: hasMorePages(),
      bucketCounts: activeState.bucketCounts,
    };
  }

  async function refreshBucketCounts(extraQuery) {
    var reqFn = requester();
    if (!reqFn) return null;
    var token = (window.localStorage && typeof window.localStorage.getItem === 'function'
      ? (window.localStorage.getItem('omihub_staff_token') || '')
      : '').trim();
    if (!token) return null;
    try {
      var bq = { scope: activeState.scope || 'current_month' };
      if (activeState.scope === 'month' && activeState.month) bq.month = activeState.month;
      if (extraQuery && extraQuery.shop_id) bq.shop_id = extraQuery.shop_id;
      if (extraQuery && extraQuery.channel) bq.channel = extraQuery.channel;
      var res = await reqFn('GET', '/api/v1/orders/bucket-counts', { query: bq });
      if (res && res.ok && res.json && res.json.data && typeof res.json.data.all === 'number') {
        activeState.bucketCounts = res.json.data;
        if (!window.__OMIHUB_LIVE_STATE__) window.__OMIHUB_LIVE_STATE__ = {};
        window.__OMIHUB_LIVE_STATE__.bucketCounts = res.json.data;
        if (window.OmiHubOrdersDesktop && typeof window.OmiHubOrdersDesktop.applyBucketCounts === 'function') {
          window.OmiHubOrdersDesktop.applyBucketCounts(res.json.data);
        }
        if (window.OmiHubOrdersMobileWebApp && typeof window.OmiHubOrdersMobileWebApp.sync === 'function') {
          window.OmiHubOrdersMobileWebApp.sync();
        }
        return res.json.data;
      }
    } catch (_) {}
    return null;
  }

  async function fetchServerPage(targetPage, opts) {
    var reqFn = requester();
    if (!reqFn) return null;
    var reqSeq = ++activeState.requestSeq;
    var pageNum = Math.max(1, Number(targetPage || 1));
    var q = getActiveQuery({ page: pageNum, limit: activeState.limit || DEFAULT_LIMIT });
    if (opts && opts.search) q.search = opts.search;
    activeState.loading = true;
    try {
      var res = await reqFn('GET', '/api/v1/orders', { query: q });
      if (activeState.requestSeq !== reqSeq) return null;
      if (!res || !res.ok || !res.json || !Array.isArray(res.json.data)) {
        return null;
      }
      clearOrdersLoadError();
      var orders = mergeOrdersByKey([], [res.json.data]);
      if (!window.__OMIHUB_LIVE_STATE__) window.__OMIHUB_LIVE_STATE__ = {};
      window.__OMIHUB_LIVE_STATE__.orders = orders;
      window.__OMIHUB_LIVE_STATE__.ordersLoadedOnce = true;
      activeState.initialLoaded = true;
      activeState.loadedPage = pageNum;
      var meta = res.json.meta || {};
      syncPaginationFromMeta(meta, true, orders.length);
      if (typeof window.renderOrdersTable === 'function') window.renderOrdersTable(orders);
      if (typeof window.updateOrderTabCounters === 'function') window.updateOrderTabCounters(orders);
      updateActivePeriodLabel(meta.period || activeState.lastPeriodMeta, orders.length, activeState.totalServer);
      renderLoadMoreBar();
      return orders;
    } catch (_) {
      return null;
    } finally {
      if (activeState.requestSeq === reqSeq) activeState.loading = false;
    }
  }

  function goToServerPage(page) {
    return fetchServerPage(Math.max(1, Number(page || 1)));
  }

  function setServerLimit(limit) {
    var parsed = Number(limit || 200);
    if (parsed !== 50 && parsed !== 100 && parsed !== 200) parsed = 200;
    activeState.limit = parsed;
    return fetchServerPage(1);
  }

  function selectServerBucket(mainBucket, subBucket) {
    activeState.mainBucket = mainBucket || 'all';
    activeState.subBucket = (mainBucket === 'cho-lay-hang' && subBucket && subBucket !== 'all') ? subBucket : '';
    return fetchServerPage(1);
  }

  function applyServerFilters(opts) {
    var o = opts && typeof opts === 'object' ? opts : {};
    if ('sort' in o) activeState.sort = o.sort || 'updated_desc';
    if ('printState' in o) activeState.printState = o.printState || '';
    if ('shippingSpeed' in o) activeState.shippingSpeed = o.shippingSpeed || '';
    if ('skuSearch' in o) activeState.skuSearch = String(o.skuSearch || '').trim();
    if ('limit' in o) {
      var lim = Number(o.limit || 200);
      if (lim === 50 || lim === 100 || lim === 200) activeState.limit = lim;
    }
    return Promise.all([fetchServerPage(1, { search: o.search || '' }), refreshBucketCounts()]);
  }

  function scheduleServerSearch(q) {
    if (activeState.searchTimer) clearTimeout(activeState.searchTimer);
    var clean = String(q || '').trim();
    activeState.searchTimer = setTimeout(function () {
      activeState.searchTimer = null;
      fetchServerPage(1, { search: clean });
    }, 280);
  }

  function invalidateSummaryCache() {
    activeState.lastSummaryAt = 0;
    activeState.lastSummaryScopeKey = '';
  }

  function mergeOrdersByKey(baseList, extraLists) {
    var seen = new Set();
    var merged = [];
    var pushOrder = function (o) {
      if (!o) return;
      var k = String(o.id || '') + '::' + String(o.shop_id || o.shopId || '') + '::' + String(o.order_sn || '');
      if (seen.has(k)) return;
      seen.add(k);
      merged.push(o);
    };
    (Array.isArray(baseList) ? baseList : []).forEach(pushOrder);
    (Array.isArray(extraLists) ? extraLists : []).forEach(function (item) {
      if (Array.isArray(item)) {
        item.forEach(pushOrder);
      } else {
        pushOrder(item);
      }
    });
    return merged;
  }

  function syncPaginationFromMeta(meta, isInitialPage, incomingLength) {
    var pagination = meta && meta.pagination ? meta.pagination : null;
    if (meta && meta.period) {
      activeState.lastPeriodMeta = meta.period;
    }
    if (pagination && Number(pagination.limit) > 0) {
      activeState.limit = Number(pagination.limit);
    }
    if (isInitialPage) {
      activeState.loadedPage = Number(pagination && pagination.page ? pagination.page : INITIAL_AUTO_PAGES);
    }

    var rawTotal = pagination ? pagination.total : undefined;
    if (typeof rawTotal === 'number' && Number.isFinite(rawTotal)) {
      if (isInitialPage || activeState.totalServer === null || rawTotal > 0) {
        activeState.totalServer = rawTotal;
      }
    } else if (isInitialPage && rawTotal == null) {
      activeState.totalServer = null;
    }

    var rawCursor = meta && typeof meta.nextCursor === 'string' && meta.nextCursor.trim()
      ? meta.nextCursor.trim()
      : null;
    var previousCursor = activeState.nextCursor;
    activeState.nextCursor = rawCursor;

    var hasNextFlag = false;
    if (pagination && typeof pagination.hasNext === 'boolean') {
      hasNextFlag = pagination.hasNext;
    } else if (rawCursor) {
      hasNextFlag = true;
    } else if (pagination && pagination.totalPages != null) {
      hasNextFlag = Number(pagination.page || activeState.loadedPage) < Number(pagination.totalPages);
    }

    if (!isInitialPage && (incomingLength === 0 || (previousCursor && rawCursor && previousCursor === rawCursor))) {
      hasNextFlag = false;
      activeState.nextCursor = null;
    }
    activeState.hasNext = Boolean(hasNextFlag);
  }

  function ensureLoadMoreBarMounted(orderView) {
    if (!orderView || typeof document.getElementById !== 'function') return null;
    var existingBar = document.getElementById('order-period-load-more-bar');
    if (existingBar) return existingBar;
    if (typeof document.createElement !== 'function') return null;

    var bar = document.createElement('div');
    bar.id = 'order-period-load-more-bar';
    bar.className = 'period-toolbar-card order-period-load-more-bar';
    bar.style.display = 'none';
    bar.style.flexDirection = 'row';
    bar.style.alignItems = 'center';
    bar.style.justifyContent = 'space-between';
    bar.style.gap = '10px';
    bar.style.flexWrap = 'wrap';
    bar.style.marginTop = '12px';
    bar.style.marginBottom = '0';
    bar.innerHTML =
      '<div id="order-period-load-more-status" style="font-size:12px; color:#475569;"></div>' +
      '<div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">' +
        '<button type="button" class="period-btn" id="btn-period-load-more">Tải thêm 200 đơn</button>' +
        '<button type="button" class="period-btn" id="btn-period-load-all">Tải toàn bộ</button>' +
      '</div>';

    var dataCard = typeof orderView.querySelector === 'function' ? orderView.querySelector('.data-card') : null;
    if (dataCard && dataCard.parentNode === orderView && typeof orderView.insertBefore === 'function') {
      orderView.insertBefore(bar, dataCard.nextSibling || null);
    } else if (typeof orderView.appendChild === 'function') {
      orderView.appendChild(bar);
    }

    var btnMore = document.getElementById('btn-period-load-more');
    if (btnMore && typeof btnMore.addEventListener === 'function') {
      btnMore.addEventListener('click', function () {
        loadNextPage();
      });
    }
    var btnAll = document.getElementById('btn-period-load-all');
    if (btnAll && typeof btnAll.addEventListener === 'function') {
      btnAll.addEventListener('click', function () {
        ensureAllLoaded({ maxPages: MAX_LAZY_LOAD_ALL_PAGES, reason: 'load_all_button' }).then(function () {
          if (hasMorePages() && typeof window.showToast === 'function') {
            window.showToast('Đã tải tối đa ' + MAX_LAZY_LOAD_ALL_PAGES + ' trang (' + getLoadedOrders().length + ' đơn). Bấm "Tải thêm" để tải tiếp.');
          }
        });
      });
    }
    return bar;
  }

  function renderLoadMoreBar() {
    var orderView = typeof document.getElementById === 'function' ? document.getElementById('view-order-list') : null;
    if (!orderView) return;
    var bar = ensureLoadMoreBarMounted(orderView);
    if (!bar) return;

    if (
      !hasMorePages() ||
      (window.OmiHubReturnsManager && typeof window.OmiHubReturnsManager.isReturnsWorkspaceOpen === 'function' && window.OmiHubReturnsManager.isReturnsWorkspaceOpen()) ||
      (window.OmiHubPrintManager && typeof window.OmiHubPrintManager.isPrintHistoryOpen === 'function' && window.OmiHubPrintManager.isPrintHistoryOpen()) ||
      (window.OmiHubWarehouseOps && typeof window.OmiHubWarehouseOps.isWarehouseWorkspaceOpen === 'function' && window.OmiHubWarehouseOps.isWarehouseWorkspaceOpen())
    ) {
      bar.style.display = 'none';
      return;
    }

    bar.style.display = 'flex';
    var loadedCount = getLoadedOrders().length;
    var totalServer = activeState.totalServer;
    var hasKnownTotal = typeof totalServer === 'number' && Number.isFinite(totalServer);
    var limit = activeState.limit || DEFAULT_LIMIT;
    var nextBatch = hasKnownTotal && totalServer > loadedCount
      ? Math.min(limit, totalServer - loadedCount)
      : limit;

    var statusEl = document.getElementById('order-period-load-more-status');
    if (statusEl) {
      statusEl.innerHTML = hasKnownTotal
        ? 'Đang hiển thị <strong>' + loadedCount + '</strong> / Tổng server: <strong>' + totalServer + '</strong> đơn'
        : 'Đang hiển thị <strong>' + loadedCount + '</strong> đơn (còn trang tiếp theo)';
    }

    var isBusy = Boolean(activeState.loadingMore || activeState.ensureAllPromise);
    var btnMore = document.getElementById('btn-period-load-more');
    if (btnMore) {
      btnMore.disabled = isBusy;
      btnMore.textContent = activeState.loadingMore && !activeState.ensureAllPromise
        ? 'Đang tải thêm...'
        : 'Tải thêm ' + nextBatch + ' đơn';
    }

    var btnAll = document.getElementById('btn-period-load-all');
    if (btnAll) {
      btnAll.disabled = isBusy;
      var ratio = hasKnownTotal ? (loadedCount + '/' + totalServer) : (loadedCount + '+');
      btnAll.textContent = activeState.ensureAllPromise
        ? 'Đang tải toàn bộ (' + ratio + ')...'
        : 'Tải toàn bộ (' + ratio + ')';
    }
    if (window.OmiHubOrdersMobile && typeof window.OmiHubOrdersMobile.sync === 'function') {
      window.OmiHubOrdersMobile.sync();
    }
  }

  function ensureToolbarMounted() {
    var orderView = document.getElementById('view-order-list');
    if (!orderView) return null;

    var existingToolbar = document.getElementById('order-period-toolbar');
    if (!existingToolbar) {
      var anchor = typeof orderView.querySelector === 'function' ? orderView.querySelector('.feature-tabs-bar') : null;
      var toolbar = document.createElement('div');
      toolbar.id = 'order-period-toolbar';
      toolbar.className = 'period-toolbar-card';
      toolbar.innerHTML =
        '<div class="period-toolbar-row">' +
          '<div class="period-btn-group">' +
            '<button type="button" class="period-btn active" id="btn-period-current-month" data-period-scope="current_month">' +
              '<span id="label-period-current-month">Tháng hiện tại</span> <span class="period-badge" id="badge-current-month-count">0</span>' +
            '</button>' +
            '<label style="display:inline-flex; align-items:center; gap:6px; font-size:12px; color:#475569; font-weight:600;">' +
              '<span>Chọn tháng:</span>' +
              '<input type="month" class="period-month-picker" id="order-period-month-picker" aria-label="Chọn tháng đơn hàng" />' +
            '</label>' +
            '<button type="button" class="period-btn" id="btn-period-history" data-period-scope="history">' +
              'Lịch sử đơn hàng <span class="period-badge" id="badge-history-count">0</span>' +
            '</button>' +
            '<button type="button" class="period-btn warn-queue" id="btn-period-old-pending" data-period-scope="old_pending">' +
              'Đơn cũ chờ xử lý <span class="period-badge" id="badge-old-pending-count">0</span>' +
            '</button>' +
            '<button type="button" class="period-btn danger-queue" id="btn-period-old-complaints" data-period-scope="old_complaints">' +
              'Đơn cũ khiếu nại <span class="period-badge" id="badge-old-complaints-count">0</span>' +
            '</button>' +
            '<button type="button" class="period-btn" id="btn-period-returns">' +
              'Quản lý trả hàng <span class="period-badge" id="badge-returns-count">0</span>' +
            '</button>' +
            '<button type="button" class="period-btn" id="btn-period-print-history">' +
              'Lịch sử in đơn' +
            '</button>' +
            '<button type="button" class="period-btn" id="btn-period-warehouse-ops">' +
              'Nhặt hàng &amp; Bàn giao' +
            '</button>' +
          '</div>' +
          '<button type="button" class="btn btn-outline" id="btn-toggle-monthly-archive" style="font-size:12px;">Lưu trữ >60 ngày</button>' +
        '</div>' +
        '<div class="period-active-summary">' +
          '<span id="order-period-active-label">Mặc định hiển thị đơn hàng theo tháng hiện tại (giờ Việt Nam UTC+7).</span>' +
          '<span style="font-size:11px; color:#64748b;">Đơn hoàn tất &gt; 60 ngày có thể đóng gói lưu trữ định kỳ mà không xóa dữ liệu hệ thống.</span>' +
        '</div>';

      if (anchor && anchor.parentNode === orderView) {
        orderView.insertBefore(toolbar, anchor);
      } else {
        orderView.appendChild(toolbar);
      }

      document.getElementById('btn-period-current-month')?.addEventListener('click', function () {
        selectPeriod('current_month', '');
      });
      document.getElementById('btn-period-history')?.addEventListener('click', function () {
        selectPeriod('history', '');
      });
      document.getElementById('btn-period-old-pending')?.addEventListener('click', function () {
        selectPeriod('old_pending', '');
      });
      document.getElementById('btn-period-old-complaints')?.addEventListener('click', function () {
        selectPeriod('old_complaints', '');
      });
      document.getElementById('btn-period-returns')?.addEventListener('click', function () {
        if (window.OmiHubReturnsManager && typeof window.OmiHubReturnsManager.openReturnsWorkspace === 'function') {
          window.OmiHubReturnsManager.openReturnsWorkspace();
        }
      });
      document.getElementById('btn-period-print-history')?.addEventListener('click', function () {
        if (window.OmiHubPrintManager && typeof window.OmiHubPrintManager.openPrintHistoryWorkspace === 'function') {
          window.OmiHubPrintManager.openPrintHistoryWorkspace();
        }
      });
      document.getElementById('btn-period-warehouse-ops')?.addEventListener('click', function () {
        if (window.OmiHubWarehouseOps && typeof window.OmiHubWarehouseOps.openWarehouseWorkspace === 'function') {
          window.OmiHubWarehouseOps.openWarehouseWorkspace('pick');
        }
      });
      document.getElementById('order-period-month-picker')?.addEventListener('change', function (ev) {
        var val = (ev.target && ev.target.value ? String(ev.target.value).trim() : '');
        if (val) {
          selectPeriod('month', val);
        }
      });
      document.getElementById('btn-toggle-monthly-archive')?.addEventListener('click', toggleArchivePanel);
    }

    ensureArchivePanelMounted(orderView);
    ensureLoadMoreBarMounted(orderView);
    return document.getElementById('order-period-toolbar');
  }

  function ensureArchivePanelMounted(orderView) {
    if (document.getElementById('monthly-archive-panel')) return;
    var anchor = typeof orderView.querySelector === 'function' ? orderView.querySelector('.data-card') : null;
    var panel = document.createElement('div');
    panel.id = 'monthly-archive-panel';
    panel.className = 'archive-panel-card';
    panel.style.display = 'none';
    panel.innerHTML =
      '<div style="display:flex; align-items:center; justify-content:space-between; gap:10px; flex-wrap:wrap;">' +
        '<div>' +
          '<div style="font-weight:700; font-size:14px; color:#0f172a;">Lưu Trữ Định Kỳ Hằng Tháng (Đơn Hoàn Tất &gt; 60 Ngày)</div>' +
          '<div style="font-size:12px; color:#64748b; margin-top:2px;">Mã hóa AES-256-GCM di động trên mọi máy, lưu trữ đám mây và kiểm tra giải mã phục hồi tức thì (không chạy tự động ngầm, 0 bản ghi hệ thống bị xóa).</div>' +
        '</div>' +
        '<button type="button" class="btn btn-secondary" id="btn-refresh-archive-batches">Tải lại danh sách lô</button>' +
      '</div>' +
      '<div class="archive-form-row">' +
        '<div style="flex:1; min-width:220px;">' +
          '<label class="form-label" for="archive-passphrase-input">Mật khẩu mã hóa di động (>= 12 ký tự)</label>' +
          '<input type="password" class="form-input" id="archive-passphrase-input" placeholder="Nhập cụm mật khẩu >= 12 ký tự để mở/lưu gói backup" autocomplete="off" />' +
        '</div>' +
        '<div style="width:160px;">' +
          '<label class="form-label" for="archive-period-key-input">Kỳ lưu trữ (YYYY-MM)</label>' +
          '<input type="month" class="form-input" id="archive-period-key-input" />' +
        '</div>' +
        '<button type="button" class="btn btn-primary" id="btn-run-monthly-archive">Chạy Lưu Trữ Tháng</button>' +
      '</div>' +
      '<div id="archive-run-result" style="font-size:12px; margin-top:10px;"></div>' +
      '<div id="archive-batches-list" style="margin-top:12px; font-size:12px; color:#475569;">Đang chờ kiểm tra danh sách lô lưu trữ...</div>';

    if (anchor && anchor.parentNode === orderView) {
      orderView.insertBefore(panel, anchor);
    } else {
      orderView.appendChild(panel);
    }

    document.getElementById('btn-run-monthly-archive')?.addEventListener('click', runMonthlyArchive);
    document.getElementById('btn-refresh-archive-batches')?.addEventListener('click', loadArchiveBatches);
  }

  function syncToolbarActiveButtons() {
    ['btn-period-current-month', 'btn-period-history', 'btn-period-old-pending', 'btn-period-old-complaints'].forEach(function (id) {
      var btn = document.getElementById(id);
      if (!btn) return;
      var sc = btn.getAttribute('data-period-scope');
      btn.classList.toggle('active', sc === activeState.scope);
    });
  }

  function switchOrderStatusTabToAllForPeriodView() {
    var orderView = document.getElementById('view-order-list');
    if (!orderView) return;
    var allBtn = typeof orderView.querySelector === 'function'
      ? orderView.querySelector('.feature-tabs-bar button[onclick*="\'all\'"]')
      : null;
    if (allBtn && typeof window.filterOrderMainTab === 'function') {
      window.currentOrderMainStatus = 'all';
      window.filterOrderMainTab(allBtn, 'all');
    } else {
      window.currentOrderMainStatus = 'all';
    }
  }

  function updateActivePeriodLabel(periodMeta, orderCount, totalCount) {
    var label = document.getElementById('order-period-active-label');
    if (!label) return;
    var loadedNum = Number(orderCount || 0);
    var resolvedTotal = typeof totalCount === 'number' && Number.isFinite(totalCount)
      ? totalCount
      : (typeof activeState.totalServer === 'number' && Number.isFinite(activeState.totalServer) ? activeState.totalServer : null);
    if (!periodMeta) {
      label.textContent = 'Đang hiển thị ' + (resolvedTotal !== null ? resolvedTotal : loadedNum) + ' đơn hàng.';
      return;
    }
    var scopeNames = {
      current_month: 'Tháng hiện tại (' + (periodMeta.month || periodMeta.currentMonth) + ')',
      month: 'Tháng ' + (periodMeta.month || ''),
      history: 'Lịch sử đơn hàng (trước ' + periodMeta.currentMonth + ')',
      old_pending: 'Đơn cũ chờ xử lý (trước ' + periodMeta.currentMonth + ')',
      old_complaints: 'Đơn cũ khiếu nại (trước ' + periodMeta.currentMonth + ')',
      all: 'Tất cả thời gian',
    };
    var title = scopeNames[periodMeta.scope] || periodMeta.scope;
    var countSummary;
    if (resolvedTotal !== null) {
      countSummary = (loadedNum > 0 && loadedNum < resolvedTotal)
        ? 'Đang hiển thị <strong>' + loadedNum + '</strong> / Tổng server: <strong>' + resolvedTotal + '</strong> đơn'
        : 'Tổng server: <strong>' + resolvedTotal + '</strong> đơn';
    } else {
      countSummary = 'Đang hiển thị <strong>' + loadedNum + '</strong> đơn';
    }
    label.innerHTML =
      'Đang xem: <strong>' + esc(title) + '</strong> — ' + countSummary + ' (' + esc(periodMeta.timezone || 'Asia/Ho_Chi_Minh') + ')';
  }

  async function selectPeriod(scope, monthValue) {
    if (window.OmiHubReturnsManager && typeof window.OmiHubReturnsManager.closeReturnsWorkspace === 'function') {
      window.OmiHubReturnsManager.closeReturnsWorkspace();
    }
    if (window.OmiHubPrintManager && typeof window.OmiHubPrintManager.closePrintHistoryWorkspace === 'function') {
      window.OmiHubPrintManager.closePrintHistoryWorkspace();
    }
    if (window.OmiHubWarehouseOps && typeof window.OmiHubWarehouseOps.closeWarehouseWorkspace === 'function') {
      window.OmiHubWarehouseOps.closeWarehouseWorkspace();
    }
    ensureToolbarMounted();
    var reqSeq = ++activeState.requestSeq;
    activeState.scope = scope || 'current_month';
    activeState.month = activeState.scope === 'month' ? String(monthValue || '').trim() : '';
    activeState.totalServer = null;
    activeState.loadedPage = INITIAL_AUTO_PAGES;
    activeState.limit = DEFAULT_LIMIT;
    activeState.hasNext = false;
    activeState.nextCursor = null;
    activeState.loadingMore = false;
    activeState.loadMorePromise = null;
    activeState.ensureAllPromise = null;
    activeState.lastPeriodMeta = null;
    syncToolbarActiveButtons();
    renderLoadMoreBar();

    var reqFn = requester();
    if (!reqFn) return;

    var baseQuery = getActiveQuery();
    activeState.loading = true;
    try {
      var res = await reqFn('GET', '/api/v1/orders', { query: baseQuery });
      if (activeState.requestSeq !== reqSeq) return;
      if (res.status === 401) {
        clearOrdersLoadError();
        if (typeof window.renderOrdersAuthNotice === 'function') {
          window.renderOrdersAuthNotice();
        }
        return;
      }
      if (!res.ok || !res.json || !Array.isArray(res.json.data)) {
        var errInfo = setOrdersLoadError(res);
        if (typeof window.showToast === 'function') {
          window.showToast('Không tải được danh sách đơn: ' + errInfo.message);
        }
        return;
      }

      clearOrdersLoadError();
      var orders = mergeOrdersByKey([], [res.json.data]);
      if (!window.__OMIHUB_LIVE_STATE__) window.__OMIHUB_LIVE_STATE__ = {};
      window.__OMIHUB_LIVE_STATE__.orders = orders;
      window.__OMIHUB_LIVE_STATE__.ordersLoadedOnce = true;
      activeState.initialLoaded = true;

      var meta = res.json.meta || {};
      syncPaginationFromMeta(meta, true, orders.length);

      switchOrderStatusTabToAllForPeriodView();
      if (typeof window.renderOrdersTable === 'function') {
        window.renderOrdersTable(orders);
      }
      if (typeof window.updateOrderTabCounters === 'function') {
        window.updateOrderTabCounters(orders);
      }
      updateActivePeriodLabel(meta.period || activeState.lastPeriodMeta, orders.length, activeState.totalServer);
      renderLoadMoreBar();
      await Promise.all([refreshSummary(), refreshBucketCounts()]);
    } catch (err) {
      if (activeState.requestSeq === reqSeq) {
        var netErr = setOrdersLoadError(err);
        if (typeof window.showToast === 'function') {
          window.showToast('Lỗi kết nối tải đơn hàng: ' + netErr.message);
        }
      }
    } finally {
      if (activeState.requestSeq === reqSeq) {
        activeState.loading = false;
      }
      activeState.lastSilentRefreshAt = Date.now();
      if (window.OmiHubOrdersMobile && typeof window.OmiHubOrdersMobile.sync === 'function') {
        window.OmiHubOrdersMobile.sync();
      }
    }
  }

  function isDomElementVisibleOpen(el) {
    if (!el) return false;
    var inlineDisp = el.style && el.style.display;
    if (inlineDisp === 'flex' || inlineDisp === 'block') return true;
    if (el.classList && typeof el.classList.contains === 'function' && (el.classList.contains('open') || el.classList.contains('is-open'))) {
      return true;
    }
    if (inlineDisp !== 'none' && typeof window.getComputedStyle === 'function') {
      var compDisp = window.getComputedStyle(el).display;
      if (compDisp && compDisp !== 'none') return true;
    }
    return false;
  }

  function isBlockingOrderInteractionOpen() {
    var modalIds = [
      'modal-view-items',
      'modal-prepare-orders',
      'modal-print-shipping-label',
      'modal-assign-picking',
      'modal-thermal-barcode-config',
      'modal-order-view-settings',
      'modal-order-advanced-filter',
      'modal-order-internal-note',
      'modal-confirm-return-receipt',
      'modal-a6-pdf-viewer',
      'modal-pick-list-detail',
      'modal-create-handover',
    ];
    if (window.OmiHubReturnsManager && typeof window.OmiHubReturnsManager.isReturnsWorkspaceOpen === 'function' && window.OmiHubReturnsManager.isReturnsWorkspaceOpen()) {
      return true;
    }
    if (window.OmiHubPrintManager && typeof window.OmiHubPrintManager.isPrintHistoryOpen === 'function' && window.OmiHubPrintManager.isPrintHistoryOpen()) {
      return true;
    }
    if (window.OmiHubWarehouseOps && typeof window.OmiHubWarehouseOps.isWarehouseWorkspaceOpen === 'function' && window.OmiHubWarehouseOps.isWarehouseWorkspaceOpen()) {
      return true;
    }
    if (typeof document.getElementById === 'function') {
      for (var i = 0; i < modalIds.length; i++) {
        if (isDomElementVisibleOpen(document.getElementById(modalIds[i]))) {
          return true;
        }
      }
    }
    if (typeof document.querySelector === 'function') {
      if (
        document.querySelector(
          '.shv-ord-sheet-backdrop.is-open, .shv-fin-sheet-backdrop.is-open, #shv-ord-filter-sheet.is-open, #shv-ord-actions-sheet.is-open, .shv-ord-sheet.open, #shv-ord-filter-sheet.open, #shv-ord-actions-sheet.open, .drawer-backdrop.active, .modal.open, .modal-overlay.open, .modal-backdrop.open'
        )
      ) {
        return true;
      }
      var activeEl = document.activeElement;
      if (activeEl && (activeEl.id === 'order-search-input' || activeEl.id === 'shv-ord-mob-search-input')) {
        return true;
      }
    }
    if (typeof document.querySelectorAll === 'function') {
      var checked = document.querySelectorAll('.order-cb:checked, .shv-ord-mob-cb:checked');
      if (checked && checked.length > 0) return true;
    }
    return false;
  }

  async function silentRefreshCurrentPeriod(options) {
    var opts = options && typeof options === 'object' ? options : {};
    var force = opts.force === true;
    var minIntervalMs = typeof opts.minIntervalMs === 'number' && opts.minIntervalMs >= 0 ? opts.minIntervalMs : 90000;
    if (activeState.scope !== 'current_month' || activeState.loadedPage !== INITIAL_AUTO_PAGES) {
      return { ok: false, skipped: 'NOT_FIRST_CURRENT_MONTH_PAGE' };
    }
    if (activeState.loading || activeState.loadingMore || silentRefreshInFlight) {
      return { ok: false, skipped: 'BUSY' };
    }
    var now = Date.now();
    if (!force) {
      if (document.body && typeof document.body.getAttribute === 'function') {
        var activeView = document.body.getAttribute('data-active-view');
        if (activeView && activeView !== 'view-order-list') {
          return { ok: false, skipped: 'VIEW_INACTIVE' };
        }
      }
      if (typeof document.visibilityState === 'string' && document.visibilityState !== 'visible') {
        return { ok: false, skipped: 'HIDDEN' };
      }
      if (now < silentRefreshBackoffUntil) {
        return { ok: false, skipped: 'BACKOFF' };
      }
      if (now - activeState.lastSilentRefreshAt < minIntervalMs) {
        return { ok: false, skipped: 'COOLDOWN' };
      }
      if (isBlockingOrderInteractionOpen()) {
        return { ok: false, skipped: 'INTERACTION_OPEN' };
      }
    }
    var reqFn = requester();
    if (!reqFn) return { ok: false, skipped: 'NO_REQUESTER' };

    silentRefreshInFlight = true;
    var startScope = activeState.scope;
    var didUpdate = false;
    try {
      var res = await reqFn('GET', '/api/v1/orders', { query: getActiveQuery() });
      var failedAt = Date.now();
      if (res && (res.status === 429 || res.status === 401 || res.status === 507)) {
        activeState.lastSilentRefreshAt = failedAt;
        silentRefreshBackoffUntil = failedAt + 300000;
        if (res.status !== 401 && getLoadedOrders().length === 0) {
          setOrdersLoadError(res);
        }
        return { ok: false, skipped: 'HTTP_' + res.status };
      }
      if (!res || !res.ok || !res.json || !Array.isArray(res.json.data)) {
        activeState.lastSilentRefreshAt = failedAt;
        silentRefreshBackoffUntil = failedAt + 120000;
        if (getLoadedOrders().length === 0) {
          setOrdersLoadError(res || { status: 0, message: 'HTTP_ERROR' });
        }
        return { ok: false, skipped: res && res.status ? ('HTTP_' + res.status) : 'HTTP_ERROR' };
      }
      if (activeState.scope !== startScope || activeState.loading) {
        return { ok: false, skipped: 'SCOPE_CHANGED' };
      }
      clearOrdersLoadError();
      var orders = mergeOrdersByKey([], [res.json.data]);
      if (!window.__OMIHUB_LIVE_STATE__) window.__OMIHUB_LIVE_STATE__ = {};
      window.__OMIHUB_LIVE_STATE__.orders = orders;
      window.__OMIHUB_LIVE_STATE__.ordersLoadedOnce = true;
      activeState.initialLoaded = true;

      var meta = res.json.meta || {};
      syncPaginationFromMeta(meta, true, orders.length);
      activeState.lastSilentRefreshAt = Date.now();

      if (typeof window.renderOrdersTable === 'function') {
        window.renderOrdersTable(orders);
      }
      if (typeof window.updateOrderTabCounters === 'function') {
        window.updateOrderTabCounters(orders);
      }
      updateActivePeriodLabel(meta.period || activeState.lastPeriodMeta, orders.length, activeState.totalServer);
      renderLoadMoreBar();
      didUpdate = true;
      return { ok: true, count: orders.length, updatedAt: activeState.lastSilentRefreshAt };
    } catch (err) {
      var errAt = Date.now();
      activeState.lastSilentRefreshAt = errAt;
      silentRefreshBackoffUntil = errAt + 120000;
      if (getLoadedOrders().length === 0) {
        setOrdersLoadError(err);
      }
      return { ok: false, skipped: 'EXCEPTION' };
    } finally {
      silentRefreshInFlight = false;
      if (didUpdate && window.OmiHubOrdersMobile && typeof window.OmiHubOrdersMobile.sync === 'function') {
        window.OmiHubOrdersMobile.sync();
      }
    }
  }

  async function loadNextPage(options) {
    if (activeState.loadMorePromise) {
      return activeState.loadMorePromise;
    }
    if (!hasMorePages()) {
      return getLoadedOrders();
    }
    var opts = options && typeof options === 'object' ? options : {};
    var silentRender = opts.silentRender === true;
    var reqFn = requester();
    if (!reqFn) {
      return getLoadedOrders();
    }

    var reqSeq = activeState.requestSeq;
    var targetScope = activeState.scope;
    var targetMonth = activeState.month;
    var query = {
      scope: targetScope,
      limit: activeState.limit || DEFAULT_LIMIT,
      include_total: 'false',
    };
    if (targetScope === 'month' && targetMonth) {
      query.month = targetMonth;
    }
    var usedCursor = Boolean(activeState.nextCursor);
    if (usedCursor) {
      query.cursor = activeState.nextCursor;
    } else {
      query.page = activeState.loadedPage + 1;
    }

    activeState.loadingMore = true;
    renderLoadMoreBar();

    var runPromise = (async function () {
      try {
        var res = await reqFn('GET', '/api/v1/orders', { query: query });
        if (activeState.requestSeq !== reqSeq || activeState.scope !== targetScope || activeState.month !== targetMonth) {
          return getLoadedOrders();
        }
        if (res.status === 401) {
          if (typeof window.renderOrdersAuthNotice === 'function') {
            window.renderOrdersAuthNotice();
          }
          return getLoadedOrders();
        }
        if (!res.ok || !res.json || !Array.isArray(res.json.data)) {
          if (typeof window.showToast === 'function') {
            window.showToast('Không tải thêm được đơn hàng: ' + extractErr(res, 'HTTP ' + res.status));
          }
          return getLoadedOrders();
        }

        var incoming = res.json.data;
        var merged = mergeOrdersByKey(getLoadedOrders(), [incoming]);
        if (!window.__OMIHUB_LIVE_STATE__) window.__OMIHUB_LIVE_STATE__ = {};
        window.__OMIHUB_LIVE_STATE__.orders = merged;

        var meta = res.json.meta || {};
        if (!usedCursor && meta.pagination && Number(meta.pagination.page) > activeState.loadedPage) {
          activeState.loadedPage = Number(meta.pagination.page);
        } else if (incoming.length > 0 || usedCursor) {
          activeState.loadedPage += 1;
        }
        syncPaginationFromMeta(meta, false, incoming.length);

        if (!silentRender) {
          if (typeof window.renderOrdersTable === 'function') {
            window.renderOrdersTable(merged);
          }
          if (typeof window.updateOrderTabCounters === 'function') {
            window.updateOrderTabCounters(merged);
          }
          if (typeof window.updateSelectedOrdersCount === 'function') {
            window.updateSelectedOrdersCount();
          }
          updateActivePeriodLabel(meta.period || activeState.lastPeriodMeta, merged.length, activeState.totalServer);
          renderLoadMoreBar();
        }
        return merged;
      } catch (err) {
        if (typeof window.showToast === 'function') {
          window.showToast('Lỗi tải thêm đơn hàng: ' + (err && err.message ? err.message : 'Unknown error'));
        }
        return getLoadedOrders();
      } finally {
        if (activeState.requestSeq === reqSeq) {
          activeState.loadingMore = false;
        }
        if (activeState.loadMorePromise === runPromise) {
          activeState.loadMorePromise = null;
        }
        renderLoadMoreBar();
      }
    })();

    activeState.loadMorePromise = runPromise;
    return runPromise;
  }

  async function ensureAllLoaded(options) {
    if (activeState.ensureAllPromise) {
      return activeState.ensureAllPromise;
    }
    var opts = options && typeof options === 'object' ? options : {};
    var reason = typeof opts.reason === 'string' ? opts.reason : '';
    var maxCap = reason === 'export_csv' ? 500 : 100;
    var rawMax = Number(opts.maxPages);
    var maxPages = Number.isFinite(rawMax) && rawMax > 0
      ? Math.min(Math.trunc(rawMax), maxCap)
      : MAX_LAZY_LOAD_ALL_PAGES;
    var onProgress = typeof opts.onProgress === 'function' ? opts.onProgress : null;
    var startReqSeq = activeState.requestSeq;

    var runAll = (async function () {
      var pagesFetched = 0;
      try {
        while (hasMorePages() && pagesFetched < maxPages && activeState.requestSeq === startReqSeq) {
          var prevLen = getLoadedOrders().length;
          var prevCursor = activeState.nextCursor;
          var prevPage = activeState.loadedPage;
          await loadNextPage({ silentRender: true });
          pagesFetched++;
          var currentOrders = getLoadedOrders();
          if (onProgress) {
            try {
              onProgress({
                pagesFetched: pagesFetched,
                loadedCount: currentOrders.length,
                totalServer: activeState.totalServer,
                hasMore: hasMorePages(),
                reason: reason,
              });
            } catch (_) {}
          }
          if (
            activeState.nextCursor === prevCursor &&
            activeState.loadedPage === prevPage &&
            currentOrders.length === prevLen
          ) {
            break;
          }
        }
        if (pagesFetched > 0) {
          var finalOrders = getLoadedOrders();
          if (typeof window.renderOrdersTable === 'function') {
            window.renderOrdersTable(finalOrders);
          }
          if (typeof window.updateOrderTabCounters === 'function') {
            window.updateOrderTabCounters(finalOrders);
          }
          if (typeof window.updateSelectedOrdersCount === 'function') {
            window.updateSelectedOrdersCount();
          }
          updateActivePeriodLabel(activeState.lastPeriodMeta, finalOrders.length, activeState.totalServer);
        }
        return getLoadedOrders();
      } finally {
        if (activeState.ensureAllPromise === runAll) {
          activeState.ensureAllPromise = null;
        }
        renderLoadMoreBar();
      }
    })();

    activeState.ensureAllPromise = runAll;
    renderLoadMoreBar();
    return runAll;
  }

  function applySummaryToDom(s) {
    if (!s) return;
    var lblCurr = document.getElementById('label-period-current-month');
    if (lblCurr && s.currentMonth) lblCurr.textContent = 'Tháng hiện tại (' + s.currentMonth + ')';
    var bCurr = document.getElementById('badge-current-month-count');
    if (bCurr) bCurr.textContent = String(s.currentMonthOrders ?? 0);
    var bHist = document.getElementById('badge-history-count');
    if (bHist) bHist.textContent = String(s.historyOrders ?? 0);
    var bPend = document.getElementById('badge-old-pending-count');
    if (bPend) bPend.textContent = String(s.oldPendingCount ?? 0);
    var bComp = document.getElementById('badge-old-complaints-count');
    if (bComp) bComp.textContent = String(s.oldComplaintsCount ?? 0);

    var archiveMonthInput = document.getElementById('archive-period-key-input');
    if (archiveMonthInput && !archiveMonthInput.value && s.currentMonth) {
      archiveMonthInput.value = s.currentMonth;
    }
    if (window.OmiHubOrdersMobile && typeof window.OmiHubOrdersMobile.sync === 'function') {
      window.OmiHubOrdersMobile.sync();
    }
  }

  async function refreshSummary(ordersResponseMeta, options) {
    ensureToolbarMounted();
    var metaArg = ordersResponseMeta;
    var optsArg = options;
    if (
      metaArg &&
      typeof metaArg === 'object' &&
      !metaArg.period &&
      !metaArg.pagination &&
      !('nextCursor' in metaArg) &&
      ('force' in metaArg)
    ) {
      optsArg = metaArg;
      metaArg = null;
    }

    if (metaArg && (metaArg.period || metaArg.pagination || 'nextCursor' in metaArg)) {
      var liveOrdersCount = getLoadedOrders().length;
      syncPaginationFromMeta(metaArg, true, liveOrdersCount);
      updateActivePeriodLabel(metaArg.period || activeState.lastPeriodMeta, liveOrdersCount, activeState.totalServer);
      renderLoadMoreBar();
    }

    var reqFn = requester();
    if (!reqFn) return null;

    var token = (window.localStorage && typeof window.localStorage.getItem === 'function'
      ? (window.localStorage.getItem('omihub_staff_token') || '')
      : '').trim();
    if (!token) return null;

    var force = Boolean(optsArg && optsArg.force === true);
    var scopeKey = activeState.scope + '|' + (activeState.scope === 'month' ? activeState.month : '');
    if (
      !force &&
      activeState.summary &&
      activeState.lastSummaryToken === token &&
      activeState.lastSummaryScopeKey === scopeKey &&
      (Date.now() - activeState.lastSummaryAt) < SUMMARY_COALESCE_MS
    ) {
      applySummaryToDom(activeState.summary);
      return activeState.summary;
    }

    if (activeState.summaryInFlight) {
      return activeState.summaryInFlight;
    }

    var fetchPromise = (async function () {
      try {
        var res = await reqFn('GET', '/api/v1/orders/period-summary');
        if (!res || !res.ok || !res.json || !res.json.data) return null;
        var s = res.json.data;
        activeState.summary = s;
        activeState.lastSummaryAt = Date.now();
        activeState.lastSummaryScopeKey = scopeKey;
        activeState.lastSummaryToken = token;
        applySummaryToDom(s);
        return s;
      } catch (_) {
        return null;
      } finally {
        if (activeState.summaryInFlight === fetchPromise) {
          activeState.summaryInFlight = null;
        }
      }
    })();

    activeState.summaryInFlight = fetchPromise;
    return fetchPromise;
  }

  async function toggleArchivePanel() {
    ensureToolbarMounted();
    var panel = document.getElementById('monthly-archive-panel');
    if (!panel) return;
    var show = panel.style.display === 'none';
    panel.style.display = show ? 'block' : 'none';
    if (show) {
      await loadArchiveBatches();
    }
  }

  async function loadArchiveBatches() {
    var listEl = document.getElementById('archive-batches-list');
    var reqFn = requester();
    if (!listEl || !reqFn) return;
    listEl.textContent = 'Đang tải lịch sử các lô lưu trữ 60 ngày...';

    try {
      var res = await reqFn('GET', '/api/v1/ops/archive/batches');
      if (!res.ok || !res.json) {
        listEl.innerHTML = '<div style="color:#b91c1c;">' + esc(extractErr(res, 'Chỉ ADMIN mới xem được các lô lưu trữ.')) + '</div>';
        return;
      }
      var batches = Array.isArray(res.json.data) ? res.json.data : [];
      if (batches.length === 0) {
        listEl.innerHTML = '<div style="color:#64748b;">Chưa có lô lưu trữ nào được tạo.</div>';
        return;
      }
      listEl.innerHTML = batches.map(function (b) {
        var isVerifiedDrive = b.status === 'DRIVE_UPLOADED_VERIFIED';
        var badgeBg = isVerifiedDrive ? '#ecfdf5' : '#fffbeb';
        var badgeColor = isVerifiedDrive ? '#047857' : '#b45309';
        return (
          '<div style="padding:10px; border:1px solid #e2e8f0; border-radius:8px; margin-bottom:8px; background:#f8fafc;">' +
            '<div style="display:flex; justify-content:space-between; gap:8px; flex-wrap:wrap; align-items:center;">' +
              '<strong>Kỳ ' + esc(b.period_key) + ' (' + Number(b.order_count || 0) + ' đơn / ' + Number(b.item_count || 0) + ' dòng hàng)</strong>' +
              '<span class="status-badge" style="background:' + badgeBg + '; color:' + badgeColor + ';">' + esc(b.status) + '</span>' +
            '</div>' +
            '<div style="font-size:11px; color:#475569; margin-top:4px;">' +
              'Mã lưu trữ: <code>' + esc(b.r2_archive_key || '—') + '</code> • ' +
              'Kiểm tra phục hồi: <strong>' + (b.restore_verified_at ? 'ĐÃ XÁC MINH SHA-256' : 'CHƯA XÁC MINH') + '</strong> • ' +
              'Bỏ qua (chờ/khiếu nại): <strong>' + Number(b.skipped_pending_count || 0) + '/' + Number(b.skipped_complaint_count || 0) + '</strong> • ' +
              '<strong>0 bản ghi hệ thống bị xóa</strong>' +
            '</div>' +
          '</div>'
        );
      }).join('');
    } catch (err) {
      listEl.textContent = 'Lỗi tải danh sách lưu trữ: ' + (err && err.message ? err.message : 'Unknown error');
    }
  }

  async function runMonthlyArchive() {
    var passEl = document.getElementById('archive-passphrase-input');
    var periodEl = document.getElementById('archive-period-key-input');
    var resultEl = document.getElementById('archive-run-result');
    var runBtn = document.getElementById('btn-run-monthly-archive');
    var passphrase = passEl ? passEl.value : '';
    var periodKey = periodEl ? String(periodEl.value || '').trim() : '';

    if (!passphrase || passphrase.length < 12) {
      if (resultEl) {
        resultEl.style.color = '#b91c1c';
        resultEl.textContent = 'Mật khẩu mã hóa di động phải dài tối thiểu 12 ký tự.';
      }
      return;
    }

    if (runBtn) runBtn.disabled = true;
    try {
      var reqFn = requester();
      var res = await reqFn('POST', '/api/v1/ops/archive/monthly-run', {
        body: {
          passphrase: passphrase,
          ...(periodKey ? { periodKey: periodKey } : {}),
        },
      });
      if (passEl) passEl.value = '';
      if (!res.ok || !res.json || !res.json.data) {
        if (resultEl) {
          resultEl.style.color = '#b91c1c';
          resultEl.textContent = '' + extractErr(res, 'Chạy lưu trữ thất bại.');
        }
        return;
      }

      var r = res.json.data;
      if (resultEl) {
        resultEl.style.color = '#047857';
        resultEl.innerHTML =
          'Đã đóng gói lô <code>' + esc(r.batchId) + '</code> (kỳ <strong>' + esc(r.periodKey) + '</strong>): ' +
          '<strong>' + Number(r.orderCount || 0) + '</strong> đơn > 60 ngày, giải mã kiểm tra lưu trữ <strong>PASS</strong>, trạng thái Drive: <strong>' + esc(r.status) + '</strong>, ' +
          '<strong>0 đơn bị xóa khỏi hệ thống</strong>.';
      }
      await loadArchiveBatches();
    } catch (err) {
      if (resultEl) {
        resultEl.style.color = '#b91c1c';
        resultEl.textContent = 'Lỗi lưu trữ: ' + (err && err.message ? err.message : 'Unknown error');
      }
    } finally {
      if (runBtn) runBtn.disabled = false;
    }
  }

  if (typeof window.addEventListener === 'function' && !window.__shvPeriodOrdersMutatedBound) {
    window.__shvPeriodOrdersMutatedBound = true;
    window.addEventListener('omihub:orders-mutated', function () {
      invalidateSummaryCache();
    });
  }

  function ensureLoaded() {
    ensureToolbarMounted();
    if (
      activeState.initialLoaded ||
      activeState.loading ||
      getLoadedOrders().length > 0 ||
      Boolean(window.__OMIHUB_LIVE_STATE__ && window.__OMIHUB_LIVE_STATE__.ordersLoadedOnce)
    ) {
      return Promise.resolve(getLoadedOrders());
    }
    return selectPeriod(activeState.scope || 'current_month', activeState.month || '');
  }

  window.OmiHubOrderPeriodHistory = {
    init: ensureToolbarMounted,
    ensureLoaded: ensureLoaded,
    isLoading: function () { return Boolean(activeState.loading); },
    getActiveQuery: getActiveQuery,
    selectPeriod: selectPeriod,
    refreshSummary: refreshSummary,
    loadArchiveBatches: loadArchiveBatches,
    hasMorePages: hasMorePages,
    loadNextPage: loadNextPage,
    ensureAllLoaded: ensureAllLoaded,
    getPaginationState: getPaginationState,
    invalidateSummaryCache: invalidateSummaryCache,
    getSummary: function () { return activeState.summary; },
    getLastPeriodMeta: function () { return activeState.lastPeriodMeta; },
    silentRefreshCurrentPeriod: silentRefreshCurrentPeriod,
    getLastSyncAt: function () { return activeState.lastSilentRefreshAt || 0; },
    toggleArchivePanel: toggleArchivePanel,
    refreshBucketCounts: refreshBucketCounts,
    goToServerPage: goToServerPage,
    setServerLimit: setServerLimit,
    selectServerBucket: selectServerBucket,
    applyServerFilters: applyServerFilters,
    scheduleServerSearch: scheduleServerSearch,
  };

  if (typeof document.addEventListener === 'function' && typeof window !== 'undefined' && !window.__OMIHUB_ORDERS_AUTOREFRESH_BOUND__) {
    window.__OMIHUB_ORDERS_AUTOREFRESH_BOUND__ = true;
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible') {
        silentRefreshCurrentPeriod({ minIntervalMs: 45000 });
      }
    });
    if (typeof window.setInterval === 'function') {
      var autoRefreshTimer = window.setInterval(function () {
        if (typeof document !== 'undefined' && (document.hidden || document.visibilityState === 'hidden')) return;
        silentRefreshCurrentPeriod({ minIntervalMs: 90000 });
      }, 120000);
      if (autoRefreshTimer && typeof autoRefreshTimer.unref === 'function') {
        autoRefreshTimer.unref();
      }
    }
  }
})(window, document);

/**
 * =========================================================================
 * OMIHUB ERP — ORDERS MOBILE WEBAPP MODULE (RULE 0F, ZERO-TABLE)
 * File: analytics/apps/fe/js/orders/order-fulfillment-mobile.js
 * Responsibility: Independent mobile-first order list, filters, actions,
 *                 and card layout on <=768px / mobile preview surface.
 * =========================================================================
 */
(function (window, document) {
  'use strict';

  var MOBILE_BREAKPOINT_PX = 768;
  var ROOT_ID = 'shv-orders-mobile-root';
  var DESK_CHANNEL_BAR_ID = 'shv-ord-desk-channel-bar';
  var LIST_ID = 'shv-ord-mob-list';
  var FILTER_SHEET_ID = 'shv-ord-filter-sheet';
  var ACTIONS_SHEET_ID = 'shv-ord-actions-sheet';

  var mobileState = {
    shopId: 'all',
    filterSheetOpen: false,
    actionsSheetOpen: false,
    authRequired: false,
    tiktokSyncInFlight: false,
    resizeTimer: null,
  };

  function reqApi() {
    return window.apiRequest || (window.omihubLiveApi && window.omihubLiveApi.request) || null;
  }

  function coreApi() {
    return window.OmiHubOrderFulfillmentCore || null;
  }

  function periodApi() {
    return window.OmiHubOrderPeriodHistory || null;
  }

  function esc(val) {
    var core = coreApi();
    if (core && typeof core.escapeHtml === 'function') {
      return core.escapeHtml(val);
    }
    if (val === undefined || val === null) return '';
    return String(val)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function byId(id) {
    return document && typeof document.getElementById === 'function'
      ? document.getElementById(id)
      : null;
  }

  function isMobileSurface() {
    if (typeof document !== 'undefined') {
      var stage = byId('canvas-stage');
      if (stage && stage.classList && stage.classList.contains('mobile-frame-active')) {
        return true;
      }
    }
    if (typeof window !== 'undefined' && typeof window.innerWidth === 'number' && window.innerWidth > 0) {
      return window.innerWidth <= MOBILE_BREAKPOINT_PX;
    }
    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      try {
        return Boolean(window.matchMedia('(max-width: ' + MOBILE_BREAKPOINT_PX + 'px)').matches);
      } catch (_) {}
    }
    return false;
  }

  function getOrdersPool() {
    var core = coreApi();
    var raw = core && typeof core.getActiveOrdersPool === 'function'
      ? core.getActiveOrdersPool()
      : (window.__OMIHUB_LIVE_STATE__ && Array.isArray(window.__OMIHUB_LIVE_STATE__.orders)
          ? window.__OMIHUB_LIVE_STATE__.orders
          : []);
    if (!Array.isArray(raw)) return [];
    return raw.filter(function (o) {
      return o && !/^(SHP_|LZD_|TTS_)\d+$/.test(o.order_sn || '');
    });
  }

  function getClassify(order) {
    if (typeof window.classifyOrderDisplayState === 'function') {
      return window.classifyOrderDisplayState(order);
    }
    return {
      mainStatus: 'chua-phan-loai',
      subStatus: 'chua-phan-loai',
      statusLabel: order && order.status ? String(order.status) : 'Chưa xác minh',
      statusBadge: '<span class="status-badge">' + esc((order && order.status) || 'Chưa xác minh') + '</span>',
      warehouseLabel: (order && order.warehouse_status) || 'Chưa đồng bộ kho',
      canPrepare: false,
      canPrint: false,
      isIncomplete: false,
      isReturn: false,
      tracking: (order && order.tracking_number) || '',
      packageNumber: (order && order.package_number) || '',
      hasRealTracking: false,
    };
  }

  function getPresentation(order, shopMap) {
    var core = coreApi();
    if (core && typeof core.resolveOrderPresentation === 'function') {
      return core.resolveOrderPresentation(order, shopMap);
    }
    var cls = getClassify(order);
    var pay = typeof window.formatOrderPaymentDisplay === 'function'
      ? window.formatOrderPaymentDisplay(order)
      : { status: 'UNKNOWN', label: 'Chưa rõ phương thức', html: '<div style="font-size:11px; color:#94a3b8;">Chưa rõ phương thức</div>' };
    var channel = order && order.channel ? String(order.channel).trim().toLowerCase() : '';
    var sid = order && order.shop_id != null ? String(order.shop_id).trim() : (order && order.shopId != null ? String(order.shopId).trim() : '');
    var shopName = (sid && shopMap && shopMap.get(sid)) || (order && order.shop_name) || (sid ? ('Shop #' + sid) : 'Chưa rõ shop');
    var itemsArray = Array.isArray(order && order.items) ? order.items : [];
    var calcItemsTotal = itemsArray.reduce(function (sum, it) {
      return sum + (Number((it && (it.price != null ? it.price : it.item_price)) || 0) * Number((it && it.quantity) || 1));
    }, 0);
    var rawOrderTotal = Number((order && order.total_amount) || 0);
    var effectiveTotal = rawOrderTotal > 0 ? rawOrderTotal : calcItemsTotal;
    var totalAmountHtml = '<div style="font-weight:700; font-size:12.5px; color:#0f172a;">' + effectiveTotal.toLocaleString('vi-VN') + ' đ</div>';
    var createdMs = Number((order && order.created_at) || 0);
    var isPendingDate = createdMs <= 0 || String((order && order.source_created_at_status) || '') === 'PENDING_SOURCE_VERIFICATION';
    var createdDateObj = !isPendingDate ? new Date(createdMs) : null;
    var validDate = Boolean(createdDateObj && !Number.isNaN(createdDateObj.getTime()));
    var createdDisplay = validDate
      ? createdDateObj.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Ho_Chi_Minh' }) + ' - ' + createdDateObj.toLocaleDateString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' })
      : 'Chờ xác minh ngày nguồn';
    var relAge = validDate && core && typeof core.formatRelativeOrderAge === 'function'
      ? core.formatRelativeOrderAge(createdMs)
      : '';
    return {
      cls: cls,
      pay: pay,
      channel: channel,
      shopIdKey: sid,
      shopName: shopName,
      itemsArray: itemsArray,
      calcItemsTotal: calcItemsTotal,
      rawOrderTotal: rawOrderTotal,
      effectiveTotal: effectiveTotal,
      totalAmountHtml: totalAmountHtml,
      createdMs: createdMs,
      createdDisplay: createdDisplay,
      relAge: relAge,
    };
  }

  function buildShopMap() {
    var core = coreApi();
    if (core && typeof core.buildOrderShopNameMap === 'function') {
      return core.buildOrderShopNameMap();
    }
    var map = new Map();
    var shops = window.__OMIHUB_LIVE_STATE__ && window.__OMIHUB_LIVE_STATE__.shops;
    if (Array.isArray(shops)) {
      shops.forEach(function (s) {
        var sid = s && (s.shop_id != null ? s.shop_id : s.shopId);
        if (sid !== undefined && sid !== null && String(sid).trim() !== '') {
          map.set(String(sid).trim(), s.shop_name || s.name || String(sid));
        }
      });
    }
    return map;
  }

  function getSelectedShopId() {
    var domSel = byId('filter-shop-select');
    if (domSel && typeof domSel.value === 'string' && domSel.value.trim()) {
      return domSel.value.trim();
    }
    return mobileState.shopId || 'all';
  }

  function getAdvancedFilters() {
    var core = coreApi();
    if (core && typeof core.getActiveAdvancedFilters === 'function') {
      return core.getActiveAdvancedFilters();
    }
    return { channel: 'all', carrier: 'all', videoStatus: 'all' };
  }

  function getSearchQuery() {
    var desktopInput = byId('order-search-input');
    var mobInput = byId('shv-ord-mob-search-input');
    if (desktopInput && typeof desktopInput.value === 'string' && desktopInput.value.trim()) {
      return desktopInput.value.trim();
    }
    if (mobInput && typeof mobInput.value === 'string') {
      return mobInput.value.trim();
    }
    return '';
  }

  function isInstantFilterActive() {
    var cb = byId('cb-filter-instant');
    return Boolean(cb && cb.checked);
  }

  function computeStatusCounts(validOrders) {
    var counts = {
      all: validOrders.length,
      ready: 0,
      expressReady: 0,
      shipping: 0,
      delivered: 0,
      completed: 0,
      cancelled: 0,
      returned: 0,
      unpaid: 0,
      pending: 0,
      processed: 0,
      packed: 0,
    };
    validOrders.forEach(function (order) {
      var carrier = String((order && order.shipping_carrier) || '');
      var isExpress = /instant|hỏa tốc|trong ngày|now|grab|aha/i.test(carrier);
      var cls = getClassify(order);
      if (cls.isReturn) counts.returned += 1;
      if (cls.mainStatus === 'cho-lay-hang') {
        counts.ready += 1;
        if (isExpress) counts.expressReady += 1;
        if (cls.subStatus === 'cho-thanh-toan') counts.unpaid += 1;
        else if (cls.subStatus === 'da-dong-goi') counts.packed += 1;
        else if (cls.subStatus === 'da-xu-ly') counts.processed += 1;
        else counts.pending += 1;
      } else if (cls.mainStatus === 'dang-giao') {
        counts.shipping += 1;
      } else if (cls.mainStatus === 'da-giao') {
        counts.delivered += 1;
      } else if (cls.mainStatus === 'hoan-thanh') {
        counts.completed += 1;
      } else if (cls.mainStatus === 'da-huy') {
        counts.cancelled += 1;
      }
    });
    return counts;
  }

  function buildOrderSearchText(order, pres) {
    var firstItem = pres.itemsArray.length > 0 ? pres.itemsArray[0] : null;
    var itemName = firstItem ? firstItem.item_name : '';
    var itemSku = firstItem ? (firstItem.sku || firstItem.item_name || '') : (order.sku || '');
    var carrier = order.shipping_carrier ? String(order.shipping_carrier).trim() : '';
    var buyerNameRaw = order.buyer_username || order.buyer_name || '';
    return (
      String(order.order_sn || order.id || '') + ' ' +
      pres.channel + ' ' +
      pres.shopName + ' ' +
      carrier + ' ' +
      pres.cls.tracking + ' ' +
      pres.cls.packageNumber + ' ' +
      itemName + ' ' +
      itemSku + ' ' +
      buyerNameRaw + ' ' +
      pres.cls.statusLabel + ' ' +
      pres.pay.label + ' ' +
      String(order.payment_method_raw || '')
    ).toLowerCase();
  }

  function getFilteredOrders() {
    var orders = getOrdersPool();
    var shopMap = buildShopMap();
    var mainStatus = window.currentOrderMainStatus || 'cho-lay-hang';
    var subStatus = window.currentOrderSubStatus || 'all';
    var instantOnly = isInstantFilterActive();
    var q = getSearchQuery().toLowerCase();
    var adv = getAdvancedFilters();
    var selectedShop = getSelectedShopId();

    var filtered = orders.filter(function (order) {
      var pres = getPresentation(order, shopMap);
      var cls = pres.cls;

      if (mainStatus !== 'all') {
        if (mainStatus === 'cho-thanh-toan') {
          if (cls.subStatus !== 'cho-thanh-toan') return false;
        } else if (mainStatus === 'cho-lay-hang') {
          if (cls.mainStatus !== 'cho-lay-hang') return false;
          if (subStatus !== 'all' && cls.subStatus !== subStatus) return false;
        } else if (cls.mainStatus !== mainStatus) {
          return false;
        }
      }

      if (selectedShop && selectedShop !== 'all' && pres.shopIdKey !== selectedShop) {
        return false;
      }

      var carrier = order.shipping_carrier ? String(order.shipping_carrier).trim() : '';
      var isExpress = carrier ? /instant|hỏa tốc|trong ngày|now|grab|aha/i.test(carrier) : false;
      if (instantOnly && !isExpress) return false;

      if (adv.channel && adv.channel !== 'all' && pres.channel !== String(adv.channel).toLowerCase()) {
        return false;
      }

      if (adv.carrier && adv.carrier !== 'all' && !carrier.toLowerCase().includes(String(adv.carrier).toLowerCase())) {
        return false;
      }

      if (adv.videoStatus && adv.videoStatus !== 'all') {
        var hasVideo = Boolean(order.pack_proof_video_key && String(order.pack_proof_video_key).trim());
        var rowVd = hasVideo ? 'has-video' : 'no-video';
        if (rowVd !== adv.videoStatus) return false;
      }

      var enhApi = window.OmiHubOrderRowEnhancements;
      if (enhApi && typeof enhApi.matchesExpandedOrderFilters === 'function') {
        if (!enhApi.matchesExpandedOrderFilters(order, adv, pres.cls)) return false;
      }

      if (q && !buildOrderSearchText(order, pres).includes(q)) {
        return false;
      }

      return true;
    });
    var enhSort = window.OmiHubOrderRowEnhancements;
    if (enhSort && typeof enhSort.sortOrdersList === 'function') {
      return enhSort.sortOrdersList(filtered, adv.sortOrder);
    }
    return filtered;
  }

  function getCheckedOrderSns() {
    var set = new Set();
    if (!document || typeof document.querySelectorAll !== 'function') return set;
    var cbs = document.querySelectorAll('.order-cb:checked');
    Array.prototype.forEach.call(cbs, function (cb) {
      var sn = (typeof cb.getAttribute === 'function' ? cb.getAttribute('data-ordersn') : null) ||
        (cb.closest && cb.closest('[data-ordersn]') && cb.closest('[data-ordersn]').getAttribute('data-ordersn'));
      if (sn) set.add(String(sn));
    });
    return set;
  }

  function formatTimelineTime(ms) {
    if (typeof window.formatVietnamTimelineTime === 'function') {
      return window.formatVietnamTimelineTime(ms);
    }
    var n = Number(ms);
    if (!Number.isFinite(n) || n <= 0) return '—';
    try {
      return new Date(n).toLocaleString('vi-VN', {
        timeZone: 'Asia/Ho_Chi_Minh',
        hour: '2-digit',
        minute: '2-digit',
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
      });
    } catch (_) {
      return '—';
    }
  }

  function renderMobileTimelineStrip(order) {
    var tl = order && order.logistics_timeline;
    var rawEvents = Array.isArray(tl && tl.events) ? tl.events : [];
    var events = rawEvents.filter(function (ev) {
      return ev && !ev.isWarehouseEvent;
    });
    var syncStatus = String((tl && tl.syncStatus) || (events.length > 0 ? 'OK' : 'MISSING')).toUpperCase();
    var isStale = syncStatus === 'STALE' || Boolean(tl && tl.isStale);

    if (events.length > 0) {
      var latest = events[0];
      var titleText = latest.title || latest.description || 'Cập nhật vận chuyển';
      var descSuffix = latest.description && latest.description !== latest.title ? (' — ' + latest.description) : '';
      var timeText = formatTimelineTime(latest.timestampMs);
      var locText = latest.location ? (' · ' + latest.location) : '';
      var totalEvents = Number((tl && tl.eventsCount) || events.length);
      var moreBadge = totalEvents > 1 ? (' (+' + (totalEvents - 1) + ' mốc)') : '';
      return (
        '<div class="shv-ord-card-timeline is-synced">' +
          '<div class="shv-ord-tl-row">' +
            '<span class="shv-ord-tl-dot is-active"></span>' +
            '<div class="shv-ord-tl-text">' +
              '<div class="shv-ord-tl-title">' + esc(titleText) +
                (descSuffix ? '<span class="shv-ord-tl-desc">' + esc(descSuffix) + '</span>' : '') +
              '</div>' +
              '<div class="shv-ord-tl-meta">' + esc(timeText + locText + moreBadge) +
                (isStale ? ' <span class="shv-ord-tl-stale">Chậm cập nhật</span>' : '') +
              '</div>' +
            '</div>' +
          '</div>' +
        '</div>'
      );
    }

    if (syncStatus === 'ERROR') {
      return '<div class="shv-ord-card-timeline is-error">Lỗi đồng bộ hành trình</div>';
    }
    if (syncStatus === 'SCHEMA_PENDING') {
      return '<div class="shv-ord-card-timeline is-muted">Chờ kích hoạt hành trình</div>';
    }
    if (isStale) {
      return '<div class="shv-ord-card-timeline is-warn">Chậm cập nhật hành trình</div>';
    }
    return '<div class="shv-ord-card-timeline is-muted">Chưa có hành trình vận chuyển</div>';
  }

  function renderChannelPill(channel) {
    if (channel === 'shopee') return '<span class="shv-ord-ch-badge is-shopee">Shopee</span>';
    if (channel === 'lazada') return '<span class="shv-ord-ch-badge is-lazada">Lazada</span>';
    if (channel === 'tiktok') return '<span class="shv-ord-ch-badge is-tiktok">TikTok</span>';
    if (channel) return '<span class="shv-ord-ch-badge">' + esc(channel.toUpperCase()) + '</span>';
    return '<span class="shv-ord-ch-badge">Chưa rõ sàn</span>';
  }

  function renderOrderCard(order, shopMap, checkedSet, prebuiltWhMap) {
    var pres = getPresentation(order, shopMap);
    var cls = pres.cls;
    var orderId = order.order_sn || order.id || '';
    var carrier = order.shipping_carrier ? String(order.shipping_carrier).trim() : '';
    var isExpress = carrier ? /instant|hỏa tốc|trong ngày|now|grab|aha/i.test(carrier) : false;
    var hasPackVideo = Boolean(order.pack_proof_video_key && String(order.pack_proof_video_key).trim());
    var buyerNameRaw = order.buyer_username || order.buyer_name || '';
    var firstItem = pres.itemsArray.length > 0 ? pres.itemsArray[0] : null;
    var itemName = firstItem ? firstItem.item_name : (orderId ? ('Đơn hàng #' + orderId) : 'Đơn hàng');
    var itemSku = firstItem ? (firstItem.sku || firstItem.item_name || 'N/A') : (order.sku || 'N/A');
    var itemQty = firstItem ? (firstItem.quantity || 1) : 1;
    var itemPrice = firstItem ? Number(firstItem.price != null ? firstItem.price : (firstItem.item_price || 0)) : 0;
    var extraItemsCount = pres.itemsArray.length > 1 ? (' (+' + (pres.itemsArray.length - 1) + ' món)') : '';
    var rawVariant = firstItem ? String(firstItem.variant_name || firstItem.model_name || firstItem.variation_name || '').trim() : '';
    var variantName = rawVariant && rawVariant.toLowerCase() !== String(itemName || '').trim().toLowerCase() ? rawVariant : '';
    var qtyHtml = Number(itemQty) > 1
      ? ('<span class="shv-ord-qty-hot">× ' + esc(itemQty) + '</span>')
      : ('× ' + esc(itemQty));
    var pm = window.OmiHubPrintManager;
    var hasLabelPdf = (pm && typeof pm.hasOrderPrinted === 'function')
      ? pm.hasOrderPrinted(order)
      : (Boolean(order.label_r2_key && String(order.label_r2_key).trim()) || String(order.warehouse_status || '').toUpperCase() === 'DA_IN_DON');
    var printCount = (pm && typeof pm.getOrderPrintCount === 'function')
      ? pm.getOrderPrintCount(order)
      : (hasLabelPdf ? 1 : 0);
    var thumbHtml = typeof window.renderSafeOrderThumbHtml === 'function'
      ? window.renderSafeOrderThumbHtml(firstItem && firstItem.image_url, 18)
      : '<span style="font-size:18px;"></span>';
    var isChecked = checkedSet.has(String(orderId));

    var carrierText = carrier ? ('' + esc(carrier)) : 'Chưa gán đơn vị VC';
    var enh = window.OmiHubOrderRowEnhancements;
    var resolvedMobItem = (enh && typeof enh.resolveOrderDisplayItemName === 'function')
      ? enh.resolveOrderDisplayItemName(firstItem, itemName, prebuiltWhMap)
      : { displayName: itemName, isWarehouseName: false, marketplaceName: itemName };
    var unprintedMobWarn = (enh && typeof enh.renderUnprintedShippedWarningHtml === 'function')
      ? enh.renderUnprintedShippedWarningHtml(order, cls, hasLabelPdf)
      : '';
    var trackingText = cls.hasRealTracking
      ? ('<span class="shv-ord-mvd-val">' + esc(cls.tracking) + '</span>' + (enh ? enh.renderCopyButtonHtml(cls.tracking, 'mã vận đơn') : ''))
      : '<span class="shv-ord-mvd-empty">Chưa có MVĐ</span>';
    var pkgHtml = cls.packageNumber && (!cls.hasRealTracking || cls.packageNumber !== cls.tracking)
      ? '<span class="shv-ord-pkg-tag">Kiện: ' + esc(cls.packageNumber) + '</span>'
      : '';

    var canPrint = !cls.isIncomplete && cls.hasRealTracking && cls.mainStatus !== 'da-huy';
    var whRaw = String(cls.warehouseLabel || '').trim();
    var whBadgeText = /^Kho:/i.test(whRaw) ? whRaw : ('Kho: ' + whRaw);

    return (
      '<article class="shv-ord-card" data-ordersn="' + esc(orderId) + '" data-channel="' + esc(pres.channel) + '">' +
        '<div class="shv-ord-card-head">' +
          '<div class="shv-ord-head-left">' +
            '<input type="checkbox" class="shv-ord-mob-cb" data-mob-ordersn="' + esc(orderId) + '" aria-label="Chọn đơn ' + esc(orderId) + '"' + (isChecked ? ' checked' : '') + ' />' +
            renderChannelPill(pres.channel) +
            '<span class="shv-ord-shop-name" title="' + esc(pres.shopName) + '">' + esc(pres.shopName) + '</span>' +
            (isExpress ? '<span class="shv-ord-exp-badge">HỎA TỐC</span>' : '') +
            (hasPackVideo ? '<span class="shv-ord-vid-badge">Video</span>' : '') +
          '</div>' +
          '<div class="shv-ord-head-time">' +
            '<span>' + esc(pres.createdDisplay) + '</span>' +
            (pres.relAge ? '<span class="shv-ord-rel-age">' + esc(pres.relAge) + '</span>' : '') +
          '</div>' +
        '</div>' +

        '<div class="shv-ord-hero-row">' +
          '<div class="shv-ord-sn-col">' +
            '<div class="shv-ord-sn shv-copyable-line"><span>' + (orderId ? ('#' + esc(orderId)) : 'Chưa có mã') + '</span>' + (enh && orderId ? enh.renderCopyButtonHtml(orderId, 'mã đơn') : '') + '</div>' +
            (buyerNameRaw ? '<div class="shv-ord-buyer">' + esc(buyerNameRaw) + '</div>' : '<div class="shv-ord-buyer is-muted">Chưa có tên khách</div>') +
          '</div>' +
          '<div class="shv-ord-money-col">' +
            '<div class="shv-ord-total">' + pres.totalAmountHtml + '</div>' +
            '<div class="shv-ord-pay">' + pres.pay.html + '</div>' +
          '</div>' +
        '</div>' +

        (enh ? enh.renderDeadlineHtml(order, cls) : '') +
        (enh ? enh.renderInternalNoteHtml(order, 'mobile') : '') +

        '<div class="shv-ord-status-row">' +
          '<div class="shv-ord-badges">' +
            cls.statusBadge +
            unprintedMobWarn +
            '<span class="shv-ord-wh-badge">' + esc(whBadgeText) + '</span>' +
            (hasLabelPdf ? '<span class="shv-ord-label-badge">Đã in' + (printCount > 1 ? (' (' + printCount + ')') : '') + '</span>' : '') +
          '</div>' +
          '<div class="shv-ord-logistics-line">' +
            trackingText + pkgHtml +
            '<span class="shv-ord-carrier">' + carrierText + '</span>' +
          '</div>' +
        '</div>' +

        renderMobileTimelineStrip(order) +

        '<div class="shv-ord-item-row">' +
          '<div class="shv-ord-item-thumb">' + thumbHtml + '</div>' +
          '<div class="shv-ord-item-info">' +
            (variantName ? ('<div class="shv-ord-variant-pill">' + esc(variantName) + '</div>') : '') +
            '<div class="shv-ord-item-name" title="' + esc(resolvedMobItem.marketplaceName) + '">' + (resolvedMobItem.isWarehouseName ? '<span class="shv-wh-name-badge">Kho</span> ' : '') + esc(resolvedMobItem.displayName) + esc(extraItemsCount) + '</div>' +
            '<div class="shv-ord-item-meta shv-copyable-line">SKU: <span>' + esc(itemSku) + '</span>' + (enh ? enh.renderCopyButtonHtml(itemSku, 'SKU') : '') +
              (itemPrice > 0 ? (' · ' + itemPrice.toLocaleString('vi-VN') + ' đ') : '') +
              ' ' + qtyHtml +
            '</div>' +
          '</div>' +
        '</div>' +

        '<div class="shv-ord-card-actions">' +
          '<button type="button" class="r35-btn r35-btn-sm shv-ord-btn-detail" data-mob-action="detail" data-ordersn="' + esc(orderId) + '">Chi tiết &amp; Tài chính</button>' +
          '<button type="button" class="r35-btn r35-btn-sm shv-order-note-btn" data-mob-action="note" data-ordersn="' + esc(orderId) + '">' + (order && order.internal_note ? 'Sửa ghi chú' : 'Ghi chú') + '</button>' +
          (cls.canPrepare ? '<button type="button" class="r35-btn r35-btn-sm r35-btn-primary shv-ord-btn-prep" data-mob-action="prepare" data-ordersn="' + esc(orderId) + '">Chuẩn bị</button>' : '') +
          (canPrint ? '<button type="button" class="r35-btn r35-btn-sm shv-ord-btn-print" data-mob-action="print" data-ordersn="' + esc(orderId) + '">' + (hasLabelPdf ? 'In lại' : 'In') + '</button>' : '') +
          (hasLabelPdf && order.label_r2_key ? '<button type="button" class="r35-btn r35-btn-sm" data-mob-action="view-label" data-ordersn="' + esc(orderId) + '" data-shopid="' + esc(order.shop_id || '') + '">Xem tem</button>' : '') +
        '</div>' +
      '</article>'
    );
  }

  function getPeriodLabel() {
    var pApi = periodApi();
    var pState = pApi && typeof pApi.getPaginationState === 'function' ? pApi.getPaginationState() : null;
    var summary = pApi && typeof pApi.getSummary === 'function' ? pApi.getSummary() : null;
    var lastMeta = pApi && typeof pApi.getLastPeriodMeta === 'function' ? pApi.getLastPeriodMeta() : null;
    var scope = pState ? pState.scope : 'current_month';
    var monthVal = (pState && pState.month) || (lastMeta && lastMeta.month) || (summary && summary.currentMonth) || '';
    var title = 'Tháng hiện tại';
    if (scope === 'current_month') title = monthVal ? ('Tháng ' + monthVal) : 'Tháng hiện tại';
    else if (scope === 'month') title = monthVal ? ('Tháng ' + monthVal) : 'Theo tháng';
    else if (scope === 'history') title = 'Lịch sử đơn';
    else if (scope === 'old_pending') title = 'Đơn cũ chờ xử lý';
    else if (scope === 'old_complaints') title = 'Đơn cũ khiếu nại';
    else if (scope === 'all') title = 'Tất cả thời gian';

    var loaded = getOrdersPool().length;
    var totalServer = pState && typeof pState.totalServer === 'number' && Number.isFinite(pState.totalServer) ? pState.totalServer : null;
    var ratio = totalServer !== null && totalServer > loaded ? (loaded + '/' + totalServer) : String(totalServer !== null ? totalServer : loaded);
    return '' + title + ' · ' + ratio + ' ▾';
  }

  function countActiveFilters() {
    var adv = getAdvancedFilters();
    var enh = window.OmiHubOrderRowEnhancements;
    var n = enh && typeof enh.countActiveExpandedFilters === 'function'
      ? enh.countActiveExpandedFilters(adv)
      : ((adv.channel && adv.channel !== 'all' ? 1 : 0) + (adv.carrier && adv.carrier !== 'all' ? 1 : 0) + (adv.videoStatus && adv.videoStatus !== 'all' ? 1 : 0));
    if (getSelectedShopId() !== 'all') n += 1;
    if (isInstantFilterActive()) n += 1;
    return n;
  }

  function computeChannelCounts(validOrders) {
    var counts = { all: validOrders.length, shopee: 0, tiktok: 0, lazada: 0 };
    validOrders.forEach(function (o) {
      var ch = String((o && o.channel) || '').trim().toLowerCase();
      if (ch === 'shopee') counts.shopee += 1;
      else if (ch === 'tiktok') counts.tiktok += 1;
      else if (ch === 'lazada') counts.lazada += 1;
    });
    return counts;
  }

  function getActiveChannelFilter() {
    var adv = getAdvancedFilters();
    var ch = String((adv && adv.channel) || 'all').trim().toLowerCase();
    return (ch === 'shopee' || ch === 'tiktok' || ch === 'lazada') ? ch : 'all';
  }

  function ensureDesktopChannelBarMounted() {
    var view = byId('view-order-list');
    if (!view) return null;
    var bar = byId(DESK_CHANNEL_BAR_ID);
    if (!bar && typeof document.createElement === 'function') {
      bar = document.createElement('div');
      bar.id = DESK_CHANNEL_BAR_ID;
      bar.className = 'shv-ord-desk-channel-bar';
      var dataCard = typeof view.querySelector === 'function' ? view.querySelector('.data-card') : null;
      if (dataCard && dataCard.parentNode === view && typeof view.insertBefore === 'function') {
        view.insertBefore(bar, dataCard);
      } else if (typeof view.insertBefore === 'function') {
        view.insertBefore(bar, null);
      } else if (typeof view.appendChild === 'function') {
        view.appendChild(bar);
      }
    }
    if (bar && !bar.__shvDeskChBound && typeof bar.addEventListener === 'function') {
      bar.__shvDeskChBound = true;
      bar.addEventListener('click', function (event) {
        var target = event && event.target;
        if (!target) return;
        var chBtn = typeof target.closest === 'function' ? target.closest('[data-desk-channel]') : null;
        if (chBtn) {
          if (typeof event.stopPropagation === 'function') event.stopPropagation();
          selectChannelFilter(chBtn.getAttribute('data-desk-channel') || 'all');
          return;
        }
        var syncBtn = typeof target.closest === 'function' ? target.closest('[data-desk-action="sync-tiktok-orders"]') : null;
        if (syncBtn) {
          if (typeof event.stopPropagation === 'function') event.stopPropagation();
          syncTikTokOrdersFromUi(syncBtn);
        }
      });
    }
    return bar;
  }

  function syncDesktopChannelBar(defs, activeChannel) {
    if (byId('orders-desktop-workbench-host')) return;
    if (window.OmiHubOrderRouter && typeof window.OmiHubOrderRouter.getActiveSurface === 'function' && window.OmiHubOrderRouter.getActiveSurface() === 'mobile') {
      return;
    }
    var bar = ensureDesktopChannelBarMounted();
    if (!bar) return;
    var pillsHtml = defs.map(function (d) {
      var activeCls = activeChannel === d.key ? ' active' : '';
      return (
        '<button type="button" class="r35-tab-btn shv-ord-desk-ch-pill' + activeCls + '" data-desk-channel="' + d.key + '">' +
          esc(d.label) + ' <span class="shv-ord-pill-cnt">' + d.cnt + '</span>' +
        '</button>'
      );
    }).join('');
    var syncDisabled = mobileState.tiktokSyncInFlight ? ' disabled' : '';
    var syncLabel = mobileState.tiktokSyncInFlight ? 'Đang đồng bộ TikTok...' : 'Đồng bộ TikTok';
    bar.innerHTML =
      '<div class="shv-ord-desk-ch-pills" role="tablist" aria-label="Lọc nhanh theo sàn">' + pillsHtml + '</div>' +
      '<button type="button" id="btn-sync-tiktok-orders-desk" class="r35-btn r35-btn-sm shv-ord-desk-tt-sync" data-desk-action="sync-tiktok-orders"' + syncDisabled + '>' +
        syncLabel +
      '</button>';
  }

  function syncChannelPills(validOrders) {
    var counts = computeChannelCounts(validOrders);
    var activeChannel = getActiveChannelFilter();
    var defs = [
      { key: 'all', label: 'Tất cả', cnt: counts.all },
      { key: 'shopee', label: 'Shopee', cnt: counts.shopee },
      { key: 'tiktok', label: 'TikTok', cnt: counts.tiktok },
      { key: 'lazada', label: 'Lazada', cnt: counts.lazada },
    ];
    var mobEl = byId('shv-ord-mob-channel-pills');
    if (mobEl) {
      var prevScroll = mobEl.scrollLeft || 0;
      mobEl.innerHTML = defs.map(function (d) {
        var activeCls = activeChannel === d.key ? ' active' : '';
        return (
          '<button type="button" class="r35-tab-btn shv-ord-ch-pill' + activeCls + '" data-mob-action="select-channel" data-channel="' + d.key + '">' +
            esc(d.label) + ' <span class="shv-ord-pill-cnt">' + d.cnt + '</span>' +
          '</button>'
        );
      }).join('');
      if (prevScroll > 0) mobEl.scrollLeft = prevScroll;
    }
    syncDesktopChannelBar(defs, activeChannel);
  }

  function ensureScaffold(root) {
    if (!root) return null;
    if (byId(LIST_ID) && byId('shv-ord-mob-search-input') && byId('shv-ord-mob-channel-pills')) {
      return root;
    }
    root.innerHTML =
      '<div class="shv-ord-mob-top" id="shv-ord-mob-top">' +
        '<button type="button" class="r35-btn r35-btn-sm shv-ord-mob-period-btn" id="shv-ord-mob-period-btn" data-mob-action="open-filter-sheet">Tháng hiện tại ▾</button>' +
        '<div class="shv-ord-mob-top-actions">' +
          '<button type="button" class="r35-btn r35-btn-sm" id="shv-ord-mob-filter-btn" data-mob-action="open-filter-sheet" aria-label="Bộ lọc">Lọc</button>' +
          '<button type="button" class="r35-btn r35-btn-sm" id="shv-ord-mob-returns-btn" data-mob-action="open-returns-workspace" aria-label="Quản lý trả hàng">Trả hàng</button>' +
          '<button type="button" class="r35-btn r35-btn-sm" id="shv-ord-mob-instant-btn" data-mob-action="toggle-instant" aria-label="Đơn hỏa tốc">Hỏa tốc</button>' +
          '<button type="button" class="r35-btn r35-btn-sm" id="shv-ord-mob-actions-btn" data-mob-action="open-actions-sheet" aria-label="Thao tác đơn hàng">⋯</button>' +
        '</div>' +
      '</div>' +
      '<div class="shv-ord-mob-search-wrap">' +
        '<input type="search" id="shv-ord-mob-search-input" class="r35-input shv-ord-mob-search" placeholder="Tìm mã đơn, MVĐ, SKU, tên khách..." autocomplete="off" />' +
        '<button type="button" id="shv-ord-mob-search-clear" class="shv-ord-mob-clear" data-mob-action="clear-search" style="display:none;" aria-label="Xóa tìm kiếm">✕</button>' +
      '</div>' +
      '<div class="shv-ord-mob-channels" id="shv-ord-mob-channel-pills"></div>' +
      '<div class="shv-ord-mob-pills" id="shv-ord-mob-main-tabs"></div>' +
      '<div class="shv-ord-mob-subpills" id="shv-ord-mob-sub-tabs" style="display:none;"></div>' +
      '<div class="shv-ord-mob-selection" id="shv-ord-mob-selection-bar" style="display:none;"></div>' +
      '<div class="shv-ord-mob-kpi" id="shv-ord-mob-kpi-bar"></div>' +
      '<div class="shv-ord-mob-list" id="' + LIST_ID + '"></div>' +
      '<div class="shv-ord-mob-load-more" id="shv-ord-mob-load-more" style="display:none;"></div>' +
      '<div id="shv-ord-mob-sheets"></div>';
    bindEvents(root);
    return root;
  }

  function ensureMountedRoot() {
    if (window.OmiHubOrderRouter && typeof window.OmiHubOrderRouter.getActiveSurface === 'function') {
      var activeSurface = window.OmiHubOrderRouter.getActiveSurface();
      if (activeSurface !== 'mobile') {
        var staleMob = byId(ROOT_ID);
        if (staleMob && typeof staleMob.remove === 'function') staleMob.remove();
        return null;
      }
      if (window.OmiHubOrdersMobileWebApp) {
        var staleLegacy = byId(ROOT_ID);
        if (staleLegacy && typeof staleLegacy.remove === 'function') staleLegacy.remove();
        return byId('orders-mobile-webapp-host');
      }
    }
    var view = byId('view-order-list');
    if (!view) return null;
    var root = byId(ROOT_ID);
    if (!root && typeof document.createElement === 'function') {
      root = document.createElement('div');
      root.id = ROOT_ID;
      root.className = 'shv-ord-mob-root';
      if (view.firstChild && typeof view.insertBefore === 'function') {
        view.insertBefore(root, view.firstChild);
      } else if (typeof view.appendChild === 'function') {
        view.appendChild(root);
      }
    }
    if (root) {
      ensureScaffold(root);
    }
    return root;
  }

  function syncTopBarAndSearch() {
    var periodBtn = byId('shv-ord-mob-period-btn');
    if (periodBtn) periodBtn.textContent = getPeriodLabel();

    var filterBtn = byId('shv-ord-mob-filter-btn');
    if (filterBtn) {
      var activeCount = countActiveFilters();
      filterBtn.innerHTML = activeCount > 0
        ? ('Lọc <span class="shv-fin-filter-dot">' + activeCount + '</span>')
        : 'Lọc';
    }

    var instantBtn = byId('shv-ord-mob-instant-btn');
    if (instantBtn) {
      var instantOn = isInstantFilterActive();
      if (instantBtn.classList) instantBtn.classList.toggle('is-active', instantOn);
    }

    var searchInput = byId('shv-ord-mob-search-input');
    var clearBtn = byId('shv-ord-mob-search-clear');
    var q = getSearchQuery();
    if (searchInput && document.activeElement !== searchInput && searchInput.value !== q) {
      searchInput.value = q;
    }
    if (clearBtn) {
      clearBtn.style.display = (searchInput && searchInput.value) || q ? 'inline-flex' : 'none';
    }
  }

  function syncStatusPills(counts) {
    var mainEl = byId('shv-ord-mob-main-tabs');
    var currentMain = window.currentOrderMainStatus || 'cho-lay-hang';
    if (mainEl) {
      var prevScroll = mainEl.scrollLeft || 0;
      var defs = [
        { key: 'all', label: 'Tất cả', cnt: counts.all },
        { key: 'cho-lay-hang', label: 'Chờ lấy', cnt: counts.ready, express: counts.expressReady },
        { key: 'dang-giao', label: 'Đang giao', cnt: counts.shipping },
        { key: 'da-giao', label: 'Đã giao', cnt: counts.delivered },
        { key: 'hoan-thanh', label: 'Hoàn thành', cnt: counts.completed },
        { key: 'da-huy', label: 'Đã huỷ', cnt: counts.cancelled },
        { key: 'cho-thanh-toan', label: 'Chờ TT', cnt: counts.unpaid },
        { key: 'tra-hang', label: 'Trả hàng', cnt: counts.returned },
      ];
      mainEl.innerHTML = defs.map(function (d) {
        var active = currentMain === d.key ? ' active' : '';
        var expHtml = d.express > 0 ? ('<span class="shv-ord-pill-exp">' + d.express + '</span>') : '';
        return (
          '<button type="button" class="r35-tab-btn shv-ord-pill' + active + '" data-mob-action="select-main-tab" data-status="' + d.key + '">' +
            esc(d.label) + ' <span class="shv-ord-pill-cnt">' + d.cnt + '</span>' + expHtml +
          '</button>'
        );
      }).join('');
      if (prevScroll > 0) mainEl.scrollLeft = prevScroll;
    }

    var subEl = byId('shv-ord-mob-sub-tabs');
    if (subEl) {
      if (currentMain !== 'cho-lay-hang') {
        subEl.style.display = 'none';
        subEl.innerHTML = '';
      } else {
        var currentSub = window.currentOrderSubStatus || 'all';
        var subDefs = [
          { key: 'all', label: 'Tất cả', cnt: counts.ready },
          { key: 'chua-xu-ly', label: 'Chưa xử lý', cnt: counts.pending },
          { key: 'da-xu-ly', label: 'Đã xử lý', cnt: counts.processed },
          { key: 'da-dong-goi', label: 'Đã đóng gói', cnt: counts.packed },
          { key: 'cho-thanh-toan', label: 'Chờ TT', cnt: counts.unpaid },
        ];
        subEl.style.display = 'flex';
        subEl.innerHTML = subDefs.map(function (s) {
          var active = currentSub === s.key ? ' active' : '';
          return (
            '<button type="button" class="shv-ord-subpill' + active + '" data-mob-action="select-sub-tab" data-substatus="' + s.key + '">' +
              esc(s.label) + ' <span>(' + s.cnt + ')</span>' +
            '</button>'
          );
        }).join('');
      }
    }
  }

  function syncSelectionBar(checkedSet) {
    var bar = byId('shv-ord-mob-selection-bar');
    if (!bar) return;
    var count = checkedSet.size;
    if (count === 0) {
      bar.style.display = 'none';
      bar.innerHTML = '';
      return;
    }
    var core = coreApi();
    var summary = core && typeof core.getPartialPageSelectionSummary === 'function'
      ? core.getPartialPageSelectionSummary()
      : null;
    var scopeNote = summary
      ? ' (trong ' + (summary.totalServer !== null ? (summary.loadedCount + '/' + summary.totalServer) : (summary.loadedCount + '+')) + ' đã tải)'
      : '';
    var currentSub = window.currentOrderSubStatus || 'chua-xu-ly';
    var primaryCta = (currentSub === 'da-xu-ly' || currentSub === 'da-dong-goi')
      ? '<button type="button" class="r35-btn r35-btn-sm r35-btn-primary" data-mob-action="bulk-print">In phiếu</button>'
      : '<button type="button" class="r35-btn r35-btn-sm r35-btn-primary" data-mob-action="bulk-prepare">Chuẩn bị</button>';
    bar.style.display = 'flex';
    bar.innerHTML =
      '<div class="shv-ord-sel-info">Đã chọn <strong>' + count + '</strong> đơn' + esc(scopeNote) + '</div>' +
      '<div class="shv-ord-sel-btns">' +
        '<button type="button" class="r35-btn r35-btn-sm" data-mob-action="clear-selection">Bỏ chọn</button>' +
        '<button type="button" class="r35-btn r35-btn-sm" data-mob-action="bulk-view-items">Xem</button>' +
        primaryCta +
      '</div>';
  }

  function syncKpiBar(filteredOrders, shopMap) {
    var bar = byId('shv-ord-mob-kpi-bar');
    if (!bar) return;
    var gmv = 0;
    filteredOrders.forEach(function (o) {
      var p = getPresentation(o, shopMap);
      gmv += p.effectiveTotal;
    });
    var activeFilters = countActiveFilters();
    var pApi = periodApi();
    var lastSyncMs = pApi && typeof pApi.getLastSyncAt === 'function' ? Number(pApi.getLastSyncAt() || 0) : 0;
    var syncText = '';
    if (lastSyncMs > 0) {
      try {
        var hhmm = new Date(lastSyncMs).toLocaleTimeString('vi-VN', {
          hour: '2-digit',
          minute: '2-digit',
          timeZone: 'Asia/Ho_Chi_Minh',
        });
        syncText = ' · Đồng bộ ' + hhmm;
      } catch (_) {}
    }
    bar.innerHTML =
      '<div class="shv-ord-kpi-text">Hiển thị <strong>' + filteredOrders.length + '</strong> đơn · Doanh thu <strong>' + gmv.toLocaleString('vi-VN') + ' ₫</strong>' + esc(syncText) + '</div>' +
      (activeFilters > 0 ? '<button type="button" class="shv-ord-kpi-reset" data-mob-action="reset-filters">Xóa lọc (' + activeFilters + ')</button>' : '');
  }

  function syncLoadMoreFooter() {
    var el = byId('shv-ord-mob-load-more');
    if (!el) return;
    var pApi = periodApi();
    if (!pApi || typeof pApi.hasMorePages !== 'function' || !pApi.hasMorePages()) {
      el.style.display = 'none';
      el.innerHTML = '';
      return;
    }
    var pState = typeof pApi.getPaginationState === 'function' ? pApi.getPaginationState() : {};
    var loaded = getOrdersPool().length;
    var total = typeof pState.totalServer === 'number' && Number.isFinite(pState.totalServer) ? pState.totalServer : null;
    var limit = pState.limit || 200;
    var nextBatch = total !== null && total > loaded ? Math.min(limit, total - loaded) : limit;
    var ratio = total !== null ? (loaded + '/' + total) : (loaded + '+');
    var busy = Boolean(pState.loadingMore);
    el.style.display = 'flex';
    el.innerHTML =
      '<div class="shv-ord-lm-info">' + (total !== null ? ('Đang xem <strong>' + loaded + '</strong> / <strong>' + total + '</strong> đơn') : ('Đang xem <strong>' + loaded + '</strong> đơn')) + '</div>' +
      '<div class="shv-ord-lm-btns">' +
        '<button type="button" class="r35-btn r35-btn-sm" data-mob-action="load-more"' + (busy ? ' disabled' : '') + '>' + (busy ? 'Đang tải...' : ('Tải thêm ' + nextBatch)) + '</button>' +
        '<button type="button" class="r35-btn r35-btn-sm" data-mob-action="load-all"' + (busy ? ' disabled' : '') + '>Tất cả (' + esc(ratio) + ')</button>' +
      '</div>';
  }

  function renderCards(filteredOrders, totalValidOrders, shopMap, checkedSet) {
    var listEl = byId(LIST_ID);
    if (!listEl) return;

    if (mobileState.authRequired) {
      listEl.innerHTML =
        '<div class="shv-ord-state-card is-auth">' +
          '<div class="shv-ord-state-icon"></div>' +
          '<div class="shv-ord-state-title">Chưa xác thực phiên nhân viên OmiHub</div>' +
          '<div class="shv-ord-state-sub">Vui lòng đăng nhập tài khoản Quản trị / Nhân viên để quản lý đơn bán sàn TMĐT.</div>' +
          '<button type="button" class="r35-btn r35-btn-primary" data-mob-action="open-login">Đăng Nhập Nhân Viên OmiHub</button>' +
        '</div>';
      return;
    }

    var loadErr = window.__OMIHUB_LIVE_STATE__ && window.__OMIHUB_LIVE_STATE__.ordersLoadError;
    var errStatus = loadErr ? Number(loadErr.status || 0) : 0;
    var errCode = loadErr ? String(loadErr.code || '') : '';
    var isQuotaErr = Boolean(loadErr && (errStatus === 429 || errStatus === 507 || /D1_QUOTA/i.test(errCode)));
    var errIcon = isQuotaErr ? '' : '';
    var errTitle = isQuotaErr
      ? ('Tạm giới hạn tải dữ liệu hệ thống (HTTP ' + (errStatus || 429) + ')')
      : ('Không tải được đơn hàng' + (errStatus ? (' (HTTP ' + errStatus + ')') : ''));
    var errRetry = loadErr && Number(loadErr.retryAfterSec || 0) > 0
      ? ('Thử lại sau ~' + Number(loadErr.retryAfterSec) + ' giây. ')
      : '';
    var errSub = loadErr
      ? (errRetry + String(loadErr.message || (isQuotaErr ? 'Hệ thống bảo vệ hạn mức hệ thống.' : 'Vui lòng thử lại.')))
      : '';

    if (loadErr && totalValidOrders === 0) {
      listEl.innerHTML =
        '<div class="shv-ord-state-card is-error">' +
          '<div class="shv-ord-state-icon">' + errIcon + '</div>' +
          '<div class="shv-ord-state-title">' + esc(errTitle) + '</div>' +
          '<div class="shv-ord-state-sub">' + esc(errSub) + '</div>' +
          '<button type="button" class="r35-btn r35-btn-primary" data-mob-action="retry-load-orders">Thử tải lại</button>' +
        '</div>';
      return;
    }

    var errBannerHtml = loadErr
      ? '<div class="shv-ord-mob-err-banner"><div><strong>' + errIcon + ' ' + esc(errTitle) + '</strong><div>' + esc(errSub) + '</div></div><button type="button" class="r35-btn" data-mob-action="retry-load-orders">Thử lại</button></div>'
      : '';

    if (totalValidOrders === 0) {
      listEl.innerHTML =
        '<div class="shv-ord-state-card">' +
          '<div class="shv-ord-state-icon"></div>' +
          '<div class="shv-ord-state-title">Chưa có đơn hàng nào phát sinh</div>' +
          '<div class="shv-ord-state-sub">Đơn hàng mới từ Shopee, TikTok Shop và Lazada sẽ đồng bộ về đây.</div>' +
          '<button type="button" class="r35-btn r35-btn-primary" data-mob-action="refresh-orders">Kiểm tra &amp; Đồng bộ đơn mới</button>' +
        '</div>';
      return;
    }

    if (filteredOrders.length === 0) {
      var activeChannel = getActiveChannelFilter();
      var extraTikTokBtn = activeChannel === 'tiktok'
        ? '<button type="button" class="r35-btn" data-mob-action="sync-tiktok-orders"' + (mobileState.tiktokSyncInFlight ? ' disabled' : '') + '>' +
            (mobileState.tiktokSyncInFlight ? 'Đang đồng bộ TikTok...' : 'Đồng bộ đơn TikTok') +
          '</button>'
        : '';
      listEl.innerHTML =
        errBannerHtml +
        '<div class="shv-ord-state-card">' +
          '<div class="shv-ord-state-icon"></div>' +
          '<div class="shv-ord-state-title">Không có đơn hàng nào phù hợp bộ lọc</div>' +
          '<div class="shv-ord-state-sub">Hãy chuyển sang tab "Tất cả" hoặc xóa bộ lọc để xem toàn bộ danh sách.</div>' +
          '<div class="shv-ord-state-btns">' +
            '<button type="button" class="r35-btn r35-btn-primary" data-mob-action="show-all-orders">Xem tất cả đơn</button>' +
            extraTikTokBtn +
            '<button type="button" class="r35-btn" data-mob-action="reset-filters">Đặt lại lọc</button>' +
          '</div>' +
        '</div>';
      return;
    }

    var enhMob = window.OmiHubOrderRowEnhancements;
    var whMap = (enhMob && typeof enhMob.buildWarehouseProductMap === 'function') ? enhMob.buildWarehouseProductMap() : null;
    listEl.innerHTML = errBannerHtml + filteredOrders.map(function (o) {
      return renderOrderCard(o, shopMap, checkedSet, whMap);
    }).join('');
  }

  function renderSheets() {
    var host = byId('shv-ord-mob-sheets');
    if (!host) return;
    var pApi = periodApi();
    var pState = pApi && typeof pApi.getPaginationState === 'function' ? pApi.getPaginationState() : { scope: 'current_month', month: '' };
    var summary = pApi && typeof pApi.getSummary === 'function' ? pApi.getSummary() : null;
    var adv = getAdvancedFilters();
    var shops = (window.__OMIHUB_LIVE_STATE__ && Array.isArray(window.__OMIHUB_LIVE_STATE__.shops)) ? window.__OMIHUB_LIVE_STATE__.shops : [];
    var selShop = getSelectedShopId();
    var instantOn = isInstantFilterActive();

    var shopOpts = ['<option value="all">Tất cả gian hàng</option>'];
    shops.forEach(function (s) {
      var sid = String((s && (s.shop_id != null ? s.shop_id : s.shopId)) || '').trim();
      if (!sid) return;
      var sname = String((s && (s.shop_name || s.name)) || sid);
      var ch = s && s.channel ? (' (' + String(s.channel).toUpperCase() + ')') : '';
      shopOpts.push('<option value="' + esc(sid) + '"' + (selShop === sid ? ' selected' : '') + '>' + esc(sname + ch) + '</option>');
    });

    var periodChoices = [
      { key: 'current_month', label: 'Tháng hiện tại' + (summary && summary.currentMonth ? ' (' + summary.currentMonth + ')' : ''), cnt: summary ? summary.currentMonthOrders : null },
      { key: 'history', label: 'Lịch sử đơn hàng', cnt: summary ? summary.historyOrders : null },
      { key: 'old_pending', label: 'Đơn cũ chờ xử lý', cnt: summary ? summary.oldPendingCount : null },
      { key: 'old_complaints', label: 'Đơn cũ khiếu nại', cnt: summary ? summary.oldComplaintsCount : null },
    ];

    var filterSheetHtml =
      '<div id="' + FILTER_SHEET_ID + '" class="shv-fin-sheet-backdrop shv-ord-sheet-backdrop' + (mobileState.filterSheetOpen ? ' is-open' : '') + '" aria-hidden="' + (mobileState.filterSheetOpen ? 'false' : 'true') + '" data-mob-action="backdrop-close-filter">' +
        '<div class="shv-fin-sheet-panel">' +
          '<div class="shv-fin-sheet-head">' +
            '<strong>Kỳ đơn hàng &amp; Bộ lọc</strong>' +
            '<button type="button" class="r35-btn r35-btn-sm" data-mob-action="close-filter-sheet">Đóng</button>' +
          '</div>' +
          '<div class="shv-fin-sheet-body">' +
            '<div class="shv-ord-sheet-sec-title">Kỳ hiển thị đơn hàng</div>' +
            '<div class="shv-ord-period-grid">' +
              periodChoices.map(function (pc) {
                var activeCls = pState.scope === pc.key ? ' r35-btn-primary' : '';
                var cntHtml = pc.cnt !== null && pc.cnt !== undefined ? (' <span>(' + esc(pc.cnt) + ')</span>') : '';
                return '<button type="button" class="r35-btn r35-btn-sm shv-ord-period-opt' + activeCls + '" data-mob-action="select-period" data-period-scope="' + esc(pc.key) + '">' + esc(pc.label) + cntHtml + '</button>';
              }).join('') +
            '</div>' +
            '<div class="r35-form-group" style="margin-top:10px;">' +
              '<label class="r35-label" for="shv-ord-mob-month-input">Hoặc chọn tháng cụ thể:</label>' +
              '<input type="month" id="shv-ord-mob-month-input" class="r35-input" value="' + esc(pState.scope === 'month' ? (pState.month || '') : '') + '" />' +
            '</div>' +
            '<div class="shv-ord-sheet-sec-title" style="margin-top:12px;">Lọc chi tiết</div>' +
            '<div class="r35-form-group">' +
              '<label class="r35-label" for="shv-ord-mob-shop-sel">Gian hàng (Shop)</label>' +
              '<select id="shv-ord-mob-shop-sel" class="r35-select">' + shopOpts.join('') + '</select>' +
            '</div>' +
            '<div class="r35-form-group">' +
              '<label class="r35-label" for="shv-ord-mob-ch-sel">Sàn TMĐT</label>' +
              '<select id="shv-ord-mob-ch-sel" class="r35-select">' +
                '<option value="all"' + (adv.channel === 'all' ? ' selected' : '') + '>Tất cả sàn TMĐT</option>' +
                '<option value="shopee"' + (adv.channel === 'shopee' ? ' selected' : '') + '>Shopee</option>' +
                '<option value="lazada"' + (adv.channel === 'lazada' ? ' selected' : '') + '>Lazada</option>' +
                '<option value="tiktok"' + (adv.channel === 'tiktok' ? ' selected' : '') + '>TikTok Shop</option>' +
              '</select>' +
            '</div>' +
            '<div class="r35-form-group">' +
              '<label class="r35-label" for="shv-ord-mob-carrier-sel">Đơn vị vận chuyển</label>' +
              '<select id="shv-ord-mob-carrier-sel" class="r35-select">' +
                '<option value="all"' + (adv.carrier === 'all' ? ' selected' : '') + '>Tất cả ĐVVC</option>' +
                '<option value="spx"' + (adv.carrier === 'spx' ? ' selected' : '') + '>SPX</option>' +
                '<option value="ghn"' + (adv.carrier === 'ghn' ? ' selected' : '') + '>GHN</option>' +
                '<option value="ghtk"' + (adv.carrier === 'ghtk' ? ' selected' : '') + '>GHTK</option>' +
                '<option value="j&t"' + (adv.carrier === 'j&t' ? ' selected' : '') + '>J&amp;T</option>' +
                '<option value="lex"' + (adv.carrier === 'lex' ? ' selected' : '') + '>LEX</option>' +
                '<option value="viettel"' + (adv.carrier === 'viettel' ? ' selected' : '') + '>Viettel</option>' +
                '<option value="hỏa tốc"' + (adv.carrier === 'hỏa tốc' ? ' selected' : '') + '>Hỏa tốc</option>' +
              '</select>' +
            '</div>' +
            '<div class="r35-form-group">' +
              '<label class="r35-label" for="shv-ord-mob-video-sel">Video đóng gói</label>' +
              '<select id="shv-ord-mob-video-sel" class="r35-select">' +
                '<option value="all"' + (adv.videoStatus === 'all' ? ' selected' : '') + '>Tất cả</option>' +
                '<option value="has-video"' + (adv.videoStatus === 'has-video' ? ' selected' : '') + '>Đã có video đóng gói</option>' +
                '<option value="no-video"' + (adv.videoStatus === 'no-video' ? ' selected' : '') + '>Chưa có video đóng gói</option>' +
              '</select>' +
            '</div>' +
            '<div class="r35-form-group">' +
              '<label class="r35-label" for="shv-ord-mob-qty-sel">Số lượng mặt hàng</label>' +
              '<select id="shv-ord-mob-qty-sel" class="r35-select">' +
                '<option value="all"' + ((adv.itemQtyScope || 'all') === 'all' ? ' selected' : '') + '>Tất cả</option>' +
                '<option value="single"' + (adv.itemQtyScope === 'single' ? ' selected' : '') + '>Đơn 1 món</option>' +
                '<option value="multi"' + (adv.itemQtyScope === 'multi' ? ' selected' : '') + '>Đơn từ 2 món trở lên</option>' +
              '</select>' +
            '</div>' +
            '<div class="r35-form-group">' +
              '<label class="r35-label" for="shv-ord-mob-deadline-sel">Hạn giao hàng</label>' +
              '<select id="shv-ord-mob-deadline-sel" class="r35-select">' +
                '<option value="all"' + ((adv.deadlineScope || 'all') === 'all' ? ' selected' : '') + '>Tất cả hạn giao</option>' +
                '<option value="overdue"' + (adv.deadlineScope === 'overdue' ? ' selected' : '') + '>Đã quá hạn giao</option>' +
                '<option value="due_6h"' + (adv.deadlineScope === 'due_6h' ? ' selected' : '') + '>Sắp hạn (&le; 6 giờ)</option>' +
                '<option value="due_today"' + (adv.deadlineScope === 'due_today' ? ' selected' : '') + '>Hạn trong hôm nay</option>' +
                '<option value="has_deadline"' + (adv.deadlineScope === 'has_deadline' ? ' selected' : '') + '>Có hạn giao sàn</option>' +
              '</select>' +
            '</div>' +
            '<div class="r35-form-group">' +
              '<label class="r35-label" for="shv-ord-mob-hour-sel">Khung giờ phát sinh</label>' +
              '<select id="shv-ord-mob-hour-sel" class="r35-select">' +
                '<option value="all"' + ((adv.hourSlot || 'all') === 'all' ? ' selected' : '') + '>Cả ngày</option>' +
                '<option value="00_12"' + (adv.hourSlot === '00_12' ? ' selected' : '') + '>00:00 – 11:59 (Sáng)</option>' +
                '<option value="12_18"' + (adv.hourSlot === '12_18' ? ' selected' : '') + '>12:00 – 17:59 (Chiều)</option>' +
                '<option value="00_18"' + (adv.hourSlot === '00_18' ? ' selected' : '') + '>00:00 – 17:59</option>' +
                '<option value="18_24"' + (adv.hourSlot === '18_24' ? ' selected' : '') + '>18:00 – 23:59 (Tối)</option>' +
              '</select>' +
            '</div>' +
            '<div class="r35-form-group">' +
              '<label class="r35-label" for="shv-ord-mob-sku-input">Lọc theo mã SKU / Tên SP</label>' +
              '<input type="text" id="shv-ord-mob-sku-input" class="r35-input" value="' + esc(adv.skuFilter || '') + '" placeholder="Nhập mã SKU hoặc tên SP..." />' +
            '</div>' +
            '<div class="r35-form-group">' +
              '<label class="r35-label" for="shv-ord-mob-shiptype-sel">Loại vận chuyển</label>' +
              '<select id="shv-ord-mob-shiptype-sel" class="r35-select">' +
                '<option value="all"' + ((adv.shippingType || 'all') === 'all' ? ' selected' : '') + '>Tất cả</option>' +
                '<option value="express"' + (adv.shippingType === 'express' ? ' selected' : '') + '>Hỏa tốc</option>' +
                '<option value="fast24h"' + (adv.shippingType === 'fast24h' ? ' selected' : '') + '>Giao nhanh 24h</option>' +
                '<option value="standard"' + (adv.shippingType === 'standard' ? ' selected' : '') + '>Đơn thường</option>' +
              '</select>' +
            '</div>' +
            '<div class="r35-form-group">' +
              '<label class="r35-label" for="shv-ord-mob-printstate-sel">Trạng thái in đơn</label>' +
              '<select id="shv-ord-mob-printstate-sel" class="r35-select">' +
                '<option value="all"' + ((adv.printState || 'all') === 'all' ? ' selected' : '') + '>Tất cả</option>' +
                '<option value="unprinted"' + (adv.printState === 'unprinted' ? ' selected' : '') + '>Chưa in phiếu</option>' +
                '<option value="printed"' + (adv.printState === 'printed' ? ' selected' : '') + '>Đã in phiếu</option>' +
              '</select>' +
            '</div>' +
            '<div class="r35-form-group">' +
              '<label class="r35-label" for="shv-ord-mob-datepreset-sel">Ngày phát sinh đơn</label>' +
              '<select id="shv-ord-mob-datepreset-sel" class="r35-select">' +
                '<option value="all"' + ((adv.createdDatePreset || 'all') === 'all' ? ' selected' : '') + '>Tất cả trong kỳ</option>' +
                '<option value="today"' + (adv.createdDatePreset === 'today' ? ' selected' : '') + '>Hôm nay</option>' +
                '<option value="yesterday"' + (adv.createdDatePreset === 'yesterday' ? ' selected' : '') + '>Hôm qua</option>' +
                '<option value="last7d"' + (adv.createdDatePreset === 'last7d' ? ' selected' : '') + '>7 ngày gần đây</option>' +
              '</select>' +
            '</div>' +
            '<div class="r35-form-group">' +
              '<label class="r35-label" for="shv-ord-mob-sort-sel">Sắp xếp đơn hàng</label>' +
              '<select id="shv-ord-mob-sort-sel" class="r35-select">' +
                '<option value="newest"' + ((adv.sortOrder || 'newest') === 'newest' ? ' selected' : '') + '>Mới nhất trước</option>' +
                '<option value="oldest"' + (adv.sortOrder === 'oldest' ? ' selected' : '') + '>Cũ nhất trước</option>' +
                '<option value="deadline_asc"' + (adv.sortOrder === 'deadline_asc' ? ' selected' : '') + '>Hạn giao gấp nhất trước</option>' +
                '<option value="amount_desc"' + (adv.sortOrder === 'amount_desc' ? ' selected' : '') + '>Giá trị đơn cao nhất</option>' +
              '</select>' +
            '</div>' +
            '<label class="shv-ord-sheet-check">' +
              '<input type="checkbox" id="shv-ord-mob-instant-cb"' + (instantOn ? ' checked' : '') + ' />' +
              '<span>Chỉ hiển thị đơn HỎA TỐC</span>' +
            '</label>' +
            '<div class="shv-ord-sheet-footer">' +
              '<button type="button" class="r35-btn" data-mob-action="reset-filters-sheet">Đặt lại</button>' +
              '<button type="button" class="r35-btn r35-btn-primary" data-mob-action="apply-filters-sheet">Áp dụng bộ lọc</button>' +
            '</div>' +
          '</div>' +
        '</div>' +
      '</div>';

    var actionsSheetHtml =
      '<div id="' + ACTIONS_SHEET_ID + '" class="shv-fin-sheet-backdrop shv-ord-sheet-backdrop' + (mobileState.actionsSheetOpen ? ' is-open' : '') + '" aria-hidden="' + (mobileState.actionsSheetOpen ? 'false' : 'true') + '" data-mob-action="backdrop-close-actions">' +
        '<div class="shv-fin-sheet-panel">' +
          '<div class="shv-fin-sheet-head">' +
            '<strong>Thao tác xử lý đơn hàng</strong>' +
            '<button type="button" class="r35-btn r35-btn-sm" data-mob-action="close-actions-sheet">Đóng</button>' +
          '</div>' +
          '<div class="shv-fin-sheet-body shv-fin-sheet-actions">' +
            '<button type="button" class="r35-btn r35-btn-primary" data-mob-action="act-prepare-batch">Chuẩn bị hàng loạt</button>' +
            '<button type="button" class="r35-btn" data-mob-action="act-print-label">In phiếu sàn (A6)</button>' +
            '<button type="button" class="r35-btn" data-mob-action="open-print-history">Lịch sử in đơn</button>' +
            '<button type="button" class="r35-btn" data-mob-action="open-pick-lists">Nhặt hàng (Gom SKU)</button>' +
            '<button type="button" class="r35-btn" data-mob-action="open-handover-manifests">Phiếu bàn giao shipper</button>' +
            '<button type="button" class="r35-btn" data-mob-action="act-print-instant">In đơn hỏa tốc</button>' +
            '<button type="button" class="r35-btn" data-mob-action="act-view-items">Xem sản phẩm cần nhặt</button>' +
            '<button type="button" class="r35-btn" data-mob-action="act-assign-pick">Phân công nhặt hàng</button>' +
            '<button type="button" class="r35-btn" data-mob-action="act-batch-pack">Đóng gói hàng loạt</button>' +
            '<button type="button" class="r35-btn" data-mob-action="act-thermal-cfg">In tem QR mini</button>' +
            '<button type="button" class="r35-btn" data-mob-action="act-view-settings">Cài đặt hiển thị đơn</button>' +
            '<button type="button" class="r35-btn" data-mob-action="act-export-csv">Xuất Excel (CSV)</button>' +
            '<button type="button" class="r35-btn" data-mob-action="act-archive">Lưu trữ &gt;60 ngày</button>' +
            '<button type="button" class="r35-btn" data-mob-action="sync-tiktok-orders"' + (mobileState.tiktokSyncInFlight ? ' disabled' : '') + '>' + (mobileState.tiktokSyncInFlight ? 'Đang đồng bộ TikTok...' : 'Đồng bộ đơn TikTok') + '</button>' +
            '<button type="button" class="r35-btn" data-mob-action="refresh-orders">Đồng bộ đơn mới</button>' +
          '</div>' +
        '</div>' +
      '</div>';

    host.innerHTML = filterSheetHtml + actionsSheetHtml;
  }

  function sync() {
    if (window.OmiHubReturnsManager && typeof window.OmiHubReturnsManager.isReturnsWorkspaceOpen === 'function' && window.OmiHubReturnsManager.isReturnsWorkspaceOpen()) {
      return;
    }
    if (window.OmiHubPrintManager && typeof window.OmiHubPrintManager.isPrintHistoryOpen === 'function' && window.OmiHubPrintManager.isPrintHistoryOpen()) {
      return;
    }
    if (window.OmiHubWarehouseOps && typeof window.OmiHubWarehouseOps.isWarehouseWorkspaceOpen === 'function' && window.OmiHubWarehouseOps.isWarehouseWorkspaceOpen()) {
      return;
    }
    if (window.OmiHubOrderRouter && typeof window.OmiHubOrderRouter.getActiveSurface === 'function') {
      if (window.OmiHubOrderRouter.getActiveSurface() !== 'mobile') {
        var staleMobRoot = byId(ROOT_ID);
        if (staleMobRoot && typeof staleMobRoot.remove === 'function') staleMobRoot.remove();
        return;
      }
      if (window.OmiHubOrdersMobileWebApp && typeof window.OmiHubOrdersMobileWebApp.sync === 'function') {
        window.OmiHubOrdersMobileWebApp.sync();
        return;
      }
    }
    var root = ensureMountedRoot();
    if (!root) return;
    mobileState.authRequired = Boolean(byId('orders-auth-error-row'));
    var validOrders = getOrdersPool();
    var counts = computeStatusCounts(validOrders);
    var shopMap = buildShopMap();
    var checkedSet = getCheckedOrderSns();
    var filteredOrders = getFilteredOrders();

    syncTopBarAndSearch();
    syncChannelPills(validOrders);
    syncStatusPills(counts);
    syncSelectionBar(checkedSet);
    syncKpiBar(filteredOrders, shopMap);
    renderCards(filteredOrders, validOrders.length, shopMap, checkedSet);
    syncLoadMoreFooter();
  }

  function renderAuthNotice() {
    if (window.OmiHubOrderRouter && window.OmiHubOrderRouter.getActiveSurface && window.OmiHubOrderRouter.getActiveSurface() === 'mobile' && window.OmiHubOrdersMobileWebApp && typeof window.OmiHubOrdersMobileWebApp.renderAuthNotice === 'function') {
      window.OmiHubOrdersMobileWebApp.renderAuthNotice();
      return;
    }
    mobileState.authRequired = true;
    var root = ensureMountedRoot();
    if (!root) return;
    syncTopBarAndSearch();
    renderCards([], 0, buildShopMap(), new Set());
  }

  function openFilterSheet() {
    ensureMountedRoot();
    mobileState.actionsSheetOpen = false;
    mobileState.filterSheetOpen = true;
    renderSheets();
  }

  function closeFilterSheet() {
    mobileState.filterSheetOpen = false;
    renderSheets();
  }

  function openActionsSheet() {
    ensureMountedRoot();
    mobileState.filterSheetOpen = false;
    mobileState.actionsSheetOpen = true;
    renderSheets();
  }

  function closeActionsSheet() {
    mobileState.actionsSheetOpen = false;
    renderSheets();
  }

  function selectMainTab(statusKey) {
    var view = byId('view-order-list');
    var targetBtn = null;
    if (view && typeof view.querySelectorAll === 'function') {
      var btns = view.querySelectorAll('.feature-tabs-bar .feature-tab-btn');
      Array.prototype.forEach.call(btns, function (b) {
        var oc = typeof b.getAttribute === 'function' ? String(b.getAttribute('onclick') || '') : '';
        if (oc.includes("'" + statusKey + "'")) targetBtn = b;
      });
    }
    if (targetBtn && typeof window.filterOrderMainTab === 'function') {
      window.filterOrderMainTab(targetBtn, statusKey);
      return;
    }
    window.currentOrderMainStatus = statusKey;
    if (typeof window.applyOrderFilters === 'function') {
      window.applyOrderFilters();
    } else {
      sync();
    }
  }

  function selectSubTab(subKey) {
    var subBar = byId('order-sub-tabs-bar');
    var targetBtn = null;
    if (subBar && typeof subBar.querySelectorAll === 'function') {
      var btns = subBar.querySelectorAll('.feature-tab-btn');
      Array.prototype.forEach.call(btns, function (b) {
        var oc = typeof b.getAttribute === 'function' ? String(b.getAttribute('onclick') || '') : '';
        if (oc.includes("'" + subKey + "'")) targetBtn = b;
      });
    }
    if (subKey === 'all') {
      if (subBar && typeof subBar.querySelectorAll === 'function') {
        Array.prototype.forEach.call(subBar.querySelectorAll('.feature-tab-btn'), function (b) {
          if (b.classList) b.classList.remove('active');
        });
      }
      window.currentOrderSubStatus = 'all';
      if (typeof window.applyOrderFilters === 'function') {
        window.applyOrderFilters();
      } else {
        sync();
      }
      return;
    }
    if (targetBtn && typeof window.filterOrderSubTab === 'function') {
      window.filterOrderSubTab(targetBtn, subKey);
      return;
    }
    window.currentOrderSubStatus = subKey;
    if (typeof window.renderOrderFulfillmentToolbar === 'function') {
      window.renderOrderFulfillmentToolbar(subKey);
    }
    if (typeof window.applyOrderFilters === 'function') {
      window.applyOrderFilters();
    } else {
      sync();
    }
  }

  function selectChannelFilter(nextChannel) {
    var cleanRaw = String(nextChannel || '').trim().toLowerCase();
    var clean = (cleanRaw === 'shopee' || cleanRaw === 'tiktok' || cleanRaw === 'lazada') ? cleanRaw : 'all';
    var selEl = byId('adv-filter-channel');
    if (selEl) selEl.value = clean;
    var core = coreApi();
    var adv = getAdvancedFilters();
    if (core && typeof core.setActiveAdvancedFilters === 'function') {
      core.setActiveAdvancedFilters(Object.assign({}, adv, {
        channel: clean,
        carrier: adv.carrier || 'all',
        videoStatus: adv.videoStatus || 'all',
      }));
    } else if (typeof window.applyOrderFilters === 'function') {
      window.applyOrderFilters();
    } else {
      sync();
    }
    if (clean !== 'all') {
      var currentMain = window.currentOrderMainStatus || 'cho-lay-hang';
      if (currentMain !== 'all' && getFilteredOrders().length === 0) {
        var hasChOrders = getOrdersPool().some(function (o) {
          return String((o && o.channel) || '').trim().toLowerCase() === clean;
        });
        if (hasChOrders) {
          selectMainTab('all');
        }
      }
    }
  }

  async function refreshOrdersAfterTikTokSync() {
    var pApi = periodApi();
    var pState = pApi && typeof pApi.getPaginationState === 'function' ? pApi.getPaginationState() : null;
    if (pApi && pState && pState.scope === 'current_month' && pState.loadedPage === 1 && typeof pApi.silentRefreshCurrentPeriod === 'function') {
      var res = await pApi.silentRefreshCurrentPeriod({ force: true });
      if (res && res.ok) return res;
    }
    if (pApi && typeof pApi.selectPeriod === 'function') {
      await pApi.selectPeriod((pState && pState.scope) || 'current_month', (pState && pState.month) || '');
      return { ok: true };
    }
    if (typeof window.hydrateFromLiveApi === 'function') {
      await window.hydrateFromLiveApi();
      return { ok: true };
    }
    sync();
    return { ok: true };
  }

  async function syncTikTokOrdersFromUi(triggerEl) {
    if (mobileState.tiktokSyncInFlight) {
      if (typeof window.showToast === 'function') {
        window.showToast('Đang đồng bộ đơn TikTok trên cầu nối PC...', 3000);
      }
      return { ok: false, error: 'IN_FLIGHT' };
    }
    var reqFn = reqApi();
    if (!reqFn) {
      if (typeof window.showToast === 'function') {
        window.showToast('Chưa có kết nối API để đồng bộ TikTok.', 4500);
      }
      return { ok: false, error: 'NO_REQUESTER' };
    }
    var shops = (window.__OMIHUB_LIVE_STATE__ && Array.isArray(window.__OMIHUB_LIVE_STATE__.shops))
      ? window.__OMIHUB_LIVE_STATE__.shops
      : [];
    var preferredShopId = getSelectedShopId();
    var ttShop =
      (preferredShopId && preferredShopId !== 'all'
        ? shops.find(function (s) {
            var sid = s ? String(s.shop_id != null ? s.shop_id : (s.shopId || s.id || '')).trim() : '';
            return sid === preferredShopId && String(s.channel || '').trim().toLowerCase() === 'tiktok';
          })
        : null) ||
      shops.find(function (s) {
        return s && String(s.channel || '').trim().toLowerCase() === 'tiktok';
      });
    var shopId = ttShop ? String(ttShop.shop_id != null ? ttShop.shop_id : (ttShop.shopId || ttShop.id || '')).trim() : '';
    if (!shopId) {
      if (typeof window.showToast === 'function') {
        window.showToast('Chưa có gian hàng TikTok Shop đang kết nối.', 4500);
      }
      return { ok: false, error: 'NO_TIKTOK_SHOP' };
    }

    var isDomBtn = Boolean(triggerEl && typeof triggerEl.tagName === 'string');
    var prevHtml = isDomBtn ? triggerEl.innerHTML : '';
    mobileState.tiktokSyncInFlight = true;
    if (isDomBtn) {
      triggerEl.disabled = true;
      triggerEl.innerHTML = 'Đang đồng bộ TikTok...';
    }
    sync();
    if (typeof window.showToast === 'function') {
      window.showToast('Đang gửi lệnh đồng bộ đơn TikTok tới cầu nối PC...', 4000);
    }

    try {
      var enqRes = await reqFn('POST', '/api/v1/channels/tiktok/bridge/commands', {
        body: {
          shopId: shopId,
          type: 'SYNC_ORDERS',
          requestedFrom: 'orders_ui',
          maxPages: 5,
          limit: 100,
        },
      });
      if (!enqRes || !enqRes.ok || !enqRes.json || !enqRes.json.data || !enqRes.json.data.command || !enqRes.json.data.command.id) {
        var enqErr = (enqRes && enqRes.json && enqRes.json.error && enqRes.json.error.message) || ('HTTP ' + (enqRes ? enqRes.status : 0));
        if (typeof window.showToast === 'function') {
          window.showToast('Không gửi được lệnh đồng bộ TikTok: ' + enqErr, 4500);
        }
        return { ok: false, error: enqErr };
      }

      var finalCmd = enqRes.json.data.command;
      var cmdId = finalCmd.id;
      for (var attempt = 0; attempt < 18; attempt++) {
        if (finalCmd && (finalCmd.status === 'COMPLETED' || finalCmd.status === 'FAILED' || finalCmd.status === 'REAUTH_REQUIRED' || finalCmd.status === 'EXPIRED')) {
          break;
        }
        await new Promise(function (resolve) {
          var timerFn = typeof window.setTimeout === 'function' ? window.setTimeout : setTimeout;
          timerFn(resolve, 2500);
        });
        var pollRes = await reqFn(
          'GET',
          '/api/v1/channels/tiktok/bridge/commands/' + encodeURIComponent(cmdId) + '?shopId=' + encodeURIComponent(shopId)
        );
        if (!pollRes) {
          if (typeof window.showToast === 'function') {
            window.showToast('Mất kết nối mạng khi kiểm tra trạng thái đồng bộ TikTok.', 4500);
          }
          return { ok: false, error: 'NETWORK_ERROR' };
        }
        var pollStatus = Number(pollRes.status || 0);
        if (pollStatus === 401 || pollStatus === 403 || pollStatus === 404 || pollStatus === 429 || pollStatus === 507) {
          var abortMsg = (pollRes.json && pollRes.json.error && pollRes.json.error.message) || ('HTTP ' + pollStatus);
          if (typeof window.showToast === 'function') {
            window.showToast('Dừng chờ đồng bộ TikTok: ' + abortMsg, 4500);
          }
          return { ok: false, error: abortMsg, httpStatus: pollStatus };
        }
        if (pollRes.ok && pollRes.json && pollRes.json.data && pollRes.json.data.command) {
          finalCmd = pollRes.json.data.command;
        }
      }

      if (finalCmd && finalCmd.status === 'COMPLETED') {
        await refreshOrdersAfterTikTokSync();
        var doneMsg = (finalCmd.result && finalCmd.result.message) || 'Đã đồng bộ đơn TikTok mới nhất.';
        if (typeof window.showToast === 'function') {
          window.showToast('' + doneMsg, 4500);
        }
        return { ok: true, command: finalCmd };
      }
      if (finalCmd && finalCmd.status === 'REAUTH_REQUIRED') {
        var reauthMsg = (finalCmd && finalCmd.errorMessage) || 'Phiên TikTok Seller Center trên PC cần đăng nhập lại hoặc xử lý CAPTCHA.';
        if (typeof window.showToast === 'function') {
          window.showToast('' + reauthMsg, 5500);
        }
        return { ok: false, error: reauthMsg, command: finalCmd };
      }
      var errMsg = (finalCmd && finalCmd.errorMessage) || 'Cầu nối PC chưa hoàn tất đồng bộ đơn TikTok trong thời gian chờ.';
      if (typeof window.showToast === 'function') {
        window.showToast('' + errMsg, 5000);
      }
      return { ok: false, error: errMsg, command: finalCmd };
    } catch (err) {
      var msg = (err && err.message) || String(err);
      if (typeof window.showToast === 'function') {
        window.showToast('Lỗi đồng bộ TikTok: ' + msg, 4500);
      }
      return { ok: false, error: msg };
    } finally {
      mobileState.tiktokSyncInFlight = false;
      if (isDomBtn && triggerEl.isConnected) {
        triggerEl.disabled = false;
        triggerEl.innerHTML = prevHtml || 'Đồng bộ TikTok';
      }
      sync();
    }
  }

  function setInstantChecked(nextVal) {
    var cb = byId('cb-filter-instant');
    if (cb) cb.checked = Boolean(nextVal);
    if (typeof window.toggleFilterInstant === 'function') {
      window.toggleFilterInstant(Boolean(nextVal));
    } else if (typeof window.applyOrderFilters === 'function') {
      window.applyOrderFilters();
    } else {
      sync();
    }
  }

  function clearSelection() {
    if (document && typeof document.querySelectorAll === 'function') {
      Array.prototype.forEach.call(document.querySelectorAll('.order-cb:checked'), function (cb) {
        cb.checked = false;
      });
    }
    if (typeof window.updateSelectedOrdersCount === 'function') {
      window.updateSelectedOrdersCount();
    }
    var core = coreApi();
    if (core && typeof core.syncSelectionScopeTransparency === 'function') {
      core.syncSelectionScopeTransparency();
    } else {
      sync();
    }
  }

  function resetAllFilters() {
    mobileState.shopId = 'all';
    var shopDom = byId('filter-shop-select');
    if (shopDom) shopDom.value = 'all';
    var cb = byId('cb-filter-instant');
    if (cb) cb.checked = false;
    var desktopSearch = byId('order-search-input');
    if (desktopSearch) desktopSearch.value = '';
    var mobSearch = byId('shv-ord-mob-search-input');
    if (mobSearch) mobSearch.value = '';
    var core = coreApi();
    if (core && typeof core.resetOrderAdvancedFilter === 'function') {
      core.resetOrderAdvancedFilter();
    } else if (typeof window.resetOrderAdvancedFilter === 'function') {
      window.resetOrderAdvancedFilter();
    } else if (typeof window.applyOrderFilters === 'function') {
      window.applyOrderFilters();
    } else {
      sync();
    }
  }

  function syncRowCheckbox(orderSn, checked) {
    if (!orderSn || !document || typeof document.querySelectorAll !== 'function') return;
    var rows = document.querySelectorAll('#orders-table-tbody .order-cb');
    Array.prototype.forEach.call(rows, function (cb) {
      var sn = (typeof cb.getAttribute === 'function' ? cb.getAttribute('data-ordersn') : null) ||
        (cb.closest && cb.closest('tr') && cb.closest('tr').getAttribute('data-ordersn'));
      if (sn === orderSn) {
        cb.checked = Boolean(checked);
      }
    });
    if (typeof window.updateSelectedOrdersCount === 'function') {
      window.updateSelectedOrdersCount();
    }
    var core = coreApi();
    if (core && typeof core.syncSelectionScopeTransparency === 'function') {
      core.syncSelectionScopeTransparency();
    } else {
      sync();
    }
  }

  function bindEvents(root) {
    if (!root || root.__shvOrdMobBound) return;
    root.__shvOrdMobBound = true;

    if (typeof root.addEventListener !== 'function') return;

    root.addEventListener('input', function (event) {
      var target = event && event.target;
      if (!target) return;
      if (target.id === 'shv-ord-mob-search-input') {
        var desktopSearch = byId('order-search-input');
        if (desktopSearch) desktopSearch.value = target.value;
        var clearBtn = byId('shv-ord-mob-search-clear');
        if (clearBtn) clearBtn.style.display = target.value ? 'inline-flex' : 'none';
        if (typeof window.filterOrderSearch === 'function') {
          window.filterOrderSearch(target.value);
        } else if (typeof window.applyOrderFilters === 'function') {
          window.applyOrderFilters();
        } else {
          sync();
        }
      }
    });

    root.addEventListener('change', function (event) {
      var target = event && event.target;
      if (!target) return;
      if (target.classList && target.classList.contains('shv-ord-mob-cb')) {
        var orderSn = typeof target.getAttribute === 'function' ? target.getAttribute('data-mob-ordersn') : '';
        syncRowCheckbox(orderSn, Boolean(target.checked));
        return;
      }
      if (target.id === 'shv-ord-mob-month-input' && target.value) {
        var pApi = periodApi();
        closeFilterSheet();
        if (pApi && typeof pApi.selectPeriod === 'function') {
          pApi.selectPeriod('month', target.value);
        }
      }
    });

    root.addEventListener('click', function (event) {
      var target = event && event.target;
      if (!target) return;

      if (target.classList && target.classList.contains('shv-ord-mob-cb')) {
        if (typeof event.stopPropagation === 'function') event.stopPropagation();
        return;
      }

      var actionEl = typeof target.closest === 'function' ? target.closest('[data-mob-action]') : null;
      if (actionEl) {
        var action = actionEl.getAttribute('data-mob-action');
        if (action === 'backdrop-close-filter' && target !== actionEl) return;
        if (action === 'backdrop-close-actions' && target !== actionEl) return;
        if (typeof event.stopPropagation === 'function') event.stopPropagation();

        var sn = actionEl.getAttribute('data-ordersn') || '';
        var core = coreApi();
        var pApi = periodApi();

        switch (action) {
          case 'open-filter-sheet':
            openFilterSheet();
            return;
          case 'close-filter-sheet':
          case 'backdrop-close-filter':
            closeFilterSheet();
            return;
          case 'open-actions-sheet':
            openActionsSheet();
            return;
          case 'close-actions-sheet':
          case 'backdrop-close-actions':
            closeActionsSheet();
            return;
          case 'toggle-instant':
            setInstantChecked(!isInstantFilterActive());
            return;
          case 'open-returns-workspace':
            if (window.OmiHubReturnsManager && typeof window.OmiHubReturnsManager.openReturnsWorkspace === 'function') {
              if (window.OmiHubReturnsManager.isReturnsWorkspaceOpen && window.OmiHubReturnsManager.isReturnsWorkspaceOpen()) {
                window.OmiHubReturnsManager.closeReturnsWorkspace();
              } else {
                window.OmiHubReturnsManager.openReturnsWorkspace();
              }
            }
            return;
          case 'open-print-history':
            closeActionsSheet();
            if (window.OmiHubPrintManager && typeof window.OmiHubPrintManager.openPrintHistoryWorkspace === 'function') {
              if (window.OmiHubPrintManager.isPrintHistoryOpen && window.OmiHubPrintManager.isPrintHistoryOpen()) {
                window.OmiHubPrintManager.closePrintHistoryWorkspace();
              } else {
                window.OmiHubPrintManager.openPrintHistoryWorkspace();
              }
            }
            return;
          case 'open-pick-lists':
            closeActionsSheet();
            if (window.OmiHubWarehouseOps && typeof window.OmiHubWarehouseOps.openWarehouseWorkspace === 'function') {
              window.OmiHubWarehouseOps.openWarehouseWorkspace('pick');
            }
            return;
          case 'open-handover-manifests':
            closeActionsSheet();
            if (window.OmiHubWarehouseOps && typeof window.OmiHubWarehouseOps.openWarehouseWorkspace === 'function') {
              window.OmiHubWarehouseOps.openWarehouseWorkspace('handover');
            }
            return;
          case 'view-label':
            if (sn && window.OmiHubPrintManager && typeof window.OmiHubPrintManager.previewOrderLabel === 'function') {
              window.OmiHubPrintManager.previewOrderLabel(sn, actionEl.getAttribute('data-shopid') || '');
            }
            return;
          case 'clear-search': {
            var mobSearch = byId('shv-ord-mob-search-input');
            var desktopSearch = byId('order-search-input');
            if (mobSearch) mobSearch.value = '';
            if (desktopSearch) desktopSearch.value = '';
            if (typeof window.filterOrderSearch === 'function') window.filterOrderSearch('');
            else if (typeof window.applyOrderFilters === 'function') window.applyOrderFilters();
            else sync();
            return;
          }
          case 'select-channel':
            selectChannelFilter(actionEl.getAttribute('data-channel') || 'all');
            return;
          case 'sync-tiktok-orders':
            closeActionsSheet();
            syncTikTokOrdersFromUi(actionEl);
            return;
          case 'select-main-tab':
            selectMainTab(actionEl.getAttribute('data-status') || 'all');
            return;
          case 'select-sub-tab':
            selectSubTab(actionEl.getAttribute('data-substatus') || 'all');
            return;
          case 'detail':
            if (sn && typeof window.viewOrderDetail === 'function') window.viewOrderDetail(sn);
            return;
          case 'note':
            if (sn && window.OmiHubOrderRowEnhancements && typeof window.OmiHubOrderRowEnhancements.openNoteModal === 'function') {
              window.OmiHubOrderRowEnhancements.openNoteModal(sn);
            }
            return;
          case 'prepare':
            if (sn && typeof window.singlePrepareOrder === 'function') window.singlePrepareOrder(sn, actionEl);
            return;
          case 'print':
            if (sn && typeof window.openSingleOrderPrint === 'function') window.openSingleOrderPrint(sn);
            return;
          case 'clear-selection':
            clearSelection();
            return;
          case 'bulk-view-items':
            if (typeof window.openModalViewItems === 'function') window.openModalViewItems();
            return;
          case 'bulk-prepare':
            if (typeof window.openModalPrepareOrders === 'function') window.openModalPrepareOrders();
            else if (typeof window.openModal === 'function') window.openModal('modal-prepare-orders');
            return;
          case 'bulk-print':
            if (typeof window.openModalPrintLabel === 'function') window.openModalPrintLabel();
            return;
          case 'reset-filters':
            resetAllFilters();
            return;
          case 'reset-filters-sheet':
            resetAllFilters();
            closeFilterSheet();
            return;
          case 'apply-filters-sheet': {
            var shopSel = byId('shv-ord-mob-shop-sel');
            var chSel = byId('shv-ord-mob-ch-sel');
            var crSel = byId('shv-ord-mob-carrier-sel');
            var vdSel = byId('shv-ord-mob-video-sel');
            var qtySel = byId('shv-ord-mob-qty-sel');
            var dlSel = byId('shv-ord-mob-deadline-sel');
            var hrSel = byId('shv-ord-mob-hour-sel');
            var skuInp = byId('shv-ord-mob-sku-input');
            var instCb = byId('shv-ord-mob-instant-cb');
            mobileState.shopId = shopSel ? (shopSel.value || 'all') : 'all';
            var deskShop = byId('filter-shop-select');
            if (deskShop) deskShop.value = mobileState.shopId;
            var deskInstant = byId('cb-filter-instant');
            if (deskInstant && instCb) deskInstant.checked = Boolean(instCb.checked);
            if (core && typeof core.setActiveAdvancedFilters === 'function') {
              var shipSel = byId('shv-ord-mob-shiptype-sel');
              var prnSel = byId('shv-ord-mob-printstate-sel');
              var dateSel = byId('shv-ord-mob-datepreset-sel');
              var sortSel = byId('shv-ord-mob-sort-sel');
              core.setActiveAdvancedFilters({
                channel: chSel ? chSel.value : 'all',
                carrier: crSel ? crSel.value : 'all',
                videoStatus: vdSel ? vdSel.value : 'all',
                itemQtyScope: qtySel ? qtySel.value : 'all',
                deadlineScope: dlSel ? dlSel.value : 'all',
                hourSlot: hrSel ? hrSel.value : 'all',
                skuFilter: skuInp ? String(skuInp.value || '').trim() : '',
                shippingType: shipSel ? shipSel.value : 'all',
                printState: prnSel ? prnSel.value : 'all',
                createdDatePreset: dateSel ? dateSel.value : 'all',
                sortOrder: sortSel ? sortSel.value : 'newest',
              });
            } else {
              sync();
            }
            closeFilterSheet();
            if (typeof window.showToast === 'function') {
              window.showToast('Đã áp dụng bộ lọc đơn hàng.');
            }
            return;
          }
          case 'select-period': {
            var sc = actionEl.getAttribute('data-period-scope') || 'current_month';
            closeFilterSheet();
            if (pApi && typeof pApi.selectPeriod === 'function') {
              pApi.selectPeriod(sc, '');
            }
            return;
          }
          case 'show-all-orders':
            resetAllFilters();
            selectMainTab('all');
            return;
          case 'refresh-orders':
            closeActionsSheet();
            if (typeof window.hydrateFromLiveApi === 'function') {
              window.hydrateFromLiveApi();
            }
            return;
          case 'retry-load-orders':
            if (typeof window.retryLoadOrdersFromError === 'function') {
              window.retryLoadOrdersFromError();
            } else if (pApi && typeof pApi.selectPeriod === 'function') {
              var retryPState = typeof pApi.getPaginationState === 'function' ? pApi.getPaginationState() : null;
              pApi.selectPeriod((retryPState && retryPState.scope) || 'current_month', (retryPState && retryPState.month) || '');
            } else if (typeof window.hydrateFromLiveApi === 'function') {
              window.hydrateFromLiveApi({ includeOrders: true });
            }
            return;
          case 'open-login':
            if (typeof window.openOmihubStaffLoginModal === 'function') {
              window.openOmihubStaffLoginModal();
            }
            return;
          case 'load-more':
            if (pApi && typeof pApi.loadNextPage === 'function') pApi.loadNextPage();
            return;
          case 'load-all':
            if (pApi && typeof pApi.ensureAllLoaded === 'function') {
              pApi.ensureAllLoaded({ maxPages: 25, reason: 'mobile_load_all' });
            }
            return;
          case 'act-prepare-batch':
            closeActionsSheet();
            if (typeof window.openModalPrepareOrders === 'function') window.openModalPrepareOrders();
            else if (typeof window.openModal === 'function') window.openModal('modal-prepare-orders');
            return;
          case 'act-print-label':
            closeActionsSheet();
            if (typeof window.openModalPrintLabel === 'function') window.openModalPrintLabel();
            return;
          case 'act-print-instant':
            closeActionsSheet();
            if (typeof window.printInstantOrders === 'function') window.printInstantOrders();
            return;
          case 'act-view-items':
            closeActionsSheet();
            if (typeof window.openModalViewItems === 'function') window.openModalViewItems();
            return;
          case 'act-assign-pick':
            closeActionsSheet();
            if (typeof window.openModalAssignPick === 'function') window.openModalAssignPick();
            return;
          case 'act-batch-pack':
            closeActionsSheet();
            if (typeof window.openDrawerBatchPacking === 'function') window.openDrawerBatchPacking();
            return;
          case 'act-thermal-cfg':
            closeActionsSheet();
            if (typeof window.openModalThermalConfig === 'function') window.openModalThermalConfig();
            return;
          case 'act-view-settings':
            closeActionsSheet();
            if (typeof window.openModalOrderViewSettings === 'function') window.openModalOrderViewSettings();
            else if (window.OmiHubOrderRowEnhancements && typeof window.OmiHubOrderRowEnhancements.openViewSettingsModal === 'function') window.OmiHubOrderRowEnhancements.openViewSettingsModal();
            return;
          case 'act-export-csv':
            closeActionsSheet();
            if (typeof window.exportOrdersCsv === 'function') window.exportOrdersCsv();
            return;
          case 'act-archive': {
            closeActionsSheet();
            var archiveRes = pApi && typeof pApi.toggleArchivePanel === 'function' ? pApi.toggleArchivePanel() : null;
            var scrollArchiveIntoView = function () {
              var archPanel = byId('monthly-archive-panel');
              if (archPanel && (!archPanel.style || archPanel.style.display !== 'none') && typeof archPanel.scrollIntoView === 'function') {
                archPanel.scrollIntoView({ behavior: 'smooth', block: 'start' });
              }
            };
            if (archiveRes && typeof archiveRes.then === 'function') {
              archiveRes.then(scrollArchiveIntoView, function () {});
            } else {
              scrollArchiveIntoView();
            }
            return;
          }
          default:
            return;
        }
      }

      var card = typeof target.closest === 'function' ? target.closest('.shv-ord-card') : null;
      if (card && typeof window.viewOrderDetail === 'function') {
        var cardSn = card.getAttribute('data-ordersn') || '';
        if (cardSn) window.viewOrderDetail(cardSn);
      }
    });
  }

  function init() {
    ensureMountedRoot();
    sync();
    if (typeof window.addEventListener === 'function' && !window.__shvOrdMobResizeBound) {
      window.__shvOrdMobResizeBound = true;
      window.addEventListener('resize', function () {
        if (mobileState.resizeTimer) clearTimeout(mobileState.resizeTimer);
        mobileState.resizeTimer = setTimeout(function () {
          mobileState.resizeTimer = null;
          sync();
        }, 120);
      });
    }
  }

  window.OmiHubOrdersMobile = {
    init: init,
    mount: function (hostEl) {
      if (window.OmiHubOrdersMobileWebApp && typeof window.OmiHubOrdersMobileWebApp.mount === 'function') {
        return window.OmiHubOrdersMobileWebApp.mount(hostEl);
      }
      return ensureMountedRoot();
    },
    sync: sync,
    renderAuthNotice: renderAuthNotice,
    openFilterSheet: openFilterSheet,
    closeFilterSheet: closeFilterSheet,
    openActionsSheet: openActionsSheet,
    closeActionsSheet: closeActionsSheet,
    getFilteredOrders: getFilteredOrders,
    selectChannel: selectChannelFilter,
    syncTikTokOrders: syncTikTokOrdersFromUi,
    computeChannelCounts: computeChannelCounts,
    isMobileSurface: isMobileSurface,
  };

  if (document && document.readyState === 'loading' && typeof document.addEventListener === 'function') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})(typeof window !== 'undefined' ? window : globalThis, typeof document !== 'undefined' ? document : {});
