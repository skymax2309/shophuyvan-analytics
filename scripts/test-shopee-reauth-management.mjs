import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const code=await readFile(new URL('../apps/fe/js/admin/shops/shop-management-listing.js',import.meta.url),'utf8');
const anchor='  management.Listing = { mount, refresh };';
assert.ok(code.includes(anchor),'Management Listing module changed');
const exposed=code.replace(anchor,'  management.__testConfigurationCell = configurationCell;\n'+anchor);
const management={
  api:{},
  platforms:['shopee','lazada','tiktok'],
  format:{
    text:(value,fallback='')=>String(value||fallback),
    escapeHtml:value=>String(value??'').replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c])),
    shopName:row=>row.shop_name||row.user_name||'',
    count:n=>String(n),
    platformLabel:v=>v
  }
};
const listeners=[];
const ctx={
  window:{ShopManagement:management},
  document:{addEventListener:(type,fn)=>listeners.push(type)},
  URLSearchParams,encodeURIComponent
};
vm.runInNewContext(exposed,ctx,{filename:'shop-management-listing.js'});
const cell=management.__testConfigurationCell;
assert.equal(typeof cell,'function');
const shopee={
  api_capability:'await_api_auth',platform:'shopee',shop_name:'GIA DỤNG HUY VÂN',
  connect_url:'https://example.invalid/api/auth/shopee/url?shop=GIA%20D%E1%BB%A4NG%20HUY%20V%C3%82N',
  connection_label:'Kết nối API'
};
const withKey=cell(shopee);
assert.match(withKey,/Cấu hình/);
assert.match(withKey,/data-sm-action="open-sync-settings"/);
assert.match(withKey,/data-shop-id/);
assert.ok(!withKey.includes('partner_key='));
assert.ok(!withKey.includes('oms-dashboard.html'));
const noKey=cell({...shopee,connect_url:''});
assert.match(noKey,/data-sm-action="open-sync-settings"/);
const lazada=cell({...shopee,platform:'lazada',shop_name:'Lazada demo'});
assert.match(lazada,/Cấu hình/);
assert.ok(!lazada.includes('Partner Key'));
const connected=cell({...shopee,api_capability:'official_api'});
assert.match(connected,/data-sm-action="open-sync-settings"/);
process.stdout.write('Shop Management unified shop settings contract: PASS 4 scenarios\n');
