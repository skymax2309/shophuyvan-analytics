(() => {
  const Ads = window.ShvAdsUI = window.ShvAdsUI || {}
  // Overview and product decision rendering. Keep functions on the shared ADS UI object while the old monolith is split.
  with (Ads) {
  function renderFilters() {
    const shops = state.data.ads_shop_status || state.data.shops || []
    const shopOptions = ['<option value="">Tất cả shop</option>']
    for (const shop of shops) {
      const name = shop.shop || shop.shop_name || shop.user_name || shop.api_shop_id || ''
      if (!name) continue
      shopOptions.push(`<option value="${esc(name)}">${esc(name)}</option>`)
    }
    const shopSelect = el('adsShop')
    if (shopSelect) {
      const current = shopSelect.value
      shopSelect.innerHTML = shopOptions.join('')
      shopSelect.value = current
    }
  }

  function renderSummary() {
    const summary = state.data.summary || {}
    const decision = state.data.decision_summary || {}
    const todayTasks = taskCards()
    el('adsTodayWork').innerHTML = todayTasks.length ? todayTasks.map(card => `
      <button class="ads-user-task ${esc(card.key)}" type="button" onclick="filterAdsDecision('${esc(card.key)}')">
        <b>${number(card.count || 0)}</b><strong>${esc(card.label)}</strong><small>${esc(card.description)}</small>
      </button>
    `).join('') : `
      <div class="ads-user-calm-state">
        <b>Chưa có việc cần xử lý</b>
        <span>Dữ liệu hiện tại không có SKU cần giảm, dừng hoặc bổ sung thông tin.</span>
      </div>
    `
    el('adsKpiGrid').innerHTML = [
      ['Chi ADS', money(summary.ads_spend), 'So với doanh thu và lãi', 'watch'],
      ['Doanh thu ADS', money(summary.revenue), 'Ghi nhận từ sàn', 'good'],
      ['ROAS TB', `${number(summary.roas, 2)}×`, `Tốt từ ${number(settingValue('good_roas', 4), 1)}×`, Number(summary.roas || 0) >= Number(settingValue('good_roas', 4)) ? 'good' : 'watch'],
      ['Lãi sau ADS', money(rows().reduce((sum, row) => sum + Number(row.profit_after_ads || 0), 0)), `${number(summary.sku_action_count || decision.sku_action_count || 0)} SKU cần xử lý`, rows().some(row => Number(row.profit_after_ads || 0) < 0) ? 'danger' : 'good']
    ].map(([label, value, sub, tone]) => `
      <article class="ads-user-kpi featured ${esc(tone)}">
        <span>${esc(label)}</span><b class="ads-num">${esc(value)}</b><small>${esc(sub)}</small>
      </article>
    `).join('')
  }

  function classificationRows() {
    const all = rows()
    return [
      ['Hiệu quả', all.filter(row => row.recommendation === 'keep_ads' && Number(row.roas || 0) >= Number(settingValue('good_roas', 5))).length, 'Có thể tăng ngân sách'],
      ['Trung bình', all.filter(row => row.recommendation === 'keep_ads' && Number(row.roas || 0) < Number(settingValue('good_roas', 5))).length, 'Giữ nguyên, theo dõi'],
      ['Không hiệu quả', all.filter(row => row.recommendation === 'need_stop' || row.recommendation === 'need_reduce' || Number(row.profit_after_ads || 0) < 0).length, 'Cần giảm hoặc tạm dừng'],
      ['Thiếu dữ liệu', all.filter(row => row.recommendation === 'insufficient_data' || row.cost_status === 'missing' || row.current_cost === null).length, 'Bổ sung giá vốn/dữ liệu']
    ]
  }

  function classificationTable() {
    return `
      <div class="ads-classification-table">
        ${classificationRows().map(([label, count, action]) => `
          <div><span>${esc(label)}</span><b class="ads-num">${number(count)}</b><em>${esc(action)}</em></div>
        `).join('')}
      </div>
    `
  }


  function trendDays(daily = []) {
    const byDay = new Map()
    for (const item of daily) {
      const key = String(item.day || item.date || '').slice(0, 10)
      if (key) byDay.set(key, item)
    }
    const last = daily[daily.length - 1] || {}
    const lastDay = String(last.day || last.date || '').slice(0, 10)
    const end = parseDateText(lastDay) || parseDateText(el('filterTo')?.value) || new Date()
    return Array.from({ length: 7 }, (_, index) => {
      const day = new Date(end)
      day.setDate(end.getDate() - (6 - index))
      const key = dateText(day)
      const item = byDay.get(key)
      return {
        day: key,
        hasData: Boolean(item),
        ads_spend: item ? Number(item.ads_spend || 0) : 0,
        revenue: item ? Number(item.revenue || item.ads_revenue || 0) : 0
      }
    })
  }

  function automationStatusCard(showActions = true) {
    const last = state.lastRun || {}
    const autoOn = Boolean(state.settings.automation_enabled) && !state.settings.emergency_stop
    return `
      <div class="ads-automation-status-card">
        <span class="ads-user-pill ${autoOn ? 'good' : state.settings.emergency_stop ? 'danger' : 'neutral'}">${autoOn ? 'Đang bật' : state.settings.emergency_stop ? 'Tắt khẩn cấp' : 'Đang tắt'}</span>
        <h3>Tự động ADS</h3>
        <p>${autoOn ? 'Chạy theo khung giờ đã lưu, kiểm tra mỗi 15 phút.' : 'Chưa tự thay đổi ADS.'}</p>
        <dl>
          <div><dt>Lần chạy cuối</dt><dd>${esc(last.created_at || '-')}</dd></div>
          <div><dt>Đã gửi/readback</dt><dd class="ads-num">${number(last.actions_executed || 0)}</dd></div>
          <div><dt>Giữ nguyên/chờ</dt><dd class="ads-num">${number(last.actions_skipped || 0)}</dd></div>
          <div><dt>Lỗi</dt><dd class="ads-num">${number(last.errors || 0)}</dd></div>
        </dl>
        ${showActions ? `<div class="ads-user-row-actions">
          <button type="button" class="ads-user-btn primary" onclick="runAdsAutomationCheck()">Chạy ngay</button>
          <button type="button" class="ads-user-btn danger" onclick="emergencyStopAdsAutomation()">Tắt khẩn cấp</button>
        </div>` : ''}
      </div>
    `
  }

  function renderOverview() {
    const visibleRows = rows()
    const topRows = visibleRows.filter(row => problemTone(row) !== 'good').slice(0, 6)
    const fallbackTopRows = topRows.length ? topRows : visibleRows.slice(0, 6)
    const trend = trendDays(state.trendDaily?.length ? state.trendDaily : (state.data.daily || []))
    const trendDataDays = trend.filter(item => item.hasData).length
    const trendMaxSpend = Math.max(...trend.map(item => Number(item.ads_spend || 0)), 1)
    const promoRows = visibleRows.filter(row => Number(row.current_promotion_price || 0) > 0 || row.promotion_status === 'active')
    const promoMetrics = [
      { label: 'SKU khuyến mãi có ADS', count: promoRows.length, sub: 'Đang có chi phí quảng cáo', always: true },
      { label: 'SKU khuyến mãi lãi thấp', count: promoRows.filter(row => Number(row.profit_after_ads || 0) < 0 || row.recommendation === 'need_reduce').length, sub: 'Cần giảm hoặc dừng ADS' },
      { label: 'SKU sắp hết hàng đang chạy ADS', count: promoRows.filter(row => Number(row.current_stock || 0) <= 20).length, sub: 'Rủi ro hết hàng' },
      { label: 'SKU tồn cao nên đẩy ADS', count: promoRows.filter(row => Number(row.current_stock || 0) >= 500 && Number(row.roas || 0) >= 5).length, sub: 'Còn dư tồn để tăng' }
    ].filter(item => item.always || Number(item.count || 0) > 0)
    const promoSection = promoRows.length ? `
      <section class="ads-user-band ads-secondary-band">
        <div class="ads-user-section-title"><b>Ảnh hưởng khuyến mãi tới ADS</b><span>Chỉ xem khi có SKU đang khuyến mãi</span></div>
        <div class="ads-user-kpi-grid compact">
          ${promoMetrics.map(item => `<article class="ads-user-kpi"><span>${esc(item.label)}</span><b class="ads-num">${number(item.count)}</b><small>${esc(item.sub)}</small></article>`).join('')}
        </div>
      </section>
    ` : ''
    el('adsOverviewTab').innerHTML = `
      <section class="ads-user-kpi-grid" id="adsKpiGrid"></section>
      <section class="ads-user-band">
        <div class="ads-user-section-title"><b>Việc cần làm hôm nay</b><span>${number(rows().length)} SKU trong danh sách</span></div>
        <div class="ads-user-task-grid" id="adsTodayWork"></div>
      </section>
      <section class="ads-overview-split">
        <div class="ads-user-panel">
          <div class="ads-user-section-title"><b>Xu hướng 7 ngày</b><span>${trendDataDays >= 7 ? 'Chi ADS và doanh thu' : `Có dữ liệu ${trendDataDays}/7 ngày`}</span></div>
          <div class="ads-user-trend">
            ${trend.map(item => `
              <div class="${item.hasData ? '' : 'ads-trend-missing'}">
                <span>${esc(item.day.slice(5))}</span>
                <i style="height:${item.hasData ? Math.max(10, Math.round((Number(item.ads_spend || 0) / trendMaxSpend) * 120)) : 6}px"></i>
                <b>${item.hasData ? money(item.ads_spend) : 'Chưa có'}</b>
              </div>
            `).join('')}
          </div>
          ${trendDataDays < 7 ? `<p class="ads-user-note">Hiện mới có ${number(trendDataDays)}/7 ngày dữ liệu ADS trong khoảng đang xem.</p>` : ''}
        </div>
        <div class="ads-user-panel">
          <div class="ads-user-section-title"><b>Top SKU ưu tiên</b><span>Ra quyết định nhanh</span></div>
          <div class="ads-user-priority-list">${fallbackTopRows.map(productMini).join('') || emptyState('Chưa có SKU cần xử lý.', 'loadAdsDashboard()')}</div>
        </div>
      </section>
      ${promoSection}
      <details class="ads-user-band">
        <summary class="ads-user-section-title"><b>Trạng thái shop và tự động</b><span>Mở khi cần kiểm vận hành</span></summary>
        <section class="ads-user-two-col decision">
          <div class="ads-user-panel">
            <div class="ads-user-section-title"><b>Phân loại hiệu quả hôm nay</b><button type="button" class="ads-user-btn ghost" onclick="showAdsUserTab('products')">Xem tất cả</button></div>
            ${classificationTable()}
          </div>
          <div class="ads-user-panel">${automationStatusCard()}</div>
        </section>
      </details>
    `
    renderSummary()
  }

  function productMini(row) {
    return `
      <article class="ads-user-mini-product">
        ${thumb(row)}
        <span><b>${esc(row.product_name || row.sku_id)}</b><small>${esc(row.seller_sku || row.internal_sku || row.sku_id)}</small></span>
        <span class="ads-user-mini-summary">Chi ADS ${money(row.ads_spend || row.spend)} · ROAS ${number(row.roas, 2)}</span>
        <span class="ads-user-mini-metrics ads-num"><small>Chi ADS</small><b>${money(row.ads_spend || row.spend)}</b></span>
        <span class="ads-user-mini-metrics ads-num"><small>Doanh thu</small><b>${money(row.ads_revenue || row.revenue)}</b></span>
        <span class="ads-user-mini-metrics ads-num"><small>ROAS</small><b>${number(row.roas, 2)}</b></span>
        <span class="ads-user-pill ${problemTone(row)}">${esc(problemLabel(row))}</span>
        <div class="ads-user-row-actions compact">${actionButtons(row, true)}</div>
      </article>
    `
  }

  function thumb(row) {
    const src = row.image_url || ''
    return src
      ? `<img class="ads-user-thumb" src="${esc(src)}" alt="">`
      : '<span class="ads-user-thumb empty">ADS</span>'
  }

  function productTable(rowSet = rows(), mode = 'products') {
    const cards = rowSet.map(row => `
      <article class="ads-user-product-card">
        <div class="ads-user-product-head">${thumb(row)}<div><b>${esc(row.product_name || row.sku_id)}</b><span>${esc(row.seller_sku || row.internal_sku || row.sku_id)}</span></div><em class="${problemTone(row)}">${esc(problemLabel(row))}</em></div>
        <div class="ads-user-mobile-metrics">
          <span>Tồn kho<b class="ads-num">${row.current_stock === null || row.current_stock === undefined ? '-' : number(row.current_stock)}</b></span>
          <span>Giá vốn<b class="ads-num">${row.current_cost === null || row.current_cost === undefined ? '-' : money(row.current_cost)}</b></span>
          <span>Chi ADS<b class="ads-num">${money(row.ads_spend || row.spend)}</b></span>
          <span>Doanh thu ADS<b class="ads-num">${money(row.ads_revenue || row.revenue)}</b></span>
          <span>Lãi sau ADS<b class="ads-num ${Number(row.profit_after_ads || 0) < 0 ? 'bad' : 'good'}">${row.profit_after_ads === null || row.profit_after_ads === undefined ? '-' : money(row.profit_after_ads)}</b></span>
          <span>${helpLabel('ROAS', 'roas')}<b class="ads-num">${number(row.roas, 2)}</b></span>
          <span>${helpLabel('ACOS', 'acos')}<b class="ads-num">${number(row.acos, 2)}%</b></span>
        </div>
        <span class="ads-user-pill ${actionTone(row)}">${esc(actionForRow(row))}</span>
        <p>${esc(row.recommendation_reason || 'Cần xem lại hiệu quả trong khoảng ngày đang chọn.')}</p>
        <div class="ads-user-row-actions">${actionButtons(row)}</div>
      </article>
    `).join('')
    const table = `
      <div class="ads-user-table-wrap">
        <table class="ads-user-table">
          <thead><tr>
            <th>Sản phẩm</th><th>SKU</th><th>Shop</th><th class="ads-num">Tồn</th><th class="ads-num">Chi ADS</th><th class="ads-num">${helpLabel('ROAS / ACOS', 'roas')}</th><th>Trạng thái</th><th>Hành động</th>
          </tr></thead>
          <tbody>${rowSet.map(row => `
            <tr class="${rowClass(row)}">
              <td><div class="ads-user-product-cell">${thumb(row)}<b>${esc(row.product_name || row.sku_id)}</b></div></td>
              <td>${esc(row.seller_sku || row.internal_sku || row.sku_id)}</td>
              <td>${esc(row.shop || '-')}</td>
              <td class="ads-num">${row.current_stock === null || row.current_stock === undefined ? '-' : number(row.current_stock)}</td>
              <td class="ads-num">${money(row.ads_spend || row.spend)}</td>
              <td class="ads-num"><div class="ads-metric-pair"><span>ROAS <b>${number(row.roas, 2)}</b></span><span>ACOS <b>${number(row.acos, 2)}%</b></span></div></td>
              <td>
                <div class="ads-product-status-stack">
                  <span class="ads-user-pill ${problemTone(row)}">${esc(problemLabel(row))}</span>
                  <span class="ads-user-pill ${actionTone(row)}">${esc(actionForRow(row))}</span>
                  <p>${esc(row.recommendation_reason || (row.profit_after_ads === null || row.profit_after_ads === undefined ? 'Thiếu lãi sau ADS để chốt quyết định.' : `Lãi sau ADS ${money(row.profit_after_ads)}`))}</p>
                </div>
              </td>
              <td><div class="ads-user-row-actions">${actionButtons(row)}</div></td>
            </tr>
          `).join('')}</tbody>
        </table>
      </div>`
    return rowSet.length
      ? `<div class="ads-user-mobile-list">${cards}</div>${table}`
      : emptyState('Chưa có sản phẩm phù hợp bộ lọc.', 'loadAdsDashboard()')
  }

  function actionButtons(row, compact = false) {
    const sku = esc(row.sku_id || row.seller_sku || row.internal_sku || '')
    const costUrl = `admin-purchase.html?query=${encodeURIComponent(row.internal_sku || row.seller_sku || row.sku_id || '')}`
    const action = actionForRow(row)
    const disabled = action === 'Chưa đủ dữ liệu'
    const actionClass = actionTone(row)
    const actionButton = action === 'Kiểm giá vốn'
      ? `<a class="ads-user-btn watch" href="${esc(costUrl)}">Kiểm giá vốn</a>`
      : `<button type="button" class="ads-user-btn ${esc(actionClass)}" ${disabled ? 'disabled' : ''} onclick="openAdsAdjustFromSku('${sku}')">${esc(action)}</button>`
    return `
      <button type="button" class="ads-user-btn ghost" onclick="viewAdsSku('${sku}')">Xem</button>
      ${compact ? '' : actionButton}
      ${compact ? actionButton : ''}
    `
  }

  function renderProducts() {
    const allRows = state.data.product_performance || []
    const groups = [
      ['stop', 'Cần dừng ADS', allRows.filter(row => row.recommendation === 'need_stop').length],
      ['reduce', 'Cần giảm ADS', allRows.filter(row => row.recommendation === 'need_reduce').length],
      ['increase', 'Nên tăng ADS', allRows.filter(row => row.recommendation === 'keep_ads' && Number(row.roas || 0) >= 5).length],
      ['good', 'Đang hiệu quả', allRows.filter(row => row.recommendation === 'keep_ads').length],
      ['negative', 'Lãi âm', allRows.filter(row => Number(row.profit_after_ads || 0) < 0).length],
      ['missing_cost', 'Thiếu giá vốn', allRows.filter(row => row.cost_status === 'missing' || row.current_cost === null).length],
      ['low_stock', 'Sắp hết hàng', allRows.filter(row => row.recommendation === 'low_stock' || Number(row.current_stock || 0) <= 20).length],
      ['high_stock', 'Tồn nhiều cần đẩy', allRows.filter(row => Number(row.current_stock || 0) >= 500).length],
      ['missing_data', 'Thiếu dữ liệu', allRows.filter(row => row.recommendation === 'insufficient_data').length]
    ]
    const visibleGroups = groups.filter(([, , count]) => Number(count || 0) > 0)
    const groupCards = visibleGroups.map(([key, label, count]) => `<button type="button" onclick="setAdsStatus('${esc(key)}')"><b>${number(count)}</b><span>${esc(label)}</span></button>`).join('')
    el('adsProductsTab').innerHTML = `
      <section class="ads-user-band"><div class="ads-user-section-title"><b>Nhóm cần xử lý</b><span>Bấm để lọc nhanh</span></div>${groupCards ? `<div class="ads-user-group-grid">${groupCards}</div>` : `<div class="ads-user-calm-state"><b>Không có nhóm cần xử lý</b><span>Dữ liệu hiện tại chưa phát sinh việc cần lọc nhanh.</span></div>`}</section>
      <section class="ads-user-panel"><div class="ads-user-section-title"><b>Cần xử lý</b><span>${number(rows().length)} dòng</span></div>${productTable()}</section>
    `
  }

  Object.assign(Ads, {
    renderFilters,
    renderSummary,
    classificationRows,
    classificationTable,
    trendDays,
    automationStatusCard,
    renderOverview,
    productMini,
    thumb,
    productTable,
    actionButtons,
    renderProducts
  })
  Object.assign(window, Ads)
  }
})()
