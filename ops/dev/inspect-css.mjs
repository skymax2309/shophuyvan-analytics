import fs from 'fs';

const html = fs.readFileSync('D:/OmiHub/dashboard.html', 'utf8');
const styleStart = html.indexOf('<style>');
const styleEnd = html.indexOf('</style>');
const styleContent = html.slice(styleStart + 7, styleEnd);
console.log('Style content total length:', styleContent.length);

// Print the root CSS variables and main component styles
const rootMatch = styleContent.match(/:root\s*\{[^}]+\}/s);
if (rootMatch) {
  console.log('CSS Variables:\n', rootMatch[0]);
}
