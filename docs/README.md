# ShopHuyVan Docs

`docs/` chi giu tai lieu dieu phoi hien hanh. Khong dung docs de luu lich su chat dai, backup note, hay lane da dong.

## Rule

- Mot domain co mot file canonical.
- File tài liệu canonical phải giữ gọn và tuân thủ `governance/source-file-size-policy.json`; không duy trì giới hạn phụ riêng trong docs.
- `PROJECT-CURRENT-STATE.md` chi giu trang thai con hieu luc.
- Lich su dai phai dua vao changelog hoac he thong rollout ben ngoai repo, khong phinh file feature.
- `generated/`, `audits/`, `contracts/`, `migrations/` chi giu file do script/tool doc truc tiep.

## Canonical Docs

- `docs/PROJECT-CURRENT-STATE.md`: current state, latest deploy da verify, local pass chua deploy, open gap.
- `docs/SHOPHUYVAN-PROJECT-SNAPSHOT.md`: snapshot kien truc va ownership hien tai.
- `docs/changelog.md`: thay doi da chot theo ngay.
- `docs/handoff/LATEST.md`: handoff dang song neu con viec mo.

## Feature Docs

- `docs/features/core-warehouse.md`
- `docs/features/product-dna-knowledge-autoflow-plan.md`
- `docs/features/marketplace-api.md`
- `docs/features/chat-cskh.md`
- `docs/features/automation.md`
- `docs/features/ui-ux.md`
- `docs/features/facebook-crm.md`
- `docs/features/repository-operations.md`

## Compatibility Shims

Nhung path cu ben duoi duoc giu lam shim vi guard/skill cu van co the goi den. Khong ghi trang thai moi vao cac file nay.

- `docs/warehouse-core-map.md` -> `docs/features/core-warehouse.md`
- `docs/core-data-map.md` -> `docs/features/core-warehouse.md`
- `docs/shop-order-product-core-plan.md` -> `docs/features/core-warehouse.md`
- `docs/marketplace-endpoint-master-checklist.md` -> `docs/features/marketplace-api.md`
- `docs/marketplace-endpoint-progress.md` -> `docs/features/marketplace-api.md`

## Removed On 2026-06-30

- Old cleanup/handoff history docs da bi xoa vi khong con caller trong repo.
- Khong tao lai archive prose history trong `docs/archive/` neu khong co tool/script can doc truc tiep.
