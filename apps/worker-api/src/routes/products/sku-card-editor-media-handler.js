import {
  SkuCardEditorMediaError,
  deleteSkuCardEditorMedia,
  readSkuCardEditorMedia,
  uploadSkuCardEditorMedia
} from '../../core/products/sku-card-editor-media-core.js'

function errorResponse(error, cors) {
  const known = error instanceof SkuCardEditorMediaError
  return Response.json({
    status: 'error',
    code: known ? error.code : 'PRODUCT_MEDIA_FAILED',
    message: known ? error.message : 'Không thể xử lý ảnh sản phẩm. Vui lòng thử lại.'
  }, { status: known ? error.status : 500, headers: { ...cors, 'Cache-Control': 'no-store, max-age=0' } })
}

async function requireProductMediaWriteAccess(request, env, getAdminUserFromRequest) {
  const user = typeof getAdminUserFromRequest === 'function' ? await getAdminUserFromRequest(request, env) : null
  if (!user || user.role === 'reviewer') {
    throw new SkuCardEditorMediaError('PRODUCT_MEDIA_WRITE_FORBIDDEN', 'Bạn không có quyền tải hoặc xóa ảnh sản phẩm.', 403)
  }
}

export async function handleSkuCardEditorMediaRoutes(request, env, cors, url, getAdminUserFromRequest) {
  if (url.pathname !== '/api/products/card-editor/media') return null
  try {
    if (request.method === 'GET') {
      const object = await readSkuCardEditorMedia(env, url.searchParams.get('key'))
      return new Response(object.body, {
        headers: {
          ...cors,
          'Content-Type': object.httpMetadata?.contentType || 'application/octet-stream',
          'Cache-Control': object.httpMetadata?.cacheControl || 'private, max-age=31536000, immutable',
          'X-Content-Type-Options': 'nosniff'
        }
      })
    }
    if (request.method === 'POST') {
      await requireProductMediaWriteAccess(request, env, getAdminUserFromRequest)
      const form = await request.formData()
      const files = form.getAll('images').filter(item => item && typeof item.stream === 'function')
      const uploaded = await uploadSkuCardEditorMedia(env, { sku: form.get('sku'), files })
      return Response.json({ status: 'ok', uploaded }, { headers: { ...cors, 'Cache-Control': 'no-store, max-age=0' } })
    }
    if (request.method === 'DELETE') {
      await requireProductMediaWriteAccess(request, env, getAdminUserFromRequest)
      await deleteSkuCardEditorMedia(env, url.searchParams.get('key'))
      return Response.json({ status: 'ok' }, { headers: { ...cors, 'Cache-Control': 'no-store, max-age=0' } })
    }
    return Response.json({ status: 'error', code: 'METHOD_NOT_ALLOWED', message: 'Phương thức chưa được hỗ trợ.' }, { status: 405, headers: cors })
  } catch (error) {
    return errorResponse(error, cors)
  }
}
