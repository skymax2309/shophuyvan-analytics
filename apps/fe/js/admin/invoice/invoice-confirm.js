async function renderInvConfirm(data) {
  const [skuResponse, skuMapRows] = await Promise.all([
    fetch(API + "/api/products").then(r => r.json()),
    fetch(API + "/api/sku-map").then(r => r.json())
  ])
  const skus = Array.isArray(skuResponse) ? skuResponse : (skuResponse.data || [])
  window._invSkus = skus.filter(s => !s.is_combo)
  const skuMapIndex = buildInvoiceSkuMap(Array.isArray(skuMapRows) ? skuMapRows : [])

  const tbody = document.getElementById("inv-items-table")
  tbody.innerHTML = data.items.map((item, i) => {
    const mappedSku   = findLearnedInvoiceSku(item.name || "", skuMapIndex)

    const scored = window._invSkus
      .map(s => ({ s, score: scoreInvoiceSku(item.name || "", s, item.unit_price) }))
      .sort((a, b) => b.score - a.score)

    const topSuggestions = scored.filter(x => x.score >= 0.12).slice(0, 8)
    const rest           = scored.filter(x => x.score < 0.12)
    const bestScore      = topSuggestions[0]?.score || 0
    const autoSelected   = mappedSku || (shouldAutoSelectInvoiceSku(scored) ? scored[0].s.sku : "")
    const isMapped       = !!mappedSku

    const opts = `<option value="">-- Chọn SKU --</option>` +
      topSuggestions.map(x => invoiceSkuOption(x, autoSelected, "⭐ ")).join("") +
      (topSuggestions.length ? `<option disabled>──────────────</option>` : "") +
      rest.map(x => invoiceSkuOption(x, autoSelected)).join("")

    const mappedSkuInfo = mappedSku ? window._invSkus.find(s => s.sku === mappedSku) : null
    const itemName = escapeInvoiceHtml(item.name || "")
    const mappedSkuSafe = escapeInvoiceHtml(mappedSku)
    const mappedProductName = escapeInvoiceHtml(mappedSkuInfo?.product_name || "")
    const autoHint = autoSelected && !isMapped
      ? `<div class="invoice-auto-hint invoice-auto-hint-ok">Tự chọn SKU: <b>${escapeInvoiceHtml(autoSelected)}</b> | Tin cậy ${Math.round(Math.min(bestScore, 1) * 100)}%</div>`
      : `<div class="invoice-auto-hint invoice-auto-hint-warn">Cần chọn SKU thủ công vì độ khớp còn thấp.</div>`

    if (isMapped) {
      return `<tr class="invoice-confirm-row invoice-confirm-row-mapped">
        <td data-label="Tên SP" class="invoice-confirm-name invoice-confirm-name-muted">${itemName}</td>
        <td data-label="SL" class="invoice-num">${item.qty}</td>
        <td data-label="Đơn giá" class="invoice-num invoice-price">${Number(item.unit_price).toLocaleString("vi-VN")}đ</td>
        <td data-label="SKU">
          <div class="invoice-sku-choice">
            <div>
              <span class="invoice-sku">${mappedSkuSafe}</span>
              <div class="invoice-confirm-product">${mappedProductName}</div>
              <div class="invoice-learned-note">Đã học từ hóa đơn trước</div>
            </div>
            <button onclick="unlockInvRow(${i})"
              class="invoice-small-btn">
              Đổi
            </button>
          </div>
          <input type="hidden" id="inv-sku-${i}" value="${mappedSkuSafe}">
        </td>
        <td data-label="Bỏ qua" class="invoice-skip-cell"><input type="checkbox" id="inv-skip-${i}"></td>
      </tr>`
    }

    return `<tr class="invoice-confirm-row" id="inv-row-${i}">
      <td data-label="Tên SP" class="invoice-confirm-name">${itemName}</td>
      <td data-label="SL" class="invoice-num">${item.qty}</td>
      <td data-label="Đơn giá" class="invoice-num invoice-price">${Number(item.unit_price).toLocaleString("vi-VN")}đ</td>
      <td data-label="SKU">
        <input type="text" id="inv-search-${i}"
          placeholder="🔍 Gõ SKU hoặc tên để lọc..."
          oninput="filterSkuOptions(${i}, this.value)"
          class="invoice-sku-search">
        <select id="inv-sku-${i}"
          class="invoice-sku-select">
          ${opts}
        </select>
        ${autoHint}
      </td>
      <td data-label="Bỏ qua" class="invoice-skip-cell"><input type="checkbox" id="inv-skip-${i}"></td>
    </tr>`
  }).join("")

  document.getElementById("inv-confirm-card").style.display = "block"
}

function unlockInvRow(i) {
  const hiddenInput = document.getElementById(`inv-sku-${i}`)
  if (!hiddenInput) return
  const hiddenSku = hiddenInput.value || ""
  const skuList   = window._invSkus || []
  const opts = `<option value="">-- Chọn SKU --</option>` +
    skuList.map(s => {
      const sku = escapeInvoiceHtml(s.sku || "")
      const name = escapeInvoiceHtml(s.product_name || "Chưa có tên sản phẩm")
      return `<option value="${sku}" ${s.sku === hiddenSku ? "selected" : ""}>${sku} — ${name}</option>`
    }).join("")
  const td = hiddenInput.closest("td")
  td.innerHTML = `
    <input type="text" id="inv-search-${i}"
      placeholder="🔍 Gõ SKU hoặc tên để lọc..."
      oninput="filterSkuOptions(${i}, this.value)"
      class="invoice-sku-search">
    <select id="inv-sku-${i}"
      class="invoice-sku-select">
      ${opts}
    </select>`
  hiddenInput.closest("tr").style.background = ""
}

function filterSkuOptions(i, keyword) {
  const sel      = document.getElementById(`inv-sku-${i}`)
  const cur      = sel.value
  const kw       = normalizeInvoiceLookupText(keyword)
  const all      = window._invSkus || []
  const filtered = kw
    ? all.filter(s =>
        normalizeInvoiceLookupText(`${s.sku || ""} ${s.product_name || ""} ${expandSkuLookupWords(s.sku || "")}`).includes(kw)
      )
    : all
  sel.innerHTML = `<option value="">-- Chọn SKU --</option>` +
    filtered.map(s => {
      const sku = escapeInvoiceHtml(s.sku || "")
      const name = escapeInvoiceHtml(s.product_name || "Chưa có tên sản phẩm")
      return `<option value="${sku}" ${s.sku === cur ? "selected" : ""}>${sku} — ${name}</option>`
    }).join("")
}

function similarity(a, b) {
  const wa    = new Set(a.split(/\s+/).filter(Boolean))
  const wb    = new Set(b.split(/\s+/).filter(Boolean))
  const inter = [...wa].filter(w => wb.has(w)).length
  const union = new Set([...wa, ...wb]).size
  return union ? inter / union : 0
}

async function refreshInvoiceSkuCacheAfterSave() {
  const refreshTasks = []

  if (typeof loadInvoices === "function") {
    refreshTasks.push(Promise.resolve().then(() => loadInvoices()))
  }

  if (typeof window.loadSkus === "function") {
    refreshTasks.push(Promise.resolve().then(() => window.loadSkus()))
  } else {
    refreshTasks.push(
      fetch(API + "/api/products")
        .then(r => r.json())
        .then(data => {
          const rows = Array.isArray(data) ? data : (data?.data || [])
          window.allSkus = rows
          window._invSkus = rows.filter(s => !s.is_combo)
        })
    )
  }

  // Refresh phụ không được chặn luồng lưu hóa đơn; lỗi thật của thao tác lưu vẫn xử lý riêng ở caller.
  const results = await Promise.allSettled(refreshTasks)
  const failed = results.find(r => r.status === "rejected")
  if (failed) showToast?.("Đã lưu hóa đơn, nhưng chưa tải lại đủ dữ liệu phụ.", true)
}

async function confirmInvoice() {
  const items = invParsed.items.map((item, i) => {
    const sku  = document.getElementById(`inv-sku-${i}`)?.value || ""
    const skip = document.getElementById(`inv-skip-${i}`)?.checked
    return { ...item, sku, skip }
  }).filter(x => !x.skip && x.sku)

  if (!items.length) {
    showToast("Chưa chọn SKU nào để lưu hóa đơn.", true)
    return
  }

  const payload = {
    document_type: invParsed.document_type || "purchase_invoice",
    supplier:     invParsed.supplier,
    buyer:        invParsed.buyer || "",
    buyer_name:   invParsed.buyer_name || "",
    invoice_no:   invParsed.invoice_no,
    invoice_date: invParsed.invoice_date,
    total_amount: invParsed.total_amount,
    items
  }

  try {
    const formData = new FormData()
    formData.append("file", invFile)
    formData.append("data", JSON.stringify(payload))
    const res    = await fetch(API + "/api/save-invoice", { method: "POST", body: formData })
    const result = await res.json()
    if (res.status === 409 && result.error === "duplicate_invoice") {
      showDuplicateInvoiceNotice(result.duplicate || {})
      return
    }
    if (result.status === "ok") {
      if (result.price_changes && result.price_changes.length > 0) {
        showPriceChangeConfirm(result.price_changes)
      } else {
        showToast(`✅ Đã lưu hóa đơn & cập nhật ${result.updated} SKU!`)
      }
      document.getElementById("inv-confirm-card").style.display = "none"
      document.getElementById("inv-log").innerHTML = ""
      invFile = null
      document.getElementById("inv-filename").textContent = "Hỗ trợ hóa đơn từ mọi nhà cung cấp"
      await refreshInvoiceSkuCacheAfterSave()
    } else {
      showToast("Không lưu được hóa đơn: " + (result.error || "vui lòng thử lại"), true)
    }
  } catch (e) {
    showToast("Không lưu được hóa đơn: " + e.message, true)
  }
}

function showDuplicateInvoiceNotice(duplicate) {
  const detailHtml = `
    <div class="invoice-duplicate-card">
      <div><span>Số hóa đơn</span><b>${escapeInvoiceHtml(duplicate.invoice_no || invParsed.invoice_no || "Chưa có")}</b></div>
      <div><span>Nhà cung cấp</span><b>${escapeInvoiceHtml(duplicate.supplier || "Chưa có")}</b></div>
      <div><span>Người mua</span><b>${escapeInvoiceHtml(duplicate.buyer_name || duplicate.buyer || "Chưa có")}</b></div>
      <div><span>Ngày đã lưu</span><b>${escapeInvoiceHtml(duplicate.invoice_date || "Chưa có")}</b></div>
      <div><span>Tổng tiền</span><b>${Number(duplicate.total_amount || 0).toLocaleString("vi-VN")}đ</b></div>
    </div>`

  if (typeof showInvoiceActionDialog === "function") {
    showInvoiceActionDialog({
      title: "Hóa đơn đã được lưu trước đó",
      message: "Hệ thống đã chặn lưu trùng để tránh ghi đè file PDF và giá vốn cũ. Nếu cần thay bản mới, hãy xóa hóa đơn cũ trong danh sách rồi lưu lại.",
      detailHtml,
      confirmText: "Đã hiểu",
      onConfirm: async () => {}
    })
  } else {
    setInvLog("Hóa đơn này đã được lưu trước đó. Vui lòng kiểm tra danh sách hóa đơn đã lưu.")
  }
  showToast("Hóa đơn đã tồn tại, chưa lưu bản trùng.", true)
}
