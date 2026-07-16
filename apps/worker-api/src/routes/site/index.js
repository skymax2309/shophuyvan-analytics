import {
  addLoyaltyLedger,
  createSitePost,
  createSiteVoucher,
  getLoyaltyAccount,
  getSiteAdminSummary,
  listSitePosts,
  listSiteVouchers,
  redeemSiteVoucher,
  updateSitePost,
  updateSiteVoucher
} from '../../core/site/site-content-core.js'
import {
  listPublicCatalogOverrides,
  upsertPublicCatalogOverride
} from '../../core/products/public-site-catalog-overrides.js'
import { handleWebsitePublicationAdmin } from './website-publication.js'

function json(data, cors, status = 200) {
  return Response.json(data, {
    status,
    headers: {
      ...cors,
      'Cache-Control': 'no-store'
    }
  })
}

function permissionAllowed(user, permissions) {
  if (!user) return false
  const granted = Array.isArray(user.permissions) ? user.permissions : []
  return granted.includes('*') || permissions.some(permission => granted.includes(permission))
}

async function readBody(request) {
  return request.json().catch(() => ({}))
}

function errorResponse(error, cors) {
  const code = String(error?.message || error || 'UNKNOWN_ERROR')
  const messages = {
    POST_TITLE_REQUIRED: 'Vui long nhap tieu de bai viet.',
    POST_NOT_FOUND: 'Khong tim thay bai viet.',
    VOUCHER_CODE_REQUIRED: 'Vui long nhap ma voucher.',
    VOUCHER_TITLE_REQUIRED: 'Vui long nhap ten voucher.',
    VOUCHER_NOT_FOUND: 'Khong tim thay voucher.',
    VOUCHER_NOT_ACTIVE: 'Voucher chua o trang thai dang chay.',
    VOUCHER_USAGE_LIMIT_REACHED: 'Voucher da het luot dung.',
    VOUCHER_CUSTOMER_LIMIT_REACHED: 'Khach nay da dung het so luot cho phep.',
    LOYALTY_CUSTOMER_REQUIRED: 'Vui long nhap so dien thoai hoac ma khach.',
    LOYALTY_POINTS_REQUIRED: 'Vui long nhap so diem can cong hoac tru.',
    LOYALTY_BALANCE_NEGATIVE: 'Khong the tru qua so diem hien co.',
    PUBLIC_CATALOG_GROUP_REQUIRED: 'Vui long chon nhom san pham website can chinh.',
    PUBLIC_CATALOG_CROSS_ROOT_NOT_READY: 'Ban nay chi cho sua ten/slug trong tung nhom san pham. Gop nhieu nhom se lam o buoc rieng.'
  }
  const status = code.endsWith('_NOT_FOUND') ? 404 : 400
  return json({ ok: false, error: messages[code] || 'Thao tac chua thanh cong.' }, cors, status)
}

async function requireUser(request, env, cors, getAdminUserFromRequest, permissions) {
  const user = await getAdminUserFromRequest(request, env)
  if (!user) return { response: json({ ok: false, error: 'Chua dang nhap hoac phien da het han.' }, cors, 401) }
  if (!permissionAllowed(user, permissions)) {
    return { response: json({ ok: false, error: 'Tai khoan khong co quyen thao tac muc nay.' }, cors, 403) }
  }
  return { user }
}

export async function handleSiteAdmin(request, env, cors, getAdminUserFromRequest) {
  const url = new URL(request.url)
  const path = url.pathname

  const websitePublicationResponse = await handleWebsitePublicationAdmin(request, env, cors, getAdminUserFromRequest)
  if (websitePublicationResponse) return websitePublicationResponse

  if (path === '/api/site-admin/summary' && request.method === 'GET') {
    const auth = await requireUser(request, env, cors, getAdminUserFromRequest, ['site_content.read', 'loyalty.read'])
    if (auth.response) return auth.response
    const summary = await getSiteAdminSummary(env)
    return json({ ok: true, summary }, cors)
  }

  if (path === '/api/site-admin/posts' && request.method === 'GET') {
    const auth = await requireUser(request, env, cors, getAdminUserFromRequest, ['site_content.read'])
    if (auth.response) return auth.response
    const posts = await listSitePosts(env, {
      status: url.searchParams.get('status'),
      limit: url.searchParams.get('limit'),
      compact: url.searchParams.get('compact') === '1'
    })
    return json({ ok: true, posts }, cors)
  }

  if (path === '/api/site-admin/posts' && request.method === 'POST') {
    const auth = await requireUser(request, env, cors, getAdminUserFromRequest, ['site_content.write'])
    if (auth.response) return auth.response
    try {
      const post = await createSitePost(env, await readBody(request), auth.user)
      return json({ ok: true, post }, cors, 201)
    } catch (error) {
      return errorResponse(error, cors)
    }
  }

  const postMatch = path.match(/^\/api\/site-admin\/posts\/([^/]+)$/)
  if (postMatch && request.method === 'PATCH') {
    const auth = await requireUser(request, env, cors, getAdminUserFromRequest, ['site_content.write'])
    if (auth.response) return auth.response
    try {
      const post = await updateSitePost(env, decodeURIComponent(postMatch[1]), await readBody(request), auth.user)
      return json({ ok: true, post }, cors)
    } catch (error) {
      return errorResponse(error, cors)
    }
  }

  if (path === '/api/site-admin/vouchers' && request.method === 'GET') {
    const auth = await requireUser(request, env, cors, getAdminUserFromRequest, ['site_content.read'])
    if (auth.response) return auth.response
    const vouchers = await listSiteVouchers(env, {
      status: url.searchParams.get('status'),
      limit: url.searchParams.get('limit')
    })
    return json({ ok: true, vouchers }, cors)
  }

  if (path === '/api/site-admin/product-overrides' && request.method === 'GET') {
    const auth = await requireUser(request, env, cors, getAdminUserFromRequest, ['site_content.read'])
    if (auth.response) return auth.response
    try {
      const overrides = await listPublicCatalogOverrides(env, {
        status: url.searchParams.get('status') || 'all',
        query: url.searchParams.get('q') || url.searchParams.get('search'),
        limit: url.searchParams.get('limit')
      })
      return json({ ok: true, overrides }, cors)
    } catch (error) {
      return errorResponse(error, cors)
    }
  }

  if (path === '/api/site-admin/product-overrides' && request.method === 'POST') {
    const auth = await requireUser(request, env, cors, getAdminUserFromRequest, ['site_content.write'])
    if (auth.response) return auth.response
    try {
      const override = await upsertPublicCatalogOverride(env, await readBody(request), auth.user)
      return json({ ok: true, override }, cors, 201)
    } catch (error) {
      return errorResponse(error, cors)
    }
  }

  if (path === '/api/site-admin/vouchers' && request.method === 'POST') {
    const auth = await requireUser(request, env, cors, getAdminUserFromRequest, ['site_content.write'])
    if (auth.response) return auth.response
    try {
      const voucher = await createSiteVoucher(env, await readBody(request), auth.user)
      return json({ ok: true, voucher }, cors, 201)
    } catch (error) {
      return errorResponse(error, cors)
    }
  }

  const voucherMatch = path.match(/^\/api\/site-admin\/vouchers\/([^/]+)$/)
  if (voucherMatch && request.method === 'PATCH') {
    const auth = await requireUser(request, env, cors, getAdminUserFromRequest, ['site_content.write'])
    if (auth.response) return auth.response
    try {
      const voucher = await updateSiteVoucher(env, decodeURIComponent(voucherMatch[1]), await readBody(request), auth.user)
      return json({ ok: true, voucher }, cors)
    } catch (error) {
      return errorResponse(error, cors)
    }
  }

  const redeemMatch = path.match(/^\/api\/site-admin\/vouchers\/([^/]+)\/redeem$/)
  if (redeemMatch && request.method === 'POST') {
    const auth = await requireUser(request, env, cors, getAdminUserFromRequest, ['site_content.write'])
    if (auth.response) return auth.response
    try {
      const redemption = await redeemSiteVoucher(env, decodeURIComponent(redeemMatch[1]), await readBody(request), auth.user)
      return json({ ok: true, redemption }, cors, 201)
    } catch (error) {
      return errorResponse(error, cors)
    }
  }

  if (path === '/api/site-admin/loyalty' && request.method === 'GET') {
    const auth = await requireUser(request, env, cors, getAdminUserFromRequest, ['loyalty.read'])
    if (auth.response) return auth.response
    try {
      const account = await getLoyaltyAccount(env, url.searchParams.get('customer_key') || url.searchParams.get('phone'))
      return json({ ok: true, ...account }, cors)
    } catch (error) {
      return errorResponse(error, cors)
    }
  }

  if (path === '/api/site-admin/loyalty/ledger' && request.method === 'POST') {
    const auth = await requireUser(request, env, cors, getAdminUserFromRequest, ['loyalty.write'])
    if (auth.response) return auth.response
    try {
      const account = await addLoyaltyLedger(env, await readBody(request), auth.user)
      return json({ ok: true, ...account }, cors, 201)
    } catch (error) {
      return errorResponse(error, cors)
    }
  }

  return json({ ok: false, error: 'Khong tim thay chuc nang website.' }, cors, 404)
}
