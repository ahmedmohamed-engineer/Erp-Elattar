export type OpeningBalanceStatus = 'POSTED';

export type OpeningPartyDirection = 'RECEIVABLE' | 'PAYABLE';
export type OpeningTreasuryDirection = 'IN' | 'OUT';

export interface OpeningBalanceRecord {
  id: string;
  docNo: string;
  effectiveDate: string;
  status: OpeningBalanceStatus;
  createdBy: string;
  postedAt: Date;
  notes: string | null;
  reversesOpeningBalanceId: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface OpeningBalanceStockLineRecord {
  id: string;
  openingBalanceId: string;
  lineNo: number;
  warehouseId: string;
  itemId: string;
  batchId: string;
  uomId: string;
  enteredQty: string;
  baseQty: string;
  unitCost: string;
  movementId: string;
  reversesLineId: string | null;
  createdAt: Date;
}

export interface OpeningBalancePartyLineRecord {
  id: string;
  openingBalanceId: string;
  lineNo: number;
  partyId: string;
  direction: OpeningPartyDirection;
  amount: string;
  reversesLineId: string | null;
  createdAt: Date;
}

export interface OpeningBalanceTreasuryLineRecord {
  id: string;
  openingBalanceId: string;
  lineNo: number;
  accountId: string;
  direction: OpeningTreasuryDirection;
  amount: string;
  transactionId: string;
  reversesLineId: string | null;
  createdAt: Date;
}

export interface OpeningBalanceWithLines {
  openingBalance: OpeningBalanceRecord;
  stockLines: OpeningBalanceStockLineRecord[];
  partyLines: OpeningBalancePartyLineRecord[];
  treasuryLines: OpeningBalanceTreasuryLineRecord[];
}

export interface OpeningBalanceTreasuryReconciliationRow {
  lineId: string;
  openingBalanceId: string;
  lineNo: number;
  accountId: string;
  direction: OpeningTreasuryDirection;
  amount: string;
  transactionId: string;
  transactionRefType: string;
  transactionRefId: string | null;
  transactionAccountId: string;
  transactionAmountSigned: string;
  transactionSourceLineId: string | null;
  transactionTxnType: string;
  transactionReversesId: string | null;
}

export interface OpeningBalanceTreasuryOrphanRow {
  transactionId: string;
  refId: string | null;
  sourceLineId: string | null;
}
