import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { randomBytes, createHash } from 'node:crypto';
import vm from 'node:vm';
import { handleShopsWarehouse } from '../apps/worker-api/src/routes/shops/index.js';

const sqlite = new DatabaseSync(':memory:');
sqlite.exec(`CREATE TABLE shops(
  id INTEGER PRIMARY KEY, shop_name TEXT, user_name TEXT, platform TEXT, api_partner_id TEXT,
  api_partner_key TEXT, api_redirect_url TEXT,
  api_shop_id TEXT, access_token TEXT, refresh_token TEXT, token_expire_at TEXT,
  api_connected_at TEXT, api_refresh_expire_at TEXT, last_api_refresh_at TEXT
)`);
sqlite.exec(await readFile(new URL('../apps/worker-api/migrations/20261015_shopee_partner_key_reset_date.sql',import.meta.url),'utf8'));
assert.ok(sqlite.prepare('PRAGMA table_info(shops)').all().some(x=>x.name==='api_partner_key_reset_on'));
const insert=sqlite.prepare(`INSERT INTO shops(id,shop_name,user_name,platform,api_partner_id,api_partner_key,
  api_partner_key_reset_on,api_shop_id,access_token,refresh_token) VALUES(? ,? ,? ,'shopee',? ,? ,? ,? ,? ,?)`);
insert.run(1,'Shop A','A','partner-a','old-key-a','2026-01-01','shopee-shop-a','access-a','refresh-a');
insert.run(2,'Shop B','B','partner-b','old-key-b','2026-01-02','shopee-shop-b','access-b','refresh-b');
const db={
  prepare(sql){
    return {run:async()=>sqlite.prepare(sql).run(),bind(...params){
      const stmt=sqlite.prepare(sql);
      return {first:async()=>stmt.get(...params)??null,run:async()=>stmt.run(...params),all:async()=>({results:stmt.all(...params)})};
    }};
  }
};
// Phiên Admin giả chỉ tồn tại trong SQLite :memory: của test.
sqlite.exec('CREATE TABLE users (id TEXT PRIMARY KEY, username TEXT, password_hash TEXT, role TEXT, license_expire_at TEXT, created_at TEXT)');
sqlite.exec('CREATE TABLE app_sessions (token_hash TEXT PRIMARY KEY, user_id TEXT, created_at TEXT, expires_at TEXT, last_seen_at TEXT, user_agent TEXT)');
const testSession = randomBytes(32).toString('base64url');
const testSessionHash = createHash('sha256').update(testSession).digest('base64url');
sqlite.prepare('INSERT INTO users (id,username,role) VALUES (?,?,?)').run('synthetic-admin','local-admin','admin');
sqlite.prepare('INSERT INTO app_sessions (token_hash,user_id,expires_at) VALUES (?,?,?)').run(testSessionHash,'synthetic-admin',new Date(Date.now()+86400000).toISOString());
const send=async (body)=>{
  const req=new Request('https://worker.invalid/api/shops/shopee-app-config',{
    method:'POST',headers:{'Content-Type':'application/json','Authorization':'Bearer '+testSession},body:JSON.stringify(body)
  });
  const res=await handleShopsWarehouse(req,{DB:db},{});
  return {status:res.status,data:await res.json()};
};
const fields={shop_name:'Shop A',partner_id:'partner-a',redirect:'https://worker.invalid/channels/shopee/callback'};
let res=await send({...fields,partner_key:'new-key-a',key_reset_on:'2026-10-15'});
assert.equal(res.status,200,JSON.stringify(res.data));
const read=id=>sqlite.prepare('SELECT * FROM shops WHERE id=?').get(id);
assert.equal(read(1).api_partner_key_reset_on,'2026-10-15');
assert.equal(read(1).api_partner_key,'new-key-a');
assert.equal(read(1).refresh_token,'refresh-a','token must not be discarded on same Partner ID');
assert.equal(read(1).api_shop_id,'shopee-shop-a');
assert.equal(read(2).api_partner_key,'old-key-b','another shop must be completely unchanged');
assert.equal(read(2).api_partner_key_reset_on,'2026-01-02');
res=await send({...fields,partner_key:'',key_reset_on:'2026-10-15'});
assert.equal(res.status,400);
res=await send({...fields,partner_key:'another-key',key_reset_on:'2032-11-15'});
assert.equal(res.status,400,'reject future date');
res=await send({...fields,partner_key:'another-key',key_reset_on:'2026-02-30'});
assert.equal(res.status,400,'reject impossible calendar dates');
res=await send({...fields,partner_id:'new-partner-id',partner_key:''});
assert.equal(res.status,400,'changing Partner ID requires matching new key');
res=await send({...fields,partner_key:'',redirect:'https://worker.invalid/new-callback'});
assert.equal(res.status,200,'unchanged Partner ID and blank key may save redirect');
assert.equal(read(1).api_partner_key_reset_on,'2026-10-15','redirect save must not reset date');
res=await send({...fields,partner_key:'key-unknown-date'});
assert.equal(res.status,200);
assert.equal(read(1).api_partner_key_reset_on,null,'new key with unknown reset date must not retain old reminder');
assert.equal(read(2).api_partner_key_reset_on,'2026-01-02','other shop still independent');
res=await send({shop_name:'Shop B',partner_id:'different-b',partner_key:'new-b-key',key_reset_on:'2026-10-14'});
assert.equal(res.status,200,'valid Partner ID change must be allowed with a matching new key');
assert.equal(read(2).api_partner_id,'different-b');
assert.equal(read(2).api_partner_key_reset_on,'2026-10-14');
assert.equal(read(2).refresh_token,null,'changing Partner ID must invalidate tokens of that shop');
assert.equal(read(1).api_partner_id,'partner-a','another shop is unaffected by Partner ID change');


const source=await readFile(new URL('../apps/fe/js/oms-dashboard/api-auth-core.js',import.meta.url),'utf8');
const start=source.indexOf('  function partnerKeyRotationNotice(');
const end=source.indexOf('  function renderShopeeApiRows()',start);
assert.ok(start>0&&end>start);
const ctx={Date};
vm.runInNewContext(source.slice(start,end)+'\nthis.notice=partnerKeyRotationNotice;',ctx);
const now=Date.parse('2026-10-15T11:00:00Z');
assert.match(ctx.notice('',now),/Chưa xác nhận/);
assert.match(ctx.notice('2026-10-10',now),/175 ngày/);
assert.match(ctx.notice('2026-04-19',now),/còn 1 ngày/i);
assert.match(ctx.notice('2026-04-18',now),/Đến hạn/);
assert.match(ctx.notice('2026-04-25',now),/còn 7 ngày/);
assert.match(ctx.notice('2026-04-30',now),/còn 12 ngày/);
const capability=await readFile(new URL('../apps/worker-api/src/core/marketplace/shop-capability-core.js',import.meta.url),'utf8');
assert.match(capability,/api_partner_key_reset_on/,'the API read model must publish non-secret rotation metadata');
const routes=await readFile(new URL('../apps/worker-api/src/routes/shops/index.js',import.meta.url),'utf8');
assert.match(routes,/noCache: true/,'configuration read must bypass stale capability cache after update');
const coreForm=await readFile(new URL('../apps/fe/js/oms-dashboard/api-auth-core.js',import.meta.url),'utf8');
assert.match(coreForm,/id="shopeePartnerKeyResetOn"/);
const actions=await readFile(new URL('../apps/fe/js/oms-dashboard/api-auth-actions.js',import.meta.url),'utf8');
assert.match(actions,/key_reset_on: keyResetOn/);
assert.match(actions,/keyResetOn && !partnerKey/);
sqlite.close();
process.stdout.write('Shopee per-shop key reset date: PASS (SQLite writes + reminder boundaries + UI contract)\n');