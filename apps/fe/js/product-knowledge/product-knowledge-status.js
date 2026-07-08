(function () {
  function hasImageFlowSource(row = {}) {
    return Boolean(row.source_dna_version || row.source_visual_dna_id || row.visual_dna_id || row.source_visual_id)
  }

  function needsTextResync(row = {}) {
    return String(row.text_quality_status || '').toLowerCase() === 'needs_resync'
  }

  function imageFlowStatus(row = null) {
    if (!row?.id) {
      return { text: 'Chọn sản phẩm để xem trạng thái ImageFlow.', tone: 'muted' }
    }
    if (needsTextResync(row)) {
      return { text: 'Cần đồng bộ lại từ ImageFlow.', tone: 'warn' }
    }
    const matchStatus = String(row.match_status || '').toLowerCase()
    const needsReview = Boolean(row.knowledge_review_required) ||
      ['mismatch', 'needs_review'].includes(matchStatus)
    if (needsReview) {
      return { text: 'ImageFlow vừa cập nhật, cần xem lại.', tone: 'warn' }
    }
    if (row.is_stale === true || Number(row.is_stale || 0) === 1 || matchStatus === 'stale') {
      return { text: 'Bản cũ đã được thay thế.', tone: 'muted' }
    }
    if (hasImageFlowSource(row)) {
      return { text: 'Đang dùng từ ImageFlow.', tone: 'ok' }
    }
    return { text: 'Đã nhận dữ liệu sản phẩm.', tone: 'muted' }
  }

  function stateBadge(row = {}, esc = value => String(value ?? '')) {
    const status = imageFlowStatus(row)
    return `<span class="pk-badge ${esc(status.tone)}">${esc(status.text)}</span>`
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
    queueStatusHtml,
    setImageFlowStatus,
    stateBadge
  }
})()
