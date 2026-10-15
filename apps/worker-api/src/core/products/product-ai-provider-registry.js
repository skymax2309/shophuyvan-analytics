// Canonical Product Core provider descriptors. Generic callers must not enumerate implementations.
export const DEFAULT_PRODUCT_AI_PROVIDER_MANIFEST = Object.freeze([
  Object.freeze({ id: 'gemini', enabled: true, capabilities: ['product_knowledge_draft'] }),
  Object.freeze({ id: 'chatgpt', enabled: true, capabilities: ['product_knowledge_draft'] }),
  Object.freeze({ id: 'claude', enabled: true, capabilities: ['product_knowledge_draft'] })
])

export function discoverProductAiProviders(descriptors = DEFAULT_PRODUCT_AI_PROVIDER_MANIFEST) {
  if (!Array.isArray(descriptors)) throw new TypeError('provider_manifest_invalid')
  const seen = new Set()
  return descriptors.filter(descriptor => {
    const id = String(descriptor?.id || '').trim().toLowerCase()
    if (!/^[a-z_][a-z0-9_-]{1,63}$/.test(id)) throw new TypeError('provider_id_invalid')
    if (seen.has(id)) throw new TypeError('duplicate_provider_id')
    seen.add(id)
    return descriptor?.enabled !== false && descriptor?.capabilities?.includes('product_knowledge_draft')
  }).map(descriptor => String(descriptor.id).trim().toLowerCase())
}
