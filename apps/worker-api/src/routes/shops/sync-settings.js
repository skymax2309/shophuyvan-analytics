import { requireAdminPermission } from '../admin/index.js';
import {
  findShopSyncCapability,
  saveShopSyncSettings
} from '../../core/marketplace/shop-sync-settings-core.js';

function json(data, cors, status = 200) {
  return Response.json(data, {
    status,
    headers: { ...cors, 'Cache-Control': 'no-store' }
  });
}

function cleanText(value) {
  return String(value ?? '').replace(/\u00a0/g, ' ').trim();
}

function hasOwn(object, key) {
  return Object.prototype.hasOwnProperty.call(object || {}, key);
}

export async function handleShopSyncSettings(request, env, cors) {
  if (request.method !== 'POST') {
    return json({ ok: false, error: 'Chỉ hỗ trợ lưu cấu hình đồng bộ.' }, cors, 405);
  }

  const body = await request.json().catch(() => ({}));
  const wantsOrder = hasOwn(body, 'order_enabled');
  const wantsInventory = hasOwn(body, 'inventory_enabled');
  if (!wantsOrder && !wantsInventory) {
    return json({ ok: false, error: 'Chưa có thay đổi cấu hình để lưu.' }, cors, 400);
  }
  if ((wantsOrder && typeof body.order_enabled !== 'boolean') || (wantsInventory && typeof body.inventory_enabled !== 'boolean')) {
    return json({ ok: false, error: 'Trạng thái bật hoặc tắt không hợp lệ.' }, cors, 400);
  }

  const requiredPermissions = [
    ...(wantsOrder ? ['orders.sync'] : []),
    ...(wantsInventory ? ['products.write'] : [])
  ];
  const permissions = await Promise.all(requiredPermissions.map(permission => requireAdminPermission(request, env, permission)));
  const auth = permissions.find(result => !result.allowed) || permissions[0];
  if (!auth?.allowed || !auth.user) {
    return json({ ok: false, error: 'Tài khoản không có quyền thay đổi lịch đồng bộ này.' }, cors, 403);
  }

  const platform = cleanText(body.platform).toLowerCase();
  const shopId = cleanText(body.shop_id || body.shopId);
  const shop = await findShopSyncCapability(env, { platform, shopId });
  if (!shop) return json({ ok: false, error: 'Không tìm thấy shop trong Shop Core.' }, cors, 404);

  try {
    const syncSettings = await saveShopSyncSettings(env, shop, {
      ...(wantsOrder ? { order_enabled: body.order_enabled } : {}),
      ...(wantsInventory ? { inventory_enabled: body.inventory_enabled } : {})
    }, auth.user.username);
    return json({
      ok: true,
      message: 'Đã lưu cấu hình đồng bộ. Lịch mới sẽ có hiệu lực từ lần chạy phù hợp kế tiếp.',
      shop_id: cleanText(shop.api_shop_id || shop.shop_name || shop.user_name || shop.id),
      platform,
      sync_settings: syncSettings
    }, cors);
  } catch (error) {
    const message = cleanText(error?.message);
    const expected = [
      'Chưa có thay đổi cấu hình để lưu.',
      'Cấu hình đồng bộ đơn hàng không hợp lệ.',
      'Cấu hình đồng bộ tồn kho không hợp lệ.',
      'Shop này không hỗ trợ đồng bộ đơn hàng qua API.',
      'Shop này không hỗ trợ đồng bộ tồn kho qua API.',
      'Không xác định được shop để lưu cấu hình đồng bộ.',
      'Không thể lưu vì kho dữ liệu đang đầy. Chưa có thay đổi nào được áp dụng.'
    ];
    return json({ ok: false, error: expected.includes(message) ? message : 'Không thể lưu cấu hình đồng bộ.' }, cors, 409);
  }
}
