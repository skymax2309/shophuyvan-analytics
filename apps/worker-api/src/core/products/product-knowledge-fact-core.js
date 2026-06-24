export const BUNDLE_CONTENTS_TYPE = 'bundle_contents'

function cleanText(value, limit = 2000) {
  return String(value ?? '').replace(/\u00a0/g, ' ').trim().slice(0, limit)
}

function splitLooseList(value) {
  if (Array.isArray(value)) return value
  if (typeof value === 'string') return value.split(/\r?\n|[,;|]/g)
  return []
}

function uniqueList(values = [], limit = 24) {
  const seen = new Set()
  const result = []
  for (const value of values) {
    const text = cleanText(value, 200)
    const key = text.toLowerCase()
    if (!text || seen.has(key)) continue
    seen.add(key)
    result.push(text)
    if (result.length >= limit) break
  }
  return result
}

export function normalizeBundleFacts(input = {}) {
  const source = input && typeof input === 'object' && !Array.isArray(input) ? input : {}
  return {
    fact_type: BUNDLE_CONTENTS_TYPE,
    included_items: uniqueList([
      ...splitLooseList(source.included_items),
      ...splitLooseList(source.included),
      ...splitLooseList(source.bundle_items),
      ...splitLooseList(source.accessories_included)
    ]),
    excluded_items: uniqueList([
      ...splitLooseList(source.excluded_items),
      ...splitLooseList(source.excluded),
      ...splitLooseList(source.not_included),
      ...splitLooseList(source.accessories_excluded)
    ]),
    operator_note: cleanText(source.operator_note || source.note || source.notes, 2000)
  }
}

export function bundleFactsPresent(facts = {}) {
  return Array.isArray(facts.included_items) && facts.included_items.length > 0
    || Array.isArray(facts.excluded_items) && facts.excluded_items.length > 0
}

export function bundleContentsText(facts = {}) {
  const included = Array.isArray(facts.included_items) ? facts.included_items : []
  const excluded = Array.isArray(facts.excluded_items) ? facts.excluded_items : []
  const note = cleanText(facts.operator_note, 2000)
  const parts = []
  if (included.length) parts.push(`Bo san pham gom: ${included.join(', ')}.`)
  if (excluded.length) parts.push(`Khong kem: ${excluded.join(', ')}.`)
  if (note) parts.push(`Ghi chu fact: ${note}.`)
  return parts.join(' ').trim()
}
