/**
 * R39: one read-only browser-origin Seller Center endpoint reader for new OmiHub.
 * Uses an existing authorized Chrome session; no cookies, secrets, tokens,
 * signed request replay, Partner API, legacy runner or new Worker.
 * Catalog sync uses ordinary same-origin read requests in an already-open authorized tab.
 * Order diagnostics remain passive; no authentication material is extracted.
 */
import {randomBytes,createHmac} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {
  TIKTOK_SELLER_ORDER_LIST, TIKTOK_SELLER_REGISTRY, TIKTOK_SELLER_LOGISTIC_DETAIL, TIKTOK_SELLER_CENTER_PROVIDER_LABEL,
  TIKTOK_SELLER_CATALOG_LIST, TIKTOK_SELLER_STOCK_SKU_LIST,
  TIKTOK_SELLER_STOCK_QUERY_SKU, TIKTOK_SELLER_STOCK_SET_IN_SHOP,
  TIKTOK_SELLER_FINANCE_ORDER_LIST, TIKTOK_SELLER_FINANCE_TRANSACTION_DETAIL, TIKTOK_SELLER_FINANCE_SETTINGS, TIKTOK_SELLER_FULFILLMENT_ORDER_GET,
  parseSellerCenterCatalogPage, parseSellerCenterStockSkuListPage,
  SELLER_CENTER_SYNC_BATCH_CAP,
  parseSellerCenterSellerRegistry, parseSellerCenterOrderPage, parseSellerCenterLogisticDetailResponse,
  resolveVerifiedSellerCenterOmsStatus, buildSellerCenterEndpointAttestation, maskSellerCenterIdentity,
  parseSellerCenterFinanceOrderList, parseSellerCenterFinanceTransactionDetail, parseSellerCenterBuyerPayment,
} from './tiktok-seller-private-readmodel.ts';
import {
  TIKTOK_SELLER_REVERSE_LIST,
  parseSellerCenterReturnsPage,
} from './tiktok-seller-returns-readmodel.ts';

const ORIGIN = 'seller-vn.tiktok.com';
const ORDER_PAGE = 'https://' + ORIGIN + '/order?tab=all&shop_region=VN';
const TIKTOK_SELLER_PACKAGE_VIEW_PRINT = '/api/fulfillment/package_view/unit/print';
const TIKTOK_SELLER_SHIPPING_DOC_GEN = '/api/v1/fulfillment/shipping_doc/generate';
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

const ALLOWED_LABEL_CDN_HOST_RE = /(?:^|\.)(tiktok\.com|tiktokcdn[a-z0-9-]*\.com|byteoversea\.com|ibyteimg\.com|byteimg\.com|ttwstatic\.com)$/i;

function isAllowedTikTokPdfDownloadUrl(rawUrl) {
  try {
    const u = new URL(String(rawUrl || '').trim());
    return u.protocol === 'https:' && !u.username && !u.password && ALLOWED_LABEL_CDN_HOST_RE.test(u.hostname);
  } catch {
    return false;
  }
}

export async function fetchShippingLabelsViaAuthorizedSession(request, {
  shopId,
  orderIds,
  fulfillUnitIdsByOrderId = {},
  maxOrders = 20,
  binaryFetcher = fetch,
  delayMs = 250,
  sleepFn = pause,
} = {}) {
  if (typeof request !== 'function') throw Error('LABEL_FETCH_OPTIONS_INVALID');
  const cleanShopId = typeof shopId === 'string' ? shopId.trim() : '';
  if (!/^\d{10,25}$/.test(cleanShopId)) throw Error('LABEL_FETCH_SHOP_ID_INVALID');
  if (!Array.isArray(orderIds) || orderIds.length === 0) throw Error('ORDER_IDS_REQUIRED');
  const boundedMax = Math.min(20, Math.max(1, Number.isInteger(maxOrders) ? maxOrders : 20));
  const cleanIds = Array.from(new Set(orderIds.map((x) => String(x || '').trim()).filter(Boolean))).slice(0, boundedMax);
  if (!cleanIds.length) throw Error('ORDER_IDS_REQUIRED');

  const readJson = async (reqPath, method, headers, body) => {
    let r;
    try {
      r = await request({ path: reqPath, method, ...(headers ? { headers } : {}), ...(body !== undefined ? { body } : {}) });
    } catch {
      throw Error('LABEL_ENDPOINT_UNAVAILABLE');
    }
    if (r?.status === 401 || r?.status === 403) throw Error('SESSION_EXPIRED');
    if (r?.status === 429) throw Error('LABEL_ENDPOINT_RATE_LIMITED');
    if (r?.status === 408 || r?.status === 504 || r?.timeout === true) throw Error('LABEL_ENDPOINT_TIMEOUT');
    if (r?.status !== 200 || r?.origin !== 'https://seller-vn.tiktok.com' || r?.path !== reqPath) {
      throw Error('LABEL_ENDPOINT_REJECTED');
    }
    return r.data;
  };

  const registryPayload = await readJson(TIKTOK_SELLER_REGISTRY, 'POST', { 'Content-Type': 'application/json' }, '{}');
  if (typeof registryPayload?.code === 'number' && registryPayload.code !== 0) throw Error('SESSION_EXPIRED');
  const sellers = parseSellerCenterSellerRegistry(registryPayload);
  const identity = sellers.find((s) => s.sellerId === cleanShopId && s.region === 'VN') ?? null;
  if (!identity) {
    const otherVn = sellers.find((s) => s.region === 'VN' && s.isVisible !== false) ?? sellers.find((s) => s.region === 'VN') ?? null;
    if (otherVn) {
      const err = Error('SHOP_IDENTITY_MISMATCH');
      err.expectedShopId = cleanShopId;
      err.observedSellerId = otherVn.sellerId;
      err.observedShopIdMasked = maskSellerCenterIdentity(otherVn);
      throw err;
    }
    throw Error('SELLER_IDENTITY_NOT_VERIFIED');
  }

  const unitMetaByOrder = new Map();
  for (const oid of cleanIds) {
    const hintUnit = typeof fulfillUnitIdsByOrderId?.[oid] === 'string' ? fulfillUnitIdsByOrderId[oid].trim() : '';
    if (hintUnit) unitMetaByOrder.set(oid, { fulfillUnitId: hintUnit, scene: 2 });
  }

  const missingIds = cleanIds.filter((id) => !unitMetaByOrder.has(id));
  if (missingIds.length > 0) {
    const qs = new URLSearchParams({ aid: '4068', locale: 'vi-VN', oec_seller_id: identity.sellerId, seller_id: identity.sellerId });
    const getPath = TIKTOK_SELLER_FULFILLMENT_ORDER_GET + '?' + qs.toString();
    const batchLookup = await readJson(
      getPath,
      'POST',
      { 'Content-Type': 'application/json' },
      JSON.stringify({ main_order_id: missingIds })
    ).catch(() => null);
    const listOrders = Array.isArray(batchLookup?.data?.main_orders) ? batchLookup.data.main_orders : [];
    for (const row of listOrders) {
      const oid = String(row?.main_order_id || '').trim();
      const fuId = String(row?.fulfillment_module?.[0]?.fulfill_unit_id || row?.delivery_module?.[0]?.fulfill_unit_id || '').trim();
      const mStatus = Number(row?.order_status_module?.[0]?.main_order_status ?? 0);
      const subStatus = Number(row?.order_status_module?.[0]?.main_sub_order_status ?? 0);
      if (oid && fuId) {
        const scene = mStatus === 101 && (subStatus === 2 || subStatus === 202) ? 2 : mStatus === 102 || mStatus === 103 ? 3 : 1;
        unitMetaByOrder.set(oid, { fulfillUnitId: fuId, scene, mainOrderStatus: mStatus });
      }
    }

    // Fallback: scan up to 3 recent pages of order/list if order/get omitted any fulfill_unit_id
    const stillMissing = cleanIds.filter((id) => !unitMetaByOrder.has(id));
    if (stillMissing.length > 0) {
      const stillSet = new Set(stillMissing);
      let cursor = '';
      for (let p = 0; p < 3 && stillSet.size > 0; p++) {
        const listPath = TIKTOK_SELLER_ORDER_LIST + '?' + qs.toString();
        const rawPage = await readJson(
          listPath,
          'POST',
          { 'Content-Type': 'application/json' },
          JSON.stringify({
            count: 20,
            offset: p * 20,
            pagination_type: 0,
            sort_info: '6',
            search_condition: { condition_list: {} },
            search_cursor: cursor,
            ...(cursor ? { cursor_token: cursor } : {}),
          })
        ).catch(() => null);
        const pageOrders = Array.isArray(rawPage?.data?.main_orders) ? rawPage.data.main_orders : [];
        for (const row of pageOrders) {
          const oid = String(row?.main_order_id || '').trim();
          if (!stillSet.has(oid)) continue;
          const fuId = String(row?.fulfillment_module?.[0]?.fulfill_unit_id || row?.delivery_module?.[0]?.fulfill_unit_id || '').trim();
          const mStatus = Number(row?.order_status_module?.[0]?.main_order_status ?? 0);
          const subStatus = Number(row?.order_status_module?.[0]?.main_sub_order_status ?? 0);
          if (fuId) {
            const scene = mStatus === 101 && (subStatus === 2 || subStatus === 202) ? 2 : mStatus === 102 || mStatus === 103 ? 3 : 1;
            unitMetaByOrder.set(oid, { fulfillUnitId: fuId, scene, mainOrderStatus: mStatus });
            stillSet.delete(oid);
          }
        }
        if (!rawPage?.data?.has_more || !rawPage?.data?.next_cursor_token) break;
        cursor = rawPage.data.next_cursor_token;
      }
    }
  }

  const results = [];
  const qsPrint = new URLSearchParams({ aid: '4068', locale: 'vi-VN', oec_seller_id: identity.sellerId, seller_id: identity.sellerId });
  const printPath = TIKTOK_SELLER_PACKAGE_VIEW_PRINT + '?' + qsPrint.toString();
  const genPath = TIKTOK_SELLER_SHIPPING_DOC_GEN + '?' + qsPrint.toString();

  for (let i = 0; i < cleanIds.length; i++) {
    const orderSn = cleanIds[i];
    const meta = unitMetaByOrder.get(orderSn);
    if (!meta?.fulfillUnitId) {
      results.push({ ok: false, orderSn, errorCode: 'FULFILL_UNIT_NOT_FOUND', errorMessage: 'Chưa có kiện hàng hoặc mã vận đơn trên TikTok Seller Center.' });
      continue;
    }

    const commonOpt = {
      content_type_list: [1],
      template_type: 0,
      op_scene: 1,
      file_prefix: 'Shipping_label',
      request_time: Math.floor(Date.now() / 1000),
      print_option: { tmpl: 0, template_size: 0, layout: [0] },
      print_source: 1,
    };

    let printPayload = await readJson(
      printPath,
      'POST',
      { 'Content-Type': 'application/json' },
      JSON.stringify({ pv_unit_id_list: [meta.fulfillUnitId], scene: meta.scene ?? 2, ...commonOpt })
    ).catch(() => null);

    let docUrl = typeof printPayload?.data?.doc_url === 'string' ? printPayload.data.doc_url.trim() : '';
    let failedItem = Array.isArray(printPayload?.data?.failed_reason) ? printPayload.data.failed_reason[0] : null;

    if (!docUrl && Number(failedItem?.status_code) !== 21042102) {
      const genPayload = await readJson(
        genPath,
        'POST',
        { 'Content-Type': 'application/json' },
        JSON.stringify({ fulfill_unit_id_list: [meta.fulfillUnitId], ...commonOpt })
      ).catch(() => null);
      const genUrl = typeof genPayload?.data?.doc_url === 'string' ? genPayload.data.doc_url.trim() : '';
      if (genUrl) {
        docUrl = genUrl;
      } else if (!failedItem && Array.isArray(genPayload?.data?.failed_reason)) {
        failedItem = genPayload.data.failed_reason[0] || null;
      }
    }

    if (!docUrl) {
      results.push({
        ok: false,
        orderSn,
        errorCode: failedItem?.status_code ? String(failedItem.status_code) : 'TIKTOK_DOC_URL_EMPTY',
        errorMessage: failedItem?.status_msg_text || failedItem?.status_msg || 'Seller Center không trả link tem PDF.',
      });
    } else if (!isAllowedTikTokPdfDownloadUrl(docUrl)) {
      results.push({
        ok: false,
        orderSn,
        errorCode: 'UNTRUSTED_DOC_URL_ORIGIN',
        errorMessage: 'Link PDF trả về không thuộc tên miền CDN TikTok hợp lệ.',
      });
    } else {
      try {
        const pdfRes = await binaryFetcher(docUrl, { redirect: 'error', signal: AbortSignal.timeout(15000) });
        const bytes = new Uint8Array(await pdfRes.arrayBuffer());
        const isPdf = bytes.length >= 4 && bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46;
        if (!pdfRes.ok || !isPdf || bytes.length > 5 * 1024 * 1024) {
          results.push({ ok: false, orderSn, errorCode: 'INVALID_PDF_BYTES', errorMessage: 'Tệp tải về từ TikTok không phải PDF A6 hợp lệ.' });
        } else {
          results.push({
            ok: true,
            orderSn,
            fulfillUnitId: meta.fulfillUnitId,
            pdfBase64: Buffer.from(bytes).toString('base64'),
            byteLength: bytes.length,
          });
        }
      } catch {
        results.push({ ok: false, orderSn, errorCode: 'PDF_DOWNLOAD_FAILED', errorMessage: 'Không tải được file PDF từ CDN TikTok.' });
      }
    }
    if (i < cleanIds.length - 1 && delayMs > 0) await sleepFn(delayMs);
  }

  return {
    identity,
    results,
  };
}

export async function readSellerCenterShippingLabelsBounded({
  cdpUrl,
  shopId,
  orderIds,
  fulfillUnitIdsByOrderId = {},
  maxOrders = 20,
  timeoutMs = 30000,
  tabId,
} = {}) {
  const base = validateLoopbackCdpUrl(cdpUrl);
  const existingTargets = await metadata(base, '/json/list').catch(() => []);
  const existingTab = trySelectExistingAuthorizedSellerTab(existingTargets, { tabId, preferredKind: 'orders' });
  if (!existingTab) {
    throw Error('NO_SELLER_TAB');
  }
  const tab = await attach(checkedCdpSocket(base, existingTab.webSocketDebuggerUrl), timeoutMs + 3000);
  try {
    const request = await createIsolatedWorldSameOriginRequester(tab, timeoutMs, 'omihub-label-read');
    return await fetchShippingLabelsViaAuthorizedSession(request, {
      shopId,
      orderIds,
      fulfillUnitIdsByOrderId,
      maxOrders,
    });
  } finally {
    tab.close();
  }
}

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
  const r = await fetch(base + path, {redirect:'error',signal:AbortSignal.timeout(6500)});
  if (!r.ok) throw Error('CDP_METADATA_UNAVAILABLE');
  return r.json();
}
async function attach(socketUrl, cmdTimeoutMs=30000) {
  const socket = new WebSocket(socketUrl);
  try {
    await new Promise((resolve, reject) => {
      const t = setTimeout(()=>reject(Error('CDP_WS_TIMEOUT')), 5000);
      socket.addEventListener('open', ()=>{clearTimeout(t);resolve();},{once:true});
      socket.addEventListener('error', ()=>{clearTimeout(t);reject(Error('CDP_WS_REFUSED'));},{once:true});
      socket.addEventListener('close', ()=>{clearTimeout(t);reject(Error('CDP_WS_CLOSED'));},{once:true});
    });
  } catch(err) {
    try{socket.close()}catch{}
    throw err;
  }
  let seq=0,closed=false;
  const pending=new Map(),listeners=[];
  const closePending=()=>{
    closed=true;
    for(const p of pending.values()){clearTimeout(p.timer);p.reject(Error('CDP_WS_CLOSED'));}
    pending.clear();listeners.length=0;
  };
  socket.addEventListener('close',closePending);
  socket.addEventListener('error',closePending);
  socket.addEventListener('message', ev=>{
    let message; try {message=JSON.parse(ev.data)} catch {return}
    if (message.id) {
      const p=pending.get(message.id);if(!p)return;pending.delete(message.id);clearTimeout(p.timer);
      message.error?p.reject(Error('CDP_COMMAND_REJECTED')):p.resolve(message.result??{});
    } else if (message.method) {
      for (const cb of listeners) { try {cb(message.method,message.params??{})} catch {} }
    }
  });
  return {
    send(method,params={}){
      return new Promise((resolve,reject)=>{
        if(closed||socket.readyState!==WebSocket.OPEN){reject(Error('CDP_WS_CLOSED'));return;}
        const id=++seq;
        const timer=setTimeout(()=>{pending.delete(id);reject(Error('CDP_COMMAND_TIMEOUT'));},cmdTimeoutMs);
        pending.set(id,{resolve,reject,timer});
        try{socket.send(JSON.stringify({id,method,params}));}
        catch{clearTimeout(timer);pending.delete(id);reject(Error('CDP_COMMAND_SEND_FAILED'));}
      });
    },
    on(cb){if(!closed)listeners.push(cb)},
    close(){closePending();try{socket.close()}catch{}},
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
const CATALOG_INGRESS='/api/internal/tiktok-bridge/catalog-page';
const scalar=v=>typeof v==='string'||typeof v==='number'||typeof v==='boolean'?v:undefined;

function projectPriceObject(value){
  if(!value||typeof value!=='object'||Array.isArray(value))return undefined;
  const out={};
  for(const k of ['region','currency','sale_price','list_price','price','price_val','min_price','max_price','min_sale_price','max_sale_price']){
    const v=scalar(value[k]);
    if(v!==undefined)out[k]=v;
  }
  for(const nested of ['min','max','min_price','max_price']){
    if(value[nested]&&typeof value[nested]==='object'&&!Array.isArray(value[nested])){
      const sub=projectPriceObject(value[nested]);
      if(sub&&Object.keys(sub).length>0)out[nested]=sub;
    }
  }
  return Object.keys(out).length>0?out:undefined;
}

function resolveCatalogEndpoint(endpoint,catalogMode){
  if(endpoint===TIKTOK_SELLER_STOCK_SKU_LIST||catalogMode==='stock_sku_list')return TIKTOK_SELLER_STOCK_SKU_LIST;
  if((endpoint===undefined||endpoint===TIKTOK_SELLER_CATALOG_LIST)&&(catalogMode===undefined||catalogMode==='products_list')){
    return TIKTOK_SELLER_CATALOG_LIST;
  }
  throw Error('CATALOG_COLLECTOR_OPTIONS_INVALID');
}

/** Select one unambiguous primary Seller Center tab on https://seller-vn.tiktok.com.
 * When tabId is omitted and multiple same-origin tabs are open, prefer a single tab in
 * the highest workspace tier (/product, /order, /homepage, /message for catalog;
 * /order, /product, /homepage, /message for orders) so an open chat tab does not block sync.
 * Still fails closed on 0 same-origin tabs, login/challenge pages, cross-origin, or duplicate same-tier tabs.
 */
export function selectPrimarySellerCenterTab(pageTargets,{tabId,preferredKind='catalog'}={}){
  const list=Array.isArray(pageTargets)?pageTargets:[];
  const validPages=list.filter(p=>p&&p.type==='page'&&typeof p.webSocketDebuggerUrl==='string'&&p.webSocketDebuggerUrl.length>0);
  if(tabId!==undefined){
    if(typeof tabId!=='string'||!tabId)throw Error('CATALOG_COLLECTOR_OPTIONS_INVALID');
    const matched=validPages.filter(p=>{
      if(p.id!==tabId)return false;
      try{return new URL(p.url).origin==='https://seller-vn.tiktok.com';}catch{return false;}
    });
    if(matched.length===0)throw Error('CATALOG_SESSION_TAB_REQUIRED');
    if(matched.length>1)throw Error('CATALOG_SESSION_TAB_AMBIGUOUS');
    if(detectSellerChallengeOrLoginRedirect({currentUrl:matched[0].url}))throw Error('CATALOG_SESSION_REAUTH_REQUIRED');
    return matched[0];
  }
  const sameOrigin=validPages.filter(p=>{
    try{return new URL(p.url).origin==='https://seller-vn.tiktok.com';}catch{return false;}
  });
  if(sameOrigin.length===0)throw Error('CATALOG_SESSION_TAB_REQUIRED');
  const authorized=sameOrigin.filter(p=>detectSellerChallengeOrLoginRedirect({currentUrl:p.url})===null);
  if(authorized.length===0)throw Error('CATALOG_SESSION_REAUTH_REQUIRED');
  if(authorized.length===1)return authorized[0];
  const tiers=preferredKind==='orders'
    ? ['/order','/product','/homepage','/message']
    : ['/product','/order','/homepage','/message'];
  const matchesPrefix=(rawUrl,prefix)=>{
    try{
      const pathname=new URL(rawUrl).pathname.toLowerCase();
      return pathname===prefix||pathname.startsWith(prefix+'/');
    }catch{return false;}
  };
  for(const prefix of tiers){
    const matches=authorized.filter(p=>matchesPrefix(p.url,prefix));
    if(matches.length===1)return matches[0];
    if(matches.length>1)throw Error('CATALOG_SESSION_TAB_AMBIGUOUS');
  }
  throw Error('CATALOG_SESSION_TAB_AMBIGUOUS');
}

function trySelectExistingAuthorizedSellerTab(pageTargets,{tabId,preferredKind='orders'}={}){
  try{
    return selectPrimarySellerCenterTab(pageTargets,{tabId,preferredKind});
  }catch{
    return null;
  }
}

/** Keep only fields consumed by the catalog parser. Never forward request headers, registry contents or raw response extras. */
export function buildObservedCatalogEnvelope(raw,registry,{shopId,expectedPage,expectedRevision,restart=false,observedAt=Date.now(),endpoint=TIKTOK_SELLER_CATALOG_LIST,pageSize=50}){
  if(typeof shopId!=='string'||!/^\d{1,64}$/.test(shopId)||!Number.isSafeInteger(expectedPage)||expectedPage<1||
    !Number.isSafeInteger(expectedRevision)||expectedRevision<0||expectedRevision>=Number.MAX_SAFE_INTEGER||
    !Number.isInteger(pageSize)||pageSize<1||pageSize>50||
    typeof restart!=='boolean'||!Number.isSafeInteger(observedAt))throw Error('CATALOG_COLLECTOR_OPTIONS_INVALID');
  const targetEndpoint=resolveCatalogEndpoint(endpoint);
  const sellers=parseSellerCenterSellerRegistry(registry);
  const seller=sellers.find(s=>s.sellerId===shopId&&s.region==='VN'&&s.isVisible===true);
  if(!seller)throw Error('CATALOG_COLLECTOR_SELLER_UNVERIFIED');

  if(targetEndpoint===TIKTOK_SELLER_STOCK_SKU_LIST){
    const parsed=parseSellerCenterStockSkuListPage(raw,shopId,sellers,expectedPage,pageSize);
    const container=raw?.data&&Array.isArray(raw.data.skus)?raw.data:raw;
    const byPair=new Map(parsed.products.map(v=>[v.externalItemId+':'+v.externalVariantId,v]));
    const skus=container.skus.map(row=>{
      const variant=byPair.get(String(row.product_id)+':'+String(row.sku_id));
      const projectedPrice=projectPriceObject(row.base_price);
      const projectedRegions=Array.isArray(row.region_prices)
        ? row.region_prices.map(projectPriceObject).filter(Boolean)
        : undefined;
      return {
        sku_id:row.sku_id,
        product_id:row.product_id,
        product_title:scalar(row.product_title??row.product_name),
        seller_sku:scalar(row.seller_sku),
        properties:(row.properties??[]).map(p=>({
          id:scalar(p.id),
          name:scalar(p.name),
          value_id:scalar(p.value_id),
          value_name:scalar(p.value_name),
        })),
        images:variant?.imageUrl?[{thumb_url_list:[variant.imageUrl]}]:[],
        ...(variant?.itemImageUrl&&variant.itemImageUrl!==variant.imageUrl
          ? {product_image:{thumb_url_list:[variant.itemImageUrl]}}
          : {}),
        warehouse_stock_list:(row.warehouse_stock_list??[]).map(w=>({
          warehouse_id:scalar(w.warehouse_id),
          warehouse_name:scalar(w.warehouse_name),
          total_quantity:scalar(w.total_quantity),
          in_shop_stock:scalar(w.in_shop_stock),
          warehouse_source:scalar(w.warehouse_source),
          is_stock_edit_prohibited:scalar(w.is_stock_edit_prohibited),
          stock_sale_type:scalar(w.stock_sale_type),
        })),
        open_quantity:scalar(row.open_quantity),
        warehouse_total_quantity:scalar(row.warehouse_total_quantity),
        status:scalar(row.status),
        ...(projectedPrice?{base_price:projectedPrice}:{}),
        ...(projectedRegions&&projectedRegions.length?{region_prices:projectedRegions}:{}),
      };
    });
    const catalog={code:0,data:{page:expectedPage,size:pageSize,total_sku_count:container.total_sku_count,skus}};
    const reduced=parseSellerCenterStockSkuListPage(catalog,shopId,sellers,expectedPage,pageSize);
    if(JSON.stringify(parsed)!==JSON.stringify(reduced))throw Error('CATALOG_COLLECTOR_PROJECTION_MISMATCH');
    return {purpose:'TIKTOK_CATALOG_PAGE_V1',shopId,expectedRevision,restart,origin:'https://seller-vn.tiktok.com',
      endpoint:TIKTOK_SELLER_STOCK_SKU_LIST,httpStatus:200,observedAt,seller:{sellerId:shopId,region:'VN',isVisible:true},catalog};
  }

  const parsed=parseSellerCenterCatalogPage(raw,shopId,sellers,expectedPage);
  const data=raw.data;
  const byPair=new Map(parsed.products.map(v=>[v.externalItemId+':'+v.externalVariantId,v]));
  const items=data.products.map(item=>{
    const itemVariants=parsed.products.filter(v=>v.externalItemId===item.product_id);
    const parentImg=itemVariants.find(v=>v.itemImageUrl)?.itemImageUrl;
    const parentBasePrice=projectPriceObject(item.base_price);
    const parentPriceRange=projectPriceObject(item.price_range);
    const parentMinPrice=projectPriceObject(item.min_price)??scalar(item.min_price);
    const parentMaxPrice=projectPriceObject(item.max_price)??scalar(item.max_price);
    return {
      product_id:item.product_id,seller_id:item.seller_id,region:{code:item.region.code},
      product_name:item.product_name,product_status:scalar(item.product_status),
      total_sku_count:item.total_sku_count,is_multi_warehouse:scalar(item.is_multi_warehouse),
      ...(scalar(item.currency)!==undefined?{currency:scalar(item.currency)}:{}),
      ...(parentBasePrice?{base_price:parentBasePrice}:{}),
      ...(parentPriceRange?{price_range:parentPriceRange}:{}),
      ...(parentMinPrice!==undefined?{min_price:parentMinPrice}:{}),
      ...(parentMaxPrice!==undefined?{max_price:parentMaxPrice}:{}),
      image:{thumb_url_list:parentImg?[parentImg]:[]},
      skus:item.skus.map(s=>{
        const variant=byPair.get(String(item.product_id)+':'+String(s.id));
        const skuBasePrice=projectPriceObject(s.base_price);
        const skuRegionPrices=Array.isArray(s.region_prices)
          ? s.region_prices.map(projectPriceObject).filter(Boolean)
          : undefined;
        return {
          id:s.id,seller_sku:scalar(s.seller_sku),
          properties:(s.properties??[]).map(p=>({value_name:scalar(p.value_name)})),
          ...(skuBasePrice?{base_price:skuBasePrice}:{}),
          ...(skuRegionPrices&&skuRegionPrices.length?{region_prices:skuRegionPrices}:{}),
          ...(variant?.imageUrl&&variant.imageUrl!==parentImg?{image:{thumb_url_list:[variant.imageUrl]}}:{}),
          quantities:(s.quantities??[]).map(q=>({available_quantity:scalar(q.available_quantity)})),
        };
      }),
    };
  });
  const catalog={code:0,data:{page_number:data.page_number,page_size:data.page_size,total_product_count:data.total_product_count,products:items}};
  const reduced=parseSellerCenterCatalogPage(catalog,shopId,sellers,expectedPage);
  if(JSON.stringify(parsed)!==JSON.stringify(reduced))throw Error('CATALOG_COLLECTOR_PROJECTION_MISMATCH');
  return {purpose:'TIKTOK_CATALOG_PAGE_V1',shopId,expectedRevision,restart,origin:'https://seller-vn.tiktok.com',
    endpoint:TIKTOK_SELLER_CATALOG_LIST,httpStatus:200,observedAt,seller:{sellerId:shopId,region:'VN',isVisible:true},catalog};
}

/** Observe normal browser requests in one owned tab. No request replay or session credential access. */
export function observeCatalogResponses(tab,expectedPage){
  const requests=new Map(), pending=new Set();
  let registry=null, catalog=null, failed=false;
  tab.on((method,p)=>{
    if(method==='Network.requestWillBeSent'){
      const id=p.requestId;
      if(p.redirectResponse){requests.delete(id);return;}
      let u;try{u=new URL(p.request?.url??'')}catch{return;}
      if(u.origin!=='https://seller-vn.tiktok.com')return;
      const path=u.pathname,m=p.request?.method;
      if(!((path===TIKTOK_SELLER_REGISTRY&&m==='POST')||(path===TIKTOK_SELLER_CATALOG_LIST&&m==='GET'&&u.searchParams.get('page_number')===String(expectedPage))))return;
      if(requests.size>=32){failed=true;return;}
      requests.set(id,{path,ok:false});
    }else if(method==='Network.responseReceived'){
      const entry=requests.get(p.requestId);if(!entry)return;
      let u;try{u=new URL(p.response?.url??'')}catch{return;}
      entry.ok=u.origin==='https://seller-vn.tiktok.com'&&u.pathname===entry.path&&p.response?.status===200&&
        (entry.path!==TIKTOK_SELLER_CATALOG_LIST||u.searchParams.get('page_number')===String(expectedPage));
    }else if(method==='Network.loadingFailed'){
      requests.delete(p.requestId);
    }else if(method==='Network.loadingFinished'){
      const entry=requests.get(p.requestId);requests.delete(p.requestId);
      if(!entry?.ok||pending.has(p.requestId))return;
      if(p.encodedDataLength>1024*1024){failed=true;return;}
      if(pending.size>=8){failed=true;return;}
      pending.add(p.requestId);
      tab.send('Network.getResponseBody',{requestId:p.requestId}).then(reply=>{
        if(reply.base64Encoded||typeof reply.body!=='string'||Buffer.byteLength(reply.body)>1024*1024){failed=true;return;}
        const data=JSON.parse(reply.body);
        if(entry.path===TIKTOK_SELLER_REGISTRY){
          if(registry!==null&&JSON.stringify(registry)!==JSON.stringify(data)){failed=true;return;}
          registry=data;
        }else{
          if(catalog!==null&&JSON.stringify(catalog)!==JSON.stringify(data)){failed=true;return;}
          catalog=data;
        }
      }).catch(()=>{failed=true;}).finally(()=>pending.delete(p.requestId));
    }
  });
  return {result(){if(failed)throw Error('CATALOG_COLLECTOR_OBSERVATION_FAILED');return registry&&catalog&&pending.size===0?{registry,catalog}:null;}};
}

function checkedCdpSocket(base,value){
  const endpoint=new URL(base),u=new URL(value);
  if(u.protocol!=='ws:'||u.hostname!==endpoint.hostname||u.port!==endpoint.port||u.username||u.password||u.search||u.hash)
    throw Error('CDP_SOCKET_LOOPBACK_MISMATCH');
  return u.href;
}

/** Build isolated-world same-origin fetch runner on an already-open Seller Center tab.
 * Never accesses cookies, localStorage, sessionStorage or auth tokens; browser handles same-origin credentials.
 */
export async function createIsolatedWorldSameOriginRequester(tab,timeoutMs,worldName='omihub-catalog-read'){
  const originWaitMs=Math.min(8000,Math.max(50,Math.floor(Number(timeoutMs||15000)/3)));
  const pollIntervalMs=Math.min(250,Math.max(25,Math.floor(originWaitMs/4)));
  const deadline=Date.now()+originWaitMs;
  let tree=await tab.send('Page.getFrameTree');
  let frame=tree.frameTree?.frame;
  let rawUrl=String(frame?.url||'').trim();
  while((!frame?.id||!rawUrl||rawUrl==='about:blank'||rawUrl.startsWith('chrome://'))&&Date.now()<deadline){
    await pause(pollIntervalMs);
    tree=await tab.send('Page.getFrameTree');
    frame=tree.frameTree?.frame;
    rawUrl=String(frame?.url||'').trim();
  }
  if(!frame?.id)throw Error('CATALOG_SESSION_ORIGIN_MISMATCH');
  let frameOrigin='';
  try{frameOrigin=new URL(rawUrl).origin;}catch{throw Error('CATALOG_SESSION_ORIGIN_MISMATCH');}
  if(frameOrigin!=='https://seller-vn.tiktok.com')throw Error('CATALOG_SESSION_ORIGIN_MISMATCH');
  if(detectSellerChallengeOrLoginRedirect({currentUrl:rawUrl}))throw Error('CATALOG_SESSION_REAUTH_REQUIRED');
  const world=await tab.send('Page.createIsolatedWorld',{frameId:frame.id,worldName});
  if(!Number.isInteger(world.executionContextId))throw Error('CATALOG_SESSION_CONTEXT_REQUIRED');
  return async({path,method='GET',headers,body})=>{
    const expression='('+async function(args){
      if(location.origin!=='https://seller-vn.tiktok.com')return {status:0};
      const url=new URL(args.path,location.origin);
      if(url.origin!==location.origin)return {status:0};
      const init={
        method:args.method,
        credentials:'same-origin',
        redirect:'error',
        cache:'no-store',
        signal:AbortSignal.timeout(args.timeoutMs),
      };
      if(args.headers&&typeof args.headers==='object')init.headers=args.headers;
      if(args.body!==undefined)init.body=args.body;
      let response;
      try{
        response=await fetch(url.href,init);
      }catch(err){
        if(err&&(err.name==='TimeoutError'||err.name==='AbortError'))return {status:504,timeout:true};
        throw err;
      }
      if(response.status!==200)return {status:response.status};
      if(response.url!==url.href||!response.body)return {status:0};
      const reader=response.body.getReader(),decoder=new TextDecoder('utf-8',{fatal:true});
      let size=0,text='';
      while(true){
        const part=await reader.read();if(part.done)break;
        size+=part.value.byteLength;
        if(size>1048576){await reader.cancel();return {status:0};}
        text+=decoder.decode(part.value,{stream:true});
      }
      text+=decoder.decode();
      return {status:response.status,origin:url.origin,path:url.pathname+url.search,data:JSON.parse(text)};
    }.toString()+')('+JSON.stringify({
      path,
      method,
      ...(headers?{headers}:{}),
      ...(body!==undefined?{body}:{}),
      timeoutMs,
    })+')';
    const result=await tab.send('Runtime.evaluate',{expression,contextId:world.executionContextId,awaitPromise:true,returnByValue:true});
    if(result.exceptionDetails)throw Error('CATALOG_ENDPOINT_UNAVAILABLE');
    return result.result?.value;
  };
}

/** Endpoint-first reader. The trusted local session transport owns authentication.
 * Supports both GET /api/v1/product/local/products/list (with live-verified non-auth params)
 * and POST /api/v1/product/stock/sku/list?oec_seller_id=<shopId> (full-variant SKU list).
 * POST /api/v1/seller/workbench/get_all_sellers always sends Content-Type: application/json and body '{}'.
 */
export async function readCatalogViaAuthorizedSession(request,{shopId,expectedPage=1,expectedRevision,restart=false,pageSize=50,endpoint,catalogMode}){
  if(typeof request!=='function'||!/^\d{1,64}$/.test(shopId??'')||
    !Number.isSafeInteger(expectedPage)||expectedPage<1||!Number.isInteger(pageSize)||pageSize<1||pageSize>50||
    !Number.isSafeInteger(expectedRevision)||expectedRevision<0||expectedRevision>=Number.MAX_SAFE_INTEGER||
    typeof restart!=='boolean')throw Error('CATALOG_COLLECTOR_OPTIONS_INVALID');
  const targetEndpoint=resolveCatalogEndpoint(endpoint,catalogMode);
  const read=async(path,method,headers,body)=>{
    let r;
    try{
      r=await request({
        path,
        method,
        ...(headers?{headers}:{}),
        ...(body!==undefined?{body}:{}),
      });
    }catch(err){
      if(err?.message==='CATALOG_ENDPOINT_TIMEOUT')throw err;
      throw Error('CATALOG_ENDPOINT_UNAVAILABLE');
    }
    if(r?.status===401||r?.status===403)throw Error('CATALOG_SESSION_REAUTH_REQUIRED');
    if(r?.status===429)throw Error('CATALOG_RATE_LIMITED');
    if(r?.status===408||r?.status===504||r?.timeout===true)throw Error('CATALOG_ENDPOINT_TIMEOUT');
    if(r?.status!==200||r?.origin!=='https://seller-vn.tiktok.com'||r?.path!==path)
      throw Error('CATALOG_ENDPOINT_REJECTED');
    return r.data;
  };
  // Verified live on VN Seller Center: get_all_sellers requires Content-Type: application/json and body '{}'.
  const registry=await read(TIKTOK_SELLER_REGISTRY,'POST',{'Content-Type':'application/json'},'{}');
  const sellers=parseSellerCenterSellerRegistry(registry);
  if(!sellers.some(s=>s.sellerId===shopId&&s.region==='VN'&&s.isVisible===true))
    throw Error('CATALOG_COLLECTOR_SELLER_UNVERIFIED');

  if(targetEndpoint===TIKTOK_SELLER_STOCK_SKU_LIST){
    const stockQuery=new URLSearchParams({oec_seller_id:shopId});
    const stockPath=TIKTOK_SELLER_STOCK_SKU_LIST+'?'+stockQuery.toString();
    const raw=await read(
      stockPath,
      'POST',
      {'Content-Type':'application/json'},
      JSON.stringify({search_condition:{},page:expectedPage,size:pageSize}),
    );
    return buildObservedCatalogEnvelope(raw,registry,{shopId,expectedPage,expectedRevision,restart,endpoint:TIKTOK_SELLER_STOCK_SKU_LIST,pageSize});
  }

  const params=new URLSearchParams({
    page_number:String(expectedPage),
    page_size:String(pageSize),
    profile:'1',
    tab_id:'2',
    sku_number:'1',
    product_sort_fields:'3',
    product_sort_types:'0',
    same_product_page_size:'3',
    oec_seller_id:shopId,
    seller_id:shopId,
  });
  const raw=await read(TIKTOK_SELLER_CATALOG_LIST+'?'+params.toString(),'GET');
  if(raw?.data?.page_size!==pageSize)throw Error('CATALOG_ENDPOINT_PAGE_SIZE_MISMATCH');
  return buildObservedCatalogEnvelope(raw,registry,{shopId,expectedPage,expectedRevision,restart,endpoint:TIKTOK_SELLER_CATALOG_LIST,pageSize});
}

/** Use an already-open, explicitly authorized Seller Center tab; no creation, navigation,
 * focus, reload, clicks or auth extraction. Ordinary same-origin browser fetch is the only
 * transport. Supports both products/list and stock/sku/list cleanly. */
export async function readSellerCenterCatalogEnvelope({cdpUrl,shopId,expectedPage=1,expectedRevision,restart=false,pageSize=50,endpoint,catalogMode,tabId,timeoutMs=20000}){
  const base=validateLoopbackCdpUrl(cdpUrl);
  if(!Number.isInteger(timeoutMs)||timeoutMs<7000||timeoutMs>60000||
    (tabId!==undefined&&(typeof tabId!=='string'||!tabId)))throw Error('CATALOG_COLLECTOR_OPTIONS_INVALID');
  const targetEndpoint=resolveCatalogEndpoint(endpoint,catalogMode);
  const selectedTab=selectPrimarySellerCenterTab(await metadata(base,'/json/list'),{tabId,preferredKind:'catalog'});
  const tab=await attach(checkedCdpSocket(base,selectedTab.webSocketDebuggerUrl),timeoutMs+3000);
  try{
    const request=await createIsolatedWorldSameOriginRequester(tab,timeoutMs,'omihub-catalog-read');
    return await readCatalogViaAuthorizedSession(request,{shopId,expectedPage,expectedRevision,restart,pageSize,endpoint:targetEndpoint});
  }finally{tab.close();}
}

/** Endpoint-first TikTok Seller Center order reader over an authorized same-origin transport.
 * Uses POST /api/v1/seller/workbench/get_all_sellers (JSON '{}') + POST /api/fulfillment/order/list
 * with zero tab creation, navigation, reloads, or UI clicks.
 */
export async function readOrdersViaAuthorizedSession(request,{
  expectedShopId=null,
  maxPages=2,
  maxOrders=20,
  pageDelayMs=800,
  startOffset=0,
  sleepFn=pause,
}={}){
  if(typeof request!=='function')throw Error('ORDER_ENDPOINT_OPTIONS_INVALID');
  const bounds=validateBoundedSyncOptions({maxPages,maxOrders,pageDelayMs,startOffset});
  const readJson=async(path,method,headers,body)=>{
    let r;
    try{
      r=await request({path,method,...(headers?{headers}:{}),...(body!==undefined?{body}:{})});
    }catch{
      throw Error('ORDER_ENDPOINT_UNAVAILABLE');
    }
    if(r?.status===401||r?.status===403)throw Error('SESSION_EXPIRED');
    if(r?.status===429)throw Error('ORDER_ENDPOINT_RATE_LIMITED');
    if(r?.status===408||r?.status===504||r?.timeout===true)throw Error('ORDER_ENDPOINT_TIMEOUT');
    if(r?.status!==200||r?.origin!=='https://seller-vn.tiktok.com'||r?.path!==path){
      throw Error('ORDER_ENDPOINT_REJECTED');
    }
    return r.data;
  };
  const registryPayload=await readJson(TIKTOK_SELLER_REGISTRY,'POST',{'Content-Type':'application/json'},'{}');
  if(typeof registryPayload?.code==='number'&&registryPayload.code!==0)throw Error('SESSION_EXPIRED');
  const sellers=parseSellerCenterSellerRegistry(registryPayload);
  const cleanExpected=expectedShopId!==null&&expectedShopId!==undefined?String(expectedShopId).trim():'';
  const vnSellers=sellers.filter(s=>s.region==='VN'&&s.isVisible!==false);
  let identity=null;
  if(cleanExpected){
    identity=vnSellers.find(s=>s.sellerId===cleanExpected)??null;
    if(!identity){
      const otherVn=vnSellers[0]??sellers.find(s=>s.region==='VN')??null;
      if(otherVn){
        const err=Error('SHOP_IDENTITY_MISMATCH');
        err.expectedShopId=cleanExpected;
        err.observedSellerId=otherVn.sellerId;
        err.observedShopIdMasked=maskSellerCenterIdentity(otherVn);
        throw err;
      }
      throw Error('SELLER_IDENTITY_NOT_VERIFIED');
    }
  }else{
    if(vnSellers.length!==1)throw Error('SELLER_IDENTITY_NOT_VERIFIED');
    identity=vnSellers[0];
  }

  const allowedSellerIds=sellers.map(s=>s.sellerId);
  const seenOrderIds=new Set();
  const collectedOrders=[];
  const pageCountLimit=bounds.startOffset>0||bounds.maxOrders>20?Math.min(50,bounds.maxOrders):Math.min(20,bounds.maxOrders);
  let pagesFetched=0;
  let firstParsed=null;
  let lastParsed=null;
  let cursorToken=null;

  while(pagesFetched<bounds.maxPages&&collectedOrders.length<bounds.maxOrders){
    if(pagesFetched>0)await sleepFn(bounds.pageDelayMs);
    const qs=new URLSearchParams({aid:'4068',locale:'vi-VN',oec_seller_id:identity.sellerId,seller_id:identity.sellerId});
    const orderPath=TIKTOK_SELLER_ORDER_LIST+'?'+qs.toString();
    const reqBody={
      count:pageCountLimit,
      offset:bounds.startOffset+pagesFetched*pageCountLimit,
      pagination_type:0,
      sort_info:'6',
      search_condition:{condition_list:{}},
      search_cursor:cursorToken||'',
      ...(cursorToken?{cursor_token:cursorToken}:{}),
    };
    let rawOrderPage;
    try{
      rawOrderPage=await readJson(orderPath,'POST',{'Content-Type':'application/json'},JSON.stringify(reqBody));
    }catch(err){
      if(err&&!err.observedSellerId)err.observedSellerId=identity.sellerId;
      throw err;
    }
    if(typeof rawOrderPage?.code==='number'&&rawOrderPage.code!==0){
      const err=Error('SESSION_EXPIRED');
      err.observedSellerId=identity.sellerId;
      throw err;
    }
    const parsed=parseSellerCenterOrderPage(rawOrderPage,identity.sellerId,allowedSellerIds);
    if(!firstParsed)firstParsed=parsed;
    lastParsed=parsed;
    pagesFetched++;
    for(const o of parsed.orders){
      if(collectedOrders.length>=bounds.maxOrders)break;
      if(!seenOrderIds.has(o.orderId)){
        seenOrderIds.add(o.orderId);
        collectedOrders.push(o);
      }
    }
    if(!parsed.hasMore)break;
    cursorToken=parsed.nextCursorToken;
  }

  return {
    identity,
    firstParsed,
    orders:collectedOrders,
    pagesFetched,
    startOffset:bounds.startOffset,
    nextOffset:bounds.startOffset+collectedOrders.length,
    sellerReportedTotalCount:firstParsed?.totalCount??0,
    hasMore:Boolean(lastParsed?.hasMore),
    transport:'ENDPOINT_FIRST',
  };
}

/** Endpoint-first TikTok Seller Center logistics detail reader over an authorized same-origin transport.
 * Uses POST /api/v1/seller/workbench/get_all_sellers + GET /api/v1/fulfillment/logistic_detail/list
 * with zero tab creation, navigation, reloads, or UI clicks.
 */
export async function readLogisticDetailsViaAuthorizedSession(request,{
  orderIds,
  shopIdHint=null,
  maxOrders=10,
  delayMs=1100,
  sleepFn=pause,
}={}){
  if(typeof request!=='function')throw Error('LOGISTIC_DETAIL_OPTIONS_INVALID');
  if(!Array.isArray(orderIds)||orderIds.length===0)throw Error('ORDER_IDS_REQUIRED');
  if(!Number.isInteger(maxOrders)||maxOrders<1||maxOrders>10)throw Error('LOGISTIC_DETAIL_BOUNDS_INVALID');
  if(!Number.isInteger(delayMs)||delayMs<500||delayMs>15000)throw Error('LOGISTIC_DETAIL_DELAY_INVALID');
  const cleanIds=Array.from(new Set(orderIds.map(x=>String(x||'').trim()).filter(Boolean))).slice(0,maxOrders);
  if(!cleanIds.length)throw Error('ORDER_IDS_REQUIRED');

  const readJson=async(path,method,headers,body)=>{
    let r;
    try{
      r=await request({path,method,...(headers?{headers}:{}),...(body!==undefined?{body}:{})});
    }catch{
      throw Error('LOGISTIC_DETAIL_UNAVAILABLE');
    }
    if(r?.status===401||r?.status===403)throw Error('SESSION_EXPIRED');
    if(r?.status===429)throw Error('LOGISTIC_DETAIL_RATE_LIMITED');
    if(r?.status===408||r?.status===504||r?.timeout===true)throw Error('LOGISTIC_DETAIL_TIMEOUT');
    if(r?.status!==200||r?.origin!=='https://seller-vn.tiktok.com'||r?.path!==path){
      throw Error('LOGISTIC_DETAIL_REJECTED');
    }
    return r.data;
  };
  const registryPayload=await readJson(TIKTOK_SELLER_REGISTRY,'POST',{'Content-Type':'application/json'},'{}');
  if(typeof registryPayload?.code==='number'&&registryPayload.code!==0)throw Error('SESSION_EXPIRED');
  const sellers=parseSellerCenterSellerRegistry(registryPayload);
  const cleanHint=typeof shopIdHint==='string'&&shopIdHint.trim()?shopIdHint.trim():null;
  const vnIdentity=cleanHint
    ?(sellers.find(x=>x.sellerId===cleanHint&&x.region==='VN')??null)
    :(sellers.find(x=>x.region==='VN'&&x.isVisible!==false)??sellers.find(x=>x.region==='VN')??null);
  if(cleanHint&&!vnIdentity)throw Error('SELLER_IDENTITY_MISMATCH');

  const details=[];
  for(let idx=0;idx<cleanIds.length;idx++){
    const orderId=cleanIds[idx];
    const params=new URLSearchParams({main_order_id:orderId});
    if(vnIdentity?.sellerId){
      params.set('oec_seller_id',vnIdentity.sellerId);
      params.set('seller_id',vnIdentity.sellerId);
    }
    let rawJson=await readJson(TIKTOK_SELLER_LOGISTIC_DETAIL+'?'+params.toString(),'GET');
    let parsed=parseSellerCenterLogisticDetailResponse(rawJson,orderId);
    if(parsed.ok===false&&/TIKTOK_SELLER_CODE_10000/i.test(String(parsed.error||''))){
      await sleepFn(Math.max(delayMs*2,2200));
      rawJson=await readJson(TIKTOK_SELLER_LOGISTIC_DETAIL+'?'+params.toString(),'GET');
      parsed=parseSellerCenterLogisticDetailResponse(rawJson,orderId);
    }
    details.push({
      mainOrderId:orderId,
      observed:Boolean(rawJson),
      payload:rawJson,
      parsed,
    });
    if(idx<cleanIds.length-1)await sleepFn(delayMs);
  }

  return {
    status:'LIVE_READ_ONLY',
    sourceEndpoint:TIKTOK_SELLER_LOGISTIC_DETAIL,
    transport:'ENDPOINT_FIRST',
    sellerId:vnIdentity?.sellerId??null,
    sellerIdMasked:vnIdentity?maskSellerCenterIdentity(vnIdentity):null,
    details,
    d1Writes:0,
    sellerSideWrites:0,
  };
}

/** Dedicated key stays in the local process. Only the configured Core destination may receive a signed page. */
export async function postObservedCatalogEnvelope(envelope,{apiBaseUrl,collectorKey,fetcher=fetch}){
  const origin=validateHttpOrigin(apiBaseUrl,'CATALOG_CORE_ORIGIN');
  if(!['https://huyvan-worker-api.nghiemchihuy.workers.dev'].includes(origin)&&
    !['localhost','127.0.0.1'].includes(new URL(origin).hostname))throw Error('CATALOG_CORE_ORIGIN_DENIED');
  if(typeof collectorKey!=='string'||collectorKey.length<32)throw Error('CATALOG_COLLECTOR_NOT_CONFIGURED');
  const rawBody=JSON.stringify(envelope);
  if(Buffer.byteLength(rawBody)>1024*1024)throw Error('CATALOG_BODY_TOO_LARGE');
  const timestamp=String(Math.floor(Date.now()/1000)),nonce=randomBytes(16).toString('hex');
  const signature=createHmac('sha256',collectorKey).update(timestamp+'.'+nonce+'.'+rawBody,'utf8').digest('hex');
  let response;
  try{response=await fetcher(origin+CATALOG_INGRESS,{method:'POST',redirect:'error',signal:AbortSignal.timeout(20000),
    headers:{'Content-Type':'application/json','X-OmiHub-Bridge-Timestamp':timestamp,'X-OmiHub-Bridge-Nonce':nonce,'X-OmiHub-Bridge-Signature':signature},body:rawBody});}
  catch{throw Error('CATALOG_CORE_UNAVAILABLE');}
  if(!response.ok)throw Error(response.status===409?'CATALOG_CHECKPOINT_CONFLICT':'CATALOG_CORE_REJECTED');
  const body=await response.json();
  const saved=body?.data;
  if(saved?.shopId!==envelope.shopId||saved?.channel!=='tiktok'||saved?.revision!==envelope.expectedRevision+1||typeof saved?.completed!=='boolean')
    throw Error('CATALOG_CORE_READBACK_MISMATCH');
  return {
    revision:saved.revision,
    completed:saved.completed,
    nextCursor:saved.nextCursor,
    variantCount:saved.variantCount,
    ...(saved.autoActivated!==undefined?{autoActivated:saved.autoActivated}:{}),
  };
}

export async function syncSellerCenterCatalogViaCdp(options){
  if(typeof options?.collectorKey!=='string'||options.collectorKey.length<32)throw Error('CATALOG_COLLECTOR_NOT_CONFIGURED');
  const envelope=await readSellerCenterCatalogEnvelope(options);
  return postObservedCatalogEnvelope(envelope,options);
}

/** Reads one verified Seller Center page + identity IN MEMORY. Does NOT write D1.
 * Endpoint First: when an authorized https://seller-vn.tiktok.com tab already exists on the CDP port,
 * executes same-origin fetch inside an isolated world with zero Target.createTarget / Page.navigate / clicks.
 */
export async function readSellerCenterWithIdentity({cdpUrl, timeoutMs=24000, tabId}={}) {
  const base=validateLoopbackCdpUrl(cdpUrl);
  if (!Number.isInteger(timeoutMs)||timeoutMs<7000||timeoutMs>60000) throw Error('CDP_TIMEOUT_INVALID');
  const existingTargets=await metadata(base,'/json/list').catch(()=>[]);
  const existingTab=trySelectExistingAuthorizedSellerTab(existingTargets,{tabId,preferredKind:'orders'});
  if(existingTab){
    const tab=await attach(checkedCdpSocket(base,existingTab.webSocketDebuggerUrl),timeoutMs+3000);
    try{
      const request=await createIsolatedWorldSameOriginRequester(tab,timeoutMs,'omihub-order-read');
      const batch=await readOrdersViaAuthorizedSession(request,{maxPages:1,maxOrders:20,pageDelayMs:800});
      return {identity:batch.identity,page:batch.firstParsed,transport:'ENDPOINT_FIRST'};
    }finally{tab.close();}
  }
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
export function validateBoundedSyncOptions({maxPages=2, maxOrders=20, pageDelayMs=800, startOffset=0}={}){
  if(!Number.isInteger(maxPages)||maxPages<1||maxPages>5)throw Error('SYNC_BOUNDS_INVALID_PAGES');
  if(!Number.isInteger(maxOrders)||maxOrders<1||maxOrders>100)throw Error('SYNC_BOUNDS_INVALID_ORDERS');
  if(!Number.isInteger(pageDelayMs)||pageDelayMs<600||pageDelayMs>15000)throw Error('SYNC_BOUNDS_INVALID_DELAY');
  if(!Number.isInteger(startOffset)||startOffset<0||startOffset>100000)throw Error('SYNC_BOUNDS_INVALID_OFFSET');
  return {maxPages,maxOrders,pageDelayMs,startOffset};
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
/** Bounded multi-page read from Seller Center inside Chrome.
 * Endpoint First: when an authorized same-origin https://seller-vn.tiktok.com tab already exists
 * on the CDP port, executes same-origin fetch inside an isolated world with zero Target.createTarget,
 * Page.navigate, clicks, or reloads. Falls back to background tab observation when no authorized tab exists.
 */
export async function readSellerCenterOrdersBounded({
  cdpUrl,
  maxPages=2,
  maxOrders=20,
  pageDelayMs=800,
  startOffset=0,
  timeoutMs=30000,
  tabId,
  expectedShopId=null,
}={}){
  const bounds=validateBoundedSyncOptions({maxPages,maxOrders,pageDelayMs,startOffset});
  const base=validateLoopbackCdpUrl(cdpUrl);
  if(!Number.isInteger(timeoutMs)||timeoutMs<7000||timeoutMs>60000)throw Error('CDP_TIMEOUT_INVALID');
  const existingTargets=await metadata(base,'/json/list').catch(()=>[]);
  const existingTab=trySelectExistingAuthorizedSellerTab(existingTargets,{tabId,preferredKind:'orders'});
  if(existingTab){
    const tab=await attach(checkedCdpSocket(base,existingTab.webSocketDebuggerUrl),timeoutMs+3000);
    try{
      const request=await createIsolatedWorldSameOriginRequester(tab,timeoutMs,'omihub-order-read');
      const batch=await readOrdersViaAuthorizedSession(request,{
        expectedShopId,
        maxPages:bounds.maxPages,
        maxOrders:bounds.maxOrders,
        pageDelayMs:bounds.pageDelayMs,
        startOffset:bounds.startOffset,
      });
      return {
        identity:batch.identity,
        orders:batch.orders,
        pagesFetched:batch.pagesFetched,
        startOffset:batch.startOffset,
        nextOffset:batch.nextOffset,
        sellerReportedTotalCount:batch.sellerReportedTotalCount,
        hasMore:batch.hasMore,
        transport:'ENDPOINT_FIRST',
      };
    }finally{tab.close();}
  }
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
 * Bounded read-only Seller Center `/api/v1/fulfillment/logistic_detail/list` reader.
 * Endpoint First: when an authorized same-origin https://seller-vn.tiktok.com tab already exists
 * on the CDP port, executes same-origin GET directly inside an isolated world without
 * Target.createTarget, Page.navigate, clicks, or reloads.
 */
export async function readSellerCenterLogisticDetailsBounded({
  cdpUrl,
  orderIds,
  shopIdHint=null,
  maxOrders=10,
  delayMs=1100,
  timeoutMs=30000,
  tabId,
}={}){
  const base=validateLoopbackCdpUrl(cdpUrl);
  if(!Array.isArray(orderIds)||orderIds.length===0)throw Error('ORDER_IDS_REQUIRED');
  if(!Number.isInteger(maxOrders)||maxOrders<1||maxOrders>10)throw Error('LOGISTIC_DETAIL_BOUNDS_INVALID');
  if(!Number.isInteger(delayMs)||delayMs<500||delayMs>15000)throw Error('LOGISTIC_DETAIL_DELAY_INVALID');
  if(!Number.isInteger(timeoutMs)||timeoutMs<7000||timeoutMs>60000)throw Error('CDP_TIMEOUT_INVALID');

  const cleanIds=Array.from(new Set(orderIds.map(x=>String(x||'').trim()).filter(Boolean))).slice(0,maxOrders);
  if(!cleanIds.length)throw Error('ORDER_IDS_REQUIRED');

  const existingTargets=await metadata(base,'/json/list').catch(()=>[]);
  const existingTab=trySelectExistingAuthorizedSellerTab(existingTargets,{tabId,preferredKind:'orders'});
  if(existingTab){
    const tab=await attach(checkedCdpSocket(base,existingTab.webSocketDebuggerUrl),timeoutMs+3000);
    try{
      const request=await createIsolatedWorldSameOriginRequester(tab,timeoutMs,'omihub-logistic-read');
      return await readLogisticDetailsViaAuthorizedSession(request,{
        orderIds:cleanIds,
        shopIdHint,
        maxOrders,
        delayMs,
      });
    }finally{tab.close();}
  }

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

function buildSyncReadyObserveResult({identity,firstParsed,collectedOrders,pagesFetched,hasMore,transport='UI_OBSERVED'}){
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
      totalCount:firstParsed.totalCount,
      pageCount:chunkOrders.length,
      hasMore:idx<chunks.length-1?true:hasMore,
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
    transport,
    identity:{sellerId:identity.sellerId,shopName:identity.shopName,region:identity.region},
    shopIdMasked:maskSellerCenterIdentity(identity),
    pagesFetched,
    sellerReportedTotalCount:firstParsed.totalCount,
    hasMore,
    ordersCount:collectedOrders.length,
    attestation,
    syncBatches,
  };
}

/**
 * Observes Seller Center identity & bounded orders IN MEMORY inside an existing Chrome tab
 * without creating or closing tabs (zero-duplicate-tab guarantee for one-click launch).
 * Endpoint First: when the tab is already on https://seller-vn.tiktok.com (authorized session),
 * reads directly via same-origin POST /api/v1/seller/workbench/get_all_sellers and
 * POST /api/fulfillment/order/list in an isolated world with zero Page.navigate / clicks / reloads.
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

    let currentOrigin='';
    try{currentOrigin=new URL(preProbe.currentUrl||pageTarget.url||'').origin;}catch{}
    if(currentOrigin==='https://seller-vn.tiktok.com'){
      try{
        const request=await createIsolatedWorldSameOriginRequester(tab,timeoutMs,'omihub-order-read');
        const batch=await readOrdersViaAuthorizedSession(request,{
          expectedShopId,
          maxPages:bounds.maxPages,
          maxOrders:bounds.maxOrders,
          pageDelayMs:bounds.pageDelayMs,
        });
        return buildSyncReadyObserveResult({
          identity:batch.identity,
          firstParsed:batch.firstParsed,
          collectedOrders:batch.orders,
          pagesFetched:batch.pagesFetched,
          hasMore:batch.hasMore,
          transport:'ENDPOINT_FIRST',
        });
      }catch(epErr){
        const code=epErr?.message||'';
        if(code==='SHOP_IDENTITY_MISMATCH'){
          return {
            outcome:'SHOP_IDENTITY_MISMATCH',
            expectedShopId:epErr.expectedShopId??String(expectedShopId??''),
            observedShopIdMasked:epErr.observedShopIdMasked||'seller_***',
          };
        }
        if(code==='SESSION_EXPIRED'||code==='CATALOG_SESSION_REAUTH_REQUIRED'){
          return {outcome:'SESSION_EXPIRED',currentUrl:preProbe.currentUrl};
        }
        if(code==='CAPTCHA_REQUIRED'||code==='LOGIN_REDIRECT'){
          return {outcome:code,currentUrl:preProbe.currentUrl};
        }
        if(code==='SELLER_IDENTITY_NOT_VERIFIED'){
          return {outcome:'SELLER_IDENTITY_NOT_VERIFIED',currentUrl:preProbe.currentUrl};
        }
        throw epErr;
      }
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

    return buildSyncReadyObserveResult({
      identity,
      firstParsed,
      collectedOrders,
      pagesFetched,
      hasMore:lastParsed.hasMore,
      transport:'UI_OBSERVED',
    });
  }finally{
    tab?.close();
  }
}

/**
 * Bounded read-only finance extraction over authorized Seller Center session.
 * Reads:
 * 1. Workbench seller registry (/api/v1/seller/workbench/get_all_sellers)
 * 2. Settlement settings (/api/v1/pay/settlement/settings -> statement_version)
 * 3. Statement orders list (/api/v1/pay/statement/order/list)
 * 4. Statement transaction details (/api/v1/pay/statement/transaction/detail)
 * 5. Optional buyer payment grand_total (/api/fulfillment/order/get)
 */
export async function readFinanceViaAuthorizedSession(request, {
  expectedShopId = null,
  limit = 20,
  includeUnsettled = true,
  includeBuyerOrders = true,
  targetOrderSns = [],
  skipOrderSns = [],
  sleepFn = pause,
} = {}) {
  if (typeof request !== 'function') throw Error('FINANCE_ENDPOINT_OPTIONS_INVALID');
  const maxLimit = Math.min(50, Math.max(1, Number(limit) || 50));
  const cleanTargetOrderSns = Array.isArray(targetOrderSns)
    ? Array.from(new Set(targetOrderSns.map((s) => String(s || '').trim()).filter(Boolean))).slice(0, 20)
    : [];
  const skipSet = new Set(
    Array.isArray(skipOrderSns) ? skipOrderSns.map((s) => String(s || '').trim()).filter(Boolean) : []
  );

  const isCriticalFinanceReadError = (err) => {
    const codeOrMsg = `${err?.code ?? ''} ${err?.message ?? ''} ${err?.status ?? ''}`;
    return /SESSION_EXPIRED|AUTH_REQUIRED|NOT_LOGGED_IN|LOGIN_REQUIRED|UNAUTHORIZED|401|403|429|RATE_LIMIT|FINANCE_ENDPOINT_RATE_LIMITED|CROSS_SHOP_FINANCE_MISMATCH|SHOP_IDENTITY_MISMATCH|SELLER_IDENTITY_NOT_VERIFIED/i.test(codeOrMsg);
  };

  const readJson = async (path, method = 'GET', headers, body) => {
    let r;
    try {
      r = await request({ path, method, ...(headers ? { headers } : {}), ...(body !== undefined ? { body } : {}) });
    } catch (err) {
      if (isCriticalFinanceReadError(err)) throw err;
      throw Error('FINANCE_ENDPOINT_UNAVAILABLE');
    }
    if (r?.status === 401 || r?.status === 403) throw Error('SESSION_EXPIRED');
    if (r?.status === 429) throw Error('FINANCE_ENDPOINT_RATE_LIMITED');
    if (r?.status === 408 || r?.status === 504 || r?.timeout === true) throw Error('FINANCE_ENDPOINT_TIMEOUT');
    if (r?.status !== 200) {
      throw Error('FINANCE_ENDPOINT_REJECTED');
    }
    return r.data;
  };

  // 1. Verify seller identity
  const registryPayload = await readJson(TIKTOK_SELLER_REGISTRY, 'POST', { 'Content-Type': 'application/json' }, '{}');
  if (typeof registryPayload?.code === 'number' && registryPayload.code !== 0) throw Error('SESSION_EXPIRED');
  const sellers = parseSellerCenterSellerRegistry(registryPayload);
  const cleanExpected = expectedShopId !== null && expectedShopId !== undefined ? String(expectedShopId).trim() : '';
  const vnSellers = sellers.filter(s => s.region === 'VN' && s.isVisible !== false);
  let identity = null;
  if (cleanExpected) {
    identity = vnSellers.find(s => s.sellerId === cleanExpected) ?? null;
    if (!identity) {
      throw Error('SHOP_IDENTITY_MISMATCH');
    }
  } else {
    if (vnSellers.length !== 1) throw Error('SELLER_IDENTITY_NOT_VERIFIED');
    identity = vnSellers[0];
  }

  // 2. Settings: read statement_version
  let statementVersion = 0;
  try {
    const settingsPayload = await readJson(TIKTOK_SELLER_FINANCE_SETTINGS, 'GET');
    const ver = settingsPayload?.data?.statement_version?.value ?? settingsPayload?.statement_version?.value;
    if (ver !== undefined && ver !== null && Number.isInteger(Number(ver))) {
      statementVersion = Number(ver);
    }
  } catch (err) {
    if (isCriticalFinanceReadError(err)) throw err;
    statementVersion = 0;
  }

  const parsedTransactions = [];
  const pendingEstimates = [];
  const buyerObservations = [];
  const detailErrors = [];
  const unsettledOrderSnsSet = new Set();
  let scannedRecords = 0;
  let unsettledSkippedCount = 0;
  let skippedAlreadySettledCount = 0;

  const processFinanceCandidate = async (cand) => {
    try {
      const detailPath = `${TIKTOK_SELLER_FINANCE_TRANSACTION_DETAIL}?page_type=8&terminal_type=1&statement_version=${statementVersion}&statement_detail_id=${encodeURIComponent(cand.statementDetailId)}`;
      const detailPayload = await readJson(detailPath, 'GET');
      const detail = parseSellerCenterFinanceTransactionDetail(detailPayload, identity.sellerId);

      // CRITICAL GUARD: Require positive settled status=2 and finite amount before emitting INITIAL_SETTLEMENT
      if (cand.settlementStatus !== 2 || detail.settlementStatus !== 2 || detail.settlementAmountVnd === null) {
        unsettledSkippedCount++;
        const estOrderSn = String(detail.orderSn || cand.orderSn || '').trim();
        if (estOrderSn) unsettledOrderSnsSet.add(estOrderSn);
        const estRaw =
          detail.earningAmountVnd !== null && detail.earningAmountVnd !== undefined && detail.earningAmountVnd !== 0
            ? detail.earningAmountVnd
            : cand.earningAmountVnd !== null && cand.earningAmountVnd !== undefined && cand.earningAmountVnd !== 0
              ? cand.earningAmountVnd
              : cand.settlementAmountVnd !== null && cand.settlementAmountVnd !== undefined && cand.settlementAmountVnd > 0
                ? cand.settlementAmountVnd
                : null;
        if (estRaw !== null && Number.isSafeInteger(estRaw) && estRaw !== 0) {
          const estDetailId = String(detail.statementDetailId || cand.statementDetailId || estOrderSn).trim();
          if (estOrderSn) {
            pendingEstimates.push({
              orderSn: estOrderSn,
              statementDetailId: estDetailId,
              settlementStatus: detail.settlementStatus ?? cand.settlementStatus,
              estimatedAmountVnd: estRaw,
              details: detail.details ?? null,
              observedAt: detail.occurredAt || cand.placedTimeMs || Date.now(),
              sourceEventId: `tiktok_est_${estOrderSn}_${estRaw}`,
              sourceRef: `tiktok_estimate:${estDetailId || estOrderSn}`,
            });
          }
        }
      } else {
        parsedTransactions.push(detail);
      }

      if (includeBuyerOrders && cand.orderSn) {
        try {
          const buyerPayload = await readJson(
            TIKTOK_SELLER_FULFILLMENT_ORDER_GET,
            'POST',
            { 'Content-Type': 'application/json' },
            JSON.stringify({ main_order_id: [cand.orderSn] })
          );
          const buyer = parseSellerCenterBuyerPayment(buyerPayload, cand.orderSn);
          if (buyer && buyer.grandTotalVnd !== null) {
            buyerObservations.push(buyer);
          }
        } catch (buyerErr) {
          if (isCriticalFinanceReadError(buyerErr)) throw buyerErr;
          detailErrors.push({
            phase: 'buyer_order_detail',
            orderSn: cand.orderSn,
            code: buyerErr?.code || 'BUYER_ORDER_DETAIL_ERROR',
            message: buyerErr?.message || String(buyerErr),
          });
        }
      }
      return true;
    } catch (err) {
      if (isCriticalFinanceReadError(err)) throw err;
      detailErrors.push({
        phase: 'transaction_detail',
        orderSn: cand?.orderSn || null,
        statementDetailId: cand?.statementDetailId || null,
        code: err?.code || 'TRANSACTION_DETAIL_ERROR',
        message: err?.message || String(err),
      });
      return false;
    }
  };

  if (cleanTargetOrderSns.length > 0) {
    // Targeted mode: direct reference_id lookup bypasses page-1 cap and reconciles any historical order.
    let targetCallIdx = 0;
    for (const targetSn of cleanTargetOrderSns) {
      if (skipSet.has(targetSn)) {
        skippedAlreadySettledCount++;
        continue;
      }
      if (sleepFn && targetCallIdx > 0) {
        await sleepFn(80);
      }
      targetCallIdx++;
      try {
        const settledLookupPath = `${TIKTOK_SELLER_FINANCE_ORDER_LIST}?page_type=6&terminal_type=1&settlement_status=2&statement_version=${statementVersion}&size=5&reference_id=${encodeURIComponent(targetSn)}`;
        const settledPayload = await readJson(settledLookupPath, 'GET');
        const settledMatches = parseSellerCenterFinanceOrderList(settledPayload).orders.filter(
          (o) => o.orderSn === targetSn
        );
        scannedRecords += settledMatches.length || 1;

        if (settledMatches.length > 0) {
          let settledWritten = false;
          for (const cand of settledMatches) {
            await processFinanceCandidate(cand);
            if (cand.settlementStatus === 2) settledWritten = true;
          }
          if (!settledWritten) {
            unsettledOrderSnsSet.add(targetSn);
          }
          continue;
        }

        if (includeUnsettled) {
          const pendingLookupPath = `${TIKTOK_SELLER_FINANCE_ORDER_LIST}?page_type=10&terminal_type=1&settlement_status=1&statement_version=${statementVersion}&size=5&reference_id=${encodeURIComponent(targetSn)}`;
          const pendingPayload = await readJson(pendingLookupPath, 'GET');
          const pendingMatches = parseSellerCenterFinanceOrderList(pendingPayload).orders.filter(
            (o) => o.orderSn === targetSn
          );
          if (pendingMatches.length > 0) {
            await processFinanceCandidate(pendingMatches[0]);
          } else {
            unsettledSkippedCount++;
          }
        }
        unsettledOrderSnsSet.add(targetSn);
      } catch (err) {
        if (isCriticalFinanceReadError(err)) throw err;
        unsettledOrderSnsSet.add(targetSn);
        detailErrors.push({
          phase: 'targeted_reference_lookup',
          orderSn: targetSn,
          code: err?.code || 'TARGETED_FINANCE_LOOKUP_ERROR',
          message: err?.message || String(err),
        });
      }
    }
  } else {
    // 3. Read recent settled orders list (status=2, page_type=6, terminal_type=1)
    const settledPath = `${TIKTOK_SELLER_FINANCE_ORDER_LIST}?page_type=6&terminal_type=1&settlement_status=2&statement_version=${statementVersion}&size=${maxLimit}`;
    const settledPayload = await readJson(settledPath, 'GET');
    const settledOrders = parseSellerCenterFinanceOrderList(settledPayload).orders;

    // 4. Always read unsettled pending orders (status=1, page_type=10, terminal_type=1) when requested
    let pendingOrders = [];
    if (includeUnsettled) {
      try {
        const pendingSize = Math.min(25, maxLimit);
        const pendingPath = `${TIKTOK_SELLER_FINANCE_ORDER_LIST}?page_type=10&terminal_type=1&settlement_status=1&statement_version=${statementVersion}&size=${pendingSize}`;
        const pendingPayload = await readJson(pendingPath, 'GET');
        pendingOrders = parseSellerCenterFinanceOrderList(pendingPayload).orders;
      } catch (err) {
        if (isCriticalFinanceReadError(err)) throw err;
        detailErrors.push({
          phase: 'pending_order_list',
          code: err?.code || 'PENDING_ORDER_LIST_ERROR',
          message: err?.message || String(err),
        });
        pendingOrders = [];
      }
    }

    const pendingQuota = includeUnsettled && pendingOrders.length > 0 ? pendingOrders.slice(0, Math.min(25, maxLimit)) : [];
    const settledQuota = settledOrders.slice(0, Math.max(0, maxLimit - pendingQuota.length));
    const allCandidateOrders = [...pendingQuota, ...settledQuota];
    scannedRecords = allCandidateOrders.length;

    let fetchedDetailCount = 0;
    for (const cand of allCandidateOrders) {
      if (cand.settlementStatus === 2 && cand.orderSn && skipSet.has(cand.orderSn)) {
        skippedAlreadySettledCount++;
        continue;
      }
      if (sleepFn && fetchedDetailCount > 0) {
        await sleepFn(100);
      }
      fetchedDetailCount++;
      await processFinanceCandidate(cand);
    }
  }

  return {
    identity,
    statementVersion,
    scannedRecords,
    settledCount: parsedTransactions.length,
    unsettledSkippedCount,
    skippedAlreadySettledCount,
    unsettledOrderSns: Array.from(unsettledOrderSnsSet),
    pendingEstimatesCount: pendingEstimates.length,
    buyerObservationsCount: buyerObservations.length,
    feeTreesCount: parsedTransactions.filter(t => t.feeTree && t.feeTree.length > 0).length,
    detailErrors,
    parsedTransactions,
    pendingEstimates,
    buyerObservations,
  };
}

export async function readSellerCenterFinanceViaCdp({
  cdpUrl,
  shopId,
  limit = 20,
  includeUnsettled = true,
  includeBuyerOrders = true,
  targetOrderSns = [],
  skipOrderSns = [],
  tabId,
  timeoutMs = 24000,
} = {}) {
  const base = validateLoopbackCdpUrl(cdpUrl);
  if (!Number.isInteger(timeoutMs) || timeoutMs < 7000 || timeoutMs > 60000) throw Error('CDP_TIMEOUT_INVALID');
  const existingTargets = await metadata(base, '/json/list').catch(() => []);
  const selectedTab = selectPrimarySellerCenterTab(existingTargets, { tabId, preferredKind: 'orders' });
  const tab = await attach(checkedCdpSocket(base, selectedTab.webSocketDebuggerUrl), timeoutMs + 3000);
  try {
    const request = await createIsolatedWorldSameOriginRequester(tab, timeoutMs, 'omihub-finance-read');
    return await readFinanceViaAuthorizedSession(request, {
      expectedShopId: shopId,
      limit,
      includeUnsettled,
      includeBuyerOrders,
      targetOrderSns,
      skipOrderSns,
    });
  } finally {
    tab.close();
  }
}

/**
 * Outbound Seller Center stock push over an existing authorized same-origin transport.
 * Reads QuerySKUStock BEFORE writing because SetInShopStock expects a SIGNED DELTA
 * (`targetTotalQuantity - currentWarehouseTotal`), enforces single editable warehouse &
 * withheld/campaign floor bounds, skips delta === 0 cleanly, and verifies final qty via readback.
 */
export async function pushStockUpdatesViaAuthorizedSession(request, {
  shopId,
  updates,
  delayMs = 350,
  sleepFn = pause,
} = {}) {
  if (typeof request !== 'function' || typeof shopId !== 'string' || !/^\d{1,64}$/.test(shopId.trim())) {
    throw Error('STOCK_PUSH_OPTIONS_INVALID');
  }
  const cleanShopId = shopId.trim();
  if (!Array.isArray(updates) || updates.length === 0 || updates.length > 50) {
    throw Error('STOCK_PUSH_OPTIONS_INVALID');
  }
  if (!Number.isInteger(delayMs) || delayMs < 0 || delayMs > 10000) {
    throw Error('STOCK_PUSH_OPTIONS_INVALID');
  }

  const seenSkus = new Set();
  const normalizedUpdates = updates.map((item) => {
    const productId = typeof item?.productId === 'string' ? item.productId.trim() : '';
    const skuId = typeof item?.skuId === 'string' ? item.skuId.trim() : '';
    const targetQty = Number(item?.targetQty);
    if (!/^\d{1,64}$/.test(productId) || !/^\d{1,64}$/.test(skuId)) {
      throw Error('STOCK_PUSH_OPTIONS_INVALID');
    }
    if (!Number.isSafeInteger(targetQty) || targetQty < 0 || targetQty > 999999) {
      throw Error('STOCK_PUSH_OPTIONS_INVALID');
    }
    if (seenSkus.has(skuId)) {
      throw Error('STOCK_PUSH_OPTIONS_INVALID');
    }
    seenSkus.add(skuId);
    return { productId, skuId, targetQty };
  });

  const callJson = async (path, method = 'GET', headers, body) => {
    let r;
    try {
      r = await request({ path, method, ...(headers ? { headers } : {}), ...(body !== undefined ? { body } : {}) });
    } catch (err) {
      if (err?.message === 'STOCK_PUSH_TIMEOUT') throw err;
      throw Error('STOCK_PUSH_ENDPOINT_UNAVAILABLE');
    }
    if (r?.status === 401 || r?.status === 403) throw Error('REAUTH_REQUIRED');
    if (r?.status === 429) throw Error('STOCK_PUSH_RATE_LIMITED');
    if (r?.status === 408 || r?.status === 504 || r?.timeout === true) throw Error('STOCK_PUSH_TIMEOUT');
    if (r?.status !== 200 || (r?.origin && r.origin !== 'https://' + ORIGIN)) {
      throw Error('STOCK_PUSH_ENDPOINT_REJECTED');
    }
    return r.data;
  };

  // 1. Verify active Seller Center identity matches target TikTok shopId
  const registryPayload = await callJson(TIKTOK_SELLER_REGISTRY, 'POST', { 'Content-Type': 'application/json' }, '{}');
  if (typeof registryPayload?.code === 'number' && registryPayload.code !== 0) {
    throw Error('REAUTH_REQUIRED');
  }
  const sellers = parseSellerCenterSellerRegistry(registryPayload);
  const vnSellers = sellers.filter((s) => s.region === 'VN' && s.isVisible !== false);
  const matched = vnSellers.find((s) => s.sellerId === cleanShopId) ?? null;
  if (!matched) {
    if (vnSellers.length > 0) throw Error('SHOP_IDENTITY_MISMATCH');
    throw Error('REAUTH_REQUIRED');
  }

  // 2. Read current SKU stock quantities first (SetInShopStock takes signed delta)
  const sellerQs = new URLSearchParams({ oec_seller_id: cleanShopId }).toString();
  const queryPath = `${TIKTOK_SELLER_STOCK_QUERY_SKU}?${sellerQs}`;
  const setPath = `${TIKTOK_SELLER_STOCK_SET_IN_SHOP}?${sellerQs}`;
  const queryPayload = await callJson(
    queryPath,
    'POST',
    { 'Content-Type': 'application/json' },
    JSON.stringify({ sku_ids: normalizedUpdates.map((u) => u.skuId) })
  );
  if (queryPayload?.code !== 0) {
    if (queryPayload?.code === 401 || queryPayload?.code === 403) throw Error('REAUTH_REQUIRED');
    throw Error('STOCK_QUERY_REJECTED');
  }
  const rawSkus = Array.isArray(queryPayload?.data?.skus)
    ? queryPayload.data.skus
    : Array.isArray(queryPayload?.skus)
      ? queryPayload.skus
      : null;
  if (!Array.isArray(rawSkus)) {
    throw Error('STOCK_QUERY_INVALID');
  }
  const bySkuId = new Map();
  for (const s of rawSkus) {
    if (s && s.sku_id !== undefined && s.sku_id !== null) {
      bySkuId.set(String(s.sku_id), s);
    }
  }

  const details = [];
  const pushedSkuIds = [];
  let pushedCount = 0;
  let skippedUnchangedCount = 0;
  let failedCount = 0;
  let writeOpsCount = 0;
  const isStrictNonNegInt = (v) => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;

  for (const item of normalizedUpdates) {
    const curSku = bySkuId.get(item.skuId);
    if (!curSku || String(curSku.product_id ?? '') !== item.productId) {
      failedCount++;
      details.push({
        skuId: item.skuId,
        productId: item.productId,
        status: 'FAILED',
        errorCode: 'SKU_NOT_FOUND_ON_SELLER_CENTER',
      });
      continue;
    }

    const whList = curSku.warehouse_stock_list;
    if (!Array.isArray(whList) || whList.length !== 1) {
      failedCount++;
      details.push({
        skuId: item.skuId,
        productId: item.productId,
        status: 'MULTI_WAREHOUSE_BLOCKED',
        errorCode: 'MULTI_WAREHOUSE_BLOCKED',
      });
      continue;
    }

    const wh = whList[0];
    const warehouseId = wh?.warehouse_id !== undefined && wh?.warehouse_id !== null ? String(wh.warehouse_id).trim() : '';
    if (!warehouseId) {
      failedCount++;
      details.push({
        skuId: item.skuId,
        productId: item.productId,
        status: 'FAILED',
        errorCode: 'WAREHOUSE_ID_MISSING',
      });
      continue;
    }

    if (wh.is_stock_edit_prohibited === true) {
      failedCount++;
      details.push({
        skuId: item.skuId,
        productId: item.productId,
        status: 'PROHIBITED',
        errorCode: 'STOCK_EDIT_PROHIBITED',
      });
      continue;
    }

    if (Array.isArray(wh.unit_inventories) && wh.unit_inventories.length > 0) {
      failedCount++;
      details.push({
        skuId: item.skuId,
        productId: item.productId,
        status: 'PROHIBITED',
        errorCode: 'UNIT_INVENTORIES_UNSUPPORTED',
      });
      continue;
    }

    if (!isStrictNonNegInt(wh.total_quantity)) {
      failedCount++;
      details.push({
        skuId: item.skuId,
        productId: item.productId,
        status: 'FAILED',
        errorCode: 'STOCK_TOTAL_QUANTITY_INVALID',
      });
      continue;
    }
    const currentTotal = wh.total_quantity;

    const withholdingQty = isStrictNonNegInt(curSku.withholding_quantity) ? curSku.withholding_quantity : 0;
    const campaignQty = isStrictNonNegInt(curSku.campaign_quantity) ? curSku.campaign_quantity : 0;
    const creatorQty = isStrictNonNegInt(curSku.creator_quantity) ? curSku.creator_quantity : 0;
    const reservedFloor = withholdingQty + campaignQty + creatorQty;
    const desiredTotal = Math.max(reservedFloor, item.targetQty);
    const delta = desiredTotal - currentTotal;

    if (delta === 0) {
      skippedUnchangedCount++;
      details.push({
        skuId: item.skuId,
        productId: item.productId,
        status: 'UNCHANGED',
        previousQty: currentTotal,
        targetQty: desiredTotal,
        finalQty: currentTotal,
        deltaApplied: 0,
      });
      continue;
    }

    if (writeOpsCount > 0 && delayMs > 0) {
      await sleepFn(delayMs);
    }
    writeOpsCount++;

    const setPayload = await callJson(
      setPath,
      'POST',
      { 'Content-Type': 'application/json' },
      JSON.stringify({
        product_id: item.productId,
        sku_id: item.skuId,
        warehouse_quantity_list: [{ warehouse_id: warehouseId, quantity: delta }],
      })
    );

    if (setPayload?.code !== 0) {
      failedCount++;
      details.push({
        skuId: item.skuId,
        productId: item.productId,
        status: 'FAILED',
        previousQty: currentTotal,
        targetQty: desiredTotal,
        deltaApplied: delta,
        errorCode: `SELLER_SET_STOCK_CODE_${setPayload?.code ?? 'ERR'}`,
      });
      continue;
    }

    pushedCount++;
    pushedSkuIds.push(item.skuId);
    details.push({
      skuId: item.skuId,
      productId: item.productId,
      status: 'PUSHED',
      previousQty: currentTotal,
      targetQty: desiredTotal,
      finalQty: desiredTotal,
      deltaApplied: delta,
    });
  }

  // 3. Post-write readback verification for pushed SKUs (fail-closed)
  if (pushedSkuIds.length > 0) {
    try {
      const verifyPayload = await callJson(
        queryPath,
        'POST',
        { 'Content-Type': 'application/json' },
        JSON.stringify({ sku_ids: pushedSkuIds })
      );
      if (verifyPayload?.code !== 0) {
        throw Error('STOCK_READBACK_REJECTED');
      }
      const verifySkus = Array.isArray(verifyPayload?.data?.skus)
        ? verifyPayload.data.skus
        : Array.isArray(verifyPayload?.skus)
          ? verifyPayload.skus
          : null;
      if (!Array.isArray(verifySkus)) {
        throw Error('STOCK_READBACK_INVALID');
      }
      const readbackMap = new Map();
      for (const vs of verifySkus) {
        const wl = vs?.warehouse_stock_list;
        const qtyVal = Array.isArray(wl) && wl.length === 1 ? wl[0]?.total_quantity : null;
        if (vs?.sku_id !== undefined && isStrictNonNegInt(qtyVal)) {
          readbackMap.set(String(vs.sku_id), qtyVal);
        }
      }
      for (const d of details) {
        if (d.status !== 'PUSHED') continue;
        if (!readbackMap.has(d.skuId)) {
          d.status = 'READBACK_UNVERIFIED';
          d.finalQty = null;
          d.errorCode = 'STOCK_READBACK_MISSING';
          pushedCount = Math.max(0, pushedCount - 1);
          failedCount++;
          continue;
        }
        const verifiedQty = readbackMap.get(d.skuId);
        d.finalQty = verifiedQty;
        if (verifiedQty !== d.targetQty) {
          d.status = 'READBACK_MISMATCH';
          d.errorCode = 'STOCK_READBACK_MISMATCH';
          pushedCount = Math.max(0, pushedCount - 1);
          failedCount++;
        }
      }
    } catch {
      for (const d of details) {
        if (d.status !== 'PUSHED') continue;
        d.status = 'READBACK_UNVERIFIED';
        d.finalQty = null;
        d.errorCode = 'STOCK_READBACK_FAILED';
        pushedCount = Math.max(0, pushedCount - 1);
        failedCount++;
      }
    }
  }

  return {
    shopId: cleanShopId,
    pushedCount,
    skippedUnchangedCount,
    failedCount,
    details,
  };
}

export async function pushSellerCenterStockUpdates({
  cdpUrl,
  shopId,
  updates,
  tabId,
  timeoutMs = 25000,
  delayMs = 350,
} = {}) {
  const base = validateLoopbackCdpUrl(cdpUrl);
  if (!Number.isInteger(timeoutMs) || timeoutMs < 7000 || timeoutMs > 60000) throw Error('CDP_TIMEOUT_INVALID');
  const existingTargets = await metadata(base, '/json/list').catch(() => []);
  const selectedTab = selectPrimarySellerCenterTab(existingTargets, { tabId, preferredKind: 'catalog' });
  const tab = await attach(checkedCdpSocket(base, selectedTab.webSocketDebuggerUrl), timeoutMs + 3000);
  try {
    const request = await createIsolatedWorldSameOriginRequester(tab, timeoutMs, 'omihub-stock-push');
    return await pushStockUpdatesViaAuthorizedSession(request, { shopId, updates, delayMs });
  } finally {
    tab.close();
  }
}

/**
 * Passive read-only Seller Center session check & attestation over an ALREADY OPEN
 * tab on https://seller-vn.tiktok.com (never opens/focuses/clicks tabs).
 */
export async function buildFreshSellerCenterAttestation({
  cdpUrl,
  shopId,
  tabId,
  timeoutMs = 15000,
} = {}) {
  const base = validateLoopbackCdpUrl(cdpUrl);
  if (typeof shopId !== 'string' || !/^\d{1,64}$/.test(shopId.trim())) {
    return { verified: false, reason: 'INVALID_SHOP_ID' };
  }
  const cleanShopId = shopId.trim();
  const targets = await metadata(base, '/json/list').catch(() => null);
  if (!Array.isArray(targets)) {
    return { verified: false, reason: 'CDP_UNAVAILABLE' };
  }
  let selectedTab;
  try {
    selectedTab = selectPrimarySellerCenterTab(targets, { tabId, preferredKind: 'orders' });
  } catch (err) {
    const msg = err?.message || '';
    if (msg === 'CATALOG_SESSION_REAUTH_REQUIRED') return { verified: false, reason: 'REAUTH_REQUIRED' };
    return { verified: false, reason: 'NO_SELLER_TAB' };
  }
  const tab = await attach(checkedCdpSocket(base, selectedTab.webSocketDebuggerUrl), timeoutMs + 3000).catch(() => null);
  if (!tab) return { verified: false, reason: 'CDP_ATTACH_FAILED' };
  try {
    const request = await createIsolatedWorldSameOriginRequester(tab, timeoutMs, 'omihub-attest-read');
    const batch = await readOrdersViaAuthorizedSession(request, {
      expectedShopId: cleanShopId,
      maxPages: 1,
      maxOrders: 5,
      pageDelayMs: 800,
    });
    const attestation = buildSellerCenterEndpointAttestation({
      identity: batch.identity,
      page: batch.firstParsed,
      verifiedAtEpochMs: Date.now(),
      nonce: randomBytes(16).toString('hex'),
    });
    return {
      verified: true,
      sellerId: batch.identity.sellerId,
      maskedAccountIdentity: maskSellerCenterIdentity(batch.identity),
      attestation,
    };
  } catch (err) {
    const code = err?.message || 'ATTEST_FAILED';
    if (code === 'CAPTCHA_REQUIRED') return { verified: false, reason: 'CAPTCHA_REQUIRED' };
    if (code === 'SESSION_EXPIRED' || code === 'CATALOG_SESSION_REAUTH_REQUIRED') {
      return { verified: false, reason: 'REAUTH_REQUIRED' };
    }
    return { verified: false, reason: code };
  } finally {
    tab.close();
  }
}

export async function readReturnsViaAuthorizedSession(request, {
  shopId = null,
  maxPages = 2,
  count = 20,
  maxRecords = 40,
  pageDelayMs = 600,
  sleepFn = pause,
} = {}) {
  if (typeof request !== 'function') throw Error('RETURNS_ENDPOINT_OPTIONS_INVALID');
  const boundedPages = Math.min(5, Math.max(1, Number.isInteger(Number(maxPages)) ? Math.trunc(Number(maxPages)) : 2));
  const boundedCount = Math.min(50, Math.max(1, Number.isInteger(Number(count)) ? Math.trunc(Number(count)) : 20));
  const boundedMaxRecords = Math.min(50, Math.max(1, Number.isInteger(Number(maxRecords)) ? Math.trunc(Number(maxRecords)) : 40));
  const boundedDelayMs = Math.min(5000, Math.max(0, Number.isFinite(Number(pageDelayMs)) ? Math.trunc(Number(pageDelayMs)) : 600));

  const readJson = async (reqPath, method, headers, body) => {
    let r;
    try {
      r = await request({ path: reqPath, method, ...(headers ? { headers } : {}), ...(body !== undefined ? { body } : {}) });
    } catch {
      throw Error('RETURNS_ENDPOINT_UNAVAILABLE');
    }
    if (r?.status === 401 || r?.status === 403) throw Error('SESSION_EXPIRED');
    if (r?.status === 429) throw Error('RETURNS_ENDPOINT_RATE_LIMITED');
    if (r?.status === 408 || r?.status === 504 || r?.timeout === true) throw Error('RETURNS_ENDPOINT_TIMEOUT');
    if (r?.status !== 200 || r?.origin !== 'https://' + ORIGIN || r?.path !== reqPath) {
      throw Error('RETURNS_ENDPOINT_REJECTED');
    }
    return r.data;
  };

  const registryPayload = await readJson(TIKTOK_SELLER_REGISTRY, 'POST', { 'Content-Type': 'application/json' }, '{}');
  if (typeof registryPayload?.code === 'number' && registryPayload.code !== 0) throw Error('SESSION_EXPIRED');
  const sellers = parseSellerCenterSellerRegistry(registryPayload);
  const cleanExpected = shopId !== null && shopId !== undefined ? String(shopId).trim() : '';
  const vnSellers = sellers.filter((s) => s.region === 'VN' && s.isVisible !== false);
  let identity = null;
  if (cleanExpected) {
    identity = vnSellers.find((s) => s.sellerId === cleanExpected) ?? null;
    if (!identity) {
      const otherVn = vnSellers[0] ?? sellers.find((s) => s.region === 'VN') ?? null;
      if (otherVn) {
        const err = Error('SHOP_IDENTITY_MISMATCH');
        err.expectedShopId = cleanExpected;
        err.observedSellerId = otherVn.sellerId;
        err.observedShopIdMasked = maskSellerCenterIdentity(otherVn);
        throw err;
      }
      throw Error('SELLER_IDENTITY_NOT_VERIFIED');
    }
  } else {
    if (vnSellers.length !== 1) throw Error('SELLER_IDENTITY_NOT_VERIFIED');
    identity = vnSellers[0];
  }

  const seenReturnIds = new Set();
  const collectedRecords = [];
  let pagesFetched = 0;
  let totalCount = 0;
  let hasMore = false;
  let offset = 0;

  while (pagesFetched < boundedPages && collectedRecords.length < boundedMaxRecords) {
    if (pagesFetched > 0 && boundedDelayMs > 0) await sleepFn(boundedDelayMs);
    const qs = new URLSearchParams({
      aid: '4068',
      locale: 'vi-VN',
      language: 'vi-VN',
      oec_seller_id: identity.sellerId,
      seller_id: identity.sellerId,
    });
    const listPath = TIKTOK_SELLER_REVERSE_LIST + '?' + qs.toString();
    const reqBody = {
      search_condition: {
        tab: { str_value_list: ['100'] },
        order_sort_comp: { str_value_list: ['OrderSort_UPADTE_TIME_DESC'] },
      },
      pagination_type: 0,
      offset,
      count: boundedCount,
      component_version: 'hit_ui_opt',
    };
    let rawPage;
    try {
      rawPage = await readJson(listPath, 'POST', { 'Content-Type': 'application/json' }, JSON.stringify(reqBody));
    } catch (err) {
      if (err && !err.observedSellerId) err.observedSellerId = identity.sellerId;
      throw err;
    }
    if (typeof rawPage?.code === 'number' && rawPage.code !== 0) {
      const err = Error('SESSION_EXPIRED');
      err.observedSellerId = identity.sellerId;
      throw err;
    }

    const parsed = parseSellerCenterReturnsPage(rawPage);
    pagesFetched += 1;
    totalCount = parsed.totalCount;
    const rawCardCount = Array.isArray(rawPage?.data?.cards) ? rawPage.data.cards.length : parsed.records.length;
    offset += rawCardCount;
    hasMore = Boolean(parsed.nextCursor) || (rawCardCount > 0 && offset < totalCount);

    for (const rec of parsed.records) {
      if (!rec.returnId || seenReturnIds.has(rec.returnId)) continue;
      seenReturnIds.add(rec.returnId);
      collectedRecords.push(rec);
      if (collectedRecords.length >= boundedMaxRecords) break;
    }

    if (!hasMore || rawCardCount === 0 || offset >= totalCount) {
      break;
    }
  }

  return {
    identity,
    pagesFetched,
    totalCount: Math.max(totalCount, collectedRecords.length),
    hasMore: hasMore && offset < totalCount,
    records: collectedRecords,
  };
}

export async function readSellerCenterReturnsBounded({
  cdpUrl,
  shopId = null,
  maxPages = 2,
  count = 20,
  maxRecords = 40,
  pageDelayMs = 600,
  timeoutMs = 30000,
  tabId = null,
} = {}) {
  const base = validateLoopbackCdpUrl(cdpUrl);
  if (!Number.isInteger(timeoutMs) || timeoutMs < 7000 || timeoutMs > 60000) throw Error('CDP_TIMEOUT_INVALID');

  const existingTargets = await metadata(base, '/json/list').catch(() => []);
  const existingTab = trySelectExistingAuthorizedSellerTab(existingTargets, { tabId, preferredKind: 'orders' });
  if (existingTab) {
    const tab = await attach(checkedCdpSocket(base, existingTab.webSocketDebuggerUrl), timeoutMs + 3000);
    try {
      const request = await createIsolatedWorldSameOriginRequester(tab, timeoutMs, 'omihub-returns-read');
      const batch = await readReturnsViaAuthorizedSession(request, {
        shopId,
        maxPages,
        count,
        maxRecords,
        pageDelayMs,
      });
      return { ...batch, transport: 'ENDPOINT_FIRST' };
    } finally {
      tab.close();
    }
  }

  let browser, tab, targetId = null;
  try {
    const version = await metadata(base, '/json/version');
    browser = await attach(checkedCdpSocket(base, version.webSocketDebuggerUrl));
    ({ targetId } = await browser.send('Target.createTarget', {
      url: 'https://' + ORIGIN + '/order/return?tab=100&shop_region=VN',
      background: true,
    }));
    if (!targetId) throw Error('CDP_TARGET_MISSING');
    let page = null;
    for (let i = 0; i < 20; i++) {
      page = (await metadata(base, '/json/list')).find((p) => p.id === targetId);
      if (page?.webSocketDebuggerUrl) break;
      await pause(150);
    }
    if (!page?.webSocketDebuggerUrl) throw Error('CDP_PAGE_MISSING');
    tab = await attach(checkedCdpSocket(base, page.webSocketDebuggerUrl));
    await tab.send('Page.enable');
    await tab.send('Runtime.enable');
    const deadline = Date.now() + Math.min(12000, timeoutMs);
    while (Date.now() < deadline) {
      const probe = await probeTabChallenge(tab);
      const blocked = detectSellerChallengeOrLoginRedirect(probe);
      if (blocked) throw Error(blocked);
      const ready = await tab.send('Runtime.evaluate', {
        expression: `({ origin: location.origin, ready: document.readyState })`,
        returnByValue: true,
      }).then((r) => r?.result?.value).catch(() => null);
      if (ready?.origin === 'https://' + ORIGIN && ready?.ready !== 'loading') break;
      await pause(250);
    }
    const request = await createIsolatedWorldSameOriginRequester(tab, timeoutMs, 'omihub-returns-read');
    const batch = await readReturnsViaAuthorizedSession(request, {
      shopId,
      maxPages,
      count,
      maxRecords,
      pageDelayMs,
    });
    return { ...batch, transport: 'BACKGROUND_TAB_ENDPOINT' };
  } finally {
    if (targetId && browser) {
      try { await browser.send('Target.closeTarget', { targetId }); } catch {}
    }
    tab?.close();
    browser?.close();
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
