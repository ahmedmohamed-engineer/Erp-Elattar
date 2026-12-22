import { Inject, Injectable } from '@nestjs/common';
import { Decimal } from 'decimal.js';
import type { PoolClient } from 'pg';
import { DecimalMath } from '../../../common/decimal.math';
import {
  DomainValidationException,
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
import { InventoryService } from '../../inventory/services/inventory.service';
import type { InventoryBatchRecord } from '../../inventory/inventory.types';
import type { CreateRepackOrderDto } from '../dto/create-repack-order.dto';
import type { ReverseRepackOrderDto } from '../dto/reverse-repack-order.dto';
import { RepackOrderRepository } from '../repositories/repack-order.repository';
import type {
  RepackOrderLineRecord,
  RepackOrderRecord,
  RepackOrderWithLines,
} from '../repacking.types';

const QUANTITY_SCALE = 6;
const MONEY_SCALE = 4;
const COST_SCALE = 6;
const ZERO_QTY = '0.000000';

type CatalogItem = Awaited<ReturnType<CatalogService['getItem']>>;

interface PreparedRepackLine {
  direction: RepackOrderLineRecord['direction'];
  itemId: string;
  batchId: string | null;
  uomId: string;
  enteredQty: string;
  baseQty: string;
  lineNo: number;
}

interface ReversalPostingOptions {
  outputUnitCosts: Map<string, string>;
}

interface ResolvedOutput {
  batchId: string;
  allocatedCost: string;
  unitCost: string;
}

function normalizeNotes(notes: string | undefined): string | null {
  if (notes === undefined) {
    return null;
  }
  const trimmed = notes.trim();
  return trimmed === '' ? null : trimmed;
}

@Injectable()
export class RepackingService {
  constructor(
    private readonly repackOrderRepository: RepackOrderRepository,
    private readonly inventoryService: InventoryService,
    private readonly catalogService: CatalogService,
    private readonly auditService: AuditService,
    @Inject(TRANSACTION_RUNNER) private readonly transactionRunner: TransactionRunner,
  ) {}

  async createOrder(dto: CreateRepackOrderDto): Promise<RepackOrderWithLines> {
    return this.transactionRunner.run(async (tx: TransactionContext) => {
      const actorId = resolveActorId(tx, dto.createdBy);
      await this.inventoryService.getActiveWarehouse(dto.warehouseId, tx.client);
      const prepared = await this.prepareLines(dto, tx.client);

      const order = await this.repackOrderRepository.insertOrder(
        {
          warehouseId: dto.warehouseId,
          orderType: dto.orderType,
          wastageTreatment: dto.wastageTreatment,
          createdBy: actorId,
          notes: normalizeNotes(dto.notes),
          reversesRepackOrderId: null,
        },
        tx.client,
      );
      const lines: RepackOrderLineRecord[] = [];
      for (const line of prepared) {
        lines.push(
          await this.repackOrderRepository.insertLine(
            {
              repackOrderId: order.id,
              direction: line.direction,
              itemId: line.itemId,
              batchId: line.batchId,
              uomId: line.uomId,
              enteredQty: line.enteredQty,
              baseQty: line.baseQty,
              allocatedCost: null,
              lineNo: line.lineNo,
            },
            tx.client,
          ),
        );
      }

      await this.auditService.record(
        {
          entityType: 'repack_order',
          entityId: order.id,
          action: 'REPACK_ORDER_CREATED',
          userId: actorId,
          newValues: {
            docNo: order.docNo,
            warehouseId: order.warehouseId,
            orderType: order.orderType,
            wastageTreatment: order.wastageTreatment,
            lineCount: lines.length,
          },
        },
        tx.client,
      );

      return { order, lines };
    });
  }

  async getOrder(orderId: string): Promise<RepackOrderWithLines> {
    const order = await this.repackOrderRepository.findById(orderId);
    if (order === null) {
      throw new EntityNotFoundException('Repack order', orderId);
    }
    const lines = await this.repackOrderRepository.listLines(orderId);
    return { order, lines };
  }

  async postOrder(orderId: string, context?: TransactionContext): Promise<RepackOrderWithLines> {
    return this.runInTransaction(context, async (tx: TransactionContext) => {
      const order = await this.repackOrderRepository.lockForUpdate(orderId, tx.client);
      if (order === null) {
        throw new EntityNotFoundException('Repack order', orderId);
      }
      if (order.status !== 'DRAFT') {
        throw new DomainValidationException('Only DRAFT repack orders can be posted', {
          orderId,
          status: order.status,
        });
      }
      const lines = await this.repackOrderRepository.listLines(orderId, tx.client);
      const actorId = resolveActorId(tx, order.createdBy);
      return this.postOrderInTransaction(order, lines, tx, actorId);
    });
  }

  async reverseOrder(orderId: string, dto: ReverseRepackOrderDto): Promise<RepackOrderWithLines> {
    return this.transactionRunner.run(async (tx: TransactionContext) => {
      const original = await this.repackOrderRepository.lockForUpdate(orderId, tx.client);
      if (original === null) {
        throw new EntityNotFoundException('Repack order', orderId);
      }
      if (original.status !== 'POSTED') {
        throw new DomainValidationException('Only POSTED repack orders can be reversed', {
          orderId,
          status: original.status,
        });
      }
      if (original.reversesRepackOrderId !== null) {
        throw new DomainValidationException('A reversal repack order cannot be reversed', {
          orderId,
          reversesRepackOrderId: original.reversesRepackOrderId,
        });
      }
      const existingReversalId = await this.repackOrderRepository.findReversalId(
        orderId,
        tx.client,
      );
      if (existingReversalId !== null) {
        throw new DomainValidationException('Repack order has already been reversed', {
          orderId,
          reversalId: existingReversalId,
        });
      }

      const originalLines = await this.repackOrderRepository.listLines(orderId, tx.client);
      assertBothDirections(originalLines);
      for (const line of originalLines) {
        if (line.batchId === null) {
          throw new DomainValidationException('Reversal requires posted batch references', {
            orderId,
            lineId: line.id,
          });
        }
      }

      const actorId = resolveActorId(tx, dto.createdBy);
      await this.inventoryService.lockActiveWarehouse(original.warehouseId, tx.client);
      const batchIds = Array.from(
        new Set(originalLines.map((line) => line.batchId as string)),
      ).sort();
      const lockedBatches = new Map<string, InventoryBatchRecord>();
      for (const batchId of batchIds) {
        lockedBatches.set(batchId, await this.inventoryService.lockBatch(batchId, tx.client));
      }

      const reversal = await this.repackOrderRepository.insertOrder(
        {
          warehouseId: original.warehouseId,
          orderType: original.orderType,
          wastageTreatment: original.wastageTreatment,
          createdBy: actorId,
          notes: normalizeNotes(dto.notes) ?? `Reversal of ${original.docNo}`,
          reversesRepackOrderId: original.id,
        },
        tx.client,
      );

      const reversalLines: RepackOrderLineRecord[] = [];
      const outputUnitCosts = new Map<string, string>();
      let lineNo = 0;
      for (const line of originalLines) {
        lineNo += 1;
        const sourceBatch = lockedBatches.get(line.batchId as string);
        if (sourceBatch === undefined) {
          throw new DomainValidationException('Reversal batch was not locked', {
            batchId: line.batchId,
          });
        }
        const isOriginalInput = line.direction === 'INPUT';
        const inserted = await this.repackOrderRepository.insertLine(
          {
            repackOrderId: reversal.id,
            direction: isOriginalInput ? 'OUTPUT' : 'INPUT',
            itemId: line.itemId,
            batchId: line.batchId,
            uomId: line.uomId,
            enteredQty: line.enteredQty,
            baseQty: line.baseQty,
            allocatedCost: isOriginalInput
              ? DecimalMath.toScaledString(
                  DecimalMath.mul(line.baseQty, sourceBatch.unitCost),
                  MONEY_SCALE,
                )
              : null,
            lineNo,
          },
          tx.client,
        );
        if (isOriginalInput) {
          outputUnitCosts.set(inserted.id, sourceBatch.unitCost);
        }
        reversalLines.push(inserted);
      }

      const posted = await this.postOrderInTransaction(reversal, reversalLines, tx, actorId, {
        outputUnitCosts,
      });

      await this.auditService.record(
        {
          entityType: 'repack_order',
          entityId: reversal.id,
          action: 'REPACK_ORDER_REVERSED',
          userId: actorId,
          newValues: {
            originalOrderId: original.id,
            originalDocNo: original.docNo,
            reversalOrderId: reversal.id,
            reversalDocNo: reversal.docNo,
          },
        },
        tx.client,
      );

      return posted;
    });
  }

  private async prepareLines(
    dto: CreateRepackOrderDto,
    client: PoolClient,
  ): Promise<PreparedRepackLine[]> {
    const itemCache = new Map<string, CatalogItem>();
    const prepared: PreparedRepackLine[] = [];

    for (let index = 0; index < dto.lines.length; index += 1) {
      const line = dto.lines[index]!;
      const item = await this.getStockedItem(line.itemId, client, itemCache);
      const uomId = line.uomId ?? item.baseUomId;
      const factor =
        uomId === item.baseUomId
          ? '1'
          : await this.catalogService.getConversionFactorByUom(item.id, uomId, client);
      const quantity = DecimalMath.of(line.quantity);
      if (!quantity.gt(0)) {
        throw new InvalidQuantityException('Quantity must be greater than zero', {
          itemId: line.itemId,
          lineNo: index + 1,
        });
      }
      const enteredQty = DecimalMath.toScaledString(quantity, QUANTITY_SCALE);
      const baseQty = DecimalMath.toScaledString(
        UomConversionService.convert(enteredQty, factor, 'TO_BASE'),
        QUANTITY_SCALE,
      );
      if (!DecimalMath.of(baseQty).gt(0)) {
        throw new InvalidQuantityException('Base quantity must be greater than zero', {
          itemId: line.itemId,
          lineNo: index + 1,
        });
      }

      if (line.direction === 'INPUT') {
        if (line.batchId === undefined) {
          throw new DomainValidationException('Input repack lines require a batchId', {
            lineNo: index + 1,
          });
        }
        const batch = await this.inventoryService.getBatch(line.batchId, client);
        assertBatchOwnership(batch, dto.warehouseId, line.itemId);
        prepared.push({
          direction: line.direction,
          itemId: line.itemId,
          batchId: line.batchId,
          uomId,
          enteredQty,
          baseQty,
          lineNo: index + 1,
        });
      } else {
        if (line.batchId !== undefined) {
          const batch = await this.inventoryService.getBatch(line.batchId, client);
          assertBatchOwnership(batch, dto.warehouseId, line.itemId);
        }
        prepared.push({
          direction: line.direction,
          itemId: line.itemId,
          batchId: line.batchId ?? null,
          uomId,
          enteredQty,
          baseQty,
          lineNo: index + 1,
        });
      }
    }

    assertBothDirections(prepared);
    const totalInputQty = sumQty(prepared.filter((line) => line.direction === 'INPUT'));
    const totalOutputQty = sumQty(prepared.filter((line) => line.direction === 'OUTPUT'));
    if (DecimalMath.compare(totalOutputQty, totalInputQty) > 0) {
      throw new DomainValidationException('Output quantity cannot exceed input quantity', {
        totalInputQty,
        totalOutputQty,
      });
    }
    return prepared;
  }

  private async postOrderInTransaction(
    order: RepackOrderRecord,
    lines: RepackOrderLineRecord[],
    tx: TransactionContext,
    actorId: string,
    reversalOptions?: ReversalPostingOptions,
  ): Promise<RepackOrderWithLines> {
    assertBothDirections(lines);
    const warehouse = await this.inventoryService.lockActiveWarehouse(order.warehouseId, tx.client);
    if (!warehouse.isActive) {
      throw new DomainValidationException('Warehouse is inactive', {
        warehouseId: order.warehouseId,
      });
    }

    const inputLines = lines.filter((line) => line.direction === 'INPUT');
    const outputLines = lines.filter((line) => line.direction === 'OUTPUT');
    for (const line of inputLines) {
      if (line.batchId === null) {
        throw new DomainValidationException('Input repack lines require a batchId', {
          lineId: line.id,
        });
      }
    }

    const knownBatchIds = Array.from(
      new Set(
        lines.map((line) => line.batchId).filter((batchId): batchId is string => batchId !== null),
      ),
    ).sort();
    const lockedBatches = new Map<string, InventoryBatchRecord>();
    for (const batchId of knownBatchIds) {
      lockedBatches.set(batchId, await this.inventoryService.lockBatch(batchId, tx.client));
    }

    const itemCache = new Map<string, CatalogItem>();
    const requestedByBatch = new Map<string, string>();
    for (const line of lines) {
      await this.getStockedItem(line.itemId, tx.client, itemCache);
      if (line.batchId === null) {
        continue;
      }
      const batch = lockedBatches.get(line.batchId);
      if (batch === undefined) {
        throw new DomainValidationException('Batch was not locked', { batchId: line.batchId });
      }
      assertBatchOwnership(batch, order.warehouseId, line.itemId);
      if (batch.status !== 'ACTIVE') {
        throw new DomainValidationException('Batch is not ACTIVE', {
          batchId: batch.id,
          status: batch.status,
        });
      }
      if (line.direction === 'INPUT') {
        requestedByBatch.set(
          batch.id,
          DecimalMath.toScaledString(
            DecimalMath.add(requestedByBatch.get(batch.id) ?? ZERO_QTY, line.baseQty),
            QUANTITY_SCALE,
          ),
        );
      }
    }

    for (const [batchId, requestedQty] of requestedByBatch) {
      const batch = lockedBatches.get(batchId);
      if (batch === undefined) {
        continue;
      }
      if (DecimalMath.compare(batch.remainingQty, requestedQty) < 0) {
        throw new InsufficientStockException(batch.remainingQty, requestedQty, {
          batchId: batch.id,
          orderId: order.id,
        });
      }
    }

    const totalInputQty = sumQty(inputLines);
    const totalOutputQty = sumQty(outputLines);
    const wastageQty =
      reversalOptions !== undefined
        ? ZERO_QTY
        : DecimalMath.toScaledString(
            DecimalMath.sub(totalInputQty, totalOutputQty),
            QUANTITY_SCALE,
          );
    if (reversalOptions === undefined && DecimalMath.isNegative(wastageQty)) {
      throw new DomainValidationException('Output quantity cannot exceed input quantity', {
        totalInputQty,
        totalOutputQty,
      });
    }

    let outputDetails = new Map<string, { allocatedCost: string; unitCost: string }>();
    if (reversalOptions !== undefined) {
      outputDetails = new Map();
      for (const line of outputLines) {
        const unitCost = reversalOptions.outputUnitCosts.get(line.id);
        if (unitCost === undefined) {
          throw new DomainValidationException('Reversal output cost basis is missing', {
            lineId: line.id,
          });
        }
        outputDetails.set(line.id, {
          allocatedCost:
            line.allocatedCost ??
            DecimalMath.toScaledString(DecimalMath.mul(line.baseQty, unitCost), MONEY_SCALE),
          unitCost,
        });
      }
    } else {
      let rawInputCost = DecimalMath.of('0');
      for (const line of inputLines) {
        const batch = lockedBatches.get(line.batchId as string);
        if (batch === undefined) {
          throw new DomainValidationException('Input batch was not locked', {
            batchId: line.batchId,
          });
        }
        rawInputCost = DecimalMath.add(rawInputCost, DecimalMath.mul(line.baseQty, batch.unitCost));
      }
      const totalInputCost = DecimalMath.toScaledString(rawInputCost, MONEY_SCALE);
      let allocatableCost = totalInputCost;
      if (
        order.wastageTreatment === 'EXPENSE' &&
        DecimalMath.of(wastageQty).gt(0) &&
        DecimalMath.of(totalInputQty).gt(0)
      ) {
        const wastageCost = DecimalMath.toScaledString(
          DecimalMath.div(DecimalMath.mul(totalInputCost, wastageQty), totalInputQty),
          MONEY_SCALE,
        );
        allocatableCost = DecimalMath.toScaledString(
          DecimalMath.sub(totalInputCost, wastageCost),
          MONEY_SCALE,
        );
      }

      outputDetails = new Map();
      let allocatedSoFar = DecimalMath.of('0');
      for (let index = 0; index < outputLines.length; index += 1) {
        const line = outputLines[index]!;
        const isLast = index === outputLines.length - 1;
        const share = isLast
          ? DecimalMath.sub(allocatableCost, allocatedSoFar)
          : DecimalMath.round(
              DecimalMath.div(DecimalMath.mul(allocatableCost, line.baseQty), totalOutputQty),
              MONEY_SCALE,
              Decimal.ROUND_DOWN,
            );
        allocatedSoFar = DecimalMath.add(allocatedSoFar, share);
        const allocatedCost = DecimalMath.toScaledString(share, MONEY_SCALE);
        const unitCost = DecimalMath.toScaledString(
          DecimalMath.div(allocatedCost, line.baseQty),
          COST_SCALE,
        );
        outputDetails.set(line.id, { allocatedCost, unitCost });
      }
    }

    const resolvedOutputs = new Map<string, ResolvedOutput>();
    const updatedLines = new Map<string, RepackOrderLineRecord>();
    for (const line of outputLines) {
      const detail = outputDetails.get(line.id);
      if (detail === undefined) {
        throw new DomainValidationException('Output cost allocation is missing', {
          lineId: line.id,
        });
      }
      let destinationBatchId: string;
      if (line.batchId !== null) {
        const batch = lockedBatches.get(line.batchId);
        if (batch === undefined) {
          throw new DomainValidationException('Output batch was not locked', {
            batchId: line.batchId,
          });
        }
        assertBatchOwnership(batch, order.warehouseId, line.itemId);
        if (batch.status !== 'ACTIVE') {
          throw new DomainValidationException('Output batch is not ACTIVE', {
            batchId: batch.id,
            status: batch.status,
          });
        }
        if (!DecimalMath.equals(batch.unitCost, detail.unitCost)) {
          throw new DomainValidationException(
            'Output batch unit cost does not match allocated cost',
            {
              batchId: batch.id,
              batchUnitCost: batch.unitCost,
              allocatedUnitCost: detail.unitCost,
            },
          );
        }
        destinationBatchId = batch.id;
      } else {
        const batch = await this.inventoryService.findOrCreateRepackOutputBatch(
          {
            warehouseId: order.warehouseId,
            itemId: line.itemId,
            batchNumber: `${order.docNo}-L${line.lineNo}`,
            unitCost: detail.unitCost,
            productionDate: null,
            expiryDate: null,
            quantity: line.baseQty,
          },
          tx.client,
        );
        destinationBatchId = batch.id;
      }
      const updated = await this.repackOrderRepository.saveLinePosting(
        line.id,
        destinationBatchId,
        detail.allocatedCost,
        tx.client,
      );
      updatedLines.set(updated.id, updated);
      resolvedOutputs.set(line.id, {
        batchId: destinationBatchId,
        allocatedCost: detail.allocatedCost,
        unitCost: detail.unitCost,
      });
    }

    let wasteRemaining = DecimalMath.of(wastageQty);
    for (const line of inputLines) {
      let outQty = DecimalMath.of(line.baseQty);
      let wasteQty = DecimalMath.of('0');
      if (reversalOptions === undefined && wasteRemaining.gt(0)) {
        wasteQty = DecimalMath.min(DecimalMath.of(line.baseQty), wasteRemaining);
        outQty = DecimalMath.sub(DecimalMath.of(line.baseQty), wasteQty);
        wasteRemaining = DecimalMath.sub(wasteRemaining, wasteQty);
      }
      if (outQty.gt(0)) {
        await this.inventoryService.issueFromBatch(
          {
            warehouseId: order.warehouseId,
            itemId: line.itemId,
            batchId: line.batchId as string,
            quantity: DecimalMath.toScaledString(outQty, QUANTITY_SCALE),
            movementType: 'REPACK_OUT',
            refId: order.id,
            sourceLineId: line.id,
            createdBy: actorId,
          },
          tx,
        );
      }
      if (wasteQty.gt(0)) {
        await this.inventoryService.issueFromBatch(
          {
            warehouseId: order.warehouseId,
            itemId: line.itemId,
            batchId: line.batchId as string,
            quantity: DecimalMath.toScaledString(wasteQty, QUANTITY_SCALE),
            movementType: 'REPACK_WASTE',
            refId: order.id,
            sourceLineId: line.id,
            createdBy: actorId,
          },
          tx,
        );
      }
    }

    for (const line of outputLines) {
      const resolved = resolvedOutputs.get(line.id);
      if (resolved === undefined) {
        throw new DomainValidationException('Output resolution is missing', { lineId: line.id });
      }
      await this.inventoryService.recordRepackInbound(
        {
          warehouseId: order.warehouseId,
          itemId: line.itemId,
          destinationBatchId: resolved.batchId,
          quantity: line.baseQty,
          unitCost: resolved.unitCost,
          refId: order.id,
          sourceLineId: line.id,
          createdBy: actorId,
        },
        tx,
      );
    }

    const posted = await this.repackOrderRepository.markPosted(order.id, tx.client);
    await this.auditService.record(
      {
        entityType: 'repack_order',
        entityId: order.id,
        action: 'REPACK_ORDER_POSTED',
        userId: actorId,
        newValues: {
          docNo: order.docNo,
          warehouseId: order.warehouseId,
          orderType: order.orderType,
          wastageTreatment: order.wastageTreatment,
          wastageQty: reversalOptions === undefined ? wastageQty : ZERO_QTY,
          lineCount: lines.length,
          reversesRepackOrderId: order.reversesRepackOrderId,
        },
      },
      tx.client,
    );

    const finalLines = lines.map((line) => updatedLines.get(line.id) ?? line);
    return { order: posted, lines: finalLines };
  }

  private async getStockedItem(
    itemId: string,
    client: PoolClient,
    cache: Map<string, CatalogItem>,
  ): Promise<CatalogItem> {
    const cached = cache.get(itemId);
    if (cached !== undefined) {
      this.assertStockedItem(cached);
      return cached;
    }
    const item = await this.catalogService.getItem(itemId, client);
    cache.set(itemId, item);
    this.assertStockedItem(item);
    return item;
  }

  private assertStockedItem(item: CatalogItem): void {
    if (!item.isActive) {
      throw new DomainValidationException('Item is inactive', { itemId: item.id });
    }
    if (item.itemType !== 'STOCKED') {
      throw new DomainValidationException('Repacking requires a STOCKED item', {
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

function assertBatchOwnership(
  batch: InventoryBatchRecord,
  warehouseId: string,
  itemId: string,
): void {
  if (batch.warehouseId !== warehouseId || batch.itemId !== itemId) {
    throw new DomainValidationException('Batch does not belong to the warehouse/item', {
      batchId: batch.id,
      warehouseId,
      itemId,
    });
  }
}

function assertBothDirections(
  lines: readonly (PreparedRepackLine | RepackOrderLineRecord)[],
): void {
  const hasInput = lines.some((line) => line.direction === 'INPUT');
  const hasOutput = lines.some((line) => line.direction === 'OUTPUT');
  if (!hasInput || !hasOutput) {
    throw new DomainValidationException('Repack order requires both INPUT and OUTPUT lines', {
      hasInput,
      hasOutput,
    });
  }
}

function sumQty(lines: readonly (PreparedRepackLine | RepackOrderLineRecord)[]): string {
  let total = DecimalMath.of(ZERO_QTY);
  for (const line of lines) {
    total = DecimalMath.add(total, line.baseQty);
  }
  return DecimalMath.toScaledString(total, QUANTITY_SCALE);
}
