import path from "node:path";

export const REPO_ROOT = path.resolve(import.meta.dirname, "..", "..", "..");
export const RUNTIME_ROOT = process.env.SHOPHUYVAN_RUNTIME_DIR || "E:/ShopHuyVan/runtime";

export function manualCdpOutputDir(...parts) {
  return path.join(RUNTIME_ROOT, "verification", "manual-cdp", ...parts);
}
