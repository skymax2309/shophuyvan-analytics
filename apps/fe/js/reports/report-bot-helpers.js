(function () {
  function parseJobPayload(payload) {
    if (!payload) return {}
    if (typeof payload === "object") return payload
    try { return JSON.parse(payload) } catch { return {} }
  }

  function parseJobLog(logText) {
    if (!logText) return null
    if (typeof logText === "object") return logText
    try { return JSON.parse(logText) } catch { return null }
  }

  function extractJobLogField(logText, field) {
    const source = String(logText || "")
    if (!source) return ""
    const match = source.match(new RegExp(`"${field}"\\s*:\\s*"([^"]*)"`, "i"))
    return match?.[1] ? match[1].replace(/\\"/g, '"') : ""
  }

  function compactOperatorText(value, maxLength = 220) {
    const text = String(value || "").replace(/\s+/g, " ").trim()
    if (!text) return ""
    if (text.startsWith("{") || text.startsWith("[")) return "Bot đã ghi nhận tiến trình; màn hình chỉ hiện tóm tắt để tránh rối."
    return text.length > maxLength ? `${text.slice(0, maxLength - 3)}...` : text
  }

  function formatBusinessSummary(summary) {
    if (!summary || typeof summary !== "object") return ""
    const scanned = Number(summary.scanned_count || 0)
    const created = Number(summary.created_count || 0)
    const updated = Number(summary.updated_count || 0)
    const failed = Number(summary.failed_count || 0)
    const readback = summary.core_readback_ok ? "Đã đọc lại hệ thống." : "Cần kiểm tra lại dữ liệu đã ghi."
    return `Đã quét ${scanned} dòng, tạo mới ${created}, cập nhật ${updated}, lỗi ${failed}. ${readback}`
  }

  function operatorLogMessage(job) {
    const status = String(job?.status || "pending").toLowerCase()
    const rawLogText = String(job?.log_text || "")
    const log = parseJobLog(rawLogText)
    if (log) {
      const error = String(log.error || log.message || "")
      if (error.includes("runner_interrupted")) {
        return "Phiên bot trước đã bị tắt ngang. Hệ thống đã tự thu hồi trạng thái treo của lệnh này."
      }
      if (error.includes("api_shop_chrome_blocked")) {
        return "Shop này đã có kết nối trực tiếp nên không chạy qua bot trình duyệt. Hãy dùng phần tải thẳng ở bên trên."
      }
      const businessText = formatBusinessSummary(log.business_summary)
      if (businessText) return businessText

      const eventMessages = {
        runner_picked: "Bot đã nhận lệnh và đang kiểm tra profile.",
        browser_launch_requested: "Bot đang mở trình duyệt automation.",
        browser_launched: "Bot đã mở trình duyệt và đang kiểm tra đăng nhập.",
        login_checking: "Bot đang kiểm tra đăng nhập sàn.",
        runner_started: "Bot đang thao tác trên sàn.",
        before_action: "Bot đang xử lý báo cáo trên sàn.",
        after_action: "Bot đã xử lý xong bước hiện tại.",
        runner_finished: "Bot đã chạy xong lệnh này.",
      }
      if (eventMessages[log.event]) return eventMessages[log.event]
      return compactOperatorText(log.message || log.human_log || "")
    }

    if (rawLogText.trim().startsWith("{")) {
      const rawError = extractJobLogField(rawLogText, "error")
      const rawMessage = extractJobLogField(rawLogText, "message")
      const rawEvent = extractJobLogField(rawLogText, "event")
      if (rawError.includes("runner_interrupted")) {
        return "Phiên bot trước đã bị tắt ngang. Hệ thống đã tự thu hồi trạng thái treo của lệnh này."
      }
      if (rawError.includes("api_shop_chrome_blocked")) {
        return "Shop này đã có kết nối trực tiếp nên không chạy qua bot trình duyệt. Hãy dùng phần tải thẳng ở bên trên."
      }
      if (rawEvent === "runner_picked") return "Bot đã nhận lệnh và đang kiểm tra profile."
      if (rawEvent === "before_action") return "Bot đang xử lý báo cáo trên sàn."
      if (rawEvent === "runner_finished") return "Bot đã chạy xong lệnh này."
      if (rawMessage) return compactOperatorText(rawMessage)
      return "Bot đã ghi nhận tiến trình; màn hình chỉ hiện tóm tắt để tránh rối."
    }

    if (status === "queued" || status === "pending") return "Đang chờ bot trên máy này nhận lệnh."
    if (status === "picked") return "Bot đã nhận lệnh. Nếu đứng lâu, hãy chạy lại sau khi runner đã được sửa."
    if (status === "browser_launch_requested" || status === "browser_launched" || status === "login_checking") return "Bot đang mở trình duyệt và kiểm tra đăng nhập."
    if (status === "running" || status === "processing") return "Bot đang chạy."
    if (status === "runner_timeout") return "Bot chạy quá thời gian, cần chạy lại lệnh sau khi kiểm tra runner."
    if (status === "runner_requires_login") return "Cần đăng nhập lại tài khoản sàn trong Chrome automation."
    if (status === "failed") {
      const text = compactOperatorText(job?.log_text || "")
      if (text.includes("runner_interrupted")) return "Phiên bot trước đã bị tắt ngang. Hệ thống đã tự thu hồi trạng thái treo của lệnh này."
      if (text.includes("api_shop_chrome_blocked")) return "Shop này đã có kết nối trực tiếp nên không chạy qua bot trình duyệt. Hãy dùng phần tải thẳng ở bên trên."
      return text || "Lệnh lỗi, cần kiểm tra bot trên máy này."
    }
    return compactOperatorText(job?.log_text || "")
  }

  function reportJobStatusLabel(status) {
    const value = String(status || "pending").toLowerCase()
    const labels = {
      pending: "Đang chờ bot",
      queued: "Đang chờ bot",
      picked: "Bot đã nhận",
      browser_launch_requested: "Đang mở Chrome",
      browser_launched: "Đang mở Chrome",
      login_checking: "Kiểm tra đăng nhập",
      running: "Đang chạy",
      processing: "Đang xử lý",
      completed: "Hoàn tất",
      completed_no_change: "Không đổi",
      failed: "Lỗi",
      runner_timeout: "Quá thời gian",
      runner_requires_login: "Cần đăng nhập",
    }
    return labels[value] || value.toUpperCase()
  }

  function reportJobStatusClass(status) {
    const value = String(status || "pending").toLowerCase()
    if (value === "completed" || value === "completed_no_change") return "completed"
    if (value === "failed" || value === "runner_timeout" || value === "runner_requires_login") return "failed"
    if (["picked", "browser_launch_requested", "browser_launched", "login_checking", "running", "processing"].includes(value)) return "running"
    return "pending"
  }

  window.reportBotHelpers = {
    parseJobPayload,
    operatorLogMessage,
    reportJobStatusLabel,
    reportJobStatusClass,
  }
})()
