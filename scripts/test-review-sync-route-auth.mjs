import assert from 'node:assert/strict'
import fs from 'node:fs'

const reviewsRoute = fs.readFileSync('apps/worker-api/src/routes/reviews/index.js', 'utf8')
const actionsRoute = fs.readFileSync('apps/worker-api/src/routes/api-modules/actions-router.js', 'utf8')
const adminRoute = fs.readFileSync('apps/worker-api/src/routes/admin/index.js', 'utf8')

assert.match(reviewsRoute, /requireAdminPermission/)
assert.match(reviewsRoute, /handleReviews\(request, env, cors, getAdminUserFromRequest\)/)
assert.match(reviewsRoute, /reviews\.sync/)
assert.match(reviewsRoute, /reviews\.write/)
assert.match(actionsRoute, /REVIEW_SYNC_ACTIONS/)
assert.match(actionsRoute, /requireAdminPermission/)
assert.match(adminRoute, /'reviews\.read'/)
assert.match(adminRoute, /'reviews\.sync'/)
assert.match(adminRoute, /'reviews\.write'/)

console.log('review sync route auth guard passed')
