import fs from 'fs';

const html = fs.readFileSync('D:/OmiHub/dashboard.html', 'utf8');
const start = html.indexOf('id="view-organization-members"');
const end = html.indexOf('</main>', start);
console.log(html.slice(start, end));
