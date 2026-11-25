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

  function makeOperationId(prefix) {
    const rand = Math.random().toString(36).slice(2, 8);
    return `op_${String(prefix || 'inv')}_${Date.now().toString(36)}_${rand}`;
  }

  const state = {
    workspace: 'products', // 'products' | 'pools' | 'recipes' | 'alerts'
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
    inlineAlertEdit: null,
    alerts: {
      loaded: false,
      loading: false,
      items: [],
      scanned: 0,
      nextCursor: null,
      error: null,
      editingSku: null,
      editValue: '',
      expectedThreshold: 0,
      savingSku: null,
      notice: null,
      opError: null,
    },
    pools: {
      loaded: false,
      loading: false,
      items: [],
      nextCursor: null,
      error: null,
      newName: '',
      newOpId: makeOperationId('pool_create'),
      creating: false,
      notice: null,
      formError: null,
      selectedSku: '',
      allocLoading: false,
      allocation: null,
      allocError: null,
      transfer: {
        fromPoolId: '',
        toPoolId: '',
        quantity: '1',
        confirmed: false,
        opId: makeOperationId('pool_xfer'),
        submitting: false,
        error: null,
        notice: null,
      },
    },
    recipes: {
      shopsLoaded: false,
      shopsLoading: false,
      shops: [],
      shopsError: null,
      mappingsLoaded: false,
      mappings: [],
      target: {
        channel: '',
        shopId: '',
        itemId: '',
        variantId: '',
      },
      recipeLoading: false,
      recipeError: null,
      loadedRecipe: null,
      stateLabel: 'PENDING_MAPPING',
      expectedVersion: 0,
      components: [{ masterSku: '', quantity: '1' }],
      opId: makeOperationId('recipe_save'),
      previewScope: 'TOTAL', // 'TOTAL' | 'POOL' | 'SHOP'
      previewPoolId: '',
      previewShopKey: '',
      requestedSets: '1',
      previewLoading: false,
      previewResult: null,
      previewError: null,
      copySource: {
        open: false,
        channel: '',
        shopId: '',
        itemId: '',
        variantId: '',
        loading: false,
        error: null,
      },
      saving: false,
      saveNotice: null,
      saveError: null,
    },
    shopPools: {
      loaded: false,
      loading: false,
      pools: [],
      shops: [],
      assignments: {}, // `${channel}::${shopId}` -> { assignment, error, statusCode }
      draftSelections: {}, // `${channel}::${shopId}` -> poolId | ''
      opIds: {}, // `${channel}::${shopId}` -> operationId
      savingKey: null,
      globalError: null,
      globalNotice: null,
    },
  };

  function toFiniteNumber(val, fallback) {
    if (val === null || val === undefined || val === '') return fallback;
    const n = Number(val);
    return Number.isFinite(n) ? n : fallback;
  }

  function normalizeSafeImageUrl(rawUrl) {
    if (typeof rawUrl !== 'string') return '';
    const trimmed = rawUrl.trim();
    if (!trimmed || trimmed.length > 2048) return '';
    for (let i = 0; i < trimmed.length; i++) {
      const code = trimmed.charCodeAt(i);
      if (code <= 0x20 || code === 0x7f) return '';
    }
    if (/^https:\/\/[^\s"'<>]+$/i.test(trimmed)) {
      return trimmed;
    }
    if (/^(?:\.?\/)?assets\/[A-Za-z0-9._\-\/]+$/.test(trimmed) && !trimmed.includes('..')) {
      return trimmed;
    }
    return '';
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
    const rawImg = src.image_url ?? src.imageUrl ?? src.thumbnail_url ?? src.thumbnailUrl ?? '';
    const imageUrl = normalizeSafeImageUrl(rawImg);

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
      imageUrl: imageUrl,
      image_url: imageUrl || null,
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

  function unwrapData(res) {
    if (!res || !res.json) return null;
    return res.json.data !== undefined ? res.json.data : res.json;
  }

  const INVENTORY_ERROR_MESSAGES = {
    MIGRATION_0014_REQUIRED: 'Chưa sẵn sàng dữ liệu công thức biến thể (cần migration 0014).',
    MIGRATION_0015_REQUIRED: 'Chưa sẵn sàng dữ liệu kho phụ (cần migration 0015).',
    POOL_NAME_CONFLICT: 'Tên kho phụ đã tồn tại — vui lòng chọn tên khác.',
    POOL_OPERATION_CONFLICT: 'Mã thao tác (operationId) vừa dùng cho yêu cầu khác.',
    POOL_INSUFFICIENT_SOURCE: 'Kho nguồn không đủ tồn khả dụng chưa giữ để chuyển.',
    POOL_ALLOCATION_STALE: 'Tồn vật lý đã thay đổi — cần đối soát phân bổ trước khi chuyển.',
    POOL_ASSIGNMENT_CONFLICT: 'Gán kho của gian hàng vừa thay đổi trên máy chủ — hãy tải lại.',
    POOL_NOT_FOUND: 'Không tìm thấy kho phụ đã chọn.',
    SHOP_NOT_FOUND: 'Không tìm thấy gian hàng chuẩn trong hệ thống.',
    SKU_NOT_FOUND: 'Không tìm thấy SKU vật lý trong kho.',
    RECIPE_VERSION_CONFLICT: 'Công thức biến thể đã lên phiên bản mới hơn — bấm Tải lại trước khi lưu.',
    RECIPE_OPERATION_CONFLICT: 'Mã thao tác công thức vừa dùng cho nội dung khác.',
    RECIPE_COMPONENT_NOT_FOUND: 'Có SKU thành phần chưa tồn tại trong kho vật lý.',
    RECIPE_SHOP_NOT_FOUND: 'Không tìm thấy gian hàng tương ứng cho công thức này.',
    STOCK_ALERT_THRESHOLD_CONFLICT: 'Ngưỡng cảnh báo vừa bị thay đổi nơi khác — tải lại trước khi lưu.',
    INVALID_STOCK_ALERT_THRESHOLD: 'Ngưỡng cảnh báo phải là số nguyên không âm (>= 0).',
  };

  function extractErrorInfo(res, fallbackMessage) {
    const status = res && typeof res.status === 'number' ? res.status : 0;
    const errObj = (res && res.json && res.json.error) || {};
    const details = errObj.details && typeof errObj.details === 'object' ? errObj.details : {};
    const code = String(
      details.inventoryCode ||
        errObj.inventoryCode ||
        errObj.code ||
        (status === 401
          ? 'UNAUTHORIZED'
          : status === 403
            ? 'FORBIDDEN'
            : status === 404
              ? 'NOT_FOUND'
              : status === 409
                ? 'CONFLICT'
                : status === 503
                  ? 'SERVICE_UNAVAILABLE'
                  : 'API_ERROR')
    );
    const serverMsg = errObj.message ? String(errObj.message) : '';
    const friendly = INVENTORY_ERROR_MESSAGES[code] || serverMsg || fallbackMessage || 'Lỗi thao tác API kho.';
    return {
      status: status,
      code: code,
      message: `${friendly} (${code}${status ? ` · HTTP ${status}` : ''})`,
    };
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
    return `
      <div id="r35-inline-alert-editor" class="r35-inline-panel" style="margin-bottom:12px;background:#fff7ed;border-color:#fed7aa;">
        <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;">
          <div>
            <strong style="color:#9a3412;">🔔 Chỉnh ngưỡng cảnh báo tồn thấp — <code>${escapeHtml(ed.sku)}</code></strong>
            <div style="font-size:12px;color:#7c2d12;margin-top:2px;">
              ${escapeHtml(ed.productName || ed.sku)} · Khả dụng hiện tại: <strong>${formatNum(ed.available)}</strong> · Ngưỡng cũ: <strong>${formatNum(ed.expectedThreshold)}</strong>
            </div>
          </div>
          <button type="button" class="r35-btn r35-btn-sm" onclick="window.OmiHubWarehouseInventory.closeInlineAlertEditor()">Đóng</button>
        </div>
        <div style="display:flex;align-items:center;flex-wrap:wrap;gap:8px;margin-top:10px;">
          <label class="r35-label" for="r35-inline-alert-input" style="margin:0;">Ngưỡng mới (&ge; 0):</label>
          <input type="number" id="r35-inline-alert-input" class="r35-input" style="width:120px;min-height:36px;" min="0" step="1" value="${escapeHtml(ed.value)}" oninput="window.OmiHubWarehouseInventory.updateInlineAlertValue(this.value)" />
          <button type="button" id="r35-inline-alert-save" class="r35-btn r35-btn-sm r35-btn-primary" ${ed.saving ? 'disabled' : ''} onclick="window.OmiHubWarehouseInventory.saveInlineAlertThreshold()">${ed.saving ? 'Đang lưu...' : 'Lưu ngưỡng'}</button>
          <span style="font-size:11.5px;color:#7c2d12;">Nhập <code>0</code> để tắt cảnh báo sắp hết (vẫn báo đỏ khi hết hàng &le; 0).</span>
        </div>
        ${ed.error ? `<div id="r35-inline-alert-error" style="margin-top:8px;font-size:12px;color:#b91c1c;font-weight:600;">⚠️ ${escapeHtml(ed.error)} <button type="button" class="r35-btn r35-btn-sm" style="margin-left:6px;" onclick="window.OmiHubWarehouseInventory.reload()">Tải lại</button></div>` : ''}
        ${ed.notice ? `<div id="r35-inline-alert-notice" style="margin-top:8px;font-size:12px;color:#15803d;font-weight:600;">✅ ${escapeHtml(ed.notice)}</div>` : ''}
      </div>
    `;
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
        statusBadge = '<span class="r35-badge r35-badge-neutral">Đã ẩn</span>';
      } else if (p.availableStock <= 0) {
        statusBadge = '<span class="r35-badge r35-badge-missing">Hết hàng</span>';
      } else if (p.minStockAlert > 0 && p.availableStock <= p.minStockAlert) {
        statusBadge = '<span class="r35-badge r35-badge-warn">Sắp hết</span>';
      }

      const availColor =
        p.availableStock <= 0
          ? '#dc2626'
          : p.minStockAlert > 0 && p.availableStock <= p.minStockAlert
            ? '#d97706'
            : '#16a34a';

      const safeImg = p.imageUrl || '';
      const alertLabel =
        p.minStockAlert === 0
          ? '0 (tắt cảnh báo thấp)'
          : formatNum(p.minStockAlert);

      return `
        <tr data-sku="${escapeHtml(p.sku)}">
          <td><input type="checkbox" class="r35-row-select" data-sku="${escapeHtml(p.sku)}" ${state.selectedSkus.has(p.sku) ? 'checked' : ''} onchange="window.OmiHubWarehouseInventory.toggleSelect(this.getAttribute('data-sku'), this.checked)" /></td>
          <td>
            <div class="r35-prod-cell">
              <div class="r35-thumb-box">
                ${
                  safeImg
                    ? `<img class="r35-thumb-img" src="${escapeHtml(safeImg)}" alt="${escapeHtml(p.productName)}" loading="lazy" onerror="this.style.display='none';if(this.nextElementSibling)this.nextElementSibling.style.display='flex';" />`
                    : ''
                }
                <span class="r35-thumb-fallback" style="display:${safeImg ? 'none' : 'flex'};">Chưa có ảnh</span>
              </div>
              <div>
                <div style="font-weight:600;color:#0f172a;">
                  ${escapeHtml(p.productName)}
                  ${p.variantName ? `<span class="r35-badge" style="margin-left:6px;background:#e0f2fe;color:#0369a1;font-size:11px;">${escapeHtml(p.variantName)}</span>` : ''}
                </div>
                <div style="font-size:11.5px;color:#64748b;font-family:monospace;">SKU: ${escapeHtml(p.sku)} ${p.barcode ? `· Barcode: ${escapeHtml(p.barcode)}` : ''}</div>
                <div style="font-size:11px;color:#475569;margin-top:2px;">Ngưỡng cảnh báo: <strong>${escapeHtml(alertLabel)}</strong></div>
              </div>
            </div>
          </td>
          <td><span class="r35-badge" style="background:#f1f5f9;color:#334155;">${escapeHtml(p.shelfLocation || 'A-01')}</span></td>
          <td style="text-align:right;font-weight:600;" class="r35-num">${escapeHtml(formatVnd(p.sellingPrice))}</td>
          <td style="text-align:right;color:#64748b;" class="r35-num">${escapeHtml(formatVnd(p.costPrice))}</td>
          <td style="text-align:center;font-weight:600;" class="r35-num">${formatNum(p.stockQuantity)}</td>
          <td style="text-align:center;color:#d97706;" class="r35-num">${formatNum(p.reservedQuantity)}</td>
          <td style="text-align:center;font-weight:700;color:${availColor};" class="r35-num">${formatNum(p.availableStock)}</td>
          <td style="text-align:center;">${statusBadge}</td>
          <td style="text-align:right;">
            <div style="display:inline-flex;gap:4px;flex-wrap:wrap;justify-content:flex-end;">
              <button type="button" class="r35-btn r35-btn-sm" data-sku="${escapeHtml(p.sku)}" onclick="window.OmiHubWarehouseInventory.openInlineAlertEditor(this.getAttribute('data-sku'))" title="Chỉnh ngưỡng cảnh báo tồn thấp">Ngưỡng</button>
              <button type="button" class="r35-btn r35-btn-sm" data-sku="${escapeHtml(p.sku)}" onclick="window.OmiHubWarehouseInventory.openQuickEdit(this.getAttribute('data-sku'))">Sửa nhanh</button>
            </div>
          </td>
        </tr>
      `;
    }).join('');
  }

  function renderProductsWorkspace() {
    const counts = state.tabCounts;
    return `
      <div id="r35-products-workspace-panel">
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

        <div class="r35-toolbar" style="margin-top:12px;">
          <input type="text" id="r35-product-search" class="r35-input" style="flex:1;min-width:200px;" placeholder="🔍 Tìm theo tên sản phẩm, mã SKU, barcode..." value="${escapeHtml(state.search)}" oninput="window.OmiHubWarehouseInventory.onSearch(this.value)" onkeyup="if(event.key==='Enter') window.OmiHubWarehouseInventory.onSearch(this.value)" />
          <button type="button" class="r35-btn" onclick="window.OmiHubWarehouseInventory.onSearch(document.getElementById('r35-product-search').value)">Tìm kiếm</button>
          <select id="r35-category-filter" class="r35-select" onchange="window.OmiHubWarehouseInventory.setCategory(this.value)">
            ${renderCategoryOptions()}
          </select>
        </div>

        ${renderInlineAlertEditor()}

        <div class="r35-scroll-x" style="margin-top:12px;">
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
  }

  function getPoolDisplayName(poolId) {
    if (poolId === null || poolId === undefined || poolId === '') {
      return 'Kho chung (chưa phân bổ)';
    }
    const found = (state.pools.items || []).find(p => p.id === poolId);
    return found ? `${found.name}` : poolId;
  }

  function renderPoolOptions(selectedId) {
    const opts = [
      `<option value="" ${!selectedId ? 'selected' : ''}>Kho chung (chưa phân bổ)</option>`,
    ];
    for (const p of state.pools.items || []) {
      opts.push(
        `<option value="${escapeHtml(p.id)}" ${selectedId === p.id ? 'selected' : ''}>${escapeHtml(p.name)} (${escapeHtml(p.id.slice(0, 8))})</option>`
      );
    }
    return opts.join('');
  }

  function renderPoolsWorkspace() {
    const ps = state.pools;
    const xfer = ps.transfer;
    const alloc = ps.allocation;
    const skuOptions = (state.products || [])
      .map(
        p =>
          `<option value="${escapeHtml(p.sku)}" ${ps.selectedSku === p.sku ? 'selected' : ''}>${escapeHtml(p.sku)} — ${escapeHtml(p.productName)}</option>`
      )
      .join('');

    const poolCardsHtml =
      ps.items.length > 0
        ? `<div class="r35-pool-grid">
            ${ps.items
              .map(
                p => `
                  <div class="r35-pool-chip-card" data-pool-id="${escapeHtml(p.id)}">
                    <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;">
                      <strong style="color:#0f172a;font-size:13.5px;">${escapeHtml(p.name)}</strong>
                      <span class="r35-badge r35-badge-draft">${escapeHtml(p.activationState || 'DRAFT')}</span>
                    </div>
                    <div style="font-size:11px;color:#64748b;font-family:monospace;">ID: ${escapeHtml(p.id)}</div>
                  </div>
                `
              )
              .join('')}
          </div>`
        : `<div style="font-size:12.5px;color:#64748b;padding:10px 0;">Chưa có kho phụ nào được tạo (toàn bộ hàng hiện nằm tại Kho chung chưa phân bổ).</div>`;

    let allocPanelHtml = '';
    if (ps.allocLoading) {
      allocPanelHtml = `<div style="padding:14px;font-size:12.5px;color:#475569;">⏳ Đang tải chi tiết phân bổ kho của SKU <code>${escapeHtml(ps.selectedSku)}</code>...</div>`;
    } else if (ps.allocError) {
      allocPanelHtml = `<div style="padding:12px;margin-top:8px;border-radius:8px;background:#fef2f2;color:#991b1b;font-size:12.5px;font-weight:600;">⚠️ ${escapeHtml(ps.allocError)}</div>`;
    } else if (alloc) {
      const staleBanner =
        alloc.state === 'RECONCILIATION_REQUIRED'
          ? `<div style="padding:10px 12px;border-radius:8px;background:#fef3c7;border:1px solid #fcd34d;color:#92400e;font-size:12.5px;font-weight:700;margin-bottom:10px;">⚠️ RECONCILIATION_REQUIRED — Dữ liệu tồn vật lý / đang giữ / phân bổ đang lệch, cần đối soát trước khi sử dụng!</div>`
          : '';
      const allocRows = (alloc.allocations || []).length
        ? alloc.allocations
            .map(
              a => `
                <tr>
                  <td><strong>${escapeHtml(getPoolDisplayName(a.poolId))}</strong> <code style="font-size:11px;color:#64748b;">${escapeHtml(a.poolId)}</code></td>
                  <td style="text-align:right;font-weight:700;" class="r35-num">${formatNum(a.quantity)}</td>
                </tr>
              `
            )
            .join('')
        : `<tr><td colspan="2" style="text-align:center;color:#64748b;">Chưa phân bổ đơn vị nào vào kho phụ cho SKU này.</td></tr>`;

      allocPanelHtml = `
        <div id="r35-pool-allocation-detail" style="margin-top:12px;">
          ${staleBanner}
          <div class="r35-kpi-grid">
            <div class="r35-kpi-box">
              <div class="r35-kpi-label">Tồn vật lý</div>
              <div class="r35-kpi-val">${formatNum(alloc.physical)}</div>
            </div>
            <div class="r35-kpi-box">
              <div class="r35-kpi-label">Đang giữ đơn</div>
              <div class="r35-kpi-val" style="color:#d97706;">${formatNum(alloc.reserved)}</div>
            </div>
            <div class="r35-kpi-box">
              <div class="r35-kpi-label">Đã chia kho phụ</div>
              <div class="r35-kpi-val" style="color:#3730a3;">${formatNum(alloc.allocated)}</div>
            </div>
            <div class="r35-kpi-box">
              <div class="r35-kpi-label">Kho chung khả dụng</div>
              <div class="r35-kpi-val" style="color:#16a34a;">${alloc.unallocatedAvailable === null ? 'Cần đối soát' : formatNum(alloc.unallocatedAvailable)}</div>
            </div>
          </div>
          <div class="r35-scroll-x">
            <table class="r35-table" id="r35-pool-allocations-table">
              <thead>
                <tr>
                  <th>Kho phụ (NHÁP)</th>
                  <th style="text-align:right;">Số lượng đang phân bổ</th>
                </tr>
              </thead>
              <tbody>${allocRows}</tbody>
            </table>
          </div>
        </div>
      `;
    }

    const fromLabel = getPoolDisplayName(xfer.fromPoolId || null);
    const toLabel = getPoolDisplayName(xfer.toPoolId || null);

    return `
      <div id="r35-pools-workspace-panel" style="margin-top:14px;">
        <div class="r35-draft-banner">
          <div>
            <span class="r35-badge r35-badge-draft">NHÁP (DRAFT)</span>
            <strong style="margin-left:6px;">Cấu hình Kho phụ & Phân bổ tồn (Chưa kích hoạt trừ tồn đơn thật)</strong>
            <div style="margin-top:3px;font-size:12px;">
              Tồn vật lý gốc & tồn đang giữ đơn luôn ở bảng chuẩn. Phân bổ kho phụ dùng để kiểm tra thử & chuẩn bị trước cutover.
            </div>
          </div>
          <button type="button" class="r35-btn r35-btn-sm" onclick="window.OmiHubWarehouseInventory.loadPools()">🔄 Làm mới kho phụ</button>
        </div>

        ${ps.error ? `<div class="r35-inline-panel" style="background:#fef2f2;border-color:#fecaca;color:#991b1b;font-size:12.5px;font-weight:600;">⚠️ ${escapeHtml(ps.error)}</div>` : ''}

        <div class="r35-inline-panel">
          <div style="font-weight:700;color:#0f172a;font-size:13.5px;">1. Danh sách & Tạo kho phụ mới (Động)</div>
          <div class="r35-toolbar" style="margin-top:8px;margin-bottom:0;">
            <input type="text" id="r35-pool-new-name" class="r35-input" style="flex:1;min-width:200px;" placeholder="Nhập tên kho phụ (vd: Kho Phụ 1, Kho TikTok HCM...)" value="${escapeHtml(ps.newName)}" oninput="window.OmiHubWarehouseInventory.setPoolNewName(this.value)" />
            <button type="button" id="r35-btn-create-pool" class="r35-btn r35-btn-primary" ${ps.creating ? 'disabled' : ''} onclick="window.OmiHubWarehouseInventory.createPool()">${ps.creating ? 'Đang tạo...' : '+ Tạo kho phụ (Nháp)'}</button>
          </div>
          ${ps.formError ? `<div id="r35-pool-create-error" style="margin-top:8px;font-size:12px;color:#b91c1c;font-weight:600;">⚠️ ${escapeHtml(ps.formError)}</div>` : ''}
          ${ps.notice ? `<div id="r35-pool-create-notice" style="margin-top:8px;font-size:12px;color:#15803d;font-weight:600;">✅ ${escapeHtml(ps.notice)}</div>` : ''}
          ${poolCardsHtml}
          ${ps.nextCursor ? `<div style="margin-top:10px;"><button type="button" id="r35-btn-pools-more" class="r35-btn r35-btn-sm" onclick="window.OmiHubWarehouseInventory.loadMorePools()">Tải thêm kho phụ →</button></div>` : ''}
        </div>

        <div class="r35-inline-panel">
          <div style="font-weight:700;color:#0f172a;font-size:13.5px;">2. Soi phân bổ & Chuyển tồn giữa Kho chung / Kho phụ theo SKU (Nháp)</div>
          <div class="r35-toolbar" style="margin-top:8px;">
            <select id="r35-pool-sku-select" class="r35-select" style="max-width:min(300px,100%);" onchange="if(this.value) window.OmiHubWarehouseInventory.loadPoolAllocations(this.value)">
              <option value="">-- Chọn nhanh SKU trong trang hiện tại --</option>
              ${skuOptions}
            </select>
            <input type="text" id="r35-pool-sku-input" class="r35-input" list="r35-pool-sku-datalist" style="min-width:180px;flex:1;" placeholder="Hoặc nhập chính xác mã SKU..." value="${escapeHtml(ps.selectedSku)}" oninput="window.OmiHubWarehouseInventory.setPoolSelectedSku(this.value)" />
            <button type="button" id="r35-btn-load-alloc" class="r35-btn" onclick="window.OmiHubWarehouseInventory.loadPoolAllocations()">Xem phân bổ</button>
          </div>

          ${allocPanelHtml}

          <div id="r35-pool-transfer-box" style="margin-top:14px;padding-top:12px;border-top:1px solid #e2e8f0;">
            <div style="font-weight:700;font-size:12.5px;color:#334155;margin-bottom:8px;">Chuyển phân bổ tồn (Atomic Transfer — Nháp)</div>
            <div class="r35-grid-2">
              <div class="r35-form-group" style="margin-bottom:0;">
                <label class="r35-label" for="r35-transfer-from">Từ kho nguồn</label>
                <select id="r35-transfer-from" class="r35-select" onchange="window.OmiHubWarehouseInventory.updateTransferField('fromPoolId', this.value)">
                  ${renderPoolOptions(xfer.fromPoolId)}
                </select>
              </div>
              <div class="r35-form-group" style="margin-bottom:0;">
                <label class="r35-label" for="r35-transfer-to">Đến kho đích</label>
                <select id="r35-transfer-to" class="r35-select" onchange="window.OmiHubWarehouseInventory.updateTransferField('toPoolId', this.value)">
                  ${renderPoolOptions(xfer.toPoolId)}
                </select>
              </div>
            </div>
            <div class="r35-toolbar" style="margin-top:10px;margin-bottom:0;">
              <label class="r35-label" for="r35-transfer-qty" style="margin:0;">Số lượng chuyển:</label>
              <input type="number" id="r35-transfer-qty" class="r35-input" style="width:120px;min-height:36px;" min="1" step="1" value="${escapeHtml(xfer.quantity)}" oninput="window.OmiHubWarehouseInventory.updateTransferField('quantity', this.value)" />
              <label style="display:inline-flex;align-items:center;gap:6px;font-size:12.5px;color:#0f172a;cursor:pointer;">
                <input type="checkbox" id="r35-transfer-confirm" ${xfer.confirmed ? 'checked' : ''} onchange="window.OmiHubWarehouseInventory.updateTransferField('confirmed', this.checked)" />
                Xác nhận chuyển nháp: <strong>${escapeHtml(xfer.quantity || '0')}</strong> ${escapeHtml(ps.selectedSku || 'SKU')} (${escapeHtml(fromLabel)} → ${escapeHtml(toLabel)})
              </label>
              <button type="button" id="r35-btn-transfer-submit" class="r35-btn r35-btn-primary" ${xfer.submitting ? 'disabled' : ''} onclick="window.OmiHubWarehouseInventory.submitPoolTransfer()">${xfer.submitting ? 'Đang chuyển...' : 'Xác nhận chuyển tồn (Nháp)'}</button>
            </div>
            ${xfer.error ? `<div id="r35-pool-transfer-error" style="margin-top:8px;font-size:12px;color:#b91c1c;font-weight:600;">⚠️ ${escapeHtml(xfer.error)}</div>` : ''}
            ${xfer.notice ? `<div id="r35-pool-transfer-notice" style="margin-top:8px;font-size:12px;color:#15803d;font-weight:600;">✅ ${escapeHtml(xfer.notice)}</div>` : ''}
          </div>
        </div>
      </div>
    `;
  }

  function formatShopOptionLabel(s) {
    const ch = String(s.channel || '').toUpperCase();
    const nm = s.shop_name || s.name || s.shop_id || s.shopId || '';
    const sid = s.shop_id || s.shopId || '';
    return `[${ch}] ${nm} (${sid})`;
  }

  function findDuplicateComponentSkus(components) {
    const counts = new Map();
    for (const c of components || []) {
      const k = String(c.masterSku || '').trim();
      if (!k) continue;
      counts.set(k, (counts.get(k) || 0) + 1);
    }
    const dups = [];
    for (const [k, cnt] of counts.entries()) {
      if (cnt > 1) dups.push(k);
    }
    return dups;
  }

  function renderRecipesWorkspace() {
    const rc = state.recipes;
    const t = rc.target;
    const selectedShopKey = t.channel && t.shopId ? `${t.channel}::${t.shopId}` : '';

    const shopOpts = [
      `<option value="">-- Chọn gian hàng sàn --</option>`,
      ...(rc.shops || []).map(s => {
        const sid = s.shop_id || s.shopId || '';
        const ch = s.channel || '';
        const key = `${ch}::${sid}`;
        return `<option value="${escapeHtml(key)}" ${selectedShopKey === key ? 'selected' : ''}>${escapeHtml(formatShopOptionLabel(s))}</option>`;
      }),
    ].join('');

    const previewShopOpts = [
      `<option value="">-- Chọn shop xem theo kho (Nháp) --</option>`,
      ...(rc.shops || []).map(s => {
        const sid = s.shop_id || s.shopId || '';
        const ch = s.channel || '';
        const key = `${ch}::${sid}`;
        return `<option value="${escapeHtml(key)}" ${rc.previewShopKey === key ? 'selected' : ''}>${escapeHtml(formatShopOptionLabel(s))}</option>`;
      }),
    ].join('');

    const mappingQuickOpts = (rc.mappings || []).length
      ? `<select id="r35-recipe-mapping-select" class="r35-select" style="max-width:min(340px,100%);width:100%;" onchange="window.OmiHubWarehouseInventory.applyMappingQuickPick(this.value)">
          <option value="">-- Chọn nhanh mapping sẵn có (${rc.mappings.length}) --</option>
          ${rc.mappings
            .map(m => {
              const extVar = m.external_variant_id || m.variant_id || '';
              const val = JSON.stringify({
                channel: m.channel || '',
                shopId: m.shop_id || '',
                itemId: m.external_item_id || '',
                variantId: extVar,
              });
              const varHint = extVar ? `Var ${escapeHtml(extVar)}` : `SKU sàn ${escapeHtml(m.external_sku)} (cần nhập Variant ID)`;
              return `<option value="${escapeHtml(val)}">[${escapeHtml(m.channel)}] Item ${escapeHtml(m.external_item_id)} / ${varHint} → ${escapeHtml(m.master_sku)}</option>`;
            })
            .join('')}
        </select>`
      : '';

    const dupSkus = findDuplicateComponentSkus(rc.components);
    const componentRowsHtml = rc.components
      .map(
        (row, idx) => `
          <div class="r35-recipe-row" data-recipe-row="${idx}">
            <input type="text" class="r35-input r35-recipe-sku-input" list="r35-pool-sku-datalist" placeholder="Mã SKU vật lý (vd: K74)" value="${escapeHtml(row.masterSku)}" oninput="window.OmiHubWarehouseInventory.updateRecipeRow(${idx}, 'masterSku', this.value)" />
            <input type="number" class="r35-input r35-recipe-qty-input" min="1" step="1" placeholder="SL/bộ" value="${escapeHtml(row.quantity)}" oninput="window.OmiHubWarehouseInventory.updateRecipeRow(${idx}, 'quantity', this.value)" />
            <button type="button" class="r35-btn r35-btn-sm r35-btn-danger" ${rc.components.length <= 1 ? 'disabled' : ''} onclick="window.OmiHubWarehouseInventory.removeRecipeRow(${idx})">Xóa</button>
          </div>
        `
      )
      .join('');

    let previewHtml = '';
    if (rc.previewError) {
      previewHtml = `<div id="r35-recipe-preview-error" style="margin-top:8px;padding:10px;border-radius:8px;background:#fef2f2;color:#991b1b;font-size:12.5px;font-weight:600;">⚠️ ${escapeHtml(rc.previewError)}</div>`;
    } else if (rc.previewResult) {
      const pr = rc.previewResult;
      const canFulfill = pr.scope === 'TOTAL' ? pr.canFulfillFromTotal : pr.canFulfillInDraft;
      const compRows = (pr.components || [])
        .map(
          c => `
            <tr>
              <td><code>${escapeHtml(c.masterSku)}</code><div style="font-size:11px;color:#64748b;">${escapeHtml(c.productName || 'Chưa có trong kho')}</div></td>
              <td style="text-align:center;" class="r35-num">${formatNum(c.quantity)}</td>
              <td style="text-align:center;font-weight:700;" class="r35-num">${formatNum(c.requiredQuantity)}</td>
              <td style="text-align:center;" class="r35-num">${c.available === null || c.available === undefined ? '—' : formatNum(c.available)}</td>
              <td style="text-align:center;" class="r35-num">${c.sellableSets === null || c.sellableSets === undefined ? '—' : formatNum(c.sellableSets)}</td>
              <td style="text-align:center;"><span class="r35-badge ${c.state === 'READY' ? 'r35-badge-verified' : c.state === 'PENDING_MAPPING' ? 'r35-badge-pending' : 'r35-badge-reconcile'}">${escapeHtml(c.state)}</span></td>
            </tr>
          `
        )
        .join('');

      previewHtml = `
        <div id="r35-recipe-preview-result" class="r35-inline-panel" style="background:#ffffff;">
          <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;margin-bottom:8px;">
            <div>
              <strong>Kết quả kiểm tra máy chủ (${escapeHtml(pr.scope === 'POOL' ? 'POOL · NHÁP' : 'TOTAL · VẬT LÝ')})</strong>
              <span class="r35-badge ${pr.state === 'READY' ? 'r35-badge-verified' : pr.state === 'PENDING_MAPPING' ? 'r35-badge-pending' : 'r35-badge-reconcile'}" style="margin-left:6px;">${escapeHtml(pr.state)}</span>
            </div>
            <div style="font-size:12.5px;">
              Số bộ bán tối đa: <strong id="r35-recipe-sellable-sets" style="color:${canFulfill ? '#15803d' : '#b91c1c'};font-size:15px;">${pr.sellableSets === null || pr.sellableSets === undefined ? 'Chưa sẵn sàng' : formatNum(pr.sellableSets)}</strong>
              · Đáp ứng ${formatNum(pr.requestedSets)} bộ: <strong>${canFulfill ? 'ĐỦ TỒN' : 'CHƯA ĐỦ / CHỜ MAP'}</strong>
              ${pr.assignmentVersion !== null && pr.assignmentVersion !== undefined ? `· Assignment v${formatNum(pr.assignmentVersion)}` : ''}
            </div>
          </div>
          <div class="r35-scroll-x">
            <table class="r35-table" id="r35-recipe-picklist-table">
              <thead>
                <tr>
                  <th>SKU thành phần</th>
                  <th style="text-align:center;">SL / 1 bộ</th>
                  <th style="text-align:center;">Phiếu nhặt (${formatNum(pr.requestedSets)} bộ)</th>
                  <th style="text-align:center;">Khả dụng (server)</th>
                  <th style="text-align:center;">Số bộ tối đa</th>
                  <th style="text-align:center;">Trạng thái</th>
                </tr>
              </thead>
              <tbody>${compRows}</tbody>
            </table>
          </div>
        </div>
      `;
    }

    const cs = rc.copySource;
    const copyShopKey = cs.channel && cs.shopId ? `${cs.channel}::${cs.shopId}` : '';
    const copyShopOpts = [
      `<option value="">-- Chọn shop nguồn cần chép --</option>`,
      ...(rc.shops || []).map(s => {
        const sid = s.shop_id || s.shopId || '';
        const ch = s.channel || '';
        const key = `${ch}::${sid}`;
        return `<option value="${escapeHtml(key)}" ${copyShopKey === key ? 'selected' : ''}>${escapeHtml(formatShopOptionLabel(s))}</option>`;
      }),
    ].join('');

    return `
      <div id="r35-recipes-workspace-panel" style="margin-top:14px;">
        <div class="r35-draft-banner">
          <div>
            <span class="r35-badge r35-badge-draft">NHÁP (DRAFT)</span>
            <strong style="margin-left:6px;">Công thức Biến thể & Combo đa SKU (Không tạo SKU combo ảo)</strong>
            <div style="margin-top:3px;font-size:12px;">
              Mỗi biến thể sàn liên kết 1..50 SKU vật lý có sẵn. Tồn bán tối đa & phiếu nhặt hàng được tính trực tiếp từ Core API.
            </div>
          </div>
          <button type="button" class="r35-btn r35-btn-sm" onclick="window.OmiHubWarehouseInventory.toggleRecipeCopyPanel()">📋 Sao chép công thức</button>
        </div>

        <div class="r35-inline-panel">
          <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;">
            <strong style="font-size:13.5px;color:#0f172a;">1. Biến thể gian hàng đích & Phiên bản</strong>
            <span id="r35-recipe-version-badge" class="r35-badge ${rc.loadedRecipe ? 'r35-badge-draft' : 'r35-badge-pending'}">${escapeHtml(rc.stateLabel)} (expectedVersion: ${formatNum(rc.expectedVersion)})</span>
          </div>
          ${rc.shopsError ? `<div style="margin-top:8px;font-size:12px;color:#b91c1c;">⚠️ ${escapeHtml(rc.shopsError)}</div>` : ''}
          <div class="r35-toolbar" style="margin-top:10px;">
            <select id="r35-recipe-shop-select" class="r35-select" style="min-width:240px;flex:1;" onchange="window.OmiHubWarehouseInventory.selectRecipeShopKey(this.value)">
              ${shopOpts}
            </select>
            ${mappingQuickOpts}
          </div>
          <div class="r35-grid-2">
            <div class="r35-form-group" style="margin-bottom:0;">
              <label class="r35-label" for="r35-recipe-channel">Sàn (Channel)</label>
              <input type="text" id="r35-recipe-channel" class="r35-input" placeholder="shopee | lazada | tiktok" value="${escapeHtml(t.channel)}" oninput="window.OmiHubWarehouseInventory.setRecipeTargetField('channel', this.value)" />
            </div>
            <div class="r35-form-group" style="margin-bottom:0;">
              <label class="r35-label" for="r35-recipe-shop-id">Shop ID chuẩn</label>
              <input type="text" id="r35-recipe-shop-id" class="r35-input" placeholder="100001" value="${escapeHtml(t.shopId)}" oninput="window.OmiHubWarehouseInventory.setRecipeTargetField('shopId', this.value)" />
            </div>
            <div class="r35-form-group" style="margin-bottom:0;">
              <label class="r35-label" for="r35-recipe-item-id">Item ID sàn *</label>
              <input type="text" id="r35-recipe-item-id" class="r35-input" placeholder="vd: ITEM-001" value="${escapeHtml(t.itemId)}" oninput="window.OmiHubWarehouseInventory.setRecipeTargetField('itemId', this.value)" />
            </div>
            <div class="r35-form-group" style="margin-bottom:0;">
              <label class="r35-label" for="r35-recipe-variant-id">Variant ID sàn *</label>
              <input type="text" id="r35-recipe-variant-id" class="r35-input" placeholder="vd: VAR-01 hoặc default" value="${escapeHtml(t.variantId)}" oninput="window.OmiHubWarehouseInventory.setRecipeTargetField('variantId', this.value)" />
            </div>
          </div>
          <div style="margin-top:10px;display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
            <button type="button" id="r35-btn-recipe-load" class="r35-btn" ${rc.recipeLoading ? 'disabled' : ''} onclick="window.OmiHubWarehouseInventory.loadRecipe()">${rc.recipeLoading ? 'Đang tải...' : '🔍 Tải công thức hiện tại'}</button>
            ${rc.recipeError ? `<span id="r35-recipe-load-error" style="font-size:12px;color:#b91c1c;font-weight:600;">⚠️ ${escapeHtml(rc.recipeError)}</span>` : ''}
          </div>
        </div>

        ${
          cs.open
            ? `
            <div id="r35-recipe-copy-panel" class="r35-inline-panel" style="background:#f8fafc;border-color:#93c5fd;">
              <div style="font-weight:700;font-size:13px;color:#1e40af;margin-bottom:8px;">📋 Nạp bản sao công thức từ biến thể khác (Chỉ đưa vào trình soạn thảo — chưa ghi vào shop)</div>
              <div class="r35-toolbar">
                <select id="r35-copy-shop-select" class="r35-select" style="min-width:220px;flex:1;" onchange="window.OmiHubWarehouseInventory.selectCopySourceShopKey(this.value)">
                  ${copyShopOpts}
                </select>
                <input type="text" id="r35-copy-item-id" class="r35-input" placeholder="Item ID nguồn" value="${escapeHtml(cs.itemId)}" oninput="window.OmiHubWarehouseInventory.setCopySourceField('itemId', this.value)" />
                <input type="text" id="r35-copy-variant-id" class="r35-input" placeholder="Variant ID nguồn" value="${escapeHtml(cs.variantId)}" oninput="window.OmiHubWarehouseInventory.setCopySourceField('variantId', this.value)" />
                <button type="button" id="r35-btn-copy-load" class="r35-btn r35-btn-primary" ${cs.loading ? 'disabled' : ''} onclick="window.OmiHubWarehouseInventory.copyRecipeFrom()">${cs.loading ? 'Đang chép...' : 'Nạp bản sao vào editor'}</button>
              </div>
              ${cs.error ? `<div style="font-size:12px;color:#b91c1c;font-weight:600;">⚠️ ${escapeHtml(cs.error)}</div>` : ''}
            </div>
            `
            : ''
        }

        <div class="r35-inline-panel">
          <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;margin-bottom:8px;">
            <strong style="font-size:13.5px;color:#0f172a;">2. Thành phần SKU vật lý trong 1 đơn vị bán</strong>
            <button type="button" id="r35-btn-recipe-add-row" class="r35-btn r35-btn-sm" onclick="window.OmiHubWarehouseInventory.addRecipeRow()">+ Thêm SKU thành phần</button>
          </div>
          ${componentRowsHtml}
          ${dupSkus.length ? `<div id="r35-recipe-dup-warn" style="font-size:12px;color:#b45309;font-weight:600;margin-top:4px;">⚠️ SKU trùng lặp (${escapeHtml(dupSkus.join(', '))}): máy chủ sẽ tự động cộng gộp số lượng khi xem trước/lưu.</div>` : ''}

          <div style="margin-top:12px;padding-top:12px;border-top:1px solid #e2e8f0;">
            <div style="font-weight:700;font-size:12.5px;color:#334155;margin-bottom:8px;">3. Kiểm tra tồn khả dụng & Danh sách nhặt hàng (Số liệu từ Core API)</div>
            <div class="r35-toolbar" style="margin-bottom:0;">
              <select id="r35-recipe-preview-scope" class="r35-select" onchange="window.OmiHubWarehouseInventory.setRecipePreviewField('previewScope', this.value)">
                <option value="TOTAL" ${rc.previewScope === 'TOTAL' ? 'selected' : ''}>Tổng tồn kho vật lý (TOTAL)</option>
                <option value="POOL" ${rc.previewScope === 'POOL' ? 'selected' : ''}>Theo kho phụ cụ thể (POOL · NHÁP)</option>
                <option value="SHOP" ${rc.previewScope === 'SHOP' ? 'selected' : ''}>Theo kho của shop (SHOP · NHÁP)</option>
              </select>
              ${
                rc.previewScope === 'POOL'
                  ? `<select id="r35-recipe-preview-pool" class="r35-select" onchange="window.OmiHubWarehouseInventory.setRecipePreviewField('previewPoolId', this.value)">${renderPoolOptions(rc.previewPoolId)}</select>`
                  : rc.previewScope === 'SHOP'
                    ? `<select id="r35-recipe-preview-shop" class="r35-select" onchange="window.OmiHubWarehouseInventory.setRecipePreviewField('previewShopKey', this.value)">${previewShopOpts}</select>`
                    : ''
              }
              <label class="r35-label" for="r35-recipe-requested-sets" style="margin:0;">Số bộ thử nhặt:</label>
              <input type="number" id="r35-recipe-requested-sets" class="r35-input" style="width:90px;min-height:36px;" min="1" step="1" value="${escapeHtml(rc.requestedSets)}" oninput="window.OmiHubWarehouseInventory.setRecipePreviewField('requestedSets', this.value)" />
              <button type="button" id="r35-btn-recipe-preview" class="r35-btn" ${rc.previewLoading ? 'disabled' : ''} onclick="window.OmiHubWarehouseInventory.previewRecipe()">${rc.previewLoading ? 'Đang kiểm tra...' : '👁️ Xem trước từ máy chủ'}</button>
              <button type="button" id="r35-btn-recipe-save" class="r35-btn r35-btn-primary" ${rc.saving ? 'disabled' : ''} onclick="window.OmiHubWarehouseInventory.saveRecipe()">${rc.saving ? 'Đang lưu...' : '💾 Lưu công thức (Nháp)'}</button>
            </div>
            ${rc.saveError ? `<div id="r35-recipe-save-error" style="margin-top:8px;font-size:12px;color:#b91c1c;font-weight:600;">⚠️ ${escapeHtml(rc.saveError)} <button type="button" class="r35-btn r35-btn-sm" style="margin-left:6px;" onclick="window.OmiHubWarehouseInventory.loadRecipe()">Tải lại</button></div>` : ''}
            ${rc.saveNotice ? `<div id="r35-recipe-save-notice" style="margin-top:8px;font-size:12px;color:#15803d;font-weight:600;">✅ ${escapeHtml(rc.saveNotice)}</div>` : ''}
            ${previewHtml}
          </div>
        </div>
      </div>
    `;
  }

  function renderAlertsWorkspace() {
    const al = state.alerts;
    const rowsHtml = al.loading && al.items.length === 0
      ? `<tr><td colspan="7" style="text-align:center;padding:30px;color:#64748b;">⏳ Đang quét cảnh báo tồn thấp từ Core API...</td></tr>`
      : al.items.length === 0
        ? `<tr><td colspan="7" style="text-align:center;padding:28px;color:#475569;">${
            al.nextCursor
              ? 'Trang quét vừa rồi không có SKU cần cảnh báo — bấm <strong>"Tải thêm trang tiếp theo"</strong> để quét lô tiếp theo.'
              : 'Không có SKU nào dưới ngưỡng hoặc hết hàng trong kho.'
          }</td></tr>`
        : al.items
            .map(item => {
              const badgeCls =
                item.state === 'OUT_OF_STOCK'
                  ? 'r35-badge-missing'
                  : item.state === 'LOW_STOCK'
                    ? 'r35-badge-low'
                    : 'r35-badge-reconcile';
              const badgeText =
                item.state === 'OUT_OF_STOCK'
                  ? 'Hết hàng (OUT_OF_STOCK)'
                  : item.state === 'LOW_STOCK'
                    ? 'Sắp hết (LOW_STOCK)'
                    : 'Cần đối soát (RECONCILIATION_REQUIRED)';
              const isEditing = al.editingSku === item.masterSku;

              return `
                <tr data-alert-sku="${escapeHtml(item.masterSku)}">
                  <td><code>${escapeHtml(item.masterSku)}</code><div style="font-size:11.5px;color:#334155;font-weight:600;">${escapeHtml(item.productName || item.masterSku)}</div></td>
                  <td style="text-align:center;" class="r35-num">${formatNum(item.physical)}</td>
                  <td style="text-align:center;color:#d97706;" class="r35-num">${formatNum(item.reserved)}</td>
                  <td style="text-align:center;font-weight:700;" class="r35-num">${item.available === null || item.available === undefined ? 'Cần đối soát' : formatNum(item.available)}</td>
                  <td style="text-align:center;" class="r35-num">
                    ${
                      isEditing
                        ? `<input type="number" id="r35-alert-row-input" class="r35-input" style="width:88px;min-height:34px;" min="0" step="1" value="${escapeHtml(al.editValue)}" oninput="window.OmiHubWarehouseInventory.updateAlertTabEditValue(this.value)" />`
                        : `<strong>${item.threshold === 0 ? '0 (tắt cảnh báo thấp)' : formatNum(item.threshold)}</strong>`
                    }
                  </td>
                  <td style="text-align:center;"><span class="r35-badge ${badgeCls}">${escapeHtml(badgeText)}</span></td>
                  <td style="text-align:right;">
                    ${
                      isEditing
                        ? `<div style="display:inline-flex;gap:4px;"><button type="button" class="r35-btn r35-btn-sm r35-btn-primary" ${al.savingSku === item.masterSku ? 'disabled' : ''} data-sku="${escapeHtml(item.masterSku)}" onclick="window.OmiHubWarehouseInventory.saveAlertTabThreshold(this.getAttribute('data-sku'))">Lưu</button><button type="button" class="r35-btn r35-btn-sm" onclick="window.OmiHubWarehouseInventory.cancelAlertTabEdit()">Hủy</button></div>`
                        : `<button type="button" class="r35-btn r35-btn-sm" data-sku="${escapeHtml(item.masterSku)}" data-threshold="${escapeHtml(String(item.threshold))}" onclick="window.OmiHubWarehouseInventory.startAlertTabEdit(this.getAttribute('data-sku'), Number(this.getAttribute('data-threshold')))">Sửa ngưỡng</button>`
                    }
                  </td>
                </tr>
              `;
            })
            .join('');

    return `
      <div id="r35-alerts-workspace-panel" style="margin-top:14px;">
        <div class="r35-inline-panel" style="margin-top:0;background:#fff7ed;border-color:#fed7aa;">
          <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;">
            <div>
              <strong style="color:#9a3412;">🔔 Cảnh báo tồn kho thấp theo Tổng kho (TOTAL)</strong>
              <div style="font-size:12px;color:#7c2d12;margin-top:2px;">
                Quét theo trang có giới hạn (không polling nền). Ngưỡng <code>0</code> tắt cảnh báo sắp hết nhưng vẫn cảnh báo đỏ khi hết hàng (<code>available = 0</code>).
              </div>
            </div>
            <button type="button" id="r35-btn-alerts-refresh" class="r35-btn r35-btn-sm" onclick="window.OmiHubWarehouseInventory.loadStockAlerts()">🔄 Quét lại từ đầu</button>
          </div>
        </div>

        ${al.error ? `<div id="r35-alerts-error" class="r35-inline-panel" style="background:#fef2f2;border-color:#fecaca;color:#991b1b;font-size:12.5px;font-weight:600;">⚠️ ${escapeHtml(al.error)}</div>` : ''}
        ${al.opError ? `<div id="r35-alerts-op-error" class="r35-inline-panel" style="background:#fef2f2;border-color:#fecaca;color:#991b1b;font-size:12.5px;font-weight:600;">⚠️ ${escapeHtml(al.opError)}</div>` : ''}
        ${al.notice ? `<div id="r35-alerts-notice" class="r35-inline-panel" style="background:#ecfdf5;border-color:#a7f3d0;color:#15803d;font-size:12.5px;font-weight:600;">✅ ${escapeHtml(al.notice)}</div>` : ''}

        <div class="r35-scroll-x" style="margin-top:12px;">
          <table class="r35-table" id="r35-stock-alerts-table">
            <thead>
              <tr>
                <th>SKU / Tên sản phẩm</th>
                <th style="text-align:center;">Vật lý</th>
                <th style="text-align:center;">Đang giữ</th>
                <th style="text-align:center;">Khả dụng</th>
                <th style="text-align:center;">Ngưỡng</th>
                <th style="text-align:center;">Trạng thái</th>
                <th style="text-align:right;">Thao tác</th>
              </tr>
            </thead>
            <tbody>${rowsHtml}</tbody>
          </table>
        </div>

        <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;margin-top:12px;font-size:12.5px;color:#475569;">
          <div>Đã quét: <strong id="r35-alerts-scanned-count">${formatNum(al.scanned)}</strong> SKU · Đang hiển thị <strong>${formatNum(al.items.length)}</strong> cảnh báo</div>
          <div>
            ${
              al.nextCursor
                ? `<button type="button" id="r35-btn-alerts-more" class="r35-btn r35-btn-sm r35-btn-primary" ${al.loading ? 'disabled' : ''} onclick="window.OmiHubWarehouseInventory.loadMoreStockAlerts()">${al.loading ? 'Đang tải...' : 'Tải thêm trang tiếp theo →'}</button>`
                : '<span style="font-size:12px;color:#64748b;">Đã quét hết danh sách SKU.</span>'
            }
          </div>
        </div>
      </div>
    `;
  }

  function renderView() {
    const root = ensureRootContainer();
    if (!root) return;
    ensureModals();

    const activeEl = document.activeElement;
    const preserveFocusId = activeEl && activeEl.id ? activeEl.id : null;
    const selStart = preserveFocusId && typeof activeEl.selectionStart === 'number' ? activeEl.selectionStart : null;
    const selEnd = preserveFocusId && typeof activeEl.selectionEnd === 'number' ? activeEl.selectionEnd : null;

    const ws = state.workspace || 'products';
    let bodyHtml = '';
    if (ws === 'pools') bodyHtml = renderPoolsWorkspace();
    else if (ws === 'recipes') bodyHtml = renderRecipesWorkspace();
    else if (ws === 'alerts') bodyHtml = renderAlertsWorkspace();
    else bodyHtml = renderProductsWorkspace();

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

        <div class="r35-workspace-tabs" role="tablist" aria-label="Chế độ quản lý kho">
          <button type="button" id="r35-ws-products" class="r35-workspace-tab ${ws === 'products' ? 'active' : ''}" onclick="window.OmiHubWarehouseInventory.setWorkspace('products')">📦 Kho vật lý</button>
          <button type="button" id="r35-ws-pools" class="r35-workspace-tab ${ws === 'pools' ? 'active' : ''}" onclick="window.OmiHubWarehouseInventory.setWorkspace('pools')">🏬 Kho phụ & Phân bổ (Nháp)</button>
          <button type="button" id="r35-ws-recipes" class="r35-workspace-tab ${ws === 'recipes' ? 'active' : ''}" onclick="window.OmiHubWarehouseInventory.setWorkspace('recipes')">🧩 Công thức SKU / Combo (Nháp)</button>
          <button type="button" id="r35-ws-alerts" class="r35-workspace-tab ${ws === 'alerts' ? 'active' : ''}" onclick="window.OmiHubWarehouseInventory.setWorkspace('alerts')">🔔 Cảnh báo tồn thấp</button>
        </div>

        ${renderSkuDatalist()}
        ${bodyHtml}
      </div>
    `;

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
        if (state.inlineAlertEdit && state.inlineAlertEdit.sku) {
          const refreshedProd = state.products.find(x => x.sku === state.inlineAlertEdit.sku);
          if (refreshedProd) {
            const nextThresh = toFiniteNumber(refreshedProd.minStockAlert, 0);
            state.inlineAlertEdit.available = refreshedProd.availableStock;
            state.inlineAlertEdit.expectedThreshold = nextThresh;
            state.inlineAlertEdit.value = String(nextThresh);
            state.inlineAlertEdit.error = null;
          }
        }
        if (!state.pools.selectedSku && state.products[0]) {
          state.pools.selectedSku = state.products[0].sku;
        }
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

  async function fetchStockAlertsPage(afterCursor) {
    const al = state.alerts;
    if (al.loading) return;
    al.loading = true;
    al.error = null;
    if (!afterCursor) {
      al.items = [];
      al.scanned = 0;
      al.nextCursor = null;
      al.opError = null;
      al.notice = null;
      al.editingSku = null;
    }
    renderView();
    try {
      const qs = afterCursor
        ? `?limit=50&after=${encodeURIComponent(afterCursor)}`
        : '?limit=50';
      const res = await apiRequest('GET', `/api/v1/inventory/stock-alerts${qs}`);
      if (res && res.ok) {
        const d = unwrapData(res) || {};
        const incoming = Array.isArray(d.items) ? d.items : [];
        const seen = new Set(al.items.map(x => x.masterSku));
        for (const item of incoming) {
          if (item && item.masterSku && !seen.has(item.masterSku)) {
            seen.add(item.masterSku);
            al.items.push(item);
          }
        }
        al.scanned += toFiniteNumber(d.scanned, 0);
        al.nextCursor = d.nextCursor || null;
        al.loaded = true;
      } else {
        al.error = extractErrorInfo(res, 'Không tải được danh sách cảnh báo tồn thấp.').message;
      }
    } catch (err) {
      al.error = (err && err.message) || 'Lỗi kết nối khi tải cảnh báo tồn thấp.';
    } finally {
      al.loading = false;
      renderView();
    }
  }

  function resetRecipeTargetDraft() {
    const rc = state.recipes;
    rc.loadedRecipe = null;
    rc.expectedVersion = 0;
    rc.stateLabel = 'PENDING_MAPPING';
    rc.recipeError = null;
    rc.saveError = null;
    rc.saveNotice = null;
    rc.opId = makeOperationId('recipe_save');
  }

  async function submitThresholdUpdate(masterSku, rawVal, expectedThreshold) {
    const sku = String(masterSku || '').trim();
    const rawStr = typeof rawVal === 'number'
      ? (Number.isSafeInteger(rawVal) ? String(rawVal) : '')
      : (typeof rawVal === 'string' ? rawVal.trim() : '');
    if (!sku || !/^\d+$/.test(rawStr)) {
      return { ok: false, error: 'Ngưỡng cảnh báo phải là số nguyên không âm (>= 0).' };
    }
    const parsed = Number(rawStr);
    if (!Number.isSafeInteger(parsed) || parsed < 0) {
      return { ok: false, error: 'Ngưỡng cảnh báo phải là số nguyên không âm (>= 0).' };
    }
    const res = await apiRequest('PUT', '/api/v1/inventory/stock-alerts', {
      body: {
        masterSku: sku,
        threshold: parsed,
        expectedThreshold: toFiniteNumber(expectedThreshold, 0),
      },
    });
    if (res && res.ok) {
      const d = unwrapData(res) || {};
      const prod = state.products.find(x => x.sku === sku);
      if (prod) {
        prod.minStockAlert = toFiniteNumber(d.threshold, parsed);
        prod.min_stock_alert = prod.minStockAlert;
      }
      return { ok: true, data: d };
    }
    return { ok: false, error: extractErrorInfo(res, 'Không lưu được ngưỡng cảnh báo.').message };
  }

  async function fetchPoolsPage(afterCursor) {
    const ps = state.pools;
    if (ps.loading) return;
    ps.loading = true;
    ps.error = null;
    if (!afterCursor) {
      ps.items = [];
      ps.nextCursor = null;
    }
    renderView();
    try {
      const qs = afterCursor
        ? `?limit=50&after=${encodeURIComponent(afterCursor)}`
        : '?limit=50';
      const res = await apiRequest('GET', `/api/v1/inventory/pools${qs}`);
      if (res && res.ok) {
        const d = unwrapData(res) || {};
        const incoming = Array.isArray(d.items) ? d.items : [];
        const byId = new Map(ps.items.map(x => [x.id, x]));
        for (const p of incoming) {
          if (p && p.id) byId.set(p.id, p);
        }
        ps.items = Array.from(byId.values());
        ps.nextCursor = d.nextCursor || null;
        ps.loaded = true;
        state.shopPools.pools = ps.items.slice();
      } else {
        ps.error = extractErrorInfo(res, 'Không tải được danh sách kho phụ.').message;
      }
    } catch (err) {
      ps.error = (err && err.message) || 'Lỗi kết nối khi tải kho phụ.';
    } finally {
      ps.loading = false;
      renderView();
    }
  }

  async function fetchPoolAllocations(skuOverride) {
    const ps = state.pools;
    const prevSku = String(ps.selectedSku || '').trim();
    const inputEl = typeof document.getElementById === 'function' ? document.getElementById('r35-pool-sku-input') : null;
    const rawSku = skuOverride !== undefined
      ? skuOverride
      : (inputEl && inputEl.value !== undefined ? inputEl.value : ps.selectedSku);
    const sku = String(rawSku || '').trim();
    if (sku !== prevSku) {
      ps.transfer.opId = makeOperationId('pool_xfer');
      ps.transfer.error = null;
      ps.transfer.notice = null;
    }
    ps.selectedSku = sku;
    if (!sku) {
      ps.allocError = 'Vui lòng chọn hoặc nhập chính xác mã SKU.';
      renderView();
      return;
    }
    ps.allocLoading = true;
    ps.allocError = null;
    renderView();
    try {
      const res = await apiRequest(
        'GET',
        `/api/v1/inventory/pool-allocations?masterSku=${encodeURIComponent(sku)}`
      );
      if (res && res.ok) {
        ps.allocation = unwrapData(res);
      } else {
        ps.allocation = null;
        ps.allocError = extractErrorInfo(res, 'Không đọc được phân bổ kho của SKU này.').message;
      }
    } catch (err) {
      ps.allocation = null;
      ps.allocError = (err && err.message) || 'Lỗi kết nối khi tải phân bổ kho.';
    } finally {
      ps.allocLoading = false;
      renderView();
    }
  }

  async function ensureRecipeShopsAndPools() {
    const rc = state.recipes;
    if (!state.pools.loaded && !state.pools.loading) {
      await fetchPoolsPage(null);
    }
    if (!rc.shopsLoaded && !rc.shopsLoading) {
      rc.shopsLoading = true;
      rc.shopsError = null;
      try {
        const res = await apiRequest('GET', '/api/v1/shops');
        if (res && res.ok) {
          const d = unwrapData(res);
          rc.shops = Array.isArray(d) ? d : Array.isArray(d?.items) ? d.items : [];
          rc.shopsLoaded = true;
          if (!rc.target.channel && !rc.target.shopId && rc.shops[0]) {
            rc.target.channel = rc.shops[0].channel || '';
            rc.target.shopId = rc.shops[0].shop_id || rc.shops[0].shopId || '';
          }
          if (!rc.previewShopKey && rc.shops[0]) {
            rc.previewShopKey = `${rc.shops[0].channel || ''}::${rc.shops[0].shop_id || rc.shops[0].shopId || ''}`;
          }
        } else {
          rc.shopsError = extractErrorInfo(res, 'Không tải được danh sách shop.').message;
        }
      } catch (err) {
        rc.shopsError = (err && err.message) || 'Lỗi kết nối khi tải danh sách shop.';
      } finally {
        rc.shopsLoading = false;
      }
    }
    if (!rc.mappingsLoaded) {
      try {
        const res = await apiRequest('GET', '/api/v1/inventory/mappings?limit=50');
        if (res && res.ok) {
          const d = unwrapData(res) || {};
          rc.mappings = Array.isArray(d.mappings) ? d.mappings : [];
          rc.mappingsLoaded = true;
        }
      } catch (_) {}
    }
    renderView();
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
        slot.textContent = 'Kho (Nháp): Chưa đọc được';
        slot.style.color = '#b91c1c';
        return;
      }
      const asg = rec.assignment;
      if (asg && asg.poolId) {
        const nm = poolNameMap.get(asg.poolId) || asg.poolId;
        slot.textContent = `Kho (Nháp): ${nm} (v${asg.version})`;
        slot.style.color = '#3730a3';
      } else {
        slot.textContent = asg ? `Kho (Nháp): Kho chung (v${asg.version})` : 'Kho (Nháp): Kho chung';
        slot.style.color = '#475569';
      }
    });
  }

  function renderShopPoolCard() {
    if (typeof document === 'undefined') return;
    const shopView = document.getElementById('view-shop-list');
    if (!shopView) return;
    let card = document.getElementById('shv-shop-pool-assignment-card');
    if (!card) {
      card = document.createElement('div');
      card.id = 'shv-shop-pool-assignment-card';
      card.className = 'r35-card r35-shop-pool-card';
      shopView.appendChild(card);
    }

    const sp = state.shopPools;
    const poolMap = new Map((sp.pools || []).map(p => [p.id, p.name]));

    const rowsHtml = sp.loading && (!sp.shops || sp.shops.length === 0)
      ? `<div style="font-size:12.5px;color:#64748b;">⏳ Đang tải cấu hình kho sử dụng (Nháp) cho các gian hàng...</div>`
      : (sp.shops || []).length === 0
        ? `<div style="font-size:12.5px;color:#64748b;">Chưa có gian hàng nào để gán kho sử dụng.</div>`
        : sp.shops
            .map(s => {
              const ch = String(s.channel || '').trim();
              const sid = String(s.shop_id || s.shopId || '').trim();
              if (!ch || !sid) return '';
              const key = `${ch}::${sid}`;
              const rec = sp.assignments[key] || {};
              const savedPoolId = rec.assignment && rec.assignment.poolId ? rec.assignment.poolId : '';
              const savedVer = rec.assignment ? toFiniteNumber(rec.assignment.version, 0) : 0;
              const draftPoolId = sp.draftSelections[key] !== undefined ? sp.draftSelections[key] : savedPoolId;
              const isDirty = draftPoolId !== savedPoolId;
              const poolOptions = [
                `<option value="" ${!draftPoolId ? 'selected' : ''}>Kho chung (chưa phân bổ)</option>`,
                ...(sp.pools || []).map(
                  p => `<option value="${escapeHtml(p.id)}" ${draftPoolId === p.id ? 'selected' : ''}>${escapeHtml(p.name)}</option>`
                ),
              ].join('');
              const savedName = savedPoolId ? poolMap.get(savedPoolId) || savedPoolId : 'Kho chung (chưa phân bổ)';
              const targetName = draftPoolId ? poolMap.get(draftPoolId) || draftPoolId : 'Kho chung (chưa phân bổ)';
              const isSaving = sp.savingKey === key;

              return `
                <div class="r35-shop-pool-row" data-shop-pool-key="${escapeHtml(key)}">
                  <div style="min-width:220px;">
                    <div style="font-weight:700;color:#0f172a;font-size:13px;">[${escapeHtml(ch.toUpperCase())}] ${escapeHtml(s.shop_name || s.name || sid)}</div>
                    <div style="font-size:11.5px;color:#64748b;">Shop ID: <code>${escapeHtml(sid)}</code> · Hiện tại: <strong>${escapeHtml(savedName)}</strong> (v${formatNum(savedVer)})</div>
                    ${rec.error ? `<div style="font-size:11.5px;color:#b91c1c;margin-top:2px;">⚠️ ${escapeHtml(rec.error)}</div>` : ''}
                  </div>
                  <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                    <label class="r35-label" style="margin:0;">Kho sử dụng (Nháp):</label>
                    <select class="r35-select shv-shop-pool-select" style="min-height:36px;" data-channel="${escapeHtml(ch)}" data-shopid="${escapeHtml(sid)}" onchange="window.OmiHubWarehouseInventory.stageShopPoolChange(this.getAttribute('data-channel'), this.getAttribute('data-shopid'), this.value)">
                      ${poolOptions}
                    </select>
                  </div>
                  ${
                    isDirty
                      ? `<div class="shv-shop-pool-confirm-bar" style="width:100%;padding:8px 10px;border-radius:8px;background:#fffbeb;border:1px solid #fde68a;font-size:12px;color:#92400e;display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;">
                          <span>⚠️ <strong>Cảnh báo:</strong> Đổi kho sang <strong>${escapeHtml(targetName)}</strong> (Nháp) không làm thay đổi lịch sử đơn hàng cũ.</span>
                          <span style="display:inline-flex;gap:6px;">
                            <button type="button" class="r35-btn r35-btn-sm r35-btn-primary" ${isSaving ? 'disabled' : ''} data-channel="${escapeHtml(ch)}" data-shopid="${escapeHtml(sid)}" onclick="window.OmiHubWarehouseInventory.confirmShopPoolAssignment(this.getAttribute('data-channel'), this.getAttribute('data-shopid'))">${isSaving ? 'Đang lưu...' : 'Xác nhận gán kho'}</button>
                            <button type="button" class="r35-btn r35-btn-sm" data-channel="${escapeHtml(ch)}" data-shopid="${escapeHtml(sid)}" onclick="window.OmiHubWarehouseInventory.cancelShopPoolChange(this.getAttribute('data-channel'), this.getAttribute('data-shopid'))">Hủy</button>
                          </span>
                        </div>`
                      : ''
                  }
                </div>
              `;
            })
            .join('');

    card.innerHTML = `
      <div class="r35-header-bar" style="margin-bottom:8px;">
        <div>
          <strong style="font-size:14.5px;color:#0f172a;">🏬 Gán Kho Sử Dụng Theo Gian Hàng (Nháp / DRAFT)</strong>
          <div style="font-size:12px;color:#64748b;">Mỗi gian hàng chọn 1 kho phụ (hoặc dùng Kho chung). Chưa trừ tồn đơn thực tế cho tới khi cutover.</div>
        </div>
        <button type="button" id="shv-btn-refresh-shop-pools" class="r35-btn r35-btn-sm" onclick="window.OmiHubWarehouseInventory.ensureShopPoolSection(true)">🔄 Tải lại kho shop</button>
      </div>
      ${sp.globalError ? `<div id="shv-shop-pool-error" style="margin-bottom:8px;padding:8px 10px;border-radius:8px;background:#fef2f2;color:#991b1b;font-size:12px;font-weight:600;">⚠️ ${escapeHtml(sp.globalError)}</div>` : ''}
      ${sp.globalNotice ? `<div id="shv-shop-pool-notice" style="margin-bottom:8px;padding:8px 10px;border-radius:8px;background:#ecfdf5;color:#15803d;font-size:12px;font-weight:600;">✅ ${escapeHtml(sp.globalNotice)}</div>` : ''}
      ${rowsHtml}
    `;

    renderShopPoolBadges(sp.assignments, sp.pools);
  }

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
    setWorkspace: function (ws) {
      const allowed = ['products', 'pools', 'recipes', 'alerts'];
      state.workspace = allowed.includes(ws) ? ws : 'products';
      renderView();
      if (state.workspace === 'pools' && !state.pools.loaded && !state.pools.loading) {
        return fetchPoolsPage(null);
      }
      if (state.workspace === 'recipes') {
        return ensureRecipeShopsAndPools();
      }
      if (state.workspace === 'alerts' && !state.alerts.loaded && !state.alerts.loading) {
        return fetchStockAlertsPage(null);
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
    normalizeSafeImageUrl: normalizeSafeImageUrl,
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
      const inputEl = typeof document.getElementById === 'function' ? document.getElementById('r35-alert-row-input') : null;
      const rawVal = inputEl && inputEl.value !== undefined ? inputEl.value : al.editValue;
      al.savingSku = sku;
      al.opError = null;
      al.notice = null;
      renderView();
      const result = await submitThresholdUpdate(sku, rawVal, al.expectedThreshold);
      al.savingSku = null;
      if (result.ok) {
        al.editingSku = null;
        al.notice = `Đã cập nhật ngưỡng SKU ${sku} thành ${toFiniteNumber(result.data?.threshold, Number(rawVal))}.`;
        await fetchStockAlertsPage(null);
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
    createPool: async function () {
      const ps = state.pools;
      const nameInput = typeof document.getElementById === 'function' ? document.getElementById('r35-pool-new-name') : null;
      const candidateName = String(nameInput && nameInput.value !== undefined ? nameInput.value : ps.newName || '').trim();
      if (!candidateName) {
        ps.formError = 'Tên kho phụ không được để trống.';
        renderView();
        return;
      }
      if (candidateName !== ps.newName.trim()) {
        ps.newOpId = makeOperationId('pool_create');
      }
      ps.newName = candidateName;
      if (!ps.newOpId) ps.newOpId = makeOperationId('pool_create');
      ps.creating = true;
      ps.formError = null;
      ps.notice = null;
      renderView();
      try {
        const res = await apiRequest('POST', '/api/v1/inventory/pools', {
          body: { name: candidateName, operationId: ps.newOpId },
        });
        if (res && res.ok) {
          const d = unwrapData(res) || {};
          const pool = d.pool;
          if (pool && pool.id && !ps.items.some(x => x.id === pool.id)) {
            ps.items.push(pool);
          }
          ps.notice = d.replayed
            ? `Đã đồng bộ kho phụ "${pool?.name || candidateName}" (replayed).`
            : `Đã tạo kho phụ nháp "${pool?.name || candidateName}".`;
          ps.newName = '';
          ps.newOpId = makeOperationId('pool_create');
          state.shopPools.pools = ps.items.slice();
        } else {
          ps.formError = extractErrorInfo(res, 'Không tạo được kho phụ.').message;
        }
      } catch (err) {
        ps.formError = (err && err.message) || 'Lỗi kết nối khi tạo kho phụ.';
      } finally {
        ps.creating = false;
        renderView();
      }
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
    submitPoolTransfer: async function () {
      const ps = state.pools;
      const xfer = ps.transfer;
      const sku = String(ps.selectedSku || '').trim();
      const fromPoolId = xfer.fromPoolId ? xfer.fromPoolId : null;
      const toPoolId = xfer.toPoolId ? xfer.toPoolId : null;
      const qtyInput = typeof document.getElementById === 'function' ? document.getElementById('r35-transfer-qty') : null;
      const rawQtyStr = String(qtyInput && qtyInput.value !== undefined ? qtyInput.value : xfer.quantity ?? '').trim();
      if (rawQtyStr !== String(xfer.quantity ?? '').trim()) {
        xfer.quantity = rawQtyStr;
        xfer.opId = makeOperationId('pool_xfer');
      }
      const quantity = /^\d+$/.test(rawQtyStr) ? Number(rawQtyStr) : NaN;

      xfer.error = null;
      xfer.notice = null;
      if (!sku) {
        xfer.error = 'Vui lòng chọn mã SKU trước khi chuyển phân bổ.';
        renderView();
        return;
      }
      if (fromPoolId === toPoolId) {
        xfer.error = 'Kho nguồn và kho đích phải khác nhau.';
        renderView();
        return;
      }
      if (!Number.isSafeInteger(quantity) || quantity < 1) {
        xfer.error = 'Số lượng chuyển phải là số nguyên dương (>= 1).';
        renderView();
        return;
      }
      if (!xfer.confirmed) {
        xfer.error = 'Vui lòng tick ô Xác nhận trước khi thực hiện chuyển tồn nháp.';
        renderView();
        return;
      }
      if (!xfer.opId) xfer.opId = makeOperationId('pool_xfer');
      xfer.submitting = true;
      renderView();
      try {
        const res = await apiRequest('POST', '/api/v1/inventory/pool-transfers', {
          body: {
            masterSku: sku,
            fromPoolId: fromPoolId,
            toPoolId: toPoolId,
            quantity: quantity,
            operationId: xfer.opId,
          },
        });
        if (res && res.ok) {
          const d = unwrapData(res) || {};
          xfer.notice = d.replayed
            ? `Đã đồng bộ chuyển ${quantity} ${sku} (replayed).`
            : `Đã chuyển ${quantity} ${sku} (${getPoolDisplayName(fromPoolId)} → ${getPoolDisplayName(toPoolId)}).`;
          xfer.opId = makeOperationId('pool_xfer');
          xfer.confirmed = false;
          await fetchPoolAllocations(sku);
        } else {
          xfer.error = extractErrorInfo(res, 'Chuyển phân bổ thất bại.').message;
        }
      } catch (err) {
        xfer.error = (err && err.message) || 'Lỗi kết nối khi chuyển phân bổ.';
      } finally {
        xfer.submitting = false;
        renderView();
      }
    },
    selectRecipeShopKey: function (key) {
      const parts = String(key || '').split('::');
      if (parts.length >= 2) {
        const nextChannel = parts[0];
        const nextShopId = parts.slice(1).join('::');
        if (state.recipes.target.channel !== nextChannel || state.recipes.target.shopId !== nextShopId) {
          state.recipes.target.channel = nextChannel;
          state.recipes.target.shopId = nextShopId;
          resetRecipeTargetDraft();
          renderView();
        }
      }
    },
    applyMappingQuickPick: function (jsonStr) {
      if (!jsonStr) return;
      try {
        const picked = JSON.parse(jsonStr);
        state.recipes.target.channel = String(picked.channel || '').trim();
        state.recipes.target.shopId = String(picked.shopId || '').trim();
        state.recipes.target.itemId = String(picked.itemId || '').trim();
        state.recipes.target.variantId = String(picked.variantId || '').trim();
        resetRecipeTargetDraft();
        renderView();
        if (
          state.recipes.target.channel &&
          state.recipes.target.shopId &&
          state.recipes.target.itemId &&
          state.recipes.target.variantId
        ) {
          return this.loadRecipe();
        }
        state.recipes.saveNotice = 'Đã điền Shop & Item ID từ mapping — vui lòng nhập chính xác Variant ID sàn rồi bấm Tải công thức hiện tại.';
        renderView();
      } catch (_) {}
    },
    setRecipeTargetField: function (field, val) {
      const next = String(val ?? '');
      if (state.recipes.target[field] !== next) {
        state.recipes.target[field] = next;
        resetRecipeTargetDraft();
      }
    },
    toggleRecipeCopyPanel: function () {
      state.recipes.copySource.open = !state.recipes.copySource.open;
      state.recipes.copySource.error = null;
      renderView();
    },
    selectCopySourceShopKey: function (key) {
      const parts = String(key || '').split('::');
      if (parts.length >= 2) {
        state.recipes.copySource.channel = parts[0];
        state.recipes.copySource.shopId = parts.slice(1).join('::');
      }
    },
    setCopySourceField: function (field, val) {
      state.recipes.copySource[field] = String(val ?? '');
    },
    loadRecipe: async function () {
      const rc = state.recipes;
      const t = rc.target;
      const ch = String(t.channel || '').trim();
      const sid = String(t.shopId || '').trim();
      const iid = String(t.itemId || '').trim();
      const vid = String(t.variantId || '').trim();
      if (!ch || !sid || !iid || !vid) {
        rc.recipeError = 'Cần nhập đầy đủ Sàn, Shop ID, Item ID và Variant ID.';
        renderView();
        return;
      }
      rc.recipeLoading = true;
      rc.recipeError = null;
      rc.saveNotice = null;
      rc.saveError = null;
      renderView();
      try {
        const qs = `?channel=${encodeURIComponent(ch)}&shopId=${encodeURIComponent(sid)}&itemId=${encodeURIComponent(iid)}&variantId=${encodeURIComponent(vid)}`;
        const res = await apiRequest('GET', `/api/v1/inventory/recipes${qs}`);
        if (res && res.ok) {
          const d = unwrapData(res) || {};
          rc.loadedRecipe = d.recipe || null;
          rc.expectedVersion = rc.loadedRecipe ? toFiniteNumber(rc.loadedRecipe.version, 0) : 0;
          rc.stateLabel = rc.loadedRecipe
            ? `DRAFT v${rc.loadedRecipe.version}`
            : d.state || 'PENDING_MAPPING';
          if (rc.loadedRecipe && Array.isArray(rc.loadedRecipe.components) && rc.loadedRecipe.components.length > 0) {
            rc.components = rc.loadedRecipe.components.map(c => ({
              masterSku: c.masterSku,
              quantity: String(c.quantity),
            }));
          } else {
            rc.components = [{ masterSku: '', quantity: '1' }];
          }
          rc.opId = makeOperationId('recipe_save');
        } else {
          rc.recipeError = extractErrorInfo(res, 'Không tải được công thức biến thể.').message;
        }
      } catch (err) {
        rc.recipeError = (err && err.message) || 'Lỗi kết nối khi tải công thức.';
      } finally {
        rc.recipeLoading = false;
        renderView();
      }
    },
    copyRecipeFrom: async function (overrideSource) {
      const rc = state.recipes;
      const cs = overrideSource || rc.copySource;
      const ch = String(cs.channel || '').trim();
      const sid = String(cs.shopId || '').trim();
      const iid = String(cs.itemId || '').trim();
      const vid = String(cs.variantId || '').trim();
      if (!ch || !sid || !iid || !vid) {
        rc.copySource.error = 'Cần chọn đủ Shop, Item ID và Variant ID nguồn để sao chép.';
        renderView();
        return;
      }
      rc.copySource.loading = true;
      rc.copySource.error = null;
      renderView();
      try {
        const qs = `?channel=${encodeURIComponent(ch)}&shopId=${encodeURIComponent(sid)}&itemId=${encodeURIComponent(iid)}&variantId=${encodeURIComponent(vid)}`;
        const res = await apiRequest('GET', `/api/v1/inventory/recipes${qs}`);
        if (res && res.ok) {
          const d = unwrapData(res) || {};
          if (!d.recipe || !Array.isArray(d.recipe.components) || d.recipe.components.length === 0) {
            rc.copySource.error = 'Biến thể nguồn chưa có công thức đã lưu để sao chép (PENDING_MAPPING).';
          } else {
            rc.components = d.recipe.components.map(c => ({
              masterSku: c.masterSku,
              quantity: String(c.quantity),
            }));
            rc.opId = makeOperationId('recipe_save');
            rc.previewResult = null;
            rc.saveNotice = `Đã nạp bản sao công thức từ ${iid}/${vid} vào trình soạn thảo (CHƯA LƯU — kiểm tra và bấm Lưu công thức để ghi).`;
            rc.saveError = null;
          }
        } else {
          rc.copySource.error = extractErrorInfo(res, 'Không đọc được công thức nguồn.').message;
        }
      } catch (err) {
        rc.copySource.error = (err && err.message) || 'Lỗi kết nối khi sao chép công thức.';
      } finally {
        rc.copySource.loading = false;
        renderView();
      }
    },
    addRecipeRow: function () {
      state.recipes.components.push({ masterSku: '', quantity: '1' });
      state.recipes.opId = makeOperationId('recipe_save');
      renderView();
    },
    removeRecipeRow: function (idx) {
      if (state.recipes.components.length <= 1) return;
      state.recipes.components.splice(idx, 1);
      state.recipes.opId = makeOperationId('recipe_save');
      renderView();
    },
    updateRecipeRow: function (idx, field, val) {
      const row = state.recipes.components[idx];
      if (!row) return;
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
    previewRecipe: async function () {
      const rc = state.recipes;
      const comps = [];
      for (const r of rc.components) {
        const sku = String(r.masterSku || '').trim();
        const qty = Number(r.quantity);
        if (!sku || !Number.isSafeInteger(qty) || qty <= 0) {
          rc.previewError = 'Mỗi dòng thành phần cần mã SKU hợp lệ và số lượng nguyên dương (>= 1).';
          renderView();
          return;
        }
        comps.push({ masterSku: sku, quantity: qty });
      }
      const reqSets = Number(rc.requestedSets || 1);
      if (!Number.isSafeInteger(reqSets) || reqSets <= 0) {
        rc.previewError = 'Số bộ thử nhặt phải là số nguyên dương (>= 1).';
        renderView();
        return;
      }

      let path = '/api/v1/inventory/recipes/preview';
      let payload = { components: comps, requestedSets: reqSets };
      if (rc.previewScope === 'POOL') {
        path = '/api/v1/inventory/pool-recipes/preview';
        payload = {
          components: comps,
          requestedSets: reqSets,
          poolId: rc.previewPoolId ? rc.previewPoolId : null,
        };
      } else if (rc.previewScope === 'SHOP') {
        const shopKey = rc.previewShopKey || (rc.target.channel && rc.target.shopId ? `${rc.target.channel}::${rc.target.shopId}` : '');
        const parts = shopKey.split('::');
        if (parts.length < 2 || !parts[0] || !parts[1]) {
          rc.previewError = 'Vui lòng chọn gian hàng để kiểm tra theo kho của shop.';
          renderView();
          return;
        }
        path = '/api/v1/inventory/pool-recipes/preview';
        payload = {
          components: comps,
          requestedSets: reqSets,
          channel: parts[0],
          shopId: parts.slice(1).join('::'),
        };
      }

      rc.previewLoading = true;
      rc.previewError = null;
      renderView();
      try {
        const res = await apiRequest('POST', path, { body: payload });
        if (res && res.ok) {
          rc.previewResult = unwrapData(res);
        } else {
          rc.previewResult = null;
          rc.previewError = extractErrorInfo(res, 'Không xem trước được công thức.').message;
        }
      } catch (err) {
        rc.previewResult = null;
        rc.previewError = (err && err.message) || 'Lỗi kết nối khi xem trước công thức.';
      } finally {
        rc.previewLoading = false;
        renderView();
      }
    },
    saveRecipe: async function () {
      const rc = state.recipes;
      const t = rc.target;
      const ch = String(t.channel || '').trim();
      const sid = String(t.shopId || '').trim();
      const iid = String(t.itemId || '').trim();
      const vid = String(t.variantId || '').trim();
      if (!ch || !sid || !iid || !vid) {
        rc.saveError = 'Cần nhập đầy đủ Sàn, Shop ID, Item ID và Variant ID trước khi lưu.';
        renderView();
        return;
      }
      const comps = [];
      for (const r of rc.components) {
        const sku = String(r.masterSku || '').trim();
        const qty = Number(r.quantity);
        if (!sku || !Number.isSafeInteger(qty) || qty <= 0) {
          rc.saveError = 'Mỗi thành phần cần mã SKU và số lượng nguyên dương (>= 1).';
          renderView();
          return;
        }
        comps.push({ masterSku: sku, quantity: qty });
      }
      if (!rc.opId) rc.opId = makeOperationId('recipe_save');
      rc.saving = true;
      rc.saveError = null;
      rc.saveNotice = null;
      renderView();
      try {
        const res = await apiRequest('POST', '/api/v1/inventory/recipes', {
          body: {
            channel: ch,
            shopId: sid,
            itemId: iid,
            variantId: vid,
            expectedVersion: toFiniteNumber(rc.expectedVersion, 0),
            operationId: rc.opId,
            components: comps,
          },
        });
        if (res && res.ok) {
          const d = unwrapData(res) || {};
          rc.loadedRecipe = d.recipe || null;
          if (rc.loadedRecipe) {
            rc.expectedVersion = toFiniteNumber(rc.loadedRecipe.version, rc.expectedVersion + 1);
            rc.stateLabel = `DRAFT v${rc.loadedRecipe.version}`;
          }
          rc.saveNotice = d.replayed
            ? `Đã đồng bộ công thức ${rc.stateLabel} (replayed).`
            : `Đã lưu công thức biến thể (${rc.stateLabel}).`;
          rc.opId = makeOperationId('recipe_save');
        } else {
          rc.saveError = extractErrorInfo(res, 'Lưu công thức biến thể thất bại.').message;
        }
      } catch (err) {
        rc.saveError = (err && err.message) || 'Lỗi kết nối khi lưu công thức.';
      } finally {
        rc.saving = false;
        renderView();
      }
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
