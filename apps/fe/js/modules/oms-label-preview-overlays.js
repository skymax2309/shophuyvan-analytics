function finiteNumber(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function clampPercent(value, min = 2, max = 98) {
  return Math.min(max, Math.max(min, value));
}

function fullWidthLayerStyle(y) {
  return `left:6px;right:6px;top:${clampPercent(y, 8, 94).toFixed(2)}%;`;
}

function dragLayerMeta(prefix, settings) {
  const x = finiteNumber(settings[`${prefix}XPercent`]);
  const y = finiteNumber(settings[`${prefix}YPercent`]);
  if (x === null || y === null) return { free: false, style: '' };
  if (['content', 'camera', 'footer'].includes(prefix)) {
    return {
      free: true,
      style: fullWidthLayerStyle(y)
    };
  }
  return {
    free: true,
    style: `left:${clampPercent(x, 8, 92).toFixed(2)}%;top:${clampPercent(y, 8, 92).toFixed(2)}%;`
  };
}

function positionClass(position) {
  const value = String(position || 'top-left').toLowerCase();
  if (value.includes('top') && value.includes('center')) return 'top-center';
  if (value.includes('top') && value.includes('right')) return 'top-right';
  if (value.includes('bottom') && value.includes('center')) return 'bottom-center';
  if (value.includes('bottom') && value.includes('right')) return 'bottom-right';
  if (value.includes('bottom')) return 'bottom-left';
  return 'top-left';
}

export function renderRealLabelPreviewOverlays(settings, escapeHtml) {
  const overlayOn = settings.overlayEnabled !== false;
  const logoMeta = dragLayerMeta('logo', settings);
  const contentMeta = dragLayerMeta('content', settings);
  const cameraMeta = dragLayerMeta('camera', settings);
  const footerMeta = dragLayerMeta('footer', settings);
  const contentFontSize = finiteNumber(settings.contentFontSize) || 8;
  const cameraFontSize = finiteNumber(settings.cameraFontSize) || 8;
  const footerFontSize = finiteNumber(settings.footerFontSize) || 8;
  const logo = overlayOn && settings.logoDataUrl
    ? `<img class="label-real-logo label-real-draggable ${logoMeta.free ? 'is-free' : positionClass(settings.logoPosition)}" data-label-drag-layer="logo" style="${logoMeta.style}" src="${escapeHtml(settings.logoDataUrl)}" alt="Logo shop">`
    : '';
  const content = overlayOn && (settings.showItemName || settings.showProductName || settings.showSku)
    ? `<div class="label-real-content label-real-draggable is-free" data-label-drag-layer="content" style="${contentMeta.free ? contentMeta.style : 'left:50%;top:72%;'}--label-layer-font-size:${contentFontSize}px;"><b>Tên hàng / SKU</b><span>Kéo để đặt vị trí in</span></div>`
    : '';
  const camera = overlayOn && settings.cameraPromptEnabled
    ? `<div class="label-real-camera label-real-draggable ${cameraMeta.free ? 'is-free' : positionClass(settings.cameraPosition || 'bottom-left')}" data-label-drag-layer="camera" style="${cameraMeta.style}--label-layer-font-size:${cameraFontSize}px;"><span>REC</span><b>${escapeHtml(settings.cameraPromptText || '')}</b></div>`
    : '';
  const footer = overlayOn && settings.footerText
    ? `<div class="label-real-footer label-real-draggable ${footerMeta.free ? 'is-free' : positionClass(settings.footerPosition || 'bottom-center')}" data-label-drag-layer="footer" style="${footerMeta.style}--label-layer-font-size:${footerFontSize}px;">${escapeHtml(settings.footerText)}</div>`
    : '';
  return logo || content || camera || footer
    ? `<div class="label-real-overlays" aria-label="Keo lop phu de chinh vi tri">${logo}${content}${camera}${footer}</div>`
    : '';
}
