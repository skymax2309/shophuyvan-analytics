import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const root = new URL('..', import.meta.url);
const read = (path) => readFile(new URL(path, root), 'utf8');

const [page, sidebar, router, core, listing, syncSettings, details, contentEditor, bulk, styles, contentEditorStyles, workflowStyles, syncStyles, authGuard] = await Promise.all([
  read('apps/fe/pages/admin-products.html'),
  read('apps/fe/layout/sidebar.html'),
  read('apps/fe/js/admin/shops/shop-management-router.js'),
  read('apps/fe/js/admin/shops/shop-management-core.js'),
  read('apps/fe/js/admin/shops/shop-management-listing.js'),
  read('apps/fe/js/admin/shops/shop-management-sync-settings.js'),
  read('apps/fe/js/admin/shops/shop-management-details.js'),
  read('apps/fe/js/admin/shops/shop-management-content-editor.js'),
  read('apps/fe/js/admin/shops/shop-management-bulk-price.js'),
  read('apps/fe/css/admin/shops/shop-management.css'),
  read('apps/fe/css/admin/shops/shop-management-content-editor.css'),
  read('apps/fe/css/admin/shops/shop-management-workflows.css'),
  read('apps/fe/css/admin/shops/shop-sync-settings.css'),
  read('apps/fe/js/auth/auth-guard.js')
]);

for (const asset of [
  'css/admin/shops/shop-management.css',
  'css/admin/shops/shop-management-workflows.css',
  'css/admin/shops/shop-sync-settings.css',
  'css/admin/shops/shop-management-content-editor.css',
  'js/admin/shops/shop-management-core.js',
  'js/admin/shops/shop-management-listing.js',
  'js/admin/shops/shop-management-sync-settings.js',
  'js/admin/shops/shop-management-content-editor.js',
  'js/admin/shops/shop-management-details.js',
  'js/admin/shops/shop-management-bulk-price.js',
  'js/admin/shops/shop-management-router.js'
]) assert.match(page, new RegExp(asset.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));

for (const legacy of [
  'shop-api-template.js', 'shop-list-view.js', 'shop-list.css',
  'var-core.js', 'var-actions.js', 'var-modals.js', 'catalog-summary.js',
  'catalog-preview.js', 'catalog-editors.js', 'shop-status-render.js',
  'shop-runner-helper.js', 'shop-api-actions.js', 'admin-products-inline-1.js'
]) assert.ok(!page.includes(legacy), `legacy shop runtime is still loaded: ${legacy}`);

for (const hash of ['#shop-list', '#shop-link-sku', '#shop-update-products', '#shop-bulk-price']) {
  assert.ok(sidebar.includes(`data-shell-hash="${hash}"`), `sidebar is missing ${hash}`);
  assert.ok(router.includes(`'${hash.slice(1)}'`), `router is missing ${hash}`);
}

assert.match(core, /\/api\/core\/shops\?limit=500/);
assert.doesNotMatch(core, /const platforms = \[\s*['"]/, 'Shop list must not enumerate marketplace providers.');
assert.match(core, /\/api\/core\/shops\/\$\{encodeURIComponent\(shopId\)\}\/summary/);
assert.match(core, /\/api\/shops\/sync-settings/);
assert.match(core, /async function saveShopSyncSettings/);
assert.match(core, /\/api\/sync-variations/);
assert.match(core, /\/api\/products\/catalog-write-preview/);
assert.match(core, /\/api\/products\/update-promo-prices/);
assert.match(core, /execute:\s*true/);

assert.match(listing, /shop-management-slot/);
assert.doesNotMatch(listing, /sm-page-head/, 'Shop list must not reintroduce a large page header.');
assert.match(listing, /function configurationCell/);
assert.match(listing, /data-sm-action/);
assert.match(syncSettings, /state\.shop\.connect_url \|\| state\.shop\.shop_connect_url/,
  'The connection action must only be rendered from a Shop Core URL.');
assert.doesNotMatch(listing, /sm-overflow-menu|toggle-menu|open-bulk/,
  'The shop list must not reopen SKU, product, or bulk-price menus.');
assert.match(listing, /region: 'all'/, 'Shop list must not default to an empty regional subset.');
assert.match(listing, /sync_settings\?\./);
assert.match(listing, /Đồng bộ đơn hàng/);
assert.match(listing, /Đồng bộ tồn kho/);
assert.match(listing, /sm-sync-config-button/);
assert.match(listing, /open-sync-settings/);
assert.match(listing, /enabled_inherited/);
assert.match(listing, /Không áp dụng/);
assert.doesNotMatch(listing, /Chưa cấu hình/,
  'A shared running schedule must not be rendered as an unconfigured operator state.');
assert.match(listing, /sm-skeleton-row/);
assert.match(listing, /const WORKFLOW_CONFIG/, 'Each Shop Management route needs an explicit workflow specification.');
assert.match(listing, /function pickerRow/, 'Link SKU and product update must use a picker row instead of a legacy fallback row.');
assert.doesNotMatch(listing, /legacyRow/, 'The legacy non-list row must be removed to prevent configuration controls from leaking into pickers.');
assert.match(listing, /'link':\s*\{[\s\S]*?Liên kết SKU/);
assert.match(listing, /'update':\s*\{[\s\S]*?Cập nhật sản phẩm/);
assert.match(listing, /data-sm-action="open-workflow"/);
assert.match(listing, /#\$\{spec\.route\}/, 'Picker actions must route directly to a selected shop workspace.');
assert.match(listing, /sm-workflow-heading/);
assert.match(listing, /sm-picker-action/);

assert.match(syncSettings, /saveShopSyncSettings/);
assert.match(syncSettings, /Lưu thay đổi đồng bộ/);
assert.match(syncSettings, /Xác nhận lưu/);
assert.match(syncSettings, /function changes/);
assert.match(syncSettings, /state\.saving/);
assert.doesNotMatch([core, listing, syncSettings, details, bulk].join('\n'), /window\.(?:confirm|alert)\s*\(/,
  'Shop Management must use in-page confirmation instead of native dialogs.');

assert.match(details, /mapVariation/);
assert.match(details, /confirm-map/);
assert.match(details, /confirm-unmap/);
assert.match(details, /function listingItemId/);
assert.match(details, /function groupListings/);
assert.match(details, /sm-listing-table/);
assert.match(details, /Ảnh · Tên sản phẩm · Mô tả/);
assert.match(details, /data-item-id/);
assert.match(details, /variantCount/);
assert.doesNotMatch(details, /data-sm-detail-field|open-product-preview|toggle-row|toggle-all|revert-row|confirm-product-update|Tên phân loại|Giá bán|Tạo lúc|Cập nhật lúc|state\.drafts|state\.selected|api\.updateVariation/,
  'Product Update must not retain hidden SKU-level edit controls.');
assert.doesNotMatch(core, /async function updateVariation|updateVariation,/,
  'The obsolete Product Update variation-write helper must be removed.');
assert.match(contentEditor, /Áp dụng cho \$\{esc\(format\.count\(count\)\)\} biến thể/);
assert.match(contentEditor, /function contentSourceLabel/);
assert.doesNotMatch(contentEditor, /content\?\.source\?\.source_label/,
  'The product editor must not expose an internal source label to operators.');
assert.match(contentEditorStyles, /pce-listing-context/);
assert.match(bulk, /pushMarketplace/);
assert.match(bulk, /pushingLive/);

assert.match(styles, /@media \(max-width: 600px\)/);
assert.match(styles, /sm-drawer-footer/);
assert.match(styles, /sm-listing-table/);
assert.match(styles, /sm-listing-card/);
assert.match(styles, /@media \(max-width: 900px\) \{[\s\S]*?\.sm-listing-table \{ min-width: 0; \}[\s\S]*?nth-child\(2\) \{ display: none; \}/,
  'Tablet Product Update must preserve the action column instead of clipping it.');
assert.match(workflowStyles, /\.sm-table:not\(\.sm-listing-table\)/,
  'The generic workflow table width must not override Product Update at tablet size.');
assert.doesNotMatch(styles, /width: min\(100%, 1040px\)/,
  'Shop Management must not keep the narrow 1040px workspace cap.');
assert.doesNotMatch(styles, /sm-workspace--detail \{ max-width: 1180px; \}/,
  'Product Update must not keep the narrow 1180px detail cap.');
assert.match(workflowStyles, /owner: shop-management-workflows/);
assert.match(workflowStyles, /--shv-shop-bg/);
assert.match(workflowStyles, /--shv-shop-success-bg/);
assert.match(workflowStyles, /sm-sync-state--on/);
assert.match(workflowStyles, /sm-button--primary:disabled/);
assert.match(workflowStyles, /sm-workflow-heading/);
assert.match(workflowStyles, /sm-picker-action/);
assert.match(workflowStyles, /@media \(max-width: 900px\)/);
assert.match(workflowStyles, /@media \(max-width: 600px\)/);
assert.match(syncStyles, /sm-sync-toggle-card/);
assert.match(syncStyles, /sm-sync-config-button/);
assert.match(syncStyles, /sm-mobile-sync-row/);
assert.match(syncStyles, /@media \(max-width: 600px\)/);

assert.match(core, /getShopeeAppConfigs/);
assert.match(core, /\/api\/shops\/api-configs/);
assert.match(core, /\/api\/shops\/shopee-app-config/);
assert.match(syncSettings, /saveShopeeAppConfig/);
assert.match(syncSettings, /Live Partner Key mới/);
assert.match(syncStyles, /sm-api-tabs/);
assert.match(syncStyles, /box-sizing: border-box/);
assert.match(page, /auth-guard\.js\?v=account-widget-20260725a/);
assert.match(page, /shop-management-listing\.js\?v=shop-settings-cp033/);
assert.match(page, /shop-management-workflows\.css\?v=shop-management-workflows-20260726a/);
assert.match(page, /shop-management-sync-settings\.js\?v=shop-settings-cp040/);
assert.match(page, /shop-sync-settings\.css\?v=shop-settings-cp039/);
assert.match(page, /shop-management\.css\?v=shop-management-20260726h/);
assert.match(page, /shop-management-core\.js\?v=shop-settings-cp033/);
assert.match(page, /shop-management-details\.js\?v=shop-management-20260726d/);
assert.match(page, /shop-management-content-editor\.js\?v=shop-content-editor-20260726b/);
assert.match(page, /shop-management-content-editor\.css\?v=shop-content-editor-20260726b/);
assert.match(authGuard, /async function getCurrentUser\(\)\s*\{[\s\S]*?try\s*\{/);
assert.match(authGuard, /catch\s*\{[\s\S]*?return null/);

process.stdout.write('Shop Management UI source checks passed.' + '\n');