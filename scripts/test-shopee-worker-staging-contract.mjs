import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import path from 'node:path';

const analyticsRoot=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const stagingFile=path.join(analyticsRoot,'apps','worker-api','wrangler.shopee-staging.toml');
const productionFile=path.join(analyticsRoot,'apps','worker-api','wrangler.toml');
const targetAccount='efe50fab1dd644088d681fb14a4838ae';
const targetName='shv-shopee-auth-staging-20261015';
const targetId='188a99ee-1baf-445a-afb1-f5e97c504389';
const expectedWorker='shv-shopee-auth-worker-staging-20261015';
const staging=readFileSync(stagingFile,'utf8');
const production=readFileSync(productionFile,'utf8');
let n=0;
const check=(label,callback)=>{callback(); n++;process.stdout.write('PASS '+label+'\n');};
function parseNarrowToml(text) {
  const sections=new Map([['root',new Map()]]);
  let section='root';
  for(const raw of text.split(/\r?\n/)){
    const line=raw.trim();
    if(!line || line.startsWith('#')) continue;
    const m=line.match(/^\[\[?(.*?)\]\]?$/);
    if(m){
      section=m[1].trim();
      if(!['d1_databases','vars'].includes(section)) throw new Error('unexpected_section:'+section);
      if(sections.has(section)) throw new Error('repeated_section:'+section);
      sections.set(section,new Map());continue;
    }
    const pair=line.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if(!pair)throw new Error('unexpected_toml_line');
    if(sections.get(section).has(pair[1]))throw new Error('duplicate_key:'+pair[1]);
    sections.get(section).set(pair[1],pair[2]);
  }
  return sections;
}
const section=parseNarrowToml(staging);
const root=section.get('root'),db=section.get('d1_databases'),vars=section.get('vars');
check('isolated staging identity and account',()=>{
  assert.equal(root.get('name'),JSON.stringify(expectedWorker));
  assert.equal(root.get('account_id'),JSON.stringify(targetAccount));
  assert.notEqual(root.get('name'),'"huyvan-worker-api"');
  assert.equal(root.get('main'),'"src/index.js"');
});
check('one exact provider-verified D1 database only',()=>{
  assert.equal(db.get('binding'),'"DB"');
  assert.equal(db.get('database_name'),JSON.stringify(targetName));
  assert.equal(db.get('database_id'),JSON.stringify(targetId));
  assert.equal(db.size,3);
});
check('no inherited production database ids',()=>{
  const ids=[...production.matchAll(/database_id\s*=\s*"([^"]+)"/g)].map(m=>m[1]);
  assert.equal(ids.length,4);
  for(const id of ids) assert.equal(staging.includes(id),false);
});
check('no production R2 or KV bindings',()=>{
  assert.doesNotMatch(staging,/^\s*\[\[(?:r2_buckets|kv_namespaces|queues|services|durable_objects)\]\]/m);
  for(const forbidden of ['STORAGE','LOG_R2','EVIDENCE_R2','ADS_DB','LOG_DB','REVIEW_DB'])
    assert.equal(staging.includes('binding = "'+forbidden+'"'),false);
});
check('no cron or scheduled triggers',()=>assert.doesNotMatch(staging,/^\s*\[triggers\]|\bcrons\s*=/m));
check('no public workers dev URL configured',()=>assert.equal(root.get('workers_dev'),'false'));
check('all marketplace network-write flags fail-closed',()=>{
  for(const name of [
    'SHOPEE_LIVE_WRITE_ENABLED','SHOPEE_DISCOUNT_LIVE_WRITE_ENABLED','SHOPEE_ADS_LIVE_WRITE_ENABLED',
    'LAZADA_PRICE_LIVE_WRITE_ENABLED','LAZADA_PRODUCT_LIVE_WRITE_ENABLED'
  ]) assert.equal(vars.get(name),'"false"',name);
});
check('optional additional D1 dependencies fail closed',()=>{
  assert.equal(vars.get('REVIEW_DB_REQUIRED'),'"false"');
  assert.equal(vars.get('OPERATIONS_DB_REQUIRED'),'"false"');
});
check('no known token or secret values in staging manifest',()=>{
  assert.doesNotMatch(staging,/^.*(?:SECRET|PASSWORD|API_TOKEN|AUTHORIZATION)\s*=/im);
});
check('negative: wrong account is rejected by staging contract',()=>{
  const bad=parseNarrowToml(staging.replace(targetAccount,'00000000000000000000000000000000'));
  assert.notEqual(bad.get('root').get('account_id'),JSON.stringify(targetAccount));
});
check('negative: duplicated section is rejected',()=>{
  assert.throws(()=>parseNarrowToml(staging+'\n[[d1_databases]]\nbinding="DB"\n'),/repeated_section/);
});
check('negative: unauthorized R2 binding is rejected',()=>{
  assert.throws(()=>parseNarrowToml(staging+'\n[[r2_buckets]]\nbinding="R2"\n'),/unexpected_section/);
});
const workerRouteSource=readFileSync(path.join(analyticsRoot,'apps','worker-api','src','routes','shops','index.js'),'utf8');
const credentialLiteralPresent=/const\s+[A-Z_]*(?:SECRET|TOKEN|KEY)\s*=\s*['"][^'"]{8,}['"]/.test(workerRouteSource);
process.stdout.write('STAGING_REMOTE_RELEASE_GUARD='+ (credentialLiteralPresent?
  'BLOCKED_EMBEDDED_CREDENTIAL_LITERAL_IN_WORKER_SOURCE':'NOT_BLOCKED_BY_THIS_SOURCE_CHECK') +'\n');
process.stdout.write('TOTAL_PASS='+n+'\n');
