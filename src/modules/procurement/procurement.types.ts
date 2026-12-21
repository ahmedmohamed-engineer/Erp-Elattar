export type ProcurementDocumentStatus = 'DRAFT' | 'POSTED';

export type LandedCostMethod = 'NONE' | 'BY_VALUE' | 'BY_QUANTITY' | 'BY_WEIGHT';

export interface PurchaseInvoiceRecord {
  id: string;
  docNo: string;
  supplierId: string;
  warehouseId: string;
  invoiceDate: string;
  status: ProcurementDocumentStatus;
  totalAmount: string;
  paidAmount: string;
  landedCostExtra: string;
  landedCostMethod: LandedCostMethod;
  createdBy: string;
  postedAt: Date | null;
  notes: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface PurchaseInvoiceLineRecord {
  id: string;
  purchaseInvoiceId: string;
  itemId: string;
  itemUomId: string;
  batchId: string | null;
  enteredQty: string;
  baseQty: string;
  unitPrice: string;
  allocatedLandedCost: string;
  effectiveBaseCost: string;
  lineNo: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface PurchaseReturnRecord {
  id: string;
  docNo: string;
  purchaseInvoiceId: string;
  returnDate: string;
  status: ProcurementDocumentStatus;
  totalAmount: string;
  createdBy: string;
  postedAt: Date | null;
  notes: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface PurchaseReturnLineRecord {
  id: string;
  purchaseReturnId: string;
  purchaseInvoiceItemId: string;
  batchId: string;
  baseQty: string;
  lineTotal: string;
  lineNo: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface PurchaseInvoiceWithLines {
  invoice: PurchaseInvoiceRecord;
  lines: PurchaseInvoiceLineRecord[];
}

export interface PurchaseReturnWithLines {
  purchaseReturn: PurchaseReturnRecord;
  lines: PurchaseReturnLineRecord[];
}

export interface PurchaseInvoicePaidAmountRecord {
  id: string;
  paidAmount: string;
}
