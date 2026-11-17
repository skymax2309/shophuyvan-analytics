// Regression for four R13 source-export dependencies plus real SQLite push-queue
// trust boundary. No provider calls, no production data, no imported credentials.
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {runFinanceSchemaEnsure,financeSchemaEnsureReady} from '../apps/worker-api/src/core/orders/analytics-shared-core.js';
import {firstTextFrom} from '../apps/worker-api/src/routes/marketplace/webhook-utils.js';
import {
  queueMarketplacePushSync,takeMarketplacePushSyncJobs,
  claimMarketplacePushSyncJob,isVerifiedMarketplacePushSyncJob,
  markMarketplacePushSyncQueue,quarantineUntrustedMarketplacePushSyncJobs
} from '../apps/worker-api/src/core/marketplace/push-core.js';

let passed=0;
async function test(label,callback){
  await callback();
  passed++;
  process.stdout.write('PASS '+label+'\n');
}
function testEnv(){
  const raw=new DatabaseSync(':memory:');
  const wrap={
    prepare(sql){
      const stmt=raw.prepare(sql);
      const make=(args)=>({
        first(){return stmt.get(...args)??null;},
        all(){return {results:stmt.all(...args)};},
        run(){const info=stmt.run(...args);return {success:true,meta:{changes:info.changes}};}
      });
      return {
        bind(...args){return make(args);},
        first(){return make([]).first();},
        all(){return make([]).all();},
        run(){return make([]).run();}
      };
    },
    async batch(statements){return Promise.all(statements.map(s=>s.run()));}
  };
  return {raw,env:{DB:wrap,LOG_DB:wrap,OPERATIONS_DB_REQUIRED:'true'}};
}
const event=(key,verified=true)=>({
  platform:'shopee',shop:'test-shop',shop_id:'test-shop-id',
  event_code:'order_status_push',event_group:'order',action_taken:'sync_order',
  queue_key:key,order_id:key,payload:{order_sn:key,update_time:'2026-11-17T08:00:00Z'},
  verified
});

await test('exports are live, schema singleflight prevents duplicate cold ensure',async()=>{
  assert.equal(firstTextFrom({data:{id:' A42 '}},[['data','id']]),'A42');
  const {env}=testEnv();let calls=0;
  const ensure=async()=>{calls++};
  await Promise.all([runFinanceSchemaEnsure(env,'test',ensure),
    runFinanceSchemaEnsure(env,'test',ensure)]);
  assert.equal(calls,1);
  assert.equal(financeSchemaEnsureReady(env,'test'),true);
});

await test('verified producer makes an executable persisted queue row',async()=>{
  const {env}=testEnv();
  const row=await queueMarketplacePushSync(env,event('verified-a'));
  assert.equal(row.status,'queued');
  assert.equal(isVerifiedMarketplacePushSyncJob(row),true);
  const pending=await takeMarketplacePushSyncJobs(env);
  assert.equal(pending.length,1);
  assert.equal(pending[0].queue_key,'verified-a');
});

await test('unverified producer is quarantined and cannot be promoted by duplicate',async()=>{
  const {raw,env}=testEnv();
  const first=await queueMarketplacePushSync(env,event('untrusted-a',false));
  assert.equal(first.status,'quarantined');
  assert.equal(isVerifiedMarketplacePushSyncJob(first),false);
  const repeated=await queueMarketplacePushSync(env,event('untrusted-a',true));
  assert.equal(repeated.status,'quarantined');
  assert.equal((await takeMarketplacePushSyncJobs(env)).length,0);
  assert.equal(raw.prepare('SELECT attempts FROM marketplace_push_sync_queue WHERE queue_key=?')
    .get('untrusted-a').attempts,0);
});

await test('payload modification invalidates provenance before dequeue',async()=>{
  const {raw,env}=testEnv();
  await queueMarketplacePushSync(env,event('verified-b'));
  raw.prepare('UPDATE marketplace_push_sync_queue SET payload=? WHERE queue_key=?')
    .run('{"forged":"value"}','verified-b');
  const available=await takeMarketplacePushSyncJobs(env);
  assert.deepEqual(available,[]);
  const updated=raw.prepare('SELECT status,attempts FROM marketplace_push_sync_queue WHERE queue_key=?').get('verified-b');
  assert.equal(updated.status,'quarantined');
  assert.equal(updated.attempts,0);
});

await test('only one atomic claim executes, and attempts count once',async()=>{
  const {raw,env}=testEnv();
  const row=await queueMarketplacePushSync(env,event('verified-c'));
  const claimed=await claimMarketplacePushSyncJob(env,row);
  assert.equal(claimed.status,'processing');
  assert.equal(claimed.attempts,1);
  const second=await claimMarketplacePushSyncJob(env,row);
  assert.equal(second,null);
  assert.equal(raw.prepare('SELECT attempts FROM marketplace_push_sync_queue WHERE queue_key=?')
    .get('verified-c').attempts,1);
});

await test('direct claim rejects forged verified flag with mismatching fingerprint',async()=>{
  const {raw,env}=testEnv();
  await queueMarketplacePushSync(env,event('verified-d'));
  raw.prepare('UPDATE marketplace_push_sync_queue SET provenance=? WHERE queue_key=?')
    .run('shopee_verified:tampered','verified-d');
  assert.equal(await claimMarketplacePushSyncJob(env,{queue_key:'verified-d'}),null);
  assert.equal(raw.prepare('SELECT status FROM marketplace_push_sync_queue WHERE queue_key=?')
    .get('verified-d').status,'quarantined');
});

await test('done is terminal and duplicate event cannot resurrect it',async()=>{
  const {raw,env}=testEnv();
  const row=await queueMarketplacePushSync(env,event('verified-e'));
  await claimMarketplacePushSyncJob(env,row);
  const done=await markMarketplacePushSyncQueue(env,row.queue_key,{status:'done'});
  assert.equal(done.status,'done');
  const repeated=await queueMarketplacePushSync(env,event('verified-e'));
  assert.equal(repeated.status,'done');
  assert.equal((await takeMarketplacePushSyncJobs(env)).length,0);
  assert.equal(raw.prepare('SELECT attempts FROM marketplace_push_sync_queue WHERE queue_key=?')
    .get('verified-e').attempts,1);
});

await test('legacy queued row is quarantined, never erased',async()=>{
  const {raw,env}=testEnv();
  await queueMarketplacePushSync(env,event('fresh-a'));
  raw.prepare('UPDATE marketplace_push_sync_queue SET verified=0,provenance=\'\' WHERE queue_key=?')
    .run('fresh-a');
  const altered=await quarantineUntrustedMarketplacePushSyncJobs(env);
  assert.equal(altered,1);
  assert.equal(raw.prepare('SELECT status FROM marketplace_push_sync_queue WHERE queue_key=?')
    .get('fresh-a').status,'quarantined');
});
process.stdout.write('R13 BUNDLE EXPORT PARITY: '+passed+'/'+passed+' PASS\n');
