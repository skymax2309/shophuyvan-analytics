import { ensureWebsitePublicationTables } from './schema.js'

function cleanText(value) {
  return String(value ?? '').trim()
}

function categoryRows(input = {}) {
  if (Array.isArray(input)) return input
  if (Array.isArray(input?.response?.category_list)) return input.response.category_list
  if (Array.isArray(input?.category_list)) return input.category_list
  return []
}

export function normalizeShopeeCategories(input = {}, language = 'vi') {
  const lang = cleanText(language || 'vi').toLowerCase() || 'vi'
  return categoryRows(input).map(category => ({
    language: lang,
    category_id: cleanText(category?.category_id),
    parent_category_id: cleanText(category?.parent_category_id),
    display_category_name: cleanText(category?.display_category_name || category?.category_name),
    has_children: category?.has_children ? 1 : 0
  })).filter(category => category.category_id && category.display_category_name)
}

function categoryPath(row, byId, stack = new Set()) {
  if (!row || stack.has(row.category_id)) return ''
  const nextStack = new Set(stack)
  nextStack.add(row.category_id)
  const parent = byId.get(cleanText(row.parent_category_id))
  const prefix = parent ? categoryPath(parent, byId, nextStack) : ''
  return [prefix, cleanText(row.display_category_name)].filter(Boolean).join(' > ')
}

export async function saveShopeeCategorySnapshot(env, input = {}, language = 'vi') {
  await ensureWebsitePublicationTables(env)
  const rows = normalizeShopeeCategories(input, language)
  const seenAt = new Date().toISOString()
  const statements = rows.map(row => env.DB.prepare(`
    INSERT INTO shopee_category_snapshot
      (language, category_id, parent_category_id, display_category_name, has_children,
       source, last_seen_at, updated_at)
    VALUES (?, ?, ?, ?, ?, 'shopee_open_platform', ?, datetime('now', '+7 hours'))
    ON CONFLICT(language, category_id) DO UPDATE SET
      parent_category_id = excluded.parent_category_id,
      display_category_name = excluded.display_category_name,
      has_children = excluded.has_children,
      source = excluded.source,
      last_seen_at = excluded.last_seen_at,
      updated_at = datetime('now', '+7 hours')
  `).bind(
    row.language,
    row.category_id,
    row.parent_category_id,
    row.display_category_name,
    row.has_children,
    seenAt
  ))
  for (let index = 0; index < statements.length; index += 50) {
    await env.DB.batch(statements.slice(index, index + 50))
  }
  return { saved: rows.length, language: cleanText(language || 'vi').toLowerCase() || 'vi' }
}

export async function listShopeeCategorySnapshot(env, language = 'vi') {
  await ensureWebsitePublicationTables(env)
  const lang = cleanText(language || 'vi').toLowerCase() || 'vi'
  const { results } = await env.DB.prepare(`
    SELECT language, category_id, parent_category_id, display_category_name,
           has_children, last_seen_at, updated_at
    FROM shopee_category_snapshot
    WHERE language = ?
    ORDER BY display_category_name COLLATE NOCASE, category_id
  `).bind(lang).all()
  const rows = results || []
  const byId = new Map(rows.map(row => [cleanText(row.category_id), row]))
  return rows.map(row => ({ ...row, path_name: categoryPath(row, byId) }))
    .sort((left, right) => left.path_name.localeCompare(right.path_name, 'vi'))
}
