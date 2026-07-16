import { getExternalProductBySku } from '../external/product-core.js'
import {
  getVisualDnaById,
  getVisualDnaForSku
} from './product-core-workflow.js'
import { listProductKnowledge } from './product-knowledge-query-core.js'
import { normalizeDnaVersion } from './product-core-visual-dna-core.js'
import {
  buildGroundingAuditSnapshot,
  cleanText
} from './product-ai-job-payload.js'
import {
  exactReferenceAllowlistConfig,
  sourceAssetUrls,
  validateVisualDnaGrounding,
  visualDnaGrounding
} from './visual-dna-grounding.js'

function fallbackProductContext(sku, modelKey, visualDna = {}, error = null) {
  const images = sourceAssetUrls(visualDna?.source_assets)
  const name = cleanText(
    visualDna?.visual_dna?.product_name ||
      visualDna?.visual_dna?.title ||
      (cleanText(visualDna?.product_key, 500).split('::')[0]) ||
      modelKey ||
      sku,
    500
  )
  const promptText = [
    name,
    sku ? `SKU: ${sku}` : '',
    modelKey ? `Model: ${modelKey}` : '',
    cleanText(error?.message, 500)
  ].filter(Boolean).join('\n\n')
  return {
    sku,
    name,
    category: '',
    description: '',
    images,
    status: 'fallback_visual_dna_only',
    stock: 0,
    availableStock: 0,
    promptAssets: {
      allImageUrls: images,
      promptText
    }
  }
}

export async function sourceContext(env, input) {
  const sku = cleanText(input.sku, 160)
  const modelKey = cleanText(input.model_key || input.model, 160)
  const [productResult, visualDna, approvedKnowledge] = await Promise.all([
    getExternalProductBySku(env, sku)
      .then(product => ({ ok: true, product }))
      .catch(error => ({ ok: false, error })),
    getVisualDnaForSku(env, sku, { model_key: modelKey }),
    listProductKnowledge(env, { sku, model_key: modelKey, status: 'approved', limit: 50 })
  ])
  if (!productResult.ok && !visualDna) throw productResult.error
  const product = productResult.ok
    ? productResult.product
    : fallbackProductContext(sku, modelKey, visualDna, productResult.error)
  const grounding = visualDnaGrounding(visualDna || {}, exactReferenceAllowlistConfig(env))
  return {
    sku,
    model_key: modelKey,
    product: {
      sku: product.sku,
      name: product.name,
      category: product.category,
      description: product.description,
      images: product.images,
      status: product.status,
      stock: product.stock,
      available_stock: product.availableStock,
      prompt_assets: product.promptAssets
    },
    visual_dna: visualDna || null,
    visual_dna_grounding: grounding,
    reference_images: grounding.reference_images,
    approved_knowledge: approvedKnowledge,
    operator_context: input.source_context && typeof input.source_context === 'object'
      ? {
          ...input.source_context,
          product_context_fallback: !productResult.ok
        }
      : { product_context_fallback: !productResult.ok }
  }
}

function mergeLiveGroundingPayload(payload = {}, visualDna = {}, grounding = {}, performedAt = '') {
  const sourceContext = payload.source_context && typeof payload.source_context === 'object'
    ? { ...payload.source_context }
    : {}
  sourceContext.visual_dna = visualDna || null
  sourceContext.visual_dna_grounding = grounding
  sourceContext.reference_images = Array.isArray(grounding.reference_images) ? grounding.reference_images : []
  return {
    ...payload,
    source_context: sourceContext,
    reference_images: Array.isArray(grounding.reference_images) ? grounding.reference_images : [],
    source_visual_dna_id: grounding.source_visual_dna_id == null ? payload.source_visual_dna_id ?? null : Number(grounding.source_visual_dna_id),
    source_dna_version: normalizeDnaVersion(grounding.dna_version || payload.source_dna_version),
    grounding_audit: buildGroundingAuditSnapshot(grounding, {
      live_recheck_performed_at: performedAt,
      live_recheck_result: 'passed'
    })
  }
}

export async function liveGroundingForJob(env, job = {}) {
  const payload = job?.payload && typeof job.payload === 'object' ? job.payload : {}
  const sourceContext = payload.source_context && typeof payload.source_context === 'object' ? payload.source_context : {}
  const queuedGrounding = sourceContext.visual_dna_grounding && typeof sourceContext.visual_dna_grounding === 'object'
    ? sourceContext.visual_dna_grounding
    : {}
  const visualDnaId = Number(payload.source_visual_dna_id ?? job.source_visual_dna_id ?? queuedGrounding.source_visual_dna_id ?? 0) || 0
  const expectedDnaVersion = normalizeDnaVersion(payload.source_dna_version || job.dna_version || queuedGrounding.dna_version)
  const performedAt = new Date().toISOString()
  if (!visualDnaId) {
    return {
      ok: false,
      permanent: true,
      error_code: 'failed_dna_missing',
      message: 'Queued Product Knowledge job is missing source_visual_dna_id.',
      audit: buildGroundingAuditSnapshot(queuedGrounding, {
        live_recheck_performed_at: performedAt,
        live_recheck_result: 'missing_visual_dna_id'
      })
    }
  }
  const visualDna = await getVisualDnaById(env, visualDnaId)
  if (!visualDna) {
    return {
      ok: false,
      permanent: true,
      error_code: 'failed_dna_missing',
      message: 'Queued Product Knowledge job points to a Visual DNA row that no longer exists.',
      audit: buildGroundingAuditSnapshot(queuedGrounding, {
        live_recheck_performed_at: performedAt,
        live_recheck_result: 'visual_dna_not_found'
      })
    }
  }
  const grounding = visualDnaGrounding(visualDna, exactReferenceAllowlistConfig(env))
  const validation = validateVisualDnaGrounding(visualDna, grounding)
  const approvalStatus = cleanText(visualDna.approval_status, 40).toLowerCase()
  const liveDnaVersion = normalizeDnaVersion(visualDna.dna_version)
  if (approvalStatus !== 'approved') {
    return {
      ok: false,
      permanent: true,
      error_code: 'failed_dna_revoked',
      message: 'Queued Product Knowledge job references Visual DNA that is no longer approved.',
      validation,
      audit: buildGroundingAuditSnapshot(grounding, {
        live_recheck_performed_at: performedAt,
        live_recheck_result: 'approval_revoked'
      })
    }
  }
  if (expectedDnaVersion && liveDnaVersion && expectedDnaVersion !== liveDnaVersion) {
    return {
      ok: false,
      permanent: true,
      error_code: 'failed_dna_superseded',
      message: `Queued DNA ${expectedDnaVersion} no longer matches current approved DNA ${liveDnaVersion}.`,
      validation,
      audit: buildGroundingAuditSnapshot(grounding, {
        live_recheck_performed_at: performedAt,
        live_recheck_result: 'dna_superseded'
      })
    }
  }
  if (!validation.ok) {
    return {
      ok: false,
      permanent: true,
      error_code: 'grounding_requirements_missing',
      message: 'Queued Product Knowledge job no longer satisfies exact grounding requirements.',
      validation,
      audit: buildGroundingAuditSnapshot(grounding, {
        live_recheck_performed_at: performedAt,
        live_recheck_result: 'grounding_invalid'
      })
    }
  }
  return {
    ok: true,
    validation,
    payload: mergeLiveGroundingPayload(payload, visualDna, grounding, performedAt),
    audit: buildGroundingAuditSnapshot(grounding, {
      live_recheck_performed_at: performedAt,
      live_recheck_result: 'passed'
    })
  }
}
