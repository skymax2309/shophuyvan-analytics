window.allVariations = [];
window.currentVarPage = 1;
window.VARS_PER_PAGE = 48;

window.escapeHtml = function(unsafe) {
  return (unsafe || '').toString()
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
};

function formatVnd(value) {
  const number = Number(value || 0);
  return number ? number.toLocaleString('vi-VN') + 'đ' : '0đ';
}

function statusBadge(status) {
  const badges = {
    MAPPED: '<span class="variation-chip variation-chip-mapped">Đã liên kết</span>',
    UNMAPPED: '<span class="variation-chip variation-chip-unmapped">Chưa liên kết</span>',
    IGNORED: '<span class="variation-chip variation-chip-ignored">Bỏ qua</span>'
  };
  return badges[status] || escapeHtml(status || '');
}

function selectedVariationIds() {
  return Array.from(document.querySelectorAll('.var-checkbox:checked'))
    .map(cb => Number(cb.getAttribute('data-id')))
    .filter(Number.isFinite);
}
window.getSelectedVariationIds = selectedVariationIds;

window.loadVariations = async function() {
  const container = document.getElementById('var-list-wrapper') || document.getElementById('variationsTable');
  if (container) container.innerHTML = '<p class="variation-loading">Đang tải dữ liệu đa sàn...</p>';

  try {
    const variationPromise = fetch(API + '/api/sync-variations?t=' + Date.now()).then(r => r.json());
    const skuPromise = (!window.allSkus || window.allSkus.length === 0)
      ? fetch(API + '/api/products?t=' + Date.now()).then(r => r.json())
      : Promise.resolve(window.allSkus);
    const [variationRows, skuRows] = await Promise.all([variationPromise, skuPromise]);
    window.allVariations = variationRows;
    window.allSkus = skuRows;
    updateShopDropdown();
    renderVariations();
    updateUnmappedBadge();
  } catch (e) {
    if (container) container.innerHTML = `<p style="color:#ef4444;padding:20px;text-align:center;font-weight:bold;">Lỗi kết nối Server: ${escapeHtml(e.message)}</p>`;
  }
};

window.updateShopDropdown = function() {
  const platformFilter = document.getElementById('var_filter_platform')?.value || '';
  const shopSelect = document.getElementById('var_filter_shop');
  if (!shopSelect) return;

  const filteredShops = window.allVariations
    .filter(v => !platformFilter || v.platform === platformFilter)
    .map(v => v.shop)
    .filter(Boolean);
  const uniqueShops = [...new Set(filteredShops)];
  const currentShop = shopSelect.value;

  shopSelect.innerHTML = '<option value="">Tất cả shop</option>' +
    uniqueShops.map(s => `<option value="${escapeHtml(s)}">${escapeHtml(s)}</option>`).join('');
  shopSelect.value = uniqueShops.includes(currentShop) ? currentShop : '';
};

window.updateUnmappedBadge = function() {
  const n = window.allVariations.filter(v => v.map_status === 'UNMAPPED').length;
  const badge = document.getElementById('badge-unmapped');
  if (badge) {
    badge.textContent = n;
    badge.style.display = n > 0 ? '' : 'none';
  }
};

window.renderVariations = function(page = 1) {
  try {
    window.currentVarPage = page;
    const kw = (document.getElementById('var_search')?.value || '').toLowerCase().trim();
    const platformFilter = document.getElementById('var_filter_platform')?.value || '';
    const shopFilter = document.getElementById('var_filter_shop')?.value || '';
    const statusFilter = document.getElementById('var_filter_status')?.value || '';

    const list = (window.allVariations || []).filter(v => {
      const matchKw = !kw ||
        (v.platform_sku || '').toLowerCase().includes(kw) ||
        (v.product_name || '').toLowerCase().includes(kw) ||
        (v.variation_name || '').toLowerCase().includes(kw) ||
        (v.internal_sku || '').toLowerCase().includes(kw);
      const matchPlatform = !platformFilter || v.platform === platformFilter;
      const matchShop = !shopFilter || v.shop === shopFilter;
      const matchStatus = !statusFilter || v.map_status === statusFilter;
      return matchKw && matchPlatform && matchShop && matchStatus;
    });

    const container = document.getElementById('var-list-wrapper') || document.getElementById('variationsTable');
    const paginationWrap = document.getElementById('varPaginationWrap');

    if (!list.length) {
      if (container) container.innerHTML = '<div class="variation-empty">Không tìm thấy sản phẩm phù hợp.</div>';
      if (paginationWrap) paginationWrap.innerHTML = '';
      return;
    }

    const groupedList = [];
    const groupMap = new Map();
    list.forEach(v => {
      const keyId = (v.platform_item_id || v.product_name || '').toString().replace(/[^a-zA-Z0-9]/g, '');
      const key = `${v.platform}_${v.shop}_${keyId}`;
      if (!groupMap.has(key)) {
        const parentObj = {
          key,
          platform: v.platform,
          shop: v.shop,
          product_name: v.product_name,
          platform_item_id: v.platform_item_id,
          item_sku: v.item_sku || v.platform_sku,
          image_url: v.image_url,
          total_stock: 0,
          variations: []
        };
        groupMap.set(key, parentObj);
        groupedList.push(parentObj);
      }
      const parent = groupMap.get(key);
      parent.total_stock += Number(v.stock || 0);
      parent.variations.push(v);
    });

    const groupsPerPage = 20;
    const totalItems = groupedList.length;
    const totalPages = Math.ceil(totalItems / groupsPerPage) || 1;
    if (window.currentVarPage > totalPages) window.currentVarPage = totalPages;
    const startIndex = (window.currentVarPage - 1) * groupsPerPage;
    const pagedGroups = groupedList.slice(startIndex, startIndex + groupsPerPage);

    window.skuOptionsHtml = (window.allSkus || [])
      .filter(s => !s.is_combo)
      .map(s => `<option value="${escapeHtml(s.sku)}">${escapeHtml(s.sku)} - ${escapeHtml(s.product_name)}</option>`)
      .join('');

    const rows = pagedGroups.map(parent => {
      const childHtml = parent.variations.map(v => {
        let mappedHtml = '';
        if (v.map_status === 'MAPPED') {
          try {
            const items = JSON.parse(v.mapped_items || '[]');
            mappedHtml = items.length > 0
              ? items.map(i => `<code class="variation-map-code">${escapeHtml(i.qty)} x ${escapeHtml(i.sku)}</code>`).join(' + ')
              : `<code class="variation-map-code">${escapeHtml(v.internal_sku)}</code>`;
          } catch (e) {
            mappedHtml = `<code class="variation-map-code">${escapeHtml(v.internal_sku)}</code>`;
          }
        }

        const priceFormatted = formatVnd(v.price);
        const discountFormatted = formatVnd(v.discount_price);
        const hasDiscount = discountFormatted !== '0đ' && discountFormatted !== priceFormatted;
        const stockStr = v.stock !== null && v.stock !== undefined ? escapeHtml(v.stock) : '0';

        return `
          <div class="variation-child-row">
            <div onclick="event.stopPropagation()">
              <input type="checkbox" class="var-checkbox" data-id="${v.id}" onchange="updateVarBulkDeleteUI(); updateVariationBulkButtonsUI();" style="transform:scale(1.08);cursor:pointer;">
            </div>
            <div>
              <div class="variation-name">${escapeHtml(v.variation_name) || 'Mặc định'}</div>
              <div class="variation-code">Mã sàn: ${escapeHtml(v.platform_sku) || '-'}</div>
              <div class="variation-inline-status">${statusBadge(v.map_status)}</div>
            </div>
            <div class="variation-metric">
              <span class="label">Giá gốc</span>
              <strong class="variation-price-original ${hasDiscount ? 'is-discounted' : ''}">${priceFormatted}</strong>
            </div>
            <div class="variation-metric">
              <span class="label variation-price-discount-label">Giá KM</span>
              <strong class="variation-price-discount">${discountFormatted !== '0đ' ? discountFormatted : '-'}</strong>
            </div>
            <div class="variation-metric">
              <span class="label">Tồn kho</span>
              <strong class="variation-stock-value">${stockStr}</strong>
            </div>
            <div class="variation-actions" onclick="event.stopPropagation()">
              ${v.map_status === 'MAPPED' ? `
                <div class="variation-actions-note">${mappedHtml}</div>
                <div class="variation-actions-row">
                  <button class="variation-action-btn variation-action-danger" onclick="resetVarMap(${v.id})">Hủy map</button>
                  <button class="variation-action-btn variation-action-warning" onclick="openEditVarModal(${v.id})">Sửa</button>
                </div>
              ` : `
                <div class="variation-actions-row">
                  <button class="variation-action-btn variation-action-primary" onclick="openQuickMapModal('${v.id}', '${escapeHtml(v.platform_sku)}')">Map</button>
                  <button class="variation-action-btn variation-action-success" onclick="copyToInternalSku(${v.id})">Copy NB</button>
                </div>
                <div class="variation-actions-row">
                  <button class="variation-action-btn variation-action-ghost" onclick="ignoreVar(${v.id})">Bỏ qua</button>
                  <button class="variation-action-btn variation-action-warning" onclick="openEditVarModal(${v.id})">Sửa</button>
                </div>
              `}
            </div>
          </div>`;
      }).join('');

      return `
        <div class="variation-card">
          <div class="variation-parent-row" onclick="toggleVarGroup('${parent.key}')">
            <img class="variation-parent-image" src="${parent.image_url || 'https://placehold.co/60x60?text=No+Img'}">
            <div class="variation-parent-content">
              <div class="variation-parent-name" title="${escapeHtml(parent.product_name)}">${escapeHtml(parent.product_name) || 'Sản phẩm không tên'}</div>
              <div class="variation-parent-meta">
                <span class="variation-chip variation-chip-platform">${escapeHtml(parent.platform)} - ${escapeHtml(parent.shop)}</span>
                <span class="variation-chip variation-chip-count">${parent.variations.length} phân loại</span>
              </div>
            </div>
            <div class="variation-stock-summary">
              Tổng tồn
              <strong>${parent.total_stock}</strong>
            </div>
            <div class="variation-expand-cell">
              <span id="icon-${parent.key}" class="variation-expand-icon">▼</span>
            </div>
          </div>
          <div id="vars-${parent.key}" class="variation-children is-collapsed">
            ${childHtml}
          </div>
        </div>`;
    }).join('');

    if (container) {
      container.innerHTML = `<datalist id="sku-datalist">${window.skuOptionsHtml}</datalist>${rows}`;
    }

    if (paginationWrap) {
      paginationWrap.innerHTML = `
        <button class="btn-outline" onclick="renderVariations(${window.currentVarPage - 1})" ${window.currentVarPage === 1 ? 'disabled' : ''}>Trang trước</button>
        <span class="variation-pagination-status">Trang ${window.currentVarPage} / ${totalPages} - ${totalItems} sản phẩm</span>
        <button class="btn-outline" onclick="renderVariations(${window.currentVarPage + 1})" ${window.currentVarPage === totalPages ? 'disabled' : ''}>Trang sau</button>
      `;
    }

    if (typeof window.injectEditModalUI === 'function') window.injectEditModalUI();
  } catch (err) {
    console.error('Lỗi render bảng variation:', err);
  }
};

window.toggleVarGroup = function(key) {
  const el = document.getElementById('vars-' + key);
  const icon = document.getElementById('icon-' + key);
  if (!el) return;
  const open = el.classList.contains('is-collapsed');
  el.classList.toggle('is-collapsed', !open);
  if (icon) icon.style.transform = open ? 'rotate(180deg)' : 'rotate(0deg)';
};

const _origSwitchTab = window.switchTab;
window.switchTab = function(tab) {
  if (_origSwitchTab) _origSwitchTab(tab);
  if (tab === 'variations' && (!window.allVariations || window.allVariations.length === 0)) window.loadVariations();
  if (tab === 'shops' && typeof window.loadShopWarehouses === 'function') window.loadShopWarehouses();
};

window.switchVariationStatusTab = function(status, btnElement) {
  document.querySelectorAll('.variation-status-tab').forEach(btn => btn.classList.remove('active'));
  if (btnElement) btnElement.classList.add('active');
  const statusInput = document.getElementById('var_filter_status');
  if (statusInput) statusInput.value = status;
  window.renderVariations(1);
  const btnCopy = document.getElementById('btnBulkCopyToWarehouse');
  if (btnCopy) btnCopy.style.display = 'none';
};

window.updateVariationBulkButtonsUI = function() {
  const count = selectedVariationIds().length;
  const btnCopy = document.getElementById('btnBulkCopyToWarehouse');
  const countSpan = document.getElementById('selectedCopyCount');
  if (btnCopy) btnCopy.style.display = count > 0 ? 'inline-flex' : 'none';
  if (countSpan) countSpan.textContent = count;
};

document.addEventListener('change', function(e) {
  const target = e.target;
  if ((target && target.classList && target.classList.contains('var-checkbox')) || target?.id === 'selectAllVarChk') {
    setTimeout(window.updateVariationBulkButtonsUI, 50);
  }
});

window.copySelectedToWarehouse = async function() {
  const ids = selectedVariationIds();
  if (!ids.length) return;
  if (!confirm(`Tạo SKU nội bộ và sao chép ${ids.length} sản phẩm này về Kho Tổng?`)) return;

  const btn = document.getElementById('btnBulkCopyToWarehouse');
  const oldText = btn ? btn.innerHTML : '';
  if (btn) {
    btn.innerHTML = 'Đang xử lý...';
    btn.disabled = true;
  }

  try {
    const res = await fetch(API + '/api/sync-variations?action=copy-to-warehouse', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids })
    });
    const data = await res.json();
    if (data.status === 'ok') {
      showToast(`Đã tạo ${data.copied} SKU nội bộ mới.`);
      document.querySelectorAll('.var-checkbox:checked').forEach(cb => { cb.checked = false; });
      await loadVariations();
    } else {
      showToast('Lỗi: ' + (data.error || 'Server từ chối'), true);
    }
  } catch (err) {
    showToast('Lỗi mạng: ' + err.message, true);
  } finally {
    if (btn) {
      btn.innerHTML = oldText;
      btn.disabled = false;
    }
  }
};
