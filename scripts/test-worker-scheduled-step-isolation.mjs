import assert from 'node:assert/strict'
import { runNonBlockingScheduledStep } from '../apps/worker-api/src/cron/scheduled-step-core.js'

const logged = []
const logger = { error: message => logged.push(String(message)) }

const success = await runNonBlockingScheduledStep('safe step', async () => 7, logger)
assert.deepEqual(success, { ok: true, value: 7, error_message: '' })

const failure = await runNonBlockingScheduledStep('token refresh', async () => {
  throw new Error('refresh unavailable')
}, logger)

assert.equal(failure.ok, false)
assert.equal(failure.value, null)
assert.equal(failure.error_message, 'refresh unavailable')
assert.match(logged[0], /token refresh failed: refresh unavailable/)

console.log('Worker scheduled-step isolation contract passed')
