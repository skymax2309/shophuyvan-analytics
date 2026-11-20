import fs from 'fs';

const html = fs.readFileSync('D:/OmiHub/dashboard.html', 'utf8');
const viewMatches = [...html.matchAll(/id="(view-[^"]+)"/g)].map(m => m[1]);

console.log(`Found ${viewMatches.length} views:`);
viewMatches.forEach((v, i) => {
  const start = html.indexOf(`id="${v}"`);
  const end = html.indexOf('</div>', start + 100);
  const snippet = html.slice(start, start + 250).replace(/\s+/g, ' ');
  console.log(`${i + 1}. ${v} -> ${snippet.slice(0, 90)}...`);
});
