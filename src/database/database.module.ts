import { Global, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Pool } from 'pg';
import type { DatabaseConfig } from '../config/configuration';
import { DATABASE_POOL } from './database.constants';
import { DatabaseService } from './database.service';

@Global()
@Module({
  providers: [
    {
      provide: DatabaseService,
      inject: [ConfigService],
      useFactory: (config: ConfigService): DatabaseService =>
        DatabaseService.getInstance(config.getOrThrow<DatabaseConfig>('database')),
    },
    {
      provide: DATABASE_POOL,
      inject: [DatabaseService],
      useFactory: (database: DatabaseService): Pool => database.pool,
    },
  ],
  exports: [DATABASE_POOL, DatabaseService],
})
export class DatabaseModule {}
