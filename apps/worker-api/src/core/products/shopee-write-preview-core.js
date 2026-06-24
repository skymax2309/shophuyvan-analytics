import { getShopeeOutletEligibility } from './shopee-outlet-eligibility-core.js'
import { buildShopeeCatalogWriteLane } from './shopee-write-lane-core.js'

function cleanShopeePreviewText(value) {
  return String(value ?? '').trim()
}

export async function attachShopeeWriteLanePreview(env, preview = {}, body = {}) {
  const platform = cleanShopeePreviewText(body?.platform || preview?.rows?.[0]?.platform).toLowerCase()
  if (platform !== 'shopee') return preview

  const shopRef = body?.shop || body?.shop_name || body?.user_name || body?.api_shop_id
  const outletEligibility = shopRef
    ? await getShopeeOutletEligibility(env, { shop: shopRef })
    : {
        owner: 'Product Core',
        platform: 'shopee',
        eligible: false,
        eligibility_status: 'unknown',
        block_code: 'shop_not_provided',
        block_message: 'Preview chua truyen shop nen Product Core chua the danh gia mart/outlet eligibility.',
        next_action: 'provide_shop_identifier'
      }

  const writeLane = buildShopeeCatalogWriteLane({
    actionType: body?.action_type || body?.actionType || preview?.summary?.action_type,
    shopStructure: body?.shop_structure || body?.shopStructure,
    outletItemId: body?.outlet_item_id || body?.outletItemId,
    rows: preview?.rows || []
  })

  return {
    ...preview,
    summary: {
      ...(preview.summary || {}),
      write_lane_mode: writeLane.route_mode,
      distinct_item_count: writeLane.distinct_item_count,
      unresolved_group_count: writeLane.unresolved_group_count,
      outlet_eligibility_status: outletEligibility.eligibility_status || 'unknown',
      outlet_eligible: outletEligibility.eligible === true ? 1 : 0,
      outlet_block_code: outletEligibility.block_code || ''
    },
    write_lane: {
      ...writeLane,
      outlet_eligibility: outletEligibility
    }
  }
}
