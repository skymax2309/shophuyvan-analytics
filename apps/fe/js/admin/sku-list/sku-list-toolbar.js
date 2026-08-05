(() => {
  let searchTimer = null

  function bind() {
    const search = document.getElementById('skuListSearch')
    const selectAll = document.getElementById('skuListSelectAll')
    const filter = document.getElementById('skuListFilterButton')
    const filterPanel = document.getElementById('skuListFilterPanel')
    const perPage = document.getElementById('skuListPerPage')
    if (search) {
      search.addEventListener('input', () => {
        window.clearTimeout(searchTimer)
        searchTimer = window.setTimeout(() => window.SkuListState.load({ query: search.value.trim() }), 280)
      })
    }
    if (selectAll) selectAll.addEventListener('change', () => window.SkuListState.selectPage(selectAll.checked))
    if (filter && filterPanel) filter.addEventListener('click', () => filterPanel.classList.toggle('is-open'))
    if (perPage) perPage.addEventListener('change', () => window.SkuListState.load({ perPage: Number(perPage.value) || 20 }))
  }

  function sync(state) {
    const currentItems = state.result?.items || []
    const selectAll = document.getElementById('skuListSelectAll')
    if (selectAll) {
      selectAll.checked = currentItems.length > 0 && currentItems.every(item => state.selected.has(item.sku))
      selectAll.indeterminate = !selectAll.checked && currentItems.some(item => state.selected.has(item.sku))
    }
    const perPage = document.getElementById('skuListPerPage')
    if (perPage) perPage.value = String(state.perPage)
    const bulk = document.getElementById('skuListBulkButton')
    if (bulk) bulk.disabled = state.selected.size === 0
  }

  window.SkuListToolbar = { bind, sync }
})()
