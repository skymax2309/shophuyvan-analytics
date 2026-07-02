# Facebook CRM Bridge

## 1. Canonical Owner

- Route: `apps/worker-api/src/routes/external/index.js`
- Core: `apps/worker-api/src/core/external/*`

CRM doc nay chi mo ta external bridge cho Facebook CRM. Nguon du lieu van nam o Product/Warehouse/Order Core.

## 2. Auth

- `Authorization: Bearer <token>`
- hoac `X-API-Key`

Webhook va action log cung di qua core external nay.

## 3. Current Endpoint Groups

| Group | Endpoints |
|---|---|
| Product | `/api/external/products`, `/api/external/products/:id`, `/api/external/products/sku/:sku`, `/api/external/products/sku/:sku/price`, `/api/external/shopee/products/full` |
| Inventory | `/api/external/inventory/check`, `/api/external/inventory/reserve`, `/api/external/inventory/reservations/:id/cancel`, `/api/external/inventory/reservations/:id/commit` |
| Orders | `/api/external/orders/from-facebook`, `/api/external/orders/:id`, `/api/external/orders/source/:sourceOrderId` |
| Webhook | `/api/external/webhook/test`, `/api/external/webhook/deliveries` |

## 4. Source Of Truth

- Product list/detail/price doc tu Product Master snapshot.
- Inventory reserve/commit doc tu Warehouse stock + reservation tables.
- Facebook order create doc vao `orders_v2` va `order_items`, khong tao order source khac song song.

## 5. Guard

- CRM khong duoc copy Product Master sang repo CRM.
- Khong tu quyet gia cuoi, ton kho cuoi, hay mapping ngoai external API.
- Neu can thay doi schema external bridge, sua tai core external roi moi cap nhat CRM.
