import assert from 'node:assert/strict'
import {
  applyPublicCatalogOverrideToProduct,
  applyPublicCatalogOverrides,
  upsertPublicCatalogOverride
} from '../apps/worker-api/src/core/products/public-site-catalog-overrides.js'

class FakeStatement {
  constructor(db, sql) {
    this.db = db
    this.sql = sql
    this.args = []
  }

  bind(...args) {
    this.args = args
    return this
  }

  async first() {
    if (/sqlite_master/i.test(this.sql)) return this.db.tableExists ? { name: 'public_catalog_overrides' } : null
    return null
  }

  async all() {
    if (/FROM\s+public_catalog_overrides/i.test(this.sql)) {
      if (!/IN\s*\(/i.test(this.sql)) {
        return {
          results: this.db.overrides.filter(row => row.status === 'active')
        }
      }
      const keys = new Set(this.args)
      return {
        results: this.db.overrides.filter(row => row.status === 'active' && keys.has(row.group_key))
      }
    }
    return { results: [] }
  }
}

await assert.rejects(
  () => upsertPublicCatalogOverride({}, {
    group_key: 'sku:remote-a',
    root_key: 'root:remote-merged',
    public_title: 'Remote dieu khien quat'
  }, { username: 'codex-test' }),
  /PUBLIC_CATALOG_CROSS_ROOT_NOT_READY/
)

class FakeDB {
  constructor(overrides = []) {
    this.tableExists = true
    this.overrides = overrides
  }

  prepare(sql) {
    return new FakeStatement(this, sql)
  }
}

const baseProduct = {
  id: 'SKU-remotek242k102',
  key: 'SKU-remotek242k102',
  group_id: 'SKU-remotek242k102',
  product_group_key: 'sku:remotek242k102',
  title: 'Remote',
  name: 'Remote',
  price: 45000,
  price_display: 45000,
  price_final: 45000,
  price_range: { min: 45000, max: 45000 },
  stock: 12,
  stock_total: 12,
  sold: 24,
  sold_count: 24,
  total_sold: 24,
  rating: 5,
  rating_avg: 5,
  rating_count: 7,
  variants: [{ id: 'REMOTEK242K102', sku: 'REMOTEK242K102', price: 45000, stock: 12 }],
  images: ['https://example.test/remote.jpg'],
  legacy_ids: ['REMOTEK242K102']
}

const titleOverride = applyPublicCatalogOverrideToProduct(baseProduct, {
  id: 'ov1',
  group_key: 'sku:remotek242k102',
  root_key: 'sku:remotek242k102',
  public_title: 'Remote điều khiển quạt',
  public_slug: 'remote-dieu-khien-quat',
  status: 'active'
})

assert.equal(titleOverride.id, 'SKU-remotek242k102')
assert.equal(titleOverride.title, 'Remote điều khiển quạt')
assert.equal(titleOverride.product_group_key, 'sku:remotek242k102')
assert.equal(titleOverride.price, 45000)
assert.equal(titleOverride.stock_total, 12)
assert.equal(titleOverride.sold, 24)

const merged = await applyPublicCatalogOverrides({
  DB: new FakeDB([
    {
      id: 'ov1',
      group_key: 'sku:remotek242k102',
      root_key: 'root:remote-quat',
      public_title: 'Remote điều khiển quạt',
      public_slug: 'remote-dieu-khien-quat',
      status: 'active'
    },
    {
      id: 'ov2',
      group_key: 'listing:242102',
      root_key: 'root:remote-quat',
      public_title: 'Remote điều khiển quạt',
      public_slug: 'remote-dieu-khien-quat',
      status: 'active'
    }
  ])
}, [
  baseProduct,
  {
    ...baseProduct,
    id: '242102',
    key: '242102',
    group_id: '242102',
    product_group_key: 'listing:242102',
    title: '1 Remote',
    name: '1 Remote',
    stock: 8,
    stock_total: 8,
    sold: 10,
    sold_count: 10,
    total_sold: 10,
    rating_count: 3,
    variants: [{ id: '242102-1', sku: 'REMOTE-ALT', price: 47000, stock: 8 }],
    legacy_ids: ['242102']
  }
])

assert.equal(merged.length, 1)
assert.equal(merged[0].id, 'ROOT-remote-quat')
assert.equal(merged[0].title, 'Remote điều khiển quạt')
assert.equal(merged[0].variant_count, 2)
assert.equal(merged[0].stock_total, 20)
assert.equal(merged[0].sold, 34)
assert.equal(merged[0].rating_count, 10)
assert.deepEqual(new Set(merged[0].legacy_ids).has('listing:242102'), true)

const genericMerge = await applyPublicCatalogOverrides({
  DB: new FakeDB([
    {
      id: 'ov3',
      group_key: 'sku:generic-a',
      root_key: 'root:generic-product',
      public_title: 'San pham gom nhieu mau',
      public_slug: 'san-pham-gom-nhieu-mau',
      status: 'active'
    },
    {
      id: 'ov4',
      group_key: 'listing:generic-b',
      root_key: 'root:generic-product',
      public_title: 'San pham gom nhieu mau',
      public_slug: 'san-pham-gom-nhieu-mau',
      status: 'active'
    }
  ])
}, [
  {
    ...baseProduct,
    product_group_key: 'sku:generic-a',
    variants: [{ name: 'Mac dinh', price: 10000, stock: 3 }]
  },
  {
    ...baseProduct,
    product_group_key: 'listing:generic-b',
    variants: [{ name: 'Mac dinh', price: 10000, stock: 7 }]
  }
])

assert.equal(genericMerge.length, 1)
assert.equal(genericMerge[0].variant_count, 2)
assert.equal(genericMerge[0].stock_total, 10)

const untouched = await applyPublicCatalogOverrides({ DB: new FakeDB([]) }, [baseProduct])
assert.equal(untouched[0].title, 'Remote')
assert.equal(untouched[0].product_group_key, 'sku:remotek242k102')

console.log('public site catalog overrides tests passed')
