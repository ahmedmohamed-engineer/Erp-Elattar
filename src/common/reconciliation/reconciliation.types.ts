export const RECONCILIATION_CHECKS = [
  'inventory_batches',
  'financial_accounts',
  'treasury_documents',
  'invoice_paid_amounts',
  'party_balances',
  'sales_cogs',
] as const;

export type ReconciliationCheck = (typeof RECONCILIATION_CHECKS)[number];

export interface ReconciliationDiscrepancy {
  check: ReconciliationCheck;
  entityType: string;
  entityId: string;
  expected: string;
  actual: string;
  message: string;
  details?: Record<string, unknown>;
}

export interface ReconciliationCheckSummary {
  check: ReconciliationCheck;
  ok: boolean;
  discrepancyCount: number;
}

export interface ReconciliationReport {
  ok: boolean;
  generatedAt: string;
  durationMs: number;
  checks: ReconciliationCheckSummary[];
  discrepancies: ReconciliationDiscrepancy[];
}

export interface InvoiceAllocationTotal {
  invoiceType: 'SALES' | 'PURCHASE';
  invoiceId: string;
  netAmount: string;
}

export interface PartyBalanceImpact {
  partyId: string;
  delta: string;
}

export interface PartyBalanceSnapshot {
  partyId: string;
  code: string;
  currentBalance: string;
}
