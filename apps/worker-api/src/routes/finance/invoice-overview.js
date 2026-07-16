function normalizeInvoiceOverviewText(value = "") {
  return String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
}

function cleanInvoiceOverviewText(value = "", maxLength = 255) {
  return String(value || "").replace(/\s+/g, " ").trim().slice(0, maxLength)
}

function cleanInvoiceOverviewTaxCode(value = "") {
  const code = String(value || "").replace(/\D/g, "")
  return code.length >= 8 && code.length <= 14 ? code : ""
}

function hasInvoiceOverviewLetter(value = "") {
  return /[A-Za-zÀ-ỹĐđ]/.test(String(value || ""))
}

function isAllCapsBuyerName(value = "") {
  const text = cleanInvoiceOverviewText(value)
  return hasInvoiceOverviewLetter(text) && text === text.toUpperCase() && text !== text.toLowerCase()
}

function pickBuyerDisplayName(current = "", candidate = "") {
  const cleaned = cleanInvoiceOverviewText(candidate, 180)
  if (!cleaned) return current || "Chưa đọc được tên"
  if (!current || current === "Chưa đọc được tên") return cleaned
  if (isAllCapsBuyerName(current) && !isAllCapsBuyerName(cleaned)) return cleaned
  return current
}

function buyerOverviewKey(row) {
  const buyerNameKey = normalizeInvoiceOverviewText(row?.buyer_name || "")
  return buyerNameKey || cleanInvoiceOverviewTaxCode(row?.buyer || "") || "unknown-buyer"
}

async function ensurePurchaseInvoiceColumns(env) {
  const info = await env.DB.prepare(`PRAGMA table_info(purchase_invoices)`).all()
  const columns = new Set((info.results || []).map(row => row.name))
  if (!columns.has("buyer_name")) {
    await env.DB.prepare(`ALTER TABLE purchase_invoices ADD COLUMN buyer_name TEXT DEFAULT ''`).run()
  }
  if (!columns.has("total_qty")) {
    await env.DB.prepare(`ALTER TABLE purchase_invoices ADD COLUMN total_qty INTEGER DEFAULT 0`).run()
  }
}

function invoiceQtyFromItems(items = []) {
  return items.reduce((sum, item) => {
    const qty = Number(item?.qty ?? item?.quantity ?? 0)
    return sum + (Number.isFinite(qty) ? qty : 0)
  }, 0)
}

function invoiceQtyFromItemsJson(itemsJson = "") {
  try {
    const items = JSON.parse(itemsJson || "[]")
    return Array.isArray(items) ? invoiceQtyFromItems(items) : 0
  } catch {
    return 0
  }
}

function invoiceItemCountFromJson(itemsJson = "") {
  try {
    const items = JSON.parse(itemsJson || "[]")
    return Array.isArray(items) ? items.length : 0
  } catch {
    return 0
  }
}

function invoiceRowTotalQty(row) {
  const storedQty = Number(row?.total_qty)
  if (Number.isFinite(storedQty) && storedQty > 0) return storedQty
  return invoiceQtyFromItemsJson(row?.items_json || "")
}

function invoiceRowItemCount(row) {
  const storedCount = Number(row?.item_count)
  if (Number.isFinite(storedCount) && storedCount > 0) return storedCount
  return invoiceItemCountFromJson(row?.items_json || "")
}

function invoicePeriodFromDate(date = "") {
  const match = String(date || "").match(/^(20\d{2})-(\d{2})/)
  return match ? { year: match[1], month: match[2], period: `${match[1]}-${match[2]}` } : { year: "", month: "", period: "Chưa có ngày" }
}

function createInvoiceOverviewBucket(extra = {}) {
  return {
    invoice_count: 0,
    total_amount: 0,
    total_qty: 0,
    product_line_count: 0,
    ...extra
  }
}

function addInvoiceToOverviewBucket(bucket, row) {
  bucket.invoice_count += 1
  bucket.total_amount += Number(row.total_amount || 0)
  bucket.total_qty += invoiceRowTotalQty(row)
  bucket.product_line_count += invoiceRowItemCount(row)
}

async function getInvoicesOverview(request, env, cors) {
  await ensurePurchaseInvoiceColumns(env)
  const url = new URL(request.url)
  const selectedYear = String(url.searchParams.get("year") || "").replace(/\D/g, "").slice(0, 4)
  const selectedMonth = String(url.searchParams.get("month") || "").replace(/\D/g, "").slice(0, 2).padStart(2, "0").replace(/^00$/, "")
  const buyerQuery = normalizeInvoiceOverviewText(url.searchParams.get("buyer") || "")

  const rowsResult = await env.DB.prepare(`SELECT * FROM purchase_invoices ORDER BY invoice_date DESC`).all()
  const rows = (rowsResult.results || []).map(row => ({
    ...row,
    total_qty: invoiceRowTotalQty(row),
    item_count: invoiceRowItemCount(row)
  }))

  const yearOptions = [...new Set(rows.map(row => invoicePeriodFromDate(row.invoice_date).year).filter(Boolean))].sort().reverse()
  const monthOptions = [...new Set(rows
    .filter(row => !selectedYear || invoicePeriodFromDate(row.invoice_date).year === selectedYear)
    .map(row => invoicePeriodFromDate(row.invoice_date).month)
    .filter(Boolean))]
    .sort()

  const filtered = rows.filter(row => {
    const period = invoicePeriodFromDate(row.invoice_date)
    if (selectedYear && period.year !== selectedYear) return false
    if (selectedMonth && period.month !== selectedMonth) return false
    if (buyerQuery) {
      const haystack = normalizeInvoiceOverviewText(`${row.buyer_name || ""} ${row.buyer || ""}`)
      if (!haystack.includes(buyerQuery)) return false
    }
    return true
  })

  const summary = createInvoiceOverviewBucket({
    buyer_count: new Set(filtered.map(row => buyerOverviewKey(row)).filter(Boolean)).size
  })
  const byPeriod = new Map()
  const byBuyer = new Map()

  for (const row of filtered) {
    addInvoiceToOverviewBucket(summary, row)

    const period = invoicePeriodFromDate(row.invoice_date)
    if (!byPeriod.has(period.period)) {
      byPeriod.set(period.period, createInvoiceOverviewBucket({ period: period.period, year: period.year, month: period.month }))
    }
    addInvoiceToOverviewBucket(byPeriod.get(period.period), row)

    const buyerName = cleanInvoiceOverviewText(row.buyer_name, 180) || "Chưa đọc được tên"
    const buyerTax = cleanInvoiceOverviewTaxCode(row.buyer || "")
    const buyerKey = buyerOverviewKey(row)
    if (!byBuyer.has(buyerKey)) {
      byBuyer.set(buyerKey, createInvoiceOverviewBucket({
        buyer_name: buyerName,
        buyer_tax_code: buyerTax,
        tax_codes: buyerTax ? [buyerTax] : []
      }))
    } else {
      const buyerBucket = byBuyer.get(buyerKey)
      buyerBucket.buyer_name = pickBuyerDisplayName(buyerBucket.buyer_name, buyerName)
      if (buyerTax && !buyerBucket.tax_codes.includes(buyerTax)) {
        buyerBucket.tax_codes.push(buyerTax)
        buyerBucket.buyer_tax_code = buyerBucket.tax_codes.join(", ")
      }
    }
    addInvoiceToOverviewBucket(byBuyer.get(buyerKey), row)
  }

  return Response.json({
    filters: { year: selectedYear, month: selectedMonth, buyer: url.searchParams.get("buyer") || "" },
    options: { years: yearOptions, months: monthOptions },
    summary,
    by_period: [...byPeriod.values()].sort((a, b) => String(b.period).localeCompare(String(a.period))),
    by_buyer: [...byBuyer.values()].sort((a, b) => b.total_amount - a.total_amount)
  }, { headers: cors })
}

export {
  ensurePurchaseInvoiceColumns,
  getInvoicesOverview,
  invoiceQtyFromItems,
  invoiceRowItemCount,
  invoiceRowTotalQty
}
