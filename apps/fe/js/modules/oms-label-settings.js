import { API } from '../oms-dashboard/oms-api.js';
import { showToast } from '../utils/helpers.js';
import { createLabelVaultRenderers } from './oms-label-settings-render.js?v=label-preview-drag-20260707d';
import { bindLabelModalEvents } from './oms-label-settings-events.js?v=label-preview-drag-20260707d';
import { readLabelJson, writeLabelJson } from './oms-label-storage.js?v=label-preview-drag-20260707d';
import {
  getCachedTemplate,
  getCurrentTemplateShopId,
  loadLabelTemplate,
  normalizeTemplatePlatform,
  normalizeTemplateShopId,
  saveLabelTemplate,
  templateScopeKey,
  uploadLabelTemplateAsset
} from './oms-label-template-store.js';
import {
  buildStoredLabelUrl,
  canUseLabelAsPreview
} from './oms-label-preview-source.js?v=label-preview-drag-20260707d';
import { createLabelPreviewController } from './oms-label-preview-controller.js?v=label-preview-drag-20260707d';
import { buildContentLines } from './oms-label-content-lines.js?v=label-preview-drag-20260707d';

export const MM_TO_PT = 72 / 25.4;

const SETTINGS_KEY = 'oms_label_print_settings_v2';
const LEGACY_SETTINGS_KEY = 'oms_label_print_settings_v1';
const LABEL_LIMIT = 120;

const DEFAULT_PLATFORM_MARKS = {
  shopee: { text: 'SHOPEE', color: '#ee4d2d', watermark: 'Shopee SPX', carrier: 'SPX Express', tracking: 'SPXVN058799940701' },
  lazada: { text: 'LAZADA', color: '#1a4fd7', watermark: 'Lazada LEX', carrier: 'LEX VN', tracking: 'LMP0353769730VNA' },
  tiktok: { text: 'TIKTOK', color: '#111827', watermark: 'TikTok Shop', carrier: 'TikTok Shop', tracking: 'TTS240509085701' }
};

const TEMPLATE_SECTIONS = [
  { id: 'layout', name: 'Mẫu khổ in', type: 'layout', hint: 'A6, mã vận đơn và vùng QR', created: '07:10 - 09/05/26' },
  { id: 'watermark', name: 'Mẫu nội dung tem', type: 'text', hint: 'Tên hàng, SKU, ghi chú, mã vận đơn', created: '07:10 - 09/05/26' },
  { id: 'logo', name: 'Mẫu logo shop', type: 'image', hint: 'Logo nhận diện shop trên tem', created: '15:08 - 12/03/25' },
  { id: 'camera', name: 'Mẫu nhắc quay video', type: 'text', hint: 'REC, lời nhắc khui hàng và hotline', created: '09:55 - 10/03/25' }
];

const TEMPLATE_VARIABLES = [
  '@shop_name',
  '@order_sn',
  '@tracking_number',
  '@items_count',
  '@table_items',
  '@note'
];

const DEFAULT_SETTINGS = {
  fitMode: 'a6',
  widthMm: 105,
  heightMm: 148,
  marginMm: 2,
  logoDataUrl: '',
  logoSizeMm: 14,
  logoPosition: 'top-left',
  logoXPercent: null,
  logoYPercent: null,
  cameraPromptEnabled: true,
  cameraPromptText: 'Quay video khi khui hàng để được hỗ trợ khiếu nại/đổi trả.',
  cameraPosition: 'bottom-left',
  cameraXPercent: null,
  cameraYPercent: null,
  cameraFontSize: 8,
  footerText: 'Hotline khiếu nại và đổi trả sản phẩm | 0909128999',
  footerPosition: 'bottom-center',
  footerXPercent: null,
  footerYPercent: null,
  footerFontSize: 8,
  overlayEnabled: true,
  showItemName: true,
  showProductName: true,
  showSku: false,
  showCustomerNote: true,
  showSellerNote: false,
  showTracking: true,
  showOrderId: false,
  itemTextSize: 0,
  contentFontSize: 8,
  contentXPercent: null,
  contentYPercent: null,
  platformMarks: DEFAULT_PLATFORM_MARKS,
  templateCopies: []
};

const labelVaultState = {
  activeTab: 'warehouse',
  activePlatform: 'shopee',
  filters: { platform: '', q: '' },
  labels: [],
  summary: null,
  selected: new Set(),
  loading: false,
  loadedStatus: 'all',
  message: '',
  activeTemplateSection: 'watermark',
  previewSettings: null,
  previewSamples: {},
  previewLoading: {},
  previewErrors: {},
  templateMeta: {},
  templateLoading: false,
  templateSaving: false
};

function normalizePlatformMarks(value = {}) {
  const result = {};
  Object.entries(DEFAULT_PLATFORM_MARKS).forEach(([platform, fallback]) => {
    result[platform] = {
      ...fallback,
      ...(value[platform] || {})
    };
  });
  return result;
}

function templateSectionById(id) {
  return TEMPLATE_SECTIONS.find(section => section.id === id) || null;
}

function normalizeTemplateCopies(value = []) {
  if (!Array.isArray(value)) return [];
  return value
    .map((item, index) => {
      const sourceSection = templateSectionById(item?.sourceSection) ? item.sourceSection : 'watermark';
      const base = templateSectionById(sourceSection) || TEMPLATE_SECTIONS[1];
      const id = String(item?.id || `custom_${index}_${sourceSection}`).trim();
      if (!id) return null;
      return {
        id,
        sourceSection,
        type: item?.type || base.type,
        name: String(item?.name || `${base.name} bản sao`).trim(),
        hint: String(item?.hint || `Bản sao từ ${base.name}`).trim(),
        created: String(item?.created || base.created).trim(),
        createdAgo: String(item?.createdAgo || 'vừa tạo').trim(),
        isCustom: true
      };
    })
    .filter(Boolean)
    .slice(0, 20);
}

function normalizeOptionalPercent(value, min = 2, max = 98) {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  if (!Number.isFinite(number)) return null;
  return Math.min(max, Math.max(min, number));
}

function normalizeFullWidthLayerX(value) {
  return normalizeOptionalPercent(value) === null ? null : 50;
}

function normalizeFullWidthLayerY(value) {
  return normalizeOptionalPercent(value, 8, 94);
}

function normalizeFontSize(value, fallback = 8) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(16, Math.max(6, number));
}

function normalizeSettings(value = {}) {
  return {
    ...DEFAULT_SETTINGS,
    ...value,
    overlayEnabled: value.overlayEnabled !== false,
    cameraXPercent: normalizeFullWidthLayerX(value.cameraXPercent),
    cameraYPercent: normalizeFullWidthLayerY(value.cameraYPercent),
    cameraFontSize: normalizeFontSize(value.cameraFontSize, DEFAULT_SETTINGS.cameraFontSize),
    footerXPercent: normalizeFullWidthLayerX(value.footerXPercent),
    footerYPercent: normalizeFullWidthLayerY(value.footerYPercent),
    footerFontSize: normalizeFontSize(value.footerFontSize, DEFAULT_SETTINGS.footerFontSize),
    logoXPercent: normalizeOptionalPercent(value.logoXPercent, 8, 92),
    logoYPercent: normalizeOptionalPercent(value.logoYPercent, 8, 92),
    contentFontSize: normalizeFontSize(value.contentFontSize, DEFAULT_SETTINGS.contentFontSize),
    contentXPercent: normalizeFullWidthLayerX(value.contentXPercent),
    contentYPercent: normalizeFullWidthLayerY(value.contentYPercent),
    platformMarks: normalizePlatformMarks(value.platformMarks || {}),
    templateCopies: normalizeTemplateCopies(value.templateCopies || [])
  };
}

function templateRows(settings) {
  const normalized = normalizeSettings(settings);
  return [
    ...TEMPLATE_SECTIONS,
    ...normalized.templateCopies
  ];
}

function templateBaseId(id, settings = labelVaultState.previewSettings || getLabelSettings()) {
  const key = String(id || '').trim();
  if (templateSectionById(key)) return key;
  const copy = normalizeSettings(settings).templateCopies.find(item => item.id === key);
  return templateSectionById(copy?.sourceSection) ? copy.sourceSection : 'watermark';
}

function templateCreatedAgo(section) {
  if (section.createdAgo) return section.createdAgo;
  return String(section.created || '').includes('09/05/26') ? '3 giờ trước' : 'một năm trước';
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

function fmtNumber(value) {
  return Number(value || 0).toLocaleString('vi-VN');
}

function fmtBytes(value) {
  const bytes = Number(value || 0);
  if (!bytes) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function cleanOrderIds(value) {
  return [...new Set(String(value || '')
    .split(/[\s,;]+/)
    .map(item => item.trim())
    .filter(Boolean))];
}

function platformLabel(platform) {
  const key = String(platform || '').toLowerCase();
  if (key === 'shopee') return 'Shopee';
  if (key === 'lazada') return 'Lazada';
  if (key === 'tiktok') return 'TikTok';
  return platform || 'Chưa rõ sàn';
}

function statusLabel(row) {
  const error = String(row?.error || '').trim();
  const mode = String(row?.label_download_mode || '').toLowerCase();
  if (canUseLabelAsPreview(row) && !error) return { text: 'Đã tải tem', cls: 'success' };
  if (row?.storage_key && !canUseLabelAsPreview(row)) return { text: 'Tem cần kiểm tra', cls: 'warning' };
  if (error && error !== 'not_found') return { text: 'Lỗi tải tem', cls: 'danger' };
  if (mode === 'manual_required' || row?.label_download_requires_manual) return { text: 'Cần làm thủ công', cls: 'warning' };
  if (mode === 'not_supported') return { text: 'Chưa hỗ trợ sàn/shop này', cls: 'warning' };
  if (canDownloadLabel(row)) return { text: 'Có thể tải tem', cls: 'success' };
  return { text: 'Chưa đủ điều kiện', cls: 'warning' };
}

function normalizePlatform(value) {
  return String(value || '').trim().toLowerCase();
}

function currentTemplateScope() {
  return {
    platform: normalizeTemplatePlatform(labelVaultState.activePlatform || 'shopee'),
    shopId: normalizeTemplateShopId(getCurrentTemplateShopId())
  };
}

function activeTemplateScopeKey() {
  const scope = currentTemplateScope();
  return templateScopeKey(scope.platform, scope.shopId);
}

function activeTemplateMeta() {
  return labelVaultState.templateMeta[activeTemplateScopeKey()] || {
    ...currentTemplateScope(),
    version: 0,
    source: 'default'
  };
}

function labelRefreshMode(row = {}) {
  const mode = String(row.label_download_mode || row.refresh_mode || '').toLowerCase();
  if (canUseLabelAsPreview(row) && !row.error) return { text: 'Đã tải tem', cls: 'api' };
  if (row.storage_key && !canUseLabelAsPreview(row)) return { text: 'Tem cần kiểm tra', cls: 'manual' };
  if (row.error && row.error !== 'not_found') return { text: 'Lỗi tải tem', cls: 'manual' };
  if (canDownloadLabel(row)) return { text: 'Có thể tải tem', cls: 'api' };
  if (row.label_download_requires_manual || mode === 'manual_required') return { text: 'Cần làm thủ công', cls: 'manual' };
  if (mode === 'not_supported') return { text: 'Chưa hỗ trợ sàn/shop này', cls: 'manual' };
  return { text: 'Chưa đủ điều kiện', cls: 'manual' };
}

function canDownloadLabel(row = {}) {
  return row.label_status === 'eligible'
    && row.label_download_supported === true
    && row.label_download_read_only === true
    && row.label_download_requires_manual !== true;
}

function labelBlockedReason(row = {}) {
  if (row.label_status && row.label_status !== 'eligible') {
    return row.label_reason || 'Đơn chưa đủ điều kiện tải tem.';
  }
  const reason = String(row.label_download_reason || '').trim();
  if (reason) return reason;
  const mode = String(row.label_download_mode || '').toLowerCase();
  if (mode === 'manual_required' || row.label_download_requires_manual) return 'Shop/sàn này cần tải tem thủ công.';
  if (mode === 'not_supported') return 'Shop/sàn này chưa bật tải tem tự động.';
  return 'Shop/sàn chưa đủ điều kiện tải lại tem.';
}

function rowsForStatus(status = labelVaultState.loadedStatus || 'all') {
  if (status === 'error') return labelVaultState.labels.filter(row => row.error);
  if (status === 'ok') return labelVaultState.labels.filter(row => !row.error && row.storage_key);
  return labelVaultState.labels;
}

function selectedCountText() {
  return `${fmtNumber(labelVaultState.selected.size)} tem đã chọn`;
}

export function getLabelSettings(platform = '', shopId = '') {
  const current = readLabelJson(SETTINGS_KEY, null);
  const base = normalizeSettings(current || readLabelJson(LEGACY_SETTINGS_KEY, DEFAULT_SETTINGS));
  const scopedPlatform = platform ? normalizeTemplatePlatform(platform) : '';
  if (!scopedPlatform) return base;
  const scopedShopId = normalizeTemplateShopId(shopId || getCurrentTemplateShopId());
  const cached = getCachedTemplate(scopedPlatform, scopedShopId);
  return cached?.settings ? normalizeSettings({ ...base, ...cached.settings }) : base;
}

export function saveLabelSettings(settings) {
  writeLabelJson(SETTINGS_KEY, normalizeSettings(settings), () => {
    showToast('Logo hoặc cấu hình quá lớn, chưa lưu được vào trình duyệt.', 5000);
  });
}

export function labelSizePoints(settings = getLabelSettings()) {
  return {
    width: Number(settings.widthMm || 105) * MM_TO_PT,
    height: Number(settings.heightMm || 148) * MM_TO_PT,
    margin: Number(settings.marginMm || 0) * MM_TO_PT
  };
}

export function asciiMarkText(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\x20-\x7E]/g, '')
    .trim();
}

export function hasLabelOverlay(settings = getLabelSettings()) {
  const normalized = normalizeSettings(settings);
  if (normalized.overlayEnabled === false) return false;
  return Boolean(
    normalized.logoDataUrl ||
    normalized.cameraPromptEnabled ||
    normalized.footerText ||
    normalized.contentXPercent !== null
  );
}

export function resolveLabelMark(order, settings = null) {
  const platform = String(order?.platform || labelVaultState.activePlatform || '').toLowerCase();
  const shopId = order?.shop || order?.shop_name || getCurrentTemplateShopId();
  const normalized = normalizeSettings(settings || getLabelSettings(platform, shopId));
  const platformMark = normalized.platformMarks?.[platform] || {};
  if (!hasLabelOverlay(normalized)) return null;
  return {
    text: '',
    color: platformMark.color || '#3b82f6',
    logoDataUrl: normalized.logoDataUrl || '',
    logoPosition: normalized.logoPosition || 'top-left',
    logoSizeMm: Number(normalized.logoSizeMm || 14),
    logoXPercent: normalized.logoXPercent,
    logoYPercent: normalized.logoYPercent,
    cameraPromptEnabled: !!normalized.cameraPromptEnabled,
    cameraText: asciiMarkText(normalized.cameraPromptText || ''),
    cameraPosition: normalized.cameraPosition || 'bottom-left',
    cameraXPercent: normalized.cameraXPercent,
    cameraYPercent: normalized.cameraYPercent,
    cameraFontSize: normalized.cameraFontSize,
    footerText: asciiMarkText(normalized.footerText || ''),
    footerPosition: normalized.footerPosition || 'bottom-center',
    footerXPercent: normalized.footerXPercent,
    footerYPercent: normalized.footerYPercent,
    footerFontSize: normalized.footerFontSize,
    contentXPercent: normalized.contentXPercent,
    contentYPercent: normalized.contentYPercent,
    contentFontSize: normalized.contentFontSize,
    contentLines: buildContentLines(order, normalized, asciiMarkText)
  };
}

function buildLabelUrl(orderId, row = {}) {
  return buildStoredLabelUrl(API, orderId, row);
}

const { previewLabelForPlatform, ensureRealLabelPreview } = createLabelPreviewController({
  apiBase: API,
  labelVaultState,
  normalizePlatform,
  platformLabel,
  buildLabelUrl,
  updateTemplatePreviewOnly
});

const { renderLabelVaultPanel, renderModalShell, renderTemplatePreview } = createLabelVaultRenderers({
  DEFAULT_PLATFORM_MARKS,
  TEMPLATE_SECTIONS,
  TEMPLATE_VARIABLES,
  labelVaultState,
  escapeHtml,
  fmtNumber,
  fmtBytes,
  platformLabel,
  statusLabel,
  labelRefreshMode,
  canDownloadLabel,
  rowsForStatus,
  selectedCountText,
  templateRows,
  templateBaseId,
  templateCreatedAgo,
  templateSectionById,
  normalizePlatform,
  buildLabelUrl,
  previewLabelForPlatform,
  ensureRealLabelPreview,
  currentTemplateScope,
  activeTemplateMeta,
  getLabelSettings
});

function updateTemplatePreviewOnly() {
  const preview = document.getElementById('labelTemplatePreview');
  if (!preview) return;
  preview.innerHTML = renderTemplatePreview(labelVaultState.previewSettings || getLabelSettings());
}

function openRawLabel(orderId, row = {}) {
  if (!orderId) return;
  window.open(buildLabelUrl(orderId, row), '_blank');
}

function buildOrderMapForLabels(ids) {
  const map = new Map();
  ids.forEach(id => {
    const row = labelVaultState.labels.find(item => String(item.order_id) === String(id)) || {};
    map.set(String(id), {
      ...row,
      platform: row.platform || labelVaultState.activePlatform,
      shop_name: row.shop || row.shop_name || ''
    });
  });
  return map;
}

async function printLabelsWithOverlay(ids) {
  if (!ids.length) return showToast('Chưa chọn mã đơn để in lại.', 4000);
  try {
    const { printBatchLabelsCore } = await import('./oms-pdf.js?v=label-preview-drag-20260707d');
    await printBatchLabelsCore(ids, buildOrderMapForLabels(ids));
  } catch (error) {
    showToast(error.message || 'Không in lại được tem từ kho.', 5000);
    ids.slice(0, 6).forEach((id, index) => {
      const row = labelVaultState.labels.find(item => String(item.order_id) === String(id)) || {};
      window.setTimeout(() => openRawLabel(id, row), index * 140);
    });
  }
}

async function refreshLabel(orderId) {
  const response = await fetch(`${API}/api/label/${encodeURIComponent(orderId)}/refresh`, { method: 'POST' });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.error) throw new Error(data.error || 'Không tải lại được tem.');
  return data;
}

async function loadLabels(status = 'all') {
  const params = new URLSearchParams({
    limit: String(LABEL_LIMIT),
    status
  });
  if (labelVaultState.filters.platform) params.set('platform', labelVaultState.filters.platform);
  if (labelVaultState.filters.q) params.set('q', labelVaultState.filters.q);

  labelVaultState.loading = true;
  labelVaultState.loadedStatus = status;
  labelVaultState.message = '';
  renderLabelVaultPanel();
  try {
    const response = await fetch(`${API}/api/labels/status?${params.toString()}`, { cache: 'no-store' });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data.error) throw new Error(data.error || 'Không tải được kho tem.');
    labelVaultState.labels = Array.isArray(data.labels) ? data.labels : [];
    labelVaultState.summary = data.summary || null;
    labelVaultState.selected = new Set([...labelVaultState.selected].filter(id => labelVaultState.labels.some(row => row.order_id === id)));
  } catch (error) {
    labelVaultState.labels = [];
    labelVaultState.message = error.message;
  } finally {
    labelVaultState.loading = false;
    renderLabelVaultPanel();
  }
}

async function loadTemplateForActiveScope({ quiet = false } = {}) {
  const scope = currentTemplateScope();
  const key = templateScopeKey(scope.platform, scope.shopId);
  labelVaultState.templateLoading = true;
  if (!quiet) renderLabelVaultPanel();
  const base = getLabelSettings(scope.platform, scope.shopId);
  try {
    const result = await loadLabelTemplate(base, scope);
    labelVaultState.previewSettings = normalizeSettings(result.settings);
    labelVaultState.templateMeta[key] = result.meta;
    if (result.meta?.error && !quiet) {
      showToast('Chưa đọc được mẫu từ máy chủ, OMS đang dùng bản đã lưu trên máy này.', 4500);
    }
  } finally {
    labelVaultState.templateLoading = false;
    renderLabelVaultPanel();
  }
}

async function switchTemplatePlatform(platform) {
  labelVaultState.previewSettings = readTemplateSettingsFromModal();
  labelVaultState.activePlatform = normalizeTemplatePlatform(platform);
  labelVaultState.activeTemplateSection = 'watermark';
  await loadTemplateForActiveScope();
}

async function saveTemplateSettings(settings) {
  const scope = currentTemplateScope();
  const meta = activeTemplateMeta();
  labelVaultState.templateSaving = true;
  renderLabelVaultPanel();
  try {
    const result = await saveLabelTemplate(settings, {
      ...scope,
      version: meta.version
    });
    labelVaultState.previewSettings = normalizeSettings(result.settings);
    labelVaultState.templateMeta[templateScopeKey(scope.platform, scope.shopId)] = result.meta;
    saveLabelSettings(result.settings);
    showToast(result.meta?.source === 'local_cache'
      ? 'Da luu tam mau tem tren may nay.'
      : 'Da luu mau tem cho san/shop dang chon.', 4000);
  } catch (error) {
    if (error.status === 409) {
      showToast('Mẫu tem đã được cập nhật ở nơi khác. OMS đã tải bản mới, hãy kiểm tra rồi lưu lại.', 6500);
      if (error.payload?.template) {
        labelVaultState.previewSettings = normalizeSettings(error.payload.template.settings || settings);
        labelVaultState.templateMeta[templateScopeKey(scope.platform, scope.shopId)] = {
          platform: scope.platform,
          shop_id: scope.shopId,
          version: Number(error.payload.template.version || 1),
          updated_at: error.payload.template.updated_at || '',
          source: 'server'
        };
      }
    } else {
      showToast(error.message || 'Chưa lưu được mẫu tem lên máy chủ.', 5500);
    }
  } finally {
    labelVaultState.templateSaving = false;
    renderLabelVaultPanel();
  }
}

async function saveLogoAssetDataUrl(dataUrl) {
  const scope = currentTemplateScope();
  try {
    return await uploadLabelTemplateAsset(dataUrl, scope, 'logo');
  } catch {
    return { data_url: dataUrl, asset_id: '' };
  }
}

function readNumberInput(modal, selector, fallback) {
  const input = modal.querySelector(selector);
  if (!input) return fallback;
  if (input.value === '') return null;
  const number = Number(input.value);
  return Number.isFinite(number) ? number : fallback;
}

function readTemplateSettingsFromModal() {
  const modal = document.getElementById('labelSettingsModal');
  const current = labelVaultState.previewSettings || getLabelSettings();
  if (!modal) return current;
  return normalizeSettings({
    ...current,
    fitMode: modal.querySelector('#labelFitMode')?.value || current.fitMode || 'a6',
    widthMm: Number(modal.querySelector('#labelWidthMm')?.value || current.widthMm || 105),
    heightMm: Number(modal.querySelector('#labelHeightMm')?.value || current.heightMm || 148),
    marginMm: Number(modal.querySelector('#labelMarginMm')?.value || current.marginMm || 0),
    overlayEnabled: current.overlayEnabled !== false,
    templateCopies: current.templateCopies || [],
    logoDataUrl: current.logoDataUrl || '',
    logoSizeMm: Number(modal.querySelector('#labelLogoSizeMm')?.value || current.logoSizeMm || 14),
    logoPosition: modal.querySelector('#labelLogoPosition')?.value || current.logoPosition || 'top-left',
    logoXPercent: readNumberInput(modal, '#labelLogoXPercent', current.logoXPercent),
    logoYPercent: readNumberInput(modal, '#labelLogoYPercent', current.logoYPercent),
    cameraPromptEnabled: modal.querySelector('#labelCameraPromptEnabled')
      ? !!modal.querySelector('#labelCameraPromptEnabled')?.checked
      : !!current.cameraPromptEnabled,
    cameraPromptText: modal.querySelector('#labelCameraPromptText')?.value || current.cameraPromptText || '',
    cameraPosition: modal.querySelector('#labelCameraPosition')?.value || current.cameraPosition || 'bottom-left',
    cameraXPercent: readNumberInput(modal, '#labelCameraXPercent', current.cameraXPercent),
    cameraYPercent: readNumberInput(modal, '#labelCameraYPercent', current.cameraYPercent),
    cameraFontSize: Number(modal.querySelector('#labelCameraFontSize')?.value || current.cameraFontSize || 8),
    footerText: modal.querySelector('#labelFooterText')?.value || current.footerText || '',
    footerPosition: modal.querySelector('#labelFooterPosition')?.value || current.footerPosition || 'bottom-center',
    footerXPercent: readNumberInput(modal, '#labelFooterXPercent', current.footerXPercent),
    footerYPercent: readNumberInput(modal, '#labelFooterYPercent', current.footerYPercent),
    footerFontSize: Number(modal.querySelector('#labelFooterFontSize')?.value || current.footerFontSize || 8),
    showItemName: modal.querySelector('#labelShowItemName')
      ? !!modal.querySelector('#labelShowItemName')?.checked
      : !!current.showItemName,
    showProductName: modal.querySelector('#labelShowProductName')
      ? !!modal.querySelector('#labelShowProductName')?.checked
      : !!current.showProductName,
    showSku: modal.querySelector('#labelShowSku')
      ? !!modal.querySelector('#labelShowSku')?.checked
      : !!current.showSku,
    showCustomerNote: modal.querySelector('#labelShowCustomerNote')
      ? !!modal.querySelector('#labelShowCustomerNote')?.checked
      : !!current.showCustomerNote,
    showSellerNote: modal.querySelector('#labelShowSellerNote')
      ? !!modal.querySelector('#labelShowSellerNote')?.checked
      : !!current.showSellerNote,
    showTracking: modal.querySelector('#labelShowTracking')
      ? !!modal.querySelector('#labelShowTracking')?.checked
      : !!current.showTracking,
    showOrderId: modal.querySelector('#labelShowOrderId')
      ? !!modal.querySelector('#labelShowOrderId')?.checked
      : !!current.showOrderId,
    itemTextSize: Number(modal.querySelector('#labelItemTextSize')?.value || current.itemTextSize || 0),
    contentFontSize: Number(modal.querySelector('#labelContentFontSize')?.value || current.contentFontSize || 8),
    contentXPercent: readNumberInput(modal, '#labelContentXPercent', current.contentXPercent),
    contentYPercent: readNumberInput(modal, '#labelContentYPercent', current.contentYPercent),
    platformMarks: current.platformMarks || DEFAULT_PLATFORM_MARKS
  });
}

function updatePreviewFromInputs() {
  labelVaultState.previewSettings = readTemplateSettingsFromModal();
  const preview = document.getElementById('labelTemplatePreview');
  if (preview) preview.innerHTML = renderTemplatePreview(labelVaultState.previewSettings);
}

function switchTab(tab) {
  labelVaultState.activeTab = tab;
  const modal = document.getElementById('labelSettingsModal');
  modal?.querySelectorAll('.label-vault-tab').forEach(button => {
    button.classList.toggle('active', button.dataset.labelTab === tab);
  });
  renderLabelVaultPanel();
  if (tab === 'warehouse') loadLabels('all');
  if (tab === 'errors') loadLabels('error');
  if (tab === 'actions' && !labelVaultState.summary) loadLabels('all');
  if (tab === 'template') loadTemplateForActiveScope({ quiet: true });
}

async function loadLabelRowsForIds(ids) {
  const byId = new Map(labelVaultState.labels.map(row => [String(row.order_id || ''), row]));
  const rows = [];
  for (const id of ids) {
    const key = String(id || '').trim();
    if (!key) continue;
    if (byId.has(key)) {
      rows.push(byId.get(key));
      continue;
    }
    try {
      const response = await fetch(`${API}/api/labels/status?order_id=${encodeURIComponent(key)}`, { cache: 'no-store' });
      const data = await response.json().catch(() => ({}));
      rows.push({ order_id: key, ...data });
    } catch {
      rows.push({ order_id: key, refresh_mode: 'manual', error: 'Không đọc được trạng thái tem.' });
    }
  }
  return rows;
}

async function refreshSelectedLabels(ids) {
  if (!ids.length) return showToast('Chưa chọn mã đơn để tải lại tem.', 4000);
  if (ids.length > 1) {
    showToast('Để tránh tải nhầm, hãy chỉ chọn 1 đơn để tải lại tem.', 6000);
    return;
  }
  const rows = await loadLabelRowsForIds(ids);
  const row = rows[0] || {};
  if (!canDownloadLabel(row)) {
    showToast(labelBlockedReason(row), 6000);
    return;
  }
  try {
    const data = await refreshLabel(row.order_id);
    showToast(`Đã tải lại tem cho ${row.order_id}.`, 6000);
    loadLabels(labelVaultState.activeTab === 'errors' ? 'error' : 'all');
  } catch (error) {
    showToast(error.message || 'Không tải lại được tem.', 6000);
  }
}

function openSelectedLabels(ids) {
  if (!ids.length) return showToast('Chưa chọn mã đơn để in lại.', 4000);
  printLabelsWithOverlay(ids.slice(0, 80));
  if (ids.length > 80) showToast('Đã lấy 80 tem đầu tiên để tránh file in quá nặng.', 5000);
}

function currentWarehouseStatus() {
  if (labelVaultState.activeTab === 'errors') return 'error';
  return labelVaultState.loadedStatus === 'ok' ? 'ok' : 'all';
}

function selectRows(rows, checked = true) {
  rows.forEach(row => {
    const id = String(row.order_id || '').trim();
    if (!id) return;
    if (checked) labelVaultState.selected.add(id);
    else labelVaultState.selected.delete(id);
  });
  renderLabelVaultPanel();
}

function ensureModal() {
  let modal = document.getElementById('labelSettingsModal');
  if (!modal) {
    modal = document.createElement('div');
    modal.className = 'modal-overlay';
    modal.id = 'labelSettingsModal';
    document.body.appendChild(modal);
  }
  renderModalShell(modal);
  bindLabelModalEvents(modal, {
    labelVaultState,
    showToast,
    switchTab,
    loadLabels,
    rowsForStatus,
    currentWarehouseStatus,
    selectRows,
    renderLabelVaultPanel,
    refreshSelectedLabels,
    printLabelsWithOverlay,
    openSelectedLabels,
    cleanOrderIds,
    readTemplateSettingsFromModal,
    normalizeSettings,
    saveTemplateSettings,
    switchTemplatePlatform,
    saveLogoAssetDataUrl,
    updatePreviewFromInputs
  });
  return modal;
}

export function openLabelSettingsModal() {
  const modal = ensureModal();
  const scope = currentTemplateScope();
  labelVaultState.previewSettings = getLabelSettings(scope.platform, scope.shopId);
  labelVaultState.message = '';
  modal.classList.add('open');
  switchTab(labelVaultState.activeTab || 'warehouse');
}

export function initLabelSettings() {
  ensureModal();
}
