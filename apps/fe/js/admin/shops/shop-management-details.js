(() => {
  const management = window.ShopManagement = window.ShopManagement || {};
  const { api, format, notify } = management;
  let state = {};

  function root() { return document.getElementById('shop-management-slot'); }
  function detailTitle() { return state.kind === 'sku' ? 'Liên kết SKU' : 'Cập nhật sản phẩm'; }
  function shopKey() { return state.shop?.shop_name || state.shop?.configured_alias || state.shopId; }
  function productName(row) { return format.text(row.product_name || row.variation_name, 'Sản phẩm chưa có tên'); }
  function productSub(row) { return [row.variation_name, row.platform_sku].filter(Boolean).join(' · '); }
  function listingItemId(row) {
    return String(row?.platform_item_id || row?.item_id || row?.product_id || '').trim();
  }
  function listingTitle(row) {
    return format.text(row?.product_name || row?.variation_name, 'Sản phẩm chưa có tên');
  }
  function groupListings(rows) {
    const listings = new Map();
    let missingSequence = 0;
    for (const row of rows || []) {
      const itemId = listingItemId(row);
      const key = itemId || `missing-listing-${row?.id || ++missingSequence}`;
      if (!listings.has(key)) {
        listings.set(key, {
          key,
          itemId,
          title: listingTitle(row),
          imageUrl: row?.image_url || row?.thumbnail || '',
          variantCount: 0
        });
      }
      const listing = listings.get(key);
      listing.variantCount += 1;
      if (!listing.imageUrl && (row?.image_url || row?.thumbnail)) listing.imageUrl = row.image_url || row.thumbnail;
      if (listing.title === 'Sản phẩm chưa có tên' && listingTitle(row) !== listing.title) listing.title = listingTitle(row);
    }
    return [...listings.values()];
  }
  function matches(row) {
    const query = String(state.query || '').trim().toLowerCase();
    const status = state.filter || 'all';
    const statusMatches = status === 'all' || String(row.map_status || '').toLowerCase() === status;
    const haystack = [row.product_name, row.variation_name, row.platform_sku, row.internal_sku].filter(Boolean).join(' ').toLowerCase();
    return statusMatches && (!query || haystack.includes(query));
  }
  function matchesListing(row) {
    const query = String(state.query || '').trim().toLowerCase();
    if (!query) return true;
    return [row.product_name, row.variation_name, row.platform_sku, row.internal_sku]
      .filter(Boolean)
      .join(' ')
      .toLowerCase()
      .includes(query);
  }
  function visibleListings() { return groupListings(state.rows.filter(matchesListing)); }
  function back() { window.location.hash = state.kind === 'sku' ? '#shop-link-sku' : '#shop-update-products'; }
  function topbar() {
    const description = state.kind === 'sku'
      ? 'Chọn SKU nội bộ, sau đó xác nhận liên kết.'
      : 'Chỉnh sửa ảnh, tên sản phẩm và mô tả. Thay đổi được lưu nháp nội bộ, chưa gửi lên sàn.';
    return `<header class="sm-detail-head"><button type="button" class="sm-back" data-sm-detail-action="back" aria-label="Quay lại">←</button><div><span class="sm-detail-eyebrow">${format.escapeHtml(format.platformLabel(state.platform))} · ${detailTitle()}</span><h1>${format.escapeHtml(format.shopName(state.shop || { shop_name: state.shopId }))}</h1><p>${description}</p></div></header>`;
  }
  function productCell(row) {
    const image = row.image_url ? `<img src="${format.escapeHtml(row.image_url)}" alt="">` : '<span class="sm-product-image-placeholder">SP</span>';
    return `<div class="sm-product-cell">${image}<div><strong title="${format.escapeHtml(productName(row))}">${format.escapeHtml(productName(row))}</strong><span title="${format.escapeHtml(productSub(row))}">${format.escapeHtml(productSub(row))}</span></div></div>`;
  }
  function mapStatus(row) {
    const value = format.text(row.map_status, 'Chưa xác định');
    const kind = String(value).toLowerCase() === 'mapped' ? 'ok' : (String(value).toLowerCase() === 'unmapped' ? 'warn' : 'neutral');
    const label = String(value).toLowerCase() === 'mapped' ? 'Đã liên kết' : (String(value).toLowerCase() === 'unmapped' ? 'Chưa liên kết' : value);
    return `<span class="sm-status sm-status--${kind}">${format.escapeHtml(label)}</span>`;
  }
  function listingCell(listing) {
    const image = listing.imageUrl
      ? `<img src="${format.escapeHtml(listing.imageUrl)}" alt="">`
      : '<span class="sm-product-image-placeholder">SP</span>';
    const variants = listing.variantCount > 1
      ? `<span class="sm-listing-variant-count">${format.escapeHtml(format.count(listing.variantCount))} biến thể</span>`
      : '';
    return `<div class="sm-listing-product">${image}<div><strong title="${format.escapeHtml(listing.title)}">${format.escapeHtml(listing.title)}</strong>${variants}</div></div>`;
  }
  function contentAction(listing) {
    if (!listing.itemId) return '<span class="sm-content-unavailable">Chưa có bài đăng để chỉnh sửa</span>';
    return `<button type="button" class="sm-button sm-button--primary sm-content-edit" data-sm-detail-action="open-content-editor" data-item-id="${format.escapeHtml(listing.itemId)}" aria-label="Sửa nội dung cho ${format.escapeHtml(listing.title)}">✎ Sửa nội dung</button>`;
  }
  function detailSkeleton() {
    return `<section class="shop-management-page"><div class="sm-workspace sm-workspace--detail"><div class="sm-page-skeleton"><span></span><span></span><span></span><span></span><span></span></div></div></section>`;
  }
  function mapAction(row, disabled, mobile = false) {
    const mapped = String(row.map_status || '').toLowerCase() === 'mapped';
    if (!mapped) return `<button type="button" class="${mobile ? 'sm-button' : 'sm-inline-action'}" data-sm-detail-action="open-map" data-id="${row.id}" ${disabled}>Liên kết SKU</button>`;
    return `<div class="sm-link-actions"><button type="button" class="sm-inline-action" data-sm-detail-action="open-map" data-id="${row.id}" ${disabled}>Đổi liên kết</button><button type="button" class="sm-inline-action sm-inline-action--danger" data-sm-detail-action="request-unmap" data-id="${row.id}" ${disabled}>Hủy liên kết</button></div>`;
  }
  function skuView() {
    const rows = state.rows.filter(matches);
    const disabled = state.mapConfirming ? 'disabled' : '';
    return `${topbar()}<div class="sm-detail-tools"><div class="sm-filter-tabs">${[['all', 'Tất cả'], ['mapped', 'Đã liên kết'], ['unmapped', 'Chưa liên kết']].map(([key, label]) => `<button type="button" class="sm-filter-tab ${state.filter === key ? 'is-active' : ''}" data-sm-detail-action="filter" data-filter="${key}" ${disabled}>${label}</button>`).join('')}</div><label class="sm-search"><span>⌕</span><input type="search" data-sm-detail-search value="${format.escapeHtml(state.query)}" placeholder="Tìm sản phẩm..." ${disabled}></label></div><div class="sm-table-panel"><div class="sm-table-wrap"><table class="sm-table sm-product-table sm-product-table--sku"><thead><tr><th>Sản phẩm</th><th>SKU nội bộ</th><th>Trạng thái</th><th></th></tr></thead><tbody>${rows.length ? rows.map((row) => `<tr><td>${productCell(row)}</td><td><code>${format.escapeHtml(format.text(row.internal_sku))}</code></td><td>${mapStatus(row)}</td><td>${mapAction(row, disabled)}</td></tr>`).join('') : '<tr><td colspan="4"><div class="sm-empty"><strong>Không có sản phẩm phù hợp.</strong><span>Thử đổi bộ lọc hoặc từ khóa tìm kiếm.</span></div></td></tr>'}</tbody></table></div><div class="sm-card-list">${rows.map((row) => `<article class="sm-mobile-card">${productCell(row)}${mapStatus(row)}<code>${format.escapeHtml(format.text(row.internal_sku))}</code>${mapAction(row, disabled, true)}</article>`).join('') || '<div class="sm-empty"><strong>Không có sản phẩm phù hợp.</strong></div>'}</div></div>${mapPanel()}${unmapPanel()}`;
  }
  function mapPanel() {
    const row = state.mappingId ? state.rows.find((item) => Number(item.id) === Number(state.mappingId)) : null;
    if (!row) return '';
    const query = String(state.internalQuery || '').toLowerCase();
    const candidates = (state.internalRows || []).filter((item) => [item.sku, item.product_name].filter(Boolean).join(' ').toLowerCase().includes(query)).slice(0, 80);
    const chosen = candidates.find((item) => String(item.sku) === String(state.mapSelection));
    const busy = state.mapConfirming;
    const list = state.internalLoading
      ? '<div class="sm-internal-skeleton"><span></span><span></span><span></span><span></span></div>'
      : (candidates.length ? candidates.map((item) => `<button type="button" class="${String(item.sku) === String(state.mapSelection) ? 'is-selected' : ''}" data-sm-detail-action="select-map-candidate" data-sku="${format.escapeHtml(item.sku)}" ${busy ? 'disabled' : ''}><strong>${format.escapeHtml(item.sku)}</strong><span>${format.escapeHtml(format.text(item.product_name))}</span></button>`).join('') : '<div class="sm-empty"><strong>Không tìm thấy SKU nội bộ.</strong><span>Thử tìm bằng mã SKU hoặc tên sản phẩm.</span></div>');
    return `<div class="sm-drawer-backdrop" data-sm-detail-action="close-map"></div><aside class="sm-drawer" role="dialog" aria-modal="true" aria-label="Liên kết SKU nội bộ"><div class="sm-drawer-head"><div><span>Liên kết SKU nội bộ</span><strong>${format.escapeHtml(productName(row))}</strong></div><button type="button" data-sm-detail-action="close-map" aria-label="Đóng" ${busy ? 'disabled' : ''}>×</button></div><label class="sm-search"><span>⌕</span><input type="search" value="${format.escapeHtml(state.internalQuery || '')}" data-sm-internal-search placeholder="Tìm SKU nội bộ..." ${busy ? 'disabled' : ''}></label><p class="sm-drawer-note">Chọn một SKU nội bộ. Liên kết này sẽ được dùng để nhận diện SKU ở lần đồng bộ tiếp theo.</p><div class="sm-internal-list">${list}</div><footer class="sm-drawer-footer"><span>${chosen ? `Đã chọn: ${format.escapeHtml(chosen.sku)}` : 'Chưa chọn SKU nội bộ'}</span><button type="button" class="sm-button sm-button--primary" data-sm-detail-action="confirm-map" ${chosen && !busy ? '' : 'disabled'}>${busy ? 'Đang liên kết...' : 'Xác nhận liên kết'}</button></footer></aside>`;
  }
  function unmapPanel() {
    const row = state.unmapId ? state.rows.find((item) => Number(item.id) === Number(state.unmapId)) : null;
    if (!row) return '';
    const busy = state.unmapping;
    return `<div class="sm-confirm-backdrop" data-sm-detail-action="close-unmap"></div><section class="sm-confirm-dialog" role="dialog" aria-modal="true" aria-label="Xác nhận hủy liên kết SKU"><div><span>Liên kết SKU</span><strong>Hủy liên kết SKU?</strong></div><p><b>${format.escapeHtml(productName(row))}</b> sẽ không còn dùng SKU nội bộ <code>${format.escapeHtml(format.text(row.internal_sku))}</code> để nhận diện tự động ở lần đồng bộ tiếp theo.</p><div class="sm-confirm-actions"><button type="button" class="sm-button" data-sm-detail-action="close-unmap" ${busy ? 'disabled' : ''}>Quay lại</button><button type="button" class="sm-button sm-button--danger" data-sm-detail-action="confirm-unmap" ${busy ? 'disabled' : ''}>${busy ? 'Đang hủy...' : 'Hủy liên kết'}</button></div></section>`;
  }
  function updateView() {
    const listings = visibleListings();
    const tableRows = listings.length
      ? listings.map((listing) => `<tr class="sm-listing-row"><td class="sm-listing-thumb">${listingCell(listing)}</td><td class="sm-listing-scope"><span>Ảnh · Tên sản phẩm · Mô tả</span></td><td class="sm-listing-action">${contentAction(listing)}</td></tr>`).join('')
      : '<tr><td colspan="3"><div class="sm-empty"><strong>Không có sản phẩm phù hợp.</strong><span>Thử tìm bằng tên sản phẩm.</span></div></td></tr>';
    const cards = listings.map((listing) => `<article class="sm-mobile-card sm-listing-card">${listingCell(listing)}<span class="sm-listing-scope">Ảnh · Tên sản phẩm · Mô tả</span>${contentAction(listing)}</article>`).join('');
    return `${topbar()}<div class="sm-detail-tools sm-detail-tools--listing"><label class="sm-search"><span>⌕</span><input type="search" data-sm-detail-search value="${format.escapeHtml(state.query)}" placeholder="Tìm sản phẩm..." aria-label="Tìm sản phẩm"></label></div><div class="sm-table-panel sm-listing-panel"><div class="sm-table-wrap"><table class="sm-table sm-listing-table"><thead><tr><th>Ảnh / Sản phẩm</th><th>Phạm vi chỉnh sửa</th><th>Thao tác</th></tr></thead><tbody>${tableRows}</tbody></table></div><div class="sm-card-list">${cards || '<div class="sm-empty"><strong>Không có sản phẩm phù hợp.</strong><span>Thử tìm bằng tên sản phẩm.</span></div>'}</div></div>`;
  }
  async function load(kind, platform, shopId) {
    state = { kind, platform, shopId, shop: null, rows: [], filter: 'all', query: '', mappingId: null, internalRows: [], internalQuery: '', internalLoading: false, mapSelection: '', mapConfirming: false, unmapId: null, unmapping: false };
    root().innerHTML = detailSkeleton();
    try {
      state.shop = await api.getShopSummary(platform, shopId);
      state.rows = await api.getShopProducts(platform, shopKey());
      render();
    } catch (error) {
      root().innerHTML = `<section class="shop-management-page"><div class="sm-workspace"><div class="sm-empty"><strong>Chưa tải được dữ liệu shop.</strong><span>Kiểm tra kết nối rồi thử lại.</span><button type="button" class="sm-button sm-button--primary" data-sm-detail-action="retry">Thử lại</button></div></div></section>`;
    }
  }
  function render() { if (root()) root().innerHTML = `<section class="shop-management-page"><div class="sm-workspace sm-workspace--detail">${state.kind === 'sku' ? skuView() : updateView()}</div></section>`; }
  function refocus(selector) {
    requestAnimationFrame(() => {
      const input = root()?.querySelector(selector);
      if (!input) return;
      input.focus();
      input.setSelectionRange?.(input.value.length, input.value.length);
    });
  }
  async function openMap(id) {
    if (state.mapConfirming) return;
    state.mappingId = Number(id);
    state.mapSelection = '';
    state.internalQuery = '';
    state.internalLoading = true;
    render();
    try {
      state.internalRows = await api.getInternalProducts();
    } catch (error) {
      state.internalRows = [];
      notify('Không thể tải danh sách SKU nội bộ. Vui lòng thử lại.', true);
    } finally {
      state.internalLoading = false;
      render();
    }
  }
  async function confirmMap() {
    if (!state.mappingId || !state.mapSelection || state.mapConfirming) return;
    state.mapConfirming = true;
    render();
    try {
      await api.mapVariation(state.mappingId, state.mapSelection);
      state.rows = await api.getShopProducts(state.platform, shopKey());
      state.mappingId = null;
      state.mapSelection = '';
      notify('Đã liên kết SKU và tải lại danh sách.');
    } catch (error) {
      notify('Không thể liên kết SKU. Vui lòng thử lại.', true);
    } finally {
      state.mapConfirming = false;
      render();
    }
  }
  async function confirmUnmap() {
    if (!state.unmapId || state.unmapping) return;
    state.unmapping = true;
    render();
    try {
      await api.unmapVariation(state.unmapId);
      state.rows = await api.getShopProducts(state.platform, shopKey());
      state.unmapId = null;
      notify('Đã hủy liên kết SKU và tải lại danh sách.');
    } catch (error) {
      notify('Không thể hủy liên kết SKU. Vui lòng thử lại.', true);
    } finally {
      state.unmapping = false;
      render();
    }
  }
  function openContentEditor(itemId) {
    const listing = visibleListings().find((item) => String(item.itemId) === String(itemId));
    if (!listing?.itemId) {
      notify('Sản phẩm này chưa có bài đăng để chỉnh sửa nội dung.', true);
      return;
    }
    if (!management.ContentEditor?.open) {
      notify('Không thể mở trình chỉnh sửa nội dung. Vui lòng tải lại trang.', true);
      return;
    }
    management.ContentEditor.open({
      platform: state.platform,
      shop: shopKey(),
      shopId: state.shopId,
      itemId: listing.itemId,
      productName: listing.title,
      variantCount: listing.variantCount
    });
  }
  document.addEventListener('click', async (event) => {
    const target = event.target.closest('[data-sm-detail-action]');
    if (!target) return;
    const action = target.dataset.smDetailAction;
    if (action === 'back') back();
    if (action === 'retry') load(state.kind, state.platform, state.shopId);
    if (action === 'filter') { state.filter = target.dataset.filter; render(); }
    if (action === 'open-map') openMap(target.dataset.id);
    if (action === 'close-map' && !state.mapConfirming) { state.mappingId = null; state.mapSelection = ''; render(); }
    if (action === 'select-map-candidate' && !state.mapConfirming) { state.mapSelection = target.dataset.sku; render(); }
    if (action === 'confirm-map') confirmMap();
    if (action === 'request-unmap' && !state.mapConfirming && !state.unmapping) { state.mappingId = null; state.unmapId = Number(target.dataset.id); render(); }
    if (action === 'close-unmap' && !state.unmapping) { state.unmapId = null; render(); }
    if (action === 'confirm-unmap') confirmUnmap();
    if (action === 'open-content-editor') openContentEditor(target.dataset.itemId);
  });
  document.addEventListener('input', (event) => {
    if (event.target.matches('[data-sm-detail-search]')) { state.query = event.target.value; render(); refocus('[data-sm-detail-search]'); }
    if (event.target.matches('[data-sm-internal-search]')) { state.internalQuery = event.target.value; render(); refocus('[data-sm-internal-search]'); }
  });
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || state.mapConfirming || state.unmapping) return;
    if (state.mappingId !== null) { state.mappingId = null; state.mapSelection = ''; render(); }
    else if (state.unmapId !== null) { state.unmapId = null; render(); }
  });
  management.Details = { load };
})();
