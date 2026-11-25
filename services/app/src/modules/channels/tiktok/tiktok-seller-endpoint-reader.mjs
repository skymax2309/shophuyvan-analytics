/**
 * R39: one read-only browser-origin Seller Center endpoint reader for new OmiHub.
 * Uses an existing authorized Chrome session; no cookies, secrets, tokens,
 * private request replay, Partner API, legacy runner, D1 write or new Worker.
 * TikTok's own page issues the private POST; this tool reads the JSON response.
 */
import {randomBytes} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {
  TIKTOK_SELLER_ORDER_LIST, TIKTOK_SELLER_REGISTRY, TIKTOK_SELLER_LOGISTIC_DETAIL, TIKTOK_SELLER_CENTER_PROVIDER_LABEL,
  SELLER_CENTER_SYNC_BATCH_CAP,
  parseSellerCenterSellerRegistry, parseSellerCenterOrderPage, parseSellerCenterLogisticDetailResponse,
  resolveVerifiedSellerCenterOmsStatus, buildSellerCenterEndpointAttestation, maskSellerCenterIdentity,
} from './tiktok-seller-private-readmodel.ts';

const ORIGIN = 'seller-vn.tiktok.com';
const ORDER_PAGE = 'https://' + ORIGIN + '/order?tab=all&shop_region=VN';
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

export function validateLoopbackCdpUrl(value) {
  let u;
  try { u = new URL(value); } catch { throw Error('CDP_INVALID_URL'); }
  if (u.protocol !== 'http:' || !['localhost','127.0.0.1'].includes(u.hostname) ||
      u.username || u.password || u.search || u.hash || u.pathname !== '/' ||
      !u.port || Number(u.port) < 1024) {
    throw Error('CDP_LOOPBACK_ONLY');
  }
  return u.origin;
}
async function metadata(base, path) {
  const r = await fetch(base + path, {signal:AbortSignal.timeout(6500)});
  if (!r.ok) throw Error('CDP_METADATA_UNAVAILABLE');
  return r.json();
}
async function attach(socketUrl, cmdTimeoutMs=30000) {
  const socket = new WebSocket(socketUrl);
  await new Promise((resolve, reject) => {
    const t = setTimeout(()=>reject(Error('CDP_WS_TIMEOUT')), 5000);
    socket.addEventListener('open', ()=>{clearTimeout(t);resolve();},{once:true});
    socket.addEventListener('error', ()=>{clearTimeout(t);reject(Error('CDP_WS_REFUSED'));},{once:true});
  });
  let seq=0;
  const pending=new Map(),listeners=[];
  socket.addEventListener('message', ev=>{
    let message; try {message=JSON.parse(ev.data)} catch {return}
    if (message.id) {
      const p=pending.get(message.id);if(!p)return;pending.delete(message.id);
      message.error?p.reject(Error('CDP_COMMAND_REJECTED')):p.resolve(message.result??{});
    } else if (message.method) {
      for (const cb of listeners) { try {cb(message.method,message.params??{})} catch {} }
    }
  });
  return {
    send(method,params={}){
      return new Promise((resolve,reject)=>{
        const id=++seq;
        pending.set(id,{resolve,reject});
        socket.send(JSON.stringify({id,method,params}));
        setTimeout(()=>{if(pending.has(id)){pending.delete(id);reject(Error('CDP_COMMAND_TIMEOUT'));}},cmdTimeoutMs);
      });
    },
    on(cb){listeners.push(cb)},
    close(){try{socket.close()}catch{}},
  };
}
export function validateHttpOrigin(value, label='ORIGIN'){
  let u;
  try{u=new URL(value)}catch{throw Error(label+'_INVALID')}
  const isLoopback=['localhost','127.0.0.1'].includes(u.hostname);
  if(u.username||u.password||u.search||u.hash)throw Error(label+'_INVALID');
  if(u.protocol==='https:'||(u.protocol==='http:'&&isLoopback))return u.origin;
  throw Error(label+'_HTTPS_OR_LOOPBACK_ONLY');
}
/** Reads one verified Seller Center page + identity IN MEMORY. Does NOT write D1. */
export async function readSellerCenterWithIdentity({cdpUrl, timeoutMs=24000}={}) {
  const base=validateLoopbackCdpUrl(cdpUrl);
  if (!Number.isInteger(timeoutMs)||timeoutMs<7000||timeoutMs>60000) throw Error('CDP_TIMEOUT_INVALID');
  let browser,tab,targetId=null;
  const requests=new Map(),responses=new Map();
  try {
    const version=await metadata(base,'/json/version');
    browser=await attach(version.webSocketDebuggerUrl);
    ({targetId}=await browser.send('Target.createTarget',{url:'about:blank',background:true}));
    if (!targetId) throw Error('CDP_TARGET_MISSING');
    let page=null;
    for(let i=0;i<18;i++){
      page=(await metadata(base,'/json/list')).find(p=>p.id===targetId);
      if(page?.webSocketDebuggerUrl)break;
      await pause(160);
    }
    if(!page?.webSocketDebuggerUrl)throw Error('CDP_PAGE_MISSING');
    tab=await attach(page.webSocketDebuggerUrl);
    await tab.send('Network.enable',{maxTotalBufferSize:6500000,maxResourceBufferSize:2100000});
    await tab.send('Page.enable');
    tab.on((method,p)=>{
      if(method==='Network.requestWillBeSent'){
        let u;
        try{u=new URL(p.request?.url??'')}catch{return}
        if(u.hostname!==ORIGIN||p.request?.method!=='POST'||
          ![TIKTOK_SELLER_ORDER_LIST,TIKTOK_SELLER_REGISTRY].includes(u.pathname))return;
        requests.set(p.requestId,{
          path:u.pathname,
          // Transient identity comparison only: NEVER log or persist seller ID.
          sellerId:u.searchParams.get('seller_id')??u.searchParams.get('oec_seller_id'),
        });
      }
      if(method==='Network.loadingFinished'&&requests.has(p.requestId)){
        const info=requests.get(p.requestId);
        tab.send('Network.getResponseBody',{requestId:p.requestId}).then(reply=>{
          try{
            if(!reply.base64Encoded&&!responses.has(info.path)){
              responses.set(info.path,JSON.parse(reply.body));
            }
          }catch{}
        }).catch(()=>{});
      }
    });
    await tab.send('Page.navigate',{url:ORDER_PAGE});
    const until=Date.now()+timeoutMs;
    while(Date.now()<until){
      if(responses.has(TIKTOK_SELLER_ORDER_LIST)&&responses.has(TIKTOK_SELLER_REGISTRY))break;
      await pause(320);
    }
    if(!responses.has(TIKTOK_SELLER_ORDER_LIST))throw Error('SELLER_ORDER_ENDPOINT_NOT_OBSERVED');
    if(!responses.has(TIKTOK_SELLER_REGISTRY))throw Error('SELLER_REGISTRY_ENDPOINT_NOT_OBSERVED');
    const sellers=parseSellerCenterSellerRegistry(responses.get(TIKTOK_SELLER_REGISTRY));
    const orderReq=[...requests.values()].find(x=>x.path===TIKTOK_SELLER_ORDER_LIST);
    const identity=sellers.find(x=>x.sellerId===orderReq?.sellerId&&x.region==='VN');
    if(!identity)throw Error('SELLER_IDENTITY_NOT_VERIFIED');
    return {
      identity,
      page:parseSellerCenterOrderPage(responses.get(TIKTOK_SELLER_ORDER_LIST),
        identity.sellerId,sellers.map(x=>x.sellerId)),
    };
  } finally {
    if(targetId&&browser){try{await browser.send('Target.closeTarget',{targetId})}catch{}}
    tab?.close();
    browser?.close();
  }
}
/** Returns one verified source page IN MEMORY. Does NOT upsert Core/D1. */
export async function readSellerCenterOrderPage(opts={}) {
  const {page}=await readSellerCenterWithIdentity(opts);
  return page;
}
/** Runs inside authenticated OmiHub tab in Chrome CDP so staff JWT never leaves browser memory. */
export async function invokeOmihubApiInChromeTab({cdpUrl, omihubOrigin, apiBaseUrl, path, body, timeoutMs=24000}){
  const cdpBase=validateLoopbackCdpUrl(cdpUrl);
  const webOrigin=validateHttpOrigin(omihubOrigin,'OMIHUB_ORIGIN');
  const apiOrigin=validateHttpOrigin(apiBaseUrl||omihubOrigin,'API_BASE');
  if(!path||typeof path!=='string'||!path.startsWith('/api/'))throw Error('OMIHUB_API_PATH_INVALID');
  let browser,tab,targetId=null;
  try{
    const version=await metadata(cdpBase,'/json/version');
    browser=await attach(version.webSocketDebuggerUrl);
    ({targetId}=await browser.send('Target.createTarget',{url:'about:blank',background:true}));
    if(!targetId)throw Error('CDP_TARGET_MISSING');
    let page=null;
    for(let i=0;i<18;i++){
      page=(await metadata(cdpBase,'/json/list')).find(p=>p.id===targetId);
      if(page?.webSocketDebuggerUrl)break;
      await pause(160);
    }
    if(!page?.webSocketDebuggerUrl)throw Error('CDP_PAGE_MISSING');
    tab=await attach(page.webSocketDebuggerUrl);
    await tab.send('Page.enable');
    await tab.send('Runtime.enable');
    await tab.send('Page.navigate',{url:webOrigin+'/dashboard'});
    const until=Date.now()+Math.min(timeoutMs,15000);
    while(Date.now()<until){
      const probe=await tab.send('Runtime.evaluate',{
        expression:`({origin:location.origin,ready:document.readyState})`,
        returnByValue:true,
      }).catch(()=>null);
      const val=probe?.result?.value;
      if(val?.origin===webOrigin&&val?.ready!=='loading')break;
      await pause(250);
    }
    const expr=`(async(apiUrl,reqBody)=>{
      const t=window.localStorage.getItem('omihub_staff_token')||window.localStorage.getItem('shv_admin_token')||'';
      if(!t)return {ok:false,status:401,code:'OMIHUB_STAFF_SESSION_REQUIRED'};
      const res=await fetch(apiUrl,{
        method:'POST',
        headers:{'Content-Type':'application/json',Authorization:'Bearer '+t},
        body:JSON.stringify(reqBody),
      });
      const j=await res.json().catch(()=>({}));
      return {
        ok:Boolean(res.ok&&j&&j.success!==false),
        status:res.status,
        code:j?.error?.code||(res.ok?'OK':'HTTP_'+res.status),
        data:j?.data??null,
      };
    })(${JSON.stringify(apiOrigin+path)},${JSON.stringify(body)})`;
    return await tab.send('Runtime.evaluate',{
      expression:expr,
      awaitPromise:true,
      returnByValue:true,
    }).then(r=>{
      if(r?.exceptionDetails)throw Error('CHROME_API_EVAL_FAILED');
      return r?.result?.value??{ok:false,status:0,code:'CHROME_EVAL_EMPTY'};
    });
  } finally {
    if(targetId&&browser){try{await browser.send('Target.closeTarget',{targetId})}catch{}}
    tab?.close();
    browser?.close();
  }
}
export async function attestSellerCenterProviderViaCdp({
  cdpUrl,
  omihubOrigin,
  apiBaseUrl,
  hostLabel='OWNER_CHROME_CDP',
  recoverBlockedSession=false,
  timeoutMs=24000,
}={}){
  const webOrigin=validateHttpOrigin(omihubOrigin,'OMIHUB_ORIGIN');
  const apiOrigin=validateHttpOrigin(apiBaseUrl||omihubOrigin,'API_BASE');
  const {identity,page}=await readSellerCenterWithIdentity({cdpUrl,timeoutMs});
  const attestation=buildSellerCenterEndpointAttestation({
    identity,
    page,
    verifiedAtEpochMs:Date.now(),
    nonce:randomBytes(16).toString('hex'),
  });
  const reqPayload={
    shopId:identity.sellerId,
    attestation,
    hostLabel,
    recoverBlockedSession:Boolean(recoverBlockedSession),
  };
  const apiReply=await invokeOmihubApiInChromeTab({
    cdpUrl,
    omihubOrigin:webOrigin,
    apiBaseUrl:apiOrigin,
    path:'/api/v1/channels/tiktok/bridge/attest-seller-center',
    body:reqPayload,
    timeoutMs,
  });
  if(!apiReply?.ok){
    const code=/^[A-Z][A-Z0-9_]+$/.test(apiReply?.code??'')?apiReply.code:'PROVIDER_ATTESTATION_FAILED';
    throw Error(code);
  }
  const d=apiReply.data||{};
  return {
    status:'PROVIDER_ATTESTED',
    providerLabel:d.providerLabel||TIKTOK_SELLER_CENTER_PROVIDER_LABEL,
    shopIdMasked:maskSellerCenterIdentity(identity),
    authStatus:d.authStatus||null,
    providerConnectionState:d.providerConnectionState||null,
    effectiveStatus:d.status?.effectiveStatus||null,
    sourceMode:d.status?.sourceMode||null,
    endpointHttpStatus:200,
    endpointAppCode:0,
    sellerReportedTotalCount:page.totalCount,
    ordersOnPage:page.pageCount,
    verifiedStatusCount:attestation.verifiedStatusCount,
    d1OrderWrites:d.d1OrderWrites??0,
  };
}
export function validateBoundedSyncOptions({maxPages=2, maxOrders=20, pageDelayMs=800}={}){
  if(!Number.isInteger(maxPages)||maxPages<1||maxPages>5)throw Error('SYNC_BOUNDS_INVALID_PAGES');
  if(!Number.isInteger(maxOrders)||maxOrders<1||maxOrders>100)throw Error('SYNC_BOUNDS_INVALID_ORDERS');
  if(!Number.isInteger(pageDelayMs)||pageDelayMs<600||pageDelayMs>15000)throw Error('SYNC_BOUNDS_INVALID_DELAY');
  return {maxPages,maxOrders,pageDelayMs};
}
export function detectSellerChallengeOrLoginRedirect({currentUrl='', domText='', responseCode=0}={}){
  const u=String(currentUrl||'').toLowerCase();
  if(
    u.includes('/passport')||
    u.includes('/account/login')||
    u.includes('/signin')||
    u.includes('/sign-in')||
    u.includes('login-va.tiktok.com')||
    u.includes('passport.tiktok.com')||
    /\/\/[^/]+\/login(?:[/?#]|$)/.test(u)
  )return 'LOGIN_REDIRECT';
  if(u.includes('captcha')||u.includes('verifycenter')||u.includes('turing'))return 'CAPTCHA_REQUIRED';
  const d=String(domText||'').toLowerCase();
  if(
    d.includes('security verification')||
    d.includes('verify to continue')||
    d.includes('drag the slider')||
    d.includes('xác minh bảo mật')||
    d.includes('kéo thanh trượt')||
    d.includes('xác nhận bạn không phải robot')
  )return 'CAPTCHA_REQUIRED';
  if(
    d.includes('sign in to tiktok shop')||
    d.includes('log in to tiktok shop')||
    d.includes('đăng nhập tiktok shop')||
    d.includes('đăng nhập bằng')||
    d.includes('quét mã qr')||
    d.includes('log in with qr')
  )return 'LOGIN_REDIRECT';
  if(typeof responseCode==='number'&&responseCode!==0)return 'SESSION_EXPIRED';
  return null;
}
async function probeTabChallenge(tab){
  const r=await tab.send('Runtime.evaluate',{
    expression:`({currentUrl:location.href,domText:(document.body?.innerText||'').slice(0,1500)})`,
    returnByValue:true,
  }).catch(()=>null);
  return r?.result?.value??{currentUrl:'',domText:''};
}
/** Bounded multi-page UI-driven read from Seller Center inside Chrome; closes tab on exit. */
export async function readSellerCenterOrdersBounded({
  cdpUrl,
  maxPages=2,
  maxOrders=20,
  pageDelayMs=800,
  timeoutMs=30000,
}={}){
  const bounds=validateBoundedSyncOptions({maxPages,maxOrders,pageDelayMs});
  const base=validateLoopbackCdpUrl(cdpUrl);
  if(!Number.isInteger(timeoutMs)||timeoutMs<7000||timeoutMs>60000)throw Error('CDP_TIMEOUT_INVALID');
  let browser,tab,targetId=null,observedSellerId=null;
  const requests=new Map(),orderResponses=[];
  let registryPayload=null;
  const throwWithObserved=(code)=>{
    const err=Error(code);
    if(observedSellerId)err.observedSellerId=observedSellerId;
    throw err;
  };
  try{
    const version=await metadata(base,'/json/version');
    browser=await attach(version.webSocketDebuggerUrl);
    ({targetId}=await browser.send('Target.createTarget',{url:'about:blank',background:true}));
    if(!targetId)throw Error('CDP_TARGET_MISSING');
    let page=null;
    for(let i=0;i<18;i++){
      page=(await metadata(base,'/json/list')).find(p=>p.id===targetId);
      if(page?.webSocketDebuggerUrl)break;
      await pause(160);
    }
    if(!page?.webSocketDebuggerUrl)throw Error('CDP_PAGE_MISSING');
    tab=await attach(page.webSocketDebuggerUrl);
    await tab.send('Network.enable',{maxTotalBufferSize:6500000,maxResourceBufferSize:2100000});
    await tab.send('Page.enable');
    await tab.send('Runtime.enable');
    tab.on((method,p)=>{
      if(method==='Network.requestWillBeSent'){
        let u;try{u=new URL(p.request?.url??'')}catch{return}
        if(u.hostname!==ORIGIN||p.request?.method!=='POST'||
          ![TIKTOK_SELLER_ORDER_LIST,TIKTOK_SELLER_REGISTRY].includes(u.pathname))return;
        requests.set(p.requestId,{
          path:u.pathname,
          sellerId:u.searchParams.get('seller_id')??u.searchParams.get('oec_seller_id'),
        });
      }
      if(method==='Network.loadingFinished'&&requests.has(p.requestId)){
        const info=requests.get(p.requestId);
        tab.send('Network.getResponseBody',{requestId:p.requestId}).then(reply=>{
          try{
            if(reply.base64Encoded)return;
            const json=JSON.parse(reply.body);
            if(info.path===TIKTOK_SELLER_REGISTRY&&!registryPayload){
              registryPayload=json;
            }else if(info.path===TIKTOK_SELLER_ORDER_LIST){
              orderResponses.push({sellerId:info.sellerId,json});
            }
          }catch{}
        }).catch(()=>{});
      }
    });
    await tab.send('Page.navigate',{url:ORDER_PAGE});
    const p1Deadline=Date.now()+timeoutMs;
    while(Date.now()<p1Deadline){
      if(orderResponses.length>=1){
        const rc=orderResponses[0].json?.code;
        if(typeof rc==='number'&&rc!==0)throwWithObserved('SESSION_EXPIRED');
      }
      if(registryPayload&&typeof registryPayload.code==='number'&&registryPayload.code!==0){
        throwWithObserved('SESSION_EXPIRED');
      }
      if(orderResponses.length>=1&&registryPayload)break;
      const probe=await probeTabChallenge(tab);
      const blocked=detectSellerChallengeOrLoginRedirect(probe);
      if(blocked)throwWithObserved(blocked);
      await pause(350);
    }
    if(!orderResponses.length||!registryPayload){
      const blocked=detectSellerChallengeOrLoginRedirect(await probeTabChallenge(tab));
      if(blocked)throwWithObserved(blocked);
      throwWithObserved(!orderResponses.length?'SELLER_ORDER_ENDPOINT_NOT_OBSERVED':'SELLER_REGISTRY_ENDPOINT_NOT_OBSERVED');
    }
    const p1Blocked=detectSellerChallengeOrLoginRedirect({
      ...(await probeTabChallenge(tab)),
      responseCode:orderResponses[0].json?.code??0,
    });
    if(p1Blocked)throwWithObserved(p1Blocked);

    const sellers=parseSellerCenterSellerRegistry(registryPayload);
    const identity=sellers.find(x=>x.sellerId===orderResponses[0].sellerId&&x.region==='VN');
    if(!identity)throwWithObserved('SELLER_IDENTITY_NOT_VERIFIED');
    observedSellerId=identity.sellerId;
    const allowedSellerIds=sellers.map(x=>x.sellerId);

    const seenOrderIds=new Set();
    const collectedOrders=[];
    let lastParsed=parseSellerCenterOrderPage(orderResponses[0].json,identity.sellerId,allowedSellerIds);
    const firstTotalCount=lastParsed.totalCount;
    for(const o of lastParsed.orders){
      if(collectedOrders.length>=bounds.maxOrders)break;
      if(!seenOrderIds.has(o.orderId)){
        seenOrderIds.add(o.orderId);
        collectedOrders.push(o);
      }
    }
    let pagesFetched=1;

    while(pagesFetched<bounds.maxPages&&collectedOrders.length<bounds.maxOrders&&lastParsed.hasMore){
      await pause(bounds.pageDelayMs);
      const probe=await probeTabChallenge(tab);
      const blockedBeforeClick=detectSellerChallengeOrLoginRedirect(probe);
      if(blockedBeforeClick)throwWithObserved(blockedBeforeClick);

      const expectedCount=orderResponses.length+1;
      const clickRes=await tab.send('Runtime.evaluate',{
        expression:`(()=>{
          const next=document.querySelector('li.p-pagination-item-next:not(.p-pagination-item-disabled),li.arco-pagination-item-next:not(.p-pagination-item-disabled),button[aria-label*="next" i]:not([disabled])');
          if(!next)return false;
          next.click();
          return true;
        })()`,
        returnByValue:true,
      }).catch(()=>null);
      if(clickRes?.result?.value!==true)break;

      const pageWaitUntil=Date.now()+Math.min(timeoutMs,15000);
      while(Date.now()<pageWaitUntil){
        if(orderResponses.length>=expectedCount)break;
        const pBlocked=detectSellerChallengeOrLoginRedirect(await probeTabChallenge(tab));
        if(pBlocked)throwWithObserved(pBlocked);
        await pause(300);
      }
      if(orderResponses.length<expectedCount)break;
      const nextRaw=orderResponses[expectedCount-1];
      const nextBlocked=detectSellerChallengeOrLoginRedirect({responseCode:nextRaw.json?.code??0});
      if(nextBlocked)throwWithObserved(nextBlocked);
      if(nextRaw.sellerId!==identity.sellerId)throwWithObserved('SELLER_IDENTITY_MISMATCH');

      lastParsed=parseSellerCenterOrderPage(nextRaw.json,identity.sellerId,allowedSellerIds);
      pagesFetched++;
      for(const o of lastParsed.orders){
        if(collectedOrders.length>=bounds.maxOrders)break;
        if(!seenOrderIds.has(o.orderId)){
          seenOrderIds.add(o.orderId);
          collectedOrders.push(o);
        }
      }
    }

    return {
      identity,
      orders:collectedOrders,
      pagesFetched,
      sellerReportedTotalCount:firstTotalCount,
      hasMore:lastParsed.hasMore,
    };
  } finally {
    if(targetId&&browser){try{await browser.send('Target.closeTarget',{targetId})}catch{}}
    tab?.close();
    browser?.close();
  }
}
export async function syncSellerCenterOrdersViaCdp({
  cdpUrl,
  omihubOrigin,
  apiBaseUrl,
  maxPages=2,
  maxOrders=20,
  pageDelayMs=800,
  hostLabel='OWNER_CHROME_CDP',
  shopIdHint=null,
  timeoutMs=30000,
}={}){
  const webOrigin=validateHttpOrigin(omihubOrigin,'OMIHUB_ORIGIN');
  const apiOrigin=validateHttpOrigin(apiBaseUrl||omihubOrigin,'API_BASE');
  validateBoundedSyncOptions({maxPages,maxOrders,pageDelayMs});

  let batch;
  try{
    batch=await readSellerCenterOrdersBounded({cdpUrl,maxPages,maxOrders,pageDelayMs,timeoutMs});
  }catch(err){
    const reason=err?.message;
    const isBlocked=reason==='CAPTCHA_REQUIRED'||reason==='LOGIN_REDIRECT'||reason==='SESSION_EXPIRED';
    const targetShopId=err?.observedSellerId||shopIdHint;
    if(isBlocked&&typeof targetShopId==='string'&&/^\d{6,32}$/.test(targetShopId.trim())){
      await invokeOmihubApiInChromeTab({
        cdpUrl,
        omihubOrigin:webOrigin,
        apiBaseUrl:apiOrigin,
        path:'/api/v1/channels/tiktok/bridge/report-session-blocked',
        body:{shopId:targetShopId.trim(),reason,hostLabel},
        timeoutMs,
      }).catch(()=>null);
    }
    throw err;
  }

  const {identity,orders,pagesFetched,sellerReportedTotalCount,hasMore}=batch;
  const chunkCap=Math.min(10, SELLER_CENTER_SYNC_BATCH_CAP);
  const chunks=[];
  for(let i=0;i<orders.length;i+=chunkCap){
    chunks.push(orders.slice(i,i+chunkCap));
  }
  if(!chunks.length)chunks.push([]);

  let d1Ingested=0,d1Duplicate=0,d1Skipped=0,d1Rejected=0,verifiedOrdersCount=0,blockedOrdersCount=0;
  let finalConnectionState='VERIFIED',providerLabel=TIKTOK_SELLER_CENTER_PROVIDER_LABEL;
  for(let idx=0;idx<chunks.length;idx++){
    const chunkOrders=chunks[idx];
    const chunkPage={
      source:'TIKTOK_SELLER_CENTER_PRIVATE_ENDPOINT',
      sellerId:identity.sellerId,
      region:'VN',
      totalCount:sellerReportedTotalCount,
      pageCount:chunkOrders.length,
      hasMore:idx<chunks.length-1?true:hasMore,
      nextCursorToken:null,
      orders:chunkOrders,
    };
    const attestation=buildSellerCenterEndpointAttestation({
      identity,
      page:chunkPage,
      verifiedAtEpochMs:Date.now(),
      nonce:randomBytes(16).toString('hex'),
    });
    const reply=await invokeOmihubApiInChromeTab({
      cdpUrl,
      omihubOrigin:webOrigin,
      apiBaseUrl:apiOrigin,
      path:'/api/v1/channels/tiktok/bridge/sync-seller-center-orders',
      body:{shopId:identity.sellerId,hostLabel,attestation,page:chunkPage},
      timeoutMs,
    });
    if(!reply?.ok){
      const code=/^[A-Z][A-Z0-9_]+$/.test(reply?.code??'')?reply.code:'SELLER_ORDER_SYNC_FAILED';
      throw Error(code);
    }
    const d=reply.data||{};
    providerLabel=d.providerLabel||providerLabel;
    finalConnectionState=d.providerConnectionState||finalConnectionState;
    verifiedOrdersCount+=Number(d.verifiedOrdersCount||0);
    blockedOrdersCount+=Number(d.blockedOrdersCount||0);
    d1Ingested+=Number(d.d1Ingested||0);
    d1Duplicate+=Number(d.d1Duplicate||0);
    d1Skipped+=Number(d.d1Skipped||0);
    d1Rejected+=Number(d.d1Rejected||0);
  }

  return {
    status:'SELLER_CENTER_ORDERS_SYNCED',
    providerLabel,
    shopIdMasked:maskSellerCenterIdentity(identity),
    pagesFetched,
    uniqueOrdersFetched:orders.length,
    batchesSent:chunks.length,
    verifiedOrdersCount,
    blockedOrdersCount,
    d1Ingested,
    d1Duplicate,
    d1Skipped,
    d1Rejected,
    providerConnectionState:finalConnectionState,
    sellerReportedTotalCount,
  };
}
/**
 * Bounded read-only Seller Center `/api/v1/fulfillment/logistic_detail/list` observer.
 * Navigates a temporary background tab to each requested order detail and captures
 * TikTok Seller Center's own network response; always closes the tab in `finally`.
 */
export async function readSellerCenterLogisticDetailsBounded({
  cdpUrl,
  orderIds,
  shopIdHint=null,
  maxOrders=10,
  delayMs=700,
  timeoutMs=30000,
}={}){
  const base=validateLoopbackCdpUrl(cdpUrl);
  if(!Array.isArray(orderIds)||orderIds.length===0)throw Error('ORDER_IDS_REQUIRED');
  if(!Number.isInteger(maxOrders)||maxOrders<1||maxOrders>10)throw Error('LOGISTIC_DETAIL_BOUNDS_INVALID');
  if(!Number.isInteger(delayMs)||delayMs<500||delayMs>15000)throw Error('LOGISTIC_DETAIL_DELAY_INVALID');
  if(!Number.isInteger(timeoutMs)||timeoutMs<7000||timeoutMs>60000)throw Error('CDP_TIMEOUT_INVALID');

  const cleanIds=Array.from(new Set(orderIds.map(x=>String(x||'').trim()).filter(Boolean))).slice(0,maxOrders);
  if(!cleanIds.length)throw Error('ORDER_IDS_REQUIRED');

  let browser,tab,targetId=null;
  const requests=new Map(),responsesByOrder=new Map();
  let registryPayload=null;
  let observedSellerId=null;
  try{
    const version=await metadata(base,'/json/version');
    browser=await attach(version.webSocketDebuggerUrl);
    ({targetId}=await browser.send('Target.createTarget',{url:'about:blank',background:true}));
    if(!targetId)throw Error('CDP_TARGET_MISSING');
    let page=null;
    for(let i=0;i<18;i++){
      page=(await metadata(base,'/json/list')).find(p=>p.id===targetId);
      if(page?.webSocketDebuggerUrl)break;
      await pause(160);
    }
    if(!page?.webSocketDebuggerUrl)throw Error('CDP_PAGE_MISSING');
    tab=await attach(page.webSocketDebuggerUrl);
    await tab.send('Network.enable',{maxTotalBufferSize:6500000,maxResourceBufferSize:2100000});
    await tab.send('Page.enable');
    await tab.send('Runtime.enable');

    tab.on((method,p)=>{
      if(method==='Network.requestWillBeSent'){
        let u;try{u=new URL(p.request?.url??'')}catch{return}
        if(u.hostname!==ORIGIN)return;
        const reqSellerId=u.searchParams.get('oec_seller_id')||u.searchParams.get('seller_id')||null;
        if(reqSellerId&&!observedSellerId)observedSellerId=reqSellerId;
        if(u.pathname===TIKTOK_SELLER_REGISTRY&&p.request?.method==='POST'){
          requests.set(p.requestId,{path:u.pathname,mainOrderId:null});
        }else if(u.pathname===TIKTOK_SELLER_LOGISTIC_DETAIL&&p.request?.method==='GET'){
          const mainOrderId=u.searchParams.get('main_order_id')||null;
          requests.set(p.requestId,{path:u.pathname,mainOrderId});
        }
      }
      if(method==='Network.loadingFinished'&&requests.has(p.requestId)){
        const info=requests.get(p.requestId);
        tab.send('Network.getResponseBody',{requestId:p.requestId}).then(reply=>{
          try{
            if(reply.base64Encoded)return;
            const json=JSON.parse(reply.body);
            if(info.path===TIKTOK_SELLER_REGISTRY&&!registryPayload){
              registryPayload=json;
            }else if(info.path===TIKTOK_SELLER_LOGISTIC_DETAIL){
              const pkgOrderId=json?.data?.package_list?.[0]?.main_order_id||info.mainOrderId;
              if(pkgOrderId){
                responsesByOrder.set(String(pkgOrderId),json);
              }
            }
          }catch{}
        }).catch(()=>{});
      }
    });

    // Observe Seller Center registry first via natural order-list page load
    await tab.send('Page.navigate',{url:ORDER_PAGE});
    const regDeadline=Date.now()+Math.min(timeoutMs,8000);
    while(Date.now()<regDeadline&&!registryPayload){
      const probe=await tab.send('Runtime.evaluate',{expression:'({href:location.href,body:(document.body?.innerText||"").slice(0,500)})',returnByValue:true}).catch(()=>null);
      const blocked=detectSellerChallengeOrLoginRedirect(probe?.result?.value??null);
      if(blocked)throw Error(blocked);
      await pause(300);
    }

    const details=[];
    for(let idx=0;idx<cleanIds.length;idx++){
      const orderId=cleanIds[idx];
      const detailUrl='https://'+ORIGIN+'/order/detail?order_no='+encodeURIComponent(orderId)+'&shop_region=VN';
      await tab.send('Page.navigate',{url:detailUrl});
      const perDeadline=Date.now()+Math.min(timeoutMs,15000);
      let clickedLogisticsTab=false;
      while(Date.now()<perDeadline){
        if(responsesByOrder.has(orderId))break;
        const probe=await probeTabChallenge(tab);
        const blocked=detectSellerChallengeOrLoginRedirect(probe);
        if(blocked)throw Error(blocked);
        if(!clickedLogisticsTab){
          const clickRes=await tab.send('Runtime.evaluate',{
            expression:`(()=>{const els=Array.from(document.querySelectorAll('span,button,div[role="tab"]'));const t=els.find(e=>(e.innerText||'').trim()==='Thông tin kho vận'&&e.children.length===0);if(t){t.click();return true;}return false;})()`,
            returnByValue:true,
          }).catch(()=>null);
          if(clickRes?.result?.value===true)clickedLogisticsTab=true;
        }
        await pause(400);
      }
      const rawJson=responsesByOrder.get(orderId)??null;
      const parsed=rawJson?parseSellerCenterLogisticDetailResponse(rawJson,orderId):null;
      details.push({
        mainOrderId:orderId,
        observed:Boolean(rawJson),
        payload:rawJson,
        parsed,
      });
      if(idx<cleanIds.length-1)await pause(delayMs);
    }

    const sellers=registryPayload?parseSellerCenterSellerRegistry(registryPayload):[];
    const cleanHint=typeof shopIdHint==='string'&&shopIdHint.trim()?shopIdHint.trim():null;
    if(cleanHint&&observedSellerId&&observedSellerId!==cleanHint){
      throw Error('SELLER_IDENTITY_MISMATCH');
    }
    const vnIdentity=cleanHint
      ?(sellers.find(x=>x.sellerId===cleanHint&&x.region==='VN')??null)
      :(observedSellerId
        ?(sellers.find(x=>x.sellerId===observedSellerId&&x.region==='VN')??null)
        :(sellers.find(x=>x.region==='VN')??null));
    if(cleanHint&&sellers.length>0&&!vnIdentity){
      throw Error('SELLER_IDENTITY_MISMATCH');
    }
    return {
      status:'LIVE_READ_ONLY',
      sourceEndpoint:TIKTOK_SELLER_LOGISTIC_DETAIL,
      sellerId:vnIdentity?.sellerId??null,
      sellerIdMasked:vnIdentity?maskSellerCenterIdentity(vnIdentity):null,
      details,
      d1Writes:0,
      sellerSideWrites:0,
    };
  }finally{
    try{tab?.close?.()}catch{}
    try{if(browser&&targetId)await browser.send('Target.closeTarget',{targetId})}catch{}
    try{browser?.close?.()}catch{}
  }
}
export function summarizeSellerOrderPage(page){
  const verifiedOmsStatusCounts={};
  let verifiedStatusRows=0,unverifiedStatusRows=0;
  for(const o of page.orders){
    const r=resolveVerifiedSellerCenterOmsStatus(o);
    if(r.verified&&r.omsStatus){
      verifiedStatusRows++;
      verifiedOmsStatusCounts[r.omsStatus]=(verifiedOmsStatusCounts[r.omsStatus]??0)+1;
    }else{
      unverifiedStatusRows++;
    }
  }
  return {
    status:'LIVE_READ_ONLY',source:page.source,totalCount:page.totalCount,
    ordersOnPage:page.pageCount,hasMore:page.hasMore,hasCursor:page.nextCursorToken!==null,
    skuRows:page.orders.reduce((n,o)=>n+o.items.length,0),
    skuImageRows:page.orders.reduce((n,o)=>n+o.items.filter(it=>Boolean(it.imageUrl)).length,0),
    carrierRows:page.orders.filter(o=>Boolean(o.shippingCarrier)).length,
    completeStatusRows:page.orders.filter(o=>o.statusComplete).length,
    verifiedStatusRows,unverifiedStatusRows,verifiedOmsStatusCounts,
    trackingRows:page.orders.filter(o=>o.trackingNumbers.length).length,
    rawStatusCodes:[...new Set(page.orders.flatMap(o=>o.lineStatuses.map(s=>s.mainOrderStatus)).filter(x=>x!==null))].sort((a,b)=>a-b),
    d1Writes:0,sellerSideWrites:0,
  };
}
const SELLER_WORKSPACE_HOSTS = new Set([
  'seller-vn.tiktok.com',
  'seller.tiktokglobalshop.com',
  'seller-us.tiktok.com',
]);

/** Non-destructive state probe on an existing Chrome tab (never creates, closes, or reloads tabs). */
export async function probeSellerCenterTabState({cdpUrl, targetId, timeoutMs=8000}={}){
  const base=validateLoopbackCdpUrl(cdpUrl);
  if(!targetId||typeof targetId!=='string')throw Error('CDP_TARGET_MISSING');
  const list=await metadata(base,'/json/list');
  const page=Array.isArray(list)?list.find(p=>p.id===targetId&&p.webSocketDebuggerUrl):null;
  if(!page)throw Error('CDP_TARGET_MISSING');
  let tab;
  try{
    tab=await attach(page.webSocketDebuggerUrl,timeoutMs);
    await tab.send('Runtime.enable');
    const probe=await probeTabChallenge(tab);
    const blocked=detectSellerChallengeOrLoginRedirect(probe);
    if(blocked==='CAPTCHA_REQUIRED')return {state:'CAPTCHA_REQUIRED',currentUrl:probe.currentUrl};
    if(blocked==='LOGIN_REDIRECT')return {state:'LOGIN_REDIRECT',currentUrl:probe.currentUrl};
    let host='';
    try{host=new URL(probe.currentUrl).hostname.toLowerCase()}catch{}
    if(SELLER_WORKSPACE_HOSTS.has(host)){
      return {state:'SELLER_WORKSPACE',currentUrl:probe.currentUrl};
    }
    return {state:'OTHER',currentUrl:probe.currentUrl};
  }finally{
    tab?.close();
  }
}

/**
 * Observes Seller Center identity & bounded orders IN MEMORY inside an existing Chrome tab
 * without creating or closing tabs (zero-duplicate-tab guarantee for one-click launch).
 */
export async function observeExistingSellerCenterTabOrders({
  cdpUrl,
  targetId,
  expectedShopId=null,
  maxPages=2,
  maxOrders=20,
  pageDelayMs=800,
  timeoutMs=28000,
}={}){
  const bounds=validateBoundedSyncOptions({maxPages,maxOrders,pageDelayMs});
  const base=validateLoopbackCdpUrl(cdpUrl);
  if(!targetId||typeof targetId!=='string')throw Error('CDP_TARGET_MISSING');
  if(!Number.isInteger(timeoutMs)||timeoutMs<7000||timeoutMs>60000)throw Error('CDP_TIMEOUT_INVALID');

  const list=await metadata(base,'/json/list');
  const pageTarget=Array.isArray(list)?list.find(p=>p.id===targetId&&p.webSocketDebuggerUrl):null;
  if(!pageTarget)throw Error('CDP_TARGET_MISSING');

  let tab;
  const requests=new Map(),orderResponses=[];
  let registryPayload=null;
  try{
    tab=await attach(pageTarget.webSocketDebuggerUrl,timeoutMs);
    await tab.send('Runtime.enable');
    const preProbe=await probeTabChallenge(tab);
    const preBlocked=detectSellerChallengeOrLoginRedirect(preProbe);
    if(preBlocked==='CAPTCHA_REQUIRED'||preBlocked==='LOGIN_REDIRECT'){
      return {outcome:preBlocked,currentUrl:preProbe.currentUrl};
    }

    await tab.send('Network.enable',{maxTotalBufferSize:6500000,maxResourceBufferSize:2100000});
    await tab.send('Page.enable');
    tab.on((method,p)=>{
      if(method==='Network.requestWillBeSent'){
        let u;try{u=new URL(p.request?.url??'')}catch{return}
        if(u.hostname!==ORIGIN||p.request?.method!=='POST'||
          ![TIKTOK_SELLER_ORDER_LIST,TIKTOK_SELLER_REGISTRY].includes(u.pathname))return;
        requests.set(p.requestId,{
          path:u.pathname,
          sellerId:u.searchParams.get('seller_id')??u.searchParams.get('oec_seller_id'),
        });
      }
      if(method==='Network.loadingFinished'&&requests.has(p.requestId)){
        const info=requests.get(p.requestId);
        tab.send('Network.getResponseBody',{requestId:p.requestId}).then(reply=>{
          try{
            if(reply.base64Encoded)return;
            const json=JSON.parse(reply.body);
            if(info.path===TIKTOK_SELLER_REGISTRY&&!registryPayload){
              registryPayload=json;
            }else if(info.path===TIKTOK_SELLER_ORDER_LIST){
              orderResponses.push({sellerId:info.sellerId,json});
            }
          }catch{}
        }).catch(()=>{});
      }
    });

    await tab.send('Page.navigate',{url:ORDER_PAGE});
    const p1Deadline=Date.now()+timeoutMs;
    while(Date.now()<p1Deadline){
      if(orderResponses.length>=1){
        const rc=orderResponses[0].json?.code;
        if(typeof rc==='number'&&rc!==0)return {outcome:'SESSION_EXPIRED'};
      }
      if(registryPayload&&typeof registryPayload.code==='number'&&registryPayload.code!==0){
        return {outcome:'SESSION_EXPIRED'};
      }
      if(orderResponses.length>=1&&registryPayload)break;
      const probe=await probeTabChallenge(tab);
      const blocked=detectSellerChallengeOrLoginRedirect(probe);
      if(blocked)return {outcome:blocked,currentUrl:probe.currentUrl};
      await pause(350);
    }

    if(!orderResponses.length||!registryPayload){
      const afterProbe=await probeTabChallenge(tab);
      const blocked=detectSellerChallengeOrLoginRedirect(afterProbe);
      if(blocked)return {outcome:blocked,currentUrl:afterProbe.currentUrl};
      throw Error(!orderResponses.length?'SELLER_ORDER_ENDPOINT_NOT_OBSERVED':'SELLER_REGISTRY_ENDPOINT_NOT_OBSERVED');
    }

    const p1Probe=await probeTabChallenge(tab);
    const p1Blocked=detectSellerChallengeOrLoginRedirect({
      ...p1Probe,
      responseCode:orderResponses[0].json?.code??0,
    });
    if(p1Blocked)return {outcome:p1Blocked,currentUrl:p1Probe.currentUrl};

    const sellers=parseSellerCenterSellerRegistry(registryPayload);
    const identity=sellers.find(x=>x.sellerId===orderResponses[0].sellerId&&x.region==='VN');
    if(!identity)return {outcome:'SELLER_IDENTITY_NOT_VERIFIED'};

    const cleanExpected=expectedShopId!==null&&expectedShopId!==undefined?String(expectedShopId).trim():'';
    if(cleanExpected&&identity.sellerId!==cleanExpected){
      return {
        outcome:'SHOP_IDENTITY_MISMATCH',
        expectedShopId:cleanExpected,
        observedShopIdMasked:maskSellerCenterIdentity(identity),
      };
    }

    const allowedSellerIds=sellers.map(x=>x.sellerId);
    const seenOrderIds=new Set();
    const collectedOrders=[];
    const firstParsed=parseSellerCenterOrderPage(orderResponses[0].json,identity.sellerId,allowedSellerIds);
    let lastParsed=firstParsed;
    const firstTotalCount=firstParsed.totalCount;
    for(const o of firstParsed.orders){
      if(collectedOrders.length>=bounds.maxOrders)break;
      if(!seenOrderIds.has(o.orderId)){
        seenOrderIds.add(o.orderId);
        collectedOrders.push(o);
      }
    }
    let pagesFetched=1;

    while(pagesFetched<bounds.maxPages&&collectedOrders.length<bounds.maxOrders&&lastParsed.hasMore){
      await pause(bounds.pageDelayMs);
      const probe=await probeTabChallenge(tab);
      const blockedBeforeClick=detectSellerChallengeOrLoginRedirect(probe);
      if(blockedBeforeClick)return {outcome:blockedBeforeClick,currentUrl:probe.currentUrl};

      const expectedCount=orderResponses.length+1;
      const clickRes=await tab.send('Runtime.evaluate',{
        expression:`(()=>{
          const next=document.querySelector('li.p-pagination-item-next:not(.p-pagination-item-disabled),li.arco-pagination-item-next:not(.p-pagination-item-disabled),button[aria-label*="next" i]:not([disabled])');
          if(!next)return false;
          next.click();
          return true;
        })()`,
        returnByValue:true,
      }).catch(()=>null);
      if(clickRes?.result?.value!==true)break;

      const pageWaitUntil=Date.now()+Math.min(timeoutMs,15000);
      while(Date.now()<pageWaitUntil){
        if(orderResponses.length>=expectedCount)break;
        const pProbe=await probeTabChallenge(tab);
        const pBlocked=detectSellerChallengeOrLoginRedirect(pProbe);
        if(pBlocked)return {outcome:pBlocked,currentUrl:pProbe.currentUrl};
        await pause(300);
      }
      if(orderResponses.length<expectedCount)break;
      const nextRaw=orderResponses[expectedCount-1];
      const nextBlocked=detectSellerChallengeOrLoginRedirect({responseCode:nextRaw.json?.code??0});
      if(nextBlocked)return {outcome:nextBlocked};
      if(nextRaw.sellerId!==identity.sellerId){
        return {
          outcome:'SHOP_IDENTITY_MISMATCH',
          expectedShopId:identity.sellerId,
          observedShopIdMasked:'seller_***',
        };
      }

      lastParsed=parseSellerCenterOrderPage(nextRaw.json,identity.sellerId,allowedSellerIds);
      pagesFetched++;
      for(const o of lastParsed.orders){
        if(collectedOrders.length>=bounds.maxOrders)break;
        if(!seenOrderIds.has(o.orderId)){
          seenOrderIds.add(o.orderId);
          collectedOrders.push(o);
        }
      }
    }

    const attestAt=Date.now();
    const attestation=buildSellerCenterEndpointAttestation({
      identity,
      page:firstParsed,
      verifiedAtEpochMs:attestAt,
      nonce:randomBytes(16).toString('hex'),
    });

    const chunkCap=Math.min(10,SELLER_CENTER_SYNC_BATCH_CAP);
    const chunks=[];
    for(let i=0;i<collectedOrders.length;i+=chunkCap){
      chunks.push(collectedOrders.slice(i,i+chunkCap));
    }
    if(!chunks.length)chunks.push([]);

    const syncBatches=chunks.map((chunkOrders,idx)=>{
      const chunkPage={
        source:'TIKTOK_SELLER_CENTER_PRIVATE_ENDPOINT',
        sellerId:identity.sellerId,
        region:'VN',
        totalCount:firstTotalCount,
        pageCount:chunkOrders.length,
        hasMore:idx<chunks.length-1?true:lastParsed.hasMore,
        nextCursorToken:null,
        orders:chunkOrders,
      };
      const batchAttestation=buildSellerCenterEndpointAttestation({
        identity,
        page:chunkPage,
        verifiedAtEpochMs:Date.now(),
        nonce:randomBytes(16).toString('hex'),
      });
      return {attestation:batchAttestation,page:chunkPage};
    });

    return {
      outcome:'SYNC_READY',
      identity:{sellerId:identity.sellerId,shopName:identity.shopName,region:identity.region},
      shopIdMasked:maskSellerCenterIdentity(identity),
      pagesFetched,
      sellerReportedTotalCount:firstTotalCount,
      hasMore:lastParsed.hasMore,
      ordersCount:collectedOrders.length,
      attestation,
      syncBatches,
    };
  }finally{
    tab?.close();
  }
}
if (process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href) {
  const flag=(name)=>{
    const idx=process.argv.indexOf(name);
    return idx>=0?process.argv[idx+1]:undefined;
  };
  const cdpUrl=flag('--cdp-url')??process.env.OMIHUB_CHROME_CDP_URL;
  const attestProvider=process.argv.includes('--attest-provider');
  const syncOrders=process.argv.includes('--sync-orders');
  const recoverBlocked=process.argv.includes('--recover-blocked');
  const maxPagesRaw=flag('--max-pages');
  const maxOrdersRaw=flag('--max-orders');
  const pageDelayRaw=flag('--page-delay-ms');
  const shopIdHint=flag('--shop-id')??null;
  const omihubOrigin=flag('--omihub-origin')||'https://shophuyvan-analytics.nghiemchihuy.workers.dev';
  const apiBaseUrl=flag('--api-base')||'https://huyvan-worker-api.nghiemchihuy.workers.dev';
  if(!cdpUrl){
    process.stderr.write('TIKTOK_READ_BLOCKED: CDP_URL_REQUIRED\n');
    process.exitCode=2;
  } else if (syncOrders) {
    syncSellerCenterOrdersViaCdp({
      cdpUrl,omihubOrigin,apiBaseUrl,shopIdHint,
      maxPages:maxPagesRaw!==undefined?Number(maxPagesRaw):2,
      maxOrders:maxOrdersRaw!==undefined?Number(maxOrdersRaw):20,
      pageDelayMs:pageDelayRaw!==undefined?Number(pageDelayRaw):800,
    })
      .then(res=>{process.stdout.write(JSON.stringify(res)+'\n');})
      .catch(err=>{
        const code=/^[A-Z][A-Z0-9_]+$/.test(err?.message??'')?err.message:'TIKTOK_SYNC_BLOCKED';
        process.stderr.write('TIKTOK_SYNC_BLOCKED: '+code+'\n');
        process.exitCode=1;
      });
  } else if (attestProvider) {
    attestSellerCenterProviderViaCdp({cdpUrl,omihubOrigin,apiBaseUrl,recoverBlockedSession:recoverBlocked})
      .then(res=>{process.stdout.write(JSON.stringify(res)+'\n');})
      .catch(err=>{
        const code=/^[A-Z][A-Z0-9_]+$/.test(err?.message??'')?err.message:'TIKTOK_ATTEST_BLOCKED';
        process.stderr.write('TIKTOK_ATTEST_BLOCKED: '+code+'\n');
        process.exitCode=1;
      });
  } else {
    readSellerCenterOrderPage({cdpUrl})
      .then(page=>{process.stdout.write(JSON.stringify(summarizeSellerOrderPage(page))+'\n');})
      .catch(err=>{
        // Error code only; never leak raw URL, account identity or HTTP payload.
        const code=/^[A-Z][A-Z0-9_]+$/.test(err?.message??'')?err.message:'TIKTOK_READ_BLOCKED';
        process.stderr.write('TIKTOK_READ_BLOCKED: '+code+'\n');
        process.exitCode=1;
      });
  }
}
