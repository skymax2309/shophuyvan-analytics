const KNOWLEDGE_VERSION_UNIQUE_ERROR = 'UNIQUE constraint failed: product_knowledge.product_key, product_knowledge.locale, product_knowledge.knowledge_version'

function isKnowledgeVersionUniqueConflict(error) {
  return String(error?.message || '').includes(KNOWLEDGE_VERSION_UNIQUE_ERROR)
}

async function nextKnowledgeVersion(env, productKey, locale) {
  const row = await env.DB.prepare(`
    SELECT COALESCE(MAX(knowledge_version), 0) + 1 AS next_version
    FROM product_knowledge
    WHERE product_key = ? AND locale = ?
  `).bind(productKey, locale).first()
  return Number(row?.next_version || 1)
}

export async function insertProductKnowledgeDraft(env, row, prepared = {}) {
  const mapped = prepared.mapped || {}
  const contentJsonText = String(prepared.contentJsonText || '{}')
  const contentHash = String(prepared.contentHash || '')
  const searchText = String(prepared.searchText || '')
  let lastError = null

  for (let attempt = 0; attempt < 4; attempt += 1) {
    const knowledgeVersion = await nextKnowledgeVersion(env, row.product_key, row.locale)
    try {
      const result = await env.DB.prepare(`
        INSERT INTO product_knowledge
          (product_key, sku, internal_sku, model_key, locale, knowledge_version, approval_status,
           knowledge_type, title, summary, content_text, content_json, approved_verbatim, source_visual_dna_id,
           source_dna_version, is_stale, stale_reason, knowledge_group_key, knowledge_group_scope, uses_json, compatibility_json, instructions_json,
           diagrams_json, warnings_json, faq_json, structured_facts_json, search_text, created_by, content_hash,
           created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, 'draft', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now', '+7 hours'), datetime('now', '+7 hours'))
      `).bind(
        row.product_key,
        row.sku,
        row.sku,
        row.model_key,
        row.locale,
        knowledgeVersion,
        row.knowledge_type,
        row.title,
        row.summary,
        row.content_text,
        contentJsonText,
        row.approved_verbatim ? 1 : 0,
        row.source_visual_dna_id,
        row.source_dna_version,
        row.is_stale ? 1 : 0,
        row.stale_reason,
        row.knowledge_group_key,
        row.knowledge_group_scope,
        mapped.uses_json,
        mapped.compatibility_json,
        mapped.instructions_json,
        mapped.diagrams_json,
        mapped.warnings_json,
        mapped.faq_json,
        mapped.structured_facts_json,
        searchText,
        row.created_by,
        contentHash
      ).run()

      return {
        ok: true,
        id: result?.meta?.last_row_id || null,
        knowledge_version: knowledgeVersion,
        collision_retries: attempt
      }
    } catch (error) {
      lastError = error
      if (!isKnowledgeVersionUniqueConflict(error) || attempt >= 3) throw error
    }
  }

  throw lastError || new Error('product_knowledge_insert_failed')
}
