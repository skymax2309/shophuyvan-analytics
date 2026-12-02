/**
 * R39 Slice B Integration Tests: Independent OmiHub Admin Login Gate & Server-Enforced App Shell
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { DatabaseSync } from 'node:sqlite';
import { app as canonicalWorkerApp } from '../../services/app/src/index.ts';
import { StaffAuthService, type StaffRole } from '../../services/app/src/modules/auth/staff-auth.service.ts';
import { buildAuthenticatedAppShell, ALL_DASHBOARD_VIEWS } from '../../services/app/src/modules/auth/app-shell.service.ts';
import { createD1, createR2 } from '../helpers/d1-r2-fixtures.ts';

const MIGRATIONS_DIR = path.resolve(import.meta.dirname, '../../services/app/migrations');
const ANALYTICS_ROOT = path.resolve(import.meta.dirname, '../..');
const JWT_SECRET = 'r39-slice-b-jwt-secret-min-32-chars!!';
const MASTER_KEY = 'r39-slice-b-master-key-min-32-chars!';

function buildFullSqliteDb(): DatabaseSync {
  const sqlite = new DatabaseSync(':memory:');
  const files = readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql'))
    .sort();
  for (const file of files) {
    sqlite.exec(readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8'));
  }
  return sqlite;
}

function createEnv(sqlite: DatabaseSync) {
  const db = createD1(sqlite);
  const { bucket } = createR2();
  return {
    DB: db,
    BUCKET: bucket,
    REPORTS_BUCKET: bucket,
    OMIHUB_JWT_SECRET: JWT_SECRET,
    OMIHUB_MASTER_ENCRYPTION_KEY: MASTER_KEY,
    ALLOWED_ORIGINS: 'https://shophuyvan-analytics.nghiemchihuy.workers.dev,http://127.0.0.1:4173',
  };
}

describe('R39 Slice B — Independent OmiHub Admin Login Gate & Server-Enforced Shell', () => {
  it('fails closed (401 no-store) for all protected routes including app-shell and removed public shop-preview', async () => {
    const sqlite = buildFullSqliteDb();
    const env = createEnv(sqlite);

    const protectedRequests: Array<[string, RequestInit?]> = [
      ['/api/v1/auth/app-shell'],
      ['/api/v1/auth/me'],
      ['/api/v1/public/shop-preview'],
      ['/api/v1/shops'],
      ['/api/v1/orders?month=2026-11'],
      ['/api/v1/dashboard/stats'],
      ['/api/v1/staff'],
      ['/api/v1/orders/arrange-shipment', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }],
    ];

    for (const [pathname, init] of protectedRequests) {
      const res = await canonicalWorkerApp.fetch(new Request(`https://omihub.api${pathname}`, init), env as any);
      assert.equal(res.status, 401, `Expected 401 on unauthenticated ${pathname}, got ${res.status}`);
      assert.equal(
        res.headers.get('cache-control'),
        'no-store',
        `Expected Cache-Control: no-store on ${pathname}`
      );
      const bodyText = await res.text();
      assert.doesNotMatch(bodyText, /view-order-list|view-organization-members|sidebar-nav/);
    }
  });

  it('keeps /health and external OAuth callback routes operational without staff JWT', async () => {
    const sqlite = buildFullSqliteDb();
    const env = createEnv(sqlite);

    const healthRes = await canonicalWorkerApp.fetch(new Request('https://omihub.api/health'), env as any);
    assert.equal(healthRes.status, 200);

    const apiCallback = await canonicalWorkerApp.fetch(
      new Request('https://omihub.api/api/v1/auth/callback/shopee'),
      env as any
    );
    assert.notEqual(apiCallback.status, 401);

    const browserCallback = await canonicalWorkerApp.fetch(
      new Request('https://omihub.api/channels/shopee/callback'),
      env as any
    );
    assert.notEqual(browserCallback.status, 401);
  });

  it('rejects wrong password, logs in ADMIN safely, serves 19-view shellHtml, and revokes on logout or account lock', async () => {
    const sqlite = buildFullSqliteDb();
    const auth = new StaffAuthService(JWT_SECRET);
    const env = createEnv(sqlite);

    const { user: owner } = await auth.createStaffUser(env.DB as any, {
      email: 'owner@shophuyvan.vn',
      password: 'OwnerPass#2026Strong!',
      fullName: 'Owner Admin',
      role: 'ADMIN',
      allowedShopIds: ['*'],
      operatorId: 'test_seed',
    });

    const badLogin = await canonicalWorkerApp.fetch(
      new Request('https://omihub.api/api/v1/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'owner@shophuyvan.vn', password: 'WrongPassword!' }),
      }),
      env as any
    );
    assert.equal(badLogin.status, 401);
    assert.equal(badLogin.headers.get('cache-control'), 'no-store');

    const goodLogin = await canonicalWorkerApp.fetch(
      new Request('https://omihub.api/api/v1/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'owner@shophuyvan.vn', password: 'OwnerPass#2026Strong!' }),
      }),
      env as any
    );
    assert.equal(goodLogin.status, 200);
    assert.equal(goodLogin.headers.get('cache-control'), 'no-store');
    const loginPayload = (await goodLogin.json()) as any;
    const token = loginPayload.data.token as string;
    assert.ok(token && token.split('.').length === 3);
    assert.equal(loginPayload.data.user.role, 'ADMIN');
    assert.equal(loginPayload.data.user.password_hash, undefined);

    const shellRes = await canonicalWorkerApp.fetch(
      new Request('https://omihub.api/api/v1/auth/app-shell', {
        headers: { Authorization: `Bearer ${token}` },
      }),
      env as any
    );
    assert.equal(shellRes.status, 200);
    assert.ok(String(shellRes.headers.get('cache-control') || '').includes('no-store'));
    const shellBody = (await shellRes.json()) as any;
    assert.equal(shellBody.data.navigation.role, 'ADMIN');
    assert.equal(shellBody.data.navigation.allowedViews.length, 19);
    for (const viewId of ALL_DASHBOARD_VIEWS) {
      assert.ok(shellBody.data.navigation.allowedViews.includes(viewId), `ADMIN missing ${viewId}`);
      assert.ok(shellBody.data.shellHtml.includes(`id="${viewId}"`), `ADMIN shellHtml missing panel ${viewId}`);
    }
    assert.ok(!shellBody.data.shellHtml.includes('id="loginModal"'));
    assert.ok(!shellBody.data.shellHtml.includes('Shop Mẹ & Bé'));
    const openDivs = (shellBody.data.shellHtml.match(/<div\b/g) || []).length;
    const closeDivs = (shellBody.data.shellHtml.match(/<\/div>/g) || []).length;
    assert.equal(openDivs, closeDivs, `Unbalanced <div> tags in ADMIN shellHtml: open=${openDivs}, close=${closeDivs}`);

    // Logout immediately invalidates existing token via token_version increment
    const logoutRes = await canonicalWorkerApp.fetch(
      new Request('https://omihub.api/api/v1/auth/logout', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      }),
      env as any
    );
    assert.equal(logoutRes.status, 200);

    const afterLogoutShell = await canonicalWorkerApp.fetch(
      new Request('https://omihub.api/api/v1/auth/app-shell', {
        headers: { Authorization: `Bearer ${token}` },
      }),
      env as any
    );
    assert.equal(afterLogoutShell.status, 401);
    assert.equal(afterLogoutShell.headers.get('cache-control'), 'no-store');

    // Fresh login succeeds again, then account deactivation immediately invalidates
    const relogin = await canonicalWorkerApp.fetch(
      new Request('https://omihub.api/api/v1/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'owner@shophuyvan.vn', password: 'OwnerPass#2026Strong!' }),
      }),
      env as any
    );
    assert.equal(relogin.status, 200);
    const token2 = ((await relogin.json()) as any).data.token as string;

    sqlite.prepare("UPDATE users SET status = 'DISABLED' WHERE id = ?").run(owner.id);
    const lockedShell = await canonicalWorkerApp.fetch(
      new Request('https://omihub.api/api/v1/auth/app-shell', {
        headers: { Authorization: `Bearer ${token2}` },
      }),
      env as any
    );
    assert.equal(lockedShell.status, 401);
  });

  it('physically strips disallowed admin/management views and nav markup for non-ADMIN roles', async () => {
    const sqlite = buildFullSqliteDb();
    const auth = new StaffAuthService(JWT_SECRET);
    const env = createEnv(sqlite);

    const nonAdminRoles: StaffRole[] = ['PACKER', 'CSKH', 'OPERATOR', 'WAREHOUSE_LEAD', 'SHIPPER', 'CASHIER'];
    for (const role of nonAdminRoles) {
      const email = `${role.toLowerCase()}@shophuyvan.vn`;
      await auth.createStaffUser(env.DB as any, {
        email,
        password: 'StaffPass#2026Strong!',
        fullName: `${role} User`,
        role,
        allowedShopIds: ['shop_1'],
        operatorId: 'test_seed',
      });

      const loginRes = await canonicalWorkerApp.fetch(
        new Request('https://omihub.api/api/v1/auth/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email, password: 'StaffPass#2026Strong!' }),
        }),
        env as any
      );
      assert.equal(loginRes.status, 200);
      const token = ((await loginRes.json()) as any).data.token as string;

      const shellRes = await canonicalWorkerApp.fetch(
        new Request('https://omihub.api/api/v1/auth/app-shell', {
          headers: { Authorization: `Bearer ${token}` },
        }),
        env as any
      );
      assert.equal(shellRes.status, 200);
      const data = ((await shellRes.json()) as any).data;
      assert.ok(!data.navigation.allowedViews.includes('view-organization-members'), `${role} must not allow members view`);
      assert.ok(!data.shellHtml.includes('id="view-organization-members"'), `${role} shellHtml leaked members panel`);
      assert.ok(!data.shellHtml.includes("switchView('view-organization-members'"), `${role} shellHtml leaked members nav`);

      if (role === 'PACKER') {
        assert.ok(!data.shellHtml.includes('id="view-shop-list"'), 'PACKER shellHtml leaked shop-list view');
        assert.ok(!data.shellHtml.includes('id="modal-connect-shop"'), 'PACKER shellHtml leaked connect-shop modal');
      }
    }

    // Fail-closed on unrecognized role: direct builder exposes 0 views and /app-shell returns 403
    const unknownRoleToken = await auth.issueJwt(
      {
        id: 'usr_unknown_role',
        email: 'unknown@shophuyvan.vn',
        fullName: 'Unknown Role',
        role: 'UNRECOGNIZED_ROLE' as StaffRole,
        allowedShopIds: ['*'],
        status: 'ACTIVE',
        createdAt: Date.now(),
      },
      { tv: 1, sv: 1 }
    );
    sqlite
      .prepare(
        `INSERT INTO users (id, tenant_id, email, password_hash, full_name, role, allowed_shop_ids_json, status, created_at, updated_at)
         VALUES ('usr_unknown_role', 'inhouse_default', 'unknown@shophuyvan.vn', 'h', 'Unknown Role', 'UNRECOGNIZED_ROLE', '["*"]', 'ACTIVE', ?, ?)`
      )
      .run(Date.now(), Date.now());
    const unknownShellRes = await canonicalWorkerApp.fetch(
      new Request('https://omihub.api/api/v1/auth/app-shell', {
        headers: { Authorization: `Bearer ${unknownRoleToken}` },
      }),
      env as any
    );
    assert.equal(unknownShellRes.status, 403);
    const directUnknownShell = buildAuthenticatedAppShell({
      sub: 'usr_unknown_role',
      email: 'unknown@shophuyvan.vn',
      fullName: 'Unknown Role',
      role: 'UNRECOGNIZED_ROLE' as StaffRole,
      allowedShopIds: ['*'],
      iat: 1,
      exp: 9999999999,
      tv: 1,
      sv: 1,
    });
    assert.deepEqual(directUnknownShell.navigation.allowedViews, []);
    assert.doesNotMatch(directUnknownShell.shellHtml, /id="view-sales-statistics"|id="view-shop-list"/);
  });

  it('serves zero business shell, navigation, or sample data in public static HTML entrypoints and sanitizes redirect paths', () => {
    const rootDash = readFileSync(path.join(ANALYTICS_ROOT, 'dashboard.html'), 'utf8');
    const feDash = readFileSync(path.join(ANALYTICS_ROOT, 'apps/fe/dashboard.html'), 'utf8');
    const feIndex = readFileSync(path.join(ANALYTICS_ROOT, 'apps/fe/index.html'), 'utf8');
    const feLogin = readFileSync(path.join(ANALYTICS_ROOT, 'apps/fe/login.html'), 'utf8');

    assert.equal(rootDash, feDash, 'Root dashboard.html and apps/fe/dashboard.html must stay byte-identical');
    assert.ok(Buffer.byteLength(feDash, 'utf8') < 4096, 'Public dashboard.html must remain a tiny auth boot shell');

    for (const [name, html] of [
      ['apps/fe/dashboard.html', feDash],
      ['apps/fe/index.html', feIndex],
      ['apps/fe/login.html', feLogin],
    ]) {
      assert.doesNotMatch(
        html,
        /id="view-order-list"|id="view-organization-members"|id="view-shop-list"|sidebar-nav|Shop Mẹ & Bé/,
        `${name} leaked dashboard markup`
      );
    }

    const adminGateJs = readFileSync(path.join(ANALYTICS_ROOT, 'apps/fe/js/auth/admin-gate.js'), 'utf8');
    const storageMap = new Map<string, string>();
    const fakeWindow: any = {
      location: { origin: 'https://shophuyvan-analytics.nghiemchihuy.workers.dev', pathname: '/login', search: '', hash: '' },
      localStorage: {
        getItem: (k: string) => storageMap.get(k) ?? null,
        setItem: (k: string, v: string) => storageMap.set(k, String(v)),
        removeItem: (k: string) => storageMap.delete(k),
      },
      sessionStorage: {
        getItem: () => null,
        setItem: () => {},
        removeItem: () => {},
      },
      addEventListener: () => {},
      fetch: async () => ({ status: 200, ok: true, json: async () => ({}) }),
      URL,
      URLSearchParams,
      Set,
      AbortController,
    };
    const fakeDocument = {
      getElementById: () => null,
      addEventListener: () => {},
    };
    vm.runInNewContext(adminGateJs, { window: fakeWindow, document: fakeDocument, URL, URLSearchParams, Set, AbortController });
    const gate = fakeWindow.OmiHubAdminGate;
    assert.ok(gate);
    assert.equal(gate.sanitizeReturnPath('/dashboard#orders'), '/dashboard#orders');
    assert.equal(gate.sanitizeReturnPath('/dashboard.html?month=2026-11#orders'), '/dashboard.html?month=2026-11#orders');
    assert.equal(gate.sanitizeReturnPath('//evil.example/phish'), '/dashboard');
    assert.equal(gate.sanitizeReturnPath('/a/..//evil.example/steal'), '/dashboard');
    assert.equal(gate.sanitizeReturnPath('/./..//evil.example'), '/dashboard');
    assert.equal(gate.sanitizeReturnPath('/a/..///evil.example'), '/dashboard');
    assert.equal(gate.sanitizeReturnPath('/login/'), '/dashboard');
    assert.equal(gate.sanitizeReturnPath('/login.html/'), '/dashboard');
    assert.equal(gate.sanitizeReturnPath('/pages/login/'), '/dashboard');
    assert.equal(gate.sanitizeReturnPath('https://evil.example/phish'), '/dashboard');
    assert.equal(gate.sanitizeReturnPath('/login?next=/dashboard'), '/dashboard');
    assert.equal(gate.sanitizeReturnPath('javascript:alert(1)'), '/dashboard');
  });

  it('confirms legacy HTML pages and auth-guard fallback stay physically deleted, leaving only server-gated OmiHub entrypoints', async () => {
    const { existsSync } = await import('node:fs');
    for (const removedLegacy of [
      'apps/fe/pages',
      'apps/fe/settings.html',
      'apps/fe/sw.js',
      'apps/fe/service-worker.js',
    ]) {
      assert.equal(existsSync(path.join(ANALYTICS_ROOT, removedLegacy)), false, `${removedLegacy} must be physically deleted`);
    }
    const rootHtml = readdirSync(path.join(ANALYTICS_ROOT, 'apps/fe')).filter((f) => f.endsWith('.html')).sort();
    assert.deepEqual(rootHtml, ['dashboard.html', 'index.html', 'login.html']);
    for (const htmlFile of ['index.html', 'login.html', 'dashboard.html']) {
      const content = readFileSync(path.join(ANALYTICS_ROOT, 'apps/fe', htmlFile), 'utf8');
      assert.doesNotMatch(content, /auth-guard\.js/);
    }
  });
});
