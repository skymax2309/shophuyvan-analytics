import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DEFAULT_PRODUCT_AI_PROVIDER_MANIFEST } from '../apps/worker-api/src/core/products/product-ai-provider-registry.js'

const projectRoot = resolve(fileURLToPath(new URL('../../', import.meta.url)))
const profile = JSON.parse(readFileSync(resolve(projectRoot, 'PROJECT_PROFILE.json'), 'utf8').replace(/^\uFEFF/, ''))
const ext = profile.architecture?.extensibility
assert.equal(ext?.mode, 'registry-driven', 'missing registry-driven profile')
const layers = ext.genericLayers
assert.ok(Array.isArray(layers) && layers.length, 'missing genericLayers')
const implementationIds = DEFAULT_PRODUCT_AI_PROVIDER_MANIFEST.map(item => String(item.id))

function violations(source) {
  const hits = []
  for (const id of implementationIds) {
    const quoted = new RegExp('["\\x27]' + id + '["\\x27]', 'i')
    if (quoted.test(source)) hits.push('concrete_provider_id:' + id)
  }
  if (/\bswitch\s*\(\s*(?:provider|providerId)\b/.test(source) || /\bcase\s*['"]/.test(source)) hits.push('closed_switch')
  if (/\b(?:const|let)\s+\w+\s*=\s*\[\s*['"](?:gemini|chatgpt|claude)/i.test(source)) hits.push('closed_provider_list')
  return hits
}

for (const layer of layers) {
  if (!/^analytics\/apps\/worker-api\/src\/core\/products\/[a-z0-9-]+\.js$/.test(layer)) throw new Error('out_of_scope_generic_layer:' + layer)
  assert.deepEqual(violations(readFileSync(resolve(projectRoot, layer), 'utf8')), [], 'forbidden implementation coupling: ' + layer)
}
assert.ok(violations('switch(provider){case "gemini":break;}').length > 0, 'negative branch probe failed')
assert.ok(violations('const ids = ["gemini", "claude"]').length > 0, 'negative list probe failed')
process.stdout.write('FORBIDDEN_COUPLING_GATE=PASS; generic layers=' + layers.length + '; negative probes=PASS\n')
