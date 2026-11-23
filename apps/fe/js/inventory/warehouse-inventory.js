/**
 * =========================================================================
 * OMIHUB ERP — WAREHOUSE INVENTORY & STOCK LEDGER MODULE (R35 Phase B2)
 * File: analytics/apps/fe/js/inventory/warehouse-inventory.js
 * Single physical pool SSOT, available = physical - reserved, 5 status tabs.
 * =========================================================================
 */
(function (window) {
  'use strict';

  const state = {
    tab: 'all', // 'all' | 'active' | 'warning' | 'out' | 'hidden'
    search: '',
    category: 'all',
    page: 1,
    pageSize: 20,
    total: 0,
    tabCounts: { all: 0, active: 0, warning: 0, out: 0, hidden: 0 },
    products: [],
    categories: [],
    loading: false,
    _loaded: false,
    error: null,
    lastLoadedAt: null,
    requestSeq: 0,
    selectedSkus: new Set(),
    lastBatchId: null,
    lastPreviewToken: null,
  };

  function toFiniteNumber(val, fallback) {
    if (val === null || val === undefined || val === '') return fallback;
    const n = Number(val);
    return Number.isFinite(n) ? n : fallback;
  }

  function normalizeInventoryProduct(raw) {
    const src = raw && typeof raw === 'object' ? raw : {};
    const sku = String(src.sku ?? '').trim();
    const productName = String(
      src.product_name ?? src.productName ?? src.name ?? src.title ?? sku
    ).trim();
    const barcode = src.barcode !== null && src.barcode !== undefined ? String(src.barcode).trim() : '';
    const shelfLocation = String(src.shelf_location ?? src.shelfLocation ?? 'A-01').trim() || 'A-01';
    const stockQuantity = toFiniteNumber(src.stock_quantity ?? src.stockQuantity, 0);
    const reservedQuantity = toFiniteNumber(src.reserved_quantity ?? src.reservedQuantity, 0);
    const availableStock = toFiniteNumber(
      src.available_stock ?? src.availableStock,
      stockQuantity - reservedQuantity
    );
    const minStockAlert = toFiniteNumber(src.min_stock_alert ?? src.minStockAlert, 10);
    const costPrice = toFiniteNumber(src.cost_price ?? src.costPrice, 0);
    const unitPrice = toFiniteNumber(src.unit_price ?? src.unitPrice, 0);
    const sellingPrice = toFiniteNumber(
      src.selling_price ?? src.sellingPrice ?? src.unit_price ?? src.unitPrice,
      0
    );
    const dailySalesVelocity = toFiniteNumber(
      src.daily_sales_velocity ?? src.dailySalesVelocity,
      0
    );
    const updatedAt = toFiniteNumber(src.updated_at ?? src.updatedAt, 0);
    const parentSku =
      src.parent_sku !== null && src.parent_sku !== undefined
        ? String(src.parent_sku).trim()
        : src.parentSku !== null && src.parentSku !== undefined
          ? String(src.parentSku).trim()
          : '';
    const variantName =
      src.variant_name !== null && src.variant_name !== undefined
        ? String(src.variant_name).trim()
        : src.variantName !== null && src.variantName !== undefined
          ? String(src.variantName).trim()
          : '';
    const categoryTag =
      src.category_tag !== null && src.category_tag !== undefined
        ? String(src.category_tag).trim()
        : src.categoryTag !== null && src.categoryTag !== undefined
          ? String(src.categoryTag).trim()
          : '';
    const status = String(src.status || 'ACTIVE').trim().toUpperCase() || 'ACTIVE';

    return {
      id: src.id ?? (sku ? `inv-${sku}` : ''),
      sku: sku,
      barcode: barcode,
      productName: productName,
      product_name: productName,
      shelfLocation: shelfLocation,
      shelf_location: shelfLocation,
      stockQuantity: stockQuantity,
      stock_quantity: stockQuantity,
      reservedQuantity: reservedQuantity,
      reserved_quantity: reservedQuantity,
      availableStock: availableStock,
      available_stock: availableStock,
      minStockAlert: minStockAlert,
      min_stock_alert: minStockAlert,
      costPrice: costPrice,
      cost_price: costPrice,
      sellingPrice: sellingPrice,
      selling_price: sellingPrice,
      unitPrice: unitPrice,
      unit_price: unitPrice,
      dailySalesVelocity: dailySalesVelocity,
      daily_sales_velocity: dailySalesVelocity,
      updatedAt: updatedAt,
      updated_at: updatedAt,
      parentSku: parentSku,
      parent_sku: parentSku || null,
      variantName: variantName,
      variant_name: variantName || null,
      categoryTag: categoryTag,
      category_tag: categoryTag || null,
      status: status,
    };
  }

  function escapeHtml(val) {
    if (val === null || val === undefined) return '';
    return String(val)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatVnd(amount) {
    if (amount === null || amount === undefined || Number.isNaN(Number(amount))) return '0 ₫';
    return Number(amount).toLocaleString('vi-VN') + ' ₫';
  }

  function formatNum(n) {
    if (n === null || n === undefined || Number.isNaN(Number(n))) return '0';
    return Number(n).toLocaleString('vi-VN');
  }

  function getAuthToken() {
    try {
      return (
        window.localStorage.getItem('omihub_staff_token') ||
        window.localStorage.getItem('shv_admin_token') ||
        ''
      );
    } catch (_) {
      return '';
    }
  }

  async function apiRequest(method, path, options) {
    const opts = options || {};
    if (window.omihubLiveApi && typeof window.omihubLiveApi.request === 'function') {
      return window.omihubLiveApi.request(method, path, opts);
    }
    const base = window.__OMIHUB_API_BASE__ || '';
    const url = `${base}${path}`;
    const headers = Object.assign(
      {
        'Content-Type': 'application/json',
      },
      opts.headers || {}
    );
    const token = getAuthToken();
    if (token && !headers['Authorization']) {
      headers['Authorization'] = `Bearer ${token}`;
    }

    const init = {
      method: method,
      headers: headers,
    };
    if (opts.body !== undefined) {
      init.body = typeof opts.body === 'string' ? opts.body : JSON.stringify(opts.body);
    }

    const res = await fetch(url, init);
    const json = await res.json().catch(() => ({}));
    return { status: res.status, ok: res.ok, json: json };
  }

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
    if (document.getElementById('r35-modal-inventory-quick-edit')) return;
    const modalHtml = `
      <div id="r35-modal-inventory-quick-edit" class="r35-modal-backdrop" style="display:none;" onclick="if(event.target===this) window.OmiHubWarehouseInventory.closeModals()">
        <div class="r35-modal r35-modal-box" role="dialog" aria-modal="true" aria-labelledby="r35-title-modal-quick-edit">
          <div class="r35-modal-header">
            <h3 id="r35-title-modal-quick-edit" style="margin:0;font-size:16px;">Sửa nhanh SKU</h3>
            <button type="button" class="r35-btn r35-btn-sm" aria-label="Đóng hộp thoại sửa nhanh SKU" onclick="window.OmiHubWarehouseInventory.closeModals()">✕</button>
          </div>
          <div class="r35-modal-body">
            <div class="r35-form-group">
              <label class="r35-label" for="r35-edit-sku">Mã SKU</label>
              <input type="text" id="r35-edit-sku" class="r35-input" readonly style="background:#f1f5f9;" />
            </div>
            <div class="r35-form-group">
              <label class="r35-label" for="r35-edit-location">Vị trí kệ</label>
              <input type="text" id="r35-edit-location" class="r35-input" />
            </div>
            <div class="r35-form-group">
              <label class="r35-label" for="qe-input-stock">Tồn kho thực tế</label>
              <input type="number" id="qe-input-stock" class="r35-input" />
            </div>
            <div class="r35-form-group">
              <label class="r35-label" for="r35-edit-price">Giá bán lẻ (₫)</label>
              <input type="number" id="r35-edit-price" class="r35-input" min="0" step="1000" />
            </div>
            <div class="r35-form-group">
              <label class="r35-label" for="r35-edit-cost">Giá vốn (₫)</label>
              <input type="number" id="r35-edit-cost" class="r35-input" min="0" step="1000" />
            </div>
            <div class="r35-form-group">
              <label class="r35-label" for="r35-edit-alert">Cảnh báo tồn tối thiểu</label>
              <input type="number" id="r35-edit-alert" class="r35-input" min="0" />
            </div>
          </div>
          <div class="r35-modal-footer">
            <button type="button" class="r35-btn" onclick="window.OmiHubWarehouseInventory.closeModals()">Đóng</button>
            <button type="button" class="r35-btn r35-btn-primary" onclick="window.OmiHubWarehouseInventory.saveQuickEdit()">Lưu thay đổi</button>
          </div>
        </div>
      </div>

      <div id="r35-modal-inventory-create" class="r35-modal-backdrop" style="display:none;" onclick="if(event.target===this) window.OmiHubWarehouseInventory.closeModals()">
        <div class="r35-modal r35-modal-box" role="dialog" aria-modal="true" aria-labelledby="r35-title-modal-create">
          <div class="r35-modal-header">
            <h3 id="r35-title-modal-create" style="margin:0;font-size:16px;">Tạo sản phẩm / SKU mới</h3>
            <button type="button" class="r35-btn r35-btn-sm" aria-label="Đóng hộp thoại tạo sản phẩm" onclick="window.OmiHubWarehouseInventory.closeModals()">✕</button>
          </div>
          <div class="r35-modal-body">
            <div class="r35-form-group">
              <label class="r35-label" for="create-sku">Mã SKU *</label>
              <input type="text" id="create-sku" class="r35-input" placeholder="Ví dụ: SP-001" oninput="if(document.getElementById('r35-new-sku')) document.getElementById('r35-new-sku').value=this.value" />
              <input type="hidden" id="r35-new-sku" />
            </div>
            <div class="r35-form-group">
              <label class="r35-label" for="create-name">Tên sản phẩm *</label>
              <input type="text" id="create-name" class="r35-input" placeholder="Tên sản phẩm đầy đủ" oninput="if(document.getElementById('r35-new-name')) document.getElementById('r35-new-name').value=this.value" />
              <input type="hidden" id="r35-new-name" />
            </div>
            <div class="r35-form-group">
              <label class="r35-label" for="r35-new-barcode">Mã vạch (Barcode)</label>
              <input type="text" id="r35-new-barcode" class="r35-input" placeholder="893..." />
            </div>
            <div class="r35-form-group">
              <label class="r35-label" for="r35-new-location">Vị trí kệ</label>
              <input type="text" id="r35-new-location" class="r35-input" value="A-01" />
            </div>
            <div class="r35-form-group">
              <label class="r35-label" for="r35-new-stock">Tồn kho ban đầu</label>
              <input type="number" id="r35-new-stock" class="r35-input" value="0" min="0" />
            </div>
            <div class="r35-form-group">
              <label class="r35-label" for="r35-new-price">Giá bán lẻ (₫)</label>
              <input type="number" id="r35-new-price" class="r35-input" value="0" min="0" step="1000" />
            </div>
            <div class="r35-form-group">
              <label class="r35-label" for="r35-new-cost">Giá vốn (₫)</label>
              <input type="number" id="r35-new-cost" class="r35-input" value="0" min="0" step="1000" />
            </div>
          </div>
          <div class="r35-modal-footer">
            <button type="button" class="r35-btn" onclick="window.OmiHubWarehouseInventory.closeModals()">Đóng</button>
            <button type="button" class="r35-btn r35-btn-primary" onclick="window.OmiHubWarehouseInventory.saveNewProduct()">Tạo sản phẩm</button>
          </div>
        </div>
      </div>

      <div id="r35-modal-inventory-bulk" class="r35-modal-backdrop" style="display:none;" onclick="if(event.target===this) window.OmiHubWarehouseInventory.closeModals()">
        <div class="r35-modal r35-modal-box" role="dialog" aria-modal="true" aria-labelledby="r35-title-modal-bulk" style="max-width:600px;">
          <div class="r35-modal-header">
            <h3 id="r35-title-modal-bulk" style="margin:0;font-size:16px;">Sửa tồn kho hàng loạt</h3>
            <button type="button" class="r35-btn r35-btn-sm" aria-label="Đóng hộp thoại sửa hàng loạt" onclick="window.OmiHubWarehouseInventory.closeModals()">✕</button>
          </div>
          <div class="r35-modal-body">
            <div style="font-size:12.5px;color:#64748b;margin-bottom:12px;">
              Nhập danh sách điều chỉnh (mỗi dòng một SKU, định dạng: <code>SKU,+10</code> hoặc <code>SKU,-5</code>)
            </div>
            <textarea id="r35-bulk-input" class="r35-input" style="height:120px;font-family:monospace;width:100%;" placeholder="SKU-001,+10&#10;SKU-002,-5" oninput="window.OmiHubWarehouseInventory.invalidateBulkPreview()"></textarea>
            <div id="r35-bulk-preview-result" style="margin-top:12px;font-size:12.5px;"></div>
          </div>
          <div class="r35-modal-footer">
            <button type="button" class="r35-btn" onclick="window.OmiHubWarehouseInventory.closeModals()">Đóng</button>
            <button type="button" class="r35-btn" onclick="window.OmiHubWarehouseInventory.previewBulk()">Kiểm tra (Preview)</button>
            <button type="button" id="r35-btn-bulk-apply" class="r35-btn r35-btn-primary" style="display:none;" onclick="window.OmiHubWarehouseInventory.applyBulk()">Áp dụng điều chỉnh</button>
            <button type="button" id="r35-btn-bulk-rollback" class="r35-btn" style="display:none;" onclick="window.OmiHubWarehouseInventory.rollbackBulk()">Hoàn tác (Rollback)</button>
          </div>
        </div>
      </div>

      <div id="r35-modal-inventory-po" class="r35-modal-backdrop" style="display:none;" onclick="if(event.target===this) window.OmiHubWarehouseInventory.closeModals()">
        <div class="r35-modal r35-modal-box" role="dialog" aria-modal="true" aria-labelledby="r35-title-modal-po">
          <div class="r35-modal-header">
            <h3 id="r35-title-modal-po" style="margin:0;font-size:16px;">Nhập hàng theo đơn mua (PO)</h3>
            <button type="button" class="r35-btn r35-btn-sm" aria-label="Đóng hộp thoại nhập PO" onclick="window.OmiHubWarehouseInventory.closeModals()">✕</button>
          </div>
          <div class="r35-modal-body">
            <div class="r35-form-group">
              <label class="r35-label" for="r35-po-id">Mã đơn mua (PO ID)</label>
              <input type="text" id="r35-po-id" class="r35-input" placeholder="PO-20261122-01" />
            </div>
            <div class="r35-form-group">
              <label class="r35-label" for="r35-po-sku">Mã SKU nhận hàng</label>
              <input type="text" id="r35-po-sku" class="r35-input" />
            </div>
            <div class="r35-form-group">
              <label class="r35-label" for="r35-po-qty">Số lượng thực nhận</label>
              <input type="number" id="r35-po-qty" class="r35-input" min="1" value="10" />
            </div>
            <div class="r35-form-group">
              <label class="r35-label" for="r35-po-cost">Đơn giá nhập mới (₫)</label>
              <input type="number" id="r35-po-cost" class="r35-input" min="0" step="1000" />
            </div>
          </div>
          <div class="r35-modal-footer">
            <button type="button" class="r35-btn" onclick="window.OmiHubWarehouseInventory.closeModals()">Đóng</button>
            <button type="button" class="r35-btn r35-btn-primary" onclick="window.OmiHubWarehouseInventory.submitPoReceipt()">Xác nhận nhập kho</button>
          </div>
        </div>
      </div>

      <div id="r35-modal-channel-sync" class="r35-modal-backdrop" style="display:none;" onclick="if(event.target===this) window.OmiHubWarehouseInventory.closeModals()">
        <div class="r35-modal r35-modal-box" role="dialog" aria-modal="true" aria-labelledby="r35-title-modal-sync">
          <div class="r35-modal-header">
            <h3 id="r35-title-modal-sync" style="margin:0;font-size:16px;">Đồng bộ tồn kho đa kênh</h3>
            <button type="button" id="r35-btn-sync-close" class="r35-btn r35-btn-sm" aria-label="Đóng hộp thoại đồng bộ tồn kho" onclick="window.OmiHubWarehouseInventory.closeModals()">✕</button>
          </div>
          <div class="r35-modal-body">
            <div style="font-size:13px;line-height:1.6;color:#334155;">
              <p>Trạng thái đồng bộ tự động theo kênh:</p>
              <ul style="padding-left:20px;margin:8px 0;">
                <li><strong>Shopee:</strong> Đang hoạt động qua Open API.</li>
                <li><strong>Lazada:</strong> Đang hoạt động qua Open API.</li>
                <li><strong>TikTok Shop:</strong> <span class="r35-badge r35-badge-warn">UNSUPPORTED</span> Chế độ Seller Center Bridge không hỗ trợ đẩy tồn kho tự động; tồn kho được quản lý thủ công hoặc qua file CSV.</li>
              </ul>
            </div>
          </div>
          <div class="r35-modal-footer">
            <button type="button" class="r35-btn" onclick="window.OmiHubWarehouseInventory.closeModals()">Đóng</button>
          </div>
        </div>
      </div>
    `;

    const div = document.createElement('div');
    div.id = 'r35-inventory-modals-host';
    div.innerHTML = modalHtml;
    document.body.appendChild(div);

    if (!state._escBound && typeof document.addEventListener === 'function') {
      state._escBound = true;
      document.addEventListener('keydown', function (ev) {
        if (ev && (ev.key === 'Escape' || ev.key === 'Esc')) {
          if (
            window.OmiHubWarehouseInventory &&
            typeof window.OmiHubWarehouseInventory.closeModals === 'function'
          ) {
            window.OmiHubWarehouseInventory.closeModals();
          }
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

  function renderView() {
    const root = ensureRootContainer();
    if (!root) return;
    ensureModals();

    const activeEl = document.activeElement;
    const preserveSearchFocus = Boolean(activeEl && activeEl.id === 'r35-product-search');
    const selStart = preserveSearchFocus && typeof activeEl.selectionStart === 'number' ? activeEl.selectionStart : null;
    const selEnd = preserveSearchFocus && typeof activeEl.selectionEnd === 'number' ? activeEl.selectionEnd : null;

    const counts = state.tabCounts;

    root.innerHTML = `
      <div class="r35-card">
        <div class="r35-header-bar">
          <div>
            <h2 style="margin:0;font-size:18px;color:#0f172a;">📦 Kho Hàng & Quản Lý Tồn Kho (Single Pool SSOT)</h2>
            <div style="font-size:12.5px;color:#64748b;margin-top:2px;">
              Tồn khả dụng = Tồn thực tế − Tồn đang giữ đơn · Khóa CAS chống bán vượt
            </div>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            <button type="button" id="r35-btn-bulk-modal" class="r35-btn" onclick="window.OmiHubWarehouseInventory.openBulkModal()">✏️ Sửa hàng loạt</button>
            <button type="button" id="r35-btn-po-modal" class="r35-btn" onclick="window.OmiHubWarehouseInventory.openPoModal()">📥 Nhập đơn mua (PO)</button>
            <button type="button" id="r35-btn-sync-status" class="r35-btn" onclick="window.OmiHubWarehouseInventory.openSyncModal()">⚡ Đồng bộ tồn sàn</button>
            <button type="button" id="r35-btn-new-product" class="r35-btn r35-btn-primary" onclick="window.OmiHubWarehouseInventory.openCreateModal()">+ Tạo sản phẩm</button>
          </div>
        </div>

        <!-- 5 Tabs matching live OmiHub -->
        <div class="feature-tabs-bar" style="margin-top:12px;">
          <button type="button" data-tab="all" class="feature-tab-btn ${state.tab === 'all' ? 'active' : ''}" onclick="window.OmiHubWarehouseInventory.setTab('all')">
            Tất Cả <span class="tab-counter">${formatNum(counts.all)}</span>
          </button>
          <button type="button" data-tab="active" class="feature-tab-btn ${state.tab === 'active' ? 'active' : ''}" onclick="window.OmiHubWarehouseInventory.setTab('active')">
            Đang Hoạt Động <span class="tab-counter" style="background:#ecfdf5; color:#065f46;">${formatNum(counts.active)}</span>
          </button>
          <button type="button" data-tab="warning" class="feature-tab-btn ${state.tab === 'warning' ? 'active' : ''}" onclick="window.OmiHubWarehouseInventory.setTab('warning')">
            Sắp Hết Hàng <span class="tab-counter" style="background:#fef3c7; color:#92400e;">${formatNum(counts.warning)}</span>
          </button>
          <button type="button" data-tab="out" class="feature-tab-btn ${state.tab === 'out' ? 'active' : ''}" onclick="window.OmiHubWarehouseInventory.setTab('out')">
            Hết Hàng <span class="tab-counter" style="background:#fee2e2; color:#991b1b;">${formatNum(counts.out)}</span>
          </button>
          <button type="button" data-tab="hidden" class="feature-tab-btn ${state.tab === 'hidden' ? 'active' : ''}" onclick="window.OmiHubWarehouseInventory.setTab('hidden')">
            Đã Ẩn <span class="tab-counter">${formatNum(counts.hidden)}</span>
          </button>
        </div>

        <!-- Filter Toolbar -->
        <div class="r35-toolbar" style="margin-top:12px;">
          <input type="text" id="r35-product-search" class="r35-input" style="flex:1;min-width:200px;" placeholder="🔍 Tìm theo tên sản phẩm, mã SKU, barcode..." value="${escapeHtml(state.search)}" oninput="window.OmiHubWarehouseInventory.onSearch(this.value)" onkeyup="if(event.key==='Enter') window.OmiHubWarehouseInventory.onSearch(this.value)" />
          <button type="button" class="r35-btn" onclick="window.OmiHubWarehouseInventory.onSearch(document.getElementById('r35-product-search').value)">Tìm kiếm</button>
          <select id="r35-category-filter" class="r35-select" onchange="window.OmiHubWarehouseInventory.setCategory(this.value)">
            ${renderCategoryOptions()}
          </select>
        </div>

        <!-- Products Table -->
        <div class="r35-scroll-x" style="margin-top:16px;">
          <table class="r35-table" id="r35-products-table">
            <thead>
              <tr>
                <th style="width:36px;"><input type="checkbox" id="r35-select-all" onclick="window.OmiHubWarehouseInventory.toggleSelectAll(this.checked)" /></th>
                <th>Sản phẩm / SKU</th>
                <th>Vị trí kệ</th>
                <th style="text-align:right;">Giá bán lẻ</th>
                <th style="text-align:right;">Giá vốn</th>
                <th style="text-align:center;">Tồn thực tế</th>
                <th style="text-align:center;">Đang giữ</th>
                <th style="text-align:center;">Khả dụng</th>
                <th style="text-align:center;">Trạng thái</th>
                <th style="text-align:right;">Thao tác</th>
              </tr>
            </thead>
            <tbody>
              ${renderTableRows()}
            </tbody>
          </table>
        </div>
        ${renderPagination()}
      </div>
    `;

    if (preserveSearchFocus) {
      const nextInput = document.getElementById('r35-product-search');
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

  function renderTableRows() {
    if (state.error) {
      const statusLabel = state.error.status ? `HTTP ${state.error.status}` : 'NETWORK_ERROR';
      return `
        <tr data-state="error">
          <td colspan="10" style="text-align:center; padding:36px 20px; background:#fef2f2; color:#991b1b;">
            <div style="font-size:28px; margin-bottom:8px;">⚠️</div>
            <div style="font-weight:700; font-size:14px; color:#7f1d1d;">
              Không tải được dữ liệu sản phẩm kho (${escapeHtml(statusLabel)} · ${escapeHtml(state.error.code || 'API_ERROR')})
            </div>
            <div style="font-size:12.5px; margin-top:4px; color:#991b1b;">
              ${escapeHtml(state.error.message || 'Vui lòng kiểm tra phiên đăng nhập hoặc kết nối Core API.')}
            </div>
            <div style="margin-top:12px; display:flex; gap:8px; justify-content:center; flex-wrap:wrap;">
              <button type="button" id="r35-btn-inventory-retry" class="r35-btn r35-btn-sm" onclick="window.OmiHubWarehouseInventory.reload()">🔄 Thử lại</button>
              ${
                state.error.needsLogin
                  ? `<button type="button" id="r35-btn-inventory-relogin" class="r35-btn r35-btn-sm r35-btn-primary" onclick="window.location.href='/login'">🔐 Đăng nhập lại</button>`
                  : ''
              }
            </div>
          </td>
        </tr>
      `;
    }

    if (state.loading && state.products.length === 0) {
      return `
        <tr data-state="loading">
          <td colspan="10" style="text-align:center; padding:40px 20px; color:#64748b;">
            <div style="font-weight:600; font-size:13.5px; color:#334155;">⏳ Đang tải danh sách sản phẩm kho từ Core API...</div>
          </td>
        </tr>
      `;
    }

    if (state.products.length === 0) {
      return `
        <tr data-state="empty">
          <td colspan="10" style="text-align:center; padding:48px 20px; color:#64748b;">
            <div style="font-size:36px; margin-bottom:10px;">📦</div>
            <div style="font-weight:700; font-size:14px; color:#0f172a;">Không có sản phẩm nào phù hợp</div>
            <div style="font-size:12px; margin-top:4px;">Thử thay đổi bộ lọc hoặc thêm SKU mới vào kho.</div>
          </td>
        </tr>
      `;
    }

    return state.products.map(raw => {
      const p = normalizeInventoryProduct(raw);
      let statusBadge = '<span class="r35-badge r35-badge-verified">Hoạt động</span>';
      if (p.status === 'HIDDEN') {
        statusBadge = '<span class="r35-badge">Đã ẩn</span>';
      } else if (p.availableStock <= 0) {
        statusBadge = '<span class="r35-badge r35-badge-missing">Hết hàng</span>';
      } else if (p.availableStock <= p.minStockAlert) {
        statusBadge = '<span class="r35-badge r35-badge-warn">Sắp hết</span>';
      }

      const availColor =
        p.availableStock <= 0
          ? '#dc2626'
          : p.availableStock <= p.minStockAlert
            ? '#d97706'
            : '#16a34a';

      return `
        <tr data-sku="${escapeHtml(p.sku)}">
          <td><input type="checkbox" class="r35-row-select" data-sku="${escapeHtml(p.sku)}" ${state.selectedSkus.has(p.sku) ? 'checked' : ''} onchange="window.OmiHubWarehouseInventory.toggleSelect('${escapeHtml(p.sku)}', this.checked)" /></td>
          <td>
            <div style="font-weight:600;color:#0f172a;">
              ${escapeHtml(p.productName)}
              ${p.variantName ? `<span class="r35-badge" style="margin-left:6px;background:#e0f2fe;color:#0369a1;font-size:11px;">${escapeHtml(p.variantName)}</span>` : ''}
            </div>
            <div style="font-size:11.5px;color:#64748b;font-family:monospace;">SKU: ${escapeHtml(p.sku)} ${p.barcode ? `· Barcode: ${escapeHtml(p.barcode)}` : ''}</div>
          </td>
          <td><span class="r35-badge" style="background:#f1f5f9;color:#334155;">${escapeHtml(p.shelfLocation || 'A-01')}</span></td>
          <td style="text-align:right;font-weight:600;" class="r35-num">${escapeHtml(formatVnd(p.sellingPrice))}</td>
          <td style="text-align:right;color:#64748b;" class="r35-num">${escapeHtml(formatVnd(p.costPrice))}</td>
          <td style="text-align:center;font-weight:600;" class="r35-num">${formatNum(p.stockQuantity)}</td>
          <td style="text-align:center;color:#d97706;" class="r35-num">${formatNum(p.reservedQuantity)}</td>
          <td style="text-align:center;font-weight:700;color:${availColor};" class="r35-num">${formatNum(p.availableStock)}</td>
          <td style="text-align:center;">${statusBadge}</td>
          <td style="text-align:right;">
            <button type="button" class="r35-btn r35-btn-sm" onclick="window.OmiHubWarehouseInventory.openQuickEdit('${escapeHtml(p.sku)}')">Sửa nhanh</button>
          </td>
        </tr>
      `;
    }).join('');
  }

  async function loadData() {
    const reqSeq = ++state.requestSeq;
    state._loaded = true;
    state.loading = true;
    state.error = null;
    try {
      const tabParam =
        state.tab === 'warning'
          ? 'LOW_STOCK'
          : state.tab === 'out'
            ? 'OUT_OF_STOCK'
            : String(state.tab || 'all').toUpperCase();
      const limit = Math.max(1, Number(state.pageSize || 20));
      const offset = Math.max(0, (Math.max(1, Number(state.page || 1)) - 1) * limit);
      const queryParts = [
        `tab=${encodeURIComponent(tabParam)}`,
        `limit=${limit}`,
        `offset=${offset}`,
      ];
      if (state.search) {
        queryParts.push(`search=${encodeURIComponent(state.search)}`);
      }
      if (state.category && state.category !== 'all') {
        queryParts.push(`categoryTag=${encodeURIComponent(state.category)}`);
      }
      const query = `?${queryParts.join('&')}`;
      const res = await apiRequest('GET', `/api/v1/inventory/products${query}`);
      if (reqSeq !== state.requestSeq) return;

      if (res && res.ok && res.json && res.json.data) {
        const data = res.json.data;
        const rawItems = Array.isArray(data.items) ? data.items : [];
        state.products = rawItems.map(normalizeInventoryProduct);
        state.total = toFiniteNumber(data.total, state.products.length);
        const tc = data.tabCounts || {};
        state.tabCounts = {
          all: toFiniteNumber(tc.all, state.tabCounts.all),
          active: toFiniteNumber(tc.active, state.tabCounts.active),
          warning: toFiniteNumber(tc.warning ?? tc.lowStock, state.tabCounts.warning),
          out: toFiniteNumber(tc.out ?? tc.outOfStock, state.tabCounts.out),
          hidden: toFiniteNumber(tc.hidden, state.tabCounts.hidden),
        };
        const catSet = new Set(state.categories || []);
        for (const item of state.products) {
          if (item.categoryTag && item.categoryTag !== 'all') {
            catSet.add(item.categoryTag);
          }
        }
        state.categories = Array.from(catSet);
        state.error = null;
        state.lastLoadedAt = Date.now();
      } else {
        const status = res && typeof res.status === 'number' ? res.status : 0;
        const errObj = (res && res.json && res.json.error) || {};
        state.products = [];
        state.total = 0;
        state.error = {
          status: status,
          code:
            errObj.code ||
            (status === 401
              ? 'UNAUTHORIZED'
              : status === 403
                ? 'FORBIDDEN'
                : status === 404
                  ? 'NOT_FOUND'
                  : 'API_ERROR'),
          message:
            errObj.message ||
            (status === 401
              ? 'Phiên đăng nhập đã hết hạn hoặc thiếu token xác thực.'
              : status === 403
                ? 'Tài khoản hiện tại không có quyền truy cập dữ liệu sản phẩm kho.'
                : 'Không tải được dữ liệu sản phẩm kho từ Core API.'),
          needsLogin: status === 401 || status === 403,
        };
      }
    } catch (err) {
      if (reqSeq !== state.requestSeq) return;
      console.error('Failed to load inventory data:', err);
      state.products = [];
      state.total = 0;
      state.error = {
        status: 0,
        code: 'NETWORK_ERROR',
        message: (err && err.message) || 'Lỗi kết nối tới Core API sản phẩm kho.',
        needsLogin: false,
      };
    } finally {
      if (reqSeq === state.requestSeq) {
        state.loading = false;
        renderView();
      }
    }
  }

  // Public Controller API
  window.OmiHubWarehouseInventory = {
    init: function () {
      renderView();
      const panel = document.getElementById('view-product-list');
      if (panel && panel.style.display !== 'none') {
        state._loaded = true;
        return loadData();
      }
    },
    ensureLoaded: function () {
      if (!state._loaded && !state.loading) {
        state._loaded = true;
        return loadData();
      }
    },
    setTab: function (tab) {
      state.tab = tab;
      state.page = 1;
      return loadData();
    },
    onSearch: function (val) {
      state.search = (val || '').trim();
      state.page = 1;
      return loadData();
    },
    setCategory: function (cat) {
      state.category = cat;
      state.page = 1;
      return loadData();
    },
    setPage: function (page) {
      const total = Math.max(0, Number(state.total || 0));
      const pageSize = Math.max(1, Number(state.pageSize || 20));
      const totalPages = Math.max(1, Math.ceil(total / pageSize));
      const nextPage = Math.min(Math.max(1, Number(page) || 1), totalPages);
      state.page = nextPage;
      return loadData();
    },
    setPageSize: function (size) {
      const parsed = Number(size);
      const allowed = [20, 50, 100];
      state.pageSize = allowed.includes(parsed) ? parsed : 20;
      state.page = 1;
      return loadData();
    },
    reload: function () {
      return loadData();
    },
    normalizeProduct: normalizeInventoryProduct,
    toggleSelect: function (sku, checked) {
      if (checked) state.selectedSkus.add(sku);
      else state.selectedSkus.delete(sku);
    },
    toggleSelectAll: function (checked) {
      state.selectedSkus.clear();
      if (checked) {
        state.products.forEach(p => state.selectedSkus.add(p.sku));
      }
      renderView();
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
    },
    openQuickEdit: function (sku) {
      ensureModals();
      const p = state.products.find(x => x.sku === sku);
      if (!p) return;
      document.getElementById('r35-edit-sku').value = p.sku;
      document.getElementById('r35-edit-location').value = p.shelfLocation || p.shelf_location || 'A-01';
      const stockEl = document.getElementById('qe-input-stock');
      if (stockEl) stockEl.value = p.stockQuantity ?? p.stock_quantity ?? 0;
      document.getElementById('r35-edit-price').value = p.sellingPrice ?? p.selling_price ?? 0;
      document.getElementById('r35-edit-cost').value = p.costPrice ?? p.cost_price ?? 0;
      document.getElementById('r35-edit-alert').value = p.minStockAlert ?? p.min_stock_alert ?? 10;
      document.getElementById('r35-modal-inventory-quick-edit').style.display = 'flex';
      focusModalElement('r35-edit-location');
    },
    saveQuickEdit: async function () {
      const sku = document.getElementById('r35-edit-sku').value;
      const shelfLocation = document.getElementById('r35-edit-location').value;
      const stockQuantity = Number(document.getElementById('qe-input-stock')?.value ?? 0);
      const sellingPrice = Number(document.getElementById('r35-edit-price').value);
      const costPrice = Number(document.getElementById('r35-edit-cost').value);
      const minStockAlert = Number(document.getElementById('r35-edit-alert').value);

      const res = await apiRequest('PATCH', `/api/v1/inventory/products/${encodeURIComponent(sku)}`, {
        body: { shelfLocation, stockQuantity, sellingPrice, costPrice, minStockAlert },
      });
      if (res.ok) {
        window.OmiHubWarehouseInventory.closeModals();
        loadData();
      } else {
        alert(res.json.error?.message || 'Lỗi cập nhật');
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
      const sku = (document.getElementById('create-sku')?.value || document.getElementById('r35-new-sku')?.value || '').trim();
      const productName = (document.getElementById('create-name')?.value || document.getElementById('r35-new-name')?.value || '').trim();
      const barcode = (document.getElementById('r35-new-barcode').value || '').trim();
      const shelfLocation = (document.getElementById('r35-new-location').value || 'A-01').trim();
      const stockQuantity = Number(document.getElementById('r35-new-stock').value || 0);
      const sellingPrice = Number(document.getElementById('r35-new-price').value || 0);
      const costPrice = Number(document.getElementById('r35-new-cost').value || 0);

      if (!sku || !productName) {
        alert('Mã SKU và Tên sản phẩm là bắt buộc');
        return;
      }

      const res = await apiRequest('POST', '/api/v1/inventory/products', {
        body: { sku, productName, barcode, shelfLocation, stockQuantity, sellingPrice, costPrice },
      });
      if (res.ok) {
        window.OmiHubWarehouseInventory.closeModals();
        loadData();
      } else {
        alert(res.json.error?.message || 'Lỗi tạo sản phẩm');
      }
    },
    openBulkModal: function () {
      ensureModals();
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

      state.lastPreviewToken = null;
      const res = await apiRequest('POST', '/api/v1/inventory/bulk-adjust/preview', {
        body: { items },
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

      const batchId = `bulk_${Date.now()}`;
      const bodyPayload = Object.assign(
        { batchId, items, confirmed: true },
        state.lastPreviewToken ? { previewToken: state.lastPreviewToken } : {}
      );
      const res = await apiRequest('POST', '/api/v1/inventory/bulk-adjust/apply', {
        body: bodyPayload,
      });
      if (res.ok) {
        state.lastBatchId = batchId;
        state.lastPreviewToken = null;
        window.OmiHubWarehouseInventory.closeModals();
        loadData();
      } else {
        alert(res.json.error?.message || 'Lỗi áp dụng');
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
      } else {
        alert(res.json.error?.message || 'Lỗi rollback');
      }
    },
    openPoModal: function () {
      ensureModals();
      document.getElementById('r35-po-id').value = `PO-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-01`;
      document.getElementById('r35-po-sku').value = state.products[0]?.sku || '';
      document.getElementById('r35-modal-inventory-po').style.display = 'flex';
      focusModalElement('r35-po-id');
    },
    submitPoReceipt: async function () {
      const poId = (document.getElementById('r35-po-id').value || '').trim();
      const sku = (document.getElementById('r35-po-sku').value || '').trim();
      const receivedQuantity = Number(document.getElementById('r35-po-qty').value || 0);
      const unitCost = Number(document.getElementById('r35-po-cost').value || 0);

      if (!poId || !sku || receivedQuantity <= 0) {
        alert('Thông tin nhập PO không hợp lệ');
        return;
      }

      const res = await apiRequest('POST', '/api/v1/inventory/po/receipt', {
        body: { poId, items: [{ sku, receivedQuantity, unitCost }] },
      });
      if (res.ok) {
        window.OmiHubWarehouseInventory.closeModals();
        loadData();
      } else {
        alert(res.json.error?.message || 'Lỗi nhập PO');
      }
    },
    openSyncModal: function () {
      ensureModals();
      document.getElementById('r35-modal-channel-sync').style.display = 'flex';
      focusModalElement('r35-btn-sync-close');
    },
    getState: function () {
      return Object.assign({}, state);
    },
  };

  window.OmiHubInventory = window.OmiHubWarehouseInventory;

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () {
      if (document.getElementById('view-product-list')) {
        window.OmiHubWarehouseInventory.init();
      }
    });
  } else {
    if (document.getElementById('view-product-list')) {
      window.OmiHubWarehouseInventory.init();
    }
  }
})(typeof window !== 'undefined' ? window : globalThis);
