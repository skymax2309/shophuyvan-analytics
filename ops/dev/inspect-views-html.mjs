import fs from 'fs';

const html = fs.readFileSync('D:/OmiHub/dashboard.html', 'utf8');

const viewsToCheck = [
  'view-order-return',
  'view-print-tasks',
  'view-pick-list',
  'view-delivery-bills',
  'view-pos-list',
  'view-pos-create',
  'view-stock-warning',
  'view-import-orders',
  'view-customer-list',
  'view-recorder'
];

viewsToCheck.forEach(vId => {
  const start = html.indexOf(`id="${vId}"`);
  if (start === -1) return;
  const snippet = html.slice(start, start + 1200);
  console.log(`\n=================== ${vId} ===================`);
  console.log(snippet);
});
