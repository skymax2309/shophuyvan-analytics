# Shopee price sync production recheck

- Status: needs_verification
- Updated: 2026-07-27T09:32:59.569Z
- Repo: E:\shophuyvan-analytics
- Source file: 20260727-163259-shopee-price-sync-recheck.md

## Summary
- Rechecked the live Product/Warehouse Core and product-list API after Shopee price sync.
- SKU 1 B?CH DI?T GI?N K154 reads 15,000 from Shopee source shop phambich2312 in production D1 and from GET /api/products/list.
- 201 Warehouse product rows have Shopee price provenance; 186 carry a positive price and 15 carry a real source price of zero.
- The list read-model exposes a display price for 158 of 193 product cards. The remaining 35 cards have no mapped variation from an active Shopee API shop; no price was fabricated from non-API or other marketplaces.

## Next Actions
- Sign in on the kept ShopHuyVan login tab, then verify K154 and a card without a Shopee API mapping at desktop 1366x900, tablet 820x1180 and mobile 390x844.
- If the business wants the 35 remaining cards priced from Shopee, map their exact Warehouse SKUs to the correct active Shopee listing first; do not copy Lazada, TikTok or khogiadungcona prices.

## Files
- apps/worker-api/src/core/products/shopee-price-sync-core.js
- apps/worker-api/src/routes/api-sync/shopee/products/sync.js
- apps/worker-api/src/core/products/sku-list-read-model.js
- apps/fe/js/admin/sku-list/sku-list-render.js
- docs/PROJECT-CURRENT-STATE.md

## Tests
- Production GET /api/products/list?q=K154&per_page=20&page=1: pass; K154 price_min=price_max=sale_price=15000.
- Production D1 read-only query: pass; 201 Shopee-sourced product rows, 186 positive, 15 real zero; K154 provenance is Shopee/phambich2312.
- Production list readback: pass; 158/193 cards have price_min/price_max and 35 are genuinely missing a display price.
- Mapping audit: pass; no missing-price member SKU is mapped to chihuy1984, chihuy2309 or phambich2312. Existing mappings are only khogiadungcona, Lazada or TikTok.

## Verification
- API and D1 production readback completed on 2026-07-27.
- Browser UI verification is pending: the ShopHuyVan Chrome tab remains at the login page and was kept open for the operator.

## Blockers
- Operator login is required before the real Product Master UI can be checked at desktop, tablet and mobile breakpoints.

## Resume Prompt
Continue "Shopee price sync production recheck" from this handoff. Re-read AGENTS.md, the relevant ShopHuyVan guards, and verify any drift-prone facts before editing or reporting pass.
