export type BatchStatus = 'ACTIVE' | 'QUARANTINED' | 'DEPLETED' | 'DISPOSED';

export type StockMovementType =
  | 'OPENING_BALANCE'
  | 'PURCHASE_IN'
  | 'PURCHASE_RETURN_OUT'
  | 'SALES_OUT'
  | 'SALES_RETURN_IN'
  | 'TRANSFER_OUT'
  | 'TRANSFER_IN'
  | 'REPACK_IN'
  | 'REPACK_OUT'
  | 'REPACK_WASTE'
  | 'ADJUSTMENT_IN'
  | 'ADJUSTMENT_OUT'
  | 'REVERSAL_IN'
  | 'REVERSAL_OUT';

export type StockRefType =
  | 'PURCHASE_INVOICE'
  | 'PURCHASE_RETURN'
  | 'SALES_INVOICE'
  | 'SALES_RETURN'
  | 'STOCK_TRANSFER'
  | 'REPACK_ORDER'
  | 'STOCK_ADJUSTMENT'
  | 'OPENING_BALANCE';

export type InboundMovementType =
  'OPENING_BALANCE' | 'PURCHASE_IN' | 'SALES_RETURN_IN' | 'TRANSFER_IN' | 'REPACK_IN';

export type OutboundMovementType =
  'PURCHASE_RETURN_OUT' | 'SALES_OUT' | 'TRANSFER_OUT' | 'REPACK_OUT' | 'REPACK_WASTE';

export type BatchIssueMovementType =
  'PURCHASE_RETURN_OUT' | 'TRANSFER_OUT' | 'REPACK_OUT' | 'REPACK_WASTE';

export interface WarehouseRecord {
  id: string;
  code: string;
  nameAr: string;
  nameEn: string | null;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface InventoryBatchRecord {
  id: string;
  warehouseId: string;
  itemId: string;
  batchNumber: string;
  unitCost: string;
  initialQty: string;
  remainingQty: string;
  productionDate: string | null;
  expiryDate: string | null;
  status: BatchStatus;
  receivedAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

export interface StockMovementRecord {
  id: string;
  warehouseId: string;
  itemId: string;
  batchId: string;
  movementType: StockMovementType;
  refType: StockRefType;
  refId: string | null;
  qtyChange: string;
  costSnapshot: string;
  balanceAfter: string;
  createdBy: string;
  sourceLineId: string | null;
  reversesMovementId: string | null;
  createdAt: Date;
}

export interface FefoAllocation {
  batchId: string;
  qty: string;
  unitCost: string;
  movementId: string;
}

export interface FefoAllocationResult {
  requestedQty: string;
  allocatedQty: string;
  allocations: FefoAllocation[];
}

export interface TransferDestinationLayerInput {
  warehouseId: string;
  itemId: string;
  sourceBatch: InventoryBatchRecord;
  quantity: string;
}

export interface TransferInboundInput {
  warehouseId: string;
  itemId: string;
  destinationBatchId: string;
  quantity: string;
  unitCost: string;
  refId: string;
  sourceLineId: string;
  createdBy?: string;
}

export interface RepackOutputLayerInput {
  warehouseId: string;
  itemId: string;
  batchNumber: string;
  unitCost: string;
  productionDate: string | null;
  expiryDate: string | null;
  quantity: string;
}

export interface RepackInboundInput {
  warehouseId: string;
  itemId: string;
  destinationBatchId: string;
  quantity: string;
  unitCost: string;
  refId: string;
  sourceLineId: string;
  createdBy?: string;
}

export interface SalesReturnInboundInput {
  warehouseId: string;
  itemId: string;
  originalBatchId: string;
  quantity: string;
  unitCost: string;
  fallbackBatchNumber: string;
  refId: string;
  sourceLineId?: string;
  createdBy?: string;
}

export interface InventoryBatchReconciliation {
  id: string;
  batchNumber: string;
  remainingQty: string;
  ledgerTotal: string;
  latestBalanceAfter: string | null;
}

export interface OpeningBalanceStockPostingInput {
  warehouseId: string;
  itemId: string;
  batchNumber: string;
  uomId?: string;
  quantity: string;
  unitCost: string;
  productionDate?: string;
  expiryDate?: string;
  refId: string;
  sourceLineId: string;
  createdBy?: string;
}

export interface OpeningBalanceStockPostingResult {
  movement: StockMovementRecord;
  uomId: string;
  enteredQty: string;
  baseQty: string;
  unitCost: string;
}

export interface OpeningBalanceStockReversalInput {
  movementId: string;
  refId: string;
  sourceLineId: string;
  createdBy?: string;
}
