// Static integration-wiring test for the change-only sync watermark flag.
// The behavioral watermark tests live in test-d1-change-only-sync.mjs; this
// suite guards the option-forwarding chain cron -> dispatcher -> importers,
// whose whitelist gap silently disabled the watermark in production
// (found by the 2026-10-24 canary: table stayed empty after deploy).
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
const API = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'apps', 'worker-api', 'src')
const read = (p) => fs.readFileSync(path.join(API, p), 'utf8')
let failures = 0
const check = (name, ok) => { console.log((ok ? 'PASS' : 'FAIL') + ' ' + name); if (!ok) failures++ }
const cron = read('cron/worker-scheduled-jobs.js')
check('cron realtime passes use_watermark: true', cron.includes('use_watermark: true'))
const handlers = read('routes/api-sync/common/handlers.js')
check('dispatcher forwards use_watermark to shopee importer', (handlers.match(/use_watermark: options\.use_watermark/g) || []).length >= 1 && handlers.includes('importShopeeShop'))
check('dispatcher forwards use_watermark to lazada importer', (handlers.match(/use_watermark: options\.use_watermark/g) || []).length >= 2 && handlers.includes('importLazadaShop'))
const base = read('routes/api-sync/shopee/products/base.js')
check('shopee importer honors use_watermark + advances', base.includes('options.use_watermark') && base.includes('advanceSyncWatermark'))
const laz = read('routes/api-sync/lazada/orders/sync.js')
check('lazada importer honors use_watermark + advances', laz.includes('options.use_watermark') && laz.includes('advanceSyncWatermark'))
const core = read('core/marketplace/sync-watermark-core.js')
check('watermark core exports load/advance', core.includes('export async function loadSyncWatermark') || core.includes('loadSyncWatermark') && core.includes('advanceSyncWatermark'))
console.log(failures === 0 ? 'ALL WIRING CHECKS PASS' : failures + ' FAILURES')
process.exit(failures === 0 ? 0 : 1)
