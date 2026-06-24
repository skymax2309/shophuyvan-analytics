import { cleanText } from './message-normalize.js'

export function buildCoreContextSummary(aiContext = {}) {
  return {
    source: aiContext.source,
    order_count: aiContext.orders?.length || 0,
    product_count: aiContext.products?.length || 0,
    warnings: aiContext.warnings || [],
    risk_flags: aiContext.risk_flags || [],
    simple_intent: aiContext.simple_intent || {}
  }
}

export function buildEligibilityProbeResult(input = {}) {
  return {
    ok: true,
    probe_only: true,
    probe: {
      conversation_id: input.conversationId,
      probe_message_id: input.latestCustomer?.id || input.probeMessageId,
      actual_latest_message_id: cleanText(input.actualLatestMessage?.id),
      actual_latest_sender_type: cleanText(input.actualLatestMessage?.sender_type),
      pretend_latest_customer: input.probePretendLatestCustomer === true,
      blocked_only_by_latest_message: input.actualLatestMessage?.sender_type !== 'customer' &&
        input.canSendByCapability &&
        input.evidencePolicy?.allowed_to_send === true &&
        input.evidencePolicy?.context_review_required !== true
    },
    suggestion_preview: {
      id: input.suggestionId,
      conversation_id: input.conversationId,
      message_id: cleanText(input.latestCustomer?.id),
      suggested_text: input.base
    },
    answer_mode: input.productContext.answer_mode,
    product_context: input.productContext,
    ai_status: input.aiStatus,
    ai_status_message: input.aiStatusMessage,
    policy: { ...input.policy, auto_send_allowed_by_capability: input.canSendByCapability },
    capability: input.capability,
    provider: input.provider || 'fallback',
    core_context: buildCoreContextSummary(input.aiContext),
    agent_evidence: input.agentEvidence,
    auto_send_readiness: input.autoSendReadiness,
    auto_send: input.autoSend
  }
}
