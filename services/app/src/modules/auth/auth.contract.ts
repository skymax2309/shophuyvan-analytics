/**
 * Multi-Tenant Auth & Shop Access Contract (Rule 21 / Rule 24)
 * Single authoritative boundary for tenant isolation and shop permissions.
 */

export type TenantRole = 'owner' | 'manager' | 'staff' | 'viewer';

export interface TenantSession {
  readonly userId: string;
  readonly tenantId: string;
  readonly role: TenantRole;
  readonly allowedShopIds: ReadonlyArray<string>;
  readonly issuedAtIso: string;
  readonly expiresAtIso: string;
}

export interface IAuthAccessGuard {
  assertTenantShopAccess(session: TenantSession, shopId: string): void;
}
