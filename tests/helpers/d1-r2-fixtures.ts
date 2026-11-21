/**
 * Test fixtures: a real SQLite database (node:sqlite) exposed through the minimal D1 surface the
 * Worker uses, and an in-memory R2 bucket with Range support. Used by the packing recorder
 * integration test and the browser E2E so both exercise the REAL SQL migrations.
 */
import { DatabaseSync } from 'node:sqlite';

export interface D1Hooks {
  failBatch: boolean;
  /** Throw BEFORE the batch commits when any statement SQL matches (clean failure). */
  failBatchWhen?: (sqls: string[]) => boolean;
  /** Commit the batch, then throw (ambiguous timeout: the write really happened). */
  throwAfterCommitWhen?: (sqls: string[]) => boolean;
  /** Throw from first()/all() for matching SQL (read-back failure). */
  failReadWhen?: (sql: string) => boolean;
}

export interface R2Hooks {
  failPut: boolean;
  /** Throw from head() for matching keys. */
  failHeadWhen?: (key: string) => boolean;
  /** Report a different size from head() for matching keys. */
  headSizeFor?: (key: string, actual: number) => number;
}

export function createD1(db: DatabaseSync, hooks: D1Hooks = { failBatch: false }) {
  const makeStmt = (sql: string, params: unknown[] = []) => ({
    sql,
    params,
    bind(...args: unknown[]) {
      return makeStmt(sql, args);
    },
    async first() {
      if (hooks.failReadWhen?.(sql)) throw new Error('simulated D1 read failure');
      return (db.prepare(sql).get(...(params as any[])) as any) ?? null;
    },
    async all() {
      if (hooks.failReadWhen?.(sql)) throw new Error('simulated D1 read failure');
      return { results: db.prepare(sql).all(...(params as any[])) as any[] };
    },
    async run() {
      const r = db.prepare(sql).run(...(params as any[]));
      return { meta: { changes: Number(r.changes) }, success: true };
    },
  });
  return {
    prepare: (sql: string) => makeStmt(sql),
    async batch(stmts: any[]) {
      const sqls = stmts.map((s) => String(s.sql));
      if (hooks.failBatch || hooks.failBatchWhen?.(sqls)) throw new Error('simulated D1 batch failure');
      db.exec('BEGIN');
      try {
        const out = [];
        for (const s of stmts) out.push(await s.run());
        db.exec('COMMIT');
        if (hooks.throwAfterCommitWhen?.(sqls)) throw new Error('simulated D1 timeout after commit');
        return out;
      } catch (err) {
        if (db.isTransaction) db.exec('ROLLBACK');
        throw err;
      }
    },
  } as any;
}

export function createR2(hooks: R2Hooks = { failPut: false }) {
  const store = new Map<string, { bytes: Uint8Array; httpMetadata: any; customMetadata: any }>();
  const bucket = {
    async put(key: string, value: Uint8Array | string, options: any) {
      if (hooks.failPut) throw new Error('simulated R2 outage');
      const bytes =
        typeof value === 'string'
          ? new TextEncoder().encode(value)
          : new Uint8Array(value as any);
      store.set(key, {
        bytes,
        httpMetadata: options?.httpMetadata,
        customMetadata: options?.customMetadata,
      });
      return {} as any;
    },
    async head(key: string) {
      if (hooks.failHeadWhen?.(key)) throw new Error('simulated R2 head failure');
      const o = store.get(key);
      if (!o) return null;
      const size = hooks.headSizeFor ? hooks.headSizeFor(key, o.bytes.length) : o.bytes.length;
      return { key, size, httpMetadata: o.httpMetadata, customMetadata: o.customMetadata } as any;
    },
    async get(key: string, options?: any) {
      const o = store.get(key);
      if (!o) return null;
      let start = 0;
      let length = o.bytes.length;
      let range: any;
      if (options?.range) {
        const r = options.range;
        start = r.suffix !== undefined ? Math.max(0, o.bytes.length - r.suffix) : r.offset ?? 0;
        length = r.length ?? o.bytes.length - start;
        range = { offset: start, length };
      }
      const slice = o.bytes.slice(start, start + length);
      return {
        key,
        size: o.bytes.length,
        httpMetadata: o.httpMetadata,
        httpEtag: `"etag-${key.length}"`,
        range,
        body: new Response(slice).body,
      } as any;
    },
    async delete(key: string) {
      store.delete(key);
    },
  };
  return { bucket: bucket as any, store, hooks };
}

export function fakeWebm(size: number): Uint8Array {
  const bytes = new Uint8Array(size);
  bytes.set([0x1a, 0x45, 0xdf, 0xa3]);
  for (let i = 4; i < size; i++) bytes[i] = i % 251;
  return bytes;
}
