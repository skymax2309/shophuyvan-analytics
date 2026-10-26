import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';

const source = await readFile(new URL('../apps/fe/js/admin/shops/shop-management-sync-settings.js',import.meta.url),'utf8');
let html = '';
const host = {
  get innerHTML(){ return html; },
  set innerHTML(value){ html=String(value); },
  replaceChildren(){ html=''; },
  querySelector(){ return null; }
};
const handlers={};
const document={
  getElementById(id){ return id==='shop-sync-settings-root' ? host : null; },
  createElement(){ return host; },
  body:{ append(){} },
  addEventListener(type,fn){ handlers[type]=fn; }
};
const writes=[];
const messages=[];
let reads=0;
const configs=[
  {platform:'shopee',shop_name:'alpha-shop',api_partner_id:'1001',api_redirect_url:'https://app.example.invalid/callback',has_partner_key:true},
  {platform:'shopee',shop_name:'beta-shop',api_partner_id:'2002',api_redirect_url:'https://app.example.invalid/callback',has_partner_key:true}
];
const manager={
  format:{
    escapeHtml:value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#039;'}[c])),
    shopName:s=>s.shop_name,
    platformLabel:p=>p.toUpperCase(),
    shopStatus:()=> 'Có API'
  },
  notify:m=>messages.push(String(m)),
  api:{
    async getShopeeAppConfigs(){reads++;return configs.map(c=>({...c}));},
    async saveShopeeAppConfig(v){writes.push({...v});},
    async saveShopSyncSettings(){return {message:'Đã lưu'};}
  }
};
let role='admin';
const context={window:{ShopManagement:manager,location:{origin:'https://shop.example.invalid'},SHV_AUTH:{getStoredUser:()=>({role})}},document,URL};
vm.runInNewContext(source,context,{filename:'shop-management-sync-settings.js'});
const shop=(name,platform='shopee')=>({
  platform,shop_name:name,shop_id:name,api_capability:'official_api',connect_url:'https://shop.example.invalid/auth',
  sync_settings:{order:{enabled:true,available:true,configured:false},inventory:{enabled:false,available:true,configured:false}}
});
const flush=async()=>{await new Promise(setImmediate); await new Promise(setImmediate);};
const input=(field,value)=>handlers.input({target:{dataset:{smApiField:field},value}});
const click=(action,extra={})=>handlers.click({target:{closest:()=>({dataset:{smSyncAction:action,...extra}})}});
manager.SyncSettings.open(shop('alpha-shop'));
await flush();
assert.match(html,/Cấu hình shop/);
assert.match(html,/Live Partner Key mới/);
assert.match(html,/value='1001'/);
assert.doesNotMatch(html,/stored-secret|secret-key-value/);
assert.match(html,/type='password'/);
assert.equal(reads,1);
input('partnerKey','SYNTHETIC_ONLY_KEY');
input('resetOn','2026-10-01');
click('save-api');
await flush();
assert.equal(writes.length,1);
assert.equal(writes[0].shopName,'alpha-shop');
assert.equal(writes[0].partnerId,'1001');
assert.equal(writes[0].partnerKey,'SYNTHETIC_ONLY_KEY');
assert.equal(writes[0].resetOn,'2026-10-01');
assert.doesNotMatch(html,/SYNTHETIC_ONLY_KEY/,'secret must not echo into DOM');
manager.SyncSettings.open(shop('beta-shop'));
await flush();
assert.match(html,/value='2002'/);
assert.equal(writes.length,1,'opening another shop must never save');
input('partnerId','3003');
click('save-api');
await flush();
assert.equal(writes.length,1,'changing Partner ID without new key must not write');
assert.match(html,/Đổi Partner ID phải nhập Partner Key mới/);
input('partnerKey','SYNTHETIC_BETA_KEY');
click('save-api');
await flush();
assert.equal(writes.length,2);
assert.equal(writes[1].shopName,'beta-shop');
assert.equal(writes[1].partnerId,'3003');
assert.ok(messages.length>0);
manager.SyncSettings.open(shop('manual-shop','tiktok'));
await flush();
assert.match(html,/Thông tin|Đồng bộ/);
assert.equal(writes.length,2);
assert.equal(reads,4,'non-Shopee shop does not load Shopee key configs');
role='manager';
manager.SyncSettings.open(shop('alpha-shop'));
await flush();
assert.match(html,/Chỉ tài khoản Admin được thay đổi Partner ID và Partner Key/);
assert.match(html,/data-sm-sync-action='save-api' disabled/);
assert.match(html,/data-sm-api-field='partnerKey'[^>]+disabled/);
input('partnerKey','SYNTHETIC_MANAGER_FORBIDDEN');
click('save-api');
await flush();
assert.equal(writes.length,2,'Manager must not submit API credential changes even if handler invoked');

process.stdout.write('CP033 per-shop API isolation, save guard, redaction and non-Shopee: PASS' + '\n');