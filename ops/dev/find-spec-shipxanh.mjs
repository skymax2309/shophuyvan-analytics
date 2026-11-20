import fs from 'fs';
import path from 'path';

const dir = 'D:/OmiHub/docs/specifications';
const files = fs.readdirSync(dir);

files.forEach(f => {
  const p = path.join(dir, f);
  const text = fs.readFileSync(p, 'utf8');
  const matches = [...text.matchAll(/shipxanh/gi)];
  console.log(`${f}: ${matches.length} occurrences of "shipxanh"`);
});
