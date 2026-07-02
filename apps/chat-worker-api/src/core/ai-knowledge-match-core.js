import { listKnowledgeEntries } from './ai-knowledge-core.js'
import { cleanText } from './message-normalize.js'

function normalizeText(value = '') {
  return cleanText(value)
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function uniqueTokens(value = '') {
  return [...new Set(
    normalizeText(value)
      .split(' ')
      .map(token => token.trim())
      .filter(token => token.length >= 2)
  )]
}

function overlapScore(queryTokens = [], entryTokens = []) {
  if (!queryTokens.length || !entryTokens.length) return 0
  const entrySet = new Set(entryTokens)
  const overlap = queryTokens.filter(token => entrySet.has(token)).length
  return overlap ? overlap / Math.max(queryTokens.length, entryTokens.length) : 0
}

function sourceTags(entry = {}) {
  return Array.isArray(entry.source_tags) ? entry.source_tags : []
}

function skuTag(entry = {}) {
  const tag = sourceTags(entry).find((item) => /^sku:\s*/i.test(cleanText(item)))
  return normalizeText(cleanText(tag).replace(/^sku:\s*/i, '')).replace(/\s+/g, '')
}

function productTag(entry = {}) {
  const tag = sourceTags(entry).find((item) => /^(mẫu|tên sp|ten sp):\s*/i.test(cleanText(item)))
  return normalizeText(cleanText(tag).replace(/^(mẫu|tên sp|ten sp):\s*/i, ''))
}

function sameScopedText(currentValue = '', entryValue = '') {
  if (!currentValue || !entryValue) return false
  return currentValue === entryValue || currentValue.includes(entryValue) || entryValue.includes(currentValue)
}

function scoreEntry(query = '', entry = {}, context = {}) {
  const question = normalizeText(entry.question)
  const answer = cleanText(entry.answer)
  if (!query || !question || !answer) return 0

  let score = 0
  if (query === question) score = 1
  else if (query.length >= 12 && question.includes(query)) score = 0.95
  else if (question.length >= 12 && query.includes(question)) score = 0.92
  else {
    const queryTokens = uniqueTokens(query)
    const entryTokens = uniqueTokens(question)
    const overlap = overlapScore(queryTokens, entryTokens)
    if (!overlap) return 0
    const leadBoost = queryTokens[0] && queryTokens[0] === entryTokens[0] ? 0.04 : 0
    const lengthBoost = Math.min(question.length, query.length) >= 24 ? 0.03 : 0
    score = Math.max(0, Math.min(0.89, overlap + leadBoost + lengthBoost))
  }

  const currentSku = normalizeText(context.product_sku).replace(/\s+/g, '')
  const entrySku = skuTag(entry)
  const currentProductName = normalizeText(context.product_name)
  const entryProductName = productTag(entry)
  if (currentSku && entrySku && currentSku !== entrySku) return 0
  if (currentProductName && entryProductName && !sameScopedText(currentProductName, entryProductName)) return 0
  if (currentSku && entrySku === currentSku) score = Math.min(1, score + 0.08)
  if (currentProductName && entryProductName) score = Math.min(1, score + 0.06)
  if (!currentSku && entrySku) score *= 0.55
  if (!currentProductName && entryProductName) score *= 0.72
  return score
}

function candidateView(candidate = {}) {
  return {
    id: cleanText(candidate.id),
    question: cleanText(candidate.question),
    answer: cleanText(candidate.answer),
    channel: cleanText(candidate.channel),
    shop_id: cleanText(candidate.shop_id),
    source: cleanText(candidate.source),
    source_tags: sourceTags(candidate),
    score: Number(candidate.score || 0),
    level: cleanText(candidate.level)
  }
}

function emptyMatch() {
  return {
    matched: false,
    level: 'none',
    score: 0,
    answer: '',
    entry: null,
    candidates: []
  }
}

export async function findBestKnowledgeMatch(env, input = {}) {
  const query = normalizeText(input.text || input.question || input.message)
  const channel = cleanText(input.channel).toLowerCase()
  const shopId = cleanText(input.shop_id || input.shop)
  const productSku = cleanText(input.product_sku || input.sku)
  const productName = cleanText(input.product_name || input.name)
  if (!query) return emptyMatch()

  const lookups = []
  if (channel && shopId) lookups.push({ channel, shop_id: shopId, limit: 200 })
  if (channel) lookups.push({ channel, limit: 200 })
  lookups.push({ limit: 200 })

  const groups = await Promise.all(
    lookups.map(filters => listKnowledgeEntries(env, filters).catch(() => []))
  )
  const merged = new Map()
  for (const rows of groups) {
    for (const row of rows || []) {
      const id = cleanText(row.id)
      if (!id || merged.has(id)) continue
      merged.set(id, row)
    }
  }

  const scored = [...merged.values()]
    .map((entry) => {
      const score = scoreEntry(query, entry, {
        product_sku: productSku,
        product_name: productName
      })
      if (!score) return null
      return {
        ...entry,
        score,
        level: score >= 0.9 ? 'exact' : 'close'
      }
    })
    .filter(Boolean)
    .sort((a, b) => Number(b.score || 0) - Number(a.score || 0) || String(b.updated_at || '').localeCompare(String(a.updated_at || '')))

  const best = scored[0]
  if (!best || Number(best.score || 0) < 0.58) {
    return {
      ...emptyMatch(),
      candidates: scored.slice(0, 3).map(candidateView)
    }
  }

  return {
    matched: true,
    level: best.level,
    score: Number(best.score.toFixed(3)),
    answer: cleanText(best.answer),
    entry: candidateView(best),
    candidates: scored.slice(0, 3).map(candidateView)
  }
}
