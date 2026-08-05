import assert from 'node:assert/strict'
import { validateSkuCardEditorMedia } from '../apps/worker-api/src/core/products/sku-card-editor-media-core.js'

assert.deepEqual(validateSkuCardEditorMedia({ name: 'anh-san-pham.webp', type: 'image/webp', size: 1024 }), {
  extension: 'webp',
  contentType: 'image/webp'
})
assert.throws(() => validateSkuCardEditorMedia({ name: 'anh.gif', type: 'image/gif', size: 1024 }), /JPEG, PNG hoặc WebP/)
assert.throws(() => validateSkuCardEditorMedia({ name: 'anh.png', type: 'image/png', size: 6 * 1024 * 1024 }), /5MB/)

console.log('sku-card-editor-media-core: ok')
