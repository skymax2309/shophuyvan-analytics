import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8')
const page = read('../apps/fe/pages/profit-dashboard.html')
const monthly = read('../apps/fe/js/dashboard/monthly.js')
const picker = read('../apps/fe/js/components/ShopTreePicker.js')
const dashboard = read('../apps/fe/js/dashboard/main.js')
const structure = read('../apps/fe/css/features/profit-dashboard/profit-dashboard-structure.css')
const mobile = read('../apps/fe/css/features/profit-dashboard/profit-dashboard-mobile.css')

assert.match(page, /profit-monthly-table-wrap/, 'Annual table must have a bounded scroll wrapper.')
assert.match(page, /profit-monthly-table/, 'Annual table must have its own fixed-column class.')
assert.match(page, /monthlySettlementCards/, 'Annual rows must have a mobile card-list owner.')
assert.match(page, /<colgroup>/, 'Annual table must define stable column widths.')

assert.match(monthly, /function renderMonthlyMobileCards/, 'Mobile cards must render the same annual Finance rows.')
assert.match(monthly, /row\.cogs/, 'Annual COGS must be rendered directly from the Finance response.')
assert.match(monthly, /row\.operationCost/, 'Annual operating cost must be rendered directly from the Finance response.')

assert.match(picker, /moveShopPickerToPortal/, 'Shop picker must escape clipping containers when opened.')
assert.match(picker, /positionShopPickerPanel/, 'Shop picker must stay aligned with its trigger.')
assert.match(structure, /shop-picker-panel\.is-portal/, 'Shop picker portal styling must be explicit.')
assert.match(dashboard, /!shopPanel\.contains\(event\.target\)/, 'Outside click must keep a portalled shop picker open.')
assert.match(dashboard, /closest\("#shopPickerPanel"\)/, 'Picker interaction must not collapse the mobile filter panel.')
assert.match(mobile, /profit-monthly-table-wrap/, 'Mobile must hide the dense annual table inside its own wrapper.')
assert.match(mobile, /profit-monthly-card-list/, 'Mobile must show annual finance cards instead of a clipped table.')

console.log('profit dashboard annual UI regression passed')
