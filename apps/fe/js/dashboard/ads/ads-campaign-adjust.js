(() => {
  const Ads = window.ShvAdsUI = window.ShvAdsUI || {}
  // Campaign catalog, preview, and write confirmation helpers. Keep functions on the shared ADS UI object while the old monolith is split.
  with (Ads) {
  function campaignOptions(catalog = []) {
    const q = (el('adsCampaignSearch')?.value || '').toLowerCase()
    const rows = catalog.filter(row => !q || [row.campaign_name, row.campaign_id, row.adgroup_name, row.adgroup_id].join(' ').toLowerCase().includes(q))
    return rows.map(row => `<option value="${esc(row.campaign_id)}" data-adgroup="${esc(row.adgroup_id || '')}">${esc(row.campaign_name || row.campaign_id)} - ${money(row.budget || 0)} - ROAS ${number(row.roas, 2)}</option>`).join('')
  }

  function campaignRows(catalog = []) {
    const q = (el('adsCampaignSearch')?.value || '').toLowerCase()
    return catalog
      .filter(row => !q || [row.campaign_name, row.campaign_id, row.adgroup_name, row.adgroup_id, row.product_name, row.product_sku].join(' ').toLowerCase().includes(q))
      .sort((a, b) => {
        const runningA = Number(a.spend || 0) > 0 || ['ongoing', 'running', 'active', 'danger', 'good', 'watch'].includes(String(a.status || '').toLowerCase())
        const runningB = Number(b.spend || 0) > 0 || ['ongoing', 'running', 'active', 'danger', 'good', 'watch'].includes(String(b.status || '').toLowerCase())
        if (runningA !== runningB) return runningA ? -1 : 1
        const noAdsA = String(a.status || '').toLowerCase() === 'no_ads'
        const noAdsB = String(b.status || '').toLowerCase() === 'no_ads'
        if (noAdsA !== noAdsB) return noAdsA ? 1 : -1
        return Number(b.spend || 0) - Number(a.spend || 0)
      })
  }

  function dashboardCampaignCatalog(platform = '', shop = '') {
    return (state.data.product_performance || [])
      .filter(row => (!platform || row.platform === platform) && (!shop || row.shop === shop))
      .map(row => ({
        platform: row.platform,
        shop: row.shop,
        campaign_id: row.campaign_id || row.sku,
        campaign_name: row.campaign_name || row.product_name,
        product_name: row.product_name,
        product_sku: row.internal_sku || row.product_sku || row.sku,
        image_url: row.image_url,
        spend: row.ads_spend,
        revenue: row.revenue,
        budget: row.budget || 0,
        roas: row.roas,
        status: row.status,
        recommendation: row.recommendation,
        product_status: row.product_status,
        current_cost: row.current_cost,
        available_stock: row.available_stock
      }))
      .filter(row => row.campaign_id)
      .sort((a, b) => Number(b.spend || 0) - Number(a.spend || 0))
  }

  function mergeCampaignCatalog(apiRows = [], dashboardRows = []) {
    const dashboardById = new Map(dashboardRows.map(row => [String(row.campaign_id || ''), row]))
    const merged = apiRows.map(row => {
      const core = dashboardById.get(String(row.campaign_id || '')) || {}
      return {
        ...row,
        product_name: core.product_name || row.product_name || row.campaign_name,
        product_sku: core.product_sku || row.product_sku || row.internal_sku || row.seller_sku,
        image_url: core.image_url || row.image_url || row.product_image_url,
        spend: core.spend ?? row.spend,
        revenue: core.revenue ?? row.revenue,
        roas: core.roas ?? row.roas,
        status: core.status || row.status,
        recommendation: core.recommendation || row.recommendation || campaignRecommendation(row),
        current_cost: core.current_cost ?? row.current_cost,
        available_stock: core.available_stock ?? row.available_stock,
        shop: core.shop || row.shop,
        platform: core.platform || row.platform
      }
    })
    const seen = new Set(merged.map(row => String(row.campaign_id || '')))
    for (const row of dashboardRows) {
      const id = String(row.campaign_id || '')
      if (id && !seen.has(id)) merged.push(row)
    }
    return merged
  }

  function campaignRecommendation(row = {}) {
    const label = String(row.recommendation_label || row.status || '').toLowerCase()
    if (label.includes('giảm') || label.includes('roas thấp')) return 'need_reduce'
    if (label.includes('dừng') || label.includes('tạm dừng') || label.includes('không hiệu quả')) return 'need_stop'
    if (label.includes('giữ') || label.includes('hiệu quả')) return 'keep_ads'
    if (row.current_cost === null || row.current_cost === undefined) return 'missing_cost'
    if (Number(row.available_stock ?? row.current_stock ?? 0) <= 20) return 'low_stock'
    if (Number(row.spend || 0) > 0 && Number(row.revenue || 0) <= 0) return 'need_reduce'
    return 'insufficient_data'
  }

  function campaignDecisionRow(row = {}) {
    return {
      ...row,
      ads_spend: row.ads_spend ?? row.spend,
      ads_revenue: row.ads_revenue ?? row.revenue,
      current_stock: row.available_stock ?? row.current_stock,
      recommendation: row.recommendation || campaignRecommendation(row)
    }
  }

  function campaignCards(catalog = []) {
    const rows = campaignRows(catalog)
    if (!rows.length) return '<p class="ads-user-empty">Chưa có chiến dịch phù hợp bộ lọc.</p>'
    return rows.map(row => {
      const id = String(row.campaign_id || '')
      const active = id && id === String(state.selectedCampaignId || '')
      const productName = row.product_name || row.campaign_name || row.campaign_id || 'Chiến dịch chưa đặt tên'
      const sku = row.product_sku || row.internal_sku || row.seller_sku || ''
      const stock = row.available_stock ?? row.current_stock
      const cost = row.current_cost === null || row.current_cost === undefined ? 'Chưa có' : money(row.current_cost)
      const decision = campaignDecisionRow(row)
      return `
        <button type="button" class="ads-user-campaign-card ${active ? 'active' : ''}" onclick="selectAdsCampaign('${esc(id)}')">
          ${campaignThumb(row)}
          <span class="ads-user-campaign-main">
            <b>${esc(productName)}</b>
            <small>${esc([sku, row.shop, id ? `Mã ADS ${id}` : ''].filter(Boolean).join(' · '))}</small>
          </span>
          <span class="ads-user-campaign-metrics">
            <span><b class="ads-num">${money(row.spend || 0)}</b><small>Chi tiêu hôm nay</small></span>
            <span><b class="ads-num">${money(row.revenue || 0)}</b><small>Doanh thu</small></span>
            <span><b class="ads-num">${number(row.roas, 2)}</b><small>ROAS</small></span>
            <span><b class="ads-num">${cost}</b><small>Giá vốn</small></span>
            <span><b class="ads-num">${stock === null || stock === undefined ? '-' : number(stock)}</b><small>Tồn kho</small></span>
          </span>
          <em class="${problemTone(decision)}">${esc(problemLabel(decision))}</em>
        </button>
      `
    }).join('')
  }

  function campaignThumb(row) {
    const src = row.image_url || row.product_image_url || ''
    return src
      ? `<img class="ads-user-campaign-thumb" src="${esc(src)}" alt="">`
      : '<span class="ads-user-campaign-thumb empty">ADS</span>'
  }

  function previewHtml() {
    const preview = state.preview
    if (!preview) return '<p class="ads-user-empty">Chọn chiến dịch và bấm xem trước để kiểm tra thay đổi.</p>'
    const ok = preview.status === 'ok'
    return `
      <div class="ads-user-preview-box ${ok ? 'ok' : 'warn'}">
        <p>${esc(ok ? 'Đã xem trước. Có thể áp dụng sau khi đánh dấu xác nhận.' : 'Chưa đủ điều kiện áp dụng thay đổi này.')}</p>
        <dl>
          <div><dt>Nội dung</dt><dd>${esc(actionLabel(el('adsAdjustAction')?.value || preview.action))}</dd></div>
          <div><dt>Hiện tại</dt><dd>${esc(currentCampaignLabel())}</dd></div>
          <div><dt>Sau khi áp dụng</dt><dd>${esc(nextCampaignLabel())}</dd></div>
          <div><dt>Thay đổi</dt><dd>${esc(changeLabel())}</dd></div>
          <div><dt>Cảnh báo</dt><dd>${esc(preview.can_apply ? 'Chỉ áp dụng khi đã kiểm đúng gian hàng và chiến dịch.' : 'Chưa đủ điều kiện áp dụng.')}</dd></div>
        </dl>
      </div>
    `
  }

  function actionLabel(action) {
    const labels = {
      pause: 'Tạm dừng chiến dịch',
      resume: 'Bật lại chiến dịch',
      stop: 'Tắt ADS',
      change_budget: 'Điều chỉnh ngân sách',
      change_roas_target: 'Đổi ROAS toàn chiến dịch',
      increase_budget: 'Tăng ngân sách',
      decrease_budget: 'Giảm ngân sách',
      automation_run_summary: 'Tổng kết tự động',
      automation_cron_summary: 'Tổng kết tự động',
      automation_check: 'Chạy kiểm tra',
      toggle_status: 'Bật/Tắt ADS',
      keyword_update: 'Điều chỉnh từ khóa'
    }
    return labels[action] || 'Điều chỉnh ADS'
  }

  function selectedCampaign() {
    const id = String(state.selectedCampaignId || '')
    return (state.catalog || []).find(row => String(row.campaign_id || '') === id) || {}
  }

  function currentCampaignLabel() {
    const row = selectedCampaign()
    const decision = campaignDecisionRow(row)
    return `${row.campaign_name || row.campaign_id || '-'} · ${money(row.budget || 0)} · ${problemLabel(decision)}`
  }

  function nextCampaignLabel() {
    const action = el('adsAdjustAction')?.value || ''
    if (action === 'change_budget') return `Ngân sách ngày ${money(el('adsAdjustBudget')?.value || 0)}`
    if (action === 'change_roas_target') return `ROAS mục tiêu toàn chiến dịch ${number(el('adsAdjustRoas')?.value || 0, 1)}`
    if (action === 'toggle_status') return el('adsAdjustStatus')?.value === '1' ? 'Bật' : 'Tắt'
    return actionLabel(action)
  }

  function changeLabel() {
    const row = selectedCampaign()
    const action = el('adsAdjustAction')?.value || ''
    if (action === 'change_budget') {
      const next = Number(el('adsAdjustBudget')?.value || 0)
      const current = Number(row.budget || 0)
      return `${money(current)} -> ${money(next)}`
    }
    return nextCampaignLabel()
  }

  Object.assign(Ads, {
    campaignOptions,
    campaignRows,
    dashboardCampaignCatalog,
    mergeCampaignCatalog,
    campaignRecommendation,
    campaignDecisionRow,
    campaignCards,
    campaignThumb,
    previewHtml,
    actionLabel,
    selectedCampaign,
    currentCampaignLabel,
    nextCampaignLabel,
    changeLabel
  })
  Object.assign(window, Ads)
  }
})()
