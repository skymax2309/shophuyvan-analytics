(() => {
  const Ads = window.ShvAdsUI = window.ShvAdsUI || {}
  // Load, save, sync, tab, and browser event handlers. Keep functions on the shared ADS UI object while the old monolith is split.
  with (Ads) {
  function renderSync() {
    const last = state.lastSync || {}
    const cards = [
      ['Kéo ADS', 'ads', 'Cập nhật số chi, doanh thu, chiến dịch'],
      ['Kéo chiến dịch', 'campaigns', 'Làm mới danh sách chiến dịch'],
      ['Kéo doanh thu ADS', 'revenue', 'Cập nhật doanh thu quảng cáo'],
      ['Làm mới sản phẩm', 'products', 'Cập nhật tên, ảnh, SKU'],
      ['Làm mới tồn kho', 'stock', 'Cập nhật số lượng còn lại']
    ]
    el('adsSyncTab').innerHTML = `
      <section class="ads-user-sync-grid">${cards.map(([title, key, desc]) => `
        <article class="ads-user-sync-card">
          <b>${esc(title)}</b><p>${esc(desc)}</p>
          <span>Lần cập nhật: ${esc(last.synced_at ? new Date(last.synced_at).toLocaleString('vi-VN') : 'chưa có trong lượt này')}</span>
          <span>Trạng thái: ${esc(last.status === 'ok' ? 'Đã cập nhật' : 'Sẵn sàng')}</span>
          <span>Số dòng: ${number(last.saved || last.updated_count || 0)}</span>
          <button class="ads-user-btn primary" type="button" onclick="runAdsSync('${esc(key)}')">Chạy</button>
        </article>
      `).join('')}</section>
      <section class="ads-user-panel"><div class="ads-user-section-title"><b>Kết quả đồng bộ</b><span>Người vận hành đọc nhanh</span></div><div id="adsSyncLog">${syncLogHtml(last)}</div></section>
    `
  }

  function syncLogHtml(result = {}) {
    if (!Object.keys(result).length) return '<p class="ads-user-empty">Chưa chạy đồng bộ trong lượt mở màn hình này.</p>'
    return `
      <div class="ads-user-log-line"><b>Đã quét</b><span>${number(result.scanned_count || result.fetched_campaigns || 0)} dòng</span></div>
      <div class="ads-user-log-line"><b>Đã cập nhật</b><span>${number(result.updated_count || result.saved || 0)} dòng</span></div>
      <div class="ads-user-log-line"><b>Không đổi</b><span>${number(result.unchanged_count || 0)} dòng</span></div>
      <div class="ads-user-log-line"><b>Lỗi</b><span>${number(result.failed_count || 0)} dòng</span></div>
      <div class="ads-user-log-line"><b>Thời gian chạy</b><span>${esc(result.synced_at ? new Date(result.synced_at).toLocaleString('vi-VN') : '-')}</span></div>
    `
  }

  function renderLogs() {
    const logs = state.logs || []
    const logCards = [
      { label: 'Tổng thao tác hôm nay', value: logs.length, keep: true },
      { label: 'Thành công', value: logs.filter(log => log.status === 'ok').length, keep: true },
      { label: 'Đang chờ', value: logs.filter(log => log.mode === 'preview').length },
      { label: 'Cần kiểm tra', value: logs.filter(log => log.status !== 'ok').length }
    ].filter(card => card.keep || Number(card.value || 0) > 0)
    el('adsLogsTab').innerHTML = `
      <section class="ads-user-kpi-grid">
        ${logCards.map(card => `<article class="ads-user-kpi"><span>${esc(card.label)}</span><b>${number(card.value)}</b><small>Trong danh sách gần nhất</small></article>`).join('')}
      </section>
      <section class="ads-user-panel"><div class="ads-user-section-title"><b>Lịch sử thao tác</b><span>${number(logs.length)} thao tác</span></div>
        <div class="ads-user-log-table">${logs.map(log => `
          <article>
            <span>${esc(log.created_at || '-')}</span>
            <span>Hệ thống</span>
            <span>${esc(log.shop || log.shop_key || '-')}</span>
            <span>${esc(actionLabel(log.action_name || log.action_type))}</span>
            <span>${esc(log.campaign_id || log.entity_id ? `Mã thao tác #${log.action_id || log.id || log.entity_id}` : `Mã thao tác #${log.action_id || log.id || '-'}`)}</span>
            <span>${esc(log.status === 'ok' ? 'Đã áp dụng hoặc đã xem trước' : 'Cần kiểm tra')}</span>
            <span><b class="${log.status === 'ok' ? 'good' : 'bad'}">${esc(log.status === 'ok' ? 'Thành công' : 'Chưa áp dụng được')}</b></span>
            <span>${esc(log.user_facing_result || log.error_message || log.response_payload?.message || 'Không có ghi chú thêm')}</span>
            <span>${log.status === 'pending_admin_confirm' ? `<button class="ads-user-btn good" type="button" onclick="confirmAdsAutomationAction(${Number(log.action_id || 0)}, 'approve')">Duyệt</button><button class="ads-user-btn danger" type="button" onclick="confirmAdsAutomationAction(${Number(log.action_id || 0)}, 'reject')">Từ chối</button>` : `<button class="ads-user-btn ghost" type="button" onclick="viewAdsLogDetail(${Number(log.action_id || log.id || 0)})">Xem chi tiết</button>`}</span>
          </article>
        `).join('') || '<p class="ads-user-empty">Chưa có thao tác nào.</p>'}</div>
      </section>
    `
  }

  function renderSettings() {
    const textSettings = [
      ['good_roas', 'Ngưỡng ROAS tốt'],
      ['high_acos', 'Ngưỡng ACOS cao'],
      ['negative_profit', 'Ngưỡng lãi âm'],
      ['low_stock', 'Ngưỡng tồn thấp'],
      ['high_stock', 'Ngưỡng tồn cao']
    ]
    const toggles = [
      ['missing_cost_alert', 'Cảnh báo thiếu giá vốn'],
      ['auto_recommendation', 'Khuyến nghị tự động'],
      ['notification', 'Thông báo']
    ]
    el('adsSettingsTab').innerHTML = `
      <section class="ads-user-settings">
        ${textSettings.map(([key, label]) => `
          <label><span>${esc(label)}</span><input value="${esc(state.settings[key])}" onchange="updateAdsSetting('${esc(key)}', this.value)"></label>
        `).join('')}
        ${toggles.map(([key, label]) => `
          <label class="ads-user-toggle-row">
            <span>${esc(label)}</span>
            <button type="button" class="ads-user-toggle ${state.settings[key] ? 'on' : ''}" role="switch" aria-checked="${state.settings[key] ? 'true' : 'false'}" onclick="toggleAdsSetting('${esc(key)}')">
              <i></i><b>${state.settings[key] ? 'Bật' : 'Tắt'}</b>
            </button>
          </label>
        `).join('')}
      </section>
    `
  }

  function renderActiveTab() {
    document.querySelectorAll('[data-ads-tab-panel]').forEach(panel => {
      panel.hidden = panel.dataset.adsTabPanel !== state.activeTab
      panel.classList.remove('ads-tab-entering')
    })
    document.querySelectorAll('[data-ads-tab]').forEach(button => {
      button.classList.toggle('active', button.dataset.adsTab === state.activeTab)
    })
    if (state.activeTab === 'overview') renderOverview()
    if (state.activeTab === 'products') renderProducts()
    if (state.activeTab === 'adjust') renderAdjust()
    if (state.activeTab === 'logs') renderLogs()
    const panel = document.querySelector(`[data-ads-tab-panel="${state.activeTab}"]`)
    if (panel) requestAnimationFrame(() => panel.classList.add('ads-tab-entering'))
  }

  async function loadOverview() {
    const data = await apiGet(`/api/ads/campaign-guard/overview?limit=50`)
    state.overview = data
    state.logs = data.logs || []
    const autoLogs = await apiGet('/api/ads/automation/logs?limit=50').catch(() => null)
    if (autoLogs?.rows?.length) state.logs = autoLogs.rows
    const lastRun = await apiGet('/api/ads/automation/last-run-summary').catch(() => null)
    state.lastRun = lastRun?.last_run || null
  }

  async function loadTrendDaily() {
    const data = await apiGet(`/api/ads/dashboard?${trendQs()}`)
    state.trendDaily = Array.isArray(data.daily) ? data.daily : []
  }

  async function loadDashboard() {
    const btn = el('adsRefreshBtn')
    const old = btn?.textContent || ''
    if (btn) {
      btn.disabled = true
      btn.textContent = 'Đang tải'
    }
    try {
      state.data = await apiGet(`/api/ads/dashboard?${qs()}`)
      await loadTrendDaily().catch(error => {
        console.error('[ADS_UI] load trend daily failed:', error?.message || error)
        state.trendDaily = state.data.daily || []
      })
      renderFilters()
      await loadOverview().catch(() => {})
      renderActiveTab()
      el('adsLastUpdated').textContent = `Cập nhật: ${new Date().toLocaleString('vi-VN')}`
    } catch (error) {
      el('adsOverviewTab').innerHTML = `<p class="ads-user-empty">${esc(error.message)}</p>`
      toast(error.message, 'bad')
    } finally {
      if (btn) {
        btn.disabled = false
        btn.textContent = old || 'Làm mới'
      }
    }
  }

  window.loadAdsDashboard = loadDashboard
  window.loadAds = loadDashboard

  window.showAdsUserTab = function(tab) {
    state.activeTab = tab
    renderActiveTab()
    if (tab === 'adjust' && !state.catalog.length) window.loadAdsAdjustCatalog()
  }

  window.onAdsFilterChanged = function() {
    state.filters.platform = el('adsPlatform')?.value || ''
    state.filters.shop = el('adsShop')?.value || ''
    state.filters.status = el('adsStatus')?.value || ''
    state.filters.query = el('adsSearch')?.value || ''
    loadDashboard()
  }

  window.renderAdsFilteredProducts = function() {
    state.filters.status = el('adsStatus')?.value || ''
    state.filters.query = el('adsSearch')?.value || ''
    renderActiveTab()
  }

  window.updateAdsSetting = function(key, value) {
    updateSettingValue(key, value)
    debouncedRemoteSave()
  }

  window.toggleAdsSetting = function(key) {
    state.settings[key] = !state.settings[key]
    if (key === 'automation_enabled' && state.settings[key]) state.settings.emergency_stop = false
    debouncedSave()
    saveAdsAutomationSettings().catch(() => {})
    renderActiveTab()
    toast('Đã lưu cài đặt.')
  }

  window.setAdsSegment = function(key, value) {
    updateSettingValue(key, value)
    debouncedRemoteSave()
    renderActiveTab()
  }

  window.addAdsSchedule = function() {
    state.settings.schedules = [...scheduleRows(), { id: `slot_${Date.now()}`, days: [1, 2, 3, 4, 5], from: '08:00', to: '09:00', enabled: true }]
    debouncedSave()
    saveAdsAutomationSettings().catch(() => {})
    renderActiveTab()
  }

  window.toggleAdsScheduleDay = function(index, day) {
    const schedules = scheduleRows()
    const current = schedules[index] || {}
    const days = Array.isArray(current.days) ? current.days.slice() : [1, 2, 3, 4, 5, 6, 0]
    const nextDays = days.includes(day) ? days.filter(value => value !== day) : [...days, day]
    schedules[index] = { ...current, days: nextDays.sort((a, b) => a - b) }
    state.settings.schedules = schedules
    debouncedSave()
    saveAdsAutomationSettings().catch(() => {})
    renderActiveTab()
  }

  window.updateAdsSchedule = function(index, key, value) {
    const schedules = scheduleRows()
    schedules[index] = { ...schedules[index], [key]: value }
    state.settings.schedules = schedules
    debouncedSave()
    debouncedRemoteSave()
    renderActiveTab()
  }

  window.toggleAdsSchedule = function(index) {
    const schedules = scheduleRows()
    schedules[index] = { ...schedules[index], enabled: schedules[index]?.enabled === false }
    state.settings.schedules = schedules
    debouncedSave()
    saveAdsAutomationSettings().catch(() => {})
    renderActiveTab()
  }

  window.removeAdsSchedule = function(index) {
    state.settings.schedules = scheduleRows().filter((_, rowIndex) => rowIndex !== index)
    debouncedSave()
    saveAdsAutomationSettings().catch(() => {})
    renderActiveTab()
  }

  async function saveAdsAutomationSettings() {
    await apiPost('/api/ads/automation/settings', { settings: state.settings })
  }

  async function loadAdsAutomationSettings() {
    const result = await apiGet('/api/ads/automation/settings')
    if (result?.settings && typeof result.settings === 'object') {
      state.settings = { ...state.settings, ...result.settings }
      saveSettings()
    }
  }

  window.runAdsAutomationCheck = async function() {
    const errors = validateSchedules()
    if (errors.length) {
      toast(errors[0], 'bad')
      state.activeTab = 'adjust'
      renderActiveTab()
      return
    }
    try {
      const result = await apiPost('/api/ads/automation/run-now', {
        settings: state.settings,
        from: el('filterFrom')?.value || todayText(),
        to: el('filterTo')?.value || todayText(),
        platform: state.filters.platform || '',
        shop: state.filters.shop || ''
      })
      state.logs = [{ action_name: 'automation_check', status: result.status === 'ok' ? 'ok' : 'blocked', created_at: new Date().toLocaleString('vi-VN'), error_message: result.message || '' }, ...(state.logs || [])]
      toast(result.message || 'Đã chạy kiểm tra luật tự động.')
      renderActiveTab()
    } catch (error) {
      toast(error.message, 'bad')
    }
  }

  window.emergencyStopAdsAutomation = async function() {
    state.settings.emergency_stop = true
    state.settings.automation_enabled = false
    saveSettings()
    try {
      await apiPost('/api/ads/automation/emergency-stop', { settings: state.settings })
      toast('Đã tắt khẩn cấp toàn bộ tự động ADS.', 'bad')
    } catch (error) {
      toast(error.message, 'bad')
    }
    renderActiveTab()
  }

  window.toggleAutomation = function() {
    window.toggleAdsSetting('automation_enabled')
  }

  window.runAdsCheck = function() {
    return window.runAdsAutomationCheck()
  }

  window.emergencyStop = function() {
    return window.emergencyStopAdsAutomation()
  }

  window.confirmAdsAutomationAction = async function(actionId, decision) {
    try {
      const result = await apiPost('/api/ads/automation/confirm-action', { action_id: actionId, decision })
      toast(result.message || 'Đã cập nhật thao tác chờ duyệt.')
      await loadOverview().catch(() => {})
      renderActiveTab()
    } catch (error) {
      toast(error.message, 'bad')
    }
  }

  window.viewAdsLogDetail = function(actionId) {
    const log = (state.logs || []).find(item => Number(item.action_id || item.id || 0) === Number(actionId))
    if (!log) return
    toast(log.user_facing_result || log.error_message || 'Không có ghi chú thêm.')
  }

  window.filterAdsDecision = function(key) {
    state.activeTab = 'products'
    const map = { need_stop: 'stop', need_reduce: 'reduce', missing_cost: 'missing_cost', low_stock: 'low_stock', increase: 'increase', missing_data: 'missing_data' }
    state.filters.status = map[key] || ''
    const select = el('adsStatus')
    if (select) select.value = state.filters.status
    renderActiveTab()
  }

  window.setAdsStatus = function(status) {
    state.filters.status = status
    const select = el('adsStatus')
    if (select) select.value = status
    renderActiveTab()
  }

  window.viewAdsSku = function(sku) {
    const row = rows().find(item => [item.sku_id, item.seller_sku, item.internal_sku].includes(sku)) || rows()[0]
    if (!row) return
    toast(`${row.product_name || sku}: ${problemLabel(row)} - ${actionForRow(row)}`)
  }

  window.openAdsAdjustFromSku = function() {
    state.activeTab = 'adjust'
    renderActiveTab()
  }

  window.renderAdsCampaignOptions = function() {
    const list = el('adsAdjustCampaignList')
    const rows = campaignRows(state.catalog)
    if (rows.length && !rows.some(row => String(row.campaign_id || '') === String(state.selectedCampaignId || ''))) {
      state.selectedCampaignId = String(rows[0].campaign_id || '')
    }
    if (list) list.innerHTML = campaignCards(state.catalog)
    syncAdsAdjustDefaults()
  }

  window.selectAdsCampaign = function(id) {
    state.selectedCampaignId = String(id || '')
    const list = el('adsAdjustCampaignList')
    if (list) list.innerHTML = campaignCards(state.catalog)
    syncAdsAdjustDefaults()
  }

  window.renderAdsActionOptions = function() {
    const platform = el('adsAdjustPlatform')?.value || selectedCapability()?.platform || 'shopee'
    const scope = el('adsAdjustScope')?.value || 'campaign'
    const select = el('adsAdjustAction')
    const options = adsActionOptions(platform, scope)
    if (select) select.innerHTML = options.map(([value, label]) => `<option value="${value}">${esc(label)}</option>`).join('')
    syncAdsAdjustDefaults()
  }

  window.syncAdsAdjustDefaults = function() {
    const action = el('adsAdjustAction')?.value || ''
    const isBudget = action === 'change_budget'
    const isRoas = action === 'change_roas_target'
    const isToggle = action === 'toggle_status'
    if (el('adsAdjustBudgetWrap')) el('adsAdjustBudgetWrap').hidden = !isBudget
    if (el('adsAdjustRoasWrap')) el('adsAdjustRoasWrap').hidden = !isRoas
    if (el('adsAdjustStatusWrap')) el('adsAdjustStatusWrap').hidden = !isToggle
    if (isToggle && el('adsAdjustStatus') && !el('adsAdjustStatus').value) el('adsAdjustStatus').value = '1'
    syncAdsAdjustStatusToggle()
    const row = selectedCampaign()
    if (isBudget && el('adsAdjustBudget') && !el('adsAdjustBudget').value) el('adsAdjustBudget').value = Math.round(Number(row.budget || 0))
    if (isRoas && el('adsAdjustRoas') && !el('adsAdjustRoas').value) el('adsAdjustRoas').value = String(row.roas_target ?? settingValue('good_roas', 5))
    state.preview = null
    const preview = el('adsAdjustPreview')
    if (preview) preview.innerHTML = previewHtml()
  }

  function syncAdsAdjustStatusToggle() {
    const value = el('adsAdjustStatus')?.value === '0' ? '0' : '1'
    const button = el('adsAdjustStatusToggle')
    if (!button) return
    const on = value === '1'
    button.classList.toggle('on', on)
    button.setAttribute('aria-checked', on ? 'true' : 'false')
    const label = button.querySelector('b')
    if (label) label.textContent = on ? 'Bật' : 'Tắt'
  }

  window.toggleAdsAdjustStatus = function() {
    const input = el('adsAdjustStatus')
    if (!input) return
    input.value = input.value === '1' ? '0' : '1'
    syncAdsAdjustStatusToggle()
    const preview = el('adsAdjustPreview')
    if (preview) preview.innerHTML = previewHtml()
  }

  window.loadAdsAdjustCatalog = async function() {
    const shop = el('adsAdjustShop')?.value || selectedCapability()?.shop || ''
    const cap = capabilityRows().find(item => item.shop === shop) || selectedCapability()
    const platform = cap?.platform || el('adsAdjustPlatform')?.value || 'shopee'
    if (el('adsAdjustPlatform')) el('adsAdjustPlatform').value = platform
    try {
      const data = await apiGet(`/api/ads/campaign-guard/campaigns?platform=${encodeURIComponent(platform)}&shop=${encodeURIComponent(shop)}&limit=250`)
      const apiRows = data.rows || []
      const dashboardRows = dashboardCampaignCatalog(platform, shop)
      state.catalog = mergeCampaignCatalog(apiRows, dashboardRows)
      state.selectedCampaignId = String(state.catalog[0]?.campaign_id || '')
      renderAdjust()
    } catch (error) {
      state.catalog = dashboardCampaignCatalog(platform, shop)
      if (!state.catalog.length) toast(error.message, 'bad')
      renderAdjust()
    }
  }

  window.previewAdsAdjustment = async function() {
    const cap = selectedCapability()
    const campaign = selectedCampaign()
    if (!cap || !cap.supports_ads_guard_apply) {
      toast('Gian hàng này chỉ xem dữ liệu, chưa thể áp dụng tự động.', 'bad')
      return
    }
    const bodyData = adjustmentBody(false, cap, campaign)
    try {
      state.preview = await apiPost('/api/ads/campaign-guard/preview', bodyData)
      el('adsAdjustPreview').innerHTML = previewHtml()
      toast(state.preview.can_apply ? 'Đã xem trước thay đổi.' : 'Chưa đủ điều kiện áp dụng.', state.preview.can_apply ? 'ok' : 'bad')
    } catch (error) {
      toast(error.message, 'bad')
    }
  }

  window.applyAdsAdjustment = async function() {
    const cap = selectedCapability()
    const campaign = selectedCampaign()
    if (!state.preview?.can_apply) {
      toast('Cần xem trước thành công trước khi áp dụng.', 'bad')
      return
    }
    if (!el('adsAdjustConfirmCheck')?.checked) {
      toast('Cần đánh dấu đã xem trước thay đổi.', 'bad')
      return
    }
    try {
      const result = await apiPost('/api/ads/campaign-guard/apply', adjustmentBody(true, cap, campaign))
      state.preview = result
      await loadOverview().catch(() => {})
      el('adsAdjustPreview').innerHTML = previewHtml()
      renderLogs()
      toast(result.status === 'ok' && result.applied ? 'Sàn đã xác nhận thay đổi.' : 'Sàn chưa xác nhận thay đổi.', result.status === 'ok' && result.applied ? 'ok' : 'bad')
    } catch (error) {
      toast(error.message, 'bad')
    }
  }

  function adjustmentBody(apply, cap, campaign) {
    const platform = el('adsAdjustPlatform')?.value || cap?.platform || ''
    const scope = el('adsAdjustScope')?.value || 'campaign'
    const action = el('adsAdjustAction')?.value || ''
    const bodyData = {
      platform,
      shop: el('adsAdjustShop')?.value || cap?.shop || '',
      scope,
      route_key: platform === 'lazada' ? (scope === 'adgroup' ? 'lazada_adgroup' : 'lazada_campaign') : 'shopee_manual',
      action,
      entity_id: scope === 'adgroup' ? (campaign.adgroup_id || campaign.campaign_id) : campaign.campaign_id,
      parent_campaign_id: campaign.campaign_id || '',
      confirm_text: apply ? (state.preview?.confirm_phrase || 'TOI_HIEU_DAY_LA_THAY_DOI_ADS_THAT') : ''
    }
    if (action === 'change_budget') bodyData.budget = el('adsAdjustBudget')?.value || ''
    if (action === 'change_roas_target') bodyData.roas_target = el('adsAdjustRoas')?.value || ''
    if (['toggle_status', 'toggle_campaign', 'toggle_adgroup'].includes(action)) bodyData.status_value = el('adsAdjustStatus')?.value || ''
    return bodyData
  }

  window.cancelAdsAdjustment = function() {
    state.preview = null
    const preview = el('adsAdjustPreview')
    if (preview) preview.innerHTML = previewHtml()
  }

  window.runAdsSync = async function(kind = 'ads') {
    try {
      const bodyData = { from: el('filterFrom')?.value || '', to: el('filterTo')?.value || '', performance_date: el('filterTo')?.value || todayText(), platform: state.filters.platform || '', shop: state.filters.shop || '', include_adgroups: true }
      const result = await apiPost('/api/ads/sync-campaigns', bodyData)
      state.lastSync = { ...result, synced_at: new Date().toISOString(), kind }
      await loadDashboard()
      state.activeTab = 'logs'
      renderActiveTab()
      toast('Đã chạy đồng bộ dữ liệu.')
    } catch (error) {
      state.lastSync = { status: 'error', failed_count: 1, synced_at: new Date().toISOString(), message: error.message }
      state.activeTab = 'logs'
      renderActiveTab()
      toast(error.message, 'bad')
    }
  }

  window.syncAdsCampaignSnapshots = function() {
    return window.runAdsSync('ads')
  }

  window.setAdsQuickDateRange = function(preset) {
    const from = el('filterFrom')
    const to = el('filterTo')
    if (!from || !to) return
    if (preset === 'today') {
      from.value = todayText()
      to.value = todayText()
    } else if (preset === 'last7') {
      from.value = todayText(-6)
      to.value = todayText()
    } else {
      from.value = todayText(-29)
      to.value = todayText()
    }
    loadDashboard()
  }

  window.onAdsDateInputChanged = loadDashboard

  async function syncTodaySilently() {
    if (state.autoSyncing) return
    const from = el('filterFrom')?.value || ''
    const to = el('filterTo')?.value || ''
    const today = todayText()
    if (from !== today || to !== today) return
    const key = `shophuyvan_ads_today_sync_${today}`
    const last = Number(localStorage.getItem(key) || 0)
    if (Date.now() - last < 5 * 60 * 1000) return
    state.autoSyncing = true
    try {
      const result = await apiPost('/api/ads/sync-campaigns', { from: today, to: today, performance_date: today, include_adgroups: true })
      state.lastSync = { ...result, synced_at: new Date().toISOString(), kind: 'auto_today' }
      localStorage.setItem(key, String(Date.now()))
      await loadDashboard()
    } catch (error) {
      console.warn('[ADS] auto sync today failed', error)
    } finally {
      state.autoSyncing = false
    }
  }

  function startRealtimeRefresh() {
    if (state.autoRefreshTimer) clearInterval(state.autoRefreshTimer)
    state.autoRefreshTimer = setInterval(() => {
      loadDashboard().catch(() => {})
      syncTodaySilently().catch(() => {})
    }, 60000)
  }

  function initDates() {
    if (!el('filterFrom')?.value) el('filterFrom').value = todayText()
    if (!el('filterTo')?.value) el('filterTo').value = todayText()
  }

  window.openUserHelp = openUserHelp
  window.closeUserHelp = closeUserHelp

  document.addEventListener('keydown', event => {
    if (event.key === 'Escape') closeUserHelp()
  })

  document.addEventListener('DOMContentLoaded', () => {
    loadSettings()
    initDates()
    loadAdsAutomationSettings()
      .catch(() => {})
      .then(() => loadDashboard())
      .then(() => syncTodaySilently())
      .catch(() => {})
    startRealtimeRefresh()
  })

  Object.assign(Ads, {
    renderSync,
    syncLogHtml,
    renderLogs,
    renderSettings,
    renderActiveTab,
    loadOverview,
    loadTrendDaily,
    loadDashboard,
    saveAdsAutomationSettings,
    loadAdsAutomationSettings,
    syncAdsAdjustStatusToggle,
    adjustmentBody,
    syncTodaySilently,
    startRealtimeRefresh,
    initDates
  })
  Object.assign(window, Ads)
  }
})()
