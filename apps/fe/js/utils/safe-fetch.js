(function initShvSafeFetch() {
  if (window.shvSafeFetchJson) return

  function markFallback(value) {
    const fallback = Array.isArray(value)
      ? value.slice()
      : (value && typeof value === "object" ? { ...value } : value)

    if (fallback && typeof fallback === "object") {
      Object.defineProperty(fallback, "__shvFetchFailed", {
        value: true,
        enumerable: false
      })
    }
    return fallback
  }

  window.shvIsFetchFallback = function shvIsFetchFallback(value) {
    return Boolean(value && typeof value === "object" && value.__shvFetchFailed)
  }

  window.shvSafeFetchJson = async function shvSafeFetchJson(url, fallback, options = {}) {
    try {
      const response = await fetch(url, options)
      const data = await response.json().catch(() => {
        throw new Error("invalid_json")
      })
      if (!response.ok) {
        throw new Error(data?.message || data?.error || `HTTP ${response.status}`)
      }
      return data
    } catch (error) {
      if (!options.silent) {
        console.warn("[safe-fetch] request failed", error?.message || error)
      }
      return markFallback(fallback)
    }
  }
})()
