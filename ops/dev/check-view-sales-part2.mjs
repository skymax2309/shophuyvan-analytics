import fs from 'fs';

const html = fs.readFileSync('D:/OmiHub/dashboard.html', 'utf8');
const lines = html.split('\n');
console.log(lines.slice(1408, 1550).join('\n'));
