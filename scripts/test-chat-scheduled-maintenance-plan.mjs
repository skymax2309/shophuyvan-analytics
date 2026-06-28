import assert from 'node:assert/strict'

import { scheduledMaintenancePlan } from '../apps/chat-worker-api/src/core/sync-core.js'
import { writeLine } from './test-output.mjs'

const mondayAtMidnight = new Date('2026-06-29T00:12:00.000Z')
const mondayAtThree = new Date('2026-06-29T03:00:00.000Z')
const mondayAtThreeTen = new Date('2026-06-29T03:10:00.000Z')
const tuesdayAtThree = new Date('2026-06-30T03:00:00.000Z')

assert.deepEqual(scheduledMaintenancePlan(mondayAtMidnight), {
  ai_export: false,
  r2_cleanup: false
})

assert.deepEqual(scheduledMaintenancePlan(mondayAtThree), {
  ai_export: true,
  r2_cleanup: true
})

assert.deepEqual(scheduledMaintenancePlan(mondayAtThreeTen), {
  ai_export: false,
  r2_cleanup: true
})

assert.deepEqual(scheduledMaintenancePlan(tuesdayAtThree), {
  ai_export: false,
  r2_cleanup: true
})

writeLine('chat scheduled maintenance plan passed')
