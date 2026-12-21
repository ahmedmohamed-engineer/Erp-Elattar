import { Global, Module } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { ActorContextModule } from '../auth/actor-context.module';
import { ObservabilityController } from './observability.controller';
import { ObservabilityService } from './observability.service';
import { OperationalMetricsService } from './operational-metrics.service';
import { RequestContextMiddleware } from './request-context.middleware';
import { RequestContextService } from './request-context.service';
import { RequestLoggingInterceptor } from './request-logging.interceptor';

@Global()
@Module({
  imports: [ActorContextModule],
  controllers: [ObservabilityController],
  providers: [
    RequestContextService,
    RequestContextMiddleware,
    RequestLoggingInterceptor,
    { provide: APP_INTERCEPTOR, useExisting: RequestLoggingInterceptor },
    OperationalMetricsService,
    ObservabilityService,
  ],
  exports: [
    RequestContextService,
    RequestContextMiddleware,
    RequestLoggingInterceptor,
    OperationalMetricsService,
    ObservabilityService,
  ],
})
export class ObservabilityModule {}
