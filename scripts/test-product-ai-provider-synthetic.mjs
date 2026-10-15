import assert from 'node:assert/strict'
import { DEFAULT_PRODUCT_AI_PROVIDER_MANIFEST, discoverProductAiProviders } from '../apps/worker-api/src/core/products/product-ai-provider-registry.js'
import { DEFAULT_PROVIDER_ORDER, providerOrder } from '../apps/worker-api/src/core/products/product-ai-job-payload.js'

const baseline = discoverProductAiProviders()
assert.deepEqual(baseline, DEFAULT_PROVIDER_ORDER, 'default provider behavior must be retained')
assert.equal(baseline[0], 'gemini', 'original first provider must not change')
const synthetic = Object.freeze({ id: '__synthetic_extension__', enabled: true, capabilities: ['product_knowledge_draft'] })
const extended = [...DEFAULT_PRODUCT_AI_PROVIDER_MANIFEST, synthetic]
assert.ok(discoverProductAiProviders(extended).includes(synthetic.id), 'discovery must see new descriptor')
assert.deepEqual(providerOrder([synthetic.id], extended), [synthetic.id], 'generic dispatch must accept new provider without edits')
assert.deepEqual(providerOrder(['invalid', synthetic.id], extended), [synthetic.id], 'invalid provider rejected')
assert.ok(!discoverProductAiProviders([...DEFAULT_PRODUCT_AI_PROVIDER_MANIFEST, {...synthetic, enabled: false}]).includes(synthetic.id), 'disable must remove provider from discovered capabilities')
assert.ok(!discoverProductAiProviders(DEFAULT_PRODUCT_AI_PROVIDER_MANIFEST).includes(synthetic.id), 'remove must cleanly restore')
assert.throws(() => discoverProductAiProviders([synthetic, synthetic]), /duplicate_provider_id/, 'duplicate fail closed')
assert.throws(() => discoverProductAiProviders([{...synthetic, id: '../unsafe'}]), /provider_id_invalid/, 'invalid ID fail closed')
process.stdout.write('ZERO_TOUCH_PRODUCT_AI_PROVIDER=PASS; SYNTHETIC_EXTENSION=PASS; baseline preserved\n')
