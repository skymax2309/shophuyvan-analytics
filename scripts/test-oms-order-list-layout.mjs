import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')

const page = read('apps/fe/pages/oms-dashboard.html')
const renderer = read('apps/fe/js/modules/oms-render.js')
const drawer = read('apps/fe/js/modules/oms-order-detail-drawer.js')
const layoutCss = read('apps/fe/css/oms-dashboard/oms-order-list-layout.css')
const drawerCss = read('apps/fe/css/oms-dashboard/oms-order-detail-drawer.css')
const mobileCss = read('apps/fe/css/oms-dashboard/order-card-v2.css')

assert.match(page, /class="oms-col-check"/)
assert.match(page, /<th>Đơn hàng<\/th>/)
assert.match(page, /<th>Tổng quan tiền<\/th>/)
assert.match(page, /id="omsOrderDetailDrawer"/)
assert.match(page, /id="omsOrderDetailOverlay"/)

assert.match(renderer, /data-oms-order-detail/)
assert.match(renderer, /class="oms-finance-cell"/)
assert.match(renderer, /class="oms-action-cell"/)
assert.doesNotMatch(renderer, /<td data-label="Sàn">/)
assert.doesNotMatch(renderer, /mobile-card-style/)

assert.match(layoutCss, /table-layout:\s*fixed/)
assert.match(layoutCss, /\.oms-col-item/)
assert.match(layoutCss, /\.oms-action-cell/)
assert.match(drawerCss, /\.oms-order-detail-drawer/)
assert.match(drawerCss, /body\.oms-order-detail-open/)
assert.match(drawer, /const profit = order\.profit_real/)
assert.doesNotMatch(drawer, /profit_real \|\| 0/)
assert.doesNotMatch(mobileCss, /nth-child\(8\)[\s\S]*nth-child\(9\)/)

console.log('OMS order-list layout contract: PASS')
