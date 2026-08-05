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

console.log('public site catalog category fields: ok')
