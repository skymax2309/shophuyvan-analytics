// Governance regression: no vendor/connector-specific UI review gating.
// This checks project-local policies, not live runtime provider swapping.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, existsSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const repo = fileURLToPath(new URL('..', import.meta.url))
const load = (name) => readFileSync(path.join(repo, name), 'utf8')
const agents = load('AGENTS.md')
const ui = load('docs/features/ui-ux.md')
const block = (content, before, after) => {
  const start = content.indexOf(before)
  const end = content.indexOf(after, start + before.length)
  assert.ok(start >= 0 && end > start, 'canonical section bounds absent')
  return content.slice(start, end)
}
const active = block(agents, 'Nguyên tắc UI/code review', 'Nếu task thuộc nhiều domain')
const uiReview = block(ui, '## 4. UI/Code Review', '## 5. Verification Rule')

test('active UI and review policies contain no mandatory named model/provider or fixed connector port', () => {
  for (const content of [active, uiReview]) {
    assert.doesNotMatch(content, /(?:Claude|Gemini|ChatGPT|Aki|ImageFlow|7096|ALEX_LAB|provider_session_unusable|claude_runtime_blocked)/i)
  }
})
test('project adopts canonical no-hardcode provider selection by registry', () => {
  assert.match(active, /CORE_ANTI_HARDCODE_RULES/)
  assert.match(uiReview, /CORE_ANTI_HARDCODE_RULES/)
  assert.match(active, /registry/)
  assert.match(uiReview, /registry/)
})
test('roles, capabilities and independent review remain distinct from provider name', () => {
  for (const content of [active, uiReview]) {
    assert.match(content, /reviewer độc lập/)
    assert.match(content, /capability/i)
    assert.match(content, /provider_id/)
  }
})
test('one unavailable provider cannot stop implementation, but independent review cannot be falsely marked pass', () => {
  for (const content of [active, uiReview]) {
    assert.match(content, /REVIEW_PENDING_CAPABILITY/)
    assert.match(content, /E2E LOCAL/)
    assert.match(content, /không.*provider|provider.*không/i)
  }
})
test('technical, UI, listing, image, and chat route by capability rather than brand', () => {
  for (const capability of ['ui_design_review', 'technical_review', 'marketplace_policy_review', 'image_generation', 'chat_grounded_response']) {
    assert.ok(active.includes(capability), 'Missing capability: ' + capability)
  }
})
test('controlled adoption retains the exact inherited test-artifact WIP and real enforcement', () => {
  const start = agents.indexOf('## 0A. SHV_TEST_ARTIFACT_RETENTION_ZERO')
  const end = agents.indexOf('## 1. Vai trò của AGENTS.md', start)
  assert.ok(start >= 0 && end > start, 'Inherited WIP must exist')
  const block = agents.slice(start, end).replace(/\r\n/g, '\n')
  assert.equal(createHash('sha256').update(block).digest('hex').toUpperCase(),
    'EB490E938CA4D09B25E7E388014D9E543CA02E482F9C8DF566551339DD6EA6B2',
    'Inherited WIP changed without controlled ownership review')
  assert.match(load('../AGENTS.md'), /SHV_TEST_ARTIFACT_RETENTION_ZERO/)
  assert.ok(existsSync(path.join(repo, '../tools/SHV_TEST_ARTIFACT_LIFECYCLE.ps1')))
  assert.match(load('../tools/VERIFY_EDIT_GATE.ps1'), /SHV_TEST_ARTIFACT_LIFECYCLE\.ps1/)
})

test('visual QA still requires three responsive viewports and clean artifacts', () => {
  assert.match(ui, /390x844/)
  assert.match(ui, /820x1180/)
  assert.match(ui, /1366x900/)
  assert.match(active, /lifecycle/)
})
