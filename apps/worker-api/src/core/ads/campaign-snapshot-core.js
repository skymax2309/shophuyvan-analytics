function cleanText(value) {
  return String(value ?? '').replace(/\u00a0/g, ' ').trim()
}

function snapshotIdentity(row) {
  return [
    cleanText(row.platform).toLowerCase(),
    cleanText(row.shop),
    cleanText(row.snapshot_date),
    cleanText(row.campaign_id),
    cleanText(row.product_sku),
    cleanText(row.product_name)
  ].join('|')
}

function spendValue(row) {
  const value = Number(row.spend ?? row.ads_spend)
  return Number.isFinite(value) ? value : 0
}

export function isShopLevelAdsSnapshot(row) {
  const campaignId = cleanText(row.campaign_id)
  const campaignType = cleanText(row.campaign_type).toLowerCase()
  return campaignId.startsWith('all_cpc_ads_hourly:') ||
    campaignId.startsWith('all_cpc_ads_daily:') ||
    campaignType.includes('shop_level_cpc_hourly') ||
    campaignType.includes('shop_level_cpc_daily')
}

export function shopLevelSnapshotRank(row) {
  const updatedTime = Date.parse(cleanText(row.updated_at)) || 0
  const campaignId = cleanText(row.campaign_id)
  const campaignType = cleanText(row.campaign_type).toLowerCase()
  const sourceRank = campaignId.startsWith('all_cpc_ads_daily:') || campaignType.includes('shop_level_cpc_daily') ? 2 : 1
  return { updatedTime, sourceRank }
}

// NEO: Một ngày-shop chỉ dùng nguồn snapshot tổng shop mới nhất; không cộng chồng campaign với snapshot tổng.
export function aggregateCampaignRows(campaigns = []) {
  const groups = new Map()
  for (const row of campaigns) {
    const key = [cleanText(row.platform).toLowerCase(), cleanText(row.shop).toLowerCase(), cleanText(row.snapshot_date)].join('|')
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(row)
  }
  const rows = []
  for (const group of groups.values()) {
    const shopLevel = group.filter(isShopLevelAdsSnapshot)
    if (!shopLevel.length) {
      rows.push(...group)
      continue
    }
    shopLevel.sort((a, b) => {
      const rankA = shopLevelSnapshotRank(a)
      const rankB = shopLevelSnapshotRank(b)
      return rankB.updatedTime - rankA.updatedTime || rankB.sourceRank - rankA.sourceRank
    })
    rows.push(shopLevel[0])
  }
  return rows
}

export function dedupeCampaignSnapshotRows(rows = []) {
  const sorted = [...rows].sort((a, b) => {
    const dateOrder = cleanText(b.snapshot_date).localeCompare(cleanText(a.snapshot_date))
    if (dateOrder) return dateOrder
    const updatedOrder = (Date.parse(cleanText(b.updated_at)) || 0) - (Date.parse(cleanText(a.updated_at)) || 0)
    if (updatedOrder) return updatedOrder
    return spendValue(b) - spendValue(a)
  })
  const seen = new Set()
  return sorted.filter(row => {
    const key = snapshotIdentity(row)
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}
