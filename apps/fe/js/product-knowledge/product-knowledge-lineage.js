(function () {
  function esc(value) {
    return String(value ?? '')
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
      .replaceAll("'", '&#039;')
  }

  function clean(value, limit = 120) {
    return String(value ?? '').replace(/\u00a0/g, ' ').trim().slice(0, limit)
  }

  function dnaVersion(row = {}) {
    return clean(row.source_dna_version, 80)
  }

  function staleReasonText(row = {}) {
    const reason = clean(row.stale_reason, 80)
    if (!reason) return 'Đã cũ do DNA mới.'
    if (reason === 'dna_version_changed') return 'Đã cũ do DNA mới.'
    return 'Cần soạn lại theo DNA hiện tại.'
  }

  function queueMeta(row = {}) {
    const dna = dnaVersion(row)
    if (!dna) return 'Chưa gắn DNA'
    return row.is_stale ? `DNA ${dna} · Cần soạn lại` : `DNA ${dna} · Đang khớp`
  }

  function helpHtml(row = {}, fallbackHtml = '') {
    if (!row?.id) return fallbackHtml
    const dna = dnaVersion(row)
    if (!dna) return `${fallbackHtml}<br><span class="pk-inline-meta">Tri thức này chưa gắn với DNA cụ thể.</span>`
    const status = row.is_stale ? staleReasonText(row) : 'Đang khớp với bản DNA hiện tại.'
    return `${fallbackHtml}<br><span class="pk-inline-meta">DNA của tri thức: ${esc(dna)} · ${esc(status)}</span>`
  }

  function visualMatchText(knowledge = {}, visualDna = {}) {
    const current = clean(visualDna?.dna_version, 80)
    const source = dnaVersion(knowledge)
    if (!current) return 'Chưa có DNA duyệt'
    if (!knowledge?.id) return 'Chưa chọn tri thức'
    if (!source) return 'Tri thức chưa gắn DNA'
    return !knowledge.is_stale && source === current ? 'Đang khớp' : 'Chưa khớp DNA mới'
  }

  function staleParam(value) {
    if (value === 'stale') return '1'
    if (value === 'current') return '0'
    return ''
  }

  window.SHVProductKnowledgeLineage = {
    helpHtml,
    queueMeta,
    staleParam,
    visualMatchText
  }
})()
