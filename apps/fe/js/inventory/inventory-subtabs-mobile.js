/**
 * =========================================================================
 * OMIHUB ERP — INVENTORY SUB-TABS MOBILE CARDS & 1:1 AUTO-MATCH ACTIONS
 * File: analytics/apps/fe/js/inventory/inventory-subtabs-mobile.js
 * Renders zero-table vertical cards on <=768px for Catalog, Stock Alerts,
 * Pool Allocations, and Recipe Picklist, plus 1-click 1:1 SKU auto-activation.
 * =========================================================================
 */
(function (window) {
  'use strict';

  let catalogSearchTimer = null;
  let skuPickerTimer = null;
  let modalSessionSeq = 0;
  const skuMetaCache = new Map();
  const skuPickerState = {
    query: '',
    lastServerQuery: null,
    fetchedAllOnce: false,
    loading: false,
    error: null,
    items: [],
    reqSeq: 0,
    copyOpen: false,
    quickCreateOpen: false,
    quickCreateSku: '',
    quickCreateName: '',
    quickCreatePrice: '0',
    quickCreateStock: '0',
    quickCreateSaving: false,
    quickCreateError: null,
    modalUnlinkConfirm: false,
  };

  function getCore() {
    return window.OmiHubInventoryCoreState || {};
  }

  function esc(v) {
    const core = getCore();
    if (typeof core.escapeHtml === 'function') return core.escapeHtml(v);
    return String(v == null ? '' : v)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function fNum(n) {
    const core = getCore();
    return typeof core.formatNum === 'function' ? core.formatNum(n) : String(Number(n) || 0);
  }

  function fVnd(n) {
    const core = getCore();
    return typeof core.formatVnd === 'function' ? core.formatVnd(n) : `${fNum(n)} đ`;
  }

  function fDate(ms) {
    const core = getCore();
    return typeof core.formatDateTimeVn === 'function' ? core.formatDateTimeVn(ms) : String(ms || '—');
  }

  function toNum(v, fb) {
    const core = getCore();
    return typeof core.toFiniteNumber === 'function' ? core.toFiniteNumber(v, fb) : (Number.isFinite(Number(v)) ? Number(v) : (fb || 0));
  }

  function thumb(url, alt) {
    const core = getCore();
    return typeof core.thumbHtml === 'function' ? core.thumbHtml(url, alt) : '';
  }

  function syncSkuMetaCache(state, cat) {
    const prods = state && Array.isArray(state.products) ? state.products : [];
    for (let i = 0; i < prods.length; i++) {
      const p = prods[i];
      if (!p || !p.sku) continue;
      skuMetaCache.set(String(p.sku), {
        sku: String(p.sku),
        productName: String(p.productName || p.product_name || p.sku),
        variantName: String(p.variantName || p.variant_name || ''),
        available: p.availableStock != null ? toNum(p.availableStock, 0) : Math.max(0, toNum(p.stockQuantity ?? p.stock_quantity, 0) - toNum(p.reservedQuantity ?? p.reserved_quantity, 0)),
        imageUrl: String(p.imageUrl || p.image_url || ''),
      });
    }
    const catMeta = cat && cat.masterSkuMeta && typeof cat.masterSkuMeta === 'object' ? cat.masterSkuMeta : null;
    if (catMeta) {
      const keys = Object.keys(catMeta);
      for (let i = 0; i < keys.length; i++) {
        const k = keys[i];
        const m = catMeta[k];
        if (!k || !m) continue;
        const prev = skuMetaCache.get(k) || {};
        skuMetaCache.set(k, {
          sku: k,
          productName: String(m.productName || prev.productName || k),
          variantName: prev.variantName || '',
          available: m.available !== undefined && m.available !== null ? toNum(m.available, 0) : (prev.available ?? null),
          imageUrl: prev.imageUrl || '',
        });
      }
    }
    const pickerList = Array.isArray(skuPickerState.items) ? skuPickerState.items : [];
    for (let i = 0; i < pickerList.length; i++) {
      const p = pickerList[i];
      if (!p || !p.sku) continue;
      skuMetaCache.set(String(p.sku), p);
    }
  }

  function resolveCatalogMappingState(item) {
    const raw = String(item && (item.mappingState || item.mapping_state) || '').trim().toUpperCase();
    const st = String(item && item.status || '').trim().toUpperCase();
    if (raw === 'STALE' || raw === 'RETIRED' || item?.isStale === true || item?.stale === true || item?.retired === true || st === 'STALE' || st === 'RETIRED') {
      return 'STALE';
    }
    if (raw === 'ACTIVE' || item?.activeVersion || item?.active_version) return 'ACTIVE';
    if (item?.unlinkedManually === true || raw === 'PENDING_MAPPING') return 'PENDING_MAPPING';
    if (raw === 'DRAFT' || (item?.draftVersion !== null && item?.draftVersion !== undefined)) return 'DRAFT';
    return 'PENDING_MAPPING';
  }

  function describeCatalogMappingBadge(item, mapState) {
    const comps = Array.isArray(item && item.activeComponents) ? item.activeComponents : [];
    const extSku = String(item && item.externalSku || '').trim();
    const matched = String(item && item.matchedMasterSku || '').trim();
    if (mapState === 'STALE') {
      return { cls: 'r35-badge-missing', label: 'Ngừng bán' };
    }
    if (mapState === 'ACTIVE') {
      if (comps.length > 1) {
        return { cls: 'r35-badge-verified', label: `Combo (${comps.length} SKU)` };
      }
      if (comps.length === 1) {
        const c = comps[0];
        const qtyTag = Number(c.quantity) > 1 ? ` x${c.quantity}` : '';
        return { cls: 'r35-badge-verified', label: `Đã khớp: ${c.masterSku}${qtyTag}` };
      }
      return { cls: 'r35-badge-verified', label: `Đã khớp${item && item.activeVersion ? ` v${item.activeVersion}` : ''}` };
    }
    if (mapState === 'DRAFT') {
      return { cls: 'r35-badge-draft', label: `Bản nháp${item && item.draftVersion ? ` v${item.draftVersion}` : ''}` };
    }
    if (item && item.unlinkedManually) {
      return { cls: 'r35-badge-pending', label: matched ? `Đã gỡ · Gợi ý (${matched})` : 'Đã gỡ liên kết' };
    }
    if (matched) {
      return { cls: 'r35-badge-draft', label: `Trùng mã kho (${matched})` };
    }
    if (!extSku) {
      return { cls: 'r35-badge-pending', label: 'Chưa có mã SKU sàn' };
    }
    return { cls: 'r35-badge-pending', label: 'Chưa liên kết kho' };
  }

  function formatVariantNamePill(item) {
    const rawVar = String(item && item.variantName || '').trim();
    return rawVar
      ? `<div class="shv-cat-variant-pill">Phân loại: <strong>${esc(rawVar)}</strong></div>`
      : '<div class="shv-cat-variant-pill is-default">Phân loại: <strong>Mặc định (1 phân loại)</strong></div>';
  }

  function renderCatalogComponentChips(item, mapState) {
    const activeComps = Array.isArray(item && item.activeComponents) ? item.activeComponents : [];
    const draftComps = Array.isArray(item && item.draftComponents) ? item.draftComponents : [];
    const matched = String(item && item.matchedMasterSku || '').trim();
    const listToShow = mapState === 'ACTIVE' && activeComps.length > 0 ? activeComps : draftComps;
    const renderChip = function (c, isDraft) {
      const sku = String(c && c.masterSku || '').trim();
      const qty = Math.max(1, toNum(c && c.quantity, 1));
      const meta = skuMetaCache.get(sku);
      const nameStr = meta && meta.productName && meta.productName !== sku ? ` · ${meta.productName}` : '';
      const stockStr = meta && meta.available !== null && meta.available !== undefined ? ` (Tồn: ${fNum(meta.available)})` : '';
      return `<div class="shv-cat-comp-chip${isDraft ? ' is-draft' : ''}"><span class="shv-cat-comp-qty">${esc(String(qty))}×</span> <code>${esc(sku)}</code><span class="shv-cat-comp-name">${esc(nameStr)}${esc(stockStr)}</span></div>`;
    };
    const blocks = [];
    if (listToShow.length > 0) {
      const isDraftList = mapState !== 'ACTIVE';
      blocks.push(`<div class="shv-cat-comp-list">${listToShow.map(c => renderChip(c, isDraftList)).join('')}</div>`);
    }
    if (mapState === 'ACTIVE' && Number(item && item.draftVersion) > Number(item && item.activeVersion || 0) && draftComps.length > 0) {
      blocks.push(`<div class="shv-cat-draft-note">Có bản nháp mới v${esc(String(item.draftVersion))} chưa kích hoạt (${draftComps.map(c => `${esc(String(c.quantity))}× ${esc(c.masterSku)}`).join(', ')})</div>`);
    }
    if (mapState === 'PENDING_MAPPING' && matched && listToShow.length === 0) {
      const meta = skuMetaCache.get(matched);
      const hintName = meta && meta.productName && meta.productName !== matched ? ` — ${meta.productName}` : '';
      const hintStock = meta && meta.available !== null && meta.available !== undefined ? ` (Tồn: ${fNum(meta.available)})` : '';
      blocks.push(`<div class="shv-cat-match-hint">Gợi ý khớp sẵn: <code>${esc(matched)}</code>${esc(hintName)}${esc(hintStock)}</div>`);
    }
    if (blocks.length === 0 && mapState === 'PENDING_MAPPING') {
      blocks.push('<div class="r35-muted" style="font-size:11.5px;margin-top:4px;">Chưa liên kết SKU kho — bấm "Chọn SKU kho" để chọn sản phẩm trong kho.</div>');
    }
    return blocks.join('');
  }

  function renderCatalogMobileCards(cat, activeChannel, activeShopId, visibleItems) {
    syncSkuMetaCache(null, cat);
    if (cat.loading && (!cat.items || cat.items.length === 0)) {
      return '<div id="r35-catalog-mobile-list" class="shv-sub-mobile-list"><div class="shv-sub-card r35-tc r35-sub">Đang tải danh mục sản phẩm sàn...</div></div>';
    }
    if (!cat.shopKey) {
      return '<div id="r35-catalog-mobile-list" class="shv-sub-mobile-list"><div class="shv-sub-card r35-tc r35-sub">Chọn gian hàng bên trên để xem sản phẩm từ sàn và liên kết SKU.</div></div>';
    }
    if (!visibleItems || visibleItems.length === 0) {
      return '<div id="r35-catalog-mobile-list" class="shv-sub-mobile-list"><div class="shv-sub-card r35-tc r35-sub">Không có sản phẩm nào phù hợp từ khóa / bộ lọc hiện tại.</div></div>';
    }

    const cards = visibleItems.map(function (item) {
      const itemId = String(item.externalItemId || item.item_id || '').trim();
      const varId = String(item.externalVariantId || item.variant_id || '').trim();
      const extSku = String(item.externalSku || '').trim();
      const matched = String(item.matchedMasterSku || '').trim();
      const mapState = resolveCatalogMappingState(item);
      const badge = describeCatalogMappingBadge(item, mapState);
      const mktStockText = item.stockQuantity === null || item.stockQuantity === undefined ? 'Chưa có' : fNum(item.stockQuantity);
      const priceText = item.price === null || item.price === undefined ? '—' : fVnd(item.price);
      const key = `${activeChannel}::${activeShopId}::${itemId}::${varId}`;
      const isActivating = cat.activatingKey === key;
      const isUnlinking = cat.unlinkingKey === key;
      const isUnlinkConfirm = cat.unlinkConfirmKey === key;
      const isQuickCreating = cat.quickCreatingKey === key;
      const canPromote = mapState === 'DRAFT';
      const canUnlink = mapState === 'ACTIVE' || mapState === 'DRAFT';
      const canRetire = mapState !== 'STALE';

      let primaryBtn = '';
      if (canPromote) {
        primaryBtn = `<button type="button" class="r35-btn r35-btn-sm r35-btn-primary" data-action="activate-recipe" data-channel="${esc(activeChannel)}" data-shop-id="${esc(activeShopId)}" data-item-id="${esc(itemId)}" data-variant-id="${esc(varId)}" data-version="${esc(String(item.draftVersion || 1))}" ${isActivating ? 'disabled' : ''} onclick="OmiHubInventory.activateCatalogRecipe(this.getAttribute('data-channel'),this.getAttribute('data-shop-id'),this.getAttribute('data-item-id'),this.getAttribute('data-variant-id'),Number(this.getAttribute('data-version')))">${isActivating ? 'Đang áp dụng...' : 'Áp dụng liên kết'}</button>`;
      } else if (mapState === 'PENDING_MAPPING' && matched) {
        primaryBtn = `<button type="button" class="r35-btn r35-btn-sm r35-btn-primary" data-action="auto-activate-single" data-channel="${esc(activeChannel)}" data-shop-id="${esc(activeShopId)}" data-item-id="${esc(itemId)}" data-variant-id="${esc(varId)}" ${isActivating ? 'disabled' : ''} onclick="OmiHubInventory.autoActivateCatalogExact(this.getAttribute('data-channel'),this.getAttribute('data-shop-id'),this.getAttribute('data-item-id'),this.getAttribute('data-variant-id'))">${isActivating ? 'Đang khớp...' : 'Khớp ngay'}</button>`;
      } else if (mapState === 'PENDING_MAPPING' && extSku && !matched) {
        primaryBtn = `<button type="button" class="r35-btn r35-btn-sm r35-btn-primary" data-action="quick-create-sku" data-channel="${esc(activeChannel)}" data-shop-id="${esc(activeShopId)}" data-item-id="${esc(itemId)}" data-variant-id="${esc(varId)}" data-sku="${esc(extSku)}" data-title="${esc(item.title || extSku)}" data-price="${esc(String(item.price ?? 0))}" ${isQuickCreating ? 'disabled' : ''} onclick="OmiHubInventory.quickCreateCatalogSku(this.getAttribute('data-channel'),this.getAttribute('data-shop-id'),this.getAttribute('data-item-id'),this.getAttribute('data-variant-id'),this.getAttribute('data-sku'),this.getAttribute('data-title'),this.getAttribute('data-price'))">${isQuickCreating ? 'Đang tạo...' : '+ Tạo SKU & Khớp'}</button>`;
      }

      const bindLabel = canUnlink ? 'Đổi / Sửa SKU' : 'Chọn SKU kho';
      const bindBtn = `<button type="button" class="r35-btn r35-btn-sm" data-action="bind-recipe" data-channel="${esc(activeChannel)}" data-shop-id="${esc(activeShopId)}" data-item-id="${esc(itemId)}" data-variant-id="${esc(varId)}" onclick="OmiHubInventory.bindCatalogVariantToRecipe(this.getAttribute('data-channel'),this.getAttribute('data-shop-id'),this.getAttribute('data-item-id'),this.getAttribute('data-variant-id'))">${bindLabel}</button>`;
      const unlinkBtn = canUnlink
        ? (isUnlinkConfirm
            ? `<button type="button" class="r35-btn r35-btn-sm r35-btn-danger" data-action="confirm-unlink" data-channel="${esc(activeChannel)}" data-shop-id="${esc(activeShopId)}" data-item-id="${esc(itemId)}" data-variant-id="${esc(varId)}" ${isUnlinking ? 'disabled' : ''} onclick="OmiHubInventory.unlinkCatalogRecipe(this.getAttribute('data-channel'),this.getAttribute('data-shop-id'),this.getAttribute('data-item-id'),this.getAttribute('data-variant-id'))">${isUnlinking ? 'Đang gỡ...' : 'Xác nhận gỡ'}</button><button type="button" class="r35-btn r35-btn-sm" data-action="cancel-unlink" onclick="OmiHubInventory.cancelCatalogUnlink()">Hủy</button>`
            : `<button type="button" class="r35-btn r35-btn-sm shv-btn-unlink" data-action="request-unlink" data-channel="${esc(activeChannel)}" data-shop-id="${esc(activeShopId)}" data-item-id="${esc(itemId)}" data-variant-id="${esc(varId)}" onclick="OmiHubInventory.requestCatalogUnlink(this.getAttribute('data-channel'),this.getAttribute('data-shop-id'),this.getAttribute('data-item-id'),this.getAttribute('data-variant-id'))">Gỡ liên kết</button>`)
        : '';
      const retireBtn = canRetire
        ? `<button type="button" class="r35-btn r35-btn-sm r35-btn-danger" data-action="retire-stale" data-item-id="${esc(itemId)}" data-variant-id="${esc(varId)}" onclick="OmiHubInventory.requestRetireStaleCatalog('single',this.getAttribute('data-item-id'),this.getAttribute('data-variant-id'))">Ẩn mẫu này</button>`
        : '';

      return `<div class="shv-sub-card" data-catalog-item="${esc(itemId)}" data-catalog-variant="${esc(varId)}" data-mapping-state="${esc(mapState)}">
<div class="shv-sub-card-head">
${thumb(item.imageUrl || item.itemImageUrl, item.title || itemId)}
<div class="shv-sub-card-body">
<div class="shv-sub-card-title">${esc(item.title || itemId)}</div>
${formatVariantNamePill(item)}
<div class="r35-muted" title="ID sản phẩm: ${esc(itemId)} · ID phân loại: ${esc(varId)}">SKU sàn: <strong>${extSku ? esc(extSku) : 'Chưa có'}</strong> · ${esc(fDate(item.changedAt))}</div>
</div>
</div>
<div class="shv-sub-card-status"><span class="r35-badge ${badge.cls}">${esc(badge.label)}</span></div>
${renderCatalogComponentChips(item, mapState)}
<div class="shv-sub-card-metrics">
<div class="shv-sub-metric"><span>Tồn sàn</span><strong>${esc(mktStockText)}</strong></div>
<div class="shv-sub-metric"><span>Giá sàn</span><strong>${esc(priceText)}</strong></div>
</div>
<div class="shv-sub-card-actions">${primaryBtn}${bindBtn}${unlinkBtn}${retireBtn}</div>
</div>`;
    }).join('');

    return `<div id="r35-catalog-mobile-list" class="shv-sub-mobile-list">${cards}</div>`;
  }

  function renderAlertsMobileCards(al, collisionMap, opts) {
    const core = getCore();
    const renderWarn = typeof core.renderSkuCaseWarnBadge === 'function' ? core.renderSkuCaseWarnBadge : function () { return ''; };
    const prefix = opts && opts.idPrefix ? String(opts.idPrefix) : 'r35-';
    if (al.loading && (!al.items || al.items.length === 0)) {
      return `<div id="${prefix}alerts-mobile-list" class="shv-sub-mobile-list"><div class="shv-sub-card r35-tc r35-sub">Đang quét cảnh báo tồn thấp từ Core API...</div></div>`;
    }
    if (!al.items || al.items.length === 0) {
      const emptyMsg = al.filter && al.filter !== 'ALL'
        ? 'Không có SKU nào khớp bộ lọc trạng thái trong các trang đã quét.'
        : al.nextCursor
          ? 'Trang vừa rồi không có SKU cảnh báo — bấm "Tải thêm trang tiếp theo" bên dưới.'
          : 'Không có sản phẩm nào dưới ngưỡng hoặc hết hàng.';
      return `<div id="${prefix}alerts-mobile-list" class="shv-sub-mobile-list"><div class="shv-sub-card r35-tc r35-sub">${emptyMsg}</div></div>`;
    }
    const cards = al.items.map(function (item) {
      const badgeCls = item.state === 'OUT_OF_STOCK' ? 'r35-badge-missing' : item.state === 'LOW_STOCK' ? 'r35-badge-low' : 'r35-badge-reconcile';
      const badgeText = item.state === 'OUT_OF_STOCK' ? 'Hết hàng' : item.state === 'LOW_STOCK' ? 'Sắp hết' : 'Cần đối soát';
      const isEditing = al.editingSku === item.masterSku;
      const canDel = Number(item.physical || 0) === 0 && Number(item.reserved || 0) === 0;
      const editControls = isEditing
        ? `<div class="shv-sub-card-edit-row"><label class="r35-label" for="${prefix}alert-row-input">Ngưỡng cảnh báo mới</label><input type="number" id="${prefix}alert-row-input" class="r35-input" min="0" step="1" value="${esc(al.editValue)}" oninput="OmiHubInventory.updateAlertTabEditValue(this.value)" /></div><div class="shv-sub-card-actions"><button type="button" class="r35-btn r35-btn-sm r35-btn-primary" ${al.savingSku === item.masterSku ? 'disabled' : ''} data-sku="${esc(item.masterSku)}" onclick="OmiHubInventory.saveAlertTabThreshold(this.getAttribute('data-sku'))">Lưu ngưỡng</button><button type="button" class="r35-btn r35-btn-sm" onclick="OmiHubInventory.cancelAlertTabEdit()">Hủy</button></div>`
        : `<div class="shv-sub-card-actions"><button type="button" class="r35-btn r35-btn-sm" data-sku="${esc(item.masterSku)}" data-threshold="${esc(String(item.threshold))}" onclick="OmiHubInventory.startAlertTabEdit(this.getAttribute('data-sku'),Number(this.getAttribute('data-threshold')))">Sửa ngưỡng</button><button type="button" class="r35-btn r35-btn-sm r35-btn-danger" data-action="delete-sku" data-sku="${esc(item.masterSku)}" onclick="OmiHubInventory.requestDeleteProduct(this.getAttribute('data-sku'))">${canDel ? 'Xóa' : 'Ẩn'}</button></div>`;
      return `<div class="shv-sub-card" data-alert-sku="${esc(item.masterSku)}">
<div class="r35-flex-between" style="gap:8px;align-items:flex-start;">
<div style="min-width:0;"><div class="shv-sub-card-title">${esc(item.productName || item.masterSku)}</div><div class="r35-muted">SKU: <code>${esc(item.masterSku)}</code></div>${renderWarn(item.masterSku, collisionMap)}</div>
<span class="r35-badge ${badgeCls}">${esc(badgeText)}</span>
</div>
<div class="shv-sub-card-metrics shv-sub-card-metrics-4">
<div class="shv-sub-metric"><span>Vật lý</span><strong>${esc(fNum(item.physical))}</strong></div>
<div class="shv-sub-metric"><span>Giữ đơn</span><strong style="color:#d97706;">${esc(fNum(item.reserved))}</strong></div>
<div class="shv-sub-metric"><span>Khả dụng</span><strong style="color:#15803d;">${item.available == null ? 'Đối soát' : esc(fNum(item.available))}</strong></div>
<div class="shv-sub-metric"><span>Ngưỡng</span><strong>${item.threshold === 0 ? 'Tắt (0)' : esc(fNum(item.threshold))}</strong></div>
</div>
${editControls}
</div>`;
    }).join('');
    return `<div id="${prefix}alerts-mobile-list" class="shv-sub-mobile-list">${cards}</div>`;
  }

  function renderPoolsAllocMobileCards(alloc, scopeFilter, getPoolDisplayName) {
    const physicalTotal = toNum(alloc && alloc.physical, 0);
    const items = [];
    if (scopeFilter === 'ALL') {
      items.push({
        title: 'Tổng kho vật lý',
        tag: 'Tổng kho',
        badgeCls: 'r35-badge-verified',
        qty: fNum(alloc.physical),
        res: fNum(alloc.reserved),
        avail: fNum(Math.max(0, physicalTotal - toNum(alloc.reserved, 0))),
      });
    }
    (alloc && Array.isArray(alloc.allocations) ? alloc.allocations : [])
      .filter(a => scopeFilter === 'ALL' || (scopeFilter !== 'UNALLOCATED' && a.poolId === scopeFilter))
      .forEach(a => {
        const pr = toNum(a.reserved, 0);
        const pa = Math.max(0, toNum(a.quantity, 0) - pr);
        const pct = physicalTotal > 0 ? Math.round((toNum(a.quantity, 0) / physicalTotal) * 100) : 0;
        const name = typeof getPoolDisplayName === 'function' ? getPoolDisplayName(a.poolId) : a.poolId;
        items.push({
          title: `${name} (${a.poolId})`,
          tag: `${pct}% tổng kho`,
          badgeCls: 'r35-badge-draft',
          qty: fNum(a.quantity),
          res: fNum(pr),
          avail: fNum(pa),
        });
      });
    if (scopeFilter === 'ALL' || scopeFilter === 'UNALLOCATED') {
      items.push({
        title: 'Chưa phân bổ (Kho chung)',
        tag: 'Kho chung',
        badgeCls: 'r35-badge-neutral',
        qty: alloc.unallocatedPhysical === null ? 'Cần đối soát' : fNum(alloc.unallocatedPhysical),
        res: alloc.unallocatedReserved === null ? '—' : fNum(alloc.unallocatedReserved),
        avail: alloc.unallocatedAvailable === null ? 'Cần đối soát' : fNum(alloc.unallocatedAvailable),
      });
    }
    if (items.length === 0) {
      return '<div id="r35-pool-allocations-mobile-list" class="shv-sub-mobile-list"><div class="shv-sub-card r35-tc r35-sub">Chưa phân bổ đơn vị nào vào kho phụ đang lọc.</div></div>';
    }
    const html = items.map(it => `<div class="shv-sub-card">
<div class="r35-flex-between"><strong style="font-size:13px;color:#0f172a;">${esc(it.title)}</strong><span class="r35-badge ${it.badgeCls}">${esc(it.tag)}</span></div>
<div class="shv-sub-card-metrics shv-sub-card-metrics-3">
<div class="shv-sub-metric"><span>Phân bổ</span><strong>${esc(it.qty)}</strong></div>
<div class="shv-sub-metric"><span>Giữ đơn</span><strong style="color:#d97706;">${esc(it.res)}</strong></div>
<div class="shv-sub-metric"><span>Khả dụng</span><strong style="color:#15803d;">${esc(it.avail)}</strong></div>
</div>
</div>`).join('');
    return `<div id="r35-pool-allocations-mobile-list" class="shv-sub-mobile-list">${html}</div>`;
  }

  function renderRecipePicklistMobileCards(pr) {
    const comps = (pr && pr.components) || [];
    if (comps.length === 0) {
      return '<div id="r35-recipe-picklist-mobile-list" class="shv-sub-mobile-list"><div class="shv-sub-card r35-tc r35-sub">Chưa có thành phần SKU vật lý nào.</div></div>';
    }
    const html = comps.map(c => `<div class="shv-sub-card">
<div class="r35-flex-between" style="gap:8px;">
<div><code>${esc(c.masterSku)}</code><div class="r35-muted">${esc(c.productName || 'Chưa có trong kho')}</div></div>
<span class="r35-badge ${c.state === 'READY' ? 'r35-badge-verified' : c.state === 'PENDING_MAPPING' ? 'r35-badge-pending' : 'r35-badge-reconcile'}">${esc(c.state)}</span>
</div>
<div class="shv-sub-card-metrics shv-sub-card-metrics-4">
<div class="shv-sub-metric"><span>SL/bộ</span><strong>${esc(fNum(c.quantity))}</strong></div>
<div class="shv-sub-metric"><span>Nhặt</span><strong>${esc(fNum(c.requiredQuantity))}</strong></div>
<div class="shv-sub-metric"><span>Khả dụng</span><strong>${c.available == null ? '—' : esc(fNum(c.available))}</strong></div>
<div class="shv-sub-metric"><span>Tối đa</span><strong>${c.sellableSets == null ? '—' : esc(fNum(c.sellableSets))}</strong></div>
</div>
</div>`).join('');
    return `<div id="r35-recipe-picklist-mobile-list" class="shv-sub-mobile-list">${html}</div>`;
  }

  async function autoActivateCatalogExact(ctx, chOpt, sidOpt, iidOpt, vidOpt) {
    const core = getCore();
    const state = ctx.state;
    const cat = state.catalog;
    const parts = String(cat.shopKey || '').split('::');
    const channel = String(chOpt || (parts.length >= 2 ? parts[0] : '') || '').trim();
    const shopId = String(sidOpt || (parts.length >= 2 ? parts.slice(1).join('::') : '') || '').trim();
    const singleKey = iidOpt && vidOpt ? `${channel}::${shopId}::${iidOpt}::${vidOpt}` : null;

    if (singleKey) cat.activatingKey = singleKey;
    else cat.autoActivating = true;
    cat.error = null;
    cat.notice = null;
    ctx.renderView();

    try {
      let totalActivated = 0;
      let lastUnmatched = 0;
      let lastComboSkipped = 0;
      let lastManualUnlinkSkipped = 0;

      if (singleKey) {
        const res = await core.apiRequest('POST', '/api/v1/inventory/recipes/auto-activate-exact', {
          body: { channel, shopId, variants: [{ itemId: iidOpt, variantId: vidOpt }], allowRelink: true },
        });
        if (!res || !res.ok) {
          cat.error = core.sanitizeOperatorText(core.extractErrorInfo(res, 'Không khớp tự động được SKU.').message, 'Không khớp tự động được SKU.');
          return;
        }
        const d = core.unwrapData(res) || {};
        totalActivated = toNum(d.activatedCount, 0);
        lastUnmatched = toNum(d.unmatchedCount, 0);
        lastComboSkipped = toNum(d.skippedDraftComboCount, 0);
        lastManualUnlinkSkipped = toNum(d.skippedManualUnlinkCount, 0);
      } else {
        for (let round = 0; round < 10; round++) {
          const payload = channel && shopId ? { channel, shopId, limit: 150 } : { limit: 150 };
          const res = await core.apiRequest('POST', '/api/v1/inventory/recipes/auto-activate-exact', { body: payload });
          if (!res || !res.ok) {
            cat.error = core.sanitizeOperatorText(core.extractErrorInfo(res, 'Không khớp tự động được danh mục SKU.').message, 'Không khớp tự động được danh mục SKU.');
            if (totalActivated > 0) {
              await ctx.fetchCatalogVariantsPage(null);
            }
            return;
          }
          const d = core.unwrapData(res) || {};
          const roundAct = toNum(d.activatedCount, 0);
          totalActivated += roundAct;
          lastUnmatched = toNum(d.unmatchedCount, 0);
          lastComboSkipped = toNum(d.skippedDraftComboCount, 0);
          lastManualUnlinkSkipped = Math.max(lastManualUnlinkSkipped, toNum(d.skippedManualUnlinkCount, 0));
          if (!d.hasMore || roundAct === 0) break;
        }
      }

      if (totalActivated > 0) {
        const extra = [];
        if (lastUnmatched > 0) extra.push(`${fNum(lastUnmatched)} mã chưa có trong kho`);
        if (lastComboSkipped > 0) extra.push(`${fNum(lastComboSkipped)} nháp Combo giữ nguyên`);
        if (lastManualUnlinkSkipped > 0) extra.push(`${fNum(lastManualUnlinkSkipped)} biến thể đã gỡ tay giữ nguyên`);
        cat.notice = `Đã tự động khớp & kích hoạt ${fNum(totalActivated)} SKU trùng mã${extra.length ? ` (${extra.join(', ')})` : ''}.`;
        await ctx.fetchCatalogVariantsPage(null);
      } else if (lastUnmatched > 0) {
        cat.notice = `Không có SKU trùng mã mới để kích hoạt (${fNum(lastUnmatched)} mã trên sàn chưa có SKU tương ứng trong kho).`;
      } else if (lastComboSkipped > 0) {
        cat.notice = `Đã giữ nguyên ${fNum(lastComboSkipped)} biến thể đang có bản nháp Combo riêng.`;
      } else if (lastManualUnlinkSkipped > 0) {
        cat.notice = `Đã giữ nguyên ${fNum(lastManualUnlinkSkipped)} biến thể bạn đã gỡ liên kết thủ công (bấm "Khớp ngay" từng dòng để liên kết lại).`;
      } else {
        cat.notice = 'Tất cả SKU trùng mã đã được khớp & kích hoạt từ trước.';
      }
    } catch (_) {
      cat.error = 'Mất kết nối máy chủ khi tự động khớp SKU.';
    } finally {
      if (singleKey) cat.activatingKey = null;
      else cat.autoActivating = false;
      ctx.renderView();
    }
  }

  async function quickCreateCatalogSku(ctx, channel, shopId, itemId, variantId, externalSku, title, price) {
    const core = getCore();
    const state = ctx.state;
    const cat = state.catalog;
    const ch = String(channel || '').trim();
    const sid = String(shopId || '').trim();
    const iid = String(itemId || '').trim();
    const vid = String(variantId || '').trim();
    const sku = String(externalSku || '').trim();
    if (!ch || !sid || !iid || !vid || !sku) return;

    const key = `${ch}::${sid}::${iid}::${vid}`;
    cat.quickCreatingKey = key;
    cat.error = null;
    cat.notice = null;
    ctx.renderView();

    try {
      const numPrice = Number(price);
      const createRes = await core.apiRequest('POST', '/api/v1/inventory/products', {
        body: {
          sku,
          productName: String(title || sku).trim() || sku,
          stockQuantity: 0,
          sellingPrice: Number.isFinite(numPrice) && numPrice > 0 ? Math.round(numPrice) : 0,
          costPrice: 0,
          minStockAlert: 5,
          createOnly: true,
        },
      });
      if (!createRes || (!createRes.ok && createRes.status !== 409)) {
        cat.error = core.sanitizeOperatorText(core.extractErrorInfo(createRes, 'Không tạo được SKU vật lý mới.').message, 'Không tạo được SKU vật lý mới.');
        return;
      }
      const alreadyExisted = !createRes.ok && createRes.status === 409;

      const actRes = await core.apiRequest('POST', '/api/v1/inventory/recipes/auto-activate-exact', {
        body: { channel: ch, shopId: sid, variants: [{ itemId: iid, variantId: vid }], allowRelink: true },
      });
      if (!actRes || !actRes.ok) {
        cat.error = core.sanitizeOperatorText(core.extractErrorInfo(actRes, 'Đã kiểm tra SKU nhưng chưa khớp tự động được biến thể.').message, 'Đã kiểm tra SKU nhưng chưa khớp tự động được biến thể.');
        return;
      }
      cat.notice = alreadyExisted
        ? `SKU "${sku}" đã có trong kho — đã khớp với sàn và giữ nguyên tồn kho hiện tại.`
        : `Đã tạo SKU kho "${sku}" (tồn 0) và tự động khớp xong với sàn.`;
      await ctx.fetchCatalogVariantsPage(null);
      if (typeof ctx.loadData === 'function') ctx.loadData();
    } catch (_) {
      cat.error = 'Mất kết nối máy chủ khi tạo nhanh SKU.';
    } finally {
      cat.quickCreatingKey = null;
      ctx.renderView();
    }
  }

  function renderCatalogDesktopTable(cat, activeChannel, activeShopId, visibleItems) {
    syncSkuMetaCache(null, cat);
    const rowsHtml = cat.loading && (!cat.items || cat.items.length === 0)
      ? '<tr><td colspan="5" class="r35-tc r35-sub" style="padding:28px;">Đang tải danh mục sản phẩm sàn...</td></tr>'
      : !cat.shopKey
        ? '<tr><td colspan="5" class="r35-tc r35-sub" style="padding:28px;">Vui lòng chọn gian hàng để xem sản phẩm sàn &amp; liên kết SKU / Combo.</td></tr>'
        : !visibleItems || visibleItems.length === 0
          ? '<tr><td colspan="5" class="r35-tc r35-sub" style="padding:28px;">Không có sản phẩm / phân loại nào phù hợp bộ lọc hiện tại.</td></tr>'
          : visibleItems.map(function (item) {
              const itemId = String(item.externalItemId || item.item_id || '').trim();
              const varId = String(item.externalVariantId || item.variant_id || '').trim();
              const extSku = String(item.externalSku || '').trim();
              const matched = String(item.matchedMasterSku || '').trim();
              const mapState = resolveCatalogMappingState(item);
              const badge = describeCatalogMappingBadge(item, mapState);
              const mktStockText = item.stockQuantity === null || item.stockQuantity === undefined ? 'Không rõ' : fNum(item.stockQuantity);
              const key = `${activeChannel}::${activeShopId}::${itemId}::${varId}`;
              const isActivating = cat.activatingKey === key;
              const isUnlinking = cat.unlinkingKey === key;
              const isUnlinkConfirm = cat.unlinkConfirmKey === key;
              const isQuick = cat.quickCreatingKey === key;
              const canPromote = mapState === 'DRAFT';
              const canUnlink = mapState === 'ACTIVE' || mapState === 'DRAFT';
              const canRetire = mapState !== 'STALE';
              const matchBtn = !canPromote && mapState === 'PENDING_MAPPING' && matched
                ? `<button type="button" class="r35-btn r35-btn-sm r35-btn-primary" data-action="auto-activate-single" data-channel="${esc(activeChannel)}" data-shop-id="${esc(activeShopId)}" data-item-id="${esc(itemId)}" data-variant-id="${esc(varId)}" ${isActivating ? 'disabled' : ''} onclick="OmiHubInventory.autoActivateCatalogExact(this.getAttribute('data-channel'),this.getAttribute('data-shop-id'),this.getAttribute('data-item-id'),this.getAttribute('data-variant-id'))">${isActivating ? 'Đang khớp...' : 'Khớp ngay'}</button>`
                : !canPromote && mapState === 'PENDING_MAPPING' && extSku && !matched
                  ? `<button type="button" class="r35-btn r35-btn-sm r35-btn-primary" data-action="quick-create-sku" data-channel="${esc(activeChannel)}" data-shop-id="${esc(activeShopId)}" data-item-id="${esc(itemId)}" data-variant-id="${esc(varId)}" data-sku="${esc(extSku)}" data-title="${esc(item.title || extSku)}" data-price="${esc(String(item.price ?? 0))}" ${isQuick ? 'disabled' : ''} onclick="OmiHubInventory.quickCreateCatalogSku(this.getAttribute('data-channel'),this.getAttribute('data-shop-id'),this.getAttribute('data-item-id'),this.getAttribute('data-variant-id'),this.getAttribute('data-sku'),this.getAttribute('data-title'),this.getAttribute('data-price'))">${isQuick ? 'Đang tạo...' : '+ Tạo SKU & Khớp'}</button>`
                  : '';
              const bindLabel = canUnlink ? 'Đổi / Sửa SKU' : 'Chọn SKU kho';
              const unlinkBtn = canUnlink
                ? (isUnlinkConfirm
                    ? `<button type="button" class="r35-btn r35-btn-sm r35-btn-danger" data-action="confirm-unlink" data-channel="${esc(activeChannel)}" data-shop-id="${esc(activeShopId)}" data-item-id="${esc(itemId)}" data-variant-id="${esc(varId)}" ${isUnlinking ? 'disabled' : ''} onclick="OmiHubInventory.unlinkCatalogRecipe(this.getAttribute('data-channel'),this.getAttribute('data-shop-id'),this.getAttribute('data-item-id'),this.getAttribute('data-variant-id'))">${isUnlinking ? 'Đang gỡ...' : 'Xác nhận gỡ'}</button><button type="button" class="r35-btn r35-btn-sm" data-action="cancel-unlink" onclick="OmiHubInventory.cancelCatalogUnlink()">Hủy</button>`
                    : `<button type="button" class="r35-btn r35-btn-sm shv-btn-unlink" data-action="request-unlink" data-channel="${esc(activeChannel)}" data-shop-id="${esc(activeShopId)}" data-item-id="${esc(itemId)}" data-variant-id="${esc(varId)}" onclick="OmiHubInventory.requestCatalogUnlink(this.getAttribute('data-channel'),this.getAttribute('data-shop-id'),this.getAttribute('data-item-id'),this.getAttribute('data-variant-id'))">Gỡ liên kết</button>`)
                : '';
              return `<tr data-catalog-item="${esc(itemId)}" data-catalog-variant="${esc(varId)}" data-mapping-state="${esc(mapState)}">
<td><div class="r35-prod-cell">${thumb(item.imageUrl || item.itemImageUrl, item.title || itemId)}<div><div style="font-weight:600;color:#0f172a;">${esc(item.title || itemId)}</div>${formatVariantNamePill(item)}<div class="r35-muted" title="ID sản phẩm: ${esc(itemId)} · ID phân loại: ${esc(varId)}">SKU sàn: <strong class="r35-mono" style="color:#0f172a;">${extSku ? esc(extSku) : 'Chưa có'}</strong> · ${esc(fDate(item.changedAt))}</div></div></div></td>
<td><div><span class="r35-badge ${badge.cls}">${esc(badge.label)}</span></div>${renderCatalogComponentChips(item, mapState)}</td>
<td class="r35-tc r35-num"><span class="r35-stock-split-badge" title="Tồn sàn tham chiếu — tách biệt hoàn toàn với tồn kho vật lý"><strong>${esc(mktStockText)}</strong><small>Tồn sàn</small></span></td>
<td class="r35-tr r35-num" style="font-weight:600;">${item.price === null || item.price === undefined ? '—' : esc(fVnd(item.price))}</td>
<td class="r35-tr"><div class="r35-flex-wrap" style="justify-content:flex-end;">
${matchBtn}
<button type="button" class="r35-btn r35-btn-sm" data-action="bind-recipe" data-channel="${esc(activeChannel)}" data-shop-id="${esc(activeShopId)}" data-item-id="${esc(itemId)}" data-variant-id="${esc(varId)}" onclick="OmiHubInventory.bindCatalogVariantToRecipe(this.getAttribute('data-channel'),this.getAttribute('data-shop-id'),this.getAttribute('data-item-id'),this.getAttribute('data-variant-id'))">${bindLabel}</button>
${canPromote ? `<button type="button" class="r35-btn r35-btn-sm r35-btn-primary" data-action="activate-recipe" data-channel="${esc(activeChannel)}" data-shop-id="${esc(activeShopId)}" data-item-id="${esc(itemId)}" data-variant-id="${esc(varId)}" data-version="${esc(String(item.draftVersion || 1))}" ${isActivating ? 'disabled' : ''} onclick="OmiHubInventory.activateCatalogRecipe(this.getAttribute('data-channel'),this.getAttribute('data-shop-id'),this.getAttribute('data-item-id'),this.getAttribute('data-variant-id'),Number(this.getAttribute('data-version')))">${isActivating ? 'Đang áp dụng...' : 'Áp dụng liên kết'}</button>` : ''}
${unlinkBtn}
${canRetire ? `<button type="button" class="r35-btn r35-btn-sm r35-btn-danger" data-action="retire-stale" data-item-id="${esc(itemId)}" data-variant-id="${esc(varId)}" onclick="OmiHubInventory.requestRetireStaleCatalog('single',this.getAttribute('data-item-id'),this.getAttribute('data-variant-id'))">Ẩn mẫu này</button>` : ''}
</div></td></tr>`;
            }).join('');
    return `<div class="r35-scroll-x" style="margin-top:12px;"><table class="r35-table" id="r35-catalog-variants-table"><thead><tr><th>Sản phẩm &amp; Phân loại sàn</th><th>Liên kết SKU kho / Combo</th><th class="r35-tc">Tồn sàn (Tham chiếu)</th><th class="r35-tr">Giá sàn</th><th class="r35-tr">Thao tác</th></tr></thead><tbody>${rowsHtml}</tbody></table></div>`;
  }

  function renderCatalogBody(cat, activeChannel, activeShopId, visibleItems, isMob) {
    return isMob
      ? renderCatalogMobileCards(cat, activeChannel, activeShopId, visibleItems)
      : renderCatalogDesktopTable(cat, activeChannel, activeShopId, visibleItems);
  }

  function renderAlertsDesktopTable(al, collisionMap, opts) {
    const core = getCore();
    const renderWarn = typeof core.renderSkuCaseWarnBadge === 'function' ? core.renderSkuCaseWarnBadge : function () { return ''; };
    const prefix = opts && opts.idPrefix ? String(opts.idPrefix) : 'r35-';
    const emptyMsg = al.filter && al.filter !== 'ALL'
      ? 'Không có SKU nào khớp bộ lọc trạng thái trong các trang đã quét.'
      : al.nextCursor
        ? 'Trang quét vừa rồi không có SKU cần cảnh báo — bấm <strong>"Tải thêm trang tiếp theo"</strong> để quét lô tiếp theo.'
        : 'Không có SKU nào dưới ngưỡng hoặc hết hàng trong kho.';
    const rowsHtml = al.loading && (!al.items || al.items.length === 0)
      ? '<tr><td colspan="7" class="r35-tc r35-sub" style="padding:28px;">Đang quét cảnh báo tồn thấp từ Core API...</td></tr>'
      : !al.items || al.items.length === 0
        ? `<tr><td colspan="7" class="r35-tc r35-sub" style="padding:26px;">${emptyMsg}</td></tr>`
        : al.items.map(function (item) {
            const badgeCls = item.state === 'OUT_OF_STOCK' ? 'r35-badge-missing' : item.state === 'LOW_STOCK' ? 'r35-badge-low' : 'r35-badge-reconcile';
            const badgeText = item.state === 'OUT_OF_STOCK' ? 'Hết hàng' : item.state === 'LOW_STOCK' ? 'Sắp hết' : 'Cần đối soát';
            const isEditing = al.editingSku === item.masterSku;
            const canDel = Number(item.physical || 0) === 0 && Number(item.reserved || 0) === 0;
            return `<tr data-alert-sku="${esc(item.masterSku)}">
<td><code>${esc(item.masterSku)}</code><div style="font-size:11.5px;color:#334155;font-weight:600;">${esc(item.productName || item.masterSku)}</div>${renderWarn(item.masterSku, collisionMap)}</td>
<td class="r35-tc r35-num">${fNum(item.physical)}</td>
<td class="r35-tc r35-num" style="color:#d97706;">${fNum(item.reserved)}</td>
<td class="r35-tc r35-num" style="font-weight:700;">${item.available == null ? 'Cần đối soát' : fNum(item.available)}</td>
<td class="r35-tc r35-num">${isEditing ? `<input type="number" id="${prefix}alert-row-input" class="r35-input" style="width:88px;min-height:34px;" min="0" step="1" value="${esc(al.editValue)}" oninput="OmiHubInventory.updateAlertTabEditValue(this.value)" />` : `<strong>${item.threshold === 0 ? '0 (tắt cảnh báo thấp)' : fNum(item.threshold)}</strong>`}</td>
<td class="r35-tc"><span class="r35-badge ${badgeCls}">${esc(badgeText)}</span></td>
<td class="r35-tr">${isEditing ? `<div class="r35-flex-wrap" style="justify-content:flex-end;"><button type="button" class="r35-btn r35-btn-sm r35-btn-primary" ${al.savingSku === item.masterSku ? 'disabled' : ''} data-sku="${esc(item.masterSku)}" onclick="OmiHubInventory.saveAlertTabThreshold(this.getAttribute('data-sku'))">Lưu</button><button type="button" class="r35-btn r35-btn-sm" onclick="OmiHubInventory.cancelAlertTabEdit()">Hủy</button></div>` : `<div class="r35-flex-wrap" style="justify-content:flex-end;"><button type="button" class="r35-btn r35-btn-sm" data-sku="${esc(item.masterSku)}" data-threshold="${esc(String(item.threshold))}" onclick="OmiHubInventory.startAlertTabEdit(this.getAttribute('data-sku'),Number(this.getAttribute('data-threshold')))">Sửa ngưỡng</button><button type="button" class="r35-btn r35-btn-sm r35-btn-danger" data-action="delete-sku" data-sku="${esc(item.masterSku)}" onclick="OmiHubInventory.requestDeleteProduct(this.getAttribute('data-sku'))">${canDel ? 'Xóa' : 'Ẩn'}</button></div>`}</td></tr>`;
          }).join('');
    return `<div class="r35-scroll-x" style="margin-top:12px;"><table class="r35-table" id="${prefix}stock-alerts-table"><thead><tr><th>SKU / Tên sản phẩm</th><th class="r35-tc">Vật lý</th><th class="r35-tc">Đang giữ</th><th class="r35-tc">Khả dụng</th><th class="r35-tc">Ngưỡng</th><th class="r35-tc">Trạng thái</th><th class="r35-tr">Thao tác</th></tr></thead><tbody>${rowsHtml}</tbody></table></div>`;
  }

  function renderAlertsBody(al, collisionMap, isMob, opts) {
    return isMob ? renderAlertsMobileCards(al, collisionMap, opts) : renderAlertsDesktopTable(al, collisionMap, opts);
  }

  function swBanner(id, cls, icon, text) {
    if (!text) return '';
    return `<div id="${id}" class="${cls}">${icon} ${esc(text)}</div>`;
  }

  function renderStockWarningPage(al, collisionMap, isMob, extraBannersHtml) {
    const safeAl = al && typeof al === 'object' ? al : {};
    const items = Array.isArray(safeAl.items) ? safeAl.items : [];
    const outCount = items.filter(x => x && x.state === 'OUT_OF_STOCK').length;
    const lowCount = items.filter(x => x && x.state === 'LOW_STOCK').length;
    const reconcileCount = items.filter(x => x && x.state === 'RECONCILIATION_REQUIRED').length;
    const rawFilter = String(safeAl.filter || 'ALL').toUpperCase();
    const filterKey = ['ALL', 'OUT_OF_STOCK', 'LOW_STOCK', 'RECONCILIATION_REQUIRED'].includes(rawFilter) ? rawFilter : 'ALL';
    const filteredItems = filterKey === 'ALL' ? items : items.filter(x => x && x.state === filterKey);

    const kpis = [
      { cls: 'is-red', label: 'Hết hàng gấp', val: `${fNum(outCount)} SKU`, sub: 'Khả dụng = 0' },
      { cls: 'is-amber', label: 'Sắp hết hàng', val: `${fNum(lowCount)} SKU`, sub: 'Dưới hoặc bằng ngưỡng' },
      { cls: 'is-blue', label: 'Cần đối soát', val: `${fNum(reconcileCount)} SKU`, sub: 'Lệch giữ đơn / tồn' },
      { cls: 'is-slate', label: 'Đã kiểm tra kho', val: `${fNum(safeAl.scanned || 0)} SKU`, sub: safeAl.nextCursor ? 'Còn trang tiếp theo' : 'Đã quét hết' },
    ];
    const kpiHtml = kpis.map(k =>
      `<div class="shv-sw-kpi-card ${k.cls}"><div class="shv-sw-kpi-label">${esc(k.label)}</div><div class="shv-sw-kpi-value">${esc(k.val)}</div><div class="shv-sw-kpi-sub">${esc(k.sub)}</div></div>`
    ).join('');

    const filters = [
      { key: 'ALL', label: `Tất cả (${fNum(items.length)})` },
      { key: 'OUT_OF_STOCK', label: `Hết hàng (${fNum(outCount)})` },
      { key: 'LOW_STOCK', label: `Sắp hết (${fNum(lowCount)})` },
      { key: 'RECONCILIATION_REQUIRED', label: `Đối soát (${fNum(reconcileCount)})` },
    ];
    const filterHtml = filters.map(f =>
      `<button type="button" data-sw-filter="${esc(f.key)}" class="r35-workspace-tab${filterKey === f.key ? ' active' : ''}" onclick="OmiHubInventory.setStockWarningFilter('${esc(f.key)}')">${esc(f.label)}</button>`
    ).join('');

    const filteredAl = Object.assign({}, safeAl, { items: filteredItems, filter: filterKey });
    const bodyHtml = renderAlertsBody(filteredAl, collisionMap, isMob, { idPrefix: 'sw-' });
    const moreBtn = safeAl.nextCursor
      ? `<button type="button" id="shv-sw-btn-more" class="r35-btn r35-btn-sm r35-btn-primary" ${safeAl.loading ? 'disabled' : ''} onclick="OmiHubInventory.loadMoreStockAlerts()">${safeAl.loading ? 'Đang tải...' : 'Tải thêm trang tiếp theo →'}</button>`
      : '<span class="r35-muted">Đã quét hết danh sách SKU.</span>';

    return `<div id="shv-sw-card" class="r35-card">
<div class="r35-header-bar shv-sw-header">
<div><h2 style="margin:0;font-size:18px;color:#0f172a;">Cảnh Báo Hết Hàng</h2><div class="r35-sub" style="margin-top:2px;">Theo dõi tồn kho theo Tổng kho. Đặt ngưỡng <code>0</code> để tắt cảnh báo sắp hết nhưng vẫn báo khi hết hàng.</div></div>
<div class="r35-flex-wrap shv-sw-actions">
<button type="button" id="shv-sw-btn-refresh" class="r35-btn" ${safeAl.loading ? 'disabled' : ''} onclick="OmiHubInventory.loadStockAlerts()">${safeAl.loading ? 'Đang quét...' : 'Quét lại'}</button>
<button type="button" id="shv-sw-btn-po" class="r35-btn r35-btn-primary" onclick="OmiHubInventory.openPoModal()">Nhập hàng</button>
<button type="button" id="shv-sw-btn-export" class="r35-btn" onclick="OmiHubInventory.exportStockAlertsCsv()">Xuất CSV</button>
</div>
</div>
<div class="shv-sw-kpi-grid">${kpiHtml}</div>
<div class="shv-sw-filter-bar" role="tablist" aria-label="Lọc trạng thái cảnh báo">${filterHtml}</div>
${swBanner('sw-alerts-error', 'r35-banner-err', '', safeAl.error)}
${swBanner('sw-alerts-op-error', 'r35-banner-err', '', safeAl.opError)}
${swBanner('sw-alerts-notice', 'r35-banner-ok', '', safeAl.notice)}
${extraBannersHtml || ''}
${bodyHtml}
<div id="sw-alerts-footer" class="r35-flex-between r35-sub" style="margin-top:12px;">
<div>Đã quét: <strong id="sw-alerts-scanned-count">${fNum(safeAl.scanned || 0)}</strong> SKU · Đang hiển thị <strong>${fNum(filteredItems.length)}</strong>/${fNum(items.length)} cảnh báo</div>
<div>${moreBtn}</div>
</div>
</div>`;
  }

  function renderPoolsAllocDesktopTable(alloc, scopeFilter, getPoolDisplayName) {
    const breakdownRows = [];
    const physicalTotal = toNum(alloc.physical, 0);
    if (scopeFilter === 'ALL') {
      breakdownRows.push(`<tr style="background:#f8fafc;font-weight:700;"><td><strong>Tổng kho vật lý</strong></td><td class="r35-tr r35-num">${fNum(alloc.physical)}</td><td class="r35-tr r35-num" style="color:#d97706;">${fNum(alloc.reserved)}</td><td class="r35-tr r35-num" style="color:#15803d;">${fNum(Math.max(0, physicalTotal - toNum(alloc.reserved, 0)))}</td><td class="r35-tc"><span class="r35-badge r35-badge-verified">Tổng kho</span></td></tr>`);
    }
    (alloc.allocations || []).filter(a => scopeFilter === 'ALL' || (scopeFilter !== 'UNALLOCATED' && a.poolId === scopeFilter)).forEach(a => {
      const pr = toNum(a.reserved, 0);
      const pa = Math.max(0, toNum(a.quantity, 0) - pr);
      const pct = physicalTotal > 0 ? Math.round((toNum(a.quantity, 0) / physicalTotal) * 100) : 0;
      const name = typeof getPoolDisplayName === 'function' ? getPoolDisplayName(a.poolId) : a.poolId;
      breakdownRows.push(`<tr><td><strong>${esc(name)}</strong> <code class="r35-muted">${esc(a.poolId)}</code></td><td class="r35-tr r35-num" style="font-weight:700;">${fNum(a.quantity)}</td><td class="r35-tr r35-num" style="color:#d97706;">${fNum(pr)}</td><td class="r35-tr r35-num" style="color:#15803d;font-weight:700;">${fNum(pa)}</td><td class="r35-tc"><span class="r35-badge r35-badge-draft">${pct}% tổng kho</span></td></tr>`);
    });
    if (scopeFilter === 'ALL' || scopeFilter === 'UNALLOCATED') {
      breakdownRows.push(`<tr><td><strong>Chưa phân bổ (Kho chung)</strong></td><td class="r35-tr r35-num" style="font-weight:700;">${alloc.unallocatedPhysical === null ? 'Cần đối soát' : fNum(alloc.unallocatedPhysical)}</td><td class="r35-tr r35-num" style="color:#d97706;">${alloc.unallocatedReserved === null ? '—' : fNum(alloc.unallocatedReserved)}</td><td class="r35-tr r35-num" style="color:#15803d;font-weight:700;">${alloc.unallocatedAvailable === null ? 'Cần đối soát' : fNum(alloc.unallocatedAvailable)}</td><td class="r35-tc"><span class="r35-badge r35-badge-neutral">Kho chung</span></td></tr>`);
    }
    const allocRows = breakdownRows.length ? breakdownRows.join('') : '<tr><td colspan="5" class="r35-tc r35-sub">Chưa phân bổ đơn vị nào vào kho phụ đang lọc cho SKU này.</td></tr>';
    return `<div class="r35-scroll-x"><table class="r35-table" id="r35-pool-allocations-table"><thead><tr><th>Kho / Nguồn tồn</th><th class="r35-tr">Tồn phân bổ</th><th class="r35-tr">Đang giữ</th><th class="r35-tr">Khả dụng</th><th class="r35-tc">Tỷ lệ / Nhóm</th></tr></thead><tbody>${allocRows}</tbody></table></div>`;
  }

  function renderPoolsAllocBody(alloc, scopeFilter, getPoolDisplayName, isMob) {
    return isMob
      ? renderPoolsAllocMobileCards(alloc, scopeFilter, getPoolDisplayName)
      : renderPoolsAllocDesktopTable(alloc, scopeFilter, getPoolDisplayName);
  }

  function renderRecipePicklistBody(pr, isMob) {
    if (isMob) return renderRecipePicklistMobileCards(pr);
    const compRows = (pr.components || []).map(c =>
      `<tr><td><code>${esc(c.masterSku)}</code><div class="r35-muted">${esc(c.productName || 'Chưa có trong kho')}</div></td><td class="r35-tc r35-num">${fNum(c.quantity)}</td><td class="r35-tc r35-num" style="font-weight:700;">${fNum(c.requiredQuantity)}</td><td class="r35-tc r35-num">${c.available == null ? '—' : fNum(c.available)}</td><td class="r35-tc r35-num">${c.sellableSets == null ? '—' : fNum(c.sellableSets)}</td><td class="r35-tc"><span class="r35-badge ${c.state === 'READY' ? 'r35-badge-verified' : c.state === 'PENDING_MAPPING' ? 'r35-badge-pending' : 'r35-badge-reconcile'}">${esc(c.state)}</span></td></tr>`
    ).join('');
    return `<div class="r35-scroll-x"><table class="r35-table" id="r35-recipe-picklist-table"><thead><tr><th>SKU thành phần</th><th class="r35-tc">SL / 1 bộ</th><th class="r35-tc">Phiếu nhặt (${fNum(pr.requestedSets)} bộ)</th><th class="r35-tc">Khả dụng (server)</th><th class="r35-tc">Số bộ tối đa</th><th class="r35-tc">Trạng thái</th></tr></thead><tbody>${compRows}</tbody></table></div>`;
  }

  function findDupSkus(components) {
    const counts = Object.create(null);
    const dups = [];
    for (let i = 0; i < (components || []).length; i++) {
      const s = String(components[i].masterSku || '').trim();
      if (!s) continue;
      counts[s] = (counts[s] || 0) + 1;
      if (counts[s] === 2) dups.push(s);
    }
    return dups;
  }

  function buildCatalogSearchSeedItems(state) {
    const list = [];
    const prods = state && Array.isArray(state.products) ? state.products : [];
    for (let i = 0; i < prods.length && list.length < 20; i++) {
      const p = prods[i];
      if (!p || !p.sku) continue;
      const item = {
        sku: String(p.sku),
        productName: String(p.productName || p.product_name || p.sku),
        variantName: String(p.variantName || p.variant_name || ''),
        available: p.availableStock != null ? toNum(p.availableStock, 0) : Math.max(0, toNum(p.stockQuantity ?? p.stock_quantity, 0) - toNum(p.reservedQuantity ?? p.reserved_quantity, 0)),
        imageUrl: String(p.imageUrl || p.image_url || ''),
      };
      skuMetaCache.set(item.sku, item);
      list.push(item);
    }
    return list;
  }

  async function searchWarehouseSkus(ctx, queryStr, renderNow) {
    const core = getCore();
    const state = ctx.state;
    const q = String(queryStr !== undefined ? queryStr : skuPickerState.query || '').trim();
    skuPickerState.query = queryStr !== undefined ? String(queryStr) : skuPickerState.query;
    const seq = ++skuPickerState.reqSeq;
    skuPickerState.loading = true;
    skuPickerState.error = null;
    if (renderNow) ctx.renderView();
    try {
      const qs = `tab=ALL&limit=20${q ? `&search=${encodeURIComponent(q)}` : ''}`;
      const res = await core.apiRequest('GET', `/api/v1/inventory/products?${qs}`);
      if (seq !== skuPickerState.reqSeq) return;
      if (res && res.ok) {
        const d = core.unwrapData(res) || {};
        const rawItems = Array.isArray(d.items) ? d.items : [];
        const mapped = [];
        for (let i = 0; i < rawItems.length; i++) {
          const p = rawItems[i];
          if (!p || !p.sku) continue;
          const entry = {
            sku: String(p.sku),
            productName: String(p.productName || p.product_name || p.sku),
            variantName: String(p.variantName || p.variant_name || ''),
            available: p.availableStock != null ? toNum(p.availableStock, 0) : Math.max(0, toNum(p.stockQuantity ?? p.stock_quantity, 0) - toNum(p.reservedQuantity ?? p.reserved_quantity, 0)),
            imageUrl: String(p.imageUrl || p.image_url || ''),
          };
          skuMetaCache.set(entry.sku, entry);
          mapped.push(entry);
        }
        skuPickerState.lastServerQuery = q;
        if (!q) skuPickerState.fetchedAllOnce = true;
        skuPickerState.items = mapped;
      } else {
        skuPickerState.error = 'Không tìm được sản phẩm trong kho lúc này.';
      }
    } catch (_) {
      if (seq !== skuPickerState.reqSeq) return;
      skuPickerState.error = 'Mất kết nối khi tìm SKU kho.';
    } finally {
      if (seq === skuPickerState.reqSeq) {
        skuPickerState.loading = false;
        ctx.renderView();
      }
    }
  }

  function onSkuPickerSearchInput(ctx, val) {
    skuPickerState.query = String(val ?? '');
    if (skuPickerTimer) clearTimeout(skuPickerTimer);
    skuPickerTimer = setTimeout(function () {
      skuPickerTimer = null;
      searchWarehouseSkus(ctx, skuPickerState.query, true);
    }, 250);
  }

  function onCatalogSearchInput(ctx, val) {
    const cat = ctx.state.catalog;
    cat.searchDraft = String(val ?? '');
    if (catalogSearchTimer) clearTimeout(catalogSearchTimer);
    catalogSearchTimer = setTimeout(function () {
      catalogSearchTimer = null;
      cat.search = String(cat.searchDraft || '').trim();
      if (cat.shopKey) ctx.fetchCatalogVariantsPage(null);
      else ctx.renderView();
    }, 250);
  }

  function cancelCatalogSearchTimer() {
    if (catalogSearchTimer) { clearTimeout(catalogSearchTimer); catalogSearchTimer = null; }
  }

  function runCatalogSearchNow(ctx, clearFlag) {
    cancelCatalogSearchTimer();
    const cat = ctx.state.catalog;
    if (clearFlag) {
      cat.searchDraft = '';
      cat.search = '';
    } else {
      cat.search = String(cat.searchDraft || '').trim();
    }
    if (cat.shopKey) return ctx.fetchCatalogVariantsPage(null);
    ctx.renderView();
    return Promise.resolve();
  }

  function openCatalogMappingModal(ctx, channel, shopId, itemId, variantId) {
    const core = getCore();
    const state = ctx.state;
    const cat = state.catalog;
    const rc = state.recipes;
    const ch = String(channel || '').trim();
    const sid = String(shopId || '').trim();
    const iid = String(itemId || '').trim();
    const vid = String(variantId || '').trim();
    if (!ch || !sid || !iid || !vid) return Promise.resolve();

    if (skuPickerTimer) { clearTimeout(skuPickerTimer); skuPickerTimer = null; }
    const myModalSeq = ++modalSessionSeq;
    ++skuPickerState.reqSeq;
    skuPickerState.loading = false;

    syncSkuMetaCache(state, cat);
    const found = (cat.items || []).find(function (it) {
      return String(it.externalItemId || it.item_id || '').trim() === iid &&
             String(it.externalVariantId || it.variant_id || '').trim() === vid;
    }) || null;

    rc.target.channel = ch;
    rc.target.shopId = sid;
    rc.target.itemId = iid;
    rc.target.variantId = vid;
    if (typeof core.resetRecipeTargetDraft === 'function') core.resetRecipeTargetDraft(state);

    rc.targetMeta = found ? {
      title: found.title || iid,
      variantName: found.variantName || '',
      externalSku: found.externalSku || '',
      imageUrl: found.imageUrl || found.itemImageUrl || '',
      price: found.price,
      stockQuantity: found.stockQuantity,
      matchedMasterSku: found.matchedMasterSku || '',
    } : { title: iid, variantName: '', externalSku: '', imageUrl: '', price: null, stockQuantity: null, matchedMasterSku: '' };

    const initComps = (!found?.unlinkedManually && found && Array.isArray(found.draftComponents) && found.draftComponents.length)
      ? found.draftComponents
      : (found && Array.isArray(found.activeComponents) ? found.activeComponents : []);
    if (initComps.length > 0) {
      rc.components = initComps.map(c => ({ masterSku: String(c.masterSku || ''), quantity: String(c.quantity || 1) }));
    }
    rc.isCombo = initComps.length > 1;
    rc.activeVersion = found && found.activeVersion ? toNum(found.activeVersion, null) : null;
    rc.unlinkedManually = Boolean(found && found.unlinkedManually);
    rc.matchedMasterSku = (found && found.matchedMasterSku) || null;
    rc.userEdited = false;
    rc.modalOpen = true;
    rc.previewResult = null;
    rc.previewError = null;
    state.workspace = 'catalog';

    skuPickerState.copyOpen = false;
    skuPickerState.error = null;
    skuPickerState.lastServerQuery = null;
    skuPickerState.query = '';
    skuPickerState.modalUnlinkConfirm = false;
    skuPickerState.quickCreateOpen = false;
    skuPickerState.quickCreateSaving = false;
    skuPickerState.quickCreateError = null;
    skuPickerState.quickCreateSku = String((found && found.externalSku) || '').trim();
    skuPickerState.quickCreateName = String((found && found.title) || '').trim();
    skuPickerState.quickCreatePrice = String(found && found.price != null && Number(found.price) > 0 ? Math.round(Number(found.price)) : 0);
    skuPickerState.quickCreateStock = '0';
    skuPickerState.items = buildCatalogSearchSeedItems(state);
    ctx.renderView();

    const chain = typeof ctx.ensureRecipeShopsAndPools === 'function' ? ctx.ensureRecipeShopsAndPools() : Promise.resolve();
    const afterLoad = chain
      .then(function () {
        if (myModalSeq !== modalSessionSeq || !rc.modalOpen) return null;
        return typeof ctx.loadRecipe === 'function' ? ctx.loadRecipe() : null;
      })
      .then(function () {
        if (myModalSeq !== modalSessionSeq || !rc.modalOpen) return;
        const comps = Array.isArray(rc.components) ? rc.components : [];
        if (comps.length > 1) rc.isCombo = true;
        else if (!rc.userEdited && !rc.unlinkedManually && !rc.loadedRecipe && (rc.matchedMasterSku || (rc.targetMeta && rc.targetMeta.matchedMasterSku)) && comps.length === 1 && !String(comps[0].masterSku || '').trim()) {
          comps[0].masterSku = rc.matchedMasterSku || rc.targetMeta.matchedMasterSku;
        }
        ctx.renderView();
      });

    searchWarehouseSkus(ctx, '', false);
    return afterLoad;
  }

  function closeCatalogMappingModal(ctx) {
    if (skuPickerTimer) { clearTimeout(skuPickerTimer); skuPickerTimer = null; }
    modalSessionSeq += 1;
    skuPickerState.reqSeq += 1;
    skuPickerState.loading = false;
    skuPickerState.copyOpen = false;
    skuPickerState.quickCreateOpen = false;
    skuPickerState.quickCreateError = null;
    skuPickerState.modalUnlinkConfirm = false;
    if (ctx.state.recipes) {
      ctx.state.recipes._reqSeq = (ctx.state.recipes._reqSeq || 0) + 1;
      ctx.state.recipes.recipeLoading = false;
      ctx.state.recipes.modalOpen = false;
    }
    ctx.renderView();
  }

  function setMappingModalComboMode(ctx, isCombo) {
    const rc = ctx.state.recipes;
    rc.isCombo = Boolean(isCombo);
    rc.userEdited = true;
    if (!rc.isCombo && Array.isArray(rc.components) && rc.components.length > 1) {
      rc.components = [rc.components[0]];
    }
    if (!Array.isArray(rc.components) || rc.components.length === 0) {
      rc.components = [{ masterSku: '', quantity: '1' }];
    }
    const core = getCore();
    if (typeof core.makeOperationId === 'function') rc.opId = core.makeOperationId('recipe_save');
    ctx.renderView();
  }

  function pickWarehouseSkuForRecipe(ctx, sku) {
    const rc = ctx.state.recipes;
    const clean = String(sku || '').trim();
    if (!clean) return;
    rc.userEdited = true;
    skuPickerState.modalUnlinkConfirm = false;
    if (!Array.isArray(rc.components) || rc.components.length === 0) {
      rc.components = [{ masterSku: clean, quantity: '1' }];
    } else if (!rc.isCombo) {
      rc.components = [{ masterSku: clean, quantity: String(Math.max(1, toNum(rc.components[0].quantity, 1))) }];
    } else {
      const blankIdx = rc.components.findIndex(r => !String(r.masterSku || '').trim());
      const existingIdx = rc.components.findIndex(r => String(r.masterSku || '').trim() === clean);
      if (existingIdx >= 0) {
        rc.components[existingIdx].quantity = String(Math.max(1, toNum(rc.components[existingIdx].quantity, 1) + 1));
      } else if (blankIdx >= 0) {
        rc.components[blankIdx].masterSku = clean;
      } else if (rc.components.length < 50) {
        rc.components.push({ masterSku: clean, quantity: '1' });
      }
    }
    const core = getCore();
    if (typeof core.makeOperationId === 'function') rc.opId = core.makeOperationId('recipe_save');
    rc.saveError = null;
    rc.previewResult = null;
    ctx.renderView();
  }

  function stepRecipeRowQty(ctx, idx, delta) {
    const rc = ctx.state.recipes;
    const row = Array.isArray(rc.components) ? rc.components[idx] : null;
    if (!row) return;
    rc.userEdited = true;
    const next = Math.max(1, toNum(row.quantity, 1) + Number(delta || 0));
    row.quantity = String(next);
    const core = getCore();
    if (typeof core.makeOperationId === 'function') rc.opId = core.makeOperationId('recipe_save');
    rc.previewResult = null;
    ctx.renderView();
  }

  async function saveCatalogMapping(ctx, activateNow) {
    const rc = ctx.state.recipes;
    const cat = ctx.state.catalog;
    await ctx.saveRecipe();
    if (rc.saveError || !rc.loadedRecipe) {
      ctx.renderView();
      return;
    }
    if (activateNow) {
      await ctx.activateCurrentRecipe();
      if (!rc.saveError) {
        cat.notice = rc.saveNotice || `Đã lưu & kích hoạt liên kết cho ${rc.targetMeta?.title || rc.target.itemId}${rc.targetMeta?.variantName ? ` (${rc.targetMeta.variantName})` : ''}.`;
        rc.modalOpen = false;
        await ctx.fetchCatalogVariantsPage(null);
        return;
      }
    } else {
      await ctx.fetchCatalogVariantsPage(null);
    }
    ctx.renderView();
  }

  function renderCatalogMappingModal(ctx) {
    const state = ctx.state;
    const rc = state.recipes;
    if (!rc || !rc.modalOpen) return '';
    syncSkuMetaCache(state, state.catalog);

    const t = rc.target || {};
    const meta = rc.targetMeta || {};
    const title = meta.title || t.itemId || 'Sản phẩm sàn';
    const variantPill = formatVariantNamePill(meta);
    const dupSkus = findDupSkus(rc.components);
    const shopObj = (state.catalog.shops || []).find(s => String(s.channel || '').toLowerCase() === String(t.channel || '').toLowerCase() && String(s.shop_id || s.shopId || '') === String(t.shopId || ''));
    const core = getCore();
    const shopLabel = shopObj && typeof core.formatShopOptionLabel === 'function' ? core.formatShopOptionLabel(shopObj) : `[${String(t.channel || '').toUpperCase()}] ${t.shopId || ''}`;

    const copyCandidates = (state.catalog.items || []).filter(function (it) {
      const iid = String(it.externalItemId || it.item_id || '').trim();
      const vid = String(it.externalVariantId || it.variant_id || '').trim();
      const hasComps = (Array.isArray(it.activeComponents) && it.activeComponents.length > 0) || (Array.isArray(it.draftComponents) && it.draftComponents.length > 0);
      return hasComps && !(iid === t.itemId && vid === t.variantId);
    });
    const copyOpts = '<option value="">-- Chọn phân loại đã liên kết để sao chép --</option>' + copyCandidates.map(function (it) {
      const iid = String(it.externalItemId || it.item_id || '').trim();
      const vid = String(it.externalVariantId || it.variant_id || '').trim();
      const comps = (Array.isArray(it.activeComponents) && it.activeComponents.length ? it.activeComponents : it.draftComponents) || [];
      const summary = comps.map(c => `${c.quantity}×${c.masterSku}`).join(' + ');
      const val = JSON.stringify({ channel: t.channel, shopId: t.shopId, itemId: iid, variantId: vid });
      const vLabel = String(it.variantName || '').trim() || 'Mặc định';
      return `<option value="${esc(val)}">${esc(it.title || iid)} · [${esc(vLabel)}] → ${esc(summary)}</option>`;
    }).join('');

    const trimmedPickerQ = String(skuPickerState.query || '').trim();
    const pickerQ = trimmedPickerQ.toLowerCase();
    const pickerList = Array.isArray(skuPickerState.items) ? skuPickerState.items : [];
    const serverMatched = skuPickerState.lastServerQuery !== null && skuPickerState.lastServerQuery === trimmedPickerQ;
    const filteredPicker = (!pickerQ || serverMatched)
      ? pickerList
      : pickerList.filter(p => String(p.sku).toLowerCase().includes(pickerQ) || String(p.productName || '').toLowerCase().includes(pickerQ) || String(p.variantName || '').toLowerCase().includes(pickerQ));
    const pickerItemsToRender = filteredPicker;
    const pickerHtml = skuPickerState.loading && pickerItemsToRender.length === 0
      ? '<div class="r35-sub r35-tc" style="padding:14px;">Đang tìm sản phẩm trong kho...</div>'
      : pickerItemsToRender.length === 0
        ? `<div class="r35-sub r35-tc" style="padding:14px;">Không tìm thấy SKU khớp từ khóa "<strong>${esc(trimmedPickerQ)}</strong>". <button type="button" class="r35-btn r35-btn-sm r35-btn-primary" style="margin-left:6px;" onclick="OmiHubInventory.toggleQuickCreateSkuInModal(true)">+ Tạo nhanh SKU kho</button></div>`
        : pickerItemsToRender.slice(0, 12).map(function (p) {
            const availCls = toNum(p.available, 0) > 0 ? 'color:#15803d;' : 'color:#b91c1c;';
            const btnLabel = rc.isCombo ? '+ Thêm' : '✓ Chọn';
            return `<div class="shv-picker-item">
${thumb(p.imageUrl, p.productName || p.sku)}
<div class="shv-picker-info">
<div class="shv-picker-title">${esc(p.productName || p.sku)}${p.variantName ? ` <span class="r35-muted">(${esc(p.variantName)})</span>` : ''}</div>
<div class="r35-muted"><code class="r35-mono">${esc(p.sku)}</code> · Khả dụng: <strong style="${availCls}">${esc(fNum(p.available ?? 0))}</strong></div>
</div>
<button type="button" class="r35-btn r35-btn-sm r35-btn-primary" data-pick-sku="${esc(p.sku)}" onclick="OmiHubInventory.pickWarehouseSkuForRecipe(this.getAttribute('data-pick-sku'))">${btnLabel}</button>
</div>`;
          }).join('');

    const suggestedSku = String(rc.matchedMasterSku || meta.matchedMasterSku || '').trim();
    const suggestedMeta = suggestedSku ? skuMetaCache.get(suggestedSku) : null;
    const suggestionBannerHtml = suggestedSku
      ? `<div id="r35-sku-suggestion-banner" class="shv-sku-suggestion-banner"><div><span>Gợi ý SKU kho trùng mã: <code class="r35-mono">${esc(suggestedSku)}</code></span>${suggestedMeta ? `<span class="r35-muted" style="margin-left:6px;">${esc(suggestedMeta.productName)} (Khả dụng: ${esc(fNum(suggestedMeta.available ?? 0))})</span>` : ''}</div><button type="button" id="r35-btn-pick-suggested-sku" class="r35-btn r35-btn-sm r35-btn-primary" data-pick-sku="${esc(suggestedSku)}" onclick="OmiHubInventory.pickWarehouseSkuForRecipe(this.getAttribute('data-pick-sku'))">✓ Chọn ngay</button></div>`
      : '';

    const quickCreateFormHtml = skuPickerState.quickCreateOpen
      ? `<div id="r35-modal-quick-create-sku" class="shv-modal-quick-create">
<div class="r35-flex-between" style="margin-bottom:8px;"><strong style="font-size:12.5px;color:#0f172a;">Tạo nhanh SKU vật lý vào kho OmiHub</strong><button type="button" class="r35-btn r35-btn-sm" onclick="OmiHubInventory.toggleQuickCreateSkuInModal(false)">Đóng</button></div>
<div class="shv-quick-create-grid">
<div><label class="r35-label" for="r35-qc-sku">Mã SKU kho *</label><input type="text" id="r35-qc-sku" class="r35-input" value="${esc(skuPickerState.quickCreateSku)}" placeholder="VD: 162477_tui_40x60" oninput="OmiHubInventory.setQuickCreateSkuField('quickCreateSku',this.value)" /></div>
<div><label class="r35-label" for="r35-qc-name">Tên sản phẩm</label><input type="text" id="r35-qc-name" class="r35-input" value="${esc(skuPickerState.quickCreateName)}" placeholder="Tên sản phẩm trong kho" oninput="OmiHubInventory.setQuickCreateSkuField('quickCreateName',this.value)" /></div>
<div><label class="r35-label" for="r35-qc-price">Giá bán (đ)</label><input type="number" id="r35-qc-price" class="r35-input" min="0" value="${esc(skuPickerState.quickCreatePrice)}" oninput="OmiHubInventory.setQuickCreateSkuField('quickCreatePrice',this.value)" /></div>
<div><label class="r35-label" for="r35-qc-stock">Tồn ban đầu</label><input type="number" id="r35-qc-stock" class="r35-input" min="0" value="${esc(skuPickerState.quickCreateStock)}" oninput="OmiHubInventory.setQuickCreateSkuField('quickCreateStock',this.value)" /></div>
</div>
${skuPickerState.quickCreateError ? `<div class="r35-msg-err" style="margin-top:6px;">${esc(skuPickerState.quickCreateError)}</div>` : ''}
<div class="r35-flex-wrap" style="justify-content:flex-end;margin-top:8px;"><button type="button" id="r35-btn-qc-submit" class="r35-btn r35-btn-sm r35-btn-primary" ${skuPickerState.quickCreateSaving ? 'disabled' : ''} onclick="OmiHubInventory.submitQuickCreateSkuInModal()">${skuPickerState.quickCreateSaving ? 'Đang tạo...' : '✓ Tạo &amp; Chọn vào công thức'}</button></div>
</div>`
      : '';

    const rowsHtml = (rc.components || []).map(function (row, idx) {
      const skuTrim = String(row.masterSku || '').trim();
      const sMeta = skuTrim ? skuMetaCache.get(skuTrim) : null;
      const metaLine = sMeta
        ? `<div class="r35-muted" style="font-size:11.5px;"><strong>${esc(sMeta.productName)}</strong> · Khả dụng: <strong>${esc(fNum(sMeta.available ?? 0))}</strong></div>`
        : '<div class="r35-muted" style="font-size:11.5px;">Chọn từ danh sách tìm kiếm phía trên hoặc nhập chính xác mã SKU kho</div>';
      return `<div class="shv-modal-comp-row" data-recipe-row="${idx}">
<div class="shv-modal-comp-sku">
<input type="text" id="r35-modal-sku-${idx}" class="r35-input r35-recipe-sku-input" list="r35-pool-sku-datalist" placeholder="Mã SKU vật lý trong kho (vd: K74)" value="${esc(row.masterSku)}" oninput="OmiHubInventory.updateRecipeRow(${idx},'masterSku',this.value)" />
${metaLine}
</div>
<div class="shv-modal-comp-qty">
<button type="button" class="r35-btn r35-btn-sm shv-qty-step" aria-label="Giảm số lượng" onclick="OmiHubInventory.stepRecipeRowQty(${idx},-1)">−</button>
<input type="number" id="r35-modal-qty-${idx}" class="r35-input r35-recipe-qty-input" min="1" step="1" value="${esc(row.quantity)}" oninput="OmiHubInventory.updateRecipeRow(${idx},'quantity',this.value)" />
<button type="button" class="r35-btn r35-btn-sm shv-qty-step" aria-label="Tăng số lượng" onclick="OmiHubInventory.stepRecipeRowQty(${idx},1)">+</button>
${(rc.isCombo || rc.components.length > 1) ? `<button type="button" class="r35-btn r35-btn-sm r35-btn-danger" ${rc.components.length <= 1 ? 'disabled' : ''} onclick="OmiHubInventory.removeRecipeRow(${idx})" aria-label="Xóa dòng SKU">Xóa</button>` : ''}
</div>
</div>`;
    }).join('');

    let previewHtml = '';
    if (rc.previewError) {
      previewHtml = `<div id="r35-recipe-preview-error" class="r35-banner-err">${esc(rc.previewError)}</div>`;
    } else if (rc.previewResult) {
      const pr = rc.previewResult;
      const canFulfill = pr.scope === 'TOTAL' ? pr.canFulfillFromTotal : pr.canFulfillInDraft;
      previewHtml = `<div id="r35-recipe-preview-result" class="r35-inline-panel" style="background:#fff;margin-top:8px;">
<div class="r35-flex-between" style="margin-bottom:8px;">
<div><strong>Tồn đáp ứng (${esc(pr.scope === 'POOL' ? 'POOL · NHÁP' : 'TOTAL · VẬT LÝ')})</strong> <span class="r35-badge ${pr.state === 'READY' ? 'r35-badge-verified' : pr.state === 'PENDING_MAPPING' ? 'r35-badge-pending' : 'r35-badge-reconcile'}">${escapeHtmlSafe(pr.state)}</span></div>
<div class="r35-sub" style="color:#0f172a;">Bán tối đa: <strong id="r35-recipe-sellable-sets" style="color:${canFulfill ? '#15803d' : '#b91c1c'};">${pr.sellableSets == null ? 'Chưa sẵn sàng' : fNum(pr.sellableSets)}</strong> · Đủ ${fNum(pr.requestedSets)} bộ: <strong>${canFulfill ? 'ĐỦ TỒN' : 'CHƯA ĐỦ'}</strong></div>
</div>
${renderRecipePicklistBody(pr, Boolean(ctx.isMobile))}
</div>`;
    }

    const hasActiveOrDraftLink = (rc.activeVersion !== null && rc.activeVersion !== undefined) || (rc.loadedRecipe && !rc.unlinkedManually);
    const isModalUnlinking = state.catalog && state.catalog.unlinkingKey === `${t.channel}::${t.shopId}::${t.itemId}::${t.variantId}`;
    const previewShopOpts = typeof core.shopSelectOpts === 'function' ? core.shopSelectOpts(rc.shops, rc.previewShopKey, '-- Chọn shop kiểm tra tồn --') : '<option value="">-- Chọn shop --</option>';
    const poolOpts = (typeof ctx.renderPoolOptions === 'function') ? ctx.renderPoolOptions(rc.previewPoolId) : '<option value="">-- Chọn kho phụ --</option>';

    return `<div id="r35-catalog-mapping-modal" class="r35-modal-backdrop shv-cat-modal-backdrop" onclick="if(event.target===this) OmiHubInventory.closeCatalogMappingModal()">
<div class="r35-modal r35-modal-box shv-cat-modal-box" role="dialog" aria-modal="true" aria-labelledby="r35-cat-modal-title">
<div class="r35-modal-header">
<h3 id="r35-cat-modal-title" style="margin:0;font-size:16px;">Liên kết SKU kho &amp; Combo</h3>
<button type="button" id="r35-btn-close-mapping-modal" class="r35-btn r35-btn-sm" aria-label="Đóng" onclick="OmiHubInventory.closeCatalogMappingModal()">✕</button>
</div>
<div class="r35-modal-body">
<div class="shv-modal-target-card">
${thumb(meta.imageUrl, title)}
<div style="min-width:0;flex:1;">
<div class="r35-flex-between" style="gap:8px;align-items:flex-start;">
<strong style="color:#0f172a;font-size:14px;">${esc(title)}</strong>
<span id="r35-recipe-version-badge" class="r35-badge ${rc.activeVersion ? 'r35-badge-verified' : (rc.loadedRecipe && !rc.unlinkedManually) ? 'r35-badge-draft' : 'r35-badge-pending'}">${esc(rc.stateLabel)}</span>
</div>
${variantPill}
<div class="r35-muted" style="margin-top:4px;">${esc(shopLabel)} · SKU sàn: <strong class="r35-mono">${esc(meta.externalSku || 'Chưa có')}</strong></div>
<div class="shv-cat-secondary-ids">ID SP: <code>${esc(t.itemId)}</code> · ID PL: <code>${esc(t.variantId)}</code></div>
</div>
</div>
${rc.recipeError ? `<div id="r35-recipe-load-error" class="r35-msg-err">${esc(rc.recipeError)}</div>` : ''}
<div class="shv-mode-switch-row">
<div class="shv-mode-pills">
<button type="button" id="r35-btn-mode-single" class="r35-workspace-tab ${!rc.isCombo ? 'active' : ''}" onclick="OmiHubInventory.setMappingModalComboMode(false)">Sản phẩm đơn (1 SKU)</button>
<button type="button" id="r35-btn-mode-combo" class="r35-workspace-tab ${rc.isCombo ? 'active' : ''}" onclick="OmiHubInventory.setMappingModalComboMode(true)">Combo nhiều SKU</button>
</div>
${copyCandidates.length ? `<button type="button" class="r35-btn r35-btn-sm" onclick="OmiHubInventory.toggleSkuPickerCopy()">Chép từ phân loại khác</button>` : ''}
</div>
${skuPickerState.copyOpen ? `<div id="r35-recipe-copy-panel" class="r35-inline-panel" style="border-color:#93c5fd;margin-bottom:10px;"><label class="r35-label" for="r35-modal-copy-select">Chọn nhanh phân loại đã liên kết để nạp vào:</label><select id="r35-modal-copy-select" class="r35-select" style="width:100%;" onchange="if(this.value) OmiHubInventory.copyRecipeFromVariantJson(this.value)">${copyOpts}</select>${rc.copySource && rc.copySource.error ? `<div class="r35-msg-err">${esc(rc.copySource.error)}</div>` : ''}</div>` : ''}
${suggestionBannerHtml}
<div id="r35-sku-picker-box" class="shv-sku-picker-box">
<div class="r35-flex-between" style="gap:8px;margin-bottom:6px;">
<label class="r35-label" for="r35-sku-picker-input" style="margin:0;">Chọn sản phẩm vật lý trong kho OmiHub</label>
<button type="button" id="r35-btn-open-quick-create-sku" class="r35-btn r35-btn-sm" onclick="OmiHubInventory.toggleQuickCreateSkuInModal()">+ Tạo nhanh SKU kho</button>
</div>
<div class="r35-flex-wrap" style="gap:6px;">
<input type="search" id="r35-sku-picker-input" class="r35-input" style="flex:1;min-width:180px;" placeholder="Gõ tên sản phẩm, mã SKU hoặc barcode..." value="${esc(skuPickerState.query)}" oninput="OmiHubInventory.onSkuPickerSearchInput(this.value)" onkeydown="if(event.key==='Enter'){event.preventDefault();OmiHubInventory.searchWarehouseSkusNow();}" />
<button type="button" id="r35-btn-sku-picker-search" class="r35-btn r35-btn-sm" ${skuPickerState.loading ? 'disabled' : ''} onclick="OmiHubInventory.searchWarehouseSkusNow()">${skuPickerState.loading ? 'Đang tìm...' : 'Tìm kho'}</button>
</div>
${quickCreateFormHtml}
${skuPickerState.error ? `<div class="r35-msg-err">${esc(skuPickerState.error)}</div>` : ''}
<div id="r35-sku-picker-results" class="shv-sku-picker-results">${pickerHtml}</div>
</div>
<div class="r35-inline-panel" style="margin-top:10px;">
<div class="r35-flex-between" style="margin-bottom:8px;">
<strong style="font-size:13px;color:#0f172a;">${rc.isCombo ? 'SKU vật lý trong Combo (tỉ lệ trừ kho khi có 1 đơn sàn)' : 'SKU kho được liên kết &amp; hệ số trừ tồn'}</strong>
${rc.isCombo ? '<button type="button" id="r35-btn-recipe-add-row" class="r35-btn r35-btn-sm" onclick="OmiHubInventory.addRecipeRow()">+ Thêm SKU</button>' : ''}
</div>
<div id="r35-modal-components-list">${rowsHtml}</div>
${dupSkus.length ? `<div id="r35-recipe-dup-warn" class="r35-msg-warn">Trùng SKU (${esc(dupSkus.join(', '))}): máy chủ tự cộng dồn số lượng khi lưu.</div>` : ''}
</div>
<details class="r35-adv-details" style="margin-top:10px;"${rc.previewResult || rc.previewError ? ' open' : ''}>
<summary>Kiểm tra tồn đáp ứng trước khi kích hoạt</summary>
<div class="r35-toolbar" style="margin-top:8px;margin-bottom:0;">
<select id="r35-recipe-preview-scope" class="r35-select" onchange="OmiHubInventory.setRecipePreviewField('previewScope',this.value)"><option value="TOTAL" ${rc.previewScope === 'TOTAL' ? 'selected' : ''}>Tổng kho (TOTAL)</option><option value="POOL" ${rc.previewScope === 'POOL' ? 'selected' : ''}>Kho phụ (POOL)</option><option value="SHOP" ${rc.previewScope === 'SHOP' ? 'selected' : ''}>Theo Shop (SHOP)</option></select>
${rc.previewScope === 'POOL' ? `<select id="r35-recipe-preview-pool" class="r35-select" onchange="OmiHubInventory.setRecipePreviewField('previewPoolId',this.value)">${poolOpts}</select>` : rc.previewScope === 'SHOP' ? `<select id="r35-recipe-preview-shop" class="r35-select" onchange="OmiHubInventory.setRecipePreviewField('previewShopKey',this.value)">${previewShopOpts}</select>` : ''}
<input type="number" id="r35-recipe-requested-sets" class="r35-input" style="width:78px;" min="1" step="1" value="${esc(rc.requestedSets)}" oninput="OmiHubInventory.setRecipePreviewField('requestedSets',this.value)" />
<button type="button" id="r35-btn-recipe-preview" class="r35-btn r35-btn-sm" ${rc.previewLoading ? 'disabled' : ''} onclick="OmiHubInventory.previewRecipe()">${rc.previewLoading ? 'Đang kiểm...' : 'Kiểm tra tồn'}</button>
</div>
${previewHtml}
</details>
${skuPickerState.modalUnlinkConfirm ? `<div id="r35-modal-unlink-confirm" class="r35-banner-warn" style="margin-top:8px;"><div>Xác nhận gỡ liên kết SKU khỏi phân loại sàn này? Sản phẩm trong kho vật lý vẫn được giữ nguyên.</div><div class="r35-flex-wrap" style="margin-top:8px;"><button type="button" id="r35-btn-modal-unlink-confirm" class="r35-btn r35-btn-sm r35-btn-danger" ${isModalUnlinking ? 'disabled' : ''} onclick="OmiHubInventory.confirmModalUnlink()">${isModalUnlinking ? 'Đang gỡ...' : 'Xác nhận gỡ'}</button><button type="button" class="r35-btn r35-btn-sm" onclick="OmiHubInventory.cancelModalUnlinkConfirm()">Hủy</button></div></div>` : ''}
${rc.saveError ? `<div id="r35-recipe-save-error" class="r35-msg-err" style="margin-top:8px;">${esc(rc.saveError)} <button type="button" class="r35-btn r35-btn-sm" onclick="OmiHubInventory.loadRecipe()">Tải lại</button></div>` : ''}
${rc.saveNotice ? `<div id="r35-recipe-save-notice" class="r35-msg-ok" style="margin-top:8px;">${esc(rc.saveNotice)}</div>` : ''}
</div>
<div class="r35-modal-footer shv-cat-modal-footer">
${hasActiveOrDraftLink ? `<button type="button" id="r35-btn-recipe-unlink" class="r35-btn r35-btn-danger" ${rc.saving || rc.activating || isModalUnlinking ? 'disabled' : ''} onclick="OmiHubInventory.requestModalUnlinkConfirm()">Gỡ liên kết</button>` : ''}
<button type="button" id="r35-btn-modal-cancel-map" class="r35-btn" onclick="OmiHubInventory.closeCatalogMappingModal()">Đóng</button>
<button type="button" id="r35-btn-recipe-save" class="r35-btn" ${rc.saving || rc.activating || isModalUnlinking ? 'disabled' : ''} onclick="OmiHubInventory.saveCatalogMapping(false)">${rc.saving ? 'Đang lưu...' : 'Lưu nháp'}</button>
<button type="button" id="r35-btn-recipe-save-activate" class="r35-btn r35-btn-primary" ${rc.saving || rc.activating || isModalUnlinking ? 'disabled' : ''} onclick="OmiHubInventory.saveCatalogMapping(true)">${rc.activating ? 'Đang lưu...' : 'Lưu liên kết'}</button>
</div>
</div>
</div>`;
  }

  function escapeHtmlSafe(v) { return esc(v); }

  function toggleSkuPickerCopy(ctx) {
    skuPickerState.copyOpen = !skuPickerState.copyOpen;
    ctx.renderView();
  }

  function toggleQuickCreateSkuInModal(ctx, force) {
    skuPickerState.quickCreateOpen = typeof force === 'boolean' ? force : !skuPickerState.quickCreateOpen;
    skuPickerState.quickCreateError = null;
    ctx.renderView();
  }

  function setQuickCreateSkuField(field, val) {
    if (field === 'quickCreateSku' || field === 'quickCreateName' || field === 'quickCreatePrice' || field === 'quickCreateStock') {
      skuPickerState[field] = String(val ?? '');
    }
  }

  async function submitQuickCreateSkuInModal(ctx) {
    const core = getCore();
    const rc = ctx.state.recipes;
    const sku = String(skuPickerState.quickCreateSku || '').trim();
    const name = String(skuPickerState.quickCreateName || sku).trim() || sku;
    const price = Math.max(0, Math.round(Number(skuPickerState.quickCreatePrice) || 0));
    const stock = Math.max(0, Math.trunc(Number(skuPickerState.quickCreateStock) || 0));
    if (!sku) {
      skuPickerState.quickCreateError = 'Mã SKU kho không được để trống.';
      ctx.renderView();
      return;
    }
    skuPickerState.quickCreateSaving = true;
    skuPickerState.quickCreateError = null;
    ctx.renderView();
    try {
      const res = await core.apiRequest('POST', '/api/v1/inventory/products', {
        body: { sku, productName: name, stockQuantity: stock, sellingPrice: price, costPrice: 0, minStockAlert: 5, createOnly: true },
      });
      if (!res || (!res.ok && res.status !== 409)) {
        skuPickerState.quickCreateError = core.sanitizeOperatorText(core.extractErrorInfo(res, 'Không tạo được SKU kho mới.').message, 'Không tạo được SKU kho mới.');
        return;
      }
      const d = (res && res.ok && core.unwrapData(res)) || {};
      const finalSku = String((d && d.sku) || sku).trim();
      if (res.ok) {
        const entry = { sku: finalSku, productName: name, variantName: '', available: stock, imageUrl: '' };
        skuMetaCache.set(finalSku, entry);
        if (!skuPickerState.items.some(p => p.sku === finalSku)) {
          skuPickerState.items = [entry].concat(skuPickerState.items);
        }
      }
      skuPickerState.quickCreateOpen = false;
      pickWarehouseSkuForRecipe(ctx, finalSku);
      if (res.status === 409) searchWarehouseSkus(ctx, '', false);
      rc.saveNotice = res.status === 409
        ? `SKU "${finalSku}" đã có sẵn trong kho và đã được chọn vào công thức.`
        : `Đã tạo SKU kho "${finalSku}" và chọn vào công thức — bấm "Lưu liên kết" để hoàn tất.`;
      if (typeof ctx.loadData === 'function') ctx.loadData();
    } catch (_) {
      skuPickerState.quickCreateError = 'Mất kết nối máy chủ khi tạo nhanh SKU.';
    } finally {
      skuPickerState.quickCreateSaving = false;
      ctx.renderView();
    }
  }

  async function activateCatalogRecipe(ctx, channel, shopId, itemId, variantId, version) {
    const core = getCore();
    const state = ctx.state;
    const ch = String(channel || '').trim();
    const sid = String(shopId || '').trim();
    const iid = String(itemId || '').trim();
    const vid = String(variantId || '').trim();
    if (!ch || !sid || !iid || !vid) return;
    const cat = state.catalog;
    cat.activatingKey = `${ch}::${sid}::${iid}::${vid}`;
    cat.error = null;
    cat.notice = null;
    ctx.renderView();
    try {
      const opId = typeof core.makeOperationId === 'function' ? core.makeOperationId('recipe_act') : `op_act_${Date.now()}`;
      const body = { channel: ch, shopId: sid, itemId: iid, variantId: vid, operationId: opId };
      if (Number.isSafeInteger(Number(version)) && Number(version) > 0) body.version = Number(version);
      const res = await core.apiRequest('POST', '/api/v1/inventory/recipes/activate', { body });
      if (res && res.ok) {
        const d = core.unwrapData(res) || {};
        const actVer = d.version ?? d.activeVersion ?? body.version ?? 1;
        for (const item of cat.items || []) {
          if (String(item.externalItemId || item.item_id) === iid && String(item.externalVariantId || item.variant_id) === vid) {
            item.mappingState = 'ACTIVE';
            item.activeVersion = actVer;
            item.unlinkedManually = false;
          }
        }
        cat.notice = `Đã kích hoạt công thức ACTIVE (v${actVer}) cho biến thể ${iid}/${vid}.`;
      } else {
        cat.error = core.sanitizeOperatorText(core.extractErrorInfo(res, 'Không kích hoạt được công thức.').message, 'Không kích hoạt được công thức.');
      }
    } catch (_) {
      cat.error = 'Mất kết nối máy chủ khi kích hoạt công thức.';
    } finally {
      cat.activatingKey = null;
      ctx.renderView();
    }
  }

  async function unlinkCatalogRecipe(ctx, channel, shopId, itemId, variantId) {
    const core = getCore();
    const state = ctx.state;
    const ch = String(channel || '').trim();
    const sid = String(shopId || '').trim();
    const iid = String(itemId || '').trim();
    const vid = String(variantId || '').trim();
    if (!ch || !sid || !iid || !vid) return false;
    const cat = state.catalog;
    const rc = state.recipes;
    const key = `${ch}::${sid}::${iid}::${vid}`;
    cat.unlinkingKey = key;
    cat.error = null;
    cat.notice = null;
    rc.saveError = null;
    rc.saveNotice = null;
    ctx.renderView();
    try {
      const res = await core.apiRequest('POST', '/api/v1/inventory/recipes/unlink', {
        body: { channel: ch, shopId: sid, itemId: iid, variantId: vid },
      });
      if (res && res.ok) {
        const d = core.unwrapData(res) || {};
        const latestVer = toNum(d.latestVersion, 0);
        for (const item of cat.items || []) {
          if (String(item.externalItemId || item.item_id) === iid && String(item.externalVariantId || item.variant_id) === vid) {
            item.mappingState = 'PENDING_MAPPING';
            item.recipeState = 'PENDING_MAPPING';
            item.activeVersion = null;
            item.activeRecipeVersionId = null;
            item.activeComponents = [];
            item.draftComponents = [];
            item.unlinkedManually = true;
            item.draftVersion = latestVer > 0 ? latestVer : null;
          }
        }
        cat.unlinkConfirmKey = null;
        cat.notice = `Đã gỡ liên kết SKU cho biến thể ${iid}/${vid}. Bạn có thể chọn SKU kho khác để liên kết lại.`;
        if (rc.target && String(rc.target.channel || '').trim() === ch && String(rc.target.shopId || '').trim() === sid && String(rc.target.itemId || '').trim() === iid && String(rc.target.variantId || '').trim() === vid) {
          rc._reqSeq = (rc._reqSeq || 0) + 1;
          rc.recipeLoading = false;
          rc.activeVersion = null;
          rc.unlinkedManually = true;
          rc.userEdited = false;
          rc.expectedVersion = latestVer;
          rc.stateLabel = 'PENDING_MAPPING';
          rc.components = [{ masterSku: '', quantity: '1' }];
          if (typeof core.makeOperationId === 'function') rc.opId = core.makeOperationId('recipe_save');
          rc.saveNotice = 'Đã gỡ liên kết SKU thành công. Chọn SKU kho khác hoặc bấm + Tạo nhanh SKU kho nếu cần.';
        }
        return true;
      }
      const msg = core.sanitizeOperatorText(core.extractErrorInfo(res, 'Không thể gỡ liên kết SKU.').message, 'Không thể gỡ liên kết SKU.');
      cat.error = msg;
      if (rc.modalOpen) rc.saveError = msg;
      return false;
    } catch (_) {
      const msg = 'Mất kết nối máy chủ khi gỡ liên kết SKU.';
      cat.error = msg;
      if (rc.modalOpen) rc.saveError = msg;
      return false;
    } finally {
      cat.unlinkingKey = null;
      ctx.renderView();
    }
  }

  function requestModalUnlinkConfirm(ctx) {
    skuPickerState.modalUnlinkConfirm = true;
    ctx.renderView();
  }

  function cancelModalUnlinkConfirm(ctx) {
    skuPickerState.modalUnlinkConfirm = false;
    ctx.renderView();
  }

  async function confirmModalUnlink(ctx) {
    const rc = ctx.state.recipes;
    const t = rc && rc.target ? rc.target : {};
    if (typeof ctx.unlinkCatalogRecipe !== 'function') return false;
    const ok = await ctx.unlinkCatalogRecipe(t.channel, t.shopId, t.itemId, t.variantId);
    if (ok) {
      skuPickerState.modalUnlinkConfirm = false;
      ctx.renderView();
    }
    return ok;
  }

  function copyRecipeFromVariantJson(ctx, jsonStr) {
    try {
      const src = JSON.parse(jsonStr);
      if (src && src.channel && src.shopId && src.itemId && src.variantId && typeof ctx.copyRecipeFrom === 'function') {
        ctx.state.recipes.userEdited = true;
        return ctx.copyRecipeFrom(src).then(function () {
          if (!ctx.state.recipes.copySource || !ctx.state.recipes.copySource.error) {
            skuPickerState.copyOpen = false;
          }
          if (Array.isArray(ctx.state.recipes.components) && ctx.state.recipes.components.length > 1) {
            ctx.state.recipes.isCombo = true;
          }
          ctx.renderView();
        });
      }
    } catch (_) {}
    return Promise.resolve();
  }

  function renderSelectionActionBar(state) {
    const count = state && state.selectedSkus ? state.selectedSkus.size : 0;
    if (!count) return '';
    const selectedItems = (state.products || []).filter(p => state.selectedSkus.has(p.sku));
    const zeroCount = selectedItems.filter(p => Number(p.stockQuantity || 0) === 0 && Number(p.reservedQuantity || 0) === 0).length;
    const activeCount = Math.max(0, selectedItems.length - zeroCount);
    let delBtn = '';
    if (zeroCount > 0 && activeCount === 0) {
      delBtn = `<button type="button" id="r35-btn-bulk-delete-selected" class="r35-btn r35-btn-sm r35-btn-danger" onclick="OmiHubInventory.requestBulkDeleteSelected()">Xóa ${fNum(zeroCount)} SKU đã chọn</button>`;
    } else if (zeroCount > 0) {
      delBtn = `<button type="button" id="r35-btn-bulk-delete-selected" class="r35-btn r35-btn-sm r35-btn-danger" onclick="OmiHubInventory.requestBulkDeleteSelected()">Xóa ${fNum(zeroCount)} SKU tồn 0</button><button type="button" id="r35-btn-bulk-hide-selected" class="r35-btn r35-btn-sm" onclick="OmiHubInventory.requestBulkHideSelected()">Ẩn tất cả</button>`;
    } else {
      delBtn = `<button type="button" id="r35-btn-bulk-hide-selected" class="r35-btn r35-btn-sm r35-btn-danger" onclick="OmiHubInventory.requestBulkHideSelected()">Ẩn ${fNum(count)} SP đã chọn</button>`;
    }
    return `<div id="r35-products-selection-bar" class="shv-sx-selection-bar"><div>Đang chọn <strong>${fNum(count)}</strong> sản phẩm${activeCount > 0 ? ` (${fNum(activeCount)} đang có tồn hoặc giữ đơn)` : ''}</div><div class="shv-sx-selection-actions"><button type="button" class="r35-btn r35-btn-sm" onclick="OmiHubInventory.openBulkModal()">Sửa hàng loạt</button>${delBtn}<button type="button" class="r35-btn r35-btn-sm" onclick="OmiHubInventory.clearSelection()">Bỏ chọn</button></div></div>`;
  }

  function renderDeleteConfirmBanner(state) {
    const dc = state && state.deleteConfirm;
    const bdc = state && state.bulkDeleteConfirm;
    if (dc) {
      const busy = state.deletingSku === dc.sku;
      if (dc.physical === 0 && dc.reserved === 0) {
        return `<div id="r35-sku-delete-confirm" class="r35-banner-warn" style="margin-top:10px;"><div>Xác nhận xóa vĩnh viễn SKU <code>${esc(dc.sku)}</code> (${esc(dc.productName || dc.sku)})? Thao tác này xóa khỏi danh sách kho (tồn hiện tại = 0).</div><div class="r35-flex-wrap" style="margin-top:8px;"><button type="button" id="r35-btn-confirm-delete-sku" class="r35-btn r35-btn-sm r35-btn-danger" ${busy ? 'disabled' : ''} onclick="OmiHubInventory.confirmDeleteProduct()">${busy ? 'Đang xóa...' : 'Xác nhận xóa'}</button><button type="button" id="r35-btn-hide-instead-sku" class="r35-btn r35-btn-sm" ${busy ? 'disabled' : ''} data-sku="${esc(dc.sku)}" onclick="OmiHubInventory.hideProduct(this.getAttribute('data-sku'))">Ẩn thay vì xóa</button><button type="button" class="r35-btn r35-btn-sm" ${busy ? 'disabled' : ''} onclick="OmiHubInventory.cancelDeleteProduct()">Hủy</button></div></div>`;
      }
      return `<div id="r35-sku-delete-confirm" class="r35-banner-warn" style="margin-top:10px;"><div>Không thể xóa vĩnh viễn SKU <code>${esc(dc.sku)}</code> vì vẫn còn tồn kho (Vật lý: <strong>${fNum(dc.physical)}</strong>, Đang giữ: <strong>${fNum(dc.reserved)}</strong>). Bạn có muốn ẩn sản phẩm này khỏi danh sách bán không?</div><div class="r35-flex-wrap" style="margin-top:8px;"><button type="button" id="r35-btn-confirm-hide-sku" class="r35-btn r35-btn-sm r35-btn-primary" ${busy ? 'disabled' : ''} data-sku="${esc(dc.sku)}" onclick="OmiHubInventory.hideProduct(this.getAttribute('data-sku'))">${busy ? 'Đang ẩn...' : 'Ẩn sản phẩm này'}</button><button type="button" class="r35-btn r35-btn-sm" ${busy ? 'disabled' : ''} onclick="OmiHubInventory.cancelDeleteProduct()">Hủy</button></div></div>`;
    }
    if (bdc) {
      const busy = Boolean(state.bulkDeleting);
      const isHide = bdc.mode === 'HIDE';
      const skipNote = bdc.skippedActive > 0 ? ` (${fNum(bdc.skippedActive)} SKU còn tồn/giữ đơn được giữ lại an toàn.)` : '';
      return `<div id="r35-sku-bulk-delete-confirm" class="r35-banner-warn" style="margin-top:10px;"><div>${isHide ? `Xác nhận ẩn <strong>${fNum(bdc.skus.length)}</strong> sản phẩm khỏi danh sách đang bán?` : `Xác nhận xóa vĩnh viễn <strong>${fNum(bdc.skus.length)}</strong> SKU có tồn bằng 0?${skipNote}`}</div><div class="r35-flex-wrap" style="margin-top:8px;"><button type="button" id="${isHide ? 'r35-btn-confirm-bulk-hide-sku' : 'r35-btn-confirm-bulk-delete-sku'}" class="r35-btn r35-btn-sm r35-btn-danger" ${busy ? 'disabled' : ''} onclick="${isHide ? 'OmiHubInventory.confirmBulkHideSelected()' : 'OmiHubInventory.confirmBulkDeleteSelected()'}">${busy ? 'Đang xử lý...' : (isHide ? 'Xác nhận ẩn' : 'Xác nhận xóa')}</button><button type="button" class="r35-btn r35-btn-sm" ${busy ? 'disabled' : ''} onclick="OmiHubInventory.cancelBulkDeleteSelected()">Hủy</button></div></div>`;
    }
    return '';
  }

  function getDeleteBannersHtml(ctx) {
    const st = ctx.state;
    const msg = st.deleteMsg ? ctx.msgBox('r35-sku-delete-notice', st.deleteMsg.cls, '', st.deleteMsg.text) : '';
    return `${msg}${renderDeleteConfirmBanner(st)}`;
  }

  function findSkuStockMeta(state, sku) {
    const target = String(sku || '').trim();
    const prod = (state.products || []).find(x => x && x.sku === target);
    if (prod) {
      return { sku: prod.sku, productName: prod.productName || prod.sku, physical: Number(prod.stockQuantity || 0), reserved: Number(prod.reservedQuantity || 0) };
    }
    const alertItem = (state.alerts && state.alerts.items || []).find(x => x && x.masterSku === target);
    if (alertItem) {
      return { sku: alertItem.masterSku, productName: alertItem.productName || alertItem.masterSku, physical: Number(alertItem.physical || 0), reserved: Number(alertItem.reserved || 0) };
    }
    return { sku: target, productName: target, physical: 0, reserved: 0 };
  }

  async function refreshAfterDeleteOrHide(ctx, removedSku) {
    const st = ctx.state;
    if (removedSku) {
      st.selectedSkus.delete(removedSku);
      if (st.inlineImageEdit && st.inlineImageEdit.sku === removedSku) st.inlineImageEdit = null;
      if (st.inlineAlertEdit && st.inlineAlertEdit.sku === removedSku) st.inlineAlertEdit = null;
    }
    await ctx.loadData();
    const swPanel = typeof document !== 'undefined' ? document.getElementById('view-stock-warning') : null;
    const swVisible = Boolean(swPanel && swPanel.style && swPanel.style.display !== 'none');
    if (st.workspace === 'alerts' || st.alerts.loaded || swVisible) {
      await ctx.fetchStockAlertsPage(null);
    }
  }

  async function confirmDeleteProduct(ctx) {
    const st = ctx.state;
    const dc = st.deleteConfirm;
    if (!dc || !dc.sku) return;
    if (dc.physical !== 0 || dc.reserved !== 0) {
      ctx.renderView();
      return;
    }
    st.deletingSku = dc.sku;
    st.deleteMsg = null;
    ctx.renderView();
    try {
      const res = await ctx.apiRequest('DELETE', `/api/v1/inventory/products/${encodeURIComponent(dc.sku)}`);
      if (res && res.ok) {
        const sku = dc.sku;
        st.deleteConfirm = null;
        st.deleteMsg = { cls: 'r35-banner-ok', text: `Đã xóa vĩnh viễn SKU "${sku}".` };
        await refreshAfterDeleteOrHide(ctx, sku);
      } else {
        const info = ctx.extractErrorInfo(res, 'Không thể xóa sản phẩm.');
        if (info.code === 'CANNOT_DELETE_ACTIVE_STOCK' || (res && res.status === 400 && String(info.message || '').includes('tồn'))) {
          st.deleteConfirm = Object.assign({}, dc, { physical: Math.max(dc.physical, 1) });
        } else {
          st.deleteMsg = { cls: 'r35-banner-err', text: ctx.sanitizeOperatorText(info.message, 'Không thể xóa sản phẩm.') };
        }
      }
    } catch (_) {
      st.deleteMsg = { cls: 'r35-banner-err', text: 'Mất kết nối máy chủ khi xóa sản phẩm.' };
    } finally {
      st.deletingSku = null;
      ctx.renderView();
    }
  }

  async function hideProduct(ctx, sku) {
    const st = ctx.state;
    const target = String(sku || (st.deleteConfirm && st.deleteConfirm.sku) || '').trim();
    if (!target) return;
    st.deletingSku = target;
    st.deleteMsg = null;
    ctx.renderView();
    try {
      const res = await ctx.apiRequest('PATCH', `/api/v1/inventory/products/${encodeURIComponent(target)}`, { body: { action: 'HIDE', status: 'HIDDEN' } });
      if (res && res.ok) {
        st.deleteConfirm = null;
        st.deleteMsg = { cls: 'r35-banner-ok', text: `Đã ẩn sản phẩm "${target}" khỏi danh sách đang bán.` };
        await refreshAfterDeleteOrHide(ctx, target);
      } else {
        const info = ctx.extractErrorInfo(res, 'Không thể ẩn sản phẩm.');
        st.deleteMsg = { cls: 'r35-banner-err', text: ctx.sanitizeOperatorText(info.message, 'Không thể ẩn sản phẩm.') };
      }
    } catch (_) {
      st.deleteMsg = { cls: 'r35-banner-err', text: 'Mất kết nối máy chủ khi ẩn sản phẩm.' };
    } finally {
      st.deletingSku = null;
      ctx.renderView();
    }
  }

  async function runBulkDeleteOrHide(ctx, mode) {
    const st = ctx.state;
    const bdc = st.bulkDeleteConfirm;
    if (!bdc || !bdc.skus.length) return;
    st.bulkDeleting = true;
    st.deleteMsg = null;
    ctx.renderView();
    let okCount = 0;
    let errMsg = null;
    try {
      for (const sku of bdc.skus) {
        const res = mode === 'HIDE'
          ? await ctx.apiRequest('PATCH', `/api/v1/inventory/products/${encodeURIComponent(sku)}`, { body: { action: 'HIDE', status: 'HIDDEN' } })
          : await ctx.apiRequest('DELETE', `/api/v1/inventory/products/${encodeURIComponent(sku)}`);
        if (res && res.ok) {
          okCount++;
          st.selectedSkus.delete(sku);
        } else {
          errMsg = ctx.sanitizeOperatorText(ctx.extractErrorInfo(res, `Thao tác lỗi cho "${sku}".`).message, `Thao tác lỗi cho "${sku}".`);
        }
      }
    } catch (_) {
      errMsg = 'Mất kết nối máy chủ khi xử lý hàng loạt.';
    }
    try {
      st.bulkDeleteConfirm = null;
      st.deleteMsg = errMsg
        ? { cls: 'r35-banner-err', text: `Đã xử lý ${okCount}/${bdc.skus.length} SKU. ${errMsg}` }
        : { cls: 'r35-banner-ok', text: mode === 'HIDE' ? `Đã ẩn ${okCount} sản phẩm khỏi danh sách đang bán.` : `Đã xóa vĩnh viễn ${okCount} SKU có tồn bằng 0.` };
      if (okCount > 0) await refreshAfterDeleteOrHide(ctx, null);
    } catch (_) {
      st.deleteMsg = { cls: 'r35-banner-err', text: 'Đã xử lý xong nhưng tải lại danh sách thất bại. Vui lòng thử lại.' };
    } finally {
      st.bulkDeleting = false;
      ctx.renderView();
    }
  }

  function mktSyncState(state) {
    if (!state.marketplaceSync) {
      state.marketplaceSync = {
        open: false,
        refreshing: false,
        loading: false,
        applying: false,
        rollingBack: false,
        createMissingSkus: true,
        progressText: '',
        error: null,
        appliedResult: null,
        rollbackNotice: null,
        preview: null,
        shopStatuses: [],
      };
    }
    return state.marketplaceSync;
  }

  function formatShopBadgeStatus(st) {
    if (st === 'FRESH' || st === 'COMPLETED') return { label: 'Đã mới', cls: 'r35-badge-verified' };
    if (st === 'QUEUED_BRIDGE') return { label: 'Đã gửi TikTok Bridge', cls: 'r35-badge-verified' };
    if (st === 'BRIDGE_OFFLINE') return { label: 'Bridge tắt (dùng bản gần nhất)', cls: 'r35-badge-low' };
    if (st === 'PARTIAL') return { label: 'Đang quét...', cls: 'r35-badge-low' };
    if (st === 'ERROR') return { label: 'Lỗi kết nối', cls: 'r35-badge-out' };
    return { label: st || 'Chờ', cls: '' };
  }

  function renderMarketplaceStockSyncPanel(state, isMob) {
    const ms = mktSyncState(state);
    if (!ms.open) return '';

    const pv = ms.preview;
    const shopChipsHtml = (ms.shopStatuses || []).length > 0
      ? `<div style="display:flex;flex-wrap:wrap;gap:6px;margin-top:8px;">${ms.shopStatuses.map(s => {
          const b = formatShopBadgeStatus(s.status);
          return `<span class="r35-badge ${b.cls}" style="font-size:11px;">${esc(String(s.channel || '').toUpperCase())} · ${esc(s.shopName || s.shopId)}: ${esc(b.label)}${s.error ? ` (${esc(s.error)})` : ''}</span>`;
        }).join('')}</div>`
      : '';

    const policyWarningHtml = pv && pv.defaultsPolicyWarning
      ? `<div id="r35-mkt-sync-policy-warning" class="r35-banner r35-banner-err" style="margin-top:8px;"><strong>Cảnh báo cấu hình chính sách tồn kho:</strong> ${esc(pv.defaultsPolicyWarning)}</div>`
      : '';

    const exclusions = pv
      ? [
          pv.skippedIncompleteSnapshotVariantsCount > 0 ? `Chưa quét xong: ${fNum(pv.skippedIncompleteSnapshotVariantsCount)}` : '',
          pv.skippedStaleSnapshotVariantsCount > 0 ? `Ảnh chụp quá cũ: ${fNum(pv.skippedStaleSnapshotVariantsCount)}` : '',
          pv.skippedFutureTimestampVariantsCount > 0 ? `Mốc thời gian tương lai: ${fNum(pv.skippedFutureTimestampVariantsCount)}` : '',
          pv.skippedUnknownStockCount > 0 ? `Thiếu số tồn: ${fNum(pv.skippedUnknownStockCount)}` : '',
          pv.skippedUnknownStockSourceCount > 0 ? `Nguồn không hợp lệ: ${fNum(pv.skippedUnknownStockSourceCount)}` : '',
          pv.skippedMultiPoolConflictsCount > 0 ? `Xung đột đa kho: ${fNum(pv.skippedMultiPoolConflictsCount)}` : '',
        ].filter(Boolean)
      : [];

    const conflicts = pv && Array.isArray(pv.multiPoolConflicts) ? pv.multiPoolConflicts : [];
    const conflictsHtml = conflicts.length > 0
      ? `<div id="r35-mkt-sync-multipool-conflicts" class="r35-banner r35-banner-err" style="margin-top:8px;">
          <div><strong>Cảnh báo xung đột đa kho (${fNum(conflicts.length)} SKU bị loại trừ an toàn):</strong></div>
          <div style="font-size:12px;margin-top:4px;">${conflicts.slice(0, 6).map(cf => `${esc(cf.sku)} (${(cf.pools || []).map(p => `${esc(p.poolName || p.poolId || 'Kho')}: ${fNum(p.minStock)}`).join(' vs ')})`).join(' · ')}</div>
        </div>`
      : '';

    const kpiHtml = pv
      ? `<div style="display:grid;grid-template-columns:repeat(${isMob ? 2 : 4},minmax(0,1fr));gap:8px;margin-top:10px;">
          <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:8px 10px;"><div class="r35-muted" style="font-size:11px;">SKU cập nhật tồn</div><div style="font-size:16px;font-weight:700;color:#0f172a;">${fNum(pv.updatedCount)}</div></div>
          <div style="background:#eff6ff;border:1px solid #bfdbfe;border-radius:8px;padding:8px 10px;"><div class="r35-muted" style="font-size:11px;">SKU mới từ Sàn</div><div style="font-size:16px;font-weight:700;color:#1d4ed8;">${fNum(pv.createdCount)}</div></div>
          <div style="background:#fefce8;border:1px solid #fde68a;border-radius:8px;padding:8px 10px;"><div class="r35-muted" style="font-size:11px;">Combo bỏ qua</div><div style="font-size:16px;font-weight:700;color:#a16207;">${fNum(pv.skippedComboVariantsCount)}</div></div>
          <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:8px 10px;"><div class="r35-muted" style="font-size:11px;">SKU riêng OmiHub (giữ nguyên)</div><div style="font-size:16px;font-weight:700;color:#475569;">${fNum(pv.unmatchedMasterSkusCount)}</div></div>
        </div>
        <div style="margin-top:8px;font-size:12px;color:#334155;">Tổng tồn vật lý kho: <strong>${fNum(pv.totalPhysicalBefore)}</strong> → <strong>${fNum(pv.totalPhysicalAfter)}</strong> · Đang khớp sẵn: <strong>${fNum(pv.unchangedCount)}</strong> SKU</div>
        ${exclusions.length > 0 ? `<div id="r35-mkt-sync-exclusions" style="margin-top:6px;display:flex;flex-wrap:wrap;gap:6px;">${exclusions.map(txt => `<span class="r35-badge r35-badge-low" style="font-size:11px;">${esc(txt)}</span>`).join('')}</div>` : ''}
        ${conflictsHtml}`
      : '';

    let listHtml = '';
    if (pv && !ms.loading) {
      const combined = [];
      for (const u of (pv.updates || [])) {
        combined.push({ kind: 'UPDATE', sku: u.sku, name: u.productName, cur: u.currentStock, next: u.targetStock, delta: u.delta, div: u.hasCrossShopDivergence, costUnknown: u.costStatus === 'UNKNOWN', costVerifiedZero: u.costStatus === 'VERIFIED_ZERO', reportedGross: u.observationBasis === 'MARKETPLACE_REPORTED_OBSERVATION', sources: u.sources || [] });
      }
      for (const c of (pv.creates || [])) {
        combined.push({ kind: 'CREATE', sku: c.sku, name: c.productName, cur: 0, next: c.targetStock, delta: c.targetStock, div: c.hasCrossShopDivergence, costUnknown: c.costStatus === 'UNKNOWN' || c.costPrice === null, costVerifiedZero: false, reportedGross: c.observationBasis === 'MARKETPLACE_REPORTED_OBSERVATION', priceUnknown: c.sellingPriceStatus === 'UNKNOWN', sources: c.sources || [] });
      }
      if (combined.length === 0) {
        listHtml = '<div style="margin-top:10px;padding:12px;border:1px dashed #cbd5e1;border-radius:8px;text-align:center;font-size:12.5px;color:#475569;">Tồn kho OmiHub đã khớp 100% với các biến thể đơn hợp lệ từ API Sàn.</div>';
      } else if (isMob) {
        listHtml = `<div id="r35-mkt-sync-mobile-list" style="margin-top:10px;display:flex;flex-direction:column;gap:8px;max-height:360px;overflow-y:auto;">${combined.slice(0, 40).map(item => {
          const deltaStr = item.delta > 0 ? `+${fNum(item.delta)}` : fNum(item.delta);
          const srcLabel = item.sources.slice(0, 2).map(s => `${String(s.channel || '').toUpperCase()}:${fNum(s.stockQuantity)}`).join(' · ');
          const basisTag = item.reportedGross ? ' · Tồn báo cáo sàn' : '';
          const costTag = item.costUnknown ? ' · Chưa có giá vốn' : (item.costVerifiedZero ? ' · Giá vốn 0đ (đã xác minh)' : '');
          return `<div class="r35-card" style="padding:10px;border:1px solid #e2e8f0;">
            <div style="display:flex;justify-content:space-between;gap:8px;align-items:flex-start;">
              <div><span class="r35-badge ${item.kind === 'CREATE' ? 'r35-badge-verified' : 'r35-badge-low'}" style="font-size:10px;">${item.kind === 'CREATE' ? 'Tạo mới' : 'Cập nhật'}</span> <strong style="font-size:12.5px;">${esc(item.sku)}</strong></div>
              <div style="font-size:12.5px;font-weight:700;color:${item.delta < 0 ? '#b91c1c' : '#15803d'};">${fNum(item.cur)} → ${fNum(item.next)} (${deltaStr})</div>
            </div>
            <div class="r35-muted" style="font-size:11.5px;margin-top:4px;">${esc(item.name || '')}</div>
            ${(srcLabel || costTag || basisTag) ? `<div class="r35-muted" style="font-size:11px;margin-top:2px;">Nguồn: ${esc(srcLabel || 'Sàn')}${item.div ? ' (chọn MIN)' : ''}${esc(basisTag)}${esc(costTag)}</div>` : ''}
          </div>`;
        }).join('')}${combined.length > 40 ? `<div class="r35-muted" style="text-align:center;font-size:11.5px;">Hiển thị 40/${fNum(combined.length)} thay đổi đầu tiên.</div>` : ''}</div>`;
      } else {
        listHtml = `<div class="r35-scroll-x" style="margin-top:10px;max-height:340px;overflow-y:auto;border:1px solid #e2e8f0;border-radius:8px;">
          <table class="r35-table" id="r35-mkt-sync-table">
            <thead><tr><th>Loại</th><th>Mã SKU</th><th>Sản phẩm</th><th class="r35-tc">Tồn OmiHub</th><th class="r35-tc">Tồn API Sàn</th><th class="r35-tc">Chênh lệch</th><th>Nguồn Sàn &amp; Ghi chú</th></tr></thead>
            <tbody>${combined.slice(0, 60).map(item => {
              const deltaStr = item.delta > 0 ? `+${fNum(item.delta)}` : fNum(item.delta);
              const srcLabel = item.sources.slice(0, 3).map(s => `${String(s.channel || '').toUpperCase()}:${fNum(s.stockQuantity)}`).join(' · ');
              return `<tr>
                <td><span class="r35-badge ${item.kind === 'CREATE' ? 'r35-badge-verified' : 'r35-badge-low'}">${item.kind === 'CREATE' ? 'Tạo mới' : 'Cập nhật'}</span></td>
                <td><strong>${esc(item.sku)}</strong></td>
                <td style="max-width:260px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(item.name || '')}</td>
                <td class="r35-tc r35-num">${fNum(item.cur)}</td>
                <td class="r35-tc r35-num" style="font-weight:700;">${fNum(item.next)}</td>
                <td class="r35-tc r35-num" style="font-weight:700;color:${item.delta < 0 ? '#b91c1c' : '#15803d'};">${deltaStr}</td>
                <td style="font-size:11.5px;color:#475569;">${esc(srcLabel)}${item.div ? ' · <span style="color:#b45309;">chọn MIN</span>' : ''}${item.reportedGross ? ' · <span style="color:#475569;">Tồn báo cáo sàn</span>' : ''}${item.costUnknown ? ' · <span style="color:#9a3412;">Chưa có giá vốn</span>' : (item.costVerifiedZero ? ' · <span style="color:#475569;">Giá vốn 0đ (đã xác minh)</span>' : '')}</td>
              </tr>`;
            }).join('')}</tbody>
          </table>
        </div>${combined.length > 60 ? `<div class="r35-muted" style="margin-top:6px;font-size:11.5px;">Hiển thị 60/${fNum(combined.length)} thay đổi đầu tiên; khi bấm xác nhận sẽ đồng bộ toàn bộ.</div>` : ''}`;
      }
    }

    const totalPending = pv ? Number(pv.updatedCount || 0) + Number(pv.createdCount || 0) : 0;
    const applyDisabled = ms.loading || ms.refreshing || ms.applying || !pv || Boolean(pv.defaultsPolicyInvalid) || totalPending === 0;

    return `<div id="r35-mkt-sync-panel" class="r35-card" style="margin-top:10px;border:1px solid #fdba74;background:#fff;">
      <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px;flex-wrap:wrap;">
        <div>
          <h3 style="margin:0;font-size:15px;color:#0f172a;">Đối soát &amp; Đồng bộ tồn chuẩn từ API Sàn</h3>
          <div class="r35-sub" style="margin-top:2px;font-size:12px;">Shopee / Lazada Open API &amp; TikTok Seller Center Bridge · Chỉ lấy biến thể đơn (bỏ qua combo) · Hỗ trợ hoàn tác 1 chạm</div>
        </div>
        <div style="display:flex;gap:6px;flex-wrap:wrap;">
          <button type="button" id="r35-btn-mkt-refresh-preview" class="r35-btn r35-btn-sm" ${ms.refreshing || ms.loading || ms.applying ? 'disabled' : ''} onclick="OmiHubInventory.refreshCatalogAndPreview()">${ms.refreshing ? 'Đang lấy từ Sàn...' : 'Quét lại từ Sàn'}</button>
          <button type="button" id="r35-btn-mkt-close" class="r35-btn r35-btn-sm" onclick="OmiHubInventory.closeMarketplaceStockSyncPanel()">Đóng</button>
        </div>
      </div>
      <div style="margin-top:8px;display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;">
        <label style="display:inline-flex;align-items:center;gap:6px;font-size:12.5px;color:#334155;cursor:pointer;">
          <input type="checkbox" id="r35-mkt-create-missing" ${ms.createMissingSkus ? 'checked' : ''} ${ms.loading || ms.applying ? 'disabled' : ''} onchange="OmiHubInventory.toggleMarketplaceCreateMissing(this.checked)" />
          <span>Tạo mới SKU đơn chưa có trong kho (tự nối Recipe 1:1)</span>
        </label>
        <button type="button" id="r35-btn-mkt-apply" class="r35-btn r35-btn-sm r35-btn-primary" ${applyDisabled ? 'disabled style="opacity:0.5;cursor:not-allowed;"' : ''} onclick="OmiHubInventory.applyMarketplaceStockSync()">${ms.applying ? 'Đang đồng bộ...' : `Xác nhận đồng bộ (${fNum(totalPending)} SKU)`}</button>
      </div>
      ${ms.progressText ? `<div id="r35-mkt-sync-progress" style="margin-top:8px;font-size:12px;color:#1d4ed8;font-weight:600;">${esc(ms.progressText)}</div>` : ''}
      ${shopChipsHtml}
      ${policyWarningHtml}
      ${ms.error ? `<div id="r35-mkt-sync-error" class="r35-banner r35-banner-err" style="margin-top:8px;">${esc(ms.error)}</div>` : ''}
      ${ms.rollbackNotice ? `<div id="r35-mkt-sync-rollback-msg" class="r35-banner r35-banner-ok" style="margin-top:8px;">${esc(ms.rollbackNotice)}</div>` : ''}
      ${ms.appliedResult ? `<div id="r35-mkt-sync-applied" class="r35-banner ${ms.appliedResult.partialFailure ? 'r35-banner-err' : 'r35-banner-ok'}" style="margin-top:8px;display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
        <span>${ms.appliedResult.partialFailure ? 'Cảnh báo: Đã ghi tồn kho nhưng kích hoạt Recipe 1:1 gặp lỗi một phần' : '✓ Đã đồng bộ xong'} (${esc(ms.appliedResult.batchId)}): cập nhật ${fNum(ms.appliedResult.updatedCount)} SKU, tạo mới ${fNum(ms.appliedResult.createdCount)} SKU, tổng tồn ${fNum(ms.appliedResult.totalPhysicalBefore)} → ${fNum(ms.appliedResult.totalPhysicalAfter)}.</span>
        <button type="button" id="r35-btn-mkt-rollback" class="r35-btn r35-btn-sm" data-batch-id="${esc(ms.appliedResult.batchId)}" ${ms.rollingBack ? 'disabled' : ''} onclick="OmiHubInventory.rollbackMarketplaceStockBatch(this.getAttribute('data-batch-id'))">${ms.rollingBack ? 'Đang hoàn tác...' : 'Hoàn tác lô này'}</button>
      </div>` : ''}
      ${kpiHtml}
      ${listHtml}
    </div>`;
  }

  async function loadMarketplaceStockPreview(ctx, opts) {
    const core = getCore();
    const ms = mktSyncState(ctx.state);
    const preservedError = opts && opts.preserveError ? ms.error : null;
    ms.loading = true;
    if (!preservedError) ms.error = null;
    if (!ms.refreshing) ms.progressText = 'Đang tính toán đối soát tồn kho 1:1...';
    ctx.renderView();
    try {
      const res = await core.apiRequest('POST', '/api/v1/inventory/marketplace-stock/preview', {
        body: { createMissingSkus: Boolean(ms.createMissingSkus) },
      });
      if (!res || !res.ok || !res.json || !res.json.data) {
        throw new Error(core.extractErrorInfo(res, 'Không tạo được bản xem trước tồn kho từ Sàn.').message);
      }
      ms.preview = res.json.data;
      if (preservedError) ms.error = preservedError;
      ms.progressText = '';
    } catch (err) {
      ms.error = preservedError || String((err && err.message) || err || 'Lỗi đối soát tồn kho.');
      ms.progressText = '';
    } finally {
      ms.loading = false;
      ctx.renderView();
    }
    return ms.preview;
  }

  async function refreshCatalogAndPreview(ctx) {
    const core = getCore();
    const ms = mktSyncState(ctx.state);
    ms.open = true;
    ms.refreshing = true;
    ms.error = null;
    ms.appliedResult = null;
    ms.rollbackNotice = null;
    ms.shopStatuses = [];
    ms.progressText = 'Đang kết nối API Shopee / Lazada / TikTok để lấy tồn mới nhất...';
    ctx.renderView();
    let roundAnchorAt = null;
    let roundPages = 0;
    let roundVariants = 0;
    let refreshFailed = false;
    try {
      for (let loop = 0; loop < 60; loop++) {
        const res = await core.apiRequest('POST', '/api/v1/inventory/marketplace-stock/refresh-catalog', {
          body: roundAnchorAt ? { minUpdatedAt: roundAnchorAt } : {},
        });
        if (!res || !res.ok || !res.json || !res.json.data) {
          throw new Error(core.extractErrorInfo(res, 'Không làm mới được dữ liệu catalog từ Sàn.').message);
        }
        const d = res.json.data;
        if (!roundAnchorAt && Number.isFinite(Number(d.anchorUpdatedAt || d.minUpdatedAt))) {
          roundAnchorAt = Number(d.anchorUpdatedAt || d.minUpdatedAt);
        }
        roundPages += Number(d.totalPagesFetched || 0);
        roundVariants += Number(d.totalVariantsSaved || 0);
        ms.shopStatuses = Array.isArray(d.shops) ? d.shops : ms.shopStatuses;
        ms.progressText = d.hasMore
          ? `Đang lấy tiếp dữ liệu từ Sàn (đã quét ${fNum(roundPages)} trang · ${fNum(roundVariants)} biến thể)...`
          : `Đã quét xong ${fNum(roundPages)} trang (${fNum(roundVariants)} biến thể). Đang lập bảng đối soát...`;
        ctx.renderView();
        if (!d.hasMore) break;
      }
    } catch (err) {
      refreshFailed = true;
      ms.error = String((err && err.message) || err || 'Không thể làm mới catalog từ Sàn.');
    } finally {
      ms.refreshing = false;
    }
    return loadMarketplaceStockPreview(ctx, { preserveError: refreshFailed });
  }

  async function openMarketplaceStockSyncPanel(ctx) {
    const ms = mktSyncState(ctx.state);
    if (ms.open && !ms.loading && !ms.refreshing && !ms.applying) {
      ms.open = false;
      ctx.renderView();
      return;
    }
    ms.open = true;
    ms.error = null;
    ms.rollbackNotice = null;
    ctx.renderView();
    if (!ms.preview && !ms.loading && !ms.refreshing) {
      return refreshCatalogAndPreview(ctx);
    }
  }

  function closeMarketplaceStockSyncPanel(ctx) {
    const ms = mktSyncState(ctx.state);
    ms.open = false;
    ctx.renderView();
  }

  function toggleMarketplaceCreateMissing(ctx, checked) {
    const ms = mktSyncState(ctx.state);
    ms.createMissingSkus = Boolean(checked);
    return loadMarketplaceStockPreview(ctx);
  }

  async function applyMarketplaceStockSync(ctx) {
    const core = getCore();
    const ms = mktSyncState(ctx.state);
    if (!ms.preview || !ms.preview.previewToken) {
      ms.error = 'Vui lòng tải lại bản xem trước trước khi áp dụng.';
      ctx.renderView();
      return null;
    }
    ms.applying = true;
    ms.error = null;
    ms.rollbackNotice = null;
    ctx.renderView();
    try {
      const res = await core.apiRequest('POST', '/api/v1/inventory/marketplace-stock/apply', {
        body: {
          confirmed: true,
          previewToken: ms.preview.previewToken,
          createMissingSkus: Boolean(ms.createMissingSkus),
        },
      });
      if (!res || !res.ok || !res.json || !res.json.data) {
        throw new Error(core.extractErrorInfo(res, 'Không thể áp dụng đồng bộ tồn kho.').message);
      }
      ms.appliedResult = res.json.data;
      await loadMarketplaceStockPreview(ctx);
      await ctx.loadData();
      return ms.appliedResult;
    } catch (err) {
      ms.error = String((err && err.message) || err || 'Lỗi áp dụng đồng bộ tồn kho.');
      return null;
    } finally {
      ms.applying = false;
      ctx.renderView();
    }
  }

  async function rollbackMarketplaceStockBatch(ctx, batchId) {
    const cleanId = String(batchId || '').trim();
    if (!cleanId) return;
    const core = getCore();
    const ms = mktSyncState(ctx.state);
    ms.rollingBack = true;
    ms.error = null;
    ctx.renderView();
    try {
      const res = await core.apiRequest('POST', '/api/v1/inventory/bulk-adjust/rollback', {
        body: { batchId: cleanId },
      });
      if (!res || !res.ok) {
        throw new Error(core.extractErrorInfo(res, 'Không thể hoàn tác lô đồng bộ.').message);
      }
      ms.appliedResult = null;
      ms.rollbackNotice = `Đã hoàn tác thành công lô ${cleanId}.`;
      await loadMarketplaceStockPreview(ctx);
      await ctx.loadData();
    } catch (err) {
      ms.error = String((err && err.message) || err || 'Lỗi hoàn tác lô đồng bộ.');
    } finally {
      ms.rollingBack = false;
      ctx.renderView();
    }
  }

  window.OmiHubInventorySubtabsMobile = {
    resolveCatalogMappingState,
    describeCatalogMappingBadge,
    renderCatalogMobileCards,
    renderCatalogDesktopTable,
    renderCatalogBody,
    renderCatalogMappingModal,
    openCatalogMappingModal,
    closeCatalogMappingModal,
    setMappingModalComboMode,
    pickWarehouseSkuForRecipe,
    stepRecipeRowQty,
    searchWarehouseSkus,
    onSkuPickerSearchInput,
    onCatalogSearchInput,
    cancelCatalogSearchTimer,
    runCatalogSearchNow,
    saveCatalogMapping,
    toggleSkuPickerCopy,
    toggleQuickCreateSkuInModal,
    setQuickCreateSkuField,
    submitQuickCreateSkuInModal,
    activateCatalogRecipe,
    unlinkCatalogRecipe,
    requestModalUnlinkConfirm,
    cancelModalUnlinkConfirm,
    confirmModalUnlink,
    copyRecipeFromVariantJson,
    renderAlertsMobileCards,
    renderAlertsDesktopTable,
    renderAlertsBody,
    renderStockWarningPage,
    renderPoolsAllocMobileCards,
    renderPoolsAllocDesktopTable,
    renderPoolsAllocBody,
    renderRecipePicklistMobileCards,
    renderRecipePicklistBody,
    autoActivateCatalogExact,
    quickCreateCatalogSku,
    renderSelectionActionBar,
    getDeleteBannersHtml,
    findSkuStockMeta,
    confirmDeleteProduct,
    hideProduct,
    runBulkDeleteOrHide,
    renderMarketplaceStockSyncPanel,
    openMarketplaceStockSyncPanel,
    closeMarketplaceStockSyncPanel,
    toggleMarketplaceCreateMissing,
    loadMarketplaceStockPreview,
    refreshCatalogAndPreview,
    applyMarketplaceStockSync,
    rollbackMarketplaceStockBatch,
  };
})(typeof window !== 'undefined' ? window : globalThis);
