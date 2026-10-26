import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve, dirname } from 'node:path';

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const checks = [
  {
    id: 'frontend-provider-enumeration',
    file: 'apps/fe/js/admin/shops/shop-management-core.js',
    pattern: /const\s+platforms\s*=\s*\[\s*['"]shopee['"]\s*,\s*['"]tiktok['"]\s*,\s*['"]lazada['"]\s*\]/,
    description: 'Danh sách provider của quản lý shop bị cố định trong frontend.'
  },
  {
    id: 'core-shop-default-platform',
    file: 'apps/worker-api/src/core/shared-data/shop-core-data.js',
    pattern: /options\.platform\s*\|\|\s*['"]shopee['"]/,
    description: 'Core shop mặc định sang một provider khi không truyền phạm vi.'
  },
  {
    id: 'route-shop-default-platform',
    file: 'apps/worker-api/src/routes/core-data/index.js',
    sectionStart: "if (url.pathname === '/api/core/shops') {",
    sectionEnd: 'const shopSummaryMatch',
    pattern: /url\.searchParams\.get\(['"]platform['"]\)\s*\|\|\s*['"]shopee['"]/,
    description: 'API danh sách shop mặc định sang một provider.'
  },
  {
    id: 'marketplace-provider-sql-enumeration',
    file: 'apps/worker-api/src/core/marketplace/shop-capability-core.js',
    pattern: /WHERE LOWER\(COALESCE\(platform, ''\)\) IN \('shopee', 'lazada', 'tiktok'\)/,
    description: 'SQL chỉ nhận provider từ danh sách cố định.'
  },
  {
    id: 'bulk-price-provider-enumeration',
    file: 'apps/fe/js/admin/shops/shop-management-bulk-price.js',
    pattern: /\['shopee', 'tiktok', 'lazada'\]/,
    description: 'Bộ chọn provider của sửa giá hàng loạt bị viết cứng.'
  },
  {
    id: 'website-publication-api-hardcoded-source',
    file: 'apps/fe/js/admin/website-publication/api.js',
    pattern: /chihuy1984/i,
    description: 'Nguồn website bị khóa vào một tên tài khoản bán hàng.',
  },
  {
    id: 'website-publication-drawer-hardcoded-source',
    file: 'apps/fe/js/admin/website-publication/drawer.js',
    pattern: /chihuy1984/i,
    description: 'Nguồn website bị khóa vào một tên tài khoản bán hàng.',
  },
  {
    id: 'website-publication-route-hardcoded-source',
    file: 'apps/worker-api/src/routes/site/website-publication.js',
    pattern: /chihuy1984/i,
    description: 'Nguồn website bị khóa vào một tên tài khoản bán hàng.',
  },
  {
    id: 'website-publication-read-hardcoded-source',
    file: 'apps/worker-api/src/core/products/website-publication/read-model.js',
    pattern: /chihuy1984/i,
    description: 'Nguồn website bị khóa vào một tên tài khoản bán hàng.',
  },
  {
    id: 'website-publication-public-hardcoded-source',
    file: 'apps/worker-api/src/core/products/website-publication/public-read-model.js',
    pattern: /chihuy1984/i,
    description: 'Nguồn website bị khóa vào một tên tài khoản bán hàng.',
  },
  {
    id: 'website-publication-link-hardcoded-source',
    file: 'apps/worker-api/src/core/products/website-publication/profile-mutation-core.js',
    pattern: /chihuy1984/i,
    description: 'Nguồn website bị khóa vào một tên tài khoản bán hàng.',
  },
  {
    id: 'website-pinned-shop-source',
    file: 'apps/worker-api/src/core/products/website-publication/root-core.js',
    pattern: /(?:LOWER\(COALESCE\(shop,\s*['"]['"]\)\)\s*=|options\.shop\s*\|\|)\s*['"]chihuy1984['"]/,
    description: 'Website có logic ưu tiên/mặc định tên một shop cụ thể.'
  },
  {
    id: 'website-pinned-merge-source',
    file: 'apps/worker-api/src/core/products/website-publication/root-merge-core.js',
    pattern: /source\.shop\)\.toLowerCase\(\)\s*!==\s*['"]chihuy1984['"]/,
    description: 'Gộp sản phẩm website phụ thuộc tên một shop cụ thể.'
  }
];

let count = 0;
for (const check of checks) {
  const contents = readFileSync(resolve(projectRoot, check.file), 'utf8');
  const start = check.sectionStart ? contents.indexOf(check.sectionStart) : 0;
  const end = check.sectionEnd ? contents.indexOf(check.sectionEnd, start + 1) : contents.length;
  if (start < 0 || end < 0 || end <= start) throw new Error(`Không tìm thấy phạm vi kiểm tra: ${check.id}`);
  const violated = check.pattern.test(contents.slice(start, end));
  if (violated) count++;
  process.stdout.write(`${violated ? 'FAIL' : 'PASS'} | ${check.id} | ${check.file} | ${check.description}\n`);
}
process.stdout.write(`NO_HARDCODE_GATE: ${count === 0 ? 'PASS' : 'BLOCKED'}; detected=${count}; checked=${checks.length}\n`);
if (count) process.exitCode = 1;