import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { DecimalMath } from '../../../common/decimal.math';
import type { ReconciliationDiscrepancy } from '../../../common/reconciliation/reconciliation.types';
import {
  DomainValidationException,
  DuplicateResourceException,
  EntityNotFoundException,
  InsufficientStockException,
  InvalidQuantityException,
} from '../../../common/exceptions/domain-exceptions';
import { resolveActorId } from '../../../common/transactions/actor';
import {
  TRANSACTION_RUNNER,
  type TransactionContext,
  type TransactionRunner,
} from '../../../common/transactions/transaction-runner';
import { UomConversionService } from '../../../common/uom/uom-conversion.service';
import { AuditService } from '../../audit/services/audit.service';
import { CatalogService } from '../../catalog/services/catalog.service';
import type { AdjustStockDto } from '../dto/adjust-stock.dto';
import type { CreateWarehouseDto } from '../dto/create-warehouse.dto';
import type { ListBatchesQueryDto } from '../dto/list-batches-query.dto';
import type { ListWarehousesQueryDto } from '../dto/list-warehouses-query.dto';
import type { UpdateWarehouseDto } from '../dto/update-warehouse.dto';
import type { RecordInboundMovementDto } from '../dto/record-inbound-movement.dto';
import type { RecordOutboundMovementDto } from '../dto/record-outbound-movement.dto';
import type { ReverseMovementDto } from '../dto/reverse-movement.dto';
import type { IssueFromBatchDto } from '../dto/issue-from-batch.dto';
import type {
  BatchIssueMovementType,
  FefoAllocation,
  FefoAllocationResult,
  InboundMovementType,
  InventoryBatchRecord,
  InventoryBatchReconciliation,
  OpeningBalanceStockPostingInput,
  OpeningBalanceStockPostingResult,
  OpeningBalanceStockReversalInput,
  OutboundMovementType,
  RepackInboundInput,
  RepackOutputLayerInput,
  SalesReturnInboundInput,
  StockMovementRecord,
  TransferDestinationLayerInput,
  TransferInboundInput,
  StockMovementType,
  StockRefType,
  WarehouseRecord,
} from '../inventory.types';
import type { WarehousePage } from '../repositories/inventory.repository';
import { InventoryRepository } from '../repositories/inventory.repository';

const QUANTITY_SCALE = 6;
const COST_SCALE = 6;
const DEFAULT_PAGE_SIZE = 20;
const MAX_PAGE_SIZE = 100;

const INBOUND_REF_TYPE: Record<InboundMovementType, StockRefType> = {
  PURCHASE_IN: 'PURCHASE_INVOICE',
  SALES_RETURN_IN: 'SALES_RETURN',
  TRANSFER_IN: 'STOCK_TRANSFER',
  REPACK_IN: 'REPACK_ORDER',
};

const OUTBOUND_REF_TYPE: Record<OutboundMovementType, StockRefType> = {
  PURCHASE_RETURN_OUT: 'PURCHASE_RETURN',
  SALES_OUT: 'SALES_INVOICE',
  TRANSFER_OUT: 'STOCK_TRANSFER',
  REPACK_OUT: 'REPACK_ORDER',
  REPACK_WASTE: 'REPACK_ORDER',
};

const BATCH_ISSUE_REF_TYPE: Record<BatchIssueMovementType, StockRefType> = {
  PURCHASE_RETURN_OUT: 'PURCHASE_RETURN',
  TRANSFER_OUT: 'STOCK_TRANSFER',
  REPACK_OUT: 'REPACK_ORDER',
  REPACK_WASTE: 'REPACK_ORDER',
};

type CatalogItem = Awaited<ReturnType<CatalogService['getItem']>>;

const REVERSIBLE_MOVEMENT_TYPES: readonly StockMovementType[] = ['ADJUSTMENT_IN', 'ADJUSTMENT_OUT'];

function normalizeCode(value: string): string {
  return value.trim().toUpperCase();
}

function normalizeWarehouseCode(value: string): string {
  const normalized = normalizeCode(value);
  if (normalized === '') {
    throw new DomainValidationException('Warehouse code must not be blank');
  }
  return normalized;
}

function normalizeWarehouseName(value: string, field: string): string {
  const normalized = value.trim();
  if (normalized === '') {
    throw new DomainValidationException(`Warehouse ${field} must not be blank`);
  }
  return normalized;
}

function normalizeOptionalText(value: string | null | undefined): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  const normalized = value.trim();
  return normalized === '' ? null : normalized;
}

export interface ListWarehousesResult extends WarehousePage {
  page: number;
  pageSize: number;
}

function normalizeNonNegative(value: string, field: string, scale: number): string {
  const amount = DecimalMath.of(value);
  if (amount.isNegative()) {
    throw new DomainValidationException(`${field} must not be negative`, { field, value });
  }
  return DecimalMath.toScaledString(amount, scale);
}

function todayIsoDate(): string {
  return new Date().toISOString().slice(0, 10);
}

@Injectable()
export class InventoryService {
  constructor(
    private readonly inventoryRepository: InventoryRepository,
    private readonly catalogService: CatalogService,
    @Inject(TRANSACTION_RUNNER) private readonly transactionRunner: TransactionRunner,
    private readonly auditService: AuditService,
  ) {}

  async createWarehouse(dto: CreateWarehouseDto): Promise<WarehouseRecord> {
    return this.transactionRunner.run(async (tx: TransactionContext) => {
      const input = {
        code: normalizeWarehouseCode(dto.code),
        nameAr: normalizeWarehouseName(dto.nameAr, 'nameAr'),
        nameEn: normalizeOptionalText(dto.nameEn),
      };
      await this.assertWarehouseUnique(input, tx.client);
      return this.inventoryRepository.insertWarehouse(input, tx.client);
    });
  }

  async listWarehouses(query: ListWarehousesQueryDto = {}): Promise<ListWarehousesResult> {
    const pageSize = query.limit ?? query.pageSize ?? DEFAULT_PAGE_SIZE;
    if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > MAX_PAGE_SIZE) {
      throw new DomainValidationException('Pagination limit must be between 1 and 100', {
        limit: pageSize,
      });
    }

    const page = query.page ?? 1;
    if (!Number.isInteger(page) || page < 1) {
      throw new DomainValidationException('Pagination page must be a positive integer', { page });
    }

    const offset = query.offset ?? (page - 1) * pageSize;
    if (!Number.isInteger(offset) || offset < 0) {
      throw new DomainValidationException('Pagination offset must be a non-negative integer', {
        offset,
      });
    }

    const effectivePage = query.offset === undefined ? page : Math.floor(offset / pageSize) + 1;
    const search = normalizeOptionalText(query.search) ?? undefined;
    const code = query.code === undefined ? undefined : normalizeWarehouseCode(query.code);
    const result = await this.inventoryRepository.listWarehouses({
      ...(code === undefined ? {} : { code }),
      ...(query.isActive === undefined ? {} : { isActive: query.isActive }),
      ...(search === undefined ? {} : { search }),
      limit: pageSize,
      offset,
    });

    return {
      items: result.items,
      total: result.total,
      page: effectivePage,
      pageSize,
    };
  }

  async getWarehouse(id: string, client?: PoolClient): Promise<WarehouseRecord> {
    const warehouse = await this.inventoryRepository.findWarehouseById(id, client);
    if (warehouse === null) {
      throw new EntityNotFoundException('Warehouse', id);
    }
    return warehouse;
  }

  async updateWarehouse(id: string, dto: UpdateWarehouseDto): Promise<WarehouseRecord> {
    return this.transactionRunner.run(async (tx: TransactionContext) => {
      const existing = await this.inventoryRepository.lockWarehouseForUpdate(id, tx.client);
      if (existing === null) {
        throw new EntityNotFoundException('Warehouse', id);
      }

      const changes: {
        code?: string;
        nameAr?: string;
        nameEn?: string | null;
        isActive?: boolean;
      } = {};
      if (dto.code !== undefined) {
        changes.code = normalizeWarehouseCode(dto.code);
      }
      if (dto.nameAr !== undefined) {
        changes.nameAr = normalizeWarehouseName(dto.nameAr, 'nameAr');
      }
      if (dto.nameEn !== undefined) {
        changes.nameEn = normalizeOptionalText(dto.nameEn);
      }
      if (dto.isActive !== undefined) {
        changes.isActive = dto.isActive;
      }

      if (Object.keys(changes).length === 0) {
        throw new DomainValidationException('At least one field must be provided for update');
      }

      await this.assertWarehouseUnique(
        {
          ...(changes.code === undefined ? {} : { code: changes.code }),
          ...(changes.nameAr === undefined ? {} : { nameAr: changes.nameAr }),
          ...(changes.nameEn === undefined ? {} : { nameEn: changes.nameEn }),
          excludeId: id,
        },
        tx.client,
      );

      return this.inventoryRepository.updateWarehouse(id, changes, tx.client);
    });
  }

  private async assertWarehouseUnique(
    filter: {
      code?: string;
      nameAr?: string;
      nameEn?: string | null;
      excludeId?: string;
    },
    client: PoolClient,
  ): Promise<void> {
    const conflict = await this.inventoryRepository.findWarehouseConflict(filter, client);
    if (conflict !== null && conflict !== undefined) {
      throw new DuplicateResourceException('Warehouse', conflict.field, conflict.value);
    }
  }

  async listBatches(query: ListBatchesQueryDto): Promise<InventoryBatchRecord[]> {
    return this.inventoryRepository.listBatches(query.warehouseId, query.itemId);
  }

  /**
   * Records an inbound stock movement (receipt/opening balance) by creating a
   * new stock layer and then inserting the append-only ledger row. The ledger
   * trigger derives remaining_qty from the movement, so the layer starts at 0.
   */
  async recordInbound(
    dto: RecordInboundMovementDto,
    context?: TransactionContext,
  ): Promise<StockMovementRecord> {
    return this.runInTransaction(context, async (tx: TransactionContext) => {
      const actorId = resolveActorId(tx, dto.createdBy);
      const item = await this.catalogService.getItem(dto.itemId, tx.client);
      this.assertStockedItem(item);
      await this.assertActiveWarehouse(dto.warehouseId, tx.client);

      const baseQty = await this.toBaseQuantity(dto.itemId, dto.quantity, dto.uomId, tx.client);
      const unitCost = normalizeNonNegative(dto.unitCost, 'Unit cost', COST_SCALE);
      if (!Object.prototype.hasOwnProperty.call(INBOUND_REF_TYPE, dto.movementType)) {
        throw new DomainValidationException('Unsupported inbound movement type', {
          field: 'movementType',
          value: dto.movementType,
        });
      }
      const refType = INBOUND_REF_TYPE[dto.movementType];
      this.assertReference(refType, dto.refId);
      this.assertDates(dto.productionDate, dto.expiryDate);

      const batch = await this.inventoryRepository.insertBatch(
        {
          warehouseId: dto.warehouseId,
          itemId: dto.itemId,
          batchNumber: dto.batchNumber.trim(),
          unitCost,
          initialQty: baseQty,
          remainingQty: DecimalMath.toScaledString('0', QUANTITY_SCALE),
          productionDate: dto.productionDate ?? null,
          expiryDate: dto.expiryDate ?? null,
        },
        tx.client,
      );

      const movement = await this.inventoryRepository.insertStockMovement(
        {
          warehouseId: dto.warehouseId,
          itemId: dto.itemId,
          batchId: batch.id,
          movementType: dto.movementType,
          refType,
          refId: dto.refId,
          qtyChange: baseQty,
          costSnapshot: unitCost,
          balanceAfter: baseQty,
          createdBy: actorId,
          sourceLineId: dto.sourceLineId ?? null,
          reversesMovementId: null,
        },
        tx.client,
      );
      await this.auditService.record(
        {
          entityType: 'stock_movement',
          entityId: movement.id,
          action: 'STOCK_MOVEMENT_CREATED',
          userId: actorId,
          newValues: {
            movementType: movement.movementType,
            batchId: movement.batchId,
            itemId: movement.itemId,
            warehouseId: movement.warehouseId,
            qtyChange: movement.qtyChange,
            refType: movement.refType,
            refId: movement.refId,
          },
        },
        tx.client,
      );
      return movement;
    });
  }

  /**
   * Restocks a sales return into the original batch when it is still active
   * and unexpired, otherwise into a new batch with the returned unit cost.
   * The destination batch is locked before the append-only ledger row is
   * inserted, so the batch balance is updated by the stock movement trigger.
   */
  async recordSalesReturnInbound(
    input: SalesReturnInboundInput,
    context?: TransactionContext,
  ): Promise<StockMovementRecord> {
    return this.runInTransaction(context, async (tx: TransactionContext) => {
      const actorId = resolveActorId(tx, input.createdBy);
      const item = await this.catalogService.getItem(input.itemId, tx.client);
      this.assertStockedItem(item);
      await this.assertActiveWarehouse(input.warehouseId, tx.client);
      if (input.refId.trim() === '') {
        throw new DomainValidationException(
          'Sales return inbound requires a sales return reference',
          {
            refId: input.refId,
          },
        );
      }

      const baseQty = await this.toBaseQuantity(input.itemId, input.quantity, undefined, tx.client);
      const unitCost = normalizeNonNegative(input.unitCost, 'Unit cost', COST_SCALE);
      const original = await this.inventoryRepository.lockBatchForUpdate(
        input.originalBatchId,
        tx.client,
      );
      if (
        original !== null &&
        (original.warehouseId !== input.warehouseId || original.itemId !== input.itemId)
      ) {
        throw new DomainValidationException('Batch does not belong to the warehouse/item', {
          batchId: original.id,
          warehouseId: input.warehouseId,
          itemId: input.itemId,
        });
      }

      let targetBatchId: string;
      let costSnapshot: string;
      if (
        original !== null &&
        original.status === 'ACTIVE' &&
        (original.expiryDate === null || original.expiryDate >= todayIsoDate())
      ) {
        targetBatchId = original.id;
        costSnapshot = original.unitCost;
      } else {
        const fallbackBatchNumber = input.fallbackBatchNumber.trim();
        if (fallbackBatchNumber === '') {
          throw new DomainValidationException('Fallback batch number must not be empty', {
            fallbackBatchNumber: input.fallbackBatchNumber,
          });
        }
        const batch = await this.inventoryRepository.insertBatch(
          {
            warehouseId: input.warehouseId,
            itemId: input.itemId,
            batchNumber: fallbackBatchNumber,
            unitCost,
            initialQty: baseQty,
            remainingQty: DecimalMath.toScaledString('0', QUANTITY_SCALE),
            productionDate: null,
            expiryDate: null,
          },
          tx.client,
        );
        targetBatchId = batch.id;
        costSnapshot = unitCost;
      }

      const movement = await this.inventoryRepository.insertStockMovement(
        {
          warehouseId: input.warehouseId,
          itemId: input.itemId,
          batchId: targetBatchId,
          movementType: 'SALES_RETURN_IN',
          refType: 'SALES_RETURN',
          refId: input.refId,
          qtyChange: baseQty,
          costSnapshot,
          balanceAfter: baseQty,
          createdBy: actorId,
          sourceLineId: input.sourceLineId ?? null,
          reversesMovementId: null,
        },
        tx.client,
      );
      await this.auditService.record(
        {
          entityType: 'stock_movement',
          entityId: movement.id,
          action: 'STOCK_MOVEMENT_CREATED',
          userId: actorId,
          newValues: {
            movementType: movement.movementType,
            batchId: movement.batchId,
            itemId: movement.itemId,
            warehouseId: movement.warehouseId,
            qtyChange: movement.qtyChange,
            refType: movement.refType,
            refId: movement.refId,
          },
        },
        tx.client,
      );
      return movement;
    });
  }

  /**
   * Allocates an outbound quantity across FEFO-eligible layers. The repository
   * locks layers with SELECT ... FOR UPDATE in FEFO order and movements are
   * inserted in the very same order, so batch locks are always acquired in
   * deterministic order. Throws InsufficientStockException when demand cannot
   * be met, rolling back any partial allocation with the transaction.
   */
  async issueStockFefo(
    dto: RecordOutboundMovementDto,
    context?: TransactionContext,
  ): Promise<FefoAllocationResult> {
    return this.runInTransaction(context, async (tx: TransactionContext) => {
      const actorId = resolveActorId(tx, dto.createdBy);
      const item = await this.catalogService.getItem(dto.itemId, tx.client);
      this.assertStockedItem(item);
      await this.assertActiveWarehouse(dto.warehouseId, tx.client);

      const requestedQty = await this.toBaseQuantity(
        dto.itemId,
        dto.quantity,
        dto.uomId,
        tx.client,
      );
      const refType = OUTBOUND_REF_TYPE[dto.movementType];

      const layers = await this.inventoryRepository.lockEligibleBatchesForUpdate(
        dto.warehouseId,
        dto.itemId,
        tx.client,
      );

      let outstanding = DecimalMath.of(requestedQty);
      const allocations: FefoAllocation[] = [];

      for (const layer of layers) {
        if (!outstanding.gt(0)) {
          break;
        }

        const available = DecimalMath.of(layer.remainingQty);
        if (!available.gt(0)) {
          continue;
        }

        const take = DecimalMath.min(available, outstanding);
        const movement = await this.inventoryRepository.insertStockMovement(
          {
            warehouseId: dto.warehouseId,
            itemId: dto.itemId,
            batchId: layer.id,
            movementType: dto.movementType,
            refType,
            refId: dto.refId,
            qtyChange: DecimalMath.toScaledString(DecimalMath.mul(take, -1), QUANTITY_SCALE),
            costSnapshot: layer.unitCost,
            balanceAfter: DecimalMath.toScaledString(
              DecimalMath.sub(available, take),
              QUANTITY_SCALE,
            ),
            createdBy: actorId,
            sourceLineId: dto.sourceLineId ?? null,
            reversesMovementId: null,
          },
          tx.client,
        );

        await this.auditService.record(
          {
            entityType: 'stock_movement',
            entityId: movement.id,
            action: 'STOCK_MOVEMENT_CREATED',
            userId: actorId,
            newValues: {
              movementType: movement.movementType,
              batchId: movement.batchId,
              itemId: movement.itemId,
              warehouseId: movement.warehouseId,
              qtyChange: movement.qtyChange,
              refType: movement.refType,
              refId: movement.refId,
            },
          },
          tx.client,
        );
        allocations.push({
          batchId: layer.id,
          qty: take.toString(),
          unitCost: layer.unitCost,
          movementId: movement.id,
        });
        outstanding = DecimalMath.sub(outstanding, take);
      }

      if (outstanding.gt(0)) {
        const allocated = DecimalMath.sub(requestedQty, outstanding);
        throw new InsufficientStockException(allocated.toString(), requestedQty, {
          warehouseId: dto.warehouseId,
          itemId: dto.itemId,
        });
      }

      return { requestedQty, allocatedQty: requestedQty, allocations };
    });
  }

  /**
   * Issues stock from one specific batch (used by purchase returns, transfers,
   * and repacking). Locks the batch FOR UPDATE, validates availability with
   * DecimalMath, and appends a negative ledger row; the batch balance is
   * updated by the stock movement trigger only.
   */
  async issueFromBatch(
    dto: IssueFromBatchDto,
    context?: TransactionContext,
  ): Promise<StockMovementRecord> {
    return this.runInTransaction(context, async (tx: TransactionContext) => {
      const actorId = resolveActorId(tx, dto.createdBy);
      const item = await this.catalogService.getItem(dto.itemId, tx.client);
      this.assertStockedItem(item);
      await this.assertActiveWarehouse(dto.warehouseId, tx.client);

      const requestedQty = await this.toBaseQuantity(
        dto.itemId,
        dto.quantity,
        dto.uomId,
        tx.client,
      );

      const batch = await this.inventoryRepository.lockBatchForUpdate(dto.batchId, tx.client);
      if (batch === null) {
        throw new EntityNotFoundException('Inventory batch', dto.batchId);
      }
      if (batch.warehouseId !== dto.warehouseId || batch.itemId !== dto.itemId) {
        throw new DomainValidationException('Batch does not belong to the warehouse/item', {
          batchId: batch.id,
          warehouseId: dto.warehouseId,
          itemId: dto.itemId,
        });
      }

      const available = DecimalMath.of(batch.remainingQty);
      const requested = DecimalMath.of(requestedQty);
      if (available.lt(requested)) {
        throw new InsufficientStockException(available.toString(), requestedQty, {
          batchId: batch.id,
          warehouseId: dto.warehouseId,
          itemId: dto.itemId,
        });
      }

      const movement = await this.inventoryRepository.insertStockMovement(
        {
          warehouseId: dto.warehouseId,
          itemId: dto.itemId,
          batchId: batch.id,
          movementType: dto.movementType,
          refType: BATCH_ISSUE_REF_TYPE[dto.movementType],
          refId: dto.refId,
          qtyChange: DecimalMath.toScaledString(requested.neg(), QUANTITY_SCALE),
          costSnapshot: batch.unitCost,
          balanceAfter: DecimalMath.toScaledString(
            DecimalMath.sub(available, requested),
            QUANTITY_SCALE,
          ),
          createdBy: actorId,
          sourceLineId: dto.sourceLineId ?? null,
          reversesMovementId: null,
        },
        tx.client,
      );
      await this.auditService.record(
        {
          entityType: 'stock_movement',
          entityId: movement.id,
          action: 'STOCK_MOVEMENT_CREATED',
          userId: actorId,
          newValues: {
            movementType: movement.movementType,
            batchId: movement.batchId,
            itemId: movement.itemId,
            warehouseId: movement.warehouseId,
            qtyChange: movement.qtyChange,
            refType: movement.refType,
            refId: movement.refId,
          },
        },
        tx.client,
      );
      return movement;
    });
  }

  async adjustStock(
    dto: AdjustStockDto,
    context?: TransactionContext,
  ): Promise<StockMovementRecord> {
    return this.runInTransaction(context, async (tx: TransactionContext) => {
      const actorId = resolveActorId(tx, dto.createdBy);
      const reason = dto.reason.trim();
      if (reason === '') {
        throw new DomainValidationException('Stock adjustment reason must not be empty', {
          itemId: dto.itemId,
        });
      }

      const item = await this.catalogService.getItem(dto.itemId, tx.client);
      this.assertStockedItem(item);
      await this.assertActiveWarehouse(dto.warehouseId, tx.client);

      const requestedQty = await this.toBaseQuantity(
        dto.itemId,
        dto.quantity,
        dto.uomId,
        tx.client,
      );
      const batch = await this.inventoryRepository.lockBatchForUpdate(dto.batchId, tx.client);
      if (batch === null) {
        throw new EntityNotFoundException('Inventory batch', dto.batchId);
      }
      if (batch.warehouseId !== dto.warehouseId || batch.itemId !== dto.itemId) {
        throw new DomainValidationException('Batch does not belong to the warehouse/item', {
          batchId: batch.id,
          warehouseId: dto.warehouseId,
          itemId: dto.itemId,
        });
      }

      const available = DecimalMath.of(batch.remainingQty);
      const requested = DecimalMath.of(requestedQty);
      if (dto.movementType === 'ADJUSTMENT_OUT' && available.lt(requested)) {
        throw new InsufficientStockException(available.toString(), requestedQty, {
          batchId: batch.id,
          warehouseId: dto.warehouseId,
          itemId: dto.itemId,
        });
      }

      const qtyChange = DecimalMath.toScaledString(
        dto.movementType === 'ADJUSTMENT_IN' ? requested : requested.neg(),
        QUANTITY_SCALE,
      );
      const balanceAfter = DecimalMath.toScaledString(
        DecimalMath.add(available, DecimalMath.of(qtyChange)),
        QUANTITY_SCALE,
      );
      const refId = randomUUID();

      await this.auditService.record(
        {
          entityType: 'stock_adjustment',
          entityId: refId,
          action: 'STOCK_ADJUSTMENT',
          userId: actorId,
          newValues: {
            batchId: batch.id,
            itemId: dto.itemId,
            warehouseId: dto.warehouseId,
            movementType: dto.movementType,
            qtyChange,
            reason,
          },
        },
        tx.client,
      );

      return this.inventoryRepository.insertStockMovement(
        {
          warehouseId: dto.warehouseId,
          itemId: dto.itemId,
          batchId: batch.id,
          movementType: dto.movementType,
          refType: 'STOCK_ADJUSTMENT',
          refId,
          qtyChange,
          costSnapshot: batch.unitCost,
          balanceAfter,
          createdBy: actorId,
          sourceLineId: null,
          reversesMovementId: null,
        },
        tx.client,
      );
    });
  }

  /**
   * Reverses a ledger movement by appending an opposite-sign REVERSAL_* row on
   * the same batch. The original movement is never mutated or deleted.
   */
  async reverseMovement(
    movementId: string,
    dto: ReverseMovementDto,
    context?: TransactionContext,
  ): Promise<StockMovementRecord> {
    return this.runInTransaction(context, async (tx: TransactionContext) => {
      const actorId = resolveActorId(tx, dto.createdBy);
      const original = await this.inventoryRepository.findMovementById(movementId, tx.client);
      if (original === null) {
        throw new EntityNotFoundException('Stock movement', movementId);
      }

      if (original.movementType === 'REVERSAL_IN' || original.movementType === 'REVERSAL_OUT') {
        throw new DomainValidationException('Cannot reverse a reversal movement', {
          movementId,
          movementType: original.movementType,
        });
      }
      if (!REVERSIBLE_MOVEMENT_TYPES.includes(original.movementType)) {
        throw new DomainValidationException(
          'Only manual adjustment movements can be reversed directly',
          { movementId, movementType: original.movementType },
        );
      }
      const existingReversalId = await this.inventoryRepository.findReversalMovementId(
        original.id,
        tx.client,
      );
      if (existingReversalId !== null) {
        throw new DuplicateResourceException(
          'Stock movement reversal',
          'reverses_movement_id',
          original.id,
          { existingReversalId },
        );
      }

      const originalQty = DecimalMath.of(original.qtyChange);
      const reversedQty = originalQty.isNegative() ? originalQty.abs() : originalQty.neg();
      const movementType = originalQty.isNegative() ? 'REVERSAL_IN' : 'REVERSAL_OUT';

      const reversal = await this.inventoryRepository.insertStockMovement(
        {
          warehouseId: original.warehouseId,
          itemId: original.itemId,
          batchId: original.batchId,
          movementType,
          refType: original.refType,
          refId: original.refId,
          qtyChange: DecimalMath.toScaledString(reversedQty, QUANTITY_SCALE),
          costSnapshot: original.costSnapshot,
          balanceAfter: DecimalMath.toScaledString(
            DecimalMath.add(original.balanceAfter, reversedQty),
            QUANTITY_SCALE,
          ),
          createdBy: actorId,
          sourceLineId: original.sourceLineId,
          reversesMovementId: original.id,
        },
        tx.client,
      );
      await this.auditService.record(
        {
          entityType: 'stock_movement',
          entityId: reversal.id,
          action: 'STOCK_MOVEMENT_REVERSED',
          userId: actorId,
          newValues: {
            originalMovementId: original.id,
            reversalMovementId: reversal.id,
            movementType: reversal.movementType,
            batchId: reversal.batchId,
            itemId: reversal.itemId,
            warehouseId: reversal.warehouseId,
            qtyChange: reversal.qtyChange,
          },
        },
        tx.client,
      );
      return reversal;
    });
  }

  async recordOpeningBalanceLine(
    input: OpeningBalanceStockPostingInput,
    context?: TransactionContext,
  ): Promise<OpeningBalanceStockPostingResult> {
    return this.runInTransaction(context, async (tx: TransactionContext) => {
      const actorId = resolveActorId(tx, input.createdBy);
      const item = await this.catalogService.getItem(input.itemId, tx.client);
      this.assertStockedItem(item);
      await this.assertActiveWarehouse(input.warehouseId, tx.client);

      const entered = DecimalMath.of(input.quantity);
      if (!entered.gt(0)) {
        throw new InvalidQuantityException('Quantity must be greater than zero', {
          enteredQty: input.quantity,
          uomId: input.uomId,
        });
      }
      const enteredQty = DecimalMath.toScaledString(entered, QUANTITY_SCALE);
      const uomId = input.uomId ?? item.baseUomId;
      const baseQty = await this.toBaseQuantity(input.itemId, enteredQty, uomId, tx.client);
      const unitCost = normalizeNonNegative(input.unitCost, 'Unit cost', COST_SCALE);
      const batchNumber = input.batchNumber.trim();
      if (batchNumber === '') {
        throw new DomainValidationException('Batch number must not be empty', {
          itemId: input.itemId,
        });
      }
      this.assertDates(input.productionDate, input.expiryDate);
      if (input.refId.trim() === '' || input.sourceLineId.trim() === '') {
        throw new DomainValidationException(
          'Opening balance stock lines require document and line references',
          { refId: input.refId, sourceLineId: input.sourceLineId },
        );
      }

      const batch = await this.inventoryRepository.insertBatch(
        {
          warehouseId: input.warehouseId,
          itemId: input.itemId,
          batchNumber,
          unitCost,
          initialQty: baseQty,
          remainingQty: DecimalMath.toScaledString('0', QUANTITY_SCALE),
          productionDate: input.productionDate ?? null,
          expiryDate: input.expiryDate ?? null,
        },
        tx.client,
      );

      const movement = await this.inventoryRepository.insertStockMovement(
        {
          warehouseId: input.warehouseId,
          itemId: input.itemId,
          batchId: batch.id,
          movementType: 'OPENING_BALANCE',
          refType: 'OPENING_BALANCE',
          refId: input.refId,
          qtyChange: baseQty,
          costSnapshot: unitCost,
          balanceAfter: baseQty,
          createdBy: actorId,
          sourceLineId: input.sourceLineId,
          reversesMovementId: null,
        },
        tx.client,
      );
      await this.auditService.record(
        {
          entityType: 'stock_movement',
          entityId: movement.id,
          action: 'STOCK_MOVEMENT_CREATED',
          userId: actorId,
          newValues: {
            movementType: movement.movementType,
            batchId: movement.batchId,
            itemId: movement.itemId,
            warehouseId: movement.warehouseId,
            qtyChange: movement.qtyChange,
            refType: movement.refType,
            refId: movement.refId,
          },
        },
        tx.client,
      );
      return { movement, uomId, enteredQty, baseQty, unitCost };
    });
  }

  async reverseOpeningBalanceMovement(
    input: OpeningBalanceStockReversalInput,
    context?: TransactionContext,
  ): Promise<StockMovementRecord> {
    return this.runInTransaction(context, async (tx: TransactionContext) => {
      const actorId = resolveActorId(tx, input.createdBy);
      if (input.refId.trim() === '' || input.sourceLineId.trim() === '') {
        throw new DomainValidationException(
          'Opening balance stock reversals require document and line references',
          { refId: input.refId, sourceLineId: input.sourceLineId },
        );
      }

      const original = await this.inventoryRepository.findMovementById(input.movementId, tx.client);
      if (original === null) {
        throw new EntityNotFoundException('Stock movement', input.movementId);
      }
      if (
        original.movementType !== 'OPENING_BALANCE' ||
        original.refType !== 'OPENING_BALANCE' ||
        original.refId === null ||
        original.sourceLineId === null
      ) {
        throw new DomainValidationException(
          'Only document-backed opening balance movements can be reversed through an opening balance',
          { movementId: input.movementId, movementType: original.movementType },
        );
      }

      const existingReversalId = await this.inventoryRepository.findReversalMovementId(
        original.id,
        tx.client,
      );
      if (existingReversalId !== null) {
        throw new DuplicateResourceException(
          'Stock movement reversal',
          'reverses_movement_id',
          original.id,
          { existingReversalId },
        );
      }

      const originalQty = DecimalMath.of(original.qtyChange);
      if (!originalQty.gt(0)) {
        throw new DomainValidationException(
          'Opening balance stock movement must have a positive quantity',
          {
            movementId: original.id,
          },
        );
      }
      const batch = await this.inventoryRepository.lockBatchForUpdate(original.batchId, tx.client);
      if (batch === null) {
        throw new EntityNotFoundException('Inventory batch', original.batchId);
      }
      const available = DecimalMath.of(batch.remainingQty);
      if (available.lt(originalQty)) {
        throw new InsufficientStockException(available.toString(), original.qtyChange, {
          batchId: batch.id,
          warehouseId: batch.warehouseId,
          itemId: batch.itemId,
          movementId: original.id,
        });
      }

      const reversalQty = originalQty.neg();
      const reversal = await this.inventoryRepository.insertStockMovement(
        {
          warehouseId: original.warehouseId,
          itemId: original.itemId,
          batchId: original.batchId,
          movementType: 'REVERSAL_OUT',
          refType: 'OPENING_BALANCE',
          refId: input.refId,
          qtyChange: DecimalMath.toScaledString(reversalQty, QUANTITY_SCALE),
          costSnapshot: original.costSnapshot,
          balanceAfter: DecimalMath.toScaledString(
            DecimalMath.add(available, reversalQty),
            QUANTITY_SCALE,
          ),
          createdBy: actorId,
          sourceLineId: input.sourceLineId,
          reversesMovementId: original.id,
        },
        tx.client,
      );
      await this.auditService.record(
        {
          entityType: 'stock_movement',
          entityId: reversal.id,
          action: 'STOCK_MOVEMENT_REVERSED',
          userId: actorId,
          newValues: {
            originalMovementId: original.id,
            reversalMovementId: reversal.id,
            movementType: reversal.movementType,
            batchId: reversal.batchId,
            itemId: reversal.itemId,
            warehouseId: reversal.warehouseId,
            qtyChange: reversal.qtyChange,
          },
        },
        tx.client,
      );
      return reversal;
    });
  }

  async getActiveWarehouse(warehouseId: string, client?: PoolClient): Promise<WarehouseRecord> {
    const warehouse = await this.inventoryRepository.findWarehouseById(warehouseId, client);
    if (warehouse === null) {
      throw new EntityNotFoundException('Warehouse', warehouseId);
    }
    if (!warehouse.isActive) {
      throw new DomainValidationException('Warehouse is inactive', { warehouseId });
    }
    return warehouse;
  }

  async lockActiveWarehouse(warehouseId: string, client: PoolClient): Promise<WarehouseRecord> {
    const warehouse = await this.inventoryRepository.lockWarehouseForUpdate(warehouseId, client);
    if (warehouse === null) {
      throw new EntityNotFoundException('Warehouse', warehouseId);
    }
    if (!warehouse.isActive) {
      throw new DomainValidationException('Warehouse is inactive', { warehouseId });
    }
    return warehouse;
  }

  async getBatch(batchId: string, client?: PoolClient): Promise<InventoryBatchRecord> {
    const batch = await this.inventoryRepository.findBatchById(batchId, client);
    if (batch === null) {
      throw new EntityNotFoundException('Inventory batch', batchId);
    }
    return batch;
  }

  async lockBatch(batchId: string, client: PoolClient): Promise<InventoryBatchRecord> {
    const batch = await this.inventoryRepository.lockBatchForUpdate(batchId, client);
    if (batch === null) {
      throw new EntityNotFoundException('Inventory batch', batchId);
    }
    return batch;
  }

  async findOrCreateTransferDestinationBatch(
    input: TransferDestinationLayerInput,
    client: PoolClient,
  ): Promise<InventoryBatchRecord> {
    const reusable = await this.inventoryRepository.findReusableDestinationBatchForUpdate(
      {
        warehouseId: input.warehouseId,
        itemId: input.itemId,
        batchNumber: input.sourceBatch.batchNumber,
        unitCost: input.sourceBatch.unitCost,
        productionDate: input.sourceBatch.productionDate,
        expiryDate: input.sourceBatch.expiryDate,
      },
      client,
    );
    if (reusable !== null) {
      return reusable;
    }
    const quantity = DecimalMath.of(input.quantity);
    if (!quantity.gt(0)) {
      throw new InvalidQuantityException('Quantity must be greater than zero', {
        itemId: input.itemId,
      });
    }
    return this.inventoryRepository.insertBatch(
      {
        warehouseId: input.warehouseId,
        itemId: input.itemId,
        batchNumber: input.sourceBatch.batchNumber,
        unitCost: input.sourceBatch.unitCost,
        initialQty: DecimalMath.toScaledString(quantity, QUANTITY_SCALE),
        remainingQty: DecimalMath.toScaledString('0', QUANTITY_SCALE),
        productionDate: input.sourceBatch.productionDate,
        expiryDate: input.sourceBatch.expiryDate,
      },
      client,
    );
  }

  async recordTransferInbound(
    input: TransferInboundInput,
    context?: TransactionContext,
  ): Promise<StockMovementRecord> {
    return this.runInTransaction(context, async (tx: TransactionContext) => {
      const actorId = resolveActorId(tx, input.createdBy);
      const item = await this.catalogService.getItem(input.itemId, tx.client);
      this.assertStockedItem(item);
      await this.assertActiveWarehouse(input.warehouseId, tx.client);
      if (input.refId.trim() === '') {
        throw new DomainValidationException('Transfer inbound requires a transfer reference', {
          refId: input.refId,
        });
      }

      const quantity = DecimalMath.of(input.quantity);
      if (!quantity.gt(0)) {
        throw new InvalidQuantityException('Quantity must be greater than zero', {
          itemId: input.itemId,
        });
      }
      const baseQty = DecimalMath.toScaledString(quantity, QUANTITY_SCALE);
      const unitCost = normalizeNonNegative(input.unitCost, 'Unit cost', COST_SCALE);
      const batch = await this.inventoryRepository.lockBatchForUpdate(
        input.destinationBatchId,
        tx.client,
      );
      if (batch === null) {
        throw new EntityNotFoundException('Inventory batch', input.destinationBatchId);
      }
      if (batch.warehouseId !== input.warehouseId || batch.itemId !== input.itemId) {
        throw new DomainValidationException('Batch does not belong to the warehouse/item', {
          batchId: batch.id,
          warehouseId: input.warehouseId,
          itemId: input.itemId,
        });
      }

      const balanceAfter = DecimalMath.toScaledString(
        DecimalMath.add(DecimalMath.of(batch.remainingQty), DecimalMath.of(baseQty)),
        QUANTITY_SCALE,
      );
      const movement = await this.inventoryRepository.insertStockMovement(
        {
          warehouseId: input.warehouseId,
          itemId: input.itemId,
          batchId: batch.id,
          movementType: 'TRANSFER_IN',
          refType: 'STOCK_TRANSFER',
          refId: input.refId,
          qtyChange: baseQty,
          costSnapshot: unitCost,
          balanceAfter,
          createdBy: actorId,
          sourceLineId: input.sourceLineId,
          reversesMovementId: null,
        },
        tx.client,
      );
      await this.auditService.record(
        {
          entityType: 'stock_movement',
          entityId: movement.id,
          action: 'STOCK_MOVEMENT_CREATED',
          userId: actorId,
          newValues: {
            movementType: movement.movementType,
            batchId: movement.batchId,
            itemId: movement.itemId,
            warehouseId: movement.warehouseId,
            qtyChange: movement.qtyChange,
            refType: movement.refType,
            refId: movement.refId,
          },
        },
        tx.client,
      );
      return movement;
    });
  }

  async findOrCreateRepackOutputBatch(
    input: RepackOutputLayerInput,
    client: PoolClient,
  ): Promise<InventoryBatchRecord> {
    const unitCost = normalizeNonNegative(input.unitCost, 'Unit cost', COST_SCALE);
    const batchNumber = input.batchNumber.trim();
    if (batchNumber === '') {
      throw new DomainValidationException('Output batch number must not be empty', {
        itemId: input.itemId,
      });
    }
    const reusable = await this.inventoryRepository.findReusableDestinationBatchForUpdate(
      {
        warehouseId: input.warehouseId,
        itemId: input.itemId,
        batchNumber,
        unitCost,
        productionDate: input.productionDate,
        expiryDate: input.expiryDate,
      },
      client,
    );
    if (reusable !== null) {
      return reusable;
    }
    const quantity = DecimalMath.of(input.quantity);
    if (!quantity.gt(0)) {
      throw new InvalidQuantityException('Quantity must be greater than zero', {
        itemId: input.itemId,
      });
    }
    return this.inventoryRepository.insertBatch(
      {
        warehouseId: input.warehouseId,
        itemId: input.itemId,
        batchNumber,
        unitCost,
        initialQty: DecimalMath.toScaledString(quantity, QUANTITY_SCALE),
        remainingQty: DecimalMath.toScaledString('0', QUANTITY_SCALE),
        productionDate: input.productionDate,
        expiryDate: input.expiryDate,
      },
      client,
    );
  }

  async recordRepackInbound(
    input: RepackInboundInput,
    context?: TransactionContext,
  ): Promise<StockMovementRecord> {
    return this.runInTransaction(context, async (tx: TransactionContext) => {
      const actorId = resolveActorId(tx, input.createdBy);
      const item = await this.catalogService.getItem(input.itemId, tx.client);
      this.assertStockedItem(item);
      await this.assertActiveWarehouse(input.warehouseId, tx.client);
      if (input.refId.trim() === '') {
        throw new DomainValidationException('Repack inbound requires a repack order reference', {
          refId: input.refId,
        });
      }

      const quantity = DecimalMath.of(input.quantity);
      if (!quantity.gt(0)) {
        throw new InvalidQuantityException('Quantity must be greater than zero', {
          itemId: input.itemId,
        });
      }
      const baseQty = DecimalMath.toScaledString(quantity, QUANTITY_SCALE);
      const unitCost = normalizeNonNegative(input.unitCost, 'Unit cost', COST_SCALE);
      const batch = await this.inventoryRepository.lockBatchForUpdate(
        input.destinationBatchId,
        tx.client,
      );
      if (batch === null) {
        throw new EntityNotFoundException('Inventory batch', input.destinationBatchId);
      }
      if (batch.warehouseId !== input.warehouseId || batch.itemId !== input.itemId) {
        throw new DomainValidationException('Batch does not belong to the warehouse/item', {
          batchId: batch.id,
          warehouseId: input.warehouseId,
          itemId: input.itemId,
        });
      }

      const balanceAfter = DecimalMath.toScaledString(
        DecimalMath.add(DecimalMath.of(batch.remainingQty), DecimalMath.of(baseQty)),
        QUANTITY_SCALE,
      );
      const movement = await this.inventoryRepository.insertStockMovement(
        {
          warehouseId: input.warehouseId,
          itemId: input.itemId,
          batchId: batch.id,
          movementType: 'REPACK_IN',
          refType: 'REPACK_ORDER',
          refId: input.refId,
          qtyChange: baseQty,
          costSnapshot: unitCost,
          balanceAfter,
          createdBy: actorId,
          sourceLineId: input.sourceLineId,
          reversesMovementId: null,
        },
        tx.client,
      );
      await this.auditService.record(
        {
          entityType: 'stock_movement',
          entityId: movement.id,
          action: 'STOCK_MOVEMENT_CREATED',
          userId: actorId,
          newValues: {
            movementType: movement.movementType,
            batchId: movement.batchId,
            itemId: movement.itemId,
            warehouseId: movement.warehouseId,
            qtyChange: movement.qtyChange,
            refType: movement.refType,
            refId: movement.refId,
          },
        },
        tx.client,
      );
      return movement;
    });
  }

  private runInTransaction<T>(
    context: TransactionContext | undefined,
    work: (tx: TransactionContext) => Promise<T>,
  ): Promise<T> {
    return context === undefined ? this.transactionRunner.run(work) : work(context);
  }

  private async toBaseQuantity(
    itemId: string,
    enteredQty: string,
    uomId: string | undefined,
    client: PoolClient,
  ): Promise<string> {
    const factor =
      uomId === undefined
        ? '1'
        : await this.catalogService.getConversionFactorByUom(itemId, uomId, client);
    const baseQty = UomConversionService.convert(enteredQty, factor, 'TO_BASE');
    const parsed = DecimalMath.of(baseQty);
    if (!parsed.gt(0)) {
      throw new InvalidQuantityException('Quantity must be greater than zero', {
        enteredQty,
        uomId,
      });
    }
    return DecimalMath.toScaledString(parsed, QUANTITY_SCALE);
  }

  private assertStockedItem(item: CatalogItem): void {
    if (!item.isActive) {
      throw new DomainValidationException('Item is inactive', { itemId: item.id });
    }
    if (item.itemType !== 'STOCKED') {
      throw new DomainValidationException('Stock movements require a STOCKED item', {
        itemId: item.id,
        itemType: item.itemType,
      });
    }
  }

  private async assertActiveWarehouse(warehouseId: string, client: PoolClient): Promise<void> {
    const warehouse = await this.inventoryRepository.findWarehouseById(warehouseId, client);
    if (warehouse === null) {
      throw new EntityNotFoundException('Warehouse', warehouseId);
    }
    if (!warehouse.isActive) {
      throw new DomainValidationException('Warehouse is inactive', { warehouseId });
    }
  }

  private assertReference(refType: StockRefType, refId: string | null | undefined): void {
    if (refId === null || refId === undefined || refId.trim() === '') {
      throw new DomainValidationException(`Movement requires a ${refType} reference`, {
        refType,
      });
    }
  }

  private assertDates(productionDate: string | undefined, expiryDate: string | undefined): void {
    if (
      productionDate !== undefined &&
      expiryDate !== undefined &&
      Date.parse(expiryDate) < Date.parse(productionDate)
    ) {
      throw new DomainValidationException('expiryDate must be on or after productionDate', {
        productionDate,
        expiryDate,
      });
    }
  }
  async reconcileBatches(client?: PoolClient): Promise<ReconciliationDiscrepancy[]> {
    const batches: InventoryBatchReconciliation[] =
      await this.inventoryRepository.listBatchReconciliation(client);
    const discrepancies: ReconciliationDiscrepancy[] = [];
    for (const batch of batches) {
      const actual = DecimalMath.toScaledString(batch.remainingQty, QUANTITY_SCALE);
      const expectedTotal = DecimalMath.toScaledString(batch.ledgerTotal, QUANTITY_SCALE);
      if (!DecimalMath.equals(batch.remainingQty, batch.ledgerTotal)) {
        discrepancies.push({
          check: 'inventory_batches',
          entityType: 'inventory_batch',
          entityId: batch.id,
          expected: expectedTotal,
          actual,
          message: `Inventory batch ${batch.batchNumber} remaining_qty does not match stock ledger total`,
          details: { batchNumber: batch.batchNumber },
        });
      }
      if (batch.latestBalanceAfter !== null) {
        const latest = DecimalMath.toScaledString(batch.latestBalanceAfter, QUANTITY_SCALE);
        if (!DecimalMath.equals(batch.remainingQty, batch.latestBalanceAfter)) {
          discrepancies.push({
            check: 'inventory_batches',
            entityType: 'inventory_batch',
            entityId: batch.id,
            expected: latest,
            actual,
            message: `Inventory batch ${batch.batchNumber} remaining_qty does not match latest movement balance_after`,
            details: { batchNumber: batch.batchNumber },
          });
        }
      }
    }
    return discrepancies;
  }
}
