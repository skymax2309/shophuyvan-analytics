const API = "https://huyvan-worker-api.nghiemchihuy.workers.dev"
const LOCAL_HELPER = "http://127.0.0.1:8765"

const PLATFORM_LABELS = {
  shopee: "Shopee",
  lazada: "Lazada",
  tiktok: "TikTok",
  all: "Tất cả sàn",
}

let apiShopsData = []
const REPORT_WORKER_STATUS_REFRESH_MS = 15000
const reportBotHelpers = window.reportBotHelpers
if (!reportBotHelpers) throw new Error("Thiếu helper report bot.")
const {
  parseJobPayload,
  operatorLogMessage,
  reportJobStatusLabel,
  reportJobStatusClass,
} = reportBotHelpers

let reportWorkerUiState = {
  available: false,
  running: false,
  blocked: false,
  message: "Đang kiểm tra bot trên máy này...",
  cleanup: false,
}

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
}

function normalizePlatform(value) {
  return String(value || "").trim().toLowerCase()
}

function getShopName(shop) {
  return String(shop?.shop_name || shop?.user_name || "").trim()
}

function isGeneratedShopName(shop) {
  const platform = normalizePlatform(shop?.platform || "shopee")
  const name = getShopName(shop)
  if (!platform || !name) return false

  if (platform === "shopee") return /^shopee\s+\d+$/i.test(name)
  if (platform === "lazada") return /^lazada\s+\d+$/i.test(name)
  if (platform === "tiktok") return /^tiktok\s+\d+$/i.test(name)
  return new RegExp(`^${platform.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s+\\d+$`, "i").test(name)
}

function dedupeVisibleShops(shops) {
  const platformsWithNamedShop = new Set(
    shops
      .filter(shop => !isGeneratedShopName(shop))
      .map(shop => normalizePlatform(shop.platform || "shopee"))
  )
  const seen = new Set()

  return shops.filter(shop => {
    const platform = normalizePlatform(shop.platform || "shopee")
    const name = getShopName(shop)
    if (!name) return false

    if (isGeneratedShopName(shop) && platformsWithNamedShop.has(platform)) return false

    const key = `${platform}|${name}`.toLowerCase()
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

function getPlatformLabel(platform) {
  return PLATFORM_LABELS[normalizePlatform(platform)] || String(platform || "").toUpperCase()
}

function getShopsByPlatform(platform, includeAll = false) {
  const normalized = normalizePlatform(platform)
  return apiShopsData
    .filter(shop => {
      const shopPlatform = normalizePlatform(shop.platform || "shopee")
      return includeAll && !normalized ? true : shopPlatform === normalized
    })
    .sort((a, b) => String(a.shop_name || "").localeCompare(String(b.shop_name || ""), "vi"))
}

function setActivePlatformButtons(group, platform) {
  const normalized = normalizePlatform(platform)
  document.querySelectorAll(`[data-platform-group="${group}"]`).forEach(btn => {
    btn.classList.toggle("is-active", normalizePlatform(btn.dataset.platform) === normalized)
  })
}

function fillShopSelect(selectId, platform, placeholder, includeAllOption = false) {
  const select = document.getElementById(selectId)
  if (!select) return

  const current = select.value
  const shops = getShopsByPlatform(platform, includeAllOption)
  const firstOption = `<option value="">${placeholder}</option>`
  select.innerHTML = firstOption + shops.map(shop => {
    const platformLabel = getPlatformLabel(shop.platform || platform)
    const name = escapeHtml(shop.shop_name || shop.user_name || "")
    return `<option value="${name}">[${platformLabel}] ${name}</option>`
  }).join("")

  if ([...select.options].some(option => option.value === current)) select.value = current
}

function refreshUploadShopSelect() {
  const platform = document.getElementById("selPlatform")?.value || "shopee"
  fillShopSelect("inpShop", platform, "-- Chọn shop --")
  setActivePlatformButtons("upload", platform)
}

function refreshHistoryShopSelect() {
  const platform = document.getElementById("filterPlatform")?.value || ""
  fillShopSelect("filterShop", platform, "Tất cả shop", true)
  setActivePlatformButtons("history", platform || "all")
}

function setUploadPlatform(platform) {
  const select = document.getElementById("selPlatform")
  if (select) select.value = normalizePlatform(platform)
  refreshUploadShopSelect()
}

function setHistoryPlatform(platform) {
  const value = normalizePlatform(platform)
  const select = document.getElementById("filterPlatform")
  if (select) select.value = value === "all" ? "" : value
  refreshHistoryShopSelect()
  if (typeof loadHistory === "function") loadHistory()
}

function setBotPlatform(platform) {
  const select = document.getElementById("botPlatform")
  if (select) select.value = normalizePlatform(platform)
  onBotPlatformChange()
}

async function loadShops() {
  try {
    const res = await fetch(API + "/api/shops?t=" + Date.now())
    if (!res.ok) throw new Error("Không tải được danh sách shop")

    const oldNames = ["Huy Vân Store Q.Bình Tân", "shophuyvan.vn", "KHOGIADUNGHUYVAN", "ShopHuyVan"]
    const normalizedShops = (await res.json())
      .filter(shop => shop && !oldNames.includes(shop.shop_name))
      .map(shop => ({
        ...shop,
        platform: normalizePlatform(shop.platform || "shopee"),
      }))
    apiShopsData = dedupeVisibleShops(normalizedShops)

    refreshUploadShopSelect()
    refreshHistoryShopSelect()
    onBotPlatformChange()
  } catch (error) {
    console.error("Lỗi tải danh sách shop:", error)
    const botShopBox = document.getElementById("botShopCheckboxes")
    if (botShopBox) botShopBox.innerHTML = '<span class="muted-text">Không tải được danh sách shop.</span>'
  }
}

function selectAllShops() {
  document.querySelectorAll(".bot-shop-cb").forEach(cb => { cb.checked = true })
}

function clearAllShops() {
  document.querySelectorAll(".bot-shop-cb").forEach(cb => { cb.checked = false })
}

function getSelectedShops() {
  return [...document.querySelectorAll("#botShopCheckboxes input[type='checkbox']:checked")]
    .map(cb => cb.value)
    .filter(Boolean)
}

function onBotTimeModeChange() {
  const mode = document.querySelector('input[name="botTimeMode"]:checked')?.value || "month"
  const monthMode = document.getElementById("botMonthMode")
  const dayMode = document.getElementById("botDayMode")
  if (monthMode) monthMode.style.display = mode === "month" ? "flex" : "none"
  if (dayMode) dayMode.style.display = mode === "day" ? "flex" : "none"

  const taskSel = document.getElementById("botTaskType")
  if (!taskSel) return
  if (mode === "day") {
    taskSel.value = "don_hang"
    taskSel.disabled = true
  } else {
    taskSel.disabled = false
  }
}

function renderBotShopCheckboxes(platform) {
  const el = document.getElementById("botShopCheckboxes")
  if (!el) return

  const taskType = document.getElementById("botTaskType")?.value || "all"
  const laneShops = typeof window.getReportLaneEligibleShops === "function"
    ? window.getReportLaneEligibleShops({ platform, taskType, lane: "browser_bot" })
    : []
  const shops = laneShops.length
    ? laneShops.map(shop => ({
        platform: shop.platform,
        shop_name: shop.shop_name,
        user_name: shop.shop_name,
        report_lane_message: shop.report_lanes?.find(item => {
          if (taskType === "all") return item.lane === "browser_bot"
          return item.report_key === taskType && item.lane === "browser_bot"
        })?.operator_message || ""
      }))
    : getShopsByPlatform(platform)
  if (!shops.length) {
    el.innerHTML = '<span class="muted-text">Không có shop thuộc sàn này.</span>'
    return
  }

  el.innerHTML = shops.map(shop => {
    const name = escapeHtml(shop.shop_name || shop.user_name || "")
    const platformLabel = getPlatformLabel(shop.platform)
    const laneMessage = escapeHtml(shop.report_lane_message || "")
    return `
      <label class="shop-check">
        <span class="shop-check-main">
          <input type="checkbox" value="${name}" class="bot-shop-cb" checked>
          <span class="shop-check-platform">${platformLabel}</span>
          <span>${name}</span>
        </span>
        ${laneMessage ? `<small class="shop-check-note">${laneMessage}</small>` : ""}
      </label>`
  }).join("")
}

function updateBotTaskOptions(platform) {
  const taskSel = document.getElementById("botTaskType")
  if (!taskSel) return

  const laneOptions = typeof window.getReportLaneTaskOptions === "function"
    ? window.getReportLaneTaskOptions(platform, "browser_bot")
    : []
  if (laneOptions.length) {
    const current = taskSel.value
    taskSel.innerHTML = [
      { value: "all", label: "Tất cả báo cáo còn đi bot" },
      ...laneOptions
    ].map(item => `<option value="${item.value}">${item.label}</option>`).join("")
    if ([...taskSel.options].some(option => option.value === current)) taskSel.value = current
    onBotTimeModeChange()
    return
  }

  const optionsByPlatform = {
    shopee: [
      { value: "all", label: "Tất cả báo cáo" },
      { value: "doanh_thu", label: "Doanh thu" },
      { value: "hoa_don", label: "Quảng cáo & phí" },
      { value: "don_hang", label: "Đơn hàng" },
    ],
    lazada: [
      { value: "all", label: "Tất cả báo cáo" },
      { value: "doanh_thu", label: "Doanh thu PDF" },
      { value: "hoa_don", label: "Hóa đơn" },
      { value: "don_hang", label: "Đơn hàng CSV" },
    ],
    tiktok: [
      { value: "all", label: "Tất cả báo cáo" },
      { value: "doanh_thu", label: "Doanh thu Excel" },
      { value: "hoa_don", label: "Hóa đơn phí sàn" },
      { value: "don_hang", label: "Đơn hàng" },
    ],
  }

  const current = taskSel.value
  const options = optionsByPlatform[normalizePlatform(platform)] || optionsByPlatform.shopee
  taskSel.innerHTML = options.map(item => `<option value="${item.value}">${item.label}</option>`).join("")
  if (options.some(item => item.value === current)) taskSel.value = current
  onBotTimeModeChange()
}

function renderBotPlatformHelp(platform) {
  const mount = document.getElementById("botPlatformHelp")
  if (!mount) return
  const normalized = normalizePlatform(platform)
  if (normalized === "shopee") {
    mount.textContent = "Shopee ở mục này chỉ còn phần cần bot để lấy file gốc. Nếu chỉ cần xem Hóa đơn/phí hoặc Đơn hàng đã chuẩn hóa thì dùng mục 'Dữ liệu đã chuẩn hóa' ở bên trên."
    return
  }
  if (normalized === "lazada") {
    mount.textContent = "Lazada trên màn này vẫn lấy file bằng bot trình duyệt. API hiện chỉ dùng để đối chiếu nội bộ, chưa tải thẳng file tháng ngay tại đây."
    return
  }
  if (normalized === "tiktok") {
    mount.textContent = "TikTok trên màn này vẫn dùng bot hoặc thao tác tay. Chưa có dữ liệu đã chuẩn hóa để thay cho bot."
    return
  }
  mount.textContent = ""
}

function onBotPlatformChange() {
  const platform = document.getElementById("botPlatform")?.value || "shopee"
  setActivePlatformButtons("bot", platform)
  updateBotTaskOptions(platform)
  renderBotShopCheckboxes(platform)
  renderBotPlatformHelp(platform)
}

function readAutomationPayload(shop, month, year, taskType, timeMode, fromDate, toDate, schedule) {
  return {
    source: "report-upload-web",
    run_mode: "browser_bot_required",
    worker: "auto-ecom-data-center",
    note: "Tải báo cáo từ Seller Center cần bot trên máy này và Chrome thật.",
    shop,
    time_mode: timeMode,
    month,
    year,
    task_type: taskType,
    from_date: fromDate || null,
    to_date: toDate || null,
    scheduled_at: schedule || null,
  }
}

function getReportWorkerBlockMessage() {
  return String(reportWorkerUiState.message || "").trim() || "Bot báo cáo đang chạy, không mở thêm phiên thứ 2."
}

function renderReportWorkerState() {
  const mount = document.getElementById("reportWorkerState")
  if (!mount) return

  let tone = "pending"
  let badge = "Đang kiểm tra"
  let detail = "Đang kiểm tra bot trên máy này..."

  if (!reportWorkerUiState.available) {
    tone = "error"
    badge = "Chưa kết nối"
    detail = reportWorkerUiState.message || "Không thấy bot trên máy này."
  } else if (reportWorkerUiState.blocked || reportWorkerUiState.running) {
    tone = "running"
    badge = "Đang chạy"
    detail = getReportWorkerBlockMessage()
  } else if (reportWorkerUiState.cleanup) {
    tone = "ready"
    badge = "Sẵn sàng"
    detail = "Hệ thống vừa dọn phiên cũ bị tắt ngang. Có thể chạy lại."
  } else {
    tone = "ready"
    badge = "Sẵn sàng"
    detail = "Bot trên máy này đang rảnh. Có thể nhận lệnh mới."
  }

  mount.className = `report-worker-state report-worker-state--${tone}`
  mount.innerHTML = `
    <span class="report-worker-state__badge">${escapeHtml(badge)}</span>
    <div class="report-worker-state__body">
      <strong>Trạng thái bot</strong>
      <span>${escapeHtml(detail)}</span>
    </div>`
}

function applyReportWorkerActionState() {
  const blocked = Boolean(reportWorkerUiState.blocked)
  const blockedMessage = getReportWorkerBlockMessage()
  const createBtn = document.getElementById("btnCreateJob")

  if (createBtn) {
    const busy = createBtn.dataset.busy === "1"
    createBtn.disabled = busy || blocked
    createBtn.title = blocked ? blockedMessage : ""
  }

  document.querySelectorAll('[data-report-run-now="1"]').forEach(button => {
    button.disabled = blocked
    button.title = blocked ? blockedMessage : ""
  })
}

function setCreateJobBusy(isBusy) {
  const button = document.getElementById("btnCreateJob")
  if (!button) return
  button.dataset.busy = isBusy ? "1" : "0"
  applyReportWorkerActionState()
}

function localHelperErrorMessage(error, fallback) {
  const message = String(error?.message || "").trim()
  return message || fallback
}

function ensureReportWorkerNotBlocked(statusEl) {
  if (!reportWorkerUiState.blocked) return true
  const message = getReportWorkerBlockMessage()
  if (statusEl) statusEl.innerHTML = `<div class="automation-result error">${escapeHtml(message)}</div>`
  showToast(message, "error")
  return false
}

async function loadLocalHelperStatus() {
  try {
    const res = await fetch(LOCAL_HELPER + "/report-status?t=" + Date.now(), { cache: "no-store" })
    const data = await res.json()
    const gate = data.report_worker_gate || {}
    const cleanup = gate.cleanup || {}

    reportWorkerUiState = {
      available: true,
      running: Boolean(data.report_worker_running),
      blocked: Boolean(gate.blocked || data.report_worker_running),
      message: String(gate.message || "").trim(),
      cleanup: Boolean(cleanup.status_cleared || cleanup.launch_lock_cleared),
    }
  } catch (error) {
    reportWorkerUiState = {
      available: false,
      running: false,
      blocked: false,
      message: "Không thấy bot trên máy này. Hãy mở bot báo cáo trước khi chạy.",
      cleanup: false,
    }
  }

  renderReportWorkerState()
  applyReportWorkerActionState()
}

async function triggerLocalReportBot(jobIds = [], options = {}) {
  throw new Error("Tính năng tải báo cáo sàn đã chuyển hẳn sang dự án S2A. ShopHuyVan không kích hoạt tải báo cáo sàn.")
}

async function runReportBotNow(jobId = null) {
  const message = "Tính năng tải báo cáo sàn tự động và thủ công đã được chuyển hẳn sang dự án S2A. ShopHuyVan không còn kích hoạt bot tải báo cáo."
  showToast(message, "error")
  const status = document.getElementById("botStatusLog")
  if (status) status.innerHTML = `<div class="automation-result error">${escapeHtml(message)}</div>`
}

async function createAutomationJob() {
  const message = "Tính năng tạo lệnh tải báo cáo sàn đã được chuyển hẳn sang dự án S2A. ShopHuyVan chỉ phục vụ xem lịch sử các tệp đã tải và quản lý đơn hàng, kho, vận hành."
  showToast(message, "error")
  const status = document.getElementById("botStatusLog")
  if (status) status.innerHTML = `<div class="automation-result error">${escapeHtml(message)}</div>`
}

function showToast(msg, type = "info") {
  const t = document.createElement("div")
  t.className = type === "error" ? "toast toast--error" : "toast"
  t.textContent = msg
  document.body.appendChild(t)
  setTimeout(() => t.remove(), 2500)
}

async function loadJobProgress() {
  if (document.visibilityState !== "visible") return
  const el = document.getElementById("jobProgressList")
  if (!el) return

  try {
    const res = await fetch(API + "/api/jobs?mode=monitor&t=" + Date.now())
    const jobs = await res.json()
    if (!jobs.length) {
      el.innerHTML = '<div class="empty-state">Chưa có lệnh bot nào.</div>'
      return
    }

    el.innerHTML = `
      <div class="job-list">
        ${jobs.map(job => {
          const payload = parseJobPayload(job.payload)
          const mode = payload.run_mode === "browser_bot_required" ? "Bot trình duyệt" : "Lệnh hệ thống"
          const scheduled = job.scheduled_at ? String(job.scheduled_at).replace("T", " ") : "Chạy ngay khi bot quét"
          const dateRange = job.from_date && job.to_date
            ? `${escapeHtml(job.from_date)} → ${escapeHtml(job.to_date)}`
            : `T${escapeHtml(job.month)}/${escapeHtml(job.year)}`
          const jobStatus = String(job.status || "pending").toLowerCase()
          const logMessage = operatorLogMessage(job)
          const canRunNow = ["pending", "queued", "failed", "runner_timeout", "runner_requires_login"].includes(jobStatus)
          const runLabel = jobStatus === "failed" ? "Chạy lại" : "Chạy bot ngay"
          const runBlocked = reportWorkerUiState.blocked
          const runBlockedTitle = runBlocked ? escapeHtml(getReportWorkerBlockMessage()) : ""
          return `
            <div class="job-card">
              <div class="job-card-head">
                <div>
                  <b>${escapeHtml(job.shop_name)}</b>
                  <span>${getPlatformLabel(job.platform)} · ${escapeHtml(job.task_type || "all")}</span>
                </div>
                <span class="job-status ${reportJobStatusClass(job.status)}">${reportJobStatusLabel(job.status)}</span>
              </div>
              <div class="job-meta">
                <span>${dateRange}</span>
                <span>${escapeHtml(scheduled)}</span>
                <span>${escapeHtml(mode)}</span>
              </div>
              ${logMessage ? `<div class="job-log">${escapeHtml(logMessage)}</div>` : ""}
              <div class="job-actions">
                <span class="rp-retired-tag" style="font-size:12px;color:#94a3b8;">Đã chuyển S2A</span>
                <button onclick="deleteJob(${Number(job.id)})" class="btn-link-danger">Xóa lệnh</button>
              </div>
            </div>`
        }).join("")}
      </div>`
    applyReportWorkerActionState()
  } catch (error) {
    el.innerHTML = '<div class="automation-result error">Không thể tải trạng thái bot.</div>'
  }
}

async function deleteJob(id) {
  const approved = typeof window.reportConfirmAction === "function"
    ? await window.reportConfirmAction({
        title: "Xóa lệnh",
        message: "Bạn có chắc muốn xóa lệnh này không?",
        danger: true,
        confirmText: "Xóa"
      })
    : window.confirm("Bạn có chắc muốn xóa lệnh này không?")
  if (!approved) return

  try {
    const res = await fetch(API + "/api/jobs/" + id, { method: "DELETE" })
    const data = await res.json()
    if (data.status === "ok") {
      showToast("Đã xóa lệnh bot")
      loadJobProgress()
    } else {
      showToast("Không xóa được lệnh: " + (data.error || "unknown"), "error")
    }
  } catch (error) {
    showToast("Không xóa được lệnh: " + error.message, "error")
  }
}

function initReportAutomationUi() {
  const currentYear = String(new Date().getFullYear())
  const yearSelect = document.getElementById("botYear")
  if (yearSelect && [...yearSelect.options].some(option => option.value === currentYear)) {
    yearSelect.value = currentYear
  }

  document.getElementById("selPlatform")?.addEventListener("change", refreshUploadShopSelect)
  document.getElementById("filterPlatform")?.addEventListener("change", refreshHistoryShopSelect)
  document.getElementById("botPlatform")?.addEventListener("change", onBotPlatformChange)

  setActivePlatformButtons("upload", document.getElementById("selPlatform")?.value || "shopee")
  setActivePlatformButtons("history", document.getElementById("filterPlatform")?.value || "all")
  setActivePlatformButtons("bot", document.getElementById("botPlatform")?.value || "shopee")
  renderReportWorkerState()
  applyReportWorkerActionState()
}

window.reportApiShops = () => apiShopsData

initReportAutomationUi()
window.addEventListener("report-lanes-loaded", () => {
  onBotPlatformChange()
})
setInterval(() => {
  if (document.visibilityState === "visible") loadJobProgress()
}, 30000)
setInterval(loadLocalHelperStatus, REPORT_WORKER_STATUS_REFRESH_MS)
loadLocalHelperStatus()
loadJobProgress()
loadShops()
