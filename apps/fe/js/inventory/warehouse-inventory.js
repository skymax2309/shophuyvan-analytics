/**
 * =========================================================================
 * OMIHUB ERP — WAREHOUSE INVENTORY, MULTI-STOCK POOL & VARIANT RECIPE UI
 * File: analytics/apps/fe/js/inventory/warehouse-inventory.js
 * Canonical R39 Core UI: physical stock, bounded low-stock alerts,
 * draft multi-stock pools, draft variant SKU recipes & shop pool assignment.
 * =========================================================================
 */
(function (window) {
  'use strict';

  const Core = window.OmiHubInventoryCoreState;
  const LedgerMod = window.OmiHubInventoryLedger;
  if (
    !Core ||
    typeof Core.createInitialState !== 'function' ||
    typeof Core.createApiActions !== 'function' ||
    !LedgerMod ||
    typeof LedgerMod.createLedgerModule !== 'function'
  ) {
    const renderDependencyFailure = function () {
      const root = (typeof document !== 'undefined' && typeof document.getElementById === 'function')
        ? (document.getElementById('inventory-dynamic-root') || document.getElementById('view-product-list'))
        : null;
      if (root) {
        root.innerHTML = '<div id="r35-inventory-dependency-error" data-state="dependency-error" class="r35-banner r35-banner-err">Không thể khởi tạo mô-đun Kho hàng: thiếu tệp phụ thuộc lõi (inventory-core-state.js / inventory-ledger.js).</div>';
      }
    };
    renderDependencyFailure();
    const failedApi = {
      dependencyMissing: true,
      init: function () { renderDependencyFailure(); },
      ensureLoaded: function () { renderDependencyFailure(); },
      setWorkspace: function () { renderDependencyFailure(); },
      getState: function () { return { dependencyMissing: true, error: 'MISSING_INVENTORY_DEPENDENCIES' }; },
    };
    window.OmiHubWarehouseInventory = failedApi;
    window.OmiHubInventory = failedApi;
    return;
  }

  const {
    createInitialState,
    makeOperationId,
    toFiniteNumber,
    normalizeSafeImageUrl,
    normalizeInventoryProduct,
    describeImageSource,
    formatDateTimeVn,
    sanitizeOperatorText,
    escapeHtml,
    buildSkuCaseCollisionMap,
    renderSkuCaseWarnBadge,
    buildStocktakeCsv,
    formatVnd,
    formatNum,
    apiRequest,
    unwrapData,
    extractErrorInfo,
    el,
    thumbHtml,
    msgBox,
    formatShopOptionLabel,
    shopSelectOpts,
    getActivePools: coreGetActivePools,
    getPoolDisplayName: coreGetPoolDisplayName,
    syncModalPoolSelectors: coreSyncModalPoolSelectors,
    resetRecipeTargetDraft: coreResetRecipeTargetDraft,
    getShopCatalogKey,
    createApiActions,
  } = Core;

  const state = createInitialState();
  let lastProductsMobile = null;
  let productResizeBound = false;

  function isMobileSurface() {
    if (typeof document !== 'undefined' && document.body && typeof document.body.getAttribute === 'function' && document.body.getAttribute('data-shell-surface') === 'mobile') {
      return true;
    }
    if (typeof window === 'undefined') return false;
    if (typeof window.innerWidth === 'number' && window.innerWidth > 0) return window.innerWidth <= 768;
    return typeof window.matchMedia === 'function' ? !!window.matchMedia('(max-width:768px)').matches : false;
  }

  const getActivePools = () => coreGetActivePools(state);
  const getPoolDisplayName = poolId => coreGetPoolDisplayName(state, poolId);
  const syncModalPoolSelectors = () => coreSyncModalPoolSelectors(state);
  const resetRecipeTargetDraft = () => coreResetRecipeTargetDraft(state);

  function ensureRootContainer() {
    let dyn = document.getElementById('inventory-dynamic-root');
    if (dyn) return dyn;
    const panel = document.getElementById('view-product-list');
    if (!panel) return null;
    panel.innerHTML = '<div id="inventory-dynamic-root" class="r35-module-root"></div>';
    return document.getElementById('inventory-dynamic-root');
  }

  function focusModalElement(id) {
    try {
      const el = document.getElementById(id);
      if (el && typeof el.focus === 'function') {
        el.focus();
      }
    } catch (_) {}
  }

  function ensureModals() {
    if (el('r35-modal-inventory-quick-edit')) return;
    const fg = (id, label, ctrl) => `<div class="r35-form-group"><label class="r35-label" for="${id}">${label}</label>${ctrl}</div>`;
    const mHdr = (id, title, closeLbl, closeId) => `<div class="r35-modal-header"><h3 id="${id}" style="margin:0;font-size:16px;">${title}</h3><button type="button"${closeId ? ` id="${closeId}"` : ''} class="r35-btn r35-btn-sm" aria-label="${closeLbl}" onclick="OmiHubInventory.closeModals()">✕</button></div>`;
    const mWrap = (id, titleId, title, closeLbl, body, footer, extraBoxStyle, closeId) =>
      `<div id="${id}" class="r35-modal-backdrop" style="display:none;" onclick="if(event.target===this) OmiHubInventory.closeModals()"><div class="r35-modal r35-modal-box" role="dialog" aria-modal="true" aria-labelledby="${titleId}"${extraBoxStyle ? ` style="${extraBoxStyle}"` : ''}>${mHdr(titleId, title, closeLbl, closeId)}<div class="r35-modal-body">${body}</div><div class="r35-modal-footer">${footer}</div></div></div>`;
    const poolSel = (id, onchange) => `<select id="${id}" class="r35-select"${onchange ? ` onchange="${onchange}"` : ''}><option value="">Kho chung / Tổng kho (Mặc định)</option></select>`;

    const advPool = (id, label, onchange) => `<details class="r35-adv-details"><summary>Tùy chọn nâng cao (Chọn kho phụ)</summary>${fg(id, label, poolSel(id, onchange))}</details>`;

    const modalHtml = [
      mWrap(
        'r35-modal-inventory-quick-edit', 'r35-title-modal-quick-edit', 'Sửa sản phẩm / Giá & Tồn', 'Đóng hộp thoại sửa nhanh SKU',
        '<input type="hidden" id="r35-edit-orig-sku" />' +
        fg('r35-edit-name', 'Tên sản phẩm', '<input type="text" id="r35-edit-name" class="r35-input" />') +
        fg('r35-edit-sku', 'Mã SKU', '<input type="text" id="r35-edit-sku" class="r35-input" />') +
        `<div class="shv-qe-grid-2">${fg('r35-edit-location', 'Vị trí kệ', '<input type="text" id="r35-edit-location" class="r35-input" />')}${fg('r35-edit-alert', 'Mức cảnh báo hết', '<input type="number" id="r35-edit-alert" class="r35-input" min="0" />')}</div>` +
        `<div class="shv-qe-grid-2">${fg('r35-edit-price', 'Giá bán (₫)', '<input type="number" id="r35-edit-price" class="r35-input" min="0" step="1000" />')}${fg('r35-edit-cost', 'Giá nhập (₫)', '<input type="number" id="r35-edit-cost" class="r35-input" min="0" step="1000" />')}</div>` +
        '<div id="r35-edit-pools-box" class="shv-qe-pools-box"></div>' +
        fg('qe-input-stock', 'Tổng tồn kho (tự cộng từ các kho)', '<input type="number" id="qe-input-stock" class="r35-input" oninput="OmiHubInventory.syncQuickEditTotal(\'total\')" />') +
        '<div class="shv-qe-hint">* Đổi Mã SKU sẽ tự đồng bộ sang liên kết sàn & phân bổ kho (khóa nếu đang có đơn giữ tồn).</div>' +
        '<select id="r35-edit-pool-id" style="display:none;"><option value=""></option></select>',
        '<button type="button" class="r35-btn" onclick="OmiHubInventory.closeModals()">Đóng</button><button type="button" class="r35-btn r35-btn-primary" onclick="OmiHubInventory.saveQuickEdit()">Lưu thay đổi</button>'
      ),
      mWrap(
        'r35-modal-inventory-create', 'r35-title-modal-create', 'Tạo sản phẩm mới', 'Đóng hộp thoại tạo sản phẩm',
        fg('create-sku', 'Mã SKU *', '<input type="text" id="create-sku" class="r35-input" placeholder="Ví dụ: SP-001" oninput="if(document.getElementById(\'r35-new-sku\')) document.getElementById(\'r35-new-sku\').value=this.value" /><input type="hidden" id="r35-new-sku" />') +
        fg('create-name', 'Tên sản phẩm *', '<input type="text" id="create-name" class="r35-input" placeholder="Tên sản phẩm đầy đủ" oninput="if(document.getElementById(\'r35-new-name\')) document.getElementById(\'r35-new-name\').value=this.value" /><input type="hidden" id="r35-new-name" />') +
        fg('r35-new-barcode', 'Mã vạch (Barcode)', '<input type="text" id="r35-new-barcode" class="r35-input" placeholder="893..." />') +
        fg('r35-new-location', 'Vị trí kệ', '<input type="text" id="r35-new-location" class="r35-input" value="A-01" />') +
        fg('r35-new-stock', 'Tồn kho ban đầu', '<input type="number" id="r35-new-stock" class="r35-input" value="0" min="0" />') +
        fg('r35-new-price', 'Giá bán (₫)', '<input type="number" id="r35-new-price" class="r35-input" value="0" min="0" step="1000" />') +
        fg('r35-new-cost', 'Giá nhập (₫)', '<input type="number" id="r35-new-cost" class="r35-input" value="0" min="0" step="1000" />'),
        '<button type="button" class="r35-btn" onclick="OmiHubInventory.closeModals()">Đóng</button><button type="button" class="r35-btn r35-btn-primary" onclick="OmiHubInventory.saveNewProduct()">Tạo sản phẩm</button>'
      ),
      mWrap(
        'r35-modal-inventory-bulk', 'r35-title-modal-bulk', 'Sửa tồn kho hàng loạt', 'Đóng hộp thoại sửa hàng loạt',
        advPool('r35-bulk-pool-id', 'Kho áp dụng điều chỉnh (Tùy chọn)', 'OmiHubInventory.invalidateBulkPreview()') +
        '<div class="r35-sub" style="margin-bottom:10px;">Nhập danh sách điều chỉnh (mỗi dòng một SKU, định dạng: <code>SKU,+10</code> hoặc <code>SKU,-5</code>)</div>' +
        '<textarea id="r35-bulk-input" class="r35-input" style="height:120px;font-family:monospace;width:100%;" placeholder="SKU-001,+10&#10;SKU-002,-5" oninput="OmiHubInventory.invalidateBulkPreview()"></textarea>' +
        '<div id="r35-bulk-preview-result" style="margin-top:12px;font-size:12.5px;"></div>',
        '<button type="button" class="r35-btn" onclick="OmiHubInventory.closeModals()">Đóng</button><button type="button" class="r35-btn" onclick="OmiHubInventory.previewBulk()">Kiểm tra (Preview)</button><button type="button" id="r35-btn-bulk-apply" class="r35-btn r35-btn-primary" style="display:none;" onclick="OmiHubInventory.applyBulk()">Áp dụng điều chỉnh</button><button type="button" id="r35-btn-bulk-rollback" class="r35-btn" style="display:none;" onclick="OmiHubInventory.rollbackBulk()">Hoàn tác (Rollback)</button>',
        'max-width:600px;'
      ),
      mWrap(
        'r35-modal-inventory-po', 'r35-title-modal-po', 'Nhập hàng vào kho', 'Đóng hộp thoại nhập PO',
        fg('r35-po-id', 'Mã phiếu nhập (PO ID)', '<input type="text" id="r35-po-id" class="r35-input" placeholder="PO-20261122-01" />') +
        fg('r35-po-sku', 'Mã SKU nhận hàng', '<input type="text" id="r35-po-sku" class="r35-input" />') +
        fg('r35-po-qty', 'Số lượng thực nhận', '<input type="number" id="r35-po-qty" class="r35-input" min="1" value="10" />') +
        fg('r35-po-cost', 'Giá nhập mới (₫)', '<input type="number" id="r35-po-cost" class="r35-input" min="0" step="1000" />') +
        advPool('r35-po-pool-id', 'Kho nhận hàng nhập (Tùy chọn)'),
        '<button type="button" class="r35-btn" onclick="OmiHubInventory.closeModals()">Đóng</button><button type="button" class="r35-btn r35-btn-primary" onclick="OmiHubInventory.submitPoReceipt()">Xác nhận nhập hàng</button>'
      ),
      mWrap(
        'r35-modal-channel-sync', 'r35-title-modal-sync', 'Đồng bộ tồn kho đa kênh', 'Đóng hộp thoại đồng bộ tồn kho',
        '<div style="font-size:13px;line-height:1.6;color:#334155;"><p>Trạng thái đồng bộ tự động theo kênh:</p><ul style="padding-left:20px;margin:8px 0;"><li><strong>Shopee:</strong> Đang hoạt động qua Open API.</li><li><strong>Lazada:</strong> Đang hoạt động qua Open API.</li><li><strong>TikTok Shop:</strong> <span class="r35-badge r35-badge-verified" id="r35-tiktok-sync-cap-badge">BRIDGE READY</span> Hỗ trợ đồng bộ danh mục &amp; đẩy tồn kho qua trình kết nối Seller Center trên máy tính (chạy được từ cả điện thoại &amp; máy tính).</li></ul><div id="r35-modal-tiktok-sync-result" style="margin-top:10px;font-size:12.5px;"></div></div>',
        '<button type="button" id="r35-btn-tiktok-sync-catalog" class="r35-btn" onclick="OmiHubInventory.triggerTikTokCatalogSync()">Đồng bộ SP TikTok</button><button type="button" id="r35-btn-tiktok-push-stock" class="r35-btn r35-btn-primary" onclick="OmiHubInventory.triggerTikTokStockPush()">Đẩy tồn kho TikTok</button><button type="button" id="r35-btn-sync-close" class="r35-btn" onclick="OmiHubInventory.closeModals()">Đóng</button>',
        ''
      ),
    ].join('');

    const div = document.createElement('div');
    div.id = 'r35-inventory-modals-host';
    div.innerHTML = modalHtml;
    document.body.appendChild(div);

    if (!state._escBound && typeof document.addEventListener === 'function') {
      state._escBound = true;
      document.addEventListener('keydown', function (ev) {
        if (ev && (ev.key === 'Escape' || ev.key === 'Esc') && window.OmiHubWarehouseInventory && typeof window.OmiHubWarehouseInventory.closeModals === 'function') {
          window.OmiHubWarehouseInventory.closeModals();
        }
      });
    }
  }

  function renderCategoryOptions() {
    const seen = new Set();
    const list = [];
    for (const c of state.categories || []) {
      const trimmed = String(c || '').trim();
      if (trimmed && trimmed !== 'all' && !seen.has(trimmed)) {
        seen.add(trimmed);
        list.push(trimmed);
      }
    }
    if (state.category && state.category !== 'all' && !seen.has(state.category)) {
      list.push(state.category);
    }
    const opts = [
      `<option value="all" ${state.category === 'all' ? 'selected' : ''}>Tất cả danh mục</option>`,
    ];
    for (const cat of list) {
      opts.push(
        `<option value="${escapeHtml(cat)}" ${state.category === cat ? 'selected' : ''}>${escapeHtml(cat)}</option>`
      );
    }
    return opts.join('');
  }

  function renderSkuDatalist() {
    const opts = (state.products || [])
      .map(p => `<option value="${escapeHtml(p.sku)}">${escapeHtml(p.productName || p.sku)}</option>`)
      .join('');
    return `<datalist id="r35-pool-sku-datalist">${opts}</datalist>`;
  }

  function renderPagination() {
    const total = Math.max(0, Number(state.total || 0));
    const pageSize = Math.max(1, Number(state.pageSize || 20));
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const currentPage = Math.min(Math.max(1, Number(state.page || 1)), totalPages);
    const countOnPage = Array.isArray(state.products) ? state.products.length : 0;
    const startIdx = total === 0 || countOnPage === 0 ? 0 : (currentPage - 1) * pageSize + 1;
    const endIdx =
      total === 0 || countOnPage === 0
        ? 0
        : Math.min(total, (currentPage - 1) * pageSize + countOnPage);
    const prevDisabled = currentPage <= 1 || state.loading;
    const nextDisabled = currentPage >= totalPages || state.loading || total === 0;

    return `
      <div id="r35-products-pagination" style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px;margin-top:14px;padding-top:12px;border-top:1px solid #e2e8f0;font-size:12.5px;color:#475569;">
        <div>
          Hiển thị <strong>${formatNum(startIdx)}–${formatNum(endIdx)}</strong> / <strong>${formatNum(total)}</strong> SKU
        </div>
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          <select id="r35-inventory-page-size" class="r35-select" style="padding:4px 8px;font-size:12px;" onchange="window.OmiHubWarehouseInventory.setPageSize(this.value)">
            <option value="20" ${pageSize === 20 ? 'selected' : ''}>20 / trang</option>
            <option value="50" ${pageSize === 50 ? 'selected' : ''}>50 / trang</option>
            <option value="100" ${pageSize === 100 ? 'selected' : ''}>100 / trang</option>
          </select>
          <button type="button" id="r35-inv-prev-page" class="r35-btn r35-btn-sm" ${prevDisabled ? 'disabled style="opacity:0.5;cursor:not-allowed;"' : ''} onclick="window.OmiHubWarehouseInventory.setPage(${currentPage - 1})">← Trang trước</button>
          <span style="font-weight:600;color:#0f172a;">Trang ${formatNum(currentPage)} / ${formatNum(totalPages)}</span>
          <button type="button" id="r35-inv-next-page" class="r35-btn r35-btn-sm" ${nextDisabled ? 'disabled style="opacity:0.5;cursor:not-allowed;"' : ''} onclick="window.OmiHubWarehouseInventory.setPage(${currentPage + 1})">Trang sau →</button>
        </div>
      </div>
    `;
  }

  function renderInlineAlertEditor() {
    const ed = state.inlineAlertEdit;
    if (!ed) return '';
    return `<div id="r35-inline-alert-editor" class="r35-inline-panel" style="margin-bottom:12px;background:#fff7ed;border-color:#fed7aa;">
<div class="r35-flex-between">
<div><strong style="color:#9a3412;">Chỉnh ngưỡng cảnh báo tồn thấp — <code>${escapeHtml(ed.sku)}</code></strong>
<div class="r35-sub" style="color:#7c2d12;margin-top:2px;">${escapeHtml(ed.productName || ed.sku)} · Khả dụng hiện tại: <strong>${formatNum(ed.available)}</strong> · Ngưỡng cũ: <strong>${formatNum(ed.expectedThreshold)}</strong></div></div>
<button type="button" class="r35-btn r35-btn-sm" onclick="OmiHubInventory.closeInlineAlertEditor()">Đóng</button>
</div>
<div class="r35-flex-wrap" style="margin-top:10px;">
<label class="r35-label" for="r35-inline-alert-input">Ngưỡng mới (&ge; 0):</label>
<input type="number" id="r35-inline-alert-input" class="r35-input" style="width:120px;min-height:36px;" min="0" step="1" value="${escapeHtml(ed.value)}" oninput="OmiHubInventory.updateInlineAlertValue(this.value)" />
<button type="button" id="r35-inline-alert-save" class="r35-btn r35-btn-sm r35-btn-primary" ${ed.saving ? 'disabled' : ''} onclick="OmiHubInventory.saveInlineAlertThreshold()">${ed.saving ? 'Đang lưu...' : 'Lưu ngưỡng'}</button>
<span class="r35-muted" style="color:#7c2d12;">Nhập <code>0</code> để tắt cảnh báo sắp hết (vẫn báo đỏ khi hết hàng &le; 0).</span>
</div>
${msgBox('r35-inline-alert-error', 'r35-msg-err', '', ed.error, ' <button type="button" class="r35-btn r35-btn-sm" style="margin-left:6px;" onclick="OmiHubInventory.reload()">Tải lại</button>')}
${msgBox('r35-inline-alert-notice', 'r35-msg-ok', '', ed.notice)}
</div>`;
  }

  function renderInlineImageEditor() {
    const ed = state.inlineImageEdit;
    if (!ed) return '';
    const trimmedInput = String(ed.inputUrl || '').trim();
    const previewUrl = trimmedInput ? normalizeSafeImageUrl(trimmedInput) : normalizeSafeImageUrl(ed.currentImageUrl || '');
    const invalidInput = Boolean(trimmedInput && !previewUrl);
    const srcMeta = describeImageSource(ed.imageSource, ed.ownerImageUrl, ed.currentImageUrl);
    return `<div id="r35-inline-image-editor" class="r35-inline-panel" style="margin-bottom:12px;border-color:#bfdbfe;">
<div class="r35-flex-between">
<div><strong style="color:#1e3a8a;">Đổi ảnh sản phẩm — <code>${escapeHtml(ed.sku)}</code></strong>
<div class="r35-sub" style="margin-top:2px;">${escapeHtml(ed.productName || ed.sku)}${previewUrl && srcMeta.label ? ` · Hiện dùng: <span id="r35-owner-image-source-pill" class="r35-badge r35-image-source-pill ${srcMeta.badgeClass}">${escapeHtml(srcMeta.label)}</span>` : ''}</div></div>
<button type="button" class="r35-btn r35-btn-sm" onclick="OmiHubInventory.closeInlineImageEditor()">Đóng</button>
</div>
<div class="r35-image-editor-grid" style="margin-top:10px;">
<div id="r35-owner-image-preview">${thumbHtml(previewUrl, ed.productName || ed.sku, 'r35-image-preview-box')}</div>
<div style="flex:1;min-width:0;">
<label class="r35-label" for="r35-owner-image-url-input">Link ảnh mới (chấp nhận https:// hoặc assets/...):</label>
<input type="text" id="r35-owner-image-url-input" class="r35-input" style="width:100%;margin-top:4px;" placeholder="https://cdn.example.com/san-pham.webp hoặc assets/img/sp.webp" value="${escapeHtml(ed.inputUrl)}" oninput="OmiHubInventory.updateInlineImageUrl(this.value)" />
${invalidInput ? '<div class="r35-msg-err">Đường dẫn chưa hợp lệ — chỉ chấp nhận https:// hoặc assets/</div>' : ''}
<div class="r35-toolbar" style="margin-top:8px;margin-bottom:0;">
<button type="button" id="r35-btn-owner-image-save" class="r35-btn r35-btn-sm r35-btn-primary" ${ed.saving ? 'disabled' : ''} onclick="OmiHubInventory.saveOwnerProductImage()">${ed.saving ? 'Đang lưu...' : 'Lưu ảnh'}</button>
<button type="button" id="r35-btn-owner-image-clear" class="r35-btn r35-btn-sm" ${ed.saving ? 'disabled' : ''} onclick="OmiHubInventory.clearOwnerProductImage()">Dùng ảnh mặc định</button>
</div></div></div>
${msgBox('r35-inline-image-error', 'r35-msg-err', '', ed.error)}
${msgBox('r35-inline-image-notice', 'r35-msg-ok', '', ed.notice)}
</div>`;
  }

  function buildProductStatusMeta(p) {
    const statusBadge = p.status === 'HIDDEN' ? '<span class="r35-badge r35-badge-neutral">Đã ẩn</span>'
      : p.availableStock <= 0 ? '<span class="r35-badge r35-badge-missing">Hết hàng</span>'
      : p.minStockAlert > 0 && p.availableStock <= p.minStockAlert ? '<span class="r35-badge r35-badge-warn">Sắp hết</span>'
      : '<span class="r35-badge r35-badge-verified">Hoạt động</span>';
    const availColor = p.availableStock <= 0 ? '#dc2626' : p.minStockAlert > 0 && p.availableStock <= p.minStockAlert ? '#d97706' : '#16a34a';
    const alertLabel = p.minStockAlert === 0 ? '0 (tắt cảnh báo thấp)' : formatNum(p.minStockAlert);
    return { statusBadge, availColor, alertLabel };
  }

  function renderProductsStateBox() {
    if (state.error) {
      const statusLabel = state.error.status ? `HTTP ${state.error.status}` : 'NETWORK_ERROR';
      return {
        stateAttr: 'error',
        isError: true,
        html: `<div style="font-size:26px;margin-bottom:6px;"></div>
<div style="font-weight:700;font-size:14px;color:#7f1d1d;">Không tải được dữ liệu sản phẩm kho (${escapeHtml(statusLabel)} · ${escapeHtml(state.error.code || 'API_ERROR')})</div>
<div style="font-size:12.5px;margin-top:4px;">${escapeHtml(state.error.message || 'Vui lòng kiểm tra phiên đăng nhập hoặc kết nối Core API.')}</div>
<div class="r35-flex-wrap" style="margin-top:12px;justify-content:center;"><button type="button" id="r35-btn-inventory-retry" class="r35-btn r35-btn-sm" onclick="OmiHubInventory.reload()">Thử lại</button>${state.error.needsLogin ? '<button type="button" id="r35-btn-inventory-relogin" class="r35-btn r35-btn-sm r35-btn-primary" onclick="window.location.href=\'/login\'">Đăng nhập lại</button>' : ''}</div>`,
      };
    }
    if (state.loading && state.products.length === 0) {
      return {
        stateAttr: 'loading',
        isError: false,
        html: '<div style="font-weight:600;">Đang tải danh sách sản phẩm...</div>',
      };
    }
    if (state.products.length === 0) {
      return {
        stateAttr: 'empty',
        isError: false,
        html: '<div style="font-size:32px;margin-bottom:8px;"></div><div style="font-weight:700;font-size:14px;color:#0f172a;">Không có sản phẩm nào phù hợp</div><div style="margin-top:4px;">Thử thay đổi bộ lọc hoặc thêm sản phẩm mới vào kho.</div>',
      };
    }
    return null;
  }

  function renderTableRows() {
    const emptyOrErr = renderProductsStateBox();
    if (emptyOrErr) {
      const cellStyle = emptyOrErr.isError ? 'padding:32px 20px;background:#fef2f2;color:#991b1b;' : 'padding:36px 20px;';
      return `<tr data-state="${emptyOrErr.stateAttr}"><td colspan="10" class="r35-tc${emptyOrErr.isError ? '' : ' r35-sub'}" style="${cellStyle}">${emptyOrErr.html}</td></tr>`;
    }
    const collisionMap = buildSkuCaseCollisionMap((state.products || []).concat(state.alerts.items || []));
    return state.products.map(raw => {
      const p = normalizeInventoryProduct(raw);
      const { statusBadge, availColor, alertLabel } = buildProductStatusMeta(p);
      const safeImg = p.imageUrl || '';
      const canHardDel = Number(p.stockQuantity || 0) === 0 && Number(p.reservedQuantity || 0) === 0;
      return `<tr data-sku="${escapeHtml(p.sku)}">
<td><input type="checkbox" class="r35-row-select" data-sku="${escapeHtml(p.sku)}" ${state.selectedSkus.has(p.sku) ? 'checked' : ''} onchange="OmiHubInventory.toggleSelect(this.getAttribute('data-sku'),this.checked)" /></td>
<td><div class="r35-prod-cell">${thumbHtml(safeImg, p.productName)}<div>
<div style="font-weight:600;color:#0f172a;">${escapeHtml(p.productName)}${p.variantName ? `<span class="r35-badge" style="margin-left:6px;background:#e0f2fe;color:#0369a1;font-size:11px;">${escapeHtml(p.variantName)}</span>` : ''}</div>
<div class="r35-mono r35-muted">SKU: ${escapeHtml(p.sku)}${p.barcode ? ` · Barcode: ${escapeHtml(p.barcode)}` : ''}</div>
<div class="r35-flex-wrap r35-muted" style="margin-top:2px;"><span>Cảnh báo: <strong>${escapeHtml(alertLabel)}</strong></span>${renderSkuCaseWarnBadge(p.sku, collisionMap)}</div>
</div></div></td>
<td><span class="r35-badge r35-badge-neutral">${escapeHtml(p.shelfLocation || 'A-01')}</span></td>
<td class="r35-tr r35-num" style="font-weight:600;color:#16a34a;">${escapeHtml(formatVnd(p.sellingPrice))}</td>
<td class="r35-tr r35-num" style="color:#64748b;">${escapeHtml(formatVnd(p.costPrice))}</td>
<td class="r35-tc r35-num" style="font-weight:600;">${formatNum(p.stockQuantity)}</td>
<td class="r35-tc r35-num" style="color:#d97706;">${formatNum(p.reservedQuantity)}</td>
<td class="r35-tc r35-num" style="font-weight:700;color:${availColor};">${formatNum(p.availableStock)}</td>
<td class="r35-tc">${statusBadge}</td>
<td class="r35-tr"><div class="r35-flex-wrap" style="justify-content:flex-end;">
<button type="button" class="r35-btn r35-btn-sm" data-action="edit-image" data-sku="${escapeHtml(p.sku)}" onclick="OmiHubInventory.openInlineImageEditor(this.getAttribute('data-sku'))" title="Đổi ảnh sản phẩm">Ảnh</button>
<button type="button" class="r35-btn r35-btn-sm" data-sku="${escapeHtml(p.sku)}" onclick="OmiHubInventory.openInlineAlertEditor(this.getAttribute('data-sku'))" title="Sửa mức cảnh báo hết hàng">Ngưỡng</button>
<button type="button" class="r35-btn r35-btn-sm" data-action="quick-edit" data-sku="${escapeHtml(p.sku)}" onclick="OmiHubInventory.openQuickEdit(this.getAttribute('data-sku'))">Sửa</button>
<button type="button" class="r35-btn r35-btn-sm r35-btn-danger" data-action="delete-sku" data-sku="${escapeHtml(p.sku)}" onclick="OmiHubInventory.requestDeleteProduct(this.getAttribute('data-sku'))" title="${canHardDel ? 'Xóa vĩnh viễn SKU tồn bằng 0' : 'Ẩn sản phẩm khỏi danh sách bán'}">${canHardDel ? 'Xóa' : 'Ẩn'}</button>
</div></td></tr>`;
    }).join('');
  }

  function renderProductCard(raw, collisionMap, isMobile) {
    const p = normalizeInventoryProduct(raw);
    const { statusBadge, availColor, alertLabel } = buildProductStatusMeta(p);
    const safeImg = p.imageUrl || '';
    const canHardDel = Number(p.stockQuantity || 0) === 0 && Number(p.reservedQuantity || 0) === 0;
    const costHtml = p.costPrice > 0 ? `<span class="shv-sx-cost r35-num">Nhập: ${escapeHtml(formatVnd(p.costPrice))}</span>` : '';
    const holdHtml = p.reservedQuantity !== 0 ? `<span class="shv-sx-hold"> · Giữ: ${formatNum(p.reservedQuantity)}</span>` : '';
    const touchCls = isMobile ? ' shv-sx-touch-btn' : '';
    return `<article class="${isMobile ? 'shv-sx-mobile-card' : 'shv-sx-card'}" data-sku="${escapeHtml(p.sku)}">
<div class="shv-sx-card-top">
<button type="button" class="shv-sx-thumb-btn" data-action="edit-image" data-sku="${escapeHtml(p.sku)}" onclick="OmiHubInventory.openInlineImageEditor(this.getAttribute('data-sku'))" title="Đổi ảnh sản phẩm">${thumbHtml(safeImg, p.productName)}</button>
<div class="shv-sx-card-info">
<div class="shv-sx-card-head">
<div class="shv-sx-card-title">${escapeHtml(p.productName)}${p.variantName ? ` <span class="r35-badge" style="background:#e0f2fe;color:#0369a1;font-size:10.5px;">${escapeHtml(p.variantName)}</span>` : ''}</div>
<input type="checkbox" class="r35-row-select" data-sku="${escapeHtml(p.sku)}" ${state.selectedSkus.has(p.sku) ? 'checked' : ''} onchange="OmiHubInventory.toggleSelect(this.getAttribute('data-sku'),this.checked)" aria-label="Chọn ${escapeHtml(p.sku)}" />
</div>
<div class="shv-sx-price-row"><span class="shv-sx-price r35-num">${escapeHtml(formatVnd(p.sellingPrice))}</span>${costHtml}</div>
<div class="shv-sx-stock-row">Tồn: <strong class="r35-num" style="color:${availColor};">${formatNum(p.availableStock)}</strong>${holdHtml}${Core.formatCardPoolChips(p)}</div>
</div></div>
<div class="shv-sx-card-meta">
<span class="r35-mono r35-muted">SKU: ${escapeHtml(p.sku)}</span>
<span class="r35-badge r35-badge-neutral">Kệ ${escapeHtml(p.shelfLocation || 'A-01')}</span>
${statusBadge}
<span class="r35-muted">Cảnh báo: <strong>${escapeHtml(alertLabel)}</strong></span>
${renderSkuCaseWarnBadge(p.sku, collisionMap)}
</div>
<div class="shv-sx-card-actions">
<button type="button" class="r35-btn r35-btn-sm shv-sx-act-main${touchCls}" data-action="quick-edit" data-sku="${escapeHtml(p.sku)}" onclick="OmiHubInventory.openQuickEdit(this.getAttribute('data-sku'))">Sửa</button>
<button type="button" class="r35-btn r35-btn-sm shv-sx-act-main${touchCls}" data-action="price-stock" data-sku="${escapeHtml(p.sku)}" onclick="OmiHubInventory.openQuickEdit(this.getAttribute('data-sku'))">Giá / Tồn</button>
<button type="button" class="r35-btn r35-btn-sm shv-sx-act-icon${touchCls}" data-action="edit-image" data-sku="${escapeHtml(p.sku)}" onclick="OmiHubInventory.openInlineImageEditor(this.getAttribute('data-sku'))" title="Đổi ảnh sản phẩm" aria-label="Đổi ảnh sản phẩm"><svg width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.75" viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="M21 15l-5-5L5 21"/></svg></button>
<button type="button" class="r35-btn r35-btn-sm shv-sx-act-icon${touchCls}" data-action="edit-alert" data-sku="${escapeHtml(p.sku)}" onclick="OmiHubInventory.openInlineAlertEditor(this.getAttribute('data-sku'))" title="Sửa mức cảnh báo hết hàng" aria-label="Sửa mức cảnh báo hết hàng"><svg width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.75" viewBox="0 0 24 24" aria-hidden="true"><path d="M18 8A6 6 0 006 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 01-3.46 0"/></svg></button>
<button type="button" class="r35-btn r35-btn-sm shv-sx-act-icon shv-sx-act-danger${touchCls}" data-action="delete-sku" data-sku="${escapeHtml(p.sku)}" onclick="OmiHubInventory.requestDeleteProduct(this.getAttribute('data-sku'))" title="${canHardDel ? 'Xóa sản phẩm' : 'Ẩn sản phẩm'}" aria-label="${canHardDel ? 'Xóa sản phẩm' : 'Ẩn sản phẩm'}"><svg width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.75" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 6h18"/><path d="M8 6V4a1 1 0 011-1h6a1 1 0 011 1v2"/><path d="M19 6l-1 14a2 2 0 01-2 2H8a2 2 0 01-2-2L5 6"/></svg></button>
</div></article>`;
  }

  function renderProductCards(isMobile) {
    const emptyOrErr = renderProductsStateBox();
    if (emptyOrErr) {
      return `<div class="shv-sx-state-box${emptyOrErr.isError ? ' shv-sx-state-err' : ''}" data-state="${emptyOrErr.stateAttr}">${emptyOrErr.html}</div>`;
    }
    const collisionMap = buildSkuCaseCollisionMap((state.products || []).concat(state.alerts.items || []));
    return state.products.map(raw => renderProductCard(raw, collisionMap, isMobile)).join('');
  }

  function delCtx() {
    return { state, renderView, loadData, fetchStockAlertsPage, apiRequest, extractErrorInfo, sanitizeOperatorText, msgBox };
  }

  function isStockWarningRouteActive() {
    if (typeof document !== 'undefined') {
      if (document.body && typeof document.body.getAttribute === 'function') {
        const av = String(document.body.getAttribute('data-active-view') || '').trim();
        if (av) return av === 'view-stock-warning';
      }
      if (typeof document.getElementById === 'function') {
        const swView = document.getElementById('view-stock-warning');
        if (swView && swView.style && swView.style.display === 'block') return true;
      }
    }
    if (typeof window !== 'undefined' && window.location && window.location.hash) {
      const h = String(window.location.hash || '').trim().toLowerCase();
      if (h === '#stock-warning' || h === '#view-stock-warning') return true;
    }
    return false;
  }

  function getDeleteBannersHtml(surface) {
    const swActive = isStockWarningRouteActive();
    if (surface === 'stock-warning' && !swActive) return '';
    if (surface === 'products' && swActive) return '';
    const m = typeof window !== 'undefined' ? window.OmiHubInventorySubtabsMobile : null;
    return m && typeof m.getDeleteBannersHtml === 'function' ? m.getDeleteBannersHtml(delCtx()) : '';
  }

  function renderMarketplaceStockSyncPanel(isMob) {
    const m = typeof window !== 'undefined' ? window.OmiHubInventorySubtabsMobile : null;
    return m && typeof m.renderMarketplaceStockSyncPanel === 'function' ? m.renderMarketplaceStockSyncPanel(state, isMob) : '';
  }

  function mktCtx() {
    return { state, renderView, loadData };
  }

  function renderProductsWorkspace() {
    const m = typeof window !== 'undefined' ? window.OmiHubInventorySubtabsMobile : null;
    const isMob = isMobileSurface();
    lastProductsMobile = isMob;
    const isTable = !isMob && state.viewMode === 'table';
    const c = state.tabCounts;
    const tabs = [
      ['all', 'Tất cả', c.all, ''],
      ['active', 'Đang hoạt động', c.active, 'background:#ecfdf5;color:#065f46;'],
      ['warning', 'Sắp hết hàng', c.warning, 'background:#fef3c7;color:#92400e;'],
      ['out', 'Hết hàng', c.out, 'background:#fee2e2;color:#991b1b;'],
      ['hidden', 'Đã ẩn', c.hidden, ''],
    ];
    const viewToggleHtml = isMob ? '' : `<div id="r35-view-mode-toggle" class="shv-sx-view-toggle" role="group" aria-label="Kiểu hiển thị">
<button type="button" id="r35-btn-view-grid" class="r35-btn r35-btn-sm${!isTable ? ' r35-btn-primary' : ''}" onclick="OmiHubInventory.setViewMode('grid')" title="Xem dạng thẻ">Thẻ</button>
<button type="button" id="r35-btn-view-table" class="r35-btn r35-btn-sm${isTable ? ' r35-btn-primary' : ''}" onclick="OmiHubInventory.setViewMode('table')" title="Xem dạng bảng">Bảng</button>
</div>`;
    const listHtml = isMob
      ? `<div id="r35-products-mobile-list" data-products-surface="mobile" class="shv-sx-mobile-list" style="margin-top:12px;">${renderProductCards(true)}</div>`
      : isTable
        ? `<div class="r35-scroll-x" style="margin-top:12px;"><table class="r35-table" id="r35-products-table"><thead><tr>
<th style="width:36px;"><input type="checkbox" id="r35-select-all" onclick="OmiHubInventory.toggleSelectAll(this.checked)" /></th>
<th>Sản phẩm / SKU</th><th>Vị trí kệ</th><th class="r35-tr">Giá bán</th><th class="r35-tr">Giá nhập</th><th class="r35-tc">Tồn kho</th><th class="r35-tc">Đang giữ</th><th class="r35-tc">Khả dụng</th><th class="r35-tc">Trạng thái</th><th class="r35-tr">Thao tác</th>
</tr></thead><tbody>${renderTableRows()}</tbody></table></div>`
        : `<div id="r35-products-grid" data-products-surface="desktop-grid" class="shv-sx-grid" style="margin-top:12px;">${renderProductCards(false)}</div>`;
    const selBarHtml = m && typeof m.renderSelectionActionBar === 'function' ? m.renderSelectionActionBar(state) : '';
    return `<div id="r35-products-workspace-panel" data-products-surface="${isMob ? 'mobile' : (isTable ? 'desktop-table' : 'desktop-grid')}">
<div class="feature-tabs-bar shv-sx-status-tabs" style="margin-top:12px;">${tabs.map(t => `<button type="button" data-tab="${t[0]}" class="feature-tab-btn ${state.tab === t[0] ? 'active' : ''}" onclick="OmiHubInventory.setTab('${t[0]}')">${t[1]} <span class="tab-counter" ${t[3] ? `style="${t[3]}"` : ''}>${formatNum(t[2])}</span></button>`).join('')}</div>
<div class="r35-toolbar" style="margin-top:10px;">
<div class="shv-inv-search-row"><input type="text" id="r35-product-search" class="r35-input" style="flex:1;min-width:200px;" placeholder="Tìm tên, mã SKU, barcode..." value="${escapeHtml(state.searchInputDraft !== undefined ? state.searchInputDraft : state.search)}" oninput="OmiHubInventory.onSearchInput(this.value)" onkeyup="if(event.key==='Enter')OmiHubInventory.onSearch(this.value)" /><button type="button" class="r35-btn" onclick="OmiHubInventory.onSearch(document.getElementById('r35-product-search').value)">Tìm kiếm</button></div>
<div class="shv-inv-filter-row"><select id="r35-category-filter" class="r35-select" onchange="OmiHubInventory.setCategory(this.value)">${renderCategoryOptions()}</select><button type="button" id="r35-btn-stocktake-csv" class="r35-btn" ${state.stocktakeExporting ? 'disabled' : ''} onclick="OmiHubInventory.exportStocktakeCsv()">${state.stocktakeExporting ? 'Đang xuất...' : 'Phiếu kiểm kê'}</button><button type="button" id="r35-btn-mkt-stock-sync" class="r35-btn" onclick="OmiHubInventory.openMarketplaceStockSyncPanel()">${state.marketplaceSync && state.marketplaceSync.open ? 'Ẩn đối soát Sàn' : 'Đồng bộ tồn từ Sàn'}</button></div>
${viewToggleHtml}
</div>
${state.stocktakeMsg ? msgBox('r35-stocktake-csv-msg', state.stocktakeMsg.cls, state.stocktakeMsg.icon, state.stocktakeMsg.text) : ''}
${renderMarketplaceStockSyncPanel(isMob)}
${renderInlineAlertEditor()}${renderInlineImageEditor()}${selBarHtml}${getDeleteBannersHtml('products')}
${listHtml}
${renderPagination()}</div>`;
  }

  function renderPoolOptions(selectedId) {
    const opts = [
      `<option value="" ${!selectedId ? 'selected' : ''}>Kho chung (chưa phân bổ)</option>`,
    ];
    for (const p of getActivePools()) {
      opts.push(
        `<option value="${escapeHtml(p.id)}" ${selectedId === p.id ? 'selected' : ''}>${escapeHtml(p.name)} (${escapeHtml(p.id.slice(0, 8))})</option>`
      );
    }
    return opts.join('');
  }

  function getAssignedShopsForPool(poolId) {
    const sp = state.shopPools;
    const out = [];
    for (const s of sp.shops || []) {
      const ch = String(s.channel || '').trim();
      const sid = String(s.shop_id || s.shopId || '').trim();
      if (!ch || !sid) continue;
      const rec = sp.assignments[`${ch}::${sid}`];
      const assignedId = rec && rec.assignment ? rec.assignment.poolId || '' : '';
      if ((poolId === null && !assignedId) || (poolId && assignedId === poolId)) {
        out.push({ channel: ch, shopId: sid, name: s.shop_name || s.name || sid });
      }
    }
    return out;
  }

  function renderPoolsWorkspace() {
    const ps = state.pools;
    const xfer = ps.transfer;
    const alloc = ps.allocation;
    const activePools = getActivePools();
    const scopeFilter = ps.scopeFilter || 'ALL';
    const visiblePools =
      scopeFilter === 'ALL'
        ? activePools
        : scopeFilter === 'UNALLOCATED'
          ? []
          : activePools.filter(p => p.id === scopeFilter);

    const skuOptions = (state.products || [])
      .map(
        p =>
          `<option value="${escapeHtml(p.sku)}" ${ps.selectedSku === p.sku ? 'selected' : ''}>${escapeHtml(p.sku)} — ${escapeHtml(p.productName)}</option>`
      )
      .join('');

    const poolScopeFilterHtml = `
      <div class="r35-pool-filter-bar" id="r35-pool-scope-filter-bar" style="margin-top:10px;">
        <label class="r35-label" for="r35-pool-scope-filter" style="margin:0;">Lọc góc nhìn kho:</label>
        <select id="r35-pool-scope-filter" class="r35-select" style="min-height:36px;" onchange="window.OmiHubWarehouseInventory.setPoolScopeFilter(this.value)">
          <option value="ALL" ${scopeFilter === 'ALL' ? 'selected' : ''}>Tổng kho (Tất cả kho phụ + Chưa phân bổ)</option>
          <option value="UNALLOCATED" ${scopeFilter === 'UNALLOCATED' ? 'selected' : ''}>Chưa phân bổ (Kho chung)</option>
          ${activePools.map(p => `<option value="${escapeHtml(p.id)}" ${scopeFilter === p.id ? 'selected' : ''}>Kho phụ: ${escapeHtml(p.name)}</option>`).join('')}
        </select>
        <button type="button" class="r35-btn r35-btn-sm ${scopeFilter === 'ALL' ? 'r35-btn-primary' : ''}" onclick="window.OmiHubWarehouseInventory.setPoolScopeFilter('ALL')">Tổng kho</button>
        <button type="button" class="r35-btn r35-btn-sm ${scopeFilter === 'UNALLOCATED' ? 'r35-btn-primary' : ''}" onclick="window.OmiHubWarehouseInventory.setPoolScopeFilter('UNALLOCATED')">Chưa phân bổ</button>
        ${activePools.map(p => `<button type="button" class="r35-btn r35-btn-sm ${scopeFilter === p.id ? 'r35-btn-primary' : ''}" onclick="window.OmiHubWarehouseInventory.setPoolScopeFilter('${escapeHtml(p.id)}')">${escapeHtml(p.name)}</button>`).join('')}
      </div>
    `;

    const poolCardsHtml = visiblePools.length
      ? `<div class="r35-pool-grid">${visiblePools.map(p => {
          const isRenaming = ps.renamingPoolId === p.id;
          const isArchiving = ps.archivingPoolId === p.id;
          const isExpanded = Boolean(ps.expandedPoolIds && ps.expandedPoolIds[p.id]);
          const assignedShops = getAssignedShopsForPool(p.id);
          const allocEntry = alloc && Array.isArray(alloc.allocations) ? alloc.allocations.find(a => a.poolId === p.id) : null;
          return `<div class="r35-pool-chip-card" data-pool-id="${escapeHtml(p.id)}">
<div class="r35-flex-between"><strong style="color:#0f172a;font-size:13.5px;">${escapeHtml(p.name)}</strong><span class="r35-badge r35-badge-draft">${escapeHtml(p.activationState || 'DRAFT')}</span></div>
<div class="r35-mono r35-muted">ID: ${escapeHtml(p.id)}</div>
<div class="r35-muted">Gian hàng gán: <strong>${formatNum(assignedShops.length)}</strong>${alloc ? ` · SKU ${escapeHtml(ps.selectedSku)}: <strong>${formatNum(allocEntry ? allocEntry.quantity : 0)}</strong>` : ''}</div>
<div class="r35-pool-card-actions">
<button type="button" class="r35-btn r35-btn-sm" data-pool-action="expand" data-pool-id="${escapeHtml(p.id)}" onclick="OmiHubInventory.togglePoolExpand(this.getAttribute('data-pool-id'))">${isExpanded ? 'Thu gọn' : 'Chi tiết'}</button>
<button type="button" class="r35-btn r35-btn-sm" data-pool-action="rename" data-pool-id="${escapeHtml(p.id)}" onclick="OmiHubInventory.startRenamePool(this.getAttribute('data-pool-id'))">Đổi tên</button>
<button type="button" class="r35-btn r35-btn-sm r35-btn-danger" data-pool-action="archive" data-pool-id="${escapeHtml(p.id)}" onclick="OmiHubInventory.requestArchivePool(this.getAttribute('data-pool-id'))">Lưu trữ</button>
</div>
${isRenaming ? `<div class="r35-pool-expand-box" id="r35-pool-rename-box"><label class="r35-label" for="r35-pool-rename-input">Tên kho phụ mới:</label><input type="text" id="r35-pool-rename-input" class="r35-input" style="min-height:34px;margin-top:4px;width:100%;" value="${escapeHtml(ps.renameValue)}" oninput="OmiHubInventory.setPoolRenameValue(this.value)" /><div class="r35-flex-wrap" style="margin-top:6px;"><button type="button" id="r35-btn-pool-rename-save" class="r35-btn r35-btn-sm r35-btn-primary" ${ps.renameSaving ? 'disabled' : ''} onclick="OmiHubInventory.submitRenamePool()">${ps.renameSaving ? 'Đang lưu...' : 'Lưu tên'}</button><button type="button" class="r35-btn r35-btn-sm" onclick="OmiHubInventory.cancelRenamePool()">Hủy</button></div>${msgBox('r35-pool-rename-error', 'r35-msg-err', '', ps.renameError)}</div>` : ''}
${isArchiving ? `<div class="r35-pool-expand-box" id="r35-pool-archive-box" style="background:#fef2f2;border-color:#fecaca;"><div class="r35-msg-err" style="margin-top:0;">Xác nhận lưu trữ kho "${escapeHtml(p.name)}"? Hệ thống chặn nếu còn tồn phân bổ, giữ hàng đơn hoặc shop đang dùng kho này.</div><div class="r35-flex-wrap" style="margin-top:6px;"><button type="button" id="r35-btn-pool-archive-confirm" class="r35-btn r35-btn-sm r35-btn-danger" ${ps.archiveSubmitting ? 'disabled' : ''} onclick="OmiHubInventory.confirmArchivePool()">${ps.archiveSubmitting ? 'Đang xử lý...' : 'Xác nhận lưu trữ'}</button><button type="button" class="r35-btn r35-btn-sm" onclick="OmiHubInventory.cancelArchivePool()">Hủy</button></div>${msgBox('r35-pool-archive-error', 'r35-msg-err', '', ps.archiveError)}</div>` : ''}
${isExpanded ? `<div class="r35-pool-expand-box"><div style="font-size:11.5px;font-weight:700;color:#334155;">Gian hàng đang dùng kho này:</div>${assignedShops.length ? `<ul style="margin:4px 0 0 16px;padding:0;font-size:11.5px;color:#475569;">${assignedShops.map(s => `<li>[${escapeHtml(s.channel.toUpperCase())}] ${escapeHtml(s.name)} (${escapeHtml(s.shopId)})</li>`).join('')}</ul>` : '<div class="r35-muted">Chưa có gian hàng nào gán vào kho này.</div>'}<div style="margin-top:6px;"><button type="button" class="r35-btn r35-btn-sm" onclick="OmiHubInventory.openLedgerForPool('${escapeHtml(p.id)}')">Xem nhật ký kho này</button></div></div>` : ''}
</div>`;
        }).join('')}</div>`
      : scopeFilter === 'UNALLOCATED'
        ? '<div class="r35-sub" style="padding:10px 0;">Đang lọc chế độ <strong>Chưa phân bổ (Kho chung)</strong> — hiển thị phần tồn vật lý chưa chia vào kho phụ.</div>'
        : '<div class="r35-sub" style="padding:10px 0;">Chưa có kho phụ nào được tạo (toàn bộ hàng hiện nằm tại Kho chung chưa phân bổ).</div>';

    let allocPanelHtml = '';
    if (ps.allocLoading) {
      allocPanelHtml = `<div class="r35-sub" style="padding:12px;">Đang tải chi tiết phân bổ kho của SKU <code>${escapeHtml(ps.selectedSku)}</code>...</div>`;
    } else if (ps.allocError) {
      allocPanelHtml = msgBox('', 'r35-banner-err', '', ps.allocError);
    } else if (alloc) {
      const staleBanner = alloc.state === 'RECONCILIATION_REQUIRED'
        ? '<div class="r35-banner-warn" style="font-weight:700;">RECONCILIATION_REQUIRED — Dữ liệu tồn vật lý / đang giữ / phân bổ đang lệch, cần đối soát trước khi sử dụng!</div>'
        : '';
      const subtabsMob = typeof window !== 'undefined' ? window.OmiHubInventorySubtabsMobile : null;
      const allocContentHtml = subtabsMob && typeof subtabsMob.renderPoolsAllocBody === 'function'
        ? subtabsMob.renderPoolsAllocBody(alloc, scopeFilter, getPoolDisplayName, isMobileSurface())
        : '';
      allocPanelHtml = `<div id="r35-pool-allocation-detail" style="margin-top:12px;">${staleBanner}
<div class="r35-kpi-grid">
<div class="r35-kpi-box"><div class="r35-kpi-label">Tồn vật lý</div><div class="r35-kpi-val">${formatNum(alloc.physical)}</div></div>
<div class="r35-kpi-box"><div class="r35-kpi-label">Đang giữ đơn</div><div class="r35-kpi-val" style="color:#d97706;">${formatNum(alloc.reserved)}</div></div>
<div class="r35-kpi-box"><div class="r35-kpi-label">Đã chia kho phụ</div><div class="r35-kpi-val" style="color:#3730a3;">${formatNum(alloc.allocated)}</div></div>
<div class="r35-kpi-box"><div class="r35-kpi-label">Kho chung khả dụng</div><div class="r35-kpi-val" style="color:#16a34a;">${alloc.unallocatedAvailable === null ? 'Cần đối soát' : formatNum(alloc.unallocatedAvailable)}</div></div>
</div>
${allocContentHtml}</div>`;
    }

    const fromLabel = getPoolDisplayName(xfer.fromPoolId || null);
    const toLabel = getPoolDisplayName(xfer.toPoolId || null);
    return `<div id="r35-pools-workspace-panel" style="margin-top:14px;">
<div class="r35-draft-banner"><div><span class="r35-badge r35-badge-draft">NHÁP (DRAFT)</span><strong style="margin-left:6px;">Cấu hình Kho phụ & Phân bổ tồn (Chưa kích hoạt trừ tồn đơn thật)</strong><div class="r35-sub" style="margin-top:3px;">Tồn vật lý gốc & tồn đang giữ đơn luôn ở bảng chuẩn. Phân bổ kho phụ dùng để kiểm tra thử & chuẩn bị trước cutover.</div></div><button type="button" class="r35-btn r35-btn-sm" onclick="OmiHubInventory.loadPools()">Làm mới kho phụ</button></div>
${msgBox('', 'r35-banner-err', '', ps.error)}
<div class="r35-inline-panel">
<div style="font-weight:700;color:#0f172a;font-size:13.5px;">1. Danh sách, Bộ lọc động & Quản lý Kho phụ (Tạo / Đổi tên / Lưu trữ)</div>
<div class="r35-toolbar" style="margin-top:8px;margin-bottom:0;"><input type="text" id="r35-pool-new-name" class="r35-input" style="flex:1;min-width:200px;" placeholder="Nhập tên kho phụ (vd: Kho Phụ 1, Kho TikTok HCM...)" value="${escapeHtml(ps.newName)}" oninput="OmiHubInventory.setPoolNewName(this.value)" /><button type="button" id="r35-btn-create-pool" class="r35-btn r35-btn-primary" ${ps.creating ? 'disabled' : ''} onclick="OmiHubInventory.createPool()">${ps.creating ? 'Đang tạo...' : '+ Tạo kho phụ (Nháp)'}</button></div>
${poolScopeFilterHtml}${msgBox('r35-pool-create-error', 'r35-msg-err', '', ps.formError)}${msgBox('r35-pool-create-notice', 'r35-msg-ok', '', ps.notice)}${poolCardsHtml}
${ps.nextCursor ? '<div style="margin-top:10px;"><button type="button" id="r35-btn-pools-more" class="r35-btn r35-btn-sm" onclick="OmiHubInventory.loadMorePools()">Tải thêm kho phụ →</button></div>' : ''}
</div>
<div class="r35-inline-panel">
<div style="font-weight:700;color:#0f172a;font-size:13.5px;">2. Soi phân bổ theo kho & Chuyển tồn giữa Kho chung / Kho phụ theo SKU</div>
<div class="r35-toolbar" style="margin-top:8px;"><select id="r35-pool-sku-select" class="r35-select" style="max-width:min(300px,100%);" onchange="if(this.value)OmiHubInventory.loadPoolAllocations(this.value)"><option value="">-- Chọn nhanh SKU trong trang hiện tại --</option>${skuOptions}</select><input type="text" id="r35-pool-sku-input" class="r35-input" list="r35-pool-sku-datalist" style="min-width:180px;flex:1;" placeholder="Hoặc nhập chính xác mã SKU..." value="${escapeHtml(ps.selectedSku)}" oninput="OmiHubInventory.setPoolSelectedSku(this.value)" /><button type="button" id="r35-btn-load-alloc" class="r35-btn" onclick="OmiHubInventory.loadPoolAllocations()">Xem phân bổ</button></div>
${allocPanelHtml}
<div id="r35-pool-transfer-box" style="margin-top:14px;padding-top:12px;border-top:1px solid #e2e8f0;">
<div style="font-weight:700;font-size:12.5px;color:#334155;margin-bottom:8px;">Chuyển phân bổ tồn (Atomic Transfer — Nháp)</div>
<div class="r35-grid-2"><div class="r35-form-group" style="margin-bottom:0;"><label class="r35-label" for="r35-transfer-from">Từ kho nguồn</label><select id="r35-transfer-from" class="r35-select" onchange="OmiHubInventory.updateTransferField('fromPoolId',this.value)">${renderPoolOptions(xfer.fromPoolId)}</select></div><div class="r35-form-group" style="margin-bottom:0;"><label class="r35-label" for="r35-transfer-to">Đến kho đích</label><select id="r35-transfer-to" class="r35-select" onchange="OmiHubInventory.updateTransferField('toPoolId',this.value)">${renderPoolOptions(xfer.toPoolId)}</select></div></div>
<div class="r35-toolbar" style="margin-top:10px;margin-bottom:0;"><label class="r35-label" for="r35-transfer-qty" style="margin:0;">Số lượng chuyển:</label><input type="number" id="r35-transfer-qty" class="r35-input" style="width:120px;min-height:36px;" min="1" step="1" value="${escapeHtml(xfer.quantity)}" oninput="OmiHubInventory.updateTransferField('quantity',this.value)" /><label class="r35-flex-wrap" style="font-size:12.5px;color:#0f172a;cursor:pointer;"><input type="checkbox" id="r35-transfer-confirm" ${xfer.confirmed ? 'checked' : ''} onchange="OmiHubInventory.updateTransferField('confirmed',this.checked)" /> Xác nhận chuyển nháp: <strong>${escapeHtml(xfer.quantity || '0')}</strong> ${escapeHtml(ps.selectedSku || 'SKU')} (${escapeHtml(fromLabel)} → ${escapeHtml(toLabel)})</label><button type="button" id="r35-btn-transfer-submit" class="r35-btn r35-btn-primary" ${xfer.submitting ? 'disabled' : ''} onclick="OmiHubInventory.submitPoolTransfer()">${xfer.submitting ? 'Đang chuyển...' : 'Xác nhận chuyển tồn (Nháp)'}</button></div>
${msgBox('r35-pool-transfer-error', 'r35-msg-err', '', xfer.error)}${msgBox('r35-pool-transfer-notice', 'r35-msg-ok', '', xfer.notice)}
</div></div></div>`;
  }

  function renderAlertsWorkspace() {
    const al = state.alerts;
    const collisionMap = buildSkuCaseCollisionMap((state.products || []).concat(al.items || []));
    const subtabsMob = typeof window !== 'undefined' ? window.OmiHubInventorySubtabsMobile : null;
    const alertsContentHtml = subtabsMob && typeof subtabsMob.renderAlertsBody === 'function'
      ? subtabsMob.renderAlertsBody(al, collisionMap, isMobileSurface())
      : '';
    return `<div id="r35-alerts-workspace-panel" style="margin-top:14px;">
<div class="r35-inline-panel" style="margin-top:0;background:#fff7ed;border-color:#fed7aa;"><div class="r35-flex-between"><div><strong style="color:#9a3412;">Cảnh báo tồn kho thấp theo Tổng kho</strong><div class="r35-sub" style="color:#7c2d12;margin-top:2px;">Đặt ngưỡng <code>0</code> để tắt cảnh báo sắp hết (vẫn báo đỏ khi hết hàng).</div></div><button type="button" id="r35-btn-alerts-refresh" class="r35-btn r35-btn-sm" onclick="OmiHubInventory.loadStockAlerts()">Quét lại từ đầu</button></div></div>
${msgBox('r35-alerts-error', 'r35-banner-err', '', al.error)}
${msgBox('r35-alerts-op-error', 'r35-banner-err', '', al.opError)}
${msgBox('r35-alerts-notice', 'r35-banner-ok', '', al.notice)}
${getDeleteBannersHtml('products')}
${alertsContentHtml}
<div class="r35-flex-between r35-sub" style="margin-top:12px;"><div>Đã quét: <strong id="r35-alerts-scanned-count">${formatNum(al.scanned)}</strong> SKU · Đang hiển thị <strong>${formatNum(al.items.length)}</strong> cảnh báo</div><div>${al.nextCursor ? `<button type="button" id="r35-btn-alerts-more" class="r35-btn r35-btn-sm r35-btn-primary" ${al.loading ? 'disabled' : ''} onclick="OmiHubInventory.loadMoreStockAlerts()">${al.loading ? 'Đang tải...' : 'Tải thêm trang tiếp theo →'}</button>` : '<span class="r35-muted">Đã quét hết danh sách SKU.</span>'}</div></div>
</div>`;
  }

  function resolveCatalogMappingState(item) {
    const subtabsMob = typeof window !== 'undefined' ? window.OmiHubInventorySubtabsMobile : null;
    if (subtabsMob && typeof subtabsMob.resolveCatalogMappingState === 'function') {
      return subtabsMob.resolveCatalogMappingState(item);
    }
    const raw = String(item?.mappingState || item?.mapping_state || '').trim().toUpperCase();
    const st = String(item?.status || '').trim().toUpperCase();
    if (raw === 'STALE' || raw === 'RETIRED' || item?.isStale === true || item?.stale === true || item?.retired === true || st === 'STALE' || st === 'RETIRED') {
      return 'STALE';
    }
    if (raw === 'ACTIVE' || item?.activeVersion || item?.active_version) return 'ACTIVE';
    if (item?.unlinkedManually === true || raw === 'PENDING_MAPPING') return 'PENDING_MAPPING';
    if (raw === 'DRAFT' || (item?.draftVersion !== null && item?.draftVersion !== undefined)) return 'DRAFT';
    return 'PENDING_MAPPING';
  }

  function renderCatalogWorkspace() {
    const cat = state.catalog;
    const filteredShops = (cat.shops || []).filter(s => cat.channelFilter === 'all' || String(s.channel || '').toLowerCase() === cat.channelFilter);
    const shopOpts = shopSelectOpts(filteredShops, cat.shopKey, '-- Chọn gian hàng xem danh mục --');
    const visibleItems = (cat.items || []).filter(item => !cat.mappingFilter || cat.mappingFilter === 'ALL' || resolveCatalogMappingState(item) === cat.mappingFilter);
    const parts = String(cat.shopKey || '').split('::');
    const activeChannel = parts.length >= 2 ? parts[0] : '';
    const activeShopId = parts.length >= 2 ? parts.slice(1).join('::') : '';
    const subtabsMob = typeof window !== 'undefined' ? window.OmiHubInventorySubtabsMobile : null;
    const isMob = isMobileSurface();
    const catalogBodyHtml = subtabsMob && typeof subtabsMob.renderCatalogBody === 'function'
      ? subtabsMob.renderCatalogBody(cat, activeChannel, activeShopId, visibleItems, isMob)
      : '';
    const catalogModalHtml = subtabsMob && typeof subtabsMob.renderCatalogMappingModal === 'function'
      ? subtabsMob.renderCatalogMappingModal({ state, isMobile: isMob, renderPoolOptions })
      : '';

    const rp = cat.retirePending;
    return `<div id="r35-catalog-workspace-panel" style="margin-top:14px;">
<div class="r35-draft-banner" style="background:#f0fdf4;border-color:#bbf7d0;color:#14532d;">
<div><strong>Liên kết SKU Sàn &amp; Combo phân loại</strong><div class="r35-sub" style="color:#14532d;margin-top:3px;">Mã SKU sàn trùng mã kho tự động khớp 1:1; bấm <strong>Chọn SKU kho</strong> ở từng phân loại để chọn sản phẩm kho hoặc ghép Combo nhiều SKU.</div></div>
<div class="r35-flex-wrap"><button type="button" id="r35-btn-catalog-auto-activate" class="r35-btn r35-btn-sm r35-btn-primary" ${cat.autoActivating ? 'disabled' : ''} onclick="OmiHubInventory.autoActivateCatalogExact()">${cat.autoActivating ? 'Đang khớp...' : 'Khớp tự động SKU trùng mã'}</button><button type="button" id="r35-btn-catalog-refresh" class="r35-btn r35-btn-sm" onclick="OmiHubInventory.loadCatalogVariants(null)">Tải lại danh mục</button>${activeShopId ? '<button type="button" id="r35-btn-catalog-retire-shop" class="r35-btn r35-btn-sm r35-btn-danger" onclick="OmiHubInventory.requestRetireStaleCatalog(\'shop\')">Ẩn tin đăng ngừng bán</button>' : ''}</div>
</div>
<div class="r35-toolbar">
<div class="shv-cat-search-wrap">
<input type="search" id="r35-catalog-search-input" class="r35-input" style="flex:1;min-width:190px;" placeholder="Tìm tên SP, tên phân loại, SKU sàn hoặc SKU kho..." value="${escapeHtml(cat.searchDraft || '')}" oninput="OmiHubInventory.onCatalogSearchInput(this.value)" onkeydown="if(event.key==='Enter'){event.preventDefault();OmiHubInventory.runCatalogSearchNow(false);}" />
${cat.searchDraft ? '<button type="button" class="r35-btn r35-btn-sm" aria-label="Xóa tìm kiếm" onclick="OmiHubInventory.runCatalogSearchNow(true)">✕</button>' : ''}
</div>
<select id="r35-catalog-channel-filter" class="r35-select" onchange="OmiHubInventory.setCatalogChannelFilter(this.value)"><option value="all" ${cat.channelFilter === 'all' ? 'selected' : ''}>Tất cả sàn</option><option value="shopee" ${cat.channelFilter === 'shopee' ? 'selected' : ''}>Shopee</option><option value="lazada" ${cat.channelFilter === 'lazada' ? 'selected' : ''}>Lazada</option><option value="tiktok" ${cat.channelFilter === 'tiktok' ? 'selected' : ''}>TikTok Shop</option></select>
<select id="r35-catalog-shop-filter" class="r35-select" style="flex:1;min-width:190px;" onchange="OmiHubInventory.setCatalogShopKey(this.value)">${shopOpts}</select>
<select id="r35-catalog-mapping-filter" class="r35-select" onchange="OmiHubInventory.setCatalogMappingFilter(this.value)"><option value="ALL" ${cat.mappingFilter === 'ALL' ? 'selected' : ''}>Mọi trạng thái</option><option value="PENDING_MAPPING" ${cat.mappingFilter === 'PENDING_MAPPING' ? 'selected' : ''}>Chưa liên kết</option><option value="DRAFT" ${cat.mappingFilter === 'DRAFT' ? 'selected' : ''}>Bản nháp</option><option value="ACTIVE" ${cat.mappingFilter === 'ACTIVE' ? 'selected' : ''}>Đã liên kết</option><option value="STALE" ${cat.mappingFilter === 'STALE' ? 'selected' : ''}>Ngừng bán</option></select>
</div>
<div class="shv-cat-filter-pills" role="group" aria-label="Lọc trạng thái liên kết">
${[['ALL', 'Tất cả'], ['PENDING_MAPPING', 'Chưa liên kết'], ['ACTIVE', 'Đã liên kết'], ['DRAFT', 'Bản nháp'], ['STALE', 'Ngừng bán']].map(([val, lbl]) => `<button type="button" class="shv-cat-filter-pill ${cat.mappingFilter === val ? 'active' : ''}" data-filter-state="${val}" onclick="OmiHubInventory.setCatalogMappingFilter('${val}')">${lbl}</button>`).join('')}
</div>
${rp ? `<div id="r35-catalog-retire-confirm" class="r35-banner-warn"><div>Xác nhận ẩn mẫu tin này khỏi danh sách đồng bộ (${rp.mode === 'single' ? `SP ${escapeHtml(rp.itemId)} / Phân loại ${escapeHtml(rp.variantId)}` : `Gian hàng ${escapeHtml(rp.shopId)}`})? Không xóa sản phẩm trong kho hay lịch sử kho.</div><div class="r35-flex-wrap" style="margin-top:8px;"><button type="button" id="r35-btn-catalog-retire-confirm" class="r35-btn r35-btn-sm r35-btn-danger" ${cat.retiring ? 'disabled' : ''} onclick="OmiHubInventory.confirmRetireStaleCatalog()">${cat.retiring ? 'Đang xử lý...' : 'Xác nhận ẩn mẫu này'}</button><button type="button" class="r35-btn r35-btn-sm" onclick="OmiHubInventory.cancelRetireStaleCatalog()">Hủy</button></div></div>` : ''}
${msgBox('r35-catalog-error', 'r35-banner-err', '', cat.error)}
${msgBox('r35-catalog-notice', 'r35-banner-ok', '', cat.notice)}
${catalogBodyHtml}
<div id="r35-catalog-pagination" class="r35-flex-between r35-sub" style="margin-top:12px;"><div>Trang danh mục: <strong>${formatNum(cat.pageIndex)}</strong> · Hiển thị <strong>${formatNum(visibleItems.length)}</strong> phân loại</div><div class="r35-flex-wrap">${cat.pageIndex > 1 ? '<button type="button" id="r35-btn-catalog-first" class="r35-btn r35-btn-sm" onclick="OmiHubInventory.loadCatalogVariants(null)">← Về trang đầu</button>' : ''}${cat.nextCursor ? `<button type="button" id="r35-btn-catalog-next" class="r35-btn r35-btn-sm r35-btn-primary" ${cat.loading ? 'disabled' : ''} onclick="OmiHubInventory.loadNextCatalogPage()">${cat.loading ? 'Đang tải...' : 'Trang tiếp theo →'}</button>` : '<span class="r35-muted">Đã đến cuối trang danh mục.</span>'}</div></div>
${catalogModalHtml}
</div>`;
  }

  function renderStockWarningView() {
    if (typeof document === 'undefined' || typeof document.getElementById !== 'function') return;
    const swRoot = document.getElementById('stock-warning-dynamic-root');
    if (!swRoot) return;
    const isMob = isMobileSurface();
    lastProductsMobile = isMob;
    const al = state.alerts;
    const collisionMap = buildSkuCaseCollisionMap((state.products || []).concat(al.items || []));
    const subtabsMob = typeof window !== 'undefined' ? window.OmiHubInventorySubtabsMobile : null;
    if (subtabsMob && typeof subtabsMob.renderStockWarningPage === 'function') {
      swRoot.innerHTML = subtabsMob.renderStockWarningPage(al, collisionMap, isMob, getDeleteBannersHtml('stock-warning'));
    }
  }

  function triggerCsvDownload(csv, filename) {
    if (typeof Blob === 'function' && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function' && typeof document.createElement === 'function') {
      const a = document.createElement('a');
      const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8;' }));
      a.href = url;
      a.download = filename;
      if (a.style) a.style.display = 'none';
      if (document.body && typeof document.body.appendChild === 'function') document.body.appendChild(a);
      if (typeof a.click === 'function') a.click();
      if (typeof a.remove === 'function') a.remove();
      if (typeof URL.revokeObjectURL === 'function') setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
  }

  function renderView() {
    const activeEl = typeof document !== 'undefined' ? document.activeElement : null;
    const preserveFocusId = activeEl && activeEl.id ? activeEl.id : null;
    const selStart = preserveFocusId && typeof activeEl.selectionStart === 'number' ? activeEl.selectionStart : null;
    const selEnd = preserveFocusId && typeof activeEl.selectionEnd === 'number' ? activeEl.selectionEnd : null;

    const root = ensureRootContainer();
    if (root) {
      ensureModals();
      const ws = state.workspace === 'recipes' ? 'catalog' : (state.workspace || 'products');
      const bodyHtml = ws === 'catalog' ? renderCatalogWorkspace()
        : ws === 'pools' ? renderPoolsWorkspace()
        : ws === 'ledger' ? ledgerMod.renderLedgerWorkspace()
        : ws === 'alerts' ? renderAlertsWorkspace()
        : renderProductsWorkspace();
      const isMob = isMobileSurface();
      lastProductsMobile = isMob;
      const wsTabs = isMob
        ? [['products', 'Sản phẩm'], ['catalog', 'Liên kết SKU'], ['ledger', 'Lịch sử'], ['alerts', 'Cảnh báo']]
        : [['products', 'Tất cả sản phẩm'], ['catalog', 'Liên kết SKU sàn'], ['ledger', 'Lịch sử trừ tồn'], ['alerts', 'Cảnh báo hết hàng']];
      const advTabs = [
        ['pools', 'Kho phụ (Nháp)'],
      ];
      const showAdv = Boolean(state.advancedOpen || ws === 'pools');
      const advBarHtml = showAdv
        ? `<div id="r35-advanced-tools-bar" class="shv-sx-adv-bar">${advTabs.map(t => `<button type="button" id="r35-ws-${t[0]}" class="r35-workspace-tab ${ws === t[0] ? 'active' : ''}" onclick="OmiHubInventory.setWorkspace('${t[0]}')">${t[1]}</button>`).join('')}<button type="button" id="r35-btn-sync-status" class="r35-btn r35-btn-sm" onclick="OmiHubInventory.openSyncModal()">Đồng bộ tồn sàn</button></div>`
        : '';
      const actHtml = isMob
        ? `<button type="button" id="r35-btn-new-product" class="r35-btn r35-btn-primary" onclick="OmiHubInventory.openCreateModal()">+ Tạo SP</button><button type="button" id="r35-btn-po-modal" class="r35-btn" onclick="OmiHubInventory.openPoModal()">Nhập</button><button type="button" id="r35-btn-bulk-modal" class="r35-btn" onclick="OmiHubInventory.openBulkModal()">Sửa loạt</button><button type="button" id="r35-btn-toggle-advanced" class="r35-btn${showAdv ? ' r35-btn-primary' : ''}" aria-expanded="${showAdv}" onclick="OmiHubInventory.toggleAdvancedTools()" aria-label="Nâng cao"><svg width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" aria-hidden="true"><line x1="4" y1="21" x2="4" y2="14"/><line x1="4" y1="10" x2="4" y2="3"/><line x1="12" y1="21" x2="12" y2="12"/><line x1="12" y1="8" x2="12" y2="3"/><line x1="20" y1="21" x2="20" y2="16"/><line x1="20" y1="12" x2="20" y2="3"/><line x1="1" y1="14" x2="7" y2="14"/><line x1="9" y1="8" x2="15" y2="8"/><line x1="17" y1="16" x2="23" y2="16"/></svg></button>`
        : `<button type="button" id="r35-btn-bulk-modal" class="r35-btn" onclick="OmiHubInventory.openBulkModal()">Sửa hàng loạt</button><button type="button" id="r35-btn-po-modal" class="r35-btn" onclick="OmiHubInventory.openPoModal()">Nhập hàng</button><button type="button" id="r35-btn-toggle-advanced" class="r35-btn${showAdv ? ' r35-btn-primary' : ''}" aria-expanded="${showAdv}" onclick="OmiHubInventory.toggleAdvancedTools()">Nâng cao</button><button type="button" id="r35-btn-new-product" class="r35-btn r35-btn-primary" onclick="OmiHubInventory.openCreateModal()">+ Tạo sản phẩm</button>`;
      root.innerHTML = `<div class="r35-card shv-inv-card-top">
<div class="r35-header-bar"><div class="shv-inv-title-block"><h2 style="margin:0;font-size:18px;color:#0f172a;">Sản Phẩm Kho</h2><div class="r35-sub" style="margin-top:2px;">Quản lý sản phẩm, giá bán, giá nhập và tồn kho</div></div>
<div class="r35-flex-wrap shv-inv-actions">${actHtml}</div></div>
<div class="r35-workspace-tabs shv-inv-ws-tabs" role="tablist" aria-label="Danh mục kho">${wsTabs.map(t => `<button type="button" id="r35-ws-${t[0]}" class="r35-workspace-tab ${ws === t[0] ? 'active' : ''}" onclick="OmiHubInventory.setWorkspace('${t[0]}')">${t[1]}</button>`).join('')}</div>
${advBarHtml}${renderSkuDatalist()}${bodyHtml}</div>`;
    }

    renderStockWarningView();

    if (preserveFocusId) {
      const nextInput = document.getElementById(preserveFocusId);
      if (nextInput && typeof nextInput.focus === 'function') {
        nextInput.focus();
        if (selStart !== null && typeof nextInput.setSelectionRange === 'function') {
          try {
            nextInput.setSelectionRange(selStart, selEnd !== null ? selEnd : selStart);
          } catch (_) {}
        }
      }
    }
  }

  function renderShopPoolBadges(assignmentsMap, poolsList) {
    if (typeof document === 'undefined' || typeof document.querySelectorAll !== 'function') return;
    const poolNameMap = new Map((poolsList || []).map(p => [p.id, p.name]));
    const slots = document.querySelectorAll('.shv-shop-pool-badge-slot[data-pool-channel][data-pool-shopid]');
    slots.forEach(slot => {
      const ch = slot.getAttribute('data-pool-channel') || '';
      const sid = slot.getAttribute('data-pool-shopid') || '';
      const key = `${ch}::${sid}`;
      const rec = assignmentsMap[key];
      if (!rec) return;
      if (rec.error) {
        slot.textContent = 'Kho: Chưa đọc được';
        slot.style.color = '#b91c1c';
        return;
      }
      const asg = rec.assignment;
      if (asg && asg.poolId) {
        const nm = poolNameMap.get(asg.poolId) || asg.poolId;
        slot.textContent = `Kho: ${nm}`;
        slot.style.color = '#3730a3';
      } else {
        slot.textContent = 'Kho: Kho chung';
        slot.style.color = '#475569';
      }
    });
  }

  function renderShopPoolCard() {
    if (typeof document === 'undefined') return;
    const shopView = el('view-shop-list');
    if (!shopView) return;
    let card = el('shv-shop-pool-assignment-card');
    if (!card) {
      card = document.createElement('div');
      card.id = 'shv-shop-pool-assignment-card';
      card.className = 'r35-card r35-shop-pool-card';
      shopView.appendChild(card);
    }
    const sp = state.shopPools;
    const poolMap = new Map((sp.pools || []).map(p => [p.id, p.name]));
    const rowsHtml = sp.loading && (!sp.shops || sp.shops.length === 0)
      ? '<div class="r35-sub">Đang tải cấu hình kho sử dụng (Nháp) cho các gian hàng...</div>'
      : (sp.shops || []).length === 0
        ? '<div class="r35-sub">Chưa có gian hàng nào để gán kho sử dụng.</div>'
        : sp.shops.map(s => {
            const ch = String(s.channel || '').trim();
            const sid = String(s.shop_id || s.shopId || '').trim();
            if (!ch || !sid) return '';
            const key = `${ch}::${sid}`;
            const rec = sp.assignments[key] || {};
            const savedPoolId = rec.assignment && rec.assignment.poolId ? rec.assignment.poolId : '';
            const savedVer = rec.assignment ? toFiniteNumber(rec.assignment.version, 0) : 0;
            const draftPoolId = sp.draftSelections[key] !== undefined ? sp.draftSelections[key] : savedPoolId;
            const isDirty = draftPoolId !== savedPoolId;
            const poolOptions = [`<option value="" ${!draftPoolId ? 'selected' : ''}>Kho chung (chưa phân bổ)</option>`]
              .concat((sp.pools || []).map(p => `<option value="${escapeHtml(p.id)}" ${draftPoolId === p.id ? 'selected' : ''}>${escapeHtml(p.name)}</option>`)).join('');
            const savedName = savedPoolId ? poolMap.get(savedPoolId) || savedPoolId : 'Kho chung (chưa phân bổ)';
            const targetName = draftPoolId ? poolMap.get(draftPoolId) || draftPoolId : 'Kho chung (chưa phân bổ)';
            const isSaving = sp.savingKey === key;
            return `<div class="r35-shop-pool-row" data-shop-pool-key="${escapeHtml(key)}">
<div style="min-width:200px;"><div style="font-weight:700;color:#0f172a;font-size:13px;">[${escapeHtml(ch.toUpperCase())}] ${escapeHtml(s.shop_name || s.name || sid)}</div><div class="r35-muted">Shop ID: <code>${escapeHtml(sid)}</code> · Hiện tại: <strong>${escapeHtml(savedName)}</strong> (v${formatNum(savedVer)})</div>${msgBox('', 'r35-msg-err', '', rec.error)}</div>
<div class="r35-flex-wrap"><label class="r35-label">Kho sử dụng (Nháp):</label><select class="r35-select shv-shop-pool-select" style="min-height:36px;" data-channel="${escapeHtml(ch)}" data-shopid="${escapeHtml(sid)}" onchange="OmiHubInventory.stageShopPoolChange(this.getAttribute('data-channel'),this.getAttribute('data-shopid'),this.value)">${poolOptions}</select></div>
${isDirty ? `<div class="shv-shop-pool-confirm-bar r35-banner-warn r35-flex-between" style="width:100%;margin-bottom:0;"><span><strong>Cảnh báo:</strong> Đổi kho sang <strong>${escapeHtml(targetName)}</strong> (Nháp) không làm thay đổi lịch sử đơn hàng cũ.</span><span class="r35-flex-wrap"><button type="button" class="r35-btn r35-btn-sm r35-btn-primary" ${isSaving ? 'disabled' : ''} data-channel="${escapeHtml(ch)}" data-shopid="${escapeHtml(sid)}" onclick="OmiHubInventory.confirmShopPoolAssignment(this.getAttribute('data-channel'),this.getAttribute('data-shopid'))">${isSaving ? 'Đang lưu...' : 'Xác nhận gán kho'}</button><button type="button" class="r35-btn r35-btn-sm" data-channel="${escapeHtml(ch)}" data-shopid="${escapeHtml(sid)}" onclick="OmiHubInventory.cancelShopPoolChange(this.getAttribute('data-channel'),this.getAttribute('data-shopid'))">Hủy</button></span></div>` : ''}
</div>`;
          }).join('');
    card.innerHTML = `<div class="r35-header-bar" style="margin-bottom:8px;"><div><strong style="font-size:14.5px;color:#0f172a;">Gán Kho Sử Dụng Theo Gian Hàng (Nháp / DRAFT)</strong><div class="r35-sub">Mỗi gian hàng chọn 1 kho phụ (hoặc dùng Kho chung). Chưa trừ tồn đơn thực tế cho tới khi cutover.</div></div><button type="button" id="shv-btn-refresh-shop-pools" class="r35-btn r35-btn-sm" onclick="OmiHubInventory.ensureShopPoolSection(true)">Tải lại kho shop</button></div>${msgBox('shv-shop-pool-error', 'r35-banner-err', '', sp.globalError)}${msgBox('shv-shop-pool-notice', 'r35-banner-ok', '', sp.globalNotice)}${rowsHtml}`;
    renderShopPoolBadges(sp.assignments, sp.pools);
  }

  const apiActions = createApiActions({ state: state, renderView: renderView });
  const {
    loadData,
    fetchStockAlertsPage,
    submitThresholdUpdate,
    fetchPoolsPage,
    fetchPoolAllocations,
    ensureRecipeShopsAndPools,
    ensureCatalogWorkspaceLoaded,
    fetchCatalogVariantsPage,
  } = apiActions;

  const ledgerMod = LedgerMod.createLedgerModule({
    state: state,
    core: Core,
    renderView: renderView,
    fetchPoolsPage: fetchPoolsPage,
  });

  window.OmiHubWarehouseInventory = {
    init: function () {
      if (typeof ledgerMod.bindResizeListener === 'function') {
        ledgerMod.bindResizeListener();
      }
      if (!productResizeBound && typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
        productResizeBound = true;
        window.addEventListener('resize', function () {
          const swPanel = typeof document !== 'undefined' && typeof document.getElementById === 'function' ? document.getElementById('view-stock-warning') : null;
          const swVisible = Boolean(swPanel && swPanel.style && swPanel.style.display !== 'none');
          const ws = state.workspace || 'products';
          if ((ws === 'products' || ws === 'alerts' || ws === 'catalog' || swVisible) && isMobileSurface() !== lastProductsMobile) {
            renderView();
          }
        });
      }
      renderView();
      const panel = document.getElementById('view-product-list');
      if (panel && panel.style.display !== 'none') {
        state._loaded = true;
        return loadData();
      }
    },
    ensureLoaded: function () {
      state.deleteConfirm = null;
      state.bulkDeleteConfirm = null;
      state.deleteMsg = null;
      if (!state._loaded && !state.loading) {
        state._loaded = true;
        return loadData();
      }
      renderView();
    },
    setViewMode: function (mode) {
      state.viewMode = mode === 'table' ? 'table' : 'grid';
      renderView();
      return state.viewMode;
    },
    toggleAdvancedTools: function (force) {
      state.advancedOpen = typeof force === 'boolean' ? force : !state.advancedOpen;
      renderView();
      return state.advancedOpen;
    },
    setWorkspace: function (ws) {
      const normalized = ws === 'recipes' ? 'catalog' : ws;
      const allowed = ['products', 'catalog', 'pools', 'ledger', 'alerts'];
      state.workspace = allowed.includes(normalized) ? normalized : 'products';
      state.deleteConfirm = null;
      state.bulkDeleteConfirm = null;
      if (state.workspace === 'pools') {
        state.advancedOpen = true;
      }
      renderView();
      if (state.workspace === 'catalog') {
        return ensureCatalogWorkspaceLoaded();
      }
      if (state.workspace === 'pools' && !state.pools.loaded && !state.pools.loading) {
        return fetchPoolsPage(null);
      }
      if (state.workspace === 'ledger') {
        return ledgerMod.fetchLedgerEntries();
      }
      if (state.workspace === 'alerts' && !state.alerts.loaded && !state.alerts.loading) {
        return fetchStockAlertsPage(null);
      }
    },
    setTab: function (tab) {
      state.tab = tab;
      state.page = 1;
      state.selectedSkus.clear();
      state.bulkDeleteConfirm = null;
      return loadData();
    },
    onSearchInput: function (val) {
      const rawVal = String(val ?? '');
      const nextVal = rawVal.trim();
      state.searchInputDraft = rawVal;
      if (state.searchDebounceTimer) {
        clearTimeout(state.searchDebounceTimer);
        state.searchDebounceTimer = null;
      }
      if (nextVal === state.search && state._loaded) {
        return;
      }
      state.searchDebounceTimer = setTimeout(() => {
        state.searchDebounceTimer = null;
        state.search = nextVal;
        state.page = 1;
        state.selectedSkus.clear();
        state.bulkDeleteConfirm = null;
        loadData();
      }, 350);
    },
    onSearch: function (val) {
      if (state.searchDebounceTimer) {
        clearTimeout(state.searchDebounceTimer);
        state.searchDebounceTimer = null;
      }
      state.searchInputDraft = undefined;
      state.search = (val || '').trim();
      state.page = 1;
      state.selectedSkus.clear();
      state.bulkDeleteConfirm = null;
      return loadData();
    },
    setCategory: function (cat) {
      state.category = cat;
      state.page = 1;
      state.selectedSkus.clear();
      state.bulkDeleteConfirm = null;
      return loadData();
    },
    setPage: function (page) {
      const total = Math.max(0, Number(state.total || 0));
      const pageSize = Math.max(1, Number(state.pageSize || 20));
      const totalPages = Math.max(1, Math.ceil(total / pageSize));
      const nextPage = Math.min(Math.max(1, Number(page) || 1), totalPages);
      state.page = nextPage;
      state.selectedSkus.clear();
      state.bulkDeleteConfirm = null;
      return loadData();
    },
    setPageSize: function (size) {
      const parsed = Number(size);
      const allowed = [20, 50, 100];
      state.pageSize = allowed.includes(parsed) ? parsed : 20;
      state.page = 1;
      state.selectedSkus.clear();
      state.bulkDeleteConfirm = null;
      return loadData();
    },
    reload: function () {
      return loadData();
    },
    normalizeProduct: normalizeInventoryProduct,
    normalizeSafeImageUrl: normalizeSafeImageUrl,
    getSkuCaseCollisions: function (items) {
      return buildSkuCaseCollisionMap(items || state.products);
    },
    buildStocktakeCsv: buildStocktakeCsv,
    exportStocktakeCsv: async function () {
      if (state.stocktakeExporting) return { ok: false, reason: 'BUSY' };
      state.stocktakeExporting = true;
      state.stocktakeMsg = null;
      renderView();
      try {
        let items;
        if (state._loaded && state.tab === 'all' && !state.search && state.category === 'all' && !state.error && state.products.length >= toFiniteNumber(state.total, 0)) {
          items = state.products.slice();
        } else {
          const bySku = new Map();
          let offset = 0;
          let expectedTotal = null;
          for (let page = 0; page < 50; page++) {
            const res = await apiRequest('GET', `/api/v1/inventory/products?tab=ALL&limit=100&offset=${offset}`);
            if (!res || !res.ok || !res.json || !res.json.data) {
              throw new Error(extractErrorInfo(res, 'Không tải được dữ liệu kiểm kê.').message);
            }
            const d = res.json.data;
            if (expectedTotal === null) expectedTotal = toFiniteNumber(d.total, 0);
            const rawItems = Array.isArray(d.items) ? d.items : [];
            if (rawItems.length === 0) break;
            let added = 0;
            for (const raw of rawItems) {
              const p = normalizeInventoryProduct(raw);
              if (p.sku && !bySku.has(p.sku)) {
                bySku.set(p.sku, p);
                added++;
              }
            }
            offset += rawItems.length;
            if (added === 0 || (expectedTotal > 0 && bySku.size >= expectedTotal)) break;
          }
          items = Array.from(bySku.values());
        }
        const csv = buildStocktakeCsv(items);
        const filename = `phieu-kiem-ke-${new Date().toISOString().slice(0, 10)}.csv`;
        triggerCsvDownload(csv, filename);
        const collisions = Object.keys(buildSkuCaseCollisionMap(items)).length;
        state.stocktakeMsg = { cls: 'r35-banner-ok', icon: '', text: `Đã xuất phiếu kiểm kê ${formatNum(items.length)} SKU (trống cột kiểm thực tế${collisions ? `, ${collisions} SKU cảnh báo trùng HOA/thường` : ''}).` };
        return { ok: true, rowCount: items.length, collisionCount: collisions, filename, csv };
      } catch (err) {
        const msg = (err && err.message) || 'Xuất phiếu kiểm kê thất bại.';
        state.stocktakeMsg = { cls: 'r35-banner-err', icon: '', text: msg };
        return { ok: false, error: msg };
      } finally {
        state.stocktakeExporting = false;
        renderView();
      }
    },
    toggleSelect: function (sku, checked) {
      if (checked) state.selectedSkus.add(sku);
      else state.selectedSkus.delete(sku);
      renderView();
    },
    toggleSelectAll: function (checked) {
      state.selectedSkus.clear();
      if (checked) {
        state.products.forEach(p => state.selectedSkus.add(p.sku));
      }
      renderView();
    },
    clearSelection: function () {
      state.selectedSkus.clear();
      state.bulkDeleteConfirm = null;
      renderView();
    },
    requestDeleteProduct: function (sku) {
      const m = typeof window !== 'undefined' ? window.OmiHubInventorySubtabsMobile : null;
      const target = String(sku || '').trim();
      if (!target || !m) return;
      state.deleteMsg = null;
      state.bulkDeleteConfirm = null;
      state.deleteConfirm = m.findSkuStockMeta(state, target);
      renderView();
    },
    cancelDeleteProduct: function () {
      state.deleteConfirm = null;
      renderView();
    },
    confirmDeleteProduct: function () {
      const m = typeof window !== 'undefined' ? window.OmiHubInventorySubtabsMobile : null;
      return m ? m.confirmDeleteProduct(delCtx()) : Promise.resolve();
    },
    hideProduct: function (sku) {
      const m = typeof window !== 'undefined' ? window.OmiHubInventorySubtabsMobile : null;
      return m ? m.hideProduct(delCtx(), sku) : Promise.resolve();
    },
    requestBulkDeleteSelected: function () {
      const items = (state.products || []).filter(p => state.selectedSkus.has(p.sku));
      const zeroSkus = items.filter(p => Number(p.stockQuantity || 0) === 0 && Number(p.reservedQuantity || 0) === 0).map(p => p.sku);
      if (!zeroSkus.length) return this.requestBulkHideSelected();
      state.deleteConfirm = null;
      state.deleteMsg = null;
      state.bulkDeleteConfirm = { mode: 'DELETE', skus: zeroSkus, skippedActive: Math.max(0, items.length - zeroSkus.length) };
      renderView();
    },
    requestBulkHideSelected: function () {
      const skus = Array.from(state.selectedSkus);
      if (!skus.length) return;
      state.deleteConfirm = null;
      state.deleteMsg = null;
      state.bulkDeleteConfirm = { mode: 'HIDE', skus, skippedActive: 0 };
      renderView();
    },
    cancelBulkDeleteSelected: function () {
      state.bulkDeleteConfirm = null;
      renderView();
    },
    confirmBulkDeleteSelected: function () {
      const m = typeof window !== 'undefined' ? window.OmiHubInventorySubtabsMobile : null;
      return m ? m.runBulkDeleteOrHide(delCtx(), 'DELETE') : Promise.resolve();
    },
    confirmBulkHideSelected: function () {
      const m = typeof window !== 'undefined' ? window.OmiHubInventorySubtabsMobile : null;
      return m ? m.runBulkDeleteOrHide(delCtx(), 'HIDE') : Promise.resolve();
    },
    openInlineImageEditor: function (sku) {
      const p = state.products.find(x => x.sku === sku);
      if (!p) return;
      state.inlineImageEdit = {
        sku: p.sku,
        productName: p.productName,
        currentImageUrl: p.imageUrl || '',
        ownerImageUrl: p.ownerImageUrl || '',
        imageSource: p.imageSource || null,
        inputUrl: p.ownerImageUrl || '',
        saving: false,
        error: null,
        notice: null,
      };
      renderView();
    },
    closeInlineImageEditor: function () {
      state.inlineImageEdit = null;
      renderView();
    },
    updateInlineImageUrl: function (val) {
      if (!state.inlineImageEdit) return;
      state.inlineImageEdit.inputUrl = String(val ?? '');
      state.inlineImageEdit.error = null;
      state.inlineImageEdit.notice = null;
      renderView();
    },
    saveOwnerProductImage: async function () {
      const ed = state.inlineImageEdit;
      if (!ed) return;
      const inputEl = el('r35-owner-image-url-input');
      const safeUrl = normalizeSafeImageUrl(String(inputEl && inputEl.value !== undefined ? inputEl.value : ed.inputUrl || '').trim());
      if (!safeUrl) {
        ed.error = 'Đường dẫn ảnh không hợp lệ — chỉ chấp nhận liên kết https:// hoặc đường dẫn assets/...';
        renderView();
        return;
      }
      return this._submitOwnerImage(safeUrl);
    },
    clearOwnerProductImage: async function () {
      return this._submitOwnerImage(null);
    },
    _submitOwnerImage: async function (nextUrl) {
      const ed = state.inlineImageEdit;
      if (!ed) return;
      ed.saving = true;
      ed.error = null;
      ed.notice = null;
      renderView();
      try {
        const res = await apiRequest('PUT', `/api/v1/inventory/products/${encodeURIComponent(ed.sku)}/image`, { body: { imageUrl: nextUrl } });
        if (res && res.ok) {
          const d = unwrapData(res) || {};
          const resolvedUrl = normalizeSafeImageUrl(d.image_url ?? d.imageUrl ?? (nextUrl || '')) || (nextUrl || '');
          const resolvedSource = d.image_source ?? d.imageSource ?? (nextUrl ? 'OWNER_OVERRIDE' : null);
          ed.ownerImageUrl = nextUrl || '';
          ed.inputUrl = nextUrl || '';
          ed.currentImageUrl = resolvedUrl;
          ed.imageSource = resolvedSource;
          ed.notice = nextUrl
            ? 'Đã lưu ảnh sản phẩm.'
            : resolvedUrl
              ? 'Đã chuyển về ảnh mặc định theo sản phẩm sàn.'
              : 'Đã xóa ảnh tùy chỉnh — sản phẩm hiện chưa có ảnh.';
          const prod = state.products.find(x => x.sku === ed.sku);
          if (prod) {
            prod.ownerImageUrl = ed.ownerImageUrl;
            prod.owner_image_url = ed.ownerImageUrl || null;
            prod.imageUrl = resolvedUrl;
            prod.image_url = resolvedUrl || null;
            prod.imageSource = resolvedSource;
            prod.image_source = resolvedSource;
          }
        } else {
          ed.error = sanitizeOperatorText(extractErrorInfo(res, nextUrl ? 'Không lưu được ảnh sản phẩm.' : 'Không xóa được ảnh ghi đè.').message, 'Thao tác ảnh thất bại.');
        }
      } catch (_) {
        ed.error = 'Mất kết nối máy chủ khi cập nhật ảnh sản phẩm.';
      } finally {
        ed.saving = false;
        renderView();
      }
    },
    setCatalogChannelFilter: function (ch) {
      const m = typeof window !== 'undefined' ? window.OmiHubInventorySubtabsMobile : null;
      if (m && typeof m.cancelCatalogSearchTimer === 'function') m.cancelCatalogSearchTimer();
      const cat = state.catalog;
      cat.search = String(cat.searchDraft || '').trim();
      cat.channelFilter = String(ch || 'all').toLowerCase();
      const matching = (cat.shops || []).filter(s => cat.channelFilter === 'all' || String(s.channel || '').toLowerCase() === cat.channelFilter);
      if (matching.length > 0 && !matching.some(s => getShopCatalogKey(s.channel, s.shop_id || s.shopId) === cat.shopKey)) {
        cat.shopKey = getShopCatalogKey(matching[0].channel, matching[0].shop_id || matching[0].shopId);
      } else if (matching.length === 0) {
        cat.shopKey = '';
      }
      cat.loaded = false;
      return fetchCatalogVariantsPage(null);
    },
    setCatalogShopKey: function (key) {
      const m = typeof window !== 'undefined' ? window.OmiHubInventorySubtabsMobile : null;
      if (m && typeof m.cancelCatalogSearchTimer === 'function') m.cancelCatalogSearchTimer();
      state.catalog.search = String(state.catalog.searchDraft || '').trim();
      state.catalog.shopKey = String(key || '').trim();
      state.catalog.loaded = false;
      state.catalog.notice = null;
      state.catalog.error = null;
      return fetchCatalogVariantsPage(null);
    },
    setCatalogMappingFilter: function (val) {
      const m = typeof window !== 'undefined' ? window.OmiHubInventorySubtabsMobile : null;
      if (m && typeof m.cancelCatalogSearchTimer === 'function') m.cancelCatalogSearchTimer();
      state.catalog.search = String(state.catalog.searchDraft || '').trim();
      state.catalog.mappingFilter = String(val || 'ALL').toUpperCase();
      state.catalog.pageIndex = 1;
      if (state.catalog.shopKey) {
        return fetchCatalogVariantsPage(null);
      }
      renderView();
      return Promise.resolve();
    },
    onCatalogSearchInput: function (val) {
      const m = typeof window !== 'undefined' ? window.OmiHubInventorySubtabsMobile : null;
      if (m && typeof m.onCatalogSearchInput === 'function') {
        m.onCatalogSearchInput({ state: state, renderView: renderView, fetchCatalogVariantsPage: fetchCatalogVariantsPage }, val);
      }
    },
    runCatalogSearchNow: function (clearFlag) {
      const m = typeof window !== 'undefined' ? window.OmiHubInventorySubtabsMobile : null;
      if (m && typeof m.runCatalogSearchNow === 'function') {
        return m.runCatalogSearchNow({ state: state, renderView: renderView, fetchCatalogVariantsPage: fetchCatalogVariantsPage }, clearFlag);
      }
      return Promise.resolve();
    },
    loadCatalogVariants: function (cursor) {
      return fetchCatalogVariantsPage(cursor || null);
    },
    loadNextCatalogPage: function () {
      if (!state.catalog.nextCursor) return Promise.resolve();
      return fetchCatalogVariantsPage(state.catalog.nextCursor);
    },
    autoActivateCatalogExact: function (ch, sid, iid, vid) {
      const m = typeof window !== 'undefined' ? window.OmiHubInventorySubtabsMobile : null;
      if (m && typeof m.autoActivateCatalogExact === 'function') {
        return m.autoActivateCatalogExact({ state: state, renderView: renderView, fetchCatalogVariantsPage: fetchCatalogVariantsPage }, ch, sid, iid, vid);
      }
      return Promise.resolve();
    },
    quickCreateCatalogSku: function (ch, sid, iid, vid, extSku, title, price) {
      const m = typeof window !== 'undefined' ? window.OmiHubInventorySubtabsMobile : null;
      if (m && typeof m.quickCreateCatalogSku === 'function') {
        return m.quickCreateCatalogSku({ state: state, renderView: renderView, fetchCatalogVariantsPage: fetchCatalogVariantsPage, loadData: loadData }, ch, sid, iid, vid, extSku, title, price);
      }
      return Promise.resolve();
    },
    bindCatalogVariantToRecipe: function (channel, shopId, itemId, variantId) {
      const m = typeof window !== 'undefined' ? window.OmiHubInventorySubtabsMobile : null;
      if (m && typeof m.openCatalogMappingModal === 'function') {
        return m.openCatalogMappingModal({
          state: state, renderView: renderView, ensureRecipeShopsAndPools: ensureRecipeShopsAndPools, loadRecipe: apiActions.loadRecipe,
        }, channel, shopId, itemId, variantId);
      }
      state.workspace = 'catalog';
      renderView();
      return ensureCatalogWorkspaceLoaded();
    },
    closeCatalogMappingModal: function () {
      const m = typeof window !== 'undefined' ? window.OmiHubInventorySubtabsMobile : null;
      if (m && typeof m.closeCatalogMappingModal === 'function') m.closeCatalogMappingModal({ state: state, renderView: renderView });
    },
    setMappingModalComboMode: function (isCombo) {
      const m = typeof window !== 'undefined' ? window.OmiHubInventorySubtabsMobile : null;
      if (m && typeof m.setMappingModalComboMode === 'function') m.setMappingModalComboMode({ state: state, renderView: renderView }, isCombo);
    },
    pickWarehouseSkuForRecipe: function (sku) {
      const m = typeof window !== 'undefined' ? window.OmiHubInventorySubtabsMobile : null;
      if (m && typeof m.pickWarehouseSkuForRecipe === 'function') m.pickWarehouseSkuForRecipe({ state: state, renderView: renderView }, sku);
    },
    stepRecipeRowQty: function (idx, delta) {
      const m = typeof window !== 'undefined' ? window.OmiHubInventorySubtabsMobile : null;
      if (m && typeof m.stepRecipeRowQty === 'function') m.stepRecipeRowQty({ state: state, renderView: renderView }, idx, delta);
    },
    onSkuPickerSearchInput: function (val) {
      const m = typeof window !== 'undefined' ? window.OmiHubInventorySubtabsMobile : null;
      if (m && typeof m.onSkuPickerSearchInput === 'function') m.onSkuPickerSearchInput({ state: state, renderView: renderView }, val);
    },
    searchWarehouseSkusNow: function () {
      const m = typeof window !== 'undefined' ? window.OmiHubInventorySubtabsMobile : null;
      if (m && typeof m.searchWarehouseSkus === 'function') return m.searchWarehouseSkus({ state: state, renderView: renderView }, undefined, true);
      return Promise.resolve();
    },
    saveCatalogMapping: function (activateNow) {
      const m = typeof window !== 'undefined' ? window.OmiHubInventorySubtabsMobile : null;
      if (m && typeof m.saveCatalogMapping === 'function') {
        return m.saveCatalogMapping({
          state: state, renderView: renderView, saveRecipe: apiActions.saveRecipe,
          activateCurrentRecipe: apiActions.activateCurrentRecipe, fetchCatalogVariantsPage: fetchCatalogVariantsPage,
        }, activateNow);
      }
      return Promise.resolve();
    },
    toggleSkuPickerCopy: function () {
      const m = typeof window !== 'undefined' ? window.OmiHubInventorySubtabsMobile : null;
      if (m && typeof m.toggleSkuPickerCopy === 'function') m.toggleSkuPickerCopy({ state: state, renderView: renderView });
    },
    toggleQuickCreateSkuInModal: function (force) {
      const m = typeof window !== 'undefined' ? window.OmiHubInventorySubtabsMobile : null;
      if (m && typeof m.toggleQuickCreateSkuInModal === 'function') m.toggleQuickCreateSkuInModal({ state: state, renderView: renderView }, force);
    },
    setQuickCreateSkuField: function (field, val) {
      const m = typeof window !== 'undefined' ? window.OmiHubInventorySubtabsMobile : null;
      if (m && typeof m.setQuickCreateSkuField === 'function') m.setQuickCreateSkuField(field, val);
    },
    submitQuickCreateSkuInModal: function () {
      const m = typeof window !== 'undefined' ? window.OmiHubInventorySubtabsMobile : null;
      if (m && typeof m.submitQuickCreateSkuInModal === 'function') return m.submitQuickCreateSkuInModal({ state: state, renderView: renderView, loadData: loadData });
      return Promise.resolve();
    },
    requestCatalogUnlink: function (channel, shopId, itemId, variantId) {
      const ch = String(channel || '').trim();
      const sid = String(shopId || '').trim();
      const iid = String(itemId || '').trim();
      const vid = String(variantId || '').trim();
      if (!ch || !sid || !iid || !vid) return;
      state.catalog.unlinkConfirmKey = `${ch}::${sid}::${iid}::${vid}`;
      state.catalog.error = null;
      state.catalog.notice = null;
      renderView();
    },
    cancelCatalogUnlink: function () {
      state.catalog.unlinkConfirmKey = null;
      renderView();
    },
    unlinkCatalogRecipe: function (channel, shopId, itemId, variantId) {
      const m = typeof window !== 'undefined' ? window.OmiHubInventorySubtabsMobile : null;
      if (m && typeof m.unlinkCatalogRecipe === 'function') {
        return m.unlinkCatalogRecipe({ state: state, renderView: renderView }, channel, shopId, itemId, variantId);
      }
      return Promise.resolve(false);
    },
    requestModalUnlinkConfirm: function () {
      const m = typeof window !== 'undefined' ? window.OmiHubInventorySubtabsMobile : null;
      if (m && typeof m.requestModalUnlinkConfirm === 'function') m.requestModalUnlinkConfirm({ state: state, renderView: renderView });
    },
    cancelModalUnlinkConfirm: function () {
      const m = typeof window !== 'undefined' ? window.OmiHubInventorySubtabsMobile : null;
      if (m && typeof m.cancelModalUnlinkConfirm === 'function') m.cancelModalUnlinkConfirm({ state: state, renderView: renderView });
    },
    confirmModalUnlink: function () {
      const m = typeof window !== 'undefined' ? window.OmiHubInventorySubtabsMobile : null;
      if (m && typeof m.confirmModalUnlink === 'function') {
        return m.confirmModalUnlink({
          state: state,
          renderView: renderView,
          unlinkCatalogRecipe: function (c, s, i, v) { return m.unlinkCatalogRecipe({ state: state, renderView: renderView }, c, s, i, v); },
        });
      }
      return Promise.resolve(false);
    },
    copyRecipeFromVariantJson: function (jsonStr) {
      const m = typeof window !== 'undefined' ? window.OmiHubInventorySubtabsMobile : null;
      if (m && typeof m.copyRecipeFromVariantJson === 'function') {
        return m.copyRecipeFromVariantJson({ state: state, renderView: renderView, copyRecipeFrom: apiActions.copyRecipeFrom }, jsonStr);
      }
      return Promise.resolve();
    },
    activateCatalogRecipe: function (channel, shopId, itemId, variantId, version) {
      const m = typeof window !== 'undefined' ? window.OmiHubInventorySubtabsMobile : null;
      if (m && typeof m.activateCatalogRecipe === 'function') {
        return m.activateCatalogRecipe({ state: state, renderView: renderView }, channel, shopId, itemId, variantId, version);
      }
      return Promise.resolve();
    },
    activateCurrentRecipe: function () {
      return apiActions.activateCurrentRecipe();
    },
    requestRetireStaleCatalog: function (mode, itemId, variantId) {
      const cat = state.catalog;
      const parts = String(cat.shopKey || '').split('::');
      if (parts.length < 2 || !parts[0] || !parts[1]) return;
      cat.retirePending = {
        mode: mode === 'single' ? 'single' : 'shop',
        channel: parts[0],
        shopId: parts.slice(1).join('::'),
        itemId: itemId ? String(itemId).trim() : '',
        variantId: variantId ? String(variantId).trim() : '',
      };
      cat.error = null;
      cat.notice = null;
      renderView();
    },
    cancelRetireStaleCatalog: function () {
      state.catalog.retirePending = null;
      renderView();
    },
    confirmRetireStaleCatalog: function () {
      return apiActions.confirmRetireStaleCatalog();
    },
    setPoolScopeFilter: function (scope) {
      state.pools.scopeFilter = String(scope || 'ALL');
      renderView();
    },
    togglePoolExpand: function (poolId) {
      const pid = String(poolId || '').trim();
      if (!pid) return;
      state.pools.expandedPoolIds[pid] = !state.pools.expandedPoolIds[pid];
      renderView();
    },
    openLedgerForPool: function (poolId) {
      return ledgerMod.openLedgerForPool(poolId);
    },
    startRenamePool: function (poolId) {
      const ps = state.pools;
      const found = getActivePools().find(p => p.id === poolId);
      if (!found) return;
      ps.renamingPoolId = found.id;
      ps.renameValue = found.name;
      ps.renameOpId = makeOperationId('pool_rename');
      ps.renameError = null;
      ps.archivingPoolId = null;
      ps.archiveError = null;
      renderView();
    },
    setPoolRenameValue: function (val) {
      const next = String(val ?? '');
      if (state.pools.renameValue !== next) {
        state.pools.renameValue = next;
        state.pools.renameOpId = makeOperationId('pool_rename');
        state.pools.renameError = null;
      }
    },
    cancelRenamePool: function () {
      state.pools.renamingPoolId = null;
      state.pools.renameError = null;
      renderView();
    },
    submitRenamePool: async function () {
      const ps = state.pools;
      const pid = ps.renamingPoolId;
      if (!pid) return;
      const inputEl = typeof document.getElementById === 'function' ? document.getElementById('r35-pool-rename-input') : null;
      const nextName = String(inputEl && inputEl.value !== undefined ? inputEl.value : ps.renameValue || '').trim();
      if (!nextName) {
        ps.renameError = 'Tên kho phụ mới không được để trống.';
        renderView();
        return;
      }
      if (nextName !== ps.renameValue.trim()) {
        ps.renameOpId = makeOperationId('pool_rename');
      }
      ps.renameValue = nextName;
      if (!ps.renameOpId) ps.renameOpId = makeOperationId('pool_rename');
      ps.renameSaving = true;
      ps.renameError = null;
      ps.notice = null;
      renderView();
      try {
        const res = await apiRequest('PATCH', `/api/v1/inventory/pools/${encodeURIComponent(pid)}`, {
          body: { name: nextName, operationId: ps.renameOpId },
        });
        if (res && res.ok) {
          const d = unwrapData(res) || {};
          const updated = d.pool || { id: pid, name: nextName };
          ps.items = ps.items.map(p => (p.id === pid ? Object.assign({}, p, updated, { name: updated.name || nextName }) : p));
          state.shopPools.pools = ps.items.slice();
          ps.renamingPoolId = null;
          ps.notice = `Đã đổi tên kho phụ thành "${updated.name || nextName}".`;
          syncModalPoolSelectors();
        } else {
          ps.renameError = extractErrorInfo(res, 'Đổi tên kho phụ thất bại.').message;
        }
      } catch (_) {
        ps.renameError = 'Mất kết nối máy chủ khi đổi tên kho phụ.';
      } finally {
        ps.renameSaving = false;
        renderView();
      }
    },
    requestArchivePool: function (poolId) {
      const ps = state.pools;
      const found = getActivePools().find(p => p.id === poolId);
      if (!found) return;
      ps.archivingPoolId = found.id;
      ps.archiveOpId = makeOperationId('pool_archive');
      ps.archiveError = null;
      ps.renamingPoolId = null;
      ps.renameError = null;
      renderView();
    },
    cancelArchivePool: function () {
      state.pools.archivingPoolId = null;
      state.pools.archiveError = null;
      renderView();
    },
    confirmArchivePool: async function () {
      const ps = state.pools;
      const pid = ps.archivingPoolId;
      if (!pid) return;
      if (!ps.archiveOpId) ps.archiveOpId = makeOperationId('pool_archive');
      ps.archiveSubmitting = true;
      ps.archiveError = null;
      ps.notice = null;
      renderView();
      try {
        const res = await apiRequest('POST', `/api/v1/inventory/pools/${encodeURIComponent(pid)}/archive`, {
          body: { operationId: ps.archiveOpId },
        });
        if (res && res.ok) {
          const archivedName = getPoolDisplayName(pid);
          ps.items = ps.items.filter(p => p.id !== pid);
          state.shopPools.pools = ps.items.slice();
          if (ps.scopeFilter === pid) ps.scopeFilter = 'ALL';
          ps.archivingPoolId = null;
          ps.notice = `Đã lưu trữ kho phụ "${archivedName}".`;
          syncModalPoolSelectors();
        } else {
          ps.archiveError = extractErrorInfo(res, 'Không thể lưu trữ kho phụ.').message;
        }
      } catch (_) {
        ps.archiveError = 'Mất kết nối máy chủ khi lưu trữ kho phụ.';
      } finally {
        ps.archiveSubmitting = false;
        renderView();
      }
    },
    setLedgerFilter: function (field, val) {
      return ledgerMod.setLedgerFilter(field, val);
    },
    setLedgerLimit: function (limit) {
      return ledgerMod.setLedgerLimit(limit);
    },
    nextLedgerPage: function () {
      return ledgerMod.nextLedgerPage();
    },
    prevLedgerPage: function () {
      return ledgerMod.prevLedgerPage();
    },
    loadLedger: function () {
      return ledgerMod.loadLedger();
    },
    retryLedger: function () {
      return ledgerMod.retryLedger();
    },
    toggleLedgerMobileFilter: function (open) {
      return ledgerMod.toggleLedgerMobileFilter(open);
    },
    resetLedgerFilters: function () {
      return ledgerMod.resetLedgerFilters();
    },
    setLedgerSubTab: function (subTab) {
      return ledgerMod.setLedgerSubTab(subTab);
    },
    setPeriodFilter: function (field, val) {
      return ledgerMod.setPeriodFilter(field, val);
    },
    loadPeriodMovements: function () {
      return ledgerMod.loadPeriodMovements();
    },
    retryPeriodMovements: function () {
      return ledgerMod.retryPeriodMovements();
    },
    resetPeriodFilters: function () {
      return ledgerMod.resetPeriodFilters();
    },
    togglePeriodMobileSheet: function (open) {
      return ledgerMod.togglePeriodMobileSheet(open);
    },
    refreshShopCatalogBadges: function () {
      if (window.OmiHubShopCatalogSync && window.OmiHubShopCatalogSync.refreshBadges) return window.OmiHubShopCatalogSync.refreshBadges();
    },
    loadCatalogCheckpoints: function () {
      if (window.OmiHubShopCatalogSync && window.OmiHubShopCatalogSync.loadCheckpoints) return window.OmiHubShopCatalogSync.loadCheckpoints();
      return Promise.resolve();
    },
    toggleCatalogSyncShopSelect: function (key, checked) {
      if (window.OmiHubShopCatalogSync && window.OmiHubShopCatalogSync.toggleShopSelect) return window.OmiHubShopCatalogSync.toggleShopSelect(key, checked);
    },
    toggleSelectAllCatalogSyncShops: function () {
      if (window.OmiHubShopCatalogSync && window.OmiHubShopCatalogSync.toggleSelectAll) return window.OmiHubShopCatalogSync.toggleSelectAll();
    },
    syncShopCatalog: function (channel, shopId) {
      if (window.OmiHubShopCatalogSync && window.OmiHubShopCatalogSync.syncShopCatalog) return window.OmiHubShopCatalogSync.syncShopCatalog(channel, shopId);
      return Promise.resolve({ ok: false, pages: 0, variants: 0, changed: 0, skipped: 0 });
    },
    syncSelectedShopsCatalog: function () {
      if (window.OmiHubShopCatalogSync && window.OmiHubShopCatalogSync.syncSelectedShopsCatalog) return window.OmiHubShopCatalogSync.syncSelectedShopsCatalog();
      return Promise.resolve();
    },
    syncAllEligibleShopsCatalog: function () {
      if (window.OmiHubShopCatalogSync && window.OmiHubShopCatalogSync.syncAllEligibleShopsCatalog) return window.OmiHubShopCatalogSync.syncAllEligibleShopsCatalog();
      return Promise.resolve();
    },
    openInlineAlertEditor: function (sku) {
      const p = state.products.find(x => x.sku === sku);
      if (!p) return;
      state.inlineAlertEdit = {
        sku: p.sku,
        productName: p.productName,
        available: p.availableStock,
        expectedThreshold: toFiniteNumber(p.minStockAlert, 0),
        value: String(toFiniteNumber(p.minStockAlert, 0)),
        saving: false,
        error: null,
        notice: null,
      };
      renderView();
    },
    closeInlineAlertEditor: function () {
      state.inlineAlertEdit = null;
      renderView();
    },
    updateInlineAlertValue: function (val) {
      if (state.inlineAlertEdit) {
        state.inlineAlertEdit.value = String(val ?? '');
        state.inlineAlertEdit.error = null;
      }
    },
    saveInlineAlertThreshold: async function () {
      const ed = state.inlineAlertEdit;
      if (!ed) return;
      const inputEl = typeof document.getElementById === 'function' ? document.getElementById('r35-inline-alert-input') : null;
      const rawVal = inputEl && inputEl.value !== undefined ? inputEl.value : ed.value;
      ed.saving = true;
      ed.error = null;
      ed.notice = null;
      renderView();
      const result = await submitThresholdUpdate(ed.sku, rawVal, ed.expectedThreshold);
      ed.saving = false;
      if (result.ok) {
        const savedThreshold = toFiniteNumber(result.data?.threshold, Number(rawVal));
        ed.expectedThreshold = savedThreshold;
        ed.value = String(savedThreshold);
        ed.notice = result.data?.replayed
          ? `Đã đồng bộ ngưỡng cảnh báo ${savedThreshold} (replayed).`
          : `Đã lưu ngưỡng cảnh báo mới: ${savedThreshold}.`;
        if (state.alerts.loaded) {
          fetchStockAlertsPage(null);
        }
      } else {
        ed.error = result.error;
      }
      renderView();
    },
    loadStockAlerts: function () {
      return fetchStockAlertsPage(null);
    },
    ensureStockWarningLoaded: function () {
      state.deleteConfirm = null;
      state.bulkDeleteConfirm = null;
      state.deleteMsg = null;
      ensureModals();
      renderView();
      if (!state.alerts.loaded && !state.alerts.loading) {
        return fetchStockAlertsPage(null);
      }
      return Promise.resolve();
    },
    setStockWarningFilter: function (filterKey) {
      const clean = String(filterKey || 'ALL').toUpperCase();
      state.alerts.filter = ['ALL', 'OUT_OF_STOCK', 'LOW_STOCK', 'RECONCILIATION_REQUIRED'].includes(clean) ? clean : 'ALL';
      state.alerts.editingSku = null;
      renderView();
      return state.alerts.filter;
    },
    exportStockAlertsCsv: function () {
      const al = state.alerts;
      const items = Array.isArray(al.items) ? al.items : [];
      const filterKey = String(al.filter || 'ALL').toUpperCase();
      const targetItems = filterKey === 'ALL' ? items : items.filter(x => x && x.state === filterKey);
      if (targetItems.length === 0) {
        al.notice = 'Chưa có SKU cảnh báo nào phù hợp bộ lọc để xuất CSV.';
        renderView();
        return { ok: false, rowCount: 0 };
      }
      const csvCell = (val) => {
        const s = String(val == null ? '' : val);
        const safe = /^[=+\-@\t\r]/.test(s) ? "'" + s : s;
        return `"${safe.replace(/"/g, '""')}"`;
      };
      const lines = ['SKU,Tên sản phẩm,Vật lý,Đang giữ,Khả dụng,Ngưỡng cảnh báo,Trạng thái'];
      for (const it of targetItems) {
        lines.push([
          csvCell(it.masterSku),
          csvCell(it.productName || it.masterSku),
          csvCell(toFiniteNumber(it.physical, 0)),
          csvCell(toFiniteNumber(it.reserved, 0)),
          csvCell(it.available == null ? 'Cần đối soát' : toFiniteNumber(it.available, 0)),
          csvCell(toFiniteNumber(it.threshold, 0)),
          csvCell(it.state),
        ].join(','));
      }
      const csv = '\uFEFF' + lines.join('\r\n');
      const filename = `canh-bao-ton-kho-${new Date().toISOString().slice(0, 10)}.csv`;
      triggerCsvDownload(csv, filename);
      al.notice = `Đã xuất ${formatNum(targetItems.length)} SKU cảnh báo ra file ${filename}.`;
      renderView();
      return { ok: true, rowCount: targetItems.length, filename, csv };
    },
    loadMoreStockAlerts: function () {
      if (!state.alerts.nextCursor) return Promise.resolve();
      return fetchStockAlertsPage(state.alerts.nextCursor);
    },
    startAlertTabEdit: function (sku, currentThreshold) {
      state.alerts.editingSku = sku;
      state.alerts.expectedThreshold = toFiniteNumber(currentThreshold, 0);
      state.alerts.editValue = String(state.alerts.expectedThreshold);
      state.alerts.opError = null;
      state.alerts.notice = null;
      renderView();
    },
    cancelAlertTabEdit: function () {
      state.alerts.editingSku = null;
      renderView();
    },
    updateAlertTabEditValue: function (val) {
      state.alerts.editValue = String(val ?? '');
    },
    saveAlertTabThreshold: async function (skuOverride) {
      const al = state.alerts;
      const sku = String(skuOverride || al.editingSku || '').trim();
      if (!sku) return;
      const swPanel = typeof document.getElementById === 'function' ? document.getElementById('view-stock-warning') : null;
      const swVisible = Boolean(swPanel && swPanel.style && swPanel.style.display !== 'none');
      const swEl = typeof document.getElementById === 'function' ? document.getElementById('sw-alert-row-input') : null;
      const r35El = typeof document.getElementById === 'function' ? document.getElementById('r35-alert-row-input') : null;
      const inputEl = swVisible ? (swEl || r35El) : (r35El || swEl);
      const rawVal = inputEl && inputEl.value !== undefined ? inputEl.value : al.editValue;
      al.savingSku = sku;
      al.opError = null;
      al.notice = null;
      renderView();
      const result = await submitThresholdUpdate(sku, rawVal, al.expectedThreshold);
      al.savingSku = null;
      if (result.ok) {
        const savedThreshold = toFiniteNumber(result.data?.threshold, Number(rawVal));
        const okNotice = `Đã cập nhật ngưỡng SKU ${sku} thành ${savedThreshold}.`;
        al.editingSku = null;
        await fetchStockAlertsPage(null);
        al.notice = okNotice;
        renderView();
      } else {
        al.opError = result.error;
        renderView();
      }
    },
    saveStockAlertThreshold: async function (masterSku, threshold, expectedThreshold) {
      const res = await submitThresholdUpdate(masterSku, threshold, expectedThreshold);
      renderView();
      return res;
    },
    loadPools: function () {
      return fetchPoolsPage(null);
    },
    loadMorePools: function () {
      if (!state.pools.nextCursor) return Promise.resolve();
      return fetchPoolsPage(state.pools.nextCursor);
    },
    setPoolNewName: function (val) {
      const next = String(val ?? '');
      if (state.pools.newName !== next) {
        state.pools.newName = next;
        state.pools.newOpId = makeOperationId('pool_create');
        state.pools.formError = null;
      }
    },
    createPool: function () {
      return apiActions.createPool();
    },
    setPoolSelectedSku: function (val) {
      state.pools.selectedSku = String(val ?? '').trim();
      state.pools.transfer.opId = makeOperationId('pool_xfer');
    },
    loadPoolAllocations: function (skuOverride) {
      return fetchPoolAllocations(skuOverride);
    },
    updateTransferField: function (field, val) {
      const xfer = state.pools.transfer;
      if (field === 'confirmed') {
        xfer.confirmed = Boolean(val);
        renderView();
        return;
      }
      xfer[field] = String(val ?? '');
      xfer.opId = makeOperationId('pool_xfer');
      xfer.error = null;
      xfer.notice = null;
      if (field === 'fromPoolId' || field === 'toPoolId') {
        renderView();
      }
    },
    submitPoolTransfer: function () {
      return apiActions.submitPoolTransfer();
    },
    setRecipeTargetField: function (field, val) {
      const next = String(val ?? '');
      if (state.recipes.target[field] !== next) {
        state.recipes.target[field] = next;
        resetRecipeTargetDraft();
      }
    },
    loadRecipe: function () {
      return apiActions.loadRecipe();
    },
    copyRecipeFrom: function (overrideSource) {
      return apiActions.copyRecipeFrom(overrideSource);
    },
    addRecipeRow: function () {
      state.recipes.userEdited = true;
      state.recipes.components.push({ masterSku: '', quantity: '1' });
      state.recipes.opId = makeOperationId('recipe_save');
      renderView();
    },
    removeRecipeRow: function (idx) {
      if (state.recipes.components.length <= 1) return;
      state.recipes.userEdited = true;
      state.recipes.components.splice(idx, 1);
      state.recipes.opId = makeOperationId('recipe_save');
      renderView();
    },
    updateRecipeRow: function (idx, field, val) {
      const row = state.recipes.components[idx];
      if (!row) return;
      state.recipes.userEdited = true;
      row[field] = String(val ?? '');
      state.recipes.opId = makeOperationId('recipe_save');
    },
    setRecipePreviewField: function (field, val) {
      state.recipes[field] = String(val ?? '');
      state.recipes.previewError = null;
      if (field === 'previewScope') {
        renderView();
      }
    },
    previewRecipe: function () {
      return apiActions.previewRecipe();
    },
    saveRecipe: function () {
      return apiActions.saveRecipe();
    },
    refreshShopPoolBadges: function () {
      renderShopPoolBadges(state.shopPools.assignments, state.shopPools.pools);
    },
    ensureShopPoolSection: async function (forceRefresh) {
      if (typeof document === 'undefined' || !document.getElementById('view-shop-list')) return;
      const sp = state.shopPools;
      if (sp.loading) return;
      if (sp.loaded && !forceRefresh) {
        renderShopPoolCard();
        return;
      }
      sp.loading = true;
      sp.globalError = null;
      renderShopPoolCard();
      try {
        const poolsRes = await apiRequest('GET', '/api/v1/inventory/pools?limit=50');
        if (poolsRes && poolsRes.ok) {
          const pd = unwrapData(poolsRes) || {};
          sp.pools = Array.isArray(pd.items) ? pd.items : [];
          state.pools.items = sp.pools.slice();
          state.pools.nextCursor = pd.nextCursor || null;
          state.pools.loaded = true;
          syncModalPoolSelectors();
        } else {
          sp.globalError = extractErrorInfo(poolsRes, 'Không tải được danh sách kho phụ.').message;
        }

        let shops = Array.isArray(window.__OMIHUB_LIVE_STATE__?.shops)
          ? window.__OMIHUB_LIVE_STATE__.shops
          : [];
        if (shops.length === 0 || forceRefresh) {
          const shopsRes = await apiRequest('GET', '/api/v1/shops');
          if (shopsRes && shopsRes.ok) {
            const sd = unwrapData(shopsRes);
            shops = Array.isArray(sd) ? sd : [];
          }
        }
        sp.shops = shops;
        if (window.OmiHubShopCatalogSync && window.OmiHubShopCatalogSync.setShops) {
          window.OmiHubShopCatalogSync.setShops(shops);
        }

        await Promise.all(
          shops.map(async s => {
            const ch = String(s.channel || '').trim();
            const sid = String(s.shop_id || s.shopId || '').trim();
            if (!ch || !sid) return;
            const key = `${ch}::${sid}`;
            const aRes = await apiRequest(
              'GET',
              `/api/v1/inventory/shop-pool-assignments?channel=${encodeURIComponent(ch)}&shopId=${encodeURIComponent(sid)}`
            );
            if (aRes && aRes.ok) {
              const ad = unwrapData(aRes) || {};
              sp.assignments[key] = { assignment: ad.assignment || null, error: null };
              sp.draftSelections[key] = ad.assignment && ad.assignment.poolId ? ad.assignment.poolId : '';
              sp.opIds[key] = makeOperationId('shop_pool');
            } else {
              sp.assignments[key] = {
                assignment: null,
                error: extractErrorInfo(aRes, 'Chưa đọc được gán kho shop.').message,
              };
            }
          })
        );
        sp.loaded = true;
      } catch (err) {
        sp.globalError = (err && err.message) || 'Lỗi kết nối khi tải gán kho gian hàng.';
      } finally {
        sp.loading = false;
        renderShopPoolCard();
      }
    },
    stageShopPoolChange: function (channel, shopId, nextPoolId) {
      const key = `${String(channel || '').trim()}::${String(shopId || '').trim()}`;
      state.shopPools.draftSelections[key] = String(nextPoolId ?? '');
      state.shopPools.opIds[key] = makeOperationId('shop_pool');
      state.shopPools.globalError = null;
      state.shopPools.globalNotice = null;
      renderShopPoolCard();
    },
    cancelShopPoolChange: function (channel, shopId) {
      const key = `${String(channel || '').trim()}::${String(shopId || '').trim()}`;
      const saved = state.shopPools.assignments[key]?.assignment?.poolId || '';
      state.shopPools.draftSelections[key] = saved;
      state.shopPools.globalError = null;
      renderShopPoolCard();
    },
    confirmShopPoolAssignment: async function (channel, shopId) {
      const sp = state.shopPools;
      const ch = String(channel || '').trim();
      const sid = String(shopId || '').trim();
      const key = `${ch}::${sid}`;
      const rec = sp.assignments[key] || {};
      const expectedVersion = rec.assignment ? toFiniteNumber(rec.assignment.version, 0) : 0;
      const draftPool = sp.draftSelections[key] || '';
      if (!sp.opIds[key]) sp.opIds[key] = makeOperationId('shop_pool');

      sp.savingKey = key;
      sp.globalError = null;
      sp.globalNotice = null;
      renderShopPoolCard();
      try {
        const res = await apiRequest('PUT', '/api/v1/inventory/shop-pool-assignments', {
          body: {
            channel: ch,
            shopId: sid,
            poolId: draftPool ? draftPool : null,
            expectedVersion: expectedVersion,
            operationId: sp.opIds[key],
          },
        });
        if (res && res.ok) {
          const d = unwrapData(res) || {};
          sp.assignments[key] = { assignment: d.assignment || null, error: null };
          sp.draftSelections[key] = d.assignment && d.assignment.poolId ? d.assignment.poolId : '';
          sp.opIds[key] = makeOperationId('shop_pool');
          sp.globalNotice = d.replayed
            ? `Đã đồng bộ gán kho shop ${sid} (replayed).`
            : `Đã lưu gán kho cho shop ${sid} (v${d.assignment?.version ?? expectedVersion + 1}).`;
        } else {
          sp.globalError = extractErrorInfo(res, 'Lưu gán kho gian hàng thất bại.').message;
        }
      } catch (err) {
        sp.globalError = (err && err.message) || 'Lỗi kết nối khi lưu gán kho shop.';
      } finally {
        sp.savingKey = null;
        renderShopPoolCard();
      }
    },
    closeModals: function () {
      const modalIds = [
        'r35-modal-inventory-quick-edit',
        'r35-modal-inventory-create',
        'r35-modal-inventory-bulk',
        'r35-modal-inventory-po',
        'r35-modal-channel-sync',
      ];
      for (const id of modalIds) {
        const modalEl = document.getElementById(id);
        if (modalEl && modalEl.style) {
          modalEl.style.display = 'none';
        }
      }
      if (typeof document.querySelectorAll === 'function') {
        document.querySelectorAll('.r35-modal-backdrop').forEach(el => {
          if (el && el.style) el.style.display = 'none';
        });
      }
      if (state.recipes && state.recipes.modalOpen) {
        const m = typeof window !== 'undefined' ? window.OmiHubInventorySubtabsMobile : null;
        if (m && typeof m.closeCatalogMappingModal === 'function') {
          m.closeCatalogMappingModal({ state: state, renderView: renderView });
        } else {
          state.recipes.modalOpen = false;
          renderView();
        }
      }
    },
    syncQuickEditTotal: function (src) {
      Core.syncQuickEditTotal(state, src);
    },
    openQuickEdit: function (sku) {
      ensureModals();
      syncModalPoolSelectors();
      const p = state.products.find(x => x.sku === sku);
      if (!p) return;
      if (document.getElementById('r35-edit-orig-sku')) document.getElementById('r35-edit-orig-sku').value = p.sku;
      if (document.getElementById('r35-edit-name')) document.getElementById('r35-edit-name').value = p.productName || p.product_name || p.sku;
      document.getElementById('r35-edit-sku').value = p.sku;
      document.getElementById('r35-edit-location').value = p.shelfLocation || p.shelf_location || 'A-01';
      const stockEl = document.getElementById('qe-input-stock');
      if (stockEl) stockEl.value = p.stockQuantity ?? p.stock_quantity ?? 0;
      document.getElementById('r35-edit-price').value = p.sellingPrice ?? p.selling_price ?? 0;
      document.getElementById('r35-edit-cost').value = p.costPrice ?? p.cost_price ?? 0;
      document.getElementById('r35-edit-alert').value = p.minStockAlert ?? p.min_stock_alert ?? 10;
      const editPoolEl = document.getElementById('r35-edit-pool-id');
      if (editPoolEl) editPoolEl.value = '';
      Core.hydrateQuickEditPools(state, p, apiRequest);
      document.getElementById('r35-modal-inventory-quick-edit').style.display = 'flex';
      focusModalElement('r35-edit-name');
    },
    saveQuickEdit: async function () {
      const notifyErr = (m) => {
        if (typeof window !== 'undefined' && typeof window.showToast === 'function') window.showToast(m, 'error');
      };
      const built = Core.buildQuickEditPayload(state);
      if (built.error) {
        notifyErr(built.error);
        return;
      }
      const res = await apiRequest('PATCH', `/api/v1/inventory/products/${encodeURIComponent(built.origSku)}`, {
        body: built.payload,
      });
      if (res.ok) {
        window.OmiHubWarehouseInventory.closeModals();
        loadData();
      } else {
        notifyErr(res.json.error?.message || 'Lỗi cập nhật');
      }
    },
    openCreateModal: function () {
      ensureModals();
      if (document.getElementById('create-sku')) document.getElementById('create-sku').value = '';
      if (document.getElementById('create-name')) document.getElementById('create-name').value = '';
      if (document.getElementById('r35-new-sku')) document.getElementById('r35-new-sku').value = '';
      if (document.getElementById('r35-new-name')) document.getElementById('r35-new-name').value = '';
      document.getElementById('r35-new-barcode').value = '';
      document.getElementById('r35-modal-inventory-create').style.display = 'flex';
      focusModalElement('create-sku');
    },
    saveNewProduct: async function () {
      const notifyErr = (m) => {
        if (typeof window !== 'undefined' && typeof window.showToast === 'function') window.showToast(m, 'error');
      };
      const sku = (document.getElementById('create-sku')?.value || document.getElementById('r35-new-sku')?.value || '').trim();
      const productName = (document.getElementById('create-name')?.value || document.getElementById('r35-new-name')?.value || '').trim();
      const barcode = (document.getElementById('r35-new-barcode').value || '').trim();
      const shelfLocation = (document.getElementById('r35-new-location').value || 'A-01').trim();
      const stockQuantity = Number(document.getElementById('r35-new-stock').value || 0);
      const sellingPrice = Number(document.getElementById('r35-new-price').value || 0);
      const costPrice = Number(document.getElementById('r35-new-cost').value || 0);

      if (!sku || !productName) {
        notifyErr('Mã SKU và Tên sản phẩm là bắt buộc');
        return;
      }

      const res = await apiRequest('POST', '/api/v1/inventory/products', {
        body: { sku, productName, barcode, shelfLocation, stockQuantity, sellingPrice, costPrice },
      });
      if (res.ok) {
        window.OmiHubWarehouseInventory.closeModals();
        loadData();
      } else {
        notifyErr(res.json.error?.message || 'Lỗi tạo sản phẩm');
      }
    },
    openBulkModal: function () {
      ensureModals();
      syncModalPoolSelectors();
      state.lastPreviewToken = null;
      document.getElementById('r35-bulk-input').value = '';
      document.getElementById('r35-bulk-preview-result').innerHTML = '';
      document.getElementById('r35-btn-bulk-apply').style.display = 'none';
      document.getElementById('r35-btn-bulk-rollback').style.display = state.lastBatchId ? 'inline-block' : 'none';
      document.getElementById('r35-modal-inventory-bulk').style.display = 'flex';
      focusModalElement('r35-bulk-input');
    },
    invalidateBulkPreview: function () {
      state.lastPreviewToken = null;
      const applyBtn = document.getElementById('r35-btn-bulk-apply');
      if (applyBtn) applyBtn.style.display = 'none';
    },
    previewBulk: async function () {
      const text = document.getElementById('r35-bulk-input').value.trim();
      const lines = text.split('\n').filter(l => l.trim().length > 0);
      const items = [];
      for (const line of lines) {
        const parts = line.split(',');
        if (parts.length >= 2) {
          items.push({ sku: parts[0].trim(), deltaStock: Number(parts[1].trim()) });
        }
      }
      const poolId = String(document.getElementById('r35-bulk-pool-id')?.value || '').trim();
      const previewBody = poolId ? { items, poolId } : { items };

      state.lastPreviewToken = null;
      const res = await apiRequest('POST', '/api/v1/inventory/bulk-adjust/preview', {
        body: previewBody,
      });
      const el = document.getElementById('r35-bulk-preview-result');
      if (res.ok && res.json.data) {
        const data = res.json.data;
        if (data.valid) {
          state.lastPreviewToken = data.previewToken || null;
          el.innerHTML = `<span style="color:#16a34a;font-weight:600;">✓ Hợp lệ: ${data.itemCount} SKU sẵn sàng điều chỉnh.</span>`;
          document.getElementById('r35-btn-bulk-apply').style.display = 'inline-block';
        } else {
          state.lastPreviewToken = null;
          el.innerHTML = `<span style="color:#dc2626;font-weight:600;">✕ Có lỗi trong danh sách (tồn âm hoặc SKU không tồn tại).</span>`;
          document.getElementById('r35-btn-bulk-apply').style.display = 'none';
        }
      } else {
        state.lastPreviewToken = null;
        el.innerHTML = `<span style="color:#dc2626;">Lỗi kiểm tra</span>`;
        document.getElementById('r35-btn-bulk-apply').style.display = 'none';
      }
    },
    applyBulk: async function () {
      const text = document.getElementById('r35-bulk-input').value.trim();
      const lines = text.split('\n').filter(l => l.trim().length > 0);
      const items = lines.map(line => {
        const parts = line.split(',');
        return { sku: parts[0].trim(), deltaStock: Number(parts[1].trim()) };
      });
      const poolId = String(document.getElementById('r35-bulk-pool-id')?.value || '').trim();

      const batchId = `bulk_${Date.now()}`;
      const bodyPayload = Object.assign(
        { batchId, items, confirmed: true },
        state.lastPreviewToken ? { previewToken: state.lastPreviewToken } : {},
        poolId ? { poolId } : {}
      );
      const res = await apiRequest('POST', '/api/v1/inventory/bulk-adjust/apply', {
        body: bodyPayload,
      });
      if (res.ok) {
        state.lastBatchId = batchId;
        state.lastPreviewToken = null;
        window.OmiHubWarehouseInventory.closeModals();
        loadData();
      } else if (typeof window !== 'undefined' && typeof window.showToast === 'function') {
        window.showToast(res.json.error?.message || 'Lỗi áp dụng', 'error');
      }
    },
    rollbackBulk: async function () {
      if (!state.lastBatchId) return;
      const res = await apiRequest('POST', '/api/v1/inventory/bulk-adjust/rollback', {
        body: { batchId: state.lastBatchId },
      });
      if (res.ok) {
        state.lastBatchId = null;
        window.OmiHubWarehouseInventory.closeModals();
        loadData();
      } else if (typeof window !== 'undefined' && typeof window.showToast === 'function') {
        window.showToast(res.json.error?.message || 'Lỗi rollback', 'error');
      }
    },
    openPoModal: function () {
      ensureModals();
      syncModalPoolSelectors();
      document.getElementById('r35-po-id').value = `PO-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-01`;
      document.getElementById('r35-po-sku').value = state.products[0]?.sku || '';
      const poPoolEl = document.getElementById('r35-po-pool-id');
      if (poPoolEl) poPoolEl.value = '';
      document.getElementById('r35-modal-inventory-po').style.display = 'flex';
      focusModalElement('r35-po-id');
    },
    submitPoReceipt: async function () {
      const notifyErr = (m) => {
        if (typeof window !== 'undefined' && typeof window.showToast === 'function') window.showToast(m, 'error');
      };
      const poId = (document.getElementById('r35-po-id').value || '').trim();
      const sku = (document.getElementById('r35-po-sku').value || '').trim();
      const receivedQuantity = Number(document.getElementById('r35-po-qty').value || 0);
      const unitCost = Number(document.getElementById('r35-po-cost').value || 0);
      const poolId = String(document.getElementById('r35-po-pool-id')?.value || '').trim();

      if (!poId || !sku || receivedQuantity <= 0) {
        notifyErr('Thông tin nhập PO không hợp lệ');
        return;
      }

      const bodyPayload = { poId, items: [{ sku, receivedQuantity, unitCost }] };
      if (poolId) bodyPayload.poolId = poolId;

      const res = await apiRequest('POST', '/api/v1/inventory/po/receipt', {
        body: bodyPayload,
      });
      if (res.ok) {
        window.OmiHubWarehouseInventory.closeModals();
        loadData();
      } else {
        notifyErr(res.json.error?.message || 'Lỗi nhập PO');
      }
    },
    openSyncModal: function () {
      ensureModals();
      const box = document.getElementById('r35-modal-tiktok-sync-result');
      if (box) box.innerHTML = '';
      document.getElementById('r35-modal-channel-sync').style.display = 'flex';
      focusModalElement('r35-btn-sync-close');
    },
    triggerTikTokCatalogSync: async function () {
      const box = document.getElementById('r35-modal-tiktok-sync-result');
      const bridge = typeof window !== 'undefined' ? window.OmiHubTikTokBridge : null;
      const st = bridge && typeof bridge.getState === 'function' ? bridge.getState() : null;
      const explicitShopId = st && typeof st.shopId === 'string' && st.shopId.trim() ? st.shopId.trim() : '';
      const singleShopId = (!explicitShopId && st && Array.isArray(st.tiktokShops) && st.tiktokShops.length === 1 && st.tiktokShops[0] && st.tiktokShops[0].shopId)
        ? String(st.tiktokShops[0].shopId).trim()
        : '';
      const shopId = explicitShopId || singleShopId;
      if (!shopId) {
        const msg = 'Chưa chọn gian hàng TikTok Shop. Vui lòng mở mục Quản Lý Shop để chọn gian hàng trước.';
        if (box) box.innerHTML = `<span style="color:#b91c1c;font-weight:600;">${escapeHtml(msg)}</span>`;
        if (typeof notify === 'function') notify('err', msg);
        return { ok: false, state: 'ERROR', code: 'INVALID_SHOP_ID', message: msg };
      }
      if (box) box.innerHTML = '<span style="color:#1e40af;font-weight:600;">Đang đồng bộ danh mục sản phẩm TikTok...</span>';
      if (!bridge || typeof bridge.syncShopCatalog !== 'function') {
        if (box) box.innerHTML = '<span style="color:#b91c1c;">Module TikTok Bridge chưa sẵn sàng.</span>';
        return { ok: false };
      }
      const res = await bridge.syncShopCatalog(shopId, { restart: true });
      if (box) {
        box.innerHTML = res && res.ok
          ? `<span style="color:#15803d;font-weight:600;">✓ ${escapeHtml(res.message || 'Đồng bộ danh mục TikTok xong.')}</span>`
          : `<span style="color:#b45309;font-weight:600;">${escapeHtml((res && res.message) || 'Đồng bộ danh mục chưa hoàn tất.')}</span>`;
      }
      return res;
    },
    triggerTikTokStockPush: async function () {
      const box = document.getElementById('r35-modal-tiktok-sync-result');
      const bridge = typeof window !== 'undefined' ? window.OmiHubTikTokBridge : null;
      const st = bridge && typeof bridge.getState === 'function' ? bridge.getState() : null;
      const explicitShopId = st && typeof st.shopId === 'string' && st.shopId.trim() ? st.shopId.trim() : '';
      const singleShopId = (!explicitShopId && st && Array.isArray(st.tiktokShops) && st.tiktokShops.length === 1 && st.tiktokShops[0] && st.tiktokShops[0].shopId)
        ? String(st.tiktokShops[0].shopId).trim()
        : '';
      const shopId = explicitShopId || singleShopId;
      if (!shopId) {
        const msg = 'Chưa chọn gian hàng TikTok Shop. Vui lòng mở mục Quản Lý Shop để chọn gian hàng trước.';
        if (box) box.innerHTML = `<span style="color:#b91c1c;font-weight:600;">${escapeHtml(msg)}</span>`;
        if (typeof notify === 'function') notify('err', msg);
        return { ok: false, state: 'ERROR', code: 'INVALID_SHOP_ID', message: msg };
      }
      if (box) box.innerHTML = '<span style="color:#1e40af;font-weight:600;">Đang gửi lệnh đẩy tồn kho sang TikTok Seller Center trên máy tính...</span>';
      if (!bridge || typeof bridge.pushStockRemote !== 'function') {
        if (box) box.innerHTML = '<span style="color:#b91c1c;">Module TikTok Bridge chưa sẵn sàng.</span>';
        return { ok: false };
      }
      const res = await bridge.pushStockRemote(shopId, {});
      if (box) {
        box.innerHTML = res && res.ok
          ? `<span style="color:#15803d;font-weight:600;">✓ ${escapeHtml(res.message || 'Đã đẩy tồn kho TikTok thành công.')}</span>`
          : `<span style="color:#b45309;font-weight:600;">${escapeHtml((res && res.message) || 'Chưa đẩy được tồn kho TikTok.')}</span>`;
      }
      return res;
    },
    openMarketplaceStockSyncPanel: () => window.OmiHubInventorySubtabsMobile?.openMarketplaceStockSyncPanel(mktCtx()),
    closeMarketplaceStockSyncPanel: () => window.OmiHubInventorySubtabsMobile?.closeMarketplaceStockSyncPanel(mktCtx()),
    toggleMarketplaceCreateMissing: (c) => window.OmiHubInventorySubtabsMobile?.toggleMarketplaceCreateMissing(mktCtx(), c),
    loadMarketplaceStockPreview: () => window.OmiHubInventorySubtabsMobile?.loadMarketplaceStockPreview(mktCtx()),
    refreshCatalogAndPreview: () => window.OmiHubInventorySubtabsMobile?.refreshCatalogAndPreview(mktCtx()),
    applyMarketplaceStockSync: () => window.OmiHubInventorySubtabsMobile?.applyMarketplaceStockSync(mktCtx()),
    rollbackMarketplaceStockBatch: (id) => window.OmiHubInventorySubtabsMobile?.rollbackMarketplaceStockBatch(mktCtx(), id),
    getState: function () {
      return Object.assign({}, state);
    },
  };

  window.OmiHubInventory = window.OmiHubWarehouseInventory;

  function bootWarehouseViews() {
    if (document.getElementById('view-product-list')) {
      window.OmiHubWarehouseInventory.init();
    }
    const swPanel = document.getElementById('view-stock-warning');
    if (swPanel && swPanel.style && swPanel.style.display !== 'none') {
      window.OmiHubWarehouseInventory.ensureStockWarningLoaded();
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bootWarehouseViews);
  } else {
    bootWarehouseViews();
  }
})(typeof window !== 'undefined' ? window : globalThis);
