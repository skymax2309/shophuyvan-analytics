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
  const deleteButtons = Array.from(document.querySelectorAll('#jobProgressList *')).filter(element =>
    element.innerText &&
    element.innerText.includes('Xóa') &&
    element.hasAttribute('onclick')
  )

  if (!deleteButtons.length) {
    if (typeof showToast === 'function') showToast('Không có lệnh nào để xóa.', 'error')
    return
  }

  const approved = typeof window.reportConfirmAction === 'function'
    ? await window.reportConfirmAction({
        title: 'Dọn toàn bộ lệnh',
        message: `Bạn có chắc muốn xóa toàn bộ ${deleteButtons.length} lệnh này không?`,
        danger: true,
        confirmText: 'Xóa hết'
      })
    : window.confirm(`Bạn có chắc muốn xóa toàn bộ ${deleteButtons.length} lệnh này không?`)
  if (!approved) return

  const originalConfirm = window.confirm
  window.confirm = () => true

  try {
    for (const button of deleteButtons) {
      button.click()
      await new Promise(resolve => setTimeout(resolve, 200))
    }
  } finally {
    window.confirm = originalConfirm
  }

  if (typeof showToast === 'function') {
    showToast('Đã xóa xong toàn bộ lệnh. Danh sách sẽ tự làm mới.')
  }
  setTimeout(() => loadJobProgress(), 1500)
}
