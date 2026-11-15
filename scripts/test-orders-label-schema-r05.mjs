// Local-only unit regression for GET /api/orders fresh D1 label table initialization.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureOrderReadSchema, resetOrderReadSchemaEnsuredForTest } from '../apps/worker-api/src/routes/orders/read-update-webhook.js';

const src = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../apps/worker-api/src/routes');
const tableSql = source => {
  const match = /CREATE TABLE IF NOT EXISTS order_labels\s*\(([\s\S]*?)\n\s*\)/.exec(source);
  return match ? match[1].replace(/\s+/g, ' ').trim() : null;
};
function mock({ fails = 0, flags = {} } = {}) {
  const sql = [];
  let failures = fails;
  return {
    calls: sql,
    get creates() { return sql.filter(s => tableSql(s)); },
    env: {
      ...flags,
      DB: {
        prepare(query) {
          sql.push(String(query));
          const item = {
            bind() { return this; },
            async first() { return null; },
            async all() { return { results: [], meta: {} }; },
            async run() {
              if (tableSql(String(query)) && failures > 0) {
                failures--;
                throw Error('LOCAL_D1_LABEL_DDL_FAILURE');
              }
              return { success: true, meta: {} };
            }
          };
          return item;
        }
      }
    }
  };
}

test('fresh D1 read creates order_labels compatible table exactly once', async () => {
  resetOrderReadSchemaEnsuredForTest();
  const x = mock();
  await ensureOrderReadSchema(x.env);
  assert.equal(x.creates.length, 1);
  assert.match(x.creates[0], /storage_key TEXT NOT NULL/);
  assert.match(x.creates[0], /order_id TEXT PRIMARY KEY/);
  assert.match(x.creates[0], /last_checked_at TEXT/);
});

test('orders DDL equals existing label route table schema', () => {
  const a = fs.readFileSync(path.join(src, 'orders/read-update-webhook.js'), 'utf8');
  const b = fs.readFileSync(path.join(src, 'labels/index.js'), 'utf8');
  assert.equal(tableSql(a), tableSql(b));
});

test('orders DDL equals existing returns table schema', () => {
  const a = fs.readFileSync(path.join(src, 'orders/read-update-webhook.js'), 'utf8');
  const b = fs.readFileSync(path.join(src, 'returns/index.js'), 'utf8');
  assert.equal(tableSql(a), tableSql(b));
});

test('simultaneous GET ensures single-flight DDL', async () => {
  resetOrderReadSchemaEnsuredForTest();
  const x = mock();
  await Promise.all(Array.from({length: 8}, () => ensureOrderReadSchema(x.env)));
  assert.equal(x.creates.length, 1);
});

test('warm isolate repeats zero label DDL', async () => {
  resetOrderReadSchemaEnsuredForTest();
  const x = mock();
  await ensureOrderReadSchema(x.env);
  await ensureOrderReadSchema(x.env);
  assert.equal(x.creates.length, 1);
});

test('migrated schema flag prevents every runtime SQL statement', async () => {
  resetOrderReadSchemaEnsuredForTest();
  const x = mock({flags: {DB_SCHEMA_MIGRATED: true}});
  await ensureOrderReadSchema(x.env);
  assert.equal(x.calls.length, 0);
});

test('skip-runtime-DDL flag prevents every runtime SQL statement', async () => {
  resetOrderReadSchemaEnsuredForTest();
  const x = mock({flags: {SKIP_RUNTIME_DDL: true}});
  await ensureOrderReadSchema(x.env);
  assert.equal(x.calls.length, 0);
});

test('DDL failure stays observable and next GET retries', async () => {
  resetOrderReadSchemaEnsuredForTest();
  const x = mock({fails: 1});
  await assert.rejects(ensureOrderReadSchema(x.env), /LOCAL_D1_LABEL_DDL_FAILURE/);
  await ensureOrderReadSchema(x.env);
  assert.equal(x.creates.length, 2);
});

test('GET uses table in JOIN and virtual-status guard', () => {
  const source = fs.readFileSync(path.join(src, 'orders/read-update-webhook.js'), 'utf8');
  assert.match(source, /await ensureOrderReadSchema\(env\)/);
  assert.match(source, /LEFT JOIN order_labels ol ON ol\.order_id = o\.order_id/);
  assert.match(source, /SELECT 1 FROM order_labels olx/);
});
