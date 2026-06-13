import {
  claimChatAiJob,
  completeChatAiJob,
  getChatAiJob,
  heartbeatChatAiJob,
  listChatAiJobs
} from '../core/chat-ai-job-core.js'
import { materializeQueuedChatAiSuggestion } from '../core/ai-policy-core.js'
import { sendJson } from './settings.js'

function cleanText(value = '') {
  return String(value || '').trim()
}

function bearerToken(request) {
  const auth = cleanText(request.headers.get('Authorization'))
  const match = auth.match(/^Bearer\s+(.+)$/i)
  return match ? cleanText(match[1]) : ''
}

function constantTimeEqual(left, right) {
  const a = cleanText(left)
  const b = cleanText(right)
  let diff = a.length === b.length ? 0 : 1
  const max = Math.max(a.length, b.length)
  for (let i = 0; i < max; i += 1) {
    diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0)
  }
  return diff === 0
}

function runnerTokens(env = {}) {
  return [
    env.CHAT_AI_JOBS_TOKEN,
    env.BROWSER_HELPER_SECRET
  ].map(cleanText).filter(token => token.length >= 16)
}

function requireRunnerAuth(request, env) {
  const provided = bearerToken(request) || cleanText(request.headers.get('X-Chat-AI-Jobs-Token'))
  const tokens = runnerTokens(env)
  if (!tokens.length) return { ok: false, status: 503, error: 'chat_ai_jobs_token_not_configured' }
  if (!provided) return { ok: false, status: 401, error: 'chat_ai_jobs_auth_required' }
  if (!tokens.some(token => constantTimeEqual(provided, token))) {
    return { ok: false, status: 403, error: 'chat_ai_jobs_auth_forbidden' }
  }
  return { ok: true }
}

async function bodyJson(request) {
  return request.json().catch(() => ({}))
}

function responseForResult(result) {
  if (result?.ok !== false) return sendJson(result)
  return sendJson(result, result.status || 400)
}

function uiJob(job = {}) {
  return {
    id: cleanText(job.id),
    status: cleanText(job.status || 'queued'),
    conversation_id: cleanText(job.conversation_id),
    message_id: cleanText(job.message_id),
    channel: cleanText(job.channel),
    shop_id: cleanText(job.shop_id),
    attempt_count: Number(job.attempt_count || 0),
    max_attempts: Number(job.max_attempts || 3),
    error_code: cleanText(job.error_code),
    error_message: cleanText(job.error_message),
    suggestion_id: cleanText(job.suggestion_id),
    suggestion: job.suggestion || null,
    result: {
      provider: cleanText(job.result?.provider)
    },
    created_at: cleanText(job.created_at),
    updated_at: cleanText(job.updated_at),
    completed_at: cleanText(job.completed_at)
  }
}

export async function handleAiJobRoute(request, env, params = {}) {
  const url = new URL(request.url)
  if (params.claim && request.method === 'POST') {
    const auth = requireRunnerAuth(request, env)
    if (!auth.ok) return sendJson({ ok: false, error: auth.error }, auth.status)
    return responseForResult(await claimChatAiJob(env, await bodyJson(request)))
  }

  if (params.id && params.action && request.method === 'POST') {
    const auth = requireRunnerAuth(request, env)
    if (!auth.ok) return sendJson({ ok: false, error: auth.error }, auth.status)
    const body = await bodyJson(request)
    if (params.action === 'heartbeat') {
      return responseForResult(await heartbeatChatAiJob(env, params.id, body))
    }
    if (params.action === 'complete') {
      return responseForResult(await completeChatAiJob(env, params.id, body, {
        materialize: (job, result, input) => materializeQueuedChatAiSuggestion(env, job, result, input)
      }))
    }
  }

  if (params.id && request.method === 'GET') {
    const job = await getChatAiJob(env, params.id)
    if (!job) return sendJson({ ok: false, error: 'chat_ai_job_not_found' }, 404)
    return sendJson({ ok: true, job: uiJob(job) })
  }

  if (params.list && request.method === 'GET') {
    const auth = requireRunnerAuth(request, env)
    if (!auth.ok) return sendJson({ ok: false, error: auth.error }, auth.status)
    return sendJson({
      ok: true,
      jobs: await listChatAiJobs(env, {
        status: url.searchParams.get('status') || 'all',
        conversation_id: url.searchParams.get('conversation_id') || '',
        limit: url.searchParams.get('limit') || 50
      })
    })
  }

  return sendJson({ ok: false, error: 'method_not_allowed' }, 405)
}
