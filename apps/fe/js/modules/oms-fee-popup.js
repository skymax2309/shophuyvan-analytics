export const escapeFeeHtml = value => String(value ?? '').replace(/[&<>"']/g, ch => ({
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#039;'
})[ch])

const getOmsFeePopupState = () => {
  if (typeof window === 'undefined') return { open: false, orderId: '' }
  if (!window.__SHV_OMS_FEE_POPUP_STATE) {
    window.__SHV_OMS_FEE_POPUP_STATE = { open: false, orderId: '' }
  }
  return window.__SHV_OMS_FEE_POPUP_STATE
}

const clamp = (value, min, max) => Math.max(min, Math.min(max, value))

const escapeCssValue = value => {
  if (typeof CSS !== 'undefined' && CSS.escape) return CSS.escape(value)
  return String(value || '').replace(/["\\]/g, '\\$&')
}

export const isOmsFeePopupOpen = orderId => {
  const state = getOmsFeePopupState()
  return Boolean(state.open && state.orderId === String(orderId || ''))
}

export const closeOmsFeePopup = () => {
  if (typeof document === 'undefined') return
  const state = getOmsFeePopupState()
  document.querySelectorAll('[data-oms-fee-panel]').forEach(panel => {
    panel.style.display = 'none'
  })
  document.querySelectorAll('[data-oms-fee-order]').forEach(trigger => {
    trigger.classList.remove('is-open')
  })
  state.open = false
  state.orderId = ''
}

export const syncOmsFeePopupAfterRender = () => {
  if (typeof document === 'undefined' || typeof window === 'undefined') return
  const state = getOmsFeePopupState()
  if (!state.open || !state.orderId) return
  if (window.__SHV_OMS_FEE_RENDERING) return
  const trigger = document.querySelector(`[data-oms-fee-order="${escapeCssValue(state.orderId)}"]`)
  const panel = document.querySelector(`[data-oms-fee-panel="${escapeCssValue(state.orderId)}"]`)
  if (!trigger || !panel) {
    closeOmsFeePopup()
    return
  }

  document.querySelectorAll('[data-oms-fee-panel]').forEach(item => {
    if (item !== panel) item.style.display = 'none'
  })
  document.querySelectorAll('[data-oms-fee-order]').forEach(item => {
    item.classList.toggle('is-open', item === trigger)
  })

  panel.style.display = 'block'
  const triggerRect = trigger.getBoundingClientRect()
  const panelWidth = Math.min(Math.max(panel.offsetWidth || 320, 280), Math.max(280, window.innerWidth - 16))
  const panelHeight = Math.min(panel.offsetHeight || 360, Math.max(240, window.innerHeight - 16))
  const left = clamp(triggerRect.right - panelWidth, 8, Math.max(8, window.innerWidth - panelWidth - 8))
  const belowTop = triggerRect.bottom + 8
  const aboveTop = triggerRect.top - panelHeight - 8
  const top = belowTop + panelHeight <= window.innerHeight - 8
    ? belowTop
    : clamp(aboveTop, 8, Math.max(8, window.innerHeight - panelHeight - 8))

  panel.style.position = 'fixed'
  panel.style.left = `${Math.round(left)}px`
  panel.style.top = `${Math.round(top)}px`
  panel.style.right = 'auto'
  panel.style.maxWidth = 'calc(100vw - 16px)'
  panel.style.maxHeight = 'calc(100vh - 16px)'
}

export const toggleOmsFeePopup = (orderId, event) => {
  event?.stopPropagation?.()
  const state = getOmsFeePopupState()
  const id = String(orderId || '')
  if (state.open && state.orderId === id) {
    closeOmsFeePopup()
    return
  }
  state.open = true
  state.orderId = id
  requestAnimationFrame(syncOmsFeePopupAfterRender)
}

export const installOmsFeePopupWindowBindings = () => {
  if (typeof window === 'undefined') return

  if (!window.switchOmsFinanceTab) {
    window.switchOmsFinanceTab = (button, tab) => {
      const panel = button?.closest?.('.oms-fee-panel')
      if (!panel) return
      panel.querySelectorAll('[data-oms-finance-tab]').forEach(item => {
        item.classList.toggle('active', item.dataset.omsFinanceTab === tab)
      })
      panel.querySelectorAll('[data-oms-finance-panel]').forEach(item => {
        item.classList.toggle('active', item.dataset.omsFinancePanel === tab)
      })
    }
  }

  if (window.__SHV_OMS_FEE_POPUP_EVENTS) return
  window.__SHV_OMS_FEE_POPUP_EVENTS = true
  window.toggleOmsFeePopup = toggleOmsFeePopup
  window.closeOmsFeePopup = closeOmsFeePopup
  window.syncOmsFeePopupAfterRender = syncOmsFeePopupAfterRender
  document.addEventListener('click', event => {
    const target = event.target
    if (target?.closest?.('[data-oms-fee-order]') || target?.closest?.('[data-oms-fee-panel]')) return
    closeOmsFeePopup()
  })
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape') closeOmsFeePopup()
  })
  window.addEventListener('resize', syncOmsFeePopupAfterRender)
  window.addEventListener('scroll', syncOmsFeePopupAfterRender, true)
}
