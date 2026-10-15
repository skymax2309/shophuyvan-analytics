(function () {
  const TYPE_LABELS = {
    usage: 'Công dụng',
    compatibility: 'Tương thích',
    installation: 'Lắp đặt',
    wiring_diagram: 'Sơ đồ đấu nối',
    safety_warning: 'Cảnh báo an toàn',
    faq: 'Câu hỏi thường gặp',
    troubleshooting: 'Xử lý lỗi'
  }

  const KNOWLEDGE_STATUS = {
    draft: { text: 'Đã đồng bộ', tone: 'muted' },
    pending_review: { text: 'Đã đồng bộ', tone: 'muted' },
    approved: { text: 'Đang dùng', tone: 'ok' },
    rejected: { text: 'Không dùng', tone: 'bad' },
    superseded: { text: 'Đã thay thế', tone: 'muted' }
  }

  const EVENT_LABELS = {
    visual_dna_synced: 'Đã đồng bộ DNA hình ảnh',
    visual_dna_sync_idempotent: 'Đã nhận lại bản không đổi',
    visual_dna_sync_conflict: 'Có xung đột khi đồng bộ',
    visual_dna_sync_rejected: 'Bản DNA chưa được xác nhận',
    knowledge_created: 'Đã ghi nhận vào Product Core',
    knowledge_updated: 'Đã cập nhật trong Product Core',
    knowledge_pending_review: 'Đã lưu trong Product Core',
    knowledge_approved: 'Đang dùng',
    knowledge_rejected: 'Không dùng'
  }

  const UNMATCHED_STATUS = {
    new: { text: 'Chưa xử lý', tone: 'warn' },
    resolved: { text: 'Đã nối sản phẩm', tone: 'ok' },
    ignored: { text: 'Đã bỏ qua', tone: 'muted' }
  }

  const SOURCE_LABELS = {
    original_wiring_image: 'Ảnh gốc đấu nối',
    original_installation_image: 'Ảnh gốc lắp đặt',
    ai_reference_diagram: 'Sơ đồ AI vẽ lại',
    source_document: 'Tài liệu nguồn'
  }

  const SOURCE_STATUS = {
    pending_review: { text: 'Đã đồng bộ', tone: 'muted' },
    approved: { text: 'Đang dùng', tone: 'ok' },
    active: { text: 'Đang lưu', tone: 'muted' },
    rejected: { text: 'Không dùng', tone: 'bad' }
  }

  function esc(value) {
    return String(value ?? '')
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
      .replaceAll("'", '&#039;')
  }

  function badge(item) {
    return `<span class="pk-badge ${item.tone}">${esc(item.text)}</span>`
  }

  function typeLabel(type) {
    if (type === 'bundle_contents') return window.SHVProductKnowledgeBundle?.TYPE_LABEL || 'Combo / phụ kiện đi kèm'
    return TYPE_LABELS[type] || ''
  }

  function knowledgeBadge(status) {
    return badge(KNOWLEDGE_STATUS[status] || KNOWLEDGE_STATUS.draft)
  }

  function unmatchedBadge(status) {
    return badge(UNMATCHED_STATUS[status] || UNMATCHED_STATUS.new)
  }

  function sourceLabel(type) {
    return SOURCE_LABELS[type] || type || 'Nguồn ảnh'
  }

  function sourceTitle(type) {
    return SOURCE_LABELS[type] || 'Ảnh hướng dẫn'
  }

  function sourceBadge(status) {
    return badge(SOURCE_STATUS[status] || SOURCE_STATUS.pending_review)
  }

  function eventLabel(type) {
    return EVENT_LABELS[type] || 'Đã cập nhật'
  }

  window.SHVProductKnowledgeMeta = {
    eventLabel,
    knowledgeBadge,
    sourceBadge,
    sourceLabel,
    sourceTitle,
    typeLabel,
    unmatchedBadge
  }
})()