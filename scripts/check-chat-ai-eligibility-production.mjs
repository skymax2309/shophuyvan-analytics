const CHAT_API_BASE = process.env.SHOPHUYVAN_CHAT_API_BASE || 'https://shophuyvan-chat-api.zacha030596.workers.dev'
const DEFAULT_CHANNEL = process.env.CHAT_AUDIT_CHANNEL || 'shopee'
const DEFAULT_LIMIT = Number(process.env.CHAT_AUDIT_LIMIT || 120)
const DEFAULT_MAX_PROBES = Number(process.env.CHAT_AUDIT_MAX_PROBES || 40)

function parseArgs(argv = []) {
  const options = {
    channel: DEFAULT_CHANNEL,
    limit: DEFAULT_LIMIT,
    maxProbes: DEFAULT_MAX_PROBES,
    onlyActionable: false
  }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--channel' && argv[index + 1]) options.channel = argv[++index]
    else if (arg === '--limit' && argv[index + 1]) options.limit = Math.max(Number(argv[++index]) || DEFAULT_LIMIT, 1)
    else if (arg === '--max-probes' && argv[index + 1]) options.maxProbes = Math.max(Number(argv[++index]) || DEFAULT_MAX_PROBES, 1)
    else if (arg === '--only-actionable') options.onlyActionable = true
  }
  return options
}

function cleanText(value = '') {
  return String(value ?? '').replace(/\s+/g, ' ').trim()
}

async function fetchJson(path, init = {}) {
  const response = await fetch(`${CHAT_API_BASE}${path}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init.headers || {})
    }
  })
  const data = await response.json().catch(() => ({}))
  if (!response.ok || data?.ok === false) {
    throw new Error(cleanText(data.error_message || data.message || data.error || `HTTP ${response.status}`))
  }
  return data
}

function capabilityEligible(conversation = {}) {
  return ['bridge', 'official_api'].includes(cleanText(conversation.send_capability).toLowerCase())
}

function formatRow(row = {}) {
  const status = [
    row.eligibleNow ? 'eligible_now' : '',
    row.blockedOnlyByLatestMessage ? 'blocked_by_latest_message' : '',
    row.handoffRequired ? 'needs_review' : ''
  ].filter(Boolean).join(', ') || 'unknown'
  return [
    row.conversationId,
    row.shopId || '-',
    row.actualLatestSender || '-',
    row.answerMode || '-',
    row.policyStatus || '-',
    row.autoSendEligible ? 'yes' : 'no',
    row.blockedOnlyByLatestMessage ? 'yes' : 'no',
    status,
    cleanText(row.messagePreview).slice(0, 80)
  ].join('\t')
}

async function run() {
  const options = parseArgs(process.argv.slice(2))
  const query = new URLSearchParams({
    channel: options.channel,
    limit: String(options.limit)
  })
  const list = await fetchJson(`/api/chat/conversations?${query.toString()}`)
  const conversations = Array.isArray(list.conversations) ? list.conversations : []
  const candidates = conversations.filter(capabilityEligible).slice(0, options.maxProbes)
  const rows = []

  for (const conversation of candidates) {
    const probe = await fetchJson('/api/chat/ai/eligibility-probe', {
      method: 'POST',
      body: JSON.stringify({
        conversation_id: conversation.id,
        pretend_latest_customer: true
      })
    }).catch(error => ({
      ok: false,
      error_message: error.message
    }))
    if (probe.ok !== true) {
      rows.push({
        conversationId: conversation.id,
        shopId: conversation.shop_id,
        actualLatestSender: '?',
        answerMode: '-',
        policyStatus: 'probe_failed',
        autoSendEligible: false,
        blockedOnlyByLatestMessage: false,
        eligibleNow: false,
        handoffRequired: true,
        messagePreview: `${conversation.last_message_text || ''} | ${probe.error_message || 'probe_failed'}`
      })
      continue
    }
    const actualLatestSender = cleanText(probe.probe?.actual_latest_sender_type).toLowerCase()
    const autoSendEligible = probe.auto_send_readiness?.eligible === true
    const eligibleNow = autoSendEligible && actualLatestSender === 'customer'
    const blockedOnlyByLatestMessage = probe.probe?.blocked_only_by_latest_message === true
    const handoffRequired = probe.agent_evidence?.agent_handoff_required === true || probe.policy?.context_review_required === true
    rows.push({
      conversationId: conversation.id,
      shopId: conversation.shop_id,
      actualLatestSender,
      answerMode: cleanText(probe.answer_mode),
      policyStatus: cleanText(probe.policy?.policy_status),
      autoSendEligible,
      blockedOnlyByLatestMessage,
      eligibleNow,
      handoffRequired,
      messagePreview: conversation.last_message_text || probe.product_context?.input_snapshot?.text || ''
    })
  }

  const actionable = rows.filter(row => row.eligibleNow || row.blockedOnlyByLatestMessage)
  const visibleRows = options.onlyActionable ? actionable : rows
  const summary = {
    totalConversations: conversations.length,
    probed: rows.length,
    eligibleNow: rows.filter(row => row.eligibleNow).length,
    blockedOnlyByLatestMessage: rows.filter(row => row.blockedOnlyByLatestMessage).length,
    needsReview: rows.filter(row => row.handoffRequired).length,
    probeFailed: rows.filter(row => row.policyStatus === 'probe_failed').length
  }

  process.stdout.write(`channel=${options.channel} total=${summary.totalConversations} probed=${summary.probed} eligible_now=${summary.eligibleNow} blocked_only_by_latest_message=${summary.blockedOnlyByLatestMessage} needs_review=${summary.needsReview} probe_failed=${summary.probeFailed}\n`)
  process.stdout.write('conversation_id\tshop_id\tactual_latest\tanswer_mode\tpolicy_status\tauto_send_eligible\tblocked_only_latest\tclassification\tlast_message\n')
  for (const row of visibleRows) process.stdout.write(`${formatRow(row)}\n`)
}

run().catch(error => {
  process.stderr.write(`${cleanText(error.message || error)}\n`)
  process.exitCode = 1
})
