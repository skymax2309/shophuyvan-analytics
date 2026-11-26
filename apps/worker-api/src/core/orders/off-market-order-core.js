import { buildDeductStockStatement, stockDeductionParts } from '../external/inventory-core.js'
import { cleanExternalText, externalInt, ExternalApiError, EXTERNAL_ERROR_CODES } from '../external/response-core.js'
import { resolveExternalSku } from '../external/product-core.js'

const TAX_POLICY = new Set(['none', 'revenue_1_5'])
const PAYMENT_METHODS = new Set(['cash', 'bank_transfer', 'cod', 'other'])
const SHIPPING_METHODS = new Set(['self_pickup', 'carrier', 'customer_arranged', 'other'])

function text(value, max = 240) {
  return cleanExternalText(value).slice(0, max)
}

function nullableMoney(value) {
  if (value === null || value === undefined || value === '') return null
  const number = Number(value)
  return Number.isFinite(number) ? Math.round(number) : null
}

function requiredMoney(value, label) {
  const number = nullableMoney(value)
  if (number === null || number < 0) throw new ExternalApiError(EXTERNAL_ERROR_CODES.VALIDATION_ERROR, `${label} không hợp lệ`, 400)
  return number
}

function offMarketCode(prefix = 'DHNS') {
  const date = new Date().toISOString().slice(2, 10).replace(/-/g, '')
  return `${prefix}${date}${crypto.randomUUID().replace(/-/g, '').slice(0, 8).toUpperCase()}`
}

function json(value) {
  try { return JSON.stringify(value ?? {}) } catch { return '{}' }
}

export function normalizeOffMarketTaxPolicy(value) {
  return TAX_POLICY.has(text(value).toLowerCase()) ? text(value).toLowerCase() : 'none'
}

export function calculateOffMarketTax(grossRevenue, value) {
  const policy = normalizeOffMarketTaxPolicy(value)
  if (policy === 'none') return { policy, vatRate: null, vatAmount: null, pitRate: null, pitAmount: null, totalAmount: null }
  const revenue = requiredMoney(grossRevenue, 'Doanh thu')
  const vatAmount = Math.round(revenue * 0.01)
  const pitAmount = Math.round(revenue * 0.005)
  return { policy, vatRate: 0.01, vatAmount, pitRate: 0.005, pitAmount, totalAmount: vatAmount + pitAmount }
}

async function ensureOffMarketOrderTables(env) {
  await env.DB.prepare(`
    CREATE TABLE IF NOT EXISTS finance_off_market_entries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id TEXT UNIQUE,
      source_kind TEXT NOT NULL DEFAULT 'manual_order',
      channel TEXT NOT NULL DEFAULT 'off_market',
      status TEXT NOT NULL DEFAULT 'confirmed',
      business_date TEXT,
      period_start TEXT,
      period_end TEXT,
      document_number TEXT DEFAULT '',
      description TEXT DEFAULT '',
      payment_method TEXT DEFAULT '',
      shipping_method TEXT DEFAULT '',
      tracking_number TEXT DEFAULT '',
      gross_revenue REAL NOT NULL,
      vat_rate REAL,
      vat_amount REAL,
      pit_rate REAL,
      pit_amount REAL,
      tax_total REAL,
      cogs_total REAL,
      operation_cost REAL,
      payload_json TEXT DEFAULT '{}',
      created_by TEXT DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    )
  `).run()
  await env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_finance_off_market_period ON finance_off_market_entries(status, business_date, period_start, period_end)`).run()
  await env.DB.prepare(`
    CREATE TABLE IF NOT EXISTS off_market_order_drafts (
      draft_id TEXT PRIMARY KEY,
      order_id TEXT NOT NULL UNIQUE,
      status TEXT NOT NULL DEFAULT 'preview',
      payload_json TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      created_by TEXT NOT NULL DEFAULT '',
      confirmed_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    )
  `).run()
  await env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_off_market_drafts_status_expiry ON off_market_order_drafts(status, expires_at)`).run()
}

function normalizeDate(value) {
  const raw = text(value, 10)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) throw new ExternalApiError(EXTERNAL_ERROR_CODES.VALIDATION_ERROR, 'Ngày bán không hợp lệ', 400)
  return raw
}

function normalizeChoice(value, allowed, fallback) {
  const result = text(value).toLowerCase()
  return allowed.has(result) ? result : fallback
}

async function productRow(env, sku) {
  const row = await env.DB.prepare(`
    SELECT sku, product_name, image_url, stock, stock_main, stock_sub, cost_real, cost_invoice
    FROM products WHERE sku = ? LIMIT 1
  `).bind(sku).first()
  if (!row) throw new ExternalApiError(EXTERNAL_ERROR_CODES.SKU_NOT_FOUND, 'Không tìm thấy SKU trong Product Master', 404, { sku })
  return row
}

function availableStock(row) {
  const main = Number(row.stock_main || 0)
  const sub = Number(row.stock_sub || 0)
  return main || sub ? main + sub : Number(row.stock || 0)
}

function knownUnitCost(row) {
  const candidates = [row.cost_real, row.cost_invoice]
    .map(value => nullableMoney(value))
    .filter(value => value !== null)
  return candidates.length ? candidates[0] : null
}

async function prepareItems(env, sourceItems) {
  if (!Array.isArray(sourceItems) || !sourceItems.length || sourceItems.length > 30) {
    throw new ExternalApiError(EXTERNAL_ERROR_CODES.VALIDATION_ERROR, 'Đơn phải có từ 1 đến 30 dòng hàng', 400)
  }
  const bySku = new Map()
  for (const source of sourceItems) {
    const sku = await resolveExternalSku(env, source?.sku)
    const quantity = Math.min(Math.max(externalInt(source?.quantity, 0), 1), 9999)
    const unitPrice = requiredMoney(source?.unitPrice ?? source?.unit_price, 'Đơn giá bán')
    if (unitPrice <= 0) throw new ExternalApiError(EXTERNAL_ERROR_CODES.VALIDATION_ERROR, 'Đơn giá bán phải lớn hơn 0', 400)
    const current = bySku.get(sku)
    if (current) {
      current.quantity += quantity
      current.revenue += unitPrice * quantity
      current.unitPrice = unitPrice
    } else bySku.set(sku, { sku, quantity, unitPrice, revenue: unitPrice * quantity })
  }
  const rows = []
  for (const item of bySku.values()) {
    const product = await productRow(env, item.sku)
    if (availableStock(product) < item.quantity) {
      throw new ExternalApiError(EXTERNAL_ERROR_CODES.INSUFFICIENT_STOCK, 'Không đủ tồn kho để xác nhận bán', 409, { sku: item.sku, availableStock: availableStock(product), requestedQuantity: item.quantity })
    }
    const unitCost = knownUnitCost(product)
    rows.push({
      ...item,
      productName: text(product.product_name),
      imageUrl: text(product.image_url),
      unitCost,
      costTotal: unitCost === null ? null : unitCost * item.quantity,
      stockRow: product
    })
  }
  return rows
}

function buildDraftPayload(body, items, operatorId) {
  const revenue = items.reduce((total, item) => total + item.revenue, 0)
  const tax = calculateOffMarketTax(revenue, body.taxPolicy ?? body.tax_policy)
  const knownCosts = items.map(item => item.costTotal)
  return {
    businessDate: normalizeDate(body.businessDate ?? body.business_date),
    documentNumber: text(body.documentNumber ?? body.document_number, 80),
    description: text(body.description, 500),
    customerName: text(body.customerName ?? body.customer_name, 160),
    customerPhone: text(body.customerPhone ?? body.customer_phone, 40),
    paymentMethod: normalizeChoice(body.paymentMethod ?? body.payment_method, PAYMENT_METHODS, 'bank_transfer'),
    shippingMethod: normalizeChoice(body.shippingMethod ?? body.shipping_method, SHIPPING_METHODS, 'carrier'),
    trackingNumber: text(body.trackingNumber ?? body.tracking_number, 120),
    items: items.map(({ stockRow, ...item }) => item),
    grossRevenue: revenue,
    cogsTotal: knownCosts.some(value => value === null) ? null : knownCosts.reduce((total, value) => total + value, 0),
    operationCost: null,
    tax,
    operatorId: text(operatorId, 80)
  }
}

function publicDraft(row, payload) {
  return {
    previewId: row.draft_id,
    orderCode: row.order_id,
    status: row.status,
    expiresAt: row.expires_at,
    ...payload
  }
}

export async function previewOffMarketOrder(env, body = {}, operatorId = '') {
  await ensureOffMarketOrderTables(env)
  const items = await prepareItems(env, body.items)
  const payload = buildDraftPayload(body, items, operatorId)
  const draftId = `preview_${crypto.randomUUID()}`
  const orderId = offMarketCode()
  const expiresAt = new Date(Date.now() + 30 * 60 * 1000).toISOString()
  await env.DB.prepare(`
    INSERT INTO off_market_order_drafts (draft_id, order_id, payload_json, expires_at, created_by)
    VALUES (?, ?, ?, ?, ?)
  `).bind(draftId, orderId, json(payload), expiresAt, payload.operatorId).run()
  return publicDraft({ draft_id: draftId, order_id: orderId, status: 'preview', expires_at: expiresAt }, payload)
}

function movementStatements(env, orderId, items) {
  const statements = []
  for (const item of items) {
    statements.push(buildDeductStockStatement(env, item.stockRow, item.quantity))
    for (const part of stockDeductionParts(item.stockRow, item.quantity)) {
      const key = `off_market|manual_off_market|${orderId}|${item.sku}|${part.warehouse}`
      statements.push(env.DB.prepare(`
        INSERT INTO inventory_movements (key, order_id, platform, shop, sku, warehouse_source, qty_delta, reason, order_status, updated_at)
        VALUES (?, ?, 'off_market', 'Bán Ngoài Sàn', ?, ?, ?, 'off_market_confirmed_sale', 'CONFIRMED', datetime('now'))
      `).bind(key, orderId, item.sku, part.warehouse, -part.quantity))
    }
  }
  return statements
}

function orderStatement(env, orderId, draftId, payload) {
  const shipping = { shippingMethod: payload.shippingMethod, trackingNumber: payload.trackingNumber }
  const payment = { paymentMethod: payload.paymentMethod }
  return env.DB.prepare(`
    INSERT INTO orders_v2 (
      order_id, platform, shop, order_date, order_type, revenue, raw_revenue,
      cost_invoice, cost_real, fee, profit_invoice, profit_real, tax_flat, tax_income,
      fee_platform, fee_payment, fee_affiliate, fee_ads, fee_piship, fee_service,
      fee_packaging, fee_operation, fee_labor, shipped, customer_name, customer_phone,
      oms_status, shipping_status, net_revenue, source_mode, source_detail, source_updated_at,
      external_source, external_source_order_id, external_customer_json, external_shipping_json,
      external_payment_json, external_order_payload, external_price_warnings
    ) VALUES (?, 'off_market', 'Bán Ngoài Sàn', ?, 'normal', ?, ?, ?, ?, NULL, NULL, NULL, ?, ?,
      NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 0, ?, ?, 'CONFIRMED', 'OFF_MARKET_CONFIRMED', ?,
      'manual_off_market', 's2a_hkd_2026', ?, 'manual_off_market', ?, ?, ?, ?, ?, '[]')
  `).bind(
    orderId, `${payload.businessDate}T00:00:00.000Z`, payload.grossRevenue, payload.grossRevenue,
    payload.cogsTotal, payload.cogsTotal, payload.tax.totalAmount, payload.tax.pitAmount,
    payload.customerName, payload.customerPhone, payload.grossRevenue, `${payload.businessDate}T00:00:00.000Z`,
    draftId, json({ name: payload.customerName, phone: payload.customerPhone }), json(shipping), json(payment), json(payload)
  )
}

function itemStatements(env, orderId, items) {
  return items.map(item => env.DB.prepare(`
    INSERT INTO order_items (order_id, sku, product_name, qty, revenue_line, cost_real, cost_invoice, image_url, variation_name, original_price, sale_price, current_price, price_source)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'manual_off_market')
  `).bind(orderId, item.sku, item.productName, item.quantity, item.revenue, item.costTotal, item.costTotal, item.imageUrl, item.productName, item.unitPrice, item.unitPrice, item.unitPrice))
}

function ledgerStatement(env, orderId, payload) {
  return env.DB.prepare(`
    INSERT INTO finance_off_market_entries (
      order_id, source_kind, channel, status, business_date, document_number, description,
      payment_method, shipping_method, tracking_number, gross_revenue, vat_rate, vat_amount,
      pit_rate, pit_amount, tax_total, cogs_total, operation_cost, payload_json, created_by
    ) VALUES (?, 'manual_order', 'off_market', 'confirmed', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)
  `).bind(orderId, payload.businessDate, payload.documentNumber, payload.description, payload.paymentMethod,
    payload.shippingMethod, payload.trackingNumber, payload.grossRevenue, payload.tax.vatRate, payload.tax.vatAmount,
    payload.tax.pitRate, payload.tax.pitAmount, payload.tax.totalAmount, payload.cogsTotal, json(payload), payload.operatorId)
}

export async function confirmOffMarketOrder(env, previewId, operatorId = '') {
  await ensureOffMarketOrderTables(env)
  const draft = await env.DB.prepare(`SELECT * FROM off_market_order_drafts WHERE draft_id = ? LIMIT 1`).bind(text(previewId, 100)).first()
  if (!draft) throw new ExternalApiError(EXTERNAL_ERROR_CODES.ORDER_NOT_FOUND, 'Không tìm thấy bản xem trước', 404)
  const payload = JSON.parse(draft.payload_json || '{}')
  if (draft.status === 'confirmed') return { ...(await publicOffMarketOrder(env, draft.order_id)), idempotent: true }
  if (draft.status !== 'preview' || draft.expires_at <= new Date().toISOString()) {
    throw new ExternalApiError(EXTERNAL_ERROR_CODES.VALIDATION_ERROR, 'Bản xem trước đã hết hạn, vui lòng tạo lại', 409)
  }
  if (text(operatorId) && text(payload.operatorId) && text(operatorId) !== text(payload.operatorId)) {
    throw new ExternalApiError(EXTERNAL_ERROR_CODES.FORBIDDEN, 'Bản xem trước thuộc phiên thao tác khác', 403)
  }
  const checkedItems = await prepareItems(env, payload.items)
  const orderId = text(draft.order_id)
  await env.DB.batch([
    orderStatement(env, orderId, draft.draft_id, payload),
    ...itemStatements(env, orderId, checkedItems),
    ...movementStatements(env, orderId, checkedItems),
    ledgerStatement(env, orderId, payload),
    env.DB.prepare(`UPDATE off_market_order_drafts SET status = 'confirmed', confirmed_at = datetime('now'), updated_at = datetime('now') WHERE draft_id = ? AND status = 'preview'`).bind(draft.draft_id)
  ])
  return publicOffMarketOrder(env, orderId)
}

export async function publicOffMarketOrder(env, orderId) {
  const order = await env.DB.prepare(`SELECT * FROM orders_v2 WHERE order_id = ? AND external_source = 'manual_off_market' LIMIT 1`).bind(text(orderId, 100)).first()
  if (!order) throw new ExternalApiError(EXTERNAL_ERROR_CODES.ORDER_NOT_FOUND, 'Không tìm thấy đơn bán ngoài sàn', 404)
  const ledger = await env.DB.prepare(`SELECT * FROM finance_off_market_entries WHERE order_id = ? LIMIT 1`).bind(order.order_id).first()
  return {
    orderId: order.order_id,
    orderCode: order.order_id,
    status: 'confirmed',
    businessDate: text(ledger?.business_date),
    grossRevenue: nullableMoney(ledger?.gross_revenue),
    cogsTotal: nullableMoney(ledger?.cogs_total),
    operationCost: nullableMoney(ledger?.operation_cost),
    taxTotal: nullableMoney(ledger?.tax_total),
    trackingNumber: text(ledger?.tracking_number),
    documentNumber: text(ledger?.document_number)
  }
}
