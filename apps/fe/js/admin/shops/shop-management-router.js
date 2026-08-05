(() => {
  const management = window.ShopManagement = window.ShopManagement || {};
  const supported = new Set(['shop-list', 'shop-link-sku', 'shop-update-products', 'shop-bulk-price']);

  function parsedHash() {
    const parts = String(window.location.hash || '').replace(/^#/, '').split('/').filter(Boolean);
    return { view: parts[0] || 'shop-list', platform: parts[1] || '', shopId: decodeURIComponent(parts.slice(2).join('/')) };
  }
  function hideLegacyPanes() {
    document.querySelectorAll('.tab-pane').forEach((pane) => pane.classList.remove('active'));
    document.getElementById('shop-management-slot')?.classList.add('active');
    document.body.classList.add('shop-management-active');
  }
  function showInvoice() {
    document.body.classList.remove('shop-management-active');
    document.getElementById('shop-management-slot')?.classList.remove('active');
    if (typeof window.switchTab === 'function') window.switchTab('invoice');
  }
  function route() {
    const hash = String(window.location.hash || '').replace(/^#/, '');
    if (hash === 'invoice') return showInvoice();
    const target = parsedHash();
    const view = target.view === 'shops' || target.view === 'variations' ? 'shop-list' : target.view;
    if (!supported.has(view)) {
      window.history.replaceState(null, '', '#shop-list');
      return route();
    }
    hideLegacyPanes();
    if (view === 'shop-list') return management.Listing?.mount('list');
    if (view === 'shop-link-sku') return target.shopId
      ? management.Details?.load('sku', target.platform, target.shopId)
      : management.Listing?.mount('link');
    if (view === 'shop-update-products') return target.shopId
      ? management.Details?.load('update', target.platform, target.shopId)
      : management.Listing?.mount('update');
    if (view === 'shop-bulk-price') return management.BulkPrice?.mount(target.platform, target.shopId);
  }
  function openShopList() { if (window.location.hash !== '#shop-list') window.location.hash = '#shop-list'; return route(); }

  window.setShopApiView = openShopList;
  window.loadShopWarehouses = openShopList;
  window.renderShopWarehouses = openShopList;
  window.addEventListener('hashchange', route);
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', route, { once: true });
  else route();
  management.Router = { route };
})();
