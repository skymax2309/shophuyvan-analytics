import assert from 'node:assert/strict'

import {
  canonicalChatShopId,
  chatShopIdentityKeys
} from '../apps/chat-worker-api/src/core/chat-shop-identity-core.js'
import { writeLine } from './test-output.mjs'

assert.equal(canonicalChatShopId('shopee', 'chihuy1984'), '170044686')
assert.equal(canonicalChatShopId('shopee', 'chihuy2309'), '166563639')
assert.equal(canonicalChatShopId('shopee', 'phambich2312'), '178449745')
assert.equal(canonicalChatShopId('shopee', '170044686'), '170044686')
assert.equal(canonicalChatShopId('shopee', 'khogiadungcona'), 'khogiadungcona')
assert.equal(canonicalChatShopId('lazada', 'kinhdoanhonlinegiasoc@gmail.com'), '200166591213')

assert.deepEqual(chatShopIdentityKeys('shopee', 'chihuy1984'), ['170044686', 'chihuy1984'])
assert.deepEqual(chatShopIdentityKeys('shopee', '170044686'), ['170044686', 'chihuy1984'])
assert.deepEqual(chatShopIdentityKeys('tiktok', '0909128999'), ['0909128999'])

writeLine('chat shop identity core passed')
