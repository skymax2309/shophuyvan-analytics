import { callShopeeApiWithAutoRefresh } from './auth.js'

export const SHOPEE_PRODUCT_ENDPOINTS = {
  shop_info: '/api/v2/shop/get_shop_info',
  item_list: '/api/v2/product/get_item_list',
  item_base_info: '/api/v2/product/get_item_base_info',
  item_extra_info: '/api/v2/product/get_item_extra_info',
  model_list: '/api/v2/product/get_model_list',
  search_item: '/api/v2/product/search_item',
  update_price: '/api/v2/product/update_price',
  update_stock: '/api/v2/product/update_stock',
  publish_item_to_outlet_shop: '/api/v2/product/publish_item_to_outlet_shop',
  get_mart_item_by_outlet_item_id: '/api/v2/product/get_mart_item_by_outlet_item_id',
  batch_publish_item_to_outlet_shop: '/api/v2/product/batch_publish_item_to_outlet_shop',
  get_batch_task_result: '/api/v2/product/get_batch_task_result'
}

export function getShopeeProductClient(env, options = {}) {
  const base = { env, clientType: 'marketplace_client', ...options }
  return {
    getShopInfo: params => callShopeeApiWithAutoRefresh(env, { ...base, path: SHOPEE_PRODUCT_ENDPOINTS.shop_info, params }),
    getItemList: params => callShopeeApiWithAutoRefresh(env, { ...base, path: SHOPEE_PRODUCT_ENDPOINTS.item_list, params }),
    getItemBaseInfo: params => callShopeeApiWithAutoRefresh(env, { ...base, path: SHOPEE_PRODUCT_ENDPOINTS.item_base_info, params }),
    getItemExtraInfo: params => callShopeeApiWithAutoRefresh(env, { ...base, path: SHOPEE_PRODUCT_ENDPOINTS.item_extra_info, params }),
    getModelList: params => callShopeeApiWithAutoRefresh(env, { ...base, path: SHOPEE_PRODUCT_ENDPOINTS.model_list, params }),
    searchItem: params => callShopeeApiWithAutoRefresh(env, { ...base, path: SHOPEE_PRODUCT_ENDPOINTS.search_item, params }),
    updatePrice: body => callShopeeApiWithAutoRefresh(env, { ...base, path: SHOPEE_PRODUCT_ENDPOINTS.update_price, method: 'POST', body }),
    updateStock: body => callShopeeApiWithAutoRefresh(env, { ...base, path: SHOPEE_PRODUCT_ENDPOINTS.update_stock, method: 'POST', body }),
    publishItemToOutletShop: body => callShopeeApiWithAutoRefresh(env, { ...base, path: SHOPEE_PRODUCT_ENDPOINTS.publish_item_to_outlet_shop, method: 'POST', body }),
    getMartItemByOutletItemId: params => callShopeeApiWithAutoRefresh(env, { ...base, path: SHOPEE_PRODUCT_ENDPOINTS.get_mart_item_by_outlet_item_id, params }),
    batchPublishItemToOutletShop: body => callShopeeApiWithAutoRefresh(env, { ...base, path: SHOPEE_PRODUCT_ENDPOINTS.batch_publish_item_to_outlet_shop, method: 'POST', body }),
    getBatchTaskResult: params => callShopeeApiWithAutoRefresh(env, { ...base, path: SHOPEE_PRODUCT_ENDPOINTS.get_batch_task_result, params })
  }
}
