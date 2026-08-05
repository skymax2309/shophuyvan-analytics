import {
  SkuCardEditorError,
  confirmSkuCardEditorChanges,
  getSkuCardEditor,
  previewSkuCardEditorChanges
} from '../../core/products/sku-card-editor-core.js'

function response(body, cors, status = 200) {
  return Response.json(body, { status, headers: { ...cors, 'Cache-Control': 'no-store, max-age=0' } })
}

function errorResponse(error, cors) {
  const known = error instanceof SkuCardEditorError
  return response({
    status: 'error',
    code: known ? error.code : 'SKU_CARD_EDITOR_FAILED',
    message: known ? error.message : 'Không thể xử lý thay đổi sản phẩm. Vui lòng thử lại.'
  }, cors, known ? error.status : 500)
}

export async function handleSkuCardEditorRoutes(request, env, cors, url) {
  const isRoot = url.pathname === '/api/products/card-editor'
  const isPreview = url.pathname === '/api/products/card-editor/preview'
  const isConfirm = url.pathname === '/api/products/card-editor/confirm'
  if (!isRoot && !isPreview && !isConfirm) return null
  try {
    if (isRoot && request.method === 'GET') return response({ status: 'ok', ...(await getSkuCardEditor(env, url.searchParams.get('sku'))) }, cors)
    if ((isPreview || isConfirm) && request.method === 'POST') {
      const body = await request.json().catch(() => ({}))
      const result = isPreview ? await previewSkuCardEditorChanges(env, body) : await confirmSkuCardEditorChanges(env, body)
      return response({ status: 'ok', ...result }, cors, isConfirm ? 201 : 200)
    }
    return response({ status: 'error', message: 'Phương thức thao tác chưa được hỗ trợ.' }, cors, 405)
  } catch (error) {
    return errorResponse(error, cors)
  }
}
