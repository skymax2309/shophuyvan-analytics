import {
  isLikelyPreviewDocument,
  isUsablePreviewResponse,
  previewCandidateScore
} from './oms-label-preview-source.js?v=label-preview-drag-20260707d';

export function createLabelPreviewController(ctx) {
  const {
    apiBase,
    labelVaultState,
    normalizePlatform,
    platformLabel,
    buildLabelUrl,
    updateTemplatePreviewOnly
  } = ctx;

  function findLoadedPreviewLabel(platform) {
    const key = normalizePlatform(platform);
    return (labelVaultState.labels || [])
      .filter(row => normalizePlatform(row.platform) === key && isLikelyPreviewDocument(row, key))
      .sort((a, b) => previewCandidateScore(b, key) - previewCandidateScore(a, key))[0] || null;
  }

  function previewLabelForPlatform(platform) {
    const key = normalizePlatform(platform || labelVaultState.activePlatform);
    return labelVaultState.previewSamples[key] || null;
  }

  async function ensureRealLabelPreview(platform) {
    const key = normalizePlatform(platform || labelVaultState.activePlatform || 'shopee');
    if (!key || labelVaultState.previewSamples[key] || labelVaultState.previewLoading[key]) return;

    labelVaultState.previewLoading[key] = true;
    labelVaultState.previewErrors[key] = '';
    updateTemplatePreviewOnly();
    try {
      const params = new URLSearchParams({ platform: key, status: 'ok', limit: key === 'tiktok' ? '90' : '12' });
      const response = await fetch(`${apiBase}/api/labels/status?${params.toString()}`, { cache: 'no-store' });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || data.error) throw new Error(data.error || 'Không lấy được tem đã lưu để xem trước.');
      const candidates = [
        findLoadedPreviewLabel(key),
        ...(Array.isArray(data.labels) ? data.labels : [])
      ]
        .filter(row => isLikelyPreviewDocument(row, key))
        .sort((a, b) => previewCandidateScore(b, key) - previewCandidateScore(a, key));
      const seen = new Set();
      let sample = null;
      let checked = 0;
      for (const row of candidates) {
        const rowKey = String(row.order_id || '');
        if (!rowKey || seen.has(rowKey)) continue;
        seen.add(rowKey);
        checked += 1;
        if (checked > 25) break;
        const labelResponse = await fetch(buildLabelUrl(row.order_id, row), { cache: 'no-store' });
        if (await isUsablePreviewResponse(labelResponse, row, key)) {
          sample = row;
          break;
        }
      }
      if (sample) {
        labelVaultState.previewSamples[key] = sample;
      } else {
        labelVaultState.previewErrors[key] = `Chưa có tem đã lưu mở được cho ${platformLabel(key)}. Cần tải lại tem trước khi dùng làm mẫu.`;
      }
    } catch (error) {
      labelVaultState.previewErrors[key] = error.message || 'Không lấy được tem đã lưu để xem trước.';
    } finally {
      labelVaultState.previewLoading[key] = false;
      updateTemplatePreviewOnly();
    }
  }

  return {
    ensureRealLabelPreview,
    previewLabelForPlatform
  };
}
