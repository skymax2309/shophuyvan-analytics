import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MAX_SOURCE_FILE_BYTES, WARN_SOURCE_FILE_BYTES, MAX_SOURCE_FILE_KB, WARN_SOURCE_FILE_KB, formatSourceFileSizeKB } from './source-file-size-policy.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RUNTIME_ROOT = process.env.SHOPHUYVAN_RUNTIME_DIR || 'E:\\ShopHuyVan\\runtime';
const OUT_DIR = path.join(RUNTIME_ROOT, 'debug-payloads', 'project-tree');
const OUT_FILE = path.join(OUT_DIR, `project-tree-kb-${new Date().toISOString().slice(0, 10)}.txt`);
const WARN_BYTES = WARN_SOURCE_FILE_BYTES;
const LIMIT_BYTES = MAX_SOURCE_FILE_BYTES;
const SKIP_DIRS = new Set([
  '.git',
  '.wrangler',
  'graphify-out',
  'node_modules',
  '__pycache__',
  '.pytest_cache',
  '.browser-profiles',
  'profiles',
  'browser',
  'tmp',
  'cache',
  'logs',
  'runtime',
  'runtime_jobs',
  'desktop_archive',
  'artifacts',
  'auto',
  'auto OMS Python',
  'shophuyvan-runtime',
  'shophuyvan-python-automation'
]);

function shouldSkipDir(name) {
  return SKIP_DIRS.has(name) || name.startsWith('.wrangler') || name.startsWith('.codex-chrome-');
}

function sizeLabel(filePath) {
  const size = fs.statSync(filePath).size;
  const kb = formatSourceFileSizeKB(size);
  if (size > LIMIT_BYTES) return `${kb} - Vượt ngưỡng ${MAX_SOURCE_FILE_KB}KB`;
  if (size >= WARN_BYTES) return `${kb} - Cảnh báo ${WARN_SOURCE_FILE_KB}KB`;
  return kb;
}

function groupLabel(relPath) {
  const normalized = relPath.replace(/\\/g, '/');
  if (normalized.startsWith('apps/worker-api/src/core/')) return 'Core';
  if (normalized.startsWith('apps/worker-api/src/routes/')) return 'Backend route/tính năng';
  if (normalized.startsWith('apps/worker-api/src/platforms/')) return 'Backend theo sàn';
  if (normalized.startsWith('apps/fe/js/dashboard/')) return 'Frontend dashboard/tính năng';
  if (normalized.startsWith('apps/fe/js/admin/shops/')) return 'Frontend shop/API';
  if (normalized.startsWith('apps/fe/js/admin/variations/')) return 'Frontend SKU đa sàn';
  if (normalized.startsWith('apps/fe/js/admin/sku')) return 'Frontend sản phẩm kho';
  if (normalized.startsWith('apps/fe/css/sku/')) return 'CSS sản phẩm kho';
  if (normalized.startsWith('apps/worker-api/src/shared/')) return 'Backend shared';
  if (normalized.startsWith('apps/fe/js/shared/')) return 'Frontend shared';
  return 'Khác';
}

function walk(dir, prefix = '', lines = []) {
  const entries = fs.readdirSync(dir, { withFileTypes: true })
    .filter(entry => !(entry.isDirectory() && shouldSkipDir(entry.name)))
    .sort((a, b) => Number(a.isFile()) - Number(b.isFile()) || a.name.localeCompare(b.name));

  entries.forEach((entry, index) => {
    const isLast = index === entries.length - 1;
    const pointer = isLast ? '`-- ' : '|-- ';
    const nextPrefix = prefix + (isLast ? '    ' : '|   ');
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      lines.push(`${prefix}${pointer}${entry.name}/`);
      walk(fullPath, nextPrefix, lines);
    } else if (entry.isFile()) {
      const rel = path.relative(ROOT, fullPath);
      lines.push(`${prefix}${pointer}${entry.name} (${sizeLabel(fullPath)}) [${groupLabel(rel)}]`);
    }
  });
  return lines;
}

fs.mkdirSync(OUT_DIR, { recursive: true });
const lines = [
  `ShopHuyVan source tree - ${new Date().toISOString()}`,
  'Ghi chú: bỏ qua .git, node_modules, .wrangler, profile/cache/log/runtime/artifacts để cây tập trung vào source vận hành.',
  '.',
  ...walk(ROOT)
];
fs.writeFileSync(OUT_FILE, lines.join('\n'), 'utf8');
process.stdout.write(`${OUT_FILE}\n`);
