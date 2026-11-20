import fs from 'fs';

const html = fs.readFileSync('D:/OmiHub/dashboard.html', 'utf8');
const lines = html.split('\n');
const lineIdx = lines.findIndex(l => l.includes('id="view-sales-statistics"'));
console.log('Found at line:', lineIdx + 1);
console.log(lines.slice(lineIdx, lineIdx + 120).join('\n'));
