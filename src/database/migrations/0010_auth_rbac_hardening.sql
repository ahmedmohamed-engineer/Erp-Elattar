ALTER TABLE users
  ADD COLUMN token_version integer NOT NULL DEFAULT 1;

ALTER TABLE users
  ADD CONSTRAINT users_token_version_positive CHECK (token_version > 0);

INSERT INTO roles (code, name_ar, name_en, permissions)
VALUES
  (
    'admin',
    'مدير النظام',
    'Administrator',
    ARRAY[
      'catalog.write',
      'inventory.operate',
      'inventory.control',
      'procurement.write',
      'sales.write',
      'sales.control',
      'treasury.write',
      'treasury.control',
      'reconciliation.read',
      'opening_balance.post',
      'opening_balance.reverse',
      'auth.users.manage',
      'auth.roles.manage',
      'observability.read'
    ]::text[]
  ),
  (
    'manager',
    'مدير',
    'Manager',
    ARRAY[
      'catalog.write',
      'inventory.operate',
      'inventory.control',
      'procurement.write',
      'sales.write',
      'sales.control',
      'treasury.write',
      'treasury.control',
      'reconciliation.read',
      'opening_balance.post',
      'opening_balance.reverse'
    ]::text[]
  ),
  (
    'accountant',
    'محاسب',
    'Accountant',
    ARRAY[
      'treasury.write',
      'treasury.control',
      'reconciliation.read',
      'opening_balance.post'
    ]::text[]
  ),
  (
    'cashier',
    'كاشير',
    'Cashier',
    ARRAY['sales.write', 'treasury.write']::text[]
  ),
  (
    'warehouse',
    'أمين مخزن',
    'Warehouse Keeper',
    ARRAY['inventory.operate']::text[]
  )
ON CONFLICT (code) DO UPDATE
SET permissions = EXCLUDED.permissions
WHERE cardinality(roles.permissions) = 0;
