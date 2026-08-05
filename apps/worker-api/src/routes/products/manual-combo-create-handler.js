import { ManualProductCreateError } from '../../core/products/manual-product-create-core.js'
import { createManualComboInWarehouse, previewManualComboCreate } from '../../core/products/manual-combo-create-core.js'

function response(body, cors, status = 200) {
  return Response.json(body, { status, headers: cors })
}

export async function handleManualComboCreateRoutes(request, env, cors, url) {
  if (request.method !== 'POST') return null
  if (url.pathname !== '/api/products/manual-combo/preview' && url.pathname !== '/api/products/manual-combo/confirm') return null
  try {
    const payload = await request.json().catch(() => ({}))
    if (url.pathname.endsWith('/preview')) {
      return response({ status: 'ok', mode: 'preview', ...(await previewManualComboCreate(env, payload)) }, cors)
    }
    if (payload?.confirmed !== true) {
      return response({ status: 'error', code: 'CONFIRMATION_REQUIRED', message: 'Cần xác nhận trước khi lưu Combo vào kho.' }, cors, 400)
    }
    return response({ status: 'ok', mode: 'confirmed', marketplace_action: 'none', ...(await createManualComboInWarehouse(env, payload)) }, cors, 201)
  } catch (error) {
    const known = error instanceof ManualProductCreateError
    return response({
      status: 'error',
      code: known ? error.code : 'MANUAL_COMBO_CREATE_FAILED',
      message: known ? error.message : 'Không thể lưu Combo vào kho. Vui lòng thử lại.'
    }, cors, known ? error.status : 500)
  }
}
