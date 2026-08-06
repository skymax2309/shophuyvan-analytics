import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

import {
  requireOperationsDatabase,
  resolveOperationsDatabase,
  withOperationsDatabase
} from '../apps/worker-api/src/core/operations/operations-database-core.js'

const mainDb = { prepare() {} }
const logDb = { prepare() {} }

assert.equal(resolveOperationsDatabase({ DB: mainDb, LOG_DB: logDb, OPERATIONS_DB_REQUIRED: 'true' }), logDb)
assert.equal(resolveOperationsDatabase({ DB: mainDb }), mainDb)
assert.equal(resolveOperationsDatabase({ DB: mainDb, OPERATIONS_DB_REQUIRED: 'true' }), null)
assert.throws(
  () => requireOperationsDatabase({ DB: mainDb, OPERATIONS_DB_REQUIRED: 'true' }),
  /operations_db_binding_required/
)
assert.equal(withOperationsDatabase({ DB: mainDb, LOG_DB: logDb }).DB, logDb)

const routedFiles = [
  'apps/worker-api/src/core/external/schema-core.js',
  'apps/worker-api/src/core/external/webhook-core.js',
  'apps/worker-api/src/core/marketplace/push-subscriptions-core.js',
  'apps/worker-api/src/core/marketplace/push-core.js',
  'apps/worker-api/src/core/operations/d1-retention-core.js',
  'apps/worker-api/src/routes/marketplace/index.js'
]

for (const file of routedFiles) {
  const source = await readFile(new URL(`../${file}`, import.meta.url), 'utf8')
  assert.match(source, /OperationsDatabase|operationsDb/)
}

console.log('operations D1 routing tests passed')
