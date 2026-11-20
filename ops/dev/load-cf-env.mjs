import fs from 'fs';
import path from 'path';

/**
 * Helper canonical để load thông tin xác thực Cloudflare từ profilesomihub.local.json
 * Dùng cho các build script, test script, migration script trong OmiHub
 */
export function getCloudflareProfile() {
  const profilePath = path.resolve(process.cwd(), 'profilesomihub.local.json');
  if (!fs.existsSync(profilePath)) {
    throw new Error(`Profile file not found at ${profilePath}`);
  }
  const data = JSON.parse(fs.readFileSync(profilePath, 'utf8'));
  const cf = data.omihub;
  if (!cf) {
    throw new Error(`Section 'omihub' missing in ${profilePath}`);
  }
  return {
    accountId: cf.cf_account_id,
    apiToken: cf.cf_api_token,
    d1DatabaseName: cf.d1_db_name,
    d1DatabaseId: cf.d1_database_id,
    r2BucketName: cf.r2_bucket_name,
    projectPath: cf.project_path,
    gitName: cf.git_name,
    gitEmail: cf.git_email,
    sshKey: cf.ssh_key
  };
}
