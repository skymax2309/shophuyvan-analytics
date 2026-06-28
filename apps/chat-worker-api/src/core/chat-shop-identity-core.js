import { cleanText, normalizeChannel } from './message-normalize.js'

const SHOP_ID_ALIASES = {
  shopee: {
    chihuy1984: '170044686',
    chihuy2309: '166563639',
    phambich2312: '178449745'
  },
  lazada: {
    'kinhdoanhonlinegiasoc@gmail.com': '200166591213'
  }
}

function aliasMapForChannel(channel) {
  return SHOP_ID_ALIASES[normalizeChannel(channel)] || {}
}

export function canonicalChatShopId(channel, shopId) {
  const raw = cleanText(shopId)
  if (!raw) return ''
  const aliases = aliasMapForChannel(channel)
  return aliases[raw.toLowerCase()] || raw
}

export function chatShopIdentityKeys(channel, shopId) {
  const canonical = canonicalChatShopId(channel, shopId)
  if (!canonical) return []
  const keys = new Set([canonical])
  const aliases = aliasMapForChannel(channel)
  for (const [alias, target] of Object.entries(aliases)) {
    if (target === canonical) keys.add(alias)
  }
  return [...keys]
}
