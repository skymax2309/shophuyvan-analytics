import fs from 'fs';

const html = fs.readFileSync('D:/OmiHub/dashboard.html', 'utf8');

['id="view-pos-list"', 'id="view-stock-warning"', 'id="view-import-orders"', 'id="view-customer-list"'].forEach(target => {
  const idx = html.indexOf(target);
  console.log(`\n=== 60 chars before ${target} ===`);
  console.log(JSON.stringify(html.slice(idx - 60, idx + target.length)));
});
