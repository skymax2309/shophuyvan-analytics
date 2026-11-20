import fs from 'fs';

const text = fs.readFileSync('D:/OmiHub/docs/specifications/SHIPXANH_OMIHUB_FULL_FEATURE_SPECIFICATION.md', 'utf8');
const lines = text.split('\n');
lines.forEach((l, idx) => {
  if (/shipxanh/i.test(l)) {
    console.log(`Line ${idx + 1}: ${l}`);
  }
});
