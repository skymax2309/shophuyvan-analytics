import fs from 'fs';

const html = fs.readFileSync('D:/OmiHub/dashboard.html', 'utf8');

// Find all occurrences of shipxanh (case insensitive)
const shipxanhMatches = [...html.matchAll(/shipxanh/gi)];
console.log(`=== MENTIONS OF "SHIPXANH": ${shipxanhMatches.length} ===`);

// Inspect each view
const viewMatches = [...html.matchAll(/id="(view-[^"]+)"/g)].map(m => m[1]);

console.log(`\n=== INSPECTION OF ${viewMatches.length} VIEWS ===`);
viewMatches.forEach((vId, idx) => {
  const start = html.indexOf(`id="${vId}"`);
  // find next view or end of main-content
  let nextStart = html.length;
  for (let j = idx + 1; j < viewMatches.length; j++) {
    const nextPos = html.indexOf(`id="${viewMatches[j]}"`);
    if (nextPos !== -1 && nextPos > start) {
      nextStart = nextPos;
      break;
    }
  }
  const viewHtml = html.slice(start, nextStart);
  const titleMatch = viewHtml.match(/class="(?:page-title|breakdown-section-title)"[^>]*>([^<]+)</);
  const title = titleMatch ? titleMatch[1].trim() : 'No Title';
  const buttonMatches = [...viewHtml.matchAll(/<button[^>]*>([^<]+)</g)].map(b => b[1].trim());
  const tableMatches = [...viewHtml.matchAll(/<table/g)];
  const inputMatches = [...viewHtml.matchAll(/<input/g)];
  const sxCount = [...viewHtml.matchAll(/shipxanh/gi)].length;

  console.log(`[${idx + 1}] ${vId}`);
  console.log(`    Title: ${title}`);
  console.log(`    Buttons (${buttonMatches.length}): ${buttonMatches.slice(0, 5).join(' | ')}${buttonMatches.length > 5 ? '...' : ''}`);
  console.log(`    Tables: ${tableMatches.length}, Inputs: ${inputMatches.length}, Size: ${viewHtml.length} chars, ShipXanh mentions: ${sxCount}`);
});
