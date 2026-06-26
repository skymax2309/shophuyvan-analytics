const REPORT_DATA_API_BASE = "https://huyvan-worker-api.nghiemchihuy.workers.dev"
const REPORT_DATA_PREVIEW_LIMIT = 150

const reportDataLaneState = {
  lastResult: null,
}

function reportDataEscape(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
}

function reportDataMoney(value) {
  const amount = Number(value || 0)
  if (!Number.isFinite(amount)) return "0"
  return amount.toLocaleString("vi-VN")
}

function reportDataTimeMode() {
  return document.querySelector('input[name="dataLaneTimeMode"]:checked')?.value || "month"
}

function reportDataFormatMonthRange(year, month) {
  const mm = String(month).padStart(2, "0")
  const from = `${year}-${mm}-01`
  const last = new Date(year, month, 0).getDate()
  const to = `${year}-${mm}-${String(last).padStart(2, "0")}`
  return { from, to }
}

function reportDataOnTimeModeChange() {
  const mode = reportDataTimeMode()
  const monthBox = document.getElementById("dataLaneMonthMode")
  const dayBox = document.getElementById("dataLaneDayMode")
  if (monthBox) monthBox.style.display = mode === "month" ? "flex" : "none"
  if (dayBox) dayBox.style.display = mode === "day" ? "grid" : "none"
}

function reportDataTaskOptions() {
  if (typeof window.getReportLaneDataTaskOptions !== "function") return []
  return window.getReportLaneDataTaskOptions("shopee")
}

function reportDataEligibleShops(taskType) {
  if (typeof window.getReportLaneDataEligibleShops !== "function") return []
  return window.getReportLaneDataEligibleShops({ platform: "shopee", taskType })
}

function reportDataSelectedShops() {
  return [...document.querySelectorAll("#dataLaneShopCheckboxes input[type='checkbox']:checked")]
    .map(node => node.value)
    .filter(Boolean)
}

function reportDataRenderTaskOptions() {
  const select = document.getElementById("dataLaneTaskType")
  if (!select) return
  const current = select.value
  const options = reportDataTaskOptions()
  if (!options.length) {
    select.innerHTML = '<option value="">Shopee chưa có lane dữ liệu API</option>'
    select.disabled = true
    return
  }
  select.disabled = false
  select.innerHTML = options.map(item => (
    `<option value="${item.value}">${reportDataEscape(item.label)}</option>`
  )).join("")
  if (options.some(item => item.value === current)) select.value = current
}

function reportDataRenderShops() {
  const mount = document.getElementById("dataLaneShopCheckboxes")
  if (!mount) return
  const taskType = document.getElementById("dataLaneTaskType")?.value || ""
  const shops = reportDataEligibleShops(taskType)
  if (!shops.length) {
    mount.innerHTML = '<span class="muted-text">Không có shop Shopee nào đủ điều kiện cho lane dữ liệu API này.</span>'
    return
  }

  mount.innerHTML = shops.map(shop => {
    const laneInfo = (shop.report_lanes || []).find(item => item.report_key === taskType)
    return `
      <label class="shop-check">
        <span class="shop-check-main">
          <input type="checkbox" value="${reportDataEscape(shop.shop_name)}" class="data-lane-shop-cb" checked>
          <span class="shop-check-platform">${reportDataEscape(shop.platform_label || "Shopee")}</span>
          <span>${reportDataEscape(shop.shop_display_name || shop.shop_name)}</span>
        </span>
        <small class="shop-check-note">${reportDataEscape(laneInfo?.operator_message || "Đọc dữ liệu API đã đồng bộ vào Core.")}</small>
      </label>`
  }).join("")
}

function reportDataSelectAll() {
  document.querySelectorAll(".data-lane-shop-cb").forEach(node => { node.checked = true })
}

function reportDataClearAll() {
  document.querySelectorAll(".data-lane-shop-cb").forEach(node => { node.checked = false })
}

function reportDataOnTaskChange() {
  reportDataRenderShops()
}

function reportDataBuildQuery(limit) {
  const taskType = document.getElementById("dataLaneTaskType")?.value || ""
  const shops = reportDataSelectedShops()
  if (!taskType) throw new Error("Chưa có loại dữ liệu API khả dụng.")
  if (!shops.length) throw new Error("Chon it nhat 1 shop Shopee.")

  const mode = reportDataTimeMode()
  let from = ""
  let to = ""

  if (mode === "day") {
    from = document.getElementById("dataLaneFromDate")?.value || ""
    to = document.getElementById("dataLaneToDate")?.value || ""
    if (!from || !to) throw new Error("Cần chọn từ ngày và đến ngày.")
    if (from > to) throw new Error("Từ ngày không được lớn hơn đến ngày.")
  } else {
    const year = Number.parseInt(document.getElementById("dataLaneYear")?.value || String(new Date().getFullYear()), 10)
    const monthStart = Number.parseInt(document.getElementById("dataLaneMonthStart")?.value || "1", 10)
    const monthEnd = Number.parseInt(document.getElementById("dataLaneMonthEnd")?.value || "1", 10)
    if (monthStart > monthEnd) throw new Error("Tháng bắt đầu không được lớn hơn tháng kết thúc.")
    const firstRange = reportDataFormatMonthRange(year, monthStart)
    const lastRange = reportDataFormatMonthRange(year, monthEnd)
    from = firstRange.from
    to = lastRange.to
  }

  const params = new URLSearchParams({
    mode: "data_lane",
    platform: "shopee",
    report_key: taskType,
    from,
    to,
    limit: String(limit || REPORT_DATA_PREVIEW_LIMIT),
  })
  shops.forEach(shop => params.append("shop", shop))
  return params
}

function reportDataSetStatus(message, type = "info") {
  const mount = document.getElementById("dataLaneStatus")
  if (!mount) return
  const tone = type === "error" ? "error" : (type === "success" ? "success" : "info")
  mount.className = `report-status-log report-status-log--${tone}`
  mount.textContent = message
}

function reportDataRenderSummary(result) {
  const mount = document.getElementById("dataLaneSummary")
  if (!mount) return

  if (!result || result.status !== "ok") {
    mount.innerHTML = '<div class="report-history-empty">Chưa có dữ liệu để xem nhanh.</div>'
    return
  }

  const summary = result.summary || {}
  const cards = [
    { label: "So dong", value: reportDataMoney(summary.row_count || 0), note: result.report_label || "" },
  ]

  if (result.report_key === "don_hang") {
    cards.push(
      { label: "Doanh thu", value: reportDataMoney(summary.revenue_total || 0), note: "Tổng doanh thu trên dữ liệu đơn hàng" },
      { label: "Hoàn tất", value: reportDataMoney(summary.completed_count || 0), note: "Đơn có trạng thái completed/delivered" },
      { label: "Hủy/trả", value: reportDataMoney(summary.cancelled_count || 0), note: "Đơn có trạng thái hủy/trả" },
    )
  } else {
    cards.push(
      { label: "Doanh thu", value: reportDataMoney(summary.revenue_total || 0), note: "Tổng buyer total / order revenue" },
      { label: "Tổng phí", value: reportDataMoney(summary.fee_total || 0), note: "Tổng phí sàn đã ghi nhận" },
      { label: "Thanh toán ròng", value: reportDataMoney(summary.settlement_total || 0), note: "Tiền escrow/settlement" },
      { label: "Shopee hỗ trợ", value: reportDataMoney(summary.shopee_support_total || 0), note: "Voucher/coin/hỗ trợ từ Shopee" },
    )
  }

  mount.innerHTML = cards.map(card => `
    <div class="report-summary-card">
      <small>${reportDataEscape(card.label)}</small>
      <strong>${reportDataEscape(card.value)}</strong>
      <span>${reportDataEscape(card.note)}</span>
    </div>
  `).join("")
}

function reportDataRenderPreview(result) {
  const mount = document.getElementById("dataLanePreview")
  if (!mount) return

  if (!result || result.status !== "ok") {
    mount.innerHTML = '<div class="report-history-empty">Chưa có dữ liệu để xem trước.</div>'
    return
  }

  const rows = Array.isArray(result.rows) ? result.rows : []
  const columns = Array.isArray(result.columns) ? result.columns : []
  if (!rows.length || !columns.length) {
    mount.innerHTML = '<div class="report-history-empty">Không có dòng dữ liệu trong khoảng đã chọn.</div>'
    return
  }

  mount.innerHTML = `
    <div class="report-data-preview-head">
      <div>
        <strong>${reportDataEscape(result.report_label || "Dữ liệu API")}</strong>
        <span>${reportDataEscape(result.from_date || "")} → ${reportDataEscape(result.to_date || "")}</span>
      </div>
      <small>${reportDataEscape(result.source_label || "")}</small>
    </div>
    <div class="report-data-preview-table-wrap">
      <table class="report-data-preview-table">
        <thead>
          <tr>${columns.map(column => `<th>${reportDataEscape(column.label)}</th>`).join("")}</tr>
        </thead>
        <tbody>
          ${rows.map(row => `
            <tr>${columns.map(column => {
              const value = row[column.key]
              const text = typeof value === "number" ? reportDataMoney(value) : String(value ?? "")
              return `<td>${reportDataEscape(text)}</td>`
            }).join("")}</tr>
          `).join("")}
        </tbody>
      </table>
    </div>
  `
}

async function reportDataPreview() {
  const button = document.getElementById("btnPreviewDataLane")
  const oldText = button?.textContent || ""
  if (button) {
    button.disabled = true
    button.textContent = "Đang tải dữ liệu..."
  }

  try {
    const params = reportDataBuildQuery(REPORT_DATA_PREVIEW_LIMIT)
    const response = await fetch(`${REPORT_DATA_API_BASE}/api/reports?${params.toString()}`)
    const data = await response.json()
    if (!response.ok || data.status !== "ok") throw new Error(data.message || data.error || "Không tải được dữ liệu API.")
    reportDataLaneState.lastResult = data
    reportDataRenderSummary(data)
    reportDataRenderPreview(data)
    reportDataSetStatus(`Đã tải ${data.summary?.row_count || 0} dòng dữ liệu ${data.report_label || ""}.`, "success")
  } catch (error) {
    reportDataRenderSummary(null)
    reportDataRenderPreview(null)
    reportDataSetStatus(error.message || "Không tải được dữ liệu API.", "error")
  } finally {
    if (button) {
      button.disabled = false
      button.textContent = oldText || "Xem dữ liệu API"
    }
  }
}

function reportDataDownloadCsv() {
  try {
    const params = reportDataBuildQuery(5000)
    params.set("format", "csv")
    window.open(`${REPORT_DATA_API_BASE}/api/reports?${params.toString()}`, "_blank", "noopener")
    reportDataSetStatus("Đã mở link tải CSV dữ liệu API chuẩn hóa.", "success")
  } catch (error) {
    reportDataSetStatus(error.message || "Không tạo được link tải CSV.", "error")
  }
}

function reportDataInit() {
  reportDataOnTimeModeChange()
  reportDataRenderTaskOptions()
  reportDataRenderShops()
}

window.reportDataOnTimeModeChange = reportDataOnTimeModeChange
window.reportDataOnTaskChange = reportDataOnTaskChange
window.reportDataSelectAll = reportDataSelectAll
window.reportDataClearAll = reportDataClearAll
window.reportDataPreview = reportDataPreview
window.reportDataDownloadCsv = reportDataDownloadCsv

window.addEventListener("report-lanes-loaded", reportDataInit)
reportDataInit()
