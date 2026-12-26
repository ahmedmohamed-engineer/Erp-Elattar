export const PERMISSIONS = {
  CATALOG_WRITE: 'catalog.write',
  INVENTORY_OPERATE: 'inventory.operate',
  INVENTORY_CONTROL: 'inventory.control',
  PROCUREMENT_WRITE: 'procurement.write',
  SALES_WRITE: 'sales.write',
  SALES_CONTROL: 'sales.control',
  TREASURY_WRITE: 'treasury.write',
  TREASURY_CONTROL: 'treasury.control',
  RECONCILIATION_READ: 'reconciliation.read',
  OPENING_BALANCE_POST: 'opening_balance.post',
  OPENING_BALANCE_REVERSE: 'opening_balance.reverse',
  AUTH_USERS_MANAGE: 'auth.users.manage',
  AUTH_ROLES_MANAGE: 'auth.roles.manage',
  OBSERVABILITY_READ: 'observability.read',
} as const;

export type Permission = (typeof PERMISSIONS)[keyof typeof PERMISSIONS];

export const ALL_PERMISSIONS: readonly Permission[] = Object.values(PERMISSIONS);

export const DEFAULT_ROLE_PERMISSIONS: Readonly<Record<string, readonly Permission[]>> = {
  admin: ALL_PERMISSIONS,
  manager: [
    PERMISSIONS.CATALOG_WRITE,
    PERMISSIONS.INVENTORY_OPERATE,
    PERMISSIONS.INVENTORY_CONTROL,
    PERMISSIONS.PROCUREMENT_WRITE,
    PERMISSIONS.SALES_WRITE,
    PERMISSIONS.SALES_CONTROL,
    PERMISSIONS.TREASURY_WRITE,
    PERMISSIONS.TREASURY_CONTROL,
    PERMISSIONS.RECONCILIATION_READ,
    PERMISSIONS.OPENING_BALANCE_POST,
    PERMISSIONS.OPENING_BALANCE_REVERSE,
  ],
  accountant: [
    PERMISSIONS.TREASURY_WRITE,
    PERMISSIONS.TREASURY_CONTROL,
    PERMISSIONS.RECONCILIATION_READ,
    PERMISSIONS.OPENING_BALANCE_POST,
  ],
  cashier: [PERMISSIONS.SALES_WRITE, PERMISSIONS.TREASURY_WRITE],
  warehouse: [PERMISSIONS.INVENTORY_OPERATE],
};

export function defaultPermissionsForRole(roleCode: string): readonly Permission[] {
  return DEFAULT_ROLE_PERMISSIONS[roleCode.toLowerCase()] ?? [];
}

export function isPermission(value: string): value is Permission {
  return (ALL_PERMISSIONS as readonly string[]).includes(value);
}
