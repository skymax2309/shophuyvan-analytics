(() => {
  const api = window.SHV_AUTH?.API || window.SHV_API || 'https://huyvan-worker-api.nghiemchihuy.workers.dev'
  const state = { status: 'all', query: '', page: 1, perPage: 20, result: null, selected: new Set(), loading: false, error: '' }
  const listeners = new Set()
  let activeRequest = null

  function snapshot() {
    return { ...state, selected: new Set(state.selected) }
  }

  function notify() {
    for (const listener of listeners) listener(snapshot())
  }

  function queryString() {
    const query = new URLSearchParams({ status: state.status, page: String(state.page), per_page: String(state.perPage) })
    if (state.query) query.set('q', state.query)
    return query.toString()
  }

  async function load(change = {}) {
    Object.assign(state, change)
    if (change.status !== undefined || change.query !== undefined || change.perPage !== undefined) state.page = 1
    activeRequest?.abort()
    const requestController = new AbortController()
    activeRequest = requestController
    state.loading = true
    state.error = ''
    notify()
    try {
      const response = await fetch(`${api}/api/products/list?${queryString()}`, { signal: requestController.signal })
      const payload = await response.json().catch(() => ({}))
      if (!response.ok || payload.status !== 'ok') throw new Error(payload.message || 'Không tải được danh sách sản phẩm.')
      state.result = payload
      const visibleSkus = new Set((payload.items || []).map(item => item.sku))
      state.selected = new Set([...state.selected].filter(sku => visibleSkus.has(sku)))
      window.allSkus = (payload.items || []).map(item => ({ ...item }))
    } catch (error) {
      if (error.name !== 'AbortError') state.error = error.message || 'Không tải được danh sách sản phẩm.'
    } finally {
      if (activeRequest === requestController) {
        state.loading = false
        notify()
      }
    }
  }

  function setSelected(sku, checked) {
    if (checked) state.selected.add(sku)
    else state.selected.delete(sku)
    notify()
  }

  function selectPage(checked) {
    for (const item of state.result?.items || []) {
      if (checked) state.selected.add(item.sku)
      else state.selected.delete(item.sku)
    }
    notify()
  }

  window.SkuListState = {
    get: snapshot,
    load,
    setSelected,
    selectPage,
    clearSelected() { state.selected.clear(); notify() },
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener) }
  }
})()
