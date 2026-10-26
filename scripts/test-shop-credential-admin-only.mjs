import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createHash, randomBytes } from 'node:crypto';
import worker from '../apps/worker-api/src/index.js';

const sqlite=new DatabaseSync(':memory:');
sqlite.exec([
'CREATE TABLE shops (id INTEGER PRIMARY KEY, platform TEXT, shop_name TEXT, user_name TEXT, api_partner_id TEXT, api_partner_key TEXT, api_redirect_url TEXT, api_partner_key_reset_on TEXT, api_shop_id TEXT, access_token TEXT, refresh_token TEXT, token_expire_at TEXT, api_connected_at TEXT, api_refresh_expire_at TEXT, last_api_refresh_at TEXT);',
'CREATE TABLE users (id TEXT PRIMARY KEY, username TEXT UNIQUE, password_hash TEXT, role TEXT, license_expire_at TEXT, created_at TEXT);',
'CREATE TABLE app_sessions (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, created_at TEXT, expires_at TEXT, last_seen_at TEXT, user_agent TEXT);'
].join('\n'));
const insertShop=sqlite.prepare('INSERT INTO shops(id,platform,shop_name,user_name,api_partner_id,api_partner_key,api_shop_id,access_token,refresh_token) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
insertShop.run(1,'shopee','SYNTHETIC_ALPHA','Synthetic Alpha','test-partner-a','SYNTHETIC_OLD_A','synthetic-shop-a','synthetic-access-a','synthetic-refresh-a');
insertShop.run(2,'shopee','SYNTHETIC_BETA','Synthetic Beta','test-partner-b','SYNTHETIC_OLD_B','synthetic-shop-b','synthetic-access-b','synthetic-refresh-b');
const env={
  DB:{
    prepare(sql){
      const stmt=sqlite.prepare(sql);
      return {
        run:async()=>stmt.run(),
        all:async()=>({results:stmt.all()}),
        bind(...values){
          return {
            run:async()=>stmt.run(...values),
            first:async()=>stmt.get(...values)??null,
            all:async()=>({results:stmt.all(...values)})
          };
        }
      };
    }
  },
  SHOPEE_LIVE_WRITE_ENABLED:'false',
  SHOPEE_DISCOUNT_LIVE_WRITE_ENABLED:'false',
  SHOPEE_ADS_LIVE_WRITE_ENABLED:'false',
  REVIEW_DB_REQUIRED:'false',
  OPERATIONS_DB_REQUIRED:'false'
};
const createSyntheticSession=(role)=>{
  const token=randomBytes(32).toString('base64url');
  const tokenHash=createHash('sha256').update(token).digest('base64url');
  const id='synthetic-'+role;
  sqlite.prepare('INSERT INTO users(id,username,role) VALUES(?,?,?)').run(id,id,role);
  sqlite.prepare('INSERT INTO app_sessions(token_hash,user_id,expires_at) VALUES(?,?,?)')
    .run(tokenHash,id,new Date(Date.now()+24*60*60*1000).toISOString());
  return token;
};
const sessions={
  admin:createSyntheticSession('admin'),
  manager:createSyntheticSession('manager'),
  warehouse:createSyntheticSession('warehouse'),
  reviewer:createSyntheticSession('reviewer')
};
const keyFor=id=>sqlite.prepare('SELECT api_partner_key FROM shops WHERE id=?').get(id).api_partner_key;
const body={shop_name:'SYNTHETIC_ALPHA',partner_id:'test-partner-a',partner_key:'SYNTHETIC_NEW_A',redirect:'https://synthetic.invalid/callback'};
const sensitivePaths=[
  '/api/shops/shopee-app-config',
  '/api/shops/shopee-video-app-config',
  '/api/shops/disconnect-api',
  '/api/shops/disconnect-video-api',
  '/api/shops/force-refresh-token',
  '/api/shops/force-refresh-video-token'
];
async function request(path,role='anonymous',data=body){
  const headers={'Content-Type':'application/json'};
  if(role==='invalid')headers.Authorization='Bearer '+randomBytes(32).toString('base64url');
  else if(sessions[role])headers.Authorization='Bearer '+sessions[role];
  const response=await worker.fetch(
    new Request('https://worker.local'+path,{method:'POST',headers,body:JSON.stringify(data)}),
    env,{waitUntil(){}}
  );
  return {status:response.status,body:await response.json().catch(()=>({}))};
}
let denied=0;
for(const path of sensitivePaths){
  for(const role of ['anonymous','invalid','manager','warehouse','reviewer']){
    const before=keyFor(1), beta=keyFor(2);
    const result=await request(path,role);
    assert.equal(result.status,403,path+' '+role+' must fail closed');
    assert.equal(keyFor(1),before,path+' '+role+' changed alpha');
    assert.equal(keyFor(2),beta,path+' '+role+' changed beta');
    assert.ok(!JSON.stringify(result.body).includes('SYNTHETIC_OLD_A'));
    assert.ok(!JSON.stringify(result.body).includes('SYNTHETIC_NEW_A'));
    denied++;
  }
}
const positive=await request('/api/shops/shopee-app-config','admin');
assert.equal(positive.status,200,JSON.stringify({error:positive.body.error||'unexpected status'}));
assert.equal(keyFor(1),'SYNTHETIC_NEW_A');
assert.equal(keyFor(2),'SYNTHETIC_OLD_B');
assert.ok(!JSON.stringify(positive.body).includes('SYNTHETIC_NEW_A'),'secret must not be returned');
const preserve=await request('/api/shops/shopee-app-config','admin',{...body,partner_key:''});
assert.equal(preserve.status,200,'admin can update without rotating existing key');
assert.equal(keyFor(1),'SYNTHETIC_NEW_A');
assert.equal(sqlite.prepare('SELECT refresh_token FROM shops WHERE id=1').get().refresh_token,'synthetic-refresh-a');
const status=await request('/api/shops/shopee-app-config','manager');
assert.equal(status.status,403);
assert.equal(keyFor(1),'SYNTHETIC_NEW_A');
sqlite.close();
process.stdout.write('CP035_FULL_WORKER_CREDENTIAL_AUTH=PASS: denied '+denied+
  ' unauthorized writes on six routed endpoints; admin positive rotation/preservation; shop isolation; no key in responses\n');