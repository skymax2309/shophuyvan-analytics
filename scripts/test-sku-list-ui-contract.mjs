import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const read = path => readFile(new URL(path, import.meta.url), 'utf8')
const page = await read('../apps/fe/pages/sku.html')
const state = await read('../apps/fe/js/admin/sku-list/sku-list-state.js')
const actions = await read('../apps/fe/js/admin/sku-list/sku-list-actions.js')
const comboPage = await read('../apps/fe/pages/product-create.html')
const comboUi = await read('../apps/fe/js/admin/product-create/product-combo-create.js')
const editorView = await read('../apps/fe/js/admin/sku-list/sku-list-editor-view.js')
const editorUi = await read('../apps/fe/js/admin/sku-list/sku-list-editor.js')
const mediaClient = await read('../apps/fe/js/admin/product-media-upload.js')
const editorCss = await read('../apps/fe/css/sku-list/sku-list-editor-base.css')

for (const required of ['sku-list-base.css', 'sku-list-desktop.css', 'sku-list-tablet.css', 'sku-list-mobile.css', 'sku-list-state.js', 'sku-list-render.js', 'sku-list-actions.js', 'Tạo thủ công', 'Tạo sản phẩm Combo', 'Nhập từ shop trên sàn']) {
  assert.ok(page.includes(required), `SKU list page missing ${required}`)
}
for (const removed of ['sku-inline-1.js', 'sku-bulk.js', 'sku-modals.js', 'sku-main.js', 'sku-desktop.css', 'sku-mobile.css']) {
  assert.ok(!page.includes(removed), `SKU list page still loads legacy ${removed}`)
}
assert.match(state, /\/api\/products\/list/)
assert.doesNotMatch(actions, /WebsitePublication/)
assert.doesNotMatch(page, /website-publication/)
assert.match(actions, /\/api\/products\/group-parent/)
assert.match(actions, /\/api\/products\/ungroup-parent/)
assert.match(comboPage, /product-combo-create\.js/)
assert.match(comboUi, /\/api\/products\/manual-combo\/preview/)
assert.match(comboUi, /\/api\/products\/manual-combo\/confirm/)
assert.match(page, /product-media-upload\.js/)
assert.match(comboPage, /product-media-upload\.js/)
assert.match(mediaClient, /\/api\/products\/card-editor\/media/)
assert.match(editorView, /data-editor-image-upload/)
assert.match(editorView, /data-editor-variant-sku/)
assert.match(editorView, /Giá hóa đơn/)
assert.match(editorView, /Giá vốn thực/)
assert.match(editorView, /data-editor-variant-field="cost_invoice"/)
assert.match(editorView, /data-editor-variant-field="cost_real"/)
assert.doesNotMatch(editorView, /Dán đường dẫn ảnh/)
assert.match(editorUi, /original_sku/)
assert.match(editorUi, /cost_invoice/)
assert.match(editorUi, /cost_real/)
assert.match(editorUi, /syncPreviewControl/)
assert.match(editorView, /document\.addEventListener\('input'/)
assert.match(editorCss, /#06111f/)
assert.match(editorCss, /is-inventory .*td:first-child/)

console.log('sku list UI contract: ok')
