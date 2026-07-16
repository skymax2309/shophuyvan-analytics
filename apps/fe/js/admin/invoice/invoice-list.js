async function loadInvoices() {
  const el = document.getElementById("inv-list")
  if (!el) return
  el.innerHTML = '<div class="invoice-state invoice-state-loading">Đang tải hóa đơn đã lưu...</div>'
  try {
    _allInvoices = await fetch(API + "/api/invoices?all=1").then(r => r.json())
    renderInvoiceList(_allInvoices)
    if (typeof loadInvoiceOverview === "function") loadInvoiceOverview()
  } catch (e) {
    el.innerHTML = `<div class="invoice-state invoice-state-error">Không tải được danh sách hóa đơn. ${invoiceEsc(e.message)}</div>`
  }
}

function invoiceEsc(value) {
  if (typeof escapeInvoiceHtml === "function") return escapeInvoiceHtml(value)
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;")
}

function invoiceAttr(value) {
  return invoiceEsc(value).replace(/`/g, "&#096;")
}

function invoiceJsArg(value) {
  return invoiceEsc(JSON.stringify(String(value || "")))
}

function invoiceMoney(value) {
  return `${Number(value || 0).toLocaleString("vi-VN")}đ`
}

function invoiceText(value, fallback = "Chưa có dữ liệu") {
  const text = String(value ?? "").trim()
  return text ? text : fallback
}

function invoiceNormalizeSearch(value = "") {
  return String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim()
}

function invoiceItems(inv) {
  try {
    const items = JSON.parse(inv.items_json || "[]")
    return Array.isArray(items) ? items : []
  } catch {
    return []
  }
}

async function downloadAllInvoicesZip() {
  const btn = document.getElementById("btn-download-all-inv")
  if (!btn) return
  btn.disabled = true
  btn.textContent = "Đang tải danh sách..."

  try {
    const all = await fetch(API + "/api/invoices?all=1").then(r => r.json())
    if (!all.length) {
      showToast("Chưa có hóa đơn nào để tải.", true)
      return
    }

    if (!window.JSZip) {
      await new Promise((res, rej) => {
        const script = document.createElement("script")
        script.src = "https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js"
        script.onload = res
        script.onerror = rej
        document.head.appendChild(script)
      })
    }

    const zip = new window.JSZip()
    let done = 0

    for (const inv of all) {
      if (!inv.r2_key) {
        done++
        continue
      }

      const month = (inv.invoice_date || "unknown").slice(0, 7)
      const folder = zip.folder(month)
      const supplier = (inv.supplier || "NhaCungCap")
        .replace(/[^a-zA-Z0-9À-ỹ\s]/g, "")
        .trim()
        .replace(/\s+/g, "_")
        .slice(0, 30)
      const invoiceNo = (inv.invoice_no || "unknown").replace(/[/\\:*?"<>|]/g, "-")
      const fileName = `${supplier}_HD${invoiceNo}_${inv.invoice_date || "unknown"}.pdf`

      btn.textContent = `Đang tải ${++done}/${all.length}...`

      try {
        const res = await fetch(API + "/api/invoice-file?key=" + encodeURIComponent(inv.r2_key))
        const blob = await res.blob()
        folder.file(fileName, blob)
      } catch (e) {
        skipped += 1
      }
    }

    btn.textContent = "Đang đóng gói ZIP..."
    const zipBlob = await zip.generateAsync({ type: "blob" })
    const a = document.createElement("a")
    a.href = URL.createObjectURL(zipBlob)
    a.download = `hoa-don-${new Date().toISOString().slice(0, 10)}.zip`
    a.click()

    const monthCount = [...new Set(all.map(i => (i.invoice_date || "").slice(0, 7)))].length
    showToast(`Đã tải ${all.length} hóa đơn, chia ${monthCount} tháng.`)
  } catch (e) {
    showToast("Không tải được hóa đơn: " + e.message, true)
  } finally {
    btn.disabled = false
    btn.textContent = "Tải tất cả PDF (theo tháng)"
  }
}

async function deleteInvoice(id, r2Key) {
  showInvoiceActionDialog({
    title: "Xóa hóa đơn đã lưu?",
    message: "File PDF của hóa đơn này cũng sẽ được xóa khỏi kho lưu trữ.",
    confirmText: "Xóa hóa đơn",
    tone: "danger",
    onConfirm: async () => {
      await fetch(API + "/api/invoices/delete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, r2_key: r2Key })
      })
      showToast("Đã xóa hóa đơn.")
      loadInvoices()
    }
  })
}

function normalizeInvoiceNo(value = "") {
  return String(value || "")
    .trim()
    .toUpperCase()
    .replace(/\s+/g, "")
    .replace(/[^\w./-]/g, "")
}

function invoiceNoCountMap(rows = _allInvoices) {
  const counts = new Map()
  for (const inv of rows) {
    const key = normalizeInvoiceNo(inv.invoice_no)
    if (key) counts.set(key, (counts.get(key) || 0) + 1)
  }
  return counts
}

function isDuplicateInvoiceNo(inv, counts = invoiceNoCountMap()) {
  const key = normalizeInvoiceNo(inv.invoice_no)
  return !!key && (counts.get(key) || 0) > 1
}

function parsedInvoiceDuplicateCount(invoiceNo) {
  const key = normalizeInvoiceNo(invoiceNo)
  if (!key) return 0
  return invoiceNoCountMap(_allInvoices).get(key) || 0
}

function setInvoiceMstFilter(value) {
  const input = document.getElementById("inv-filter-mst")
  if (!input) return
  input.value = input.value === value ? "" : value
  filterInvoices()
}

function filterInvoices() {
  const kw = invoiceNormalizeSearch(document.getElementById("inv-filter-kw")?.value || "")
  const buyerKw = invoiceNormalizeSearch(document.getElementById("inv-filter-buyer")?.value || "")
  const month = document.getElementById("inv-filter-month")?.value || ""
  const mst = document.getElementById("inv-filter-mst")?.value || ""
  const dupMode = document.getElementById("inv-filter-duplicate")?.value || ""
  const noCounts = invoiceNoCountMap(_allInvoices)

  const filtered = _allInvoices.filter(inv => {
    const itemsText = invoiceNormalizeSearch(invoiceItems(inv).map(it => `${it.sku || ""} ${it.name || ""}`).join(" "))
    const supplier = invoiceNormalizeSearch(inv.supplier || "")
    const buyerName = invoiceNormalizeSearch(inv.buyer_name || "")
    const buyerTax = invoiceNormalizeSearch(inv.buyer || "")
    const invoiceNo = invoiceNormalizeSearch(inv.invoice_no || "")

    const matchKw = !kw || supplier.includes(kw) || buyerName.includes(kw) || buyerTax.includes(kw) || invoiceNo.includes(kw) || itemsText.includes(kw)
    const matchBuyer = !buyerKw || buyerName.includes(buyerKw) || buyerTax.includes(buyerKw)
    const matchMonth = !month || (inv.invoice_date || "").startsWith(month)
    const matchMst = !mst || inv.buyer === mst
    const matchDup = !dupMode || isDuplicateInvoiceNo(inv, noCounts)
    return matchKw && matchBuyer && matchMonth && matchMst && matchDup
  })
  renderInvoiceList(filtered)
}

function renderInvoiceFilters(data, months, mstList, duplicateTotal) {
  const curKw = document.getElementById("inv-filter-kw")?.value || ""
  const curBuyer = document.getElementById("inv-filter-buyer")?.value || ""
  const curMonth = document.getElementById("inv-filter-month")?.value || ""
  const curMst = document.getElementById("inv-filter-mst")?.value || ""
  const curDup = document.getElementById("inv-filter-duplicate")?.value || ""

  return `
    <div class="invoice-list-head">
      <div>
        <div class="invoice-list-title">Hóa đơn đã lưu</div>
        <div class="invoice-list-subtitle">${data.length}/${_allInvoices.length} hóa đơn phù hợp bộ lọc</div>
      </div>
      ${duplicateTotal ? `<span class="invoice-badge invoice-badge-warn">${duplicateTotal} dòng cần kiểm tra trùng số HĐ</span>` : `<span class="invoice-badge invoice-badge-ok">Đã bật chặn lưu trùng</span>`}
    </div>
    <div class="invoice-filter-grid">
      <label class="invoice-field">
        <span>Tìm chung</span>
        <input id="inv-filter-kw" type="text" placeholder="Nhà cung cấp, số HĐ, sản phẩm, SKU..." oninput="filterInvoices()" value="${invoiceAttr(curKw)}">
      </label>
      <label class="invoice-field">
        <span>Tên người mua hoặc MST</span>
        <input id="inv-filter-buyer" type="text" placeholder="Nhập tên người mua hoặc mã số thuế..." oninput="filterInvoices()" value="${invoiceAttr(curBuyer)}">
      </label>
      <label class="invoice-field invoice-field-compact">
        <span>Tháng</span>
        <select id="inv-filter-month" onchange="filterInvoices()">
          <option value="">Tất cả tháng</option>
          ${months.map(m => `<option value="${invoiceAttr(m)}" ${m === curMonth ? "selected" : ""}>${invoiceEsc(m)}</option>`).join("")}
        </select>
      </label>
      <label class="invoice-field invoice-field-compact">
        <span>Trạng thái</span>
        <select id="inv-filter-duplicate" onchange="filterInvoices()">
          <option value="">Tất cả số HĐ</option>
          <option value="duplicate" ${curDup === "duplicate" ? "selected" : ""}>Chỉ số HĐ trùng (${duplicateTotal})</option>
        </select>
      </label>
    </div>
    <div class="invoice-chip-row" aria-label="Lọc nhanh theo mã số thuế người mua">
      <span class="invoice-chip-label">MST người mua</span>
      <button class="invoice-chip ${!curMst ? "is-active" : ""}" type="button" onclick="setInvoiceMstFilter('')">Tất cả</button>
      ${mstList.map(mst => `
        <button class="invoice-chip invoice-chip-code ${mst === curMst ? "is-active" : ""}" type="button" onclick="setInvoiceMstFilter(${invoiceJsArg(mst)})">
          ${invoiceEsc(mst)}
        </button>`).join("")}
      ${!mstList.length ? `<span class="invoice-muted">Chưa có dữ liệu MST người mua.</span>` : ""}
      <input type="hidden" id="inv-filter-mst" value="${invoiceAttr(curMst)}">
    </div>`
}

function renderInvoiceList(data) {
  const el = document.getElementById("inv-list")
  if (!el) return

  const months = [...new Set(_allInvoices.map(i => (i.invoice_date || "").slice(0, 7)).filter(Boolean))].sort().reverse()
  const mstList = [...new Set(_allInvoices.map(i => i.buyer).filter(Boolean))]
  const noCounts = invoiceNoCountMap(_allInvoices)
  const duplicateTotal = _allInvoices.filter(inv => isDuplicateInvoiceNo(inv, noCounts)).length
  const filterHtml = renderInvoiceFilters(data, months, mstList, duplicateTotal)

  if (!data.length) {
    el.innerHTML = filterHtml + '<div class="invoice-state invoice-state-empty">Không có hóa đơn phù hợp bộ lọc hiện tại.</div>'
    return
  }

  el.innerHTML = filterHtml + `
    <div class="invoice-list-body" role="list" aria-label="Danh sách hóa đơn đã lưu">
      ${data.map(inv => renderInvoiceRow(inv, noCounts)).join("")}
    </div>`
}

function renderInvoiceRow(inv, noCounts) {
  const items = invoiceItems(inv)
  const noKey = normalizeInvoiceNo(inv.invoice_no)
  const duplicateCount = noKey ? (noCounts.get(noKey) || 0) : 0
  const duplicateBadge = duplicateCount > 1
    ? `<span class="invoice-badge invoice-badge-warn">Trùng ${duplicateCount}</span>`
    : ""
  const cardClass = duplicateCount > 1 ? "invoice-card invoice-row-warn" : "invoice-card"

  return `<div class="${cardClass}" role="listitem">
    <div class="invoice-card-head">
      <div class="invoice-card-head-main">
        <div class="invoice-supplier">${invoiceEsc(invoiceText(inv.supplier, "Chưa có nhà cung cấp"))}</div>
        ${duplicateBadge}
      </div>
      <div class="invoice-card-total invoice-num">${invoiceMoney(inv.total_amount)}</div>
    </div>
    <div class="invoice-card-meta">
      <div class="invoice-meta-field">
        <span class="invoice-meta-label">Người mua</span>
        <span class="invoice-buyer-name">${invoiceEsc(invoiceText(inv.buyer_name, "Chưa đọc được tên"))}</span>
      </div>
      <div class="invoice-meta-field">
        <span class="invoice-meta-label">MST</span>
        ${inv.buyer ? `<span class="invoice-tax-code">${invoiceEsc(inv.buyer)}</span>` : `<span class="invoice-muted">Chưa có</span>`}
      </div>
      <div class="invoice-meta-field">
        <span class="invoice-meta-label">Số HĐ</span>
        <span class="invoice-code">${invoiceEsc(invoiceText(inv.invoice_no, "Chưa có"))}</span>
      </div>
      <div class="invoice-meta-field">
        <span class="invoice-meta-label">Ngày</span>
        <span>${invoiceEsc(invoiceText(inv.invoice_date, "Chưa có"))}</span>
      </div>
    </div>
    ${renderInvoiceItems(items)}
    <div class="invoice-card-actions">
      <a class="invoice-download-link" href="${API}/api/invoice-file?key=${encodeURIComponent(inv.r2_key || "")}" target="_blank">Tải PDF</a>
      <button class="invoice-delete-btn" type="button" aria-label="Xóa hóa đơn" onclick="deleteInvoice(${Number(inv.id || 0)}, ${invoiceJsArg(inv.r2_key)})">Xóa</button>
    </div>
  </div>`
}

function renderInvoiceItems(items) {
  if (!items.length) return '<span class="invoice-muted">Chưa có dữ liệu sản phẩm</span>'
  const visibleCount = invoiceVisibleItemCount()
  const visibleItems = items.slice(0, visibleCount)
  const hiddenItems = items.slice(visibleCount)
  const moreLabel = `Xem thêm ${hiddenItems.length} sản phẩm`

  return `
    <div class="invoice-card-items">${visibleItems.map(renderInvoiceItem).join("")}</div>
    ${hiddenItems.length ? `
      <div class="invoice-card-items invoice-card-items-extra" hidden>${hiddenItems.map(renderInvoiceItem).join("")}</div>
      <button class="invoice-toggle-items-btn" type="button" data-label="${invoiceAttr(moreLabel)}" aria-expanded="false" onclick="toggleInvoiceItems(this)">
        ${invoiceEsc(moreLabel)}
      </button>` : ""}`
}

function renderInvoiceItem(item) {
  const name = invoiceText(item.name, "Chưa có tên sản phẩm")
  return `
    <div class="invoice-item">
      <div class="invoice-item-main">
        ${item.sku ? `<span class="invoice-sku">${invoiceEsc(item.sku)}</span>` : `<span class="invoice-unmapped">Chưa map SKU</span>`}
        <span class="invoice-item-name" title="${invoiceAttr(name)}">${invoiceEsc(name)}</span>
      </div>
      <div class="invoice-item-meta">SL: ${invoiceEsc(item.qty || 0)} | ${invoiceMoney(item.unit_price)}</div>
    </div>`
}

function invoiceVisibleItemCount() {
  const width = window.innerWidth || document.documentElement.clientWidth || 1024
  if (width < 768) return 2
  if (width < 1024) return 3
  return 4
}

function toggleInvoiceItems(btn) {
  const extra = btn.previousElementSibling
  if (!extra || !extra.classList.contains("invoice-card-items-extra")) return
  const isOpening = extra.hasAttribute("hidden")
  extra.toggleAttribute("hidden", !isOpening)
  btn.setAttribute("aria-expanded", isOpening ? "true" : "false")
  btn.textContent = isOpening ? "Thu gọn sản phẩm" : (btn.dataset.label || "Xem thêm sản phẩm")
}

function showInvoiceActionDialog({ title, message, detailHtml = "", confirmText = "Xác nhận", tone = "ok", onConfirm }) {
  const old = document.querySelector(".invoice-dialog-backdrop")
  if (old) old.remove()
  const dialog = document.createElement("div")
  dialog.className = "invoice-dialog-backdrop"
  dialog.innerHTML = `
    <div class="invoice-dialog" role="dialog" aria-modal="true">
      <div class="invoice-dialog-title">${invoiceEsc(title)}</div>
      <div class="invoice-dialog-message">${invoiceEsc(message)}</div>
      ${detailHtml ? `<div class="invoice-dialog-detail">${detailHtml}</div>` : ""}
      <div class="invoice-dialog-actions">
        <button type="button" class="invoice-secondary-btn" data-invoice-dialog-close>Hủy</button>
        <button type="button" class="invoice-primary-btn ${tone === "danger" ? "invoice-danger-btn" : ""}" data-invoice-dialog-confirm>${invoiceEsc(confirmText)}</button>
      </div>
    </div>`
  document.body.appendChild(dialog)
  dialog.querySelector("[data-invoice-dialog-close]").onclick = () => dialog.remove()
  dialog.onclick = event => {
    if (event.target === dialog) dialog.remove()
  }
  dialog.querySelector("[data-invoice-dialog-confirm]").onclick = async () => {
    const btn = dialog.querySelector("[data-invoice-dialog-confirm]")
    btn.disabled = true
    btn.textContent = "Đang xử lý..."
    try {
      await onConfirm?.()
      dialog.remove()
    } catch (error) {
      showToast("Không thực hiện được: " + error.message, true)
      btn.disabled = false
      btn.textContent = confirmText
    }
  }
}

async function showPriceChangeConfirm(changes) {
  const detailHtml = `
    <div class="invoice-price-list">
      ${changes.map((c, i) => `
        <label class="invoice-price-row">
          <input type="checkbox" id="pc-${i}" checked>
          <span>
            <b>${invoiceEsc(c.sku)}</b>
            <small>${invoiceEsc(c.name || "")}</small>
          </span>
          <span class="invoice-num">${invoiceMoney(c.old_price)} → ${invoiceMoney(c.new_price)}</span>
        </label>`).join("")}
    </div>`

  showInvoiceActionDialog({
    title: "Phát hiện thay đổi giá vốn",
    message: "Chọn các SKU cần cập nhật giá vốn mới từ hóa đơn vừa đọc.",
    detailHtml,
    confirmText: "Cập nhật giá vốn",
    onConfirm: async () => {
      const selected = changes.filter((c, i) => document.getElementById(`pc-${i}`)?.checked)
      if (!selected.length) return
      const res = await fetch(API + "/api/update-cost-prices", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(selected)
      })
      const result = await res.json()
      showToast(`Đã cập nhật ${result.updated} giá vốn thay đổi.`)
      await refreshInvoiceSkuCacheAfterSave()
    }
  })
}
