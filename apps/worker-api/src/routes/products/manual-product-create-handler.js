import { ManualProductCreateError, buildManualProductCreatePreview, createManualProductInWarehouse } from '../../core/products/manual-product-create-core.js'

function response(body, cors, status = 200) {
  return Response.json(body, { status, headers: cors })
}

export async function handleManualProductCreateRoutes(request, env, cors, url) {
  if (request.method !== 'POST') return null
  if (url.pathname !== '/api/products/manual-create/preview' && url.pathname !== '/api/products/manual-create/confirm') return null
  try {
    const payload = await request.json().catch(() => ({}))
    if (url.pathname.endsWith('/preview')) {
      const preview = buildManualProductCreatePreview(payload)
      return response({ status: 'ok', mode: 'preview', ...preview }, cors)
    }
    if (payload?.confirmed !== true) {
      return response({ status: 'error', code: 'CONFIRMATION_REQUIRED', message: 'Cần xác nhận trước khi lưu vào kho.' }, cors, 400)
    }
    const created = await createManualProductInWarehouse(env, payload)
    return response({ status: 'ok', mode: 'confirmed', marketplace_action: 'none', ...created }, cors, 201)
  } catch (error) {
    const known = error instanceof ManualProductCreateError
    return response({
      status: 'error',
      code: known ? error.code : 'MANUAL_PRODUCT_CREATE_FAILED',
      message: known ? error.message : 'Không thể lưu sản phẩm vào kho. Vui lòng thử lại.'
    }, cors, known ? error.status : 500)
  }
}
