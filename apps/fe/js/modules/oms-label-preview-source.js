export function buildStoredLabelUrl(apiBase, orderId, row = {}) {
  const ext = String(row.storage_key || '').toLowerCase().endsWith('.html')
    || String(row.content_type || '').toLowerCase().includes('html')
    ? 'html'
    : 'pdf';
  return `${apiBase}/api/label/${encodeURIComponent(orderId)}.${ext}`;
}

export function canUseLabelAsPreview(row = {}) {
  if (!row || typeof row !== 'object') return false;
  const key = String(row.storage_key || '').toLowerCase();
  const contentType = String(row.content_type || '').toLowerCase();
  if (!row.order_id || !row.storage_key || row.error) return false;
  return key.endsWith('.pdf')
    || key.endsWith('.html')
    || key.endsWith('.htm')
    || contentType.includes('application/pdf')
    || contentType.includes('html');
}

export function previewCandidateScore(row = {}, platform = '') {
  let score = 0;
  const source = String(row.source || '').toLowerCase();
  const mode = String(row.label_download_mode || '').toLowerCase();
  const contentType = String(row.content_type || '').toLowerCase();
  const size = Number(row.size_bytes || 0);
  const key = String(platform || row.platform || '').toLowerCase();

  if (row.api_connected) score += 30;
  if (source === 'bot-upload') score += 24;
  if (mode.includes('api')) score += 18;
  if (contentType.includes('pdf')) score += 10;
  if (size > 45000) score += 8;

  if (key === 'tiktok') {
    if (mode.includes('local_chrome')) score += 8;
    if (source === 'bot-upload') score += 18;
    if (size >= 62000 && size <= 74000) score += 80;
    else if (size >= 54000 && size < 62000) score += 8;
    else if (size > 90000) score -= 80;
    else if (size > 0 && size < 42000) score -= 35;
  }

  return score;
}

export function isLikelyPreviewDocument(row, platform) {
  return canUseLabelAsPreview(row) && previewCandidateScore(row, platform) > -50;
}

async function readSmallResponseText(response) {
  const contentType = String(response.headers.get('content-type') || '').toLowerCase();
  if (contentType.includes('html') || contentType.includes('text')) {
    return response.text();
  }
  const buffer = await response.arrayBuffer();
  const bytes = new Uint8Array(buffer).slice(0, 160000);
  try {
    return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  } catch {
    return '';
  }
}

function hasTikTokSellerChromeText(text) {
  const raw = String(text || '').toLowerCase();
  const normalized = raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\u0111/g, 'd');
  return raw.includes('tiktok')
    && (
      normalized.includes('seller')
      || normalized.includes('tai len')
      || normalized.includes('chuong trinh')
      || normalized.includes('san pham cua')
      || normalized.includes('trung tam nha ban')
    );
}

export async function isUsablePreviewResponse(response, row = {}, platform = '') {
  if (!response?.ok) return false;
  const key = String(platform || row.platform || '').toLowerCase();
  if (key !== 'tiktok') return true;
  const text = await readSmallResponseText(response).catch(() => '');
  return !hasTikTokSellerChromeText(text);
}
