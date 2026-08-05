import assert from 'node:assert/strict'
import {
  collectPublicReviewMedia,
  maskPublicBuyerName,
  normalizePublicReviewRow,
  productReviewLookupKeys
} from '../apps/worker-api/src/core/products/public-site-review-core.js'
import { normalizeLazadaReviewRow, normalizeShopeeReviewRow } from '../apps/worker-api/src/core/reviews/core.js'

const media = collectPublicReviewMedia({
  image_url_list: ['https://cf.shopee.vn/image-a.jpg'],
  video_url_list: ['https://cf.shopee.vn/video-a.mp4']
})
assert.deepEqual(media.images, ['https://cf.shopee.vn/image-a.jpg'])
assert.deepEqual(media.videos, ['https://cf.shopee.vn/video-a.mp4'])

const shopeeAlternateMedia = normalizeShopeeReviewRow({
  comment_id: 'shopee-alt',
  rating_star: 5,
  images: [{ url: 'https://cf.shopee.vn/alternate-image.jpg' }],
  videos: [{ play_url: 'https://cf.shopee.vn/alternate-video.mp4' }]
}, { shop_name: 'shop', api_shop_id: 'shop-id' })
assert.equal(shopeeAlternateMedia.has_media, 1)
assert.deepEqual(JSON.parse(shopeeAlternateMedia.media_payload).image_url_list, ['https://cf.shopee.vn/alternate-image.jpg'])
assert.deepEqual(JSON.parse(shopeeAlternateMedia.media_payload).video_url_list, ['https://cf.shopee.vn/alternate-video.mp4'])

const shopeeOfficialMedia = normalizeShopeeReviewRow({
  comment_id: 'shopee-official',
  rating_star: 5,
  media: {
    image_url_list: ['https://cf.shopee.vn/official-image.jpg'],
    video_url_list: ['https://cf.shopee.vn/official-video.mp4']
  }
}, { shop_name: 'shop', api_shop_id: 'shop-id' })
assert.equal(shopeeOfficialMedia.has_media, 1)
assert.deepEqual(JSON.parse(shopeeOfficialMedia.media_payload).image_url_list, ['https://cf.shopee.vn/official-image.jpg'])
assert.deepEqual(JSON.parse(shopeeOfficialMedia.media_payload).video_url_list, ['https://cf.shopee.vn/official-video.mp4'])

const lazadaAlternateMedia = normalizeLazadaReviewRow({
  id: 'lazada-alt',
  product_id: 'item-id',
  ratings: { overall_rating: 5 },
  media: {
    images: [{ src: 'https://lzd-img.example/review.jpg' }],
    videos: [{ url: 'https://lzd-img.example/review.mp4' }]
  }
}, { shop_name: 'shop', api_shop_id: 'shop-id' }, new Map())
assert.equal(lazadaAlternateMedia.has_media, 1)

assert.equal(maskPublicBuyerName('nguyenvana'), 'ng***a')
assert.equal(maskPublicBuyerName(''), 'Khach mua hang')

const publicReview = normalizePublicReviewRow({
  id: 12,
  platform: 'Shopee',
  buyer_name: 'customer@example.com',
  rating_overall: 5,
  review_status: 'visible',
  review_text: 'Hang tot, lien he 0933190000 https://example.com',
  media_payload: JSON.stringify(media),
  reviewed_at: '2026-05-07T01:11:37.000Z'
})
assert.equal(publicReview.id, 'rv_12')
assert.equal(publicReview.source_label, 'Shopee')
assert.equal(publicReview.buyer_name, 'cu***r')
assert.match(publicReview.text, /so dien thoai da an/)
assert.match(publicReview.text, /link da an/)
assert.equal(publicReview.images.length, 1)
assert.equal(publicReview.videos.length, 1)

const hiddenReview = normalizePublicReviewRow({
  id: 13,
  platform: 'Shopee',
  buyer_name: 'hidden_user',
  rating_overall: 5,
  review_status: 'hidden',
  review_text: 'hidden'
})
assert.equal(hiddenReview, null)

const ratingOnlyReview = normalizePublicReviewRow({
  id: 14,
  platform: 'Shopee',
  buyer_name: 'rating_only_customer',
  rating_overall: 4,
  review_status: 'expired',
  review_text: '',
  media_payload: ''
})
assert.equal(ratingOnlyReview.id, 'rv_14')
assert.equal(ratingOnlyReview.rating, 4)
assert.equal(ratingOnlyReview.text, '')
assert.deepEqual(ratingOnlyReview.images, [])
assert.deepEqual(ratingOnlyReview.videos, [])

const lookup = productReviewLookupKeys({
  sku: 'K059',
  platform_product_id: '4848363969',
  platform_product_ids: ['4848363969'],
  legacy_ids: ['K059'],
  variants: [
    {
      id: 'M1',
      sku: 'K059-WHITE',
      platform_sku: 'K059-WHITE',
      platform_product_id: '4848363969'
    }
  ]
}, 'K059')
assert.ok(lookup.platform_item_ids.includes('4848363969'))
assert.ok(lookup.skus.includes('K059-WHITE'))
assert.ok(lookup.platform_item_ids.length <= 48)
assert.ok(lookup.skus.length <= 48)

const largeLookup = productReviewLookupKeys({
  platform_product_ids: Array.from({ length: 100 }, (_, index) => `item-${index}`),
  legacy_ids: Array.from({ length: 100 }, (_, index) => `legacy-${index}`),
  sku: 'ROOT-SKU',
  variants: Array.from({ length: 100 }, (_, index) => ({
    sku: `VARIANT-${index}`,
    platform_product_id: `variant-item-${index}`,
    id: `model-${index}`
  }))
}, 'ROOT-SKU')
assert.equal(largeLookup.platform_item_ids.length, 48)
assert.equal(largeLookup.skus.length, 48)

console.log('public product reviews tests passed')
