# Product DNA Knowledge Autoflow Plan

Cap nhat: `2026-07-02`

## Trang thai hien tai

- Plan nay da duoc reopen sau review lai nghiep vu va vong doi chieu voi Claude runtime visible/headful.
- File cu tung ghi nhu the scope da xong, nhung user da chi ra gap dung: text-only lane khong du de dam bao huong dan lap dat / wiring / safety chinh xac neu khong co image bundle + DNA exact grounding.
- Tu thoi diem nay, rollout cu chi duoc coi la lich su tham khao. Scope nay chi duoc xem la "done" sau khi xong pha hardening ben duoi.

## Muc tieu chot

Khi ImageFlow sync mot `Visual DNA` approved vao Product Core, kho tri thuc chi duoc tu dong cap nhat neu dat du 3 dieu kien:

1. Co `Visual DNA` approved dung version, dung hash.
2. Co bo `reference_images` approved, exact, va xac minh duoc bang image that.
3. Runtime truoc khi generate phai live re-check lai DNA + image, khong duoc tin mu vao payload da queue tu truoc.

He thong sau hardening phai dam bao:

- `installation` va `wiring_diagram` giu lane approved-verbatim, khong AI paraphrase.
- Knowledge AI-owned (`usage`, `compatibility`, `faq`, `safety_warning`, `troubleshooting`) chi duoc materialize khi grounding hop le.
- Khong duoc cap nhat kho tri thuc bang lane text-only mu quang.
- Moi lan review UI/code/plan voi Claude phai di qua visible/headful runtime lane dung route canonical va co artifact chung minh.

## Bang chung review Claude

Lane review hop le da duoc chot theo AGENTS:

- `runtime_route_used`: `POST http://127.0.0.1:7096/api/open-provider-runtime`
- `target`: `claude`
- `screenshot_paths` phai la file `.png` that
- `bundle_path` phai la file UTF-8 `.txt` that

Artifacts da dung de chot plan:

- Bundle review code + issue: `E:\shophuyvan-runtime\ui-claude-brief\product-knowledge-grounding-20260702a\product-knowledge-grounding-review-bundle-v2.txt`
- Claude technical review: `E:\shophuyvan-runtime\ui-claude-brief\product-knowledge-grounding-20260702a\claude-response-account33.txt`
- Bundle xin Claude tong hop final plan: `E:\shophuyvan-runtime\ui-claude-brief\product-knowledge-grounding-20260702a\product-knowledge-grounding-plan-request-v3.txt`
- Claude final plan: `E:\shophuyvan-runtime\ui-claude-brief\product-knowledge-grounding-20260702a\claude-plan-account34.txt`
- Screenshot tham chieu: `C:\Users\Admin\AppData\Local\Temp\codex-clipboard-3086d6d7-d1e4-43bc-b6cf-8fa5cf3b6c88.png`

## Phuong an da can nhac

### Phuong an A - Text-only gate

- Product Core queue job nhu hien tai.
- Claude/Gemini/ChatGPT lane text-only tu viet knowledge theo `SOURCE_CONTEXT`.

Ket luan: loai.

Ly do:

- Khong co image that de doi chieu huong dan lap dat / wiring / vi tri / huong chieu.
- Khong co re-check neu DNA hoac image bi revoke / supersede sau khi da queue.
- Dung voi dung phan user dang phan doi: cap nhat mu quang.

### Phuong an B - Queue-time gate duy nhat

- Product Core validate grounding luc tao job.
- Runtime tin payload da queue, khong can live re-check.

Ket luan: loai.

Ly do:

- Job co the nam trong queue lau, DNA version co the doi hoac approval bi rut lai.
- Image trong storage co the bi thay, hu, hoac khong con khop hash.

### Phuong an C - Dual-gate exact grounding

- Product Core gate luc queue.
- ImageFlow gate lai luc claim/generate.
- Exact reference phai di theo allowlist + hash verify + audit trail.

Ket luan: day la phuong an chot.

## Kien truc chot

### Lane 1 - Approved-verbatim facts

- Owner: Product Core bundle lane hien tai
- Scope: `installation`, `wiring_diagram`
- Rule: chi doc approved data, khong de AI viet lai, khong paraphrase, khong suy dien

### Lane 2 - AI-owned knowledge drafts

- Owner: Product Core queue + ImageFlow runner
- Scope: `usage`, `compatibility`, `faq`, `safety_warning`, `troubleshooting`
- Rule: chi generate khi `visual_dna_grounding` hop le va exact reference image hop le

### Gate kep bat buoc

- Gate 1, queue-time: Product Core xac nhan DNA approved + image exact + payload lineage day du
- Gate 2, runtime-time: ImageFlow runner live re-check lai dung DNA version/hash/image truoc khi generate

### Rollout an toan cho allowlist

- Khong bat allowlist mot buoc.
- Them feature flag enforce rieng cho rule exact-reference allowlist.
- Co che do dry-run tren data that:
  - log anh nao se bi loai neu allowlist duoc enforce
  - do ty le reject that truoc khi chan job
- Chi enforce allowlist sau khi dry-run on dinh va ty le reject da duoc doc hieu ro.

## Data contract chot

`source_context.visual_dna_grounding` bat buoc co:

- `source_visual_dna_id`
- `source_dna_version`
- `approval_status`
- `content_hash`
- `visual_dna`

`reference_images[]` bat buoc co:

- `image_id`
- `source_status`
- `content_type`
- `content_hash`
- `dna_version`
- `width`
- `height`
- `metadata_flags`

Audit fields bat buoc phai persist khi tao/claim/complete job:

- `grounding_content_hash_used`
- `grounding_dna_version_used`
- `reference_image_ids_used`
- `exact_reference_image_count`
- `live_recheck_performed_at`
- `live_recheck_result`
- `generated_at`

## Exact reference rule chot

Khong dung blocklist nhu hien tai. Chuyen sang allowlist fail-closed:

- Chi tinh la exact reference neu `source_status = approved`
- `content_type` phai bat dau bang `image/`
- `dna_version` cua tung image phai khop dung DNA version trong grounding
- Metadata khong duoc co co hieu derivative/edit/upscaled/synthetic/derived_from
- Image thieu metadata hoac metadata mo ho -> fail
- Image qua nho khong duoc coi la exact reference

De xuat mac dinh de implement:

- Kich thuoc toi thieu de duoc xem la exact reference: `200 x 200`
- Feature flag rollout:
  - `EXACT_REF_ALLOWLIST_ENFORCE=false` trong pha dry-run
  - co metric/doc de do `% reference_images_se_bi_loai`

## Live re-check chot

Tai claim time truoc khi vao runtime generate:

1. Doc lai DNA version hien hanh cua san pham
2. So voi `dna_version` da dong bang trong job
3. Neu lech -> fail ngay `FAILED_DNA_SUPERSEDED`, khong generate

Truoc khi runner generate:

1. Goi mot internal Product Core read-only endpoint theo `visual_dna_id`
2. So lai:
   - `approval_status`
   - `dna_version`
   - `content_hash`
   - danh sach reference image approved
3. Download tung image exact reference
4. Hash bytes that sau download
5. So hash downloaded voi `content_hash` du kien
6. Chi khi tat ca khop moi cho phep generate

## Failure / retry matrix chot

- DNA bi revoke / khong con approved -> fail permanent
- DNA bi supersede / hash khong khop -> fail permanent
- Reference image mat approval / sai version / sai hash -> fail permanent
- Download/storage/network loi tam thoi -> retry
- Download xong nhung hash sai -> retry co gioi han, qua nguong thi fail permanent

De xuat mac dinh de implement:

- Retry toi da cho corrupted download hash: `2`

## Concurrency va idempotency chot

### Concurrency

- Khong them locking layer theo `product_id` trong pha nay.
- Quy tac an toan:
  - job nao dung DNA cu se fail-closed tai claim time hoac Gate 2
  - job nao con khop DNA hien hanh moi duoc generate
- Ly do:
  - dat du tinh dung dan ma khong tang do phuc tap van hanh
  - tranh them lock timeout/deadlock/retry ownership phuc tap khi fail-closed da du bao ve dung ket qua

### Idempotency

- Khong dung UUID ngau nhien lam mac dinh cho queue-time idempotency nua.
- Chuyen sang semantic idempotency key theo mot shape co nghia nghiep vu.
- De xuat mac dinh:
  - `product-ai:{sku}:{model_key}:{dna_id}:{trigger_reason}`
- `trigger_reason` phai tach duoc cac truong hop:
  - `dna_updated_auto`
  - `user_manual_trigger`
  - `retry_after_failure`
- Pham vi hieu luc:
  - khong unique vinh vien tren toan bang
  - chi chan duplicate job "dang song" trong nhom status active
  - job da done hoac fail dut diem van co the tao chu ky moi neu DNA/trigger da doi

## File change plan chot

`apps/worker-api/src/core/products/product-ai-job-core.js` hien dang vuot gioi han `30KB`, nen pha hardening nay bat buoc tach file dong thoi.

Thay doi backend/Product Core:

- Giam owner cua `apps/worker-api/src/core/products/product-ai-job-core.js` ve orchestration mong
- Tao `apps/worker-api/src/core/products/visual-dna-grounding.js`
- Tao `apps/worker-api/src/core/products/product-ai-job-context.js`
- Tao `apps/worker-api/src/core/products/product-ai-job-payload.js`
- Tao `apps/worker-api/src/core/products/product-ai-job-audit.js`
- Them internal read-only route trong `apps/worker-api/src/routes/product-core/index.js` de ImageFlow live re-check grounding theo `visual_dna_id`

Thay doi ImageFlow:

- Harden `D:\ImageFlow\pipeline_helpers\core\prompt_core\product_knowledge_job_runner.py`
- Them live re-check truoc generate
- Them post-download hash verify
- Khong cho pass neu payload chi co text ma thieu image exact grounding

## Thu tu implement de xuat

### Deploy A - Tach cau truc, khong doi hanh vi

- Tach helper grounding/context/payload/audit khoi `product-ai-job-core.js`
- Giu export cu de caller khong vo
- Them test owner cho file split va size gate `< 30KB`
- Verify build xanh truoc khi doi behavior

Trang thai local `2026-07-02`:

- Da tach xong 4 owner file:
  - `apps/worker-api/src/core/products/product-ai-job-payload.js`
  - `apps/worker-api/src/core/products/visual-dna-grounding.js`
  - `apps/worker-api/src/core/products/product-ai-job-context.js`
  - `apps/worker-api/src/core/products/product-ai-job-audit.js`
- `apps/worker-api/src/core/products/product-ai-job-core.js` con `22660` bytes, khong vuot gioi han `30KB`
- Verify local da pass:
  - `node --check` cho 5 file owner
  - `node scripts/test-product-ai-jobs.mjs`
  - `node scripts/test-product-core-workflow.mjs`
- Chua doi behavior nghiep vu, chua bat allowlist, chua them live re-check runtime, chua deploy production

### Deploy B1 - Allowlist dry-run

- Them flag allowlist
- Bat dry-run tren data that
- Chua chan job
- Ghi metric/ti le reject that

Trang thai local `2026-07-02`:

- Da them `exactReferenceAllowlistConfig(env)` trong `apps/worker-api/src/core/products/visual-dna-grounding.js`
- Da ghi summary `allowlist.{enabled,dry_run,enforce,min_width,min_height,exact_reference_image_count,rejected_reference_image_count,reject_reason_counts,would_block}`
- Da luu `grounding_requirements.exact_reference_allowlist` + `grounding_dry_run_summary` vao payload Product AI job
- Test local da pass:
  - `node --check apps/worker-api/src/core/products/{visual-dna-grounding.js,product-ai-job-context.js,product-ai-job-core.js}`
  - `node scripts/test-product-ai-jobs.mjs`
  - `node scripts/test-product-core-workflow.mjs`
- Chua deploy production, chua bat enforce production

### Deploy B2 - Queue-time strict gate enforce

- Product Core chuyen exact-reference tu blocklist sang allowlist
- Fail queue neu thieu `visual_dna_grounding`, thieu reference image exact, hoac image khong dong nhat version/hash
- Chuyen idempotency key queue-time tu random sang semantic key

Trang thai local `2026-07-02`:

- Da them `semantic_idempotency_key` vao schema local `product_ai_jobs`
- Da tao partial unique index `uq_product_ai_jobs_semantic_active` cho `queued/running/completing`
- Da doi default queue-time dedupe sang semantic key owner trong `apps/worker-api/src/core/products/product-ai-job-payload.js` + `product-ai-job-core.js`
- Migration mirror da tao:
  - `apps/worker-api/migrations/20260702_product_ai_job_semantic_idempotency.sql`
  - `docs/migrations/017_product_ai_job_semantic_idempotency.sql`
- Test local da pass:
  - `node --check apps/worker-api/src/core/products/{product-ai-job-payload.js,product-ai-job-core.js}`
  - `node scripts/test-product-ai-jobs.mjs`
- Chua deploy production, chua migrate production

### Deploy C - Claim-time va runtime live re-check day du

- Them endpoint noi bo tra current grounding theo `visual_dna_id`
- Khong mo thanh public API cho FE/operator
- Auth theo bearer noi bo cua lane ImageFlow
- Claim-time check `dna_version` truoc khi generate
- Runner claim job xong phai live re-check
- Hash verify image bytes sau download
- Fail permanent cac job stale/revoked/superseded
- Chi retry cac loi storage/network tam thoi

Trang thai local `2026-07-02`:

- Product Core da them endpoint service-only `GET /api/product-core/visual-dna/:id/grounding`
- Route owner: `apps/worker-api/src/routes/product-core/index.js`
- Core owner doc DNA theo id: `apps/worker-api/src/core/products/product-core-workflow.js`
- ImageFlow runner `D:\ImageFlow\pipeline_helpers\core\prompt_core\product_knowledge_job_runner.py` da:
  - live re-check grounding truoc generate
  - fail close khi DNA `missing/revoked/superseded`
  - merge live grounding vao payload roi validate lai
  - verify `content_hash` cua reference image sau download
- Test local da pass:
  - `node --check apps/worker-api/src/{core/products/product-core-workflow.js,routes/product-core/index.js}`
  - `node scripts/test-product-ai-jobs.mjs`
  - `node scripts/test-product-core-workflow.mjs`
  - `python -m py_compile D:\ImageFlow\pipeline_helpers\core\prompt_core\product_knowledge_job_runner.py D:\ImageFlow\pipeline_helpers\core\prompt_core\tests\test_product_knowledge_job_runner.py`
  - `PYTHONPATH=D:\ImageFlow python -m unittest pipeline_helpers.core.prompt_core.tests.test_product_knowledge_job_runner`
- Chua deploy production, chua co production readback cho gate moi

### Deploy D - Audit trail + migration + monitoring

- Persist them cac audit field grounding da dung
- Revalidate lai cac job cu dang queue theo rule moi luc claim
- Khong grandfather cac blind payload cu
- Them metric/alert cho fail code moi
- Them redact rule cho audit privacy

Trang thai local `2026-07-02`:

- Da them helper redacted audit `buildGroundingAuditSnapshot` trong `apps/worker-api/src/core/products/product-ai-job-payload.js`
- Queue payload da luu `grounding_audit`; result job khi claim fail / generate xong da luu snapshot audit thay vi raw live payload
- `claimProductAiJob()` da goi `liveGroundingForJob()` de revalidate lai job queue cu ngay luc lease, fail close neu DNA `missing/revoked/superseded/grounding_invalid`
- Claim fail da cap nhat lai `product_dna_knowledge_sync_state` thanh `pending` hoac `failed`
- ImageFlow runner da redact artifact live re-check va luu:
  - `grounding_content_hash_used`
  - `grounding_dna_version_used`
  - `reference_image_ids_used`
  - `exact_reference_image_count`
  - `live_recheck_performed_at`
  - `live_recheck_result`
  - `generated_at`
- Verify local da pass:
  - `node --check apps/worker-api/src/core/products/{product-ai-job-payload.js,product-ai-job-context.js,product-ai-job-core.js}`
  - `node scripts/test-product-ai-jobs.mjs`
  - `node scripts/test-product-core-workflow.mjs`
  - `python -m py_compile D:\ImageFlow\pipeline_helpers\core\prompt_core\product_knowledge_job_runner.py D:\ImageFlow\pipeline_helpers\core\prompt_core\tests\test_product_knowledge_job_runner.py`
  - `PYTHONPATH=D:\ImageFlow python -m unittest pipeline_helpers.core.prompt_core.tests.test_product_knowledge_job_runner`
- Chua deploy production
- Chua wiring metric/alert threshold production; phan nay van la open item tiep theo

Trang thai local bo sung `2026-07-02`:

- Da them helper monitor rieng `apps/worker-api/src/core/products/product-ai-job-monitor.js`
- Da mo route `GET /api/product-core/ai-jobs/monitor`
- Route monitor tra:
  - recent window mac dinh `60` phut
  - baseline window mac dinh `7` ngay
  - alert multiplier mac dinh `3x`
  - ratio cho `failed_dna_superseded`
  - ratio cho `failed_dna_revoked`
  - ratio cho `failed_hash_mismatch`
  - dry-run allowlist reject ratio
- ImageFlow runner da surface hash mismatch theo 2 buoc:
  - `failed_hash_mismatch_retry`
  - `failed_hash_mismatch`
- Test local da pass:
  - `node --check apps/worker-api/src/core/products/product-ai-job-monitor.js`
  - `node scripts/test-product-ai-jobs.mjs`
  - `node scripts/test-product-core-workflow.mjs`
  - `PYTHONPATH=D:\ImageFlow python -m unittest pipeline_helpers.core.prompt_core.tests.test_product_knowledge_job_runner`
- Chua deploy production; chua co production readback cho route monitor va fail-code moi

Trang thai production `2026-07-02`:

- Da deploy Main Worker version `4698a0a9-d50b-4fb8-a3f1-e807ac834520`
- Deploy bang staging overlay `E:\shophuyvan-runtime\deploy-staging\20260702-product-ai-monitor-worker\apps\worker-api`
- `wrangler whoami` khop account `efe50fab1dd644088d681fb14a4838ae`
- Production readback da pass:
  - `GET /api/product-core/ai-jobs/monitor?window_minutes=60&baseline_days=7&alert_multiplier=3`
  - `GET /api/product-core/visual-dna/78/grounding`
  - `POST /api/product-core/ai-jobs` voi DNA khong co exact reference image bi chan `422`
- Ket qua verify cho thay:
  - route monitor dang song va tra du 4 metric code da chot
  - route grounding dang song tren production
  - queue-time strict gate dang chan blind queue tren production
- Luu y: cua so verify chua co terminal job that cho `failed_hash_mismatch` / `failed_dna_revoked` / `failed_dna_superseded`; monitor recent window hien `0`

Cap nhat production tiep theo `2026-07-02` (D3 recovery):

- Da deploy Main Worker version `6b4037a8-408c-4e7a-aa1b-aaea378140a3`
- Deploy bang staging overlay `E:\shophuyvan-runtime\deploy-staging\20260702-144340-product-ai-runner-busy-worker\apps\worker-api`
- Root cause verify that:
  - co 2 runtime ImageFlow cung poll Product Core voi chung `runner_id=imageflow-admin-pc`: UI canonical `7096` va server phu `7105`
  - `7105/api/status` tra `product_core_ai_runner.enabled=true` va log co event requeue job canary that
- Da fix 2 lop:
  - Worker claim-time guard `runner_busy` de 1 `runner_id` chi giu 1 lease `running`
  - ImageFlow runner gate de UI secondary port khong duoc bat `product_core_ai_runner` nua
- Da dong dung server phu `7105`; verify sau do `PORT_7105_STILL_CLOSED`
- Canary SKU that `GANGTAYCACHNHIET_K09` sau recovery:
  - `safety_warning` = `done`, `knowledge_id=254`
  - `faq` = `done`, `knowledge_id=255`
  - `usage` = `queued`, `error_code=providers_temporarily_unavailable`
  - `compatibility` = `running`
  - `troubleshooting` = `queued`
- Ket luan tam thoi:
  - lane nap kho tri thuc da tro ve che do 1 runtime active duy nhat, khong con 2 lease `running` song song cho cung `runner_id`
  - verify end-to-end tren SKU that chua dong vi con 3 knowledge type chua terminal

### Verify gate cho moi deploy

- Update test exact-reference hien co
- Them test allowlist fail-closed
- Them test allowlist dry-run khong chan job
- Them test referential integrity theo DNA version
- Them test claim-time `FAILED_DNA_SUPERSEDED`
- Them test live re-check stale DNA
- Them test post-download hash mismatch
- Them test audit fields
- Them test `installation/wiring_diagram` khong AI rewrite

## Huong UI/IA cho pha FE sau

Direction tam chot sau vong review voi Claude runtime visible/headful:

- Giu mot route `product-knowledge.html`, khong tach thanh nhieu page roi
- Tach man hinh thanh 3 workspace ro rang:
  - `Soan & duyet tri thuc`
  - `Anh & DNA tham chieu`
  - `Ca chua khop`
- Co mot thanh context chung o dau man hinh cho `SKU / mau / DNA version / tinh trang grounding`
- Mobile khong stack ca 3 panel theo cot dai; chi hien workspace dang chon
- Neu muon rollout nhe hon truoc, co the dung accordion/collapse theo 3 nhom tren thay vi tabs day du

## Monitoring va privacy chot

### Alerting

- Alert theo ti le tren cua so truot, khong theo so tuyet doi.
- Nhom metric bat buoc:
  - `FAILED_DNA_SUPERSEDED / total_completed_jobs`
  - `FAILED_DNA_REVOKED / total_completed_jobs`
  - `FAILED_HASH_MISMATCH / total_completed_jobs`
  - `% reference_images bi allowlist tu choi` trong dry-run
- Nguong de xuat:
  - canh bao khi vuot `3x` baseline trung binh 7 ngay truoc do tren cua so 1 gio

### Privacy

- `content_hash` duoc luu vi la hash mot chieu
- `image_id` chi duoc la DB internal id, khong duoc la:
  - storage key
  - signed URL
  - bucket path
  - CDN/internal absolute path
- Khong log:
  - access token
  - bearer token
  - signed URL con hieu luc
  - duong dan storage noi bo
  - chi tiet cau hinh endpoint live re-check

## Quy tac xu ly job cu

Job cu dang queue duoi rule cu khong duoc auto chap nhan.

Phuong an chot:

- Luc runner claim, phai revalidate bang rule moi
- Neu khong dat thi fail voi ly do grounding cu khong con hop le
- Khong tu dong "doi nguyen lieu" sang DNA version moi trong am tham

Ly do:

- Can giu tinh trung thuc audit: job da queue cho DNA nao thi hoac generate dung DNA do, hoac fail

## Diem can user chot truoc khi code

1. Dong y `200 x 200` la kich thuoc toi thieu cho exact reference image
2. Dong y policy `superseded DNA -> fail current job`, khong auto-switch payload sang DNA moi
3. Dong y retry toi da `2` lan cho truong hop download xong nhung hash sai
4. Dong y internal endpoint cho ImageFlow dung bearer noi bo, khong mo public
5. Dong y toan bo job cu dang queue se bi revalidate theo rule moi, khong grandfather blind payload
6. Dong y pha rollout `dry-run -> enforce` cho allowlist, khong bat thang enforce ngay
7. Dong y giu huong `no-lock`, dung fail-closed tai claim time + Gate 2 thay vi them locking layer
8. Dong y semantic idempotency key de xuat:
   `product-ai:{sku}:{model_key}:{dna_id}:{trigger_reason}`

## Dieu kien moi duoc goi la done

Scope nay chi duoc xem la xong khi dat du cac muc sau:

- Product Core queue-time gate da strict exact grounding
- Allowlist da duoc do dry-run truoc khi enforce
- Claim-time stale DNA check da bat buoc
- ImageFlow runtime live re-check da bat buoc
- Downloaded image hash duoc verify that
- Queue-time semantic idempotency da chan duplicate job dang song
- `installation` / `wiring_diagram` van approved-verbatim
- Co audit trail du bang chung cho tung job
- Co metric/alert + redact privacy cho audit trail
- Test pass
- Production readback xac nhan DNA moi -> knowledge moi; DNA stale/revoked -> khong duoc cap nhat mu quang

## Rollback

- Co the tam tat lane queue/fan-out bang flag hien co neu can
- Khong rollback ve che do blind text-only
- Neu can rollback runner, chi rollback phan generate; gate queue va audit trail van phai giu
