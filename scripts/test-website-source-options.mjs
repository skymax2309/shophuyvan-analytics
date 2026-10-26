import assert from 'node:assert/strict';
import {listWebsiteSourceOptions,configureWebsiteSource,readWebsiteSourceConfiguration} from
 '../apps/worker-api/src/core/products/website-publication/website-source-config.js';

const sourceGroups=[
 {provider_id:'provider_alpha',listing_shop_key:'old-alpha',linked_products:67}
];
const accounts=[
 {id:3,platform:'provider_alpha',api_shop_id:'remote-alpha',shop_name:'Changed Display Name',user_name:'other-alias'},
 {id:4,platform:'provider_beta',api_shop_id:'remote-beta',shop_name:'Beta',user_name:'historical-beta'},
 {id:5,platform:'provider_gamma',api_shop_id:'remote-gamma',shop_name:'Gamma',user_name:'new-gamma'}
];
const data={
 'provider_alpha:old-alpha':['remote-alpha'],
 'provider_beta:historical-beta':['remote-beta'],
 'provider_gamma:new-gamma':['remote-gamma']
};
const config=new Map();
const writes=[];
const db={
 prepare(sql) {
  let args=[];
  const stmt={bind(...v){args=v;return stmt;},
   async all(){
    if(sql.includes('FROM website_product_source_links link'))return {results:sourceGroups.map(x=>({...x}))};
    if(sql.includes('FROM marketplace_product_knowledge') && sql.includes('GROUP BY LOWER(platform)'))return {results:[...sourceGroups.map(x=>({provider_id:x.provider_id,listing_shop_key:x.listing_shop_key,imported_products:110})),{provider_id:'provider_beta',listing_shop_key:'historical-beta',imported_products:80},{provider_id:'provider_gamma',listing_shop_key:'new-gamma',imported_products:35}]};
    if(sql.includes('FROM shops ORDER BY'))return {results:accounts};
    if(sql.includes('FROM marketplace_product_knowledge'))return {results:(data[args[0]+':'+args[1]]||[]).map(shop_id=>({shop_id}))};
    throw Error('Unexpected SQL SELECT ALL:'+sql);
   },
   async first(){
    if(sql.includes('website_publication_settings'))return config.has(args[0])?{value:config.get(args[0])}:null;
    if(sql.includes('FROM shops WHERE id'))return accounts.find(x=>String(x.id)===String(args[0]))||null;
    if(sql.includes('FROM marketplace_product_knowledge')) {
      const ids=data[args[2]+':'+args[3]]||[];
      return {known_count:ids.length,mismatched_count:ids.filter(x=>![args[0],args[1]].includes(x)).length};
    }
    throw Error('Unexpected SQL SELECT ONE:'+sql);
   },
   apply(){writes.push(args[0]);config.set(args[0],args[1]);}
  };
  return stmt;
 },
 async batch(stmts){stmts.forEach(q=>q.apply());return stmts.map(()=>({success:true}));}
};
const env={DB:db};
let options=await listWebsiteSourceOptions(env);
assert.equal(options.options.length,3);
assert.ok(options.options.some(x=>x.provider_id==='provider_gamma'&&x.linked_products===0),'Shop with imported products but no website links must be available');
assert.equal(options.unresolved_source_groups,0);
assert.equal(options.options[0].account_id,'3');
assert.equal(options.options[0].account_label,'Changed Display Name');
assert.equal(options.options[0].listing_shop_key,'old-alpha');
assert.equal(options.options[0].linked_products,67);
assert.equal(writes.length,0,'Read options cannot mutate the database');
assert.equal(options.options[1].imported_products,80);
assert.equal(options.options[0].can_configure,true);
assert.equal(options.options[1].can_configure,false,'Existing linked website source prevents unrelated account selection');
assert.equal(options.options[2].can_configure,false,'New unlinked shop cannot replace linked website source automatically');
data['provider_alpha:old-alpha']=['remote-alpha','wrong-account'];
options=await listWebsiteSourceOptions(env);
assert.equal(options.options.length,2);
assert.equal(options.unresolved_source_groups,1,'Mixed imported shop ids must not be selectable');
await assert.rejects(()=>configureWebsiteSource(env,{
 provider_id:'provider_alpha',account_id:'3',listing_shop_key:'old-alpha'
}),/WEBSITE_SOURCE_ACCOUNT_MISMATCH/);
assert.equal(writes.length,0);
data['provider_alpha:old-alpha']=['remote-alpha'];
const selected=await configureWebsiteSource(env,{
 provider_id:'provider_alpha',account_id:'3',listing_shop_key:'old-alpha'
},{username:'operator'});
assert.match(selected.source.channel_id,/^site_[a-f0-9]{32}$/);
assert.deepEqual(writes.sort(),['active_website_channel_id','source_binding:'+selected.source.channel_id].sort());
assert.equal((await readWebsiteSourceConfiguration(env)).source.account_id,'3');
const next=await configureWebsiteSource(env,{
 provider_id:'provider_alpha',account_id:'3',listing_shop_key:'old-alpha'
});
assert.equal(next.source.channel_id,selected.source.channel_id,'Existing site channel ID must be reused, not hardcoded/regenerated');
console.log('PASS CP098 dynamic source options: 3 providers including new unlinked shop, stable site ID, mixed imported identities rejected');