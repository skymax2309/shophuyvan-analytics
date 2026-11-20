import fs from 'fs';

const html = fs.readFileSync('D:/OmiHub/dashboard.html', 'utf8');

const regex = /\.canvas-stage[^{]*\{[^}]+\}/gs;
const matches = [...html.matchAll(regex)].map(m => m[0]);
console.log('canvas-stage matches:');
matches.forEach(m => console.log(m));

const rootRegex = /\.app-root[^{]*\{[^}]+\}/gs;
const rootMatches = [...html.matchAll(rootRegex)].map(m => m[0]);
console.log('\napp-root matches:');
rootMatches.forEach(m => console.log(m));
