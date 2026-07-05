(function reportStatusModule() {
  const TYPES = [
    { key: 'income', lane: 'doanh_thu', label: 'Doanh thu' },
    { key: 'expense', lane: 'hoa_don', label: 'Chi phí' },
    { key: 'phi-dau-thau', lane: 'hoa_don', label: 'Quảng cáo' },
    { key: 'orders', lane: 'don_hang', label: 'Đơn hàng' },
  ]

  const DEFAULT_SHOPS = [
    { platform: 'shopee', shop: 'chihuy1984', label: 'chihuy1984' },
    { platform: 'shopee', shop: 'chihuy2309', label: 'chihuy2309' },
    { platform: 'shopee', shop: 'phambich2312', label: 'phambich2312' },
    { platform: 'lazada', shop: 'kinhdoanhonlinegiasoc@gmail.com', label: 'kinhdoanhonlinegiasoc@gmail.com' },
  ]

  let laneState = { platforms: [] }
  let latestRows = []

  function esc(value) {
    return String(value ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;')
  }

  function norm(value) {
    return String(value || '').trim().toLowerCase()
  }

  function platformLabel(platform) {
    const labels = { shopee: 'Shopee', lazada: 'Lazada', tiktok: 'TikTok' }
    return labels[norm(platform)] || String(platform || 'Khác').toUpperCase()
  }

  function currentFilters() {
    return {
      platform: norm(document.getElementById('filterPlatform')?.value || ''),
      shop: String(document.getElementById('filterShop')?.value || '').trim(),
      month: String(document.getElementById('filterMonth')?.value || '').trim(),
      type: String(document.getElementById('filterType')?.value || '').trim(),
    }
  }

  function monthOffset(date, offset) {
    const copy = new Date(date.getFullYear(), date.getMonth() + offset, 1)
    return `${copy.getFullYear()}-${String(copy.getMonth() + 1).padStart(2, '0')}`
  }

  function statusMonths(rows, filters) {
    if (filters.month) return [filters.month]
    const rowMonths = [...new Set(rows.map(row => row.report_month).filter(Boolean))].sort().reverse()
    if (rowMonths.length) return rowMonths.slice(0, 3)
    const now = new Date()
    return [monthOffset(now, 0), monthOffset(now, -1), monthOffset(now, -2)]
  }

  function statusTypes(filters) {
    if (filters.type) return TYPES.filter(item => item.key === filters.type)
    return TYPES
  }

  function addShop(map, shop) {
    const platform = norm(shop.platform)
    const shopName = String(shop.shop || shop.shop_name || '').trim()
    if (!platform || !shopName) return
    const key = `${platform}|${norm(shopName)}`
    if (map.has(key)) return
    map.set(key, {
      platform,
      shop: shopName,
      label: shop.label || shop.shop_display_name || shopName,
      platformLabel: shop.platform_label || platformLabel(platform),
    })
  }

  function collectLaneShops(map) {
    for (const platform of laneState.platforms || []) {
      for (const shop of platform.shops || []) {
        addShop(map, {
          platform: platform.platform || shop.platform,
          platform_label: platform.platform_label || shop.platform_label,
          shop_name: shop.shop_name,
          shop_display_name: shop.shop_display_name,
        })
      }
    }
  }

  function statusShops(rows, filters) {
    const map = new Map()
    collectLaneShops(map)
    rows.forEach(row => addShop(map, {
      platform: row.platform,
      shop: row.shop,
      label: row.shop,
    }))
    if (!map.size) DEFAULT_SHOPS.forEach(shop => addShop(map, shop))

    return [...map.values()]
      .filter(shop => !filters.platform || shop.platform === filters.platform)
      .filter(shop => !filters.shop || norm(shop.shop) === norm(filters.shop))
      .sort((a, b) => `${a.platform}|${a.label}`.localeCompare(`${b.platform}|${b.label}`, 'vi'))
  }

  function rowKey(platform, shop, month, type) {
    return `${norm(platform)}|${norm(shop)}|${month}|${type}`
  }

  function countFiles(rows) {
    const counts = new Map()
    rows.forEach(row => {
      const key = rowKey(row.platform, row.shop, row.report_month, row.report_type)
      counts.set(key, (counts.get(key) || 0) + 1)
    })
    return counts
  }

  function findLane(platform, shopName, laneKey) {
    const platformEntry = (laneState.platforms || []).find(item => norm(item.platform) === norm(platform))
    const shop = (platformEntry?.shops || []).find(item => norm(item.shop_name) === norm(shopName))
    return (shop?.report_lanes || []).find(item => item.report_key === laneKey) || null
  }

  function cellAction(platform, shop, type) {
    const typeInfo = TYPES.find(item => item.key === type)
    const lane = findLane(platform, shop, typeInfo?.lane)
    if (type === 'income' && lane?.lane === 'api') return { target: 'apiPanel', label: 'Tải thẳng' }
    if (lane?.lane === 'browser_helper' || ['shopee', 'lazada', 'tiktok'].includes(norm(platform))) {
      return { target: 'botPanel', label: 'Tạo lệnh bot' }
    }
    return { target: 'uploadPanel', label: 'Nhập file' }
  }

  function renderSummary({ total, seen, months, shops, error }) {
    const mount = document.getElementById('reportStatusSummary')
    if (!mount) return
    const missing = Math.max(0, total - seen)
    mount.innerHTML = `
      <div class="rp-status-stat rp-status-stat--ok">
        <span>Đã thấy</span>
        <strong>${seen.toLocaleString('vi-VN')}/${total.toLocaleString('vi-VN')}</strong>
        <small>ô shop / tháng / loại</small>
      </div>
      <div class="rp-status-stat ${missing ? 'rp-status-stat--warn' : 'rp-status-stat--ok'}">
        <span>Chưa thấy file</span>
        <strong>${missing.toLocaleString('vi-VN')}</strong>
        <small>${missing ? 'bấm vào ô vàng để bổ sung' : 'bộ lọc hiện tại đã đủ file đang theo dõi'}</small>
      </div>
      <div class="rp-status-stat">
        <span>Phạm vi đang xem</span>
        <strong>${shops.length.toLocaleString('vi-VN')} shop</strong>
        <small>${months.map(esc).join(', ') || 'chưa có tháng'}</small>
      </div>
      ${error ? `<div class="rp-status-stat rp-status-stat--danger"><span>Lỗi tải kho</span><strong>Chưa cập nhật</strong><small>${esc(error)}</small></div>` : ''}
    `
  }

  function cellButton({ platform, shop, month, type, count }) {
    const intent = count ? 'filter' : 'complete'
    const typeInfo = TYPES.find(item => item.key === type)
    const action = cellAction(platform, shop, type)
    return `
      <button
        type="button"
        class="report-status-cell ${count ? 'report-status-cell--ok' : 'report-status-cell--missing'}"
        data-report-status-action="${intent}"
        data-platform="${esc(platform)}"
        data-shop="${esc(shop)}"
        data-month="${esc(month)}"
        data-type="${esc(type)}"
      >
        <strong>${count ? 'Đã có' : 'Chưa thấy'}</strong>
        <span>${count ? `${count} file` : action.label}</span>
        <small>${esc(typeInfo?.label || type)}</small>
      </button>
    `
  }

  function renderDesktop({ shops, months, types, counts }) {
    const mount = document.getElementById('reportStatusMatrix')
    if (!mount) return
    if (!shops.length || !months.length || !types.length) {
      mount.innerHTML = '<div class="report-status-empty">Chưa có dữ liệu để đối chiếu.</div>'
      return
    }

    mount.innerHTML = months.map(month => `
      <section class="report-status-month">
        <div class="report-status-month__head">
          <h3>${esc(month)}</h3>
          <span>${shops.length.toLocaleString('vi-VN')} shop · ${types.length.toLocaleString('vi-VN')} loại báo cáo</span>
        </div>
        <div class="report-status-grid" style="--report-status-type-count:${types.length}">
          <div class="report-status-grid__head">Sàn</div>
          <div class="report-status-grid__head">Shop</div>
          ${types.map(type => `<div class="report-status-grid__head">${esc(type.label)}</div>`).join('')}
          ${shops.map(shop => `
            <div class="report-status-platform"><span class="report-status-platform-chip report-status-platform-chip--${esc(shop.platform)}">${esc(shop.platformLabel)}</span></div>
            <div class="report-status-shop"><strong>${esc(shop.label)}</strong><small>${esc(shop.shop)}</small></div>
            ${types.map(type => cellButton({
              platform: shop.platform,
              shop: shop.shop,
              month,
              type: type.key,
              count: counts.get(rowKey(shop.platform, shop.shop, month, type.key)) || 0,
            })).join('')}
          `).join('')}
        </div>
      </section>
    `).join('')
  }

  function renderMobile({ shops, months, types, counts }) {
    const mount = document.getElementById('reportStatusCards')
    if (!mount) return
    if (!shops.length || !months.length || !types.length) {
      mount.innerHTML = '<div class="report-status-empty">Chưa có dữ liệu để đối chiếu.</div>'
      return
    }

    mount.innerHTML = months.flatMap(month => shops.map(shop => `
      <article class="report-status-card">
        <div class="report-status-card__head">
          <span class="report-status-platform-chip report-status-platform-chip--${esc(shop.platform)}">${esc(shop.platformLabel)}</span>
          <div>
            <strong>${esc(shop.label)}</strong>
            <small>${esc(month)}</small>
          </div>
        </div>
        <div class="report-status-card__types">
          ${types.map(type => cellButton({
            platform: shop.platform,
            shop: shop.shop,
            month,
            type: type.key,
            count: counts.get(rowKey(shop.platform, shop.shop, month, type.key)) || 0,
          })).join('')}
        </div>
      </article>
    `)).join('')
  }

  function renderReportStatusFromRows(rows = [], options = {}) {
    latestRows = Array.isArray(rows) ? rows : []
    const filters = currentFilters()
    const months = statusMonths(latestRows, filters)
    const types = statusTypes(filters)
    const shops = statusShops(latestRows, filters)
    const counts = countFiles(latestRows)
    const total = shops.length * months.length * types.length
    let seen = 0
    shops.forEach(shop => {
      months.forEach(month => {
        types.forEach(type => {
          if ((counts.get(rowKey(shop.platform, shop.shop, month, type.key)) || 0) > 0) seen += 1
        })
      })
    })

    renderSummary({ total, seen, months, shops, error: options.error || '' })
    renderDesktop({ shops, months, types, counts })
    renderMobile({ shops, months, types, counts })
  }

  function setValue(id, value) {
    const node = document.getElementById(id)
    if (!node) return
    if (node.tagName === 'SELECT' && value && ![...node.options].some(option => option.value === value)) {
      node.appendChild(new Option(value, value))
    }
    node.value = value
  }

  function openPanel(id) {
    const panel = document.getElementById(id)
    if (!panel) return
    panel.open = true
    panel.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }

  function setMonthControls(prefix, month) {
    const match = String(month || '').match(/^(20\d{2})-(\d{2})$/)
    if (!match) return
    setValue(`${prefix}Year`, match[1])
    setValue(`${prefix}MonthStart`, String(Number(match[2])))
    setValue(`${prefix}MonthEnd`, String(Number(match[2])))
    const monthRadio = document.querySelector(`input[name="${prefix}TimeMode"][value="month"]`)
    if (monthRadio) monthRadio.checked = true
    const handler = window[`on${prefix.charAt(0).toUpperCase()}${prefix.slice(1)}TimeModeChange`]
    if (typeof handler === 'function') handler()
  }

  function checkShop(selector, shop) {
    const wanted = norm(shop)
    window.setTimeout(() => {
      document.querySelectorAll(selector).forEach(input => {
        const label = input.closest('label')?.textContent || ''
        input.checked = norm(input.value) === wanted || norm(label).includes(wanted)
      })
    }, 180)
  }

  function applyHistoryFilter(data) {
    setValue('filterPlatform', data.platform)
    if (typeof refreshHistoryShopSelect === 'function') refreshHistoryShopSelect()
    setValue('filterShop', data.shop)
    setValue('filterMonth', data.month)
    setValue('filterType', data.type)
    if (typeof setActivePlatformButtons === 'function') setActivePlatformButtons('history', data.platform || 'all')
    if (typeof loadHistory === 'function') loadHistory()
    document.getElementById('historyList')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }

  function routeMissingCell(data) {
    const action = cellAction(data.platform, data.shop, data.type)
    const laneTask = (TYPES.find(item => item.key === data.type) || TYPES[0]).lane
    if (action.target === 'apiPanel') {
      if (typeof setApiPlatform === 'function') setApiPlatform(data.platform)
      setValue('apiTaskType', laneTask)
      if (typeof onApiTaskChange === 'function') onApiTaskChange()
      setMonthControls('api', data.month)
      checkShop('#apiShopCheckboxes input[type="checkbox"]', data.shop)
      openPanel('apiPanel')
      return
    }
    if (action.target === 'botPanel') {
      if (typeof setBotPlatform === 'function') setBotPlatform(data.platform)
      setValue('botTaskType', laneTask)
      if (typeof onBotPlatformChange === 'function') onBotPlatformChange()
      setMonthControls('bot', data.month)
      checkShop('#botShopCheckboxes input[type="checkbox"]', data.shop)
      openPanel('botPanel')
      return
    }
    if (typeof setUploadPlatform === 'function') setUploadPlatform(data.platform)
    setValue('selType', data.type)
    setValue('inpShop', data.shop)
    openPanel('uploadPanel')
  }

  document.addEventListener('click', event => {
    const button = event.target.closest('[data-report-status-action]')
    if (!button) return
    const data = {
      platform: button.dataset.platform || '',
      shop: button.dataset.shop || '',
      month: button.dataset.month || '',
      type: button.dataset.type || '',
    }
    if (button.dataset.reportStatusAction === 'filter') {
      applyHistoryFilter(data)
      return
    }
    routeMissingCell(data)
  })

  window.addEventListener('report-lanes-loaded', event => {
    laneState = event.detail || { platforms: [] }
    renderReportStatusFromRows(latestRows)
  })

  window.renderReportStatusFromRows = renderReportStatusFromRows
  renderReportStatusFromRows([])
})()
