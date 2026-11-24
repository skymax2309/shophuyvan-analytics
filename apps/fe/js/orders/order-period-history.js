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
  };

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

  function getLoadedOrders() {
    return window.__OMIHUB_LIVE_STATE__ && Array.isArray(window.__OMIHUB_LIVE_STATE__.orders)
      ? window.__OMIHUB_LIVE_STATE__.orders
      : [];
  }

  function getActiveQuery() {
    var query = {
      scope: activeState.scope,
      page: INITIAL_AUTO_PAGES,
      limit: activeState.limit || DEFAULT_LIMIT,
      cache_total: '1',
    };
    if (activeState.scope === 'month' && activeState.month) {
      query.month = activeState.month;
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
    };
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
        '<button type="button" class="period-btn" id="btn-period-load-more">⬇️ Tải thêm 200 đơn</button>' +
        '<button type="button" class="period-btn" id="btn-period-load-all">📚 Tải toàn bộ</button>' +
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
            window.showToast('ℹ️ Đã tải tối đa ' + MAX_LAZY_LOAD_ALL_PAGES + ' trang (' + getLoadedOrders().length + ' đơn). Bấm "Tải thêm" để tải tiếp.');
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

    if (!hasMorePages()) {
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
        ? '⏳ Đang tải thêm...'
        : '⬇️ Tải thêm ' + nextBatch + ' đơn';
    }

    var btnAll = document.getElementById('btn-period-load-all');
    if (btnAll) {
      btnAll.disabled = isBusy;
      var ratio = hasKnownTotal ? (loadedCount + '/' + totalServer) : (loadedCount + '+');
      btnAll.textContent = activeState.ensureAllPromise
        ? '⏳ Đang tải toàn bộ (' + ratio + ')...'
        : '📚 Tải toàn bộ (' + ratio + ')';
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
              '📅 <span id="label-period-current-month">Tháng hiện tại</span> <span class="period-badge" id="badge-current-month-count">0</span>' +
            '</button>' +
            '<label style="display:inline-flex; align-items:center; gap:6px; font-size:12px; color:#475569; font-weight:600;">' +
              '<span>Chọn tháng:</span>' +
              '<input type="month" class="period-month-picker" id="order-period-month-picker" aria-label="Chọn tháng đơn hàng" />' +
            '</label>' +
            '<button type="button" class="period-btn" id="btn-period-history" data-period-scope="history">' +
              '🗂️ Lịch sử đơn hàng <span class="period-badge" id="badge-history-count">0</span>' +
            '</button>' +
            '<button type="button" class="period-btn warn-queue" id="btn-period-old-pending" data-period-scope="old_pending">' +
              '⏳ Đơn cũ chờ xử lý <span class="period-badge" id="badge-old-pending-count">0</span>' +
            '</button>' +
            '<button type="button" class="period-btn danger-queue" id="btn-period-old-complaints" data-period-scope="old_complaints">' +
              '⚠️ Đơn cũ khiếu nại <span class="period-badge" id="badge-old-complaints-count">0</span>' +
            '</button>' +
          '</div>' +
          '<button type="button" class="btn btn-outline" id="btn-toggle-monthly-archive" style="font-size:12px;">📦 Lưu trữ >60 ngày</button>' +
        '</div>' +
        '<div class="period-active-summary">' +
          '<span id="order-period-active-label">Mặc định hiển thị đơn hàng theo tháng hiện tại (giờ Việt Nam UTC+7).</span>' +
          '<span style="font-size:11px; color:#64748b;">Đơn hoàn tất &gt; 60 ngày có thể đóng gói lưu trữ định kỳ mà không xóa dữ liệu D1.</span>' +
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
          '<div style="font-weight:700; font-size:14px; color:#0f172a;">📦 Lưu Trữ Định Kỳ Hằng Tháng (Đơn Hoàn Tất &gt; 60 Ngày)</div>' +
          '<div style="font-size:12px; color:#64748b; margin-top:2px;">Mã hóa AES-256-GCM di động trên mọi máy, lưu R2 và kiểm tra giải mã phục hồi tức thì (không chạy cron 10 phút, 0 bản ghi D1 bị xóa).</div>' +
        '</div>' +
        '<button type="button" class="btn btn-secondary" id="btn-refresh-archive-batches">🔄 Tải lại danh sách lô</button>' +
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
        '<button type="button" class="btn btn-primary" id="btn-run-monthly-archive">🔒 Chạy Lưu Trữ Tháng</button>' +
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
        if (typeof window.renderOrdersAuthNotice === 'function') {
          window.renderOrdersAuthNotice();
        }
        return;
      }
      if (!res.ok || !res.json || !Array.isArray(res.json.data)) {
        if (typeof window.showToast === 'function') {
          window.showToast('❌ Không tải được danh sách đơn: ' + extractErr(res, 'HTTP ' + res.status));
        }
        return;
      }

      var orders = mergeOrdersByKey([], [res.json.data]);
      if (!window.__OMIHUB_LIVE_STATE__) window.__OMIHUB_LIVE_STATE__ = {};
      window.__OMIHUB_LIVE_STATE__.orders = orders;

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
      await refreshSummary();
    } finally {
      if (activeState.requestSeq === reqSeq) {
        activeState.loading = false;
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
            window.showToast('❌ Không tải thêm được đơn hàng: ' + extractErr(res, 'HTTP ' + res.status));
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
          window.showToast('❌ Lỗi tải thêm đơn hàng: ' + (err && err.message ? err.message : 'Unknown error'));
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
    listEl.textContent = '⏳ Đang tải lịch sử các lô lưu trữ 60 ngày...';

    try {
      var res = await reqFn('GET', '/api/v1/ops/archive/batches');
      if (!res.ok || !res.json) {
        listEl.innerHTML = '<div style="color:#b91c1c;">❌ ' + esc(extractErr(res, 'Chỉ ADMIN mới xem được các lô lưu trữ.')) + '</div>';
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
              'R2 Key: <code>' + esc(b.r2_archive_key || '—') + '</code> • ' +
              'Phục hồi R2: <strong>' + (b.restore_verified_at ? 'ĐÃ XÁC MINH SHA-256' : 'CHƯA XÁC MINH') + '</strong> • ' +
              'Bỏ qua (chờ/khiếu nại): <strong>' + Number(b.skipped_pending_count || 0) + '/' + Number(b.skipped_complaint_count || 0) + '</strong> • ' +
              '<strong>0 bản ghi D1 bị xóa</strong>' +
            '</div>' +
          '</div>'
        );
      }).join('');
    } catch (err) {
      listEl.textContent = '❌ Lỗi tải danh sách lưu trữ: ' + (err && err.message ? err.message : 'Unknown error');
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
        resultEl.textContent = '⚠️ Mật khẩu mã hóa di động phải dài tối thiểu 12 ký tự.';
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
          resultEl.textContent = '❌ ' + extractErr(res, 'Chạy lưu trữ thất bại.');
        }
        return;
      }

      var r = res.json.data;
      if (resultEl) {
        resultEl.style.color = '#047857';
        resultEl.innerHTML =
          '✅ Đã đóng gói lô <code>' + esc(r.batchId) + '</code> (kỳ <strong>' + esc(r.periodKey) + '</strong>): ' +
          '<strong>' + Number(r.orderCount || 0) + '</strong> đơn > 60 ngày, giải mã kiểm tra R2 <strong>PASS</strong>, trạng thái Drive: <strong>' + esc(r.status) + '</strong>, ' +
          '<strong>0 đơn bị xóa khỏi D1</strong>.';
      }
      await loadArchiveBatches();
    } catch (err) {
      if (resultEl) {
        resultEl.style.color = '#b91c1c';
        resultEl.textContent = '❌ Lỗi lưu trữ: ' + (err && err.message ? err.message : 'Unknown error');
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

  window.OmiHubOrderPeriodHistory = {
    init: ensureToolbarMounted,
    getActiveQuery: getActiveQuery,
    selectPeriod: selectPeriod,
    refreshSummary: refreshSummary,
    loadArchiveBatches: loadArchiveBatches,
    hasMorePages: hasMorePages,
    loadNextPage: loadNextPage,
    ensureAllLoaded: ensureAllLoaded,
    getPaginationState: getPaginationState,
    invalidateSummaryCache: invalidateSummaryCache,
  };
})(window, document);
