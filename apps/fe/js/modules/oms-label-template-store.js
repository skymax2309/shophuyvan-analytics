import { API } from '../oms-dashboard/oms-api.js';

const CACHE_KEY = 'oms_label_template_scopes_v1';
const SUPPORTED_PLATFORMS = new Set(['shopee', 'lazada', 'tiktok']);

function readJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function writeJson(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Local cache is a fallback only; server storage remains the source of truth.
  }
}

export function normalizeTemplatePlatform(value) {
  const platform = String(value || '').trim().toLowerCase();
  return SUPPORTED_PLATFORMS.has(platform) ? platform : 'shopee';
}

export function normalizeTemplateShopId(value) {
  const raw = String(value || '').trim();
  return raw || 'all-shops';
}

export function getCurrentTemplateShopId() {
  const select = document.getElementById('f_shop');
  const value = select?.value || '';
  const label = select?.selectedOptions?.[0]?.textContent || '';
  return normalizeTemplateShopId(value || (label && !/^tat ca|^tất cả/i.test(label) ? label : ''));
}

export function templateScopeKey(platform, shopId) {
  return `${normalizeTemplatePlatform(platform)}::${normalizeTemplateShopId(shopId)}`;
}

function readCache() {
  const cache = readJson(CACHE_KEY, {});
  return cache && typeof cache === 'object' && !Array.isArray(cache) ? cache : {};
}

function writeCache(cache) {
  writeJson(CACHE_KEY, cache && typeof cache === 'object' ? cache : {});
}

export function getCachedTemplate(platform, shopId) {
  return readCache()[templateScopeKey(platform, shopId)] || null;
}

export function setCachedTemplate(platform, shopId, settings, meta = {}) {
  const cache = readCache();
  cache[templateScopeKey(platform, shopId)] = {
    platform: normalizeTemplatePlatform(platform),
    shop_id: normalizeTemplateShopId(shopId),
    settings,
    version: Number(meta.version || 0),
    updated_at: meta.updated_at || new Date().toISOString(),
    source: meta.source || 'local_cache'
  };
  writeCache(cache);
}

function cleanSettingsForSave(settings = {}) {
  const clone = { ...settings };
  delete clone._templateMeta;
  return clone;
}

function mergeSettings(baseSettings, savedSettings) {
  return {
    ...baseSettings,
    ...(savedSettings && typeof savedSettings === 'object' ? savedSettings : {})
  };
}

export async function loadLabelTemplate(baseSettings, scope = {}) {
  const platform = normalizeTemplatePlatform(scope.platform);
  const shopId = normalizeTemplateShopId(scope.shopId);
  const cached = getCachedTemplate(platform, shopId);
  const params = new URLSearchParams({ platform, shop_id: shopId });

  try {
    const response = await fetch(`${API}/api/label-templates?${params.toString()}`, { cache: 'no-store' });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data.error) throw new Error(data.error || 'label_template_load_failed');
    const template = data.template || null;
    if (!template) {
      return {
        settings: cached ? mergeSettings(baseSettings, cached.settings) : baseSettings,
        meta: {
          platform,
          shop_id: shopId,
          version: cached?.version || 0,
          source: cached ? 'local_cache' : 'default'
        }
      };
    }
    setCachedTemplate(platform, shopId, template.settings || {}, {
      version: template.version,
      updated_at: template.updated_at,
      source: 'server'
    });
    return {
      settings: mergeSettings(baseSettings, template.settings || {}),
      meta: {
        platform,
        shop_id: shopId,
        template_id: template.template_id,
        version: Number(template.version || 1),
        updated_at: template.updated_at || '',
        source: 'server'
      }
    };
  } catch (error) {
    return {
      settings: cached ? mergeSettings(baseSettings, cached.settings) : baseSettings,
      meta: {
        platform,
        shop_id: shopId,
        version: cached?.version || 0,
        source: cached ? 'local_cache' : 'offline',
        error: error.message || 'label_template_load_failed'
      }
    };
  }
}

export async function saveLabelTemplate(settings, scope = {}) {
  const platform = normalizeTemplatePlatform(scope.platform);
  const shopId = normalizeTemplateShopId(scope.shopId);
  const payload = {
    platform,
    shop_id: shopId,
    version: Number(scope.version || 0) || undefined,
    settings: cleanSettingsForSave(settings)
  };
  let response;
  let data = {};
  try {
    response = await fetch(`${API}/api/label-templates`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    data = await response.json().catch(() => ({}));
  } catch (error) {
    data = { error: error.message || 'label_template_save_offline' };
  }
  if (!response?.ok || data.error) {
    if (response?.status === 409) {
      const error = new Error(data.error || 'label_template_save_failed');
      error.status = response.status;
      error.payload = data;
      throw error;
    }
    setCachedTemplate(platform, shopId, payload.settings, {
      version: Number(scope.version || 0),
      source: 'local_cache'
    });
    return {
      settings: payload.settings,
      meta: {
        platform,
        shop_id: shopId,
        version: Number(scope.version || 0),
        updated_at: new Date().toISOString(),
        source: 'local_cache',
        error: data.error || 'label_template_save_offline'
      }
    };
  }
  const template = data.template || {};
  setCachedTemplate(platform, shopId, template.settings || payload.settings, {
    version: template.version,
    updated_at: template.updated_at,
    source: 'server'
  });
  return {
    settings: template.settings || payload.settings,
    meta: {
      platform,
      shop_id: shopId,
      template_id: template.template_id,
      version: Number(template.version || 1),
      updated_at: template.updated_at || '',
      source: 'server'
    }
  };
}

export async function uploadLabelTemplateAsset(dataUrl, scope = {}, kind = 'logo') {
  const platform = normalizeTemplatePlatform(scope.platform);
  const shopId = normalizeTemplateShopId(scope.shopId);
  const response = await fetch(`${API}/api/label-assets`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      platform,
      shop_id: shopId,
      kind,
      data_url: dataUrl
    })
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.error) {
    const error = new Error(data.error || 'label_asset_upload_failed');
    error.status = response.status;
    throw error;
  }
  return data.asset || null;
}
