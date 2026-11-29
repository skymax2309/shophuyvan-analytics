/**
 * =========================================================================
 * OMIHUB ERP — INVENTORY CORE STATE, TRANSPORT & DATA ACTIONS
 * File: analytics/apps/fe/js/inventory/inventory-core-state.js
 * Shared authenticated state factory, normalizers, error taxonomy,
 * and API actions for warehouse inventory modules.
 * =========================================================================
 */
(function (window) {
  'use strict';

  function makeOperationId(prefix) {
    const rand = Math.random().toString(36).slice(2, 8);
    return `op_${String(prefix || 'inv')}_${Date.now().toString(36)}_${rand}`;
  }

  function createInitialState() {
    return {
      workspace: 'products',
      viewMode: 'grid',
      advancedOpen: false,
      activePools: [],
      quickEditAlloc: { sku: '', reserved: 0, pools: [], shared: 0, touchedPools: false },
      tab: 'all',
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
      inlineImageEdit: null,
      stocktakeExporting: false,
      stocktakeMsg: null,
      catalog: {
        loaded: false,
        loading: false,
        shopsLoaded: false,
        shops: [],
        channelFilter: 'all',
        shopKey: '',
        mappingFilter: 'ALL',
        items: [],
        nextCursor: null,
        pageIndex: 1,
        error: null,
        notice: null,
        activatingKey: null,
        retirePending: null,
        retiring: false,
      },
      ledger: {
        loaded: false,
        loading: false,
        status: 'idle',
        stale: false,
        needsLogin: false,
        errorCode: null,
        error: null,
        requestSeq: 0,
        abortCtrl: null,
        loadedFilterKey: '',
        loadedScopeLabel: '',
        mobileFilterOpen: false,
        poolId: '',
        sku: '',
        movementType: '',
        limit: 50,
        offset: 0,
        items: [],
        subTab: 'entries',
        meta: {
          ledgerScope: null,
          balanceScope: null,
          ledgerPage: { limit: 50, offset: 0, hasMore: false, nextOffset: null, limitReached: false },
        },
      },
      periodReport: {
        sku: '',
        from: '',
        to: '',
        loading: false,
        loaded: false,
        status: 'idle',
        data: null,
        error: null,
        errorCode: null,
        needsLogin: false,
        requestSeq: 0,
        abortCtrl: null,
        mobileFilterOpen: false,
        loadedFilterKey: '',
      },
      alerts: {
        loaded: false,
        loading: false,
        filter: 'ALL',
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
        scopeFilter: 'ALL',
        expandedPoolIds: {},
        newName: '',
        newOpId: makeOperationId('pool_create'),
        creating: false,
        notice: null,
        formError: null,
        renamingPoolId: null,
        renameValue: '',
        renameOpId: makeOperationId('pool_rename'),
        renameSaving: false,
        renameError: null,
        archivingPoolId: null,
        archiveOpId: makeOperationId('pool_archive'),
        archiveSubmitting: false,
        archiveError: null,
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
        target: { channel: '', shopId: '', itemId: '', variantId: '' },
        recipeLoading: false,
        recipeError: null,
        loadedRecipe: null,
        stateLabel: 'PENDING_MAPPING',
        expectedVersion: 0,
        components: [{ masterSku: '', quantity: '1' }],
        opId: makeOperationId('recipe_save'),
        previewScope: 'TOTAL',
        previewPoolId: '',
        previewShopKey: '',
        requestedSets: '1',
        previewLoading: false,
        previewResult: null,
        previewError: null,
        copySource: { open: false, channel: '', shopId: '', itemId: '', variantId: '', loading: false, error: null },
        saving: false,
        activating: false,
        saveNotice: null,
        saveError: null,
      },
      shopPools: {
        loaded: false,
        loading: false,
        pools: [],
        shops: [],
        assignments: {},
        draftSelections: {},
        opIds: {},
        savingKey: null,
        globalError: null,
        globalNotice: null,
      },
    };
  }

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
    if (/^https:\/\/[^\s"'<>]+$/i.test(trimmed)) return trimmed;
    if (/^(?:\.?\/)?assets\/[A-Za-z0-9._\-\/]+$/.test(trimmed) && !trimmed.includes('..')) return trimmed;
    return '';
  }

  function trimOpt(v) {
    return v !== null && v !== undefined ? String(v).trim() : '';
  }

  function normalizeInventoryProduct(raw) {
    const src = raw && typeof raw === 'object' ? raw : {};
    const sku = String(src.sku ?? '').trim();
    const productName = String(src.product_name ?? src.productName ?? src.name ?? src.title ?? sku).trim();
    const barcode = trimOpt(src.barcode);
    const shelfLocation = String(src.shelf_location ?? src.shelfLocation ?? 'A-01').trim() || 'A-01';
    const stockQuantity = toFiniteNumber(src.stock_quantity ?? src.stockQuantity, 0);
    const reservedQuantity = toFiniteNumber(src.reserved_quantity ?? src.reservedQuantity, 0);
    const availableStock = toFiniteNumber(src.available_stock ?? src.availableStock, stockQuantity - reservedQuantity);
    const minStockAlert = toFiniteNumber(src.min_stock_alert ?? src.minStockAlert, 10);
    const costPrice = toFiniteNumber(src.cost_price ?? src.costPrice, 0);
    const unitPrice = toFiniteNumber(src.unit_price ?? src.unitPrice, 0);
    const sellingPrice = toFiniteNumber(src.selling_price ?? src.sellingPrice ?? src.unit_price ?? src.unitPrice, 0);
    const dailySalesVelocity = toFiniteNumber(src.daily_sales_velocity ?? src.dailySalesVelocity, 0);
    const updatedAt = toFiniteNumber(src.updated_at ?? src.updatedAt, 0);
    const parentSku = trimOpt(src.parent_sku !== undefined ? src.parent_sku : src.parentSku);
    const variantName = trimOpt(src.variant_name !== undefined ? src.variant_name : src.variantName);
    const categoryTag = trimOpt(src.category_tag !== undefined ? src.category_tag : src.categoryTag);
    const status = String(src.status || 'ACTIVE').trim().toUpperCase() || 'ACTIVE';
    const rawImg = src.image_url ?? src.imageUrl ?? src.thumbnail_url ?? src.thumbnailUrl ?? '';
    const imageUrl = normalizeSafeImageUrl(rawImg);
    const ownerImageUrl = normalizeSafeImageUrl(src.owner_image_url ?? src.ownerImageUrl ?? '');
    const imageSource = src.image_source ?? src.imageSource ?? null;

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
      ownerImageUrl: ownerImageUrl,
      owner_image_url: ownerImageUrl || null,
      imageSource: imageSource,
      image_source: imageSource,
      poolBalances: Array.isArray(src.pool_balances) ? src.pool_balances : (Array.isArray(src.poolBalances) ? src.poolBalances : []),
    };
  }

  function describeImageSource(imageSource, ownerImageUrl, imageUrl) {
    const rawStr = typeof imageSource === 'string' ? imageSource.trim().toUpperCase() : '';
    const obj = imageSource && typeof imageSource === 'object' ? imageSource : null;
    const objKind = obj ? String(obj.kind || obj.type || obj.source || '').trim().toUpperCase() : '';
    const kind = rawStr || objKind;

    if (kind === 'OWNER_OVERRIDE' || kind === 'OWNER' || kind === 'OWNER_IMAGE' || (obj && obj.priority === 1)) {
      return { tier: 1, label: '1. Ảnh Chủ shop', badgeClass: 'r35-badge-verified' };
    }
    if (ownerImageUrl && (!imageUrl || ownerImageUrl === imageUrl) && !kind) {
      return { tier: 1, label: '1. Ảnh Chủ shop', badgeClass: 'r35-badge-verified' };
    }
    if (kind === 'CATALOG_ITEM' || kind === 'ITEM_IMAGE' || (obj && obj.priority === 3)) {
      const ch = obj && obj.channel ? ` (${String(obj.channel).toUpperCase()})` : '';
      return { tier: 3, label: `3. Ảnh sản phẩm sàn${ch}`, badgeClass: 'r35-badge-pending' };
    }
    if (kind === 'CATALOG_VARIANT' || kind === 'VARIANT_IMAGE' || (obj && (obj.variantId || obj.priority === 2))) {
      const ch = obj && obj.channel ? ` (${String(obj.channel).toUpperCase()})` : '';
      return { tier: 2, label: `2. Ảnh biến thể sàn${ch}`, badgeClass: 'r35-badge-draft' };
    }
    if (kind === 'ORDER_ITEM' || kind === 'VERIFIED_ORDER_ITEM' || (obj && obj.priority === 4)) {
      return { tier: 4, label: '4. Ảnh đơn hàng xác minh', badgeClass: 'r35-badge-neutral' };
    }
    if (imageUrl) {
      return { tier: 2, label: 'Ảnh danh mục', badgeClass: 'r35-badge-neutral' };
    }
    return { tier: 0, label: 'Chưa có ảnh', badgeClass: 'r35-badge-neutral' };
  }

  function formatDateTimeVn(ts) {
    const n = Number(ts);
    if (!Number.isFinite(n) || n <= 0) return 'Chưa đồng bộ';
    try {
      return new Date(n).toLocaleString('vi-VN');
    } catch (_) {
      return 'Đã cập nhật';
    }
  }

  function sanitizeOperatorText(text, fallback) {
    const raw = String(text || '').trim();
    if (!raw) return fallback || 'Thao tác chưa hoàn tất — vui lòng thử lại.';
    if (/https?:\/\/|\/api\/|bearer\s+|request[_-]?id|trace[_-]?id|\{[\s\S]*":/i.test(raw)) {
      return fallback || 'Thao tác chưa hoàn tất — vui lòng kiểm tra lại kết nối gian hàng và thử lại.';
    }
    return raw.length > 260 ? raw.slice(0, 260) + '…' : raw;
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

  function buildSkuCaseCollisionMap(items) {
    const groups = new Map();
    for (const it of items || []) {
      const exact = String((it && (it.sku ?? it.masterSku)) || '').trim();
      if (!exact) continue;
      const norm = exact.toLowerCase();
      let set = groups.get(norm);
      if (!set) {
        set = new Set();
        groups.set(norm, set);
      }
      set.add(exact);
    }
    const map = Object.create(null);
    for (const set of groups.values()) {
      if (set.size >= 2) {
        const list = Array.from(set).sort();
        for (const sku of list) {
          map[sku] = list.filter(v => v !== sku);
        }
      }
    }
    return map;
  }

  function renderSkuCaseWarnBadge(sku, collisionMap) {
    const others = collisionMap && sku ? collisionMap[String(sku).trim()] : null;
    if (!others || !others.length) return '';
    return `<span class="r35-badge r35-badge-reconcile" title="SKU khác HOA/thường: ${escapeHtml(others.join(', '))}">⚠️ Trùng HOA/thường — kiểm nhãn, không gộp</span>`;
  }

  function escapeCsvCell(val) {
    if (val === null || val === undefined) return '';
    let s = String(val);
    if (typeof val !== 'number' && /^[=+\-@\t\r]/.test(s)) s = "'" + s;
    if (/[",\r\n]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
    return s;
  }

  const STOCKTAKE_CSV_HEADERS = [
    'SKU', 'Tên sản phẩm', 'Vị trí kệ', 'Tồn D1 hiện tại', 'Đang giữ', 'Khả dụng',
    'Cảnh báo trùng HOA/thường', 'Tồn thực tế KHO NHÀ', 'Tồn thực tế KHO 91/16',
    'Tồn kho chung được duyệt', 'Hư hỏng / Chênh lệch', 'Thời điểm kiểm',
    'Người kiểm', 'Ghi chú / Minh chứng', 'Đề xuất điều chỉnh', 'Trạng thái duyệt',
  ];

  function buildStocktakeCsv(items) {
    const list = (items || []).map(normalizeInventoryProduct).filter(p => p.sku);
    const collisionMap = buildSkuCaseCollisionMap(list);
    const lines = [STOCKTAKE_CSV_HEADERS.map(escapeCsvCell).join(',')];
    for (const p of list) {
      const others = collisionMap[p.sku];
      const warn = others && others.length ? `⚠️ Trùng HOA/thường — kiểm nhãn, không gộp (${others.join(', ')})` : '';
      lines.push([
        p.sku, p.productName, p.shelfLocation || 'A-01',
        p.stockQuantity, p.reservedQuantity, p.availableStock, warn,
        '', '', '', '', '', '', '', '', 'CHỜ KIỂM KÊ',
      ].map(escapeCsvCell).join(','));
    }
    return '\uFEFF' + lines.join('\r\n');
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
      return window.localStorage.getItem('omihub_staff_token') || window.localStorage.getItem('shv_admin_token') || '';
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
    const headers = Object.assign({ 'Content-Type': 'application/json' }, opts.headers || {});
    const token = getAuthToken();
    if (token && !headers['Authorization']) headers['Authorization'] = `Bearer ${token}`;

    const init = { method: method, headers: headers };
    if (opts.body !== undefined) {
      init.body = typeof opts.body === 'string' ? opts.body : JSON.stringify(opts.body);
    }
    if (opts.signal) init.signal = opts.signal;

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
    MIGRATION_0016_REQUIRED: 'Chưa sẵn sàng dữ liệu danh mục sàn (cần migration 0016).',
    POOL_NAME_CONFLICT: 'Tên kho phụ đã tồn tại — vui lòng chọn tên khác.',
    POOL_OPERATION_CONFLICT: 'Mã thao tác (operationId) vừa dùng cho yêu cầu khác.',
    POOL_INSUFFICIENT_SOURCE: 'Kho nguồn không đủ tồn khả dụng chưa giữ để chuyển.',
    POOL_ALLOCATION_STALE: 'Tồn vật lý đã thay đổi — cần đối soát phân bổ trước khi chuyển.',
    POOL_ASSIGNMENT_CONFLICT: 'Gán kho của gian hàng vừa thay đổi trên máy chủ — hãy tải lại.',
    POOL_IN_USE: 'Không thể lưu trữ kho phụ vì còn tồn phân bổ, giữ hàng đơn hoặc gian hàng đang sử dụng kho này.',
    POOL_ARCHIVED: 'Kho phụ này đã được lưu trữ trước đó.',
    POOL_NOT_FOUND: 'Không tìm thấy kho phụ đã chọn.',
    SHOP_NOT_FOUND: 'Không tìm thấy gian hàng chuẩn trong hệ thống.',
    SKU_NOT_FOUND: 'Không tìm thấy SKU vật lý trong kho.',
    RECIPE_VERSION_CONFLICT: 'Công thức biến thể đã lên phiên bản mới hơn — bấm Tải lại trước khi lưu.',
    RECIPE_OPERATION_CONFLICT: 'Mã thao tác công thức vừa dùng cho nội dung khác.',
    RECIPE_COMPONENT_NOT_FOUND: 'Có SKU thành phần chưa tồn tại trong kho vật lý.',
    RECIPE_SHOP_NOT_FOUND: 'Không tìm thấy gian hàng tương ứng cho công thức này.',
    RECIPE_NOT_FOUND: 'Chưa có công thức nháp để kích hoạt cho biến thể này.',
    STOCK_ALERT_THRESHOLD_CONFLICT: 'Ngưỡng cảnh báo vừa bị thay đổi nơi khác — tải lại trước khi lưu.',
    INVALID_STOCK_ALERT_THRESHOLD: 'Ngưỡng cảnh báo phải là số nguyên không âm (>= 0).',
    CATALOG_CHECKPOINT_CONFLICT: 'Tiến độ đồng bộ danh mục vừa thay đổi — bấm tải lại tiến độ rồi thử lại.',
    CATALOG_RESTART_REQUIRED: 'Vòng quét trước đã xong — hệ thống cần khởi động vòng quét danh mục mới.',
    CATALOG_PROVIDER_READ_FAILED: 'Không đọc được danh mục sản phẩm từ gian hàng. Hãy kiểm tra ủy quyền gian hàng rồi thử lại.',
    CATALOG_CONNECTOR_UNAVAILABLE: 'Kênh đồng bộ danh mục chưa được cấu hình sẵn sàng.',
    CATALOG_COLLECTOR_NOT_CONFIGURED: 'Chưa cấu hình khóa đồng bộ danh mục trên trình kết nối cục bộ.',
    TIKTOK_CATALOG_BRIDGE_REQUIRED: 'TikTok Shop đồng bộ sản phẩm trực tiếp qua phiên Seller Center cục bộ.',
    INVALID_IMAGE_URL: 'Đường dẫn ảnh không hợp lệ — chỉ chấp nhận liên kết HTTPS an toàn hoặc đường dẫn assets/.',
    LEDGER_POOL_SCHEMA_UNAVAILABLE: 'Thiếu cột phân bổ kho (503).',
    LEDGER_READ_UNAVAILABLE: 'Không đọc được nhật ký DB (503).',
    LEDGER_INVALID_PAYLOAD: 'Dữ liệu nhật ký không hợp lệ.',
    LEDGER_INVALID_META: 'Thông tin phân trang nhật ký không hợp lệ — đã khóa chuyển trang để bảo toàn dữ liệu.',
    INVALID_LEDGER_FILTER: 'Bộ lọc nhật ký không hợp lệ.',
    INVALID_LEDGER_PAGINATION: 'Tham số phân trang nhật ký vượt giới hạn cho phép (limit 1-200, offset 0-10000).',
    LEDGER_SHOP_FORBIDDEN: 'Tài khoản không có quyền xem nhật ký của gian hàng đã chọn.',
    LEDGER_SCOPE_UNAVAILABLE: 'Phạm vi gian hàng của tài khoản chưa hợp lệ hoặc quá giới hạn.',
    INVALID_REPORT_FILTER: 'Tham số lọc báo cáo biến động theo kỳ không hợp lệ.',
    INVALID_REPORT_PERIOD: 'Khoảng ngày báo cáo theo kỳ không hợp lệ (YYYY-MM-DD, <= 31 ngày, Từ < Đến).',
    REPORT_PERIOD_TOO_DENSE: 'Khoảng thời gian quá dày (> 2.000 dòng sổ cái) — không hiển thị tổng một phần, hãy thu hẹp khoảng ngày.',
    REPORT_MOVEMENT_UNRECONCILED: 'Phát hiện dòng sổ cái chưa đối soát hoặc số học không khớp — từ chối hiển thị tổng một phần.',
    PERIOD_REPORT_INVALID_PAYLOAD: 'Dữ liệu báo cáo biến động theo kỳ từ máy chủ không hợp lệ.',
    UNAUTHORIZED: 'Hết phiên đăng nhập (401).',
    FORBIDDEN: 'Không có quyền thực hiện thao tác này (403).',
    SERVICE_UNAVAILABLE: 'Dịch vụ tạm thời gián đoạn (503).',
  };

  function extractErrorInfo(res, fallbackMessage) {
    const status = res && typeof res.status === 'number' ? res.status : 0;
    const errObj = (res && res.json && res.json.error) || {};
    const details = errObj.details && typeof errObj.details === 'object' ? errObj.details : {};
    const code = String(
      details.inventoryCode ||
        errObj.inventoryCode ||
        errObj.code ||
        (status === 401 ? 'UNAUTHORIZED'
          : status === 403 ? 'FORBIDDEN'
          : status === 404 ? 'NOT_FOUND'
          : status === 409 ? 'CONFLICT'
          : status === 503 ? 'SERVICE_UNAVAILABLE'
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

  function getCurrentStaffRole() {
    try {
      const shellRole = window.__OMIHUB_AUTH_SHELL__ && window.__OMIHUB_AUTH_SHELL__.user && window.__OMIHUB_AUTH_SHELL__.user.role;
      const profile = window.OmiHubOwnerAccess && typeof window.OmiHubOwnerAccess.getCurrentProfile === 'function'
        ? window.OmiHubOwnerAccess.getCurrentProfile()
        : null;
      const raw = shellRole || (profile && profile.role) || '';
      const norm = String(raw).trim().toUpperCase();
      return norm || null;
    } catch (_) {
      return null;
    }
  }

  function el(id) {
    return typeof document !== 'undefined' && typeof document.getElementById === 'function' ? document.getElementById(id) : null;
  }

  function thumbHtml(url, alt, boxCls) {
    const safe = normalizeSafeImageUrl(url || '');
    const cls = boxCls || 'r35-thumb-box';
    return `<div class="${cls}">${safe ? `<img class="r35-thumb-img" src="${escapeHtml(safe)}" alt="${escapeHtml(alt || '')}" loading="lazy" onerror="this.style.display='none';if(this.nextElementSibling)this.nextElementSibling.style.display='flex';" />` : ''}<span class="r35-thumb-fallback" style="display:${safe ? 'none' : 'flex'};">Chưa có ảnh</span></div>`;
  }

  function msgBox(id, cls, icon, text, extra) {
    if (!text) return '';
    return `<div${id ? ` id="${id}"` : ''} class="${cls}">${icon ? icon + ' ' : ''}${escapeHtml(text)}${extra || ''}</div>`;
  }

  function formatShopOptionLabel(s) {
    const ch = String(s.channel || '').toUpperCase();
    const nm = s.shop_name || s.name || s.shop_id || s.shopId || '';
    const sid = s.shop_id || s.shopId || '';
    return `[${ch}] ${nm} (${sid})`;
  }

  function shopSelectOpts(shops, selKey, emptyLabel) {
    return [`<option value="">${emptyLabel}</option>`]
      .concat((shops || []).map(s => {
        const ch = String(s.channel || '').trim();
        const sid = String(s.shop_id || s.shopId || '').trim();
        const key = `${ch}::${sid}`;
        return `<option value="${escapeHtml(key)}"${selKey === key ? ' selected' : ''}>${escapeHtml(formatShopOptionLabel(s))}</option>`;
      }))
      .join('');
  }

  function getActivePools(state) {
    return (state.pools.items || []).filter(p => p && p.id && p.name && !p.archivedAt && !p.archived_at);
  }

  function getPoolDisplayName(state, poolId) {
    if (poolId === null || poolId === undefined || poolId === '') return 'Kho chung (chưa phân bổ)';
    const found = (state.pools.items || []).find(p => p.id === poolId);
    return found ? `${found.name}` : poolId;
  }

  function syncModalPoolSelectors(state) {
    if (typeof document === 'undefined' || typeof document.getElementById !== 'function') return;
    const ids = ['r35-edit-pool-id', 'r35-bulk-pool-id', 'r35-po-pool-id'];
    const pools = getActivePools(state);
    for (const id of ids) {
      const sel = document.getElementById(id);
      if (!sel) continue;
      const prev = sel.value || '';
      const opts = [
        `<option value="" ${!prev ? 'selected' : ''}>Kho chung / Tổng kho (Mặc định)</option>`,
        ...pools.map(p => `<option value="${escapeHtml(p.id)}" ${prev === p.id ? 'selected' : ''}>${escapeHtml(p.name)}</option>`),
      ];
      sel.innerHTML = opts.join('');
    }
  }

  function resetRecipeTargetDraft(state) {
    const rc = state.recipes;
    rc.loadedRecipe = null;
    rc.expectedVersion = 0;
    rc.stateLabel = 'PENDING_MAPPING';
    rc.recipeError = null;
    rc.saveError = null;
    rc.saveNotice = null;
    rc.opId = makeOperationId('recipe_save');
  }

  function isCatalogEligibleShop(shop) {
    if (!shop || typeof shop !== 'object') return false;
    const ch = String(shop.channel || '').trim().toLowerCase();
    const sid = String(shop.shop_id || shop.shopId || '').trim();
    return Boolean(sid && (ch === 'shopee' || ch === 'lazada' || ch === 'tiktok'));
  }

  function getShopCatalogKey(channel, shopId) {
    return `${String(channel || '').trim().toLowerCase()}::${String(shopId || '').trim()}`;
  }

  function createApiActions(deps) {
    const state = deps.state;
    const renderView = deps.renderView;

    async function loadData() {
      const reqSeq = ++state.requestSeq;
      state._loaded = true;
      state.loading = true;
      state.error = null;
      try {
        const tabParam = state.tab === 'warning' ? 'LOW_STOCK'
          : state.tab === 'out' ? 'OUT_OF_STOCK'
          : String(state.tab || 'all').toUpperCase();
        const limit = Math.max(1, Number(state.pageSize || 20));
        const offset = Math.max(0, (Math.max(1, Number(state.page || 1)) - 1) * limit);
        const queryParts = [`tab=${encodeURIComponent(tabParam)}`, `limit=${limit}`, `offset=${offset}`];
        if (state.search) queryParts.push(`search=${encodeURIComponent(state.search)}`);
        if (state.category && state.category !== 'all') queryParts.push(`categoryTag=${encodeURIComponent(state.category)}`);
        const res = await apiRequest('GET', `/api/v1/inventory/products?${queryParts.join('&')}`);
        if (reqSeq !== state.requestSeq) return;

        if (res && res.ok && res.json && res.json.data) {
          const data = res.json.data;
          const rawItems = Array.isArray(data.items) ? data.items : [];
          if (Array.isArray(data.activePools)) state.activePools = data.activePools;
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
            if (item.categoryTag && item.categoryTag !== 'all') catSet.add(item.categoryTag);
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
            code: errObj.code || (status === 401 ? 'UNAUTHORIZED' : status === 403 ? 'FORBIDDEN' : status === 404 ? 'NOT_FOUND' : 'API_ERROR'),
            message: errObj.message || (status === 401 ? 'Phiên đăng nhập đã hết hạn hoặc thiếu token xác thực.' : status === 403 ? 'Tài khoản hiện tại không có quyền truy cập dữ liệu sản phẩm kho.' : 'Không tải được dữ liệu sản phẩm kho từ Core API.'),
            needsLogin: status === 401 || status === 403,
          };
        }
      } catch (err) {
        if (reqSeq !== state.requestSeq) return;
        console.error('Failed to load inventory data:', err);
        state.products = [];
        state.total = 0;
        state.error = { status: 0, code: 'NETWORK_ERROR', message: (err && err.message) || 'Lỗi kết nối tới Core API sản phẩm kho.', needsLogin: false };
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
        const qs = afterCursor ? `?limit=50&after=${encodeURIComponent(afterCursor)}` : '?limit=50';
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
        body: { masterSku: sku, threshold: parsed, expectedThreshold: toFiniteNumber(expectedThreshold, 0) },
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
        const qs = afterCursor ? `?limit=50&after=${encodeURIComponent(afterCursor)}` : '?limit=50';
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
          syncModalPoolSelectors(state);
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
      const inputEl = el('r35-pool-sku-input');
      const rawSku = skuOverride !== undefined ? skuOverride : (inputEl && inputEl.value !== undefined ? inputEl.value : ps.selectedSku);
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
        const res = await apiRequest('GET', `/api/v1/inventory/pool-allocations?masterSku=${encodeURIComponent(sku)}`);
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
            rc.shops = Array.isArray(d) ? d : Array.isArray(d && d.items) ? d.items : [];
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

    async function fetchCatalogVariantsPage(cursor) {
      const cat = state.catalog;
      const parts = String(cat.shopKey || '').split('::');
      const ch = parts.length >= 2 ? parts[0] : '';
      const sid = parts.length >= 2 ? parts.slice(1).join('::') : '';
      if (!ch || !sid) {
        cat.items = [];
        cat.nextCursor = null;
        renderView();
        return;
      }
      cat.loading = true;
      cat.error = null;
      if (!cursor) cat.pageIndex = 1;
      renderView();
      try {
        const qsParts = [`channel=${encodeURIComponent(ch)}`, `shopId=${encodeURIComponent(sid)}`, 'limit=50'];
        if (cursor && cursor.afterItemId && cursor.afterVariantId) {
          qsParts.push(`afterItemId=${encodeURIComponent(cursor.afterItemId)}`);
          qsParts.push(`afterVariantId=${encodeURIComponent(cursor.afterVariantId)}`);
        }
        const res = await apiRequest('GET', `/api/v1/inventory/catalog?${qsParts.join('&')}`);
        if (res && res.ok) {
          const d = unwrapData(res) || {};
          cat.items = Array.isArray(d.items) ? d.items : [];
          cat.nextCursor = d.nextCursor || null;
          if (cursor) cat.pageIndex += 1;
          cat.loaded = true;
        } else {
          cat.error = sanitizeOperatorText(extractErrorInfo(res, 'Không tải được danh mục sản phẩm sàn.').message, 'Không tải được danh mục sản phẩm sàn.');
        }
      } catch (_) {
        cat.error = 'Mất kết nối máy chủ khi tải danh mục sản phẩm sàn.';
      } finally {
        cat.loading = false;
        renderView();
      }
    }

    async function ensureCatalogWorkspaceLoaded() {
      const cat = state.catalog;
      if (!cat.shopsLoaded) {
        let shops = Array.isArray(window.__OMIHUB_LIVE_STATE__ && window.__OMIHUB_LIVE_STATE__.shops)
          ? window.__OMIHUB_LIVE_STATE__.shops
          : [];
        if (shops.length === 0) {
          try {
            const res = await apiRequest('GET', '/api/v1/shops');
            if (res && res.ok) {
              const d = unwrapData(res);
              shops = Array.isArray(d) ? d : Array.isArray(d && d.items) ? d.items : [];
            }
          } catch (_) {}
        }
        cat.shops = shops.filter(isCatalogEligibleShop);
        cat.shopsLoaded = true;
        if (!cat.shopKey && cat.shops[0]) {
          const s0 = cat.shops[0];
          cat.shopKey = getShopCatalogKey(s0.channel, s0.shop_id || s0.shopId);
        }
      }
      if (cat.shopKey && !cat.loaded && !cat.loading) {
        await fetchCatalogVariantsPage(null);
      } else {
        renderView();
      }
    }

    async function activateCatalogRecipe(channel, shopId, itemId, variantId, version) {
      const ch = String(channel || '').trim();
      const sid = String(shopId || '').trim();
      const iid = String(itemId || '').trim();
      const vid = String(variantId || '').trim();
      if (!ch || !sid || !iid || !vid) return;
      const cat = state.catalog;
      cat.activatingKey = `${ch}::${sid}::${iid}::${vid}`;
      cat.error = null;
      cat.notice = null;
      renderView();
      try {
        const body = { channel: ch, shopId: sid, itemId: iid, variantId: vid, operationId: makeOperationId('recipe_act') };
        if (Number.isSafeInteger(Number(version)) && Number(version) > 0) body.version = Number(version);
        const res = await apiRequest('POST', '/api/v1/inventory/recipes/activate', { body });
        if (res && res.ok) {
          const d = unwrapData(res) || {};
          const actVer = d.version ?? d.activeVersion ?? body.version ?? 1;
          for (const item of cat.items) {
            if (String(item.externalItemId || item.item_id) === iid && String(item.externalVariantId || item.variant_id) === vid) {
              item.mappingState = 'ACTIVE';
              item.activeVersion = actVer;
            }
          }
          cat.notice = `Đã kích hoạt công thức ACTIVE (v${actVer}) cho biến thể ${iid}/${vid}.`;
        } else {
          cat.error = sanitizeOperatorText(extractErrorInfo(res, 'Không kích hoạt được công thức.').message, 'Không kích hoạt được công thức.');
        }
      } catch (_) {
        cat.error = 'Mất kết nối máy chủ khi kích hoạt công thức.';
      } finally {
        cat.activatingKey = null;
        renderView();
      }
    }

    async function activateCurrentRecipe() {
      const rc = state.recipes;
      const t = rc.target;
      const ch = String(t.channel || '').trim();
      const sid = String(t.shopId || '').trim();
      const iid = String(t.itemId || '').trim();
      const vid = String(t.variantId || '').trim();
      if (!ch || !sid || !iid || !vid || !rc.loadedRecipe) {
        rc.saveError = 'Cần lưu công thức nháp trước khi kích hoạt ACTIVE.';
        renderView();
        return;
      }
      rc.activating = true;
      rc.saveError = null;
      rc.saveNotice = null;
      renderView();
      try {
        const res = await apiRequest('POST', '/api/v1/inventory/recipes/activate', {
          body: { channel: ch, shopId: sid, itemId: iid, variantId: vid, version: toFiniteNumber(rc.loadedRecipe.version, rc.expectedVersion || 1), operationId: makeOperationId('recipe_act') },
        });
        if (res && res.ok) {
          const d = unwrapData(res) || {};
          const actVer = d.version ?? d.activeVersion ?? rc.loadedRecipe.version ?? 1;
          rc.stateLabel = `ACTIVE v${actVer}`;
          rc.saveNotice = `Đã kích hoạt công thức biến thể lên trạng thái ACTIVE (v${actVer}).`;
          state.catalog.loaded = false;
        } else {
          rc.saveError = extractErrorInfo(res, 'Kích hoạt công thức thất bại.').message;
        }
      } catch (_) {
        rc.saveError = 'Mất kết nối máy chủ khi kích hoạt công thức.';
      } finally {
        rc.activating = false;
        renderView();
      }
    }

    async function confirmRetireStaleCatalog() {
      const cat = state.catalog;
      const rp = cat.retirePending;
      if (!rp) return;
      cat.retiring = true;
      cat.error = null;
      cat.notice = null;
      renderView();
      try {
        const body = { channel: rp.channel, shopId: rp.shopId };
        if (rp.mode === 'single' && rp.itemId && rp.variantId) body.variants = [{ itemId: rp.itemId, variantId: rp.variantId }];
        else body.includeInactiveStatus = true;
        const res = await apiRequest('POST', '/api/v1/inventory/catalog/retire-stale', { body });
        if (res && res.ok) {
          const d = unwrapData(res) || {};
          if (rp.mode === 'single') {
            for (const item of cat.items) {
              if (String(item.externalItemId || item.item_id) === rp.itemId && String(item.externalVariantId || item.variant_id) === rp.variantId) {
                item.mappingState = 'STALE';
                item.stale = true;
              }
            }
          }
          const retiredCount = toFiniteNumber(d.retiredCount ?? d.markedCount, rp.mode === 'single' ? 1 : 0);
          cat.retirePending = null;
          cat.notice = `Đã đánh dấu lỗi thời / ngừng bán (${formatNum(retiredCount)} biến thể sàn). SKU vật lý trong kho vẫn được giữ nguyên.`;
          if (rp.mode === 'shop') await fetchCatalogVariantsPage(null);
        } else {
          cat.error = sanitizeOperatorText(extractErrorInfo(res, 'Không thể đánh dấu danh mục lỗi thời.').message, 'Không thể đánh dấu danh mục lỗi thời.');
        }
      } catch (_) {
        cat.error = 'Mất kết nối máy chủ khi đánh dấu danh mục lỗi thời.';
      } finally {
        cat.retiring = false;
        renderView();
      }
    }

    async function loadRecipe() {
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
            ? (d.state === 'ACTIVE' ? `ACTIVE v${toFiniteNumber(d.activeVersion, rc.loadedRecipe.version)}` : `DRAFT v${rc.loadedRecipe.version}`)
            : d.state || 'PENDING_MAPPING';
          rc.components = (rc.loadedRecipe && Array.isArray(rc.loadedRecipe.components) && rc.loadedRecipe.components.length > 0)
            ? rc.loadedRecipe.components.map(c => ({ masterSku: c.masterSku, quantity: String(c.quantity) }))
            : [{ masterSku: '', quantity: '1' }];
          rc.opId = makeOperationId('recipe_save');
          state.catalog.loaded = false;
        } else {
          rc.recipeError = extractErrorInfo(res, 'Không tải được công thức biến thể.').message;
        }
      } catch (err) {
        rc.recipeError = (err && err.message) || 'Lỗi kết nối khi tải công thức.';
      } finally {
        rc.recipeLoading = false;
        renderView();
      }
    }

    async function copyRecipeFrom(overrideSource) {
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
            rc.components = d.recipe.components.map(c => ({ masterSku: c.masterSku, quantity: String(c.quantity) }));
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
    }

    async function previewRecipe() {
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
        payload = { components: comps, requestedSets: reqSets, poolId: rc.previewPoolId ? rc.previewPoolId : null };
      } else if (rc.previewScope === 'SHOP') {
        const shopKey = rc.previewShopKey || (rc.target.channel && rc.target.shopId ? `${rc.target.channel}::${rc.target.shopId}` : '');
        const parts = shopKey.split('::');
        if (parts.length < 2 || !parts[0] || !parts[1]) {
          rc.previewError = 'Vui lòng chọn gian hàng để kiểm tra theo kho của shop.';
          renderView();
          return;
        }
        path = '/api/v1/inventory/pool-recipes/preview';
        payload = { components: comps, requestedSets: reqSets, channel: parts[0], shopId: parts.slice(1).join('::') };
      }

      rc.previewLoading = true;
      rc.previewError = null;
      renderView();
      try {
        const res = await apiRequest('POST', path, { body: payload });
        if (res && res.ok) rc.previewResult = unwrapData(res);
        else {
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
    }

    async function saveRecipe() {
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
          body: { channel: ch, shopId: sid, itemId: iid, variantId: vid, expectedVersion: toFiniteNumber(rc.expectedVersion, 0), operationId: rc.opId, components: comps },
        });
        if (res && res.ok) {
          const d = unwrapData(res) || {};
          rc.loadedRecipe = d.recipe || null;
          if (rc.loadedRecipe) {
            rc.expectedVersion = toFiniteNumber(rc.loadedRecipe.version, rc.expectedVersion + 1);
            rc.stateLabel = `DRAFT v${rc.loadedRecipe.version}`;
          }
          rc.saveNotice = d.replayed ? `Đã đồng bộ công thức ${rc.stateLabel} (replayed).` : `Đã lưu công thức biến thể (${rc.stateLabel}).`;
          rc.opId = makeOperationId('recipe_save');
          state.catalog.loaded = false;
        } else {
          rc.saveError = extractErrorInfo(res, 'Lưu công thức biến thể thất bại.').message;
        }
      } catch (err) {
        rc.saveError = (err && err.message) || 'Lỗi kết nối khi lưu công thức.';
      } finally {
        rc.saving = false;
        renderView();
      }
    }

    async function submitPoolTransfer() {
      const ps = state.pools;
      const xfer = ps.transfer;
      const sku = String(ps.selectedSku || '').trim();
      const fromPoolId = xfer.fromPoolId ? xfer.fromPoolId : null;
      const toPoolId = xfer.toPoolId ? xfer.toPoolId : null;
      const qtyInput = el('r35-transfer-qty');
      const rawQtyStr = String(qtyInput && qtyInput.value !== undefined ? qtyInput.value : xfer.quantity ?? '').trim();
      if (rawQtyStr !== String(xfer.quantity ?? '').trim()) {
        xfer.quantity = rawQtyStr;
        xfer.opId = makeOperationId('pool_xfer');
      }
      const quantity = /^\d+$/.test(rawQtyStr) ? Number(rawQtyStr) : NaN;
      xfer.error = null;
      xfer.notice = null;
      if (!sku) { xfer.error = 'Vui lòng chọn mã SKU trước khi chuyển phân bổ.'; renderView(); return; }
      if (fromPoolId === toPoolId) { xfer.error = 'Kho nguồn và kho đích phải khác nhau.'; renderView(); return; }
      if (!Number.isSafeInteger(quantity) || quantity < 1) { xfer.error = 'Số lượng chuyển phải là số nguyên dương (>= 1).'; renderView(); return; }
      if (!xfer.confirmed) { xfer.error = 'Vui lòng tick ô Xác nhận trước khi thực hiện chuyển tồn nháp.'; renderView(); return; }
      if (!xfer.opId) xfer.opId = makeOperationId('pool_xfer');
      xfer.submitting = true;
      renderView();
      try {
        const res = await apiRequest('POST', '/api/v1/inventory/pool-transfers', {
          body: { masterSku: sku, fromPoolId, toPoolId, quantity, operationId: xfer.opId },
        });
        if (res && res.ok) {
          const d = unwrapData(res) || {};
          xfer.notice = d.replayed
            ? `Đã đồng bộ chuyển ${quantity} ${sku} (replayed).`
            : `Đã chuyển ${quantity} ${sku} (${getPoolDisplayName(state, fromPoolId)} → ${getPoolDisplayName(state, toPoolId)}).`;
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
    }

    async function createPool() {
      const ps = state.pools;
      const nameInput = el('r35-pool-new-name');
      const candidateName = String(nameInput && nameInput.value !== undefined ? nameInput.value : ps.newName || '').trim();
      if (!candidateName) { ps.formError = 'Tên kho phụ không được để trống.'; renderView(); return; }
      if (candidateName !== ps.newName.trim()) ps.newOpId = makeOperationId('pool_create');
      ps.newName = candidateName;
      if (!ps.newOpId) ps.newOpId = makeOperationId('pool_create');
      ps.creating = true;
      ps.formError = null;
      ps.notice = null;
      renderView();
      try {
        const res = await apiRequest('POST', '/api/v1/inventory/pools', { body: { name: candidateName, operationId: ps.newOpId } });
        if (res && res.ok) {
          const d = unwrapData(res) || {};
          const pool = d.pool;
          if (pool && pool.id && !ps.items.some(x => x.id === pool.id)) ps.items.push(pool);
          ps.notice = d.replayed ? `Đã đồng bộ kho phụ "${(pool && pool.name) || candidateName}" (replayed).` : `Đã tạo kho phụ nháp "${(pool && pool.name) || candidateName}".`;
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
    }

    return {
      loadData,
      fetchStockAlertsPage,
      submitThresholdUpdate,
      fetchPoolsPage,
      fetchPoolAllocations,
      ensureRecipeShopsAndPools,
      ensureCatalogWorkspaceLoaded,
      fetchCatalogVariantsPage,
      activateCatalogRecipe,
      activateCurrentRecipe,
      confirmRetireStaleCatalog,
      loadRecipe,
      copyRecipeFrom,
      previewRecipe,
      saveRecipe,
      submitPoolTransfer,
      createPool,
    };
  }

  function hydrateQuickEditPools(s, p, req) {
    const box = el('r35-edit-pools-box'), stEl = el('qe-input-stock');
    const phys = toFiniteNumber(p.stockQuantity ?? p.stock_quantity, 0);
    const resv = Math.max(0, toFiniteNumber(p.reservedQuantity ?? p.reserved_quantity, 0));
    s.quickEditAlloc = { sku: p.sku, origStock: phys, reserved: resv, pools: [], shared: 0, touchedPools: false };
    if (!box) return;
    const map0 = {};
    let sum0 = 0;
    (p.poolBalances || []).forEach(b => { const q = Number(b.quantity || 0); map0[b.poolId] = q; sum0 += q; });
    const draw = (m, sh, rv, tot) => {
      if (tot !== undefined) s.quickEditAlloc.origStock = tot;
      const has = getQuickEditPoolList(s).length > 0;
      box.style.display = has ? 'block' : 'none';
      box.innerHTML = has ? renderQuickEditPoolsHtml(s, m, sh, rv) : '';
      if (has && stEl && tot !== undefined) stEl.value = tot;
    };
    draw(map0, Math.max(0, phys - resv - sum0), resv);
    if (typeof req !== 'function') return;
    req('GET', `/api/v1/inventory/pool-allocations?masterSku=${encodeURIComponent(p.sku)}`).then(r => {
      const m = el('r35-modal-inventory-quick-edit'), o = el('r35-edit-orig-sku');
      if (!r || !r.ok || !r.json || !r.json.data || !m || m.style.display === 'none' || (o && o.value) !== p.sku || s.quickEditAlloc.touchedPools) return;
      const d = r.json.data, lm = {};
      let lsum = 0;
      (d.allocations || []).forEach(a => { const q = Number(a.quantity || 0); lm[a.poolId] = q; lsum += q; });
      const lr = toFiniteNumber(d.reserved, resv), lp = toFiniteNumber(d.physical, phys);
      draw(lm, Math.max(0, toFiniteNumber(d.unallocatedAvailable, lp - lr - lsum)), lr, lp);
    }).catch(() => {});
  }

  function formatCardPoolChips(p) {
    const pos = (Array.isArray(p && p.poolBalances) ? p.poolBalances : []).filter(b => b && Number(b.quantity) > 0);
    return pos.length ? pos.map(b => `<span class="shv-sx-pool-chip">${escapeHtml(b.poolName || b.poolId)}: ${formatNum(b.quantity)}</span>`).join('') : '';
  }

  function getQuickEditPoolList(s) {
    return Array.isArray(s.activePools) && s.activePools.length > 0 ? s.activePools : getActivePools(s);
  }

  function renderQuickEditPoolsHtml(s, allocMap, sharedQty, reservedQty) {
    const mp = getQuickEditPoolList(s).map((p, i) => ({
      id: p.id, name: p.name, inputId: `r35-edit-pool-qty-${i}`,
      quantity: Math.max(0, toFiniteNumber(allocMap && allocMap[p.id], 0)),
    }));
    const prev = s.quickEditAlloc || {};
    s.quickEditAlloc = {
      sku: prev.sku || '', origStock: prev.origStock,
      reserved: Math.max(0, toFiniteNumber(reservedQty, 0)),
      pools: mp, shared: Math.max(0, toFiniteNumber(sharedQty, 0)), touchedPools: false,
    };
    const cells = mp.map((x, i) => `<div class="r35-form-group"><label class="r35-label" for="${x.inputId}">Kho ${i + 1} (${escapeHtml(x.name)})</label><input type="number" id="${x.inputId}" data-pool-id="${escapeHtml(x.id)}" class="r35-input shv-qe-pool-input" min="0" value="${x.quantity}" oninput="OmiHubInventory.syncQuickEditTotal('pool')" /></div>`);
    cells.push(`<div class="r35-form-group"><label class="r35-label" for="r35-edit-shared-stock">Kho chung (chưa chia)</label><input type="number" id="r35-edit-shared-stock" class="r35-input" min="0" value="${s.quickEditAlloc.shared}" oninput="OmiHubInventory.syncQuickEditTotal('pool')" /></div>`);
    const note = s.quickEditAlloc.reserved > 0 ? `<span>Đang giữ đơn: <strong>${formatNum(s.quickEditAlloc.reserved)}</strong></span>` : '<span>Cộng thẳng từng kho → Tổng tồn</span>';
    return `<div class="shv-qe-pool-title"><span>🏬 Tồn kho theo từng kho</span>${note}</div><div class="shv-qe-grid-2">${cells.join('')}</div>`;
  }

  function readQuickEditPoolInputs(s) {
    const qa = s.quickEditAlloc || { pools: [], reserved: 0, shared: 0 };
    const entries = (qa.pools || []).map(mp => {
      const inp = el(mp.inputId);
      return { poolId: mp.id, quantity: inp ? Math.max(0, Math.trunc(toFiniteNumber(inp.value, mp.quantity))) : mp.quantity };
    });
    const shEl = el('r35-edit-shared-stock');
    const shared = shEl ? Math.max(0, Math.trunc(toFiniteNumber(shEl.value, qa.shared))) : Math.max(0, toFiniteNumber(qa.shared, 0));
    return { entries, shared, reserved: Math.max(0, toFiniteNumber(qa.reserved, 0)) };
  }

  function syncQuickEditTotal(s, src) {
    const qa = s.quickEditAlloc || { pools: [], reserved: 0, shared: 0, touchedPools: false };
    const { entries, shared, reserved } = readQuickEditPoolInputs(s);
    const sum = entries.reduce((a, e) => a + e.quantity, 0), stEl = el('qe-input-stock'), shEl = el('r35-edit-shared-stock');
    if (src === 'pool') { qa.touchedPools = true; if (stEl) stEl.value = String(sum + shared + reserved); }
    else if (src === 'total' && stEl) {
      qa.touchedPools = true;
      const next = Math.max(0, Math.trunc(toFiniteNumber(stEl.value, 0)) - reserved - sum);
      qa.shared = next;
      if (shEl) shEl.value = String(next);
    }
  }

  function buildQuickEditPayload(s) {
    const v = id => { const n = el(id); return n ? n.value : ''; };
    const origSku = String(v('r35-edit-orig-sku') || v('r35-edit-sku')).trim();
    const typedSku = String(v('r35-edit-sku')).trim(), poolId = String(v('r35-edit-pool-id')).trim(), nmEl = el('r35-edit-name'), nm = nmEl ? String(nmEl.value || '').trim() : '';
    if (nmEl && !nm) return { origSku, error: 'Tên sản phẩm không được để trống.' };
    const stockVal = Number(v('qe-input-stock') || 0);
    const payload = {
      shelfLocation: String(v('r35-edit-location') || ''),
      stockQuantity: stockVal,
      sellingPrice: Number(v('r35-edit-price') || 0),
      costPrice: Number(v('r35-edit-cost') || 0),
      minStockAlert: Number(v('r35-edit-alert') || 0),
    };
    if (nm) payload.productName = nm;
    if (typedSku && typedSku !== origSku) payload.newSku = typedSku;
    const qa = s.quickEditAlloc || {}, hasUi = Array.isArray(qa.pools) && qa.pools.length > 0 && Boolean(el('r35-edit-shared-stock'));
    const hasOrig = qa.origStock !== undefined && qa.origStock !== null;
    const stockChanged = !hasOrig || stockVal !== Number(qa.origStock);
    if (poolId && !qa.touchedPools) payload.poolId = poolId;
    else if (hasUi && (qa.touchedPools || stockChanged)) {
      const rd = readQuickEditPoolInputs(s);
      const minTot = rd.entries.reduce((a, e) => a + e.quantity, 0) + rd.reserved;
      if (!Number.isFinite(stockVal) || stockVal < minTot) return { origSku, error: `Tổng tồn nhỏ hơn tổng đã chia các kho + giữ đơn (${minTot}). Vui lòng giảm từng kho trước.` };
      payload.poolBalances = rd.entries;
      payload.sharedQuantity = rd.shared;
      payload.stockQuantity = minTot + rd.shared;
    } else if (!qa.touchedPools && !stockChanged && hasOrig && Number(qa.origStock) < 0) delete payload.stockQuantity;
    return { origSku, payload };
  }

  window.OmiHubInventoryCoreState = {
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
    escapeCsvCell,
    STOCKTAKE_CSV_HEADERS,
    buildStocktakeCsv,
    formatVnd,
    formatNum,
    getAuthToken,
    apiRequest,
    unwrapData,
    INVENTORY_ERROR_MESSAGES,
    extractErrorInfo,
    getCurrentStaffRole,
    el,
    thumbHtml,
    msgBox,
    formatShopOptionLabel,
    shopSelectOpts,
    getActivePools,
    getPoolDisplayName,
    syncModalPoolSelectors,
    resetRecipeTargetDraft,
    isCatalogEligibleShop,
    getShopCatalogKey,
    formatCardPoolChips,
    hydrateQuickEditPools,
    getQuickEditPoolList,
    renderQuickEditPoolsHtml,
    readQuickEditPoolInputs,
    syncQuickEditTotal,
    buildQuickEditPayload,
    createApiActions,
  };
})(typeof window !== 'undefined' ? window : globalThis);
