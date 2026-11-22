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
    tabCounts: { all: 0, active: 0, warning: 0, out: 0, hidden: 0 },
    products: [],
    loading: false,
    _loaded: false,
    selectedSkus: new Set(),
    lastBatchId: null,
    lastPreviewToken: null,
  };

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

  function ensureModals() {
    if (document.getElementById('r35-modal-inventory-quick-edit')) return;
    const modalHtml = `
      <div id="r35-modal-inventory-quick-edit" class="r35-modal-backdrop" style="display:none;">
        <div class="r35-modal">
          <div class="r35-modal-header">
            <h3 style="margin:0;font-size:16px;">Sửa nhanh SKU</h3>
            <button type="button" class="r35-btn r35-btn-sm" onclick="window.OmiHubWarehouseInventory.closeModals()">✕</button>
          </div>
          <div class="r35-modal-body">
            <div class="r35-form-group">
              <label class="r35-label">Mã SKU</label>
              <input type="text" id="r35-edit-sku" class="r35-input" readonly style="background:#f1f5f9;" />
            </div>
            <div class="r35-form-group">
              <label class="r35-label">Vị trí kệ</label>
              <input type="text" id="r35-edit-location" class="r35-input" />
            </div>
            <div class="r35-form-group">
              <label class="r35-label">Tồn kho thực tế</label>
              <input type="number" id="qe-input-stock" class="r35-input" min="0" />
            </div>
            <div class="r35-form-group">
              <label class="r35-label">Giá bán lẻ (₫)</label>
              <input type="number" id="r35-edit-price" class="r35-input" min="0" step="1000" />
            </div>
            <div class="r35-form-group">
              <label class="r35-label">Giá vốn (₫)</label>
              <input type="number" id="r35-edit-cost" class="r35-input" min="0" step="1000" />
            </div>
            <div class="r35-form-group">
              <label class="r35-label">Cảnh báo tồn tối thiểu</label>
              <input type="number" id="r35-edit-alert" class="r35-input" min="0" />
            </div>
          </div>
          <div class="r35-modal-footer">
            <button type="button" class="r35-btn" onclick="window.OmiHubWarehouseInventory.closeModals()">Đóng</button>
            <button type="button" class="r35-btn r35-btn-primary" onclick="window.OmiHubWarehouseInventory.saveQuickEdit()">Lưu thay đổi</button>
          </div>
        </div>
      </div>

      <div id="r35-modal-inventory-create" class="r35-modal-backdrop" style="display:none;">
        <div class="r35-modal">
          <div class="r35-modal-header">
            <h3 style="margin:0;font-size:16px;">Tạo sản phẩm / SKU mới</h3>
            <button type="button" class="r35-btn r35-btn-sm" onclick="window.OmiHubWarehouseInventory.closeModals()">✕</button>
          </div>
          <div class="r35-modal-body">
            <div class="r35-form-group">
              <label class="r35-label">Mã SKU *</label>
              <input type="text" id="create-sku" class="r35-input" placeholder="Ví dụ: SP-001" oninput="if(document.getElementById('r35-new-sku')) document.getElementById('r35-new-sku').value=this.value" />
              <input type="hidden" id="r35-new-sku" />
            </div>
            <div class="r35-form-group">
              <label class="r35-label">Tên sản phẩm *</label>
              <input type="text" id="create-name" class="r35-input" placeholder="Tên sản phẩm đầy đủ" oninput="if(document.getElementById('r35-new-name')) document.getElementById('r35-new-name').value=this.value" />
              <input type="hidden" id="r35-new-name" />
            </div>
            <div class="r35-form-group">
              <label class="r35-label">Mã vạch (Barcode)</label>
              <input type="text" id="r35-new-barcode" class="r35-input" placeholder="893..." />
            </div>
            <div class="r35-form-group">
              <label class="r35-label">Vị trí kệ</label>
              <input type="text" id="r35-new-location" class="r35-input" value="A-01" />
            </div>
            <div class="r35-form-group">
              <label class="r35-label">Tồn kho ban đầu</label>
              <input type="number" id="r35-new-stock" class="r35-input" value="0" min="0" />
            </div>
            <div class="r35-form-group">
              <label class="r35-label">Giá bán lẻ (₫)</label>
              <input type="number" id="r35-new-price" class="r35-input" value="0" min="0" step="1000" />
            </div>
            <div class="r35-form-group">
              <label class="r35-label">Giá vốn (₫)</label>
              <input type="number" id="r35-new-cost" class="r35-input" value="0" min="0" step="1000" />
            </div>
          </div>
          <div class="r35-modal-footer">
            <button type="button" class="r35-btn" onclick="window.OmiHubWarehouseInventory.closeModals()">Đóng</button>
            <button type="button" class="r35-btn r35-btn-primary" onclick="window.OmiHubWarehouseInventory.saveNewProduct()">Tạo sản phẩm</button>
          </div>
        </div>
      </div>

      <div id="r35-modal-inventory-bulk" class="r35-modal-backdrop" style="display:none;">
        <div class="r35-modal" style="max-width:600px;">
          <div class="r35-modal-header">
            <h3 style="margin:0;font-size:16px;">Sửa tồn kho hàng loạt</h3>
            <button type="button" class="r35-btn r35-btn-sm" onclick="window.OmiHubWarehouseInventory.closeModals()">✕</button>
          </div>
          <div class="r35-modal-body">
            <div style="font-size:12.5px;color:#64748b;margin-bottom:12px;">
              Nhập danh sách điều chỉnh (mỗi dòng một SKU, định dạng: <code>SKU,+10</code> hoặc <code>SKU,-5</code>)
            </div>
            <textarea id="r35-bulk-input" class="r35-input" style="height:120px;font-family:monospace;" placeholder="SKU-001,+10&#10;SKU-002,-5" oninput="window.OmiHubWarehouseInventory.invalidateBulkPreview()"></textarea>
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

      <div id="r35-modal-inventory-po" class="r35-modal-backdrop" style="display:none;">
        <div class="r35-modal">
          <div class="r35-modal-header">
            <h3 style="margin:0;font-size:16px;">Nhập hàng theo đơn mua (PO)</h3>
            <button type="button" class="r35-btn r35-btn-sm" onclick="window.OmiHubWarehouseInventory.closeModals()">✕</button>
          </div>
          <div class="r35-modal-body">
            <div class="r35-form-group">
              <label class="r35-label">Mã đơn mua (PO ID)</label>
              <input type="text" id="r35-po-id" class="r35-input" placeholder="PO-20261122-01" />
            </div>
            <div class="r35-form-group">
              <label class="r35-label">Mã SKU nhận hàng</label>
              <input type="text" id="r35-po-sku" class="r35-input" />
            </div>
            <div class="r35-form-group">
              <label class="r35-label">Số lượng thực nhận</label>
              <input type="number" id="r35-po-qty" class="r35-input" min="1" value="10" />
            </div>
            <div class="r35-form-group">
              <label class="r35-label">Đơn giá nhập mới (₫)</label>
              <input type="number" id="r35-po-cost" class="r35-input" min="0" step="1000" />
            </div>
          </div>
          <div class="r35-modal-footer">
            <button type="button" class="r35-btn" onclick="window.OmiHubWarehouseInventory.closeModals()">Đóng</button>
            <button type="button" class="r35-btn r35-btn-primary" onclick="window.OmiHubWarehouseInventory.submitPoReceipt()">Xác nhận nhập kho</button>
          </div>
        </div>
      </div>

      <div id="r35-modal-channel-sync" class="r35-modal-backdrop" style="display:none;">
        <div class="r35-modal">
          <div class="r35-modal-header">
            <h3 style="margin:0;font-size:16px;">Đồng bộ tồn kho đa kênh</h3>
            <button type="button" class="r35-btn r35-btn-sm" onclick="window.OmiHubWarehouseInventory.closeModals()">✕</button>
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
    div.innerHTML = modalHtml;
    document.body.appendChild(div);
  }

  function renderView() {
    const root = ensureRootContainer();
    if (!root) return;
    ensureModals();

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
            <option value="all" ${state.category === 'all' ? 'selected' : ''}>Tất cả danh mục</option>
            <option value="Thiết bị điện & gia dụng" ${state.category === 'Thiết bị điện & gia dụng' ? 'selected' : ''}>Thiết bị điện & gia dụng</option>
            <option value="Phụ kiện nhà tắm" ${state.category === 'Phụ kiện nhà tắm' ? 'selected' : ''}>Phụ kiện nhà tắm</option>
            <option value="Tiện ích phòng khách" ${state.category === 'Tiện ích phòng khách' ? 'selected' : ''}>Tiện ích phòng khách</option>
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
      </div>
    `;
  }

  function renderTableRows() {
    if (state.products.length === 0) {
      return `
        <tr>
          <td colspan="10" style="text-align:center; padding:48px 20px; color:#64748b;">
            <div style="font-size:36px; margin-bottom:10px;">📦</div>
            <div style="font-weight:700; font-size:14px; color:#0f172a;">Không có sản phẩm nào phù hợp</div>
            <div style="font-size:12px; margin-top:4px;">Thử thay đổi bộ lọc hoặc thêm SKU mới vào kho.</div>
          </td>
        </tr>
      `;
    }

    return state.products.map(p => {
      let statusBadge = '<span class="r35-badge r35-badge-verified">Hoạt động</span>';
      if (p.status === 'HIDDEN') {
        statusBadge = '<span class="r35-badge">Đã ẩn</span>';
      } else if (p.availableStock <= 0) {
        statusBadge = '<span class="r35-badge r35-badge-missing">Hết hàng</span>';
      } else if (p.availableStock <= p.minStockAlert) {
        statusBadge = '<span class="r35-badge r35-badge-warn">Sắp hết</span>';
      }

      return `
        <tr data-sku="${escapeHtml(p.sku)}">
          <td><input type="checkbox" class="r35-row-select" data-sku="${escapeHtml(p.sku)}" ${state.selectedSkus.has(p.sku) ? 'checked' : ''} onchange="window.OmiHubWarehouseInventory.toggleSelect('${escapeHtml(p.sku)}', this.checked)" /></td>
          <td>
            <div style="font-weight:600;color:#0f172a;">${escapeHtml(p.productName)}</div>
            <div style="font-size:11.5px;color:#64748b;font-family:monospace;">SKU: ${escapeHtml(p.sku)} ${p.barcode ? `· Barcode: ${escapeHtml(p.barcode)}` : ''}</div>
          </td>
          <td><span class="r35-badge" style="background:#f1f5f9;color:#334155;">${escapeHtml(p.shelfLocation || 'A-01')}</span></td>
          <td style="text-align:right;font-weight:600;" class="r35-num">${escapeHtml(formatVnd(p.sellingPrice))}</td>
          <td style="text-align:right;color:#64748b;" class="r35-num">${escapeHtml(formatVnd(p.costPrice))}</td>
          <td style="text-align:center;font-weight:600;" class="r35-num">${formatNum(p.stockQuantity)}</td>
          <td style="text-align:center;color:#d97706;" class="r35-num">${formatNum(p.reservedQuantity)}</td>
          <td style="text-align:center;font-weight:700;color:${p.availableStock <= 0 ? '#dc2626' : '#16a34a'};" class="r35-num">${formatNum(p.availableStock)}</td>
          <td style="text-align:center;">${statusBadge}</td>
          <td style="text-align:right;">
            <button type="button" class="r35-btn r35-btn-sm" onclick="window.OmiHubWarehouseInventory.openQuickEdit('${escapeHtml(p.sku)}')">Sửa nhanh</button>
          </td>
        </tr>
      `;
    }).join('');
  }

  async function loadData() {
    state._loaded = true;
    state.loading = true;
    try {
      const tabParam = state.tab === 'warning' ? 'LOW_STOCK' : state.tab === 'out' ? 'OUT_OF_STOCK' : state.tab.toUpperCase();
      const query = `?tab=${encodeURIComponent(tabParam)}&page=${state.page}&pageSize=${state.pageSize}&search=${encodeURIComponent(state.search)}&category=${encodeURIComponent(state.category)}`;
      const res = await apiRequest('GET', `/api/v1/inventory/products${query}`);
      if (res.ok && res.json.data) {
        state.products = res.json.data.items || [];
        state.tabCounts = res.json.data.tabCounts || state.tabCounts;
      }
    } catch (err) {
      console.error('Failed to load inventory data:', err);
    } finally {
      state.loading = false;
      renderView();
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
      loadData();
    },
    onSearch: function (val) {
      state.search = (val || '').trim();
      state.page = 1;
      loadData();
    },
    setCategory: function (cat) {
      state.category = cat;
      state.page = 1;
      loadData();
    },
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
      document.querySelectorAll('.r35-modal-backdrop').forEach(el => el.style.display = 'none');
    },
    openQuickEdit: function (sku) {
      const p = state.products.find(x => x.sku === sku);
      if (!p) return;
      document.getElementById('r35-edit-sku').value = p.sku;
      document.getElementById('r35-edit-location').value = p.shelfLocation || p.shelf_location || 'A-01';
      const stockEl = document.getElementById('qe-input-stock');
      if (stockEl) stockEl.value = p.stockQuantity ?? p.stock_quantity ?? 0;
      document.getElementById('r35-edit-price').value = p.sellingPrice || p.selling_price || 0;
      document.getElementById('r35-edit-cost').value = p.costPrice || p.cost_price || 0;
      document.getElementById('r35-edit-alert').value = p.minStockAlert || p.min_stock_alert || 10;
      document.getElementById('r35-modal-inventory-quick-edit').style.display = 'flex';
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
      if (document.getElementById('create-sku')) document.getElementById('create-sku').value = '';
      if (document.getElementById('create-name')) document.getElementById('create-name').value = '';
      if (document.getElementById('r35-new-sku')) document.getElementById('r35-new-sku').value = '';
      if (document.getElementById('r35-new-name')) document.getElementById('r35-new-name').value = '';
      document.getElementById('r35-new-barcode').value = '';
      document.getElementById('r35-modal-inventory-create').style.display = 'flex';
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
      state.lastPreviewToken = null;
      document.getElementById('r35-bulk-input').value = '';
      document.getElementById('r35-bulk-preview-result').innerHTML = '';
      document.getElementById('r35-btn-bulk-apply').style.display = 'none';
      document.getElementById('r35-btn-bulk-rollback').style.display = state.lastBatchId ? 'inline-block' : 'none';
      document.getElementById('r35-modal-inventory-bulk').style.display = 'flex';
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
      document.getElementById('r35-po-id').value = `PO-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-01`;
      document.getElementById('r35-po-sku').value = state.products[0]?.sku || '';
      document.getElementById('r35-modal-inventory-po').style.display = 'flex';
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
      document.getElementById('r35-modal-channel-sync').style.display = 'flex';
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
