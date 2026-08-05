(() => {
  const management = window.ShopManagement = window.ShopManagement || {};
  const { api, format, platforms } = management;
  const state = { rows: [], platform: 'all', region: 'all', query: '', view: 'list', loading: false, error: '' };

  const WORKFLOW_CONFIG = {
    'list': {
      key: 'list',
      columns: 6,
      headings: ['STT', 'Tên shop', 'Trạng thái API', 'Đồng bộ đơn hàng', 'Đồng bộ tồn kho', 'Cấu hình']
    },
    'link': {
      key: 'link',
      route: 'shop-link-sku',
      title: 'Liên kết SKU',
      description: 'Chọn shop để ghép SKU sản phẩm sàn với SKU trong kho.',
      actionLabel: 'Liên kết SKU',
      actionIcon: '↗',
      actionTone: 'link',
      columns: 5,
      headings: ['STT', 'Tên shop', 'Hành động', 'Trạng thái', 'Đồng bộ tồn kho']
    },
    'update': {
      key: 'update',
      route: 'shop-update-products',
      title: 'Cập nhật sản phẩm',
      description: 'Chọn shop để xem, đối chiếu và cập nhật thông tin sản phẩm an toàn.',
      actionLabel: 'Cập nhật sản phẩm',
      actionIcon: '↑',
      actionTone: 'update',
      columns: 5,
      headings: ['STT', 'Tên shop', 'Hành động', 'Trạng thái', 'Đồng bộ tồn kho']
    }
  };

  function root() { return document.getElementById('shop-management-slot'); }
  function workflowSpec() { return WORKFLOW_CONFIG[state.view] || WORKFLOW_CONFIG.list; }
  function countFor(platform) { return platform === 'all' ? state.rows.length : state.rows.filter((shop) => shop.platform === platform).length; }
  function regionCount(region) { return state.rows.filter((shop) => String(shop.shop_region || '').toLowerCase() === region).length; }
  function visibleRows() {
    const query = state.query.trim().toLowerCase();
    return state.rows
      .filter((shop) => {
        const platformMatches = state.platform === 'all' || shop.platform === state.platform;
        const regionMatches = state.region === 'all' || String(shop.shop_region || '').toLowerCase() === state.region;
        const haystack = [format.shopName(shop), shop.configured_alias, shop.shop_name].filter(Boolean).join(' ').toLowerCase();
        return platformMatches && regionMatches && (!query || haystack.includes(query));
      })
      .sort((left, right) => String(right.last_sync_at || '').localeCompare(String(left.last_sync_at || '')));
  }
  function platformTabs() {
    const entries = [['all', 'Tất cả'], ...platforms.map((platform) => [platform, format.platformLabel(platform)])];
    return `<div class="sm-platform-tabs" role="tablist" aria-label="Lọc sàn">${entries.map(([key, label]) => `
      <button type="button" class="sm-platform-tab ${state.platform === key ? 'is-active' : ''}" data-sm-action="platform" data-platform="${key}" role="tab" aria-selected="${state.platform === key}">
        <span>${format.escapeHtml(label)}</span><b>${format.count(countFor(key))}</b>
      </button>`).join('')}</div>`;
  }
  function regionTabs() {
    const entries = [
      ['all', 'Tất cả', state.rows.length],
      ['domestic', 'Trong nước', regionCount('domestic')],
      ['international', 'Quốc tế', regionCount('international')]
    ];
    return `<div class="sm-region-chips" role="tablist" aria-label="Lọc khu vực">${entries.map(([key, label, total]) => `
      <button type="button" class="sm-region-chip ${state.region === key ? 'is-active' : ''}" data-sm-action="region" data-region="${key}" role="tab" aria-selected="${state.region === key}">${format.escapeHtml(label)} <b>${format.count(total)}</b></button>`).join('')}</div>`;
  }
  function status(shop) {
    const mode = String(shop.api_status || '').toLowerCase();
    const tone = mode === 'api_active' ? 'ok' : (mode === 'api_needs_auth' ? 'warn' : 'neutral');
    return `<span class="sm-status sm-status--${tone}">${format.escapeHtml(format.shopStatus(shop))}</span>`;
  }
  function connectionStatus(shop) {
    if (shop.api_capability === null || shop.api_capability === undefined || shop.api_capability === '') {
      return '<span class="sm-status sm-status--neutral">Đang tải</span>';
    }
    if (shop.api_capability === 'official_api') return '<span class="sm-status sm-status--ok">Có API</span>';
    if (shop.api_capability === 'await_api_auth') return '<span class="sm-status sm-status--warn">Chờ kết nối</span>';
    return '<span class="sm-status sm-status--neutral">Tham chiếu tay</span>';
  }
  function syncCell(shop, action) {
    const setting = shop.sync_settings?.[action];
    if (!setting || !setting.available || setting.state === 'not_applicable') {
      return '<span class="sm-sync-state sm-sync-state--na">Không áp dụng</span>';
    }
    const labels = {
      enabled_inherited: ['Đang bật', 'Theo lịch chung'],
      enabled_configured: ['Đang bật', 'Đã cấu hình'],
      disabled_configured: ['Đang tắt', 'Đã cấu hình'],
      disabled_default: ['Chưa bật', 'Chưa có lịch']
    };
    const [title, note] = labels[setting.state] || ['Chưa rõ', ''];
    const tone = setting.enabled ? 'on' : (setting.state === 'disabled_default' ? 'idle' : 'off');
    return `<span class="sm-sync-state sm-sync-state--${tone}"><i aria-hidden="true"></i><span>${title}</span>${note ? `<small>${note}</small>` : ''}</span>`;
  }
  function shopCell(shop) {
    return `<div class="sm-shop-cell"><span class="sm-platform-mark sm-platform-mark--${format.escapeHtml(shop.platform)}">${format.escapeHtml(format.platformLabel(shop.platform))}</span><strong>${format.escapeHtml(format.shopName(shop))}</strong></div>`;
  }
  function shopIdentity(shop) {
    return format.text(shop.shop_id || shop.api_shop_id || shop.shop_name, '');
  }
  function configurationCell(shop) {
    const connectUrl = format.text(shop.connect_url || shop.shop_connect_url, '');
    const label = format.text(shop.connection_label, shop.api_capability === 'official_api' ? 'Đã kết nối' : 'Chưa hỗ trợ API');
    const title = format.text(shop.connection_title, '');
    if (shop.api_capability === 'await_api_auth' && connectUrl) {
      return `<a class="sm-button sm-button--primary sm-connect-action" href="${format.escapeHtml(connectUrl)}" title="${format.escapeHtml(title)}"><span aria-hidden="true">↗</span> ${format.escapeHtml(label)}</a>`;
    }
    if (shop.api_capability === 'official_api') {
      return `<button type="button" class="sm-button sm-sync-config-button" data-sm-action="open-sync-settings" data-platform="${format.escapeHtml(shop.platform)}" data-shop-id="${format.escapeHtml(shopIdentity(shop))}">Cấu hình</button>`;
    }
    return `<span class="sm-inline-static" title="${format.escapeHtml(title)}" aria-disabled="true">${format.escapeHtml(label)}</span>`;
  }
  function inlineSearch() {
    return `<label class="sm-inline-search"><span aria-hidden="true">⌕</span><input type="search" value="${format.escapeHtml(state.query)}" placeholder="Tìm kiếm shop" data-sm-search ${state.loading ? 'disabled' : ''}></label>`;
  }
  function listRow(shop, index) {
    return `<tr><td>${index + 1}</td><td>${shopCell(shop)}</td><td>${status(shop)}</td><td>${syncCell(shop, 'order')}</td><td>${syncCell(shop, 'inventory')}</td><td class="sm-config-cell">${configurationCell(shop)}</td></tr>`;
  }
  function pickerActionCell(shop, spec) {
    const identity = shopIdentity(shop);
    if (!identity) {
      return `<span class="sm-picker-action sm-picker-action--${spec.actionTone} is-disabled" aria-disabled="true" title="Đang tải thông tin shop">${format.escapeHtml(spec.actionLabel)}</span>`;
    }
    return `<button type="button" class="sm-picker-action sm-picker-action--${spec.actionTone}" data-sm-action="open-workflow" data-platform="${format.escapeHtml(shop.platform)}" data-shop-id="${format.escapeHtml(identity)}"><span aria-hidden="true">${spec.actionIcon}</span>${format.escapeHtml(spec.actionLabel)}</button>`;
  }
  function pickerRow(shop, index, spec) {
    return `<tr><td>${index + 1}</td><td>${shopCell(shop)}</td><td class="sm-picker-action-cell">${pickerActionCell(shop, spec)}</td><td>${connectionStatus(shop)}</td><td>${syncCell(shop, 'inventory')}</td></tr>`;
  }
  function mobileCard(shop, index, spec) {
    const listSync = spec.key === 'list'
      ? `<div class="sm-mobile-sync-row"><span>Đơn hàng</span>${syncCell(shop, 'order')}</div><div class="sm-mobile-sync-row"><span>Tồn kho</span>${syncCell(shop, 'inventory')}</div>`
      : `<div class="sm-mobile-sync-row"><span>Trạng thái</span>${connectionStatus(shop)}</div><div class="sm-mobile-sync-row"><span>Đồng bộ tồn kho</span>${syncCell(shop, 'inventory')}</div>`;
    const action = spec.key === 'list' ? configurationCell(shop) : pickerActionCell(shop, spec);
    return `<article class="sm-mobile-card sm-mobile-card--${spec.key}"><div class="sm-mobile-card-head"><span class="sm-card-index">${index + 1}</span>${shopCell(shop)}${spec.key === 'list' ? status(shop) : ''}</div><div class="sm-mobile-sync">${listSync}</div><div class="sm-mobile-card-actions">${action}</div></article>`;
  }
  function workflowHeading(spec) {
    if (spec.key === 'list') return '';
    return `<header class="sm-workflow-heading"><div><span class="sm-workflow-kicker">QUẢN LÝ SHOP</span><h1>${format.escapeHtml(spec.title)}</h1><p>${format.escapeHtml(spec.description)}</p></div></header>`;
  }
  function tableHeadings(spec) {
    return `<tr>${spec.headings.map((heading, index) => {
      const className = index === 1 ? 'sm-shop-heading' : (heading === 'Cấu hình' ? 'sm-action-heading' : '');
      const content = index === 1 ? `${format.escapeHtml(heading)} ${inlineSearch()}` : format.escapeHtml(heading);
      return `<th class="${className}">${content}</th>`;
    }).join('')}</tr>`;
  }
  function table() {
    const rows = visibleRows();
    const spec = workflowSpec();
    const skeletonRows = Array.from({ length: 6 }, () => `<tr class="sm-skeleton-row">${Array.from({ length: spec.columns }, () => '<td><span></span></td>').join('')}</tr>`).join('');
    const rowMarkup = state.loading ? skeletonRows : (rows.length
      ? rows.map((shop, index) => spec.key === 'list' ? listRow(shop, index) : pickerRow(shop, index, spec)).join('')
      : `<tr><td colspan="${spec.columns}"><div class="sm-empty"><strong>Chưa có shop phù hợp.</strong><span>Thử đổi bộ lọc hoặc từ khóa tìm kiếm.</span></div></td></tr>`);
    const cards = state.loading
      ? '<div class="sm-card-skeletons"><span></span><span></span><span></span></div>'
      : (rows.map((shop, index) => mobileCard(shop, index, spec)).join('') || '<div class="sm-empty"><strong>Chưa có shop phù hợp.</strong><span>Thử đổi bộ lọc hoặc từ khóa tìm kiếm.</span></div>');
    return `<div class="sm-table-panel">${state.error ? '<div class="sm-list-error"><span>Không tải được danh sách shop.</span><button type="button" data-sm-action="retry">Thử lại</button></div>' : ''}<div class="sm-table-wrap"><table class="sm-table sm-shop-sync-table sm-shop-sync-table--${spec.key}"><thead>${tableHeadings(spec)}</thead><tbody>${rowMarkup}</tbody></table></div><div class="sm-card-list">${cards}</div></div>`;
  }
  function render() {
    const host = root();
    if (!host) return;
    const spec = workflowSpec();
    host.innerHTML = `<section class="shop-management-page" aria-label="Quản lý shop"><div class="sm-workspace sm-workspace--listing sm-workspace--${spec.key}">${workflowHeading(spec)}<div class="sm-list-topbar">${platformTabs()}</div>${regionTabs()}${table()}</div></section>`;
  }
  function refocusSearch() {
    requestAnimationFrame(() => {
      const input = root()?.querySelector('[data-sm-search]');
      if (!input) return;
      input.focus();
      input.setSelectionRange?.(input.value.length, input.value.length);
    });
  }
  async function refresh() {
    if (state.loading) return;
    state.loading = true;
    state.error = '';
    render();
    try {
      state.rows = await api.getShops();
    } catch {
      state.error = 'load_failed';
    } finally {
      state.loading = false;
      render();
    }
  }
  async function mount(view) {
    state.view = WORKFLOW_CONFIG[view] ? view : 'list';
    state.query = '';
    await refresh();
  }
  function findShop(target) {
    const platform = String(target.dataset.platform || '').toLowerCase();
    const shopId = String(target.dataset.shopId || '').toLowerCase();
    return state.rows.find((shop) => shop.platform === platform && [shop.shop_id, shop.api_shop_id, shop.shop_name].map((value) => String(value || '').toLowerCase()).includes(shopId)) || null;
  }
  document.addEventListener('click', (event) => {
    const target = event.target.closest('[data-sm-action]');
    if (!target) return;
    const action = target.dataset.smAction;
    if (action === 'platform') { state.platform = target.dataset.platform; render(); }
    else if (action === 'region') { state.region = target.dataset.region; render(); }
    else if (action === 'retry') refresh();
    else if (action === 'open-workflow') {
      const spec = workflowSpec();
      const platform = String(target.dataset.platform || '');
      const shopId = String(target.dataset.shopId || '');
      if (spec.route && platform && shopId) window.location.hash = `#${spec.route}/${encodeURIComponent(platform)}/${encodeURIComponent(shopId)}`;
    } else if (action === 'open-sync-settings') {
      const shop = findShop(target);
      if (shop) management.SyncSettings?.open(shop, refresh);
    }
  });
  document.addEventListener('input', (event) => {
    if (event.target.matches('[data-sm-search]')) {
      state.query = event.target.value;
      render();
      refocusSearch();
    }
  });
  management.Listing = { mount, refresh };
})();
