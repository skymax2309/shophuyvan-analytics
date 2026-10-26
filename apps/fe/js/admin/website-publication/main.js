(function websitePublicationMainModule() {
  const state = {
    productsByRoot: new Map(),
    rootBySku: new Map(),
    current: null,
    mergePreview: null,
    bootstrapConflicts: [],
    categories: null,
    indexLoaded: false,
    bootstrapRunning: false,
    pendingSku: '',
    sourceOptions: [],
    sourceSaving: false
  }

  function cleanText(value) {
    return String(value ?? '').replace(/\u00a0/g, ' ').trim()
  }

  function skuKey(value) {
    return cleanText(value)
  }

  function escapeHtml(value) {
    return cleanText(value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;')
  }

  function applyIndex(data = {}, flatProducts = window.allSkus || []) {
    state.productsByRoot.clear()
    state.rootBySku.clear()
    for (const product of data.products || []) {
      state.productsByRoot.set(product.root_id, product)
      for (const sku of product.member_skus || []) state.rootBySku.set(skuKey(sku), product.root_id)
    }
    for (const [sku, rootId] of Object.entries(data.sku_to_root || {})) state.rootBySku.set(skuKey(sku), rootId)
    for (const row of flatProducts) {
      const rootId = state.rootBySku.get(skuKey(row.sku))
      row.website_publication = rootId ? state.productsByRoot.get(rootId) || null : null
    }
    state.indexLoaded = true
  }

  window.loadWebsitePublicationIndex = async function loadWebsitePublicationIndex(flatProducts = []) {
    try {
      const data = await window.WebsitePublicationApi.list({ limit: 1000 })
      applyIndex(data, flatProducts)
    } catch (error) {
      state.indexLoaded = false
      state.lastIndexError = error.message || 'Không tải được trạng thái website.'
    }
  }

  window.websitePublicationBadgeHtml = function websitePublicationBadgeHtml(product = {}) {
    const publication = product.website_publication
    if (!publication) {
      return '<span class="website-publication-list-badge" data-state="pending_link">Chưa khởi tạo</span>'
    }
    return `<span class="website-publication-list-badge" data-state="${escapeHtml(publication.website_state)}">${escapeHtml(publication.website_state_label)}</span>`
  }

  async function categories() {
    if (state.categories) return state.categories
    try {
      const data = await window.WebsitePublicationApi.categories()
      state.categories = data.categories || []
    } catch {
      state.categories = []
    }
    return state.categories
  }

  function updateProductState(product) {
    if (!product?.root_id) return
    state.productsByRoot.set(product.root_id, product)
    for (const sku of product.member_skus || []) state.rootBySku.set(skuKey(sku), product.root_id)
    for (const row of window.allSkus || []) {
      if (state.rootBySku.get(skuKey(row.sku)) === product.root_id) row.website_publication = product
    }
  }

  async function refreshIndex() {
    const data = await window.WebsitePublicationApi.list({ limit: 1000 })
    applyIndex(data, window.allSkus || [])
    window.skuTree = typeof window.buildSkuTree === 'function' ? window.buildSkuTree(window.allSkus || []) : window.skuTree
    if (typeof window.renderSkuTables === 'function') window.renderSkuTables()
  }

  function conflictForSku(sku) {
    const key = skuKey(sku)
    return state.bootstrapConflicts.find(conflict => (conflict.unmapped_skus || []).some(item => skuKey(item) === key)) || null
  }

  async function bootstrapIfNeeded(sku) {
    if (state.rootBySku.has(skuKey(sku))) return { ready: true, conflict: null }
    if (state.bootstrapRunning) return { ready: false, conflict: null }
    state.bootstrapRunning = true
    window.WebsitePublicationDrawer.setLoading('Đang tạo liên kết Sản phẩm gốc với website...')
    try {
      const result = await window.WebsitePublicationApi.bootstrap()
      state.bootstrapConflicts = result.roots?.conflicts || []
      await refreshIndex()
      if (!state.rootBySku.has(skuKey(sku)) && !state.bootstrapConflicts.length) {
        const conflictData = await window.WebsitePublicationApi.conflicts()
        state.bootstrapConflicts = conflictData.conflicts || []
      }
      return {
        ready: state.rootBySku.has(skuKey(sku)),
        conflict: conflictForSku(sku)
      }
    } finally {
      state.bootstrapRunning = false
    }
  }

  window.openWebsitePublication = async function openWebsitePublication(sku) {
    const drawer = window.WebsitePublicationDrawer
    drawer.ensure()
    drawer.open()
    drawer.setNotice('', 'info')
    drawer.setLoading()
    try {
      const config = await window.WebsitePublicationApi.sourceConfig()
      if (!config.configured) {
        const sourceChoices = await window.WebsitePublicationApi.sourceOptions()
        state.pendingSku = sku
        state.sourceOptions = Array.isArray(sourceChoices.options) ? sourceChoices.options : []
        drawer.renderSourceSetup(sourceChoices)
        return
      }
      const bootstrap = await bootstrapIfNeeded(sku)
      if (!bootstrap.ready && bootstrap.conflict) {
        drawer.renderConflicts(state.bootstrapConflicts, sku)
        return
      }
      const ready = bootstrap.ready
      if (!ready) throw new Error('SKU này đang chờ xác nhận liên kết Sản phẩm gốc.')
      const rootId = state.rootBySku.get(skuKey(sku))
      const [detail, categoryRows] = await Promise.all([
        window.WebsitePublicationApi.detail(rootId),
        categories()
      ])
      state.current = detail.product
      updateProductState(detail.product)
      drawer.render(detail.product, categoryRows)
    } catch (error) {
      drawer.setLoading('Không tải được cấu hình website.')
      drawer.setNotice(error.message || 'Không tải được cấu hình website.', 'error')
    }
  }

  async function openConflictRoot(rootId) {
    if (!rootId) return
    const drawer = window.WebsitePublicationDrawer
    drawer.setLoading('Đang mở nhóm sản phẩm cần đối chiếu...')
    try {
      const [detail, categoryRows] = await Promise.all([
        window.WebsitePublicationApi.detail(rootId),
        categories()
      ])
      state.current = detail.product
      updateProductState(detail.product)
      drawer.render(detail.product, categoryRows)
      drawer.setNotice('Đang xem một nhóm trong xung đột. Hệ thống chưa tự gộp hoặc đăng bài.', 'warning')
    } catch (error) {
      drawer.setLoading('Không mở được nhóm sản phẩm cần đối chiếu.')
      drawer.setNotice(error.message || 'Không tải được nhóm sản phẩm.', 'error')
    }
  }

  async function saveCurrent() {
    if (!state.current?.root_id) return
    const drawer = window.WebsitePublicationDrawer
    drawer.setBusy(true)
    drawer.setNotice('', 'info')
    try {
      const data = await window.WebsitePublicationApi.save(state.current.root_id, drawer.readForm())
      state.current = data.product
      updateProductState(data.product)
      drawer.render(data.product, await categories())
      if (typeof window.renderSkuTables === 'function') window.renderSkuTables()
      drawer.setNotice('Đã lưu nội dung và trạng thái sản phẩm trên website.', 'success')
      if (typeof window.showToast === 'function') window.showToast('Đã lưu cấu hình website')
    } catch (error) {
      if (error.code === 'WEBSITE_PROFILE_VERSION_CONFLICT') {
        const fresh = await window.WebsitePublicationApi.detail(state.current.root_id).catch(() => null)
        if (fresh?.product) {
          state.current = fresh.product
          updateProductState(fresh.product)
          drawer.render(fresh.product, await categories())
        }
      }
      drawer.setNotice(error.message || 'Không lưu được cấu hình website.', 'error')
    } finally {
      drawer.setBusy(false)
    }
  }

  async function saveSourceConfiguration() {
    if (state.sourceSaving) return
    const selected = cleanText(document.getElementById('websiteSourceAccountSelect')?.value)
    if (!/^\d+$/.test(selected)) {
      window.WebsitePublicationDrawer.setNotice('Vui lòng chọn tài khoản nguồn.', 'warning')
      return
    }
    const option = state.sourceOptions[Number(selected)]
    if (!option) return
    if (option.can_configure === false) {
      window.WebsitePublicationDrawer.setNotice('Tài khoản này cần chuyển liên kết sản phẩm website trước khi chọn làm nguồn.', 'warning')
      return
    }
    const drawer = window.WebsitePublicationDrawer
    drawer.setNotice('', 'info')
    state.sourceSaving = true
    try {
      await window.WebsitePublicationApi.saveSourceConfig({
        provider_id: option.provider_id, account_id: option.account_id, listing_shop_key: option.listing_shop_key
      })
      state.sourceOptions = []
      const sku = state.pendingSku
      state.pendingSku = ''
      drawer.setNotice('Đã xác nhận tài khoản nguồn từ dữ liệu.', 'success')
      if (sku) await window.openWebsitePublication(sku)
    } catch (error) {
      drawer.setNotice(error.message || 'Không thể lưu tài khoản nguồn.', 'error')
    } finally {
      state.sourceSaving = false
    }
  }

  async function searchSources() {
    state.mergePreview = null
    const query = cleanText(document.getElementById('websiteSourceSearch')?.value)
    const target = document.getElementById('websiteSourceResults')
    if (target) target.innerHTML = '<div class="website-source-result-empty">Đang tìm bài nguồn...</div>'
    try {
      const data = await window.WebsitePublicationApi.sources(query)
      window.WebsitePublicationDrawer.renderSources(data.sources || [], state.current?.root_id || '')
    } catch (error) {
      if (target) target.innerHTML = `<div class="website-source-result-empty">${escapeHtml(error.message || 'Không tìm được bài nguồn.')}</div>`
    }
  }

  async function previewRootMerge(sourceLinkId) {
    if (!sourceLinkId) return
    const drawer = window.WebsitePublicationDrawer
    const target = document.getElementById('websiteSourceResults')
    if (target) target.innerHTML = '<div class="website-source-result-empty">Đang kiểm tra các phân loại...</div>'
    try {
      const data = await window.WebsitePublicationApi.mergePreview(sourceLinkId)
      state.mergePreview = data.preview
      drawer.renderMergePreview(data.preview)
    } catch (error) {
      state.mergePreview = null
      if (target) target.innerHTML = `<div class="website-source-result-empty">${escapeHtml(error.message || 'Không xem trước được dữ liệu gộp.')}</div>`
    }
  }

  async function confirmRootMerge() {
    const preview = state.mergePreview
    if (!preview?.source?.source_link_id || !preview?.preview_token) return
    const drawer = window.WebsitePublicationDrawer
    drawer.setBusy(true)
    drawer.setNotice('', 'info')
    try {
      const data = await window.WebsitePublicationApi.confirmMerge({
        source_link_id: preview.source.source_link_id,
        preview_token: preview.preview_token,
        survivor_root_id: preview.survivor_root_id,
        confirm: true
      })
      await refreshIndex()
      state.current = data.product
      state.mergePreview = null
      updateProductState(data.product)
      drawer.render(data.product, await categories())
      if (data.source_refresh?.ok === false) {
        drawer.setNotice(`Đã gộp ${Number(preview.member_count || 0)} phân loại, nhưng dữ liệu liên kết sàn cần đồng bộ lại.`, 'warning')
      } else {
        drawer.setNotice(`Đã gộp ${Number(preview.member_count || 0)} phân loại thành một bài sản phẩm website.`, 'success')
      }
      if (typeof window.showToast === 'function') window.showToast('Đã gộp phân loại cho website')
    } catch (error) {
      drawer.setNotice(error.message || 'Không gộp được các phân loại.', 'error')
      if (error.code === 'WEBSITE_ROOT_MERGE_PREVIEW_STALE') {
        await previewRootMerge(preview.source.source_link_id)
      }
    } finally {
      drawer.setBusy(false)
    }
  }

  async function linkSource(itemId) {
    if (!state.current?.root_id || !itemId) return
    const drawer = window.WebsitePublicationDrawer
    drawer.setBusy(true)
    try {
      const data = await window.WebsitePublicationApi.linkSource(state.current.root_id, {
        platform_item_id: itemId,
        expected_version: state.current.version
      })
      state.current = data.product
      updateProductState(data.product)
      drawer.render(data.product, await categories())
      if (typeof window.renderSkuTables === 'function') window.renderSkuTables()
      drawer.setNotice('Đã chọn bài nguồn cho sản phẩm website.', 'success')
    } catch (error) {
      drawer.setNotice(error.message || 'Không liên kết được bài nguồn.', 'error')
    } finally {
      drawer.setBusy(false)
    }
  }

  function handleClick(event) {
    const action = event.target.closest('[data-action]')?.dataset.action
    if (!action) return
    if (action === 'website-close') window.WebsitePublicationDrawer.close()
    if (action === 'website-save') saveCurrent()
    if (action === 'website-source-search') searchSources()
    if (action === 'website-source-config-confirm') saveSourceConfiguration()
    if (action === 'website-source-link') linkSource(event.target.closest('[data-item-id]')?.dataset.itemId)
    if (action === 'website-root-merge-preview') previewRootMerge(event.target.closest('[data-source-link-id]')?.dataset.sourceLinkId)
    if (action === 'website-root-merge-confirm') confirmRootMerge()
    if (action === 'website-root-merge-cancel') searchSources()
    if (action === 'website-conflict-root') openConflictRoot(event.target.closest('[data-root-id]')?.dataset.rootId)
  }

  function handleChange(event) {
    if (['websiteTitleInherit', 'websiteDescriptionInherit', 'websiteVideoInherit', 'websiteMediaMode'].includes(event.target.id)) {
      window.WebsitePublicationDrawer.applyModes()
    }
  }

  document.addEventListener('click', handleClick)
  document.addEventListener('change', handleChange)
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape') window.WebsitePublicationDrawer.close()
    if (event.key === 'Enter' && event.target.id === 'websiteSourceSearch') {
      event.preventDefault()
      searchSources()
    }
  })
  document.addEventListener('DOMContentLoaded', () => window.WebsitePublicationDrawer.ensure())
})()