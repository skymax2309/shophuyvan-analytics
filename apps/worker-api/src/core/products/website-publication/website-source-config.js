// Website/account bindings are configurable data, not built-in provider or shop names.
const ACTIVE_WEBSITE_KEY = 'active_website_channel_id';
const BINDING_PREFIX = 'source_binding:';
const text = value => String(value ?? '').replace(/\u00a0/g, ' ').trim();
const norm = value => text(value).toLowerCase();
function cleanId(value) {
  const id=text(value);
  return id && id.length<=160 && /^[a-zA-Z0-9][a-zA-Z0-9_:.-]*$/.test(id) ? id : '';
}
async function setting(env,key) {
  const row=await env.DB.prepare('SELECT value FROM website_publication_settings WHERE key = ? LIMIT 1').bind(key).first();
  return text(row?.value);
}
export function normalizeWebsiteSourceBinding(value={}) {
  const channel_id=cleanId(value.channel_id || value.website_channel_id);
  const provider_id=norm(value.provider_id || value.platform);
  const account_id=cleanId(value.account_id || value.source_account_id);
  const listing_shop_key=text(value.listing_shop_key || value.source_listing_shop);
  if(!channel_id || !provider_id || !account_id || !listing_shop_key ||
    provider_id.length>80 || listing_shop_key.length>160)throw new Error('WEBSITE_SOURCE_CONFIGURATION_INVALID');
  return {channel_id,provider_id,account_id,listing_shop_key};
}
async function validateBoundAccount(env,binding) {
  const account=await env.DB.prepare('SELECT id, platform, api_shop_id, shop_name, user_name FROM shops WHERE id = ? LIMIT 1')
    .bind(binding.account_id).first();
  if(!account || norm(account.platform)!==binding.provider_id)throw new Error('WEBSITE_SOURCE_ACCOUNT_MISMATCH');
  const identity=await env.DB.prepare(
    "SELECT COUNT(*) AS known_count, COALESCE(MAX(CASE WHEN LOWER(TRIM(shop_id)) NOT IN (?, ?) THEN 1 ELSE 0 END), 0) AS mismatched_count "+
    "FROM marketplace_product_knowledge WHERE LOWER(COALESCE(platform, '')) = ? "+
    "AND LOWER(COALESCE(shop, '')) = ? AND TRIM(COALESCE(shop_id, '')) <> ''"
  ).bind(norm(account.id),norm(account.api_shop_id),binding.provider_id,norm(binding.listing_shop_key)).first();
  if(Number(identity?.mismatched_count||0)>0)throw new Error('WEBSITE_SOURCE_ACCOUNT_MISMATCH');
  if(!Number(identity?.known_count||0)){
    const aliases=new Set([norm(account.id),norm(account.api_shop_id),norm(account.shop_name),norm(account.user_name)].filter(Boolean));
    if(!aliases.has(norm(binding.listing_shop_key)))throw new Error('WEBSITE_SOURCE_ACCOUNT_UNVERIFIED');
  }
  return {...binding,api_shop_id:text(account.api_shop_id)};
}
export async function resolveWebsiteSource(env,options={}) {
  if(!env?.DB)throw new Error('WEBSITE_SOURCE_CONFIGURATION_REQUIRED');
  const channel_id=cleanId(options.channel_id || options.website_channel_id) ||
    cleanId(await setting(env,ACTIVE_WEBSITE_KEY));
  if(!channel_id)throw new Error('WEBSITE_SOURCE_CONFIGURATION_REQUIRED');
  const serialized=await setting(env,BINDING_PREFIX+channel_id);
  if(!serialized)throw new Error('WEBSITE_SOURCE_CONFIGURATION_REQUIRED');
  let record;
  try{record=JSON.parse(serialized);}catch{throw new Error('WEBSITE_SOURCE_CONFIGURATION_INVALID');}
  const binding=normalizeWebsiteSourceBinding({...record,channel_id});
  if(record.channel_id && record.channel_id!==channel_id)throw new Error('WEBSITE_SOURCE_CONFIGURATION_INVALID');
  const provider=norm(options.provider_id || options.platform);
  const account=cleanId(options.account_id);
  const shop=text(options.shop || options.listing_shop_key);
  if((provider&&provider!==binding.provider_id) ||
     (account&&account!==binding.account_id) ||
     (shop&&norm(shop)!==norm(binding.listing_shop_key)))throw new Error('WEBSITE_SOURCE_SCOPE_MISMATCH');
  return validateBoundAccount(env,binding);
}
export async function configureWebsiteSource(env,input={},actor={}) {
  if(!env?.DB)throw new Error('WEBSITE_SOURCE_CONFIGURATION_REQUIRED');
  const channel_id=cleanId(input.channel_id || input.website_channel_id) ||
    cleanId(await setting(env,ACTIVE_WEBSITE_KEY)) || 'site_'+crypto.randomUUID().replaceAll('-','');
  const binding=await validateBoundAccount(env,normalizeWebsiteSourceBinding({...input,channel_id}));
  const {results:linkedSources=[]}=await env.DB.prepare(
    "SELECT LOWER(link.platform) AS provider_id, LOWER(link.shop) AS listing_shop_key, "+
    "COUNT(*) AS linked_products FROM website_product_source_links link "+
    "JOIN website_product_profiles profile ON profile.primary_source_link_id = link.source_link_id "+
    "GROUP BY LOWER(link.platform), LOWER(link.shop)"
  ).all();
  if(linkedSources.some(row=>Number(row.linked_products||0)>0 && (
    norm(row.provider_id)!==binding.provider_id || norm(row.listing_shop_key)!==norm(binding.listing_shop_key)
  )))throw new Error('WEBSITE_SOURCE_EXISTING_LINKS_CONFLICT');
  const by=text(actor?.username || actor?.id || actor || 'operator').slice(0,160);
  const sql="INSERT INTO website_publication_settings(key,value,updated_by,updated_at) VALUES (?,?,?,datetime('now')) "+
    "ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_by=excluded.updated_by,updated_at=excluded.updated_at";
  await env.DB.batch([
    env.DB.prepare(sql).bind(BINDING_PREFIX+binding.channel_id,JSON.stringify(binding),by),
    env.DB.prepare(sql).bind(ACTIVE_WEBSITE_KEY,binding.channel_id,by)
  ]);
  return {ok:true,source:binding};
}
export async function readWebsiteSourceConfiguration(env){
  const channel_id=cleanId(await setting(env,ACTIVE_WEBSITE_KEY));
  if(!channel_id)return {configured:false};
  try{return {configured:true,source:await resolveWebsiteSource(env,{channel_id})};}
  catch(error){return {configured:false,channel_id,reason:text(error?.message)};}
}
export async function listWebsiteSourceOptions(env) {
  const [historical, imports, registered] = await Promise.all([
    env.DB.prepare(
      "SELECT LOWER(link.platform) AS provider_id, link.shop AS listing_shop_key, "+
      "COUNT(*) AS linked_products FROM website_product_source_links link "+
      "JOIN website_product_profiles profile ON profile.primary_source_link_id = link.source_link_id "+
      "GROUP BY LOWER(link.platform), LOWER(link.shop)"
    ).all(),
    env.DB.prepare(
      "SELECT LOWER(platform) AS provider_id, shop AS listing_shop_key, "+
      "COUNT(*) AS imported_products FROM marketplace_product_knowledge "+
      "WHERE TRIM(COALESCE(platform, '')) <> '' AND TRIM(COALESCE(shop, '')) <> '' "+
      "GROUP BY LOWER(platform), LOWER(shop)"
    ).all(),
    env.DB.prepare(
      'SELECT id, platform, api_shop_id, shop_name, user_name FROM shops ORDER BY platform,id LIMIT 500'
    ).all()
  ]);
  const accounts=registered.results||[];
  const groups=new Map();
  for(const row of [...(historical.results||[]),...(imports.results||[])]){
    const provider_id=norm(row.provider_id),listing_shop_key=text(row.listing_shop_key);
    if(!provider_id||!listing_shop_key)continue;
    const key=provider_id+'\u0000'+norm(listing_shop_key);
    const existing=groups.get(key)||{provider_id,listing_shop_key,linked_products:0,imported_products:0};
    existing.linked_products+=Number(row.linked_products)||0;
    existing.imported_products+=Number(row.imported_products)||0;
    groups.set(key,existing);
  }
  const options=[];
  let unresolved=0;
  for(const group of groups.values()){
    const {provider_id,listing_shop_key}=group;
    const {results:importIds=[]}=await env.DB.prepare(
      "SELECT LOWER(TRIM(shop_id)) AS shop_id FROM marketplace_product_knowledge "+
      "WHERE LOWER(COALESCE(platform, '')) = ? AND LOWER(COALESCE(shop, '')) = ? "+
      "AND TRIM(COALESCE(shop_id, '')) <> '' GROUP BY LOWER(TRIM(shop_id))"
    ).bind(provider_id,norm(listing_shop_key)).all();
    const matches=accounts.filter(account=>{
      if(norm(account.platform)!==provider_id)return false;
      const ids=new Set([norm(account.id),norm(account.api_shop_id)].filter(Boolean));
      if(importIds.length)return importIds.every(item=>ids.has(norm(item.shop_id)));
      return [account.id,account.api_shop_id,account.shop_name,account.user_name]
        .some(value=>norm(value)===norm(listing_shop_key));
    });
    if(matches.length!==1){unresolved++;continue;}
    const account=matches[0];
    const can_configure=(historical.results||[]).every(link=>
      !Number(link.linked_products||0) || (norm(link.provider_id)===provider_id &&
      norm(link.listing_shop_key)===norm(listing_shop_key)));
    options.push({
      provider_id,account_id:String(account.id),listing_shop_key,can_configure,
      account_label:text(account.shop_name || account.user_name || account.id),
      linked_products:group.linked_products,
      imported_products:group.imported_products
    });
  }
  options.sort((a,b)=>b.linked_products-a.linked_products||b.imported_products-a.imported_products);
  return {options,unresolved_source_groups:unresolved,source_group_count:groups.size};
}