import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { listCoreShops, getCoreShopSummary } from '../apps/worker-api/src/core/shared-data/shop-core-data.js';

const root=new URL('../',import.meta.url);
const frontend=await readFile(new URL('apps/fe/js/admin/shops/shop-management-core.js',root),'utf8');
const fixture=[
 {id:'acc-a',platform:'provider_alpha',api_shop_id:'shared-01',shop_name:'same-label',user_name:'user-a'},
 {id:'acc-b',platform:'provider_beta',api_shop_id:'shared-01',shop_name:'same-label',user_name:'user-b'},
 {id:'acc-c',platform:'provider_gamma',api_shop_id:'unique-03',shop_name:'third-label',user_name:'user-c'},
 {id:'acc-d',platform:'provider_future',api_shop_id:'unique-04',shop_name:'new account',user_name:'user-d'}
];
const profiles=[
 {platform:'provider_alpha',shop_id:'shared-01',shop_display_name:'Alpha Account',shop_profile_source:'API',shop_name_source:'config',source:'API',confidence:'confirmed',region:'VN',status:'ok',updated_at:'2026-10-20'},
 {platform:'provider_beta',shop_id:'shared-01',shop_display_name:'Beta Account',shop_profile_source:'API',shop_name_source:'config',source:'API',confidence:'confirmed',region:'VN',status:'ok',updated_at:'2026-10-20'}
];
const statements=[];
const db={
 prepare(sql){
   const record={sql,args:[]};
   statements.push(record);
   const command={
     bind(...args){record.args=args;return command;},
     async all(){
       if(/\bFROM shops\b/.test(sql)){
         assert.match(sql,/WHERE TRIM\(COALESCE\(platform, ''\)\) <> ''/);
         return {results:fixture.map(x=>({...x}))};
       }
       if(/\bFROM shop_core_profiles\b/.test(sql)){
         const platform=String(record.args[0]);
         return {results:profiles.filter(p=>p.platform===platform&&record.args.slice(1).includes(p.shop_id)).map(p=>({...p}))};
       }
       throw Error('Unexpected D1 all query: '+sql.slice(0,90));
     },
     async first(){
       if(/\bFROM app_config\b/.test(sql))return null;
       throw Error('Unexpected D1 first query: '+sql.slice(0,90));
     },
     async run(){
       if(/\bCREATE TABLE IF NOT EXISTS shop_core_profiles\b|\bCREATE INDEX IF NOT EXISTS idx_shop_core_profiles_platform_name\b/.test(sql))return {success:true};
       throw Error('Unexpected D1 mutation in read test: '+sql.slice(0,90));
     }
   };
   return command;
 }
};
const env={DB:db};
const rows=await listCoreShops(env,{limit:500});
assert.equal(rows.length,4,'All four provider accounts must be discoverable, not only known three');
assert.deepEqual([...new Set(rows.map(r=>r.platform))],fixture.map(f=>f.platform));
assert.equal(rows.find(r=>r.platform==='provider_alpha').shop_display_name,'Alpha Account');
assert.equal(rows.find(r=>r.platform==='provider_beta').shop_display_name,'Beta Account');
assert.equal(rows.find(r=>r.platform==='provider_future').api_capability,'manual_reference','Unknown provider must not pretend adapter supports API');
assert.ok(statements.filter(x=>/\bFROM shop_core_profiles\b/.test(x.sql)).length===4,'Profile lookup must preserve provider boundary');
assert.equal(await getCoreShopSummary(env,'shared-01',{}),null,'Unknown provider may not silently select a shop');
const scoped=await getCoreShopSummary(env,'shared-01',{platform:'provider_beta'});
assert.equal(scoped.platform,'provider_beta');
assert.equal(scoped.shop_display_name,'Beta Account');
assert.equal(rows[0].shop_id,'shared-01');
assert.equal(rows[1].shop_id,'shared-01');
assert.notEqual(rows[0].platform,rows[1].platform,'Same account id in different provider must remain distinct');
let fetches=[];
const browser={location:{origin:'https://mock.local'},SHV_API:'https://mock.local'};
const context={window:browser,fetch:async (url)=>{
 fetches.push(url);
 return {ok:true,json:async ()=>({ok:true,shops:fixture.map((f,i)=>({...f,platform_label:i===0?'Sàn thử nghiệm A':null}))})};
}};
vm.runInNewContext(frontend,context);
const returned=await browser.ShopManagement.api.getShops();
assert.equal(returned.length,4);
assert.equal(fetches.length,1,'Frontend must fetch one dynamic shop collection');
assert.equal(fetches[0],'https://mock.local/api/core/shops?limit=500');
assert.deepEqual(Array.from(browser.ShopManagement.platforms),fixture.map(x=>x.platform));
assert.equal(browser.ShopManagement.format.platformLabel('provider_alpha'),'Sàn thử nghiệm A');
assert.equal(browser.ShopManagement.format.platformLabel('provider_future'),'provider_future');
assert.equal(browser.ShopManagement.format.shopName({configured_alias:'Tên mới'}),'Tên mới');
const bulkSource=await readFile(new URL('apps/fe/js/admin/shops/shop-management-bulk-price.js',root),'utf8');
const slot={innerHTML:'',querySelector:()=>null};
context.document={addEventListener(){},getElementById(id){return id==='shop-management-slot'?slot:null}};
vm.runInNewContext(bulkSource,context);
browser.ShopManagement.BulkPrice.mount('provider_future');
await new Promise(resolve=>setTimeout(resolve,0));
assert.ok(slot.innerHTML.includes('value="provider_future"'),'Bulk price must show newly added provider');
assert.ok(slot.innerHTML.includes('value="provider_beta"'),'Bulk price must keep other configured provider');
assert.ok(!slot.innerHTML.includes('value="shopee"'),'Bulk price may not invent a fixed provider');
console.log('PASS dynamic shop UI and bulk-price provider selection: 4 providers; no fixed platform choices');