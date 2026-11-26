import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

describe('R14 Direct Deep Link & Mobile Responsive Shop UI', () => {
  const bootstrapJs = fs.readFileSync(path.resolve(process.cwd(), 'apps/fe/js/dashboard/omihub-live-bootstrap.js'), 'utf8');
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
});
