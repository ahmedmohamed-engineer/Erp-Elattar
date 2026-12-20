export const ADMIN_ROLE = 'admin';
export const MANAGER_ROLE = 'manager';
export const ACCOUNTANT_ROLE = 'accountant';
export const CASHIER_ROLE = 'cashier';
export const WAREHOUSE_ROLE = 'warehouse';

export const CATALOG_WRITE_ROLES = [ADMIN_ROLE, MANAGER_ROLE] as const;
export const INVENTORY_OPERATION_ROLES = [ADMIN_ROLE, MANAGER_ROLE, WAREHOUSE_ROLE] as const;
export const INVENTORY_CONTROL_ROLES = [ADMIN_ROLE, MANAGER_ROLE] as const;
export const PROCUREMENT_WRITE_ROLES = [ADMIN_ROLE, MANAGER_ROLE] as const;
export const SALES_WRITE_ROLES = [ADMIN_ROLE, MANAGER_ROLE, CASHIER_ROLE] as const;
export const SALES_CONTROL_ROLES = [ADMIN_ROLE, MANAGER_ROLE] as const;
export const TREASURY_WRITE_ROLES = [
  ADMIN_ROLE,
  MANAGER_ROLE,
  ACCOUNTANT_ROLE,
  CASHIER_ROLE,
] as const;
export const TREASURY_CONTROL_ROLES = [ADMIN_ROLE, MANAGER_ROLE, ACCOUNTANT_ROLE] as const;
