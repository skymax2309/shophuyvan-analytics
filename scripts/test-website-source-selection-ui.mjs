import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const dir=new URL('../apps/fe/js/admin/website-publication/',import.meta.url);
const listeners={};
const ids=new Map();
const mk=id=>({
 id,innerHTML:'',textContent:'',hidden:false,disabled:false,dataset:{},
 classList:{add(){},remove(){}},setAttribute(){},
 get value(){return this._value||''},set value(v){this._value=String(v)}
});
for(const id of ['websitePublicationDrawer','websitePublicationBody','websitePublicationTitle',
 'websitePublicationState','websitePublicationNotice','websitePublicationSave','websiteSourceAccountSelect'])ids.set(id,mk(id));
const document={
 body:mk('body'),
 getElementById:id=>ids.get(id)||null,
 addEventListener:(kind,fn)=>(listeners[kind]??=[]).push(fn),
 createElement:()=>mk('anonymous')
};
let saved=[],setupComplete=false,bootstrapAttempt=0;
const api={
 async sourceConfig(){return {ok:true,configured:setupComplete}},
 async sourceOptions(){return {ok:true,unresolved_source_groups:0,
  options:[{provider_id:'provider_future',account_id:'18',listing_shop_key:'import_key',account_label:'Tài khoản mẫu',linked_products:27,can_configure:true},
  {provider_id:'provider_other',account_id:'19',listing_shop_key:'other-import',account_label:'Tài khoản khác',linked_products:0,can_configure:false}]}},
 async saveSourceConfig(body){saved.push(body);setupComplete=true;return {ok:true,source:{...body,channel_id:'site_generated'}}},
 async bootstrap(){bootstrapAttempt++;throw Error('SOURCE_SETUP_TEST_STOPS_BEFORE_PRODUCT_WRITES')}
};
const window={WebsitePublicationApi:api,allSkus:[],showToast(){throw Error('No production toast expected')}};
const context=vm.createContext({window,document,console,URL,setTimeout,clearTimeout});
vm.runInContext(fs.readFileSync(new URL('drawer.js',dir),'utf8'),context);
vm.runInContext(fs.readFileSync(new URL('main.js',dir),'utf8'),context);
await window.openWebsitePublication('sku_any');
assert.match(ids.get('websitePublicationBody').innerHTML,/websiteSourceAccountSelect/);
assert.match(ids.get('websitePublicationBody').innerHTML,/Tài khoản mẫu/);
assert.match(ids.get('websitePublicationBody').innerHTML,/provider_future/);
assert.doesNotMatch(ids.get('websitePublicationBody').innerHTML,/chihuy1984|Shopee/);
assert.equal(saved.length,0,'Loading options may not write config');
assert.match(ids.get('websitePublicationBody').innerHTML,/option value="1" disabled/,'Conflicting source must be unavailable to select');
ids.get('websiteSourceAccountSelect').value='1';
const event={target:{closest(){return {dataset:{action:'website-source-config-confirm'}};}}};
listeners.click[0](event);
await new Promise(resolve=>setTimeout(resolve,10));
assert.equal(saved.length,0,'Conflicting source must be blocked before API PUT');
ids.get('websiteSourceAccountSelect').value='0';
listeners.click[0](event);
await new Promise(resolve=>setTimeout(resolve,30));
assert.equal(saved.length,1);
assert.equal(saved[0].provider_id,'provider_future');
assert.equal(saved[0].account_id,'18');
assert.equal(saved[0].listing_shop_key,'import_key');
assert.deepEqual(Object.keys(saved[0]).sort(),['account_id','listing_shop_key','provider_id'].sort(),
 'Frontend must not hardcode provider, shop name, domain or channel ID');
assert.equal(bootstrapAttempt,1,'Only after explicit source confirm may later bootstrap be attempted');
console.log('PASS CP098 source selection UI: load dynamic options, no automatic DB write, operator confirmation, exact account ID and provider used');