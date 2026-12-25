import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { DecimalMath } from '../../../common/decimal.math';
import {
  DomainValidationException,
  EntityNotFoundException,
} from '../../../common/exceptions/domain-exceptions';
import type {
  PartyBalanceImpact,
  ReconciliationDiscrepancy,
} from '../../../common/reconciliation/reconciliation.types';
import { resolveActorId } from '../../../common/transactions/actor';
import {
  TRANSACTION_RUNNER,
  type TransactionContext,
  type TransactionRunner,
} from '../../../common/transactions/transaction-runner';
import { AuditService } from '../../audit/services/audit.service';
import { InventoryService } from '../../inventory/services/inventory.service';
import { PartiesService } from '../../parties/services/parties.service';
import type { PartyType } from '../../parties/parties.types';
import { TreasuryService } from '../../treasury/services/treasury.service';
import type { CreateOpeningBalanceDto } from '../dto/create-opening-balance.dto';
import type { ReverseOpeningBalanceDto } from '../dto/reverse-opening-balance.dto';
import type {
  OpeningBalancePartyLineRecord,
  OpeningBalanceRecord,
  OpeningBalanceStockLineRecord,
  OpeningBalanceTreasuryLineRecord,
  OpeningBalanceWithLines,
  OpeningPartyDirection,
  OpeningTreasuryDirection,
} from '../opening-balances.types';
import { OpeningBalancesRepository } from '../repositories/opening-balances.repository';

const MONEY_SCALE = 4;

function todayIsoDate(): string {
  return new Date().toISOString().slice(0, 10);
}

function normalizeNotes(value: string | undefined): string | null {
  if (value === undefined || value.trim() === '') {
    return null;
  }
  return value.trim();
}

function normalizePositiveMoney(value: string, field: string): string {
  const amount = DecimalMath.of(value);
  if (!amount.gt(0)) {
    throw new DomainValidationException(`${field} must be greater than zero`, { field, value });
  }
  return DecimalMath.toScaledString(amount, MONEY_SCALE);
}

function assertPartyLineCompatibility(type: PartyType, direction: OpeningPartyDirection): void {
  if (
    (direction === 'RECEIVABLE' && type !== 'CUSTOMER' && type !== 'BOTH') ||
    (direction === 'PAYABLE' && type !== 'SUPPLIER' && type !== 'BOTH')
  ) {
    throw new DomainValidationException(
      `Party type ${type} cannot carry a ${direction} opening balance`,
      {
        partyType: type,
        direction,
      },
    );
  }
}

function oppositePartyDirection(direction: OpeningPartyDirection): OpeningPartyDirection {
  return direction === 'RECEIVABLE' ? 'PAYABLE' : 'RECEIVABLE';
}

function oppositeTreasuryDirection(direction: OpeningTreasuryDirection): OpeningTreasuryDirection {
  return direction === 'IN' ? 'OUT' : 'IN';
}

function mapValue<K, V>(map: Map<K, V>, key: K, label: string): V {
  const value = map.get(key);
  if (value === undefined) {
    throw new Error(`Missing ${label} for ${String(key)}`);
  }
  return value;
}

interface PreparedPartyLine {
  id: string;
  lineNo: number;
  partyId: string;
  direction: OpeningPartyDirection;
  amount: string;
}

interface PreparedTreasuryLine {
  id: string;
  lineNo: number;
  accountId: string;
  direction: OpeningTreasuryDirection;
  amount: string;
}

@Injectable()
export class OpeningBalancesService {
  constructor(
    private readonly openingBalancesRepository: OpeningBalancesRepository,
    private readonly inventoryService: InventoryService,
    private readonly partiesService: PartiesService,
    private readonly treasuryService: TreasuryService,
    private readonly auditService: AuditService,
    @Inject(TRANSACTION_RUNNER) private readonly transactionRunner: TransactionRunner,
  ) {}

  async createOpeningBalance(dto: CreateOpeningBalanceDto): Promise<OpeningBalanceWithLines> {
    return this.transactionRunner.run(async (tx: TransactionContext) => {
      const actorId = resolveActorId(tx, dto.createdBy);
      const stockInputs = dto.stockLines ?? [];
      const partyInputs = dto.partyLines ?? [];
      const treasuryInputs = dto.treasuryLines ?? [];
      if (stockInputs.length + partyInputs.length + treasuryInputs.length === 0) {
        throw new DomainValidationException('Opening balance must contain at least one line');
      }

      const header = await this.openingBalancesRepository.insertOpeningBalance(
        {
          effectiveDate: dto.effectiveDate ?? todayIsoDate(),
          status: 'POSTED',
          createdBy: actorId,
          notes: normalizeNotes(dto.notes),
          reversesOpeningBalanceId: null,
        },
        tx.client,
      );

      const stockLines: OpeningBalanceStockLineRecord[] = [];
      for (const [index, input] of stockInputs.entries()) {
        const lineId = randomUUID();
        const posted = await this.inventoryService.recordOpeningBalanceLine(
          {
            warehouseId: input.warehouseId,
            itemId: input.itemId,
            batchNumber: input.batchNumber,
            uomId: input.uomId,
            quantity: input.quantity,
            unitCost: input.unitCost,
            productionDate: input.productionDate,
            expiryDate: input.expiryDate,
            refId: header.id,
            sourceLineId: lineId,
            createdBy: actorId,
          },
          tx,
        );
        const line = await this.openingBalancesRepository.insertStockLine(
          {
            id: lineId,
            openingBalanceId: header.id,
            lineNo: index + 1,
            warehouseId: input.warehouseId,
            itemId: input.itemId,
            batchId: posted.movement.batchId,
            uomId: posted.uomId,
            enteredQty: posted.enteredQty,
            baseQty: posted.baseQty,
            unitCost: posted.unitCost,
            movementId: posted.movement.id,
            reversesLineId: null,
          },
          tx.client,
        );
        stockLines.push(line);
      }

      const preparedPartyLines: PreparedPartyLine[] = partyInputs.map((input, index) => ({
        id: randomUUID(),
        lineNo: index + 1,
        partyId: input.partyId,
        direction: input.direction,
        amount: normalizePositiveMoney(input.amount, 'Party opening amount'),
      }));
      const orderedPartyLines = [...preparedPartyLines].sort(
        (left, right) => left.partyId.localeCompare(right.partyId) || left.lineNo - right.lineNo,
      );
      const recordedPartyLines = new Map<string, OpeningBalancePartyLineRecord>();
      for (const line of orderedPartyLines) {
        const party = await this.partiesService.lockForUpdate(line.partyId, tx.client);
        assertPartyLineCompatibility(party.type, line.direction);
        const delta =
          line.direction === 'RECEIVABLE'
            ? DecimalMath.of(line.amount)
            : DecimalMath.of(line.amount).neg();
        await this.partiesService.adjustBalance(
          line.partyId,
          DecimalMath.toScaledString(delta, MONEY_SCALE),
          tx.client,
        );
        const inserted = await this.openingBalancesRepository.insertPartyLine(
          {
            id: line.id,
            openingBalanceId: header.id,
            lineNo: line.lineNo,
            partyId: line.partyId,
            direction: line.direction,
            amount: line.amount,
            reversesLineId: null,
          },
          tx.client,
        );
        recordedPartyLines.set(line.id, inserted);
      }
      const partyLines = preparedPartyLines.map((line) =>
        mapValue(recordedPartyLines, line.id, 'party line'),
      );

      const preparedTreasuryLines: PreparedTreasuryLine[] = treasuryInputs.map((input, index) => ({
        id: randomUUID(),
        lineNo: index + 1,
        accountId: input.accountId,
        direction: input.direction,
        amount: normalizePositiveMoney(input.amount, 'Treasury opening amount'),
      }));
      const orderedTreasuryLines = [...preparedTreasuryLines].sort(
        (left, right) =>
          left.accountId.localeCompare(right.accountId) || left.lineNo - right.lineNo,
      );
      const recordedTreasuryLines = new Map<string, OpeningBalanceTreasuryLineRecord>();
      for (const line of orderedTreasuryLines) {
        const transaction = await this.treasuryService.postOpeningBalanceLine(
          {
            accountId: line.accountId,
            direction: line.direction,
            amount: line.amount,
            refId: header.id,
            sourceLineId: line.id,
            createdBy: actorId,
            reversesTransactionId: null,
          },
          tx,
        );
        const inserted = await this.openingBalancesRepository.insertTreasuryLine(
          {
            id: line.id,
            openingBalanceId: header.id,
            lineNo: line.lineNo,
            accountId: line.accountId,
            direction: line.direction,
            amount: line.amount,
            transactionId: transaction.id,
            reversesLineId: null,
          },
          tx.client,
        );
        recordedTreasuryLines.set(line.id, inserted);
      }
      const treasuryLines = preparedTreasuryLines.map((line) =>
        mapValue(recordedTreasuryLines, line.id, 'treasury line'),
      );

      await this.auditService.record(
        {
          entityType: 'opening_balance',
          entityId: header.id,
          action: 'OPENING_BALANCE_POSTED',
          userId: actorId,
          newValues: {
            docNo: header.docNo,
            effectiveDate: header.effectiveDate,
            stockLineCount: stockLines.length,
            partyLineCount: partyLines.length,
            treasuryLineCount: treasuryLines.length,
            notes: header.notes,
          },
        },
        tx.client,
      );

      return { openingBalance: header, stockLines, partyLines, treasuryLines };
    });
  }

  async getOpeningBalance(id: string): Promise<OpeningBalanceWithLines> {
    const openingBalance = await this.findHeaderOrThrow(id);
    const stockLines = await this.openingBalancesRepository.listStockLines(id);
    const partyLines = await this.openingBalancesRepository.listPartyLines(id);
    const treasuryLines = await this.openingBalancesRepository.listTreasuryLines(id);
    return { openingBalance, stockLines, partyLines, treasuryLines };
  }

  async reverseOpeningBalance(
    id: string,
    dto: ReverseOpeningBalanceDto = {},
  ): Promise<OpeningBalanceWithLines> {
    return this.transactionRunner.run(async (tx: TransactionContext) => {
      const actorId = resolveActorId(tx, dto.createdBy);
      const original = await this.openingBalancesRepository.lockById(id, tx.client);
      if (original === null) {
        throw new EntityNotFoundException('Opening balance', id);
      }
      if (original.reversesOpeningBalanceId !== null) {
        throw new DomainValidationException('An opening balance reversal cannot be reversed', {
          openingBalanceId: id,
        });
      }
      const existingReversalId = await this.openingBalancesRepository.findReversalId(
        original.id,
        tx.client,
      );
      if (existingReversalId !== null) {
        throw new DomainValidationException('Opening balance has already been reversed', {
          openingBalanceId: id,
          existingReversalId,
        });
      }

      const originalStockLines = await this.openingBalancesRepository.listStockLines(
        original.id,
        tx.client,
      );
      const originalPartyLines = await this.openingBalancesRepository.listPartyLines(
        original.id,
        tx.client,
      );
      const originalTreasuryLines = await this.openingBalancesRepository.listTreasuryLines(
        original.id,
        tx.client,
      );

      const notes =
        dto.notes === undefined || dto.notes.trim() === ''
          ? `Reversal of ${original.docNo}`
          : dto.notes.trim();
      const reversal = await this.openingBalancesRepository.insertOpeningBalance(
        {
          effectiveDate: todayIsoDate(),
          status: 'POSTED',
          createdBy: actorId,
          notes,
          reversesOpeningBalanceId: original.id,
        },
        tx.client,
      );

      const reversalStockLineIds = new Map(
        originalStockLines.map((line) => [line.id, randomUUID()]),
      );
      const recordedStockLines = new Map<string, OpeningBalanceStockLineRecord>();
      const orderedStockLines = [...originalStockLines].sort(
        (left, right) => left.batchId.localeCompare(right.batchId) || left.lineNo - right.lineNo,
      );
      for (const originalLine of orderedStockLines) {
        const reversalLineId = mapValue(
          reversalStockLineIds,
          originalLine.id,
          'reversal stock line id',
        );
        const movement = await this.inventoryService.reverseOpeningBalanceMovement(
          {
            movementId: originalLine.movementId,
            refId: reversal.id,
            sourceLineId: reversalLineId,
            createdBy: actorId,
          },
          tx,
        );
        const inserted = await this.openingBalancesRepository.insertStockLine(
          {
            id: reversalLineId,
            openingBalanceId: reversal.id,
            lineNo: originalLine.lineNo,
            warehouseId: originalLine.warehouseId,
            itemId: originalLine.itemId,
            batchId: originalLine.batchId,
            uomId: originalLine.uomId,
            enteredQty: originalLine.enteredQty,
            baseQty: originalLine.baseQty,
            unitCost: originalLine.unitCost,
            movementId: movement.id,
            reversesLineId: originalLine.id,
          },
          tx.client,
        );
        recordedStockLines.set(originalLine.id, inserted);
      }
      const stockLines = originalStockLines.map((line) =>
        mapValue(recordedStockLines, line.id, 'reversal stock line'),
      );

      const reversalPartyLineIds = new Map(
        originalPartyLines.map((line) => [line.id, randomUUID()]),
      );
      const recordedPartyLines = new Map<string, OpeningBalancePartyLineRecord>();
      const orderedPartyLines = [...originalPartyLines].sort(
        (left, right) => left.partyId.localeCompare(right.partyId) || left.lineNo - right.lineNo,
      );
      for (const originalLine of orderedPartyLines) {
        const reversalLineId = mapValue(
          reversalPartyLineIds,
          originalLine.id,
          'reversal party line id',
        );
        await this.partiesService.lockForUpdate(originalLine.partyId, tx.client);
        const direction = oppositePartyDirection(originalLine.direction);
        const delta =
          direction === 'RECEIVABLE'
            ? DecimalMath.of(originalLine.amount)
            : DecimalMath.of(originalLine.amount).neg();
        await this.partiesService.adjustBalance(
          originalLine.partyId,
          DecimalMath.toScaledString(delta, MONEY_SCALE),
          tx.client,
        );
        const inserted = await this.openingBalancesRepository.insertPartyLine(
          {
            id: reversalLineId,
            openingBalanceId: reversal.id,
            lineNo: originalLine.lineNo,
            partyId: originalLine.partyId,
            direction,
            amount: originalLine.amount,
            reversesLineId: originalLine.id,
          },
          tx.client,
        );
        recordedPartyLines.set(originalLine.id, inserted);
      }
      const partyLines = originalPartyLines.map((line) =>
        mapValue(recordedPartyLines, line.id, 'reversal party line'),
      );

      const reversalTreasuryLineIds = new Map(
        originalTreasuryLines.map((line) => [line.id, randomUUID()]),
      );
      const recordedTreasuryLines = new Map<string, OpeningBalanceTreasuryLineRecord>();
      const orderedTreasuryLines = [...originalTreasuryLines].sort(
        (left, right) =>
          left.accountId.localeCompare(right.accountId) || left.lineNo - right.lineNo,
      );
      for (const originalLine of orderedTreasuryLines) {
        const reversalLineId = mapValue(
          reversalTreasuryLineIds,
          originalLine.id,
          'reversal treasury line id',
        );
        const direction = oppositeTreasuryDirection(originalLine.direction);
        const transaction = await this.treasuryService.postOpeningBalanceLine(
          {
            accountId: originalLine.accountId,
            direction,
            amount: originalLine.amount,
            refId: reversal.id,
            sourceLineId: reversalLineId,
            createdBy: actorId,
            reversesTransactionId: originalLine.transactionId,
          },
          tx,
        );
        const inserted = await this.openingBalancesRepository.insertTreasuryLine(
          {
            id: reversalLineId,
            openingBalanceId: reversal.id,
            lineNo: originalLine.lineNo,
            accountId: originalLine.accountId,
            direction,
            amount: originalLine.amount,
            transactionId: transaction.id,
            reversesLineId: originalLine.id,
          },
          tx.client,
        );
        recordedTreasuryLines.set(originalLine.id, inserted);
      }
      const treasuryLines = originalTreasuryLines.map((line) =>
        mapValue(recordedTreasuryLines, line.id, 'reversal treasury line'),
      );

      await this.auditService.record(
        {
          entityType: 'opening_balance',
          entityId: reversal.id,
          action: 'OPENING_BALANCE_REVERSED',
          userId: actorId,
          newValues: {
            originalOpeningBalanceId: original.id,
            reversalOpeningBalanceId: reversal.id,
            docNo: reversal.docNo,
            stockLineCount: stockLines.length,
            partyLineCount: partyLines.length,
            treasuryLineCount: treasuryLines.length,
            notes,
          },
        },
        tx.client,
      );

      return { openingBalance: reversal, stockLines, partyLines, treasuryLines };
    });
  }

  async listPostedPartyBalanceImpacts(client?: PoolClient): Promise<PartyBalanceImpact[]> {
    return this.openingBalancesRepository.listPostedPartyBalanceImpacts(client);
  }

  async reconcileTreasuryDocuments(client?: PoolClient): Promise<ReconciliationDiscrepancy[]> {
    const rows = await this.openingBalancesRepository.listTreasuryReconciliationRows(client);
    const orphans = await this.openingBalancesRepository.listTreasuryOrphanRows(client);
    const discrepancies: ReconciliationDiscrepancy[] = [];

    for (const row of rows) {
      const expectedTxnType = row.direction === 'IN' ? 'CASH_IN' : 'CASH_OUT';
      const expectedSigned =
        row.direction === 'IN' ? DecimalMath.of(row.amount) : DecimalMath.of(row.amount).neg();
      const details = {
        openingBalanceId: row.openingBalanceId,
        lineId: row.lineId,
        lineNo: row.lineNo,
        transactionId: row.transactionId,
      };

      if (row.transactionRefType !== 'OPENING_BALANCE') {
        discrepancies.push({
          check: 'treasury_documents',
          entityType: 'opening_balance',
          entityId: row.openingBalanceId,
          expected: 'OPENING_BALANCE',
          actual: row.transactionRefType,
          message: 'Opening balance treasury line transaction has an unexpected reference type',
          details,
        });
      }
      if (row.transactionRefId !== row.openingBalanceId) {
        discrepancies.push({
          check: 'treasury_documents',
          entityType: 'opening_balance',
          entityId: row.openingBalanceId,
          expected: row.openingBalanceId,
          actual: row.transactionRefId ?? 'NULL',
          message: 'Opening balance treasury line transaction references a different document',
          details,
        });
      }
      if (row.transactionSourceLineId !== row.lineId) {
        discrepancies.push({
          check: 'treasury_documents',
          entityType: 'opening_balance',
          entityId: row.openingBalanceId,
          expected: row.lineId,
          actual: row.transactionSourceLineId ?? 'NULL',
          message: 'Opening balance treasury line transaction references a different line',
          details,
        });
      }
      if (row.transactionAccountId !== row.accountId) {
        discrepancies.push({
          check: 'treasury_documents',
          entityType: 'opening_balance',
          entityId: row.openingBalanceId,
          expected: row.accountId,
          actual: row.transactionAccountId,
          message:
            'Opening balance treasury line transaction account does not match the line account',
          details,
        });
      }
      if (row.transactionTxnType !== expectedTxnType) {
        discrepancies.push({
          check: 'treasury_documents',
          entityType: 'opening_balance',
          entityId: row.openingBalanceId,
          expected: expectedTxnType,
          actual: row.transactionTxnType,
          message:
            'Opening balance treasury line transaction type does not match the line direction',
          details,
        });
      }
      if (!DecimalMath.equals(row.transactionAmountSigned, expectedSigned)) {
        discrepancies.push({
          check: 'treasury_documents',
          entityType: 'opening_balance',
          entityId: row.openingBalanceId,
          expected: DecimalMath.toScaledString(expectedSigned, MONEY_SCALE),
          actual: DecimalMath.toScaledString(row.transactionAmountSigned, MONEY_SCALE),
          message:
            'Opening balance treasury line transaction amount does not match the line amount',
          details,
        });
      }
    }

    for (const orphan of orphans) {
      discrepancies.push({
        check: 'treasury_documents',
        entityType: 'treasury_transaction',
        entityId: orphan.transactionId,
        expected: 'NO_ORPHAN',
        actual: `OPENING_BALANCE:${orphan.refId ?? 'NULL'}`,
        message: 'Treasury transaction references an opening balance without a matching line',
        details: {
          refType: 'OPENING_BALANCE',
          refId: orphan.refId,
          sourceLineId: orphan.sourceLineId,
        },
      });
    }

    return discrepancies;
  }

  private async findHeaderOrThrow(id: string): Promise<OpeningBalanceRecord> {
    const openingBalance = await this.openingBalancesRepository.findById(id);
    if (openingBalance === null) {
      throw new EntityNotFoundException('Opening balance', id);
    }
    return openingBalance;
  }
}
