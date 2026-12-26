export type AuditEntityType =
  | 'payment'
  | 'payment_allocation'
  | 'expense'
  | 'purchase_invoice'
  | 'purchase_return'
  | 'sales_invoice'
  | 'sales_return'
  | 'stock_movement'
  | 'stock_adjustment'
  | 'stock_transfer'
  | 'repack_order'
  | 'opening_balance'
  | 'user'
  | 'role';

export type AuditAction =
  | 'PAYMENT_CREATED'
  | 'PAYMENT_ALLOCATED'
  | 'PAYMENT_POSTED'
  | 'PAYMENT_REVERSAL'
  | 'EXPENSE_CREATED'
  | 'EXPENSE_POSTED'
  | 'EXPENSE_REVERSAL'
  | 'PURCHASE_INVOICE_CREATED'
  | 'PURCHASE_INVOICE_POSTED'
  | 'PURCHASE_RETURN_CREATED'
  | 'PURCHASE_RETURN_POSTED'
  | 'SALES_INVOICE_CREATED'
  | 'SALES_INVOICE_POSTED'
  | 'SALES_RETURN_CREATED'
  | 'SALES_RETURN_POSTED'
  | 'STOCK_MOVEMENT_CREATED'
  | 'STOCK_MOVEMENT_REVERSED'
  | 'STOCK_ADJUSTMENT'
  | 'STOCK_TRANSFER_CREATED'
  | 'STOCK_TRANSFER_POSTED'
  | 'STOCK_TRANSFER_REVERSED'
  | 'REPACK_ORDER_CREATED'
  | 'REPACK_ORDER_POSTED'
  | 'REPACK_ORDER_REVERSED'
  | 'OPENING_BALANCE_POSTED'
  | 'OPENING_BALANCE_REVERSED'
  | 'USER_LOGGED_IN'
  | 'USER_CREATED'
  | 'USER_UPDATED'
  | 'ROLE_CREATED'
  | 'ROLE_UPDATED';

export interface NewAuditLog {
  entityType: AuditEntityType;
  entityId: string;
  action: AuditAction;
  userId: string;
  newValues: Record<string, unknown>;
}
