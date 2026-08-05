# SKU editor invoice cost and real cost production verification

- Status: needs_verification
- Updated: 2026-07-27
- Repo: E:\shophuyvan-analytics

## Summary

- The Product/Warehouse SKU editor now shows and edits three independent fields: Giá bán, Giá hóa đơn, and Giá vốn thực.
- Production `GET /api/products/card-editor?sku=1_BO_NHONG_DIEN_K269` returns `sale_price=50000`, `cost_invoice=20000`, and `cost_real=25000`.
- A production preview that changed only `cost_invoice` returned only `invoice_cost_changes`; confirmation was not called, so no test data was written.
- The price/stock dialog was widened to 1440px and its table to 1300px. Tablet maintains deliberate horizontal scrolling; mobile retains labelled SKU cards.

## Next Actions

- Sign in on the retained ShopHuyVan tab, open a SKU with all three monetary values, and visually verify the columns at desktop 1366x900, tablet 820x1180, and mobile 390x844.
- Confirm that editing each of Giá bán, Giá hóa đơn, and Giá vốn thực changes only its own preview group; do not press confirmation unless an operator intends to save real data.

## Files

- apps/worker-api/src/core/products/sku-card-editor-core.js
- apps/fe/js/admin/sku-list/sku-list-editor.js
- apps/fe/js/admin/sku-list/sku-list-editor-view.js
- apps/fe/css/sku-list/sku-list-editor-base.css
- scripts/test-sku-card-editor-core.mjs
- scripts/test-sku-list-ui-contract.mjs
- docs/PROJECT-CURRENT-STATE.md

## Tests

- Focused Product Core and UI-contract tests: pass.
- Full Worker `npm test` and root UI guard test: pass.
- Production Core readback and preview isolation: pass.
- Deployed Worker `5eff8306-3fdc-4ac7-b412-87ba11c07e50`; deployed static UI `9866f71f-fe62-4cac-a8d8-1c792f1cbac1`.

## Verification

- No marketplace endpoint was called. This internal editor returns `marketplace_action=none`.
- Desktop/tablet/mobile visual verification is pending because the active ShopHuyVan session expired after the cache-refresh reload.

## Blockers

- A manual ShopHuyVan sign-in is needed before the final visible three-breakpoint check.

## Resume Prompt

Continue "SKU editor invoice cost and real cost production verification" from this handoff. Re-read AGENTS.md and the Product/UI guards, then verify the visible production editor before reporting the UI pass.
