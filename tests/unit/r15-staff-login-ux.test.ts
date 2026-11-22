import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

describe('R15 Staff Login UX & Contract Validation', () => {
  const htmlPath = path.resolve(process.cwd(), 'apps/fe/dashboard.html');
  const html = fs.readFileSync(htmlPath, 'utf8');

  it('TC-R15-UNIT-01: submitOmihubStaffLogin validates required email and password fields locally', () => {
    assert.ok(html.includes("if (!email || !password)"), 'Must check email and password');
    assert.ok(html.includes('Vui lòng nhập đầy đủ Email và Mật khẩu!'), 'Must display required validation error');
  });

  it('TC-R15-UNIT-02: submitOmihubStaffLogin parses error envelope object message without [object Object]', () => {
    assert.ok(
      html.includes("typeof res.json?.error === 'object' ? (res.json?.error?.message || res.json?.error?.code) : res.json?.error"),
      'Must extract object message or code instead of coercing error object to [object Object]'
    );
  });

  it('TC-R15-UNIT-03: stores omihub_staff_token in localStorage and triggers hydrateFromLiveApi on success', () => {
    assert.ok(
      html.includes("window.localStorage.setItem('omihub_staff_token', res.json.data.token)"),
      'Must store staff JWT token in localStorage'
    );
    assert.ok(
      html.includes("await hydrateFromLiveApi();"),
      'Must re-hydrate data from live API after login'
    );
  });

  it('TC-R15-UNIT-04: dashboard.html does not auto-fallback to bootstrap-admin and loads verified owner-access flow', () => {
    const ownerAccessPath = path.resolve(process.cwd(), 'apps/fe/js/auth/owner-access.js');
    const ownerAccessJs = fs.readFileSync(ownerAccessPath, 'utf8');

    assert.ok(
      !html.includes("apiRequest('POST', '/api/v1/auth/bootstrap-admin'"),
      'Must NOT silently fallback to public bootstrap-admin on login failure'
    );
    assert.ok(
      html.includes('./js/auth/owner-access.js'),
      'dashboard.html must load modular owner-access.js controller'
    );
    assert.ok(
      ownerAccessJs.includes('owner_setup_token') &&
        ownerAccessJs.includes('history.replaceState') &&
        ownerAccessJs.includes('/api/v1/auth/owner-setup/verify') &&
        ownerAccessJs.includes('/api/v1/auth/owner-setup/complete'),
      'owner-access.js must capture one-time setup token in memory, scrub URL, verify, and complete password setup'
    );
  });
});
