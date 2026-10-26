import {
  bootstrapWebsitePublicationCore,
  listProductRootBackfillConflicts
} from '../../core/products/website-publication/root-core.js'
import {
  getWebsitePublicationProduct,
  listWebsitePublicationProducts,
  searchWebsiteSourceListings
} from '../../core/products/website-publication/read-model.js'
import {
  linkWebsiteProductSource,
  updateWebsiteProductProfile
} from '../../core/products/website-publication/profile-mutation-core.js'
import { listShopeeCategorySnapshot } from '../../core/products/website-publication/category-core.js'
import {
  confirmWebsiteRootMerge,
  previewWebsiteRootMerge
} from '../../core/products/website-publication/root-merge-core.js'
import { ensureWebsitePublicationTables } from '../../core/products/website-publication/schema.js'
import { configureWebsiteSource, readWebsiteSourceConfiguration, listWebsiteSourceOptions } from '../../core/products/website-publication/website-source-config.js'
import {
  getWebsitePublicationCatalogMode,
  setWebsitePublicationCatalogMode,
  tryListRootPublicProducts
} from '../../core/products/website-publication/public-read-model.js'

function json(data, cors, status = 200) {
  return Response.json(data, {
    status,
    headers: { ...cors, 'Cache-Control': 'no-store' }
  })
}

function cleanText(value) {
  return String(value ?? '').trim()
}

function permissionAllowed(user, permission) {
  const granted = Array.isArray(user?.permissions) ? user.permissions : []
  return granted.includes('*') || granted.includes(permission)
}

async function requirePermission(request, env, cors, getAdminUserFromRequest, permission) {
  const user = await getAdminUserFromRequest(request, env).catch(() => null)
  if (!user) return { response: json({ ok: false, error: 'Chưa đăng nhập hoặc phiên đã hết hạn.' }, cors, 401) }
  if (!permissionAllowed(user, permission)) {
    return { response: json({ ok: false, error: 'Tài khoản không có quyền quản lý nội dung website.' }, cors, 403) }
  }
  return { user }
}

function errorStatus(code) {
  if (code.endsWith('_NOT_FOUND')) return 404
  if (code.includes('VERSION_CONFLICT') || code.includes('ALREADY_LINKED') || code.includes('SLUG_DUPLICATE') || code.includes('PREVIEW_STALE') || code.includes('PROFILE_CONFLICT')) return 409
  return 400
}

function errorMessage(code) {
  return {
    WEBSITE_SOURCE_CONFIGURATION_REQUIRED: 'Chưa thiết lập kênh website và tài khoản bán hàng làm nguồn.',
    WEBSITE_SOURCE_CONFIGURATION_INVALID: 'Cấu hình nguồn website không hợp lệ.',
    WEBSITE_SOURCE_ACCOUNT_MISMATCH: 'Tài khoản nguồn không khớp nhà cung cấp.',
    WEBSITE_SOURCE_ACCOUNT_UNVERIFIED: 'Chưa xác minh được tài khoản nguồn với dữ liệu nhập.',
    WEBSITE_SOURCE_SCOPE_MISMATCH: 'Tài khoản nguồn yêu cầu không khớp cấu hình website.',
    WEBSITE_SOURCE_EXISTING_LINKS_CONFLICT: 'Sản phẩm website đang liên kết với một nguồn khác. Cần chuyển liên kết sản phẩm trước khi đổi tài khoản nguồn.',
    WEBSITE_PROFILE_VERSION_REQUIRED: 'Dữ liệu vừa thay đổi. Vui lòng tải lại sản phẩm rồi thử lại.',
    WEBSITE_PROFILE_VERSION_CONFLICT: 'Nội dung đã được cập nhật ở nơi khác. Màn hình sẽ tải lại bản mới nhất.',
    WEBSITE_PROFILE_NOT_FOUND: 'Chưa có cấu hình website cho sản phẩm này.',
    WEBSITE_PROFILE_STATUS_INVALID: 'Trạng thái đăng website không hợp lệ.',
    WEBSITE_PROFILE_CHANGES_REQUIRED: 'Chưa có nội dung nào cần lưu.',
    WEBSITE_PROFILE_SLUG_DUPLICATE: 'Đường dẫn website này đang được một sản phẩm khác sử dụng.',
    WEBSITE_SOURCE_NOT_FOUND: 'Không tìm thấy bài nguồn của tài khoản đã chọn.',
    WEBSITE_SOURCE_ALREADY_LINKED: 'Bài nguồn này đã liên kết với một sản phẩm gốc khác.',
    WEBSITE_SOURCE_REQUIRED: 'Vui lòng chọn bài nguồn cần dùng cho website.',
    WEBSITE_PROFILE_IMAGES_INVALID: 'Danh sách ảnh website không hợp lệ.',
    WEBSITE_PROFILE_IMAGE_URL_INVALID: 'Có đường dẫn ảnh không hợp lệ.',
    WEBSITE_PROFILE_IMAGES_LIMIT: 'Mỗi sản phẩm dùng tối đa 40 ảnh website.',
    WEBSITE_CATALOG_MODE_INVALID: 'Chế độ dữ liệu website không hợp lệ.',
    WEBSITE_ROOT_MERGE_SOURCE_NOT_FOUND: 'Không tìm thấy bài nguồn cần gộp.',
    WEBSITE_ROOT_MERGE_SOURCE_INVALID: 'Chỉ bài nguồn của tài khoản đang cấu hình cho website mới được gộp.',
    WEBSITE_ROOT_MERGE_NOT_REQUIRED: 'Bài Shopee này đã thuộc đúng một sản phẩm gốc, không cần gộp.',
    WEBSITE_ROOT_MERGE_PROFILE_CONFLICT: 'Có từ hai sản phẩm đã được sửa nội dung website riêng. Vui lòng chọn và xử lý nội dung trước khi gộp.',
    WEBSITE_ROOT_MERGE_PREVIEW_STALE: 'Dữ liệu kho vừa thay đổi. Vui lòng xem trước lại rồi mới xác nhận gộp.',
    WEBSITE_ROOT_MERGE_SURVIVOR_INVALID: 'Sản phẩm gốc được chọn không còn hợp lệ.',
    WEBSITE_ROOT_MERGE_CONFIRM_REQUIRED: 'Bạn cần xác nhận rõ trước khi gộp các phân loại.'
  }[code] || 'Thao tác quản lý website chưa thành công.'
}

async function execute(operation, cors) {
  try {
    const result = await operation()
    if (result?.ok === false) {
      return json({ ...result, error_message: errorMessage(cleanText(result.error)) }, cors, result.status || errorStatus(cleanText(result.error)))
    }
    return json(result, cors)
  } catch (error) {
    const code = cleanText(error?.message || error || 'WEBSITE_PUBLICATION_ERROR')
    return json({ ok: false, error: code, error_message: errorMessage(code) }, cors, errorStatus(code))
  }
}

export async function handleWebsitePublicationAdmin(request, env, cors, getAdminUserFromRequest) {
  const url = new URL(request.url)
  const path = url.pathname
  if (!path.startsWith('/api/site-admin/website-products')) return null

  if (path === '/api/site-admin/website-products' && request.method === 'GET') {
    const auth = await requirePermission(request, env, cors, getAdminUserFromRequest, 'site_content.read')
    if (auth.response) return auth.response
    return execute(async () => ({
      ok: true,
      ...await listWebsitePublicationProducts(env, {
        q: url.searchParams.get('q'),
        status: url.searchParams.get('status'),
        limit: url.searchParams.get('limit')
      })
    }), cors)
  }

  if (path === '/api/site-admin/website-products/source-config' && request.method === 'GET') {
    const auth = await requirePermission(request, env, cors, getAdminUserFromRequest, 'site_content.read')
    if (auth.response) return auth.response
    return execute(async () => ({ ok: true, ...await readWebsiteSourceConfiguration(env) }), cors)
  }

  if (path === '/api/site-admin/website-products/source-options' && request.method === 'GET') {
    const auth = await requirePermission(request, env, cors, getAdminUserFromRequest, 'site_content.read')
    if (auth.response) return auth.response
    return execute(async () => ({ ok: true, ...await listWebsiteSourceOptions(env) }), cors)
  }

  if (path === '/api/site-admin/website-products/source-config' && request.method === 'PUT') {
    const auth = await requirePermission(request, env, cors, getAdminUserFromRequest, 'site_content.write')
    if (auth.response) return auth.response
    const body = await request.json().catch(() => ({}))
    return execute(async () => {
      await ensureWebsitePublicationTables(env)
      return configureWebsiteSource(env, body, auth.user)
    }, cors)
  }

  if (path === '/api/site-admin/website-products/bootstrap' && request.method === 'POST') {
    const auth = await requirePermission(request, env, cors, getAdminUserFromRequest, 'site_content.write')
    if (auth.response) return auth.response
    const body = await request.json().catch(() => ({}))
    return execute(() => bootstrapWebsitePublicationCore(env, body, auth.user), cors)
  }

  if (path === '/api/site-admin/website-products/conflicts' && request.method === 'GET') {
    const auth = await requirePermission(request, env, cors, getAdminUserFromRequest, 'site_content.read')
    if (auth.response) return auth.response
    return execute(async () => ({
      ok: true,
      ...await listProductRootBackfillConflicts(env)
    }), cors)
  }

  if (path === '/api/site-admin/website-products/categories' && request.method === 'GET') {
    const auth = await requirePermission(request, env, cors, getAdminUserFromRequest, 'site_content.read')
    if (auth.response) return auth.response
    return execute(async () => ({
      ok: true,
      categories: await listShopeeCategorySnapshot(env, url.searchParams.get('language') || 'vi')
    }), cors)
  }

  if (path === '/api/site-admin/website-products/sources' && request.method === 'GET') {
    const auth = await requirePermission(request, env, cors, getAdminUserFromRequest, 'site_content.read')
    if (auth.response) return auth.response
    return execute(async () => ({
      ok: true,
      sources: await searchWebsiteSourceListings(env, {
        shop: url.searchParams.get('shop'),
        q: url.searchParams.get('q'),
        limit: url.searchParams.get('limit')
      })
    }), cors)
  }

  if (path === '/api/site-admin/website-products/public-preview' && request.method === 'GET') {
    const auth = await requirePermission(request, env, cors, getAdminUserFromRequest, 'site_content.read')
    if (auth.response) return auth.response
    return execute(async () => ({
      ok: true,
      catalog_mode: await getWebsitePublicationCatalogMode(env),
      preview: await tryListRootPublicProducts(env, {
        q: url.searchParams.get('q'),
        page: url.searchParams.get('page'),
        limit: url.searchParams.get('limit') || 40,
        compact: url.searchParams.get('compact')
      })
    }), cors)
  }

  if (path === '/api/site-admin/website-products/catalog-mode' && request.method === 'GET') {
    const auth = await requirePermission(request, env, cors, getAdminUserFromRequest, 'site_content.read')
    if (auth.response) return auth.response
    return execute(async () => ({ ok: true, catalog_mode: await getWebsitePublicationCatalogMode(env) }), cors)
  }

  if (path === '/api/site-admin/website-products/catalog-mode' && request.method === 'POST') {
    const auth = await requirePermission(request, env, cors, getAdminUserFromRequest, 'site_content.write')
    if (auth.response) return auth.response
    const body = await request.json().catch(() => ({}))
    return execute(() => setWebsitePublicationCatalogMode(env, body.mode, auth.user), cors)
  }

  if (path === '/api/site-admin/website-products/merge-preview' && request.method === 'GET') {
    const auth = await requirePermission(request, env, cors, getAdminUserFromRequest, 'site_content.read')
    if (auth.response) return auth.response
    return execute(() => previewWebsiteRootMerge(env, url.searchParams.get('source_link_id')), cors)
  }

  if (path === '/api/site-admin/website-products/merge-confirm' && request.method === 'POST') {
    const auth = await requirePermission(request, env, cors, getAdminUserFromRequest, 'site_content.write')
    if (auth.response) return auth.response
    const body = await request.json().catch(() => ({}))
    return execute(async () => {
      const result = await confirmWebsiteRootMerge(env, body.source_link_id, body, auth.user)
      return { ...result, product: await getWebsitePublicationProduct(env, result.root_id) }
    }, cors)
  }

  const linkMatch = path.match(/^\/api\/site-admin\/website-products\/([^/]+)\/link-source$/)
  if (linkMatch && request.method === 'POST') {
    const auth = await requirePermission(request, env, cors, getAdminUserFromRequest, 'site_content.write')
    if (auth.response) return auth.response
    return execute(async () => {
      const rootId = decodeURIComponent(linkMatch[1])
      const result = await linkWebsiteProductSource(env, rootId, await request.json().catch(() => ({})), auth.user)
      if (result?.ok === false) return result
      return { ...result, product: await getWebsitePublicationProduct(env, rootId) }
    }, cors)
  }

  const productMatch = path.match(/^\/api\/site-admin\/website-products\/([^/]+)$/)
  if (productMatch && request.method === 'GET') {
    const auth = await requirePermission(request, env, cors, getAdminUserFromRequest, 'site_content.read')
    if (auth.response) return auth.response
    return execute(async () => {
      const product = await getWebsitePublicationProduct(env, decodeURIComponent(productMatch[1]))
      if (!product) throw new Error('WEBSITE_PROFILE_NOT_FOUND')
      return { ok: true, product }
    }, cors)
  }
  if (productMatch && request.method === 'PATCH') {
    const auth = await requirePermission(request, env, cors, getAdminUserFromRequest, 'site_content.write')
    if (auth.response) return auth.response
    return execute(async () => {
      const rootId = decodeURIComponent(productMatch[1])
      const result = await updateWebsiteProductProfile(env, rootId, await request.json().catch(() => ({})), auth.user)
      if (result?.ok === false) return result
      return { ...result, product: await getWebsitePublicationProduct(env, rootId) }
    }, cors)
  }

  return json({ ok: false, error: 'Không tìm thấy chức năng quản lý sản phẩm website.' }, cors, 404)
}