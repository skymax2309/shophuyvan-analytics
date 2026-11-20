import fs from 'fs';

const html = fs.readFileSync('D:/OmiHub/dashboard.html', 'utf8');
const lines = html.split('\n');
const idx = lines.findIndex(l => l.includes('id="btn-mode-desktop"'));
console.log(lines.slice(Math.max(0, idx - 15), idx + 25).join('\n'));
