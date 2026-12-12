import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

describe('R15 / R39 Standalone Staff Login UX & Contract Validation', () => {
  const loginJs = fs.readFileSync(path.resolve(process.cwd(), 'apps/fe/js/auth/login-page.js'), 'utf8');
  const adminGateJs = fs.readFileSync(path.resolve(process.cwd(), 'apps/fe/js/auth/admin-gate.js'), 'utf8');
  const gateBootJs = fs.readFileSync(path.resolve(process.cwd(), 'apps/fe/js/dashboard/omihub-gate-boot.js'), 'utf8');
  const ownerAccessJs = fs.readFileSync(path.resolve(process.cwd(), 'apps/fe/js/auth/owner-access.js'), 'utf8');

  it('TC-R15-UNIT-01: standalone login-page.js validates required email and password fields locally', () => {
    assert.ok(loginJs.includes('if (!email || !password)'), 'Must check email and password');
    assert.ok(loginJs.includes('Vui lòng nhập đầy đủ Email và Mật khẩu!'), 'Must display required validation error');
  });

  it('TC-R15-UNIT-02: session-required banner uses the same OmiHub account wording as staff and Owner login', () => {
    assert.ok(
      loginJs.includes("Vui lòng đăng nhập bằng tài khoản OmiHub được cấp để tiếp tục.") &&
        !loginJs.includes('Vui lòng đăng nhập tài khoản quản trị để tiếp tục.'),
      'Must not label every staff/Owner login as an administrator-only account'
    );
  });

  it('TC-R15-UNIT-03: login-page.js parses error envelope object message without [object Object]', () => {
    assert.ok(
      loginJs.includes("err && typeof err === 'object'") && loginJs.includes('err.message || err.code || fallback'),
      'Must extract object message or code instead of coercing error object to [object Object]'
    );
  });

  it('TC-R15-UNIT-04: stores omihub_staff_token via OmiHubAdminGate and navigates safely on success', () => {
    assert.ok(
      adminGateJs.includes("STAFF_TOKEN_KEY = 'omihub_staff_token'") && adminGateJs.includes('window.localStorage.setItem(STAFF_TOKEN_KEY'),
      'Must store staff JWT token in localStorage via OmiHubAdminGate'
    );
    assert.ok(
      loginJs.includes('gate.setStaffToken(res.json.data.token)') && loginJs.includes('window.location.replace(buildTargetAfterLogin())'),
      'Must persist token and redirect to sanitized intended path after login'
    );
  });

  it('TC-R15-UNIT-05: login flow does not auto-fallback to bootstrap-admin and loads verified owner-access flow post-auth', () => {
    assert.ok(
      !loginJs.includes('/api/v1/auth/bootstrap-admin'),
      'Must NOT silently fallback to public bootstrap-admin on login failure'
    );
    assert.ok(
      gateBootJs.includes('./js/auth/owner-access.js'),
      'omihub-gate-boot.js must load modular owner-access.js controller post-auth'
    );
    assert.ok(
      ownerAccessJs.includes('owner_setup_token') &&
        ownerAccessJs.includes('history.replaceState') &&
        ownerAccessJs.includes('/api/v1/auth/owner-setup/verify') &&
        ownerAccessJs.includes('/api/v1/auth/owner-setup/complete'),
      'owner-access.js must capture one-time setup token in memory, scrub URL, verify, and complete password setup'
    );
  });

  it('TC-R15-UNIT-06: forwards app-shell features, skips /owner-setup/status when disabled or memoized 404, and renders gated notice cleanly', () => {
    assert.ok(
      gateBootJs.includes('features: payload.features || null'),
      'omihub-gate-boot.js must forward payload.features into window.__OMIHUB_AUTH_SHELL__'
    );
    assert.ok(
      ownerAccessJs.includes('getOwnerSetupFlag') &&
        ownerAccessJs.includes('ownerSetupEndpointUnavailable') &&
        ownerAccessJs.includes('ownerSetupFlag !== false') &&
        ownerAccessJs.includes('status === 404') &&
        ownerAccessJs.includes('owner-setup-gated-notice'),
      'owner-access.js must avoid 404 probes when ownerSetupEnabled is false or unavailable and render clean gated notice'
    );
  });
});
