import type { Server } from 'node:http';
import type { INestApplication } from '@nestjs/common';
import type { QueryResultRow } from 'pg';
import request from 'supertest';
import {
  DomainValidationException,
  InsufficientStockException,
} from '../../src/common/exceptions/domain-exceptions';
import type { ApiResponse } from '../../src/common/http/api-response';
import { DatabaseService } from '../../src/database/database.service';
import { InventoryService } from '../../src/modules/inventory/services/inventory.service';
import { StockTransferService } from '../../src/modules/inventory/services/stock-transfer.service';
import type { StockTransferWithLines } from '../../src/modules/inventory/stock-transfer.types';
import {
  requireRow,
  seedActor,
  seedAltItemUom,
  seedCategory,
  seedItem,
  seedUom,
  seedWarehouse,
  type SeededActor,
  type SeededItem,
} from '../db/fixtures';
import { createIntegrationDatabase, type IntegrationDatabase } from '../db/harness';
import { createIntegrationApp } from '../db/test-app';

interface BatchRow extends QueryResultRow {
  id: string;
  warehouse_id: string;
  item_id: string;
  batch_number: string;
  unit_cost: string;
  initial_qty: string;
  remaining_qty: string;
  production_date: string | null;
  expiry_date: string | null;
  status: string;
}

interface MovementRow extends QueryResultRow {
  id: string;
  warehouse_id: string;
  batch_id: string;
  movement_type: string;
  ref_type: string;
  ref_id: string;
  qty_change: string;
  cost_snapshot: string;
  balance_after: string;
}

interface AuditRow extends QueryResultRow {
  action: string;
  entity_type: string;
  entity_id: string;
}

interface CountRow extends QueryResultRow {
  count: number;
}

function apiData<T>(response: { body: unknown }): T {
  const body = response.body as ApiResponse<T>;
  if (body.data === null) {
    throw new Error('Expected API response with data');
  }
  return body.data;
}

function isoDateOffset(days: number): string {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

describe('Stock transfers (integration)', () => {
  let app: INestApplication;
  let db: IntegrationDatabase;
  let inventoryService: InventoryService;
  let transferService: StockTransferService;
  let actor: SeededActor;
  let item: SeededItem;
  let fromWarehouseId: string;
  let toWarehouseId: string;

  beforeAll(async () => {
    db = await createIntegrationDatabase();
    app = await createIntegrationApp();
    inventoryService = app.get(InventoryService);
    transferService = app.get(StockTransferService);
  });

  beforeEach(async () => {
    await db.reset();
    actor = await seedActor(db);
    const categoryId = await seedCategory(db, { code: 'CAT-T' });
    const baseUomId = await seedUom(db, { code: 'PCS', dimension: 'COUNT' });
    item = await seedItem(db, { categoryId, baseUomId, sku: 'SKU-T1' });
    fromWarehouseId = await seedWarehouse(db, { code: 'WH-FROM' });
    toWarehouseId = await seedWarehouse(db, { code: 'WH-TO' });
  });

  afterAll(async () => {
    if (app !== undefined) await app.close();
    await DatabaseService.closeInstance();
    if (db !== undefined) await db.close();
  });

  function server(): Server {
    return app.getHttpServer() as Server;
  }

  async function seedSourceStock(quantity = '10'): Promise<string> {
    const inbound = await inventoryService.recordInbound({
      warehouseId: fromWarehouseId,
      itemId: item.itemId,
      quantity,
      unitCost: '5',
      batchNumber: 'LOT-T1',
      productionDate: isoDateOffset(-5),
      expiryDate: isoDateOffset(180),
      movementType: 'OPENING_BALANCE',
      createdBy: actor.userId,
    });
    return inbound.batchId;
  }

  function transferBody(
    sourceBatchId: string,
    overrides: Partial<{
      quantity: string;
      uomId: string;
      fromWarehouseId: string;
      toWarehouseId: string;
      notes: string;
    }> = {},
  ): Record<string, unknown> {
    return {
      fromWarehouseId: overrides.fromWarehouseId ?? fromWarehouseId,
      toWarehouseId: overrides.toWarehouseId ?? toWarehouseId,
      notes: overrides.notes ?? 'transfer test',
      createdBy: actor.userId,
      lines: [
        {
          itemId: item.itemId,
          sourceBatchId,
          quantity: overrides.quantity ?? '4',
          ...(overrides.uomId === undefined ? {} : { uomId: overrides.uomId }),
        },
      ],
    };
  }

  it('creates a draft via HTTP, converts UoM, enforces roles, and is idempotent', async () => {
    const sourceBatchId = await seedSourceStock();
    const boxUomId = await seedUom(db, { code: 'BOX', dimension: 'COUNT' });
    await seedAltItemUom(db, { itemId: item.itemId, uomId: boxUomId, conversionFactor: '12' });
    const body = transferBody(sourceBatchId, { quantity: '2', uomId: boxUomId });
    const key = 'create-transfer-key';

    const created = await request(server())
      .post('/api/v1/inventory/transfers')
      .set('x-actor-id', actor.userId)
      .set('x-actor-roles', 'admin')
      .set('idempotency-key', key)
      .send(body);
    expect(created.status).toBe(201);
    const transfer = apiData<StockTransferWithLines>(created);
    expect(transfer.transfer).toMatchObject({
      fromWarehouseId,
      toWarehouseId,
      status: 'DRAFT',
      postedAt: null,
      reversesTransferId: null,
      notes: 'transfer test',
    });
    expect(transfer.lines).toHaveLength(1);
    expect(transfer.lines[0]).toMatchObject({
      itemId: item.itemId,
      sourceBatchId,
      destBatchId: null,
      baseQty: '24.000000',
      lineNo: 1,
    });

    const replay = await request(server())
      .post('/api/v1/inventory/transfers')
      .set('x-actor-id', actor.userId)
      .set('x-actor-roles', 'admin')
      .set('idempotency-key', key)
      .send(body);
    expect(replay.status).toBe(201);
    expect(replay.body).toEqual(created.body);

    const mismatch = await request(server())
      .post('/api/v1/inventory/transfers')
      .set('x-actor-id', actor.userId)
      .set('x-actor-roles', 'admin')
      .set('idempotency-key', key)
      .send(transferBody(sourceBatchId, { quantity: '1', uomId: boxUomId }));
    expect(mismatch.status).toBe(409);

    const forbidden = await request(server())
      .post('/api/v1/inventory/transfers')
      .set('x-actor-id', actor.userId)
      .set('x-actor-roles', 'cashier')
      .set('idempotency-key', 'create-transfer-forbidden')
      .send(body);
    expect(forbidden.status).toBe(403);

    const fetched = await request(server())
      .get(`/api/v1/inventory/transfers/${transfer.transfer.id}`)
      .set('x-actor-id', actor.userId)
      .set('x-actor-roles', 'warehouse');
    expect(fetched.status).toBe(200);
    expect(apiData<StockTransferWithLines>(fetched).transfer.id).toBe(transfer.transfer.id);

    const count = await db.query<CountRow>('SELECT count(*)::int AS count FROM stock_transfers');
    expect(requireRow(count.rows, 'transfer count').count).toBe(1);
    const movements = await db.query<CountRow>(
      'SELECT count(*)::int AS count FROM stock_movements WHERE ref_id = $1',
      [transfer.transfer.id],
    );
    expect(requireRow(movements.rows, 'movement count').count).toBe(0);
    const source = await db.query<BatchRow>('SELECT * FROM inventory_batches WHERE id = $1', [
      sourceBatchId,
    ]);
    expect(requireRow(source.rows, 'source batch').remaining_qty).toBe('10.000000');

    const audits = await db.query<AuditRow>(
      `SELECT action, entity_type, entity_id
         FROM audit_logs
        WHERE entity_type = 'stock_transfer'
        ORDER BY id`,
    );
    expect(audits.rows).toContainEqual({
      action: 'STOCK_TRANSFER_CREATED',
      entity_type: 'stock_transfer',
      entity_id: transfer.transfer.id,
    });
  });

  it('creates a destination layer on post, moves stock, and makes the posted transfer immutable', async () => {
    const sourceBatchId = await seedSourceStock('10');
    const draft = await transferService.createTransfer({
      fromWarehouseId,
      toWarehouseId,
      createdBy: actor.userId,
      lines: [{ itemId: item.itemId, sourceBatchId, quantity: '4' }],
    });
    const key = 'post-transfer-key';

    await request(server())
      .post(`/api/v1/inventory/transfers/${draft.transfer.id}/post`)
      .set('x-actor-id', actor.userId)
      .set('x-actor-roles', 'warehouse')
      .set('idempotency-key', key)
      .expect(201);

    const posted = await transferService.getTransfer(draft.transfer.id);
    expect(posted.transfer.status).toBe('POSTED');
    expect(posted.transfer.postedAt).toBeInstanceOf(Date);
    const line = requireRow(posted.lines, 'posted line');
    expect(line.destBatchId).not.toBeNull();
    const destBatchId = line.destBatchId as string;

    const source = requireRow(
      (await db.query<BatchRow>('SELECT * FROM inventory_batches WHERE id = $1', [sourceBatchId]))
        .rows,
      'source batch',
    );
    expect(source.remaining_qty).toBe('6.000000');

    const destination = requireRow(
      (await db.query<BatchRow>('SELECT * FROM inventory_batches WHERE id = $1', [destBatchId]))
        .rows,
      'destination batch',
    );
    expect(destination).toMatchObject({
      warehouse_id: toWarehouseId,
      item_id: item.itemId,
      batch_number: source.batch_number,
      unit_cost: '5.000000',
      initial_qty: '4.000000',
      remaining_qty: '4.000000',
      production_date: source.production_date,
      expiry_date: source.expiry_date,
    });

    const movements = await db.query<MovementRow>(
      `SELECT id, warehouse_id, batch_id, movement_type, ref_type, ref_id,
              qty_change, cost_snapshot, balance_after
         FROM stock_movements
        WHERE ref_id = $1
        ORDER BY id`,
      [draft.transfer.id],
    );
    expect(movements.rows).toEqual([
      expect.objectContaining({
        warehouse_id: fromWarehouseId,
        batch_id: sourceBatchId,
        movement_type: 'TRANSFER_OUT',
        ref_type: 'STOCK_TRANSFER',
        qty_change: '-4.000000',
        cost_snapshot: '5.000000',
        balance_after: '6.000000',
      }),
      expect.objectContaining({
        warehouse_id: toWarehouseId,
        batch_id: destBatchId,
        movement_type: 'TRANSFER_IN',
        ref_type: 'STOCK_TRANSFER',
        qty_change: '4.000000',
        cost_snapshot: '5.000000',
        balance_after: '4.000000',
      }),
    ]);

    const audits = await db.query<AuditRow>(
      `SELECT action, entity_type, entity_id
         FROM audit_logs
        WHERE entity_type = 'stock_transfer' AND entity_id = $1
        ORDER BY id`,
      [draft.transfer.id],
    );
    expect(audits.rows).toEqual([
      {
        action: 'STOCK_TRANSFER_CREATED',
        entity_type: 'stock_transfer',
        entity_id: draft.transfer.id,
      },
      {
        action: 'STOCK_TRANSFER_POSTED',
        entity_type: 'stock_transfer',
        entity_id: draft.transfer.id,
      },
    ]);

    await expect(
      db.query(`UPDATE stock_transfers SET notes = 'mutated' WHERE id = $1`, [draft.transfer.id]),
    ).rejects.toThrow();
    await expect(
      db.query(`UPDATE stock_transfer_items SET base_qty = '1' WHERE transfer_id = $1`, [
        draft.transfer.id,
      ]),
    ).rejects.toThrow();
    await expect(
      db.query(`DELETE FROM stock_transfer_items WHERE transfer_id = $1`, [draft.transfer.id]),
    ).rejects.toThrow();
  });

  it('reuses a matching ACTIVE destination layer and creates a new layer when cost differs', async () => {
    const sourceBatchId = await seedSourceStock('10');
    const matching = await inventoryService.recordInbound({
      warehouseId: toWarehouseId,
      itemId: item.itemId,
      quantity: '1',
      unitCost: '5',
      batchNumber: 'LOT-T1',
      productionDate: isoDateOffset(-5),
      expiryDate: isoDateOffset(180),
      movementType: 'OPENING_BALANCE',
      createdBy: actor.userId,
    });
    const firstDraft = await transferService.createTransfer({
      fromWarehouseId,
      toWarehouseId,
      createdBy: actor.userId,
      lines: [{ itemId: item.itemId, sourceBatchId, quantity: '4' }],
    });
    const first = await transferService.postTransfer(firstDraft.transfer.id);
    const firstLine = requireRow(first.lines, 'first line');
    expect(firstLine.destBatchId).toBe(matching.batchId);
    const matchingBatch = requireRow(
      (
        await db.query<BatchRow>('SELECT * FROM inventory_batches WHERE id = $1', [
          matching.batchId,
        ])
      ).rows,
      'matching destination batch',
    );
    expect(matchingBatch.remaining_qty).toBe('5.000000');

    const differentCost = await inventoryService.recordInbound({
      warehouseId: fromWarehouseId,
      itemId: item.itemId,
      quantity: '10',
      unitCost: '7',
      batchNumber: 'LOT-T2',
      productionDate: isoDateOffset(-5),
      expiryDate: isoDateOffset(180),
      movementType: 'OPENING_BALANCE',
      createdBy: actor.userId,
    });
    const secondDraft = await transferService.createTransfer({
      fromWarehouseId,
      toWarehouseId,
      createdBy: actor.userId,
      lines: [{ itemId: item.itemId, sourceBatchId: differentCost.batchId, quantity: '2' }],
    });
    const second = await transferService.postTransfer(secondDraft.transfer.id);
    const secondLine = requireRow(second.lines, 'second line');
    expect(secondLine.destBatchId).not.toBe(matching.batchId);
    const newLayer = requireRow(
      (
        await db.query<BatchRow>('SELECT * FROM inventory_batches WHERE id = $1', [
          secondLine.destBatchId,
        ])
      ).rows,
      'new destination layer',
    );
    expect(newLayer).toMatchObject({
      batch_number: 'LOT-T2',
      unit_cost: '7.000000',
      remaining_qty: '2.000000',
    });
  });

  it('rolls back post entirely when stock is insufficient', async () => {
    const sourceBatchId = await seedSourceStock('5');
    const draft = await transferService.createTransfer({
      fromWarehouseId,
      toWarehouseId,
      createdBy: actor.userId,
      lines: [{ itemId: item.itemId, sourceBatchId, quantity: '6' }],
    });

    await expect(transferService.postTransfer(draft.transfer.id)).rejects.toBeInstanceOf(
      InsufficientStockException,
    );

    const transfer = await transferService.getTransfer(draft.transfer.id);
    expect(transfer.transfer.status).toBe('DRAFT');
    expect(transfer.lines[0]?.destBatchId).toBeNull();
    const movements = await db.query<CountRow>(
      'SELECT count(*)::int AS count FROM stock_movements WHERE ref_id = $1',
      [draft.transfer.id],
    );
    expect(requireRow(movements.rows, 'movement count').count).toBe(0);
    const source = await db.query<BatchRow>('SELECT * FROM inventory_batches WHERE id = $1', [
      sourceBatchId,
    ]);
    expect(requireRow(source.rows, 'source batch').remaining_qty).toBe('5.000000');
    const audits = await db.query<AuditRow>(
      `SELECT action, entity_type, entity_id
         FROM audit_logs
        WHERE entity_type = 'stock_transfer' AND entity_id = $1`,
      [draft.transfer.id],
    );
    expect(audits.rows.map((row) => row.action)).toEqual(['STOCK_TRANSFER_CREATED']);
  });

  it('reverses a posted transfer once with swapped warehouses and role control', async () => {
    const sourceBatchId = await seedSourceStock('10');
    const draft = await transferService.createTransfer({
      fromWarehouseId,
      toWarehouseId,
      createdBy: actor.userId,
      lines: [{ itemId: item.itemId, sourceBatchId, quantity: '4' }],
    });
    const posted = await transferService.postTransfer(draft.transfer.id);
    const destBatchId = requireRow(posted.lines, 'posted line').destBatchId as string;

    const forbidden = await request(server())
      .post(`/api/v1/inventory/transfers/${posted.transfer.id}/reverse`)
      .set('x-actor-id', actor.userId)
      .set('x-actor-roles', 'warehouse')
      .set('idempotency-key', 'reverse-forbidden')
      .send({ createdBy: actor.userId });
    expect(forbidden.status).toBe(403);

    const reversedResponse = await request(server())
      .post(`/api/v1/inventory/transfers/${posted.transfer.id}/reverse`)
      .set('x-actor-id', actor.userId)
      .set('x-actor-roles', 'admin')
      .set('idempotency-key', 'reverse-key')
      .send({ createdBy: actor.userId, notes: 'reversal test' });
    expect(reversedResponse.status).toBe(201);
    const reversal = apiData<StockTransferWithLines>(reversedResponse);
    expect(reversal.transfer).toMatchObject({
      status: 'POSTED',
      fromWarehouseId: toWarehouseId,
      toWarehouseId: fromWarehouseId,
      reversesTransferId: posted.transfer.id,
      notes: 'reversal test',
    });
    expect(reversal.lines[0]).toMatchObject({
      sourceBatchId: destBatchId,
      baseQty: '4.000000',
    });
    expect(reversal.lines[0]?.destBatchId).toBe(sourceBatchId);

    const source = requireRow(
      (await db.query<BatchRow>('SELECT * FROM inventory_batches WHERE id = $1', [sourceBatchId]))
        .rows,
      'restored source batch',
    );
    expect(source.remaining_qty).toBe('10.000000');
    const destination = requireRow(
      (await db.query<BatchRow>('SELECT * FROM inventory_batches WHERE id = $1', [destBatchId]))
        .rows,
      'emptied destination batch',
    );
    expect(destination.remaining_qty).toBe('0.000000');

    const reversalMovements = await db.query<MovementRow>(
      `SELECT id, warehouse_id, batch_id, movement_type, ref_type, ref_id,
              qty_change, cost_snapshot, balance_after
         FROM stock_movements
        WHERE ref_id = $1
        ORDER BY id`,
      [reversal.transfer.id],
    );
    expect(reversalMovements.rows).toEqual([
      expect.objectContaining({
        warehouse_id: toWarehouseId,
        batch_id: destBatchId,
        movement_type: 'TRANSFER_OUT',
        qty_change: '-4.000000',
        balance_after: '0.000000',
      }),
      expect.objectContaining({
        warehouse_id: fromWarehouseId,
        batch_id: sourceBatchId,
        movement_type: 'TRANSFER_IN',
        qty_change: '4.000000',
        balance_after: '10.000000',
      }),
    ]);

    const reversedAudit = await db.query<AuditRow>(
      `SELECT action, entity_type, entity_id
         FROM audit_logs
        WHERE entity_type = 'stock_transfer' AND entity_id = $1`,
      [reversal.transfer.id],
    );
    expect(reversedAudit.rows).toContainEqual({
      action: 'STOCK_TRANSFER_REVERSED',
      entity_type: 'stock_transfer',
      entity_id: reversal.transfer.id,
    });

    await expect(
      transferService.reverseTransfer(posted.transfer.id, { createdBy: actor.userId }),
    ).rejects.toThrow();
    await expect(
      transferService.reverseTransfer(reversal.transfer.id, { createdBy: actor.userId }),
    ).rejects.toBeInstanceOf(DomainValidationException);
  });
});
