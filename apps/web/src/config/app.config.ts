/**
 * Web Frontend Configuration (Core Anti-Hardcode)
 * Centralizes API endpoints, pagination defaults, and brand asset references.
 */

export interface WebAppConfig {
  readonly appName: string;
  readonly sloganVi: string;
  readonly apiBaseUrl: string;
  readonly defaultPageSize: number;
  readonly pollingIntervalMs: number;
  readonly brandAssets: {
    readonly logoLightPath: string;
    readonly logoDarkPath: string;
    readonly iconPath: string;
  };
}

export function createWebAppConfig(env: Record<string, string | undefined>): WebAppConfig {
  const apiBaseUrl = (env.NEXT_PUBLIC_OMIHUB_API_BASE_URL ?? env.VITE_OMIHUB_API_BASE_URL ?? '').trim();
  if (!apiBaseUrl) {
    throw new Error('MISSING_WEB_API_BASE_URL: Configure NEXT_PUBLIC_OMIHUB_API_BASE_URL or VITE_OMIHUB_API_BASE_URL.');
  }

  return {
    appName: 'OmiHub',
    sloganVi: 'MỘT ĐIỂM CHẠM, VẠN ĐƠN HÀNG',
    apiBaseUrl,
    defaultPageSize: 25,
    pollingIntervalMs: 30000,
    brandAssets: {
      logoLightPath: '/assets/branding/omihub-logo.svg',
      logoDarkPath: '/assets/branding/omihub-logo-dark.svg',
      iconPath: '/assets/branding/omihub-icon.svg',
    },
  };
}

export function buildApiUrl(baseUrl: string, pathname: string, query?: Record<string, string | number | undefined>): string {
  const url = new URL(pathname, baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`);
  if (query) {
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined && value !== null && String(value) !== '') {
        url.searchParams.set(key, String(value));
      }
    }
  }
  return url.toString();
}
