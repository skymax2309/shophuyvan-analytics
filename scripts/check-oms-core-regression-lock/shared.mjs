import { fileURLToPath } from 'node:url'

export const repoFile = path => fileURLToPath(new URL(`../../${path}`, import.meta.url))

export function createResultCollector() {
  const results = []
  return {
    results,
    pass(case_id, detail = {}) {
      results.push({ case_id, status: 'pass', ...detail })
    }
  }
}

export async function fetchJsonStrict(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(15000) })
  const text = await response.text()
  let body = null
  try {
    body = JSON.parse(text)
  } catch {
    throw new Error(`readback_not_json status=${response.status} content_type=${response.headers.get('content-type') || ''} body=${text.slice(0, 120)}`)
  }
  return { response, body }
}
