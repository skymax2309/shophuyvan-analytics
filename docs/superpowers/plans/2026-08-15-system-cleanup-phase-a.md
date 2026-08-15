# ShopHuyVan System Cleanup Phase A Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a read-only inventory, repository-structure guard, and non-code navigation layer for the four canonical ShopHuyVan roots without deleting, moving, or mutating business data.

**Architecture:** Phase A has two independent scanners: a Node.js structure guard for repository rules and a PowerShell inventory pipeline for filesystem metadata and duplicate hashes. Full machine-readable output lives under `E:\ShopHuyVan\runtime`; the analytics repo keeps only a compact human report and guidance. Existing dirty files remain untouched and all candidate actions stop at classification.

**Tech Stack:** PowerShell 7/Windows PowerShell 5.1-compatible syntax, Node.js CommonJS/ES modules already used by the repo, built-in `crypto`/`fs` modules, Git, ripgrep.

**Spec:** `docs/superpowers/specs/2026-08-15-shophuyvan-system-cleanup-design.md`

## Global Constraints

- Scope is exactly `E:\ShopHuyVan\analytics`, `E:\ShopHuyVan\website`, `E:\ShopHuyVan\python-automation`, and `E:\ShopHuyVan\runtime`.
- `E:\FBSHV-CRM` and `E:\shophuyvan-analytics` are outside Phase A.
- Phase A performs no delete, move, quarantine, database write, Cloudflare mutation, Scheduled Task change, or browser-profile change.
- Do not stage, stash, revert, commit, or overwrite pre-existing dirty files outside the task.
- Do not inspect or emit file contents, cookies, tokens, passwords, localStorage, raw HTML, or business payloads.
- Browser profiles, active queue files, lock/status files, real orders, payments, refunds, conversations, and rollback databases are protected.
- New or modified JS/PowerShell files must remain below `30KB`; generated/minified vendor files are excluded from this task.
- Use `rg` for caller/reference checks; record the command and result in the audit report.
- Run ECC Hook Bridge `before-edit`, `after-edit`, and `before-final` with profile `standard`.
- Execute implementation in an isolated Git worktree created through `using-git-worktrees`; integrate only files owned by this plan.

---

### Task 1: Repository structure policy and guard

**Files:**

- Create: `scripts/checks/project-structure/policy.json`
- Create: `scripts/checks/project-structure/baseline.json`
- Create: `scripts/checks/project-structure/check-project-structure.mjs`
- Create: `scripts/checks/project-structure/test-project-structure.mjs`
- Modify: `package.json`

**Interfaces:**

- Consumes: tracked paths from `git ls-files`, explicit paths from `--paths`, and `policy.json`.
- Produces: `auditPaths({ paths, policy, root }) -> { findings, summary }`; CLI supports report-only and baseline comparison, exits `0` when no new violation, exits `1` when a finding is absent from the approved baseline, and prints JSON with no file contents.

- [ ] **Step 1: Write the failing guard test**

Create `test-project-structure.mjs` with a fixture under `E:\ShopHuyVan\runtime\verification\project-structure-test-<pid>` and these assertions:

```js
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { auditPaths } from './check-project-structure.mjs';

const fixture = path.join('E:\\ShopHuyVan\\runtime\\verification', `project-structure-test-${process.pid}`);
fs.mkdirSync(path.join(fixture, 'apps', 'fe', 'js'), { recursive: true });
fs.writeFileSync(path.join(fixture, 'apps', 'fe', 'js', 'orders-final.js'), 'export const value = 1;\n');
fs.writeFileSync(path.join(fixture, 'debug.log'), 'runtime output\n');

try {
  const policy = {
    forbiddenNamePatterns: ['-(new|fix|final|copy|clean|v2)\\.'],
    forbiddenRootExtensions: ['.log', '.pid'],
    maxSourceBytes: 30 * 1024,
    sourceExtensions: ['.js', '.mjs', '.css', '.html', '.py', '.ps1']
  };
  const paths = ['apps/fe/js/orders-final.js', 'debug.log'];
  const result = auditPaths({ paths, policy, root: fixture });
  assert.deepEqual(result.findings.map((item) => item.code).sort(), ['forbidden_name', 'root_runtime_artifact']);
  assert.equal(Object.hasOwn(result.findings[0], 'content'), false);
} finally {
  fs.rmSync(fixture, { recursive: true, force: true });
}
```

- [ ] **Step 2: Run the test to verify it fails**

Run:

```powershell
node scripts/checks/project-structure/test-project-structure.mjs
```

Expected: non-zero exit because `check-project-structure.mjs` or `auditPaths` does not exist.

- [ ] **Step 3: Create the policy**

Create `policy.json` with explicit, stable rules:

```json
{
  "maxSourceBytes": 30720,
  "sourceExtensions": [".js", ".mjs", ".cjs", ".ts", ".tsx", ".css", ".html", ".py", ".ps1"],
  "generatedPathPatterns": ["/vendor/", ".min.js", ".min.css"],
  "forbiddenNamePatterns": ["-(new|fix|final|copy|clean|v2)\\.", "_(new|fix|final|copy|clean|v2)\\."],
  "forbiddenRootExtensions": [".log", ".pid", ".tmp", ".cache", ".png", ".jpg", ".jpeg", ".pdf", ".xlsx"],
  "analyticsRootAllowlist": [".env.example", ".gitignore", "AGENTS.md", "README.md", "package-lock.json", "package.json", "profiles.local.json", "schema_huyvan-analytics-db.sql"],
  "protectedPathPatterns": ["/profiles/browser/", "/browser-profiles/", "/automation-locks/", "/runner-control/"]
}
```

- [ ] **Step 4: Implement the minimal guard**

`check-project-structure.mjs` must export:

```js
export function normalizePath(value) {
  return String(value || '').replaceAll('\\', '/');
}

export function auditPaths({ paths, policy, root }) {
  const findings = [];
  for (const relativePath of paths) {
    const normalized = normalizePath(relativePath);
    const name = path.posix.basename(normalized);
    const extension = path.posix.extname(name).toLowerCase();
    const fullPath = path.resolve(root, relativePath);
    const isRootFile = !normalized.includes('/');
    const isGenerated = policy.generatedPathPatterns.some((pattern) => normalized.includes(pattern));
    if (policy.forbiddenNamePatterns.some((pattern) => new RegExp(pattern, 'i').test(name))) {
      findings.push({ code: 'forbidden_name', path: normalized, severity: 'error' });
    }
    if (isRootFile && policy.forbiddenRootExtensions.includes(extension)) {
      findings.push({ code: 'root_runtime_artifact', path: normalized, severity: 'error' });
    }
    if (!isGenerated && policy.sourceExtensions.includes(extension) && fs.existsSync(fullPath)) {
      const size = fs.statSync(fullPath).size;
      if (size > policy.maxSourceBytes) findings.push({ code: 'source_over_30kb', path: normalized, size, severity: 'error' });
    }
  }
  return { findings, summary: { scanned: paths.length, findingCount: findings.length } };
}
```

The CLI must support `--paths <comma-separated>` for tests, `--tracked` for `git ls-files`, `--report-only`, `--baseline <path>`, and `--write-baseline <path>`. Baseline keys use the stable form `<code>:<normalized-path>`; only existing tracked debt may enter the baseline. The CLI must print JSON and never read file contents.

- [ ] **Step 5: Run the guard test and syntax check**

Run:

```powershell
node scripts/checks/project-structure/test-project-structure.mjs
node --check scripts/checks/project-structure/check-project-structure.mjs
```

Expected: test prints `project-structure test: pass`; syntax check exits `0`.

- [ ] **Step 6: Generate and verify the tracked-debt baseline**

Run:

```powershell
node scripts/checks/project-structure/check-project-structure.mjs --tracked --write-baseline scripts/checks/project-structure/baseline.json
node scripts/checks/project-structure/check-project-structure.mjs --tracked --baseline scripts/checks/project-structure/baseline.json
```

Expected: `baseline.json` contains only stable finding keys from `git ls-files`; the second command exits `0`. Add one temporary explicit test path such as `bad-final.js` and verify the baseline comparison exits `1`, then remove only that fixture.

- [ ] **Step 7: Add package scripts**

Add exactly these entries to `package.json`:

```json
"audit:structure": "node scripts/checks/project-structure/check-project-structure.mjs --tracked --report-only",
"check:structure": "node scripts/checks/project-structure/check-project-structure.mjs --tracked --baseline scripts/checks/project-structure/baseline.json",
"test:structure": "node scripts/checks/project-structure/test-project-structure.mjs"
```

- [ ] **Step 8: Commit Task 1**

```powershell
git add package.json scripts/checks/project-structure
git commit -m "chore: add project structure guard"
```

---

### Task 2: Read-only inventory core with duplicate hashing

**Files:**

- Create: `scripts/maintenance/system-cleanup/inventory-core.psm1`
- Create: `scripts/maintenance/system-cleanup/tests/test-inventory-core.ps1`

**Interfaces:**

- Consumes: root specs `{ name, path, kind }`, exclusion patterns, `HashMaxBytes`.
- Produces: `Get-SystemInventory` records with `root_name`, `relative_path`, `size_bytes`, `last_write_utc`, `extension`, `protected`, `hash`, `hash_status`; `Get-DuplicateGroups` groups exact SHA-256 matches only.

- [ ] **Step 1: Write the failing PowerShell test**

Create a fixture containing two identical files, one same-size different file, and one protected profile file:

```powershell
$ErrorActionPreference = 'Stop'
$modulePath = Join-Path $PSScriptRoot '..\inventory-core.psm1'
Import-Module $modulePath -Force
$fixture = "E:\ShopHuyVan\runtime\verification\inventory-core-test-$PID"
$profileDir = Join-Path $fixture 'profiles\browser\shop-a'
New-Item -ItemType Directory -Path $profileDir -Force | Out-Null
Set-Content -LiteralPath (Join-Path $fixture 'a.txt') -Value 'same' -NoNewline
Set-Content -LiteralPath (Join-Path $fixture 'b.txt') -Value 'same' -NoNewline
Set-Content -LiteralPath (Join-Path $fixture 'c.txt') -Value 'diff' -NoNewline
Set-Content -LiteralPath (Join-Path $profileDir 'Cookies') -Value 'protected' -NoNewline

try {
  $records = Get-SystemInventory -RootSpecs @(@{ name='fixture'; path=$fixture; kind='runtime' }) -HashMaxBytes 1048576
  $groups = @(Get-DuplicateGroups -Records $records)
  if ($groups.Count -ne 1) { throw "expected 1 duplicate group, got $($groups.Count)" }
  if ($groups[0].paths.Count -ne 2) { throw 'expected two exact duplicate paths' }
  $protected = $records | Where-Object relative_path -like 'profiles/browser/*'
  if ($protected.hash_status -ne 'protected') { throw 'protected profile was hashed' }
  if ($records[0].PSObject.Properties.Name -contains 'content') { throw 'inventory exposed file content' }
  Write-Output 'inventory-core test: pass'
} finally {
  Remove-Item -LiteralPath $fixture -Recurse -Force
}
```

- [ ] **Step 2: Run the test to verify it fails**

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/maintenance/system-cleanup/tests/test-inventory-core.ps1
```

Expected: non-zero exit because the module or exported commands do not exist.

- [ ] **Step 3: Implement inventory records**

`inventory-core.psm1` must:

- Resolve every supplied root with `Resolve-Path` and refuse roots outside `E:\ShopHuyVan`.
- Skip `.git`, `node_modules`, `.wrangler`, `__pycache__`, and file contents under browser-profile directories.
- Emit one metadata record per normal file.
- Emit protected records with `hash_status='protected'` and no hash.
- Group by `size_bytes` first; hash only groups with at least two members and files no larger than `HashMaxBytes`.
- Use `(Get-FileHash -Algorithm SHA256).Hash` and classify hashes only after successful reads.
- Return `hash_status='unique_size'`, `hashed`, `over_limit`, `protected`, or `hash_failed`.

Export exactly:

```powershell
Export-ModuleMember -Function Get-SystemInventory, Get-DuplicateGroups
```

- [ ] **Step 4: Run the inventory-core test**

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/maintenance/system-cleanup/tests/test-inventory-core.ps1
```

Expected: `inventory-core test: pass` and exit `0`.

- [ ] **Step 5: Commit Task 2**

```powershell
git add scripts/maintenance/system-cleanup/inventory-core.psm1 scripts/maintenance/system-cleanup/tests/test-inventory-core.ps1
git commit -m "feat: add read-only system inventory core"
```

---

### Task 3: Compact report renderer and inventory entrypoint

**Files:**

- Create: `scripts/maintenance/system-cleanup/inventory-report.psm1`
- Create: `scripts/maintenance/system-cleanup/inventory-system.ps1`
- Create: `scripts/maintenance/system-cleanup/tests/test-inventory-report.ps1`
- Modify: `package.json`

**Interfaces:**

- Consumes: records and duplicate groups from Task 2.
- Produces: full JSON under runtime and compact Markdown under `docs/audits`; `inventory-system.ps1` exits non-zero on unresolved root or report write failure, never on findings alone.

- [ ] **Step 1: Write the failing report test**

The test must call `Write-InventoryReports` with three synthetic records and assert:

```powershell
$summary = Get-Content -LiteralPath $markdownPath -Raw
$json = Get-Content -LiteralPath $jsonPath -Raw | ConvertFrom-Json
if ($summary -notmatch 'KEEP-CORE|DEPRECATE|QUARANTINE') { throw 'classification legend missing' }
if ($summary.Length -ge 30720) { throw 'summary exceeds 30KB' }
if ($json.records.Count -ne 3) { throw 'full JSON record count mismatch' }
if ($summary -match 'content|cookie|token_value') { throw 'sensitive field leaked' }
```

Use `E:\ShopHuyVan\runtime\verification\inventory-report-test-$PID` for outputs and remove only that exact directory in `finally`.

- [ ] **Step 2: Run the report test to verify it fails**

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/maintenance/system-cleanup/tests/test-inventory-report.ps1
```

Expected: non-zero exit because `inventory-report.psm1` is missing.

- [ ] **Step 3: Implement report rendering**

`Write-InventoryReports` must write UTF-8 files with this JSON shape:

```json
{
  "generated_at": "ISO-8601",
  "mode": "read_only",
  "roots": [],
  "summary": { "file_count": 0, "total_bytes": 0, "duplicate_groups": 0, "protected_count": 0 },
  "duplicate_groups": [],
  "records": []
}
```

The Markdown report must contain totals by root, top 30 largest non-generated source files, exact duplicate groups, protected/excluded counts, initial candidate classifications, worktree status summary, and the statement `Phase A không xóa hoặc di chuyển file`.

Default classification rules:

- Source or docs with a caller not yet audited: `DEPRECATE` candidate only.
- Exact runtime duplicate outside protected paths: `QUARANTINE` candidate only.
- Canonical Core, profile, queue, lock, status, backup manifest: `KEEP-CORE` or protected.
- No record is classified `DELETE` in Phase A.

- [ ] **Step 4: Implement the entrypoint**

`inventory-system.ps1` parameters:

```powershell
param(
  [string]$RuntimeOutputDirectory = 'E:\ShopHuyVan\runtime\cleanup\system-inventory',
  [string]$MarkdownOutputPath = 'E:\ShopHuyVan\analytics\docs\audits\system-cleanup-inventory.md',
  [long]$HashMaxBytes = 536870912
)
```

Hard-code only the four approved root specs, import both modules, create output directories, generate timestamped JSON, and print both output paths plus counts. Do not accept `-Apply`, `-Delete`, or `-Move` switches.

- [ ] **Step 5: Run report and syntax tests**

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/maintenance/system-cleanup/tests/test-inventory-report.ps1
powershell -NoProfile -Command "Import-Module .\scripts\maintenance\system-cleanup\inventory-core.psm1 -Force; Import-Module .\scripts\maintenance\system-cleanup\inventory-report.psm1 -Force"
```

Expected: report test prints `inventory-report test: pass`; module import exits `0`.

- [ ] **Step 6: Add the inventory package script**

Add:

```json
"audit:system-inventory": "powershell -NoProfile -ExecutionPolicy Bypass -File scripts/maintenance/system-cleanup/inventory-system.ps1"
```

- [ ] **Step 7: Commit Task 3**

```powershell
git add package.json scripts/maintenance/system-cleanup
git commit -m "feat: add ShopHuyVan inventory reports"
```

---

### Task 4: Non-code navigation documents

**Files:**

- Create: `E:\ShopHuyVan\HUONG-DAN-THU-MUC.md`
- Create: `E:\ShopHuyVan\analytics\README.md`
- Modify: `E:\ShopHuyVan\website\README.md`
- Create: `E:\ShopHuyVan\python-automation\README.md`
- Create: `E:\ShopHuyVan\runtime\README.md`
- Create: `scripts/maintenance/system-cleanup/tests/test-navigation-docs.ps1`

**Interfaces:**

- Consumes: the approved four-root map from the spec.
- Produces: one plain-language entry point and one README per root; no executable behavior.

- [ ] **Step 1: Write the failing navigation test**

```powershell
$ErrorActionPreference = 'Stop'
$files = @(
  'E:\ShopHuyVan\HUONG-DAN-THU-MUC.md',
  'E:\ShopHuyVan\analytics\README.md',
  'E:\ShopHuyVan\website\README.md',
  'E:\ShopHuyVan\python-automation\README.md',
  'E:\ShopHuyVan\runtime\README.md'
)
foreach ($file in $files) {
  if (-not (Test-Path -LiteralPath $file)) { throw "missing navigation file: $file" }
  $text = Get-Content -LiteralPath $file -Raw
  if ($text -notmatch 'Không được xóa|Không tự xóa') { throw "missing safety note: $file" }
}
$guide = Get-Content -LiteralPath $files[0] -Raw
foreach ($name in @('analytics', 'website', 'python-automation', 'runtime')) {
  if ($guide -notmatch [regex]::Escape($name)) { throw "root missing from guide: $name" }
}
Write-Output 'navigation-docs test: pass'
```

- [ ] **Step 2: Run the navigation test to verify it fails**

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/maintenance/system-cleanup/tests/test-navigation-docs.ps1
```

Expected: fail on the first missing README/guide.

- [ ] **Step 3: Create the guide and README files**

Each file must contain four short sections: `Dùng để làm gì`, `Thường mở ở đâu`, `Không được xóa`, and `Khi cần hỗ trợ`. The root guide must map the four technical names to `Phần mềm vận hành`, `Website bán hàng`, `Tự động hóa sàn`, and `Dữ liệu chạy tạm`.

Website README changes must preserve all current setup/deploy instructions. Python and runtime README files must explicitly protect `profiles/browser`, queue, lock, heartbeat, current status, and rollback backup.

- [ ] **Step 4: Run the navigation test**

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/maintenance/system-cleanup/tests/test-navigation-docs.ps1
```

Expected: `navigation-docs test: pass`.

- [ ] **Step 5: Commit only repository-owned documentation**

Analytics commit:

```powershell
git add README.md scripts/maintenance/system-cleanup/tests/test-navigation-docs.ps1
git commit -m "docs: add non-code ShopHuyVan navigation"
```

Website commit from `E:\ShopHuyVan\website`:

```powershell
git add README.md
git commit -m "docs: clarify website folder ownership"
```

The root, Python automation, and runtime README files are local operational docs; record their SHA-256 hashes in the Phase A report because those roots are not all Git repositories.

---

### Task 5: Run the real inventory and classify candidates

**Files:**

- Create: `docs/audits/system-cleanup-inventory.md`
- Create runtime output: `E:\ShopHuyVan\runtime\cleanup\system-inventory\inventory-<timestamp>.json`
- Modify: `docs/PROJECT-CURRENT-STATE.md` only by a targeted additive entry; preserve all pre-existing content.

**Interfaces:**

- Consumes: Phase A scanners and current filesystem state.
- Produces: evidence-backed counts and candidate classifications; no mutations to candidate files.

- [ ] **Step 1: Record fresh worktree state and search capability**

```powershell
rg --version
git status --short
git diff --stat
git -C E:\ShopHuyVan\website status --short
```

Expected: `rg` exits `0`; dirty files are copied into the report as outside-scope observations, not staged.

- [ ] **Step 2: Run the structure guard in audit mode**

```powershell
npm run audit:structure
```

Expected: JSON findings may report legacy debt. Save counts and codes; do not fix unrelated findings in this task.

- [ ] **Step 3: Run the read-only inventory**

```powershell
npm run audit:system-inventory
```

Expected: one timestamped JSON file under runtime and one Markdown summary under `docs/audits`; no source/runtime candidate is moved or deleted.

- [ ] **Step 4: Perform targeted caller checks for known candidates**

```powershell
rg -n "product-knowledge-20260707|product-knowledge\.html|product-knowledge\.js" E:\ShopHuyVan\analytics E:\ShopHuyVan\website E:\ShopHuyVan\python-automation -g '!node_modules/**' -g '!.git/**'
rg -n "warehouse-core-map\.md|core-data-map\.md|shop-order-product-core-plan\.md" E:\ShopHuyVan\analytics -g '!node_modules/**' -g '!.git/**'
```

Record every caller. Any caller result above zero keeps the candidate at `KEEP-WRAPPER` or `DEPRECATE`; none becomes `DELETE` in Phase A.

- [ ] **Step 5: Review the report for secret/PII leakage and size**

```powershell
rg -n "password|authorization|cookie|token_value|secret_value|localStorage" docs/audits/system-cleanup-inventory.md
(Get-Item docs/audits/system-cleanup-inventory.md).Length
```

Expected: no secret-value fields; Markdown size below `30720` bytes. Generic path names such as `profiles.local.json` may appear, but no contents or values.

- [ ] **Step 6: Add the current-state entry carefully**

Add a concise entry containing: Phase A read-only status, report paths, counts, no deletion confirmation, dirty worktree note, test results, and the next approval gate for Phase B. If `docs/PROJECT-CURRENT-STATE.md` is dirty outside this task, do not stage the whole file; report the mixed state explicitly.

- [ ] **Step 7: Commit the audit artifacts owned by Phase A**

```powershell
git add docs/audits/system-cleanup-inventory.md
git commit -m "docs: record ShopHuyVan cleanup inventory"
```

Do not add the runtime JSON to Git.

---

### Task 6: Phase A verification gate

**Files:**

- Verify all files created or modified in Tasks 1–5.
- No new production route, Core field, UI, database migration, or deploy file.

**Interfaces:**

- Consumes: completed Phase A deliverables.
- Produces: a verification record suitable for deciding whether Phase B runtime quarantine may begin.

- [ ] **Step 1: Run all targeted tests**

```powershell
npm run test:structure
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/maintenance/system-cleanup/tests/test-inventory-core.ps1
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/maintenance/system-cleanup/tests/test-inventory-report.ps1
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/maintenance/system-cleanup/tests/test-navigation-docs.ps1
```

Expected: four pass markers and zero failures.

- [ ] **Step 2: Run syntax, size, encoding, and diff checks**

```powershell
node --check scripts/checks/project-structure/check-project-structure.mjs
Get-ChildItem scripts\checks\project-structure,scripts\maintenance\system-cleanup -Recurse -File | Where-Object Length -gt 30720
rg -n "Ã|áº|Ä|â€" README.md docs/audits/system-cleanup-inventory.md scripts/checks/project-structure scripts/maintenance/system-cleanup
git diff --check
```

Expected: no source file over `30KB`, no mojibake finding in changed files, and `git diff --check` exits `0`.

- [ ] **Step 3: Confirm protected paths and non-destructive scope**

Compare pre/post metadata for `profiles/browser`, automation lock/status roots, and Git status. The inventory output may read metadata but must not change `Length` or `LastWriteTime`. Confirm there is no `DELETE` status in the Phase A JSON/Markdown.

- [ ] **Step 4: Run ECC Hook Bridge gates**

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File C:\Users\Admin\.codex\scripts\ecc-hook-bridge\run-ecc-mode.ps1 -Mode after-edit -RepoPath E:\ShopHuyVan\analytics -Profile standard
powershell -NoProfile -ExecutionPolicy Bypass -File C:\Users\Admin\.codex\scripts\ecc-hook-bridge\run-ecc-mode.ps1 -Mode before-final -RepoPath E:\ShopHuyVan\analytics -Profile standard
```

Expected: both commands exit `0`; pre-existing console-log findings are reported separately if unchanged.

- [ ] **Step 5: Final Phase A status check**

```powershell
git status --short
git log --oneline -6
git -C E:\ShopHuyVan\website status --short
```

Expected: commits contain only Phase A-owned files; pre-existing dirty files remain present and unchanged. No deploy is required because Phase A adds local tooling/docs only and changes no production runtime.
