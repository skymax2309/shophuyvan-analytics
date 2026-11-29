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

  function resolveCatalogMappingState(item) {
    const raw = String(item && (item.mappingState || item.mapping_state) || '').trim().toUpperCase();
    const st = String(item && item.status || '').trim().toUpperCase();
    if (raw === 'STALE' || raw === 'RETIRED' || item?.isStale === true || item?.stale === true || item?.retired === true || st === 'STALE' || st === 'RETIRED') {
      return 'STALE';
    }
    if (raw === 'ACTIVE' || item?.activeVersion || item?.active_version) return 'ACTIVE';
    if (raw === 'DRAFT' || (item?.draftVersion !== null && item?.draftVersion !== undefined)) return 'DRAFT';
    return 'PENDING_MAPPING';
  }

  function describeCatalogMappingBadge(item, mapState) {
    const comps = Array.isArray(item && item.activeComponents) ? item.activeComponents : [];
    const extSku = String(item && item.externalSku || '').trim();
    const matched = String(item && item.matchedMasterSku || '').trim();
    if (mapState === 'STALE') {
      return { cls: 'r35-badge-missing', label: '🔴 Ngừng bán' };
    }
    if (mapState === 'ACTIVE') {
      if (comps.length > 1) {
        return { cls: 'r35-badge-verified', label: `🟣 Combo (${comps.length} SKU)` };
      }
      if (comps.length === 1) {
        const c = comps[0];
        const qtyTag = Number(c.quantity) > 1 ? ` x${c.quantity}` : '';
        return { cls: 'r35-badge-verified', label: `🟢 Đã khớp: ${c.masterSku}${qtyTag}` };
      }
      return { cls: 'r35-badge-verified', label: `🟢 Đã khớp${item && item.activeVersion ? ` v${item.activeVersion}` : ''}` };
    }
    if (mapState === 'DRAFT') {
      return { cls: 'r35-badge-draft', label: `🔵 Bản nháp${item && item.draftVersion ? ` v${item.draftVersion}` : ''}` };
    }
    if (matched) {
      return { cls: 'r35-badge-draft', label: `🟡 Trùng mã kho (${matched})` };
    }
    if (!extSku) {
      return { cls: 'r35-badge-pending', label: '🟠 Chưa có mã SKU sàn' };
    }
    return { cls: 'r35-badge-pending', label: '🟠 Chưa có trong kho' };
  }

  function renderCatalogMobileCards(cat, activeChannel, activeShopId, visibleItems) {
    if (cat.loading && (!cat.items || cat.items.length === 0)) {
      return '<div id="r35-catalog-mobile-list" class="shv-sub-mobile-list"><div class="shv-sub-card r35-tc r35-sub">⏳ Đang tải danh mục sản phẩm sàn...</div></div>';
    }
    if (!cat.shopKey) {
      return '<div id="r35-catalog-mobile-list" class="shv-sub-mobile-list"><div class="shv-sub-card r35-tc r35-sub">Chọn gian hàng bên trên để xem sản phẩm từ sàn và liên kết SKU.</div></div>';
    }
    if (!visibleItems || visibleItems.length === 0) {
      return '<div id="r35-catalog-mobile-list" class="shv-sub-mobile-list"><div class="shv-sub-card r35-tc r35-sub">Không có sản phẩm nào phù hợp bộ lọc hiện tại.</div></div>';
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
      const isQuickCreating = cat.quickCreatingKey === key;
      const canPromote = (mapState === 'DRAFT' || Number(item.draftVersion) > 0) && mapState !== 'ACTIVE' && mapState !== 'STALE';
      const canRetire = mapState !== 'STALE';

      let primaryBtn = '';
      if (canPromote) {
        primaryBtn = `<button type="button" class="r35-btn r35-btn-sm r35-btn-primary" data-action="activate-recipe" data-channel="${esc(activeChannel)}" data-shop-id="${esc(activeShopId)}" data-item-id="${esc(itemId)}" data-variant-id="${esc(varId)}" data-version="${esc(String(item.draftVersion || 1))}" ${isActivating ? 'disabled' : ''} onclick="OmiHubInventory.activateCatalogRecipe(this.getAttribute('data-channel'),this.getAttribute('data-shop-id'),this.getAttribute('data-item-id'),this.getAttribute('data-variant-id'),Number(this.getAttribute('data-version')))">${isActivating ? 'Đang bật...' : '⚡ Kích hoạt'}</button>`;
      } else if (mapState === 'PENDING_MAPPING' && matched) {
        primaryBtn = `<button type="button" class="r35-btn r35-btn-sm r35-btn-primary" data-action="auto-activate-single" data-channel="${esc(activeChannel)}" data-shop-id="${esc(activeShopId)}" data-item-id="${esc(itemId)}" data-variant-id="${esc(varId)}" ${isActivating ? 'disabled' : ''} onclick="OmiHubInventory.autoActivateCatalogExact(this.getAttribute('data-channel'),this.getAttribute('data-shop-id'),this.getAttribute('data-item-id'),this.getAttribute('data-variant-id'))">${isActivating ? 'Đang khớp...' : '⚡ Khớp ngay'}</button>`;
      } else if (mapState === 'PENDING_MAPPING' && extSku && !matched) {
        primaryBtn = `<button type="button" class="r35-btn r35-btn-sm r35-btn-primary" data-action="quick-create-sku" data-channel="${esc(activeChannel)}" data-shop-id="${esc(activeShopId)}" data-item-id="${esc(itemId)}" data-variant-id="${esc(varId)}" data-sku="${esc(extSku)}" data-title="${esc(item.title || extSku)}" data-price="${esc(String(item.price ?? 0))}" ${isQuickCreating ? 'disabled' : ''} onclick="OmiHubInventory.quickCreateCatalogSku(this.getAttribute('data-channel'),this.getAttribute('data-shop-id'),this.getAttribute('data-item-id'),this.getAttribute('data-variant-id'),this.getAttribute('data-sku'),this.getAttribute('data-title'),this.getAttribute('data-price'))">${isQuickCreating ? 'Đang tạo...' : '+ Tạo SKU & Khớp'}</button>`;
      }

      const bindLabel = mapState === 'ACTIVE' ? '🧩 Sửa / Combo' : '🧩 Ghép tay';
      const bindBtn = `<button type="button" class="r35-btn r35-btn-sm" data-action="bind-recipe" data-channel="${esc(activeChannel)}" data-shop-id="${esc(activeShopId)}" data-item-id="${esc(itemId)}" data-variant-id="${esc(varId)}" onclick="OmiHubInventory.bindCatalogVariantToRecipe(this.getAttribute('data-channel'),this.getAttribute('data-shop-id'),this.getAttribute('data-item-id'),this.getAttribute('data-variant-id'))">${bindLabel}</button>`;
      const retireBtn = canRetire
        ? `<button type="button" class="r35-btn r35-btn-sm r35-btn-danger" data-action="retire-stale" data-item-id="${esc(itemId)}" data-variant-id="${esc(varId)}" onclick="OmiHubInventory.requestRetireStaleCatalog('single',this.getAttribute('data-item-id'),this.getAttribute('data-variant-id'))">🗃️ Ngừng bán</button>`
        : '';

      return `<div class="shv-sub-card" data-catalog-item="${esc(itemId)}" data-catalog-variant="${esc(varId)}" data-mapping-state="${esc(mapState)}">
<div class="shv-sub-card-head">
${thumb(item.imageUrl || item.itemImageUrl, item.title || itemId)}
<div class="shv-sub-card-body">
<div class="shv-sub-card-title">${esc(item.title || itemId)}</div>
${item.variantName ? `<div class="shv-sub-card-variant">Phân loại: ${esc(item.variantName)}</div>` : ''}
<div class="r35-muted">SKU sàn: <strong>${extSku ? esc(extSku) : 'Chưa có'}</strong> · ${esc(fDate(item.changedAt))}</div>
<div class="r35-muted" style="font-size:11px;">ID: <code>${esc(itemId)}</code> / <code>${esc(varId)}</code></div>
</div>
</div>
<div class="shv-sub-card-status"><span class="r35-badge ${badge.cls}">${esc(badge.label)}</span></div>
<div class="shv-sub-card-metrics">
<div class="shv-sub-metric"><span>Tồn sàn</span><strong>${esc(mktStockText)}</strong></div>
<div class="shv-sub-metric"><span>Giá sàn</span><strong>${esc(priceText)}</strong></div>
</div>
<div class="shv-sub-card-actions">${primaryBtn}${bindBtn}${retireBtn}</div>
</div>`;
    }).join('');

    return `<div id="r35-catalog-mobile-list" class="shv-sub-mobile-list">${cards}</div>`;
  }

  function renderAlertsMobileCards(al, collisionMap, opts) {
    const core = getCore();
    const renderWarn = typeof core.renderSkuCaseWarnBadge === 'function' ? core.renderSkuCaseWarnBadge : function () { return ''; };
    const prefix = opts && opts.idPrefix ? String(opts.idPrefix) : 'r35-';
    if (al.loading && (!al.items || al.items.length === 0)) {
      return `<div id="${prefix}alerts-mobile-list" class="shv-sub-mobile-list"><div class="shv-sub-card r35-tc r35-sub">⏳ Đang quét cảnh báo tồn thấp từ Core API...</div></div>`;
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
      const badgeText = item.state === 'OUT_OF_STOCK' ? '🔴 Hết hàng' : item.state === 'LOW_STOCK' ? '🟡 Sắp hết' : '⚠️ Cần đối soát';
      const isEditing = al.editingSku === item.masterSku;
      const editControls = isEditing
        ? `<div class="shv-sub-card-edit-row"><label class="r35-label" for="${prefix}alert-row-input">Ngưỡng cảnh báo mới</label><input type="number" id="${prefix}alert-row-input" class="r35-input" min="0" step="1" value="${esc(al.editValue)}" oninput="OmiHubInventory.updateAlertTabEditValue(this.value)" /></div><div class="shv-sub-card-actions"><button type="button" class="r35-btn r35-btn-sm r35-btn-primary" ${al.savingSku === item.masterSku ? 'disabled' : ''} data-sku="${esc(item.masterSku)}" onclick="OmiHubInventory.saveAlertTabThreshold(this.getAttribute('data-sku'))">Lưu ngưỡng</button><button type="button" class="r35-btn r35-btn-sm" onclick="OmiHubInventory.cancelAlertTabEdit()">Hủy</button></div>`
        : `<div class="shv-sub-card-actions"><button type="button" class="r35-btn r35-btn-sm" data-sku="${esc(item.masterSku)}" data-threshold="${esc(String(item.threshold))}" onclick="OmiHubInventory.startAlertTabEdit(this.getAttribute('data-sku'),Number(this.getAttribute('data-threshold')))">✏️ Sửa ngưỡng</button></div>`;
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

      if (singleKey) {
        const res = await core.apiRequest('POST', '/api/v1/inventory/recipes/auto-activate-exact', {
          body: { channel, shopId, variants: [{ itemId: iidOpt, variantId: vidOpt }] },
        });
        if (!res || !res.ok) {
          cat.error = core.sanitizeOperatorText(core.extractErrorInfo(res, 'Không khớp tự động được SKU.').message, 'Không khớp tự động được SKU.');
          return;
        }
        const d = core.unwrapData(res) || {};
        totalActivated = toNum(d.activatedCount, 0);
        lastUnmatched = toNum(d.unmatchedCount, 0);
        lastComboSkipped = toNum(d.skippedDraftComboCount, 0);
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
          if (!d.hasMore || roundAct === 0) break;
        }
      }

      if (totalActivated > 0) {
        const extra = [];
        if (lastUnmatched > 0) extra.push(`${fNum(lastUnmatched)} mã chưa có trong kho`);
        if (lastComboSkipped > 0) extra.push(`${fNum(lastComboSkipped)} nháp Combo giữ nguyên`);
        cat.notice = `Đã tự động khớp & kích hoạt ${fNum(totalActivated)} SKU trùng mã${extra.length ? ` (${extra.join(', ')})` : ''}.`;
        await ctx.fetchCatalogVariantsPage(null);
      } else if (lastUnmatched > 0) {
        cat.notice = `Không có SKU trùng mã mới để kích hoạt (${fNum(lastUnmatched)} mã trên sàn chưa có SKU tương ứng trong kho).`;
      } else if (lastComboSkipped > 0) {
        cat.notice = `Đã giữ nguyên ${fNum(lastComboSkipped)} biến thể đang có bản nháp Combo riêng.`;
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
        body: { channel: ch, shopId: sid, variants: [{ itemId: iid, variantId: vid }] },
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
    const rowsHtml = cat.loading && (!cat.items || cat.items.length === 0)
      ? '<tr><td colspan="6" class="r35-tc r35-sub" style="padding:28px;">⏳ Đang tải danh mục sản phẩm sàn...</td></tr>'
      : !cat.shopKey
        ? '<tr><td colspan="6" class="r35-tc r35-sub" style="padding:28px;">Vui lòng chọn gian hàng để xem danh mục biến thể sàn &amp; trạng thái mapping SKU.</td></tr>'
        : !visibleItems || visibleItems.length === 0
          ? '<tr><td colspan="6" class="r35-tc r35-sub" style="padding:28px;">Không có biến thể sàn nào phù hợp bộ lọc hiện tại.</td></tr>'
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
              const isQuick = cat.quickCreatingKey === key;
              const canPromote = (mapState === 'DRAFT' || Number(item.draftVersion) > 0) && mapState !== 'ACTIVE' && mapState !== 'STALE';
              const canRetire = mapState !== 'STALE';
              const matchBtn = !canPromote && mapState === 'PENDING_MAPPING' && matched
                ? `<button type="button" class="r35-btn r35-btn-sm r35-btn-primary" data-action="auto-activate-single" data-channel="${esc(activeChannel)}" data-shop-id="${esc(activeShopId)}" data-item-id="${esc(itemId)}" data-variant-id="${esc(varId)}" ${isActivating ? 'disabled' : ''} onclick="OmiHubInventory.autoActivateCatalogExact(this.getAttribute('data-channel'),this.getAttribute('data-shop-id'),this.getAttribute('data-item-id'),this.getAttribute('data-variant-id'))">${isActivating ? 'Đang khớp...' : '⚡ Khớp ngay'}</button>`
                : !canPromote && mapState === 'PENDING_MAPPING' && extSku && !matched
                  ? `<button type="button" class="r35-btn r35-btn-sm r35-btn-primary" data-action="quick-create-sku" data-channel="${esc(activeChannel)}" data-shop-id="${esc(activeShopId)}" data-item-id="${esc(itemId)}" data-variant-id="${esc(varId)}" data-sku="${esc(extSku)}" data-title="${esc(item.title || extSku)}" data-price="${esc(String(item.price ?? 0))}" ${isQuick ? 'disabled' : ''} onclick="OmiHubInventory.quickCreateCatalogSku(this.getAttribute('data-channel'),this.getAttribute('data-shop-id'),this.getAttribute('data-item-id'),this.getAttribute('data-variant-id'),this.getAttribute('data-sku'),this.getAttribute('data-title'),this.getAttribute('data-price'))">${isQuick ? 'Đang tạo...' : '+ Tạo SKU & Khớp'}</button>`
                  : '';
              return `<tr data-catalog-item="${esc(itemId)}" data-catalog-variant="${esc(varId)}" data-mapping-state="${esc(mapState)}">
<td><div class="r35-prod-cell">${thumb(item.imageUrl || item.itemImageUrl, item.title || itemId)}<div><div style="font-weight:600;color:#0f172a;">${esc(item.title || itemId)}</div>${item.variantName ? `<div style="font-size:11.5px;color:#0369a1;font-weight:600;">Biến thể: ${esc(item.variantName)}</div>` : ''}<div class="r35-muted">Cập nhật: ${esc(fDate(item.changedAt))}</div></div></div></td>
<td><div class="r35-mono" style="font-weight:600;color:#0f172a;">${extSku ? esc(extSku) : '<span style="color:#b45309;">Chưa có SKU sàn</span>'}</div><div class="r35-muted">Item: <code>${esc(itemId)}</code> · Var: <code>${esc(varId)}</code></div></td>
<td class="r35-tc"><span class="r35-badge ${badge.cls}">${esc(badge.label)}</span></td>
<td class="r35-tc r35-num"><span class="r35-stock-split-badge" title="Tồn sàn tham chiếu — tách biệt hoàn toàn với tồn kho vật lý"><strong>${esc(mktStockText)}</strong><small>Tồn sàn (tham chiếu)</small></span></td>
<td class="r35-tr r35-num" style="font-weight:600;">${item.price === null || item.price === undefined ? '—' : esc(fVnd(item.price))}</td>
<td class="r35-tr"><div class="r35-flex-wrap" style="justify-content:flex-end;">
${matchBtn}
<button type="button" class="r35-btn r35-btn-sm" data-action="bind-recipe" data-channel="${esc(activeChannel)}" data-shop-id="${esc(activeShopId)}" data-item-id="${esc(itemId)}" data-variant-id="${esc(varId)}" onclick="OmiHubInventory.bindCatalogVariantToRecipe(this.getAttribute('data-channel'),this.getAttribute('data-shop-id'),this.getAttribute('data-item-id'),this.getAttribute('data-variant-id'))">🧩 Gán công thức</button>
${canPromote ? `<button type="button" class="r35-btn r35-btn-sm r35-btn-primary" data-action="activate-recipe" data-channel="${esc(activeChannel)}" data-shop-id="${esc(activeShopId)}" data-item-id="${esc(itemId)}" data-variant-id="${esc(varId)}" data-version="${esc(String(item.draftVersion || 1))}" ${isActivating ? 'disabled' : ''} onclick="OmiHubInventory.activateCatalogRecipe(this.getAttribute('data-channel'),this.getAttribute('data-shop-id'),this.getAttribute('data-item-id'),this.getAttribute('data-variant-id'),Number(this.getAttribute('data-version')))">${isActivating ? 'Đang bật...' : '⚡ Kích hoạt ACTIVE'}</button>` : ''}
${canRetire ? `<button type="button" class="r35-btn r35-btn-sm r35-btn-danger" data-action="retire-stale" data-item-id="${esc(itemId)}" data-variant-id="${esc(varId)}" onclick="OmiHubInventory.requestRetireStaleCatalog('single',this.getAttribute('data-item-id'),this.getAttribute('data-variant-id'))">🗃️ Lỗi thời</button>` : ''}
</div></td></tr>`;
            }).join('');
    return `<div class="r35-scroll-x" style="margin-top:12px;"><table class="r35-table" id="r35-catalog-variants-table"><thead><tr><th>Ảnh &amp; Sản phẩm / Biến thể sàn</th><th>SKU sàn &amp; Mã định danh</th><th class="r35-tc">Mapping</th><th class="r35-tc">Tồn sàn (Tham chiếu)</th><th class="r35-tr">Giá sàn</th><th class="r35-tr">Thao tác</th></tr></thead><tbody>${rowsHtml}</tbody></table></div>`;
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
      ? '<tr><td colspan="7" class="r35-tc r35-sub" style="padding:28px;">⏳ Đang quét cảnh báo tồn thấp từ Core API...</td></tr>'
      : !al.items || al.items.length === 0
        ? `<tr><td colspan="7" class="r35-tc r35-sub" style="padding:26px;">${emptyMsg}</td></tr>`
        : al.items.map(function (item) {
            const badgeCls = item.state === 'OUT_OF_STOCK' ? 'r35-badge-missing' : item.state === 'LOW_STOCK' ? 'r35-badge-low' : 'r35-badge-reconcile';
            const badgeText = item.state === 'OUT_OF_STOCK' ? 'Hết hàng (OUT_OF_STOCK)' : item.state === 'LOW_STOCK' ? 'Sắp hết (LOW_STOCK)' : 'Cần đối soát (RECONCILIATION_REQUIRED)';
            const isEditing = al.editingSku === item.masterSku;
            return `<tr data-alert-sku="${esc(item.masterSku)}">
<td><code>${esc(item.masterSku)}</code><div style="font-size:11.5px;color:#334155;font-weight:600;">${esc(item.productName || item.masterSku)}</div>${renderWarn(item.masterSku, collisionMap)}</td>
<td class="r35-tc r35-num">${fNum(item.physical)}</td>
<td class="r35-tc r35-num" style="color:#d97706;">${fNum(item.reserved)}</td>
<td class="r35-tc r35-num" style="font-weight:700;">${item.available == null ? 'Cần đối soát' : fNum(item.available)}</td>
<td class="r35-tc r35-num">${isEditing ? `<input type="number" id="${prefix}alert-row-input" class="r35-input" style="width:88px;min-height:34px;" min="0" step="1" value="${esc(al.editValue)}" oninput="OmiHubInventory.updateAlertTabEditValue(this.value)" />` : `<strong>${item.threshold === 0 ? '0 (tắt cảnh báo thấp)' : fNum(item.threshold)}</strong>`}</td>
<td class="r35-tc"><span class="r35-badge ${badgeCls}">${esc(badgeText)}</span></td>
<td class="r35-tr">${isEditing ? `<div class="r35-flex-wrap" style="justify-content:flex-end;"><button type="button" class="r35-btn r35-btn-sm r35-btn-primary" ${al.savingSku === item.masterSku ? 'disabled' : ''} data-sku="${esc(item.masterSku)}" onclick="OmiHubInventory.saveAlertTabThreshold(this.getAttribute('data-sku'))">Lưu</button><button type="button" class="r35-btn r35-btn-sm" onclick="OmiHubInventory.cancelAlertTabEdit()">Hủy</button></div>` : `<button type="button" class="r35-btn r35-btn-sm" data-sku="${esc(item.masterSku)}" data-threshold="${esc(String(item.threshold))}" onclick="OmiHubInventory.startAlertTabEdit(this.getAttribute('data-sku'),Number(this.getAttribute('data-threshold')))">Sửa ngưỡng</button>`}</td></tr>`;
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

  function renderStockWarningPage(al, collisionMap, isMob) {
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
      { cls: 'is-slate', label: 'Đã quét D1', val: `${fNum(safeAl.scanned || 0)} SKU`, sub: safeAl.nextCursor ? 'Còn trang tiếp theo' : 'Đã quét hết' },
    ];
    const kpiHtml = kpis.map(k =>
      `<div class="shv-sw-kpi-card ${k.cls}"><div class="shv-sw-kpi-label">${esc(k.label)}</div><div class="shv-sw-kpi-value">${esc(k.val)}</div><div class="shv-sw-kpi-sub">${esc(k.sub)}</div></div>`
    ).join('');

    const filters = [
      { key: 'ALL', label: `Tất cả (${fNum(items.length)})` },
      { key: 'OUT_OF_STOCK', label: `🔴 Hết hàng (${fNum(outCount)})` },
      { key: 'LOW_STOCK', label: `🟡 Sắp hết (${fNum(lowCount)})` },
      { key: 'RECONCILIATION_REQUIRED', label: `⚠️ Đối soát (${fNum(reconcileCount)})` },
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
<div><h2 style="margin:0;font-size:18px;color:#0f172a;">🔔 Cảnh Báo Hết Hàng</h2><div class="r35-sub" style="margin-top:2px;">Đọc trực tiếp từ Core D1 theo Tổng kho (tải theo trang, không polling nền). Đặt ngưỡng <code>0</code> để tắt cảnh báo sắp hết nhưng vẫn cảnh báo đỏ khi hết hàng.</div></div>
<div class="r35-flex-wrap shv-sw-actions">
<button type="button" id="shv-sw-btn-refresh" class="r35-btn" ${safeAl.loading ? 'disabled' : ''} onclick="OmiHubInventory.loadStockAlerts()">${safeAl.loading ? '⏳ Đang quét...' : '🔄 Quét lại'}</button>
<button type="button" id="shv-sw-btn-po" class="r35-btn r35-btn-primary" onclick="OmiHubInventory.openPoModal()">📥 Nhập hàng</button>
<button type="button" id="shv-sw-btn-export" class="r35-btn" onclick="OmiHubInventory.exportStockAlertsCsv()">📊 Xuất CSV</button>
</div>
</div>
<div class="shv-sw-kpi-grid">${kpiHtml}</div>
<div class="shv-sw-filter-bar" role="tablist" aria-label="Lọc trạng thái cảnh báo">${filterHtml}</div>
${swBanner('sw-alerts-error', 'r35-banner-err', '⚠️', safeAl.error)}
${swBanner('sw-alerts-op-error', 'r35-banner-err', '⚠️', safeAl.opError)}
${swBanner('sw-alerts-notice', 'r35-banner-ok', '✅', safeAl.notice)}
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

  window.OmiHubInventorySubtabsMobile = {
    resolveCatalogMappingState,
    describeCatalogMappingBadge,
    renderCatalogMobileCards,
    renderCatalogDesktopTable,
    renderCatalogBody,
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
  };
})(typeof window !== 'undefined' ? window : globalThis);
