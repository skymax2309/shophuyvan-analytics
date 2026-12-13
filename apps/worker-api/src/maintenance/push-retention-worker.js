import { archiveMarketplacePushSyncQueue } from '../core/operations/d1-retention-push-queue.js'

const SERVICE_NAME = 'huyvan-push-retention-worker'

function json(body, status = 200) {
  return Response.json(body, {
    status,
    headers: { 'Cache-Control': 'no-store' }
  })
}

export default {
  async scheduled(controller, env) {
    const now = new Date(controller.scheduledTime || Date.now())
    try {
      const result = await archiveMarketplacePushSyncQueue(env, now)
      console.log(`[CRON] Push retention isolated: status=ok, cutoff=${result.cutoff_date}, archives=${result.archive_objects || 0}, rows_deleted=${result.rows_deleted || 0}, bytes_archived=${result.approx_bytes_archived || 0}`)
    } catch (error) {
      // Fail closed: archive/verify/record errors stop the run before any
      // further delete. Surface the failure in Worker logs, never swallow.
      console.error(`[CRON] Push retention isolated: status=failed, error=${String(error?.message || error)}`)
      throw error
    }
  },

  async fetch(request, env) {
    const url = new URL(request.url)
    if (request.method === 'GET' && url.pathname === '/health') {
      return json({
        ok: true,
        service: SERVICE_NAME,
        retention_days: 14,
        batch_size: 100,
        archive_database: env.LOG_DB ? 'LOG_DB' : '',
        archive_storage: env.LOG_R2 ? 'LOG_R2' : '',
        production_database: env.DB ? 'DB' : ''
      })
    }
    return json({ ok: false, error: 'not_found' }, 404)
  }
}
