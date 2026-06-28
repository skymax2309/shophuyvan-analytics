import assert from 'node:assert/strict'

import { withChatCronTimeout } from '../apps/chat-worker-api/src/core/sync-core.js'
import { writeLine } from './test-output.mjs'

const fast = await withChatCronTimeout(
  Promise.resolve({ ok: true, value: 'done' }),
  50,
  { ok: false, error_code: 'timeout' }
)

assert.deepEqual(fast, { ok: true, value: 'done' })

const started = Date.now()
const timedOut = await withChatCronTimeout(
  new Promise(() => {}),
  20,
  { ok: false, error_code: 'timeout' }
)

assert.deepEqual(timedOut, { ok: false, error_code: 'timeout' })
assert.equal(Date.now() - started < 250, true)

writeLine('chat cron timeout passed')
