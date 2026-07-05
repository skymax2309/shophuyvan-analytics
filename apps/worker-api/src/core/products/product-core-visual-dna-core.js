import { resolveKnowledgeGrouping } from './product-knowledge-group-core.js'

function cleanText(value, limit = 2000) {
  return String(value ?? '').replace(/\u00a0/g, ' ').trim().slice(0, limit)
}

function productKeyFor(sku, modelKey, explicit = '') {
  const given = cleanText(explicit, 300)
  if (given) return given
  return `${cleanText(sku, 160)}::${cleanText(modelKey, 160)}`
}

export function normalizeDnaVersion(value) {
  const text = cleanText(value, 80).toLowerCase()
  if (!text) return ''
  const prefixed = text.match(/^dna-v(\d+)$/)
  if (prefixed) return `dna-v${Number(prefixed[1])}`
  const numeric = text.match(/^(\d+)$/)
  if (numeric) return `dna-v${Number(numeric[1])}`
  return ''
}

export function dnaVersionNumber(value) {
  const normalized = normalizeDnaVersion(value)
  const match = normalized.match(/^dna-v(\d+)$/)
  return match ? Number(match[1]) : 0
}

export function dnaVersionAliases(value) {
  const normalized = normalizeDnaVersion(value)
  const num = dnaVersionNumber(normalized)
  return [...new Set([normalized, num ? String(num) : ''].filter(Boolean))]
}

export function visualDnaFromInput(input = {}) {
  const base = input.visual_dna_json || input.visual_dna || input.dna || {}
  const topLevel = {}
  for (const key of [
    'product_name',
    'shape_anchor',
    'color_anchor',
    'material_anchor',
    'size_anchor',
    'visible_text',
    'must_preserve_parts',
    'do_not_list',
    'reference_images'
  ]) {
    if (input[key] !== undefined) topLevel[key] = input[key]
  }
  return base && typeof base === 'object' && !Array.isArray(base)
    ? { ...topLevel, ...base }
    : topLevel
}

export function pickImportantDnaParts(input = {}, dna = {}) {
  return {
    must_preserve_parts:
      input.must_preserve_parts ??
      dna.must_preserve_parts ??
      dna.brand_guard?.must_preserve_parts ??
      dna.visual_guard?.must_preserve_parts ??
      [],
    shape_anchor:
      input.shape_anchor ??
      dna.shape_anchor ??
      dna.product_shape?.shape_anchor ??
      dna.composition?.shape_anchor ??
      null,
    color_anchor: input.color_anchor ?? dna.color_anchor ?? dna.color_constraints ?? null,
    material_anchor: input.material_anchor ?? dna.material_anchor ?? null,
    size_anchor: input.size_anchor ?? dna.size_anchor ?? dna.critical_dimensions ?? null,
    visible_text: input.visible_text ?? dna.visible_text ?? dna.brand_marks ?? [],
    do_not_list: input.do_not_list ?? dna.do_not_list ?? []
  }
}

export function normalizeDnaInput(input = {}) {
  const dna = visualDnaFromInput(input)
  const sku = cleanText(input.sku || input.internal_sku || input.model_sku, 160)
  const modelKey = cleanText(input.model_key || input.model || input.model_id || input.platform_variation_id, 160)
  const dnaVersion = normalizeDnaVersion(input.dna_version ?? input.version)
  const approvalStatusInput = cleanText(input.approval_status || input.status || dna.approval_status || dna.status, 60).toLowerCase()
  const approvalStatus = approvalStatusInput || (input.approved_by && input.approved_at ? 'approved' : '')
  const grouping = resolveKnowledgeGrouping(input)
  return {
    sku,
    model_key: modelKey,
    dna_version: dnaVersion,
    approval_status: approvalStatus,
    product_key: productKeyFor(sku, modelKey, input.product_key),
    product_id: cleanText(input.product_id, 160),
    platform: cleanText(input.platform, 60).toLowerCase(),
    shop_id: cleanText(input.shop_id || input.shop, 160),
    platform_item_id: cleanText(input.platform_item_id || input.item_id, 160),
    imageflow_dna_id: cleanText(input.imageflow_dna_id || input.dna_id, 160),
    imageflow_run_id: cleanText(input.imageflow_run_id || input.run_id, 160),
    visual_dna: dna,
    color_palette: input.color_palette || dna.color_palette || [],
    composition: input.composition || dna.composition || {},
    product_shape: input.product_shape || dna.product_shape || {},
    brand_guard: input.brand_guard || dna.brand_guard || {},
    source_assets: input.source_assets || input.assets || input.reference_images || dna.source_assets || dna.reference_images || [],
    important_parts: pickImportantDnaParts(input, dna),
    knowledge_group_key: grouping.knowledge_group_key,
    knowledge_group_scope: grouping.knowledge_group_scope,
    notes: cleanText(input.notes, 2000),
    created_by: cleanText(input.created_by || input.actor_id || input.approved_by, 160),
    approved_by: cleanText(input.approved_by, 160),
    approved_at: cleanText(input.approved_at, 80)
  }
}
