(function () {
  function imageFlowStatus(row = null) {
    if (!row?.id) {
      return { text: 'Chọn sản phẩm để xem trạng thái ImageFlow.', tone: 'muted' }
    }
    const matchStatus = String(row.match_status || '').toLowerCase()
    const needsReview = Boolean(row.knowledge_review_required) || ['stale', 'mismatch', 'needs_review'].includes(matchStatus)
    if (needsReview) {
      return { text: 'ImageFlow vừa cập nhật, nên xem lại nội dung.', tone: 'warn' }
    }
    if (row.source_dna_version || row.visual_dna_id || row.source_visual_id || row.updated_at) {
      return { text: 'Đang khớp với ImageFlow.', tone: 'ok' }
    }
    return { text: 'Đã nhận dữ liệu từ ImageFlow.', tone: 'muted' }
  }

  function setImageFlowStatus(qs, row = null) {
    const el = qs('#pkImageFlowStatus')
    if (!el) return
    const status = imageFlowStatus(row)
    el.textContent = status.text
    el.dataset.tone = status.tone
  }

  function queueStatusHtml(row = {}, esc = value => String(value ?? '')) {
    const status = imageFlowStatus(row)
    return `<small class="pk-flow-status" data-tone="${esc(status.tone)}">${esc(status.text)}</small>`
  }

  window.SHVProductKnowledgeStatus = {
    imageFlowStatus,
    setImageFlowStatus,
    queueStatusHtml
  }
})()
