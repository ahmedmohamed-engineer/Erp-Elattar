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
} from '@nestjs/common';
import { ApiResponseFactory, type ApiResponse } from '../../../common/http/api-response';
import { IdempotencyGuard } from '../../../common/idempotency/idempotency.guard';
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
export class InventoryController {
  constructor(private readonly inventoryService: InventoryService) {}

  @Post('warehouses')
  @UseGuards(IdempotencyGuard)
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
  async recordInbound(
    @Body() dto: RecordInboundMovementDto,
  ): Promise<ApiResponse<StockMovementRecord>> {
    const movement: StockMovementRecord = await this.inventoryService.recordInbound(dto);
    return ApiResponseFactory.success<StockMovementRecord>(movement);
  }

  @Post('stock/outbound')
  @UseGuards(IdempotencyGuard)
  async issueStock(
    @Body() dto: RecordOutboundMovementDto,
  ): Promise<ApiResponse<FefoAllocationResult>> {
    const result: FefoAllocationResult = await this.inventoryService.issueStockFefo(dto);
    return ApiResponseFactory.success<FefoAllocationResult>(result);
  }

  @Post('movements/:movementId/reversal')
  @UseGuards(IdempotencyGuard)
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
