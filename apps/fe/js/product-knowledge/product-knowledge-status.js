(function () {
  function hasProductDnaSource(row = {}) {
    return Boolean(row.source_dna_version || row.source_visual_dna_id || row.visual_dna_id || row.source_visual_id)
  }

  function needsTextResync(row = {}) {
    return String(row.text_quality_status || '').toLowerCase() === 'needs_resync'
  }

  function productKnowledgeStatus(row = null) {
    if (!row?.id) {
      return { text: 'Chọn sản phẩm để xem trạng thái tri thức.', tone: 'muted' }
    }
    if (needsTextResync(row)) {
      return { text: 'Nội dung nguồn cần được kiểm tra lại trong Product Core.', tone: 'warn' }
    }
    const matchStatus = String(row.match_status || '').toLowerCase()
    const needsReview = Boolean(row.knowledge_review_required) ||
      ['mismatch', 'needs_review'].includes(matchStatus)
    if (needsReview) {
      return { text: 'Tri thức cần được kiểm tra lại.', tone: 'warn' }
    }
    if (row.is_stale === true || Number(row.is_stale || 0) === 1 || matchStatus === 'stale') {
      return { text: 'Bản cũ đã được thay thế.', tone: 'muted' }
    }
    if (hasProductDnaSource(row)) {
      return { text: 'Đang dùng từ Product Core.', tone: 'ok' }
    }
    return { text: 'Đã nhận dữ liệu sản phẩm.', tone: 'muted' }
  }

  function stateBadge(row = {}, esc = value => String(value ?? '')) {
    const status = productKnowledgeStatus(row)
    return `<span class="pk-badge ${esc(status.tone)}">${esc(status.text)}</span>`
  }

  function setProductKnowledgeStatus(qs, row = null) {
    const el = qs('#pkProductKnowledgeStatus')
    if (!el) return
    const status = productKnowledgeStatus(row)
    el.textContent = status.text
    el.dataset.tone = status.tone
  }

  function queueStatusHtml(row = {}, esc = value => String(value ?? '')) {
    const status = productKnowledgeStatus(row)
    return `<small class="pk-flow-status" data-tone="${esc(status.tone)}">${esc(status.text)}</small>`
  }

  window.SHVProductKnowledgeStatus = {
    productKnowledgeStatus,
    queueStatusHtml,
    setProductKnowledgeStatus,
    stateBadge
  }
})()