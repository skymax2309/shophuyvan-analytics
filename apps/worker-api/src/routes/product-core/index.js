import {
  approveProductKnowledge,
  createProductKnowledge,
  getKnowledgeById,
  getVisualDnaById,
  getVisualDnaEvents,
  getVisualDnaForSku,
  patchProductKnowledge,
  rejectProductKnowledge,
  submitProductKnowledgeReview,
} from '../../core/products/product-core-workflow.js'
import {
  listProductKnowledge,
  productKnowledgeSummary
} from '../../core/products/product-knowledge-query-core.js'
import { syncApprovedVisualDnaBundle } from '../../core/products/product-core-visual-dna-bundle.js'
import { listUnmatchedProductCandidates, recordUnmatchedProductCandidate } from '../../core/products/product-core-unmatched.js'
import {
  listProductKnowledgeSources,
  saveProductKnowledgeSource,
  updateProductKnowledgeSourceStatus,
  uploadProductKnowledgeSource
} from '../../core/products/product-core-sources.js'
import {
  claimProductAiJob,
  completeProductAiJob,
  createProductAiJob,
  getProductAiJob,
  heartbeatProductAiJob,
  listProductAiJobs
} from '../../core/products/product-ai-job-core.js'
import { getProductAiJobMonitor } from '../../core/products/product-ai-job-monitor.js'
import {
  backfillApprovedVisualDnaKnowledge,
  listApprovedVisualDnaBackfillCandidates
} from '../../core/products/product-ai-job-backfill-core.js'
import {
  backfillVisualDnaGroundingAssets,
  listVisualDnaGroundingBackfillCandidates
} from '../../core/products/visual-dna-grounding-backfill.js'
import {
  exactReferenceAllowlistConfig,
  validateVisualDnaGrounding,
  visualDnaGrounding
} from '../../core/products/visual-dna-grounding.js'

function json(data, cors, status = 200) {
  return Response.json(data, {
    status,
    headers: {
      ...cors,
      'Cache-Control': 'no-store'
    }
  })
}

function cleanPathPart(value) {
  return decodeURIComponent(String(value || '')).replace(/\u00a0/g, ' ').trim()
}

function visualDnaGroundingIdFromPath(pathname = '') {
  const exactMatch = String(pathname || '').match(/^\/api\/product-core\/visual-dna\/(\d+)\/grounding$/)
  if (exactMatch) return Number(exactMatch[1])
  const parts = String(pathname || '').split('/').filter(Boolean)
  if (
    parts.length === 5 &&
    parts[0] === 'api' &&
    parts[1] === 'product-core' &&
    parts[2] === 'visual-dna' &&
    parts[4] === 'grounding'
  ) {
    const visualDnaId = Number(parts[3])
    if (Number.isInteger(visualDnaId) && visualDnaId > 0) return visualDnaId
  }
  return null
}

function cleanToken(value) {
  return String(value || '').trim()
}

function bearerToken(request) {
  const auth = cleanToken(request.headers.get('Authorization'))
  const match = auth.match(/^Bearer\s+(.+)$/i)
  return match ? cleanToken(match[1]) : ''
}

function constantTimeEqual(left, right) {
  const a = cleanToken(left)
  const b = cleanToken(right)
  let diff = a.length === b.length ? 0 : 1
  const max = Math.max(a.length, b.length)
  for (let i = 0; i < max; i += 1) {
    diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0)
  }
  return diff === 0
}

function productCoreServiceToken(request) {
  return cleanToken(request.headers.get('X-API-Key')) ||
    cleanToken(request.headers.get('X-Product-Core-Token')) ||
    bearerToken(request)
}

function configuredProductCoreTokens(env) {
  return [
    env.PRODUCT_CORE_VISUAL_DNA_SYNC_TOKEN,
    env.IMAGEFLOW_PRODUCT_CORE_SYNC_TOKEN,
    env.PRODUCT_CORE_API_TOKEN
  ].map(cleanToken).filter(Boolean)
}

async function authFromRequest(request, env, getAdminUserFromRequest) {
  const user = getAdminUserFromRequest
    ? await getAdminUserFromRequest(request, env).catch(() => null)
    : null
  if (user) {
    return {
      ok: true,
      actor: { type: 'user', id: user.username || user.id || 'admin_user' }
    }
  }

  const providedToken = productCoreServiceToken(request)
  const tokens = configuredProductCoreTokens(env)
  if (providedToken && tokens.some(token => constantTimeEqual(providedToken, token))) {
    return {
      ok: true,
      actor: { type: 'service', id: request.headers.get('x-shv-actor') || 'imageflow_sync' }
    }
  }

  return {
    ok: false,
    status: providedToken ? 403 : 401,
    error: providedToken ? 'product_core_auth_forbidden' : 'product_core_auth_required'
  }
}

function responseForResult(result, cors) {
  if (result?.ok !== false) return json(result, cors)
  return json(result, cors, result.status || 400)
}

function isD1CapacityError(error) {
  const text = [
    error?.name,
    error?.message,
    error?.cause?.message,
    String(error || '')
  ].map(cleanToken).filter(Boolean).join(' ').toLowerCase()
  return /sqlite_full|database or disk is full|database is full|maximum database size|max(?:imum)? database size|database size limit|d1.*size.*limit|exceeded.*database.*size/.test(text)
}

async function guardedProductCoreWrite(action, cors, operation) {
  try {
    return responseForResult(await action(), cors)
  } catch (error) {
    if (!isD1CapacityError(error)) throw error
    return json({
      ok: false,
      status: 'blocked',
      error: 'd1_capacity_blocked',
      error_code: 'd1_capacity_blocked',
      retryable: true,
      operation,
      message: 'Product Core write is blocked because D1 capacity is exhausted. Run D1 retention or capacity split before retrying.',
      details: {
        original_error: cleanToken(error?.message || String(error || '')).slice(0, 500)
      }
    }, cors, 503)
  }
}

async function bodyJson(request) {
  return request.json().catch(() => ({}))
}

export async function handleProductCore(request, env, cors, getAdminUserFromRequest) {
  const url = new URL(request.url)
  const auth = await authFromRequest(request, env, getAdminUserFromRequest)
  if (!auth.ok) return json({ ok: false, error: auth.error }, cors, auth.status)
  const actor = auth.actor

  if (url.pathname === '/api/product-core/ai-jobs/claim' && request.method === 'POST') {
    if (actor.type !== 'service') return json({ ok: false, error: 'runner_service_auth_required' }, cors, 403)
    return responseForResult(await claimProductAiJob(env, await bodyJson(request)), cors)
  }

  const aiJobActionMatch = url.pathname.match(/^\/api\/product-core\/ai-jobs\/([^/]+)\/(heartbeat|complete)$/)
  if (aiJobActionMatch && request.method === 'POST') {
    if (actor.type !== 'service') return json({ ok: false, error: 'runner_service_auth_required' }, cors, 403)
    const id = cleanPathPart(aiJobActionMatch[1])
    const body = await bodyJson(request)
    if (aiJobActionMatch[2] === 'heartbeat') {
      return responseForResult(await heartbeatProductAiJob(env, id, body), cors)
    }
    return responseForResult(await completeProductAiJob(env, id, body), cors)
  }

  if (url.pathname === '/api/product-core/ai-jobs' && request.method === 'POST') {
    return responseForResult(await createProductAiJob(env, await bodyJson(request), actor, {
      idempotency_key: request.headers.get('Idempotency-Key')
    }), cors)
  }

  if (url.pathname === '/api/product-core/ai-jobs' && request.method === 'GET') {
    return json({
      ok: true,
      jobs: await listProductAiJobs(env, {
        status: url.searchParams.get('status') || 'all',
        sku: url.searchParams.get('sku'),
        knowledge_group_key: url.searchParams.get('knowledge_group_key') || url.searchParams.get('product_group_key'),
        limit: url.searchParams.get('limit')
      })
    }, cors)
  }

  if (url.pathname === '/api/product-core/ai-jobs/monitor' && request.method === 'GET') {
    return responseForResult(await getProductAiJobMonitor(env, {
      window_minutes: url.searchParams.get('window_minutes'),
      baseline_days: url.searchParams.get('baseline_days'),
      alert_multiplier: url.searchParams.get('alert_multiplier')
    }), cors)
  }

  const aiJobMatch = url.pathname.match(/^\/api\/product-core\/ai-jobs\/([^/]+)$/)
  if (aiJobMatch && request.method === 'GET') {
    const job = await getProductAiJob(env, cleanPathPart(aiJobMatch[1]))
    if (!job) return json({ ok: false, error: 'product_ai_job_not_found' }, cors, 404)
    return json({ ok: true, job }, cors)
  }

  if (url.pathname === '/api/product-core/knowledge' && request.method === 'GET') {
    const status = url.searchParams.get('status') || 'pending_review'
    const knowledge = await listProductKnowledge(env, {
      status,
      sku: url.searchParams.get('sku'),
      model_key: url.searchParams.get('model') || url.searchParams.get('model_key'),
      knowledge_group_key: url.searchParams.get('knowledge_group_key') || url.searchParams.get('product_group_key'),
      knowledge_type: url.searchParams.get('type') || url.searchParams.get('knowledge_type'),
      stale: url.searchParams.get('stale'),
      canonical: url.searchParams.get('canonical'),
      view: url.searchParams.get('view'),
      q: url.searchParams.get('q') || url.searchParams.get('query') || url.searchParams.get('search'),
      source: url.searchParams.get('source'),
      quality: url.searchParams.get('quality'),
      attention: url.searchParams.get('attention'),
      limit: url.searchParams.get('limit')
    })
    return json({ ok: true, knowledge, summary: await productKnowledgeSummary(env) }, cors)
  }

  if (url.pathname === '/api/product-core/visual-dna/sync' && request.method === 'POST') {
    return guardedProductCoreWrite(
      async () => syncApprovedVisualDnaBundle(env, await bodyJson(request), actor),
      cors,
      'visual_dna_sync'
    )
  }

  if (url.pathname === '/api/product-core/visual-dna/backfill-knowledge' && request.method === 'GET') {
    return responseForResult(await listApprovedVisualDnaBackfillCandidates(env, {
      sku: url.searchParams.get('sku'),
      model_key: url.searchParams.get('model') || url.searchParams.get('model_key'),
      limit: url.searchParams.get('limit'),
      force: url.searchParams.get('force')
    }), cors)
  }

  if (url.pathname === '/api/product-core/visual-dna/backfill-knowledge' && request.method === 'POST') {
    const body = await bodyJson(request)
    return responseForResult(await backfillApprovedVisualDnaKnowledge(env, {
      sku: body.sku || url.searchParams.get('sku'),
      model_key: body.model_key || body.model || url.searchParams.get('model') || url.searchParams.get('model_key'),
      limit: body.limit || url.searchParams.get('limit'),
      force: body.force ?? url.searchParams.get('force'),
      dry_run: body.dry_run ?? body.dryRun ?? url.searchParams.get('dry_run'),
      confirm_all: body.confirm_all ?? body.confirmAll ?? url.searchParams.get('confirm_all')
    }, actor), cors)
  }

  if (url.pathname === '/api/product-core/visual-dna/backfill-grounding' && request.method === 'GET') {
    return responseForResult(await listVisualDnaGroundingBackfillCandidates(env, {
      visual_dna_id: url.searchParams.get('visual_dna_id'),
      sku: url.searchParams.get('sku'),
      model_key: url.searchParams.get('model') || url.searchParams.get('model_key'),
      limit: url.searchParams.get('limit'),
      force: url.searchParams.get('force')
    }), cors)
  }

  if (url.pathname === '/api/product-core/visual-dna/backfill-grounding' && request.method === 'POST') {
    const body = await bodyJson(request)
    return responseForResult(await backfillVisualDnaGroundingAssets(env, {
      visual_dna_id: body.visual_dna_id || body.visualDnaId || url.searchParams.get('visual_dna_id'),
      sku: body.sku || url.searchParams.get('sku'),
      model_key: body.model_key || body.model || url.searchParams.get('model') || url.searchParams.get('model_key'),
      limit: body.limit || url.searchParams.get('limit'),
      force: body.force ?? url.searchParams.get('force'),
      dry_run: body.dry_run ?? body.dryRun ?? url.searchParams.get('dry_run'),
      confirm_all: body.confirm_all ?? body.confirmAll ?? url.searchParams.get('confirm_all')
    }, actor), cors)
  }

  if (url.pathname === '/api/product-core/unmatched-candidates' && request.method === 'POST') {
    return responseForResult(await recordUnmatchedProductCandidate(env, await bodyJson(request), actor), cors)
  }
  if (url.pathname === '/api/product-core/unmatched-candidates' && request.method === 'GET') {
    return json(await listUnmatchedProductCandidates(env, {
      status: url.searchParams.get('status') || 'new',
      channel: url.searchParams.get('channel'),
      shop_id: url.searchParams.get('shop_id') || url.searchParams.get('shop'),
      q: url.searchParams.get('q') || url.searchParams.get('query'),
      limit: url.searchParams.get('limit')
    }), cors)
  }

  const skuVisualMatch = url.pathname.match(/^\/api\/product-core\/products\/([^/]+)\/visual-dna$/)
  if (skuVisualMatch && request.method === 'GET') {
    const visualDna = await getVisualDnaForSku(env, cleanPathPart(skuVisualMatch[1]), {
      model_key: url.searchParams.get('model') || url.searchParams.get('model_key')
    })
    if (!visualDna) return json({ ok: false, error: 'visual_dna_not_found' }, cors, 404)
    return json({ ok: true, visual_dna: visualDna }, cors)
  }

  const visualDnaGroundingId = visualDnaGroundingIdFromPath(url.pathname)
  if (visualDnaGroundingId && request.method === 'GET') {
    if (actor.type !== 'service') return json({ ok: false, error: 'runner_service_auth_required' }, cors, 403)
    const visualDna = await getVisualDnaById(env, visualDnaGroundingId)
    if (!visualDna) return json({ ok: false, error: 'visual_dna_not_found' }, cors, 404)
    const grounding = visualDnaGrounding(visualDna, exactReferenceAllowlistConfig(env))
    return json({
      ok: true,
      visual_dna: visualDna,
      grounding,
      validation: validateVisualDnaGrounding(visualDna, grounding),
      reference_images: grounding.reference_images
    }, cors)
  }

  const dnaEventsMatch = url.pathname.match(/^\/api\/product-core\/visual-dna\/(\d+)\/events$/)
  if (dnaEventsMatch && request.method === 'GET') {
    const events = await getVisualDnaEvents(env, Number(dnaEventsMatch[1]))
    if (!events) return json({ ok: false, error: 'visual_dna_not_found' }, cors, 404)
    return json({ ok: true, ...events }, cors)
  }

  if (url.pathname === '/api/product-core/knowledge' && request.method === 'POST') {
    return responseForResult(await createProductKnowledge(env, await bodyJson(request), actor), cors)
  }

  const knowledgeBySkuMatch = url.pathname.match(/^\/api\/product-core\/products\/([^/]+)\/knowledge$/)
  if (knowledgeBySkuMatch && request.method === 'GET') {
    const knowledge = await listProductKnowledge(env, {
      sku: cleanPathPart(knowledgeBySkuMatch[1]),
      model_key: url.searchParams.get('model') || url.searchParams.get('model_key'),
      knowledge_group_key: url.searchParams.get('knowledge_group_key') || url.searchParams.get('product_group_key'),
      knowledge_type: url.searchParams.get('type') || url.searchParams.get('knowledge_type'),
      stale: url.searchParams.get('stale'),
      canonical: url.searchParams.get('canonical'),
      view: url.searchParams.get('view'),
      q: url.searchParams.get('q') || url.searchParams.get('query') || url.searchParams.get('search'),
      source: url.searchParams.get('source'),
      quality: url.searchParams.get('quality'),
      attention: url.searchParams.get('attention'),
      status: url.searchParams.get('status') || 'all',
      limit: url.searchParams.get('limit') || 100
    })
    return json({ ok: true, sku: cleanPathPart(knowledgeBySkuMatch[1]), knowledge }, cors)
  }

  const knowledgeActionMatch = url.pathname.match(/^\/api\/product-core\/knowledge\/(\d+)\/(submit-review|approve|reject)$/)
  if (knowledgeActionMatch && request.method === 'POST') {
    const id = Number(knowledgeActionMatch[1])
    const action = knowledgeActionMatch[2]
    const body = await bodyJson(request)
    if (action === 'submit-review') return responseForResult(await submitProductKnowledgeReview(env, id, actor), cors)
    if (action === 'approve') return responseForResult(await approveProductKnowledge(env, id, actor), cors)
    return responseForResult(await rejectProductKnowledge(env, id, actor, body), cors)
  }

  const knowledgeSourcesMatch = url.pathname.match(/^\/api\/product-core\/knowledge\/(\d+)\/sources$/)
  if (knowledgeSourcesMatch && request.method === 'GET') {
    return responseForResult(await listProductKnowledgeSources(env, Number(knowledgeSourcesMatch[1])), cors)
  }
  if (knowledgeSourcesMatch && request.method === 'POST') {
    return responseForResult(await saveProductKnowledgeSource(env, Number(knowledgeSourcesMatch[1]), await bodyJson(request), actor), cors)
  }

  const knowledgeSourceUploadMatch = url.pathname.match(/^\/api\/product-core\/knowledge\/(\d+)\/sources\/upload$/)
  if (knowledgeSourceUploadMatch && request.method === 'POST') {
    const formData = await request.formData().catch(() => null)
    if (!formData) return json({ ok: false, error: 'source_upload_form_invalid' }, cors, 400)
    return responseForResult(
      await uploadProductKnowledgeSource(env, Number(knowledgeSourceUploadMatch[1]), formData, actor, url.origin),
      cors
    )
  }

  const knowledgeSourceItemMatch = url.pathname.match(/^\/api\/product-core\/knowledge\/(\d+)\/sources\/(\d+)$/)
  if (knowledgeSourceItemMatch && request.method === 'PATCH') {
    return responseForResult(
      await updateProductKnowledgeSourceStatus(
        env,
        Number(knowledgeSourceItemMatch[1]),
        Number(knowledgeSourceItemMatch[2]),
        await bodyJson(request),
        actor
      ),
      cors
    )
  }

  const knowledgeItemMatch = url.pathname.match(/^\/api\/product-core\/knowledge\/(\d+)$/)
  if (knowledgeItemMatch && request.method === 'PATCH') {
    return responseForResult(await patchProductKnowledge(env, Number(knowledgeItemMatch[1]), await bodyJson(request), actor), cors)
  }
  if (knowledgeItemMatch && request.method === 'GET') {
    const knowledge = await getKnowledgeById(env, Number(knowledgeItemMatch[1]))
    if (!knowledge) return json({ ok: false, error: 'knowledge_not_found' }, cors, 404)
    return json({ ok: true, knowledge }, cors)
  }

  return json({ ok: false, error: 'product_core_endpoint_not_supported' }, cors, 404)
}
