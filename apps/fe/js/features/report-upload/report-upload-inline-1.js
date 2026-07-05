function ensureReportDialogRoot() {
  let root = document.getElementById('reportDialogRoot')
  if (root) return root

  root = document.createElement('div')
  root.id = 'reportDialogRoot'
  document.body.appendChild(root)
  return root
}

if (typeof window.reportConfirmAction !== 'function') {
  window.reportConfirmAction = function reportConfirmAction({
    title = 'Xác nhận',
    message = '',
    confirmText = 'Đồng ý',
    cancelText = 'Hủy',
    danger = false
  } = {}) {
    return new Promise(resolve => {
      const root = ensureReportDialogRoot()
      root.innerHTML = `
        <div class="report-dialog-backdrop">
          <div class="report-dialog" role="dialog" aria-modal="true" aria-label="${title}">
            <div class="report-dialog__head">
              <strong>${title}</strong>
            </div>
            <div class="report-dialog__body">${message}</div>
            <div class="report-dialog__actions">
              <button type="button" class="report-action-btn" data-action="cancel">${cancelText}</button>
              <button type="button" class="report-action-btn ${danger ? 'report-action-btn--danger' : 'report-action-btn--primary'}" data-action="confirm">${confirmText}</button>
            </div>
          </div>
        </div>
      `

      root.querySelector('[data-action="cancel"]')?.addEventListener('click', () => {
        root.innerHTML = ''
        resolve(false)
      })
      root.querySelector('[data-action="confirm"]')?.addEventListener('click', () => {
        root.innerHTML = ''
        resolve(true)
      })
    })
  }
}

async function deleteAllJobs() {
  if (window.__reportDeleteAllJobsRunning) return

  const deleteButtons = Array.from(document.querySelectorAll('#jobProgressList button[onclick]'))
  const jobIds = [...new Set(deleteButtons
    .map(button => String(button.getAttribute('onclick') || '').match(/^deleteJob\((\d+)\)$/)?.[1])
    .filter(Boolean)
    .map(Number))]

  if (!jobIds.length) {
    if (typeof showToast === 'function') showToast('Không có lệnh nào để xóa.', 'error')
    return
  }

  const approved = typeof window.reportConfirmAction === 'function'
    ? await window.reportConfirmAction({
        title: 'Dọn toàn bộ lệnh',
        message: `Bạn có chắc muốn xóa toàn bộ ${jobIds.length} lệnh đang hiển thị không?`,
        danger: true,
        confirmText: 'Xóa hết'
      })
    : window.confirm(`Bạn có chắc muốn xóa toàn bộ ${jobIds.length} lệnh đang hiển thị không?`)
  if (!approved) return

  const triggerButton = document.querySelector('button[onclick="deleteAllJobs()"]')
  const originalText = triggerButton?.textContent || ''
  if (triggerButton) {
    triggerButton.disabled = true
    triggerButton.textContent = 'Đang xóa...'
  }

  const failed = []
  window.__reportDeleteAllJobsRunning = true

  try {
    for (const id of jobIds) {
      try {
        const response = await fetch(`${API}/api/jobs/${id}`, { method: 'DELETE' })
        const data = await response.json().catch(() => ({}))
        if (!response.ok || data.status !== 'ok') {
          failed.push(id)
        }
      } catch (error) {
        failed.push(id)
      }
    }
  } finally {
    if (triggerButton) {
      triggerButton.disabled = false
      triggerButton.textContent = originalText || 'Xóa tất cả'
    }
    window.__reportDeleteAllJobsRunning = false
  }

  if (typeof showToast === 'function') {
    const deletedCount = jobIds.length - failed.length
    if (failed.length) {
      showToast(`Đã xóa ${deletedCount}/${jobIds.length} lệnh. ${failed.length} lệnh chưa xóa được.`, 'error')
    } else {
      showToast(`Đã xóa ${deletedCount} lệnh. Danh sách sẽ tự làm mới.`)
    }
  }
  if (typeof loadJobProgress === 'function') {
    await loadJobProgress()
  }
}
