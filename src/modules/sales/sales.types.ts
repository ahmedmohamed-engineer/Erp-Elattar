export type SalesDocumentStatus = 'DRAFT' | 'POSTED';

export type SaleChannel = 'RETAIL' | 'WHOLESALE' | 'ONLINE';

export interface SalesInvoiceRecord {
  id: string;
  docNo: string;
  customerId: string | null;
  warehouseId: string;
  saleChannel: SaleChannel;
  invoiceDate: string;
  status: SalesDocumentStatus;
  totalAmount: string;
  paidAmount: string;
  totalCogs: string;
  createdBy: string;
  postedAt: Date | null;
  notes: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface SalesInvoiceLineRecord {
  id: string;
  salesInvoiceId: string;
  itemId: string;
  itemUomId: string;
  enteredQty: string;
  baseQty: string;
  unitSellPrice: string;
  lineTotal: string;
  lineNo: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface SalesInvoiceItemBatchRecord {
  id: string;
  salesInvoiceItemId: string;
  batchId: string;
  deductedBaseQty: string;
  unitCostPrice: string;
  lineCogs: string;
  createdAt: Date;
}

export interface SalesAllocationDetail extends SalesInvoiceItemBatchRecord {
  itemId: string;
  salesInvoiceId: string;
  salesInvoiceItemBaseQty: string;
  salesInvoiceItemLineTotal: string;
}

export interface SalesReturnRecord {
  id: string;
  docNo: string;
  salesInvoiceId: string;
  returnDate: string;
  status: SalesDocumentStatus;
  totalAmount: string;
  createdBy: string;
  postedAt: Date | null;
  notes: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface SalesReturnLineRecord {
  id: string;
  salesReturnId: string;
  salesInvoiceItemBatchId: string;
  baseQty: string;
  lineTotal: string;
  lineNo: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface SalesInvoiceWithLines {
  invoice: SalesInvoiceRecord;
  lines: SalesInvoiceLineRecord[];
  itemBatches: SalesInvoiceItemBatchRecord[];
}

export interface SalesReturnWithLines {
  salesReturn: SalesReturnRecord;
  lines: SalesReturnLineRecord[];
}

export interface InvoicePaidAmountRecord {
  id: string;
  paidAmount: string;
}

export interface SalesInvoiceCogsReconciliation {
  id: string;
  totalCogs: string;
  computedCogs: string;
}
