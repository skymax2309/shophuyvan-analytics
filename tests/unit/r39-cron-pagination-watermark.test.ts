import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../../services/app/src/modules/ops/cron-reconciler.service.ts', import.meta.url), 'utf8');

describe('R39 cron pagination watermark safety', () => {
  it('does not advance the per-shop watermark when the final bounded page still has a continuation', () => {
    assert.match(source, /let continuationPending = false;/);
    assert.match(source, /if \(!page\.hasMore\)\s*\{\s*continuationPending = false;\s*break;/);
    assert.match(source, /if \(!nextCursor \|\| seenCursors\.has\(nextCursor\)\)\s*\{[\s\S]*?continuationPending = true;/);
    assert.match(source, /if \(continuationPending\)\s*\{[\s\S]*?orderFetchTruncated = true;/);
    assert.match(source, /else if \(shop\.sync_orders === 1 && !orderFetchTruncated\)/);
  });
});