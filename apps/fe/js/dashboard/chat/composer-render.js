import { activeCanWrite, isBrowserHelperQueued, isManualOnly, state } from './state.js?v=chat-tiktok-helper-send-20260629a'
import { escapeHtml } from './toast.js'

const EMOJI_OPTIONS = [
  ['🙂', '[happy]'],
  ['😄', '[veryhappy]'],
  ['😘', '[blowingkiss]'],
  ['😍', '[love]'],
  ['🙏', '[thanks]'],
  ['👌', '[ok]'],
  ['😕', '[confused]'],
  ['😢', '[sad]']
]

function renderEmojiPicker(conversation = {}) {
  if (!state.emojiPickerOpen) return ''
  const isLazada = String(conversation.channel || '').toLowerCase() === 'lazada'
  return `
    <div class="emoji-picker" role="listbox" aria-label="Chọn emoji">
      ${EMOJI_OPTIONS.map(([display, code]) => `
        <button class="emoji-option" type="button" data-action="insert-emoji-option" data-emoji-display="${escapeHtml(display)}" data-emoji-code="${escapeHtml(isLazada ? code : display)}" title="${escapeHtml(isLazada ? code : display)}">${escapeHtml(display)}</button>
      `).join('')}
    </div>
  `
}

function friendlyAiContextText(value = '') {
  return String(value || '')
    .replace(/Product Core|Order Core|Core|worker_unhandled_error|endpoint|route|context_builder_error/gi, 'dữ liệu kiểm chứng')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function aiContextEvidence() {
  const suggestion = state.aiSuggestion || {}
  const context = suggestion.prompt_context || {}
  const orderCount = Number(context.order_context_count || 0) || 0
  const productCount = Number(context.product_context_count || 0) || 0
  const warnings = Array.isArray(context.core_context_warnings) ? context.core_context_warnings : []
  const evidenceLines = Array.isArray(context.agent_evidence_lines) ? context.agent_evidence_lines : []
  const sourceLabels = Array.isArray(context.agent_source_labels) ? context.agent_source_labels : []
  const missingContext = Array.isArray(context.agent_missing_context) ? context.agent_missing_context : []
  const riskLabels = Array.isArray(context.agent_risk_labels) ? context.agent_risk_labels : []
  const intent = context.simple_intent?.intent || context.simple_intent || ''
  const mode = context.agent_mode === 'reviewed_auto_ready'
    ? 'Sẵn sàng duyệt trước khi tự gửi'
    : context.delivery_mode === 'auto_simple'
      ? 'Tự gửi chỉ khi đủ căn cứ'
      : 'Chờ nhân viên duyệt'
  const warningText = warnings[0] ? friendlyAiContextText(warnings[0]) : ''
  const evidenceText = evidenceLines.length
    ? evidenceLines.map(friendlyAiContextText).join(' · ')
    : `${orderCount ? `${orderCount} đơn` : 'chưa có đơn'} · ${productCount ? `${productCount} sản phẩm` : 'chưa có sản phẩm'}`
  const sourceText = sourceLabels.length ? sourceLabels.map(friendlyAiContextText).join(' · ') : ''
  const missingText = missingContext.length ? missingContext.map(friendlyAiContextText).join(' · ') : ''
  const riskText = friendlyAiContextText(context.agent_handoff_reason || riskLabels[0] || warningText)
  if (!suggestion.id) return ''
  return `
    <section class="ai-suggestion-evidence" aria-label="Bằng chứng AI đã dùng">
      <div>
        <strong>AI đã soạn từ dữ liệu đã kiểm</strong>
        <span>${escapeHtml(mode)} · ${escapeHtml(evidenceText)}</span>
        ${sourceText ? `<small>Nguồn bật: ${escapeHtml(sourceText)}</small>` : ''}
        ${intent ? `<small>${escapeHtml(intent === 'order_status_simple' ? 'Câu hỏi đơn hàng đơn giản' : intent === 'product_info_simple' ? 'Câu hỏi sản phẩm đơn giản' : 'Cần nhân viên xem lại')}</small>` : ''}
        ${missingText ? `<small class="ai-evidence-warning">Thiếu: ${escapeHtml(missingText)}</small>` : ''}
        ${riskText ? `<small class="ai-evidence-warning">Cần duyệt: ${escapeHtml(riskText)}</small>` : ''}
      </div>
      <div class="ai-learning-actions">
        <button class="chat-btn ghost" type="button" data-action="ai-approve-learning">Gửi để AI học</button>
        <button class="chat-btn ghost" type="button" data-action="ai-reject-learning">Hủy học</button>
      </div>
    </section>
  `
}

function renderAiAutoSendCountdown() {
  const run = state.aiAutoSend
  if (!run) return ''
  const total = Math.max(Number(run.total_seconds || 0) || 1, 1)
  const left = Math.max(Number(run.seconds_left || 0) || 0, 0)
  const progress = Math.max(Math.min(((total - left) / total) * 100, 100), 0)
  const sending = run.status === 'sending'
  const cancelling = run.status === 'cancelling'
  return `
    <section class="ai-auto-send-countdown" aria-live="assertive">
      <div class="ai-auto-send-copy">
        <strong>${sending ? 'AI đang gửi tin' : cancelling ? 'Đang hủy tự gửi' : `AI sẽ tự gửi sau ${escapeHtml(left)} giây`}</strong>
        <span>${escapeHtml(run.reason || 'Bạn có thể hủy trước khi gửi.')}</span>
      </div>
      <div class="ai-auto-send-bar" aria-hidden="true"><i style="width:${progress}%"></i></div>
      <button class="chat-btn danger" type="button" data-action="cancel-ai-auto-send" ${sending || cancelling ? 'disabled' : ''}>Hủy gửi</button>
    </section>
  `
}

export function renderComposer() {
  const box = document.getElementById('messageComposer')
  if (!box) return
  const conversation = state.activeConversation
  if (!conversation) {
    box.innerHTML = ''
    return
  }
  const disabled = !activeCanWrite(conversation)
  const helperQueued = isBrowserHelperQueued(conversation)
  const manual = isManualOnly(conversation)
  const sending = state.sending === true
  const suggesting = state.aiSuggesting === true
  const policyWarning = state.composerPolicyWarning
  const warningText = [
    disabled ? 'Shop này chưa có quyền gửi tin từ hệ thống.' : '',
    helperQueued ? 'Shop này dùng bot trình duyệt. Tin sẽ được xếp hàng để bot gửi trên sàn và chỉ đánh dấu đã gửi sau khi bot xác nhận.' : '',
    manual ? 'Shop này cần gửi tay trên sàn. Nút gửi sẽ lưu bản nháp để nhân viên thao tác.' : '',
    policyWarning?.message ? `Từ khóa cần kiểm tra: ${policyWarning.message}` : ''
  ].filter(Boolean).join(' · ')
  const placeholder = helperQueued ? 'Nhập tin để bot trình duyệt gửi cho khách...' : manual ? 'Nhập bản nháp phản hồi...' : 'Nhập tin nhắn cho khách...'
  const primaryLabel = sending ? 'Đang xử lý...' : helperQueued ? 'Xếp hàng gửi' : manual ? 'Lưu bản nháp' : 'Gửi'
  box.innerHTML = `
    ${warningText ? `<div class="composer-warning composer-warning-strip">${escapeHtml(warningText)}</div>` : ''}
    ${aiContextEvidence()}
    ${renderAiAutoSendCountdown()}
    <div id="restrictedKeywordWarning" class="composer-warning keyword-warning" ${policyWarning ? '' : 'hidden'}>${policyWarning ? `⚠️ ${escapeHtml(policyWarning.message)}` : ''}</div>
    <div class="composer-main">
      <textarea id="chatInput" class="composer-input" rows="1" ${disabled ? 'disabled' : ''} placeholder="${escapeHtml(placeholder)}">${escapeHtml(state.composerText || '')}</textarea>
      <div class="composer-actions">
        <button class="chat-btn ghost" type="button" data-action="ai-suggest" ${suggesting || sending ? 'disabled' : ''}>${suggesting ? 'AI đang soạn...' : 'Gợi ý AI'}</button>
        <button class="chat-btn primary" type="button" data-action="send-message" ${disabled || sending ? 'disabled' : ''}>${escapeHtml(primaryLabel)}</button>
      </div>
    </div>
    ${renderEmojiPicker(conversation)}
    <div class="composer-tools composer-tools-compact">
      <input id="chatAttachment" type="file" hidden multiple>
      <button class="chat-btn ghost" type="button" data-action="pick-file" ${disabled ? 'disabled' : ''}>Đính kèm</button>
      <button class="shortcut-btn" type="button" data-action="insert-emoji" ${disabled ? 'disabled' : ''}>Emoji</button>
      <button class="shortcut-btn" type="button" data-action="open-quick-replies">Trả lời nhanh</button>
      <button class="shortcut-btn" type="button" data-action="open-sync-diagnostics">Chẩn đoán</button>
    </div>
    <div id="attachmentPreview" class="attachment-preview"></div>
  `
}
