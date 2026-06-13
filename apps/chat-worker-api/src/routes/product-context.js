import { resolveProductContext } from '../core/product-context-core.js'
import { sendJson } from './settings.js'

export async function handleProductContextRoute(request, env) {
  if (request.method !== 'POST') return sendJson({ ok: false, error: 'method_not_allowed' }, 405)
  const contentLength = Number(request.headers.get('content-length') || 0)
  if (contentLength > 256 * 1024) {
    return sendJson({ ok: false, error: 'product_context_payload_too_large' }, 413)
  }
  const authorization = request.headers.get('Authorization') || ''
  const productCoreApiKey = request.headers.get('X-Product-Core-Token') || request.headers.get('X-API-Key') || ''
  if (!authorization && !productCoreApiKey) {
    return sendJson({ ok: false, error: 'product_context_auth_required' }, 401)
  }
  const body = await request.json().catch(() => ({}))
  const result = await resolveProductContext(env, {
    ...body,
    authorization_header: authorization,
    product_core_api_key: productCoreApiKey
  })
  return sendJson(result, result.ok ? 200 : result.status || 400)
}
