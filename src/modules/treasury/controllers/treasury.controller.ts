import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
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
import { AllocatePaymentDto } from '../dto/allocate-payment.dto';
import { CreateExpenseDto } from '../dto/create-expense.dto';
import { CreateFinancialAccountDto } from '../dto/create-financial-account.dto';
import { CreatePaymentDto } from '../dto/create-payment.dto';
import { ListTreasuryTransactionsQueryDto } from '../dto/list-treasury-transactions-query.dto';
import { ReverseExpenseDto } from '../dto/reverse-expense.dto';
import { ReversePaymentDto } from '../dto/reverse-payment.dto';
import type {
  ExpenseRecord,
  FinancialAccountRecord,
  PaymentAllocationRecord,
  PaymentRecord,
  PostExpenseResult,
  PostPaymentResult,
  TreasuryTransactionRecord,
} from '../treasury.types';
import { TreasuryService } from '../services/treasury.service';

@Controller('treasury')
@UseInterceptors(IdempotencyInterceptor)
export class TreasuryController {
  constructor(private readonly treasuryService: TreasuryService) {}

  @Post('accounts')
  @UseGuards(IdempotencyGuard)
  @RequirePermission(PERMISSIONS.TREASURY_CONTROL)
  @Idempotent()
  async createAccount(
    @Body() dto: CreateFinancialAccountDto,
  ): Promise<ApiResponse<FinancialAccountRecord>> {
    const account: FinancialAccountRecord = await this.treasuryService.createFinancialAccount(dto);
    return ApiResponseFactory.success<FinancialAccountRecord>(account);
  }

  @Get('accounts')
  async listAccounts(): Promise<ApiResponse<FinancialAccountRecord[]>> {
    const accounts: FinancialAccountRecord[] = await this.treasuryService.listFinancialAccounts();
    return ApiResponseFactory.success<FinancialAccountRecord[]>(accounts);
  }

  @Get('accounts/:accountId')
  async getAccount(
    @Param('accountId', new ParseUUIDPipe()) accountId: string,
  ): Promise<ApiResponse<FinancialAccountRecord>> {
    const account: FinancialAccountRecord =
      await this.treasuryService.getFinancialAccount(accountId);
    return ApiResponseFactory.success<FinancialAccountRecord>(account);
  }

  @Get('transactions')
  async listTransactions(
    @Query() query: ListTreasuryTransactionsQueryDto,
  ): Promise<ApiResponse<TreasuryTransactionRecord[]>> {
    const transactions: TreasuryTransactionRecord[] =
      await this.treasuryService.listTreasuryTransactions(query.accountId);
    return ApiResponseFactory.success<TreasuryTransactionRecord[]>(transactions);
  }

  @Post('payments')
  @UseGuards(IdempotencyGuard)
  @RequirePermission(PERMISSIONS.TREASURY_WRITE)
  @Idempotent()
  async createPayment(@Body() dto: CreatePaymentDto): Promise<ApiResponse<PaymentRecord>> {
    const payment: PaymentRecord = await this.treasuryService.createPayment(dto);
    return ApiResponseFactory.success<PaymentRecord>(payment);
  }

  @Post('payments/:paymentId/allocations')
  @UseGuards(IdempotencyGuard)
  @RequirePermission(PERMISSIONS.TREASURY_WRITE)
  @Idempotent()
  async allocatePayment(
    @Param('paymentId', new ParseUUIDPipe()) paymentId: string,
    @Body() dto: AllocatePaymentDto,
  ): Promise<ApiResponse<PaymentAllocationRecord>> {
    const allocation: PaymentAllocationRecord = await this.treasuryService.allocatePayment(
      paymentId,
      dto,
    );
    return ApiResponseFactory.success<PaymentAllocationRecord>(allocation);
  }

  @Post('payments/:paymentId/post')
  @UseGuards(IdempotencyGuard)
  @RequirePermission(PERMISSIONS.TREASURY_CONTROL)
  @Idempotent()
  async postPayment(
    @Param('paymentId', new ParseUUIDPipe()) paymentId: string,
  ): Promise<ApiResponse<PostPaymentResult>> {
    const result: PostPaymentResult = await this.treasuryService.postPayment(paymentId);
    return ApiResponseFactory.success<PostPaymentResult>(result);
  }

  @Post('payments/:paymentId/reverse')
  @UseGuards(IdempotencyGuard)
  @RequirePermission(PERMISSIONS.TREASURY_CONTROL)
  @Idempotent()
  async reversePayment(
    @Param('paymentId', new ParseUUIDPipe()) paymentId: string,
    @Body() dto: ReversePaymentDto,
  ): Promise<ApiResponse<PostPaymentResult>> {
    const result: PostPaymentResult = await this.treasuryService.reversePayment(paymentId, dto);
    return ApiResponseFactory.success<PostPaymentResult>(result);
  }

  @Post('expenses')
  @UseGuards(IdempotencyGuard)
  @RequirePermission(PERMISSIONS.TREASURY_CONTROL)
  @Idempotent()
  async createExpense(@Body() dto: CreateExpenseDto): Promise<ApiResponse<ExpenseRecord>> {
    const expense: ExpenseRecord = await this.treasuryService.createExpense(dto);
    return ApiResponseFactory.success<ExpenseRecord>(expense);
  }

  @Post('expenses/:expenseId/post')
  @UseGuards(IdempotencyGuard)
  @RequirePermission(PERMISSIONS.TREASURY_CONTROL)
  @Idempotent()
  async postExpense(
    @Param('expenseId', new ParseUUIDPipe()) expenseId: string,
  ): Promise<ApiResponse<PostExpenseResult>> {
    const result: PostExpenseResult = await this.treasuryService.postExpense(expenseId);
    return ApiResponseFactory.success<PostExpenseResult>(result);
  }

  @Post('expenses/:expenseId/reverse')
  @UseGuards(IdempotencyGuard)
  @RequirePermission(PERMISSIONS.TREASURY_CONTROL)
  @Idempotent()
  async reverseExpense(
    @Param('expenseId', new ParseUUIDPipe()) expenseId: string,
    @Body() dto: ReverseExpenseDto,
  ): Promise<ApiResponse<PostExpenseResult>> {
    const result: PostExpenseResult = await this.treasuryService.reverseExpense(expenseId, dto);
    return ApiResponseFactory.success<PostExpenseResult>(result);
  }
}
