import assert from 'node:assert/strict';
import {handleWebsitePublicationAdmin} from '../apps/worker-api/src/routes/site/website-publication.js';
const settings=new Map(),changes=[];let ddlCalls=0;
const shops=[{id:'acct_100',platform:'seller_network_a',api_shop_id:'source100',shop_name:'Market Display',user_name:'old-source-key'}];
const env={DB:{
 prepare(sql){
  let args=[];
  const stmt={bind(...values){args=values;return stmt;},
   async all(){
    if(sql.includes('FROM website_product_source_links link'))return {results:[{provider_id:'seller_network_a',listing_shop_key:'old-source-key',linked_products:67}]};
    if(sql.includes('FROM marketplace_product_knowledge') && sql.includes('GROUP BY LOWER(platform)'))return {results:[{provider_id:'seller_network_a',listing_shop_key:'old-source-key',imported_products:120}]};
    if(sql.includes('FROM shops ORDER BY'))return {results:shops};
    if(sql.includes('FROM marketplace_product_knowledge'))return {results:[{shop_id:'source100'}]};
    throw Error('Unexpected DB all: '+sql);
   },
   async first(){
    if(sql.includes('FROM website_publication_settings'))return settings.has(args[0])?{value:settings.get(args[0])}:null;
    if(sql.includes('FROM shops'))return shops.find(r=>r.id===args[0])||null;
    if(sql.includes('FROM marketplace_product_knowledge'))return {known_count:1,mismatched_count:0};
    if(sql.includes('sqlite_master'))return {name:'marketplace_product_knowledge'};
    throw Error('Unexpected DB read: '+sql);
   },
   async run(){
    if(!/CREATE |ALTER |DROP |INSERT OR IGNORE INTO website_publication_settings/.test(sql))throw Error('Unexpected DB DDL:'+sql);
    ddlCalls++;
    return {success:true};
   }};
   stmt.applyWrite=()=>{
    if(!sql.includes('INSERT INTO website_publication_settings'))throw Error('Unexpected write: '+sql);
    settings.set(args[0],args[1]);changes.push(args[0]);
   };
   return stmt;
 },
 async batch(statements){statements.forEach(s=>s.applyWrite());return statements.map(()=>({success:true}));}
}};
const auth=async(_req,_env)=>({permissions:['site_content.read','site_content.write'],username:'site-operator'});
const denied=async()=>({permissions:['site_content.read'],username:'site-reader'});
const call=(method,path,body,permissions=auth)=>handleWebsitePublicationAdmin(
 new Request('https://example.invalid'+path,{method,headers:{'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})}),
 env,{},permissions);
let r=await call('GET','/api/site-admin/website-products/source-config');
assert.equal(r.status,200);assert.deepEqual((await r.json()).configured,false);
r=await call('GET','/api/site-admin/website-products/source-options',null,async()=>null);
assert.equal(r.status,401,'Unauthenticated users cannot enumerate sales accounts');
r=await call('GET','/api/site-admin/website-products/source-options');
assert.equal(r.status,200);
const available=await r.json();
assert.equal(available.options.length,1);
assert.equal(available.options[0].account_id,'acct_100');
assert.equal(available.options[0].provider_id,'seller_network_a');
assert.equal(changes.length,0,'Reading source choices must not modify settings');
assert.equal(ddlCalls,0,'GET source-options must never invoke schema or DDL writes');
r=await call('PUT','/api/site-admin/website-products/source-config',{
 channel_id:'site_hcm_1',provider_id:'seller_network_a',account_id:'acct_100',listing_shop_key:'old-source-key'
},denied);
assert.equal(r.status,403);assert.equal(changes.length,0);
r=await call('PUT','/api/site-admin/website-products/source-config',{
 channel_id:'site_hcm_1',provider_id:'seller_network_b',account_id:'acct_100',listing_shop_key:'old-source-key'
});
assert.equal(r.status,400);assert.equal(changes.length,0);
r=await call('PUT','/api/site-admin/website-products/source-config',{
 channel_id:'site_hcm_1',provider_id:'seller_network_a',account_id:'acct_100',listing_shop_key:'old-source-key'
});
assert.equal(r.status,200);
assert.equal((await r.json()).source.account_id,'acct_100');
assert.equal(changes.length,2,'Only active-channel and binding settings may be modified');
r=await call('GET','/api/site-admin/website-products/source-config');
assert.equal(r.status,200);
let data=await r.json();
assert.equal(data.configured,true);
assert.equal(data.source.provider_id,'seller_network_a');
assert.equal(data.source.channel_id,'site_hcm_1');
assert.equal(data.source.listing_shop_key,'old-source-key');
r=await call('GET','/api/site-admin/website-products/sources?shop=another');
assert.equal(r.status,400,'A different source shop must fail instead of enumerating other accounts');
data=await r.json();
assert.equal(data.error,'WEBSITE_SOURCE_SCOPE_MISMATCH');
console.log('PASS website source-config API permission, provider-account ID, no product writes, source scope mismatch blocked');