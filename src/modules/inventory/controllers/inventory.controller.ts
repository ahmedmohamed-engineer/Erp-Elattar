import {
  Body,
  Controller,
  Get,
  Param,
  ParseIntPipe,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { RequirePermission } from '../../../common/auth/auth.decorators';
import { PERMISSIONS } from '../../../common/auth/permissions';
import { ApiResponseFactory, type ApiResponse } from '../../../common/http/api-response';
import { IdempotencyGuard } from '../../../common/idempotency/idempotency.guard';
import { IdempotencyInterceptor } from '../../../common/idempotency/idempotency.interceptor';
import { Idempotent } from '../../../common/idempotency/idempotent.decorator';
import { AdjustStockDto } from '../dto/adjust-stock.dto';
import { CreateWarehouseDto } from '../dto/create-warehouse.dto';
import { ListBatchesQueryDto } from '../dto/list-batches-query.dto';
import { ListWarehousesQueryDto } from '../dto/list-warehouses-query.dto';
import { RecordInboundMovementDto } from '../dto/record-inbound-movement.dto';
import { RecordOutboundMovementDto } from '../dto/record-outbound-movement.dto';
import { ReverseMovementDto } from '../dto/reverse-movement.dto';
import { UpdateWarehouseDto } from '../dto/update-warehouse.dto';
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
  @RequirePermission(PERMISSIONS.INVENTORY_CONTROL)
  @Idempotent()
  async createWarehouse(@Body() dto: CreateWarehouseDto): Promise<ApiResponse<WarehouseRecord>> {
    const warehouse: WarehouseRecord = await this.inventoryService.createWarehouse(dto);
    return ApiResponseFactory.success<WarehouseRecord>(warehouse);
  }

  @Get('warehouses')
  async listWarehouses(
    @Query() query: ListWarehousesQueryDto,
  ): Promise<ApiResponse<WarehouseRecord[]>> {
    const result = await this.inventoryService.listWarehouses(query);
    const totalPages = result.total === 0 ? 0 : Math.ceil(result.total / result.pageSize);
    return ApiResponseFactory.success<WarehouseRecord[]>(result.items, {
      pagination: {
        page: result.page,
        pageSize: result.pageSize,
        total: result.total,
        totalPages,
      },
    });
  }

  @Get('warehouses/:warehouseId')
  async getWarehouse(
    @Param('warehouseId', new ParseUUIDPipe()) warehouseId: string,
  ): Promise<ApiResponse<WarehouseRecord>> {
    const warehouse: WarehouseRecord = await this.inventoryService.getWarehouse(warehouseId);
    return ApiResponseFactory.success<WarehouseRecord>(warehouse);
  }

  @Patch('warehouses/:warehouseId')
  @RequirePermission(PERMISSIONS.INVENTORY_CONTROL)
  async updateWarehouse(
    @Param('warehouseId', new ParseUUIDPipe()) warehouseId: string,
    @Body() dto: UpdateWarehouseDto,
  ): Promise<ApiResponse<WarehouseRecord>> {
    const warehouse: WarehouseRecord = await this.inventoryService.updateWarehouse(
      warehouseId,
      dto,
    );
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
  @RequirePermission(PERMISSIONS.INVENTORY_OPERATE)
  @Idempotent()
  async recordInbound(
    @Body() dto: RecordInboundMovementDto,
  ): Promise<ApiResponse<StockMovementRecord>> {
    const movement: StockMovementRecord = await this.inventoryService.recordInbound(dto);
    return ApiResponseFactory.success<StockMovementRecord>(movement);
  }

  @Post('stock/outbound')
  @UseGuards(IdempotencyGuard)
  @RequirePermission(PERMISSIONS.INVENTORY_OPERATE)
  @Idempotent()
  async issueStock(
    @Body() dto: RecordOutboundMovementDto,
  ): Promise<ApiResponse<FefoAllocationResult>> {
    const result: FefoAllocationResult = await this.inventoryService.issueStockFefo(dto);
    return ApiResponseFactory.success<FefoAllocationResult>(result);
  }

  @Post('stock/adjustments')
  @UseGuards(IdempotencyGuard)
  @RequirePermission(PERMISSIONS.INVENTORY_CONTROL)
  @Idempotent()
  async adjustStock(@Body() dto: AdjustStockDto): Promise<ApiResponse<StockMovementRecord>> {
    const movement: StockMovementRecord = await this.inventoryService.adjustStock(dto);
    return ApiResponseFactory.success<StockMovementRecord>(movement);
  }

  @Post('movements/:movementId/reversal')
  @UseGuards(IdempotencyGuard)
  @RequirePermission(PERMISSIONS.INVENTORY_CONTROL)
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
