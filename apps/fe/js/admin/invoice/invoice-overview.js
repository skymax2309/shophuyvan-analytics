let invoiceOverviewTimer = null

function invoiceOverviewEsc(value) {
  return typeof invoiceEsc === "function"
    ? invoiceEsc(value)
    : String(value ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#039;")
}

function invoiceOverviewAttr(value) {
  return invoiceOverviewEsc(value).replace(/`/g, "&#096;")
}

function invoiceOverviewMoney(value) {
  return typeof invoiceMoney === "function"
    ? invoiceMoney(value)
    : `${Number(value || 0).toLocaleString("vi-VN")}đ`
}

function invoiceOverviewNumber(value) {
  return Number(value || 0).toLocaleString("vi-VN")
}

function getInvoiceOverviewFilters() {
  return {
    year: document.getElementById("inv-overview-year")?.value || "",
    month: document.getElementById("inv-overview-month")?.value || "",
    buyer: document.getElementById("inv-overview-buyer")?.value || ""
  }
}

function invoiceOverviewQuery(filters = getInvoiceOverviewFilters()) {
  const params = new URLSearchParams()
  if (filters.year) params.set("year", filters.year)
  if (filters.month) params.set("month", filters.month)
  if (filters.buyer) params.set("buyer", filters.buyer)
  return params.toString()
}

function scheduleInvoiceOverviewLoad() {
  clearTimeout(invoiceOverviewTimer)
  invoiceOverviewTimer = setTimeout(() => loadInvoiceOverview(), 250)
}

async function loadInvoiceOverview() {
  const el = document.getElementById("inv-overview")
  if (!el) return
  const filters = getInvoiceOverviewFilters()
  if (!el.dataset.ready) {
    el.innerHTML = '<div class="invoice-state invoice-state-loading">Đang tải tổng quan hóa đơn...</div>'
  }

  try {
    const query = invoiceOverviewQuery(filters)
    const data = await fetch(API + "/api/invoices/overview" + (query ? `?${query}` : "")).then(r => {
      if (!r.ok) throw new Error("Không tải được tổng quan hóa đơn")
      return r.json()
    })
    el.dataset.ready = "1"
    renderInvoiceOverview(data, filters)
  } catch (error) {
    el.innerHTML = `
      <div class="invoice-state invoice-state-error">
        Không tải được tổng quan hóa đơn. Vui lòng thử làm mới lại trang.
      </div>`
  }
}

function setInvoiceOverviewFilter(name, value) {
  const input = document.getElementById(`inv-overview-${name}`)
  if (input) input.value = value
  if (name === "year") {
    const month = document.getElementById("inv-overview-month")
    if (month) month.value = ""
  }
  loadInvoiceOverview()
}

function renderInvoiceOverview(data, filters) {
  const el = document.getElementById("inv-overview")
  if (!el) return

  const summary = data.summary || {}
  const years = data.options?.years || []
  const months = data.options?.months || []
  const byPeriod = data.by_period || []
  const byBuyer = data.by_buyer || []
  const monthLabels = {
    "01": "Tháng 1",
    "02": "Tháng 2",
    "03": "Tháng 3",
    "04": "Tháng 4",
    "05": "Tháng 5",
    "06": "Tháng 6",
    "07": "Tháng 7",
    "08": "Tháng 8",
    "09": "Tháng 9",
    "10": "Tháng 10",
    "11": "Tháng 11",
    "12": "Tháng 12"
  }

  el.innerHTML = `
    <div class="invoice-overview-head">
      <div>
        <div class="invoice-list-title">Tổng quan nhập hàng</div>
        <div class="invoice-list-subtitle">Xem tổng tiền nhập và số lượng sản phẩm theo năm, tháng, người mua.</div>
      </div>
      <span class="invoice-badge invoice-badge-ok">${invoiceOverviewNumber(summary.invoice_count)} hóa đơn</span>
    </div>
    <div class="invoice-overview-filter-grid">
      <label class="invoice-field">
        <span>Năm</span>
        <select id="inv-overview-year" onchange="setInvoiceOverviewFilter('year', this.value)">
          <option value="">Tất cả năm</option>
          ${years.map(year => `<option value="${invoiceOverviewAttr(year)}" ${year === filters.year ? "selected" : ""}>${invoiceOverviewEsc(year)}</option>`).join("")}
        </select>
      </label>
      <label class="invoice-field">
        <span>Tháng</span>
        <select id="inv-overview-month" onchange="setInvoiceOverviewFilter('month', this.value)">
          <option value="">Tất cả tháng</option>
          ${months.map(month => `<option value="${invoiceOverviewAttr(month)}" ${month === filters.month ? "selected" : ""}>${invoiceOverviewEsc(monthLabels[month] || month)}</option>`).join("")}
        </select>
      </label>
      <label class="invoice-field invoice-overview-buyer-filter">
        <span>Tên người mua hoặc MST</span>
        <input id="inv-overview-buyer" type="text" placeholder="Nhập tên người mua hoặc mã số thuế..." value="${invoiceOverviewAttr(filters.buyer)}" oninput="scheduleInvoiceOverviewLoad()">
      </label>
    </div>
    <div class="invoice-kpi-grid">
      ${renderInvoiceKpiCard("Tổng tiền nhập", invoiceOverviewMoney(summary.total_amount), "Theo bộ lọc hiện tại")}
      ${renderInvoiceKpiCard("Tổng số lượng", invoiceOverviewNumber(summary.total_qty), "Sản phẩm đã nhập")}
      ${renderInvoiceKpiCard("Dòng sản phẩm", invoiceOverviewNumber(summary.product_line_count), "Số dòng hàng trong hóa đơn")}
      ${renderInvoiceKpiCard("Người mua", invoiceOverviewNumber(summary.buyer_count), "Tên/MST người mua")}
    </div>
    <div class="invoice-overview-main">
      <div class="invoice-overview-section">
        <div class="invoice-overview-section-title">Theo tháng</div>
        ${renderInvoicePeriodBars(byPeriod)}
      </div>
      <div class="invoice-overview-section">
        <div class="invoice-overview-section-title">Theo người mua</div>
        ${renderInvoiceBuyerRows(byBuyer)}
      </div>
    </div>`
}

function renderInvoiceKpiCard(label, value, note) {
  return `
    <div class="invoice-kpi-card">
      <div class="invoice-kpi-label">${invoiceOverviewEsc(label)}</div>
      <div class="invoice-kpi-value invoice-num">${invoiceOverviewEsc(value)}</div>
      <div class="invoice-kpi-note">${invoiceOverviewEsc(note)}</div>
    </div>`
}

function renderInvoicePeriodBars(rows) {
  if (!rows.length) {
    return '<div class="invoice-state invoice-state-empty">Chưa có hóa đơn trong bộ lọc này.</div>'
  }
  const maxAmount = Math.max(...rows.map(row => Number(row.total_amount || 0)), 1)
  return `
    <div class="invoice-period-list">
      ${rows.map(row => {
        const width = Math.max(4, Math.round((Number(row.total_amount || 0) / maxAmount) * 100))
        return `
          <div class="invoice-period-row">
            <div class="invoice-period-label">${invoiceOverviewEsc(row.period || "Chưa có ngày")}</div>
            <div class="invoice-period-bar-wrap">
              <div class="invoice-period-bar" style="width:${width}%"></div>
            </div>
            <div class="invoice-period-money invoice-num">${invoiceOverviewMoney(row.total_amount)}</div>
            <div class="invoice-period-qty invoice-num">SL ${invoiceOverviewNumber(row.total_qty)}</div>
          </div>`
      }).join("")}
    </div>`
}

function renderInvoiceBuyerRows(rows) {
  if (!rows.length) {
    return '<div class="invoice-state invoice-state-empty">Chưa có người mua phù hợp bộ lọc này.</div>'
  }
  return `
    <div class="invoice-buyer-summary-list">
      ${rows.slice(0, 12).map(row => `
        <div class="invoice-buyer-summary-row">
          <div class="invoice-buyer-summary-main">
            <div class="invoice-buyer-summary-name">${invoiceOverviewEsc(row.buyer_name || "Chưa đọc được tên")}</div>
            ${row.buyer_tax_code ? `<span class="invoice-tax-code">${invoiceOverviewEsc(row.buyer_tax_code)}</span>` : `<span class="invoice-muted">Chưa có MST</span>`}
          </div>
          <div class="invoice-buyer-summary-metrics">
            <span class="invoice-num">${invoiceOverviewMoney(row.total_amount)}</span>
            <span class="invoice-muted">${invoiceOverviewNumber(row.invoice_count)} HĐ · SL ${invoiceOverviewNumber(row.total_qty)}</span>
          </div>
        </div>`).join("")}
    </div>`
}
