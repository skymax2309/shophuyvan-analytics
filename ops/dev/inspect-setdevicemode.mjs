import fs from 'fs';

const html = fs.readFileSync('D:/OmiHub/dashboard.html', 'utf8');
const fnStart = html.indexOf('function setDeviceMode');
console.log(html.slice(fnStart, fnStart + 1000));
