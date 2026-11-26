import { createResultCollector } from './check-oms-core-regression-lock/shared.mjs'
import { runManualSyncUiLocks } from './check-oms-core-regression-lock/manual-sync-ui-locks.mjs'
import { runMarketplaceLiveLocks } from './check-oms-core-regression-lock/marketplace-live-locks.mjs'

const { results, pass } = createResultCollector()
runManualSyncUiLocks({ pass })
await runMarketplaceLiveLocks({ pass })

process.stdout.write(`${JSON.stringify({ ok: true, cases: results }, null, 2)}\n`)
