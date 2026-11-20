import fs from 'fs';

const html = fs.readFileSync('D:/OmiHub/dashboard.html', 'utf8');
const topbarStart = html.indexOf('<header class="top-control-bar"');
const topbarEnd = html.indexOf('</header>');
console.log(html.slice(topbarStart, topbarEnd + 9));
