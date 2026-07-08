import { renderRealLabelPreviewOverlays } from './oms-label-preview-overlays.js?v=label-preview-drag-20260707d';

export function createLabelVaultRenderers(ctx) {
  const {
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
  } = ctx;

  function labelTabButton(id, label) {
    const active = labelVaultState.activeTab === id ? ' active' : '';
    return `<button type="button" class="label-vault-tab${active}" data-label-tab="${id}">${label}</button>`;
  }
  
  function renderSummaryCards(summary) {
    const data = summary || {};
    return `
      <div class="label-vault-summary">
        <span>Tổng <b>${fmtNumber(data.total_labels)}</b> tem</span>
        <span>Sẵn sàng: <b class="ok">${fmtNumber(data.ok_labels)}</b></span>
        <span>Lỗi/cần tải lại: <b class="bad">${fmtNumber(data.error_labels)}</b></span>
        <span>Cập nhật gần nhất: <b>${escapeHtml(data.latest_refreshed || 'Chưa có')}</b></span>
      </div>`;
  }
  
  function renderStatusTabs(status) {
    const tabs = [
      { id: 'all', label: 'Tất cả tem', count: labelVaultState.summary?.total_labels },
      { id: 'ok', label: 'Đã lưu', count: labelVaultState.summary?.ok_labels },
      { id: 'error', label: 'Tem lỗi', count: labelVaultState.summary?.error_labels }
    ];
    return `
      <div class="label-status-tabs">
        ${tabs.map(tab => `
          <button type="button" class="${status === tab.id ? 'active' : ''}" data-label-status-tab="${tab.id}">
            ${tab.label} <span>${fmtNumber(tab.count || 0)}</span>
          </button>`).join('')}
      </div>`;
  }
  
  function renderActionBar(status) {
    return `
      <div class="label-vault-actionbar">
        <button type="button" class="btn btn-ghost" data-label-select-page>Chọn tất cả trang này</button>
        <button type="button" class="btn btn-ghost" data-label-select-errors>Chọn tem lỗi</button>
        <button type="button" class="btn btn-ghost" data-label-clear-selected>Bỏ chọn</button>
        <button type="button" class="btn btn-primary" data-label-open-selected>In tem đã chọn</button>
        <button type="button" class="btn btn-ghost" data-label-refresh-selected>Tải lại 1 tem</button>
        <span class="label-vault-selected">${selectedCountText()}</span>
        <a href="#" data-label-status-tab="${status === 'error' ? 'all' : 'error'}">${status === 'error' ? 'Xem tất cả tem' : 'Xem tem lỗi'}</a>
      </div>`;
  }
  
  function renderFilters(status) {
    return `
      <div class="label-vault-filters">
        <button type="button" class="label-icon-btn" data-label-reload="${status}" title="Làm mới">↻</button>
        <button type="button" class="label-filter-btn" data-label-apply-filter>Lọc</button>
        <select class="filter-input" id="labelVaultPlatform">
          <option value="">Tất cả sàn</option>
          <option value="shopee" ${labelVaultState.filters.platform === 'shopee' ? 'selected' : ''}>Shopee</option>
          <option value="lazada" ${labelVaultState.filters.platform === 'lazada' ? 'selected' : ''}>Lazada</option>
          <option value="tiktok" ${labelVaultState.filters.platform === 'tiktok' ? 'selected' : ''}>TikTok</option>
        </select>
        <input class="filter-input" id="labelVaultSearch" value="${escapeHtml(labelVaultState.filters.q)}" placeholder="Tìm mã đơn, shop, file tem...">
      </div>`;
  }
  
  function renderShipXanhNotice(status = 'all') {
    const text = status === 'error'
      ? 'Tem lỗi cần tải lại trước khi đóng gói lại hoặc gửi khiếu nại.'
      : 'In tem qua OMS để lần sau mở lại nhanh trong kho tem, không phải tìm lại từng đơn trên sàn.';
    return `
      <div class="label-vault-notice">
        <span>${escapeHtml(text)}</span>
        <button type="button" data-label-notice-close aria-label="Ẩn ghi chú">×</button>
      </div>`;
  }

  function labelFileSummary(row = {}) {
    if (canDownloadLabel(row)) return 'Có thể tải lại tem';
    if (row.storage_key && statusLabel(row).cls === 'success') return 'Đã có tem trong kho';
    if (row.storage_key) return 'Tem đã lưu cần kiểm tra';
    return 'Chưa lưu tem';
  }

  function labelOperatorNote(row = {}) {
    const status = statusLabel(row);
    const mode = String(row.label_download_mode || row.refresh_mode || '').toLowerCase();
    if (status.cls === 'success' && row.storage_key) return 'Sẵn sàng in lại.';
    if (row.storage_key && status.cls === 'warning') return 'Cần tải lại tem đúng định dạng trước khi in.';
    if (row.error && row.error !== 'not_found') return 'Lỗi khi tải tem, hãy tải lại hoặc xử lý thủ công.';
    if (row.label_download_requires_manual || mode === 'manual_required') return 'Cần thao tác thủ công trên sàn.';
    if (mode === 'not_supported') return 'Shop/sàn này chưa bật tải tem tự động.';
    if (canDownloadLabel(row)) return 'Có thể tải lại tem an toàn.';
    return 'Chưa đủ điều kiện tải lại tem.';
  }
  
  function renderLabelRows(rows) {
    if (labelVaultState.loading) {
      return '<div class="label-vault-empty">Đang tải kho tem...</div>';
    }
    if (!rows.length) {
      return '<div class="label-vault-empty">Không có tem phù hợp bộ lọc hiện tại.</div>';
    }
    const allVisibleChecked = rows.every(row => labelVaultState.selected.has(row.order_id));
    return `
      <div class="label-vault-table">
        <div class="label-vault-table-head">
          <label><input type="checkbox" data-label-select-visible ${allVisibleChecked ? 'checked' : ''} title="Chọn tất cả tem đang hiển thị"></label>
          <span>Đơn / file</span><span>Sàn / shop</span><span>Trạng thái</span><span>Thao tác</span>
        </div>
        ${rows.map(row => {
          const status = statusLabel(row);
          const refreshMode = labelRefreshMode(row);
          const canRefresh = canDownloadLabel(row);
          const checked = labelVaultState.selected.has(row.order_id) ? 'checked' : '';
          const rowTone = status.cls === 'danger' ? ' error' : status.cls === 'success' ? ' ok' : '';
          return `
            <div class="label-vault-row${rowTone}">
              <label><input type="checkbox" data-label-select="${escapeHtml(row.order_id)}" ${checked}></label>
              <div>
                <b>${escapeHtml(row.order_id)}</b>
                <span>${escapeHtml(labelFileSummary(row))}</span>
              </div>
              <div>
                <b>${platformLabel(row.platform)}</b>
                <span>${escapeHtml(row.shop || 'Chưa rõ shop')}</span>
                <em class="label-refresh-mode ${refreshMode.cls}">${escapeHtml(refreshMode.text)}</em>
              </div>
              <div>
                <i class="label-vault-status ${status.cls}">${status.text}</i>
                <span>${escapeHtml(labelOperatorNote(row))}</span>
                <span>${escapeHtml(row.refreshed_at || '')}</span>
              </div>
              <div class="label-vault-row-actions">
                <button type="button" data-label-open="${escapeHtml(row.order_id)}">In lại</button>
                ${canRefresh ? `<button type="button" data-label-refresh="${escapeHtml(row.order_id)}">Tải lại tem</button>` : ''}
              </div>
            </div>`;
        }).join('')}
      </div>`;
  }
  
  function renderWarehousePanel(status = 'all') {
    const rows = rowsForStatus(status);
    return `
      ${renderStatusTabs(status)}
      ${renderActionBar(status)}
      ${renderFilters(status)}
      ${renderSummaryCards(labelVaultState.summary)}
      ${renderShipXanhNotice(status)}
      ${labelVaultState.message ? `<div class="label-vault-alert">${escapeHtml(labelVaultState.message)}</div>` : ''}
      ${renderLabelRows(rows)}`;
  }
  
  function renderActionPanel() {
    return `
      ${renderSummaryCards(labelVaultState.summary)}
      <div class="label-vault-action-grid">
        <section>
          <h3>Tải / in theo mã đơn</h3>
          <p>Nhập mã đơn khi cần in lại hoặc tải lại một tem cụ thể.</p>
          <textarea id="labelManualOrders" rows="8" placeholder="260508U1BFPM1V&#10;260508U10NH7G2"></textarea>
          <div class="label-vault-row-actions">
            <button type="button" class="btn btn-primary" data-label-manual-print>In lại</button>
            <button type="button" class="btn btn-ghost" data-label-manual-refresh>Tải lại 1 tem</button>
          </div>
        </section>
        <section>
          <h3>Gợi ý thao tác</h3>
          <ul>
            <li>Chỉ tải lại tem cho một đơn mỗi lần để tránh nhầm lẫn.</li>
            <li>OMS chỉ tải lại tem đã có sẵn từ sàn, không tạo vận đơn hoặc đổi trạng thái đơn.</li>
            <li>Shop/sàn chưa hỗ trợ sẽ hiện rõ là cần thao tác thủ công.</li>
            <li>Tem lỗi nên tải lại trước khi đóng gói lại hoặc gửi khiếu nại.</li>
          </ul>
        </section>
      </div>`;
  }
  
  function platformTemplateTabs() {
    return `
      <div class="label-vault-platform-tabs">
        ${Object.keys(DEFAULT_PLATFORM_MARKS).map(platform => `
          <button type="button" class="${labelVaultState.activePlatform === platform ? 'active' : ''}" data-template-platform="${platform}">
            ${platformLabel(platform)}
          </button>`).join('')}
      </div>`;
  }
  
  function renderTemplateSectionRows(settings) {
    const active = labelVaultState.activeTemplateSection || 'watermark';
    const rows = templateRows(settings);
    return `
      <div class="label-template-list">
        <div class="label-template-list-head">
          <span></span><span>Tên</span><span></span><span></span><span>Tạo lúc</span>
        </div>
        ${rows.map(section => {
          const isActive = active === section.id;
          const baseId = templateBaseId(section.id, settings);
          const enabled = baseId === 'logo'
            ? !!settings.logoDataUrl
            : baseId === 'camera'
              ? !!settings.cameraPromptEnabled
              : true;
          return `
            <div class="label-template-row ${isActive ? 'active' : ''}" data-template-row-section="${section.id}" role="button" tabindex="0">
              <button type="button" class="label-template-gear" data-template-section="${section.id}" title="Mở setting ${escapeHtml(section.name)}">⚙</button>
              <span><b>${escapeHtml(section.name)}</b><small>${escapeHtml(section.hint)}</small></span>
              <i title="${enabled ? 'Đã bật' : 'Đang tắt'}">${section.type === 'image' ? '▧' : 'ⓘ'}</i>
              <span></span>
              <strong><span>${escapeHtml(section.created)}</span><em>${escapeHtml(templateCreatedAgo(section))}</em></strong>
            </div>`;
        }).join('')}
      </div>`;
  }

  function renderTemplateScopeMeta() {
    const scope = currentTemplateScope ? currentTemplateScope() : { platform: labelVaultState.activePlatform, shopId: 'all-shops' };
    const meta = activeTemplateMeta ? activeTemplateMeta() : {};
    const source = meta.source === 'server'
      ? 'Đã lưu trên máy chủ'
      : meta.source === 'local_cache'
        ? 'Đang dùng bản trên máy này'
        : 'Mẫu mặc định';
    const updated = meta.updated_at ? ` · ${escapeHtml(meta.updated_at)}` : '';
    return `
      <div class="label-template-scope">
        <span>Đang chỉnh</span>
        <b>${platformLabel(scope.platform)} / ${escapeHtml(scope.shopId === 'all-shops' ? 'Tất cả shop' : scope.shopId)}</b>
        <em>${escapeHtml(source)}${updated}</em>
      </div>`;
  }

  function renderTemplateSectionRowsV2(settings) {
    const active = labelVaultState.activeTemplateSection || 'watermark';
    const rows = templateRows(settings);
    return `
      <div class="label-template-list label-template-block-list">
        <div class="label-template-list-head label-template-list-head-simple">
          <span>Khối nội dung</span><span>Trạng thái</span>
        </div>
        ${rows.map(section => {
          const isActive = active === section.id;
          const baseId = templateBaseId(section.id, settings);
          const enabled = baseId === 'logo'
            ? !!settings.logoDataUrl
            : baseId === 'camera'
              ? !!settings.cameraPromptEnabled
              : true;
          const locked = baseId === 'layout';
          const statusText = locked ? 'Khóa an toàn' : enabled ? 'Đang bật' : 'Đang tắt';
          return `
            <div class="label-template-row ${isActive ? 'active' : ''}" data-template-row-section="${section.id}" role="button" tabindex="0">
              <span><b>${escapeHtml(section.name)}</b><small>${escapeHtml(section.hint)}</small></span>
              <strong class="${locked ? 'locked' : enabled ? 'on' : 'off'}">${escapeHtml(statusText)}</strong>
            </div>`;
        }).join('')}
      </div>`;
  }

  function renderAnchorSelect(id, value, allowed) {
    const labels = {
      'top-left': 'Trên trái',
      'top-center': 'Trên giữa',
      'top-right': 'Trên phải',
      'bottom-left': 'Dưới trái',
      'bottom-center': 'Dưới giữa',
      'bottom-right': 'Dưới phải'
    };
    return `
      <select id="${id}" class="filter-input" data-template-input>
        ${allowed.map(pos => `<option value="${pos}" ${value === pos ? 'selected' : ''}>${labels[pos] || pos}</option>`).join('')}
      </select>`;
  }

  function finiteNumber(value) {
    const number = Number(value);
    return Number.isFinite(number) ? number : null;
  }

  function renderDragInputs(prefix, settings) {
    const x = finiteNumber(settings[`${prefix}XPercent`]);
    const y = finiteNumber(settings[`${prefix}YPercent`]);
    const cap = prefix[0].toUpperCase() + prefix.slice(1);
    return `
      <input type="hidden" id="label${cap}XPercent" value="${x === null ? '' : escapeHtml(x)}" data-template-input>
      <input type="hidden" id="label${cap}YPercent" value="${y === null ? '' : escapeHtml(y)}" data-template-input>`;
  }

  function renderTemplateVariables() {
    return `
      <div class="label-variable-row">
        ${TEMPLATE_VARIABLES.map(variable => `<button type="button" data-template-variable="${variable}">${variable}</button>`).join('')}
      </div>`;
  }
  
  function renderTemplateEditor(settings) {
    const section = templateBaseId(labelVaultState.activeTemplateSection || 'watermark', settings);
    if (section === 'layout') {
      return `
        <div class="label-settings-section">
          <h3>Khổ in & mã vận đơn</h3>
          <p class="label-template-helper">Tem gốc, QR, mã vạch và mã vận đơn của sàn luôn giữ nguyên. Chỉ chỉnh khổ giấy khi máy in cần ép về A6.</p>
          <div class="label-settings-grid">
            <label>
              <span>Kiểu in</span>
              <select id="labelFitMode" class="filter-input" data-template-input>
                <option value="a6" ${settings.fitMode === 'a6' ? 'selected' : ''}>Ép vừa khổ A6</option>
                <option value="keep" ${settings.fitMode === 'keep' ? 'selected' : ''}>Giữ nguyên khổ sàn</option>
              </select>
            </label>
            <label>
              <span>Rộng (mm)</span>
              <input id="labelWidthMm" type="number" min="50" max="220" step="1" class="filter-input" value="${escapeHtml(settings.widthMm)}" data-template-input>
            </label>
            <label>
              <span>Cao (mm)</span>
              <input id="labelHeightMm" type="number" min="50" max="220" step="1" class="filter-input" value="${escapeHtml(settings.heightMm)}" data-template-input>
            </label>
            <label>
              <span>Lề an toàn (mm)</span>
              <input id="labelMarginMm" type="number" min="0" max="10" step="0.5" class="filter-input" value="${escapeHtml(settings.marginMm)}" data-template-input>
            </label>
          </div>
        </div>`;
    }
    if (section === 'logo') {
      return `
        <div class="label-settings-section">
          <h3>Logo shop</h3>
          <div class="label-settings-grid">
            <label>
              <span>Chọn logo</span>
              <input id="labelLogoFile" type="file" accept="image/png,image/jpeg" class="filter-input">
            </label>
            <label>
              <span>Cỡ logo (mm)</span>
              <input id="labelLogoSizeMm" type="number" min="8" max="40" step="1" class="filter-input" value="${escapeHtml(settings.logoSizeMm)}" data-template-input>
            </label>
            <label>
              <span>Vị trí logo</span>
              ${renderAnchorSelect('labelLogoPosition', settings.logoPosition || 'top-left', ['top-left', 'top-right', 'bottom-left', 'bottom-right'])}
            </label>
          </div>
          ${renderDragInputs('logo', settings)}
          <p class="label-template-helper">Kéo logo trực tiếp trên tem xem trước để đặt đúng vị trí.</p>
          <button type="button" class="btn btn-ghost" data-label-clear-logo>Xóa logo</button>
        </div>`;
    }
    if (section === 'camera') {
      return `
        <div class="label-settings-section">
          <h3>Ký hiệu quay video</h3>
          <label class="label-check">
            <input type="checkbox" id="labelCameraPromptEnabled" ${settings.cameraPromptEnabled ? 'checked' : ''} data-template-input>
            <span>Thêm ký hiệu máy quay nhắc khách quay phim khi khui hàng</span>
          </label>
          <label>
            <span>Nội dung nhắc quay video</span>
            <textarea id="labelCameraPromptText" rows="2" class="filter-input" data-template-input>${escapeHtml(settings.cameraPromptText)}</textarea>
          </label>
          <label>
            <span>Vị trí nhắc quay video</span>
            ${renderAnchorSelect('labelCameraPosition', settings.cameraPosition || 'bottom-left', ['bottom-left', 'bottom-center', 'bottom-right', 'top-left', 'top-center', 'top-right'])}
          </label>
          <label>
            <span>Cỡ chữ nhắc quay video</span>
            <input id="labelCameraFontSize" type="range" min="6" max="16" step="1" class="filter-input" value="${escapeHtml(settings.cameraFontSize || 8)}" data-template-input>
          </label>
          ${renderDragInputs('camera', settings)}
          ${renderTemplateVariables()}
          <label>
            <span>Văn bản 2 / hotline</span>
            <input id="labelFooterText" class="filter-input" value="${escapeHtml(settings.footerText)}" data-template-input>
          </label>
          <label>
            <span>Vị trí hotline</span>
            ${renderAnchorSelect('labelFooterPosition', settings.footerPosition || 'bottom-center', ['bottom-left', 'bottom-center', 'bottom-right'])}
          </label>
          <label>
            <span>Cỡ chữ hotline</span>
            <input id="labelFooterFontSize" type="range" min="6" max="16" step="1" class="filter-input" value="${escapeHtml(settings.footerFontSize || 8)}" data-template-input>
          </label>
          ${renderDragInputs('footer', settings)}
          <p class="label-template-helper">Kéo trực tiếp khối chữ trong vùng xem trước; hệ thống chỉ phủ lớp phụ, không đè mã vạch, QR và mã vận đơn gốc.</p>
        </div>`;
    }
    return `
      <div class="label-settings-section">
        <h3>Nội dung hiển thị trên tem</h3>
        <div class="label-settings-grid label-template-checkbox-grid">
          <label class="label-check"><input type="checkbox" id="labelShowItemName" ${settings.showItemName ? 'checked' : ''} data-template-input><span>Tên mặt hàng</span></label>
          <label class="label-check"><input type="checkbox" id="labelShowProductName" ${settings.showProductName ? 'checked' : ''} data-template-input><span>Tên sản phẩm</span></label>
          <label class="label-check"><input type="checkbox" id="labelShowSku" ${settings.showSku ? 'checked' : ''} data-template-input><span>SKU</span></label>
          <label>
            <span>Cỡ chữ nội dung</span>
            <input id="labelItemTextSize" type="range" min="-2" max="4" step="1" class="filter-input" value="${escapeHtml(settings.itemTextSize || 0)}" data-template-input>
          </label>
          <label>
            <span>Cỡ chữ phụ</span>
            <input id="labelContentFontSize" type="range" min="6" max="16" step="1" class="filter-input" value="${escapeHtml(settings.contentFontSize || 8)}" data-template-input>
          </label>
          ${renderDragInputs('content', settings)}
          <p class="label-template-helper">Kéo khối nội dung trên tem để đặt vị trí.</p>
        </div>
        <label class="label-check"><span>Hiển thị ghi chú của khách</span><input type="checkbox" id="labelShowCustomerNote" ${settings.showCustomerNote ? 'checked' : ''} data-template-input></label>
        <label class="label-check"><span>Hiển thị ghi chú của người bán</span><input type="checkbox" id="labelShowSellerNote" ${settings.showSellerNote ? 'checked' : ''} data-template-input></label>
        <label class="label-check"><span>Mã vận đơn</span><input type="checkbox" id="labelShowTracking" ${settings.showTracking ? 'checked' : ''} data-template-input></label>
        <label class="label-check"><span>ID đơn hàng</span><input type="checkbox" id="labelShowOrderId" ${settings.showOrderId ? 'checked' : ''} data-template-input></label>
      </div>`;
  }
  function renderRealLabelPreview(settings, sample, platform) {
    const labelUrl = buildLabelUrl(sample.order_id, sample);
    const frameUrl = `${labelUrl}#toolbar=0&navpanes=0&scrollbar=0&view=Fit`;
    return `
      <div class="label-real-preview-card">
        <div class="label-real-frame">
          <iframe src="${escapeHtml(frameUrl)}" title="Tem that ${escapeHtml(platformLabel(platform))} ${escapeHtml(sample.order_id)}" scrolling="no"></iframe>
          ${renderRealLabelPreviewOverlays(settings, escapeHtml)}
        </div>
        <div class="label-real-meta">
          <b>Tem th\u1eadt \u0111ang d\u00f9ng</b>
          <span>${escapeHtml(platformLabel(platform))} \u00b7 ${escapeHtml(sample.shop || 'Ch\u01b0a r\u00f5 shop')} \u00b7 ${escapeHtml(sample.order_id)}</span>
        </div>
      </div>`;
  }
  
  function renderTemplatePreview(settings = labelVaultState.previewSettings || getLabelSettings()) {
    const platform = normalizePlatform(labelVaultState.activePlatform || 'shopee');
    const sample = previewLabelForPlatform(platform);
    if (!sample) {
      if (!labelVaultState.previewLoading[platform] && !labelVaultState.previewErrors[platform]) ensureRealLabelPreview(platform);
      return `
        <div class="label-real-preview-card is-loading">
          <div class="label-real-empty">
            <b>${labelVaultState.previewLoading[platform] ? '\u0110ang l\u1ea5y tem th\u1eadt...' : 'Ch\u01b0a c\u00f3 tem th\u1eadt \u0111\u1ec3 xem tr\u01b0\u1edbc'}</b>
            <span>${escapeHtml(labelVaultState.previewErrors[platform] || `OMS s\u1ebd l\u1ea5y tem ${platformLabel(platform)} \u0111\u00e3 l\u01b0u trong kho \u0111\u1ec3 preview.`)}</span>
          </div>
        </div>`;
    }
    return renderRealLabelPreview(settings, sample, platform);
  
  }
  
  function renderTemplatePanel() {
    const settings = labelVaultState.previewSettings || getLabelSettings();
    const overlayOn = settings.overlayEnabled !== false;
    return `
      <div class="label-template-layout">
        <section class="label-template-form">
          <div class="label-template-togglebar">
            <button type="button" class="label-template-switch ${overlayOn ? 'on' : ''}" data-template-toggle-overlay aria-pressed="${overlayOn ? 'true' : 'false'}">
              <span>${overlayOn ? 'Đã bật' : 'Đang tắt'}</span>
            </button>
            <b>Tuỳ chỉnh trang in, logo và nhắc quay video</b>
          </div>
          ${renderTemplateScopeMeta()}
          ${labelVaultState.templateLoading ? '<div class="label-template-state">Đang tải mẫu của sàn/shop này...</div>' : ''}
          ${labelVaultState.templateSaving ? '<div class="label-template-state saving">Đang lưu mẫu in...</div>' : ''}
          <div class="label-template-head">
            ${platformTemplateTabs()}
            <span class="label-template-safe-note">Vùng mã vạch, QR và mã vận đơn của sàn được khóa để tránh in sai.</span>
          </div>
          <div class="label-template-workspace">
            <div class="label-template-list-column">
              ${renderTemplateSectionRowsV2(settings)}
            </div>
            <div class="label-template-editor">
              ${renderTemplateEditor(settings)}
            </div>
          </div>
        </section>
        <aside class="label-template-preview">
          <div class="label-preview-title">Xem trước</div>
          <div id="labelTemplatePreview">${renderTemplatePreview(settings)}</div>
        </aside>
      </div>`;
  }
  
  function renderLabelVaultPanel() {
    const modal = document.getElementById('labelSettingsModal');
    const panel = modal?.querySelector('#labelVaultPanel');
    if (!panel) return;
    const saveButton = modal.querySelector('[data-label-save-template]');
    if (saveButton) {
      saveButton.hidden = labelVaultState.activeTab !== 'template';
      saveButton.disabled = !!labelVaultState.templateSaving;
    }
  
    if (labelVaultState.activeTab === 'errors') {
      panel.innerHTML = renderWarehousePanel('error');
    } else if (labelVaultState.activeTab === 'actions') {
      panel.innerHTML = renderActionPanel();
    } else if (labelVaultState.activeTab === 'template') {
      panel.innerHTML = renderTemplatePanel();
    } else {
      panel.innerHTML = renderWarehousePanel(labelVaultState.loadedStatus === 'ok' ? 'ok' : 'all');
    }
  }
  
  function renderModalShell(modal) {
    modal.innerHTML = `
      <div class="modal label-settings-modal label-vault-modal">
        <div class="modal-header">
          <div>
            <div class="modal-title">Kho tem & mẫu in</div>
            <div class="label-vault-subtitle">In lại tem đã lưu và chỉnh mẫu phụ theo từng sàn/shop. Tem gốc của sàn luôn được giữ nguyên.</div>
          </div>
          <a class="label-vault-tip" href="#" data-label-tab="template">Mẹo</a>
          <button type="button" class="modal-close" data-label-close>×</button>
        </div>
        <div class="label-vault-tabs">
          ${labelTabButton('warehouse', 'KHO TEM')}
          ${labelTabButton('actions', 'IN THEO MÃ')}
          ${labelTabButton('template', 'MẪU TEM')}
        </div>
        <div class="label-settings-body" id="labelVaultPanel"></div>
        <div class="label-settings-actions">
          <button type="button" class="btn btn-ghost" data-label-close>Đóng</button>
          <button type="button" class="btn btn-primary" data-label-save-template>Lưu mẫu in</button>
        </div>
      </div>`;
  }

  return {
    renderLabelVaultPanel,
    renderModalShell,
    renderTemplatePreview
  };
}
