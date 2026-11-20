import fs from 'fs';

const html = fs.readFileSync('D:/OmiHub/dashboard.html', 'utf8');

const switchMatch = html.indexOf('function switchMainView');
if (switchMatch !== -1) {
  console.log('=== switchMainView ===');
  console.log(html.slice(switchMatch, switchMatch + 800));
}

const toastMatch = html.indexOf('function showToast');
if (toastMatch !== -1) {
  console.log('=== showToast ===');
  console.log(html.slice(toastMatch, toastMatch + 800));
}
