import {
  detectReportMonth,
  extractPdfText,
  autoDetectAndParse,
  parseTiktokReport,
  reportNumberOrNull,
  normalizeAccountOwnerName
} from '../../handlers/report-parsers.js'
import { calculateOperationCosts } from '../../core/operations/cost-core.js'
import {
  storePlatformReportFile,
  findPlatformReportRow,
  fetchPlatformReportBinary,
  ensurePlatformReportStorageColumns
} from '../../core/operations/report-storage-core.js'
import { listReportLaneCapabilities } from '../../core/operations/report-lane-capability-core.js'
import { getReportDataLane, rowsToCsv } from '../../core/operations/report-data-lane-core.js'
import { normalizeShopeeIncomeReport } from '../../handlers/shopee-income-report.js'

const REPORT_BACKFILL_TASKS = ['doanh_thu', 'hoa_don', 'don_hang']

function absoluteReportNumberOrNull(data, key) {
  const value = reportNumberOrNull(data, key)
  return value === null ? null : Math.abs(value)
}

async function saveTiktokOrderFees(env, parsedJson, reportMonth) {
  if (!parsedJson || !Array.isArray(parsedJson.order_details)) return
  const rows = parsedJson.order_details
  if (!rows.length) return

  const batchSize = 50
  for (let index = 0; index < rows.length; index += batchSize) {
    const chunk = rows.slice(index, index + batchSize)
    const statements = chunk.map(row => env.DB.prepare(`
      INSERT INTO tiktok_order_fees
        (order_id, fee_commission, fee_payment, fee_service,
         fee_affiliate, fee_piship, fee_handling, fee_ads,
         tax_vat, tax_pit, total_fees, settlement, report_month)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(order_id) DO UPDATE SET
        fee_commission = excluded.fee_commission,
        fee_payment = excluded.fee_payment,
        fee_service = excluded.fee_service,
        fee_affiliate = excluded.fee_affiliate,
        fee_piship = excluded.fee_piship,
        fee_handling = excluded.fee_handling,
        fee_ads = excluded.fee_ads,
        tax_vat = excluded.tax_vat,
        tax_pit = excluded.tax_pit,
        total_fees = excluded.total_fees,
        settlement = excluded.settlement,
        report_month = excluded.report_month
    `).bind(
      row.order_id,
      absoluteReportNumberOrNull(row, 'fee_commission'),
      absoluteReportNumberOrNull(row, 'fee_payment'),
      absoluteReportNumberOrNull(row, 'fee_service'),
      absoluteReportNumberOrNull(row, 'fee_affiliate'),
      absoluteReportNumberOrNull(row, 'fee_piship'),
      absoluteReportNumberOrNull(row, 'fee_handling'),
      absoluteReportNumberOrNull(row, 'fee_ads'),
      absoluteReportNumberOrNull(row, 'tax_vat'),
      absoluteReportNumberOrNull(row, 'tax_pit'),
      absoluteReportNumberOrNull(row, 'total_fees'),
      reportNumberOrNull(row, 'settlement'),
      reportMonth
    ))
    await env.DB.batch(statements)
  }
}

function reportMonthFromDate(value) {
  return /^\d{4}-\d{2}/.test(value || '') ? value.slice(0, 7) : ''
}

function reportCleanText(value) {
  return String(value ?? '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim()
}

function fallbackAccountOwnerName({ platform = '', shop = '' } = {}) {
  const platformKey = reportCleanText(platform).toLowerCase()
  const shopKey = reportCleanText(shop).toLowerCase()
  if (platformKey === 'tiktok' && shopKey === '0909128999') return 'NGHIEM CHI HUY'
  if (platformKey === 'lazada' && shopKey === 'kinhdoanhonlinegiasoc@gmail.com') return 'NGHIEM CHI HUY'
  if (platformKey === 'shopee' && ['chihuy1984', 'chihuy2309', 'phambich2312'].includes(shopKey)) return 'NGHIEM CHI HUY'
  return ''
}

function reportBool(value, fallback = false) {
  if (value === true || value === 1 || value === '1' || value === 'true') return true
  if (value === false || value === 0 || value === '0' || value === 'false') return false
  return fallback
}

function reportInt(value, fallback, min, max) {
  const number = Number.parseInt(value, 10)
  if (!Number.isFinite(number)) return fallback
  return Math.min(Math.max(number, min), max)
}

function reportMonthToken(year, month) {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}`
}

function currentBangkokYearMonth() {
  const now = new Date(Date.now() + 7 * 60 * 60 * 1000)
  return {
    year: now.getUTCFullYear(),
    month: now.getUTCMonth() + 1
  }
}

function buildReportBackfillMonths(body = {}) {
  const current = currentBangkokYearMonth()
  const explicitMonths = Array.isArray(body.months)
    ? body.months
    : (body.month ? [body.month] : [])
  const year = reportInt(body.year, current.year, 2020, current.year + 1)
  if (explicitMonths.length) {
    return explicitMonths
      .map(month => reportInt(month, 0, 1, 12))
      .filter(Boolean)
      .map(month => ({ year, month, report_month: reportMonthToken(year, month) }))
  }

  const span = reportInt(body.month_span ?? body.span, 3, 1, 12)
  const includeCurrent = reportBool(body.include_current_month ?? body.includeCurrentMonth, false)
  const endDate = year === current.year
    ? new Date(Date.UTC(current.year, current.month - (includeCurrent ? 1 : 2), 1))
    : new Date(Date.UTC(year, 11, 1))
  const endYear = endDate.getUTCFullYear()
  const endMonth = endDate.getUTCMonth() + 1
  const months = []
  for (let offset = span - 1; offset >= 0; offset -= 1) {
    const date = new Date(Date.UTC(endYear, endMonth - 1 - offset, 1))
    months.push({
      year: date.getUTCFullYear(),
      month: date.getUTCMonth() + 1,
      report_month: reportMonthToken(date.getUTCFullYear(), date.getUTCMonth() + 1)
    })
  }
  return months
}

function reportTypesForTask(task) {
  if (task === 'doanh_thu') return ['income']
  if (task === 'hoa_don') return ['expense', 'phi-san', 'phi-dau-thau', 'hoa_don']
  return []
}

async function hasStoredMonthlyReport(env, candidate) {
  const platform = reportCleanText(candidate.platform).toLowerCase()
  const shop = reportCleanText(candidate.shop)
  if (!platform || !shop) return false

  if (candidate.task === 'don_hang') {
    const row = await env.DB.prepare(`
      SELECT COUNT(*) AS count
      FROM orders_v2
      WHERE LOWER(COALESCE(platform, '')) = ?
        AND LOWER(TRIM(COALESCE(shop, ''))) = LOWER(?)
        AND substr(COALESCE(order_date, ''), 1, 7) = ?
      LIMIT 1
    `).bind(platform, shop, candidate.report_month).first()
    return Number(row?.count || 0) > 0
  }

  const reportTypes = reportTypesForTask(candidate.task)
  if (!reportTypes.length) return false
  const placeholders = reportTypes.map(() => '?').join(',')
  const row = await env.DB.prepare(`
    SELECT COUNT(*) AS count
    FROM platform_reports
    WHERE LOWER(COALESCE(platform, '')) = ?
      AND LOWER(TRIM(COALESCE(shop, ''))) = LOWER(?)
      AND report_month = ?
      AND report_type IN (${placeholders})
    LIMIT 1
  `).bind(platform, shop, candidate.report_month, ...reportTypes).first()
  return Number(row?.count || 0) > 0
}

async function hasExistingMonthlyReportJob(env, candidate) {
  const row = await env.DB.prepare(`
    SELECT id, status
    FROM jobs
    WHERE LOWER(COALESCE(platform, '')) = ?
      AND LOWER(TRIM(COALESCE(shop_name, ''))) = LOWER(?)
      AND CAST(month AS INTEGER) = ?
      AND CAST(year AS INTEGER) = ?
      AND COALESCE(task_type, '') = ?
      AND COALESCE(from_date, '') = ''
      AND COALESCE(to_date, '') = ''
      AND (
        COALESCE(payload, '') LIKE '%"source":"report-backfill-core"%'
        OR COALESCE(payload, '') LIKE '%"source": "report-backfill-core"%'
        OR COALESCE(payload, '') LIKE '%"source":"report-upload-web"%'
        OR COALESCE(payload, '') LIKE '%"source": "report-upload-web"%'
      )
    ORDER BY id DESC
    LIMIT 1
  `).bind(
    reportCleanText(candidate.platform).toLowerCase(),
    reportCleanText(candidate.shop),
    candidate.month,
    candidate.year,
    candidate.task
  ).first()
  return row || null
}

async function insertReportBackfillJob(env, candidate, trigger) {
  const payload = {
    source: 'report-backfill-core',
    trigger: reportCleanText(trigger) || 'radar_monthly_report_queue',
    time_mode: 'month',
    action_type: 'legacy_report',
    task_type: candidate.task,
    report_key: candidate.task,
    platform: candidate.platform,
    shop: candidate.shop,
    month: candidate.month,
    year: candidate.year,
    report_month: candidate.report_month
  }
  const result = await env.DB.prepare(`
    INSERT INTO jobs (user_id, shop_name, platform, month, year, status, scheduled_at, task_type, from_date, to_date, payload)
    VALUES ('admin', ?, ?, ?, ?, 'queued', NULL, ?, NULL, NULL, ?)
  `).bind(
    candidate.shop,
    candidate.platform,
    candidate.month,
    candidate.year,
    candidate.task,
    JSON.stringify(payload)
  ).run()
  return result?.meta?.last_row_id || result?.lastRowId || result?.lastRowID || null
}

function reportBackfillCandidatesFromCapabilities(capabilities, months) {
  const candidates = []
  for (const platformGroup of capabilities?.platforms || []) {
    for (const shop of platformGroup.shops || []) {
      const platform = reportCleanText(shop.platform || platformGroup.platform).toLowerCase()
      const shopName = reportCleanText(shop.shop_name || shop.shop_key || shop.shop_display_name)
      if (!platform || !shopName) continue
      for (const lane of shop.report_lanes || []) {
        const task = reportCleanText(lane.report_key).toLowerCase()
        if (!REPORT_BACKFILL_TASKS.includes(task)) continue
        if (lane.lane !== 'browser_bot' || lane.eligible === false) continue
        for (const month of months) {
          candidates.push({
            platform,
            shop: shopName,
            task,
            month: month.month,
            year: month.year,
            report_month: month.report_month,
            lane: lane.lane
          })
        }
      }
    }
  }
  return candidates
}

function reportListParam(url, names = []) {
  return names
    .flatMap(name => url.searchParams.getAll(name))
    .flatMap(value => String(value || '').split(','))
    .map(value => value.trim())
    .filter(Boolean)
}

function appendReportFilters(url, conds, params) {
  const month = url.searchParams.get('month') || ''
  const fromMonth = reportMonthFromDate(url.searchParams.get('from') || '')
  const toMonth = reportMonthFromDate(url.searchParams.get('to') || '')
  const platform = url.searchParams.get('platform') || ''
  const reportType = url.searchParams.get('type') || ''
  const shopList = reportListParam(url, ['shop'])
  const accountOwnerList = reportListParam(url, ['account_owner', 'owner'])

  if (month) {
    conds.push('report_month = ?')
    params.push(month)
  } else {
    if (fromMonth) {
      conds.push('report_month >= ?')
      params.push(fromMonth)
    }
    if (toMonth) {
      conds.push('report_month <= ?')
      params.push(toMonth)
    }
  }

  if (platform) {
    conds.push('platform = ?')
    params.push(platform)
  }

  if (reportType) {
    conds.push('report_type = ?')
    params.push(reportType)
  }

  if (shopList.length === 1) {
    conds.push('shop = ?')
    params.push(shopList[0])
  } else if (shopList.length > 1) {
    conds.push(`shop IN (${shopList.map(() => '?').join(',')})`)
    shopList.forEach(shop => params.push(shop))
  }

  if (accountOwnerList.length === 1) {
    conds.push('account_owner_name = ?')
    params.push(accountOwnerList[0])
  } else if (accountOwnerList.length > 1) {
    conds.push(`account_owner_name IN (${accountOwnerList.map(() => '?').join(',')})`)
    accountOwnerList.forEach(owner => params.push(owner))
  }
}

async function uploadReport(request, env, cors) {
  if (request.method !== 'POST') {
    return new Response('Method not allowed', { status: 405, headers: cors })
  }

  const formData = await request.formData()
  const file = formData.get('file')
  const platform = formData.get('platform') || 'unknown'
  const shop = formData.get('shop') || ''
  const reportType = formData.get('report_type') || 'income'
  const platformKey = reportCleanText(platform).toLowerCase()
  const reportTypeKey = reportCleanText(reportType).toLowerCase()

  if (!file) {
    return Response.json({ error: 'Thiếu file' }, { status: 400, headers: cors })
  }

  const arrayBuffer = await file.arrayBuffer()
  const bytes = new Uint8Array(arrayBuffer)
  const fileName = file.name
  let parsed = {}
  const ext = fileName.split('.').pop().toLowerCase()
  const parsedJson = formData.get('parsed_json')

  if (parsedJson && platformKey === 'tiktok' && ext !== 'pdf') {
    try {
      parsed = parseTiktokReport(JSON.parse(parsedJson))
    } catch (error) {
      return Response.json({ status: 'error', error: 'parsed_json_invalid', message: String(error?.message || error) }, { status: 422, headers: cors })
    }
  } else if (parsedJson && platformKey === 'shopee' && reportTypeKey === 'income' && ext !== 'pdf') {
    try {
      parsed = normalizeShopeeIncomeReport(JSON.parse(parsedJson))
    } catch (error) {
      return Response.json({ status: 'error', error: 'shopee_income_parser_invalid', message: String(error?.message || error) }, { status: 422, headers: cors })
    }
  } else if (ext === 'pdf') {
    const clientText = formData.get('pdf_text') || ''
    const text = clientText.length > 50 ? clientText : await extractPdfText(bytes)
    if (text.length <= 50) {
      return Response.json({
        status: 'error',
        error: 'pdf_text_missing',
        message: 'Không đọc được nội dung PDF; báo cáo chưa được ghi số 0 giả.'
      }, { status: 422, headers: cors })
    }
    parsed = autoDetectAndParse(text, platform, reportType)
    if (!Object.keys(parsed).length) {
      return Response.json({
        status: 'error',
        error: 'pdf_parser_not_matched',
        message: 'Chưa nhận diện được mẫu PDF; báo cáo chưa được lưu.'
      }, { status: 422, headers: cors })
    }
  }

  if (reportTypeKey === 'income' && !Object.keys(parsed).length) {
    return Response.json({
      status: 'error',
      error: 'income_parser_not_matched',
      message: 'Chưa đọc được số liệu bắt buộc của báo cáo doanh thu; file chưa được lưu.'
    }, { status: 422, headers: cors })
  }

  const reportMonth = formData.get('report_month_override')
    || parsed._report_month
    || parsed._month
    || detectReportMonth(fileName)

  const storedFile = await storePlatformReportFile(env, {
    bytes,
    fileName,
    contentType: file.type || 'application/octet-stream',
    platform,
    shop,
    reportMonth,
    reportType
  })

  const accountOwnerName = normalizeAccountOwnerName(
    formData.get('account_owner_name')
    || parsed.account_owner_name
    || fallbackAccountOwnerName({ platform, shop })
  )
  const accountOwnerSource = accountOwnerName
    ? reportCleanText(formData.get('account_owner_source') || parsed.account_owner_source || (parsed.account_owner_name ? 'pdf_text' : 'shop_mapping'))
    : ''
  const parsedForStorage = accountOwnerName
    ? { ...parsed, account_owner_name: accountOwnerName, account_owner_source: accountOwnerSource }
    : parsed

  await ensurePlatformReportStorageColumns(env)
  await env.DB.prepare(`
    INSERT INTO platform_reports
      (platform, shop, report_month, report_type, file_name, r2_key,
       storage_provider, storage_key, storage_bucket, storage_parent_ref, storage_status,
       storage_uploaded_at, storage_migrated_at, file_size_bytes, content_type,
       gross_revenue, refund_amount, net_product_revenue,
       platform_subsidy, seller_voucher, co_funded_voucher,
       shipping_net, shipping_return, shipping_failed,
       fee_commission, fee_payment, fee_service,
       fee_affiliate, fee_piship_sfr, fee_handling, fee_ads, fee_total,
       compensation,
       tax_vat, tax_pit, tax_total,
       total_payout, account_owner_name, account_owner_source, raw_data)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(platform, report_month, file_name) DO UPDATE SET
      r2_key = excluded.r2_key,
      storage_provider = excluded.storage_provider,
      storage_key = excluded.storage_key,
      storage_bucket = excluded.storage_bucket,
      storage_parent_ref = excluded.storage_parent_ref,
      storage_status = excluded.storage_status,
      storage_uploaded_at = excluded.storage_uploaded_at,
      storage_migrated_at = excluded.storage_migrated_at,
      file_size_bytes = excluded.file_size_bytes,
      content_type = excluded.content_type,
      gross_revenue = excluded.gross_revenue,
      refund_amount = excluded.refund_amount,
      net_product_revenue = excluded.net_product_revenue,
      platform_subsidy = excluded.platform_subsidy,
      seller_voucher = excluded.seller_voucher,
      co_funded_voucher = excluded.co_funded_voucher,
      shipping_net = excluded.shipping_net,
      shipping_return = excluded.shipping_return,
      shipping_failed = excluded.shipping_failed,
      fee_commission = excluded.fee_commission,
      fee_payment = excluded.fee_payment,
      fee_service = excluded.fee_service,
      fee_affiliate = excluded.fee_affiliate,
      fee_piship_sfr = excluded.fee_piship_sfr,
      fee_handling = excluded.fee_handling,
      fee_ads = excluded.fee_ads,
      fee_total = excluded.fee_total,
      compensation = excluded.compensation,
      tax_vat = excluded.tax_vat,
      tax_pit = excluded.tax_pit,
      tax_total = excluded.tax_total,
      total_payout = excluded.total_payout,
      account_owner_name = excluded.account_owner_name,
      account_owner_source = excluded.account_owner_source,
      raw_data = excluded.raw_data
  `).bind(
    platform,
    shop,
    reportMonth,
    reportType,
    fileName,
    storedFile.r2_key || '',
    storedFile.storage_provider,
    storedFile.storage_key,
    storedFile.storage_bucket,
    storedFile.storage_parent_ref,
    storedFile.storage_status,
    storedFile.storage_uploaded_at,
    storedFile.storage_migrated_at || '',
    storedFile.file_size_bytes || bytes.length || 0,
    storedFile.content_type || file.type || 'application/octet-stream',
    reportNumberOrNull(parsed, 'gross_revenue'),
    reportNumberOrNull(parsed, 'refund_amount'),
    reportNumberOrNull(parsed, 'net_product_revenue'),
    reportNumberOrNull(parsed, 'platform_subsidy'),
    reportNumberOrNull(parsed, 'seller_voucher'),
    reportNumberOrNull(parsed, 'co_funded_voucher'),
    reportNumberOrNull(parsed, 'shipping_net'),
    reportNumberOrNull(parsed, 'shipping_return'),
    reportNumberOrNull(parsed, 'shipping_failed'),
    reportNumberOrNull(parsed, 'fee_commission'),
    reportNumberOrNull(parsed, 'fee_payment'),
    reportNumberOrNull(parsed, 'fee_service'),
    reportNumberOrNull(parsed, 'fee_affiliate'),
    reportNumberOrNull(parsed, 'fee_piship_sfr'),
    reportNumberOrNull(parsed, 'fee_handling'),
    reportNumberOrNull(parsed, 'fee_ads'),
    reportNumberOrNull(parsed, 'fee_total'),
    reportNumberOrNull(parsed, 'compensation'),
    reportNumberOrNull(parsed, 'tax_vat'),
    reportNumberOrNull(parsed, 'tax_pit'),
    reportNumberOrNull(parsed, 'tax_total'),
    reportNumberOrNull(parsed, 'total_payout'),
    accountOwnerName,
    accountOwnerSource,
    JSON.stringify(parsedForStorage)
  ).run()

  if (platform === 'tiktok' && reportType === 'income' && parsedJson) {
    await saveTiktokOrderFees(env, JSON.parse(parsedJson), reportMonth)
  }

  return Response.json({
    status: 'ok',
    r2_key: storedFile.r2_key || '',
    storage_provider: storedFile.storage_provider,
    storage_key: storedFile.storage_key,
    report_month: reportMonth,
    parsed: parsedForStorage
  }, { headers: cors })
}

async function getReportSummary(request, env, cors) {
  await ensurePlatformReportStorageColumns(env)
  const url = new URL(request.url)
  const baseParams = []
  const baseConds = []
  appendReportFilters(url, baseConds, baseParams)
  const baseWhere = baseConds.length ? `AND ${baseConds.join(' AND ')}` : ''

  const row = await env.DB.prepare(`
    SELECT
      SUM(gross_revenue) AS total_gross_revenue,
      SUM(net_product_revenue) AS total_net_product_revenue,
      SUM(refund_amount) AS total_refund,
      SUM(co_funded_voucher) AS total_co_funded_voucher,
      SUM(fee_commission) AS total_fee_commission,
      SUM(fee_payment) AS total_fee_payment,
      SUM(fee_affiliate) AS total_fee_affiliate,
      SUM(fee_piship_sfr) AS total_fee_piship,
      SUM(fee_service) AS total_fee_service,
      SUM(fee_handling) AS total_fee_handling,
      SUM(COALESCE(fee_ads, 0)) AS total_fee_ads_income,
      SUM(fee_total) AS total_fee_report,
      SUM(tax_total) AS total_tax_report,
      SUM(total_payout) AS total_payout,
      SUM(COALESCE(shipping_net, 0)) AS total_shipping_net,
      SUM(COALESCE(shipping_return, 0)) AS total_shipping_return,
      SUM(COALESCE(shipping_failed, 0)) AS total_shipping_failed
    FROM platform_reports
    WHERE report_type = 'income' ${baseWhere}
  `).bind(...baseParams).first()

  const adsRow = await env.DB.prepare(`
    SELECT SUM(COALESCE(fee_total, 0)) AS total_fee_dau_thau
    FROM platform_reports
    WHERE report_type = 'phi-dau-thau' ${baseWhere}
  `).bind(...baseParams).first()

  const shops = await env.DB.prepare(`
    SELECT
      shop, platform,
      SUM(gross_revenue) AS gross_revenue,
      SUM(net_product_revenue) AS net_product_revenue,
      SUM(refund_amount) AS refund_amount,
      SUM(fee_total) AS fee_total,
      SUM(tax_total) AS tax_total,
      SUM(total_payout) AS total_payout
    FROM platform_reports
    WHERE report_type = 'income' ${baseWhere}
    GROUP BY shop, platform
    ORDER BY gross_revenue DESC
  `).bind(...baseParams).all()

  return Response.json({
    ...row,
    total_fee_ads: (row?.total_fee_ads_income || 0) + (adsRow?.total_fee_dau_thau || 0),
    total_shipping_failed: row?.total_shipping_failed || 0,
    total_return_shipping: row?.total_shipping_return || 0,
    shops: shops.results || []
  }, { headers: cors })
}

async function getOperationCosts(request, env, cors) {
  const result = await calculateOperationCosts(env, new URL(request.url))
  return Response.json(result, { headers: cors })
}

async function getReportCapabilities(request, env, cors) {
  const url = new URL(request.url)
  const result = await listReportLaneCapabilities(env, {
    platform: url.searchParams.get('platform') || '',
    limit: 300
  })
  return Response.json({ status: 'ok', ...result }, { headers: cors })
}

async function createReportBackfillRun(request, env, cors) {
  if (request.method !== 'POST') {
    return new Response('Method not allowed', { status: 405, headers: cors })
  }

  const body = await request.json().catch(() => ({}))
  const maxJobs = reportInt(body.max_jobs ?? body.maxJobs, 1, 1, 20)
  const dryRun = reportBool(body.dry_run ?? body.dryRun, false)
  const force = reportBool(body.force, false)
  const platformFilter = reportCleanText(body.platform).toLowerCase()
  const months = buildReportBackfillMonths(body)
  const capabilities = await listReportLaneCapabilities(env, {
    platform: platformFilter,
    limit: 300
  })
  const candidates = reportBackfillCandidatesFromCapabilities(capabilities, months)
  const createdJobIds = []
  const samples = []
  let hasReport = 0
  let existingJob = 0
  let skippedUnsupported = 0

  for (const candidate of candidates) {
    const stored = force ? false : await hasStoredMonthlyReport(env, candidate)
    if (stored) {
      hasReport += 1
      continue
    }

    const existing = force ? null : await hasExistingMonthlyReportJob(env, candidate)
    if (existing) {
      existingJob += 1
      if (samples.length < 10) {
        samples.push({ ...candidate, status: 'existing_job', job_id: existing.id, job_status: existing.status })
      }
      continue
    }

    if (!REPORT_BACKFILL_TASKS.includes(candidate.task)) {
      skippedUnsupported += 1
      continue
    }

    if (samples.length < 10) samples.push({ ...candidate, status: dryRun ? 'would_create' : 'created' })
    if (!dryRun && createdJobIds.length < maxJobs) {
      createdJobIds.push(await insertReportBackfillJob(env, candidate, body.trigger))
    }
    if (createdJobIds.length >= maxJobs) break
  }

  const status = createdJobIds.length
    ? 'queued'
    : (candidates.length === hasReport + existingJob + skippedUnsupported ? 'no_report_job' : (dryRun ? 'dry_run' : 'no_report_job'))

  return Response.json({
    status,
    dry_run: dryRun,
    force,
    max_jobs: maxJobs,
    evaluated_count: candidates.length,
    has_report: hasReport,
    existing_job: existingJob,
    skipped_unsupported: skippedUnsupported,
    created_count: createdJobIds.filter(Boolean).length,
    created_job_ids: createdJobIds.filter(Boolean),
    months,
    samples
  }, { headers: cors })
}

async function getReports(request, env, cors) {
  await ensurePlatformReportStorageColumns(env)
  const url = new URL(request.url)
  const mode = String(url.searchParams.get('mode') || '').trim().toLowerCase()
  if (mode === 'data_lane') {
    const result = await getReportDataLane(env, {
      platform: url.searchParams.get('platform') || '',
      report_key: url.searchParams.get('report_key') || '',
      from: url.searchParams.get('from') || '',
      to: url.searchParams.get('to') || '',
      shop: url.searchParams.getAll('shop'),
      limit: url.searchParams.get('limit') || ''
    })

    if (result.status !== 'ok') {
      return Response.json(result, { status: 400, headers: cors })
    }

    const format = String(url.searchParams.get('format') || '').trim().toLowerCase()
    if (format === 'csv') {
      const fromToken = String(result.from_date || '').replace(/-/g, '')
      const toToken = String(result.to_date || '').replace(/-/g, '')
      const fileName = [
        result.platform || 'report',
        result.report_key || 'data',
        'normalized',
        fromToken,
        toToken
      ].filter(Boolean).join('-') + '.csv'

      return new Response(rowsToCsv(result.columns || [], result.rows || []), {
        headers: {
          ...cors,
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': `attachment; filename="${fileName}"`
        }
      })
    }

    return Response.json(result, { headers: cors })
  }

  const conds = ['1=1']
  const params = []
  appendReportFilters(url, conds, params)

  const rows = await env.DB.prepare(`
    SELECT *
    FROM platform_reports
    WHERE ${conds.join(' AND ')}
    ORDER BY
      COALESCE(storage_uploaded_at, '') DESC,
      report_month DESC,
      id DESC
  `).bind(...params).all()

  return Response.json(rows.results || [], { headers: cors })
}

async function getReportFile(request, env, cors) {
  const url = new URL(request.url)
  const row = await findPlatformReportRow(env, {
    id: url.searchParams.get('id'),
    key: url.searchParams.get('key')
  })
  if (!row) {
    return new Response('File not found', { status: 404, headers: cors })
  }

  let file
  try {
    file = await fetchPlatformReportBinary(env, row)
  } catch (error) {
    const message = String(error?.message || error)
    const status = /not_found|missing/i.test(message) ? 404 : 500
    return new Response(message, { status, headers: cors })
  }
  return new Response(file.body, {
    headers: {
      ...cors,
      'Content-Type': file.content_type || 'application/octet-stream',
      'Content-Disposition': `attachment; filename="${file.file_name || row.file_name || 'report-file'}"`
    }
  })
}

export {
  uploadReport,
  getReportSummary,
  getOperationCosts,
  getReports,
  getReportFile,
  getReportCapabilities,
  createReportBackfillRun
}
