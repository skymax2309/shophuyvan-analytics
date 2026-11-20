import fs from 'fs';

const recipes = JSON.parse(fs.readFileSync('D:/ALLINONE-API/docs/API_IMPLEMENTATION_RECIPES_VN_20261022.json', 'utf8'));

console.log('Recipe 1:', JSON.stringify(recipes.recipes[0], null, 2));
console.log('Recipe 2:', JSON.stringify(recipes.recipes[1], null, 2));
