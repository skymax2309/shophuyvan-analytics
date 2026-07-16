import assert from 'node:assert/strict'
import {
  normalizeShopeeCategories
} from '../apps/worker-api/src/core/products/website-publication/category-core.js'

const rows = normalizeShopeeCategories({
  response: {
    category_list: [
      {
        category_id: 100,
        parent_category_id: 0,
        display_category_name: 'Nhà Cửa & Đời Sống',
        has_children: true
      },
      {
        category_id: 101,
        parent_category_id: 100,
        display_category_name: 'Dụng cụ gia đình',
        has_children: false
      }
    ]
  }
}, 'vi')

assert.equal(rows.length, 2)
assert.deepEqual(rows[1], {
  language: 'vi',
  category_id: '101',
  parent_category_id: '100',
  display_category_name: 'Dụng cụ gia đình',
  has_children: 0
})

console.log('shopee category snapshot tests passed')
