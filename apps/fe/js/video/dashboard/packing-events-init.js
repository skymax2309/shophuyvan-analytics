function attachEvents() {
  document.querySelectorAll('[data-video-subtab]').forEach(button => {
    button.addEventListener('click', () => {
      setVideoSubtab(button.dataset.videoSubtab)
    })
  })

  document.getElementById('videoShopSelect')?.addEventListener('change', event => {
    state.selectedShop = cleanText(event.target.value)
    rememberSelectedVideoShop(state.selectedShop)
    state.selectedVideoKey = ''
    state.detail = null
    state.editItems = []
    state.uploadItems = []
    state.scheduleItems = []
    state.uploadQueue = []
    state.multiShopPreview = null
    state.editCoverUrl = ''
    state.editTitleSuggestions = []
    state.editTitleProvider = ''
    state.editTitleLoading = false
    state.librarySelectedKeys.clear()
    state.libraryQuery = ''
    state.libraryBadTitleOnly = false
    renderUploadPanel()
    renderMultiShopPanel()
    renderAutomationPanel()
    loadDashboard(false).then(loadUploadQueue)
  })

  document.getElementById('videoPeriodType')?.addEventListener('change', event => {
    state.periodType = cleanText(event.target.value) || 'Last7d'
  })

  document.getElementById('videoEndDate')?.addEventListener('change', event => {
    state.endDate = cleanText(event.target.value) || defaultEndDate()
  })

  document.getElementById('videoAnalysisSort')?.addEventListener('change', event => {
    state.analysisSort = cleanText(event.target.value) || 'sales'
    localStorage.setItem('shv_video_analysis_sort', state.analysisSort)
    renderTopVideos()
    renderTopProducts()
    renderInsights()
  })

  document.getElementById('videoAnalysisMin')?.addEventListener('input', event => {
    state.analysisMin = numberValue(event.target.value)
    localStorage.setItem('shv_video_analysis_min', String(state.analysisMin))
    renderTopVideos()
    renderTopProducts()
  })

  document.getElementById('videoSyncBtn')?.addEventListener('click', () => loadDashboard(true))
  document.getElementById('videoRefreshBtn')?.addEventListener('click', () => loadDashboard(false))

  document.addEventListener('click', event => {
    const actionNode = event.target.closest('[data-action]')
    if (!actionNode) return
    const action = cleanText(actionNode.dataset.action)
    if (action === 'set-subtab') {
      setVideoSubtab(actionNode.dataset.targetSubtab)
      return
    }
    if (action === 'select-video') {
      state.selectedVideoKey = cleanText(actionNode.dataset.videoKey)
      const selected = selectedLibraryRow()
      state.detail = selected?.detail_cache || null
      state.editItems = Array.isArray(selected?.links) ? selected.links.map(link => ({
        item_id: cleanText(link.item_id),
        custom_item_name: cleanText(link.custom_item_name),
        product_name: cleanText(link.product_name || link.item_name)
      })) : []
      state.editCoverUrl = preferredVideoCoverUrl(selected, state.detail)
      state.editTitleSuggestions = []
      state.editTitleProvider = ''
      state.editTitleLoading = false
      renderLibrary()
      renderDetail()
      setVideoSubtab('detail')
      return
    }
    if (action === 'show-more-library') {
      state.libraryLimit += 20
      renderLibrary()
      return
    }
    if (action === 'lazada-show-more-library') {
      state.lazadaLibraryLimit += 20
      renderLazadaVideoPanel()
      return
    }
    if (action === 'lazada-select-video') {
      const row = findLazadaLibraryRow(actionNode.dataset.videoId)
      if (row) selectLazadaVideoRow(row)
      renderLazadaVideoPanel()
      setLazadaVideoStatus('Đã chọn video Lazada trong kho đã lưu.', 'success')
      return
    }
    if (action === 'lazada-refresh-video') {
      const videoId = cleanText(actionNode.dataset.videoId)
      if (videoId) state.lazadaVideoId = videoId
      readLazadaVideoDetail()
      return
    }
    if (action === 'lazada-remove-video') {
      removeLazadaVideo(actionNode.dataset.videoId)
      return
    }
    if (action === 'sync-full-library') {
      syncFullVideoLibrary()
      return
    }
    if (action === 'select-filtered-library') {
      libraryRowsForDisplay().forEach(row => {
        const key = cleanText(row.video_key)
        if (key) state.librarySelectedKeys.add(key)
      })
      renderLibrary()
      return
    }
    if (action === 'clear-library-selection') {
      state.librarySelectedKeys.clear()
      renderLibrary()
      return
    }
    if (action === 'delete-selected-videos') {
      submitBulkDeleteVideos()
      return
    }
    if (action === 'load-detail') {
      state.selectedVideoKey = cleanText(actionNode.dataset.videoKey || state.selectedVideoKey)
      const selected = selectedLibraryRow()
      state.detail = selected?.detail_cache || null
      state.editItems = Array.isArray(selected?.links) ? selected.links.map(link => ({
        item_id: cleanText(link.item_id),
        custom_item_name: cleanText(link.custom_item_name),
        product_name: cleanText(link.product_name || link.item_name)
      })) : []
      state.editCoverUrl = preferredVideoCoverUrl(selected, state.detail)
      state.editTitleSuggestions = []
      state.editTitleProvider = ''
      state.editTitleLoading = false
      renderLibrary()
      renderDetail()
      setVideoSubtab('detail')
      loadDetail(cleanText(actionNode.dataset.refresh) === '1')
      return
    }
    if (action === 'delete-video-row') {
      state.selectedVideoKey = cleanText(actionNode.dataset.videoKey || state.selectedVideoKey)
      const selected = selectedLibraryRow()
      state.detail = selected?.detail_cache || null
      state.editItems = Array.isArray(selected?.links) ? selected.links.map(link => ({
        item_id: cleanText(link.item_id),
        custom_item_name: cleanText(link.custom_item_name),
        product_name: cleanText(link.product_name || link.item_name)
      })) : []
      submitDeleteVideo()
      return
    }
    if (action === 'choose-cover') {
      chooseCover(actionNode.dataset.coverUrl)
      return
    }
    if (action === 'add-linked-item') {
      addLinkedItem(cleanText(actionNode.dataset.mode), actionNode.dataset.item)
      return
    }
    if (action === 'remove-linked-item') {
      removeLinkedItem(cleanText(actionNode.dataset.mode), cleanText(actionNode.dataset.itemId))
      return
    }
    if (action === 'suggest-video-title') {
      requestAiVideoTitleSuggestions()
      return
    }
    if (action === 'use-ai-video-title') {
      applyAiVideoTitle(actionNode.dataset.titleIndex)
      return
    }
    if (action === 'suggest-edit-video-title') {
      requestAiEditTitleSuggestions()
      return
    }
    if (action === 'use-ai-edit-video-title') {
      applyAiEditTitle(actionNode.dataset.titleIndex)
      return
    }
    if (action === 'suggest-multi-shop-title') {
      suggestMultiShopTitle(actionNode.dataset.shop)
      return
    }
    if (action === 'search-multi-product') {
      searchMultiShopProduct(actionNode.dataset.shop)
      return
    }
    if (action === 'attach-multi-product') {
      attachMultiShopProduct(actionNode.dataset.shop, actionNode.dataset.itemId)
      return
    }
    if (action === 'remove-multi-product') {
      removeMultiShopProduct(actionNode.dataset.shop, actionNode.dataset.itemId)
      return
    }
    if (action === 'apply-multi-default-time') {
      const value = cleanText(document.getElementById('videoMultiDefaultAt')?.value || multiShopDefaultAt())
      document.querySelectorAll('[data-multi-field="scheduled_at"]').forEach(input => { input.value = value })
      state.multiDefaultScheduledAt = value
      readMultiShopRowsFromDom()
      setStatus('Đã áp dụng giờ đăng mặc định cho tất cả shop trong chiến dịch.', 'success')
      return
    }
    if (action === 'copy-multi-manual') {
      copyTextToClipboard(actionNode.dataset.manualText, 'Đã copy nội dung đăng tay cho shop chưa có API.')
      return
    }
    if (action === 'cancel-video-queue') {
      cancelUploadQueue(actionNode.dataset.queueId)
      return
    }
    if (action === 'start-browser-video-upload') {
      startBrowserVideoUpload(actionNode.dataset.queueId)
      return
    }
    if (action === 'mark-browser-video-posted') {
      markBrowserVideoPosted(actionNode.dataset.queueId)
    }
  })
}

let videoDashboardStarted = false

async function init() {
  if (videoDashboardStarted) return
  videoDashboardStarted = true
  document.getElementById('videoPeriodType').value = state.periodType
  document.getElementById('videoEndDate').value = state.endDate
  const analysisSort = document.getElementById('videoAnalysisSort')
  if (analysisSort) analysisSort.value = state.analysisSort
  const analysisMin = document.getElementById('videoAnalysisMin')
  if (analysisMin) analysisMin.value = state.analysisMin ? String(state.analysisMin) : ''
  renderTabState()
  attachEvents()
  await loadCapabilities()
}

// Module video được tách nhiều chunk; nếu chunk cuối tải sau DOMContentLoaded thì vẫn phải gắn sự kiện dashboard ngay.
if (document.readyState === 'loading') {
  window.addEventListener('DOMContentLoaded', init)
} else {
  init()
}
