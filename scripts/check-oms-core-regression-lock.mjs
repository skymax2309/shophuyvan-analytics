import { createResultCollector } from './check-oms-core-regression-lock/shared.mjs'
import { runManualSyncUiLocks } from './check-oms-core-regression-lock/manual-sync-ui-locks.mjs'
import { runMarketplaceLiveLocks } from './check-oms-core-regression-lock/marketplace-live-locks.mjs'
import { runOrderFinanceLocks } from './check-oms-core-regression-lock/order-finance-locks.mjs'

const { results, pass } = createResultCollector()
const financeFixtures = runOrderFinanceLocks({ pass })
runManualSyncUiLocks({ pass, ...financeFixtures })
await runMarketplaceLiveLocks({ pass })

process.stdout.write(`${JSON.stringify({ ok: true, cases: results }, null, 2)}\n`)
