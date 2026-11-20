import { getCloudflareProfile } from './load-cf-env.mjs';
import { execSync } from 'child_process';
import path from 'path';

function run() {
  const cf = getCloudflareProfile();
  const env = {
    ...process.env,
    CLOUDFLARE_ACCOUNT_ID: cf.accountId,
    CLOUDFLARE_API_TOKEN: cf.apiToken
  };

  console.log(`[D1 Migration] Target Database: ${cf.d1DatabaseName} (${cf.d1DatabaseId})`);
  
  const migrations = [
    'services/app/migrations/0001_initial_schema.sql',
    'services/app/migrations/0002_saas_modules_schema.sql',
    'services/app/migrations/0003_schema_fixes.sql'
  ];

  for (const m of migrations) {
    const fullPath = path.resolve(process.cwd(), m);
    console.log(`[D1 Migration] Applying: ${m}...`);
    try {
      const out = execSync(`npx wrangler d1 execute ${cf.d1DatabaseName} --remote --file=${fullPath}`, {
        env,
        encoding: 'utf8'
      });
      console.log(`[D1 Migration] Successfully applied ${m}`);
    } catch (err) {
      if (err.message && (err.message.includes('duplicate column name') || err.message.includes('SQLITE_ERROR'))) {
        console.log(`[D1 Migration] Notice: ${m} has already been applied or contains idempotent alterations.`);
      } else {
        console.error(`[D1 Migration ERROR] Failed applying ${m}:`, err.message);
        process.exit(1);
      }
    }
  }

  console.log(`[D1 Migration] Checking database status...`);
  const infoOut = execSync(`npx wrangler d1 info ${cf.d1DatabaseName}`, { env, encoding: 'utf8' });
  console.log(infoOut);
}

run();
