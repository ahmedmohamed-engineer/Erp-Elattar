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
import { CreateRepackOrderDto } from '../dto/create-repack-order.dto';
import { ReverseRepackOrderDto } from '../dto/reverse-repack-order.dto';
import type { RepackOrderWithLines } from '../repacking.types';
import { RepackingService } from '../services/repacking.service';

@Controller('repacking/orders')
@UseInterceptors(IdempotencyInterceptor)
export class RepackingController {
  constructor(private readonly repackingService: RepackingService) {}

  @Post()
  @UseGuards(IdempotencyGuard)
  @RequirePermission(PERMISSIONS.INVENTORY_OPERATE)
  @Idempotent()
  async createOrder(@Body() dto: CreateRepackOrderDto): Promise<ApiResponse<RepackOrderWithLines>> {
    const order = await this.repackingService.createOrder(dto);
    return ApiResponseFactory.success<RepackOrderWithLines>(order);
  }

  @Get(':orderId')
  async getOrder(
    @Param('orderId', new ParseUUIDPipe()) orderId: string,
  ): Promise<ApiResponse<RepackOrderWithLines>> {
    const order = await this.repackingService.getOrder(orderId);
    return ApiResponseFactory.success<RepackOrderWithLines>(order);
  }

  @Post(':orderId/post')
  @UseGuards(IdempotencyGuard)
  @RequirePermission(PERMISSIONS.INVENTORY_OPERATE)
  @Idempotent()
  async postOrder(
    @Param('orderId', new ParseUUIDPipe()) orderId: string,
  ): Promise<ApiResponse<RepackOrderWithLines>> {
    const order = await this.repackingService.postOrder(orderId);
    return ApiResponseFactory.success<RepackOrderWithLines>(order);
  }

  @Post(':orderId/reverse')
  @UseGuards(IdempotencyGuard)
  @RequirePermission(PERMISSIONS.INVENTORY_CONTROL)
  @Idempotent()
  async reverseOrder(
    @Param('orderId', new ParseUUIDPipe()) orderId: string,
    @Body() dto: ReverseRepackOrderDto,
  ): Promise<ApiResponse<RepackOrderWithLines>> {
    const order = await this.repackingService.reverseOrder(orderId, dto);
    return ApiResponseFactory.success<RepackOrderWithLines>(order);
  }
}
