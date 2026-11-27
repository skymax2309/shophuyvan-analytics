import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { ALL_DASHBOARD_VIEWS, buildAuthenticatedAppShell } from '../../services/app/src/modules/auth/app-shell.service.ts';

describe('R14 Direct Deep Link & Mobile Responsive Shop UI', () => {
  const bootstrapJs = fs.readFileSync(path.resolve(process.cwd(), 'apps/fe/js/dashboard/omihub-live-bootstrap.js'), 'utf8');
  const gateBootJs = fs.readFileSync(path.resolve(process.cwd(), 'apps/fe/js/dashboard/omihub-gate-boot.js'), 'utf8');
  const dashboardHtml = fs.readFileSync(path.resolve(process.cwd(), 'apps/fe/dashboard.html'), 'utf8');
  const part1Ts = fs.readFileSync(path.resolve(process.cwd(), 'services/app/src/modules/auth/shell/dashboard-shell-part1.ts'), 'utf8');
  const gateCss = fs.readFileSync(path.resolve(process.cwd(), 'apps/fe/css/dashboard-gate-shell.css'), 'utf8');
  const shellCss = fs.readFileSync(path.resolve(process.cwd(), 'apps/fe/css/omihub-dashboard-shell.css'), 'utf8');

  it('TC-R14-UNIT-01: contains handleHashRouting function supporting #shops and #view-shop-list', () => {
    assert.ok(bootstrapJs.includes('function handleHashRouting()'), 'handleHashRouting must be defined');
    assert.ok(bootstrapJs.includes("clean === '#shops'") || bootstrapJs.includes("hash === '#shops'"), 'handleHashRouting must check #shops');
    assert.ok(bootstrapJs.includes("'view-shop-list'"), 'handleHashRouting must resolve view-shop-list for shop list');
    assert.ok(bootstrapJs.includes("window.addEventListener('hashchange', handleHashRouting)"), 'Must listen to hashchange event');
  });

  it('TC-R14-UNIT-02: automatically activates hash router inside mountAndStart', () => {
    assert.ok(bootstrapJs.includes('handleHashRouting();'), 'handleHashRouting must be called during initialization');
    assert.ok(bootstrapJs.includes('window.OmiHubDashboardBootstrap = {'), 'Must expose mountAndStart for server-gated boot');
  });

  it('TC-R14-UNIT-03: contains responsive mobile styling for shop cards and reachable action CTA', () => {
    assert.ok(gateCss.includes('#view-shop-list .data-card'), 'Must style #view-shop-list .data-card');
    assert.ok(gateCss.includes('#shop-table-tbody tr'), 'Must style #shop-table-tbody tr for mobile');
    assert.ok(gateCss.includes('#shop-table-tbody tr td:nth-child(9) button'), 'Must style mobile action button');
    assert.ok(gateCss.includes('overflow-x: auto'), 'Must allow horizontal overflow scroll or card wrapping');
  });

  it('TC-R14-UNIT-04: #view-shop-list .data-card does not hard-clip desktop horizontal content', () => {
    const mobileIdx = gateCss.indexOf('@media (max-width: 768px)');
    assert.ok(mobileIdx > 0, 'Must preserve @media (max-width: 768px) block');
    const desktopSection = gateCss.slice(0, mobileIdx);
    const cardRuleMatch = desktopSection.match(/#view-shop-list\s+\.data-card\s*\{([^}]*)\}/);
    assert.ok(cardRuleMatch, 'Desktop section must define #view-shop-list .data-card rule before @media (max-width: 768px)');
    const cardBody = cardRuleMatch[1];
    assert.ok(cardBody.includes('overflow-x: auto'), '#view-shop-list .data-card must allow overflow-x: auto on desktop');
    assert.ok(cardBody.includes('max-width: 100%'), '#view-shop-list .data-card must constrain max-width: 100%');
    assert.ok(!/overflow\s*:\s*hidden\s*;/.test(cardBody), '#view-shop-list .data-card must not hard-clip horizontal overflow with overflow: hidden');
  });

  it('TC-R14-UNIT-05: supports responsive desktop shop table columns and flex-wrap action buttons', () => {
    assert.ok(gateCss.includes('@media (min-width: 769px)'), 'Must define desktop @media (min-width: 769px) rules for #view-shop-list');
    assert.ok(gateCss.includes('#view-shop-list .data-table') && gateCss.includes('table-layout: auto'), 'Must set table-layout: auto on #view-shop-list .data-table');
    const actionsMatch = gateCss.match(/#view-shop-list\s+\.shop-row-actions\s*\{([^}]*)\}/);
    assert.ok(actionsMatch, 'Must style #view-shop-list .shop-row-actions');
    assert.ok(actionsMatch[1].includes('display: flex'), '.shop-row-actions must use display: flex');
    assert.ok(actionsMatch[1].includes('flex-wrap: wrap'), '.shop-row-actions must wrap action buttons');
    assert.ok(actionsMatch[1].includes('justify-content: flex-end'), '.shop-row-actions must right-align wrapped action buttons');
    assert.ok(bootstrapJs.includes('class="shop-row-actions"'), 'appendShopRowToTable must render .shop-row-actions wrapper');
    assert.ok(bootstrapJs.includes('flex-wrap:wrap'), 'Shop row action wrapper must enable flex-wrap');
    assert.ok(shellCss.includes('.btn-api-sync'), 'omihub-dashboard-shell.css must style .btn-api-sync');
  });

  it('TC-R14-UNIT-06: preserves mobile stacked card selectors for <=768px and .canvas-stage.mobile-frame-active', () => {
    const mobileIdx = gateCss.indexOf('@media (max-width: 768px)');
    const frameIdx = gateCss.indexOf('.canvas-stage.mobile-frame-active #view-shop-list .data-card');
    assert.ok(mobileIdx >= 0 && frameIdx > mobileIdx, 'Must preserve both mobile @media (max-width: 768px) and .mobile-frame-active sections');
    const mobileSection = gateCss.slice(mobileIdx, frameIdx);
    const frameSection = gateCss.slice(frameIdx);

    assert.ok(mobileSection.includes('#view-shop-list .data-table thead'), 'Mobile @media must hide thead');
    assert.ok(mobileSection.includes('#shop-table-tbody tr'), 'Mobile @media must style stacked row cards');
    assert.ok(mobileSection.includes('#shop-table-tbody tr td:nth-child(9) button'), 'Mobile @media must style full-width row buttons');
    assert.ok(frameSection.includes('.canvas-stage.mobile-frame-active #view-shop-list .data-table thead'), 'Mobile preview frame must hide thead');
    assert.ok(frameSection.includes('.canvas-stage.mobile-frame-active #shop-table-tbody tr'), 'Mobile preview frame must style stacked row cards');
    assert.ok(frameSection.includes('.canvas-stage.mobile-frame-active #shop-table-tbody tr td:nth-child(9) button'), 'Mobile preview frame must style full-width row buttons');
  });

  it('TC-R39-SHELL-UNIT-01: eliminates desktop phone bezel/device switcher and enforces 375px header, toast non-overlap, 100dvh, and keyboard rules', () => {
    assert.ok(dashboardHtml.includes('viewport-fit=cover'));
    assert.ok(!dashboardHtml.includes('omihub-live-bootstrap.js'));

    assert.ok(part1Ts.includes('data-surface=\\"desktop\\"'));
    assert.ok(part1Ts.includes('data-surface=\\"mobile\\"'));
    assert.ok(part1Ts.includes('mobile-active-view-title'));
    assert.ok(part1Ts.includes('mobile-header-actions'));
    assert.ok(!part1Ts.includes('device-switcher'));
    assert.ok(!part1Ts.includes('btn-mode-mobile'));
    assert.ok(!part1Ts.includes('Mobile iPhone (390px)'));

    assert.ok(shellCss.includes('border-radius: 0 !important'));
    assert.ok(shellCss.includes('box-shadow: none !important'));
    assert.ok(!shellCss.includes('max-width: 390px !important'));
    assert.ok(!shellCss.includes('border-radius: 44px'));
    assert.ok(shellCss.includes('body[data-shell-surface="desktop"]'));
    assert.ok(shellCss.includes('body[data-shell-surface="mobile"]'));
    assert.ok(shellCss.includes('body.shv-keyboard-open .mobile-bottom-tabs'));
    assert.ok(shellCss.includes('.mobile-header button') && shellCss.includes('#btn-mobile-header-logout'));
    assert.ok(shellCss.includes('min-height: 44px !important'));
    assert.ok(!shellCss.includes('top: calc(62px + env(safe-area-inset-top, 0px) + 6px)'));
    assert.ok(shellCss.includes('bottom: calc(76px + env(safe-area-inset-bottom, 0px))'));
    assert.ok(shellCss.includes('margin-left: auto'));
    assert.ok(shellCss.includes('align-items: flex-end'));
    assert.ok(shellCss.includes('body.shv-keyboard-open .toast-container'));
    assert.ok(shellCss.includes('bottom: 16px'));
    assert.ok(shellCss.includes('.toast button,') && shellCss.includes('.toast [onclick]') && shellCss.includes('pointer-events: auto'));
    assert.ok(shellCss.includes('font-size: 16px !important'));
    assert.ok(shellCss.includes('100dvh'));
  });

  it('TC-R39-SHELL-UNIT-02: gate bootloader sets data-shell-surface before mounting shellHtml, injects mobile meta tags, and loads scripts post-auth', () => {
    assert.ok(gateBootJs.includes('apple-mobile-web-app-capable'));
    assert.ok(gateBootJs.includes('theme-color'));
    assert.ok(gateBootJs.includes("document.body.setAttribute('data-shell-surface'"));
    assert.ok(gateBootJs.indexOf("document.body.setAttribute('data-shell-surface'") < gateBootJs.indexOf('host.innerHTML = payload.shellHtml'));
  });

  it('TC-R39-SHELL-UNIT-03: live VM bootstrap separates Desktop vs Mobile WebApp, syncs role-filtered nav across ALL 7 roles with 0 duplicate IDs, and fails closed', async () => {
    const allRoles = ['ADMIN', 'WAREHOUSE_LEAD', 'PACKER', 'SHIPPER', 'CSKH', 'CASHIER', 'OPERATOR'] as const;
    for (const role of allRoles) {
      const built = buildAuthenticatedAppShell({
        sub: `staff_${role.toLowerCase()}`,
        role,
        fullName: `Staff ${role}`,
        email: `${role.toLowerCase()}@shophuyvan.vn`,
        allowedShopIds: ['shopA'],
      } as any);
      const allowedViews = [...built.navigation.allowedViews];
      const defaultView = built.navigation.defaultView;
      const idMatches = Array.from(built.shellHtml.matchAll(/\sid="([^"]+)"/g)).map(m => m[1]);
      assert.equal(idMatches.length, new Set(idMatches).size, `${role}: server shellHtml must already have 0 duplicate DOM IDs`);

      const domElements = new Map<string, any>();
      const makeNode = (id: string, extra: Record<string, any> = {}) => {
        const cls = new Set<string>(extra.classes || []);
        const attrs = new Map<string, string>(extra.attrs || []);
        const node: any = {
          id,
          innerHTML: '',
          textContent: '',
          style: { display: '', setProperty: () => {} },
          children: extra.children || [],
          classList: {
            add: (c: string) => cls.add(c),
            remove: (c: string) => cls.delete(c),
            contains: (c: string) => cls.has(c),
          },
          setAttribute: (k: string, v: string) => attrs.set(k, String(v)),
          getAttribute: (k: string) => (attrs.has(k) ? attrs.get(k)! : null),
          closest: () => null,
        };
        return node;
      };

      for (const vid of allowedViews) {
        domElements.set(vid, makeNode(vid, { classes: ['view-panel'] }));
      }
      const controlBar = makeNode('control-bar-proxy');
      const sidebarEl = makeNode('sidebar');
      const stageEl = makeNode('canvas-stage', { classes: ['mobile-frame-active'] });
      const mobHeader = makeNode('mob-header-proxy');
      const mobTitle = makeNode('mobile-active-view-title');
      const mobTabs = makeNode('mob-tabs-proxy');
      const drawerHeader = makeNode('drawer-hdr');
      const drawerBody = makeNode('drawer-body');
      const drawerFooter = makeNode('drawer-ftr', { classes: ['sidebar-footer'] });
      const drawerEl = makeNode('mobile-drawer', { children: [drawerHeader, drawerBody, drawerFooter] });
      const drawerOverlay = makeNode('mobile-drawer-overlay');
      domElements.set('canvas-stage', stageEl);
      domElements.set('sidebar', sidebarEl);
      domElements.set('mobile-active-view-title', mobTitle);
      domElements.set('mobile-drawer', drawerEl);
      domElements.set('mobile-drawer-overlay', drawerOverlay);

      const bodyNode = makeNode('body-proxy');
      const docListeners: Record<string, Function[]> = {};
      const winListeners: Record<string, Function[]> = {};
      const historyLog: Array<{ url: string; state: any }> = [];
      let currentHash = '';

      const documentMock: any = {
        body: bodyNode,
        activeElement: null,
        getElementById: (id: string) => domElements.get(id) || null,
        querySelector: (sel: string) => {
          if (sel === '.view-control-bar') return controlBar;
          if (sel === '.mobile-header') return mobHeader;
          if (sel === '.mobile-bottom-tabs') return mobTabs;
          if (sel === '#mobile-drawer [data-mobile-drawer-list]') return drawerBody;
          return null;
        },
        querySelectorAll: (sel: string) => {
          if (sel === '.view-panel') return allowedViews.map(v => domElements.get(v));
          return [];
        },
        addEventListener: (ev: string, fn: Function) => {
          (docListeners[ev] ||= []).push(fn);
        },
        createElement: () => makeNode('dyn-created'),
      };

      const windowMock: any = {
        innerWidth: 1366,
        innerHeight: 900,
        location: {
          get hash() { return currentHash; },
          set hash(v: string) { currentHash = v; },
          search: '',
          href: '/dashboard',
          pathname: '/dashboard',
        },
        history: {
          pushState: (st: any, _t: string, url: string) => {
            currentHash = url;
            historyLog.push({ state: st, url });
          },
          replaceState: (st: any, _t: string, url: string) => {
            currentHash = url;
            historyLog.push({ state: st, url });
          },
        },
        visualViewport: {
          height: 900,
          addEventListener: (ev: string, fn: Function) => { (winListeners[`vv:${ev}`] ||= []).push(fn); },
        },
        OmiHubAdminGate: {
          resolveApiBaseUrl: () => 'http://127.0.0.1:8787',
          getStaffToken: () => 'jwt-token-mock',
          clearAllSessionData: () => {},
          redirectToLogin: () => {},
          clearSessionAndRedirectToLogin: () => {},
        },
        omihubLiveApi: {
          request: async () => ({ ok: true, status: 200, json: { success: true, data: {} } }),
        },
        fetch: async () => ({
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ success: true, data: {} }),
        }),
        addEventListener: (ev: string, fn: Function) => {
          (winListeners[ev] ||= []).push(fn);
        },
        scrollTo: () => {},
        __OMIHUB_AUTH_SHELL__: { user: { role }, navigation: { allowedViews, defaultView } },
      };
      windowMock.document = documentMock;

      const ctx = vm.createContext({
        window: windowMock,
        document: documentMock,
        console,
        setTimeout,
        clearTimeout,
        Set,
        Map,
        Array,
        Object,
        String,
        Number,
        Boolean,
        URLSearchParams,
      });
      vm.runInContext(bootstrapJs, ctx, { filename: 'omihub-live-bootstrap.js' });
      await windowMock.OmiHubDashboardBootstrap.mountAndStart({
        user: { role },
        navigation: { allowedViews, defaultView },
      });

      assert.equal(bodyNode.getAttribute('data-shell-surface'), 'desktop', `${role}: 1366px must select desktop surface`);
      assert.equal(stageEl.classList.contains('mobile-frame-active'), false, `${role}: bezel class must never remain active`);
      windowMock.setDeviceMode('mobile');
      assert.equal(stageEl.classList.contains('mobile-frame-active'), false, `${role}: legacy setDeviceMode("mobile") must be neutralized`);

      // Check zero duplicate nav IDs & exact allowedViews inside rebuilt mobile tabs + drawer
      const tabViews = Array.from(mobTabs.innerHTML.matchAll(/data-mobile-nav-view="([^"]+)"/g)).map(m => m[1]);
      const drawerViews = Array.from(drawerBody.innerHTML.matchAll(/data-mobile-drawer-view="([^"]+)"/g)).map(m => m[1]);
      assert.ok(tabViews.length >= 1 && tabViews.every(v => allowedViews.includes(v)), `${role}: mobile bottom tabs strictly limited to allowedViews`);
      assert.deepEqual(drawerViews.sort(), allowedViews.slice().sort(), `${role}: mobile drawer must match ALL and ONLY allowedViews`);
      assert.ok(!mobTabs.innerHTML.includes('id="nav-') && !drawerBody.innerHTML.includes('id="nav-'), `${role}: mobile nav must not duplicate desktop nav-* IDs`);

      // Resize desktop -> mobile -> keyboard -> desktop
      windowMock.innerWidth = 375;
      for (const fn of winListeners['resize'] || []) fn();
      assert.equal(bodyNode.getAttribute('data-shell-surface'), 'mobile', `${role}: 375px resize must switch to mobile surface`);

      // Keyboard open hides bottom tabs class on body
      windowMock.visualViewport.height = 500;
      for (const fn of winListeners['vv:resize'] || []) fn();
      assert.equal(bodyNode.classList.contains('shv-keyboard-open'), true, `${role}: shrunk visualViewport must add shv-keyboard-open`);

      windowMock.innerWidth = 1440;
      windowMock.visualViewport.height = 900;
      for (const fn of winListeners['resize'] || []) fn();
      assert.equal(bodyNode.getAttribute('data-shell-surface'), 'desktop');
      assert.equal(bodyNode.classList.contains('shv-keyboard-open'), false);

      // Role enforcement on restricted view when non-ADMIN
      if (role !== 'ADMIN') {
        windowMock.switchMainView('view-organization-members', 'Nhân Sự');
        assert.equal(windowMock.state.activeView, defaultView, `${role}: unauthorized view must fail closed to defaultView`);
      }

      // Idempotent listener binding on repeated mountAndStart call
      const resizeCountBefore = (winListeners['resize'] || []).length;
      await windowMock.OmiHubDashboardBootstrap.mountAndStart({
        user: { role },
        navigation: { allowedViews, defaultView },
      });
      assert.equal((winListeners['resize'] || []).length, resizeCountBefore, `${role}: repeated mountAndStart must not duplicate resize listeners`);
      await new Promise(r => setTimeout(r, 15));
    }
  });

  it('TC-R39-SHELL-UNIT-04: resolveViewFromHash covers all 19 canonical ALL_DASHBOARD_VIEWS without ghost views and coalesces popstate+hashchange', async () => {
    const expectedMap: Array<[string, string]> = [
      ['#order-return', 'view-order-return'],
      ['#print-tasks', 'view-print-tasks'],
      ['#pick-list', 'view-pick-list'],
      ['#delivery-bills', 'view-delivery-bills'],
      ['#import-orders', 'view-import-orders'],
      ['#customers', 'view-customer-list'],
      ['#bot', 'view-auto-bot'],
      ['#stock-warning', 'view-stock-warning'],
      ['#copy', 'view-copy-products'],
      ['#shops', 'view-shop-list'],
      ['#orders', 'view-order-list'],
      ['#products', 'view-product-list'],
      ['#pos', 'view-pos-list'],
      ['#pos-create', 'view-pos-create'],
      ['#chat', 'view-omnichannel-chat'],
      ['#staff', 'view-organization-members'],
      ['#scan', 'view-scan-packing'],
      ['#video', 'view-recorder'],
      ['#sales-statistics', 'view-sales-statistics'],
    ];
    assert.deepEqual(expectedMap.map(x => x[1]).sort(), ALL_DASHBOARD_VIEWS.slice().sort(), 'Expected hash map must cover exact 19 ALL_DASHBOARD_VIEWS');
    const allViews = [...ALL_DASHBOARD_VIEWS];
    const panels = new Map<string, any>();
    for (const v of allViews) {
      panels.set(v, { id: v, innerHTML: '', style: { display: 'none' }, classList: { add: () => {}, remove: () => {}, contains: () => false }, closest: () => null, appendChild: () => {}, insertBefore: () => {}, setAttribute: () => {}, getAttribute: () => null });
    }
    const pushLog: string[] = [];
    const toasts: string[] = [];
    let currentHash = '';
    const winListeners: Record<string, Function[]> = {};
    const bodyAttrs = new Map<string, string>();
    const documentMock: any = {
      body: {
        setAttribute: (k: string, v: string) => bodyAttrs.set(k, v),
        getAttribute: (k: string) => bodyAttrs.get(k) || null,
        classList: { add: () => {}, remove: () => {}, contains: () => false },
      },
      activeElement: null,
      getElementById: (id: string) => panels.get(id) || null,
      querySelector: () => null,
      querySelectorAll: (sel: string) => (sel === '.view-panel' ? [...panels.values()] : []),
      addEventListener: () => {},
      createElement: () => ({ id: '', innerHTML: '', style: {}, setAttribute: () => {}, appendChild: () => {}, classList: { add: () => {}, remove: () => {}, contains: () => false } }),
    };
    const windowMock: any = {
      innerWidth: 1366,
      innerHeight: 900,
      location: {
        get hash() { return currentHash; },
        set hash(v: string) { currentHash = v; },
        search: '',
        href: '/dashboard',
      },
      history: {
        pushState: (_s: any, _t: string, url: string) => {
          currentHash = url;
          pushLog.push(url);
        },
        replaceState: (_s: any, _t: string, url: string) => {
          currentHash = url;
        },
      },
      OmiHubAdminGate: {
        resolveApiBaseUrl: () => 'http://127.0.0.1:8787',
        getStaffToken: () => 'jwt',
        clearAllSessionData: () => {},
        redirectToLogin: () => {},
        clearSessionAndRedirectToLogin: () => {},
      },
      showToast: (msg: string) => { toasts.push(msg); },
      omihubLiveApi: { request: async () => ({ ok: true, status: 200, json: { success: true, data: {} } }) },
      fetch: async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ success: true, data: {} }) }),
      addEventListener: (ev: string, fn: Function) => { (winListeners[ev] ||= []).push(fn); },
      scrollTo: () => {},
      __OMIHUB_AUTH_SHELL__: { user: { role: 'ADMIN' }, navigation: { allowedViews: allViews, defaultView: 'view-sales-statistics' } },
    };
    windowMock.document = documentMock;
    const ctx = vm.createContext({ window: windowMock, document: documentMock, console, setTimeout, clearTimeout, Set, Map, Array, Object, String, Number, Boolean, URLSearchParams });
    vm.runInContext(bootstrapJs, ctx, { filename: 'omihub-live-bootstrap.js' });
    await windowMock.OmiHubDashboardBootstrap.mountAndStart(windowMock.__OMIHUB_AUTH_SHELL__);

    for (const [hash, expectedView] of expectedMap) {
      const [resolvedView] = windowMock.OmiHubDashboardBootstrap.resolveViewFromHash(hash);
      assert.equal(resolvedView, expectedView, `resolveViewFromHash(${hash}) must resolve ${expectedView}`);
      assert.ok(ALL_DASHBOARD_VIEWS.includes(resolvedView), `${resolvedView} must be a canonical view in ALL_DASHBOARD_VIEWS`);
    }
    assert.equal(windowMock.OmiHubDashboardBootstrap.resolveViewFromHash('#pos-ship')[0], 'view-pos-create', '#pos-ship must route to canonical view-pos-create');

    const pushBefore = pushLog.length;
    windowMock.switchMainView('view-order-list', 'Đơn bán');
    windowMock.switchMainView('view-product-list', 'Sản phẩm');
    assert.deepEqual(pushLog.slice(pushBefore), ['#order-list', '#products']);
    assert.equal(windowMock.state.activeView, 'view-product-list');

    // Simulate browser Back firing BOTH popstate and hashchange -> switches ONCE with 0 duplicate history or toast
    const countBeforePop = pushLog.length;
    const toastBeforePop = toasts.length;
    currentHash = '#order-list';
    for (const fn of winListeners['popstate'] || []) fn();
    for (const fn of winListeners['hashchange'] || []) fn();
    assert.equal(windowMock.state.activeView, 'view-order-list');
    assert.equal(pushLog.length, countBeforePop, 'popstate/hashchange must push 0 new history entries');
    assert.equal(toasts.length - toastBeforePop, 1, 'Coalesced popstate + hashchange must trigger switchMainView/showToast ONLY ONCE');

    // Simulate Forward via hashchange -> switches cleanly without duplicate history entry
    currentHash = '#shops';
    for (const fn of winListeners['hashchange'] || []) fn();
    assert.equal(windowMock.state.activeView, 'view-shop-list');
    assert.equal(pushLog.length, countBeforePop, 'hashchange must push 0 new history entries');
    await new Promise(r => setTimeout(r, 25));
  });

  it('TC-R39-SHELL-UNIT-05: all switchMainView literals in BE shell and FE modules target canonical ALL_DASHBOARD_VIEWS (no view-recorder-list / view-print-history)', () => {
    const part2Ts = fs.readFileSync(path.resolve(process.cwd(), 'services/app/src/modules/auth/shell/dashboard-shell-part2.ts'), 'utf8');
    const orderFulfillmentJs = fs.readFileSync(path.resolve(process.cwd(), 'apps/fe/js/orders/order-fulfillment.js'), 'utf8');
    const canonicalSet = new Set(ALL_DASHBOARD_VIEWS);
    const sourcesToAudit: Array<[string, string]> = [
      ['dashboard-shell-part1.ts', part1Ts],
      ['dashboard-shell-part2.ts', part2Ts],
      ['order-fulfillment.js', orderFulfillmentJs],
      ['omihub-live-bootstrap.js', bootstrapJs],
    ];
    for (const [label, content] of sourcesToAudit) {
      for (const m of content.matchAll(/switchMainView\(\s*(['"])([^'"]+)\1/g)) {
        const targetViewId = m[2];
        assert.ok(
          canonicalSet.has(targetViewId),
          `${label}: switchMainView('${targetViewId}') targets a non-canonical/missing view`
        );
      }
    }
    assert.ok(part1Ts.includes("switchMainView('view-recorder', 'Tra Cứu Video Đóng Gói R2')"));
    assert.ok(orderFulfillmentJs.includes("switchMainView('view-recorder', 'Tra Cứu Video Đóng Gói')"));
    assert.ok(orderFulfillmentJs.includes("switchMainView('view-print-tasks', 'Lịch Sử In Đơn')"));
  });
});
