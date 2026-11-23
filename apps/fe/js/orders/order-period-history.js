/**
 * OmiHub ERP — Server-Side VN Calendar Month, History, Exception Queues & Monthly 60-Day Archive UI (R39 P1 + P2)
 */
(function (window, document) {
  'use strict';

  var MAX_AUTO_PAGES = 5;

  var activeState = {
    scope: 'current_month',
    month: '',
    loading: false,
    summary: null,
    expandingKey: '',
    requestSeq: 0,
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

  function getActiveQuery() {
    var query = { scope: activeState.scope, page: 1, limit: 200 };
    if (activeState.scope === 'month' && activeState.month) {
      query.month = activeState.month;
    }
    return query;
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
    (Array.isArray(extraLists) ? extraLists : []).forEach(function (lst) {
      (Array.isArray(lst) ? lst : []).forEach(pushOrder);
    });
    return merged;
  }

  async function fetchRemainingPeriodPages(reqFn, baseQuery, firstData, pagination) {
    var items = Array.isArray(firstData) ? firstData.slice() : [];
    var totalPages = Number(pagination && pagination.totalPages ? pagination.totalPages : 1);
    var total = Number(pagination && pagination.total != null ? pagination.total : items.length);
    if (!reqFn || totalPages <= 1 || items.length >= Math.min(total, MAX_AUTO_PAGES * Number(baseQuery.limit || 200))) {
      return items;
    }
    var targetPages = Math.min(totalPages, MAX_AUTO_PAGES);
    var pagePromises = [];
    for (var p = 2; p <= targetPages; p++) {
      var q = Object.assign({}, baseQuery, { page: p });
      pagePromises.push(reqFn('GET', '/api/v1/orders', { query: q }).catch(function () { return null; }));
    }
    var pageResults = await Promise.all(pagePromises);
    var extras = [];
    pageResults.forEach(function (res) {
      if (res && res.ok && res.json && Array.isArray(res.json.data)) {
        extras.push(res.json.data);
      }
    });
    return mergeOrdersByKey(items, extras);
  }

  function ensureToolbarMounted() {
    var orderView = document.getElementById('view-order-list');
    if (!orderView) return null;

    var existingToolbar = document.getElementById('order-period-toolbar');
    if (!existingToolbar) {
      var anchor = orderView.querySelector('.feature-tabs-bar');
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
    return document.getElementById('order-period-toolbar');
  }

  function ensureArchivePanelMounted(orderView) {
    if (document.getElementById('monthly-archive-panel')) return;
    var anchor = orderView.querySelector('.data-card');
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
    var allBtn = orderView.querySelector('.feature-tabs-bar button[onclick*="\'all\'"]');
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
    var countText = typeof totalCount === 'number' ? totalCount : orderCount;
    if (!periodMeta) {
      label.textContent = 'Đang hiển thị ' + countText + ' đơn hàng.';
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
    var loadedNum = Number(orderCount || 0);
    var totalNum = Number(countText || 0);
    var countSummary = (loadedNum > 0 && loadedNum < totalNum)
      ? 'Đang hiển thị <strong>' + loadedNum + '</strong> / Tổng server: <strong>' + totalNum + '</strong> đơn'
      : 'Tổng server: <strong>' + totalNum + '</strong> đơn';
    label.innerHTML =
      'Đang xem: <strong>' + esc(title) + '</strong> — ' + countSummary + ' (' + esc(periodMeta.timezone || 'Asia/Ho_Chi_Minh') + ')';
  }

  async function selectPeriod(scope, monthValue) {
    ensureToolbarMounted();
    var reqSeq = ++activeState.requestSeq;
    activeState.expandingKey = '';
    activeState.scope = scope || 'current_month';
    activeState.month = scope === 'month' ? String(monthValue || '').trim() : '';
    syncToolbarActiveButtons();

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

      var mergedOrders = await fetchRemainingPeriodPages(
        reqFn,
        baseQuery,
        res.json.data,
        res.json.meta && res.json.meta.pagination
      );
      if (activeState.requestSeq !== reqSeq) {
        return;
      }

      if (!window.__OMIHUB_LIVE_STATE__) window.__OMIHUB_LIVE_STATE__ = {};
      window.__OMIHUB_LIVE_STATE__.orders = mergedOrders;
      switchOrderStatusTabToAllForPeriodView();
      if (typeof window.renderOrdersTable === 'function') {
        window.renderOrdersTable(mergedOrders);
      }
      if (typeof window.updateOrderTabCounters === 'function') {
        window.updateOrderTabCounters(mergedOrders);
      }
      var total = res.json.meta && res.json.meta.pagination ? res.json.meta.pagination.total : mergedOrders.length;
      updateActivePeriodLabel(res.json.meta && res.json.meta.period, mergedOrders.length, total);
      await refreshSummary();
    } finally {
      if (activeState.requestSeq === reqSeq) {
        activeState.loading = false;
      }
    }
  }

  async function refreshSummary(ordersResponseMeta) {
    ensureToolbarMounted();
    var reqFn = requester();
    if (!reqFn) return null;

    if (ordersResponseMeta && ordersResponseMeta.period) {
      var liveOrders = window.__OMIHUB_LIVE_STATE__ && Array.isArray(window.__OMIHUB_LIVE_STATE__.orders)
        ? window.__OMIHUB_LIVE_STATE__.orders.length
        : 0;
      var total = ordersResponseMeta.pagination ? ordersResponseMeta.pagination.total : liveOrders;
      updateActivePeriodLabel(ordersResponseMeta.period, liveOrders, total);

      var totalPages = Number(ordersResponseMeta.pagination && ordersResponseMeta.pagination.totalPages ? ordersResponseMeta.pagination.totalPages : 1);
      var capTotal = Math.min(Number(total || 0), MAX_AUTO_PAGES * 200);
      var expandScope = ordersResponseMeta.period.scope || activeState.scope;
      var expandMonth = ordersResponseMeta.period.month || activeState.month || '';
      var expectedActiveMonth = expandScope === 'month' ? expandMonth : '';
      var expandKey = expandScope + '|' + expectedActiveMonth + '|' + total + '|' + liveOrders;

      if (totalPages > 1 && liveOrders > 0 && liveOrders < capTotal && activeState.expandingKey !== expandKey) {
        var startReqSeq = activeState.requestSeq;
        activeState.expandingKey = expandKey;
        var baseQuery = Object.assign(
          { scope: expandScope, page: 1, limit: Number(ordersResponseMeta.pagination.limit || 200) },
          expandScope === 'month' && expandMonth ? { month: expandMonth } : {}
        );
        fetchRemainingPeriodPages(reqFn, baseQuery, window.__OMIHUB_LIVE_STATE__.orders, ordersResponseMeta.pagination)
          .then(function (merged) {
            if (activeState.expandingKey !== expandKey || activeState.requestSeq !== startReqSeq) return;
            activeState.expandingKey = '';
            if (activeState.scope !== expandScope || activeState.month !== expectedActiveMonth) return;
            if (merged.length > (window.__OMIHUB_LIVE_STATE__?.orders?.length || 0)) {
              window.__OMIHUB_LIVE_STATE__.orders = merged;
              if (typeof window.renderOrdersTable === 'function') {
                window.renderOrdersTable(merged);
              }
              if (typeof window.updateOrderTabCounters === 'function') {
                window.updateOrderTabCounters(merged);
              }
              updateActivePeriodLabel(ordersResponseMeta.period, merged.length, total);
            }
          })
          .catch(function () {
            if (activeState.expandingKey === expandKey) activeState.expandingKey = '';
          });
      }
    }

    var token = (window.localStorage.getItem('omihub_staff_token') || '').trim();
    if (!token) return null;

    try {
      var res = await reqFn('GET', '/api/v1/orders/period-summary');
      if (!res.ok || !res.json || !res.json.data) return null;
      var s = res.json.data;
      activeState.summary = s;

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
      return s;
    } catch (_) {
      return null;
    }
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

  window.OmiHubOrderPeriodHistory = {
    init: ensureToolbarMounted,
    getActiveQuery: getActiveQuery,
    selectPeriod: selectPeriod,
    refreshSummary: refreshSummary,
    loadArchiveBatches: loadArchiveBatches,
  };
})(window, document);
