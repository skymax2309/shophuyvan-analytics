import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const core = await import('../apps/worker-api/src/core/products/marketplace-content-draft-core.js')

const normalized = core.normalizeMarketplaceContentDraft({
  platform: 'Shopee',
  shop: 'shop huy vân',
  shop_id: '166563639',
  platform_item_id: '9988',
  title: '  Tên sản phẩm mới  ',
  description: '  Mô tả sản phẩm  ',
  images: ['https://cdn.example.com/one.jpg', 'https://cdn.example.com/one.jpg', 'https://cdn.example.com/two.webp']
})

assert.equal(normalized.ok, true, 'nháp hợp lệ phải được chuẩn hoá')
assert.equal(normalized.value.platform, 'shopee')
assert.equal(normalized.value.title, 'Tên sản phẩm mới')
assert.deepEqual(normalized.value.images, ['https://cdn.example.com/one.jpg', 'https://cdn.example.com/two.webp'])

assert.equal(core.normalizeMarketplaceContentDraft({ platform: 'shopee', shop: 'x', platform_item_id: '1', title: '', description: '', images: [] }).ok, false, 'không được lưu tên trống')
assert.equal(core.normalizeMarketplaceContentDraft({ platform: 'shopee', shop: 'x', platform_item_id: '1', title: 'Tên', description: '', images: Array.from({ length: 10 }, (_, index) => `https://cdn.example.com/${index}.jpg`) }).ok, false, 'không được vượt quá chín ảnh')

assert.deepEqual(core.mergeMarketplaceContentDraft({ title: 'Tên nguồn', description: 'Mô tả nguồn', images: ['https://source.example.com/one.jpg'] }, { title: 'Tên nháp', description: '', images: ['https://draft.example.com/one.jpg'] }), {
  title: 'Tên nháp',
  description: '',
  images: ['https://draft.example.com/one.jpg']
}, 'nháp phải ghi đè rõ ràng, kể cả mô tả rỗng do người dùng chủ động lưu')

const key = core.buildMarketplaceContentDraftKey({ platform: 'shopee', shop: 'shop/huy vân', platform_item_id: '9988' })
assert.match(key, /^product-content-drafts\/v1\/content\/shopee\//, 'key phải nằm trong namespace nháp')
assert.ok(!key.includes('shop/huy'), 'key không được tạo thêm cấp thư mục từ tên shop')

const [editorSource, editorStyles, coreSource, routerSource] = await Promise.all([
  readFile(new URL('../apps/fe/js/admin/shops/shop-management-content-editor.js', import.meta.url), 'utf8'),
  readFile(new URL('../apps/fe/css/admin/shops/shop-management-content-editor.css', import.meta.url), 'utf8'),
  readFile(new URL('../apps/fe/js/admin/shops/shop-management-core.js', import.meta.url), 'utf8'),
  readFile(new URL('../apps/worker-api/src/worker-router/primary-routes.js', import.meta.url), 'utf8')
])

for (const expected of ['pce-drawer', 'pce-thumbstrip', 'data-sm-content-action', 'saveMarketplaceContentDraft', 'image/jpeg', 'move-image-left', 'pce-listing-context']) {
  assert.ok(editorSource.includes(expected), `drawer phải có ${expected}`)
}
assert.ok(editorStyles.includes('@media (max-width: 600px)'), 'drawer phải có responsive mobile')
assert.ok(coreSource.includes('getMarketplaceContent') && coreSource.includes('saveMarketplaceContentDraft'), 'frontend phải dùng API nội dung sản phẩm riêng')
assert.ok(routerSource.includes('/api/products/marketplace-content'), 'Worker phải đăng ký route nội dung sản phẩm')

console.log('shop product content editor checks passed')
