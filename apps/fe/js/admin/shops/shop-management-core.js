(() => {
  const apiOrigin = typeof API !== 'undefined' ? API : (window.SHV_API || window.location.origin);
  const platforms = [];
  const labels = new Map();
  const management = window.ShopManagement = window.ShopManagement || {};

  function text(value, fallback = '—') {
    if (value === null || value === undefined || value === '') return fallback;
    return String(value);
  }

  function escapeHtml(value) {
    return text(value, '').replace(/[&<>'"]/g, (character) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#039;', '"': '&quot;'
    }[character]));
  }

  function number(value) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }

  function money(value) {
    const parsed = number(value);
    return parsed === null ? '—' : `${parsed.toLocaleString('vi-VN')}đ`;
  }

  function count(value) {
    const parsed = number(value);
    return parsed === null ? '—' : parsed.toLocaleString('vi-VN');
  }

  function platformLabel(platform) {
    return labels.get(String(platform || '').toLowerCase()) || text(platform, 'Khác');
  }

  function shopName(shop) {
    return text(shop?.shop_display_name || shop?.configured_alias || shop?.shop_name, 'Shop chưa có tên');
  }

  function shopStatus(shop) {
    return text(shop?.operator_badge || shop?.shop_profile_status || shop?.badge, 'Chưa xác định');
  }

  async function request(path, options = {}) {
    const response = await fetch(`${apiOrigin}${path}`, {
      cache: 'no-store',
      ...options,
      headers: {
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
        ...(options.headers || {})
      }
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok || payload?.ok === false || payload?.status === 'error' || payload?.error) {
      throw new Error(payload?.message || payload?.error || 'Không thể tải dữ liệu.');
    }
    return payload;
  }

  async function requestForm(path, formData) {
    const response = await fetch(`${apiOrigin}${path}`, {
      method: 'POST',
      cache: 'no-store',
      body: formData
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok || payload?.ok === false || payload?.status === 'error' || payload?.error) {
      throw new Error(payload?.message || payload?.error || 'Không thể lưu nháp nội bộ.');
    }
    return payload;
  }

  async function getShops() {
    const payload = await request('/api/core/shops?limit=500');
    const shops = Array.isArray(payload.shops) ? payload.shops : [];
    const availablePlatforms = new Set();
    labels.clear();
    for (const shop of shops) {
      const platform = String(shop.platform || '').trim().toLowerCase();
      if (!platform) continue;
      availablePlatforms.add(platform);
      const label = String(shop.platform_label || shop.provider_label || '').trim();
      if (label) labels.set(platform, label);
    }
    platforms.splice(0, platforms.length, ...availablePlatforms);
    return shops;
  }

  async function getShopeeAppConfigs() {
    const rows = await request('/api/shops/api-configs');
    if (!Array.isArray(rows)) throw new Error('Dữ liệu cấu hình API không hợp lệ.');
    return rows.filter((shop) => shop.platform === 'shopee');
  }

  async function saveShopeeAppConfig({ shopName, partnerId, partnerKey, redirect, resetOn }) {
    return request('/api/shops/shopee-app-config', {
      method: 'POST',
      body: JSON.stringify({
        shop_name: shopName,
        partner_id: partnerId,
        partner_key: partnerKey,
        redirect,
        key_reset_on: resetOn
      })
    });
  }
  async function getShopProducts(platform, shop) {
    const query = new URLSearchParams({
      platform: String(platform || ''),
      shop: String(shop || ''),
      include_out_of_stock: '1'
    });
    const payload = await request(`/api/sync-variations?${query.toString()}`);
    return Array.isArray(payload) ? payload : [];
  }

  async function getShopSummary(platform, shopId) {
    const payload = await request(`/api/core/shops/${encodeURIComponent(shopId)}/summary?platform=${encodeURIComponent(platform)}`);
    return payload.shop || null;
  }

  async function saveShopSyncSettings({ platform, shopId, changes }) {
    return request('/api/shops/sync-settings', {
      method: 'POST',
      body: JSON.stringify({
        platform: String(platform || ''),
        shop_id: String(shopId || ''),
        ...(changes || {})
      })
    });
  }

  async function getInternalProducts(search = '') {
    const payload = await request(`/api/products?limit=300${search ? `&search=${encodeURIComponent(search)}` : ''}`);
    return Array.isArray(payload) ? payload : (Array.isArray(payload.data) ? payload.data : []);
  }

  async function mapVariation(id, internalSku) {
    return request('/api/sync-variations', {
      method: 'PATCH',
      body: JSON.stringify({
        id,
        internal_sku: internalSku,
        mapped_items: JSON.stringify([{ sku: internalSku, qty: 1 }]),
        map_status: 'MAPPED'
      })
    });
  }

  async function unmapVariation(id) {
    return request('/api/sync-variations', {
      method: 'PATCH',
      body: JSON.stringify({
        id,
        internal_sku: '',
        mapped_items: '[]',
        map_status: 'UNMAPPED'
      })
    });
  }

  async function getMarketplaceContent({ platform, shop, shopId, itemId }) {
    const query = new URLSearchParams({
      platform: String(platform || ''),
      shop: String(shop || ''),
      shop_id: String(shopId || ''),
      platform_item_id: String(itemId || '')
    });
    return request(`/api/products/marketplace-content?${query.toString()}`);
  }

  async function saveMarketplaceContentDraft({ platform, shop, shopId, itemId, title, description, images }) {
    const form = new FormData();
    form.append('platform', String(platform || ''));
    form.append('shop', String(shop || ''));
    form.append('shop_id', String(shopId || ''));
    form.append('platform_item_id', String(itemId || ''));
    form.append('title', String(title || ''));
    form.append('description', String(description || ''));
    const files = [];
    const manifest = (Array.isArray(images) ? images : []).map((image) => {
      if (image?.kind === 'file' && image.file instanceof File) {
        const index = files.length;
        files.push(image.file);
        return { kind: 'file', index };
      }
      return { kind: 'url', url: String(image?.url || '') };
    });
    form.append('images_manifest', JSON.stringify(manifest));
    files.forEach((file) => form.append('new_image', file, file.name));
    return requestForm('/api/products/marketplace-content/draft', form);
  }

  async function previewPromotionPrice({ platform, shop, items }) {
    return request('/api/products/catalog-write-preview', {
      method: 'POST',
      body: JSON.stringify({ platform, shop, action_type: 'update_price', items })
    });
  }

  async function savePromotionPrice({ platform, shop, items }) {
    return request('/api/products/update-promo-prices', {
      method: 'POST',
      body: JSON.stringify({ platform, shop, items })
    });
  }

  async function pushMarketplacePrice(row) {
    const action = row?.promotion_core?.live_action;
    if (!action || Number(row?.can_send_now) !== 1) {
      throw new Error('Dòng này chưa sẵn sàng để gửi giá lên sàn.');
    }
    return request(action.route, {
      method: 'POST',
      body: JSON.stringify({
        shop: row.shop,
        action: action.action,
        execute: true,
        confirm: action.confirm,
        payload: action.payload
      })
    });
  }

  function notify(message, isError = false) {
    if (typeof window.showToast === 'function') return window.showToast(message, isError);
    const toast = document.getElementById('toast');
    if (!toast) return;
    toast.textContent = text(message, isError ? 'Không thể hoàn tất thao tác.' : 'Đã hoàn tất thao tác.');
    toast.classList.toggle('error', Boolean(isError));
    toast.classList.add('show');
    window.clearTimeout(management.toastTimer);
    management.toastTimer = window.setTimeout(() => toast.classList.remove('show'), 3600);
  }

  management.api = {
    getShops,
    getShopSummary,
    getShopeeAppConfigs,
    saveShopeeAppConfig,
    saveShopSyncSettings,
    getShopProducts,
    getInternalProducts,
    mapVariation,
    unmapVariation,
    getMarketplaceContent,
    saveMarketplaceContentDraft,
    previewPromotionPrice,
    savePromotionPrice,
    pushMarketplacePrice
  };
  management.format = { text, escapeHtml, number, money, count, platformLabel, shopName, shopStatus };
  management.platforms = platforms;
  management.notify = notify;
})();