import fs from 'fs';

const html = fs.readFileSync('D:/OmiHub/dashboard.html', 'utf8');
const start = html.indexOf('id="view-auto-bot"');
const end = html.indexOf('<!-- ============================================================', start + 10);
console.log(html.slice(start, end));
