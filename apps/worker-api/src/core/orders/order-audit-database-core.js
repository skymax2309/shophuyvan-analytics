export function resolveOrderAuditDatabase(env) {
  // NEO: Audit vận hành phải fail-open cho Order Core nhưng không được âm thầm
  // quay lại Main D1 khi LOG_DB production bị thiếu hoặc lỗi binding.
  return env?.LOG_DB || null
}

export function describeOrderAuditDatabase(env) {
  return {
    database_binding: env?.LOG_DB ? 'LOG_DB' : '',
    available: Boolean(env?.LOG_DB)
  }
}
