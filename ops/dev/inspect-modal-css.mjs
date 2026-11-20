import fs from 'fs';

const html = fs.readFileSync('D:/OmiHub/dashboard.html', 'utf8');

const regex = /\.modal-backdrop[^{]*\{[^}]+\}/gs;
const matches = [...html.matchAll(regex)].map(m => m[0]);
console.log('modal-backdrop matches:');
matches.forEach(m => console.log(m));

const fnOpen = html.indexOf('function openModal');
console.log(html.slice(fnOpen, fnOpen + 500));
