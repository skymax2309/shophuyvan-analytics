import fs from 'fs';

const html = fs.readFileSync('D:/OmiHub/dashboard.html', 'utf8');
const start = html.indexOf('id="view-auto-bot"');
const end = html.indexOf('</div>\n          \n          <!-- ===', start);
console.log(html.slice(start, start + 2000));
