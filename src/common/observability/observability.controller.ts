import { Controller, Get, HttpStatus, Res } from '@nestjs/common';
import type { Response } from 'express';
import { Public, RequirePermission } from '../auth/auth.decorators';
import { PERMISSIONS } from '../auth/permissions';
import { ApiResponseFactory, type ApiResponse } from '../http/api-response';
import type { OperationalMetricsSnapshot } from './operational-metrics.service';
import { ObservabilityService, type ReadinessReport } from './observability.service';
import { RequestContextService } from './request-context.service';

@Controller('health')
export class ObservabilityController {
  constructor(
    private readonly observabilityService: ObservabilityService,
    private readonly requestContextService: RequestContextService,
  ) {}

  @Public()
  @Get('ready')
  async ready(
    @Res({ passthrough: true }) response: Response,
  ): Promise<ApiResponse<ReadinessReport>> {
    const report = await this.observabilityService.readiness();
    if (report.status !== 'ready') {
      response.status(HttpStatus.SERVICE_UNAVAILABLE);
    }
    return ApiResponseFactory.success(report, this.responseMeta());
  }

  @RequirePermission(PERMISSIONS.OBSERVABILITY_READ)
  @Get('metrics')
  metrics(): ApiResponse<OperationalMetricsSnapshot> {
    return ApiResponseFactory.success(this.observabilityService.metrics(), this.responseMeta());
  }

  private responseMeta(): { requestId?: string } {
    const requestId = this.requestContextService.getRequestId();
    return requestId === undefined ? {} : { requestId };
  }
}
