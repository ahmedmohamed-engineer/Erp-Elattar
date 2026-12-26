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
import { CreateSalesInvoiceDto } from '../dto/create-sales-invoice.dto';
import { CreateSalesReturnDto } from '../dto/create-sales-return.dto';
import type { SalesInvoiceWithLines, SalesReturnWithLines } from '../sales.types';
import { SalesService } from '../services/sales.service';

@Controller('sales')
@UseInterceptors(IdempotencyInterceptor)
export class SalesController {
  constructor(private readonly salesService: SalesService) {}

  @Post('invoices')
  @UseGuards(IdempotencyGuard)
  @RequirePermission(PERMISSIONS.SALES_WRITE)
  @Idempotent()
  async createSalesInvoice(
    @Body() dto: CreateSalesInvoiceDto,
  ): Promise<ApiResponse<SalesInvoiceWithLines>> {
    const result: SalesInvoiceWithLines = await this.salesService.createSalesInvoice(dto);
    return ApiResponseFactory.success<SalesInvoiceWithLines>(result);
  }

  @Get('invoices/:invoiceId')
  async getSalesInvoice(
    @Param('invoiceId', new ParseUUIDPipe()) invoiceId: string,
  ): Promise<ApiResponse<SalesInvoiceWithLines>> {
    const result: SalesInvoiceWithLines = await this.salesService.getSalesInvoice(invoiceId);
    return ApiResponseFactory.success<SalesInvoiceWithLines>(result);
  }

  @Post('invoices/:invoiceId/post')
  @UseGuards(IdempotencyGuard)
  @RequirePermission(PERMISSIONS.SALES_CONTROL)
  @Idempotent()
  async postSalesInvoice(
    @Param('invoiceId', new ParseUUIDPipe()) invoiceId: string,
  ): Promise<ApiResponse<SalesInvoiceWithLines>> {
    const result: SalesInvoiceWithLines = await this.salesService.postSalesInvoice(invoiceId);
    return ApiResponseFactory.success<SalesInvoiceWithLines>(result);
  }

  @Post('returns')
  @UseGuards(IdempotencyGuard)
  @RequirePermission(PERMISSIONS.SALES_WRITE)
  @Idempotent()
  async createSalesReturn(
    @Body() dto: CreateSalesReturnDto,
  ): Promise<ApiResponse<SalesReturnWithLines>> {
    const result: SalesReturnWithLines = await this.salesService.createSalesReturn(dto);
    return ApiResponseFactory.success<SalesReturnWithLines>(result);
  }

  @Get('returns/:returnId')
  async getSalesReturn(
    @Param('returnId', new ParseUUIDPipe()) returnId: string,
  ): Promise<ApiResponse<SalesReturnWithLines>> {
    const result: SalesReturnWithLines = await this.salesService.getSalesReturn(returnId);
    return ApiResponseFactory.success<SalesReturnWithLines>(result);
  }

  @Post('returns/:returnId/post')
  @UseGuards(IdempotencyGuard)
  @RequirePermission(PERMISSIONS.SALES_CONTROL)
  @Idempotent()
  async postSalesReturn(
    @Param('returnId', new ParseUUIDPipe()) returnId: string,
  ): Promise<ApiResponse<SalesReturnWithLines>> {
    const result: SalesReturnWithLines = await this.salesService.postSalesReturn(returnId);
    return ApiResponseFactory.success<SalesReturnWithLines>(result);
  }
}
