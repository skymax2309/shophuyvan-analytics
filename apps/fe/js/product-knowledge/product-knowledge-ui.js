(function () {
  function fillFromQuery() {
    const params = new URLSearchParams(location.search)
    const sku = params.get('sku') || ''
    const model = params.get('model') || ''
    for (const id of ['pkSkuInput', 'pkSkuFilter', 'pkVisualSkuInput']) {
      const input = document.getElementById(id)
      if (input && sku && !input.value) input.value = sku
    }
    for (const id of ['pkModelInput', 'pkModelFilter', 'pkVisualModelInput']) {
      const input = document.getElementById(id)
      if (input && model && !input.value) input.value = model
    }
  }

  function syncTypeControls() {
    const type = document.getElementById('pkTypeInput')?.value
    const isVerbatim = type === 'installation' || type === 'wiring_diagram'
    const isBundle = window.SHVProductKnowledgeBundle?.isBundleType(type)
    document.querySelector('.pk-verbatim-field')?.classList.toggle('hidden', !isVerbatim)
    document.getElementById('pkBundleFields')?.classList.toggle('hidden', !isBundle)
    document.getElementById('pkContentField')?.classList.toggle('hidden', Boolean(isBundle))
  }

  function jumpFromStat(kind) {
    if (kind === 'unmatched') {
      document.getElementById('pkUnmatchedQuery')?.focus()
      return
    }
    const status = document.getElementById('pkStatusFilter')
    if (status) status.value = kind === 'pending' ? 'pending_review' : kind
    document.getElementById('pkSearchBtn')?.click()
  }

  document.addEventListener('DOMContentLoaded', () => {
    fillFromQuery()
    syncTypeControls()
    document.getElementById('pkTypeInput')?.addEventListener('change', syncTypeControls)
    document.addEventListener('click', event => {
      const jump = event.target.closest('[data-pk-jump]')
      if (jump) jumpFromStat(jump.dataset.pkJump)
    })
  })
})()
