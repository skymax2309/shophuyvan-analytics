const REPORT_API_BASE = "https://huyvan-worker-api.nghiemchihuy.workers.dev"
const REPORT_DATA_TASK_ORDER = ["hoa_don", "don_hang"]
const REPORT_TASK_ORDER = ["doanh_thu", "hoa_don", "don_hang"]
const REPORT_TASK_LABELS = {
  doanh_thu: "Doanh thu",
  hoa_don: "Hoa đơn và phí",
  don_hang: "Đơn hàng",
}

const reportLaneState = {
  generatedAt: "",
  platforms: [],
}

function reportLaneEscape(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
}

function reportLaneToast(message, type = "info") {
  if (typeof window.showToast === "function") {
    window.showToast(message, type)
    return
  }
  const node = document.createElement("div")
  node.className = type === "error" ? "toast toast--error" : "toast"
  node.textContent = message
  document.body.appendChild(node)
  setTimeout(() => node.remove(), 2500)
}

function reportLanePlatformEntry(platform) {
  const normalized = String(platform || "").trim().toLowerCase()
  return reportLaneState.platforms.find(item => item.platform === normalized) || null
}

function reportLaneMatches(laneInfo, taskType, lane) {
  if (!laneInfo || laneInfo.lane !== lane) return false
  if (!taskType || taskType === "all") return true
  return laneInfo.report_key === taskType
}

function reportLaneTaskOptions(platform, lane) {
  const entry = reportLanePlatformEntry(platform)
  if (!entry) return []
  const available = new Set()
  for (const shop of entry.shops || []) {
    for (const laneInfo of shop.report_lanes || []) {
      if (laneInfo.lane === lane) available.add(laneInfo.report_key)
    }
  }
  return REPORT_TASK_ORDER
    .filter(task => available.has(task))
    .map(task => ({ value: task, label: REPORT_TASK_LABELS[task] || task }))
}

function reportLaneEligibleShops({ platform, taskType, lane }) {
  const entry = reportLanePlatformEntry(platform)
  if (!entry) return []
  return (entry.shops || []).filter(shop =>
    (shop.report_lanes || []).some(laneInfo => reportLaneMatches(laneInfo, taskType, lane))
  )
}

function reportLaneInfo(shop, taskType) {
  return (shop?.report_lanes || []).find(item => item.report_key === taskType) || null
}

function reportLaneHasDataApi(platform) {
  const entry = reportLanePlatformEntry(platform)
  if (!entry) return false
  return (entry.shops || []).some(shop =>
    (shop.report_lanes || []).some(laneInfo => laneInfo.data_api_supported === true)
  )
}

function reportLaneDataTaskOptions(platform) {
  const normalized = String(platform || "").trim().toLowerCase()
  if (normalized !== "shopee") return []
  const entry = reportLanePlatformEntry(normalized)
  if (!entry) return []

  const available = new Set()
  for (const shop of entry.shops || []) {
    for (const laneInfo of shop.report_lanes || []) {
      if (laneInfo.data_api_supported === true) available.add(laneInfo.report_key)
    }
  }

  return REPORT_DATA_TASK_ORDER
    .filter(task => available.has(task))
    .map(task => ({ value: task, label: REPORT_TASK_LABELS[task] || task }))
}

function reportLaneDataEligibleShops({ platform, taskType }) {
  const normalized = String(platform || "").trim().toLowerCase()
  if (normalized !== "shopee") return []
  const entry = reportLanePlatformEntry(normalized)
  if (!entry) return []

  return (entry.shops || []).filter(shop =>
    (shop.report_lanes || []).some(laneInfo =>
      laneInfo.data_api_supported === true
      && (!taskType || taskType === "all" || laneInfo.report_key === taskType)
    )
  )
}

function reportLanePlatformHelp(platform) {
  const normalized = String(platform || "").trim().toLowerCase()
  if (normalized === "shopee") {
    return "Shopee hiện chỉ tải thẳng bằng API cho Doanh thu. Hóa đơn/phí và Đơn hàng vẫn cần bot vì mới có dữ liệu trực tiếp, chưa có đường tải file phù hợp trên màn này."
  }
  if (normalized === "lazada") {
    return "Lazada hiện đã có dữ liệu Finance và Order để đối chiếu, nhưng chưa có đường tải thẳng file tháng trên màn này. Vì vậy toàn bộ file vẫn lấy qua bot trình duyệt."
  }
  if (normalized === "tiktok") {
    return "TikTok trên màn báo cáo này vẫn dùng bot hoặc thao tác tay."
  }
  return ""
}

function renderApiPlatformHelp(platform) {
  const mount = document.getElementById("apiPlatformHelp")
  if (!mount) return
  mount.textContent = reportLanePlatformHelp(platform)
}

function formatMonthRange(year, month) {
  const mm = String(month).padStart(2, "0")
  const from = `${year}-${mm}-01`
  const last = new Date(year, month, 0).getDate()
  const to = `${year}-${mm}-${String(last).padStart(2, "0")}`
  return { from, to, monthLabel: `T${month}/${year}` }
}

function apiTimeMode() {
  return document.querySelector('input[name="apiTimeMode"]:checked')?.value || "month"
}

function onApiTimeModeChange() {
  const mode = apiTimeMode()
  const monthBox = document.getElementById("apiMonthMode")
  const dayBox = document.getElementById("apiDayMode")
  if (monthBox) monthBox.style.display = mode === "month" ? "flex" : "none"
  if (dayBox) dayBox.style.display = mode === "day" ? "grid" : "none"
}

function setApiPlatform(platform) {
  const select = document.getElementById("apiPlatform")
  if (select) select.value = String(platform || "").trim().toLowerCase()
  document.querySelectorAll('[data-platform-group="api"]').forEach(button => {
    button.classList.toggle("is-active", (button.dataset.platform || "") === (select?.value || "shopee"))
  })
  onApiPlatformChange()
}

function renderApiPlatformButtons() {
  const platform = document.getElementById("apiPlatform")?.value || "shopee"
  const buttons = document.querySelectorAll('[data-platform-group="api"]')
  buttons.forEach(button => {
    const hasApiLane = Boolean(reportLaneTaskOptions(button.dataset.platform, "api").length)
    const hasDataApi = reportLaneHasDataApi(button.dataset.platform)
    button.disabled = !hasApiLane
    button.title = hasApiLane
      ? ""
      : (hasDataApi
          ? "Sàn này đã có dữ liệu trực tiếp, nhưng chưa có đường tải thẳng file báo cáo trên màn này."
          : "Sàn này chưa có đường tải thẳng file báo cáo trên màn này.")
    button.classList.toggle("is-active", button.dataset.platform === platform)
  })
}

function updateApiTaskOptions(platform) {
  const select = document.getElementById("apiTaskType")
  if (!select) return
  const current = select.value
  const options = reportLaneTaskOptions(platform, "api")
  if (!options.length) {
    select.innerHTML = '<option value="">Chưa có loại tải thẳng</option>'
    select.disabled = true
    return
  }
  select.disabled = false
  select.innerHTML = options.map(item => `<option value="${item.value}">${reportLaneEscape(item.label)}</option>`).join("")
  if (options.some(item => item.value === current)) select.value = current
}

function renderApiShopCheckboxes(platform, taskType) {
  const mount = document.getElementById("apiShopCheckboxes")
  if (!mount) return
  const shops = reportLaneEligibleShops({ platform, taskType, lane: "api" })
  if (!shops.length) {
    mount.innerHTML = '<span class="muted-text">Sàn này chưa có shop nào tải thẳng được loại báo cáo đang chọn.</span>'
    return
  }

  mount.innerHTML = shops.map(shop => {
    const lane = reportLaneInfo(shop, taskType)
    return `
      <label class="shop-check">
        <span class="shop-check-main">
          <input type="checkbox" value="${reportLaneEscape(shop.shop_name)}" class="api-shop-cb" checked>
          <span class="shop-check-platform">${reportLaneEscape(shop.platform_label || shop.platform)}</span>
          <span>${reportLaneEscape(shop.shop_display_name || shop.shop_name)}</span>
        </span>
        <small class="shop-check-note">${reportLaneEscape(lane?.operator_message || "Tải thẳng")}</small>
      </label>`
  }).join("")
}

function onApiPlatformChange() {
  const platform = document.getElementById("apiPlatform")?.value || "shopee"
  renderApiPlatformButtons()
  renderApiPlatformHelp(platform)
  updateApiTaskOptions(platform)
  const taskType = document.getElementById("apiTaskType")?.value || ""
  renderApiShopCheckboxes(platform, taskType)
}

function onApiTaskChange() {
  const platform = document.getElementById("apiPlatform")?.value || "shopee"
  const taskType = document.getElementById("apiTaskType")?.value || ""
  renderApiShopCheckboxes(platform, taskType)
}

function selectedApiShops() {
  return [...document.querySelectorAll("#apiShopCheckboxes input[type='checkbox']:checked")]
    .map(node => node.value)
    .filter(Boolean)
}

function buildApiJobs() {
  const platform = document.getElementById("apiPlatform")?.value || "shopee"
  const taskType = document.getElementById("apiTaskType")?.value || ""
  const shops = selectedApiShops()
  const mode = apiTimeMode()
  const year = Number.parseInt(document.getElementById("apiYear")?.value || String(new Date().getFullYear()), 10)
  const monthStart = Number.parseInt(document.getElementById("apiMonthStart")?.value || "1", 10)
  const monthEnd = Number.parseInt(document.getElementById("apiMonthEnd")?.value || "1", 10)
  const fromDate = document.getElementById("apiFromDate")?.value || ""
  const toDate = document.getElementById("apiToDate")?.value || ""

  if (!shops.length) throw new Error("Chọn ít nhất 1 shop để tải thẳng.")
  if (!taskType) throw new Error("Chưa có loại báo cáo tải thẳng khả dụng.")

  const jobs = []
  if (mode === "day") {
    if (!fromDate || !toDate) throw new Error("Vui lòng chọn từ ngày và đến ngày.")
    if (fromDate > toDate) throw new Error("Từ ngày không được lớn hơn đến ngày.")
    for (const shop of shops) jobs.push({ platform, taskType, shop, fromDate, toDate, label: `${fromDate} → ${toDate}` })
    return jobs
  }

  if (monthStart > monthEnd) throw new Error("Tháng bắt đầu không được lớn hơn tháng kết thúc.")
  for (const shop of shops) {
    for (let month = monthStart; month <= monthEnd; month += 1) {
      const range = formatMonthRange(year, month)
      jobs.push({
        platform,
        taskType,
        shop,
        fromDate: range.from,
        toDate: range.to,
        label: range.monthLabel
      })
    }
  }
  return jobs
}

async function callShopeeIncomeReport(job) {
  const generateParams = new URLSearchParams({
    shop: job.shop,
    date_from: job.fromDate,
    date_to: job.toDate,
    shop_limit: "100",
  })
  const generateResponse = await fetch(`${REPORT_API_BASE}/api/income/shopee/generate-report?${generateParams.toString()}`)
  const generated = await generateResponse.json()
  if (!generateResponse.ok || generated.status === "error") {
    throw new Error(generated.message || generated.error || "Không tạo được file API.")
  }

  const generatedRow = Array.isArray(generated.reports) ? (generated.reports[0] || null) : null
  if (generatedRow && generatedRow.ok === false) {
    return {
      shop: job.shop,
      label: job.label,
      fromDate: job.fromDate,
      toDate: job.toDate,
      mode: "api",
      income_report_id: "",
      status_label: "Lỗi",
      file_link: "",
      downloadable: false,
      error: generatedRow.message || generatedRow.error || "Shopee chưa tạo được file API."
    }
  }
  const result = {
    shop: job.shop,
    label: job.label,
    fromDate: job.fromDate,
    toDate: job.toDate,
    mode: "api",
    income_report_id: generatedRow?.income_report_id || generatedRow?.report_id || "",
    status_label: generatedRow?.message || "Đã tạo yêu cầu",
    file_link: "",
    downloadable: false,
    error: "",
  }

  if (!result.income_report_id) return result

  const checkParams = new URLSearchParams({
    shop: job.shop,
    income_report_id: result.income_report_id,
    shop_limit: "100",
  })
  const checkResponse = await fetch(`${REPORT_API_BASE}/api/income/shopee/report?${checkParams.toString()}`)
  const checked = await checkResponse.json()
  if (!checkResponse.ok || checked.status === "error") {
    return {
      ...result,
      status_label: generatedRow?.message || "Đã tạo yêu cầu, chưa kiểm tra được trạng thái file",
      error: checked.message || checked.error || ""
    }
  }

  const checkedRow = Array.isArray(checked.reports) ? (checked.reports[0] || null) : null
  if (checkedRow && checkedRow.ok === false) {
    return {
      ...result,
      status_label: "Lỗi",
      error: checkedRow.message || checkedRow.error || "Không kiểm tra được trạng thái file API."
    }
  }
  return {
    ...result,
    status_label: checkedRow?.status_label || result.status_label,
    file_link: checkedRow?.file_link || "",
    downloadable: Boolean(checkedRow?.downloadable || checkedRow?.file_link),
    error: checkedRow?.error || "",
  }
}

function renderApiRunResults(results = [], errorMessage = "") {
  const mount = document.getElementById("apiStatusLog")
  if (!mount) return

  if (errorMessage) {
    mount.innerHTML = `<div class="automation-result error">${reportLaneEscape(errorMessage)}</div>`
    return
  }

  const okCount = results.filter(item => !item.error).length
  mount.innerHTML = `
    <div class="automation-result ok">Đã xử lý ${okCount}/${results.length} yêu cầu tải thẳng.</div>
    <div class="job-list">
      ${results.map(item => `
        <div class="job-card">
          <div class="job-card-head">
            <div>
              <b>${reportLaneEscape(item.shop)}</b>
              <span>${reportLaneEscape(item.label)}</span>
            </div>
            <span class="job-status ${item.error ? 'failed' : (item.downloadable ? 'completed' : 'running')}">
              ${reportLaneEscape(item.error ? 'Lỗi' : item.status_label || 'Đã tạo')}
            </span>
          </div>
          <div class="job-meta">
            <span>${reportLaneEscape(item.fromDate)} → ${reportLaneEscape(item.toDate)}</span>
            <span>${item.income_report_id ? `ID ${reportLaneEscape(item.income_report_id)}` : 'Chưa có ID file'}</span>
            <span>Tải thẳng</span>
          </div>
          ${item.error ? `<div class="job-log">${reportLaneEscape(item.error)}</div>` : ''}
          ${item.file_link ? `<div class="job-actions"><a class="btn-link" href="${reportLaneEscape(item.file_link)}" target="_blank" rel="noopener">Mở file</a></div>` : ''}
        </div>
      `).join("")}
    </div>`
}

async function createApiReport() {
  const button = document.getElementById("btnCreateApiReport")
  const oldText = button?.textContent || ""
  if (button) {
    button.disabled = true
    button.textContent = "Đang tải..."
  }

  try {
    const jobs = buildApiJobs()
    const platform = document.getElementById("apiPlatform")?.value || "shopee"
    const taskType = document.getElementById("apiTaskType")?.value || ""
    if (platform !== "shopee" || taskType !== "doanh_thu") {
      throw new Error("Hiện tại chỉ có Shopee doanh thu tải thẳng được trên màn này.")
    }
    const results = []
    for (const job of jobs) results.push(await callShopeeIncomeReport(job))
    renderApiRunResults(results)
    reportLaneToast(`Đã chạy ${results.length} yêu cầu tải thẳng`)
  } catch (error) {
    renderApiRunResults([], error.message || "Không tải thẳng được.")
    reportLaneToast(error.message || "Không tải thẳng được.", "error")
  } finally {
    if (button) {
      button.disabled = false
      button.textContent = oldText || "Tải thẳng bằng API"
    }
  }
}

function renderLaneOverview() {
  const mount = document.getElementById("reportLaneOverview")
  if (!mount) return

  if (!reportLaneState.platforms.length) {
    mount.innerHTML = '<div class="report-history-empty">Chưa tải được cách lấy báo cáo.</div>'
    return
  }

  mount.innerHTML = `
    <div class="report-lane-board">
      ${reportLaneState.platforms.map(platform => `
        <section class="report-lane-platform">
          <div class="report-lane-platform__head">
            <div>
              <strong>${reportLaneEscape(platform.platform_label)}</strong>
              <small>${platform.summary.api_shop_count} shop tải thẳng được · ${platform.summary.browser_shop_count} shop cần bot</small>
            </div>
          </div>
          <div class="report-lane-table">
            <div class="report-lane-row report-lane-row--head">
              <span>Shop</span>
              <span>Doanh thu</span>
              <span>Hóa đơn và phí</span>
              <span>Đơn hàng</span>
            </div>
            ${platform.shops.map(shop => `
              <div class="report-lane-row">
                <div class="report-lane-shop">
                  <strong>${reportLaneEscape(shop.shop_display_name || shop.shop_name)}</strong>
                  <small>${reportLaneEscape(shop.api_status_label || shop.api_status || '')}</small>
                </div>
                ${REPORT_TASK_ORDER.map(task => {
                  const lane = reportLaneInfo(shop, task)
                  return `
                    <div class="report-lane-cell" title="${reportLaneEscape(lane?.operator_message || '')}">
                      <span class="report-lane-chip report-lane-chip--${reportLaneEscape(lane?.lane || 'not_supported')}">${reportLaneEscape(lane?.lane_label || 'Chưa hỗ trợ')}</span>
                    </div>`
                }).join("")}
              </div>
            `).join("")}
          </div>
        </section>
      `).join("")}
    </div>`
}

async function loadReportLanes() {
  try {
    const response = await fetch(`${REPORT_API_BASE}/api/reports/capabilities?t=${Date.now()}`)
    const data = await response.json()
    if (!response.ok || data.status !== "ok") throw new Error(data.error || data.message || "Không tải được cách lấy báo cáo.")
    reportLaneState.generatedAt = data.generated_at || ""
    reportLaneState.platforms = Array.isArray(data.platforms) ? data.platforms : []
    renderLaneOverview()
    renderApiPlatformButtons()
    onApiPlatformChange()
    window.dispatchEvent(new CustomEvent("report-lanes-loaded", { detail: reportLaneState }))
  } catch (error) {
    const mount = document.getElementById("reportLaneOverview")
    if (mount) mount.innerHTML = `<div class="automation-result error">${reportLaneEscape(error.message || "Không tải được cách lấy báo cáo.")}</div>`
  }
}

window.getReportLaneEligibleShops = reportLaneEligibleShops
window.getReportLaneTaskOptions = reportLaneTaskOptions
window.getReportLaneDataEligibleShops = reportLaneDataEligibleShops
window.getReportLaneDataTaskOptions = reportLaneDataTaskOptions
window.setApiPlatform = setApiPlatform
window.onApiPlatformChange = onApiPlatformChange
window.onApiTaskChange = onApiTaskChange
window.onApiTimeModeChange = onApiTimeModeChange
window.createApiReport = createApiReport
window.refreshReportLanes = loadReportLanes

onApiTimeModeChange()
loadReportLanes()
