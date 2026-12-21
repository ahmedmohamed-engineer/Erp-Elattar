import { Controller, Get } from '@nestjs/common';
import { Roles } from '../../../common/auth/auth.decorators';
import { RECONCILIATION_READ_ROLES } from '../../../common/auth/role-policies';
import { ApiResponseFactory, type ApiResponse } from '../../../common/http/api-response';
import type { ReconciliationReport } from '../../../common/reconciliation/reconciliation.types';
import { ReconciliationService } from '../services/reconciliation.service';

@Controller('reconciliation')
export class ReconciliationController {
  constructor(private readonly reconciliationService: ReconciliationService) {}

  @Get()
  @Roles(...RECONCILIATION_READ_ROLES)
  async getReport(): Promise<ApiResponse<ReconciliationReport>> {
    const report: ReconciliationReport = await this.reconciliationService.run();
    return ApiResponseFactory.success<ReconciliationReport>(report);
  }
}
