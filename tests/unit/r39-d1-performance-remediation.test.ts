import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import {
  buildOrderReadCacheScopePrefix,
  decodeOrderCursor,
  encodeOrderCursor,
  getCachedOrderCount,
  getCachedOrderPeriodSummary,
  getOrderReadCacheMutationEpoch,
  invalidateOrderReadCache,
  ORDER_READ_CACHE_MAX_ENTRIES,
  setCachedOrderCount,
  setCachedOrderPeriodSummary,
} from '../../services/app/src/modules/orders/order-read-cache.util.ts';
import {
  StaffAuthService,
  verifyActiveSession,
} from '../../services/app/src/modules/auth/staff-auth.service.ts';

function createFeDomStub() {
  const elements = new Map<string, any>();
  const listeners = new Map<string, Array<(ev?: any) => void>>();

  const makeEl = (id = '', tag = 'DIV') => {
    const attrs: Record<string, string> = {};
    const classSet = new Set<string>();
    const el: any = {
      id,
      tagName: tag.toUpperCase(),
      style: {},
      innerText: '',
      innerHTML: '',
      textContent: '',
      value: '',
      disabled: false,
      checked: false,
      parentNode: null,
      parentElement: { innerHTML: '' },
      children: [] as any[],
      setAttribute(k: string, v: string) {
        attrs[k] = String(v);
      },
      getAttribute(k: string) {
        return attrs[k] !== undefined ? attrs[k] : null;
      },
      appendChild(child: any) {
        child.parentNode = el;
        el.children.push(child);
        if (child.id) elements.set(child.id, child);
        return child;
      },
      insertBefore(child: any) {
        return el.appendChild(child);
      },
      querySelector() {
        return null;
      },
      querySelectorAll() {
        return [];
      },
      addEventListener() {},
      classList: {
        add: (c: string) => classSet.add(c),
        remove: (c: string) => classSet.delete(c),
        toggle: (c: string, force?: boolean) => (force ? classSet.add(c) : classSet.delete(c)),
        contains: (c: string) => classSet.has(c),
      },
      remove() {},
    };
    if (id) elements.set(id, el);
    return el;
  };

  for (const id of [
    'view-order-list',
    'orders-table-tbody',
    'order-tab-cnt-all',
    'order-tab-cnt-ready',
    'order-tab-cnt-shipping',
    'order-tab-cnt-delivered',
    'order-tab-cnt-completed',
    'order-tab-cnt-cancelled',
    'order-tab-cnt-return',
    'sub-cnt-unpaid',
    'sub-cnt-pending',
    'sub-cnt-processed',
    'sub-cnt-packed',
    'btn-sub-unpaid',
    'empty-orders-row',
    'filter-empty-orders-row',
    'selected-orders-count',
    'order-search-input',
  ]) {
    makeEl(id);
  }
  const viewOrderList = elements.get('view-order-list');
  const dataCard = makeEl('', 'DIV');
  viewOrderList.querySelector = (sel: string) => (sel === '.data-card' ? dataCard : null);

  const documentObj: any = {
    readyState: 'complete',
    visibilityState: 'visible',
    body: { appendChild: () => {} },
    getElementById: (id: string) => elements.get(id) || null,
    querySelector: (sel: string) => {
      const m = sel.match(/^#([a-zA-Z0-9_-]+)$/);
      return m ? elements.get(m[1]) || null : null;
    },
    querySelectorAll: () => [],
    createElement: (tag: string) => makeEl('', tag),
    addEventListener: (type: string, fn: (ev?: any) => void) => {
      const list = listeners.get(type) || [];
      list.push(fn);
      listeners.set(type, list);
    },
    dispatchEvent(type: string) {
      for (const fn of listeners.get(type) || []) fn({});
    },
  };

  return { documentObj, elements };
}

describe('R39 D1 Performance Remediation — Unit Suite', () => {
  it('TC-R39-PERF-U01: order cursor encode/decode validates fields, types, length, and rejects tampering', () => {
    const token = encodeOrderCursor({ m: 'updated_at', ts: 1795500000123, id: 'ord_tie_001' });
    assert.deepEqual(decodeOrderCursor(token), {
      m: 'updated_at',
      ts: 1795500000123,
      id: 'ord_tie_001',
    });

    const createdToken = encodeOrderCursor({ m: 'created_at', ts: 0, id: 'ord_0' });
    assert.deepEqual(decodeOrderCursor(createdToken), {
      m: 'created_at',
      ts: 0,
      id: 'ord_0',
    });

    assert.throws(() => decodeOrderCursor(''), /INVALID_ORDER_CURSOR/);
    assert.throws(() => decodeOrderCursor('not-valid-base64!@#'), /INVALID_ORDER_CURSOR/);
    assert.throws(() => decodeOrderCursor('a'.repeat(1200)), /INVALID_ORDER_CURSOR/);

    const badMode = Buffer.from(JSON.stringify({ m: 'total_amount', ts: 1, id: 'x' })).toString('base64url');
    assert.throws(() => decodeOrderCursor(badMode), /INVALID_ORDER_CURSOR/);

    const badExtraField = Buffer.from(
      JSON.stringify({ m: 'updated_at', ts: 1, id: 'x', extra: 1 })
    ).toString('base64url');
    assert.throws(() => decodeOrderCursor(badExtraField), /INVALID_ORDER_CURSOR/);

    const floatTs = Buffer.from(
      JSON.stringify({ m: 'updated_at', ts: 1.5, id: 'x' })
    ).toString('base64url');
    assert.throws(() => decodeOrderCursor(floatTs), /INVALID_ORDER_CURSOR/);

    const emptyId = Buffer.from(JSON.stringify({ m: 'updated_at', ts: 1, id: '   ' })).toString('base64url');
    assert.throws(() => decodeOrderCursor(emptyId), /INVALID_ORDER_CURSOR/);
  });

  it('TC-R39-PERF-U02: WeakMap read cache enforces tenant/role/RBAC scopes, fail-closed checks, TTL, FIFO 256 bound, DB isolation, and mutation epoch invalidation', () => {
    assert.equal(
      buildOrderReadCacheScopePrefix({ tenantId: 't1', role: 'operator', shopId: 's2', allowedShopIds: ['s1'] }),
      't:t1|r:OPERATOR|forbidden'
    );
    assert.equal(
      buildOrderReadCacheScopePrefix({ tenantId: 't1', role: 'operator', shopId: 's1', allowedShopIds: ['s1', 's2'] }),
      't:t1|r:OPERATOR|shop:s1'
    );
    assert.equal(
      buildOrderReadCacheScopePrefix({ tenantId: 't2', role: 'operator', shopId: 's1', allowedShopIds: ['s1', 's2'] }),
      't:t2|r:OPERATOR|shop:s1'
    );
    assert.equal(
      buildOrderReadCacheScopePrefix({ role: 'operator', allowedShopIds: ['s2', 's1', 's1'] }),
      't:default|r:OPERATOR|shops:s1,s2'
    );
    assert.equal(
      buildOrderReadCacheScopePrefix({ role: 'operator', allowedShopIds: [] }),
      't:default|r:OPERATOR|forbidden'
    );
    assert.equal(
      buildOrderReadCacheScopePrefix({ role: 'admin', allowedShopIds: ['*'] }),
      't:default|r:ADMIN|ADMIN_ALL'
    );
    assert.equal(buildOrderReadCacheScopePrefix({}), 't:default|r:UNSPECIFIED|ADMIN_ALL');

    const db1 = { id: 'db1' };
    const db2 = { id: 'db2' };
    const t0 = 1_795_500_000_000;

    setCachedOrderCount(db1, { shopId: 'shopA' }, 'shop:shopA|k1', 42, 15_000, undefined, t0);
    setCachedOrderCount(db1, { shopId: 'shopB' }, 'shop:shopB|k1', 99, 15_000, undefined, t0);
    setCachedOrderCount(db1, { allowedShopIds: ['shopA', 'shopC'] }, 'shops:shopA,shopC|k1', 55, 15_000, undefined, t0);
    setCachedOrderCount(db1, { allowedShopIds: ['*'] }, 'ADMIN_ALL|k1', 141, 15_000, undefined, t0);
    setCachedOrderPeriodSummary(
      db1,
      { shopId: 'shopA' },
      'shop:shopA|2026-11',
      {
        currentMonth: '2026-11',
        startMs: 1,
        endMs: 2,
        currentMonthOrders: 10,
        historyOrders: 20,
        oldPendingCount: 1,
        oldComplaintsCount: 0,
      },
      15_000,
      undefined,
      t0
    );

    assert.equal(getCachedOrderCount(db1, 'shop:shopA|k1', t0 + 1000), 42);
    assert.equal(getCachedOrderCount(db2, 'shop:shopA|k1', t0 + 1000), undefined, 'DB instances stay isolated');
    assert.equal(getCachedOrderCount(db1, 'shop:shopA|k1', t0 + 15_000), undefined, 'TTL must expire strictly');

    // Mutation in shopA invalidates shopA, ADMIN_ALL, and shops:[shopA,shopC] while preserving unrelated shopB
    const staleEpoch = getOrderReadCacheMutationEpoch(db1);
    invalidateOrderReadCache(db1, 'shopA');
    assert.notEqual(getOrderReadCacheMutationEpoch(db1), staleEpoch);
    assert.equal(getCachedOrderCount(db1, 'shop:shopA|k1', t0 + 1000), undefined);
    assert.equal(getCachedOrderCount(db1, 'ADMIN_ALL|k1', t0 + 1000), undefined);
    assert.equal(getCachedOrderCount(db1, 'shops:shopA,shopC|k1', t0 + 1000), undefined);
    assert.equal(getCachedOrderPeriodSummary(db1, 'shop:shopA|2026-11', t0 + 1000), undefined);
    assert.equal(getCachedOrderCount(db1, 'shop:shopB|k1', t0 + 1000), 99);

    // Concurrent write protection: stale expectedEpoch write is rejected cleanly
    setCachedOrderCount(db1, { shopId: 'shopB' }, 'shop:shopB|stale', 777, 15_000, staleEpoch, t0);
    assert.equal(getCachedOrderCount(db1, 'shop:shopB|stale', t0 + 1), undefined);

    // FIFO eviction at ORDER_READ_CACHE_MAX_ENTRIES (256)
    for (let i = 0; i < ORDER_READ_CACHE_MAX_ENTRIES + 10; i++) {
      setCachedOrderCount(db2, { shopId: 'shopA' }, `k_${i}`, i, 15_000, undefined, t0);
    }
    assert.equal(getCachedOrderCount(db2, 'k_0', t0 + 1), undefined);
    assert.equal(getCachedOrderCount(db2, `k_${ORDER_READ_CACHE_MAX_ENTRIES + 9}`, t0 + 1), ORDER_READ_CACHE_MAX_ENTRIES + 9);
  });

  it('TC-R39-PERF-U03: verifyActiveSession executes 1 coalesced live DB read (never caches decisions) and falls back cleanly', async () => {
    const executedSql: string[] = [];
    const sessionRow: Record<string, any> = {
      strict_user_existence: 'true',
      ctrl_user_id: 'u_live_1',
      ctrl_token_version: 2,
      ctrl_min_iat_sec: 1000,
      ctrl_revoked_permanently: 0,
      user_id: 'u_live_1',
      user_status: 'ACTIVE',
    };

    const mockCoalescedDb = {
      prepare(sql: string) {
        executedSql.push(sql);
        return {
          bind() {
            return {
              async first() {
                if (sql.includes('FROM (SELECT 1) AS _anchor')) {
                  return { ...sessionRow };
                }
                return null;
              },
            };
          },
        };
      },
    } as unknown as D1Database;

    const claims = {
      sub: 'u_live_1',
      email: 'op@omihub.vn',
      fullName: 'Operator',
      role: 'OPERATOR' as const,
      allowedShopIds: ['shopA'],
      iat: 2000,
      exp: 9999999999,
      tv: 2,
      sv: 1 as const,
    };

    // Valid token -> 1 SQL query
    await verifyActiveSession(mockCoalescedDb, claims);
    assert.equal(executedSql.length, 1);

    // Immediate revocation without cache -> 2nd SQL query rejects immediately
    sessionRow.ctrl_token_version = 3;
    await assert.rejects(() => verifyActiveSession(mockCoalescedDb, claims), /SESSION_REVOKED/);
    assert.equal(executedSql.length, 2, 'Zero auth caching: second call must hit live D1');

    // Mock single-table fallback when coalesced query returns null
    const legacySql: string[] = [];
    const legacySingleTableDb = {
      prepare(sql: string) {
        legacySql.push(sql);
        const stmt: any = {
          bind() {
            return stmt;
          },
          async first() {
            if (sql.includes('FROM system_auth_settings')) return { value: 'false' };
            if (sql.includes('FROM staff_session_controls')) {
              return { user_id: 'u_live_1', token_version: 2, min_iat_sec: 1000, revoked_permanently: 0 };
            }
            if (sql.includes('FROM users')) return { id: 'u_live_1', status: 'ACTIVE' };
            return null;
          },
        };
        return stmt;
      },
    } as unknown as D1Database;
    await verifyActiveSession(legacySingleTableDb, claims);
    assert.equal(legacySql.length, 4, 'Coalesced probe + 3 sequential single-table fallback reads');
  });

  it('TC-R39-PERF-U04: FE exportOrdersCsv & debounced multi-page search load missing pages cleanly without silent truncation', async () => {
    const periodJs = fs.readFileSync(
      path.resolve(process.cwd(), 'apps/fe/js/orders/order-period-history.js'),
      'utf8'
    );
    const fulfillmentJs = fs.readFileSync(
      path.resolve(process.cwd(), 'apps/fe/js/orders/order-fulfillment.js'),
      'utf8'
    );
    const { documentObj } = createFeDomStub();

    const makeOrder = (i: number) => ({
      id: `ord_fe_${i}`,
      order_sn: `SN_FE_${String(i).padStart(4, '0')}`,
      shop_id: 'shopA',
      channel: 'shopee',
      status: 'READY_TO_SHIP',
      warehouse_status: 'CHO_XAC_NHAN',
      tracking_number: `TRK_FE_${i}`,
      total_amount: 120000,
      created_at: 1795500000000 - i * 1000,
    });
    const all350 = Array.from({ length: 350 }, (_, i) => makeOrder(i));
    const apiQueries: any[] = [];

    const win: any = {
      localStorage: { getItem: () => '' },
      __OMIHUB_LIVE_STATE__: { orders: [], shops: [{ shop_id: 'shopA', shop_name: 'Shop A' }] },
      showToast: () => {},
      apiRequest: async (_method: string, rawPath: string, opts: any) => {
        const parsedUrl = new URL(rawPath, 'https://local.test');
        if (parsedUrl.pathname === '/api/v1/orders') {
          const q: Record<string, string> = { ...(opts?.query || {}) };
          for (const [k, v] of parsedUrl.searchParams.entries()) {
            if (q[k] === undefined) q[k] = v;
          }
          apiQueries.push(q);
          if (q.search) {
            const matched = all350.filter((o) => o.order_sn === q.search || o.tracking_number === q.search);
            return {
              ok: true,
              status: 200,
              json: { success: true, data: matched, meta: { pagination: { page: 1, limit: 20, total: null, totalPages: null, hasNext: false } } },
            };
          }
          const isPage1 = !q.cursor && Number(q.page || 1) === 1;
          return {
            ok: true,
            status: 200,
            json: {
              success: true,
              data: isPage1 ? all350.slice(0, 200) : all350.slice(200),
              meta: {
                pagination: {
                  page: isPage1 ? 1 : 2,
                  limit: 200,
                  total: isPage1 ? 350 : null,
                  totalPages: isPage1 ? 2 : null,
                  hasNext: isPage1,
                },
                nextCursor: isPage1 ? 'cursor_p2' : null,
                period: { scope: 'current_month', month: '2026-11', currentMonth: '2026-11', timezone: 'Asia/Ho_Chi_Minh' },
              },
            },
          };
        }
        return { ok: true, status: 200, json: { success: true, data: {} } };
      },
    };

    const runInVm = (code: string) =>
      vm.runInNewContext(code, {
        window: win,
        document: documentObj,
        setTimeout,
        clearTimeout,
        Set,
        Map,
        Array,
        Promise,
        Number,
        String,
        Boolean,
        Object,
        Date,
        encodeURIComponent,
      });

    runInVm(fulfillmentJs);
    runInVm(periodJs);

    // Load page 1 (200 of 350)
    await win.OmiHubOrderPeriodHistory.selectPeriod('current_month', '');
    assert.equal(win.__OMIHUB_LIVE_STATE__.orders.length, 200);
    assert.equal(win.OmiHubOrderPeriodHistory.hasMorePages(), true);

    // Debounced search for order on unloaded Page 2 (`SN_FE_0299`) triggers scoped server search WITHOUT polluting loaded state
    const renderedSnapshots: number[] = [];
    const origRender = win.renderOrdersTable;
    win.renderOrdersTable = (list: any[]) => {
      renderedSnapshots.push(Array.isArray(list) ? list.length : -1);
      if (typeof origRender === 'function') return origRender(list);
    };

    const searchInput = documentObj.getElementById('order-search-input');
    searchInput.value = 'SN_FE_0299';
    win.applyOrderFilters();
    await new Promise((r) => setTimeout(r, 420));
    assert.ok(
      apiQueries.some((q) => q.search === 'SN_FE_0299' && q.include_total === 'false' && q.scope === 'current_month' && q.enforce_period === '1')
    );
    assert.equal(win.__OMIHUB_LIVE_STATE__.orders.length, 200, 'Transient search must NOT permanently pollute __OMIHUB_LIVE_STATE__.orders');
    assert.equal(renderedSnapshots.at(-1), 201, 'Overlay renders loaded 200 + 1 scoped search match while query is active');

    // Clear search restores 200 loaded rows cleanly and exportOrdersCsv() loads ALL pages (>25 pages = >5,000 rows safe)
    searchInput.value = '';
    win.applyOrderFilters();
    assert.equal(renderedSnapshots.at(-1), 200, 'Clearing search restores exact loaded period rows');

    const exported = await win.exportOrdersCsv();
    assert.equal(exported.rowCount, 350, 'CSV export must never silently truncate to Page 1 when more pages exist');
    assert.equal(win.OmiHubOrderPeriodHistory.hasMorePages(), false);
    assert.match(periodJs, /reason === 'export_csv' \? 500 : 100/);
    assert.match(fulfillmentJs, /periodApi\.hasMorePages\(\)/);
  });

  it('TC-R39-PERF-U04b: exportOrdersCsv loads >25 pages (5,400 rows) without 5,000-row cap truncation', async () => {
    const periodJs = fs.readFileSync(
      path.resolve(process.cwd(), 'apps/fe/js/orders/order-period-history.js'),
      'utf8'
    );
    const fulfillmentJs = fs.readFileSync(
      path.resolve(process.cwd(), 'apps/fe/js/orders/order-fulfillment.js'),
      'utf8'
    );
    const { documentObj } = createFeDomStub();
    const totalRows = 5400; // 27 pages * 200 (exceeds MAX_LAZY_LOAD_ALL_PAGES=25)
    const dataset = Array.from({ length: totalRows }, (_, i) => ({
      id: `ord_big_${i}`,
      order_sn: `SN_BIG_${String(i).padStart(5, '0')}`,
      shop_id: 'shopA',
      channel: 'shopee',
      status: 'DELIVERED',
      warehouse_status: 'DA_GIAO_HANG',
      tracking_number: `TRK_BIG_${i}`,
      total_amount: 100000,
      created_at: 1795500000000 - i * 1000,
    }));

    const win: any = {
      localStorage: { getItem: () => '' },
      __OMIHUB_LIVE_STATE__: { orders: [], shops: [{ shop_id: 'shopA', shop_name: 'Shop A' }] },
      showToast: () => {},
      apiRequest: async (_m: string, rawPath: string, opts: any) => {
        const u = new URL(rawPath, 'https://local.test');
        if (u.pathname !== '/api/v1/orders') return { ok: true, status: 200, json: { success: true, data: {} } };
        const q = opts?.query || {};
        const page = q.cursor ? Number(q.cursor) : Number(q.page || 1);
        const start = (page - 1) * 200;
        const end = Math.min(start + 200, totalRows);
        const hasNext = end < totalRows;
        return {
          ok: true,
          status: 200,
          json: {
            success: true,
            data: dataset.slice(start, end),
            meta: {
              pagination: { page, limit: 200, total: page === 1 ? totalRows : null, totalPages: 27, hasNext },
              nextCursor: hasNext ? String(page + 1) : null,
              period: { scope: 'history', currentMonth: '2026-11', timezone: 'Asia/Ho_Chi_Minh' },
            },
          },
        };
      },
    };
    const run = (code: string) =>
      vm.runInNewContext(code, {
        window: win,
        document: documentObj,
        setTimeout,
        clearTimeout,
        Set,
        Map,
        Array,
        Promise,
        Number,
        String,
        Boolean,
        Object,
        Date,
        encodeURIComponent,
        URLSearchParams,
      });
    run(fulfillmentJs);
    run(periodJs);

    await win.OmiHubOrderPeriodHistory.selectPeriod('history', '');
    assert.equal(win.__OMIHUB_LIVE_STATE__.orders.length, 200);
    const exported = await win.exportOrdersCsv();
    assert.equal(exported.rowCount, 5400, 'CSV export must load all 27 pages (5,400 rows) beyond 25-page manual button cap');
    assert.equal(win.OmiHubOrderPeriodHistory.hasMorePages(), false);
  });

  it('TC-R39-PERF-U05: chat & dashboard polling modules deduplicate calls, ignore WS ping reloads, and pause when hidden or idle >= 5m', async () => {
    const chatDataSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'apps/fe/js/dashboard/chat/data.js'),
      'utf8'
    );
    const chatIndexSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'apps/fe/js/dashboard/chat/index.js'),
      'utf8'
    );
    const chatRealtimeSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'apps/fe/js/dashboard/chat/realtime.js'),
      'utf8'
    );
    const omsMainSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'apps/fe/js/oms-dashboard/oms-main.js'),
      'utf8'
    );
    const omsTabsSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'apps/fe/js/modules/oms-api-tabs.js'),
      'utf8'
    );

    // Verify invariants by direct inspection of authored guards
    assert.match(chatDataSrc, /inFlightConversationsPromise/);
    assert.match(chatDataSrc, /inFlightConversationsSearch/);
    assert.match(chatDataSrc, /getLastConversationsLoadedAt/);
    // Verify ping handler no longer invokes loadConversations (while fallback poll still keeps it)
    const pingSectionMatch = chatRealtimeSrc.match(/else if \(payload\.type === 'ping'\) \{([\s\S]*?)\}/);
    assert.ok(pingSectionMatch, 'ping handler must exist');
    assert.doesNotMatch(pingSectionMatch[1], /loadConversations/);
    assert.match(pingSectionMatch[1], /lastRealtimeEventAt/);
    assert.match(chatRealtimeSrc, /resumeRealtimeOnVisible/);
    assert.match(chatRealtimeSrc, /disconnectRealtime/);
    assert.match(chatRealtimeSrc, /setPollingPauseGuard/);
    assert.match(chatRealtimeSrc, /getLastRealtimeEventAt/);
    assert.match(chatIndexSrc, /CHAT_IDLE_TIMEOUT_MS\s*=\s*5\s*\*\s*60\s*\*\s*1000/);
    assert.match(chatIndexSrc, /isChatIdle/);
    assert.match(chatIndexSrc, /disconnectRealtime/);
    assert.match(chatIndexSrc, /document\.visibilityState\s*!==\s*'visible'/);
    assert.match(chatIndexSrc, /resumeRealtimeOnVisible/);
    assert.match(omsMainSrc, /OMS_IDLE_TIMEOUT_MS\s*=\s*5\s*\*\s*60\s*\*\s*1000/);
    assert.match(omsMainSrc, /runDeduplicatedLiveRefresh/);
    assert.match(omsMainSrc, /__omsRealtimeUpdatedAt/);
    assert.match(omsTabsSrc, /state\.inFlightDashboardNow/);
    assert.match(omsTabsSrc, /stopPollingTimers/);
    assert.match(omsTabsSrc, /__omsRealtimeUpdatedAt/);
  });

  it('TC-R39-PERF-U06: boot loader loads scripts in parallel ordered mode, bootstrap defers off-view orders, and inventory search debounces with abort signal', async () => {
    const bootJs = fs.readFileSync(
      path.resolve(process.cwd(), 'apps/fe/js/dashboard/omihub-gate-boot.js'),
      'utf8'
    );
    const bootstrapJs = fs.readFileSync(
      path.resolve(process.cwd(), 'apps/fe/js/dashboard/omihub-live-bootstrap.js'),
      'utf8'
    );
    const shellCss = fs.readFileSync(
      path.resolve(process.cwd(), 'apps/fe/css/omihub-dashboard-shell.css'),
      'utf8'
    );
    const fulfillmentJs = fs.readFileSync(
      path.resolve(process.cwd(), 'apps/fe/js/orders/order-fulfillment.js'),
      'utf8'
    );
    const invStateJs = fs.readFileSync(
      path.resolve(process.cwd(), 'apps/fe/js/inventory/inventory-core-state.js'),
      'utf8'
    );
    const invMainJs = fs.readFileSync(
      path.resolve(process.cwd(), 'apps/fe/js/inventory/warehouse-inventory.js'),
      'utf8'
    );

    assert.match(bootJs, /loadScriptsParallelOrdered/);
    assert.match(bootJs, /rel['"]?\s*,\s*['"]preconnect['"]|preconnect/);
    assert.match(bootstrapJs, /OmiHubOrderPeriodHistory\.ensureLoaded\(\)/);
    assert.match(bootstrapJs, /shouldFetchOrders/);
    assert.match(shellCss, /#orders-table-tbody tr[\s\S]*content-visibility:\s*auto/);
    assert.match(shellCss, /\.view-panel\s*\{\s*contain:\s*style;\s*\}/);
    assert.doesNotMatch(shellCss, /contain:\s*layout/);
    assert.doesNotMatch(shellCss, /\.view-panel\s*\{\s*animation:\s*fadeIn/);
    assert.match(bootstrapJs, /OmiHubOrderPeriodHistory\.isLoading/);
    assert.match(fulfillmentJs, /createDocumentFragment/);
    assert.match(invStateJs, /productsAbortCtrl/);
    assert.match(invMainJs, /onSearchInput:\s*function/);
    assert.match(invMainJs, /oninput="OmiHubInventory\.onSearchInput\(this\.value\)"/);

    // Functional check: onSearchInput debounces multiple rapid keystrokes into a single API request with AbortController signal
    const requestedUrls: Array<{ url: string; signalAbortedAtEnd?: boolean }> = [];
    const signals: AbortSignal[] = [];
    const { documentObj } = createFeDomStub();
    const invWin: any = {
      localStorage: { getItem: () => 'tok' },
      OmiHubAdminGate: null,
      omihubLiveApi: {
        request: async (_m: string, url: string, opts: any) => {
          if (opts?.signal) signals.push(opts.signal);
          requestedUrls.push({ url });
          return {
            ok: true,
            status: 200,
            json: {
              success: true,
              data: { items: [], total: 0, tabCounts: { all: 0, active: 0, lowStock: 0, outOfStock: 0, hidden: 0 } },
            },
          };
        },
      },
      OmiHubInventoryLedger: {
        createLedgerModule: () => ({ bindResizeListener: () => {}, fetchLedgerEntries: async () => {} }),
      },
      OmiHubInventorySubtabsMobile: {
        renderLedgerWorkspace: () => '',
        renderAlertsBody: () => '',
        renderCatalogBody: () => '',
      },
    };
    invWin.window = invWin;
    vm.runInNewContext(invStateJs, {
      window: invWin,
      document: documentObj,
      AbortController,
      setTimeout,
      clearTimeout,
      URLSearchParams,
      URL,
      Set,
      Map,
      Array,
      Promise,
      Object,
      Number,
      String,
      Boolean,
      Date,
      Math,
      encodeURIComponent,
      console,
    });
    vm.runInNewContext(invMainJs, {
      window: invWin,
      document: documentObj,
      AbortController,
      setTimeout,
      clearTimeout,
      URLSearchParams,
      URL,
      Set,
      Map,
      Array,
      Promise,
      Object,
      Number,
      String,
      Boolean,
      Date,
      Math,
      encodeURIComponent,
      console,
    });

    invWin.OmiHubWarehouseInventory.onSearchInput('p');
    invWin.OmiHubWarehouseInventory.onSearchInput('ph');
    invWin.OmiHubWarehouseInventory.onSearchInput('phí');
    invWin.OmiHubWarehouseInventory.onSearchInput('phích');
    assert.equal(requestedUrls.length, 0, 'Rapid keystrokes must debounce instead of firing immediate queries');
    await new Promise((r) => setTimeout(r, 420));
    assert.equal(requestedUrls.length, 1, 'Debounced search must coalesce keystrokes into 1 request');
    assert.match(requestedUrls[0].url, /search=ph%C3%ADch/);
    assert.equal(signals.length, 1, 'Search request must pass AbortSignal');
  });

  it('TC-R39-PERF-U07: InventoryLedgerService caches tabCounts & resolved thumbnails per db and invalidates on writes', async () => {
    const { DatabaseSync } = await import('node:sqlite');
    const { InventoryLedgerService } = await import('../../services/app/src/modules/inventory/inventory-ledger.service.ts');
    const sqlite = new DatabaseSync(':memory:');
    sqlite.exec(`
      CREATE TABLE inventory (
        id TEXT PRIMARY KEY, sku TEXT UNIQUE NOT NULL, barcode TEXT, product_name TEXT NOT NULL,
        shelf_location TEXT, stock_quantity INTEGER NOT NULL DEFAULT 0, reserved_quantity INTEGER NOT NULL DEFAULT 0,
        min_stock_alert INTEGER NOT NULL DEFAULT 10, cost_price INTEGER NOT NULL DEFAULT 0,
        selling_price INTEGER NOT NULL DEFAULT 0, daily_sales_velocity REAL NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL
      );
      CREATE TABLE inventory_products (
        id TEXT PRIMARY KEY, sku TEXT UNIQUE NOT NULL, parent_sku TEXT, variant_name TEXT, category_tag TEXT,
        owner_image_url TEXT, status TEXT NOT NULL DEFAULT 'ACTIVE', unit_price INTEGER NOT NULL DEFAULT 0,
        cost_price INTEGER NOT NULL DEFAULT 0, weight_g INTEGER NOT NULL DEFAULT 0, lead_time_days INTEGER NOT NULL DEFAULT 7,
        safety_buffer INTEGER NOT NULL DEFAULT 5, updated_at INTEGER NOT NULL
      );
      CREATE TABLE stock_movements_ledger (
        id TEXT PRIMARY KEY, idempotency_key TEXT UNIQUE NOT NULL, sku TEXT, shop_id TEXT, order_sn TEXT,
        batch_id TEXT, movement_type TEXT NOT NULL, delta_physical INTEGER NOT NULL, delta_reserved INTEGER NOT NULL,
        physical_after INTEGER NOT NULL, reserved_after INTEGER NOT NULL, operator_id TEXT NOT NULL, note TEXT, created_at INTEGER NOT NULL
      );
      CREATE TABLE audit_logs (
        id TEXT PRIMARY KEY, operator_id TEXT NOT NULL, action TEXT NOT NULL, target_type TEXT NOT NULL,
        target_id TEXT, description TEXT, created_at INTEGER NOT NULL
      );
      CREATE TABLE orders (id TEXT PRIMARY KEY, channel TEXT NOT NULL, shop_id TEXT NOT NULL);
      CREATE TABLE shops (channel TEXT NOT NULL, shop_id TEXT NOT NULL);
      CREATE TABLE order_items (
        id TEXT PRIMARY KEY, order_id TEXT NOT NULL, sku TEXT NOT NULL, image_url TEXT,
        marketplace_item_id TEXT, marketplace_variant_id TEXT, created_at INTEGER NOT NULL
      );
      CREATE TABLE inventory_active_recipe_versions (
        channel TEXT NOT NULL, shop_id TEXT NOT NULL, item_id TEXT NOT NULL, variant_id TEXT NOT NULL, recipe_version_id TEXT NOT NULL
      );
      CREATE TABLE inventory_variant_recipe_components (
        recipe_version_id TEXT NOT NULL, master_sku TEXT NOT NULL, quantity INTEGER NOT NULL
      );
      INSERT INTO shops VALUES ('shopee', 'shopA');
      INSERT INTO orders VALUES ('ord_1', 'shopee', 'shopA');
      INSERT INTO order_items VALUES ('oi_1', 'ord_1', 'SKU_FAST', 'https://cf.shopee.vn/file/fast.jpg', '100', '1', 1000);
      INSERT INTO inventory VALUES ('inv_1', 'SKU_FAST', '8931', 'San pham test', 'A-01', 10, 2, 3, 10000, 25000, 0, 1000);
      INSERT INTO inventory_products VALUES ('prod_1', 'SKU_FAST', NULL, NULL, NULL, NULL, 'ACTIVE', 25000, 10000, 0, 7, 5, 1000);
    `);

    const sqlLog: string[] = [];
    const wrapStmt = (sql: string) => ({
      sql,
      args: [] as any[],
      bind(...args: any[]) {
        this.args = args;
        return this;
      },
      async all() {
        sqlLog.push(sql);
        return { success: true, results: sqlite.prepare(sql).all(...this.args) };
      },
      async first() {
        sqlLog.push(sql);
        return sqlite.prepare(sql).get(...this.args) ?? null;
      },
      async run() {
        sqlLog.push(sql);
        const info = sqlite.prepare(sql).run(...this.args);
        return { success: true, meta: { changes: info.changes } };
      },
    });
    const d1Db = {
      prepare: (sql: string) => wrapStmt(sql),
      async batch(stmts: any[]) {
        const out = [];
        for (const st of stmts) out.push(await st.run());
        return out;
      },
    } as unknown as D1Database;

    const ledger = new InventoryLedgerService();
    const res1 = await ledger.listProducts(d1Db, { tab: 'ALL', limit: 20 });
    assert.equal(res1.total, 1);
    assert.equal(res1.tabCounts.all, 1);
    assert.equal(res1.items[0].image_url, 'https://cf.shopee.vn/file/fast.jpg');

    const sqlCountAfterFirst = sqlLog.length;
    const res2 = await ledger.listProducts(d1Db, { tab: 'ALL', limit: 20, search: 'SKU_FAST' });
    assert.equal(res2.items[0].image_url, 'https://cf.shopee.vn/file/fast.jpg');
    const secondRunSqls = sqlLog.slice(sqlCountAfterFirst);
    assert.equal(
      secondRunSqls.some((s) => s.includes('count_all')),
      false,
      'Warm tabCounts cache must skip redundant full-table tabCountsQuery on search'
    );
    assert.equal(
      secondRunSqls.some((s) => s.includes('JOIN order_items oi')),
      false,
      'Warm thumbnail cache must skip heavy order_items JOIN on search'
    );

    // Threshold update invalidates warm tabCounts cache immediately (warning count increases 0 -> 1)
    await ledger.updateStockAlertThreshold(d1Db, {
      masterSku: 'SKU_FAST',
      threshold: 20,
      expectedThreshold: 3,
    });
    const afterThreshold = await ledger.listProducts(d1Db, { tab: 'ALL', limit: 20, search: 'SKU_FAST' });
    assert.equal(afterThreshold.tabCounts.warning, 1, 'updateStockAlertThreshold must invalidate cached tabCounts');

    // createOnly upsert invalidates warm tabCounts cache immediately
    await ledger.upsertProduct(d1Db, {
      sku: 'SKU_NEW',
      productName: 'San pham moi',
      stockQuantity: 5,
      createOnly: true,
    });
    const afterCreate = await ledger.listProducts(d1Db, { tab: 'ALL', limit: 20, search: 'SKU_FAST' });
    assert.equal(afterCreate.tabCounts.all, 2, 'upsertProduct createOnly must invalidate cached tabCounts');

    // Owner image override invalidates cache immediately
    await ledger.setProductOwnerImage(d1Db, {
      sku: 'SKU_FAST',
      imageUrl: 'https://cdn.example.com/override.jpg',
      operatorId: 'owner',
    });
    const res3 = await ledger.listProducts(d1Db, { tab: 'ALL', limit: 20, search: 'SKU_FAST' });
    assert.equal(res3.items[0].image_url, 'https://cdn.example.com/override.jpg');
    sqlite.close();
  });
});
