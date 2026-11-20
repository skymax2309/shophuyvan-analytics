import fs from 'fs';

const html = fs.readFileSync('D:/OmiHub/dashboard.html', 'utf8');

['view-pos-list', 'view-stock-warning', 'view-import-orders', 'view-customer-list'].forEach(id => {
  const idx = html.indexOf(id);
  console.log(`\n=== ${id} at index ${idx} ===`);
  if (idx !== -1) {
    console.log(html.slice(idx - 40, idx + 80));
  }
});
