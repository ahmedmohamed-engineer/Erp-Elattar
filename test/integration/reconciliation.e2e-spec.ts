import type { Server } from 'node:http';
import type { INestApplication } from '@nestjs/common';
import type { QueryResultRow } from 'pg';
import request from 'supertest';
import { OperationalMetricsService } from '../../src/common/observability/operational-metrics.service';
import { RECONCILIATION_CHECKS } from '../../src/common/reconciliation/reconciliation.types';
import { DatabaseService } from '../../src/database/database.service';
import { ProcurementService } from '../../src/modules/procurement/services/procurement.service';
import { ReconciliationService } from '../../src/modules/reconciliation/services/reconciliation.service';
import { SalesService } from '../../src/modules/sales/services/sales.service';
import { TreasuryService } from '../../src/modules/treasury/services/treasury.service';
import {
  requireRow,
  seedActor,
  seedCategory,
  seedItem,
  seedParty,
  seedUom,
  seedWarehouse,
  type SeededActor,
} from '../db/fixtures';
import { createIntegrationDatabase, type IntegrationDatabase } from '../db/harness';
import { createIntegrationApp } from '../db/test-app';

interface CleanScenario {
  accountId: string;
  batchId: string;
  customerId: string;
  salesInvoiceId: string;
  fundingPaymentId: string;
  salesPaymentId: string;
}

describe('Reconciliation (integration)', () => {
  let app: INestApplication;
  let db: IntegrationDatabase;
  let reconciliationService: ReconciliationService;
  let procurementService: ProcurementService;
  let salesService: SalesService;
  let treasuryService: TreasuryService;
  let actor: SeededActor;
  let warehouseId: string;
  let supplierId: string;
  let customerId: string;
  let itemId: string;
  let itemUomId: string;

  beforeAll(async () => {
    db = await createIntegrationDatabase();
    app = await createIntegrationApp();
    reconciliationService = app.get(ReconciliationService);
    procurementService = app.get(ProcurementService);
    salesService = app.get(SalesService);
    treasuryService = app.get(TreasuryService);
  });

  beforeEach(async () => {
    await db.reset();
    actor = await seedActor(db);
    const categoryId = await seedCategory(db, { code: 'REC-CAT' });
    const uomId = await seedUom(db, { code: 'PCS', dimension: 'COUNT' });
    const item = await seedItem(db, { categoryId, baseUomId: uomId, sku: 'REC-SKU' });
    itemId = item.itemId;
    itemUomId = item.baseItemUomId;
    warehouseId = await seedWarehouse(db, { code: 'REC-WH' });
    supplierId = await seedParty(db, { code: 'REC-SUP', type: 'SUPPLIER' });
    customerId = await seedParty(db, { code: 'REC-CUS', type: 'CUSTOMER' });
  });

  afterAll(async () => {
    if (app !== undefined) await app.close();
    await DatabaseService.closeInstance();
    if (db !== undefined) await db.close();
  });

  async function seedCleanScenario(): Promise<CleanScenario> {
    const account = await treasuryService.createFinancialAccount({
      code: 'REC-CASH',
      nameAr: 'Reconciliation Cash',
      type: 'CASH',
    });
    const funding = await treasuryService.createPayment({
      direction: 'IN',
      accountId: account.id,
      amount: '1000',
      createdBy: actor.userId,
    });
    await treasuryService.postPayment(funding.id);

    const purchaseCreated = await procurementService.createPurchaseInvoice({
      supplierId,
      warehouseId,
      invoiceDate: '2026-02-01',
      createdBy: actor.userId,
      lines: [
        {
          itemId,
          itemUomId,
          enteredQty: '5',
          unitPrice: '10',
        },
      ],
    });
    const purchasePosted = await procurementService.postPurchaseInvoice(purchaseCreated.invoice.id);
    const batchId = purchasePosted.lines[0]?.batchId;
    if (batchId === null || batchId === undefined) {
      throw new Error('Expected posted purchase invoice batch');
    }

    const purchasePayment = await treasuryService.createPayment({
      direction: 'OUT',
      partyId: supplierId,
      accountId: account.id,
      amount: '30',
      createdBy: actor.userId,
    });
    await treasuryService.allocatePayment(purchasePayment.id, {
      invoiceType: 'PURCHASE',
      invoiceId: purchasePosted.invoice.id,
      allocatedAmount: '30',
    });
    await treasuryService.postPayment(purchasePayment.id);

    const salesCreated = await salesService.createSalesInvoice({
      customerId,
      warehouseId,
      saleChannel: 'RETAIL',
      invoiceDate: '2026-02-02',
      createdBy: actor.userId,
      lines: [
        {
          itemId,
          itemUomId,
          enteredQty: '2',
          unitSellPrice: '30',
        },
      ],
    });
    const salesPosted = await salesService.postSalesInvoice(salesCreated.invoice.id);

    const salesPayment = await treasuryService.createPayment({
      direction: 'IN',
      partyId: customerId,
      accountId: account.id,
      amount: '25',
      createdBy: actor.userId,
    });
    await treasuryService.allocatePayment(salesPayment.id, {
      invoiceType: 'SALES',
      invoiceId: salesPosted.invoice.id,
      allocatedAmount: '25',
    });
    await treasuryService.postPayment(salesPayment.id);

    return {
      accountId: account.id,
      batchId,
      customerId,
      salesInvoiceId: salesPosted.invoice.id,
      fundingPaymentId: funding.id,
      salesPaymentId: salesPayment.id,
    };
  }

  it('reports a clean reconciliation across inventory, treasury, invoices, parties, and COGS', async () => {
    await seedCleanScenario();

    const report = await reconciliationService.run();

    expect(report.ok).toBe(true);
    expect(report.generatedAt).toEqual(expect.any(String));
    expect(report.durationMs).toBeGreaterThanOrEqual(0);
    expect(app.get(OperationalMetricsService).snapshot().reconciliation).toMatchObject({
      runs: 1,
      failures: 0,
      lastDurationMs: report.durationMs,
      lastOk: true,
    });
    expect(report.discrepancies).toEqual([]);
    expect(report.checks).toHaveLength(RECONCILIATION_CHECKS.length);
    expect(report.checks.every((check) => check.ok && check.discrepancyCount === 0)).toBe(true);
    await expect(reconciliationService.assertReconciled()).resolves.toMatchObject({ ok: true });

    const response = await request(app.getHttpServer() as Server)
      .get('/api/v1/reconciliation')
      .set('x-actor-id', actor.userId)
      .set('x-actor-roles', 'admin');
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      success: true,
      data: { ok: true, discrepancies: [] },
      error: null,
    });
  });

  it('detects drift in every invariant and fails the strict assertion with a domain error', async () => {
    const scenario = await seedCleanScenario();

    await db.withClient(async (client) => {
      await client.query('BEGIN');
      try {
        await client.query('SET LOCAL session_replication_role = replica');
        await client.query(
          'UPDATE inventory_batches SET remaining_qty = remaining_qty + 1 WHERE id = $1',
          [scenario.batchId],
        );
        await client.query(
          'UPDATE financial_accounts SET current_balance = current_balance + 1 WHERE id = $1',
          [scenario.accountId],
        );
        await client.query(
          'UPDATE sales_invoices SET paid_amount = paid_amount + 1, total_cogs = total_cogs + 1 WHERE id = $1',
          [scenario.salesInvoiceId],
        );
        await client.query(
          'UPDATE parties SET current_balance = current_balance + 1 WHERE id = $1',
          [scenario.customerId],
        );
        await client.query(
          `DELETE FROM treasury_transactions
            WHERE ref_type = 'PAYMENT' AND ref_id = $1`,
          [scenario.fundingPaymentId],
        );
        await client.query('COMMIT');
      } catch (error: unknown) {
        await client.query('ROLLBACK');
        throw error;
      }
    });

    const report = await reconciliationService.run();

    expect(report.ok).toBe(false);
    expect(new Set(report.discrepancies.map((item) => item.check))).toEqual(
      new Set(RECONCILIATION_CHECKS),
    );
    expect(report.checks.every((check) => !check.ok && check.discrepancyCount > 0)).toBe(true);
    expect(report.discrepancies).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          check: 'inventory_batches',
          entityType: 'inventory_batch',
          entityId: scenario.batchId,
        }),
        expect.objectContaining({
          check: 'financial_accounts',
          entityType: 'financial_account',
          entityId: scenario.accountId,
        }),
        expect.objectContaining({
          check: 'treasury_documents',
          entityType: 'payment',
          entityId: scenario.fundingPaymentId,
        }),
        expect.objectContaining({
          check: 'invoice_paid_amounts',
          entityType: 'sales_invoice',
          entityId: scenario.salesInvoiceId,
        }),
        expect.objectContaining({
          check: 'party_balances',
          entityType: 'party',
          entityId: scenario.customerId,
        }),
        expect.objectContaining({
          check: 'sales_cogs',
          entityType: 'sales_invoice',
          entityId: scenario.salesInvoiceId,
        }),
      ]),
    );

    await expect(reconciliationService.assertReconciled()).rejects.toMatchObject({
      code: 'RECONCILIATION_FAILED',
    });
  });

  it('keeps reconciliation clean after a payment reversal mirrors its allocation', async () => {
    const scenario = await seedCleanScenario();

    await treasuryService.reversePayment(scenario.salesPaymentId, { createdBy: actor.userId });

    const invoice = await db.query<{ paid_amount: string } & QueryResultRow>(
      'SELECT paid_amount FROM sales_invoices WHERE id = $1',
      [scenario.salesInvoiceId],
    );
    expect(requireRow(invoice.rows, 'reversed invoice').paid_amount).toBe('0.0000');
    const report = await reconciliationService.run();
    expect(report.ok).toBe(true);
    expect(report.discrepancies).toEqual([]);
  });
});
