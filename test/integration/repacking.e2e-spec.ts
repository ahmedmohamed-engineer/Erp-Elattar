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
import type { RepackOrderWithLines } from '../../src/modules/repacking/repacking.types';
import { RepackingService } from '../../src/modules/repacking/services/repacking.service';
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
  item_id: string;
  batch_id: string;
  movement_type: string;
  ref_type: string;
  ref_id: string;
  qty_change: string;
  cost_snapshot: string;
  balance_after: string;
  source_line_id: string | null;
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

describe('Repacking (integration)', () => {
  let app: INestApplication;
  let db: IntegrationDatabase;
  let inventoryService: InventoryService;
  let repackingService: RepackingService;
  let actor: SeededActor;
  let item: SeededItem;
  let itemB: SeededItem;
  let warehouseId: string;

  beforeAll(async () => {
    db = await createIntegrationDatabase();
    app = await createIntegrationApp();
    inventoryService = app.get(InventoryService);
    repackingService = app.get(RepackingService);
  });

  beforeEach(async () => {
    await db.reset();
    actor = await seedActor(db);
    const categoryId = await seedCategory(db, { code: 'CAT-R' });
    const baseUomId = await seedUom(db, { code: 'PCS', dimension: 'COUNT' });
    item = await seedItem(db, { categoryId, baseUomId, sku: 'SKU-R1' });
    itemB = await seedItem(db, { categoryId, baseUomId, sku: 'SKU-R2' });
    warehouseId = await seedWarehouse(db, { code: 'WH-R' });
  });

  afterAll(async () => {
    if (app !== undefined) await app.close();
    await DatabaseService.closeInstance();
    if (db !== undefined) await db.close();
  });

  function server(): Server {
    return app.getHttpServer() as Server;
  }

  async function seedStock(
    seededItem: SeededItem,
    quantity: string,
    unitCost: string,
    batchNumber: string,
  ): Promise<string> {
    const inbound = await inventoryService.recordInbound({
      warehouseId,
      itemId: seededItem.itemId,
      quantity,
      unitCost,
      batchNumber,
      movementType: 'OPENING_BALANCE',
      createdBy: actor.userId,
    });
    return inbound.batchId;
  }

  async function createDraft(
    lines: Record<string, unknown>[],
    overrides: Partial<{
      orderType: 'REPACK' | 'BULK_SPLIT' | 'KIT_ASSEMBLY';
      wastageTreatment: 'EXPENSE' | 'CAPITALIZE_TO_OUTPUT';
      notes: string;
    }> = {},
  ): Promise<RepackOrderWithLines> {
    return repackingService.createOrder({
      warehouseId,
      orderType: overrides.orderType ?? 'REPACK',
      wastageTreatment: overrides.wastageTreatment ?? 'EXPENSE',
      createdBy: actor.userId,
      notes: overrides.notes ?? 'repack test',
      lines: lines as never,
    });
  }

  it('creates a draft via HTTP with UoM conversion, roles, idempotency, and no stock movements', async () => {
    const sourceBatchId = await seedStock(item, '10', '5', 'LOT-R1');
    const boxUomId = await seedUom(db, { code: 'BOX', dimension: 'COUNT' });
    await seedAltItemUom(db, { itemId: item.itemId, uomId: boxUomId, conversionFactor: '12' });
    const body = {
      warehouseId,
      orderType: 'REPACK',
      wastageTreatment: 'EXPENSE',
      createdBy: actor.userId,
      notes: 'draft test',
      lines: [
        {
          direction: 'INPUT',
          itemId: item.itemId,
          batchId: sourceBatchId,
          uomId: boxUomId,
          quantity: '1',
        },
        { direction: 'OUTPUT', itemId: item.itemId, quantity: '2' },
      ],
    };
    const key = 'create-repack-key';

    const created = await request(server())
      .post('/api/v1/repacking/orders')
      .set('x-actor-id', actor.userId)
      .set('x-actor-roles', 'admin')
      .set('idempotency-key', key)
      .send(body);
    expect(created.status).toBe(201);
    const order = apiData<RepackOrderWithLines>(created);
    expect(order.order).toMatchObject({
      warehouseId,
      orderType: 'REPACK',
      wastageTreatment: 'EXPENSE',
      status: 'DRAFT',
      postedAt: null,
      reversesRepackOrderId: null,
      notes: 'draft test',
    });
    expect(order.order.docNo).toMatch(/^RP-\d{6}$/);
    expect(order.lines).toHaveLength(2);
    expect(order.lines[0]).toMatchObject({
      direction: 'INPUT',
      batchId: sourceBatchId,
      uomId: boxUomId,
      enteredQty: '1.000000',
      baseQty: '12.000000',
      allocatedCost: null,
      lineNo: 1,
    });
    expect(order.lines[1]).toMatchObject({
      direction: 'OUTPUT',
      batchId: null,
      uomId: item.baseUomId,
      baseQty: '2.000000',
      allocatedCost: null,
      lineNo: 2,
    });

    const replay = await request(server())
      .post('/api/v1/repacking/orders')
      .set('x-actor-id', actor.userId)
      .set('x-actor-roles', 'admin')
      .set('idempotency-key', key)
      .send(body);
    expect(replay.status).toBe(201);
    expect(replay.body).toEqual(created.body);

    const mismatch = await request(server())
      .post('/api/v1/repacking/orders')
      .set('x-actor-id', actor.userId)
      .set('x-actor-roles', 'admin')
      .set('idempotency-key', key)
      .send({ ...body, notes: 'changed' });
    expect(mismatch.status).toBe(409);

    const forbidden = await request(server())
      .post('/api/v1/repacking/orders')
      .set('x-actor-id', actor.userId)
      .set('x-actor-roles', 'cashier')
      .set('idempotency-key', 'create-repack-forbidden')
      .send(body);
    expect(forbidden.status).toBe(403);

    const fetched = await request(server())
      .get(`/api/v1/repacking/orders/${order.order.id}`)
      .set('x-actor-id', actor.userId)
      .set('x-actor-roles', 'warehouse');
    expect(fetched.status).toBe(200);
    expect(apiData<RepackOrderWithLines>(fetched).order.id).toBe(order.order.id);

    const movementCount = await db.query<CountRow>(
      'SELECT count(*)::int AS count FROM stock_movements WHERE ref_id = $1',
      [order.order.id],
    );
    expect(requireRow(movementCount.rows, 'movement count').count).toBe(0);
    const source = await db.query<BatchRow>('SELECT * FROM inventory_batches WHERE id = $1', [
      sourceBatchId,
    ]);
    expect(requireRow(source.rows, 'source batch').remaining_qty).toBe('10.000000');
  });

  it('posts a repack with EXPENSE wastage, allocates cost, and makes posted records immutable', async () => {
    const batchA = await seedStock(item, '10', '5', 'LOT-A');
    const batchB = await seedStock(itemB, '10', '2', 'LOT-B');
    const draft = await createDraft([
      { direction: 'INPUT', itemId: item.itemId, batchId: batchA, quantity: '10' },
      { direction: 'INPUT', itemId: itemB.itemId, batchId: batchB, quantity: '10' },
      { direction: 'OUTPUT', itemId: item.itemId, quantity: '6' },
      { direction: 'OUTPUT', itemId: itemB.itemId, quantity: '10' },
    ]);
    const key = 'post-repack-key';

    const postedResponse = await request(server())
      .post(`/api/v1/repacking/orders/${draft.order.id}/post`)
      .set('x-actor-id', actor.userId)
      .set('x-actor-roles', 'warehouse')
      .set('idempotency-key', key);
    expect(postedResponse.status).toBe(201);
    const posted = apiData<RepackOrderWithLines>(postedResponse);
    expect(posted.order.status).toBe('POSTED');
    expect(posted.order.postedAt).not.toBeNull();
    expect(posted.lines[0]).toMatchObject({ direction: 'INPUT', baseQty: '10.000000' });
    expect(posted.lines[1]).toMatchObject({ direction: 'INPUT', baseQty: '10.000000' });
    expect(posted.lines[2]).toMatchObject({
      direction: 'OUTPUT',
      itemId: item.itemId,
      baseQty: '6.000000',
      allocatedCost: '21.0000',
    });
    expect(posted.lines[3]).toMatchObject({
      direction: 'OUTPUT',
      itemId: itemB.itemId,
      baseQty: '10.000000',
      allocatedCost: '35.0000',
    });
    const outputA = posted.lines[2];
    const outputB = posted.lines[3];
    if (outputA === undefined) {
      throw new Error('Missing output A line');
    }
    expect(outputA.batchId).not.toBeNull();
    expect(outputB?.batchId).not.toBeNull();

    const replay = await request(server())
      .post(`/api/v1/repacking/orders/${draft.order.id}/post`)
      .set('x-actor-id', actor.userId)
      .set('x-actor-roles', 'warehouse')
      .set('idempotency-key', key);
    expect(replay.status).toBe(201);
    expect(replay.body).toEqual(postedResponse.body);

    const sourceA = requireRow(
      (await db.query<BatchRow>('SELECT * FROM inventory_batches WHERE id = $1', [batchA])).rows,
      'source A',
    );
    const sourceB = requireRow(
      (await db.query<BatchRow>('SELECT * FROM inventory_batches WHERE id = $1', [batchB])).rows,
      'source B',
    );
    expect(sourceA.remaining_qty).toBe('0.000000');
    expect(sourceB.remaining_qty).toBe('0.000000');

    const destA = requireRow(
      (await db.query<BatchRow>('SELECT * FROM inventory_batches WHERE id = $1', [outputA.batchId]))
        .rows,
      'destination A',
    );
    const destB = requireRow(
      (
        await db.query<BatchRow>('SELECT * FROM inventory_batches WHERE id = $1', [
          outputB?.batchId,
        ])
      ).rows,
      'destination B',
    );
    expect(destA).toMatchObject({
      warehouse_id: warehouseId,
      item_id: item.itemId,
      batch_number: `${draft.order.docNo}-L3`,
      unit_cost: '3.500000',
      initial_qty: '6.000000',
      remaining_qty: '6.000000',
      production_date: null,
      expiry_date: null,
    });
    expect(destB).toMatchObject({
      warehouse_id: warehouseId,
      item_id: itemB.itemId,
      batch_number: `${draft.order.docNo}-L4`,
      unit_cost: '3.500000',
      initial_qty: '10.000000',
      remaining_qty: '10.000000',
    });

    const movements = await db.query<MovementRow>(
      `SELECT id, warehouse_id, item_id, batch_id, movement_type, ref_type, ref_id,
              qty_change, cost_snapshot, balance_after, source_line_id
         FROM stock_movements
        WHERE ref_id = $1
        ORDER BY id`,
      [draft.order.id],
    );
    expect(movements.rows).toEqual([
      expect.objectContaining({
        batch_id: batchA,
        movement_type: 'REPACK_OUT',
        ref_type: 'REPACK_ORDER',
        qty_change: '-6.000000',
        cost_snapshot: '5.000000',
        balance_after: '4.000000',
        source_line_id: draft.lines[0]?.id,
      }),
      expect.objectContaining({
        batch_id: batchA,
        movement_type: 'REPACK_WASTE',
        ref_type: 'REPACK_ORDER',
        qty_change: '-4.000000',
        cost_snapshot: '5.000000',
        balance_after: '0.000000',
        source_line_id: draft.lines[0]?.id,
      }),
      expect.objectContaining({
        batch_id: batchB,
        movement_type: 'REPACK_OUT',
        ref_type: 'REPACK_ORDER',
        qty_change: '-10.000000',
        cost_snapshot: '2.000000',
        balance_after: '0.000000',
        source_line_id: draft.lines[1]?.id,
      }),
      expect.objectContaining({
        batch_id: outputA.batchId,
        movement_type: 'REPACK_IN',
        ref_type: 'REPACK_ORDER',
        qty_change: '6.000000',
        cost_snapshot: '3.500000',
        balance_after: '6.000000',
        source_line_id: outputA.id,
      }),
      expect.objectContaining({
        batch_id: outputB?.batchId,
        movement_type: 'REPACK_IN',
        ref_type: 'REPACK_ORDER',
        qty_change: '10.000000',
        cost_snapshot: '3.500000',
        balance_after: '10.000000',
        source_line_id: outputB?.id,
      }),
    ]);

    const audits = await db.query<AuditRow>(
      `SELECT action, entity_type, entity_id
         FROM audit_logs
        WHERE entity_type = 'repack_order' AND entity_id = $1
        ORDER BY id`,
      [draft.order.id],
    );
    expect(audits.rows).toEqual([
      {
        action: 'REPACK_ORDER_CREATED',
        entity_type: 'repack_order',
        entity_id: draft.order.id,
      },
      {
        action: 'REPACK_ORDER_POSTED',
        entity_type: 'repack_order',
        entity_id: draft.order.id,
      },
    ]);

    await expect(
      db.query(`UPDATE repack_orders SET notes = 'mutated' WHERE id = $1`, [draft.order.id]),
    ).rejects.toThrow();
    await expect(
      db.query(`UPDATE repack_order_lines SET base_qty = '1' WHERE repack_order_id = $1`, [
        draft.order.id,
      ]),
    ).rejects.toThrow();
    await expect(
      db.query(`DELETE FROM repack_order_lines WHERE repack_order_id = $1`, [draft.order.id]),
    ).rejects.toThrow();
  });

  it('capitalizes wastage cost and reuses an explicit matching output batch', async () => {
    const sourceBatchId = await seedStock(item, '4', '3.75', 'LOT-C');
    const existingOutput = await inventoryService.recordInbound({
      warehouseId,
      itemId: item.itemId,
      quantity: '2',
      unitCost: '5',
      batchNumber: 'EXISTING-OUT',
      movementType: 'OPENING_BALANCE',
      createdBy: actor.userId,
    });
    const draft = await createDraft(
      [
        { direction: 'INPUT', itemId: item.itemId, batchId: sourceBatchId, quantity: '4' },
        {
          direction: 'OUTPUT',
          itemId: item.itemId,
          batchId: existingOutput.batchId,
          quantity: '3',
        },
      ],
      { wastageTreatment: 'CAPITALIZE_TO_OUTPUT' },
    );

    const posted = await repackingService.postOrder(draft.order.id);

    expect(posted.order.status).toBe('POSTED');
    expect(posted.lines[1]).toMatchObject({
      direction: 'OUTPUT',
      batchId: existingOutput.batchId,
      allocatedCost: '15.0000',
    });
    const outputBatch = requireRow(
      (
        await db.query<BatchRow>('SELECT * FROM inventory_batches WHERE id = $1', [
          existingOutput.batchId,
        ])
      ).rows,
      'reused output batch',
    );
    expect(outputBatch.remaining_qty).toBe('5.000000');
    expect(outputBatch.initial_qty).toBe('2.000000');
    const batchCount = await db.query<CountRow>(
      'SELECT count(*)::int AS count FROM inventory_batches WHERE warehouse_id = $1 AND item_id = $2',
      [warehouseId, item.itemId],
    );
    expect(requireRow(batchCount.rows, 'batch count').count).toBe(2);
    const movements = await db.query<MovementRow>(
      `SELECT id, warehouse_id, item_id, batch_id, movement_type, ref_type, ref_id,
              qty_change, cost_snapshot, balance_after, source_line_id
         FROM stock_movements
        WHERE ref_id = $1
        ORDER BY id`,
      [draft.order.id],
    );
    expect(movements.rows.map((row) => row.movement_type)).toEqual([
      'REPACK_OUT',
      'REPACK_WASTE',
      'REPACK_IN',
    ]);
    expect(movements.rows[0]?.qty_change).toBe('-3.000000');
    expect(movements.rows[1]?.qty_change).toBe('-1.000000');
    expect(movements.rows[2]).toMatchObject({
      batch_id: existingOutput.batchId,
      movement_type: 'REPACK_IN',
      qty_change: '3.000000',
      cost_snapshot: '5.000000',
    });
  });

  it('rolls back post entirely when input stock is insufficient', async () => {
    const sourceBatchId = await seedStock(item, '5', '5', 'LOT-SHORT');
    const draft = await createDraft([
      { direction: 'INPUT', itemId: item.itemId, batchId: sourceBatchId, quantity: '10' },
      { direction: 'OUTPUT', itemId: item.itemId, quantity: '8' },
    ]);

    await expect(repackingService.postOrder(draft.order.id)).rejects.toThrow(
      InsufficientStockException,
    );

    const fetched = await repackingService.getOrder(draft.order.id);
    expect(fetched.order.status).toBe('DRAFT');
    expect(fetched.lines[1]).toMatchObject({ batchId: null, allocatedCost: null });
    const movements = await db.query<CountRow>(
      'SELECT count(*)::int AS count FROM stock_movements WHERE ref_id = $1',
      [draft.order.id],
    );
    expect(requireRow(movements.rows, 'movement count').count).toBe(0);
    const source = requireRow(
      (await db.query<BatchRow>('SELECT * FROM inventory_batches WHERE id = $1', [sourceBatchId]))
        .rows,
      'source batch',
    );
    expect(source.remaining_qty).toBe('5.000000');
  });

  it('rejects a mismatched explicit output batch cost before moving stock', async () => {
    const sourceBatchId = await seedStock(item, '4', '5', 'LOT-D');
    const wrongOutput = await inventoryService.recordInbound({
      warehouseId,
      itemId: item.itemId,
      quantity: '1',
      unitCost: '7',
      batchNumber: 'WRONG-COST',
      movementType: 'OPENING_BALANCE',
      createdBy: actor.userId,
    });
    const draft = await createDraft([
      { direction: 'INPUT', itemId: item.itemId, batchId: sourceBatchId, quantity: '4' },
      {
        direction: 'OUTPUT',
        itemId: item.itemId,
        batchId: wrongOutput.batchId,
        quantity: '4',
      },
    ]);

    await expect(repackingService.postOrder(draft.order.id)).rejects.toThrow(
      DomainValidationException,
    );
    expect((await repackingService.getOrder(draft.order.id)).order.status).toBe('DRAFT');
    const movements = await db.query<CountRow>(
      'SELECT count(*)::int AS count FROM stock_movements WHERE ref_id = $1',
      [draft.order.id],
    );
    expect(requireRow(movements.rows, 'movement count').count).toBe(0);
  });

  it('reverses a posted repack through linked opposite movements with mirrored cost and no waste', async () => {
    const sourceBatchId = await seedStock(item, '10', '5', 'LOT-REV');
    const draft = await createDraft([
      { direction: 'INPUT', itemId: item.itemId, batchId: sourceBatchId, quantity: '10' },
      { direction: 'OUTPUT', itemId: item.itemId, quantity: '8' },
    ]);
    const posted = await repackingService.postOrder(draft.order.id);
    const outputLine = posted.lines[1];
    if (outputLine === undefined) {
      throw new Error('Missing output line');
    }
    const outputBatchId = outputLine.batchId as string;
    expect(outputLine.allocatedCost).toBe('40.0000');
    const key = 'reverse-repack-key';

    const reversedResponse = await request(server())
      .post(`/api/v1/repacking/orders/${draft.order.id}/reverse`)
      .set('x-actor-id', actor.userId)
      .set('x-actor-roles', 'admin')
      .set('idempotency-key', key)
      .send({ createdBy: actor.userId, notes: 'reverse it' });
    expect(reversedResponse.status).toBe(201);
    const reversal = apiData<RepackOrderWithLines>(reversedResponse);
    expect(reversal.order).toMatchObject({
      status: 'POSTED',
      reversesRepackOrderId: draft.order.id,
      notes: 'reverse it',
    });
    expect(reversal.lines).toHaveLength(2);
    expect(reversal.lines[0]).toMatchObject({
      direction: 'OUTPUT',
      itemId: item.itemId,
      batchId: sourceBatchId,
      baseQty: '10.000000',
      allocatedCost: '50.0000',
    });
    expect(reversal.lines[1]).toMatchObject({
      direction: 'INPUT',
      itemId: item.itemId,
      batchId: outputBatchId,
      baseQty: '8.000000',
      allocatedCost: null,
    });

    const replay = await request(server())
      .post(`/api/v1/repacking/orders/${draft.order.id}/reverse`)
      .set('x-actor-id', actor.userId)
      .set('x-actor-roles', 'admin')
      .set('idempotency-key', key)
      .send({ createdBy: actor.userId, notes: 'reverse it' });
    expect(replay.status).toBe(201);
    expect(replay.body).toEqual(reversedResponse.body);

    const source = requireRow(
      (await db.query<BatchRow>('SELECT * FROM inventory_batches WHERE id = $1', [sourceBatchId]))
        .rows,
      'restored source batch',
    );
    expect(source.remaining_qty).toBe('10.000000');
    const outputBatch = requireRow(
      (await db.query<BatchRow>('SELECT * FROM inventory_batches WHERE id = $1', [outputBatchId]))
        .rows,
      'consumed output batch',
    );
    expect(outputBatch.remaining_qty).toBe('0.000000');

    const reversalMovements = await db.query<MovementRow>(
      `SELECT id, warehouse_id, item_id, batch_id, movement_type, ref_type, ref_id,
              qty_change, cost_snapshot, balance_after, source_line_id
         FROM stock_movements
        WHERE ref_id = $1
        ORDER BY id`,
      [reversal.order.id],
    );
    expect(reversalMovements.rows).toEqual([
      expect.objectContaining({
        batch_id: outputBatchId,
        movement_type: 'REPACK_OUT',
        ref_type: 'REPACK_ORDER',
        qty_change: '-8.000000',
        cost_snapshot: '5.000000',
        balance_after: '0.000000',
        source_line_id: reversal.lines[1]?.id,
      }),
      expect.objectContaining({
        batch_id: sourceBatchId,
        movement_type: 'REPACK_IN',
        ref_type: 'REPACK_ORDER',
        qty_change: '10.000000',
        cost_snapshot: '5.000000',
        balance_after: '10.000000',
        source_line_id: reversal.lines[0]?.id,
      }),
    ]);
    const wasteCount = await db.query<CountRow>(
      `SELECT count(*)::int AS count FROM stock_movements
        WHERE ref_id = $1 AND movement_type = 'REPACK_WASTE'`,
      [reversal.order.id],
    );
    expect(requireRow(wasteCount.rows, 'waste count').count).toBe(0);

    const reversalAudits = await db.query<AuditRow>(
      `SELECT action, entity_type, entity_id
         FROM audit_logs
        WHERE entity_type = 'repack_order' AND entity_id = $1
        ORDER BY id`,
      [reversal.order.id],
    );
    expect(reversalAudits.rows.map((row) => row.action)).toEqual([
      'REPACK_ORDER_POSTED',
      'REPACK_ORDER_REVERSED',
    ]);

    const secondReverse = await request(server())
      .post(`/api/v1/repacking/orders/${draft.order.id}/reverse`)
      .set('x-actor-id', actor.userId)
      .set('x-actor-roles', 'admin')
      .set('idempotency-key', 'reverse-again')
      .send({ createdBy: actor.userId });
    expect(secondReverse.status).toBe(422);
    const reverseReversal = await request(server())
      .post(`/api/v1/repacking/orders/${reversal.order.id}/reverse`)
      .set('x-actor-id', actor.userId)
      .set('x-actor-roles', 'admin')
      .set('idempotency-key', 'reverse-reversal')
      .send({ createdBy: actor.userId });
    expect(reverseReversal.status).toBe(422);
  });
});
