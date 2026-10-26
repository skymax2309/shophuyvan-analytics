(() => {
  const management = window.ShopManagement = window.ShopManagement || {};
  const { api, format, notify, platforms } = management;
  const state = {
    shops: [], platform: '', shop: '', rows: [], selected: new Set(), field: 'stock', operator: 'gte', condition: '', newPrice: '',
    preview: null, previewItems: [], loading: false, previewing: false, savingInternal: false, pushingLive: false, selectionNote: ''
  };

  function root() { return document.getElementById('shop-management-slot'); }
  function currentShops() { return state.shops.filter((shop) => shop.platform === state.platform); }
  function productName(row) { return format.text(row.product_name || row.variation_name, 'Sản phẩm chưa có tên'); }
  function isBusy() { return state.loading || state.previewing || state.savingInternal || state.pushingLive; }
  function clearPreview() { state.preview = null; state.previewItems = []; }
  function conditionMatches(row) {
    const target = format.number(state.condition);
    if (target === null) return false;
    const source = state.field === 'price' ? format.number(row.discount_price ?? row.price) : format.number(row.stock);
    if (source === null) return false;
    if (state.operator === 'gt') return source > target;
    if (state.operator === 'gte') return source >= target;
    if (state.operator === 'lt') return source < target;
    if (state.operator === 'lte') return source <= target;
    return source === target;
  }
  function selectedRows() { return state.rows.filter((row) => state.selected.has(Number(row.id))); }
  function productCell(row) {
    return `<div class="sm-product-cell">${row.image_url ? `<img src="${format.escapeHtml(row.image_url)}" alt="">` : '<span class="sm-product-image-placeholder">SP</span>'}<div><strong title="${format.escapeHtml(productName(row))}">${format.escapeHtml(productName(row))}</strong><span title="${format.escapeHtml([row.variation_name, row.platform_sku].filter(Boolean).join(' · '))}">${format.escapeHtml([row.variation_name, row.platform_sku].filter(Boolean).join(' · '))}</span></div></div>`;
  }
  function shopOptions() {
    return currentShops().map((shop) => {
      const value = shop.shop_name || shop.configured_alias || shop.shop_id;
      return `<option value="${format.escapeHtml(value)}" ${state.shop === value ? 'selected' : ''}>${format.escapeHtml(format.shopName(shop))}</option>`;
    }).join('');
  }
  function selectedShopValue(platform, shopId) {
    const target = String(shopId || '');
    const matched = state.shops.find((shop) => shop.platform === platform && [shop.shop_id, shop.shop_name, shop.configured_alias, shop.shop_display_name].some((value) => String(value || '') === target));
    return matched ? (matched.shop_name || matched.configured_alias || matched.shop_id || '') : '';
  }
  function render() {
    const busy = isBusy();
    const canApply = format.number(state.condition) !== null;
    const canPreview = selectedRows().length > 0 && format.number(state.newPrice) !== null && format.number(state.newPrice) > 0;
    const selectionLabel = state.selectionNote || (selectedRows().length ? 'Chọn SKU trong bảng hoặc áp dụng điều kiện.' : 'Chưa có SKU nào được chọn.');
    root().innerHTML = `<section class="shop-management-page"><div class="sm-workspace sm-workspace--bulk"><header class="sm-page-head"><div><span class="sm-page-kicker">Quản lý shop</span><h1>Sửa giá hàng loạt</h1><p>Chọn SKU, xem trước thay đổi, sau đó quyết định lưu nội bộ hoặc gửi lên sàn.</p></div><span class="sm-last-updated">${state.shop ? `${format.escapeHtml(format.platformLabel(state.platform))} · ${format.escapeHtml(state.shop)}` : 'Chọn sàn và shop'}</span></header><div class="sm-bulk-builder"><label>Sàn<select data-sm-bulk-field="platform" ${busy ? 'disabled' : ''}>${platforms.map((platform) => `<option value="${platform}" ${state.platform === platform ? 'selected' : ''}>${format.escapeHtml(format.platformLabel(platform))}</option>`).join('')}</select></label><label>Shop<select data-sm-bulk-field="shop" ${busy ? 'disabled' : ''}><option value="">Chọn shop</option>${shopOptions()}</select></label><label>Trường<select data-sm-bulk-field="field" ${busy ? 'disabled' : ''}><option value="stock" ${state.field === 'stock' ? 'selected' : ''}>Tồn kho</option><option value="price" ${state.field === 'price' ? 'selected' : ''}>Giá hiện tại</option></select></label><label>Điều kiện<select data-sm-bulk-field="operator" ${busy ? 'disabled' : ''}><option value="gte" ${state.operator === 'gte' ? 'selected' : ''}>≥</option><option value="gt" ${state.operator === 'gt' ? 'selected' : ''}>></option><option value="lte" ${state.operator === 'lte' ? 'selected' : ''}>≤</option><option value="lt" ${state.operator === 'lt' ? 'selected' : ''}><</option><option value="eq" ${state.operator === 'eq' ? 'selected' : ''}>=</option></select></label><label>Giá trị<input type="number" min="0" value="${format.escapeHtml(state.condition)}" data-sm-bulk-field="condition" placeholder="Nhập tại đây" ${busy ? 'disabled' : ''}></label><button type="button" class="sm-button" data-sm-bulk-action="apply-condition" ${canApply && state.rows.length && !busy ? '' : 'disabled'}>Áp dụng</button></div><div class="sm-bulk-toolbar"><label class="sm-field"><span>Giá khuyến mãi mới</span><input type="number" min="1" value="${format.escapeHtml(state.newPrice)}" data-sm-bulk-field="newPrice" placeholder="Nhập giá áp dụng" ${busy ? 'disabled' : ''}></label><div class="sm-selection-actions"><span>Đã chọn <b>${selectedRows().length}</b> SKU</span><button type="button" class="sm-button sm-button--ghost" data-sm-bulk-action="clear-selection" ${selectedRows().length && !busy ? '' : 'disabled'}>Bỏ chọn tất cả</button><button type="button" class="sm-button sm-button--primary" data-sm-bulk-action="preview" ${canPreview && !busy ? '' : 'disabled'}>${state.previewing ? 'Đang kiểm tra...' : 'Xem trước'}</button></div></div><p class="sm-selection-note">${format.escapeHtml(selectionLabel)}</p>${state.shop ? productGrid() : '<div class="sm-empty"><strong>Chọn shop để mở bảng giá.</strong><span>Giá và tồn được tải theo dữ liệu đã đồng bộ của shop.</span></div>'}${previewPanel() || ''}</div></section>`;
  }
  function productGrid() {
    if (state.loading) {
      return '<div class="sm-table-panel"><div class="sm-table-wrap"><table class="sm-table sm-product-table"><tbody><tr class="sm-skeleton-row"><td><span></span></td><td><span></span></td><td><span></span></td><td><span></span></td><td><span></span></td></tr><tr class="sm-skeleton-row"><td><span></span></td><td><span></span></td><td><span></span></td><td><span></span></td><td><span></span></td></tr><tr class="sm-skeleton-row"><td><span></span></td><td><span></span></td><td><span></span></td><td><span></span></td><td><span></span></td></tr></tbody></table></div><div class="sm-card-skeletons"><span></span><span></span><span></span></div></div>';
    }
    const disabled = isBusy() ? 'disabled' : '';
    const allSelected = state.rows.length > 0 && state.rows.every((row) => state.selected.has(Number(row.id)));
    return `<div class="sm-table-panel"><div class="sm-table-wrap"><table class="sm-table sm-product-table"><thead><tr><th><input type="checkbox" data-sm-bulk-action="toggle-all" aria-label="Chọn tất cả" ${allSelected ? 'checked' : ''} ${disabled}></th><th>Sản phẩm</th><th class="sm-number-cell">Tồn kho</th><th class="sm-number-cell">Giá bán</th><th>SKU</th></tr></thead><tbody>${state.rows.length ? state.rows.map((row) => `<tr><td><input type="checkbox" data-sm-bulk-action="toggle-row" data-id="${row.id}" ${state.selected.has(Number(row.id)) ? 'checked' : ''} aria-label="Chọn SKU" ${disabled}></td><td>${productCell(row)}</td><td class="sm-number-cell">${format.escapeHtml(format.count(row.stock))}</td><td class="sm-number-cell">${format.escapeHtml(format.money(row.discount_price ?? row.price))}</td><td><code>${format.escapeHtml(format.text(row.platform_sku))}</code></td></tr>`).join('') : '<tr><td colspan="5"><div class="sm-empty"><strong>Chưa có SKU cho shop này.</strong><span>Thử làm mới dữ liệu shop rồi kiểm tra lại.</span></div></td></tr>'}</tbody></table></div><div class="sm-card-list">${state.rows.map((row) => `<article class="sm-mobile-card"><label><input type="checkbox" data-sm-bulk-action="toggle-row" data-id="${row.id}" ${state.selected.has(Number(row.id)) ? 'checked' : ''} ${disabled}> Chọn SKU</label>${productCell(row)}<span>Tồn: <b>${format.escapeHtml(format.count(row.stock))}</b></span><span>Giá: <b>${format.escapeHtml(format.money(row.discount_price ?? row.price))}</b></span><code>${format.escapeHtml(format.text(row.platform_sku))}</code></article>`).join('') || '<div class="sm-empty"><strong>Chưa có SKU cho shop này.</strong></div>'}</div></div>`;
  }
  function previewPanel() {
    if (!state.preview) return '';
    const rows = Array.isArray(state.preview.rows) ? state.preview.rows : [];
    const readyRows = rows.filter((row) => Number(row.can_send_now) === 1 && row.promotion_core?.live_action);
    const blockedRows = rows.filter((row) => !readyRows.includes(row));
    const busy = state.savingInternal || state.pushingLive;
    return `<section class="sm-preview" role="dialog" aria-modal="true" aria-label="Xem trước sửa giá hàng loạt"><div class="sm-preview-head"><div><span>Xem trước thay đổi</span><strong>${format.escapeHtml(format.count(rows.length))} dòng đã được kiểm tra</strong></div><button type="button" data-sm-bulk-action="close-preview" ${busy ? 'disabled' : ''}>×</button></div><p>“Lưu giá nội bộ” chỉ cập nhật giá khuyến mãi trong hệ thống. “Gửi giá lên sàn” là bước riêng và chỉ chạy các dòng đã đủ điều kiện.</p><div class="sm-preview-section sm-preview-section--ready"><strong>Sẵn sàng gửi lên sàn · ${readyRows.length}</strong><div class="sm-preview-list">${readyRows.length ? readyRows.slice(0, 50).map((row) => `<div><strong>${format.escapeHtml(format.text(row.platform_sku))}</strong><span>${format.escapeHtml(format.text(row.status || row.message, 'Sẵn sàng gửi'))}</span></div>`).join('') : '<div><span>Chưa có dòng nào đủ điều kiện gửi lên sàn.</span></div>'}</div></div>${blockedRows.length ? `<div class="sm-preview-section sm-preview-section--blocked"><strong>Cần kiểm tra thêm · ${blockedRows.length}</strong><div class="sm-preview-list">${blockedRows.slice(0, 50).map((row) => `<div><strong>${format.escapeHtml(format.text(row.platform_sku))}</strong><span>${format.escapeHtml(format.text(row.status || row.message, 'Chưa đủ điều kiện gửi'))}</span></div>`).join('')}</div></div>` : ''}<div class="sm-preview-actions"><button type="button" class="sm-button" data-sm-bulk-action="save-internal" ${busy ? 'disabled' : ''}>${state.savingInternal ? 'Đang lưu...' : 'Lưu giá nội bộ'}</button><button type="button" class="sm-button sm-button--warning" data-sm-bulk-action="push-marketplace" ${readyRows.length && !busy ? '' : 'disabled'}>${state.pushingLive ? 'Đang gửi...' : `Xác nhận gửi ${readyRows.length} dòng lên sàn`}</button></div></section>`;
  }
  async function loadRows() {
    if (!state.shop) { state.rows = []; render(); return; }
    state.loading = true;
    clearPreview();
    render();
    try {
      state.rows = await api.getShopProducts(state.platform, state.shop);
      state.selected.clear();
      state.selectionNote = '';
    } catch (error) {
      state.rows = [];
      notify('Không thể tải bảng giá của shop. Vui lòng thử lại.', true);
    } finally {
      state.loading = false;
      render();
    }
  }
  function previewItems() {
    const price = format.number(state.newPrice);
    return selectedRows().map((row) => ({ sku: row.platform_sku, price })).filter((item) => item.sku && item.price > 0);
  }
  async function preview() {
    if (state.previewing || isBusy()) return;
    const items = previewItems();
    if (!items.length) return;
    state.previewing = true;
    render();
    try {
      state.preview = await api.previewPromotionPrice({ platform: state.platform, shop: state.shop, items });
      state.previewItems = items;
    } catch (error) {
      clearPreview();
      notify('Không thể xem trước thay đổi. Vui lòng thử lại.', true);
    } finally {
      state.previewing = false;
      render();
    }
  }
  async function saveInternal() {
    const items = state.previewItems;
    if (!items.length || state.savingInternal || state.pushingLive) return;
    state.savingInternal = true;
    render();
    try {
      await api.savePromotionPrice({ platform: state.platform, shop: state.shop, items });
      await loadRows();
      notify('Đã lưu giá nội bộ và tải lại bảng giá.');
    } catch (error) {
      notify('Không thể lưu giá nội bộ. Vui lòng thử lại.', true);
    } finally {
      state.savingInternal = false;
      render();
    }
  }
  async function pushMarketplace() {
    const rows = (state.preview?.rows || []).filter((row) => Number(row.can_send_now) === 1 && row.promotion_core?.live_action);
    if (!rows.length || state.savingInternal || state.pushingLive) return;
    state.pushingLive = true;
    render();
    try {
      const results = [];
      for (const row of rows) results.push(await api.pushMarketplacePrice(row));
      const failed = results.filter((result) => result?.verified !== true && result?.status !== 'ok').length;
      await loadRows();
      notify(failed ? `${rows.length - failed}/${rows.length} dòng đã được sàn xác nhận.` : `Đã gửi và tải lại ${rows.length} dòng trên sàn.`, Boolean(failed));
    } catch (error) {
      notify('Không thể gửi giá lên sàn. Vui lòng thử lại.', true);
    } finally {
      state.pushingLive = false;
      render();
    }
  }
  function mount(platform = '', shopId = '') {
    state.platform = String(platform || '').trim().toLowerCase();
    state.shop = '';
    state.rows = [];
    state.selected.clear();
    state.selectionNote = '';
    clearPreview();
    root().innerHTML = '<section class="shop-management-page"><div class="sm-workspace"><div class="sm-page-skeleton"><span></span><span></span><span></span><span></span></div></div></section>';
    api.getShops().then((shops) => {
      state.shops = shops;
      if (!shops.some((entry) => entry.platform === state.platform)) {
        state.platform = shops.find((entry) => entry.platform)?.platform || '';
      }
      state.shop = selectedShopValue(state.platform, shopId);
      render();
      if (state.shop) loadRows();
    }).catch(() => {
      root().innerHTML = '<section class="shop-management-page"><div class="sm-workspace"><div class="sm-empty"><strong>Chưa tải được shop.</strong><span>Kiểm tra kết nối rồi thử lại.</span><button type="button" class="sm-button sm-button--primary" data-sm-bulk-action="retry">Thử lại</button></div></div></section>';
    });
  }
  function refocusField(field) {
    requestAnimationFrame(() => {
      const input = root()?.querySelector(`[data-sm-bulk-field="${field}"]`);
      if (!input) return;
      input.focus();
      input.setSelectionRange?.(input.value.length, input.value.length);
    });
  }
  document.addEventListener('change', (event) => {
    const field = event.target.dataset.smBulkField;
    if (!field || isBusy()) return;
    state[field] = event.target.value;
    if (field === 'platform') {
      state.shop = '';
      state.rows = [];
      state.selected.clear();
      clearPreview();
      state.selectionNote = '';
    }
    if (field === 'shop') loadRows(); else render();
  });
  document.addEventListener('input', (event) => {
    const field = event.target.dataset.smBulkField;
    if ((field === 'condition' || field === 'newPrice') && !isBusy()) {
      state[field] = event.target.value;
      clearPreview();
      render();
      refocusField(field);
    }
  });
  document.addEventListener('click', async (event) => {
    const target = event.target.closest('[data-sm-bulk-action]');
    if (!target) return;
    const action = target.dataset.smBulkAction;
    if (action === 'retry') mount(state.platform, state.shop);
    if (action === 'apply-condition' && !isBusy()) {
      const before = state.selected.size;
      state.rows.filter(conditionMatches).forEach((row) => state.selected.add(Number(row.id)));
      clearPreview();
      const added = state.selected.size - before;
      state.selectionNote = added ? `Đã chọn thêm ${added} SKU theo điều kiện.` : 'Không có SKU mới phù hợp với điều kiện này.';
      render();
    }
    if (action === 'clear-selection' && !isBusy()) { state.selected.clear(); clearPreview(); state.selectionNote = 'Đã bỏ chọn tất cả SKU.'; render(); }
    if (action === 'toggle-row' && !isBusy()) {
      const id = Number(target.dataset.id);
      target.checked ? state.selected.add(id) : state.selected.delete(id);
      clearPreview();
      state.selectionNote = '';
      render();
    }
    if (action === 'toggle-all' && !isBusy()) {
      state.rows.forEach((row) => target.checked ? state.selected.add(Number(row.id)) : state.selected.delete(Number(row.id)));
      clearPreview();
      state.selectionNote = '';
      render();
    }
    if (action === 'preview') preview();
    if (action === 'close-preview' && !state.savingInternal && !state.pushingLive) { clearPreview(); render(); }
    if (action === 'save-internal') saveInternal();
    if (action === 'push-marketplace') pushMarketplace();
  });
  management.BulkPrice = { mount };
})();