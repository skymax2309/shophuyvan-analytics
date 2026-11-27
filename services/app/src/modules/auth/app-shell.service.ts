/**
 * OmiHub Authenticated Dashboard Shell & Server-Side RBAC Navigation Service (R39 Slice B)
 * Enforces view and navigation visibility on the server before returning protected HTML markup.
 * Unauthenticated or unauthorized callers receive 401/filtered shells without admin panels.
 */
import type { StaffJwtClaims, StaffRole } from './staff-auth.service.ts';
import {
  SHELL_BETWEEN_NAV_AND_VIEWS,
  SHELL_BETWEEN_QUICK_ACTIONS_AND_NAV,
  SHELL_NAV_ENTRIES,
  SHELL_QUICK_ACTION_ITEMS,
  SHELL_TOP_BEFORE_QUICK_ACTIONS,
  SHELL_VIEW_PANELS_PART1,
  type ShellNavEntry,
} from './shell/dashboard-shell-part1.ts';
import {
  SHELL_BETWEEN_VIEWS_AND_MOBILE_TABS,
  SHELL_DRAWER_PREFIX,
  SHELL_FOOTER_AND_MODALS,
  SHELL_MOBILE_DRAWER_ITEMS,
  SHELL_MOBILE_TABS,
  SHELL_VIEW_PANELS_PART2,
} from './shell/dashboard-shell-part2.ts';

export const ALL_DASHBOARD_VIEWS: ReadonlyArray<string> = [
  'view-sales-statistics',
  'view-order-list',
  'view-order-return',
  'view-print-tasks',
  'view-pick-list',
  'view-delivery-bills',
  'view-pos-list',
  'view-pos-create',
  'view-omnichannel-chat',
  'view-scan-packing',
  'view-auto-bot',
  'view-shop-list',
  'view-copy-products',
  'view-product-list',
  'view-stock-warning',
  'view-import-orders',
  'view-customer-list',
  'view-recorder',
  'view-organization-members',
];

export interface RoleNavigationPolicy {
  readonly role: StaffRole;
  readonly defaultView: string;
  readonly allowedViews: ReadonlyArray<string>;
}

const ROLE_VIEW_POLICY: Record<StaffRole, { readonly defaultView: string; readonly allowedViews: ReadonlyArray<string> }> = {
  ADMIN: {
    defaultView: 'view-sales-statistics',
    allowedViews: ALL_DASHBOARD_VIEWS,
  },
  WAREHOUSE_LEAD: {
    defaultView: 'view-order-list',
    allowedViews: [
      'view-sales-statistics',
      'view-order-list',
      'view-order-return',
      'view-print-tasks',
      'view-pick-list',
      'view-delivery-bills',
      'view-scan-packing',
      'view-product-list',
      'view-stock-warning',
      'view-import-orders',
      'view-recorder',
    ],
  },
  PACKER: {
    defaultView: 'view-order-list',
    allowedViews: [
      'view-order-list',
      'view-print-tasks',
      'view-pick-list',
      'view-delivery-bills',
      'view-scan-packing',
      'view-product-list',
      'view-recorder',
    ],
  },
  SHIPPER: {
    defaultView: 'view-order-list',
    allowedViews: [
      'view-order-list',
      'view-order-return',
      'view-delivery-bills',
    ],
  },
  CSKH: {
    defaultView: 'view-omnichannel-chat',
    allowedViews: [
      'view-order-list',
      'view-order-return',
      'view-omnichannel-chat',
      'view-customer-list',
    ],
  },
  CASHIER: {
    defaultView: 'view-pos-create',
    allowedViews: [
      'view-pos-list',
      'view-pos-create',
      'view-order-list',
    ],
  },
  OPERATOR: {
    defaultView: 'view-sales-statistics',
    allowedViews: [
      'view-sales-statistics',
      'view-order-list',
      'view-order-return',
      'view-print-tasks',
      'view-pick-list',
      'view-delivery-bills',
      'view-omnichannel-chat',
      'view-scan-packing',
      'view-shop-list',
      'view-product-list',
      'view-stock-warning',
      'view-import-orders',
      'view-customer-list',
      'view-recorder',
    ],
  },
};

export function isKnownStaffRole(role: string): role is StaffRole {
  return Object.prototype.hasOwnProperty.call(ROLE_VIEW_POLICY, role);
}

export function getNavigationPolicyForRole(role: StaffRole): RoleNavigationPolicy {
  if (!isKnownStaffRole(role)) {
    return {
      role: 'UNKNOWN' as StaffRole,
      defaultView: '',
      allowedViews: [],
    };
  }
  const entry = ROLE_VIEW_POLICY[role];
  return {
    role,
    defaultView: entry.defaultView,
    allowedViews: entry.allowedViews,
  };
}

function renderFilteredNav(entries: ReadonlyArray<ShellNavEntry>, allowed: ReadonlySet<string>): string {
  const chunks: string[] = [];
  for (const entry of entries) {
    if (entry.type === 'single') {
      if (entry.viewId === null || allowed.has(entry.viewId)) {
        chunks.push(entry.html);
      }
    } else {
      const keptItems = entry.items.filter((sub) => sub.viewId === null || allowed.has(sub.viewId));
      if (keptItems.length > 0) {
        chunks.push(entry.headerHtml + keptItems.map((i) => i.html).join('\n') + entry.footerHtml);
      }
    }
  }
  return chunks.join('\n\n');
}

function renderFilteredModals(allowed: ReadonlySet<string>): string {
  if (allowed.has('view-shop-list')) {
    return SHELL_FOOTER_AND_MODALS;
  }
  const shopModalStart = SHELL_FOOTER_AND_MODALS.indexOf('<div class="modal-backdrop" id="modal-connect-shop">');
  const selectorModalStart = SHELL_FOOTER_AND_MODALS.indexOf('<!-- MODAL: DATE PICKER -->');
  if (shopModalStart >= 0 && selectorModalStart > shopModalStart) {
    return SHELL_FOOTER_AND_MODALS.slice(0, shopModalStart) + SHELL_FOOTER_AND_MODALS.slice(selectorModalStart);
  }
  return SHELL_FOOTER_AND_MODALS;
}

export interface AuthenticatedAppShellFeatures {
  readonly ownerSetupEnabled: boolean;
  readonly monthlyArchiveEnabled: boolean;
}

export interface AuthenticatedAppShellPayload {
  readonly user: {
    readonly id: string;
    readonly email: string;
    readonly fullName: string;
    readonly role: StaffRole;
    readonly allowedShopIds: ReadonlyArray<string>;
  };
  readonly navigation: RoleNavigationPolicy;
  readonly features: AuthenticatedAppShellFeatures;
  readonly shellVersion: string;
  readonly shellHtml: string;
}

export function buildAuthenticatedAppShell(
  claims: StaffJwtClaims,
  features?: Partial<AuthenticatedAppShellFeatures>
): AuthenticatedAppShellPayload {
  const navigation = getNavigationPolicyForRole(claims.role);
  const allowed = new Set<string>(navigation.allowedViews);

  const quickActionsHtml = SHELL_QUICK_ACTION_ITEMS
    .filter((item) => item.viewId === null || allowed.has(item.viewId))
    .map((item) => item.html)
    .join('\n');

  const navHtml = renderFilteredNav(SHELL_NAV_ENTRIES, allowed);

  const viewsHtml = [...SHELL_VIEW_PANELS_PART1, ...SHELL_VIEW_PANELS_PART2]
    .filter((panel) => allowed.has(panel.viewId))
    .map((panel) => panel.html)
    .join('\n\n          ');

  const mobileTabsHtml = SHELL_MOBILE_TABS
    .filter((tab) => tab.viewId === null || allowed.has(tab.viewId))
    .map((tab) => tab.html)
    .join('\n');

  const drawerHtml = SHELL_MOBILE_DRAWER_ITEMS
    .filter((item) => item.viewId === null || allowed.has(item.viewId))
    .map((item) => item.html)
    .join('\n');

  const footerAndModalsHtml = renderFilteredModals(allowed);

  const shellHtml = [
    SHELL_TOP_BEFORE_QUICK_ACTIONS,
    quickActionsHtml,
    SHELL_BETWEEN_QUICK_ACTIONS_AND_NAV,
    navHtml,
    SHELL_BETWEEN_NAV_AND_VIEWS,
    '          ' + viewsHtml,
    SHELL_BETWEEN_VIEWS_AND_MOBILE_TABS,
    '      <!-- MOBILE BOTTOM TABS -->\n      <nav class="mobile-bottom-tabs">\n',
    mobileTabsHtml,
    '\n      </nav>\n',
    SHELL_DRAWER_PREFIX,
    drawerHtml,
    footerAndModalsHtml,
  ].join('');

  return {
    user: {
      id: claims.sub,
      email: claims.email,
      fullName: claims.fullName,
      role: navigation.role,
      allowedShopIds: claims.allowedShopIds,
    },
    navigation,
    features: {
      ownerSetupEnabled: Boolean(features?.ownerSetupEnabled),
      monthlyArchiveEnabled: Boolean(features?.monthlyArchiveEnabled),
    },
    shellVersion: 'r39-auth-shell-v1',
    shellHtml,
  };
}
