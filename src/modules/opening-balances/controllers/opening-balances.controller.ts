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
import { CreateOpeningBalanceDto } from '../dto/create-opening-balance.dto';
import { ReverseOpeningBalanceDto } from '../dto/reverse-opening-balance.dto';
import type { OpeningBalanceWithLines } from '../opening-balances.types';
import { OpeningBalancesService } from '../services/opening-balances.service';

@Controller('opening-balances')
@UseInterceptors(IdempotencyInterceptor)
export class OpeningBalancesController {
  constructor(private readonly openingBalancesService: OpeningBalancesService) {}

  @Post()
  @UseGuards(IdempotencyGuard)
  @RequirePermission(PERMISSIONS.OPENING_BALANCE_POST)
  @Idempotent()
  async createOpeningBalance(
    @Body() dto: CreateOpeningBalanceDto,
  ): Promise<ApiResponse<OpeningBalanceWithLines>> {
    const openingBalance = await this.openingBalancesService.createOpeningBalance(dto);
    return ApiResponseFactory.success<OpeningBalanceWithLines>(openingBalance);
  }

  @Get(':openingBalanceId')
  async getOpeningBalance(
    @Param('openingBalanceId', new ParseUUIDPipe()) openingBalanceId: string,
  ): Promise<ApiResponse<OpeningBalanceWithLines>> {
    const openingBalance = await this.openingBalancesService.getOpeningBalance(openingBalanceId);
    return ApiResponseFactory.success<OpeningBalanceWithLines>(openingBalance);
  }

  @Post(':openingBalanceId/reverse')
  @UseGuards(IdempotencyGuard)
  @RequirePermission(PERMISSIONS.OPENING_BALANCE_REVERSE)
  @Idempotent()
  async reverseOpeningBalance(
    @Param('openingBalanceId', new ParseUUIDPipe()) openingBalanceId: string,
    @Body() dto: ReverseOpeningBalanceDto,
  ): Promise<ApiResponse<OpeningBalanceWithLines>> {
    const openingBalance = await this.openingBalancesService.reverseOpeningBalance(
      openingBalanceId,
      dto,
    );
    return ApiResponseFactory.success<OpeningBalanceWithLines>(openingBalance);
  }
}
