import fs from 'fs';

const html = fs.readFileSync('D:/OmiHub/dashboard.html', 'utf8');

const mainStart = html.indexOf('<main');
const mainEnd = html.indexOf('</main>');
const posIdx = html.indexOf('id="view-pos-list"');

console.log('mainStart:', mainStart);
console.log('mainEnd:', mainEnd);
console.log('posIdx:', posIdx);
console.log('Is posIdx inside main?:', posIdx > mainStart && posIdx < mainEnd);
