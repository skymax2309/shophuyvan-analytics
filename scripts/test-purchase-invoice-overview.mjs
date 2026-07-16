import assert from 'node:assert/strict'
import { getInvoicesOverview } from '../apps/worker-api/src/routes/finance/invoice-overview.js'

const rows = [
  {
    invoice_no: 'A1',
    invoice_date: '2025-01-10',
    buyer: '079084002835',
    buyer_name: 'NGHIÊM CHÍ HUY',
    total_amount: 100000,
    total_qty: 0,
    item_count: 1,
    items_json: JSON.stringify([{ name: 'SP A', qty: 2 }])
  },
  {
    invoice_no: 'A2',
    invoice_date: '2025-02-10',
    buyer: '079084002835',
    buyer_name: 'NGHIÊM CHÍ HUY',
    total_amount: 200000,
    total_qty: 5,
    item_count: 2,
    items_json: JSON.stringify([{ name: 'SP B', qty: 5 }])
  },
  {
    invoice_no: 'A3',
    invoice_date: '2025-03-10',
    buyer: '0102030405',
    buyer_name: 'Nghiêm Chí Huy',
    total_amount: 50000,
    total_qty: 4,
    item_count: 1,
    items_json: JSON.stringify([{ name: 'SP A3', qty: 4 }])
  },
  {
    invoice_no: 'B1',
    invoice_date: '2026-02-10',
    buyer: '079079009657',
    buyer_name: 'LƯU THẾ HẢI',
    total_amount: 300000,
    total_qty: 3,
    item_count: 1,
    items_json: JSON.stringify([{ name: 'SP C', qty: 3 }])
  }
]

const env = {
  DB: {
    prepare(sql) {
      if (sql.includes('PRAGMA table_info')) {
        return { async all() { return { results: [{ name: 'buyer_name' }, { name: 'total_qty' }] } } }
      }
      if (sql.includes('SELECT * FROM purchase_invoices')) {
        return { async all() { return { results: rows } } }
      }
      throw new Error(`Unexpected SQL: ${sql}`)
    }
  }
}

const response = await getInvoicesOverview(
  new Request('https://worker.test/api/invoices/overview?year=2025&buyer=nghiem'),
  env,
  {}
)
const data = await response.json()

assert.equal(data.summary.invoice_count, 3)
assert.equal(data.summary.total_amount, 350000)
assert.equal(data.summary.total_qty, 11)
assert.equal(data.summary.product_line_count, 4)
assert.equal(data.summary.buyer_count, 1)
assert.deepEqual(data.options.years, ['2026', '2025'])
assert.equal(data.by_period.length, 3)
assert.equal(data.by_buyer.length, 1)
assert.equal(data.by_buyer[0].buyer_name, 'Nghiêm Chí Huy')
assert.equal(data.by_buyer[0].buyer_tax_code, '079084002835, 0102030405')

process.stdout.write('purchase invoice overview passed\n')
