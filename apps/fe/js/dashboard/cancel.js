const returnLedgerState = {
  loading: false,
  syncing: false
}

function returnFetchJson(url, fallback, options) {
  if (typeof window.shvSafeFetchJson === "function") {
    return window.shvSafeFetchJson(url, fallback, options)
  }
  return fetch(url).then((response) => response.json()).catch(() => fallback)
}

function returnFetchFailed(value) {
  return typeof window.shvIsFetchFallback === "function" && window.shvIsFetchFallback(value)
}

function returnEscape(value) {
  return String(value ?? '').replace(/[&<>"']/g, ch => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#039;'
  })[ch])
}

function returnMoney(value) {
  return Number(value || 0).toLocaleString('vi-VN') + 'đ'
}

function returnShort(value) {
  const n = Number(value || 0)
  if (Math.abs(n) >= 1e9) return (n / 1e9).toFixed(1) + ' tỷ'
  if (Math.abs(n) >= 1e6) return (n / 1e6).toFixed(1) + ' tr'
  if (Math.abs(n) >= 1e3) return (n / 1e3).toFixed(0) + 'k'
  return n.toLocaleString('vi-VN')
}

function returnPlatformLabel(value) {
  const key = String(value || '').toLowerCase()
  if (key === 'shopee') return 'Shopee'
  if (key === 'lazada') return 'Lazada'
  if (key === 'tiktok') return 'TikTok'
  return value || 'Chưa rõ'
}

function returnCancelReasonLabel(row = {}) {
  return String(row.cancel_reason_vi || row.cancel_reason_label || row.cancel_reason || 'Không rõ lý do')
}

function returnStatusLabel(value) {
  const key = String(value || '').toLowerCase()
  if (['closed', 'done', 'completed', 'finance_closed'].includes(key)) return 'Đã chốt'
  if (['open', 'pending', 'processing'].includes(key)) return 'Đang xử lý'
  if (['dispute', 'disputed'].includes(key)) return 'Đang tranh chấp'
  if (['cancelled', 'canceled'].includes(key)) return 'Đã hủy'
  return value ? 'Cần kiểm tra' : 'Đang xử lý'
}

function returnKindLabel(value) {
  const key = String(value || '').toLowerCase()
  if (key.includes('refund')) return 'Hoàn tiền'
  if (key.includes('return')) return 'Hoàn trả'
  if (key.includes('cancel')) return 'Hủy đơn'
  return 'Hoàn trả'
}

function returnUserMessage(value) {
  const text = String(value || '')
  if (/Failed to fetch|NetworkError|Load failed|timeout|HTTP 5/i.test(text)) return 'Kết nối dữ liệu hoàn trả chưa sẵn sàng. Vui lòng thử lại.'
  if (/permission|unauthorized|forbidden|scope|401|403/i.test(text)) return 'Shop chưa đủ quyền đồng bộ hoàn trả.'
  return 'Chưa xử lý được dữ liệu hoàn trả. Vui lòng thử lại.'
}

function setReturnLedgerStatus(message, tone = '') {
  const el = document.getElementById('returnLedgerStatus')
  if (!el) return
  el.textContent = message
  el.className = `return-ledger-status ${tone}`.trim()
}

function getSingleFilterShop() {
  const shop = String(document.getElementById('filterShop')?.value || '').trim()
  return shop && !shop.includes(',') ? shop : ''
}

function buildReturnLedgerUrl() {
  const params = new URLSearchParams((getFilterParams() || '').replace(/^\?/, ''))
  params.set('limit', '12')
  return `${API}/api/returns/ledger?${params.toString()}`
}

function renderReturnLedger(data) {
  const summary = data.summary || {}
  const grid = document.getElementById('returnLedgerSummary')
  const recent = document.getElementById('returnLedgerRecent')
  if (grid) {
    const cards = [
      ['Dòng hoàn trả', Number(summary.ledger_rows || 0).toLocaleString('vi-VN'), 'Từ dữ liệu hoàn trả đã chuẩn hóa'],
      ['Đơn ảnh hưởng', Number(summary.affected_orders || 0).toLocaleString('vi-VN'), `${Number(summary.closed_orders || 0).toLocaleString('vi-VN')} đơn đã chốt tài chính`],
      ['Hoàn đã trừ', returnShort(summary.effective_refund_amount), 'Chỉ tính đơn đã đóng tài chính'],
      ['Đang mở / tranh chấp', `${Number(summary.open_rows || 0)} / ${Number(summary.dispute_rows || 0)}`, 'Chưa trừ vào lãi ròng']
    ]
    grid.innerHTML = cards.map(([label, value, sub]) => `
      <div class="return-ledger-card">
        <span>${returnEscape(label)}</span>
        <strong>${returnEscape(value)}</strong>
        <small>${returnEscape(sub)}</small>
      </div>
    `).join('')
  }
  if (recent) {
    const rows = data.recent || []
    if (!rows.length) {
      recent.innerHTML = '<div class="return-ledger-status">Chưa có dòng hoàn trả trong bộ lọc hiện tại.</div>'
    } else {
      recent.innerHTML = rows.map(row => `
        <div class="return-ledger-row">
          <div>
            <b>${returnEscape(returnPlatformLabel(row.platform))} · ${returnEscape(row.shop || 'Chưa rõ shop')}</b>
            <small>Đơn ${returnEscape(row.order_id || '-')} · Mã hoàn ${returnEscape(row.reverse_id || '-')}</small>
          </div>
          <div>
            <span>${returnEscape(returnStatusLabel(row.normalized_status))} · ${returnEscape(returnKindLabel(row.ledger_kind))}</span>
            <small>${returnEscape(row.reverse_status || row.line_status || 'Chưa rõ trạng thái')}</small>
          </div>
          <div>
            <span>${returnMoney(row.effective_refund_amount || 0)}</span>
            <small>Hoàn gốc ${returnMoney(row.refund_amount || 0)}</small>
          </div>
          <div>
            <span>${returnEscape(row.reason_text || row.reason_code || 'Chưa rõ lý do')}</span>
            <small>${returnEscape(row.is_finance_closed ? 'Đã đóng tài chính' : 'Chưa đóng tài chính')}</small>
          </div>
        </div>
      `).join('')
    }
  }
}

async function loadReturnLedger(options = {}) {
  if (returnLedgerState.loading) return
  returnLedgerState.loading = true
  if (!options.silent) setReturnLedgerStatus('Đang tải danh sách hoàn trả...')
  try {
    const res = await fetch(buildReturnLedgerUrl())
    const data = await res.json().catch(() => ({}))
    if (!res.ok || data.error) throw new Error(data.message || data.error || `HTTP ${res.status}`)
    renderReturnLedger(data)
    const s = data.summary || {}
    setReturnLedgerStatus(`Danh sách hoàn trả: ${Number(s.ledger_rows || 0).toLocaleString('vi-VN')} dòng, ${Number(s.closed_orders || 0).toLocaleString('vi-VN')} đơn đã chốt, hoàn đã trừ ${returnMoney(s.effective_refund_amount || 0)}.`, 'ok')
  } catch (error) {
    setReturnLedgerStatus(`Không tải được danh sách hoàn trả: ${returnUserMessage(error?.message)}`, 'error')
  } finally {
    returnLedgerState.loading = false
  }
}

async function syncReturnLedger(platform) {
  if (returnLedgerState.syncing) return
  const key = String(platform || '').toLowerCase()
  const isShopee = key === 'shopee'
  const btn = document.getElementById(isShopee ? 'syncShopeeReturnsBtn' : 'syncLazadaReturnsBtn')
  const oldText = btn?.textContent || ''
  returnLedgerState.syncing = true
  if (btn) {
    btn.disabled = true
    btn.textContent = isShopee ? 'Đang đồng bộ Shopee...' : 'Đang đồng bộ Lazada...'
  }
  try {
    const shop = getSingleFilterShop()
    // Dùng cửa sổ an toàn để không vượt giới hạn đồng bộ của từng sàn.
    const body = isShopee
      ? { hours: 24, page_size: 100, max_pages: 6, include_detail: true }
      : { days: 30, page_size: 80, max_pages: 4, include_detail: true, include_history: true }
    if (shop) body.shop = shop
    const endpoint = isShopee ? '/api/returns/shopee/sync' : '/api/returns/lazada/sync'
    setReturnLedgerStatus(isShopee ? 'Đang đồng bộ hoàn trả Shopee...' : 'Đang đồng bộ hoàn trả Lazada...')
    const res = await fetch(API + endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok || data.error) throw new Error(data.message || data.error || `HTTP ${res.status}`)
    const warningCount = Array.isArray(data.warnings) ? data.warnings.length : 0
    setReturnLedgerStatus(`${returnPlatformLabel(key)} đã đồng bộ: lấy ${Number(data.fetched_returns || 0)} dòng, lưu ${Number(data.ledger_saved || 0)} dòng hoàn trả, hoàn đã chốt ${returnMoney(data.refund_amount || 0)}${warningCount ? `, ${warningCount} cảnh báo` : ''}.`, warningCount ? '' : 'ok')
    await loadReturnLedger({ silent: true })
    if (typeof loadDashboard === 'function') await loadDashboard()
    if (typeof loadOrderAnalytics === 'function') loadOrderAnalytics()
  } catch (error) {
    setReturnLedgerStatus(`Đồng bộ ${returnPlatformLabel(key)} lỗi: ${returnUserMessage(error?.message)}`, 'error')
  } finally {
    returnLedgerState.syncing = false
    if (btn) {
      btn.disabled = false
      btn.textContent = oldText
    }
  }
}

function renderFeeTable(platform, d, total) {
  const cfg = {
    tiktok:  { tone: "neutral", failed_count: d.tiktok_failed_delivery_count  || 0, failed_fee: d.tiktok_failed_delivery_fee  || 0, free_count: d.tiktok_free_cancel_count  || 0, return_count: d.tiktok_return_count  || 0, return_fee: (d.tiktok_return_count  || 0) * 4620, total_fee: d.total_tiktok_cancel_fee  || 0 },
    shopee:  { tone: "orange", failed_count: d.shopee_failed_delivery_count  || 0, failed_fee: d.shopee_failed_delivery_fee  || 0, free_count: d.shopee_free_cancel_count  || 0, return_count: d.shopee_return_count  || 0, return_fee: d.shopee_return_fee  || 0, total_fee: d.total_shopee_cancel_fee  || 0 },
    lazada:  { tone: "blue", failed_count: d.lazada_failed_delivery_count  || 0, failed_fee: d.lazada_failed_delivery_fee  || 0, free_count: d.lazada_free_cancel_count  || 0, return_count: d.lazada_return_count  || 0, return_fee: d.lazada_return_fee  || 0, total_fee: d.total_lazada_cancel_fee  || 0 },
  }
  const c = cfg[platform]
  const name = platform.charAt(0).toUpperCase() + platform.slice(1)
  return `
    <div class="return-fee-title">
      <span>Chi tiết phí bị trừ</span>
      <em class="return-fee-platform ${returnEscape(c.tone)}">${returnEscape(name)}</em>
    </div>
    <div class="return-fee-table">
      <div class="return-fee-head">
        <span>Loại đơn</span><span>Số đơn</span><span>Tỉ lệ</span><span>Phí bị trừ</span>
      </div>
      <div class="return-fee-row">
        <div>
          <div class="return-fee-label success">Hủy không mất phí</div>
          <div class="return-fee-note">Khách hủy sớm / hết hàng / tự động hủy</div>
        </div>
        <div>${c.free_count}</div>
        <div>${pct(c.free_count, total)}</div>
        <div class="success">0 đ</div>
      </div>
      <div class="return-fee-row">
        <div>
          <div class="return-fee-label warning">Giao hàng thất bại</div>
          <div class="return-fee-note">Đơn giao không thành công, phát sinh phí hoàn</div>
        </div>
        <div>${c.failed_count}</div>
        <div>${pct(c.failed_count, total)}</div>
        <div class="warning">${fmt(c.failed_fee)}</div>
      </div>
      <div class="return-fee-row">
        <div>
          <div class="return-fee-label danger">Trả hàng / hoàn tiền</div>
          <div class="return-fee-note">Khách trả hàng, sàn ghi nhận phí xử lý</div>
        </div>
        <div>${c.return_count}</div>
        <div>${pct(c.return_count, total)}</div>
        <div class="danger">${fmt(c.return_fee)}</div>
      </div>
      <div class="return-fee-row total">
        <div>Tổng phí ${name} bị trừ</div>
        <div>${c.failed_count + c.return_count}</div>
        <div>${pct(c.failed_count + c.return_count, total)}</div>
        <div class="danger">${fmt(c.total_fee)}</div>
      </div>
    </div>`
}

async function loadCancel() {
  const qs = getFilterParams()
  const [dash, stats] = await Promise.all([
    returnFetchJson(API + "/api/dashboard"    + qs, {}),
    returnFetchJson(API + "/api/cancel-stats" + qs, []),
  ])
  if (returnFetchFailed(dash) || returnFetchFailed(stats)) {
    const statsEl = document.getElementById("cancelStats")
    if (statsEl) {
      statsEl.innerHTML = '<div class="profit-table-state is-error">Không tải được dữ liệu, vui lòng thử lại.</div>'
    }
    await loadReturnLedger({ silent: true })
    return
  }

  const total      = dash.total_all_orders || 1
  const statsRows = Array.isArray(stats) ? stats : []
  const cancelRows = statsRows.filter(r => r.order_type === "cancel")
  const returnRows = statsRows.filter(r => r.order_type === "return")
  const totalCancel = cancelRows.reduce((s, r) => s + r.total_orders, 0)
  const totalReturn = returnRows.reduce((s, r) => s + r.total_orders, 0)

  const byPlatform = {}
  statsRows.forEach(r => {
    if (!byPlatform[r.platform]) byPlatform[r.platform] = { cancel: 0, return: 0 }
    if (r.order_type === "cancel") byPlatform[r.platform].cancel += r.total_orders
    if (r.order_type === "return") byPlatform[r.platform].return += r.total_orders
  })

  const plts = Object.keys(byPlatform)
  makeChart("chartCancel", "bar", plts, [
    {
      label: "Đơn hủy",
      data: plts.map(p => byPlatform[p].cancel),
      backgroundColor: "#ef444480", borderColor: "#ef4444", borderWidth: 2, borderRadius: 6,
    },
    {
      label: "Đơn hoàn",
      data: plts.map(p => byPlatform[p].return),
      backgroundColor: "#f59e0b80", borderColor: "#f59e0b", borderWidth: 2, borderRadius: 6,
    }
  ], {
    legend: true,
    extra: { plugins: { legend: { display: true } }, scales: { y: { ticks: { stepSize: 1 } } } }
  })

  document.getElementById("cancelStats").innerHTML = `
    <div class="profit-cancel-stats-body">
      <div class="profit-cancel-stats-title">📊 Thống kê hủy / hoàn</div>
      <div class="stat-row">
        <div>
          <div class="profit-cancel-label">Tổng đơn hủy</div>
          <div class="stat-bar" style="width:${Math.min(100, totalCancel / total * 100 * 5)}%;background:linear-gradient(90deg,#ef4444,#fca5a5)"></div>
        </div>
        <div class="profit-cancel-value is-danger">${totalCancel} đơn (${pct(totalCancel, total)})</div>
      </div>
      <div class="stat-row">
        <div>
          <div class="profit-cancel-label">Tổng đơn hoàn</div>
          <div class="stat-bar" style="width:${Math.min(100, totalReturn / total * 100 * 5)}%;background:linear-gradient(90deg,#f59e0b,#fde68a)"></div>
        </div>
        <div class="profit-cancel-value is-warning">${totalReturn} đơn (${pct(totalReturn, total)})</div>
      </div>
      <div class="stat-row">
        <div class="profit-cancel-label">💸 Tổng phí bị trừ (hủy + hoàn)</div>
        <div class="profit-cancel-value is-danger">${fmt(dash.total_return_fee)}</div>
      </div>
      <div class="stat-row">
        <div>
          <div class="profit-cancel-label">Hoàn tiền đã chốt</div>
          <div class="profit-cancel-subtext">Từ dữ liệu hoàn trả đã chuẩn hóa, chỉ trừ khi đã đóng tài chính</div>
        </div>
        <div class="profit-cancel-value is-success">${fmt(dash.total_return_refund)}</div>
      </div>
      ${renderFeeTable('tiktok', dash, total)}
      ${renderFeeTable('shopee', dash, total)}
      ${renderFeeTable('lazada', dash, total)}
      <div class="profit-cancel-reason-title">Lý do hủy phổ biến</div>
      ${cancelRows.slice(0, 5).map(r => {
        const reasonLabel = returnCancelReasonLabel(r)
        const shortReason = reasonLabel.substring(0, 40) + (reasonLabel.length > 40 ? "..." : "")
        return `
        <div class="stat-row">
          <div class="profit-cancel-reason" title="${returnEscape(reasonLabel)}">
            <span class="badge badge-${r.platform}" style="margin-right:4px">${returnEscape(r.platform)}</span>
            ${returnEscape(shortReason)}
          </div>
          <div class="profit-cancel-value">${r.total_orders} đơn</div>
        </div>`
      }).join("")}
    </div>`
  await loadReturnLedger({ silent: true })
}
