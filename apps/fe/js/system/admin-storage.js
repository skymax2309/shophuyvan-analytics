(function () {
  const API = (window.SHOPHUYVAN_CHAT_API_BASE || 'https://shophuyvan-chat-api.zacha030596.workers.dev').replace(/\/+$/, '')
  const state = { stats: null }

  const $ = (id) => document.getElementById(id)

  function escapeHtml(value) {
    return String(value ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;')
  }

  function setHtml(id, html) {
    const node = $(id)
    if (node) node.innerHTML = html
  }

  function setStatus(id, text, tone = '') {
    const node = $(id)
    if (!node) return
    node.textContent = text || ''
    if (tone) node.dataset.tone = tone
    else delete node.dataset.tone
  }

  function formatNumber(value) {
    return new Intl.NumberFormat('vi-VN').format(Number(value || 0))
  }

  async function api(path, options = {}) {
    const response = await fetch(`${API}${path}`, {
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      ...options
    })
    const data = await response.json().catch(() => ({}))
    if (!response.ok || data?.ok === false) {
      throw new Error(data?.error_message || data?.message || data?.error || `HTTP ${response.status}`)
    }
    return data
  }

  async function withPending(button, work, pendingText = 'Đang xử lý...') {
    if (!button || button.disabled) return
    const originalText = button.textContent
    button.disabled = true
    button.textContent = pendingText
    try {
      await work()
    } finally {
      button.disabled = false
      button.textContent = originalText
    }
  }

  function renderSummary(stats) {
    setHtml('storageSummaryStats', [
      summaryCard('Hội thoại', formatNumber(stats.conversations_total)),
      summaryCard('Tin nhắn', formatNumber(stats.messages_total)),
      summaryCard('Gợi ý AI', formatNumber(stats.ai_suggestions_total)),
      summaryCard('Bộ nhớ đang dùng', formatNumber(stats.knowledge_entries_active ?? stats.knowledge_entries)),
      summaryCard('Bộ nhớ đang tắt', formatNumber(stats.knowledge_entries_disabled || 0)),
      summaryCard('Thiết bị push', formatNumber(stats.push_subscriptions_active || 0))
    ].join(''))
  }

  function summaryCard(label, value) {
    return `
      <article class="shv-system-stat-card">
        <span>${escapeHtml(label)}</span>
        <strong>${escapeHtml(value)}</strong>
      </article>
    `
  }

  function renderDetailStats(stats) {
    setHtml('dbStats', [
      detailPill('Conversation rows', stats.conversations_total),
      detailPill('Message rows', stats.messages_total),
      detailPill('AI suggestion rows', stats.ai_suggestions_total),
      detailPill('Knowledge active', stats.knowledge_entries_active ?? stats.knowledge_entries),
      detailPill('Knowledge disabled', stats.knowledge_entries_disabled || 0),
      detailPill('Push active', stats.push_subscriptions_active || 0)
    ].join(''))
  }

  function detailPill(label, value) {
    return `
      <div class="shv-system-pill">
        <b>${escapeHtml(label)}</b>
        <span>${escapeHtml(formatNumber(value))}</span>
      </div>
    `
  }

  function renderSyncRows(rows) {
    if (!rows.length) {
      setHtml('syncRows', `
        <tr>
          <td colspan="4">
            <div class="shv-system-empty">Chưa có trạng thái đồng bộ nào được ghi lại.</div>
          </td>
        </tr>
      `)
      return
    }

    setHtml('syncRows', rows.map((row) => `
      <tr>
        <td data-label="Kênh">${escapeHtml(row.channel || 'unknown')}</td>
        <td data-label="Shop">${escapeHtml(row.shop_id || 'Chưa gán shop')}</td>
        <td data-label="Lần thành công gần nhất">${escapeHtml(row.last_success_at || row.last_synced_at || 'Chưa có')}</td>
        <td data-label="Lỗi gần nhất">${escapeHtml(row.last_error_message || 'Không có')}</td>
      </tr>
    `).join(''))
  }

  async function load() {
    setStatus('storageStatus', 'Đang đọc trạng thái lưu trữ và đồng bộ...', 'warn')
    const stats = await api('/api/chat/settings/stats')
    state.stats = stats
    renderSummary(stats)
    renderDetailStats(stats)
    renderSyncRows(Array.isArray(stats.sync_states) ? stats.sync_states : [])
    setStatus('storageStatus', 'Đã tải số liệu lưu trữ, bộ nhớ AI và trạng thái đồng bộ.', 'ok')
  }

  async function exportKnowledge() {
    const result = await api('/api/chat/settings/export', { method: 'POST' })
    setStatus('storageActionStatus', `Đã xuất bộ nhớ AI: ${result.key}`, 'ok')
  }

  async function cleanupAuxData() {
    const result = await api('/api/chat/settings/cleanup', { method: 'POST' })
    setStatus(
      'storageActionStatus',
      `Đã dọn dữ liệu phụ trợ: push cũ ${formatNumber(result.deleted_push_subscriptions || 0)}, dedupe ${formatNumber(result.deleted_dedupe || 0)}.`,
      'ok'
    )
    await load()
  }

  async function resetSettings() {
    await api('/api/chat/settings/reset', {
      method: 'POST',
      body: JSON.stringify({ confirm: 'XAC NHAN' })
    })
    setStatus('storageDangerStatus', 'Đã reset cài đặt Chat/AI về mặc định an toàn.', 'warn')
    const confirmInput = $('resetConfirm')
    const resetBtn = $('resetBtn')
    if (confirmInput) confirmInput.value = ''
    if (resetBtn) resetBtn.disabled = true
    await load()
  }

  document.addEventListener('input', (event) => {
    if (event.target.id !== 'resetConfirm') return
    const resetBtn = $('resetBtn')
    if (resetBtn) resetBtn.disabled = event.target.value !== 'XAC NHAN'
  })

  const reloadBtn = $('storageReloadBtn')
  if (reloadBtn) {
    reloadBtn.onclick = () => withPending(reloadBtn, load, 'Đang tải...')
  }

  const exportBtn = $('exportKbBtn')
  if (exportBtn) {
    exportBtn.onclick = () => withPending(exportBtn, exportKnowledge)
  }

  const cleanupBtn = $('cleanupBtn')
  if (cleanupBtn) {
    cleanupBtn.onclick = () => withPending(cleanupBtn, cleanupAuxData)
  }

  const resetBtn = $('resetBtn')
  if (resetBtn) {
    resetBtn.onclick = () => withPending(resetBtn, resetSettings)
  }

  load().catch((error) => {
    setStatus('storageStatus', error.message || 'Không đọc được trạng thái lưu trữ.', 'bad')
  })
})()
