export type AuditEntityType = 'payment' | 'expense' | 'stock_adjustment';

export type AuditAction = 'PAYMENT_REVERSAL' | 'EXPENSE_REVERSAL' | 'STOCK_ADJUSTMENT';

export interface NewAuditLog {
  entityType: AuditEntityType;
  entityId: string;
  action: AuditAction;
  userId: string;
  newValues: Record<string, unknown>;
}
