{
  const Promo = window.SHV_PROMO
  const HASH_OVERVIEW = '#overview'
  const HASH_FLASH_AUTO = '#flash-auto'

  function el(id) {
    return document.getElementById(id)
  }

  function buttonForHash() {
    const hash = String(window.location.hash || '').trim().toLowerCase()
    if (hash === HASH_FLASH_AUTO) {
      return document.querySelector('[data-promo-child-tab="flash-auto"]')
    }
    if (hash.startsWith('#module-')) {
      const moduleKey = hash.slice('#module-'.length)
      return document.querySelector(`[data-promo-child-tab="module"][data-module-key="${moduleKey}"]`)
    }
    return document.querySelector('[data-promo-child-tab="overview"]') || document.querySelector('[data-promo-child-tab]')
  }

  function syncHash(tab, moduleKey = '') {
    const nextHash = tab === 'flash-auto'
      ? HASH_FLASH_AUTO
      : moduleKey
        ? `#module-${moduleKey}`
        : HASH_OVERVIEW
    if (window.location.hash === nextHash) return
    window.history.replaceState(null, '', nextHash)
  }

  function setHeaderActions(isFlashAuto) {
    ;['promotionRefreshBtn', 'promotionSyncBtn', 'promotionCleanupBtn'].forEach(id => {
      const button = el(id)
      if (button) button.hidden = isFlashAuto
    })
  }

  function activateButton(target) {
    document.querySelectorAll('[data-promo-child-tab]').forEach(button => {
      button.classList.toggle('active', button === target)
    })
  }

  function showFlashAuto() {
    el('promotionParentPanel')?.setAttribute('hidden', '')
    el('promotionFlashAutoPanel')?.removeAttribute('hidden')
    setHeaderActions(true)
  }

  function showPromotionList(moduleKey = '') {
    el('promotionFlashAutoPanel')?.setAttribute('hidden', '')
    el('promotionParentPanel')?.removeAttribute('hidden')
    setHeaderActions(false)
    if (moduleKey && window.loadPromotionModule) {
      window.loadPromotionModule(moduleKey)
      return
    }
    if (Promo?.render?.renderModuleCards) Promo.render.renderModuleCards()
  }

  function switchTab(button, options = {}) {
    const { updateHash = true } = options
    activateButton(button)
    const tab = button.dataset.promoChildTab
    if (tab === 'flash-auto') {
      showFlashAuto()
      if (updateHash) syncHash('flash-auto')
      return
    }
    if (tab === 'module') {
      const moduleKey = button.dataset.moduleKey || ''
      showPromotionList(moduleKey)
      if (updateHash) syncHash('module', moduleKey)
      return
    }
    showPromotionList('')
    if (updateHash) syncHash('overview')
  }

  function applyHashRoute() {
    const target = buttonForHash()
    if (!target) return
    switchTab(target, { updateHash: false })
  }

  document.addEventListener('click', event => {
    const button = event.target.closest('[data-promo-child-tab]')
    if (!button) return
    switchTab(button)
  })

  window.addEventListener('hashchange', applyHashRoute)

  document.addEventListener('DOMContentLoaded', () => {
    const target = buttonForHash()
    if (target) {
      switchTab(target, { updateHash: false })
      return
    }
    const initial = document.querySelector('[data-promo-child-tab].active') || document.querySelector('[data-promo-child-tab]')
    if (initial) switchTab(initial)
  })
}
