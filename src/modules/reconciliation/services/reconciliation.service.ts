import { Inject, Injectable, Optional } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { DecimalMath } from '../../../common/decimal.math';
import { ReconciliationException } from '../../../common/exceptions/domain-exceptions';
import { OperationalMetricsService } from '../../../common/observability/operational-metrics.service';
import {
  RECONCILIATION_CHECKS,
  type PartyBalanceImpact,
  type PartyBalanceSnapshot,
  type ReconciliationDiscrepancy,
  type ReconciliationReport,
} from '../../../common/reconciliation/reconciliation.types';
import {
  TRANSACTION_RUNNER,
  type TransactionContext,
  type TransactionRunner,
} from '../../../common/transactions/transaction-runner';
import { InventoryService } from '../../inventory/services/inventory.service';
import { OpeningBalancesService } from '../../opening-balances/services/opening-balances.service';
import { PartiesService } from '../../parties/services/parties.service';
import { ProcurementService } from '../../procurement/services/procurement.service';
import { SalesService } from '../../sales/services/sales.service';
import { TreasuryService } from '../../treasury/services/treasury.service';

const MONEY_SCALE = 4;

@Injectable()
export class ReconciliationService {
  constructor(
    private readonly inventoryService: InventoryService,
    private readonly treasuryService: TreasuryService,
    private readonly salesService: SalesService,
    private readonly procurementService: ProcurementService,
    private readonly partiesService: PartiesService,
    private readonly openingBalancesService: OpeningBalancesService,
    @Inject(TRANSACTION_RUNNER) private readonly transactionRunner: TransactionRunner,
    @Optional() private readonly metricsService?: OperationalMetricsService,
  ) {}

  async run(): Promise<ReconciliationReport> {
    const startedAt = performance.now();
    const report = await this.transactionRunner.run(
      (tx: TransactionContext) => this.buildReport(tx.client),
      {
        isolationLevel: 'REPEATABLE READ',
        readOnly: true,
      },
    );
    const durationMs = Math.max(0, Math.round(performance.now() - startedAt));
    this.metricsService?.recordReconciliation(durationMs, report.ok);
    return { ...report, durationMs };
  }

  async assertReconciled(): Promise<ReconciliationReport> {
    const report = await this.run();
    if (!report.ok) {
      throw new ReconciliationException(
        `Reconciliation failed with ${report.discrepancies.length} discrepancies`,
        { checks: report.checks, discrepancies: report.discrepancies },
      );
    }
    return report;
  }

  private async buildReport(client: PoolClient): Promise<Omit<ReconciliationReport, 'durationMs'>> {
    const inventoryDiscrepancies = await this.inventoryService.reconcileBatches(client);
    const accountDiscrepancies = await this.treasuryService.reconcileAccounts(client);
    const documentDiscrepancies = await this.treasuryService.reconcileDocuments(client);
    const allocationTotals = await this.treasuryService.listEffectiveAllocationTotals(client);
    const paymentImpacts = await this.treasuryService.listPostedPartyPaymentImpacts(client);
    const cogsDiscrepancies = await this.salesService.reconcileCogs(client);
    const partySnapshots = await this.partiesService.listBalanceSnapshots(client);
    const salesPartyImpacts = await this.salesService.listPostedPartyBalanceImpacts(client);
    const purchasePartyImpacts =
      await this.procurementService.listPostedPartyBalanceImpacts(client);
    const openingBalancePartyImpacts =
      await this.openingBalancesService.listPostedPartyBalanceImpacts(client);
    const openingTreasuryDiscrepancies =
      await this.openingBalancesService.reconcileTreasuryDocuments(client);
    const salesPaidDiscrepancies = await this.salesService.reconcilePaidAmounts(
      allocationTotals,
      client,
    );
    const purchasePaidDiscrepancies = await this.procurementService.reconcilePaidAmounts(
      allocationTotals,
      client,
    );

    const partyDiscrepancies = reconcilePartyBalances(partySnapshots, [
      ...paymentImpacts,
      ...salesPartyImpacts,
      ...purchasePartyImpacts,
      ...openingBalancePartyImpacts,
    ]);

    const discrepancies = [
      ...inventoryDiscrepancies,
      ...accountDiscrepancies,
      ...documentDiscrepancies,
      ...openingTreasuryDiscrepancies,
      ...salesPaidDiscrepancies,
      ...purchasePaidDiscrepancies,
      ...partyDiscrepancies,
      ...cogsDiscrepancies,
    ].sort(compareDiscrepancies);

    const checks = RECONCILIATION_CHECKS.map((check) => {
      const discrepancyCount = discrepancies.filter((item) => item.check === check).length;
      return { check, ok: discrepancyCount === 0, discrepancyCount };
    });

    return {
      ok: discrepancies.length === 0,
      generatedAt: new Date().toISOString(),
      checks,
      discrepancies,
    };
  }
}

function reconcilePartyBalances(
  snapshots: readonly PartyBalanceSnapshot[],
  impacts: readonly PartyBalanceImpact[],
): ReconciliationDiscrepancy[] {
  const expectedByParty = new Map<string, string>();
  for (const impact of impacts) {
    const current = expectedByParty.get(impact.partyId);
    expectedByParty.set(
      impact.partyId,
      current === undefined ? impact.delta : DecimalMath.add(current, impact.delta).toString(),
    );
  }

  const snapshotsById = new Map(snapshots.map((snapshot) => [snapshot.partyId, snapshot]));
  const discrepancies: ReconciliationDiscrepancy[] = [];

  for (const snapshot of snapshots) {
    const expected = DecimalMath.toScaledString(
      expectedByParty.get(snapshot.partyId) ?? '0',
      MONEY_SCALE,
    );
    if (!DecimalMath.equals(snapshot.currentBalance, expected)) {
      discrepancies.push({
        check: 'party_balances',
        entityType: 'party',
        entityId: snapshot.partyId,
        expected,
        actual: DecimalMath.toScaledString(snapshot.currentBalance, MONEY_SCALE),
        message: `Party ${snapshot.code} current_balance does not match posted business documents`,
        details: { partyCode: snapshot.code },
      });
    }
  }

  for (const [partyId, expected] of expectedByParty) {
    if (!snapshotsById.has(partyId)) {
      discrepancies.push({
        check: 'party_balances',
        entityType: 'party',
        entityId: partyId,
        expected: DecimalMath.toScaledString(expected, MONEY_SCALE),
        actual: 'MISSING_PARTY',
        message: `Business documents reference missing party ${partyId}`,
      });
    }
  }

  return discrepancies;
}

function compareDiscrepancies(
  left: ReconciliationDiscrepancy,
  right: ReconciliationDiscrepancy,
): number {
  const checkDifference =
    RECONCILIATION_CHECKS.indexOf(left.check) - RECONCILIATION_CHECKS.indexOf(right.check);
  if (checkDifference !== 0) {
    return checkDifference;
  }
  const entityTypeDifference = left.entityType.localeCompare(right.entityType);
  if (entityTypeDifference !== 0) {
    return entityTypeDifference;
  }
  return left.entityId.localeCompare(right.entityId);
}
