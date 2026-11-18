function getCachedShop(shopId) {
    return (window.__shopApiRows || []).find(item => Number(item.id) === Number(shopId));
}

const SHOP_RUNNER_ADMIN_CONTRACT = {
    diagnosticField: 'tiktok_runner_state',
    controlAction: 'controlTikTokRunner',
    resumeMode: 'allow_run'
};
// controlTikTokRunner('resume') ở admin chỉ là lane điều khiển/kiểm tra; allow_run phải giữ tắt mặc định cho tới khi operator xác nhận mở runner thật.

function filteredShopApiRows() {
    const rows = window.__shopApiRows || [];
    const search = (document.getElementById('shop_api_search')?.value || '').trim().toLowerCase();
    const platform = window.shopApiPlatform || '';
    return rows.filter(shop => {
        const shopPlatform = getPlatform(shop);
        if (platform && shopPlatform !== platform) return false;
        if (search && !shopKeyText(shop).includes(search)) return false;
        return true;
    });
}

window.setShopApiView = function(view) {
    const nextView = ['overview', 'price', 'listing', 'connect', 'warnings'].includes(view) ? view : 'overview';
    window.shopApiView = nextView;
    document.querySelectorAll('.tab-pane').forEach(el => el.classList.remove('active'));
    document.getElementById('tab-shops')?.classList.add('active');
    document.querySelectorAll('.side-menu .tab-btn').forEach(btn => btn.classList.remove('active'));
    document.getElementById('sideShopConnect')?.classList.add('active');
    document.querySelectorAll('[data-shop-panel]').forEach(panel => {
        panel.classList.toggle('active', panel.dataset.shopPanel === nextView);
    });
    document.querySelectorAll('[data-shop-view]').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.shopView === nextView);
    });
    if (nextView === 'price' && !(window.catalogPriceEditorRows || []).length) {
        setTimeout(() => loadCatalogPriceEditorRows(), 0);
    }
    if (nextView === 'listing' && !(window.catalogListingEditorRows || []).length) {
        setTimeout(() => loadCatalogListingEditorRows(), 0);
    }
    if (['overview', 'warnings'].includes(nextView) && !window.__productCatalogOverview) {
        // Hai tab tá»•ng quan/cáº£nh bÃ¡o cÃ¹ng Ä‘á»c core catalog; tá»± táº£i khi ngÆ°á»i váº­n hÃ nh má»Ÿ tab Ä‘á»ƒ trÃ¡nh káº¹t mÃ n loading.
        setTimeout(() => loadProductCatalogOverview(), 0);
    }
    renderShopWarehouses();
};

window.loadShopWarehouses = async function() {
    try {
        if (typeof loadProductCatalogOverview === 'function') loadProductCatalogOverview();
        const apiPromise = fetch(API + '/api/shops/api-configs?t=' + Date.now()).then(async res => {
            if (!res.ok) throw new Error(await res.text());
            return res.json();
        });
        const [data, runnerHealth] = await Promise.all([apiPromise, loadShopRunnerHealth()]);
        window.__shopRunnerHealth = runnerHealth;
        const rows = (Array.isArray(data) ? data : [])
            .filter(shop => !isTechnicalShopeeRow(shop))
            .map(shop => {
                const mergedShop = mergeShopRunnerHealth(shop, runnerHealth);
                mergedShop.tiktok_runner_state = mergedShop.tiktok_runner_state || mergedShop.order_runner_status || '';
                return mergedShop;
            });
        window.__shopApiRows = rows;
        renderShopPlatformTabs();
        renderCatalogPreviewShopOptions();
        updateCatalogPreviewHelp();
        renderCatalogListingPreviewShopOptions();
        updateCatalogListingPreviewHelp();
        syncCatalogDirectShopOptions();
        window.setShopApiView(window.shopApiView || 'overview');
        renderShopWarehouses();
    } catch (e) {
        notifyShopApi('âŒ Lá»—i táº£i danh sÃ¡ch kho/API: ' + e.message, true);
    }
};

window.renderShopWarehouses = function() {
    const wrap = document.getElementById('shop-warehouse-list');
    if (!wrap) return;

    renderShopPlatformTabs();
    const rows = filteredShopApiRows();
    const summary = document.getElementById('shop-api-summary');
    if (summary) {
        const apiActive = rows.filter(shop => String(shop.capability_mode || '') === 'api_active').length;
        const nonApi = rows.filter(shop => String(shop.capability_mode || '') !== 'api_active').length;
        const noRunner = rows.filter(shop => shop.order_runner_running_source === 'local_helper_health' && shop.order_runner_status === 'not_running').length;
        const unknownRunner = rows.filter(shop => shop.order_runner_running_source === 'local_helper_health' && shop.order_runner_status === 'helper_unavailable').length;
        summary.textContent = `${rows.length} shop Ä‘ang hiá»ƒn thá»‹ â€¢ ${apiActive} shop cháº¡y API â€¢ ${nonApi} shop Ä‘i luá»“ng khÃ´ng API${noRunner ? ` â€¢ ${noRunner} shop chÆ°a cÃ³ runner tá»± Ä‘á»™ng` : ''}${unknownRunner ? ` â€¢ ${unknownRunner} shop chÆ°a xÃ¡c minh runner local` : ''}`;
    }

    if (rows.length === 0) {
        wrap.innerHTML = `<div class="direct-empty">KhÃ´ng cÃ³ shop phÃ¹ há»£p bá»™ lá»c.</div>`;
        return;
    }

    wrap.innerHTML = rows.map(shop => {
        const id = Number(shop.id);
        const platform = platformLabel(shop.platform || shop.Platform);
        const shopName = shop.shop_name || shop.shopName || shop.user_name || '(khÃ´ng rÃµ tÃªn shop)';
        const source = shop.warehouse_source || 'main';
        const state = getShopApiState(shop);
        const capability = shop.capability_badge || (state.capabilityMode === 'api_active' ? 'CÃ³ API' : 'ChÆ°a API');
        const syncButton = renderProductSyncButton(shop);
        const statusHtml = renderStatus(shop);
        const actionsHtml = renderActions(shop);
        const modeClass = state.capabilityMode === 'api_active'
            ? 'is-api'
            : (state.capabilityMode === 'browser_reference' ? 'is-browser' : 'is-manual');
        const capabilityClass = state.capabilityMode === 'api_active' ? 'api' : 'manual';

        return `
            <div class="shop-connect-card ${modeClass}">
                <div class="shop-connect-cell">
                    <div class="shop-connect-label">Shop</div>
                    <div class="shop-connect-badges">
                        <span class="shop-connect-badge platform">${escapeHtml(platform)}</span>
                        <span class="shop-connect-badge ${capabilityClass}">${escapeHtml(capability)}</span>
                    </div>
                    <div class="shop-connect-name" title="${escapeHtml(shopName)}">${escapeHtml(shopName)}</div>
                    <div class="shop-connect-meta" title="${escapeHtml(shop.capability_identity || '')}">${shop.api_shop_id ? `ID: ${escapeHtml(shop.api_shop_id)} â€¢ ` : ''}${escapeHtml(shop.capability_identity || '')}</div>
                </div>
                <div class="shop-connect-cell">
                    <div class="shop-connect-label">Luá»“ng</div>
                    ${renderProcessingMode(shop)}
                </div>
                <div class="shop-connect-cell">
                    <div class="shop-connect-label">Káº¿t ná»‘i</div>
                    ${statusHtml}
                </div>
                <div class="shop-connect-cell shop-connect-warehouse">
                    <div class="shop-connect-label">Kho</div>
                    <select onchange="updateShopWarehouse(${id}, this.value)" style="padding:8px 12px;border-radius:6px;border:1px solid #cbd5e1;font-size:13px;cursor:pointer;font-weight:700;color:#1e40af;background:#eff6ff;">
                        <option value="main" ${source === 'main' ? 'selected' : ''}>ðŸ“¦ KHO CHÃNH (BÃ¬nh TÃ¢n)</option>
                        <option value="sub" ${source === 'sub' ? 'selected' : ''}>ðŸ“¦ KHO PHá»¤</option>
                    </select>
                </div>
                <div class="shop-connect-cell shop-connect-actions">
                    <div class="shop-connect-label">Thao tÃ¡c</div>
                    ${renderActionGroup('Äá»“ng bá»™', [syncButton])}
                    ${actionsHtml}
                </div>
            </div>
        `;
    }).join('');
};

window.showNonApiGuide = function(shopId) {
    const shop = getCachedShop(shopId);
    if (!shop) {
        notifyShopApi('KhÃ´ng tÃ¬m tháº¥y shop Ä‘á»ƒ xem hÆ°á»›ng dáº«n.', true);
        return;
    }
    const shopName = shop.shop_name || shop.user_name || 'Shop chÆ°a rÃµ tÃªn';
    const guide = shop.operator_guide || 'Shop nÃ y Ä‘ang Ä‘i theo luá»“ng tham chiáº¿u tay.';
    const steps = shop.supports_browser_reference
        ? '1. Chá»‰ dÃ¹ng browser há»— trá»£ Ä‘á»ƒ kiá»ƒm tra hoáº·c láº¥y dá»¯ liá»‡u tham chiáº¿u.\n2. KhÃ´ng gáº¯n nhÃ£n â€œÄ‘á»“ng bá»™ APIâ€.\n3. Náº¿u cáº§n dá»¯ liá»‡u chuáº©n, nÃªn Æ°u tiÃªn xin API hoáº·c import file cÃ³ log.'
        : '1. DÃ¹ng dá»¯ liá»‡u ná»™i bá»™, file import hoáº·c thao tÃ¡c tay cÃ³ log.\n2. KhÃ´ng báº¥m nÃºt Ä‘á»“ng bá»™ API cho shop nÃ y.\n3. Náº¿u muá»‘n cháº¡y Ä‘á»“ng bá»™ tháº­t, cáº§n cáº¥u hÃ¬nh vÃ  cáº¥p quyá»n API trÆ°á»›c.';
    alert(`${shopName}\n\n${guide}\n\nHÆ°á»›ng thao tÃ¡c:\n${steps}`);
};

window.syncApiProductsForShop = async function(shopId) {
    const shop = getCachedShop(shopId);
    if (!shop?.id) {
        notifyShopApi('KhÃ´ng tÃ¬m tháº¥y shop cáº§n Ä‘á»“ng bá»™ bÃ i Ä‘Äƒng.', true);
        return;
    }

    const state = getShopApiState(shop);
    if (!shop.supports_product_sync || !['shopee', 'lazada'].includes(state.platform) || !state.connected || state.refreshExpired) {
        notifyShopApi('Shop nÃ y chÆ°a cÃ³ API há»£p lá»‡ Ä‘á»ƒ Ä‘á»“ng bá»™ bÃ i Ä‘Äƒng. HÃ£y xem pháº§n hÆ°á»›ng dáº«n cá»§a shop khÃ´ng API hoáº·c káº¿t ná»‘i láº¡i API.', true);
        return;
    }
    try {
        let offset = 0;
        let page = 0;
        let hasMore = true;
        const totals = {
            fetched_products: 0,
            synced_products: 0,
            saved_product_knowledge: 0,
            synced_variations: 0,
            saved_product_catalog_snapshots: 0
        };
        while (hasMore && page < 30) {
            page += 1;
            notifyShopApi(`Äang Ä‘á»“ng bá»™ bÃ i Ä‘Äƒng láº§n ${page}, offset ${offset}...`);
            const res = await fetch(API + '/api/products/sync-api-products', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    platform: state.platform,
                    shop: shop.shop_name || shop.user_name || shop.api_shop_id || '',
                    limit: 500,
                    offset,
                    batchLimit: 40,
                    ...getProductSyncOptions()
                })
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok || data.error) throw new Error(data.error || 'Server tu choi dong bo bai dang');
            totals.fetched_products += Number(data.fetched_products || 0);
            totals.synced_products += Number(data.synced_products || 0);
            totals.saved_product_knowledge += Number(data.saved_product_knowledge || 0);
            totals.synced_variations += Number(data.synced_variations || 0);
            totals.saved_product_catalog_snapshots += Number(data.saved_product_catalog_snapshots || 0);
            const shopResult = Array.isArray(data.shops) ? data.shops[0] : data;
            hasMore = Boolean(shopResult?.has_more || data.has_more);
            const nextOffset = Number(shopResult?.next_offset || data.next_offsets?.[0]?.next_offset || 0);
            if (!hasMore || !nextOffset || nextOffset <= offset) break;
            offset = nextOffset;
        }
        notifyShopApi(
            `ÄÃ£ lÃ m xong cho ${shop.shop_name || shop.user_name || 'shop'}: ` +
            `${totals.saved_product_knowledge || totals.fetched_products} bÃ i Ä‘Äƒng API, ` +
            `${totals.saved_product_catalog_snapshots} snapshot catalog, ` +
            `${totals.synced_variations} SKU sÃ n Ä‘Æ°á»£c náº¡p vá» há»‡ thá»‘ng.`
        );
        if (typeof loadVariations === 'function') loadVariations();
        if (typeof loadShopWarehouses === 'function') loadShopWarehouses();
        return;
    } catch (e) {
        notifyShopApi('Lá»—i Ä‘á»“ng bá»™ bÃ i Ä‘Äƒng: ' + e.message, true);
        return;
    }
};

function summarizeOrderSyncResult(orderData, statusData) {
    const errors = [...(orderData.errors || []), ...(statusData.errors || [])]
        .map(item => `${item.shop || item.platform || 'shop'}: ${item.error}`)
        .filter(Boolean);
    const warnings = [...(orderData.warnings || []), ...(statusData.warnings || [])]
        .map(item => `${item.shop || item.stage || 'cáº£nh bÃ¡o'}: ${item.message || item.error || ''}`)
        .filter(Boolean);
    if (errors.length) return errors.slice(0, 2).join(' | ');
    if (warnings.length) return warnings.slice(0, 2).join(' | ');
    return '';
}

// R13 WP3: translate machine error codes into Vietnamese for the toast.
// D1_QUOTA_EXCEEDED (507) means the daily D1 quota is spent until 00:00 UTC;
// anything else prefers the server's own error text.
function describeOrderSyncError(data, fallback) {
    const code = data?.errors?.[0]?.error || data?.error || '';
    if (code === 'D1_QUOTA_EXCEEDED') return 'Tạm dừng do hết quota D1 — thử lại sau 00:00 UTC.';
    return code || fallback;
}

// R13 WP3: in-flight runs per shop — the button used to fire the sync twice
// on a double-click (no guard, two identical imports).
window.orderSyncInFlight = window.orderSyncInFlight || new Set();

window.syncApiOrdersForShop = async function(shopId) {
    const shop = getCachedShop(shopId);
    if (!shop?.id) {
        notifyShopApi('KhÃ´ng tÃ¬m tháº¥y shop cáº§n kÃ©o Ä‘Æ¡n API.', true);
        return;
    }
    const state = getShopApiState(shop);
    if (!['shopee', 'lazada'].includes(state.platform) || !state.connected || state.refreshExpired) {
        notifyShopApi('Shop nÃ y chÆ°a Ä‘á»§ Ä‘iá»u kiá»‡n kÃ©o Ä‘Æ¡n báº±ng API. Kiá»ƒm tra token vÃ  quyá»n káº¿t ná»‘i trÆ°á»›c.', true);
        return;
    }

    const shopName = shop.shop_name || shop.user_name || shop.api_shop_id || '';
    // R13 WP3: one live run per shop. A second click while a run is live is
    // refused with the server's own 409 wording, and the clicked button is
    // disabled until the run settles (re-enabled in finally).
    // The displayed name can be shared by different connected shops.
    const inFlightKey = `${state.platform}|${String(shop.id)}`;
    if (window.orderSyncInFlight.has(inFlightKey)) {
        notifyShopApi('Đang có 1 lần đồng bộ đơn hàng cho shop này, vui lòng thử lại sau.', true);
        return;
    }
    window.orderSyncInFlight.add(inFlightKey);
    const clickedButton = window.event?.target?.closest?.('button');
    if (clickedButton) clickedButton.disabled = true;
    notifyShopApi(`Äang kÃ©o Ä‘Æ¡n vÃ  Ä‘á»‘i soÃ¡t tráº¡ng thÃ¡i API cho ${shopName}...`);
    try {
        const orderRes = await fetch(API + '/api/orders/sync-api-orders', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                platform: state.platform,
                shop: shopName,
                days: state.platform === 'lazada' ? 90 : 15,
                limit: state.platform === 'lazada' ? 40 : 120,
                fetch_tracking: true,
                fetch_fees: true,
                // R13 WP3: incremental watermark window instead of re-scanning the full range.
                use_watermark: true
            })
        });
        const orderData = await orderRes.json().catch(() => ({}));
        if (!orderRes.ok || orderData.status === 'error') {
            throw new Error(describeOrderSyncError(orderData, 'Không kéo được đơn API.'));
        }

        const statusRes = await fetch(API + '/api/orders/sync-api-status', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                platform: state.platform,
                shop: shopName,
                days: state.platform === 'lazada' ? 120 : 60,
                limit: state.platform === 'lazada' ? 40 : 120
            })
        });
        const statusData = await statusRes.json().catch(() => ({}));
        if (!statusRes.ok || statusData.status === 'error') {
            throw new Error(describeOrderSyncError(statusData, 'Không đối soát được trạng thái đơn.'));
        }

        const detail = summarizeOrderSyncResult(orderData, statusData);
        const message = `ÄÃ£ kÃ©o ${Number(orderData.imported_orders || 0).toLocaleString('vi-VN')} Ä‘Æ¡n, cáº­p nháº­t ${Number(statusData.updated || 0).toLocaleString('vi-VN')}/${Number(statusData.checked || 0).toLocaleString('vi-VN')} tráº¡ng thÃ¡i.`;
        notifyShopApi(detail ? `${message} Cáº£nh bÃ¡o: ${detail}` : message, Boolean(detail));
        loadShopWarehouses();
    } catch (e) {
        notifyShopApi(`Lá»—i kÃ©o Ä‘Æ¡n API ${shopName}: ${e.message}`, true);
        loadShopWarehouses();
    } finally {
        window.orderSyncInFlight.delete(inFlightKey);
        if (clickedButton) clickedButton.disabled = false;
    }
};

window.openApiDashboard = function(shopId, section = '') {
    const shop = getCachedShop(shopId);
    const params = new URLSearchParams();
    if (shop?.shop_name) params.set('apiShop', shop.shop_name);
    if (section) params.set('apiSection', section);
    const suffix = params.toString() ? '?' + params.toString() : '';
    window.location.href = 'oms-dashboard.html' + suffix;
};

window.connectShopApi = async function(shopId) {
    const shop = getCachedShop(shopId);
    if (!shop?.shop_name || String(shop.platform || '').toLowerCase() !== 'shopee') {
        notifyShopApi('Không tìm thấy shop Shopee cần kết nối.', true);
        return;
    }
    // Never navigate to Shopee without a complete app configuration for this shop.
    const hasApp = !!String(shop.api_partner_id || '').trim() && truthyApiFlag(shop.has_partner_key);
    if (!hasApp) {
        notifyShopApi('Shop chưa có đủ Partner ID và Partner Key. Mở phần cấu hình API.', true);
        window.openApiDashboard(shopId, 'main');
        return;
    }

    // User-initiated one-click reconnect: one refresh attempt; if unavailable,
    // send the user to the official Shopee approval screen (no consent bypass).
    const refreshExpiry = parseApiDate(shop.api_refresh_expire_at);
    const canRefresh = truthyApiFlag(shop.has_refresh_token)
        && !!shop.api_shop_id
        && !!refreshExpiry
        && refreshExpiry.getTime() > Date.now() + 60 * 1000;
    if (canRefresh) {
        try {
            const response = await fetch(API + '/api/shops/force-refresh-token', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ shop_id: shop.id })
            });
            const result = await response.json().catch(() => ({}));
            if (response.ok && result.status === 'ok') {
                notifyShopApi('Đã tự động gia hạn API Shopee cho ' + shop.shop_name + '.');
                if (typeof loadShopWarehouses === 'function') await loadShopWarehouses();
                return;
            }
        } catch (_) {
            // Single failed request: use fresh authorisation instead of retry loops.
        }
    }

    notifyShopApi('Đang mở Shopee để cấp quyền lại. Nếu báo Wrong sign, hãy dùng Sửa Partner Key và lưu key mới.');
    window.location.href = API + '/api/auth/shopee/url?shop=' + encodeURIComponent(shop.shop_name);
};

window.connectShopeeVideoApi = function(shopId) {
    const shop = getCachedShop(shopId);
    if (!shop?.shop_name) {
        notifyShopApi('âŒ KhÃ´ng tÃ¬m tháº¥y shop cáº§n káº¿t ná»‘i Shopee Video.', true);
        return;
    }
    if (!getShopeeVideoApiState(shop).hasApp) {
        notifyShopApi('âŒ Cáº§n lÆ°u Partner ID/Key Shopee Video trÆ°á»›c khi káº¿t ná»‘i.', true);
        return;
    }
    window.location.href = API + '/api/auth/shopee/video/url?shop=' + encodeURIComponent(shop.shop_name);
};

window.testShopeeVideoApi = async function(shopId) {
    const shop = getCachedShop(shopId);
    if (!shop?.shop_name) {
        notifyShopApi('âŒ KhÃ´ng tÃ¬m tháº¥y shop cáº§n test quyá»n video.', true);
        return;
    }
    try {
        notifyShopApi('â³ Äang test quyá»n Shopee Video cho ' + (shop.shop_name || 'shop') + '...');
        const res = await fetch(API + '/api/video/test-permission', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ shop: shop.shop_name })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || data.error) throw new Error(data.message || data.error || 'KhÃ´ng test Ä‘Æ°á»£c quyá»n video');
        notifyShopApi('âœ… ' + (data.message || 'Shopee Video API Ä‘Ã£ test quyá»n OK.'));
        loadShopWarehouses();
    } catch (e) {
        notifyShopApi('âŒ Lá»—i test quyá»n video: ' + e.message, true);
    }
};

window.refreshShopeeVideoToken = async function(shopId) {
    const shop = getCachedShop(shopId);
    if (!shop?.id) {
        notifyShopApi('âŒ KhÃ´ng tÃ¬m tháº¥y shop cáº§n lÃ m má»›i token video.', true);
        return;
    }
    try {
        notifyShopApi('â³ Äang lÃ m má»›i token Shopee Video cho ' + (shop.shop_name || 'shop') + '...');
        const res = await fetch(API + '/api/shops/force-refresh-video-token', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ shop_id: shop.id })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || data.error) throw new Error(data.error || 'KhÃ´ng lÃ m má»›i Ä‘Æ°á»£c token video');
        notifyShopApi('âœ… ' + (data.message || 'ÄÃ£ lÃ m má»›i token Shopee Video.'));
        loadShopWarehouses();
    } catch (e) {
        notifyShopApi('âŒ Lá»—i lÃ m má»›i token video - ' + e.message, true);
    }
};

window.disconnectShopeeVideoApi = async function(shopId) {
    const shop = getCachedShop(shopId);
    if (!shop?.id) {
        notifyShopApi('âŒ KhÃ´ng tÃ¬m tháº¥y shop cáº§n ngáº¯t Shopee Video.', true);
        return;
    }
    const ok = confirm('Ngáº¯t riÃªng Shopee Video API cá»§a shop "' + (shop.shop_name || shop.user_name || shop.id) + '"? API chÃ­nh váº«n giá»¯ nguyÃªn.');
    if (!ok) return;
    try {
        const res = await fetch(API + '/api/shops/disconnect-video-api', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ shop_id: shop.id })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || data.error) throw new Error(data.error || 'KhÃ´ng ngáº¯t Ä‘Æ°á»£c Shopee Video API');
        notifyShopApi('âœ… ' + (data.message || 'ÄÃ£ ngáº¯t riÃªng Shopee Video API.'));
        loadShopWarehouses();
    } catch (e) {
        notifyShopApi('âŒ Lá»—i ngáº¯t Shopee Video API: ' + e.message, true);
    }
};

window.connectLazadaApi = function() {
    window.location.href = API + '/api/auth/lazada/url';
};

window.refreshShopToken = async function(shopId) {
    const shop = getCachedShop(shopId);
    if (!shop?.id) {
        notifyShopApi('âŒ KhÃ´ng tÃ¬m tháº¥y shop cáº§n lÃ m má»›i token.', true);
        return;
    }

    notifyShopApi('â³ Äang lÃ m má»›i token cho ' + (shop.shop_name || 'shop') + '...');
    try {
        const res = await fetch(API + '/api/shops/force-refresh-token', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ shop_id: shop.id })
        });
        const data = await res.json().catch(() => ({}));

        if (!res.ok) throw new Error(data.error || 'KhÃ´ng lÃ m má»›i Ä‘Æ°á»£c token');
        notifyShopApi('âœ… ' + (data.message || 'ÄÃ£ lÃ m má»›i token thÃ nh cÃ´ng'));
        loadShopWarehouses();
    } catch (e) {
        notifyShopApi('âŒ Lá»—i lÃ m má»›i token - ' + e.message, true);
    }
};

window.disconnectShopApi = async function(shopId) {
    const shop = getCachedShop(shopId);
    if (!shop?.id) {
        notifyShopApi('âŒ KhÃ´ng tÃ¬m tháº¥y shop cáº§n ngáº¯t káº¿t ná»‘i.', true);
        return;
    }

    const ok = confirm('Ngáº¯t káº¿t ná»‘i API cá»§a shop "' + (shop.shop_name || shop.user_name || shop.id) + '"? App ID/Key váº«n Ä‘Æ°á»£c giá»¯ láº¡i Ä‘á»ƒ báº¡n káº¿t ná»‘i láº¡i sau.');
    if (!ok) return;

    try {
        const res = await fetch(API + '/api/shops/disconnect-api', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ shop_id: shop.id })
        });
        const data = await res.json().catch(() => ({}));

        if (!res.ok) throw new Error(data.error || 'KhÃ´ng ngáº¯t káº¿t ná»‘i Ä‘Æ°á»£c API');
        notifyShopApi('âœ… ' + (data.message || 'ÄÃ£ ngáº¯t káº¿t ná»‘i API'));
        loadShopWarehouses();
    } catch (e) {
        notifyShopApi('âŒ Lá»—i ngáº¯t káº¿t ná»‘i API: ' + e.message, true);
    }
};

window.updateShopWarehouse = async function(shopId, source) {
    try {
        const res = await fetch(API + '/api/products/update-shop-warehouse', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ shop_id: shopId, warehouse_source: source })
        });
        if (res.ok) {
            notifyShopApi('âœ… ÄÃ£ cáº­p nháº­t nguá»“n kho thÃ nh cÃ´ng!');
        } else {
            notifyShopApi('âŒ Lá»—i khi cáº­p nháº­t kho', true);
        }
    } catch (e) {
        notifyShopApi('âŒ Lá»—i káº¿t ná»‘i API: ' + e.message, true);
    }
};