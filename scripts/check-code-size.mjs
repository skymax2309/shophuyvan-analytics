import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MAX_SOURCE_FILE_BYTES, WARN_SOURCE_FILE_BYTES, MAX_SOURCE_FILE_KB, WARN_SOURCE_FILE_KB, formatSourceFileSizeKB } from './source-file-size-policy.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LIMIT_BYTES = MAX_SOURCE_FILE_BYTES;
const WARN_BYTES = WARN_SOURCE_FILE_BYTES;
const CODE_EXTENSIONS = new Set(['.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.css', '.html', '.py', '.ps1', '.md']);
const SKIP_DIRS = new Set([
  '.git',
  '.wrangler',
  'graphify-out',
  'archive',
  'handoff',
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

function toDisplayPath(filePath) {
  return path.relative(ROOT, filePath).replace(/\\/g, '/');
}

function shouldSkipFile(filePath) {
  const displayPath = toDisplayPath(filePath);
  const baseName = path.basename(filePath).toLowerCase();
  if (displayPath.includes('/vendor/')) return true;
  if (baseName.includes('.min.')) return true;
  return false;
}

function shouldSkipDir(name) {
  return SKIP_DIRS.has(name) || name.startsWith('.wrangler') || name.startsWith('.codex-chrome-');
}

function collectFiles(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!shouldSkipDir(entry.name)) collectFiles(path.join(dir, entry.name), out);
      continue;
    }
    if (!entry.isFile()) continue;
    const ext = path.extname(entry.name).toLowerCase();
    const filePath = path.join(dir, entry.name);
    if (CODE_EXTENSIONS.has(ext) && !shouldSkipFile(filePath)) out.push(filePath);
  }
  return out;
}

const files = collectFiles(ROOT);
const oversized = files
  .map(file => ({ file, size: fs.statSync(file).size }))
  .filter(row => row.size > LIMIT_BYTES)
  .sort((a, b) => b.size - a.size);

const warnings = files
  .map(file => ({ file, size: fs.statSync(file).size }))
  .filter(row => row.size >= WARN_BYTES && row.size <= LIMIT_BYTES)
  .sort((a, b) => b.size - a.size);

if (!oversized.length) {
  if (warnings.length) {
    process.stderr.write(`WARN: first-party source/canonical files at or over ${WARN_SOURCE_FILE_KB}KB should be reviewed before reaching ${MAX_SOURCE_FILE_KB}KB:\n`);
    for (const row of warnings) {
      process.stderr.write(`- ${toDisplayPath(row.file)} ${formatSourceFileSizeKB(row.size)}\n`);
    }
  }
  process.stdout.write(`OK: no first-party source/canonical file exceeds ${MAX_SOURCE_FILE_KB}KB (source-file-size-policy.json).\n`);
  process.exit(0);
}

process.stderr.write(`FAIL: first-party source/canonical files over ${MAX_SOURCE_FILE_KB}KB (source-file-size-policy.json):\n`);
for (const row of oversized) {
  process.stderr.write(`- ${toDisplayPath(row.file)} ${(row.size / 1024).toFixed(1)}KB\n`);
}
process.exit(1);
