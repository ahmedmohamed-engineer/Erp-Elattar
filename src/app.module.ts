import { Module, type MiddlewareConsumer, type NestModule } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { AppConfigModule } from './config/config.module';
import { DatabaseModule } from './database';
import { ActorContextMiddleware } from './common/auth/actor-context.middleware';
import { ActorContextModule } from './common/auth/actor-context.module';
import { ActorGuard } from './common/auth/actor.guard';
import { ObservabilityModule } from './common/observability/observability.module';
import { RequestContextMiddleware } from './common/observability/request-context.middleware';
import { AuditModule } from './modules/audit/audit.module';
import { AuthModule } from './modules/auth/auth.module';
import { CatalogModule } from './modules/catalog/catalog.module';
import { InventoryModule } from './modules/inventory/inventory.module';
import { OpeningBalancesModule } from './modules/opening-balances/opening-balances.module';
import { PartiesModule } from './modules/parties/parties.module';
import { ProcurementModule } from './modules/procurement/procurement.module';
import { ReconciliationModule } from './modules/reconciliation/reconciliation.module';
import { RepackingModule } from './modules/repacking/repacking.module';
import { SalesModule } from './modules/sales/sales.module';
import { TreasuryModule } from './modules/treasury/treasury.module';
import { AppController } from './app.controller';

@Module({
  imports: [
    AppConfigModule,
    DatabaseModule,
    ObservabilityModule,
    ActorContextModule,
    CatalogModule,
    PartiesModule,
    InventoryModule,
    RepackingModule,
    ProcurementModule,
    SalesModule,
    TreasuryModule,
    OpeningBalancesModule,
    ReconciliationModule,
    AuthModule,
    AuditModule,
  ],
  controllers: [AppController],
  providers: [{ provide: APP_GUARD, useClass: ActorGuard }],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(RequestContextMiddleware, ActorContextMiddleware).forRoutes('*');
  }
}
