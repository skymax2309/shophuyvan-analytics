import assert from 'node:assert/strict'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import {
  MAX_SOURCE_FILE_BYTES,
  WARN_SOURCE_FILE_BYTES,
  MAX_SOURCE_FILE_KB,
  WARN_SOURCE_FILE_KB,
  SOURCE_SIZE_POLICY,
  classifySourceSize,
  formatSourceFileSizeKB
} from './source-file-size-policy.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = file => fs.readFileSync(path.join(root, file), 'utf8')

// Owner-approved regression contract: 200 KiB (204800 B), warning at 70%.
assert.equal(SOURCE_SIZE_POLICY.schema, 'shv-source-file-size-policy/v1')
assert.equal(MAX_SOURCE_FILE_BYTES, 200 * 1024)
assert.equal(WARN_SOURCE_FILE_BYTES, 140 * 1024)
assert.equal(MAX_SOURCE_FILE_KB, 200)
assert.equal(WARN_SOURCE_FILE_KB, 140)
assert.equal(formatSourceFileSizeKB(204800), '200.0KB')
assert.equal(classifySourceSize(0), 'ok')
assert.equal(classifySourceSize(WARN_SOURCE_FILE_BYTES - 1), 'ok')
assert.equal(classifySourceSize(WARN_SOURCE_FILE_BYTES), 'warning')
assert.equal(classifySourceSize(MAX_SOURCE_FILE_BYTES), 'warning')
assert.equal(classifySourceSize(MAX_SOURCE_FILE_BYTES + 1), 'over-limit')
assert.throws(() => classifySourceSize(-1), /SOURCE_FILE_SIZE_INVALID/)

const guard = read('scripts/check-code-size.mjs')
const tree = read('scripts/export-project-tree-kb.mjs')
const ui = read('scripts/test-shv-ui-redesign-shipxanh.mjs')
const workflow = read('.github/workflows/code-size-guard.yml')
const agents = read('AGENTS.md')
const operations = read('docs/features/repository-operations.md')

assert.match(guard, /from '\.\/source-file-size-policy\.mjs'/)
assert.match(tree, /from '\.\/source-file-size-policy\.mjs'/)
assert.match(ui, /MAX_SOURCE_FILE_BYTES/)
assert.match(guard, /'graphify-out'/)
assert.ok(guard.includes("'.md'"))
assert.match(guard, /row\.size >= WARN_BYTES/)
assert.match(tree, /'graphify-out'/)
assert.match(workflow, /source-file-size-policy\.json/)
assert.match(agents, /governance\/source-file-size-policy\.json/)
assert.match(operations, /governance\/source-file-size-policy\.json/)
assert.doesNotMatch(guard, /(?:30\s*\*\s*1024|30KB|28KB)/)
assert.doesNotMatch(tree, /(?:30\s*\*\s*1024|30KB|28KB)/)
assert.doesNotMatch(ui, /(?:102400|100KB)/)
process.stdout.write('PASS source-size policy: 200KiB SOT, 140KiB warning, CI/export/UI consumers and boundary cases\n')
