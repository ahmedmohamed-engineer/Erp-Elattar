export type StockTransferStatus = 'DRAFT' | 'POSTED';

export interface StockTransferRecord {
  id: string;
  docNo: string;
  fromWarehouseId: string;
  toWarehouseId: string;
  status: StockTransferStatus;
  createdBy: string;
  postedAt: Date | null;
  notes: string | null;
  reversesTransferId: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface StockTransferLineRecord {
  id: string;
  transferId: string;
  itemId: string;
  sourceBatchId: string;
  destBatchId: string | null;
  baseQty: string;
  lineNo: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface StockTransferWithLines {
  transfer: StockTransferRecord;
  lines: StockTransferLineRecord[];
}
