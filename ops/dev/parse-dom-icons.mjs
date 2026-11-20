// ops/dev/parse-dom-icons.mjs
import fs from 'fs';
import path from 'path';

const htmlPath = path.resolve('D:/OmiHub/output/evidence/shipxanh-live-dom.html');
if (!fs.existsSync(htmlPath)) {
  console.error('DOM dump file not found');
  process.exit(1);
}

const html = fs.readFileSync(htmlPath, 'utf-8');

// Match all SVG tags
const svgMatches = [...html.matchAll(/<svg[^>]*>[\s\S]*?<\/svg>/g)].map(m => m[0]);
console.log(`Found ${svgMatches.length} SVGs in live DOM dump`);

// Save unique SVGs
const uniqueSvgs = [...new Set(svgMatches)];
const outPath = path.resolve('D:/OmiHub/output/evidence/shipxanh-live-svgs.json');
fs.writeFileSync(outPath, JSON.stringify(uniqueSvgs, null, 2), 'utf-8');
console.log(`Saved ${uniqueSvgs.length} unique SVGs to ${outPath}`);
