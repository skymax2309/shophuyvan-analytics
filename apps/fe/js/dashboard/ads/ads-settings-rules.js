(() => {
  const Ads = window.ShvAdsUI = window.ShvAdsUI || {}
  // Automation settings and rule rendering. Keep functions on the shared ADS UI object while the old monolith is split.
  with (Ads) {
  function capabilityRows() {
    return Array.isArray(state.overview.capabilities) ? state.overview.capabilities : []
  }

  function selectedCapability() {
    const shop = el('adsAdjustShop')?.value || ''
    const rows = capabilityRows()
    const filterPlatform = state.filters.platform || el('adsPlatform')?.value || ''
    if (shop) return rows.find(item => item.shop === shop) || rows[0] || null
    if (filterPlatform) return rows.find(item => item.platform === filterPlatform && item.supports_ads_guard_apply) || rows.find(item => item.platform === filterPlatform) || rows[0] || null
    return rows.find(item => item.platform === 'shopee' && item.supports_ads_guard_apply) ||
      rows.find(item => item.supports_ads_guard_apply) ||
      rows[0] ||
      null
  }

  function renderAdjust() {
    const errors = validateSchedules()
    const autoOn = Boolean(state.settings.automation_enabled) && !state.settings.emergency_stop
    const pausedRows = campaignRows(state.catalog || []).filter(row => /pause|paused|offline|disable|disabled|0/i.test(String(row.status || ''))).slice(0, 6)
    const recentLogs = (state.logs || []).slice(0, 6)
    el('adsAdjustTab').innerHTML = `
      <section class="ads-rule-hero ads-user-band">
        <div>
          <span class="ads-user-pill ${autoOn ? 'good' : state.settings.emergency_stop ? 'danger' : 'neutral'}">${autoOn ? 'Tự động đang bật' : state.settings.emergency_stop ? 'Đang tắt khẩn cấp' : 'Tự động đang tắt'}</span>
          <h2>Cách hệ thống tự xử lý ADS</h2>
          <p>Chỉ tăng ngân sách khi SKU còn lãi, còn tồn và đủ giá vốn. Campaign kém sẽ giảm hoặc tạm dừng theo giới hạn an toàn đã đặt.</p>
        </div>
        <div class="ads-rule-actions">
          <button type="button" class="ads-user-btn primary" onclick="runAdsAutomationCheck()">Chạy kiểm tra ngay</button>
          <label class="ads-rule-switch"><span>Tự động</span>${toggleButton('automation_enabled')}</label>
          <button type="button" class="ads-user-btn danger ads-danger-link" onclick="emergencyStopAdsAutomation()">Tắt khẩn cấp</button>
        </div>
      </section>
      ${errors.length ? `<section class="ads-user-note bad">${errors.map(esc).join('<br>')}</section>` : ''}
      ${quickSettingsPanel()}
      <details class="ads-advanced-rules">
        <summary><b>Tuỳ chỉnh nâng cao</b><span>Mở khi cần chỉnh sâu từng luật tự động</span></summary>
        <section class="ads-rules-flow">
          <div class="ads-rules-step full-width" data-step="LỊCH CHẠY">${ruleScheduleCard()}</div>
          <div class="ads-rules-step" data-step="ĐIỀU KIỆN TRƯỚC KHI ĐỔI">${ruleEvaluationCard()}</div>
          <div class="ads-rules-step" data-step="KHI CAMPAIGN TỐT">${ruleGoodCampaignCard()}</div>
          <div class="ads-rules-step" data-step="KHI CAMPAIGN TRUNG BÌNH">${ruleMediumCampaignCard()}</div>
          <div class="ads-rules-step full-width" data-step="KHI CAMPAIGN KÉM">${rulePoorCampaignCard()}</div>
          <div class="ads-rules-step" data-step="GIỚI HẠN AN TOÀN">${ruleSafetyCard()}</div>
          <div class="ads-rules-step" data-step="THIẾU DỮ LIỆU">${ruleMissingDataCard()}</div>
        </section>
      </details>
      <section class="ads-user-band ads-rules-support">${rulePausedCampaignCard(pausedRows)}${ruleRecentLogCard(recentLogs)}</section>
    `
  }

  function quickSettingsPanel() {
    const activeSchedules = scheduleRows().filter(row => row.enabled !== false)
    return `
      <section class="ads-user-band ads-quick-settings">
        <div class="ads-user-section-title">
          <b>Cài nhanh</b>
          <span>Những mục thường chỉnh nhất</span>
        </div>
        <div class="ads-quick-grid">
          <article class="ads-quick-card">
            <h3>Giờ chạy</h3>
            <p>${esc(scheduleSummary(activeSchedules))}</p>
            <button type="button" class="ads-user-btn secondary" onclick="addAdsSchedule()">+ Thêm khung giờ</button>
          </article>
          <article class="ads-quick-card">
            <h3>Mục tiêu hiệu quả</h3>
            ${inputField('roas_target', 'ROAS mục tiêu', 'x')}
            ${inputField('minimum_stock_for_budget', 'Tồn tối thiểu để tăng', 'sản phẩm')}
            <label class="ads-user-toggle-row"><span>Phải có giá vốn</span>${toggleButton('require_cost_for_budget')}</label>
          </article>
          <article class="ads-quick-card">
            <h3>Khi ADS tốt</h3>
            ${inputField('good_budget_increase_percent', 'Tăng ngân sách mỗi lần', '%')}
            ${inputField('max_campaign_daily_budget', 'Trần mỗi campaign', 'đ/ngày')}
          </article>
          <article class="ads-quick-card">
            <h3>Khi ADS kém</h3>
            <p>Tự tạm dừng campaign kém, chỉ bật lại khi ROAS và tồn kho đủ an toàn.</p>
            <div class="ads-segmented ads-rule-segment-gap" role="group" aria-label="Khi bật lại vẫn kém">
              ${segButton('poor_retry_action', 'pause_until_tomorrow', 'Dừng đến mai')}
              ${segButton('poor_retry_action', 'operator_review', 'Để nhân viên kiểm')}
            </div>
          </article>
          <article class="ads-quick-card">
            <h3>Giới hạn an toàn</h3>
            ${inputField('max_campaigns_per_run', 'Tối đa đổi mỗi lần', 'campaign')}
            ${inputField('require_admin_confirm_above_pct', 'Đổi lớn hơn thì chờ duyệt', '%')}
          </article>
          <article class="ads-quick-card">
            <h3>Thiếu dữ liệu</h3>
            <p>Thiếu giá vốn, tồn kho hoặc doanh thu ADS thì không tự tăng ngân sách.</p>
            <label class="ads-user-toggle-row"><span>Báo thiếu giá vốn</span>${toggleButton('missing_cost_alert')}</label>
          </article>
        </div>
      </section>
    `
  }

  function scheduleSummary(rows) {
    if (!rows.length) return 'Chưa có khung giờ đang bật.'
    const dayLabels = { 0: 'CN', 1: 'T2', 2: 'T3', 3: 'T4', 4: 'T5', 5: 'T6', 6: 'T7' }
    return rows
      .slice(0, 2)
      .map(row => `${(row.days || []).map(day => dayLabels[day]).filter(Boolean).join(', ')} · ${row.from}-${row.to}`)
      .join(' / ')
  }

  function ruleStatusCard() {
    return `
      <div class="ads-user-section-title"><b>Trạng thái tự động</b><span>${state.settings.emergency_stop ? 'Đang khóa' : 'Sẵn sàng'}</span></div>
      <label class="ads-user-toggle-row"><span>Bật/Tắt tự động ADS</span>${toggleButton('automation_enabled')}</label>
      <div class="ads-rule-mode">
        <span>Chế độ chạy</span>
        <div class="ads-segmented" role="group" aria-label="Chế độ chạy ADS">
          ${segButton('dry_run_mode', '1', 'Thử nghiệm')}
          ${segButton('dry_run_mode', '0', 'Tự động')}
        </div>
      </div>
      ${automationStatusCard(false)}
    `
  }

  function dayButtons(row, index) {
    const labels = [[1, 'T2'], [2, 'T3'], [3, 'T4'], [4, 'T5'], [5, 'T6'], [6, 'T7'], [0, 'CN']]
    const selected = Array.isArray(row.days) ? row.days : [1, 2, 3, 4, 5, 6, 0]
    return `<div class="ads-day-picker">${labels.map(([day, label]) => `<button type="button" class="${selected.includes(day) ? 'active' : ''}" onclick="toggleAdsScheduleDay(${index}, ${day})">${label}</button>`).join('')}</div>`
  }

  function ruleScheduleCard() {
    return `
      <div class="ads-user-section-title"><b>Khung giờ chạy ADS</b><button type="button" class="ads-user-btn ghost" onclick="addAdsSchedule()">+ Thêm khung giờ</button></div>
      <div class="ads-schedule-list">
        ${scheduleRows().map((row, index) => `
          <div class="ads-schedule-row">
            ${dayButtons(row, index)}
            <label>Từ giờ<input type="time" value="${esc(row.from || '')}" onchange="updateAdsSchedule(${index}, 'from', this.value)"></label>
            <label>Đến giờ<input type="time" value="${esc(row.to || '')}" onchange="updateAdsSchedule(${index}, 'to', this.value)"></label>
            <label class="ads-user-toggle-row"><span>${row.enabled === false ? 'Tắt' : 'Bật'}</span>${toggleButton('', row.enabled !== false, `toggleAdsSchedule(${index})`)}</label>
            <button type="button" class="ads-user-btn danger" onclick="removeAdsSchedule(${index})">Xóa</button>
          </div>
        `).join('') || emptyState('Chưa có khung giờ. Bấm thêm khung giờ trước khi bật tự động.')}
      </div>
    `
  }

  function ruleEvaluationCard() {
    return `
      <div class="ads-user-section-title"><b>Điều kiện để tự động hành động</b><span>Chặn quyết định quá sớm</span></div>
      ${inputField('roas_target', 'ROAS mục tiêu áp dụng toàn bộ chiến dịch', 'x')}
      <p class="ads-user-note">ROAS mục tiêu này là chuẩn chung cho toàn bộ chiến dịch tự động. Campaign vượt mục tiêu mới được tăng ngân sách hoặc bật lại theo giới hạn an toàn.</p>
      ${inputField('minimum_runtime_hours', 'Chạy tối thiểu', 'giờ')}
      ${inputField('minimum_runtime_minutes', 'Thêm thời gian tối thiểu', 'phút')}
      ${inputField('minimum_ads_spend', 'Chi ADS tối thiểu', 'đ')}
      ${inputField('minimum_stock_for_budget', 'Tồn tối thiểu để tăng ngân sách', 'sản phẩm')}
      <label class="ads-user-toggle-row"><span>Bắt buộc có giá vốn để tự tăng ngân sách</span>${toggleButton('require_cost_for_budget')}</label>
      <label class="ads-user-toggle-row"><span>Bắt buộc lãi sau ADS dương để tự tăng ngân sách</span>${toggleButton('require_positive_profit_for_budget')}</label>
    `
  }

function inlineInput(key, suffix, width = '60px') {
    const size = Number.parseInt(width, 10) >= 80 ? 'wide' : 'compact'
    return `<span class="ads-inline-input-wrap ${size}"><input type="text" value="${esc(settingValue(key))}" oninput="updateAdsSetting('${esc(key)}', this.value)"> <em>${esc(suffix)}</em></span>`;
  }

  function ruleGoodCampaignCard() {
    return `
      <div class="ads-rule-card modern-rule-card">
        <div class="ads-user-section-title"><b>Tăng ngân sách (Campaign tốt)</b></div>
        <div class="ads-rule-condition-box">
          <span class="rule-badge">ĐIỀU KIỆN</span>
          <p>Sản phẩm có giá vốn, còn tồn kho, đang có lãi và ROAS đạt từ ${inlineInput('roas_target', 'trở lên', '40px')}.</p>
        </div>
        <div class="ads-rule-action-box action-increase">
          <span class="rule-badge action">HÀNH ĐỘNG</span>
          <p>Tự động tăng ${inlineInput('good_budget_increase_percent', '%', '40px')} ngân sách mỗi lần.</p>
          <p class="rule-limit">Tăng tối đa ${inlineInput('max_budget_increase_per_day', 'lần/ngày', '40px')}. Giới hạn trần không vượt quá ${inlineInput('max_campaign_daily_budget', 'đ/ngày', '90px')}.</p>
        </div>
      </div>
    `
  }

  function ruleMediumCampaignCard() {
    return `
      <div class="ads-rule-card modern-rule-card">
        <div class="ads-user-section-title"><b>Cân bằng (Campaign trung bình)</b></div>
        <div class="ads-rule-condition-box">
          <span class="rule-badge">ĐIỀU KIỆN</span>
          <p>ROAS chưa đạt mức tốt, nhưng vẫn giữ được mức tối thiểu từ ${inlineInput('minimum_roas', 'trở lên', '40px')}.</p>
        </div>
        <div class="ads-rule-action-box action-neutral">
          <span class="rule-badge action">HÀNH ĐỘNG</span>
          <div class="ads-segmented ads-rule-segment-gap" role="group">
            ${segButton('medium_action', 'keep', 'Chỉ giữ nguyên')}
            ${segButton('medium_action', 'reduce', 'Giảm nhẹ ngân sách')}
          </div>
          <p>Mức giảm ngân sách (nếu chọn giảm nhẹ) là ${inlineInput('medium_budget_decrease_percent', '%', '40px')} mỗi lần.</p>
        </div>
      </div>
    `
  }

  function rulePoorCampaignCard() {
    return `
      <div class="ads-rule-card modern-rule-card">
        <div class="ads-user-section-title"><b>Campaign không hiệu quả</b></div>
        <div class="ads-rule-condition-box">
          <span class="rule-badge">ĐIỀU KIỆN</span>
          <p>Chi tiêu đã cắn đủ ngưỡng, chạy đủ lâu nhưng lẹt đẹt doanh thu, lãi âm hoặc ROAS quá thấp.</p>
        </div>
        <div class="ads-rule-action-box action-decrease">
          <span class="rule-badge action">HÀNH ĐỘNG</span>
          <p>Tự động <b>Tạm dừng</b>. Cho phép hệ thống bật lại thử nghiệm tối đa ${inlineInput('max_resume_per_day', 'lần/ngày', '40px')}.</p>
          <div class="ads-resume-flow">
            <b>Bật lại sau khi tạm dừng</b>
            <label class="ads-user-toggle-row"><span>Cho phép tự bật lại campaign đã tạm dừng</span>${toggleButton('auto_resume_enabled')}</label>
            <span>Chỉ bật lại khi campaign đang tạm dừng, ROAS 7 ngày đạt ROAS mục tiêu x ${inlineInput('resume_roas_multiplier', 'lần', '40px')}, tồn kho đạt tối thiểu x ${inlineInput('resume_stock_multiplier', 'lần', '40px')} và còn lượt bật lại trong ngày.</span>
            <span>Nếu bật lại vẫn kém, hệ thống xử lý theo lựa chọn bên dưới.</span>
          </div>
          <div class="ads-rule-retry-fallback">
            <p class="ads-rule-retry-note">Nếu bật lại vẫn kém thì:</p>
            <div class="ads-segmented" role="group">
              ${segButton('poor_retry_action', 'pause_until_tomorrow', 'Dừng luôn đến mai')}
              ${segButton('poor_retry_action', 'operator_review', 'Để NV tự kiểm tra')}
            </div>
          </div>
        </div>
      </div>
    `
  }

  function ruleMissingDataCard() {
    return `
      <div class="ads-user-section-title"><b>Thiếu dữ liệu</b><span>Không tăng ngân sách</span></div>
      <p class="ads-user-note">Thiếu giá vốn, tồn kho, doanh thu ADS, thời gian chạy hoặc mức chi tối thiểu thì hệ thống không tự tăng ngân sách.</p>
      <div class="ads-segmented" role="group" aria-label="Hành động khi thiếu dữ liệu">
        ${segButton('missing_data_action', 'watch', 'Chỉ theo dõi')}
        ${segButton('missing_data_action', 'alert', 'Báo cần kiểm')}
      </div>
      <label class="ads-user-toggle-row"><span>Cảnh báo thiếu giá vốn</span>${toggleButton('missing_cost_alert')}</label>
      <label class="ads-user-toggle-row"><span>Khuyến nghị tự động</span>${toggleButton('auto_recommendation')}</label>
      <label class="ads-user-toggle-row"><span>Thông báo</span>${toggleButton('notification')}</label>
    `
  }

  function ruleSafetyCard() {
    return `
      <div class="ads-user-section-title"><b>Giới hạn an toàn</b><span>Không vượt trần</span></div>
      ${inputField('max_campaigns_per_run', 'Tối đa campaign thay đổi mỗi lần', 'campaign')}
      ${inputField('max_budget_increase_pct', 'Tối đa tăng ngân sách mỗi lần', '%')}
      ${inputField('max_budget_decrease_pct', 'Tối đa giảm ngân sách mỗi lần', '%')}
      ${inputField('max_shop_daily_budget', 'Ngân sách tối đa toàn shop', 'đ/ngày')}
      ${inputField('max_campaign_daily_budget', 'Ngân sách tối đa mỗi campaign', 'đ/ngày')}
      ${inputField('require_admin_confirm_above_pct', 'Thay đổi lớn hơn mức này thì chờ duyệt', '%')}
      ${inputField('max_budget_increase_per_day', 'Tăng ngân sách tối đa', 'lần/ngày')}
      ${inputField('max_resume_per_day', 'Bật lại tối đa', 'lần/ngày')}
    `
  }

  function rulePausedCampaignCard(rows) {
    return `
      <article class="ads-rule-card wide">
        <div class="ads-user-section-title"><b>Campaign đang bị tạm dừng</b><span>${number(rows.length)} mục gần nhất</span></div>
        ${rows.length ? `<div class="ads-rule-mini-list">${rows.map(row => `<span><b>${esc(row.campaign_name || row.product_name || row.campaign_id)}</b><em>${esc(row.shop || '-')} · ROAS ${number(row.roas, 2)}</em></span>`).join('')}</div>` : emptyState('Chưa có campaign tạm dừng trong danh sách hiện tại.')}
      </article>
    `
  }

  function capabilityOptions() {
    const rows = capabilityRows()
    if (!rows.length) return '<option value="">Chưa có shop đủ dữ liệu</option>'
    const selected = selectedCapability()?.shop || rows[0]?.shop || ''
    return rows.map(item => {
      const label = [String(item.platform || '').toUpperCase(), item.shop, item.supports_ads_guard_apply ? 'Có thể áp dụng' : 'Chỉ xem'].filter(Boolean).join(' · ')
      return `<option value="${esc(item.shop || '')}" ${String(item.shop || '') === String(selected) ? 'selected' : ''}>${esc(label)}</option>`
    }).join('')
  }

  function adsActionOptions(platform, scope) {
    if (platform === 'lazada') {
      return scope === 'adgroup'
        ? [['toggle_status', 'Bật/Tắt nhóm quảng cáo']]
        : [['toggle_status', 'Bật/Tắt chiến dịch'], ['change_budget', 'Đổi ngân sách']]
    }
    if (scope === 'keyword') return [['keyword_update', 'Đổi giá thầu từ khóa']]
    return [
      ['pause', 'Tạm dừng chiến dịch'],
      ['resume', 'Bật lại chiến dịch'],
      ['stop', 'Tắt ADS'],
      ['change_budget', 'Đổi ngân sách'],
      ['change_roas_target', 'Đổi ROAS toàn chiến dịch']
    ]
  }

  function manualAdjustmentCard() {
    const cap = selectedCapability()
    const platform = cap?.platform || 'shopee'
    const shop = cap?.shop || ''
    const actionOptions = adsActionOptions(platform, 'campaign')
    return `
      <section class="ads-user-band ads-manual-adjust-panel">
        <div class="ads-user-section-title">
          <b>Điều chỉnh chiến dịch thủ công</b>
          <span>Xem trước trước khi áp dụng lên sàn</span>
        </div>
        <div class="ads-user-two-col ads-manual-adjust-grid">
          <div class="ads-user-panel">
            <div class="ads-user-adjust-grid">
              <label>Gian hàng
                <select id="adsAdjustShop" onchange="loadAdsAdjustCatalog()">${capabilityOptions()}</select>
              </label>
              <input type="hidden" id="adsAdjustPlatform" value="${esc(platform)}">
              <label>Phạm vi
                <select id="adsAdjustScope" onchange="renderAdsActionOptions()">
                  <option value="campaign" selected>Toàn bộ chiến dịch</option>
                  <option value="adgroup">Nhóm quảng cáo</option>
                  <option value="keyword">Từ khóa</option>
                </select>
              </label>
              <label>Hành động
                <select id="adsAdjustAction" onchange="syncAdsAdjustDefaults()">
                  ${actionOptions.map(([value, label]) => `<option value="${value}">${esc(label)}</option>`).join('')}
                </select>
              </label>
              <label id="adsAdjustBudgetWrap" hidden>Ngân sách ngày
                <input id="adsAdjustBudget" type="number" min="0" step="1000" inputmode="numeric" placeholder="Nhập ngân sách mới">
              </label>
              <label id="adsAdjustRoasWrap" hidden>ROAS mục tiêu toàn chiến dịch
                <input id="adsAdjustRoas" type="number" min="0" step="0.1" inputmode="decimal" placeholder="Ví dụ 5.0">
                <small>Áp dụng cho toàn bộ chiến dịch đang chọn, không phải chỉ một SKU trong bảng.</small>
              </label>
              <label id="adsAdjustStatusWrap" hidden>Trạng thái ADS
                <input id="adsAdjustStatus" type="hidden" value="1">
                <button id="adsAdjustStatusToggle" type="button" class="ads-user-toggle on" role="switch" aria-checked="true" onclick="toggleAdsAdjustStatus()"><i></i><b>Bật</b></button>
              </label>
            </div>
            <div class="ads-user-row-actions">
              <button type="button" class="ads-user-btn ghost" onclick="loadAdsAdjustCatalog()">Tải chiến dịch</button>
              <button type="button" class="ads-user-btn primary" onclick="previewAdsAdjustment()">Xem trước</button>
              <button type="button" class="ads-user-btn danger" onclick="applyAdsAdjustment()">Áp dụng lên sàn</button>
            </div>
            <label class="ads-user-check">
              <input id="adsAdjustConfirmCheck" type="checkbox">
              <span>Tôi đã xem trước và kiểm đúng gian hàng, chiến dịch, ROAS/ngân sách cần đổi.</span>
            </label>
          </div>
          <div class="ads-user-panel">
            <div class="ads-user-section-title">
              <b>Chiến dịch</b>
              <span>${esc(shop || 'Chọn gian hàng để tải')}</span>
            </div>
            <label class="ads-user-search">Tìm chiến dịch
              <input id="adsCampaignSearch" type="search" placeholder="Tên campaign, SKU hoặc mã ADS" oninput="renderAdsCampaignOptions()">
            </label>
            <div id="adsAdjustCampaignList" class="ads-user-campaign-list">${campaignCards(state.catalog)}</div>
          </div>
        </div>
        <div id="adsAdjustPreview" class="ads-manual-preview">${previewHtml()}</div>
      </section>
    `
  }

  function ruleRecentLogCard(rows) {
    return `
      <article class="ads-rule-card wide">
        <div class="ads-user-section-title"><b>Lịch sử tự động gần nhất</b><span>${number(rows.length)} dòng</span></div>
        ${rows.length ? `<div class="ads-rule-mini-list">${rows.map(row => `<span><b>${esc(actionLabel(row.action_name || row.action_type || row.action))}</b><em>${esc(row.created_at || '-')} · ${esc(row.status === 'ok' ? 'Thành công' : 'Cần kiểm')}</em></span>`).join('')}</div>` : emptyState('Chưa có lịch sử tự động.')}
      </article>
    `
  }

  function inputField(key, label, suffix) {
    return `<label class="ads-input-suffix"><span>${esc(label)}</span><input value="${esc(settingValue(key))}" oninput="updateAdsSetting('${esc(key)}', this.value)"><em>${esc(suffix)}</em></label>`
  }

  function toggleButton(key, value = Boolean(state.settings?.[key]), handler = `toggleAdsSetting('${esc(key)}')`) {
    return `<button type="button" class="ads-user-toggle ${value ? 'on' : ''}" role="switch" aria-checked="${value ? 'true' : 'false'}" onclick="${handler}"><i></i><b>${value ? 'Bật' : 'Tắt'}</b></button>`
  }

  function segButton(key, value, label) {
    const active = String(settingValue(key)) === value
    return `<button type="button" class="${active ? 'active' : ''}" onclick="setAdsSegment('${esc(key)}','${esc(value)}')">${esc(label)}</button>`
  }

  Object.assign(Ads, {
    capabilityRows,
    selectedCapability,
    renderAdjust,
    ruleStatusCard,
    dayButtons,
    ruleScheduleCard,
    ruleEvaluationCard,
    inlineInput,
    ruleGoodCampaignCard,
    ruleMediumCampaignCard,
    rulePoorCampaignCard,
    ruleMissingDataCard,
    ruleSafetyCard,
    rulePausedCampaignCard,
    capabilityOptions,
    adsActionOptions,
    manualAdjustmentCard,
    ruleRecentLogCard,
    quickSettingsPanel,
    scheduleSummary,
    inputField,
    toggleButton,
    segButton
  })
  Object.assign(window, Ads)
  }
})()
