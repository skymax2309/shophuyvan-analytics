import assert from 'node:assert/strict'
import {
  buildSkuCardEditorReadModel,
  normalizeSkuCardEditorChanges,
  summarizeSkuCardEditorChanges
} from '../apps/worker-api/src/core/products/sku-card-editor-core.js'

const rows = [
  {
    sku: 'KE-BEP', product_name: 'Kệ bếp', is_parent: 1, description: 'Mô tả cũ',
    images: JSON.stringify(['https://example.test/root.png']), image_url: 'https://example.test/root.png',
    tags_json: JSON.stringify(['Nhà bếp']), weight_g: 300, length_cm: 20, width_cm: 10, height_cm: 15,
    variant_groups_json: JSON.stringify([{ name: 'Màu', options: ['Đỏ', 'Xanh'] }]), hidden_from_mapping: 0
  },
  {
    sku: 'KE-BEP-DO', parent_sku: 'KE-BEP', product_name: 'Kệ bếp đỏ', image_url: 'https://example.test/red.png',
    sale_price: 0, cost_invoice: 0, cost_real: 12000,
    stock: 5, stock_main: 3, stock_sub: 2, min_stock: 0, hidden_from_mapping: 0
  },
  {
    sku: 'KE-BEP-XANH', parent_sku: 'KE-BEP', product_name: 'Kệ bếp xanh', image_url: '',
    sale_price: 55000, cost_invoice: 35000, cost_real: 38000,
    stock: 7, stock_main: null, stock_sub: null, min_stock: 2, hidden_from_mapping: 0
  }
]

const editor = buildSkuCardEditorReadModel(rows, { manual_internal_stock_edit_enabled: 1 })
assert.equal(editor.product.sku, 'KE-BEP')
assert.equal(editor.product.tags[0], 'Nhà bếp')
assert.equal(editor.variants.length, 2)
assert.equal(editor.variants[0].sale_price, 0, 'Giá 0 phải được giữ là dữ liệu thật')
assert.equal(editor.variants[0].cost_invoice, 0, 'Giá hóa đơn 0 phải được giữ là dữ liệu thật')
assert.equal(editor.variants[1].cost_real, 38000)
assert.equal(editor.variants[0].stock_main, 3)
assert.equal(editor.variants[0].stock_sub, 2)
assert.equal(editor.variants[1].stock_main, 7, 'Tồn chưa chia kho phải được Core trả về kho chính')
assert.equal(editor.variants[1].stock_sub, 0)

const legacyImageEditor = buildSkuCardEditorReadModel([{
  ...rows[0],
  image_url: 'https://example.test/primary.png',
  images: JSON.stringify(['https://example.test/secondary.png'])
}], { manual_internal_stock_edit_enabled: 1 })
assert.deepEqual(legacyImageEditor.product.images, ['https://example.test/primary.png', 'https://example.test/secondary.png'])
const stableImageSummary = summarizeSkuCardEditorChanges(legacyImageEditor, normalizeSkuCardEditorChanges({ images: legacyImageEditor.product.images }), { manual_internal_stock_edit_enabled: 1 })
assert.equal(stableImageSummary.metadata_changes.some(item => item.field === 'images'), false, 'Unchanged images must not appear in preview')

const changes = normalizeSkuCardEditorChanges({
  product_name: 'Kệ bếp mới',
  description: 'Mô tả mới',
  tags: ['Nhà bếp', 'Gọn'],
  images: ['https://example.test/root.png'],
  image_url: 'https://example.test/root.png',
  weight_g: 0,
  length_cm: 0,
  width_cm: 10,
  height_cm: null,
  hidden_from_mapping: false,
  variants: [
    { sku: 'KE-BEP-DO', sale_price: 0, cost_invoice: 0, cost_real: 12000, stock_main: 2, stock_sub: 3, min_stock: 0 },
    { sku: 'KE-BEP-XANH', sale_price: null, cost_invoice: 36000, cost_real: 40000, stock_main: 7, stock_sub: 0, min_stock: 2 }
  ]
})
assert.equal(changes.weight_g, 0)
assert.equal(changes.variants[0].stock_sub, 3)
assert.equal(changes.variants[0].cost_invoice, 0)
assert.equal(changes.variants[1].sale_price, null)
assert.throws(() => normalizeSkuCardEditorChanges({ variants: [{ sku: 'KE-BEP-DO', stock_main: -1, stock_sub: 0 }] }), /không được âm/)
assert.throws(() => normalizeSkuCardEditorChanges({ variants: [{ sku: 'KE-BEP-DO', cost_invoice: -1 }] }), /không được âm/)
assert.throws(() => normalizeSkuCardEditorChanges({ variants: [{ sku: 'KE-BEP-DO', cost_real: -1 }] }), /không được âm/)

const summary = summarizeSkuCardEditorChanges(editor, changes, { manual_internal_stock_edit_enabled: 1 })
assert.equal(summary.changed, true)
assert.equal(summary.stock_changes.length, 1)
assert.equal(summary.stock_changes[0].stock_after, 5)
assert.equal(summary.price_changes.length, 1)
assert.equal(summary.invoice_cost_changes.length, 1)
assert.deepEqual(summary.invoice_cost_changes[0], { sku: 'KE-BEP-XANH', before: 35000, after: 36000 })
assert.equal(summary.real_cost_changes.length, 1)
assert.deepEqual(summary.real_cost_changes[0], { sku: 'KE-BEP-XANH', before: 38000, after: 40000 })
assert.equal(summary.metadata_changes.length >= 2, true)

const onlyRealCostSummary = summarizeSkuCardEditorChanges(editor, normalizeSkuCardEditorChanges({
  variants: [{ sku: 'KE-BEP-XANH', cost_real: 41000 }]
}), { manual_internal_stock_edit_enabled: 1 })
assert.equal(onlyRealCostSummary.price_changes.length, 0)
assert.equal(onlyRealCostSummary.invoice_cost_changes.length, 0)
assert.deepEqual(onlyRealCostSummary.real_cost_changes, [{ sku: 'KE-BEP-XANH', before: 38000, after: 41000 }])

const renameChanges = normalizeSkuCardEditorChanges({
  variants: [{ original_sku: 'KE-BEP-DO', sku: 'KE-BEP-DO-MOI', sale_price: 0, stock_main: 3, stock_sub: 2, min_stock: 0 }]
})
assert.equal(renameChanges.variants[0].original_sku, 'KE-BEP-DO')
const renameSummary = summarizeSkuCardEditorChanges(editor, renameChanges, { manual_internal_stock_edit_enabled: 1 })
assert.equal(renameSummary.sku_rename_changes.length, 1)
assert.deepEqual(renameSummary.sku_rename_changes[0], { before: 'KE-BEP-DO', after: 'KE-BEP-DO-MOI' })

console.log('sku-card-editor-core: ok')
