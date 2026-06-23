function cleanText(value) {
  return String(value ?? '').replace(/\u00a0/g, ' ').trim()
}

function backupDateString(date = new Date()) {
  return date.toISOString().slice(0, 10)
}

async function readQueryRows(env, query, bindings = []) {
  const result = await env.DB.prepare(query).bind(...bindings).all()
  return Array.isArray(result?.results) ? result.results : []
}

async function readExistingBackupMeta(storage, key) {
  if (!storage?.head) return null
  try {
    const head = await storage.head(key)
    if (!head) return null
    return {
      size: Number(head.size || 0) || 0,
      uploaded: head.uploaded ? new Date(head.uploaded).toISOString() : ''
    }
  } catch {
    return null
  }
}

export async function runLightweightBackup(env, options = {}) {
  const now = options.now instanceof Date ? options.now : new Date()
  if (!env?.DB?.prepare) return { status: 'skipped', reason: 'db_unavailable' }
  if (!env?.STORAGE?.put) return { status: 'skipped', reason: 'storage_unavailable' }

  const [users, shops, jobSummaryRows, jobStatusRows, jobTaskRows, activeJobs, recentJobMeta] = await Promise.all([
    readQueryRows(env, 'SELECT * FROM users'),
    readQueryRows(env, 'SELECT * FROM shops'),
    readQueryRows(env, `
      SELECT COUNT(*) AS total_jobs,
             SUM(LENGTH(COALESCE(payload, ''))) AS payload_bytes,
             SUM(LENGTH(COALESCE(log_text, ''))) AS log_bytes
      FROM jobs
    `),
    readQueryRows(env, `
      SELECT status, COUNT(*) AS total
      FROM jobs
      GROUP BY status
      ORDER BY total DESC, status ASC
    `),
    readQueryRows(env, `
      SELECT task_type, COUNT(*) AS total
      FROM jobs
      GROUP BY task_type
      ORDER BY total DESC, task_type ASC
      LIMIT 50
    `),
    readQueryRows(env, `
      SELECT id, user_id, shop_name, platform, month, year, status, file_url,
             created_at, task_type, r2_file_key, started_at, completed_at, shop_id,
             scheduled_at, from_date, to_date, payload
      FROM jobs
      WHERE status IN ('queued', 'running', 'pending', 'processing')
      ORDER BY id DESC
      LIMIT 1000
    `),
    readQueryRows(env, `
      SELECT id, user_id, shop_name, platform, month, year, status,
             created_at, task_type, started_at, completed_at, shop_id,
             scheduled_at, from_date, to_date,
             LENGTH(COALESCE(payload, '')) AS payload_bytes,
             LENGTH(COALESCE(log_text, '')) AS log_bytes
      FROM jobs
      ORDER BY id DESC
      LIMIT 500
    `)
  ])
  const jobSummary = jobSummaryRows[0] || {}

  const key = `backups/db-backup-${backupDateString(now)}.json`
  const existing = await readExistingBackupMeta(env.STORAGE, key)
  const payload = JSON.stringify({
    generated_at: now.toISOString(),
    source: cleanText(options.source) || 'worker_maintenance',
    snapshot_type: 'lightweight_ops_backup_v2',
    tables: {
      users,
      shops
    },
    jobs: {
      summary: {
        total_jobs: Number(jobSummary.total_jobs || 0) || 0,
        payload_bytes: Number(jobSummary.payload_bytes || 0) || 0,
        log_bytes: Number(jobSummary.log_bytes || 0) || 0
      },
      status_counts: jobStatusRows,
      task_type_counts: jobTaskRows,
      active_jobs: activeJobs,
      recent_job_meta: recentJobMeta
    }
  })
  const payloadBytes = new TextEncoder().encode(payload).byteLength

  await env.STORAGE.put(key, payload, {
    httpMetadata: {
      contentType: 'application/json; charset=utf-8'
    }
  })

  return {
    status: 'ok',
    key,
    bytes_written: payloadBytes,
    replaced_existing: Boolean(existing),
    previous_bytes: existing?.size || 0,
    row_counts: {
      users: users.length,
      shops: shops.length,
      jobs_total: Number(jobSummary.total_jobs || 0) || 0,
      jobs_active: activeJobs.length,
      jobs_recent_meta: recentJobMeta.length
    }
  }
}
