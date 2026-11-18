const orderAnalyticsState = {
  data: null,
  rows: [],
  selectedOrderSn: "",
  loading: false
}

function oaEl(id) {
  return document.getElementById(id)
}

function oaEscape(value) {
  return String(value ?? "").replace(/[&<>"']/g, ch => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    "\"": "&quot;",
    "'": "&#039;"
  })[ch])
}

function oaNum(value) {
  const n = Number(value)
  return Number.isFinite(n) ? n : 0
}

function oaHasNum(value) {
  return value !== null && value !== undefined && value !== "" && Number.isFinite(Number(value))
}

function oaMoney(value) {
  if (!oaHasNum(value)) return "Chưa có"
  return oaNum(value).toLocaleString("vi-VN") + "đ"
}

function oaShort(value) {
  if (!oaHasNum(value)) return "Chưa có"
  const n = oaNum(value)
  if (Math.abs(n) >= 1e9) return (n / 1e9).toFixed(1) + " tỷ"
  if (Math.abs(n) >= 1e6) return (n / 1e6).toFixed(1) + " tr"
  if (Math.abs(n) >= 1e3) return (n / 1e3).toFixed(0) + "k"
  return n.toLocaleString("vi-VN")
}

function oaPct(value) {
  return oaHasNum(value) ? `${oaNum(value).toFixed(1)}%` : "Chưa có"
}

function oaSourceLabel(source) {
  if (source === "shopee.payment.get_income_detail") return "Thu nhập Shopee"
  if (source === "shopee.payment.get_escrow_detail") return "Đối soát Shopee"
  if (source === "lazada.finance.transaction.details.get") return "Giao dịch Lazada"
  if (source === "orders_v2_zero_revenue_return_fee") return "Hoàn/trả đã chốt"
  if (source === "orders_v2_estimate_no_ads") return "Ước tính"
  return source ? "Dữ liệu đã ghi nhận" : "Chưa rõ nguồn"
}

function oaStatusLabel(row = {}) {
  return row.display_status_vi || row.status_label_vi || row.oms_status || "Cần kiểm tra"
}

function oaReason(row = {}) {
  if (row.loss_reason_label_vi) return row.loss_reason_label_vi
  if (oaNum(row.net_profit) < 0) return "Âm tiền cần kiểm tra"
  return "Đang có lãi"
}

function oaAction(row = {}) {
  if (row.suggested_action_label_vi) return row.suggested_action_label_vi
  if (oaNum(row.net_profit) < 0) return "Kiểm tra giá vốn, ADS và phí"
  return "Theo dõi"
}

function oaConfidence(row = {}) {
  const value = String(row.data_confidence || row.finance_confidence || "").toUpperCase()
  if (value.includes("CONFIRMED")) return { label: "Đã xác nhận", tone: "ok" }
  if (value.includes("ESTIMATE") || value === "MIXED") return { label: "Có ước tính", tone: "warn" }
  if (value === "MISSING") return { label: "Thiếu dữ liệu", tone: "danger" }
  return { label: "Đã ghi nhận", tone: "" }
}

function oaFormula(row = {}) {
  if (row.formula_display && typeof row.formula_display === "object") return row.formula_display
  if (row.formula_display_json) {
    try { return JSON.parse(row.formula_display_json) } catch (_) {}
  }
  if (row.source_json) {
    try {
      const parsed = JSON.parse(row.source_json)
      if (parsed.loss_taxonomy?.formula_display) return parsed.loss_taxonomy.formula_display
    } catch (_) {}
  }
  return {
    income: row.actual_income,
    cogs: row.cost_of_goods || row.cost_real,
    ads: row.ads_cpo || row.ads_cost_allocated || row.item_ads_cost,
    refund: row.refund_deduction || row.item_refund,
    net: row.net_profit || row.item_net_profit
  }
}

function oaMainLeak(row = {}) {
  const f = oaFormula(row)
  const parts = [
    { label: "Giá vốn", value: f.cogs },
    { label: "ADS", value: f.ads },
    { label: "Hoàn", value: f.refund },
    { label: "Phí sàn", value: row.platform_fees }
  ].filter(item => oaNum(item.value) > 0)
  parts.sort((a, b) => oaNum(b.value) - oaNum(a.value))
  return parts[0] || { label: "Chưa rõ", value: "" }
}

function oaImage(row = {}) {
  const url = String(row.image_url || "").trim()
  const label = String(row.sku || row.product_name || "SP").slice(0, 3).toUpperCase()
  if (!url) return `<div class="netprofit-thumb empty">${oaEscape(label)}</div>`
  return `<img class="netprofit-thumb" src="${oaEscape(url)}" alt="${oaEscape(row.product_name || row.sku || "Sản phẩm")}" loading="lazy">`
}

function oaFormulaHtml(row = {}) {
  const f = oaFormula(row)
  const netClass = oaNum(f.net) < 0 ? "is-danger" : "is-good"
  return `
    <div class="netprofit-formula">
      <span><b>Sàn trả</b>${oaEscape(oaMoney(f.income))}</span>
      <span><b>Vốn</b>-${oaEscape(oaMoney(f.cogs))}</span>
      <span><b>ADS</b>-${oaEscape(oaMoney(f.ads))}</span>
      <span><b>Hoàn</b>-${oaEscape(oaMoney(f.refund))}</span>
      <span class="${netClass}"><b>Lãi</b>${oaEscape(oaMoney(f.net))}</span>
    </div>
  `
}

function oaSetStatus(message, tone = "") {
  const el = oaEl("orderAnalyticsStatus")
  if (!el) return
  el.textContent = message
  el.className = `netprofit-status ${tone}`.trim()
}

function oaBuildUrl(options = {}) {
  const params = new URLSearchParams((getFilterParams() || "").replace(/^\?/, ""))
  params.set("limit", options.limit || 120)
  return `${API}/api/order-analytics?${params.toString()}`
}

async function oaFetchJson(options = {}) {
  const res = await fetch(oaBuildUrl(options))
  const data = await res.json().catch(() => ({}))
  if (!res.ok || data.error) {
    const error = new Error(data.message || data.error || `HTTP ${res.status}`)
    error.status = res.status
    error.code = data.code || data.error || ""
    throw error
  }
  return data
}

async function oaPostRebuildJson(bodyObj = {}) {
  const res = await fetch(`${API}/api/order-analytics/rebuild`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(bodyObj)
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok || data.error) {
    const error = new Error(data.message || data.error || `HTTP ${res.status}`)
    error.status = res.status
    error.code = data.code || data.error || ""
    const retryAfter = res.headers ? res.headers.get("Retry-After") : null
    if (retryAfter) error.retryAfter = retryAfter
    throw error
  }
  return data
}

function oaMutationErrorMessage(error) {
  const status = Number(error && error.status) || 0
  const code = String((error && error.code) || "")
  if (status === 401) return "Phiên đăng nhập đã hết hạn, vui lòng đăng nhập lại."
  if (status === 403) return "Tài khoản này không có quyền tính lại/đồng bộ lãi ròng."
  if (status === 405) return "Yêu cầu không hợp lệ (đã cũ), vui lòng tải lại trang."
  if (status === 429 || status === 507) return "Hệ thống đang quá tải, vui lòng thử lại sau 00:00 UTC."
  if (status === 503 && code === "ANALYTICS_NOT_READY") return "Dữ liệu lãi ròng chưa sẵn sàng, cần tính lại trước khi xem."
  return "Không tải được bảng lãi ròng. Vui lòng thử lại."
}

function renderOrderAnalyticsKpis(data) {
  const box = oaEl("orderAnalyticsKpis")
  if (!box) return
  const s = data.summary || {}
  const cards = [
    ["Lãi ròng", oaShort(s.net_profit), `${oaNum(s.loss_orders).toLocaleString("vi-VN")} đơn âm`, "primary"],
    ["Cần xử lý", oaNum(s.action_required_count || s.loss_orders).toLocaleString("vi-VN"), "Đơn có rủi ro âm tiền", "danger"],
    ["Thực nhận", oaShort(s.actual_income), `${oaNum(s.payment_api_orders).toLocaleString("vi-VN")} đơn có thanh toán`, "ok"],
    ["Giá vốn", oaShort(s.cost_of_goods), "Từ giá vốn nội bộ", ""],
    ["Chi phí ADS", oaShort(s.ads_cost_allocated), `TB ${oaMoney(s.avg_cpo)} / đơn`, "warn"],
    ["Hoàn/trả", oaShort(s.refund_deduction), `${oaNum(s.returned_orders).toLocaleString("vi-VN")} đơn đã chốt`, ""]
  ]
  box.innerHTML = cards.map(([label, value, sub, tone]) => `
    <div class="netprofit-kpi ${tone}">
      <span>${oaEscape(label)}</span>
      <strong>${oaEscape(value)}</strong>
      <small>${oaEscape(sub)}</small>
    </div>
  `).join("")
}

function renderOrderAnalyticsActionCards(rows) {
  const box = oaEl("orderAnalyticsActionCards")
  if (!box) return
  const lossRows = (rows || []).filter(row => oaNum(row.net_profit) < 0)
  if (!lossRows.length) {
    box.innerHTML = '<div class="netprofit-action-card ok"><span>Không có đơn âm</span><b>Ổn trong bộ lọc hiện tại</b><small>Tiếp tục theo dõi sau khi đồng bộ dữ liệu mới.</small></div>'
    return
  }
  const groups = new Map()
  lossRows.forEach(row => {
    const key = oaAction(row)
    const item = groups.get(key) || { count: 0, amount: 0, reason: oaReason(row), action: key }
    item.count += 1
    item.amount += oaNum(row.net_profit)
    groups.set(key, item)
  })
  box.innerHTML = Array.from(groups.values()).slice(0, 4).map(item => `
    <div class="netprofit-action-card danger">
      <span>${oaEscape(item.reason)}</span>
      <b>${oaEscape(item.count.toLocaleString("vi-VN"))} đơn · ${oaEscape(oaMoney(item.amount))}</b>
      <small>${oaEscape(item.action)}</small>
    </div>
  `).join("")
}

function renderOrderAnalyticsLoss(rows) {
  const lossRows = (rows || []).filter(row => oaNum(row.net_profit) < 0).slice(0, 10)
  const box = oaEl("orderAnalyticsLossBox")
  const summary = oaEl("orderAnalyticsLossSummary")
  if (summary) summary.textContent = `${lossRows.length.toLocaleString("vi-VN")} đơn hiển thị`
  if (!box) return
  if (!lossRows.length) {
    box.innerHTML = '<div class="netprofit-empty">Không có đơn âm trong bộ lọc hiện tại.</div>'
    return
  }
  box.innerHTML = lossRows.map(row => {
    const leak = oaMainLeak(row)
    return `
      <button type="button" class="netprofit-loss-row" onclick="toggleOrderAnalyticsDetail('${oaEscape(row.order_sn)}')">
        <span><b>${oaEscape(row.order_sn || "")}</b><small>${oaEscape(row.shop || "")} · ${oaEscape(row.order_date || "")}</small><em>${oaEscape(oaReason(row))}</em></span>
        <span class="netprofit-loss-money"><strong>${oaEscape(oaMoney(row.net_profit))}</strong><small>${oaEscape(leak.label)} ${oaEscape(oaMoney(leak.value))}</small></span>
      </button>
    `
  }).join("")
}

function renderOrderAnalyticsTopSkus(data) {
  const rows = data.top_skus || []
  const lossRows = data.loss_order_items || []
  const box = oaEl("orderAnalyticsTopSku")
  const summary = oaEl("orderAnalyticsTopSkuSummary")
  const lossOrderCount = new Set(lossRows.map(row => row.order_sn).filter(Boolean)).size
  if (summary) summary.textContent = `${rows.length} SKU · ${lossOrderCount} đơn âm`
  if (!box) return
  if (!rows.length && !lossRows.length) {
    box.innerHTML = '<div class="netprofit-empty">Chưa có SKU để phân tích.</div>'
    return
  }
  const skuList = rows.slice(0, 10).map(row => `
    <div class="netprofit-sku-row">
      ${oaImage(row)}
      <div><b>${oaEscape(row.sku || "Chưa có SKU")}</b><span>${oaEscape(row.product_name || "Chưa có tên sản phẩm")}</span><small>${oaNum(row.orders).toLocaleString("vi-VN")} đơn · ${oaNum(row.loss_orders).toLocaleString("vi-VN")} đơn âm</small></div>
      <div class="netprofit-row-metrics"><strong class="${oaNum(row.net_profit) < 0 ? "danger-text" : ""}">${oaEscape(oaMoney(row.net_profit))}</strong><small>Vốn ${oaEscape(oaMoney(row.cost_real))} · ADS ${oaEscape(oaMoney(row.ads_cost))}</small></div>
    </div>
  `).join("")
  const lossList = lossRows.slice(0, 10).map(row => `
    <div class="netprofit-sku-row danger">
      ${oaImage(row)}
      <div><b>${oaEscape(row.product_name || "Chưa có tên sản phẩm")}</b><span>${oaEscape(row.sku || "Chưa có SKU")} · ${oaEscape(row.order_sn || "")}</span><small>${oaEscape(oaReason(row))} · ${oaEscape(oaAction(row))}</small></div>
      <div class="netprofit-row-metrics"><strong class="danger-text">${oaEscape(oaMoney(row.item_net_profit || row.net_profit))}</strong><small>DT ${oaEscape(oaMoney(row.revenue_line))} · Vốn ${oaEscape(oaMoney(row.cost_real))} · ADS ${oaEscape(oaMoney(row.item_ads_cost))}</small></div>
    </div>
  `).join("")
  box.innerHTML = `<div class="netprofit-sku-columns"><div>${skuList}</div><div>${lossList}</div></div>`
}

function oaDetailHtml(row = {}) {
  const confidence = oaConfidence(row)
  const leak = oaMainLeak(row)
  const product = row.product_name ? `<div><b>Sản phẩm:</b> ${oaEscape(row.product_name)}</div>` : ""
  return `
    <div class="netprofit-detail-card">
      <div class="netprofit-detail-head">
        <div><b>${oaEscape(row.order_sn || "")}</b><span>${oaEscape(row.shop || "")} · ${oaEscape(oaStatusLabel(row))} · ${oaEscape(oaSourceLabel(row.actual_income_source))}</span></div>
        <em class="${confidence.tone}">${oaEscape(confidence.label)}</em>
      </div>
      ${oaFormulaHtml(row)}
      <div class="netprofit-detail-grid">
        <div><span>Vấn đề</span><b>${oaEscape(oaReason(row))}</b></div>
        <div><span>Thất thoát lớn nhất</span><b>${oaEscape(leak.label)} ${oaEscape(oaMoney(leak.value))}</b></div>
        <div><span>Cần làm</span><b>${oaEscape(oaAction(row))}</b></div>
        <div><span>Ghi chú ADS</span><b>${oaEscape(row.ads_note_label_vi || "Không có ghi chú")}</b></div>
      </div>
      <div class="netprofit-detail-note">${product}<div><b>Khách:</b> ${oaEscape(row.customer_name || row.buyer_name || "Chưa có dữ liệu")}</div><div><b>Nguồn tiền:</b> ${oaEscape(oaSourceLabel(row.actual_income_source))}</div></div>
    </div>
  `
}

function renderOrderAnalyticsCards(rows) {
  const box = oaEl("orderAnalyticsCards")
  if (!box) return
  if (!rows.length) {
    box.innerHTML = '<div class="netprofit-empty">Không có dữ liệu trong bộ lọc.</div>'
    return
  }
  box.innerHTML = rows.map(row => {
    const isLoss = oaNum(row.net_profit) < 0
    const active = orderAnalyticsState.selectedOrderSn === row.order_sn
    const confidence = oaConfidence(row)
    return `
      <article class="netprofit-order-card ${isLoss ? "is-loss" : ""}">
        <div class="netprofit-order-card-main"><div><b>${oaEscape(row.order_sn || "")}</b><span>${oaEscape(row.shop || "")} · ${oaEscape(row.order_date || "")} · ${oaEscape(oaStatusLabel(row))}</span></div><strong class="${isLoss ? "danger-text" : ""}">${oaEscape(oaMoney(row.net_profit))}</strong></div>
        <div class="netprofit-order-card-problem"><em>${oaEscape(oaReason(row))}</em><small class="${confidence.tone}">${oaEscape(confidence.label)}</small></div>
        ${oaFormulaHtml(row)}
        <button type="button" class="netprofit-detail-btn" onclick="toggleOrderAnalyticsDetail('${oaEscape(row.order_sn)}')">${active ? "Ẩn chi tiết" : "Xem chi tiết"}</button>
        ${active ? oaDetailHtml(row) : ""}
      </article>
    `
  }).join("")
}

function renderOrderAnalyticsTable(rows) {
  const table = oaEl("orderAnalyticsTable")
  const summary = oaEl("orderAnalyticsTableSummary")
  if (summary) summary.textContent = `${rows.length.toLocaleString("vi-VN")} dòng`
  if (!table) return
  if (!rows.length) {
    table.innerHTML = '<tr><td colspan="8" class="netprofit-empty">Không có dữ liệu trong bộ lọc.</td></tr>'
    renderOrderAnalyticsCards(rows)
    return
  }
  const html = []
  rows.forEach(row => {
    const isLoss = oaNum(row.net_profit) < 0
    const selected = orderAnalyticsState.selectedOrderSn === row.order_sn
    const confidence = oaConfidence(row)
    html.push(`
      <tr class="${isLoss ? "is-loss" : ""}">
        <td><div class="netprofit-order-cell"><b>${oaEscape(row.order_sn || "")}</b><span>${oaEscape(row.shop || "")} · ${oaEscape(row.order_date || "")} · ${oaEscape(oaStatusLabel(row))}</span></div></td>
        <td><span class="netprofit-badge ${isLoss ? "danger" : "ok"}">${oaEscape(oaReason(row))}</span><small class="netprofit-table-sub ${confidence.tone}">${oaEscape(confidence.label)}</small></td>
        <td class="profit-table-num">${oaEscape(oaMoney(row.actual_income))}</td>
        <td class="profit-table-num">${oaEscape(oaMoney(row.cost_of_goods))}</td>
        <td class="profit-table-num">${oaEscape(oaMoney(row.ads_cpo || row.ads_cost_allocated))}</td>
        <td class="profit-table-num"><b class="${isLoss ? "danger-text" : ""}">${oaEscape(oaMoney(row.net_profit))}</b><small>${oaEscape(oaPct(row.margin_pct))}</small></td>
        <td>${oaEscape(oaAction(row))}</td>
        <td><button type="button" class="netprofit-detail-btn" onclick="toggleOrderAnalyticsDetail('${oaEscape(row.order_sn)}')">${selected ? "Ẩn" : "Xem"}</button></td>
      </tr>
    `)
    if (selected) html.push(`<tr class="netprofit-detail-row"><td colspan="8">${oaDetailHtml(row)}</td></tr>`)
  })
  table.innerHTML = html.join("")
  renderOrderAnalyticsCards(rows)
}

function renderOrderAnalyticsSource(data) {
  const el = oaEl("orderAnalyticsSource")
  if (!el) return
  const s = data.summary || {}
  const summary = data.source_summary_vi || "Đang dùng dữ liệu đã đồng bộ trong hệ thống."
  const last = s.last_rebuild_at ? `Cập nhật lãi ròng: ${s.last_rebuild_at}` : "Chưa có thời gian cập nhật."
  const payment = s.last_payment_sync_at ? `Thanh toán sàn: ${s.last_payment_sync_at}` : "Thanh toán sàn: chưa có thời gian đồng bộ."
  el.innerHTML = `<div><b>${oaEscape(summary)}</b></div><div>${oaEscape(last)} · ${oaEscape(payment)}</div><div>Không tự điền số liệu để che phần thiếu. Nếu thiếu thanh toán, màn hình sẽ ghi rõ là ước tính hoặc thiếu dữ liệu.</div>`
}

function renderOrderAnalytics(data) {
  orderAnalyticsState.data = data
  orderAnalyticsState.rows = data.rows || []
  if (!orderAnalyticsState.rows.some(row => row.order_sn === orderAnalyticsState.selectedOrderSn)) orderAnalyticsState.selectedOrderSn = ""
  renderOrderAnalyticsKpis(data)
  renderOrderAnalyticsActionCards(orderAnalyticsState.rows)
  renderOrderAnalyticsLoss(orderAnalyticsState.rows)
  renderOrderAnalyticsTopSkus(data)
  renderOrderAnalyticsTable(orderAnalyticsState.rows)
  renderOrderAnalyticsSource(data)
}

window.toggleOrderAnalyticsDetail = function(orderSn) {
  orderAnalyticsState.selectedOrderSn = orderAnalyticsState.selectedOrderSn === orderSn ? "" : orderSn
  renderOrderAnalyticsTable(orderAnalyticsState.rows || [])
  renderOrderAnalyticsLoss(orderAnalyticsState.rows || [])
}

window.loadOrderAnalytics = async function(options = {}) {
  if (orderAnalyticsState.loading) return
  orderAnalyticsState.loading = true
  const isWrite = Boolean(options.rebuild || options.syncPayment)
  oaSetStatus(options.syncPayment ? "Đang đồng bộ thanh toán và tính lại lãi ròng..." : options.rebuild ? "Đang tính lại lãi ròng..." : "Đang tải lãi ròng từng đơn...")
  try {
    let data
    if (isWrite) {
      // R03: rebuild/sync go through ONE authenticated POST; the read that
      // follows is a separate read-only GET. Never a write-capable GET.
      const filters = new URLSearchParams((getFilterParams() || "").replace(/^\?/, ""))
      const shops = filters.getAll("shop").filter(Boolean)
      const body = {
        from: filters.get("from") || filters.get("date_from") || undefined,
        to: filters.get("to") || filters.get("date_to") || undefined,
        platform: filters.get("platform") || undefined,
        sync_payment: Boolean(options.syncPayment)
      }
      if (shops.length === 1) body.shop = shops[0]
      else if (shops.length > 1) body.shops = shops
      await oaPostRebuildJson(body)
      data = await oaFetchJson({})
    } else {
      data = await oaFetchJson(options)
    }
    renderOrderAnalytics(data)
    const s = data.summary || {}
    const actionCount = oaNum(s.action_required_count || s.loss_orders)
    oaSetStatus(`Đã tải ${oaNum(s.total_orders).toLocaleString("vi-VN")} đơn. ${actionCount.toLocaleString("vi-VN")} đơn cần xử lý. ${data.source_summary_vi || ""}`.trim(), actionCount ? "warn" : "ok")
  } catch (error) {
    oaSetStatus(oaMutationErrorMessage(error), "error")
  } finally {
    orderAnalyticsState.loading = false
  }
}

window.rebuildOrderAnalytics = function() {
  return loadOrderAnalytics({ rebuild: true })
}

window.syncPaymentAndRebuildAnalytics = function() {
  return loadOrderAnalytics({ rebuild: true, syncPayment: true })
}

window.exportOrderAnalyticsCsv = function() {
  const rows = orderAnalyticsState.rows || []
  if (!rows.length) {
    if (typeof showToast === "function") showToast("Chưa có dữ liệu để xuất.", 4000)
    return
  }
  const header = ["Ngày", "Sàn", "Shop", "Mã đơn", "Nguồn tiền", "Thực nhận", "Giá vốn", "Chi phí quảng cáo", "Hoàn tiền", "Lãi ròng", "Biên lãi", "Vấn đề", "Cần làm"]
  const body = rows.map(row => [row.order_date, row.platform, row.shop, row.order_sn, oaSourceLabel(row.actual_income_source), row.actual_income, row.cost_of_goods, row.ads_cpo || row.ads_cost_allocated, row.refund_deduction, row.net_profit, row.margin_pct, oaReason(row), oaAction(row)])
  const csv = [header, ...body].map(line => line.map(value => `"${String(value ?? "").replace(/"/g, "\"\"")}"`).join(",")).join("\n")
  const blob = new Blob(["\uFEFF" + csv], { type: "text/csv;charset=utf-8" })
  const a = document.createElement("a")
  a.href = URL.createObjectURL(blob)
  a.download = "bang_lai_rong_theo_don.csv"
  a.click()
  URL.revokeObjectURL(a.href)
}
