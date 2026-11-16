import { backfillHistoricalFinanceFeeReceipts } from '../../core/orders/finance-core.js'
import { getQuotaStatus, createQuotaExceededResponse, createQuotaThrottledResponse } from '../../core/operations/d1-quota-guard.js'

const MAX_REQUEST_BYTES = 2048
const APPLY_ENABLED_FLAG = '1'

function reply(data, status, cors) {
  return Response.json(data, {
    status,
    headers: { ...cors, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }
  })
}

// Admin-only manual maintenance. No cron or default deployment entitlement.
// The real backend session must resolve to admin; arbitrary caller headers,
// a Bot API key, manager role, or a client-supplied role are insufficient.
export async function handleFinanceLegacyFeeBackfill(request, env, cors, getAdminUserFromRequest) {
  // Legacy repair is maintenance, never critical OMS traffic. The upstream
  // generic Worker dispatcher currently categorizes unknown /api/finance paths
  // as standard; enforce non-critical priority here without changing another
  // agent's in-progress global quota guard. No DB query is issued when paused.
  const quota = getQuotaStatus(env)
  if (!quota.canExecute('non_critical')) {
    if (quota.level === 'EXCEEDED')
      return createQuotaExceededResponse(cors, 'Finance legacy maintenance paused at D1 daily limit', quota)
    return createQuotaThrottledResponse(cors, 'finance_legacy_fee_backfill', {
      level: quota.level, priority: 'non_critical', quotaStatus: quota
    })
  }

  let user
  try {
    // Read-only auth avoids implicit session/DDL writes on preview.
    user = await getAdminUserFromRequest(request, env, { readOnly: true })
  } catch {
    return reply({ ok: false, error: 'admin_session_unavailable' }, 503, cors)
  }
  if (!user) return reply({ ok: false, error: 'authentication_required' }, 401, cors)
  if (user.role !== 'admin') return reply({ ok: false, error: 'admin_only' }, 403, cors)

  const routeUrl = new URL(request.url)
  const getPreview = routeUrl.pathname === '/api/finance/legacy-fee-backfill/preview'
  if (getPreview && request.method !== 'GET')
    return reply({ ok: false, error: 'method_not_allowed' }, 405, { ...cors, Allow: 'GET' })
  if (!getPreview && request.method !== 'POST')
    return reply({ ok: false, error: 'method_not_allowed' }, 405, { ...cors, Allow: 'POST' })

  let body
  if (getPreview) {
    // Read-only GET avoids the full Worker's reviewer POST preflight,
    // which updates app_sessions.last_seen_at for authenticated requests.
    // Restrict query params and never accept a write mode on this endpoint.
    const params = routeUrl.searchParams
    const names = [...params.keys()]
    if (routeUrl.search.length > MAX_REQUEST_BYTES ||
        names.some(name => !['afterOrderId', 'limit'].includes(name) || params.getAll(name).length !== 1))
      return reply({ ok: false, error: 'invalid_preview_query' }, 400, cors)
    body = {
      mode: 'preview',
      afterOrderId: params.get('afterOrderId') ?? undefined,
      limit: params.has('limit') ? params.get('limit') : undefined
    }
  } else {
    if (!/^application\/json(?:\s*;|\s*$)/i.test(request.headers.get('Content-Type') || ''))
      return reply({ ok: false, error: 'json_content_type_required' }, 415, cors)
    const length = Number(request.headers.get('Content-Length'))
    if (Number.isFinite(length) && length > MAX_REQUEST_BYTES)
      return reply({ ok: false, error: 'request_too_large' }, 413, cors)
    try {
      const raw = await request.text()
      if (new TextEncoder().encode(raw).byteLength > MAX_REQUEST_BYTES)
        return reply({ ok: false, error: 'request_too_large' }, 413, cors)
      body = JSON.parse(raw)
      if (!body || Array.isArray(body) || typeof body !== 'object')
        return reply({ ok: false, error: 'invalid_body' }, 400, cors)
    } catch {
      return reply({ ok: false, error: 'invalid_json' }, 400, cors)
    }
  }

  const mode = body.mode === undefined ? 'preview' : body.mode
  if (!['preview', 'apply'].includes(mode))
    return reply({ ok: false, error: 'invalid_mode' }, 400, cors)
  const options = {
    mode: 'preview', afterOrderId: body.afterOrderId, limit: body.limit
  }

  if (mode === 'apply' && String(env.FINANCE_LEGACY_FEE_BACKFILL_APPLY_ENABLED ?? '') !== APPLY_ENABLED_FLAG)
    return reply({ ok: false, error: 'apply_disabled' }, 403, cors)

  try {
    // Every apply must be paired with the current server-side preview of the
    // same bounded keyset page, not a client-provided count or permission.
    const preview = await backfillHistoricalFinanceFeeReceipts(env, options)
    if (mode === 'preview')
      return reply({ ok: true, ...preview }, preview.status === 'PASS' ? 200 : 409, cors)

    const confirmation = body.confirmation
    if (!confirmation || typeof confirmation !== 'object' || Array.isArray(confirmation) ||
        confirmation.nextCursor !== preview.nextCursor ||
        confirmation.planned !== preview.counts.planned ||
        confirmation.scanned !== preview.counts.scanned ||
        confirmation.cursor !== preview.cursor ||
        preview.status !== 'PASS') {
      return reply({ ok: false, error: 'preview_confirmation_mismatch', preview }, 409, cors)
    }
    const result = await backfillHistoricalFinanceFeeReceipts(env, {
      ...options, mode: 'apply'
    })
    return reply({ ok: result.status === 'PASS', ...result },
      result.status === 'PASS' ? 200 : 409, cors)
  } catch (error) {
    if (/^FINANCE_LEGACY_BACKFILL_(MODE|PAGE_LIMIT|CURSOR)_INVALID$/.test(error?.message || ''))
      return reply({ ok: false, error: error.message }, 400, cors)
    // Never leak database internals or raw fee payloads through this route.
    return reply({ ok: false, error: 'legacy_backfill_unavailable' }, 503, cors)
  }
}
