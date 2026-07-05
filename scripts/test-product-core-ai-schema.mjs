import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { writeLine } from './test-output.mjs'

const root = resolve(import.meta.dirname, '..')
const productMigrationPaths = [
  'apps/worker-api/migrations/20260612_product_core_ai_schema.sql',
  'docs/migrations/011_product_core_ai_schema.sql'
]
const productGroupingMigrationPaths = [
  'apps/worker-api/migrations/20260703_product_ai_knowledge_grouping.sql',
  'docs/migrations/018_product_ai_knowledge_grouping.sql'
]

const chatMigrationPaths = [
  'apps/chat-worker-api/migrations/20260612_ai_answer_evidence.sql',
  'docs/migrations/012_chat_ai_answer_evidence.sql'
]

const requiredProductTables = [
  'product_visual_dna',
  'product_knowledge',
  'product_knowledge_sources',
  'product_knowledge_events',
  'unmatched_product_candidates'
]

const requiredProductIndexes = [
  'idx_product_visual_dna_product',
  'idx_product_knowledge_product',
  'idx_product_knowledge_sources_product',
  'uq_product_knowledge_sources_hash',
  'idx_product_knowledge_events_product',
  'idx_unmatched_product_candidates_lookup'
]

const requiredChatTables = [
  'ai_answer_evidence'
]

const requiredChatIndexes = [
  'idx_ai_answer_evidence_conversation'
]

function assertNoDestructiveSql(relativePath, sql) {
  const lowerSql = sql.toLowerCase()
  assert.doesNotMatch(lowerSql, /\bdrop\s+(table|index|column)\b/, `${relativePath} must not drop objects`)
  assert.doesNotMatch(lowerSql, /\bdelete\s+from\b/, `${relativePath} must not delete data`)
  assert.doesNotMatch(lowerSql, /\btruncate\b/, `${relativePath} must not truncate data`)
}

for (const relativePath of productMigrationPaths) {
  const sql = readFileSync(resolve(root, relativePath), 'utf8')
  const lowerSql = sql.toLowerCase()

  for (const table of requiredProductTables) {
    assert.match(lowerSql, new RegExp(`create\\s+table\\s+if\\s+not\\s+exists\\s+${table}`), `${relativePath} missing table ${table}`)
  }

  for (const index of requiredProductIndexes) {
    assert.match(lowerSql, new RegExp(`create\\s+(unique\\s+)?index\\s+if\\s+not\\s+exists\\s+${index}`), `${relativePath} missing index ${index}`)
  }

  assertNoDestructiveSql(relativePath, sql)
  assert.match(lowerSql, /unique\s*\(\s*product_key\s*,\s*dna_version\s*\)/, `${relativePath} missing product_visual_dna version guard`)
  assert.match(lowerSql, /unique\s*\(\s*product_key\s*,\s*locale\s*,\s*knowledge_version\s*\)/, `${relativePath} missing product_knowledge version guard`)
  assert.doesNotMatch(lowerSql, /create\s+table\s+if\s+not\s+exists\s+ai_answer_evidence/, `${relativePath} must not create Chat-owned ai_answer_evidence`)
}

for (const relativePath of chatMigrationPaths) {
  const sql = readFileSync(resolve(root, relativePath), 'utf8')
  const lowerSql = sql.toLowerCase()
  for (const table of requiredChatTables) {
    assert.match(lowerSql, new RegExp(`create\\s+table\\s+if\\s+not\\s+exists\\s+${table}`), `${relativePath} missing table ${table}`)
  }
  for (const index of requiredChatIndexes) {
    assert.match(lowerSql, new RegExp(`create\\s+(unique\\s+)?index\\s+if\\s+not\\s+exists\\s+${index}`), `${relativePath} missing index ${index}`)
  }
  assertNoDestructiveSql(relativePath, sql)
  assert.match(lowerSql, /unique\s*\(\s*evidence_id\s*\)/, `${relativePath} missing evidence id uniqueness`)
}

const appSql = readFileSync(resolve(root, productMigrationPaths[0]), 'utf8')
const docsSql = readFileSync(resolve(root, productMigrationPaths[1]), 'utf8')
assert.equal(docsSql, appSql, 'docs migration must match app migration exactly')
const groupingAppSql = readFileSync(resolve(root, productGroupingMigrationPaths[0]), 'utf8')
const groupingDocsSql = readFileSync(resolve(root, productGroupingMigrationPaths[1]), 'utf8')
const lowerGroupingSql = groupingAppSql.toLowerCase()
assert.equal(groupingDocsSql, groupingAppSql, 'docs grouping migration must match app migration exactly')
assertNoDestructiveSql(productGroupingMigrationPaths[0], groupingAppSql)
assert.match(lowerGroupingSql, /alter table product_visual_dna add column knowledge_group_key text default ''/, 'grouping migration must add grouping key to visual DNA')
assert.match(lowerGroupingSql, /alter table product_ai_jobs add column knowledge_group_key text default ''/, 'grouping migration must add grouping key to AI jobs')
assert.match(lowerGroupingSql, /alter table product_knowledge add column knowledge_group_key text default ''/, 'grouping migration must add grouping key to Product Knowledge')
assert.match(lowerGroupingSql, /alter table product_dna_knowledge_sync_state add column knowledge_group_key text default ''/, 'grouping migration must add grouping key to sync state')

const chatSql = readFileSync(resolve(root, chatMigrationPaths[0]), 'utf8')
const docsChatSql = readFileSync(resolve(root, chatMigrationPaths[1]), 'utf8')
assert.equal(docsChatSql, chatSql, 'docs chat migration must match app chat migration exactly')

writeLine('product core AI schema migration checks passed')
