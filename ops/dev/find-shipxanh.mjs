import fs from 'fs';

const html = fs.readFileSync('D:/OmiHub/dashboard.html', 'utf8');
const lines = html.split('\n');

lines.forEach((line, idx) => {
  if (/shipxanh/i.test(line)) {
    console.log(`Line ${idx + 1}: ${line.trim()}`);
  }
});
