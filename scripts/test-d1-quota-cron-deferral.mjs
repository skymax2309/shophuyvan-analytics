// Cron deferral contract test (2026-10-27).
// runRealtimeMarketplaceJobs is intentionally NOT exported, so this test
// verifies the call-site contract from source plus the guard mapping at
// runtime. It is a regression guard against silently dropping a gate; it
// does not claim a live cron run.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import {
  NONESSENTIAL_CRON_GROUPS,
  resolveCronDeferral,
} from '../apps/worker-api/src/core/operations/d1-quota-guard.js';

const print = (...values) => process.stdout.write(values.map(String).join(' ') + '\n');
const here = dirname(fileURLToPath(import.meta.url));
const cronSource = readFileSync(
  join(here, '../apps/worker-api/src/cron/worker-scheduled-jobs.js'),
  'utf8'
);
const videoCore = readFileSync(
  join(here, '../apps/worker-api/src/core/video/upload-queue-core.js'),
  'utf8'
);

// 1. Guard mapping: video_upload is a nonessential cron group since 2026-10-27.
assert.equal(NONESSENTIAL_CRON_GROUPS.length, 7, 'seven nonessential cron groups');
assert.ok(NONESSENTIAL_CRON_GROUPS.includes('video_upload'), 'video_upload is deferrable');
for (const level of ['UNKNOWN', 'THROTTLE', 'SHED']) {
  assert.ok(
    resolveCronDeferral({ level }).deferred.includes('video_upload'),
    `${level} defers video_upload`
  );
}
assert.deepEqual(resolveCronDeferral({ level: 'NORMAL' }).deferred, [], 'NORMAL defers nothing');
print('1. guard video_upload mapping PASS');

// 2. Realtime call sites: the defer set must reach runRealtimeMarketplaceJobs
// and gate exactly the three nonessential realtime jobs.
assert.match(
  cronSource,
  /async function runRealtimeMarketplaceJobs\(event, env, minute, isNightWindow = false, defer = new Set\(\)\)/,
  'realtime function accepts the defer set'
);
assert.match(
  cronSource,
  /if \(!isNightWindow && !defer\.has\('ads_snapshot'\) && \(minute === 0 \|\| minute === 30\)\)/,
  'realtime ADS snapshot gated by ads_snapshot'
);
assert.match(
  cronSource,
  /if \(!isNightWindow && !defer\.has\('discounts'\) && minute % 15 === 0\)/,
  'promotion deep cache gated by discounts'
);
assert.match(
  cronSource,
  /if \(!isNightWindow && !defer\.has\('video_upload'\) && minute % 10 === 0\)/,
  'video upload queue gated by video_upload'
);
assert.match(
  cronSource,
  /runRealtimeMarketplaceJobs\(event, env, minute, isNightWindow, deferNonessential\)/,
  'caller passes the real defer set to the realtime function'
);
print('2. realtime call-site gates PASS');

// 3. Daily warehouse gates are unchanged (no regression from the realtime edit).
for (const group of ['ads_snapshot', 'top_picks', 'discounts', 'analytics_rebuild']) {
  assert.ok(cronSource.includes(`defer.has('${group}')`), `daily warehouse gates ${group}`);
}
assert.match(
  cronSource,
  /!deferNonessential\.has\('ads_automation'\)/,
  'ads automation gated at top level'
);
assert.match(
  cronSource,
  /!deferNonessential\.has\('review_coverage'\)/,
  'review coverage gated at top level'
);
print('3. daily + top-level gates PASS');

// 4. Video queue preservation: a skipped tick must not consume or lose a job.
assert.match(videoCore, /status = 'queued'/, 'claim selects queued rows only');
assert.match(videoCore, /attempts < max_attempts/, 'claim respects max attempts');
assert.match(videoCore, /SET status = 'processing'/, 'claim transitions to processing');
assert.match(videoCore, /WHERE id = \? AND status = 'queued'/, 'claim is atomic on queued status');
print('4. video queue preservation contract PASS');

print('D1 QUOTA CRON DEFERRAL CONTRACT TESTS PASSED');
