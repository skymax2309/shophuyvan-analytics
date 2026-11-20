import fs from 'fs';

const html = fs.readFileSync('D:/OmiHub/dashboard.html', 'utf8');

function printView(vId) {
  const start = html.indexOf(`id="${vId}"`);
  const end = html.indexOf('</div>\n          \n          <!-- ===', start);
  console.log(`=== ${vId} ===`);
  console.log(html.slice(start, start + 1500));
}

printView('view-pos-list');
printView('view-pos-create');
