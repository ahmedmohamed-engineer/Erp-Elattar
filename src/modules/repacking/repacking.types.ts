export type RepackOrderStatus = 'DRAFT' | 'POSTED';
export type RepackOrderType = 'REPACK' | 'BULK_SPLIT' | 'KIT_ASSEMBLY';
export type RepackWastageTreatment = 'EXPENSE' | 'CAPITALIZE_TO_OUTPUT';
export type RepackDirection = 'INPUT' | 'OUTPUT';

export interface RepackOrderRecord {
  id: string;
  docNo: string;
  warehouseId: string;
  orderType: RepackOrderType;
  wastageTreatment: RepackWastageTreatment;
  status: RepackOrderStatus;
  createdBy: string;
  postedAt: Date | null;
  notes: string | null;
  reversesRepackOrderId: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface RepackOrderLineRecord {
  id: string;
  repackOrderId: string;
  direction: RepackDirection;
  itemId: string;
  batchId: string | null;
  uomId: string;
  enteredQty: string;
  baseQty: string;
  allocatedCost: string | null;
  lineNo: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface RepackOrderWithLines {
  order: RepackOrderRecord;
  lines: RepackOrderLineRecord[];
}

export interface NewRepackOrderInput {
  warehouseId: string;
  orderType: RepackOrderType;
  wastageTreatment: RepackWastageTreatment;
  createdBy: string;
  notes: string | null;
  reversesRepackOrderId: string | null;
}

export interface NewRepackOrderLineInput {
  repackOrderId: string;
  direction: RepackDirection;
  itemId: string;
  batchId: string | null;
  uomId: string;
  enteredQty: string;
  baseQty: string;
  allocatedCost: string | null;
  lineNo: number;
}
