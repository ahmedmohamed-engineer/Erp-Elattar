import {
  Body,
  Controller,
  Get,
  Param,
  ParseIntPipe,
  ParseUUIDPipe,
  Post,
  Query,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { Roles } from '../../../common/auth/auth.decorators';
import {
  INVENTORY_CONTROL_ROLES,
  INVENTORY_OPERATION_ROLES,
} from '../../../common/auth/role-policies';
import { ApiResponseFactory, type ApiResponse } from '../../../common/http/api-response';
import { IdempotencyGuard } from '../../../common/idempotency/idempotency.guard';
import { IdempotencyInterceptor } from '../../../common/idempotency/idempotency.interceptor';
import { Idempotent } from '../../../common/idempotency/idempotent.decorator';
import { AdjustStockDto } from '../dto/adjust-stock.dto';
import { CreateWarehouseDto } from '../dto/create-warehouse.dto';
import { ListBatchesQueryDto } from '../dto/list-batches-query.dto';
import { RecordInboundMovementDto } from '../dto/record-inbound-movement.dto';
import { RecordOutboundMovementDto } from '../dto/record-outbound-movement.dto';
import { ReverseMovementDto } from '../dto/reverse-movement.dto';
import type {
  FefoAllocationResult,
  InventoryBatchRecord,
  StockMovementRecord,
  WarehouseRecord,
} from '../inventory.types';
import { InventoryService } from '../services/inventory.service';

@Controller('inventory')
@UseInterceptors(IdempotencyInterceptor)
export class InventoryController {
  constructor(private readonly inventoryService: InventoryService) {}

  @Post('warehouses')
  @UseGuards(IdempotencyGuard)
  @Roles(...INVENTORY_CONTROL_ROLES)
  @Idempotent()
  async createWarehouse(@Body() dto: CreateWarehouseDto): Promise<ApiResponse<WarehouseRecord>> {
    const warehouse: WarehouseRecord = await this.inventoryService.createWarehouse(dto);
    return ApiResponseFactory.success<WarehouseRecord>(warehouse);
  }

  @Get('warehouses')
  async listWarehouses(): Promise<ApiResponse<WarehouseRecord[]>> {
    const warehouses: WarehouseRecord[] = await this.inventoryService.listWarehouses();
    return ApiResponseFactory.success<WarehouseRecord[]>(warehouses);
  }

  @Get('warehouses/:warehouseId')
  async getWarehouse(
    @Param('warehouseId', new ParseUUIDPipe()) warehouseId: string,
  ): Promise<ApiResponse<WarehouseRecord>> {
    const warehouse: WarehouseRecord = await this.inventoryService.getWarehouse(warehouseId);
    return ApiResponseFactory.success<WarehouseRecord>(warehouse);
  }

  @Get('batches')
  async listBatches(
    @Query() query: ListBatchesQueryDto,
  ): Promise<ApiResponse<InventoryBatchRecord[]>> {
    const batches: InventoryBatchRecord[] = await this.inventoryService.listBatches(query);
    return ApiResponseFactory.success<InventoryBatchRecord[]>(batches);
  }

  @Post('stock/inbound')
  @UseGuards(IdempotencyGuard)
  @Roles(...INVENTORY_OPERATION_ROLES)
  @Idempotent()
  async recordInbound(
    @Body() dto: RecordInboundMovementDto,
  ): Promise<ApiResponse<StockMovementRecord>> {
    const movement: StockMovementRecord = await this.inventoryService.recordInbound(dto);
    return ApiResponseFactory.success<StockMovementRecord>(movement);
  }

  @Post('stock/outbound')
  @UseGuards(IdempotencyGuard)
  @Roles(...INVENTORY_OPERATION_ROLES)
  @Idempotent()
  async issueStock(
    @Body() dto: RecordOutboundMovementDto,
  ): Promise<ApiResponse<FefoAllocationResult>> {
    const result: FefoAllocationResult = await this.inventoryService.issueStockFefo(dto);
    return ApiResponseFactory.success<FefoAllocationResult>(result);
  }

  @Post('stock/adjustments')
  @UseGuards(IdempotencyGuard)
  @Roles(...INVENTORY_CONTROL_ROLES)
  @Idempotent()
  async adjustStock(@Body() dto: AdjustStockDto): Promise<ApiResponse<StockMovementRecord>> {
    const movement: StockMovementRecord = await this.inventoryService.adjustStock(dto);
    return ApiResponseFactory.success<StockMovementRecord>(movement);
  }

  @Post('movements/:movementId/reversal')
  @UseGuards(IdempotencyGuard)
  @Roles(...INVENTORY_CONTROL_ROLES)
  @Idempotent()
  async reverseMovement(
    @Param('movementId', new ParseIntPipe()) movementId: number,
    @Body() dto: ReverseMovementDto,
  ): Promise<ApiResponse<StockMovementRecord>> {
    const movement: StockMovementRecord = await this.inventoryService.reverseMovement(
      String(movementId),
      dto,
    );
    return ApiResponseFactory.success<StockMovementRecord>(movement);
  }
}
