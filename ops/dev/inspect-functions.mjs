import fs from 'fs';

const html = fs.readFileSync('D:/OmiHub/dashboard.html', 'utf8');

const fnStart = html.indexOf('function setDeviceMode');
const fnEnd = html.indexOf('function switchMainView', fnStart);
console.log('=== setDeviceMode snippet ===');
console.log(html.slice(fnStart, fnEnd));
