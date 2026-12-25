export type DocumentStatus = 'DRAFT' | 'POSTED';

export type FinancialAccountType = 'CASH' | 'BANK' | 'WALLET' | 'SAFE' | 'OTHER';

export type PaymentDirection = 'IN' | 'OUT';

export type PaymentInvoiceType = 'SALES' | 'PURCHASE';

export type TreasuryTxnType =
  'CASH_IN' | 'CASH_OUT' | 'TRANSFER_IN' | 'TRANSFER_OUT' | 'ADJUSTMENT_IN' | 'ADJUSTMENT_OUT';

export type TreasuryRefType =
  'PAYMENT' | 'EXPENSE' | 'ACCOUNT_TRANSFER' | 'MANUAL_ADJUSTMENT' | 'OPENING_BALANCE';

export interface FinancialAccountRecord {
  id: string;
  code: string;
  nameAr: string;
  type: FinancialAccountType;
  currency: string;
  currentBalance: string;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface PaymentRecord {
  id: string;
  docNo: string;
  direction: PaymentDirection;
  partyId: string | null;
  accountId: string;
  amount: string;
  paymentDate: string;
  status: DocumentStatus;
  createdBy: string;
  postedAt: Date | null;
  notes: string | null;
  reversesPaymentId: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface PaymentAllocationRecord {
  id: string;
  paymentId: string;
  invoiceType: PaymentInvoiceType;
  invoiceId: string;
  allocatedAmount: string;
  reversesAllocationId: string | null;
  createdAt: Date;
}

export interface ExpenseRecord {
  id: string;
  docNo: string;
  accountId: string;
  category: string;
  amount: string;
  expenseDate: string;
  status: DocumentStatus;
  createdBy: string;
  postedAt: Date | null;
  notes: string | null;
  reversesExpenseId: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface TreasuryTransactionRecord {
  id: string;
  accountId: string;
  txnType: TreasuryTxnType;
  amountSigned: string;
  balanceAfter: string;
  refType: TreasuryRefType;
  refId: string | null;
  createdBy: string;
  sourceLineId: string | null;
  reversesTransactionId: string | null;
  createdAt: Date;
}

export interface PostPaymentResult {
  payment: PaymentRecord;
  treasuryTransaction: TreasuryTransactionRecord;
}

export interface PostExpenseResult {
  expense: ExpenseRecord;
  treasuryTransaction: TreasuryTransactionRecord;
}

export interface TreasuryAccountReconciliation {
  id: string;
  code: string;
  currentBalance: string;
  ledgerTotal: string;
  latestBalanceAfter: string | null;
}

export interface TreasuryDocumentReconciliation {
  documentType: 'PAYMENT' | 'EXPENSE';
  id: string;
  docNo: string;
  status: DocumentStatus;
  accountId: string;
  amount: string;
  direction: PaymentDirection | null;
  transactionCount: number;
  transactionId: string | null;
  transactionAccountId: string | null;
  transactionAmountSigned: string | null;
}

export interface TreasuryOrphanTransaction {
  id: string;
  refType: TreasuryRefType;
  refId: string | null;
}

export interface OpeningBalanceTreasuryPostingInput {
  accountId: string;
  direction: PaymentDirection;
  amount: string;
  refId: string;
  sourceLineId: string;
  createdBy?: string;
  reversesTransactionId?: string | null;
}
