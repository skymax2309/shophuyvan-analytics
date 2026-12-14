import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { parseBuildArgs, assertWorkerConfig } from '../../scripts/build-main-api-dry-run.mjs';
import { checkProjectOperations, ROOT } from '../../scripts/check-project-operations.mjs';
import path from 'node:path';
const sha='a4f49e70d9a0711093f9110c03c9f4c6ac783baa';
test('dry-run requires an exact full Git commit and defaults to offline',()=>{
  assert.deepEqual(parseBuildArgs(['--source-sha',sha]),{sourceSha:sha,offline:true});
  assert.deepEqual(parseBuildArgs(['--source-sha',sha,'--online-deps']),{sourceSha:sha,offline:false});
  for(const args of [[],['--source-sha','main'],['--source-sha',sha.slice(0,7)],['--source-sha',sha,'--deploy'],['--source-sha',sha+';whoami']])
    assert.throws(()=>parseBuildArgs(args),/SHV_BUILD_/);
});
test('dry-run accepts actual pinned main-api Worker configuration',()=>{
  const ops=checkProjectOperations();
  const config=fs.readFileSync(path.join(ROOT,'services/app/wrangler.toml'),'utf8');
  assert.doesNotThrow(()=>assertWorkerConfig(config,ops));
});
test('dry-run rejects account, entrypoint and Worker drift',()=>{
  const ops=checkProjectOperations();
  const config=fs.readFileSync(path.join(ROOT,'services/app/wrangler.toml'),'utf8');
  for(const [key,value] of [['account_id','0'.repeat(32)],['name','wrong-worker'],['main','src/other.ts']]) {
    const changed=config.replace(new RegExp('^([ \\t]*'+key+'[ \\t]*=[ \\t]*")[^"\\r\\n]+"','m'), '$1'+value+'"');
    assert.notEqual(changed,config,'fixture must change the actual TOML field: '+key);
    assert.throws(()=>assertWorkerConfig(changed,ops),/COMMITTED_CONFIG_MISMATCH/,key);
  }
});
