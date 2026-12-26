import type { Server } from 'node:http';
import type { INestApplication } from '@nestjs/common';
import type { QueryResultRow } from 'pg';
import request from 'supertest';
import {
  DomainValidationException,
  InsufficientStockException,
} from '../../src/common/exceptions/domain-exceptions';
import { DatabaseService } from '../../src/database/database.service';
import type { OpeningBalanceWithLines } from '../../src/modules/opening-balances/opening-balances.types';
import { OpeningBalancesService } from '../../src/modules/opening-balances/services/opening-balances.service';
import { ReconciliationService } from '../../src/modules/reconciliation/services/reconciliation.service';
import {
  requireRow,
  seedActor,
  seedAltItemUom,
  seedCategory,
  seedFinancialAccount,
  seedItem,
  seedParty,
  seedUom,
  seedWarehouse,
  type SeededActor,
  type SeededItem,
} from '../db/fixtures';
import { createIntegrationDatabase, type IntegrationDatabase } from '../db/harness';
import { createIntegrationApp } from '../db/test-app';

interface CountRow extends QueryResultRow {
  count: number;
}

interface BalanceRow extends QueryResultRow {
  current_balance: string;
}

interface BatchRow extends QueryResultRow {
  remaining_qty: string;
  unit_cost: string;
}

interface MovementRow extends QueryResultRow {
  movement_type: string;
  ref_type: string;
  ref_id: string;
  source_line_id: string;
  qty_change: string;
  cost_snapshot: string;
  reverses_movement_id: string | null;
}

interface OpeningBalanceRow extends QueryResultRow {
  id: string;
  doc_no: string;
  status: string;
  notes: string | null;
  reverses_opening_balance_id: string | null;
}

interface AuditRow extends QueryResultRow {
  entity_type: string;
  entity_id: string;
  action: string;
  new_values: Record<string, unknown>;
}

const OPENING_BALANCES_PATH = '/api/v1/opening-balances';

describe('Opening balances (integration)', () => {
  let app: INestApplication;
  let db: IntegrationDatabase;
  let openingBalancesService: OpeningBalancesService;
  let reconciliationService: ReconciliationService;
  let actor: SeededActor;
  let warehouseId: string;
  let customerId: string;
  let supplierId: string;
  let accountId: string;
  let item: SeededItem;
  let boxUomId: string;

  beforeAll(async () => {
    db = await createIntegrationDatabase();
    app = await createIntegrationApp();
    openingBalancesService = app.get(OpeningBalancesService);
    reconciliationService = app.get(ReconciliationService);
  });

  beforeEach(async () => {
    await db.reset();
    actor = await seedActor(db);
    const categoryId = await seedCategory(db, { code: 'OB-CAT' });
    const baseUomId = await seedUom(db, { code: 'PCS', dimension: 'COUNT' });
    boxUomId = await seedUom(db, { code: 'BOX', dimension: 'COUNT' });
    item = await seedItem(db, { categoryId, baseUomId, sku: 'OB-SKU' });
    await seedAltItemUom(db, {
      itemId: item.itemId,
      uomId: boxUomId,
      conversionFactor: '12',
    });
    warehouseId = await seedWarehouse(db, { code: 'OB-WH' });
    customerId = await seedParty(db, { code: 'OB-CUS', type: 'CUSTOMER' });
    supplierId = await seedParty(db, { code: 'OB-SUP', type: 'SUPPLIER' });
    accountId = await seedFinancialAccount(db, { code: 'OB-CASH' });
  });

  afterAll(async () => {
    if (app !== undefined) await app.close();
    await DatabaseService.closeInstance();
    if (db !== undefined) await db.close();
  });

  function openingPayload() {
    return {
      effectiveDate: '2026-01-01',
      notes: 'Go-live opening balances',
      createdBy: actor.userId,
      stockLines: [
        {
          warehouseId,
          itemId: item.itemId,
          batchNumber: 'OPEN-1',
          uomId: boxUomId,
          quantity: '2',
          unitCost: '5',
          productionDate: '2025-12-01',
          expiryDate: '2027-12-01',
        },
      ],
      partyLines: [
        { partyId: customerId, direction: 'RECEIVABLE' as const, amount: '100' },
        { partyId: supplierId, direction: 'PAYABLE' as const, amount: '40' },
      ],
      treasuryLines: [
        { accountId, direction: 'IN' as const, amount: '250' },
        { accountId, direction: 'OUT' as const, amount: '50' },
      ],
    };
  }

  async function readPartyBalance(partyId: string): Promise<string> {
    const result = await db.query<BalanceRow>('SELECT current_balance FROM parties WHERE id = $1', [
      partyId,
    ]);
    return requireRow(result.rows, 'party balance').current_balance;
  }

  async function readAccountBalance(id: string): Promise<string> {
    const result = await db.query<BalanceRow>(
      'SELECT current_balance FROM financial_accounts WHERE id = $1',
      [id],
    );
    return requireRow(result.rows, 'account balance').current_balance;
  }

  async function countRows(table: string): Promise<number> {
    const result = await db.query<CountRow>(`SELECT count(*)::int AS count FROM ${table}`);
    return requireRow(result.rows, `${table} count`).count;
  }

  it('posts stock, party, and treasury lines atomically and reconciles cleanly', async () => {
    const created = await openingBalancesService.createOpeningBalance(openingPayload());

    expect(created.openingBalance.docNo).toMatch(/^OB-\d{6}$/);
    expect(created.openingBalance).toMatchObject({
      effectiveDate: '2026-01-01',
      status: 'POSTED',
      createdBy: actor.userId,
      notes: 'Go-live opening balances',
      reversesOpeningBalanceId: null,
    });
    expect(created.openingBalance.postedAt).toBeInstanceOf(Date);
    expect(created.stockLines).toHaveLength(1);
    expect(created.stockLines[0]).toMatchObject({
      lineNo: 1,
      warehouseId,
      itemId: item.itemId,
      uomId: boxUomId,
      enteredQty: '2.000000',
      baseQty: '24.000000',
      unitCost: '5.000000',
      reversesLineId: null,
    });
    expect(created.partyLines).toHaveLength(2);
    expect(created.partyLines[0]).toMatchObject({
      partyId: customerId,
      direction: 'RECEIVABLE',
      amount: '100.0000',
    });
    expect(created.partyLines[1]).toMatchObject({
      partyId: supplierId,
      direction: 'PAYABLE',
      amount: '40.0000',
    });
    expect(created.treasuryLines).toHaveLength(2);
    expect(created.treasuryLines[0]).toMatchObject({
      accountId,
      direction: 'IN',
      amount: '250.0000',
    });
    expect(created.treasuryLines[1]).toMatchObject({
      accountId,
      direction: 'OUT',
      amount: '50.0000',
    });

    const batchId = created.stockLines[0]?.batchId;
    if (batchId === undefined) throw new Error('Expected batch id');
    const batch = await db.query<BatchRow>(
      'SELECT remaining_qty, unit_cost FROM inventory_batches WHERE id = $1',
      [batchId],
    );
    expect(requireRow(batch.rows, 'opening batch')).toEqual({
      remaining_qty: '24.000000',
      unit_cost: '5.000000',
    });

    const movement = await db.query<MovementRow>(
      `SELECT movement_type, ref_type, ref_id::text, source_line_id::text,
              qty_change, cost_snapshot, reverses_movement_id::text
         FROM stock_movements
        WHERE ref_id = $1`,
      [created.openingBalance.id],
    );
    expect(requireRow(movement.rows, 'opening movement')).toEqual({
      movement_type: 'OPENING_BALANCE',
      ref_type: 'OPENING_BALANCE',
      ref_id: created.openingBalance.id,
      source_line_id: created.stockLines[0]?.id,
      qty_change: '24.000000',
      cost_snapshot: '5.000000',
      reverses_movement_id: null,
    });

    expect(await readPartyBalance(customerId)).toBe('100.0000');
    expect(await readPartyBalance(supplierId)).toBe('-40.0000');
    expect(await readAccountBalance(accountId)).toBe('200.0000');
    expect(await countRows('treasury_transactions')).toBe(2);
    expect(await countRows('opening_balances')).toBe(1);

    const audit = await db.query<AuditRow>(
      `SELECT entity_type, entity_id, action, new_values
         FROM audit_logs
        WHERE entity_type = 'opening_balance'`,
    );
    expect(requireRow(audit.rows, 'opening audit')).toMatchObject({
      entity_type: 'opening_balance',
      entity_id: created.openingBalance.id,
      action: 'OPENING_BALANCE_POSTED',
      new_values: {
        docNo: created.openingBalance.docNo,
        stockLineCount: 1,
        partyLineCount: 2,
        treasuryLineCount: 2,
      },
    });

    const loaded = await openingBalancesService.getOpeningBalance(created.openingBalance.id);
    expect(loaded).toEqual(created);

    const report = await reconciliationService.run();
    expect(report.discrepancies).toEqual([]);
    expect(report.ok).toBe(true);
  });

  it('rolls back every domain write when a line fails validation', async () => {
    const payload = openingPayload();
    payload.partyLines[0] = {
      partyId: supplierId,
      direction: 'RECEIVABLE',
      amount: '100',
    };

    await expect(openingBalancesService.createOpeningBalance(payload)).rejects.toThrow(
      DomainValidationException,
    );

    expect(await countRows('opening_balances')).toBe(0);
    expect(await countRows('opening_balance_stock_lines')).toBe(0);
    expect(await countRows('opening_balance_party_lines')).toBe(0);
    expect(await countRows('opening_balance_treasury_lines')).toBe(0);
    expect(await countRows('inventory_batches')).toBe(0);
    expect(await countRows('stock_movements')).toBe(0);
    expect(await countRows('treasury_transactions')).toBe(0);
    expect(await countRows('audit_logs')).toBe(0);
    expect(await readPartyBalance(supplierId)).toBe('0.0000');
    expect(await readAccountBalance(accountId)).toBe('0.0000');
  });

  it('reverses all lines once and keeps reconciliation clean', async () => {
    const original = await openingBalancesService.createOpeningBalance(openingPayload());

    const reversal = await openingBalancesService.reverseOpeningBalance(
      original.openingBalance.id,
      { createdBy: actor.userId },
    );

    expect(reversal.openingBalance.docNo).toMatch(/^OB-\d{6}$/);
    expect(reversal.openingBalance.docNo).not.toBe(original.openingBalance.docNo);
    expect(reversal.openingBalance).toMatchObject({
      status: 'POSTED',
      notes: `Reversal of ${original.openingBalance.docNo}`,
      reversesOpeningBalanceId: original.openingBalance.id,
    });
    expect(reversal.stockLines[0]).toMatchObject({
      openingBalanceId: reversal.openingBalance.id,
      batchId: original.stockLines[0]?.batchId,
      enteredQty: '2.000000',
      baseQty: '24.000000',
      unitCost: '5.000000',
      reversesLineId: original.stockLines[0]?.id,
    });
    expect(reversal.partyLines[0]).toMatchObject({
      partyId: customerId,
      direction: 'PAYABLE',
      amount: '100.0000',
      reversesLineId: original.partyLines[0]?.id,
    });
    expect(reversal.partyLines[1]).toMatchObject({
      partyId: supplierId,
      direction: 'RECEIVABLE',
      amount: '40.0000',
      reversesLineId: original.partyLines[1]?.id,
    });
    expect(reversal.treasuryLines[0]).toMatchObject({
      accountId,
      direction: 'OUT',
      amount: '250.0000',
      reversesLineId: original.treasuryLines[0]?.id,
    });
    expect(reversal.treasuryLines[1]).toMatchObject({
      accountId,
      direction: 'IN',
      amount: '50.0000',
      reversesLineId: original.treasuryLines[1]?.id,
    });

    expect(await readPartyBalance(customerId)).toBe('0.0000');
    expect(await readPartyBalance(supplierId)).toBe('0.0000');
    expect(await readAccountBalance(accountId)).toBe('0.0000');
    const batchId = original.stockLines[0]?.batchId;
    if (batchId === undefined) throw new Error('Expected batch id');
    const batch = await db.query<BatchRow>(
      'SELECT remaining_qty, unit_cost FROM inventory_batches WHERE id = $1',
      [batchId],
    );
    expect(requireRow(batch.rows, 'reversed batch')).toEqual({
      remaining_qty: '0.000000',
      unit_cost: '5.000000',
    });

    const reversalMovement = await db.query<MovementRow>(
      `SELECT movement_type, ref_type, ref_id::text, source_line_id::text,
              qty_change, cost_snapshot, reverses_movement_id::text
         FROM stock_movements
        WHERE ref_id = $1`,
      [reversal.openingBalance.id],
    );
    expect(requireRow(reversalMovement.rows, 'reversal movement')).toEqual({
      movement_type: 'REVERSAL_OUT',
      ref_type: 'OPENING_BALANCE',
      ref_id: reversal.openingBalance.id,
      source_line_id: reversal.stockLines[0]?.id,
      qty_change: '-24.000000',
      cost_snapshot: '5.000000',
      reverses_movement_id: original.stockLines[0]?.movementId,
    });

    await expect(
      openingBalancesService.reverseOpeningBalance(original.openingBalance.id, {
        createdBy: actor.userId,
      }),
    ).rejects.toThrow(DomainValidationException);
    await expect(
      openingBalancesService.reverseOpeningBalance(reversal.openingBalance.id, {
        createdBy: actor.userId,
      }),
    ).rejects.toThrow(DomainValidationException);
    expect(await countRows('opening_balances')).toBe(2);

    const report = await reconciliationService.run();
    expect(report.checks.find((check) => check.check === 'treasury_documents')).toMatchObject({
      ok: true,
      discrepancyCount: 0,
    });
    expect(report.discrepancies).toEqual([]);
  });

  it('rolls back the reversal when stock has already been consumed', async () => {
    const original = await openingBalancesService.createOpeningBalance(openingPayload());
    const batchId = original.stockLines[0]?.batchId;
    if (batchId === undefined) throw new Error('Expected batch id');
    await db.withAdminClient(async (client) => {
      await client.query('BEGIN');
      try {
        await client.query('SET LOCAL session_replication_role = replica');
        await client.query('UPDATE inventory_batches SET remaining_qty = 0 WHERE id = $1', [
          batchId,
        ]);
        await client.query('COMMIT');
      } catch (error: unknown) {
        await client.query('ROLLBACK');
        throw error;
      }
    });

    await expect(
      openingBalancesService.reverseOpeningBalance(original.openingBalance.id, {
        createdBy: actor.userId,
      }),
    ).rejects.toThrow(InsufficientStockException);

    expect(await countRows('opening_balances')).toBe(1);
    expect(await countRows('opening_balance_stock_lines')).toBe(1);
    expect(await countRows('opening_balance_party_lines')).toBe(2);
    expect(await countRows('opening_balance_treasury_lines')).toBe(2);
    expect(await countRows('treasury_transactions')).toBe(2);
    expect(await readPartyBalance(customerId)).toBe('100.0000');
    expect(await readAccountBalance(accountId)).toBe('200.0000');
    const headers = await db.query<OpeningBalanceRow>(
      'SELECT id, doc_no, status, notes, reverses_opening_balance_id FROM opening_balances',
    );
    expect(headers.rows).toHaveLength(1);
  });

  it('enforces roles and replays idempotent POST requests', async () => {
    const server = app.getHttpServer() as Server;
    const body = openingPayload();
    const key = 'opening-balance-http-key';
    const cashier = await seedActor(db, { roleCode: 'cashier', username: 'opening-cashier' });
    const accountant = await seedActor(db, {
      roleCode: 'accountant',
      username: 'opening-accountant',
    });
    const warehouse = await seedActor(db, {
      roleCode: 'warehouse',
      username: 'opening-warehouse',
    });

    const forbidden = await request(server)
      .post(OPENING_BALANCES_PATH)
      .set('x-actor-id', cashier.userId)
      .set('idempotency-key', key)
      .send(body);
    expect(forbidden.status).toBe(403);
    expect(await countRows('opening_balances')).toBe(0);

    const created = await request(server)
      .post(OPENING_BALANCES_PATH)
      .set('x-actor-id', accountant.userId)
      .set('idempotency-key', key)
      .send(body);
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({
      success: true,
      error: null,
      data: {
        openingBalance: { status: 'POSTED' },
        stockLines: [{ baseQty: '24.000000' }],
      },
    });
    const createdBody = created.body as { data: OpeningBalanceWithLines };
    expect(createdBody.data.openingBalance.docNo).toMatch(/^OB-\d{6}$/);

    const replay = await request(server)
      .post(OPENING_BALANCES_PATH)
      .set('x-actor-id', accountant.userId)
      .set('idempotency-key', key)
      .send(body);
    expect(replay.status).toBe(201);
    expect(replay.body).toEqual(created.body);
    expect(await countRows('opening_balances')).toBe(1);

    const id = createdBody.data.openingBalance.id;
    const reverseForbidden = await request(server)
      .post(`${OPENING_BALANCES_PATH}/${id}/reverse`)
      .set('x-actor-id', accountant.userId)
      .set('idempotency-key', 'opening-balance-reverse-key')
      .send({});
    expect(reverseForbidden.status).toBe(403);

    const fetched = await request(server)
      .get(`${OPENING_BALANCES_PATH}/${id}`)
      .set('x-actor-id', warehouse.userId);
    expect(fetched.status).toBe(200);
    const fetchedBody = fetched.body as { data: OpeningBalanceWithLines };
    expect(fetchedBody.data).toEqual(createdBody.data);
  });
});
