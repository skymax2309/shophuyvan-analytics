import fs from 'fs';

const html = fs.readFileSync('D:/OmiHub/dashboard.html', 'utf8');

const billsIdx = html.indexOf('id="view-delivery-bills"');
const posCreateIdx = html.indexOf('id="view-pos-create"');

console.log('billsIdx:', billsIdx);
console.log('posCreateIdx:', posCreateIdx);
console.log('Content between bills and pos-create:');
console.log(html.slice(billsIdx, posCreateIdx + 50));
