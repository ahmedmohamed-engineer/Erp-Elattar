import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { RequirePermission } from '../../../common/auth/auth.decorators';
import { PERMISSIONS } from '../../../common/auth/permissions';
import { ApiResponseFactory, type ApiResponse } from '../../../common/http/api-response';
import { IdempotencyGuard } from '../../../common/idempotency/idempotency.guard';
import { IdempotencyInterceptor } from '../../../common/idempotency/idempotency.interceptor';
import { Idempotent } from '../../../common/idempotency/idempotent.decorator';
import { CreateStockTransferDto } from '../dto/create-stock-transfer.dto';
import { ReverseStockTransferDto } from '../dto/reverse-stock-transfer.dto';
import { StockTransferService } from '../services/stock-transfer.service';
import type { StockTransferWithLines } from '../stock-transfer.types';

@Controller('inventory/transfers')
@UseInterceptors(IdempotencyInterceptor)
export class StockTransferController {
  constructor(private readonly stockTransferService: StockTransferService) {}

  @Post()
  @UseGuards(IdempotencyGuard)
  @RequirePermission(PERMISSIONS.INVENTORY_OPERATE)
  @Idempotent()
  async createTransfer(
    @Body() dto: CreateStockTransferDto,
  ): Promise<ApiResponse<StockTransferWithLines>> {
    const transfer = await this.stockTransferService.createTransfer(dto);
    return ApiResponseFactory.success<StockTransferWithLines>(transfer);
  }

  @Get(':transferId')
  async getTransfer(
    @Param('transferId', new ParseUUIDPipe()) transferId: string,
  ): Promise<ApiResponse<StockTransferWithLines>> {
    const transfer = await this.stockTransferService.getTransfer(transferId);
    return ApiResponseFactory.success<StockTransferWithLines>(transfer);
  }

  @Post(':transferId/post')
  @UseGuards(IdempotencyGuard)
  @RequirePermission(PERMISSIONS.INVENTORY_OPERATE)
  @Idempotent()
  async postTransfer(
    @Param('transferId', new ParseUUIDPipe()) transferId: string,
  ): Promise<ApiResponse<StockTransferWithLines>> {
    const transfer = await this.stockTransferService.postTransfer(transferId);
    return ApiResponseFactory.success<StockTransferWithLines>(transfer);
  }

  @Post(':transferId/reverse')
  @UseGuards(IdempotencyGuard)
  @RequirePermission(PERMISSIONS.INVENTORY_CONTROL)
  @Idempotent()
  async reverseTransfer(
    @Param('transferId', new ParseUUIDPipe()) transferId: string,
    @Body() dto: ReverseStockTransferDto,
  ): Promise<ApiResponse<StockTransferWithLines>> {
    const transfer = await this.stockTransferService.reverseTransfer(transferId, dto);
    return ApiResponseFactory.success<StockTransferWithLines>(transfer);
  }
}
