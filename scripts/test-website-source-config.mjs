import assert from 'node:assert/strict';
import { normalizeWebsiteSourceBinding,resolveWebsiteSource,configureWebsiteSource,readWebsiteSourceConfiguration }
from '../apps/worker-api/src/core/products/website-publication/website-source-config.js';
function envFor(accounts,known=[],linked=[]) {
 const settings=new Map(),ops=[];
 const env={DB:{prepare(sql){
  let args=[];
  const q={bind(...values){args=values;return q;},
   async all(){
    if(sql.includes('FROM website_product_source_links link'))return {results:linked};
    throw Error('Unexpected SQL all: '+sql.slice(0,80));
   },
   async first(){
    if(sql.includes('website_publication_settings'))return settings.has(args[0])?{value:settings.get(args[0])}:null;
    if(sql.includes('FROM shops'))return accounts.find(a=>a.id===args[0])||null;
    if(sql.includes('marketplace_product_knowledge')){const rows=known.filter(x=>x.platform===args[2]&&x.shop===args[3]);return {known_count:rows.length,mismatched_count:rows.filter(x=>![args[0],args[1]].includes(x.shop_id)).length};}
    throw Error('Unexpected SQL read: '+sql.slice(0,80));
   },
   async run(){throw Error('Unplanned individual write');}
  };
  q.runWrite=()=>{assert.ok(sql.includes('website_publication_settings'));settings.set(args[0],args[1]);ops.push(args[0]);};
  return q;
 },async batch(stmts){for(const q of stmts)q.runWrite();return stmts.map(()=>({success:true}));}}};
 return {env,settings,ops};
}
const accounts=[
 {id:'acc_1',platform:'provider_one',api_shop_id:'remote_1',shop_name:'Original Display',user_name:'legacy-import'},
 {id:'acc_2',platform:'provider_two',api_shop_id:'remote_2',shop_name:'Other Shop',user_name:'other-import'}
];
const a=envFor(accounts,[{shop:'legacy-import',platform:'provider_one',shop_id:'remote_1'}]);
assert.deepEqual(await readWebsiteSourceConfiguration(a.env),{configured:false});
await assert.rejects(()=>resolveWebsiteSource(a.env),/WEBSITE_SOURCE_CONFIGURATION_REQUIRED/);
const source={channel_id:'web_1',provider_id:'provider_one',account_id:'acc_1',listing_shop_key:'legacy-import'};
await configureWebsiteSource(a.env,source,{username:'operator'});
assert.equal(a.ops.length,2);
assert.equal((await resolveWebsiteSource(a.env)).account_id,'acc_1');
await assert.rejects(()=>resolveWebsiteSource(a.env,{shop:'other-import'}),/WEBSITE_SOURCE_SCOPE_MISMATCH/);
await assert.rejects(()=>resolveWebsiteSource(a.env,{provider_id:'provider_two'}),/WEBSITE_SOURCE_SCOPE_MISMATCH/);
assert.equal((await readWebsiteSourceConfiguration(a.env)).configured,true);
const b=envFor(accounts,[{shop:'other-import',platform:'provider_two',shop_id:'remote_2'}]);
await configureWebsiteSource(b.env,{channel_id:'another_website',provider_id:'provider_two',account_id:'acc_2',listing_shop_key:'other-import'});
assert.equal((await resolveWebsiteSource(b.env)).channel_id,'another_website');
assert.notEqual((await resolveWebsiteSource(a.env)).account_id,(await resolveWebsiteSource(b.env)).account_id);
await assert.rejects(()=>configureWebsiteSource(a.env,{...source,account_id:'acc_2'}),/WEBSITE_SOURCE_ACCOUNT_MISMATCH/);
const unmatched=envFor(accounts,[{shop:'legacy-import',platform:'provider_one',shop_id:'another_shop'}]);
await assert.rejects(()=>configureWebsiteSource(unmatched.env,source),/WEBSITE_SOURCE_ACCOUNT_MISMATCH/);
accounts[0].shop_name='Renamed Display';
assert.equal((await resolveWebsiteSource(a.env)).listing_shop_key,'legacy-import','Display name must not change source account identity');
const mixed=envFor(accounts,[
 {shop:'legacy-import',platform:'provider_one',shop_id:'remote_1'},
 {shop:'legacy-import',platform:'provider_one',shop_id:'unrelated-identity'}
]);
await assert.rejects(()=>configureWebsiteSource(mixed.env,source),/WEBSITE_SOURCE_ACCOUNT_MISMATCH/,'Mixed identities under one legacy import key must fail');
const legacy=envFor(accounts,[{shop:'legacy-import',platform:'provider_one',shop_id:'remote_1'}],[
 {provider_id:'provider_one',listing_shop_key:'legacy-import',linked_products:67}
]);
await configureWebsiteSource(legacy.env,source);
const beforeSwitch=legacy.ops.length;
await assert.rejects(()=>configureWebsiteSource(legacy.env,
 {channel_id:'web_1',provider_id:'provider_two',account_id:'acc_2',listing_shop_key:'other-import'}
),/WEBSITE_SOURCE_EXISTING_LINKS_CONFLICT/);
assert.equal(legacy.ops.length,beforeSwitch,'Switching source must not update settings when linked website products use another account');
assert.throws(()=>normalizeWebsiteSourceBinding({...source,account_id:''}),/WEBSITE_SOURCE_CONFIGURATION_INVALID/);
assert.equal(a.settings.size,2,'No product profile/source link rewrites in configure');
console.log('PASS website channel source binding: 2 sites, 2 provider accounts, stable identities, aliases, fail-closed, no product mutations');