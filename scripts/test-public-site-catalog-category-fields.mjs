import assert from 'node:assert/strict'
import { publicCategoryFields } from '../apps/worker-api/src/core/products/public-site-catalog-category-fields.js'

assert.deepEqual(
  publicCategoryFields({ category_id: '101256', category_name: 'Móc treo và móc dán' }),
  {
    category: 'Móc treo và móc dán',
    category_id: '101256',
    category_slug: '101256'
  }
)

assert.deepEqual(
  publicCategoryFields({ category_id: '101256' }),
  {
    category: '',
    category_id: '101256',
    category_slug: '101256'
  },
  'A category identifier must never be shown to customers as an invented category name.'
)

assert.deepEqual(
  publicCategoryFields({ category: 'Dụng cụ nhà bếp', category_slug: 'legacy-category' }),
  {
    category: 'Dụng cụ nhà bếp',
    category_id: 'legacy-category',
    category_slug: 'legacy-category'
  }
)

assert.deepEqual(
  publicCategoryFields({
    category_id: '100217',
    category_name: 'Công tắc',
    product_name: 'Công tắc cảm biến ánh sáng tự động'
  }),
  {
    category: 'Điện gia dụng',
    category_id: 'dien-gia-dung',
    category_slug: 'dien-gia-dung'
  },
  'Electrical marketplace categories must use the storefront electrical-appliance group.'
)

assert.deepEqual(
  publicCategoryFields({
    product_sku: 'K242',
    product_name: 'Bộ mạch điều khiển quạt dùng remote',
    category_id: '',
    category_name: ''
  }),
  {
    category: 'Điện gia dụng',
    category_id: 'dien-gia-dung',
    category_slug: 'dien-gia-dung'
  },
  'Known electrical products with missing marketplace category must still be discoverable.'
)

assert.deepEqual(
  publicCategoryFields({
    id: 'K84',
    name: 'Đui đèn thông minh E27 điều khiển từ xa',
    category: ''
  }),
  {
    category: 'Điện gia dụng',
    category_id: 'dien-gia-dung',
    category_slug: 'dien-gia-dung'
  },
  'Direct product read-models must use the same electrical category rule as list rows.'
)

assert.deepEqual(
  publicCategoryFields({
    category_id: '100220',
    category_name: 'Kệ để đồ phòng tắm',
    product_name: 'Kệ để đồ nhà bếp và phòng tắm'
  }),
  {
    category: 'Kệ để đồ phòng tắm',
    category_id: '100220',
    category_slug: '100220'
  },
  'A non-electrical marketplace category must not be promoted by a reused source id.'
)

assert.deepEqual(
  publicCategoryFields({
    category_id: '100217',
    category_name: 'Công tắc',
    product_name: 'Kệ để đồ nhà bếp và phòng tắm K108'
  }),
  {
    category: 'Công tắc',
    category_id: '100217',
    category_slug: '100217'
  },
  'A shelf product must stay out of the electrical group even if its source category is inconsistent.'
)

assert.deepEqual(
  publicCategoryFields({
    product_name: 'Ron dán chân cửa giữ nhiệt',
    description: 'Dùng cho điều hòa, giúp giữ hơi lạnh và tiết kiệm điện',
    category_id: '',
    category_name: ''
  }),
  {
    category: '',
    category_id: '',
    category_slug: ''
  },
  'A door seal for an air conditioner is an accessory, not an electrical appliance.'
)

assert.equal(
  publicCategoryFields({
    product_name: 'Dau noi day dien chong chay PA',
    category_id: '100213',
    category_name: 'O cam dien va day noi'
  }).category_id,
  'dien-gia-dung',
  'A real electrical connector remains in the electrical group.'
)

assert.equal(
  publicCategoryFields({
    product_name: 'Remote thay the cho mach quat dieu khien tu xa',
    category_id: '',
    category_name: ''
  }).category_id,
  'dien-gia-dung',
  'A real remote/control component remains in the electrical group.'
)

assert.equal(
  publicCategoryFields({
    product_name: 'Cong tac cam bien anh sang tu dong',
    description: 'Khong dung tui nilon den che san pham khi kiem tra',
    category_id: '100217',
    category_name: 'Cong tac'
  }).category_id,
  'dien-gia-dung',
  'Accessory wording inside a description must not hide a real electrical product.'
)

assert.equal(
  publicCategoryFields({
    product_name: 'Nhong dao dien 220V thay the nhong co quat',
    category_id: '100220',
    category_name: 'Khac'
  }).category_id,
  'dien-gia-dung',
  'A powered motor component remains in the electrical group.'
)

for (const product_name of [
  'Nep day dien dan tuong',
  'Kep co dinh day cap sac',
  'Tam phu lo vi song',
  'Boc tum may giat',
  'Gioang chan cua dieu hoa',
  'Dung cu co dinh modem router'
]) {
  assert.notEqual(
    publicCategoryFields({ product_name, category_id: '100213', category_name: 'O cam dien va day noi' }).category_id,
    'dien-gia-dung',
    `${product_name} must not be promoted to the electrical group.`
  )
}

assert.notEqual(
  publicCategoryFields({
    id: 'K62',
    sku: 'mau_den_H62',
    product_name: 'Nón gội đầu cho bé, chất liệu mút xốp mềm',
    category_id: '',
    category_name: ''
  }).category_id,
  'dien-gia-dung',
  'A colour word such as "đen" in a SKU must not classify a non-electrical product.'
)

console.log('public site catalog category fields: ok')
