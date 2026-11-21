import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { createD1, createR2, fakeWebm } from '../helpers/d1-r2-fixtures.ts';
import type { D1Hooks, R2Hooks } from '../helpers/d1-r2-fixtures.ts';
import { PackingError, PackingProofService, sha256Hex } from '../../services/app/src/modules/packing/packing-proof.service.ts';

// R28-F02: post-write partial failures must leave D1 and R2 consistent, preserve the previous
// video, and make retries idempotent. Uses the REAL SQL migrations through node:sqlite.

function world() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(readFileSync('services/app/migrations/0001_initial_schema.sql', 'utf8'));
  sqlite.exec(readFileSync('services/app/migrations/0006_packing_proof_index.sql', 'utf8'));
  sqlite
    .prepare(
      `INSERT INTO orders (id, shop_id, order_sn, channel, status, warehouse_status, tracking_number, created_at, updated_at)
       VALUES ('o1', 'shopA', 'SN-1', 'shopee', 'READY_TO_SHIP', 'CHO_DONG_GOI', 'TRK1', 1, 1)`
    )
    .run();
  const d1Hooks: D1Hooks = { failBatch: false };
  const r2Hooks: R2Hooks = { failPut: false };
  const r2 = createR2(r2Hooks);
  const db = createD1(sqlite, d1Hooks);
  const service = new PackingProofService();
  const upload = (bytes: Uint8Array, extra: Record<string, unknown> = {}) =>
    service.uploadPackingVideo(r2.bucket, db, { code: 'TRK1', shopId: 'shopA', videoBytes: bytes, ...extra } as any, 'op1', null);
  const key = () => (sqlite.prepare("SELECT pack_proof_video_key k FROM orders WHERE id='o1'").get() as any).k as string | null;
  const audits = (action: string) =>
    (sqlite.prepare('SELECT COUNT(*) n FROM audit_logs WHERE action = ?').get(action) as any).n as number;
  return { sqlite, d1Hooks, r2Hooks, r2, db, service, upload, key, audits };
}

const isLinkBatch = (sqls: string[]) => sqls.some((s) => s.includes("'PACKING_VIDEO_UPLOADED'"));
const isRollbackBatch = (sqls: string[]) => sqls.some((s) => s.includes("'PACKING_VIDEO_ROLLED_BACK'"));
const verifyRead = (sql: string) => sql.startsWith('SELECT pack_proof_video_key FROM orders WHERE id = ?');

async function expectPackingError(promise: Promise<unknown>, code: string) {
  await assert.rejects(promise, (err: unknown) => err instanceof PackingError && err.code === code);
}

describe('R28-F02 packing upload: post-write failure recovery', () => {
  it('ambiguous D1 timeout AFTER commit is detected as committed: no delete, verified success', async () => {
    const w = world();
    w.d1Hooks.throwAfterCommitWhen = isLinkBatch;
    const res = await w.upload(fakeWebm(4096));
    assert.equal(res.verified, true);
    assert.equal(res.idempotentReplay, false);
    assert.equal(w.key(), res.r2ObjectKey);
    assert.equal(w.r2.store.has(res.r2ObjectKey), true, 'committed object must not be deleted');
    assert.equal(w.audits('PACKING_VIDEO_UPLOADED'), 1);
    w.sqlite.close();
  });

  it('clean D1 failure before commit deletes the new object and leaves D1 untouched', async () => {
    const w = world();
    w.d1Hooks.failBatchWhen = isLinkBatch;
    await expectPackingError(w.upload(fakeWebm(4096)), 'PACK_PERSIST_FAILED');
    assert.equal(w.key(), null);
    assert.equal(w.r2.store.size, 0);
    w.sqlite.close();
  });

  it('ambiguous failure with unreadable D1 keeps the object (never risk a dangling pointer) and retry converges', async () => {
    const w = world();
    const bytes = fakeWebm(4096);
    w.d1Hooks.throwAfterCommitWhen = isLinkBatch;
    w.d1Hooks.failReadWhen = verifyRead;
    await expectPackingError(w.upload(bytes), 'PACK_PERSIST_FAILED');
    assert.equal(w.r2.store.size, 1, 'object kept because D1 may reference it');
    assert.ok(w.key(), 'the write did commit');

    w.d1Hooks.throwAfterCommitWhen = undefined;
    w.d1Hooks.failReadWhen = undefined;
    const retry = await w.upload(bytes);
    assert.equal(retry.idempotentReplay, true);
    assert.equal(w.r2.store.size, 1, 'retry must not write a second copy');
    assert.equal(retry.r2ObjectKey, w.key());
    w.sqlite.close();
  });

  it('R2 head failure after link rolls D1 back to null, removes the new object, audits the rollback; retry succeeds', async () => {
    const w = world();
    const bytes = fakeWebm(4096);
    w.r2Hooks.failHeadWhen = () => true;
    await expectPackingError(w.upload(bytes), 'PACK_READBACK_MISMATCH');
    assert.equal(w.key(), null, 'D1 pointer restored');
    assert.equal(w.r2.store.size, 0, 'new object removed');
    assert.equal(w.audits('PACKING_VIDEO_ROLLED_BACK'), 1);

    w.r2Hooks.failHeadWhen = undefined;
    const retry = await w.upload(bytes);
    assert.equal(retry.verified, true);
    assert.equal(w.key(), retry.r2ObjectKey);
    w.sqlite.close();
  });

  it('size mismatch during REPLACE restores the previous key and keeps the previous video byte-identical', async () => {
    const w = world();
    const v1 = fakeWebm(3000);
    const first = await w.upload(v1);
    const v1Key = first.r2ObjectKey;
    await new Promise((r) => setTimeout(r, 5));

    w.r2Hooks.headSizeFor = (k, actual) => (k === v1Key ? actual : actual + 1);
    await expectPackingError(w.upload(fakeWebm(5000), { replaceExisting: true }), 'PACK_READBACK_MISMATCH');
    assert.equal(w.key(), v1Key, 'previous key restored by CAS');
    assert.equal(w.r2.store.size, 1, 'only the previous video remains');
    assert.deepEqual(w.r2.store.get(v1Key)!.bytes, v1, 'previous video untouched');
    assert.equal(w.audits('PACKING_VIDEO_ROLLED_BACK'), 1);
    w.sqlite.close();
  });

  it('unreadable D1 during read-back still reverts the pointer; object is kept rather than risking a dangling link', async () => {
    const w = world();
    w.d1Hooks.failReadWhen = verifyRead;
    await expectPackingError(w.upload(fakeWebm(4096)), 'PACK_READBACK_MISMATCH');
    assert.equal(w.key(), null, 'CAS revert succeeded');
    assert.equal(w.r2.store.size, 1, 'orphan kept because deletion could not be proven safe');
    w.sqlite.close();
  });

  it('rollback itself failing reports PACK_ROLLBACK_FAILED, keeps the object, and a retry is an idempotent replay', async () => {
    const w = world();
    const bytes = fakeWebm(4096);
    w.r2Hooks.failHeadWhen = () => true;
    w.d1Hooks.failBatchWhen = isRollbackBatch;
    await expectPackingError(w.upload(bytes), 'PACK_ROLLBACK_FAILED');
    const linked = w.key();
    assert.ok(linked, 'D1 still references the (kept) object, so they stay consistent');
    assert.equal(w.r2.store.has(linked!), true);

    w.r2Hooks.failHeadWhen = undefined;
    w.d1Hooks.failBatchWhen = undefined;
    const retry = await w.upload(bytes);
    assert.equal(retry.idempotentReplay, true);
    assert.equal(retry.r2ObjectKey, linked);
    assert.equal(w.r2.store.size, 1);
    w.sqlite.close();
  });

  it('replay of a committed upload writes nothing; different bytes are still protected (409)', async () => {
    const w = world();
    const bytes = fakeWebm(4096);
    const first = await w.upload(bytes);
    const putsBefore = w.r2.store.size;
    const auditsBefore = w.audits('PACKING_VIDEO_UPLOADED');

    const replay = await w.upload(bytes, { expectedSha256: await sha256Hex(bytes) });
    assert.equal(replay.idempotentReplay, true);
    assert.equal(replay.r2ObjectKey, first.r2ObjectKey);
    assert.equal(w.r2.store.size, putsBefore);
    assert.equal(w.audits('PACKING_VIDEO_UPLOADED'), auditsBefore);

    await expectPackingError(w.upload(fakeWebm(4097)), 'PACK_VIDEO_EXISTS');
    w.sqlite.close();
  });

  it('rejects bytes whose SHA-256 differs from the client digest without writing anything', async () => {
    const w = world();
    await expectPackingError(w.upload(fakeWebm(4096), { expectedSha256: 'ab'.repeat(32) }), 'PACK_VIDEO_HASH_MISMATCH');
    assert.equal(w.r2.store.size, 0);
    assert.equal(w.key(), null);
    w.sqlite.close();
  });

  it('stores the SHA-256 in object metadata for later replay checks', async () => {
    const w = world();
    const bytes = fakeWebm(4096);
    const res = await w.upload(bytes);
    assert.equal(w.r2.store.get(res.r2ObjectKey)!.customMetadata.sha256, await sha256Hex(bytes));
    assert.equal(res.sha256, await sha256Hex(bytes));
    w.sqlite.close();
  });
});
