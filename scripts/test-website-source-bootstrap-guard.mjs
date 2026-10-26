import assert from 'node:assert/strict';
import {bootstrapWebsitePublicationCore} from '../apps/worker-api/src/core/products/website-publication/root-core.js';
import {searchWebsiteSourceListings} from '../apps/worker-api/src/core/products/website-publication/read-model.js';
const settings=new Map(),statements=[];
const account={id:'acc_88',platform:'provider_w',api_shop_id:'remote88',shop_name:'Display can change',user_name:'import-source'};
const env={DB:{
 prepare(sql){
  let args=[];
  statements.push({sql,get args(){return args}});
  const q={bind(...x){args=x;return q;},
    async first(){
      if(sql.includes('sqlite_master'))return {name:'marketplace_product_knowledge'};
      if(sql.includes('FROM website_publication_settings'))return settings.has(args[0])?{value:settings.get(args[0])}:null;
      if(sql.includes('FROM shops'))return args[0]===account.id?account:null;
      if(sql.includes('FROM marketplace_product_knowledge'))return {known_count:1,mismatched_count:0};
      throw Error('Unexpected read: '+sql);
    },
    async all(){
      if(sql.includes('FROM marketplace_product_knowledge knowledge')){
        assert.ok(sql.includes("LOWER(link.platform) = ?"));
        assert.ok(sql.includes("LOWER(COALESCE(knowledge.platform, '')) = ?"));
        assert.deepEqual(args.slice(0,3),['provider_w','provider_w','import-source']);
        return {results:[{platform_item_id:'item1',product_name:'First item',images:'[]',candidate_root_ids_json:'[]',matched_skus_json:'[]'}]};
      }
      throw Error('Unplanned data read before source configuration');
    },
    async run(){
      if(!/CREATE |ALTER |DROP |INSERT OR IGNORE/.test(sql))throw Error('Unplanned row mutation before source configuration');
      return {success:true};
    }};
   return q;
 },
 async batch(){throw Error('No product data or settings may be mutated in this read-only test');}
}};
await assert.rejects(()=>bootstrapWebsitePublicationCore(env,{},{}),/WEBSITE_SOURCE_CONFIGURATION_REQUIRED/);
assert.ok(!statements.some(s=>/INSERT INTO product_root|INSERT INTO website_product_source_links|INSERT INTO website_product_profiles/.test(s.sql)));
settings.set('active_website_channel_id','site_1');
settings.set('source_binding:site_1',JSON.stringify({channel_id:'site_1',provider_id:'provider_w',account_id:'acc_88',listing_shop_key:'import-source'}));
const records=await searchWebsiteSourceListings(env,{q:'item'});
assert.equal(records.length,1);
assert.equal(records[0].platform_item_id,'item1');
await assert.rejects(()=>searchWebsiteSourceListings(env,{shop:'other-account'}),/WEBSITE_SOURCE_SCOPE_MISMATCH/);
console.log('PASS website bootstrap missing config no product writes, source query scoped by selected provider & importer key');