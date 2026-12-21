import { Inject, Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { DecimalMath } from '../../../common/decimal.math';
import type {
  InvoiceAllocationTotal,
  PartyBalanceImpact,
  ReconciliationDiscrepancy,
} from '../../../common/reconciliation/reconciliation.types';
import {
  DomainValidationException,
  EntityNotFoundException,
} from '../../../common/exceptions/domain-exceptions';
import { resolveActorId } from '../../../common/transactions/actor';
import {
  TRANSACTION_RUNNER,
  type TransactionContext,
  type TransactionRunner,
} from '../../../common/transactions/transaction-runner';
import { UomConversionService } from '../../../common/uom/uom-conversion.service';
import { CatalogService } from '../../catalog/services/catalog.service';
import { InventoryService } from '../../inventory/services/inventory.service';
import { AuditService } from '../../audit/services/audit.service';
import { PartiesService } from '../../parties/services/parties.service';
import type { CreateSalesInvoiceDto } from '../dto/create-sales-invoice.dto';
import type { CreateSalesReturnDto } from '../dto/create-sales-return.dto';
import type {
  InvoicePaidAmountRecord,
  SalesAllocationDetail,
  SalesInvoiceCogsReconciliation,
  SalesInvoiceItemBatchRecord,
  SalesInvoiceRecord,
  SalesInvoiceWithLines,
  SalesReturnWithLines,
} from '../sales.types';
import { SalesRepository } from '../repositories/sales.repository';

const QUANTITY_SCALE = 6;
const MONEY_SCALE = 4;

function normalizePositive(value: string, field: string, scale: number): string {
  const amount = DecimalMath.of(value);
  if (!amount.gt(0)) {
    throw new DomainValidationException(`${field} must be greater than zero`, { field, value });
  }
  return DecimalMath.toScaledString(amount, scale);
}

function normalizeNonNegative(value: string, field: string, scale: number): string {
  const amount = DecimalMath.of(value);
  if (amount.isNegative()) {
    throw new DomainValidationException(`${field} must not be negative`, { field, value });
  }
  return DecimalMath.toScaledString(amount, scale);
}

function normalizeNotes(notes: string | undefined): string | null {
  if (notes === undefined) {
    return null;
  }
  const trimmed = notes.trim();
  return trimmed === '' ? null : trimmed;
}

function calculateReturnLineTotal(allocation: SalesAllocationDetail, baseQty: string): string {
  const saleValuePerBaseUnit = DecimalMath.div(
    allocation.salesInvoiceItemLineTotal,
    allocation.salesInvoiceItemBaseQty,
  );
  return DecimalMath.toScaledString(DecimalMath.mul(baseQty, saleValuePerBaseUnit), MONEY_SCALE);
}

function assertReturnWithinAllocation(
  allocation: SalesAllocationDetail,
  requestedBaseQty: string,
  previouslyReturned: string,
): void {
  const cumulative = DecimalMath.add(previouslyReturned, requestedBaseQty);
  if (cumulative.gt(allocation.deductedBaseQty)) {
    throw new DomainValidationException(
      'Cumulative returned quantity exceeds the sold allocation quantity',
      {
        salesInvoiceItemBatchId: allocation.id,
        sold: allocation.deductedBaseQty,
        alreadyReturned: previouslyReturned,
        requested: requestedBaseQty,
      },
    );
  }
}

function todayIsoDate(): string {
  return new Date().toISOString().slice(0, 10);
}

@Injectable()
export class SalesService {
  constructor(
    private readonly salesRepository: SalesRepository,
    private readonly catalogService: CatalogService,
    private readonly inventoryService: InventoryService,
    private readonly partiesService: PartiesService,
    @Inject(TRANSACTION_RUNNER) private readonly transactionRunner: TransactionRunner,
    private readonly auditService: AuditService,
  ) {}

  async createSalesInvoice(dto: CreateSalesInvoiceDto): Promise<SalesInvoiceWithLines> {
    return this.runInTransaction(undefined, async (tx: TransactionContext) => {
      const actorId = resolveActorId(tx, dto.createdBy);
      if (dto.customerId !== undefined) {
        const customer = await this.partiesService.findById(dto.customerId, tx.client);
        if (customer.type !== 'CUSTOMER' && customer.type !== 'BOTH') {
          throw new DomainValidationException(
            'Sales invoices require a customer party or a walk-in invoice without one',
            { customerId: dto.customerId, partyType: customer.type },
          );
        }
      }
      await this.inventoryService.getWarehouse(dto.warehouseId);

      const preparedLines: {
        itemId: string;
        itemUomId: string;
        enteredQty: string;
        baseQty: string;
        unitSellPrice: string;
        lineTotal: string;
      }[] = [];

      for (const line of dto.lines) {
        const item = await this.catalogService.getItem(line.itemId, tx.client);
        if (!item.isActive) {
          throw new DomainValidationException('Item is inactive', { itemId: line.itemId });
        }
        const factor = await this.catalogService.getConversionFactor(
          item.id,
          line.itemUomId,
          tx.client,
        );
        const enteredQty = normalizePositive(line.enteredQty, 'Entered quantity', QUANTITY_SCALE);
        const unitSellPrice = normalizeNonNegative(
          line.unitSellPrice,
          'Unit sell price',
          MONEY_SCALE,
        );

        preparedLines.push({
          itemId: item.id,
          itemUomId: line.itemUomId,
          enteredQty,
          baseQty: DecimalMath.toScaledString(
            UomConversionService.convert(enteredQty, factor, 'TO_BASE'),
            QUANTITY_SCALE,
          ),
          unitSellPrice,
          lineTotal: DecimalMath.toScaledString(
            DecimalMath.mul(enteredQty, unitSellPrice),
            MONEY_SCALE,
          ),
        });
      }

      const totalAmount = DecimalMath.toScaledString(
        DecimalMath.sum(preparedLines.map((line) => line.lineTotal)),
        MONEY_SCALE,
      );

      const invoice = await this.salesRepository.insertInvoice(
        {
          customerId: dto.customerId ?? null,
          warehouseId: dto.warehouseId,
          saleChannel: dto.saleChannel,
          invoiceDate: dto.invoiceDate,
          totalAmount,
          createdBy: actorId,
          notes: normalizeNotes(dto.notes),
        },
        tx.client,
      );

      const lines = [];
      for (const [index, prepared] of preparedLines.entries()) {
        lines.push(
          await this.salesRepository.insertInvoiceLine(
            {
              salesInvoiceId: invoice.id,
              itemId: prepared.itemId,
              itemUomId: prepared.itemUomId,
              enteredQty: prepared.enteredQty,
              baseQty: prepared.baseQty,
              unitSellPrice: prepared.unitSellPrice,
              lineTotal: prepared.lineTotal,
              lineNo: index + 1,
            },
            tx.client,
          ),
        );
      }

      await this.auditService.record(
        {
          entityType: 'sales_invoice',
          entityId: invoice.id,
          action: 'SALES_INVOICE_CREATED',
          userId: actorId,
          newValues: {
            docNo: invoice.docNo,
            customerId: invoice.customerId,
            warehouseId: invoice.warehouseId,
            totalAmount: invoice.totalAmount,
            lineCount: lines.length,
          },
        },
        tx.client,
      );

      return { invoice, lines, itemBatches: [] };
    });
  }

  /**
   * Posts a sales invoice: locks the header then the customer, allocates stock
   * per line through InventoryService FEFO (batches locked in FEFO order),
   * persists the batch allocations with per-allocation COGS, updates the
   * header COGS, marks the document POSTED, and increases the customer
   * receivable atomically.
   */
  async postSalesInvoice(
    invoiceId: string,
    context?: TransactionContext,
  ): Promise<SalesInvoiceWithLines> {
    return this.runInTransaction(context, async (tx: TransactionContext) => {
      const invoice = await this.salesRepository.lockInvoiceForUpdate(invoiceId, tx.client);
      if (invoice === null) {
        throw new EntityNotFoundException('Sales invoice', invoiceId);
      }
      if (invoice.status !== 'DRAFT') {
        throw new DomainValidationException('Only DRAFT sales invoices can be posted', {
          invoiceId,
          status: invoice.status,
        });
      }

      if (invoice.customerId !== null) {
        await this.partiesService.lockForUpdate(invoice.customerId, tx.client);
      }

      const lines = await this.salesRepository.listInvoiceLines(invoice.id, tx.client);
      if (lines.length === 0) {
        throw new DomainValidationException('Sales invoice has no lines', { invoiceId });
      }

      const actorId = resolveActorId(tx, invoice.createdBy);
      const itemBatches: SalesInvoiceItemBatchRecord[] = [];
      let totalCogs = DecimalMath.of('0');

      for (const line of lines) {
        const item = await this.catalogService.getItem(line.itemId, tx.client);
        if (item.itemType !== 'STOCKED') {
          continue;
        }

        const allocationResult = await this.inventoryService.issueStockFefo(
          {
            warehouseId: invoice.warehouseId,
            itemId: line.itemId,
            quantity: line.baseQty,
            movementType: 'SALES_OUT',
            refId: invoice.id,
            sourceLineId: line.id,
            createdBy: invoice.createdBy,
          },
          tx,
        );

        const allocatedTotal = allocationResult.allocations.reduce(
          (sum, allocation) => DecimalMath.add(sum, allocation.qty),
          DecimalMath.of('0'),
        );
        if (!DecimalMath.equals(allocatedTotal, line.baseQty)) {
          throw new DomainValidationException(
            'FEFO allocation total does not match the sales line base quantity',
            {
              salesInvoiceItemId: line.id,
              baseQty: line.baseQty,
              allocated: allocatedTotal.toString(),
            },
          );
        }

        for (const allocation of allocationResult.allocations) {
          const lineCogs = DecimalMath.toScaledString(
            DecimalMath.mul(allocation.qty, allocation.unitCost),
            MONEY_SCALE,
          );
          itemBatches.push(
            await this.salesRepository.insertItemBatch(
              {
                salesInvoiceItemId: line.id,
                batchId: allocation.batchId,
                deductedBaseQty: DecimalMath.toScaledString(allocation.qty, QUANTITY_SCALE),
                unitCostPrice: allocation.unitCost,
                lineCogs,
              },
              tx.client,
            ),
          );
          totalCogs = DecimalMath.add(totalCogs, lineCogs);
        }
      }

      await this.salesRepository.updateTotalCogs(
        invoice.id,
        DecimalMath.toScaledString(totalCogs, MONEY_SCALE),
        tx.client,
      );
      const posted = await this.salesRepository.markInvoicePosted(invoice.id, tx.client);

      if (invoice.customerId !== null) {
        await this.partiesService.adjustBalance(invoice.customerId, posted.totalAmount, tx.client);
      }
      await this.auditService.record(
        {
          entityType: 'sales_invoice',
          entityId: posted.id,
          action: 'SALES_INVOICE_POSTED',
          userId: actorId,
          newValues: {
            docNo: posted.docNo,
            customerId: posted.customerId,
            warehouseId: posted.warehouseId,
            totalAmount: posted.totalAmount,
          },
        },
        tx.client,
      );

      return { invoice: posted, lines, itemBatches };
    });
  }

  async createSalesReturn(dto: CreateSalesReturnDto): Promise<SalesReturnWithLines> {
    return this.runInTransaction(undefined, async (tx: TransactionContext) => {
      const actorId = resolveActorId(tx, dto.createdBy);
      const invoice = await this.salesRepository.findInvoiceById(dto.salesInvoiceId, tx.client);
      if (invoice === null) {
        throw new EntityNotFoundException('Sales invoice', dto.salesInvoiceId);
      }
      if (invoice.status !== 'POSTED') {
        throw new DomainValidationException('Sales returns require a POSTED sales invoice', {
          salesInvoiceId: invoice.id,
          status: invoice.status,
        });
      }

      let totalAmount = DecimalMath.of('0');
      const preparedLines: {
        salesInvoiceItemBatchId: string;
        baseQty: string;
        lineTotal: string;
        lineNo: number;
      }[] = [];
      const allocationsById = new Map<string, SalesAllocationDetail>();
      const requestedByAllocation = new Map<string, string>();

      for (const [index, line] of dto.lines.entries()) {
        let allocation = allocationsById.get(line.salesInvoiceItemBatchId);
        if (allocation === undefined) {
          const loaded = await this.salesRepository.findItemBatchDetailById(
            line.salesInvoiceItemBatchId,
            tx.client,
          );
          if (loaded === null) {
            throw new EntityNotFoundException(
              'Sales invoice item batch',
              line.salesInvoiceItemBatchId,
            );
          }
          allocation = loaded;
          allocationsById.set(allocation.id, allocation);
        }
        if (allocation.salesInvoiceId !== invoice.id) {
          throw new DomainValidationException(
            'Return line must reference an allocation on the same sales invoice',
            {
              salesInvoiceItemBatchId: allocation.id,
              salesInvoiceId: invoice.id,
            },
          );
        }

        const baseQty = normalizePositive(line.baseQty, 'Return base quantity', QUANTITY_SCALE);
        const lineTotal = calculateReturnLineTotal(allocation, baseQty);
        totalAmount = DecimalMath.add(totalAmount, lineTotal);
        const requested = DecimalMath.add(requestedByAllocation.get(allocation.id) ?? '0', baseQty);
        requestedByAllocation.set(
          allocation.id,
          DecimalMath.toScaledString(requested, QUANTITY_SCALE),
        );

        preparedLines.push({
          salesInvoiceItemBatchId: allocation.id,
          baseQty,
          lineTotal,
          lineNo: index + 1,
        });
      }

      for (const [allocationId, requestedBaseQty] of requestedByAllocation) {
        const allocation = allocationsById.get(allocationId);
        if (allocation === undefined) {
          throw new EntityNotFoundException('Sales invoice item batch', allocationId);
        }
        const previouslyReturned = await this.salesRepository.sumPostedReturnedBaseQty(
          allocation.id,
          tx.client,
        );
        assertReturnWithinAllocation(allocation, requestedBaseQty, previouslyReturned);
      }

      const salesReturn = await this.salesRepository.insertReturn(
        {
          salesInvoiceId: invoice.id,
          returnDate: dto.returnDate ?? todayIsoDate(),
          totalAmount: DecimalMath.toScaledString(totalAmount, MONEY_SCALE),
          createdBy: actorId,
          notes: normalizeNotes(dto.notes),
        },
        tx.client,
      );

      const lines = [];
      for (const prepared of preparedLines) {
        lines.push(
          await this.salesRepository.insertReturnLine(
            { salesReturnId: salesReturn.id, ...prepared },
            tx.client,
          ),
        );
      }

      await this.auditService.record(
        {
          entityType: 'sales_return',
          entityId: salesReturn.id,
          action: 'SALES_RETURN_CREATED',
          userId: actorId,
          newValues: {
            docNo: salesReturn.docNo,
            salesInvoiceId: salesReturn.salesInvoiceId,
            totalAmount: salesReturn.totalAmount,
            lineCount: lines.length,
          },
        },
        tx.client,
      );

      return { salesReturn, lines };
    });
  }

  /**
   * Posts a sales return: locks the return header, the original invoice header,
   * and the customer, validates cumulative returned quantities across all lines
   * per allocation, restores stock to the original usable batch through
   * InventoryService.recordSalesReturnInbound, then marks the return POSTED and
   * reduces the customer receivable atomically. Posted invoice rows are never
   * mutated.
   */
  async postSalesReturn(
    returnId: string,
    context?: TransactionContext,
  ): Promise<SalesReturnWithLines> {
    return this.runInTransaction(context, async (tx: TransactionContext) => {
      const salesReturn = await this.salesRepository.lockReturnForUpdate(returnId, tx.client);
      if (salesReturn === null) {
        throw new EntityNotFoundException('Sales return', returnId);
      }
      if (salesReturn.status !== 'DRAFT') {
        throw new DomainValidationException('Only DRAFT sales returns can be posted', {
          returnId,
          status: salesReturn.status,
        });
      }

      const invoice = await this.salesRepository.lockInvoiceForUpdate(
        salesReturn.salesInvoiceId,
        tx.client,
      );
      if (invoice === null) {
        throw new EntityNotFoundException('Sales invoice', salesReturn.salesInvoiceId);
      }

      if (invoice.customerId !== null) {
        await this.partiesService.lockForUpdate(invoice.customerId, tx.client);
      }

      const lines = await this.salesRepository.listReturnLines(salesReturn.id, tx.client);
      if (lines.length === 0) {
        throw new DomainValidationException('Sales return has no lines', { returnId });
      }
      const actorId = resolveActorId(tx, salesReturn.createdBy);
      const allocationsById = new Map<string, SalesAllocationDetail>();
      const requestedByAllocation = new Map<string, string>();

      for (const line of lines) {
        let allocation = allocationsById.get(line.salesInvoiceItemBatchId);
        if (allocation === undefined) {
          const loaded = await this.salesRepository.findItemBatchDetailById(
            line.salesInvoiceItemBatchId,
            tx.client,
          );
          if (loaded === null) {
            throw new EntityNotFoundException(
              'Sales invoice item batch',
              line.salesInvoiceItemBatchId,
            );
          }
          allocation = loaded;
          allocationsById.set(allocation.id, allocation);
        }
        if (allocation.salesInvoiceId !== invoice.id) {
          throw new DomainValidationException(
            'Return line must reference an allocation on the same sales invoice',
            { salesInvoiceItemBatchId: allocation.id, salesInvoiceId: invoice.id },
          );
        }

        const requested = DecimalMath.add(
          requestedByAllocation.get(allocation.id) ?? '0',
          line.baseQty,
        );
        requestedByAllocation.set(
          allocation.id,
          DecimalMath.toScaledString(requested, QUANTITY_SCALE),
        );
      }

      for (const [allocationId, requestedBaseQty] of requestedByAllocation) {
        const allocation = allocationsById.get(allocationId);
        if (allocation === undefined) {
          throw new EntityNotFoundException('Sales invoice item batch', allocationId);
        }
        const previouslyReturned = await this.salesRepository.sumPostedReturnedBaseQty(
          allocation.id,
          tx.client,
        );
        assertReturnWithinAllocation(allocation, requestedBaseQty, previouslyReturned);
      }

      for (const line of lines) {
        const allocation = allocationsById.get(line.salesInvoiceItemBatchId);
        if (allocation === undefined) {
          throw new EntityNotFoundException(
            'Sales invoice item batch',
            line.salesInvoiceItemBatchId,
          );
        }
        await this.inventoryService.recordSalesReturnInbound(
          {
            warehouseId: invoice.warehouseId,
            itemId: allocation.itemId,
            originalBatchId: allocation.batchId,
            quantity: line.baseQty,
            unitCost: allocation.unitCostPrice,
            fallbackBatchNumber: `${salesReturn.docNo}-L${line.lineNo}`,
            refId: salesReturn.id,
            sourceLineId: line.id,
            createdBy: salesReturn.createdBy,
          },
          tx,
        );
      }

      const posted = await this.salesRepository.markReturnPosted(salesReturn.id, tx.client);

      if (invoice.customerId !== null) {
        await this.partiesService.adjustBalance(
          invoice.customerId,
          DecimalMath.of(posted.totalAmount).neg().toString(),
          tx.client,
        );
      }
      await this.auditService.record(
        {
          entityType: 'sales_return',
          entityId: posted.id,
          action: 'SALES_RETURN_POSTED',
          userId: actorId,
          newValues: {
            docNo: posted.docNo,
            salesInvoiceId: posted.salesInvoiceId,
            totalAmount: posted.totalAmount,
          },
        },
        tx.client,
      );

      return { salesReturn: posted, lines };
    });
  }

  /**
   * Applies a payment allocation to an invoice's materialized paid_amount.
   * Intended for TreasuryService once payment posting is wired across modules.
   */
  async applyPaymentAllocation(
    invoiceId: string,
    allocatedAmount: string,
    context?: TransactionContext,
  ): Promise<SalesInvoiceRecord> {
    return this.runInTransaction(context, async (tx: TransactionContext) => {
      const invoice = await this.salesRepository.lockInvoiceForUpdate(invoiceId, tx.client);
      if (invoice === null) {
        throw new EntityNotFoundException('Sales invoice', invoiceId);
      }

      const amount = normalizePositive(allocatedAmount, 'Allocated amount', MONEY_SCALE);
      const paidAmount = DecimalMath.add(invoice.paidAmount, amount);
      if (paidAmount.gt(invoice.totalAmount)) {
        throw new DomainValidationException('Paid amount would exceed invoice total', {
          invoiceId,
          paidAmount: paidAmount.toString(),
          totalAmount: invoice.totalAmount,
        });
      }

      return this.salesRepository.updatePaidAmount(
        invoice.id,
        DecimalMath.toScaledString(paidAmount, MONEY_SCALE),
        tx.client,
      );
    });
  }

  async reversePaymentAllocation(
    invoiceId: string,
    allocatedAmount: string,
    context?: TransactionContext,
  ): Promise<SalesInvoiceRecord> {
    return this.runInTransaction(context, async (tx: TransactionContext) => {
      const invoice = await this.salesRepository.lockInvoiceForUpdate(invoiceId, tx.client);
      if (invoice === null) {
        throw new EntityNotFoundException('Sales invoice', invoiceId);
      }

      const amount = normalizePositive(allocatedAmount, 'Allocated amount', MONEY_SCALE);
      const paidAmount = DecimalMath.sub(invoice.paidAmount, amount);
      if (paidAmount.isNegative()) {
        throw new DomainValidationException('Paid amount would become negative', {
          invoiceId,
          paidAmount: paidAmount.toString(),
        });
      }

      return this.salesRepository.updatePaidAmount(
        invoice.id,
        DecimalMath.toScaledString(paidAmount, MONEY_SCALE),
        tx.client,
      );
    });
  }

  async getSalesInvoice(invoiceId: string): Promise<SalesInvoiceWithLines> {
    const invoice = await this.salesRepository.findInvoiceById(invoiceId);
    if (invoice === null) {
      throw new EntityNotFoundException('Sales invoice', invoiceId);
    }
    const lines = await this.salesRepository.listInvoiceLines(invoiceId);
    const itemBatches = await this.salesRepository.listItemBatchesByInvoice(invoiceId);
    return { invoice, lines, itemBatches };
  }

  async getSalesReturn(returnId: string): Promise<SalesReturnWithLines> {
    const salesReturn = await this.salesRepository.findReturnById(returnId);
    if (salesReturn === null) {
      throw new EntityNotFoundException('Sales return', returnId);
    }
    const lines = await this.salesRepository.listReturnLines(returnId);
    return { salesReturn, lines };
  }

  private runInTransaction<T>(
    context: TransactionContext | undefined,
    work: (tx: TransactionContext) => Promise<T>,
  ): Promise<T> {
    return context === undefined ? this.transactionRunner.run(work) : work(context);
  }
  async reconcilePaidAmounts(
    allocationTotals: readonly InvoiceAllocationTotal[],
    client?: PoolClient,
  ): Promise<ReconciliationDiscrepancy[]> {
    const expectedByInvoice = new Map<string, string>();
    for (const total of allocationTotals) {
      if (total.invoiceType === 'SALES') {
        expectedByInvoice.set(total.invoiceId, total.netAmount);
      }
    }
    const invoices: InvoicePaidAmountRecord[] =
      await this.salesRepository.listInvoicePaidAmounts(client);
    const invoicesById = new Map(invoices.map((invoice) => [invoice.id, invoice.paidAmount]));
    const discrepancies: ReconciliationDiscrepancy[] = [];
    for (const invoice of invoices) {
      const expected = expectedByInvoice.get(invoice.id) ?? '0';
      if (!DecimalMath.equals(invoice.paidAmount, expected)) {
        discrepancies.push({
          check: 'invoice_paid_amounts',
          entityType: 'sales_invoice',
          entityId: invoice.id,
          expected: DecimalMath.toScaledString(expected, MONEY_SCALE),
          actual: DecimalMath.toScaledString(invoice.paidAmount, MONEY_SCALE),
          message: `Sales invoice ${invoice.id} paid_amount does not match effective payment allocations`,
        });
      }
    }
    for (const [invoiceId, expected] of expectedByInvoice) {
      if (!invoicesById.has(invoiceId)) {
        discrepancies.push({
          check: 'invoice_paid_amounts',
          entityType: 'sales_invoice',
          entityId: invoiceId,
          expected: DecimalMath.toScaledString(expected, MONEY_SCALE),
          actual: 'MISSING_INVOICE',
          message: `Payment allocations reference missing sales invoice ${invoiceId}`,
        });
      }
    }
    return discrepancies;
  }

  async reconcileCogs(client?: PoolClient): Promise<ReconciliationDiscrepancy[]> {
    const invoices: SalesInvoiceCogsReconciliation[] =
      await this.salesRepository.listInvoiceCogsReconciliation(client);
    const discrepancies: ReconciliationDiscrepancy[] = [];
    for (const invoice of invoices) {
      if (!DecimalMath.equals(invoice.totalCogs, invoice.computedCogs)) {
        discrepancies.push({
          check: 'sales_cogs',
          entityType: 'sales_invoice',
          entityId: invoice.id,
          expected: DecimalMath.toScaledString(invoice.computedCogs, MONEY_SCALE),
          actual: DecimalMath.toScaledString(invoice.totalCogs, MONEY_SCALE),
          message: `Sales invoice ${invoice.id} total_cogs does not match item-batch COGS`,
        });
      }
    }
    return discrepancies;
  }

  async listPostedPartyBalanceImpacts(client?: PoolClient): Promise<PartyBalanceImpact[]> {
    return this.salesRepository.listPostedPartyBalanceImpacts(client);
  }
}
