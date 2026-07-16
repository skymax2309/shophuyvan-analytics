import { getAnnualFinanceSummary } from '../../core/finance/annual-summary-core.js'

const READ_ROLES = new Set(['admin', 'manager', 'warehouse', 'cskh', 'reviewer'])

export async function handleAnnualFinanceSummary(request, env, cors, getAdminUserFromRequest) {
  const user = await getAdminUserFromRequest(request, env)
  if (!user) return Response.json({ ok: false, error: 'Chưa đăng nhập hoặc phiên đã hết hạn.' }, { status: 401, headers: cors })
  if (!READ_ROLES.has(user.role)) return Response.json({ ok: false, error: 'Tài khoản không có quyền xem tổng hợp doanh thu.' }, { status: 403, headers: cors })
  return getAnnualFinanceSummary(request, env, cors)
}
