import fs from 'fs';

const html = fs.readFileSync('D:/OmiHub/dashboard.html', 'utf8');
const sidebarStart = html.indexOf('<aside class="sidebar"');
const sidebarEnd = html.indexOf('</aside>');
console.log('Sidebar HTML snippet:');
console.log(html.slice(sidebarStart, sidebarStart + 2500));
