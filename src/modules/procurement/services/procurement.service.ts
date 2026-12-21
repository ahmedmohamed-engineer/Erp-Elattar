import { Inject, Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { Decimal, DecimalMath } from '../../../common/decimal.math';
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
import type { CreatePurchaseInvoiceDto } from '../dto/create-purchase-invoice.dto';
import type { CreatePurchaseReturnDto } from '../dto/create-purchase-return.dto';
import type {
  LandedCostMethod,
  PurchaseInvoicePaidAmountRecord,
  PurchaseInvoiceLineRecord,
  PurchaseInvoiceRecord,
  PurchaseInvoiceWithLines,
  PurchaseReturnLineRecord,
  PurchaseReturnWithLines,
} from '../procurement.types';
import { ProcurementRepository } from '../repositories/procurement.repository';

const QUANTITY_SCALE = 6;
const MONEY_SCALE = 4;
const COST_SCALE = 6;

interface PreparedInvoiceLine {
  itemId: string;
  itemUomId: string;
  enteredQty: string;
  unitPrice: string;
  baseQty: string;
  factor: string;
  lineValue: Decimal;
}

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

function todayIsoDate(): string {
  return new Date().toISOString().slice(0, 10);
}

@Injectable()
export class ProcurementService {
  constructor(
    private readonly procurementRepository: ProcurementRepository,
    private readonly catalogService: CatalogService,
    private readonly inventoryService: InventoryService,
    private readonly partiesService: PartiesService,
    @Inject(TRANSACTION_RUNNER) private readonly transactionRunner: TransactionRunner,
    private readonly auditService: AuditService,
  ) {}

  async createPurchaseInvoice(dto: CreatePurchaseInvoiceDto): Promise<PurchaseInvoiceWithLines> {
    return this.runInTransaction(undefined, async (tx: TransactionContext) => {
      const actorId = resolveActorId(tx, dto.createdBy);
      const supplier = await this.partiesService.findById(dto.supplierId, tx.client);
      if (supplier.type !== 'SUPPLIER' && supplier.type !== 'BOTH') {
        throw new DomainValidationException('Purchase invoices require a supplier party', {
          supplierId: dto.supplierId,
          partyType: supplier.type,
        });
      }
      await this.inventoryService.getWarehouse(dto.warehouseId);

      const landedCostExtra =
        dto.landedCostExtra === undefined
          ? DecimalMath.toScaledString('0', MONEY_SCALE)
          : normalizeNonNegative(dto.landedCostExtra, 'Landed cost', MONEY_SCALE);
      const landedCostMethod: LandedCostMethod = dto.landedCostMethod ?? 'NONE';

      if (landedCostMethod === 'BY_WEIGHT') {
        throw new DomainValidationException(
          'BY_WEIGHT landed cost requires weight data that is not available',
          { landedCostMethod },
        );
      }
      if (landedCostMethod === 'NONE' && !DecimalMath.of(landedCostExtra).isZero()) {
        throw new DomainValidationException(
          'landedCostExtra requires a landed cost method other than NONE',
          { landedCostExtra },
        );
      }

      const preparedLines: PreparedInvoiceLine[] = [];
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
        const unitPrice = normalizeNonNegative(line.unitPrice, 'Unit price', MONEY_SCALE);
        const baseQty = DecimalMath.toScaledString(
          UomConversionService.convert(enteredQty, factor, 'TO_BASE'),
          QUANTITY_SCALE,
        );

        preparedLines.push({
          itemId: item.id,
          itemUomId: line.itemUomId,
          enteredQty,
          unitPrice,
          baseQty,
          factor,
          lineValue: DecimalMath.mul(enteredQty, unitPrice),
        });
      }

      const linesTotal = preparedLines.reduce(
        (sum, line) => DecimalMath.add(sum, line.lineValue),
        DecimalMath.of('0'),
      );
      const totalAmount = DecimalMath.toScaledString(
        DecimalMath.add(linesTotal, landedCostExtra),
        MONEY_SCALE,
      );
      const allocations = this.allocateLandedCost(landedCostExtra, landedCostMethod, preparedLines);

      const invoice = await this.procurementRepository.insertInvoice(
        {
          supplierId: dto.supplierId,
          warehouseId: dto.warehouseId,
          invoiceDate: dto.invoiceDate,
          totalAmount,
          landedCostExtra,
          landedCostMethod,
          createdBy: actorId,
          notes: normalizeNotes(dto.notes),
        },
        tx.client,
      );

      const lines: PurchaseInvoiceLineRecord[] = [];
      for (const [index, prepared] of preparedLines.entries()) {
        const allocated = allocations[index] ?? DecimalMath.toScaledString('0', MONEY_SCALE);
        const effectiveBaseCost = DecimalMath.toScaledString(
          DecimalMath.add(
            DecimalMath.div(prepared.unitPrice, prepared.factor),
            DecimalMath.div(allocated, prepared.baseQty),
          ),
          COST_SCALE,
        );

        lines.push(
          await this.procurementRepository.insertInvoiceLine(
            {
              purchaseInvoiceId: invoice.id,
              itemId: prepared.itemId,
              itemUomId: prepared.itemUomId,
              enteredQty: prepared.enteredQty,
              baseQty: prepared.baseQty,
              unitPrice: prepared.unitPrice,
              allocatedLandedCost: allocated,
              effectiveBaseCost,
              lineNo: index + 1,
            },
            tx.client,
          ),
        );
      }

      await this.auditService.record(
        {
          entityType: 'purchase_invoice',
          entityId: invoice.id,
          action: 'PURCHASE_INVOICE_CREATED',
          userId: actorId,
          newValues: {
            docNo: invoice.docNo,
            supplierId: invoice.supplierId,
            warehouseId: invoice.warehouseId,
            totalAmount: invoice.totalAmount,
            lineCount: lines.length,
          },
        },
        tx.client,
      );

      return { invoice, lines };
    });
  }

  /**
   * Posts a purchase invoice: locks the header then the supplier, creates one
   * inbound layer per STOCKED line through InventoryService, attaches the
   * batch to each line, marks the document POSTED, and increases the supplier
   * payable atomically.
   */
  async postPurchaseInvoice(
    invoiceId: string,
    context?: TransactionContext,
  ): Promise<PurchaseInvoiceWithLines> {
    return this.runInTransaction(context, async (tx: TransactionContext) => {
      const invoice = await this.procurementRepository.lockInvoiceForUpdate(invoiceId, tx.client);
      if (invoice === null) {
        throw new EntityNotFoundException('Purchase invoice', invoiceId);
      }
      if (invoice.status !== 'DRAFT') {
        throw new DomainValidationException('Only DRAFT purchase invoices can be posted', {
          invoiceId,
          status: invoice.status,
        });
      }

      await this.partiesService.lockForUpdate(invoice.supplierId, tx.client);

      const lines = await this.procurementRepository.listInvoiceLines(invoice.id, tx.client);
      if (lines.length === 0) {
        throw new DomainValidationException('Purchase invoice has no lines', { invoiceId });
      }

      const actorId = resolveActorId(tx, invoice.createdBy);

      const postedLines: PurchaseInvoiceLineRecord[] = [];
      for (const line of lines) {
        const item = await this.catalogService.getItem(line.itemId, tx.client);
        if (item.itemType !== 'STOCKED') {
          postedLines.push(line);
          continue;
        }

        const movement = await this.inventoryService.recordInbound(
          {
            warehouseId: invoice.warehouseId,
            itemId: line.itemId,
            quantity: line.baseQty,
            unitCost: line.effectiveBaseCost,
            batchNumber: `${invoice.docNo}-L${line.lineNo}`,
            movementType: 'PURCHASE_IN',
            refId: invoice.id,
            sourceLineId: line.id,
            createdBy: invoice.createdBy,
          },
          tx,
        );

        postedLines.push(
          await this.procurementRepository.setInvoiceLineBatch(
            line.id,
            movement.batchId,
            tx.client,
          ),
        );
      }

      const posted = await this.procurementRepository.markInvoicePosted(invoice.id, tx.client);
      await this.partiesService.adjustBalance(
        invoice.supplierId,
        DecimalMath.of(invoice.totalAmount).neg().toString(),
        tx.client,
      );
      await this.auditService.record(
        {
          entityType: 'purchase_invoice',
          entityId: posted.id,
          action: 'PURCHASE_INVOICE_POSTED',
          userId: actorId,
          newValues: {
            docNo: posted.docNo,
            supplierId: posted.supplierId,
            warehouseId: posted.warehouseId,
            totalAmount: posted.totalAmount,
          },
        },
        tx.client,
      );

      return { invoice: posted, lines: postedLines };
    });
  }

  async createPurchaseReturn(dto: CreatePurchaseReturnDto): Promise<PurchaseReturnWithLines> {
    return this.runInTransaction(undefined, async (tx: TransactionContext) => {
      const actorId = resolveActorId(tx, dto.createdBy);
      const invoice = await this.procurementRepository.findInvoiceById(
        dto.purchaseInvoiceId,
        tx.client,
      );
      if (invoice === null) {
        throw new EntityNotFoundException('Purchase invoice', dto.purchaseInvoiceId);
      }
      if (invoice.status !== 'POSTED') {
        throw new DomainValidationException('Purchase returns require a POSTED purchase invoice', {
          purchaseInvoiceId: invoice.id,
          status: invoice.status,
        });
      }

      const invoiceLines = await this.procurementRepository.listInvoiceLines(invoice.id, tx.client);
      const invoiceLinesById = new Map(invoiceLines.map((line) => [line.id, line]));

      let totalAmount = DecimalMath.of('0');
      const preparedLines = dto.lines.map((line, index) => {
        const original = invoiceLinesById.get(line.purchaseInvoiceItemId);
        if (original === undefined) {
          throw new DomainValidationException(
            'Return line must reference a line on the same purchase invoice',
            { purchaseInvoiceItemId: line.purchaseInvoiceItemId, purchaseInvoiceId: invoice.id },
          );
        }
        if (original.batchId === null) {
          throw new DomainValidationException('Original purchase line has no inventory batch', {
            purchaseInvoiceItemId: original.id,
          });
        }

        const baseQty = normalizePositive(line.baseQty, 'Return base quantity', QUANTITY_SCALE);
        const lineTotal = DecimalMath.toScaledString(
          DecimalMath.mul(baseQty, original.effectiveBaseCost),
          MONEY_SCALE,
        );
        totalAmount = DecimalMath.add(totalAmount, lineTotal);

        return {
          purchaseInvoiceItemId: original.id,
          batchId: original.batchId,
          baseQty,
          lineTotal,
          lineNo: index + 1,
        };
      });

      const purchaseReturn = await this.procurementRepository.insertReturn(
        {
          purchaseInvoiceId: invoice.id,
          returnDate: dto.returnDate ?? todayIsoDate(),
          totalAmount: DecimalMath.toScaledString(totalAmount, MONEY_SCALE),
          createdBy: actorId,
          notes: normalizeNotes(dto.notes),
        },
        tx.client,
      );

      const lines: PurchaseReturnLineRecord[] = [];
      for (const prepared of preparedLines) {
        lines.push(
          await this.procurementRepository.insertReturnLine(
            { purchaseReturnId: purchaseReturn.id, ...prepared },
            tx.client,
          ),
        );
      }

      await this.auditService.record(
        {
          entityType: 'purchase_return',
          entityId: purchaseReturn.id,
          action: 'PURCHASE_RETURN_CREATED',
          userId: actorId,
          newValues: {
            docNo: purchaseReturn.docNo,
            purchaseInvoiceId: purchaseReturn.purchaseInvoiceId,
            totalAmount: purchaseReturn.totalAmount,
            lineCount: lines.length,
          },
        },
        tx.client,
      );

      return { purchaseReturn, lines };
    });
  }

  /**
   * Posts a purchase return: locks the return header, the original invoice
   * header, and the supplier, validates cumulative returned quantities, issues
   * the stock from the original batches through InventoryService, then marks
   * the return POSTED and reduces the supplier payable atomically.
   */
  async postPurchaseReturn(
    returnId: string,
    context?: TransactionContext,
  ): Promise<PurchaseReturnWithLines> {
    return this.runInTransaction(context, async (tx: TransactionContext) => {
      const purchaseReturn = await this.procurementRepository.lockReturnForUpdate(
        returnId,
        tx.client,
      );
      if (purchaseReturn === null) {
        throw new EntityNotFoundException('Purchase return', returnId);
      }
      if (purchaseReturn.status !== 'DRAFT') {
        throw new DomainValidationException('Only DRAFT purchase returns can be posted', {
          returnId,
          status: purchaseReturn.status,
        });
      }

      const invoice = await this.procurementRepository.lockInvoiceForUpdate(
        purchaseReturn.purchaseInvoiceId,
        tx.client,
      );
      if (invoice === null) {
        throw new EntityNotFoundException('Purchase invoice', purchaseReturn.purchaseInvoiceId);
      }

      await this.partiesService.lockForUpdate(invoice.supplierId, tx.client);

      const lines = await this.procurementRepository.listReturnLines(purchaseReturn.id, tx.client);
      if (lines.length === 0) {
        throw new DomainValidationException('Purchase return has no lines', { returnId });
      }
      const actorId = resolveActorId(tx, purchaseReturn.createdBy);

      const invoiceLines = await this.procurementRepository.listInvoiceLines(invoice.id, tx.client);
      const invoiceLinesById = new Map(invoiceLines.map((line) => [line.id, line]));

      for (const line of lines) {
        const original = invoiceLinesById.get(line.purchaseInvoiceItemId);
        if (original === undefined) {
          throw new DomainValidationException(
            'Return line must reference a line on the same purchase invoice',
            { purchaseInvoiceItemId: line.purchaseInvoiceItemId, purchaseInvoiceId: invoice.id },
          );
        }

        const previouslyReturned = await this.procurementRepository.sumPostedReturnedBaseQty(
          original.id,
          tx.client,
        );
        const cumulative = DecimalMath.add(previouslyReturned, line.baseQty);
        if (cumulative.gt(original.baseQty)) {
          throw new DomainValidationException(
            'Cumulative returned quantity exceeds purchased quantity',
            {
              purchaseInvoiceItemId: original.id,
              purchased: original.baseQty,
              alreadyReturned: previouslyReturned,
              requested: line.baseQty,
            },
          );
        }

        await this.inventoryService.issueFromBatch(
          {
            warehouseId: invoice.warehouseId,
            itemId: original.itemId,
            batchId: line.batchId,
            quantity: line.baseQty,
            movementType: 'PURCHASE_RETURN_OUT',
            refId: purchaseReturn.id,
            sourceLineId: line.id,
            createdBy: purchaseReturn.createdBy,
          },
          tx,
        );
      }

      const posted = await this.procurementRepository.markReturnPosted(
        purchaseReturn.id,
        tx.client,
      );
      await this.partiesService.adjustBalance(invoice.supplierId, posted.totalAmount, tx.client);
      await this.auditService.record(
        {
          entityType: 'purchase_return',
          entityId: posted.id,
          action: 'PURCHASE_RETURN_POSTED',
          userId: actorId,
          newValues: {
            docNo: posted.docNo,
            purchaseInvoiceId: posted.purchaseInvoiceId,
            totalAmount: posted.totalAmount,
          },
        },
        tx.client,
      );

      return { purchaseReturn: posted, lines };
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
  ): Promise<PurchaseInvoiceRecord> {
    return this.runInTransaction(context, async (tx: TransactionContext) => {
      const invoice = await this.procurementRepository.lockInvoiceForUpdate(invoiceId, tx.client);
      if (invoice === null) {
        throw new EntityNotFoundException('Purchase invoice', invoiceId);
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

      return this.procurementRepository.updatePaidAmount(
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
  ): Promise<PurchaseInvoiceRecord> {
    return this.runInTransaction(context, async (tx: TransactionContext) => {
      const invoice = await this.procurementRepository.lockInvoiceForUpdate(invoiceId, tx.client);
      if (invoice === null) {
        throw new EntityNotFoundException('Purchase invoice', invoiceId);
      }

      const amount = normalizePositive(allocatedAmount, 'Allocated amount', MONEY_SCALE);
      const paidAmount = DecimalMath.sub(invoice.paidAmount, amount);
      if (paidAmount.isNegative()) {
        throw new DomainValidationException('Paid amount would become negative', {
          invoiceId,
          paidAmount: paidAmount.toString(),
        });
      }

      return this.procurementRepository.updatePaidAmount(
        invoice.id,
        DecimalMath.toScaledString(paidAmount, MONEY_SCALE),
        tx.client,
      );
    });
  }

  async getPurchaseInvoice(invoiceId: string): Promise<PurchaseInvoiceWithLines> {
    const invoice = await this.procurementRepository.findInvoiceById(invoiceId);
    if (invoice === null) {
      throw new EntityNotFoundException('Purchase invoice', invoiceId);
    }
    const lines = await this.procurementRepository.listInvoiceLines(invoiceId);
    return { invoice, lines };
  }

  async getPurchaseReturn(returnId: string): Promise<PurchaseReturnWithLines> {
    const purchaseReturn = await this.procurementRepository.findReturnById(returnId);
    if (purchaseReturn === null) {
      throw new EntityNotFoundException('Purchase return', returnId);
    }
    const lines = await this.procurementRepository.listReturnLines(returnId);
    return { purchaseReturn, lines };
  }

  private allocateLandedCost(
    extra: string,
    method: LandedCostMethod,
    lines: readonly PreparedInvoiceLine[],
  ): string[] {
    const extraAmount = DecimalMath.of(extra);
    const allocations = lines.map(() => DecimalMath.toScaledString('0', MONEY_SCALE));
    if (extraAmount.isZero() || method === 'NONE') {
      return allocations;
    }

    const weights = lines.map((line) =>
      method === 'BY_QUANTITY' ? DecimalMath.of(line.enteredQty) : line.lineValue,
    );
    const totalWeight = DecimalMath.sum(weights);
    if (!totalWeight.gt(0)) {
      throw new DomainValidationException('Cannot allocate landed cost with a zero total weight', {
        method,
      });
    }

    let allocated = DecimalMath.of('0');
    lines.forEach((_line, index) => {
      const weight = weights[index] ?? DecimalMath.of('0');
      const isLast = index === lines.length - 1;
      const share = isLast
        ? DecimalMath.sub(extraAmount, allocated)
        : DecimalMath.round(
            DecimalMath.div(DecimalMath.mul(extraAmount, weight), totalWeight),
            MONEY_SCALE,
            Decimal.ROUND_DOWN,
          );
      allocations[index] = DecimalMath.toScaledString(share, MONEY_SCALE);
      allocated = DecimalMath.add(allocated, share);
    });

    return allocations;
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
      if (total.invoiceType === 'PURCHASE') {
        expectedByInvoice.set(total.invoiceId, total.netAmount);
      }
    }
    const invoices: PurchaseInvoicePaidAmountRecord[] =
      await this.procurementRepository.listInvoicePaidAmounts(client);
    const invoicesById = new Map(invoices.map((invoice) => [invoice.id, invoice.paidAmount]));
    const discrepancies: ReconciliationDiscrepancy[] = [];
    for (const invoice of invoices) {
      const expected = expectedByInvoice.get(invoice.id) ?? '0';
      if (!DecimalMath.equals(invoice.paidAmount, expected)) {
        discrepancies.push({
          check: 'invoice_paid_amounts',
          entityType: 'purchase_invoice',
          entityId: invoice.id,
          expected: DecimalMath.toScaledString(expected, MONEY_SCALE),
          actual: DecimalMath.toScaledString(invoice.paidAmount, MONEY_SCALE),
          message: `Purchase invoice ${invoice.id} paid_amount does not match effective payment allocations`,
        });
      }
    }
    for (const [invoiceId, expected] of expectedByInvoice) {
      if (!invoicesById.has(invoiceId)) {
        discrepancies.push({
          check: 'invoice_paid_amounts',
          entityType: 'purchase_invoice',
          entityId: invoiceId,
          expected: DecimalMath.toScaledString(expected, MONEY_SCALE),
          actual: 'MISSING_INVOICE',
          message: `Payment allocations reference missing purchase invoice ${invoiceId}`,
        });
      }
    }
    return discrepancies;
  }

  async listPostedPartyBalanceImpacts(client?: PoolClient): Promise<PartyBalanceImpact[]> {
    return this.procurementRepository.listPostedPartyBalanceImpacts(client);
  }
}
