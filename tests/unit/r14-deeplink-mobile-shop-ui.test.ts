import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

describe('R14 Direct Deep Link & Mobile Responsive Shop UI', () => {
  const htmlPath = path.resolve(process.cwd(), 'apps/fe/dashboard.html');
  const html = fs.readFileSync(htmlPath, 'utf8');

  it('TC-R14-UNIT-01: contains handleHashRouting function supporting #shops and #view-shop-list', () => {
    assert.ok(html.includes('function handleHashRouting()'), 'handleHashRouting must be defined');
    assert.ok(html.includes("hash === '#shops'"), 'handleHashRouting must check #shops');
    assert.ok(html.includes("switchMainView('view-shop-list'"), 'handleHashRouting must call switchMainView for shop list');
    assert.ok(html.includes("window.addEventListener('hashchange', handleHashRouting)"), 'Must listen to hashchange event');
  });

  it('TC-R14-UNIT-02: automatically activates hash router on DOMContentLoaded and readyState', () => {
    assert.ok(html.includes("handleHashRouting();"), 'handleHashRouting must be called during initialization');
    assert.ok(html.includes("if (typeof handleHashRouting === 'function') handleHashRouting();"), 'handleHashRouting must be hooked to DOM ready state');
  });

  it('TC-R14-UNIT-03: contains responsive mobile styling for shop cards and reachable action CTA', () => {
    assert.ok(html.includes('#view-shop-list .data-card'), 'Must style #view-shop-list .data-card');
    assert.ok(html.includes('#shop-table-tbody tr'), 'Must style #shop-table-tbody tr for mobile');
    assert.ok(html.includes('#shop-table-tbody tr td:nth-child(9) button'), 'Must style mobile action button');
    assert.ok(html.includes('overflow-x: auto'), 'Must allow horizontal overflow scroll or card wrapping');
  });
});
