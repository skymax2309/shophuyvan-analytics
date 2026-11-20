import fs from 'fs';

const recipes = JSON.parse(fs.readFileSync('D:/ALLINONE-API/docs/API_IMPLEMENTATION_RECIPES_VN_20261022.json', 'utf8'));

console.log('Total recipes:', recipes.recipes?.length || Object.keys(recipes).length);
if (Array.isArray(recipes.recipes)) {
  recipes.recipes.forEach((r, idx) => {
    console.log(`[${idx + 1}] Platform: ${r.platform || r.channel} | Type: ${r.category || r.domain} | Method: ${r.method || r.name} | Path: ${r.path || r.endpoint}`);
  });
} else {
  console.log(JSON.stringify(recipes, null, 2).slice(0, 1500));
}
