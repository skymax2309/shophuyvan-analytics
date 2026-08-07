let selectedFiles = []

// Kéo thả file báo cáo
const dropzone = document.getElementById("dropzone")
const fileInput = document.getElementById("fileInput")

dropzone.addEventListener("dragover", e => { e.preventDefault(); dropzone.classList.add("drag") })
dropzone.addEventListener("dragleave", () => dropzone.classList.remove("drag"))
dropzone.addEventListener("drop", e => {
  e.preventDefault()
  dropzone.classList.remove("drag")
  addFiles([...e.dataTransfer.files])
})
fileInput.addEventListener("change", () => addFiles([...fileInput.files]))

function addFiles(files) {
  files.forEach(f => {
    if (!selectedFiles.find(x => x.name === f.name)) selectedFiles.push(f)
  })
  renderFileList()
}

function removeFile(name) {
  selectedFiles = selectedFiles.filter(f => f.name !== name)
  renderFileList()
}

function renderFileList() {
  const el = document.getElementById("fileList")
  if (!selectedFiles.length) { el.innerHTML = ""; return }

  el.innerHTML = selectedFiles.map(f => `
    <div class="file-item">
      <span class="file-icon">${f.name.endsWith(".pdf") ? "PDF" : "FILE"}</span>
      <div class="file-info">
        <div class="file-name">${f.name}</div>
        <div class="file-meta">${(f.size / 1024).toFixed(1)} KB</div>
      </div>
      <button class="file-remove" onclick="removeFile('${f.name}')">X</button>
    </div>
  `).join("")
}

// Upload file và gửi dữ liệu để chuẩn hóa
async function uploadAll() {
  if (!selectedFiles.length) {
    if (typeof showToast === "function") showToast("Chọn file trước.", "error")
    return
  }

  const btn = document.getElementById("btnUpload")
  const log = document.getElementById("uploadLog")
  btn.disabled = true
  log.classList.add("show")
  log.innerHTML = ""

  const platform = document.getElementById("selPlatform").value
  const type     = document.getElementById("selType").value
  const shop     = document.getElementById("inpShop").value.trim()

  for (const file of selectedFiles) {
    log.innerHTML += `Đang đọc <b>${file.name}</b>...<br>`

    try {
      let result
      let newName

      // TikTok Excel: parse ở client trước
      if (platform === "tiktok" && (file.name.endsWith(".xlsx") || file.name.endsWith(".csv"))) {
        if (type === "orders") {
          // Đơn hàng TikTok → import vào orders_v2
          const month     = detectMonthFromName(file.name)
          const cleanShop = (shop || "SHOP").replace(/\s+/g, "-").toUpperCase()
          newName = `TIKTOK_${cleanShop}_${month}_donhang.xlsx`
          log.innerHTML += `Đổi tên → <b>${newName}</b><br>`
          const { orders, items } = await parseTiktokOrderExcel(file)
          // Gán shop vào từng order
          orders.forEach(o => o.shop = shop)
          log.innerHTML += `Parse được <b>${orders.length}</b> đơn, <b>${items.length}</b> SKU line...<br>`
          const res = await fetch(API + "/api/import-orders-v2", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ orders, items })
          })
          result = await res.json()
          if (result.status === "ok") {
            log.innerHTML += `Thành công: import <b>${result.imported_orders}</b> đơn, <b>${result.imported_items}</b> SKU line<br>`
          } else {
            log.innerHTML += `Lỗi import: ${result.error || "Unknown"}<br>`
          }
          continue
        }
        const tiktokData = await parseTiktokExcelClient(file)
        const missingRequired = Array.isArray(tiktokData._missing_required_fields)
          ? tiktokData._missing_required_fields
          : []
        if (missingRequired.length) {
          const readableMissing = missingRequired.join(", ")
          throw new Error(`Không đọc đủ số liệu bắt buộc của file TikTok (${readableMissing}). Hãy tải lại đúng file Doanh thu từ Seller Center.`)
        }
        // Tên Excel: lấy tháng từ sheet Reports
        const month      = tiktokData._month || detectMonthFromName(file.name)
        const cleanShop  = (shop || "SHOP").replace(/\s+/g, "-").toUpperCase()
        newName = `TIKTOK_${cleanShop}_${month}_doanh-thu.xlsx`
        log.innerHTML += `Đổi tên → <b>${newName}</b><br>`
        result = await uploadTiktokJson(new File([file], newName, { type: file.type }), tiktokData, platform, shop, type)
      } else if (platform === "shopee" && type === "income" && file.name.toLowerCase().endsWith(".xlsx")) {
        if (!window.ShopeeIncomeParser || typeof window.ShopeeIncomeParser.parseFile !== "function") {
          throw new Error("Chưa tải được bộ đọc báo cáo Shopee. Vui lòng tải lại trang.")
        }
        const shopeeData = await window.ShopeeIncomeParser.parseFile(file, XLSX, window.JSZip)
        const month = detectMonthFromName(file.name)
        const cleanShop = (shop || "SHOP").replace(/\s+/g, "-").toUpperCase()
        newName = `SHOPEE_${cleanShop}_${month}_doanh-thu.xlsx`
        log.innerHTML += `Đã đọc Summary · Đổi tên → <b>${newName}</b><br>`
        result = await uploadTiktokJson(new File([file], newName, { type: file.type }), shopeeData, platform, shop, type)
      } else {
        // PDF: extract text → smart rename → parse
        if (!file.name.toLowerCase().endsWith(".pdf")) {
          throw new Error("Định dạng file này chưa có bộ đọc số liệu phù hợp; file chưa được lưu.")
        }
        const pdfText    = await extractPdfTextClient(file)
        newName          = smartRename(pdfText, file.name, platform, shop, type)

        log.innerHTML += `Đổi tên → <b>${newName}</b><br>`

        const formData    = new FormData()
        const renamedFile = new File([file], newName, { type: file.type })
        formData.append("file", renamedFile)
        formData.append("platform", platform)
        formData.append("shop", shop)
        formData.append("report_type", type)
        formData.append("pdf_text", pdfText)

        const controller = new AbortController()
        const timeout = setTimeout(() => controller.abort(), 30000)
        try {
          const res = await fetch(API + "/api/upload-report", { method: "POST", body: formData, signal: controller.signal })
          result = await res.json()
        } finally {
          clearTimeout(timeout)
        }
      }

      if (result.status === "ok") {
        log.innerHTML += `Thành công: <b>${file.name}</b> → ${result.r2_key}<br>`
        log.innerHTML += renderParsed(result.parsed)
      } else {
        log.innerHTML += `Lỗi: ${result.error || "Unknown"}<br>`
      }
    } catch(e) {
      log.innerHTML += `Lỗi ${file.name}: ${e.message}<br>`
    }
  }

  selectedFiles = []
  renderFileList()
  btn.disabled = false
  loadHistory()
}

// ── Đặt tên file thông minh dựa vào nội dung PDF ─────────────────────
function smartRename(pdfText, filename, platform, shop, type) {
  const ext       = filename.split(".").pop().toLowerCase()
  const cleanShop = (shop || "SHOP").replace(/\s+/g, "-").toUpperCase()

  // ── Detect tháng từ NỘI DUNG PDF ─────────────────────────────────
  let month = ""

  // Shopee: "tháng 02 năm (year) 2026" hoặc "02/2026"
  const mShopee = pdfText.match(/(\d{2})\/(\d{4})_/) || pdfText.match(/tháng\s+(\d{2}).*?n[aă]m.*?(\d{4})/i)
  if (mShopee) month = `${mShopee[2]}-${mShopee[1]}`

  // TikTok Tax Invoice: "Period : Jan 1, 2026 - Jan 31, 2026"
  if (!month) {
    const mTikPeriod = pdfText.match(/Period\s*:\s*(\w+)\s+\d+,\s*(\d{4})/)
    if (mTikPeriod) {
      const months = {Jan:"01",Feb:"02",Mar:"03",Apr:"04",May:"05",Jun:"06",
                      Jul:"07",Aug:"08",Sep:"09",Oct:"10",Nov:"11",Dec:"12"}
      month = `${mTikPeriod[2]}-${months[mTikPeriod[1]] || "01"}`
    }
  }

  // Lazada: "tháng 02/2026 (02/02/2026 - 08/02/2026)"
  if (!month) {
    const mLaz = pdfText.match(/tháng\s+(\d{2})\/(\d{4})/)
    if (mLaz) month = `${mLaz[2]}-${mLaz[1]}`
  }

  // Fallback từ tên file
  if (!month) month = detectMonthFromName(filename)

  // ── Detect loại phí từ NỘI DUNG ──────────────────────────────────
  // Nếu user đã chọn đúng loại, dùng luôn không cần detect
  if (type === "phi-dau-thau") return `${platform.toUpperCase()}_${cleanShop}_${month}_phi-dau-thau.${ext}`

  let feeType = type  // default: income / expense / orders

  if (type === "expense" || type === "income") {
    // Shopee hóa đơn chi phí
    if (pdfText.includes("Phí hoa hồng cố định") && pdfText.includes("PiShip")) {
      feeType = "phi-san"  // Phí sàn tổng hợp
    } else if (pdfText.includes("đấu thầu từ khóa") || pdfText.includes("Paid Ads")) {
      feeType = "phi-dau-thau"
    } else if (pdfText.includes("Phí rút tiền") || pdfText.includes("Withdrawal Fee")) {
      feeType = "phi-rut-tien"
    }
    // TikTok hóa đơn
    else if (pdfText.includes("Tokgistic") || pdfText.includes("Domestic delivery shipping fee")) {
      feeType = "phi-van-chuyen"
    } else if (pdfText.includes("TIKTOK PTE") || pdfText.includes("VNEC")) {
      feeType = "phi-san"
    }
// Lazada hóa đơn (RECESS) — theo tuần
    else if (pdfText.includes("RECESS") || pdfText.includes("VN33W4TIY8")) {
      // Quảng cáo / Trợ hiển thị
      if (pdfText.includes("Trợ Hiển Thị") || pdfText.includes("Sponsored") || pdfText.includes("quảng cáo")) {
        const mWeekAds = pdfText.match(/\((\d{2})\/(\d{2})\/\d{4}\s*-\s*(\d{2})\/(\d{2})\/\d{4}\)/)
                      || pdfText.match(/(\d{2})(\d{2})\d{4}\s*-\s*(\d{2})(\d{2})\d{4}/)
        if (mWeekAds) {
          const startDay = parseInt(mWeekAds[1])
          const weekNum  = startDay <= 7 ? "tuan1" : startDay <= 14 ? "tuan2"
                         : startDay <= 21 ? "tuan3" : "tuan4"
          feeType = `phi-quang-cao-${weekNum}`
        } else {
          feeType = "phi-quang-cao"
        }
      } else {
        // Lấy khoảng thời gian VD: "02/02/2026 - 08/02/2026" → tuan1
        const mWeek = pdfText.match(/\((\d{2})\/(\d{2})\/\d{4}\s*-\s*(\d{2})\/(\d{2})\/\d{4}\)/)
        if (mWeek) {
          const startDay = parseInt(mWeek[1])
          const weekNum  = startDay <= 7 ? "tuan1" : startDay <= 14 ? "tuan2"
                         : startDay <= 21 ? "tuan3" : "tuan4"
          feeType = `phi-san-${weekNum}`
        } else {
          feeType = "phi-san"
        }
      }
    }
	
    // Báo cáo doanh thu Shopee (quyết toán)
    else if (pdfText.includes("Tổng thanh toán đã chuyển") || pdfText.includes("Giá sản phẩm")) {
      feeType = "doanh-thu"
    }
    // Báo cáo doanh thu Lazada
    else if (pdfText.includes("Giá trị sản phẩm") && pdfText.includes("Tổng thanh toán")) {
      feeType = "doanh-thu"
    }
  }

  return `${platform.toUpperCase()}_${cleanShop}_${month}_${feeType}.${ext}`
}

// Detect tháng từ tên file (Đã bọc thép chống nhầm số điện thoại)
function detectMonthFromName(filename) {
  // 1. Chỉ bắt các năm bắt đầu bằng 20 (như 2024, 2025, 2026)
  const m1 = filename.match(/(20\d{2})-(\d{2})/)
  if (m1) return `${m1[1]}-${m1[2]}`
  
  const m3 = filename.match(/(20\d{2})_(\d{2})/)
  if (m3) return `${m3[1]}-${m3[2]}`

  // 2. Bắt định dạng YYYYMMDD (ví dụ: _20260308) nằm sau dấu gạch dưới
  // (TikTok xuất file ngày mùng 8 tháng 3, thì dữ liệu là của tháng 2)
  const m4 = filename.match(/_(20\d{2})(\d{2})(\d{2})(?:_|\.|$)/)
  if (m4) {
    let y = parseInt(m4[1]), mo = parseInt(m4[2]) - 1
    if (mo < 1) { mo = 12; y-- }
    return `${y}-${String(mo).padStart(2,"0")}`
  }

  // 3. Bắt định dạng YYYYMM (ví dụ: _202602) nằm sau dấu gạch dưới
  const m2 = filename.match(/_(20\d{2})(\d{2})(?:_|\.|$)/)
  if (m2) return `${m2[1]}-${m2[2]}`

  // Mặc định lấy tháng hiện tại nếu không tìm thấy
  const now = new Date()
  return `${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,"0")}`
}

async function extractPdfTextClient(file) {
  const buf      = await file.arrayBuffer()
  const pdf      = await pdfjsLib.getDocument({ data: buf }).promise
  const texts    = []
  for (let i = 1; i <= pdf.numPages; i++) {
    const page    = await pdf.getPage(i)
    const content = await page.getTextContent()
    texts.push(content.items.map(t => t.str).join(" "))
  }
  return texts.join("\n")
}

// Parse TikTok Excel ở client qua parser owner dùng chung.
async function parseTiktokExcelClient(file) {
  if (!window.TiktokFinanceParser || typeof window.TiktokFinanceParser.parseFile !== "function") {
    throw new Error("Chưa tải được bộ đọc báo cáo TikTok. Vui lòng tải lại trang.")
  }
  return window.TiktokFinanceParser.parseFile(file, XLSX)
}

async function parseTiktokOrderExcel(file) {
  const buf  = await file.arrayBuffer()
  const wb   = XLSX.read(buf)
  const ws   = wb.Sheets["OrderSKUList"]
  if (!ws) return { orders: [], items: [] }

  const rows = XLSX.utils.sheet_to_json(ws, { defval: "" })
  // Bỏ dòng 2 (mô tả cột)
  const dataRows = rows.filter(r => String(r["Order ID"] || "").length > 5
                                 && String(r["Order ID"] || "") !== "Platform unique order ID.")

  const ordersMap = {}
  const items     = []

  for (const r of dataRows) {
    const order_id     = String(r["Order ID"] || "").trim()
    const status       = String(r["Order Status"] || "").trim()
    const cancelType   = String(r["Cancelation/Return Type"] || "").trim()
    const cancel_reason= String(r["Cancel Reason"] || "").trim()
    const sku          = String(r["Seller SKU"] || "").trim()
    const product_name = String(r["Product Name"] || "").trim()
    const qty          = parseInt(r["Quantity"]) || 1
    const revenue_line = parseFloat(r["SKU Subtotal After Discount"]) || 0
    const order_amount = parseFloat(r["Order Amount"]) || 0

    // Xác định order_type
    let order_type = "normal"
    if (cancelType.toLowerCase().includes("return") || status.toLowerCase().includes("hoàn")) {
      order_type = "return"
    } else if (status.toLowerCase().includes("hủy") || status.toLowerCase().includes("cancel")) {
      order_type = "cancel"
    }

    // Lấy ngày: ưu tiên Paid Time, fallback Created Time
    const rawDate = String(r["Paid Time"] || r["Created Time"] || "").trim()
    // Format: "31/01/2026 23:43:31" → "2026-01-31"
    let order_date = ""
    const dm = rawDate.match(/(\d{2})\/(\d{2})\/(\d{4})/)
    if (dm) order_date = `${dm[3]}-${dm[2]}-${dm[1]}`

    // Gom order
    if (!ordersMap[order_id]) {
      ordersMap[order_id] = {
        order_id, platform: "tiktok", shop: "",
        order_date, order_type,
        revenue: order_amount, raw_revenue: order_amount,
        cancel_reason, return_fee: 0,
        shipped: 0, discount_shop: 0, discount_shopee: 0,
        discount_combo: 0, shipping_return_fee: 0,
      }
    }

    items.push({ order_id, sku, product_name, qty, revenue_line })
  }

  return { orders: Object.values(ordersMap), items }
}

async function uploadTiktokJson(file, tiktokData, platform, shop, type) {
  // Gửi file + parsed JSON lên Worker
  const formData = new FormData()
  formData.append("file", file)
  formData.append("platform", platform)
  formData.append("shop", shop)
  formData.append("report_type", type)
  formData.append("parsed_json", JSON.stringify(tiktokData))

  const res = await fetch(API + "/api/upload-report", { method: "POST", body: formData })
  return res.json()
}

function renderParsed(p) {
  if (!p || !Object.keys(p).length) return ""
  const fmt = n => {
    if (n === null || n === undefined || Number.isNaN(Number(n))) return "--"
    return `${Math.abs(Math.round(Number(n))).toLocaleString("vi-VN")}đ`
  }
  return `
    <div style="margin:6px 0 10px 20px;font-size:12px;color:#555;background:#f9fafb;padding:10px;border-radius:6px">
      Doanh thu: <b>${fmt(p.gross_revenue)}</b> &nbsp;|&nbsp;
      Phí sàn: <b>${fmt(p.fee_total)}</b> &nbsp;|&nbsp;
      Thuế: <b>${fmt(p.tax_total)}</b> &nbsp;|&nbsp;
      Về túi: <b>${fmt(p.total_payout)}</b>
    </div>`
}

