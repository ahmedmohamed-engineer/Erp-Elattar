import { Controller, Get } from '@nestjs/common';
import { RequirePermission } from '../../../common/auth/auth.decorators';
import { PERMISSIONS } from '../../../common/auth/permissions';
import { ApiResponseFactory, type ApiResponse } from '../../../common/http/api-response';
import type { ReconciliationReport } from '../../../common/reconciliation/reconciliation.types';
import { ReconciliationService } from '../services/reconciliation.service';

@Controller('reconciliation')
export class ReconciliationController {
  constructor(private readonly reconciliationService: ReconciliationService) {}

  @Get()
  @RequirePermission(PERMISSIONS.RECONCILIATION_READ)
  async getReport(): Promise<ApiResponse<ReconciliationReport>> {
    const report: ReconciliationReport = await this.reconciliationService.run();
    return ApiResponseFactory.success<ReconciliationReport>(report);
  }
}
