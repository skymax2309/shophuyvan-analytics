import assert from 'node:assert/strict'
import { saveInvoice } from '../apps/worker-api/src/routes/finance/invoices.js'

function createRequest(payload) {
  const form = new FormData()
  form.append('file', new File([new Uint8Array([1, 2, 3])], 'invoice.pdf', { type: 'application/pdf' }))
  form.append('data', JSON.stringify(payload))
  return new Request('https://worker.test/api/save-invoice', { method: 'POST', body: form })
}

function createDuplicateEnv() {
  let storagePutCalled = false
  const existing = {
    id: 7,
    supplier: 'NHA CUNG CAP A',
    buyer: '079084002835',
    buyer_name: 'SHOP HUY VAN',
    invoice_no: 'HD440',
    invoice_date: '2026-02-07',
    total_amount: 20761056,
    item_count: 2,
    r2_key: 'old.pdf'
  }

  return {
    get storagePutCalled() {
      return storagePutCalled
    },
    STORAGE: {
      async put() {
        storagePutCalled = true
      },
      async delete() {}
    },
    DB: {
      prepare(sql) {
        if (sql.includes('PRAGMA table_info')) {
          return { async all() { return { results: [{ name: 'buyer_name' }, { name: 'total_qty' }] } } }
        }
        if (sql.includes('FROM purchase_invoices')) {
          return { async all() { return { results: [existing] } } }
        }
        throw new Error(`Unexpected SQL after duplicate check: ${sql}`)
      }
    }
  }
}

function createInsertEnv(capture) {
  return {
    STORAGE: {
      async put(key, bytes, options) {
        capture.storage = { key, bytes: bytes.byteLength, metadata: options.customMetadata }
      },
      async delete() {}
    },
    DB: {
      prepare(sql) {
        if (sql.includes('PRAGMA table_info')) {
          return { async all() { return { results: [{ name: 'buyer_name' }, { name: 'total_qty' }] } } }
        }
        if (sql.includes('FROM purchase_invoices')) {
          return { async all() { return { results: [] } } }
        }
        if (sql.includes('INSERT INTO purchase_invoices')) {
          return {
            bind(...values) {
              capture.insertValues = values
              return { async run() { return { meta: { changes: 1 } } } }
            }
          }
        }
        if (sql.includes('invoice_sku_map')) {
          return {
            bind() {
              return { async run() { return { meta: { changes: 1 } } } }
            }
          }
        }
        throw new Error(`Unexpected SQL in insert path: ${sql}`)
      },
      async batch() {}
    }
  }
}

const duplicateEnv = createDuplicateEnv()
const duplicateResponse = await saveInvoice(createRequest({
  supplier: 'NHA CUNG CAP A',
  buyer: '079084002835',
  buyer_name: 'SHOP HUY VAN',
  invoice_no: ' HD 440 ',
  invoice_date: '2026-02-07',
  total_amount: 20761056,
  items: []
}), duplicateEnv, {})

assert.equal(duplicateResponse.status, 409)
assert.equal(duplicateEnv.storagePutCalled, false)
assert.equal((await duplicateResponse.json()).error, 'duplicate_invoice')

const capture = {}
const insertResponse = await saveInvoice(createRequest({
  supplier: 'NHA CUNG CAP B',
  buyer: '079079009657',
  buyer_name: 'CONG TY SHOP HUY VAN',
  invoice_no: 'HD441',
  invoice_date: '2026-02-08',
  total_amount: 100000,
  items: [{ name: 'SP A', qty: 2, unit_price: 50000 }]
}), createInsertEnv(capture), {})

assert.equal(insertResponse.status, 200)
assert.equal(capture.insertValues[2], 'CONG TY SHOP HUY VAN')
assert.equal(capture.insertValues[6], 2)
assert.equal(capture.storage.metadata.buyer_name, 'CONG TY SHOP HUY VAN')
assert.equal((await insertResponse.json()).status, 'ok')

process.stdout.write('purchase invoice duplicate guard passed\n')
