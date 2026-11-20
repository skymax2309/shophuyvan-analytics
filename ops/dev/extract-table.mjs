// ops/dev/extract-table.mjs
import fs from 'fs';
import path from 'path';

const html = fs.readFileSync(path.resolve('D:/OmiHub/output/evidence/shipxanh-live-dom.html'), 'utf-8');

const tableRows = [...html.matchAll(/<tr[^>]*class="ant-table-row[^"]*"[^>]*>([\s\S]*?)<\/tr>/g)]
  .map(m => m[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());

console.log('Total table rows:', tableRows.length);
tableRows.forEach((r, i) => {
  console.log(`[Row ${i + 1}] ${r}`);
});
