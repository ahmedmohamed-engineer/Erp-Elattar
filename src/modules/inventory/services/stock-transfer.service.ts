import { Inject, Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { DecimalMath } from '../../../common/decimal.math';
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
import type { CreateStockTransferDto } from '../dto/create-stock-transfer.dto';
import type { ReverseStockTransferDto } from '../dto/reverse-stock-transfer.dto';
import type { InventoryBatchRecord } from '../inventory.types';
import { InventoryService } from './inventory.service';
import { StockTransferRepository } from '../repositories/stock-transfer.repository';
import type {
  StockTransferLineRecord,
  StockTransferRecord,
  StockTransferWithLines,
} from '../stock-transfer.types';

const QUANTITY_SCALE = 6;

interface PreparedTransferLine {
  itemId: string;
  sourceBatchId: string;
  baseQty: string;
  lineNo: number;
}

type CatalogItem = Awaited<ReturnType<CatalogService['getItem']>>;

function normalizeNotes(notes: string | undefined): string | null {
  if (notes === undefined) {
    return null;
  }
  const trimmed = notes.trim();
  return trimmed === '' ? null : trimmed;
}

@Injectable()
export class StockTransferService {
  constructor(
    private readonly stockTransferRepository: StockTransferRepository,
    private readonly inventoryService: InventoryService,
    private readonly catalogService: CatalogService,
    private readonly auditService: AuditService,
    @Inject(TRANSACTION_RUNNER) private readonly transactionRunner: TransactionRunner,
  ) {}

  async createTransfer(dto: CreateStockTransferDto): Promise<StockTransferWithLines> {
    return this.transactionRunner.run(async (tx: TransactionContext) => {
      const actorId = resolveActorId(tx, dto.createdBy);
      if (dto.fromWarehouseId === dto.toWarehouseId) {
        throw new DomainValidationException('Source and destination warehouses must differ', {
          warehouseId: dto.fromWarehouseId,
        });
      }

      await this.inventoryService.getActiveWarehouse(dto.fromWarehouseId, tx.client);
      await this.inventoryService.getActiveWarehouse(dto.toWarehouseId, tx.client);
      const prepared = await this.prepareLines(dto.lines, dto.fromWarehouseId, tx.client);

      const transfer = await this.stockTransferRepository.insertTransfer(
        {
          fromWarehouseId: dto.fromWarehouseId,
          toWarehouseId: dto.toWarehouseId,
          createdBy: actorId,
          notes: normalizeNotes(dto.notes),
          reversesTransferId: null,
        },
        tx.client,
      );
      const lines: StockTransferLineRecord[] = [];
      for (const line of prepared) {
        lines.push(
          await this.stockTransferRepository.insertLine(
            {
              transferId: transfer.id,
              itemId: line.itemId,
              sourceBatchId: line.sourceBatchId,
              baseQty: line.baseQty,
              lineNo: line.lineNo,
            },
            tx.client,
          ),
        );
      }

      await this.auditService.record(
        {
          entityType: 'stock_transfer',
          entityId: transfer.id,
          action: 'STOCK_TRANSFER_CREATED',
          userId: actorId,
          newValues: {
            docNo: transfer.docNo,
            fromWarehouseId: transfer.fromWarehouseId,
            toWarehouseId: transfer.toWarehouseId,
            lineCount: lines.length,
          },
        },
        tx.client,
      );

      return { transfer, lines };
    });
  }

  async getTransfer(transferId: string): Promise<StockTransferWithLines> {
    const transfer = await this.stockTransferRepository.findById(transferId);
    if (transfer === null) {
      throw new EntityNotFoundException('Stock transfer', transferId);
    }
    const lines = await this.stockTransferRepository.listLines(transferId);
    return { transfer, lines };
  }

  async postTransfer(
    transferId: string,
    context?: TransactionContext,
  ): Promise<StockTransferWithLines> {
    return this.runInTransaction(context, async (tx: TransactionContext) => {
      const transfer = await this.stockTransferRepository.lockForUpdate(transferId, tx.client);
      if (transfer === null) {
        throw new EntityNotFoundException('Stock transfer', transferId);
      }
      if (transfer.status !== 'DRAFT') {
        throw new DomainValidationException('Only DRAFT stock transfers can be posted', {
          transferId,
          status: transfer.status,
        });
      }
      const lines = await this.stockTransferRepository.listLines(transfer.id, tx.client);
      if (lines.length === 0) {
        throw new DomainValidationException('Stock transfer must contain at least one line', {
          transferId,
        });
      }
      const actorId = resolveActorId(tx, transfer.createdBy);
      return this.postTransferInTransaction(transfer, lines, tx, actorId);
    });
  }

  async reverseTransfer(
    transferId: string,
    dto: ReverseStockTransferDto = {},
  ): Promise<StockTransferWithLines> {
    return this.transactionRunner.run(async (tx: TransactionContext) => {
      const original = await this.stockTransferRepository.lockForUpdate(transferId, tx.client);
      if (original === null) {
        throw new EntityNotFoundException('Stock transfer', transferId);
      }
      if (original.status !== 'POSTED') {
        throw new DomainValidationException('Only POSTED stock transfers can be reversed', {
          transferId,
          status: original.status,
        });
      }
      if (original.reversesTransferId !== null) {
        throw new DomainValidationException('A stock transfer reversal cannot be reversed', {
          transferId,
          reversesTransferId: original.reversesTransferId,
        });
      }
      const existingReversalId = await this.stockTransferRepository.findReversalId(
        original.id,
        tx.client,
      );
      if (existingReversalId !== null) {
        throw new DuplicateResourceException(
          'Stock transfer reversal',
          'reverses_transfer_id',
          original.id,
          { existingReversalId },
        );
      }

      const originalLines = await this.stockTransferRepository.listLines(original.id, tx.client);
      if (originalLines.length === 0) {
        throw new DomainValidationException('Stock transfer has no lines to reverse', {
          transferId,
        });
      }
      for (const line of originalLines) {
        if (line.destBatchId === null) {
          throw new DomainValidationException(
            'Posted stock transfer line is missing its destination batch',
            { transferId, lineId: line.id },
          );
        }
      }

      const actorId = resolveActorId(tx, dto.createdBy);
      const reversalNotes = normalizeNotes(dto.notes) ?? `Reversal of ${original.docNo}`;
      const reversal = await this.stockTransferRepository.insertTransfer(
        {
          fromWarehouseId: original.toWarehouseId,
          toWarehouseId: original.fromWarehouseId,
          createdBy: actorId,
          notes: reversalNotes,
          reversesTransferId: original.id,
        },
        tx.client,
      );

      const reversalLines: StockTransferLineRecord[] = [];
      for (const line of originalLines) {
        reversalLines.push(
          await this.stockTransferRepository.insertLine(
            {
              transferId: reversal.id,
              itemId: line.itemId,
              sourceBatchId: line.destBatchId as string,
              baseQty: line.baseQty,
              lineNo: line.lineNo,
            },
            tx.client,
          ),
        );
      }

      const posted = await this.postTransferInTransaction(reversal, reversalLines, tx, actorId);

      await this.auditService.record(
        {
          entityType: 'stock_transfer',
          entityId: posted.transfer.id,
          action: 'STOCK_TRANSFER_REVERSED',
          userId: actorId,
          newValues: {
            originalTransferId: original.id,
            reversalTransferId: posted.transfer.id,
            originalDocNo: original.docNo,
            reversalDocNo: posted.transfer.docNo,
          },
        },
        tx.client,
      );

      return posted;
    });
  }

  private async prepareLines(
    lines: CreateStockTransferDto['lines'],
    fromWarehouseId: string,
    client: PoolClient,
  ): Promise<PreparedTransferLine[]> {
    const prepared: PreparedTransferLine[] = [];
    for (const [index, line] of lines.entries()) {
      const item = await this.catalogService.getItem(line.itemId, client);
      this.assertTransferItem(item);
      const factor =
        line.uomId === undefined
          ? '1'
          : await this.catalogService.getConversionFactorByUom(line.itemId, line.uomId, client);
      const baseQty = this.toBaseQuantity(line.quantity, factor, line.itemId);
      const batch = await this.inventoryService.getBatch(line.sourceBatchId, client);
      if (batch.warehouseId !== fromWarehouseId || batch.itemId !== line.itemId) {
        throw new DomainValidationException(
          'Batch does not belong to the transfer warehouse/item',
          {
            sourceBatchId: line.sourceBatchId,
            fromWarehouseId,
            itemId: line.itemId,
          },
        );
      }
      prepared.push({
        itemId: line.itemId,
        sourceBatchId: line.sourceBatchId,
        baseQty,
        lineNo: index + 1,
      });
    }
    return prepared;
  }

  private async postTransferInTransaction(
    transfer: StockTransferRecord,
    lines: StockTransferLineRecord[],
    tx: TransactionContext,
    actorId: string,
  ): Promise<StockTransferWithLines> {
    const warehouseIds = Array.from(
      new Set([transfer.fromWarehouseId, transfer.toWarehouseId]),
    ).sort();
    for (const warehouseId of warehouseIds) {
      await this.inventoryService.lockActiveWarehouse(warehouseId, tx.client);
    }

    const sourceBatchIds = Array.from(new Set(lines.map((line) => line.sourceBatchId))).sort();
    const sourceBatches = new Map<string, InventoryBatchRecord>();
    for (const batchId of sourceBatchIds) {
      sourceBatches.set(batchId, await this.inventoryService.lockBatch(batchId, tx.client));
    }

    const requestedBySource = new Map<string, string>();
    for (const line of lines) {
      const item = await this.catalogService.getItem(line.itemId, tx.client);
      this.assertTransferItem(item);
      const sourceBatch = sourceBatches.get(line.sourceBatchId);
      if (sourceBatch === undefined) {
        throw new EntityNotFoundException('Inventory batch', line.sourceBatchId);
      }
      if (
        sourceBatch.warehouseId !== transfer.fromWarehouseId ||
        sourceBatch.itemId !== line.itemId
      ) {
        throw new DomainValidationException(
          'Batch does not belong to the transfer warehouse/item',
          {
            transferId: transfer.id,
            lineId: line.id,
            sourceBatchId: line.sourceBatchId,
            fromWarehouseId: transfer.fromWarehouseId,
            itemId: line.itemId,
          },
        );
      }
      if (sourceBatch.status !== 'ACTIVE') {
        throw new DomainValidationException('Source batch is not ACTIVE', {
          transferId: transfer.id,
          lineId: line.id,
          batchId: sourceBatch.id,
          status: sourceBatch.status,
        });
      }
      const previous = requestedBySource.get(sourceBatch.id);
      requestedBySource.set(
        sourceBatch.id,
        previous === undefined
          ? line.baseQty
          : DecimalMath.toScaledString(DecimalMath.add(previous, line.baseQty), QUANTITY_SCALE),
      );
    }

    for (const [batchId, requested] of requestedBySource) {
      const sourceBatch = sourceBatches.get(batchId) as InventoryBatchRecord;
      const available = DecimalMath.of(sourceBatch.remainingQty);
      const requestedQty = DecimalMath.of(requested);
      if (available.lt(requestedQty)) {
        throw new InsufficientStockException(available.toString(), requested, {
          transferId: transfer.id,
          batchId,
          warehouseId: transfer.fromWarehouseId,
          itemId: sourceBatch.itemId,
        });
      }
    }

    const updatedLines: StockTransferLineRecord[] = [];
    const destinationBatches = new Map<string, string>();
    for (const line of lines) {
      const sourceBatch = sourceBatches.get(line.sourceBatchId) as InventoryBatchRecord;
      const destination = await this.inventoryService.findOrCreateTransferDestinationBatch(
        {
          warehouseId: transfer.toWarehouseId,
          itemId: line.itemId,
          sourceBatch,
          quantity: line.baseQty,
        },
        tx.client,
      );
      destinationBatches.set(line.id, destination.id);
      const updated = await this.stockTransferRepository.setLineDestBatch(
        line.id,
        destination.id,
        tx.client,
      );
      updatedLines.push(updated);
    }

    for (const line of updatedLines) {
      const sourceBatch = sourceBatches.get(line.sourceBatchId) as InventoryBatchRecord;
      await this.inventoryService.issueFromBatch(
        {
          warehouseId: transfer.fromWarehouseId,
          itemId: line.itemId,
          batchId: line.sourceBatchId,
          quantity: line.baseQty,
          movementType: 'TRANSFER_OUT',
          refId: transfer.id,
          sourceLineId: line.id,
          createdBy: actorId,
        },
        tx,
      );
      const destinationBatchId = destinationBatches.get(line.id);
      if (destinationBatchId === undefined) {
        throw new EntityNotFoundException('Inventory batch', line.id);
      }
      await this.inventoryService.recordTransferInbound(
        {
          warehouseId: transfer.toWarehouseId,
          itemId: line.itemId,
          destinationBatchId,
          quantity: line.baseQty,
          unitCost: sourceBatch.unitCost,
          refId: transfer.id,
          sourceLineId: line.id,
          createdBy: actorId,
        },
        tx,
      );
    }

    const posted = await this.stockTransferRepository.markPosted(transfer.id, tx.client);
    await this.auditService.record(
      {
        entityType: 'stock_transfer',
        entityId: posted.id,
        action: 'STOCK_TRANSFER_POSTED',
        userId: actorId,
        newValues: {
          docNo: posted.docNo,
          fromWarehouseId: posted.fromWarehouseId,
          toWarehouseId: posted.toWarehouseId,
          lineCount: updatedLines.length,
        },
      },
      tx.client,
    );
    return { transfer: posted, lines: updatedLines };
  }

  private toBaseQuantity(quantity: string, factor: string, itemId: string): string {
    const converted = UomConversionService.convert(quantity, factor, 'TO_BASE');
    const parsed = DecimalMath.of(converted);
    if (!parsed.gt(0)) {
      throw new InvalidQuantityException('Quantity must be greater than zero', { itemId });
    }
    return DecimalMath.toScaledString(parsed, QUANTITY_SCALE);
  }

  private assertTransferItem(item: CatalogItem): void {
    if (!item.isActive) {
      throw new DomainValidationException('Item is inactive', { itemId: item.id });
    }
    if (item.itemType !== 'STOCKED') {
      throw new DomainValidationException('Stock transfers require a STOCKED item', {
        itemId: item.id,
        itemType: item.itemType,
      });
    }
  }

  private runInTransaction<T>(
    context: TransactionContext | undefined,
    work: (tx: TransactionContext) => Promise<T>,
  ): Promise<T> {
    if (context !== undefined) {
      return work(context);
    }
    return this.transactionRunner.run(work);
  }
}
