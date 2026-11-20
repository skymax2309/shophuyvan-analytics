import fs from 'fs';

const html = fs.readFileSync('D:/OmiHub/dashboard.html', 'utf8');

function summarizeView(vId) {
  const start = html.indexOf(`id="${vId}"`);
  if (start === -1) {
    console.log(`${vId} NOT FOUND`);
    return;
  }
  let end = html.indexOf('id="view-', start + 20);
  if (end === -1) end = html.indexOf('</main>');
  const snippet = html.slice(start, end);
  const rows = [...snippet.matchAll(/<tr>/g)].length;
  const cards = [...snippet.matchAll(/class="[^"]*(?:card|kpi)[^"]*"/g)].length;
  console.log(`${vId}: length=${snippet.length}, table rows=${rows}, cards=${cards}`);
}

['view-stock-warning', 'view-import-orders', 'view-customer-list', 'view-recorder', 'view-organization-members'].forEach(summarizeView);
