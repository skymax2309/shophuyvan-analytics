import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

describe('R14 Direct Deep Link & Mobile Responsive Shop UI', () => {
  const bootstrapJs = fs.readFileSync(path.resolve(process.cwd(), 'apps/fe/js/dashboard/omihub-live-bootstrap.js'), 'utf8');
  const gateCss = fs.readFileSync(path.resolve(process.cwd(), 'apps/fe/css/dashboard-gate-shell.css'), 'utf8');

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
});
