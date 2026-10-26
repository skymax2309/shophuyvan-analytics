(function websitePublicationApiModule() {
  function apiBase() {
    return typeof API !== 'undefined' ? API : 'https://huyvan-worker-api.nghiemchihuy.workers.dev'
  }

  async function request(path, options = {}) {
    const url = new URL(path, apiBase())
    if (String(options.method || 'GET').toUpperCase() === 'GET') {
      url.searchParams.set('_website_read', String(Date.now()))
    }
    const response = await fetch(url.toString(), {
      cache: 'no-store',
      ...options,
      headers: {
        'Content-Type': 'application/json',
        ...(options.headers || {})
      }
    })
    const data = await response.json().catch(() => ({}))
    if (!response.ok || data.ok === false) {
      const error = new Error(data.error_message || data.error || `HTTP ${response.status}`)
      error.code = data.error || ''
      error.status = response.status
      error.data = data
      throw error
    }
    return data
  }

  function queryPath(path, params = {}) {
    const url = new URL(path, 'https://local.invalid')
    Object.entries(params).forEach(([key, value]) => {
      if (value !== undefined && value !== null && value !== '') url.searchParams.set(key, String(value))
    })
    return `${url.pathname}${url.search}`
  }

  window.WebsitePublicationApi = {
    list(options = {}) {
      return request(queryPath('/api/site-admin/website-products', options))
    },
    detail(rootId) {
      return request(`/api/site-admin/website-products/${encodeURIComponent(rootId)}`)
    },
    categories() {
      return request('/api/site-admin/website-products/categories?language=vi')
    },
    sourceConfig() {
      return request('/api/site-admin/website-products/source-config')
    },
    sourceOptions() {
      return request('/api/site-admin/website-products/source-options')
    },
    saveSourceConfig(payload) {
      return request('/api/site-admin/website-products/source-config', {
        method: 'PUT',
        body: JSON.stringify(payload)
      })
    },
    sources(query = '') {
      return request(queryPath('/api/site-admin/website-products/sources', {
        q: query,
        limit: 30
      }))
    },
    bootstrap() {
      return request('/api/site-admin/website-products/bootstrap', {
        method: 'POST',
        body: JSON.stringify({})
      })
    },
    conflicts() {
      return request('/api/site-admin/website-products/conflicts')
    },
    save(rootId, payload) {
      return request(`/api/site-admin/website-products/${encodeURIComponent(rootId)}`, {
        method: 'PATCH',
        body: JSON.stringify(payload)
      })
    },
    linkSource(rootId, payload) {
      return request(`/api/site-admin/website-products/${encodeURIComponent(rootId)}/link-source`, {
        method: 'POST',
        body: JSON.stringify(payload)
      })
    },
    mergePreview(sourceLinkId) {
      return request(queryPath('/api/site-admin/website-products/merge-preview', {
        source_link_id: sourceLinkId
      }))
    },
    confirmMerge(payload) {
      return request('/api/site-admin/website-products/merge-confirm', {
        method: 'POST',
        body: JSON.stringify(payload)
      })
    }
  }
})()