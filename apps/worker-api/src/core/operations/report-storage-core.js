function cleanText(value) {
  return String(value ?? '').replace(/\u00a0/g, ' ').trim()
}

function reportFolderType(reportType) {
  return {
    income: 'Doanh Thu',
    expense: 'Chi Phí',
    orders: 'Đơn Hàng',
    'phi-dau-thau': 'Quảng Cáo'
  }[cleanText(reportType)] || 'Doanh Thu'
}

function reportPlatformFolder(platform) {
  return {
    shopee: 'Shopee',
    tiktok: 'TikTok',
    lazada: 'Lazada'
  }[cleanText(platform).toLowerCase()] || cleanText(platform) || 'unknown'
}

function buildLegacyR2Key({ reportMonth, reportType, platform, fileName }) {
  return `${cleanText(reportMonth)}/${reportFolderType(reportType)}/${reportPlatformFolder(platform)}/${cleanText(fileName)}`
}

async function ensureColumn(env, table, column, definition) {
  const info = await env.DB.prepare(`PRAGMA table_info(${table})`).all().catch(() => ({ results: [] }))
  const hasColumn = (info.results || []).some(row => cleanText(row.name) === column)
  if (!hasColumn) {
    await env.DB.prepare(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`).run()
  }
}

export async function ensurePlatformReportStorageColumns(env) {
  if (!env?.DB?.prepare) return
  await ensureColumn(env, 'platform_reports', 'storage_provider', "TEXT DEFAULT ''")
  await ensureColumn(env, 'platform_reports', 'storage_key', "TEXT DEFAULT ''")
  await ensureColumn(env, 'platform_reports', 'storage_bucket', "TEXT DEFAULT ''")
  await ensureColumn(env, 'platform_reports', 'storage_parent_ref', "TEXT DEFAULT ''")
  await ensureColumn(env, 'platform_reports', 'storage_status', "TEXT DEFAULT ''")
  await ensureColumn(env, 'platform_reports', 'storage_uploaded_at', "TEXT DEFAULT ''")
  await ensureColumn(env, 'platform_reports', 'storage_migrated_at', "TEXT DEFAULT ''")
  await ensureColumn(env, 'platform_reports', 'file_size_bytes', 'INTEGER DEFAULT 0')
  await ensureColumn(env, 'platform_reports', 'content_type', "TEXT DEFAULT ''")
  await ensureColumn(env, 'platform_reports', 'account_owner_name', "TEXT DEFAULT ''")
  await ensureColumn(env, 'platform_reports', 'account_owner_source', "TEXT DEFAULT ''")
}

export function normalizePlatformReportStorage(row = {}) {
  const key = cleanText(row.storage_key || row.r2_key)
  return {
    provider: key ? 'r2' : '',
    key,
    bucket: cleanText(row.storage_bucket) || 'STORAGE',
    content_type: cleanText(row.content_type) || 'application/octet-stream',
    file_name: cleanText(row.file_name) || key.split('/').pop() || '',
    r2_key: cleanText(row.r2_key || key),
    uploaded_at: cleanText(row.storage_uploaded_at),
    status: cleanText(row.storage_status) || 'ready'
  }
}

export function reportStorageRuntimeStatus() {
  return {
    active_provider: 'r2',
    lane_ready: true,
    drive_ready: false,
    missing_drive_config: []
  }
}

export async function storePlatformReportFile(env, payload = {}) {
  await ensurePlatformReportStorageColumns(env)
  const r2Key = buildLegacyR2Key(payload)
  await env.STORAGE.put(r2Key, payload.bytes, {
    httpMetadata: { contentType: cleanText(payload.contentType) || 'application/octet-stream' },
    customMetadata: {
      platform: cleanText(payload.platform),
      shop: cleanText(payload.shop),
      report_month: cleanText(payload.reportMonth),
      report_type: cleanText(payload.reportType)
    }
  })
  return {
    storage_provider: 'r2',
    storage_key: r2Key,
    storage_bucket: 'STORAGE',
    storage_parent_ref: '',
    storage_status: 'ready',
    storage_uploaded_at: new Date().toISOString(),
    storage_migrated_at: '',
    file_size_bytes: Number(payload.bytes?.length || 0) || 0,
    content_type: cleanText(payload.contentType) || 'application/octet-stream',
    r2_key: r2Key
  }
}

export async function fetchPlatformReportBinary(env, row = {}) {
  const storage = normalizePlatformReportStorage(row)
  if (!cleanText(storage.key)) throw new Error('report_storage_missing')
  const object = await env.STORAGE.get(storage.key)
  if (!object) throw new Error('report_file_not_found')
  return {
    body: object.body,
    content_type: cleanText(object.httpMetadata?.contentType) || storage.content_type,
    file_name: storage.file_name
  }
}

export async function deletePlatformReportBinary(env, row = {}) {
  const storage = normalizePlatformReportStorage(row)
  if (!cleanText(storage.key)) return
  await env.STORAGE.delete(storage.key)
}

export async function findPlatformReportRow(env, { id = '', key = '' } = {}) {
  await ensurePlatformReportStorageColumns(env)
  const cleanId = Number(id || 0)
  const cleanKey = cleanText(key)
  if (cleanId > 0) {
    return env.DB.prepare(`
      SELECT *
      FROM platform_reports
      WHERE id = ?
      LIMIT 1
    `).bind(cleanId).first()
  }
  if (cleanKey) {
    return env.DB.prepare(`
      SELECT *
      FROM platform_reports
      WHERE r2_key = ?
         OR storage_key = ?
      LIMIT 1
    `).bind(cleanKey, cleanKey).first()
  }
  return null
}
