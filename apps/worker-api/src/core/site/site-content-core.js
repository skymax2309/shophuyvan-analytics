const POST_STATUSES = new Set(['draft', 'published', 'hidden'])
const VOUCHER_STATUSES = new Set(['draft', 'active', 'paused', 'expired'])
const VOUCHER_TYPES = new Set(['fixed', 'percent', 'free_ship', 'gift', 'manual'])

export function cleanText(value, maxLength = 1000) {
  return String(value ?? '')
    .replace(/\u00a0/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength)
}

function cleanLongText(value, maxLength = 200000) {
  return String(value ?? '')
    .replace(/\u00a0/g, ' ')
    .trim()
    .slice(0, maxLength)
}

export function normalizeCustomerKey(value) {
  let digits = String(value ?? '').replace(/\D/g, '')
  if (!digits) return ''
  if (digits.startsWith('840')) digits = `0${digits.slice(3)}`
  if (digits.startsWith('84') && digits.length >= 11) digits = `0${digits.slice(2)}`
  return digits.slice(0, 32)
}

export function normalizeSlug(value) {
  const ascii = String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return (ascii || `bai-viet-${Date.now()}`).slice(0, 140)
}

export function sanitizeSiteHtml(value) {
  return cleanLongText(value)
    .replace(/<\s*(script|style|iframe|object|embed)\b[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, '')
    .replace(/<\s*(script|style|iframe|object|embed)\b[^>]*\/?\s*>/gi, '')
    .replace(/\son[a-z]+\s*=\s*(['"]).*?\1/gi, '')
    .replace(/\son[a-z]+\s*=\s*[^\s>]+/gi, '')
    .replace(/javascript\s*:/gi, '')
}

function safeNumber(value, fallback = 0) {
  const number = Number(value)
  if (!Number.isFinite(number)) return fallback
  return Math.max(0, Math.round(number))
}

function safeLimit(value, fallback = 50, max = 100) {
  const number = Number.parseInt(value, 10)
  if (!Number.isFinite(number)) return fallback
  return Math.min(Math.max(number, 1), max)
}

function safeDateText(value) {
  const text = cleanText(value, 40)
  if (!text) return null
  const time = Date.parse(text)
  return Number.isFinite(time) ? new Date(time).toISOString() : null
}

export function isSafeAssetUrl(value) {
  const text = cleanText(value, 600)
  if (!text || /^data:/i.test(text)) return false
  return /^https?:\/\//i.test(text) || text.startsWith('/assets/') || text.startsWith('/uploads/')
}

function normalizeImageList(value) {
  const input = Array.isArray(value) ? value : String(value || '').split(/\n|,/)
  const seen = new Set()
  const output = []
  for (const item of input) {
    const url = cleanText(typeof item === 'string' ? item : item?.url, 600)
    if (!isSafeAssetUrl(url) || seen.has(url)) continue
    seen.add(url)
    output.push(url)
    if (output.length >= 20) break
  }
  return output
}

function parseJsonArray(value) {
  try {
    const parsed = JSON.parse(value || '[]')
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

function normalizePostStatus(value) {
  const status = cleanText(value, 20).toLowerCase()
  return POST_STATUSES.has(status) ? status : 'draft'
}

function normalizeVoucherStatus(value) {
  const status = cleanText(value, 20).toLowerCase()
  return VOUCHER_STATUSES.has(status) ? status : 'draft'
}

function normalizeVoucherType(value) {
  const type = cleanText(value, 20).toLowerCase()
  return VOUCHER_TYPES.has(type) ? type : 'fixed'
}

function normalizeVoucherCode(value) {
  return cleanText(value, 32)
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, '')
    .slice(0, 24)
}

function postRow(row, compact = false) {
  if (!row) return null
  const item = {
    id: row.id,
    slug: row.slug,
    title: row.title,
    excerpt: row.excerpt || '',
    cover_image_url: row.cover_image_url || '',
    gallery: parseJsonArray(row.gallery_json),
    status: row.status,
    published_at: row.published_at || '',
    sort_order: row.sort_order || 0,
    updated_at: row.updated_at || '',
    created_at: row.created_at || ''
  }
  if (!compact) item.content_html = row.content_html || ''
  return item
}

function voucherRow(row, publicOnly = false) {
  if (!row) return null
  const item = {
    id: row.id,
    code: row.code,
    title: row.title,
    description: row.description || '',
    voucher_type: row.voucher_type,
    discount_value: row.discount_value || 0,
    min_order_value: row.min_order_value || 0,
    max_discount_value: row.max_discount_value || 0,
    point_cost: row.point_cost || 0,
    starts_at: row.starts_at || '',
    ends_at: row.ends_at || '',
    status: row.status,
    public_note: row.public_note || '',
    used_count: row.used_count || 0,
    updated_at: row.updated_at || '',
    created_at: row.created_at || ''
  }
  if (!publicOnly) {
    item.usage_limit = row.usage_limit ?? null
    item.usage_per_customer = row.usage_per_customer ?? null
    item.internal_note = row.internal_note || ''
  }
  return item
}

function loyaltyRow(row) {
  if (!row) {
    return {
      customer_key: '',
      customer_name: '',
      phone: '',
      points_balance: 0,
      total_earned: 0,
      total_spent: 0,
      last_activity_at: '',
      updated_at: ''
    }
  }
  return {
    customer_key: row.customer_key,
    customer_name: row.customer_name || '',
    phone: row.phone || '',
    points_balance: row.points_balance || 0,
    total_earned: row.total_earned || 0,
    total_spent: row.total_spent || 0,
    last_activity_at: row.last_activity_at || '',
    updated_at: row.updated_at || ''
  }
}

export async function ensureSiteContentTables(env) {
  await env.DB.prepare(`
    CREATE TABLE IF NOT EXISTS site_posts (
      id TEXT PRIMARY KEY,
      slug TEXT UNIQUE NOT NULL,
      title TEXT NOT NULL,
      excerpt TEXT DEFAULT '',
      content_html TEXT DEFAULT '',
      cover_image_url TEXT DEFAULT '',
      gallery_json TEXT DEFAULT '[]',
      status TEXT DEFAULT 'draft',
      published_at DATETIME,
      sort_order INTEGER DEFAULT 0,
      created_by TEXT DEFAULT '',
      updated_by TEXT DEFAULT '',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `).run()
  await env.DB.prepare(`
    CREATE TABLE IF NOT EXISTS site_vouchers (
      id TEXT PRIMARY KEY,
      code TEXT UNIQUE NOT NULL,
      title TEXT NOT NULL,
      description TEXT DEFAULT '',
      voucher_type TEXT DEFAULT 'fixed',
      discount_value INTEGER DEFAULT 0,
      min_order_value INTEGER DEFAULT 0,
      max_discount_value INTEGER DEFAULT 0,
      point_cost INTEGER DEFAULT 0,
      usage_limit INTEGER,
      usage_per_customer INTEGER,
      used_count INTEGER DEFAULT 0,
      starts_at DATETIME,
      ends_at DATETIME,
      status TEXT DEFAULT 'draft',
      public_note TEXT DEFAULT '',
      internal_note TEXT DEFAULT '',
      created_by TEXT DEFAULT '',
      updated_by TEXT DEFAULT '',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `).run()
  await env.DB.prepare(`
    CREATE TABLE IF NOT EXISTS site_voucher_redemptions (
      id TEXT PRIMARY KEY,
      voucher_id TEXT NOT NULL,
      voucher_code TEXT NOT NULL,
      customer_key TEXT DEFAULT '',
      customer_name TEXT DEFAULT '',
      phone TEXT DEFAULT '',
      order_ref TEXT DEFAULT '',
      note TEXT DEFAULT '',
      source TEXT DEFAULT 'admin',
      redeemed_by TEXT DEFAULT '',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `).run()
  await env.DB.prepare(`
    CREATE TABLE IF NOT EXISTS loyalty_ledger (
      id TEXT PRIMARY KEY,
      customer_key TEXT NOT NULL,
      customer_name TEXT DEFAULT '',
      phone TEXT DEFAULT '',
      points_delta INTEGER NOT NULL,
      reason TEXT DEFAULT '',
      ref_type TEXT DEFAULT '',
      ref_id TEXT DEFAULT '',
      note TEXT DEFAULT '',
      created_by TEXT DEFAULT '',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `).run()
  await env.DB.prepare(`
    CREATE TABLE IF NOT EXISTS loyalty_balances (
      customer_key TEXT PRIMARY KEY,
      customer_name TEXT DEFAULT '',
      phone TEXT DEFAULT '',
      points_balance INTEGER DEFAULT 0,
      total_earned INTEGER DEFAULT 0,
      total_spent INTEGER DEFAULT 0,
      last_activity_at DATETIME,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `).run()
  await env.DB.batch([
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_site_posts_status_published ON site_posts(status, published_at DESC, updated_at DESC)`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_site_vouchers_status_window ON site_vouchers(status, starts_at, ends_at)`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_site_voucher_redemptions_voucher ON site_voucher_redemptions(voucher_id, customer_key)`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_loyalty_ledger_customer_created ON loyalty_ledger(customer_key, created_at DESC)`)
  ])
}

export async function getSiteAdminSummary(env) {
  await ensureSiteContentTables(env)
  const [posts, vouchers, redemptions, loyalty] = await Promise.all([
    env.DB.prepare(`
      SELECT
        COUNT(*) AS total,
        SUM(CASE WHEN status = 'published' THEN 1 ELSE 0 END) AS published,
        SUM(CASE WHEN status = 'draft' THEN 1 ELSE 0 END) AS draft
      FROM site_posts
    `).first(),
    env.DB.prepare(`
      SELECT
        COUNT(*) AS total,
        SUM(CASE WHEN status = 'active' THEN 1 ELSE 0 END) AS active
      FROM site_vouchers
    `).first(),
    env.DB.prepare(`SELECT COUNT(*) AS total FROM site_voucher_redemptions`).first(),
    env.DB.prepare(`
      SELECT
        COUNT(*) AS customers,
        COALESCE(SUM(points_balance), 0) AS points_balance
      FROM loyalty_balances
    `).first()
  ])
  return {
    posts_total: posts?.total || 0,
    posts_published: posts?.published || 0,
    posts_draft: posts?.draft || 0,
    vouchers_total: vouchers?.total || 0,
    vouchers_active: vouchers?.active || 0,
    voucher_redemptions: redemptions?.total || 0,
    loyalty_customers: loyalty?.customers || 0,
    loyalty_points_balance: loyalty?.points_balance || 0
  }
}

export async function listSitePosts(env, options = {}) {
  await ensureSiteContentTables(env)
  const limit = safeLimit(options.limit, 50, 100)
  const status = cleanText(options.status, 20).toLowerCase()
  const publicOnly = options.publicOnly === true
  const compact = options.compact === true
  const where = []
  const binds = []
  if (publicOnly) {
    where.push(`status = 'published'`)
  } else if (POST_STATUSES.has(status)) {
    where.push('status = ?')
    binds.push(status)
  }
  const sql = `
    SELECT * FROM site_posts
    ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
    ORDER BY sort_order ASC, datetime(COALESCE(published_at, updated_at, created_at)) DESC
    LIMIT ?
  `
  const { results } = await env.DB.prepare(sql).bind(...binds, limit).all()
  return (results || []).map(row => postRow(row, compact))
}

export async function getSitePostBySlug(env, slug, options = {}) {
  await ensureSiteContentTables(env)
  const normalized = normalizeSlug(slug)
  const row = await env.DB.prepare(`
    SELECT * FROM site_posts
    WHERE slug = ?
      ${options.publicOnly ? "AND status = 'published'" : ''}
    LIMIT 1
  `).bind(normalized).first()
  return postRow(row, false)
}

export async function createSitePost(env, input = {}, user = {}) {
  await ensureSiteContentTables(env)
  const title = cleanText(input.title, 180)
  if (!title) throw new Error('POST_TITLE_REQUIRED')
  const slug = normalizeSlug(input.slug || title)
  const status = normalizePostStatus(input.status)
  const publishedAt = status === 'published'
    ? (safeDateText(input.published_at) || new Date().toISOString())
    : safeDateText(input.published_at)
  const gallery = normalizeImageList(input.gallery || input.images)
  const cover = cleanText(input.cover_image_url || gallery[0] || '', 600)
  const id = crypto.randomUUID()
  await env.DB.prepare(`
    INSERT INTO site_posts (
      id, slug, title, excerpt, content_html, cover_image_url, gallery_json,
      status, published_at, sort_order, created_by, updated_by
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).bind(
    id,
    slug,
    title,
    cleanText(input.excerpt, 500),
    sanitizeSiteHtml(input.content_html || input.content),
    isSafeAssetUrl(cover) ? cover : '',
    JSON.stringify(gallery),
    status,
    publishedAt,
    safeNumber(input.sort_order, 0),
    cleanText(user.username || user.id, 80),
    cleanText(user.username || user.id, 80)
  ).run()
  return getSitePostBySlug(env, slug)
}

export async function updateSitePost(env, id, input = {}, user = {}) {
  await ensureSiteContentTables(env)
  const postId = cleanText(id, 80)
  const existing = await env.DB.prepare(`SELECT * FROM site_posts WHERE id = ? LIMIT 1`).bind(postId).first()
  if (!existing) throw new Error('POST_NOT_FOUND')
  const title = input.title !== undefined ? cleanText(input.title, 180) : existing.title
  if (!title) throw new Error('POST_TITLE_REQUIRED')
  const slug = input.slug !== undefined ? normalizeSlug(input.slug || title) : existing.slug
  const status = input.status !== undefined ? normalizePostStatus(input.status) : existing.status
  const publishedAt = status === 'published'
    ? (safeDateText(input.published_at) || existing.published_at || new Date().toISOString())
    : (input.published_at !== undefined ? safeDateText(input.published_at) : existing.published_at)
  const gallery = input.gallery !== undefined || input.images !== undefined
    ? normalizeImageList(input.gallery || input.images)
    : parseJsonArray(existing.gallery_json)
  const coverInput = input.cover_image_url !== undefined ? input.cover_image_url : existing.cover_image_url
  const cover = cleanText(coverInput || gallery[0] || '', 600)
  await env.DB.prepare(`
    UPDATE site_posts
    SET slug = ?, title = ?, excerpt = ?, content_html = ?, cover_image_url = ?,
      gallery_json = ?, status = ?, published_at = ?, sort_order = ?,
      updated_by = ?, updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `).bind(
    slug,
    title,
    input.excerpt !== undefined ? cleanText(input.excerpt, 500) : existing.excerpt,
    input.content_html !== undefined || input.content !== undefined
      ? sanitizeSiteHtml(input.content_html || input.content)
      : existing.content_html,
    isSafeAssetUrl(cover) ? cover : '',
    JSON.stringify(gallery),
    status,
    publishedAt,
    input.sort_order !== undefined ? safeNumber(input.sort_order, 0) : (existing.sort_order || 0),
    cleanText(user.username || user.id, 80),
    postId
  ).run()
  return getSitePostBySlug(env, slug)
}

export async function listSiteVouchers(env, options = {}) {
  await ensureSiteContentTables(env)
  const limit = safeLimit(options.limit, 50, 100)
  const publicOnly = options.publicOnly === true
  const status = cleanText(options.status, 20).toLowerCase()
  const where = []
  const binds = []
  if (publicOnly) {
    where.push(`status = 'active'`)
    where.push(`(starts_at IS NULL OR datetime(starts_at) <= datetime('now'))`)
    where.push(`(ends_at IS NULL OR datetime(ends_at) >= datetime('now'))`)
  } else if (VOUCHER_STATUSES.has(status)) {
    where.push('status = ?')
    binds.push(status)
  }
  const { results } = await env.DB.prepare(`
    SELECT * FROM site_vouchers
    ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
    ORDER BY datetime(COALESCE(starts_at, created_at)) DESC
    LIMIT ?
  `).bind(...binds, limit).all()
  return (results || []).map(row => voucherRow(row, publicOnly))
}

export async function createSiteVoucher(env, input = {}, user = {}) {
  await ensureSiteContentTables(env)
  const code = normalizeVoucherCode(input.code)
  const title = cleanText(input.title, 160)
  if (!code) throw new Error('VOUCHER_CODE_REQUIRED')
  if (!title) throw new Error('VOUCHER_TITLE_REQUIRED')
  const id = crypto.randomUUID()
  await env.DB.prepare(`
    INSERT INTO site_vouchers (
      id, code, title, description, voucher_type, discount_value, min_order_value,
      max_discount_value, point_cost, usage_limit, usage_per_customer,
      starts_at, ends_at, status, public_note, internal_note, created_by, updated_by
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).bind(
    id,
    code,
    title,
    cleanText(input.description, 500),
    normalizeVoucherType(input.voucher_type || input.type),
    safeNumber(input.discount_value, 0),
    safeNumber(input.min_order_value, 0),
    safeNumber(input.max_discount_value, 0),
    safeNumber(input.point_cost, 0),
    input.usage_limit === '' || input.usage_limit === null || input.usage_limit === undefined ? null : safeNumber(input.usage_limit, 0),
    input.usage_per_customer === '' || input.usage_per_customer === null || input.usage_per_customer === undefined ? null : safeNumber(input.usage_per_customer, 0),
    safeDateText(input.starts_at),
    safeDateText(input.ends_at),
    normalizeVoucherStatus(input.status),
    cleanText(input.public_note, 500),
    cleanText(input.internal_note, 500),
    cleanText(user.username || user.id, 80),
    cleanText(user.username || user.id, 80)
  ).run()
  const row = await env.DB.prepare(`SELECT * FROM site_vouchers WHERE id = ?`).bind(id).first()
  return voucherRow(row)
}

export async function updateSiteVoucher(env, id, input = {}, user = {}) {
  await ensureSiteContentTables(env)
  const voucherId = cleanText(id, 80)
  const existing = await env.DB.prepare(`SELECT * FROM site_vouchers WHERE id = ? LIMIT 1`).bind(voucherId).first()
  if (!existing) throw new Error('VOUCHER_NOT_FOUND')
  const code = input.code !== undefined ? normalizeVoucherCode(input.code) : existing.code
  const title = input.title !== undefined ? cleanText(input.title, 160) : existing.title
  if (!code) throw new Error('VOUCHER_CODE_REQUIRED')
  if (!title) throw new Error('VOUCHER_TITLE_REQUIRED')
  await env.DB.prepare(`
    UPDATE site_vouchers
    SET code = ?, title = ?, description = ?, voucher_type = ?, discount_value = ?,
      min_order_value = ?, max_discount_value = ?, point_cost = ?, usage_limit = ?,
      usage_per_customer = ?, starts_at = ?, ends_at = ?, status = ?,
      public_note = ?, internal_note = ?, updated_by = ?, updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `).bind(
    code,
    title,
    input.description !== undefined ? cleanText(input.description, 500) : existing.description,
    input.voucher_type !== undefined || input.type !== undefined ? normalizeVoucherType(input.voucher_type || input.type) : existing.voucher_type,
    input.discount_value !== undefined ? safeNumber(input.discount_value, 0) : (existing.discount_value || 0),
    input.min_order_value !== undefined ? safeNumber(input.min_order_value, 0) : (existing.min_order_value || 0),
    input.max_discount_value !== undefined ? safeNumber(input.max_discount_value, 0) : (existing.max_discount_value || 0),
    input.point_cost !== undefined ? safeNumber(input.point_cost, 0) : (existing.point_cost || 0),
    input.usage_limit !== undefined ? (input.usage_limit === '' || input.usage_limit === null ? null : safeNumber(input.usage_limit, 0)) : existing.usage_limit,
    input.usage_per_customer !== undefined ? (input.usage_per_customer === '' || input.usage_per_customer === null ? null : safeNumber(input.usage_per_customer, 0)) : existing.usage_per_customer,
    input.starts_at !== undefined ? safeDateText(input.starts_at) : existing.starts_at,
    input.ends_at !== undefined ? safeDateText(input.ends_at) : existing.ends_at,
    input.status !== undefined ? normalizeVoucherStatus(input.status) : existing.status,
    input.public_note !== undefined ? cleanText(input.public_note, 500) : existing.public_note,
    input.internal_note !== undefined ? cleanText(input.internal_note, 500) : existing.internal_note,
    cleanText(user.username || user.id, 80),
    voucherId
  ).run()
  const row = await env.DB.prepare(`SELECT * FROM site_vouchers WHERE id = ?`).bind(voucherId).first()
  return voucherRow(row)
}

export async function redeemSiteVoucher(env, id, input = {}, user = {}) {
  await ensureSiteContentTables(env)
  const voucherId = cleanText(id, 80)
  const voucher = await env.DB.prepare(`SELECT * FROM site_vouchers WHERE id = ? LIMIT 1`).bind(voucherId).first()
  if (!voucher) throw new Error('VOUCHER_NOT_FOUND')
  if (voucher.status !== 'active') throw new Error('VOUCHER_NOT_ACTIVE')
  if (voucher.usage_limit !== null && voucher.usage_limit !== undefined && Number(voucher.used_count || 0) >= Number(voucher.usage_limit)) {
    throw new Error('VOUCHER_USAGE_LIMIT_REACHED')
  }
  const phone = cleanText(input.phone, 40)
  const customerKey = normalizeCustomerKey(input.customer_key || phone)
  if (customerKey && voucher.usage_per_customer) {
    const used = await env.DB.prepare(`
      SELECT COUNT(*) AS count FROM site_voucher_redemptions
      WHERE voucher_id = ? AND customer_key = ?
    `).bind(voucherId, customerKey).first()
    if (Number(used?.count || 0) >= Number(voucher.usage_per_customer)) {
      throw new Error('VOUCHER_CUSTOMER_LIMIT_REACHED')
    }
  }
  const redemptionId = crypto.randomUUID()
  await env.DB.batch([
    env.DB.prepare(`
      INSERT INTO site_voucher_redemptions (
        id, voucher_id, voucher_code, customer_key, customer_name, phone,
        order_ref, note, source, redeemed_by
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).bind(
      redemptionId,
      voucherId,
      voucher.code,
      customerKey,
      cleanText(input.customer_name, 120),
      phone,
      cleanText(input.order_ref, 80),
      cleanText(input.note, 500),
      cleanText(input.source || 'admin', 40),
      cleanText(user.username || user.id, 80)
    ),
    env.DB.prepare(`
      UPDATE site_vouchers
      SET used_count = used_count + 1, updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).bind(voucherId)
  ])
  return { id: redemptionId, voucher_id: voucherId, voucher_code: voucher.code, customer_key: customerKey }
}

export async function getLoyaltyAccount(env, customerKey) {
  await ensureSiteContentTables(env)
  const key = normalizeCustomerKey(customerKey)
  if (!key) throw new Error('LOYALTY_CUSTOMER_REQUIRED')
  const [balance, ledger] = await Promise.all([
    env.DB.prepare(`SELECT * FROM loyalty_balances WHERE customer_key = ? LIMIT 1`).bind(key).first(),
    env.DB.prepare(`
      SELECT * FROM loyalty_ledger
      WHERE customer_key = ?
      ORDER BY datetime(created_at) DESC
      LIMIT 100
    `).bind(key).all()
  ])
  return {
    balance: loyaltyRow(balance || { customer_key: key }),
    ledger: (ledger.results || []).map(row => ({
      id: row.id,
      customer_key: row.customer_key,
      customer_name: row.customer_name || '',
      phone: row.phone || '',
      points_delta: row.points_delta || 0,
      reason: row.reason || '',
      ref_type: row.ref_type || '',
      ref_id: row.ref_id || '',
      note: row.note || '',
      created_by: row.created_by || '',
      created_at: row.created_at || ''
    }))
  }
}

export async function addLoyaltyLedger(env, input = {}, user = {}) {
  await ensureSiteContentTables(env)
  const phone = cleanText(input.phone, 40)
  const key = normalizeCustomerKey(input.customer_key || phone)
  const delta = Number.parseInt(input.points_delta, 10)
  if (!key) throw new Error('LOYALTY_CUSTOMER_REQUIRED')
  if (!Number.isFinite(delta) || delta === 0) throw new Error('LOYALTY_POINTS_REQUIRED')
  const existing = await env.DB.prepare(`SELECT * FROM loyalty_balances WHERE customer_key = ? LIMIT 1`).bind(key).first()
  const current = Number(existing?.points_balance || 0)
  const next = current + delta
  if (next < 0) throw new Error('LOYALTY_BALANCE_NEGATIVE')
  const earned = delta > 0 ? delta : 0
  const spent = delta < 0 ? Math.abs(delta) : 0
  const customerName = cleanText(input.customer_name || existing?.customer_name, 120)
  const id = crypto.randomUUID()
  await env.DB.batch([
    env.DB.prepare(`
      INSERT INTO loyalty_ledger (
        id, customer_key, customer_name, phone, points_delta, reason,
        ref_type, ref_id, note, created_by
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).bind(
      id,
      key,
      customerName,
      phone || existing?.phone || '',
      delta,
      cleanText(input.reason, 160),
      cleanText(input.ref_type, 40),
      cleanText(input.ref_id, 80),
      cleanText(input.note, 500),
      cleanText(user.username || user.id, 80)
    ),
    env.DB.prepare(`
      INSERT INTO loyalty_balances (
        customer_key, customer_name, phone, points_balance, total_earned,
        total_spent, last_activity_at, updated_at
      )
      VALUES (?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
      ON CONFLICT(customer_key) DO UPDATE SET
        customer_name = excluded.customer_name,
        phone = COALESCE(NULLIF(excluded.phone, ''), loyalty_balances.phone),
        points_balance = loyalty_balances.points_balance + ?,
        total_earned = loyalty_balances.total_earned + ?,
        total_spent = loyalty_balances.total_spent + ?,
        last_activity_at = CURRENT_TIMESTAMP,
        updated_at = CURRENT_TIMESTAMP
    `).bind(
      key,
      customerName,
      phone || existing?.phone || '',
      next,
      earned,
      spent,
      delta,
      earned,
      spent
    )
  ])
  return getLoyaltyAccount(env, key)
}
