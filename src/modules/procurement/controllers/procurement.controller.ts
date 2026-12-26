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
import { CreatePurchaseInvoiceDto } from '../dto/create-purchase-invoice.dto';
import { CreatePurchaseReturnDto } from '../dto/create-purchase-return.dto';
import type { PurchaseInvoiceWithLines, PurchaseReturnWithLines } from '../procurement.types';
import { ProcurementService } from '../services/procurement.service';

@Controller('procurement')
@UseInterceptors(IdempotencyInterceptor)
export class ProcurementController {
  constructor(private readonly procurementService: ProcurementService) {}

  @Post('purchase-invoices')
  @UseGuards(IdempotencyGuard)
  @RequirePermission(PERMISSIONS.PROCUREMENT_WRITE)
  @Idempotent()
  async createPurchaseInvoice(
    @Body() dto: CreatePurchaseInvoiceDto,
  ): Promise<ApiResponse<PurchaseInvoiceWithLines>> {
    const result: PurchaseInvoiceWithLines =
      await this.procurementService.createPurchaseInvoice(dto);
    return ApiResponseFactory.success<PurchaseInvoiceWithLines>(result);
  }

  @Get('purchase-invoices/:invoiceId')
  async getPurchaseInvoice(
    @Param('invoiceId', new ParseUUIDPipe()) invoiceId: string,
  ): Promise<ApiResponse<PurchaseInvoiceWithLines>> {
    const result: PurchaseInvoiceWithLines =
      await this.procurementService.getPurchaseInvoice(invoiceId);
    return ApiResponseFactory.success<PurchaseInvoiceWithLines>(result);
  }

  @Post('purchase-invoices/:invoiceId/post')
  @UseGuards(IdempotencyGuard)
  @RequirePermission(PERMISSIONS.PROCUREMENT_WRITE)
  @Idempotent()
  async postPurchaseInvoice(
    @Param('invoiceId', new ParseUUIDPipe()) invoiceId: string,
  ): Promise<ApiResponse<PurchaseInvoiceWithLines>> {
    const result: PurchaseInvoiceWithLines =
      await this.procurementService.postPurchaseInvoice(invoiceId);
    return ApiResponseFactory.success<PurchaseInvoiceWithLines>(result);
  }

  @Post('purchase-returns')
  @UseGuards(IdempotencyGuard)
  @RequirePermission(PERMISSIONS.PROCUREMENT_WRITE)
  @Idempotent()
  async createPurchaseReturn(
    @Body() dto: CreatePurchaseReturnDto,
  ): Promise<ApiResponse<PurchaseReturnWithLines>> {
    const result: PurchaseReturnWithLines = await this.procurementService.createPurchaseReturn(dto);
    return ApiResponseFactory.success<PurchaseReturnWithLines>(result);
  }

  @Get('purchase-returns/:returnId')
  async getPurchaseReturn(
    @Param('returnId', new ParseUUIDPipe()) returnId: string,
  ): Promise<ApiResponse<PurchaseReturnWithLines>> {
    const result: PurchaseReturnWithLines =
      await this.procurementService.getPurchaseReturn(returnId);
    return ApiResponseFactory.success<PurchaseReturnWithLines>(result);
  }

  @Post('purchase-returns/:returnId/post')
  @UseGuards(IdempotencyGuard)
  @RequirePermission(PERMISSIONS.PROCUREMENT_WRITE)
  @Idempotent()
  async postPurchaseReturn(
    @Param('returnId', new ParseUUIDPipe()) returnId: string,
  ): Promise<ApiResponse<PurchaseReturnWithLines>> {
    const result: PurchaseReturnWithLines =
      await this.procurementService.postPurchaseReturn(returnId);
    return ApiResponseFactory.success<PurchaseReturnWithLines>(result);
  }
}
