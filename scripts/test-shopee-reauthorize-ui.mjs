import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const actions = await readFile(new URL('../apps/fe/js/admin/shops/shop-api-actions.js', import.meta.url), 'utf8');
const render = await readFile(new URL('../apps/fe/js/admin/shops/shop-status-render.js', import.meta.url), 'utf8');
const start = actions.indexOf('window.connectShopApi = async function(shopId) {');
const finish = actions.indexOf('window.connectShopeeVideoApi = function(shopId) {',start);
assert.ok(start > -1 && finish > start, 'Connect API handler must remain present');
const connectFunction = actions.slice(start,finish);
const base = { id: 4, shop_name: 'GIA DỤNG HUY VÂN', platform: 'shopee', api_partner_id: '2032989',
  has_partner_key: true, has_refresh_token: false, api_shop_id: '12345' };
const cases = [];
function contextFor(shop, fetchImpl = async () => { throw new Error('Unexpected network'); }) {
  const result = { redirects:[], opened:[], notices:[], apiRequests:[], reloads:0 };
  const window = {
    location: {
      set href(value) { result.redirects.push(value); },
      get href() { return result.redirects.at(-1); }
    },
    openApiDashboard(id,section) { result.opened.push({id,section}); }
  };
  const ctx = {
    window, API: 'https://example.invalid', getCachedShop() { return shop; },
    truthyApiFlag(x) { return x === true || x === 1 || x === '1'; },
    parseApiDate(value) { return value ? new Date(value) : null; },
    notifyShopApi(msg,error) { result.notices.push({msg,error}); },
    async loadShopWarehouses() { result.reloads++; },
    fetch: async (url, options) => { result.apiRequests.push({url,options}); return fetchImpl(url,options); },
    Date, JSON, encodeURIComponent
  };
  vm.runInNewContext(connectFunction,ctx,{filename:'shop-api-actions.extract.js'});
  return { result, click:id=>window.connectShopApi(id) };
}
{
  const t=contextFor({...base,has_partner_key:false});
  await t.click(4);
  assert.equal(t.result.opened.length,1);
  assert.equal(t.result.opened[0].section,'main');
  assert.equal(t.result.redirects.length,0);
  assert.equal(t.result.apiRequests.length,0);
  cases.push('missing key opens configuration');
}
{
  const t=contextFor({...base,api_partner_id:''});
  await t.click(4);
  assert.equal(t.result.opened.length,1);
  assert.equal(t.result.redirects.length,0);
  cases.push('missing partner id opens configuration');
}
{
  const t=contextFor({...base,has_refresh_token:true,api_refresh_expire_at:'2099-01-01T00:00:00Z'}, async ()=>({
    ok:true, async json(){return {status:'ok'};}
  }));
  await t.click(4);
  assert.equal(t.result.apiRequests.length,1);
  assert.match(t.result.apiRequests[0].url,/force-refresh-token$/);
  assert.deepEqual(JSON.parse(t.result.apiRequests[0].options.body),{shop_id:4});
  assert.equal(t.result.redirects.length,0);
  assert.equal(t.result.reloads,1);
  cases.push('valid refresh token reconnects without Shopee redirect');
}
{
  const t=contextFor({...base,has_refresh_token:true,api_refresh_expire_at:'2099-01-01T00:00:00Z'}, async ()=>({
    ok:false, async json(){return {error:'expired'};}
  }));
  await t.click(4);
  assert.equal(t.result.apiRequests.length,1);
  assert.match(t.result.redirects[0],/\/api\/auth\/shopee\/url\?shop=/);
  assert.ok(t.result.redirects[0].endsWith(encodeURIComponent(base.shop_name)));
  cases.push('refresh refusal opens fresh consent URL once');
}
{
  const t=contextFor({...base,has_refresh_token:true,api_refresh_expire_at:'2020-01-01T00:00:00Z'});
  await t.click(4);
  assert.equal(t.result.apiRequests.length,0);
  assert.equal(t.result.redirects.length,1);
  cases.push('expired refresh opens fresh consent without retry');
}
{
  const t=contextFor({...base,platform:'lazada'});
  await t.click(4);
  assert.equal(t.result.apiRequests.length,0);
  assert.equal(t.result.redirects.length,0);
  cases.push('other platform cannot take Shopee auth path');
}
assert.match(render,/Sửa Partner Key/,'key replacement must be visible to users with saved keys');
assert.match(render,/Nhập Partner Key/,'missing configuration must guide users');
assert.match(render,/hasCompleteApp/,'the button must not assume a saved partner id implies valid key');
process.stdout.write('Shopee one-click reconnect UI contract: PASS ' + cases.length + ' scenarios\n');
