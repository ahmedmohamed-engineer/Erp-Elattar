import { Inject, Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { DecimalMath } from '../../../common/decimal.math';
import type { PartyBalanceSnapshot } from '../../../common/reconciliation/reconciliation.types';
import {
  DomainValidationException,
  EntityNotFoundException,
} from '../../../common/exceptions/domain-exceptions';
import {
  TRANSACTION_RUNNER,
  type TransactionContext,
  type TransactionRunner,
} from '../../../common/transactions/transaction-runner';
import type { CreatePartyDto } from '../dto/create-party.dto';
import type { ListPartiesQueryDto } from '../dto/list-parties-query.dto';
import type { UpdatePartyDto } from '../dto/update-party.dto';
import type { PartyPage, PartyChanges } from '../repositories/parties.repository';
import { PartiesRepository } from '../repositories/parties.repository';
import type { PartyRecord } from '../parties.types';

const MONEY_SCALE = 4;
const DEFAULT_PAGE_SIZE = 20;
const MAX_PAGE_SIZE = 100;

export interface ListPartiesResult extends PartyPage {
  page: number;
  pageSize: number;
}

function normalizeCode(value: string): string {
  const normalized = value.trim().toUpperCase();
  if (normalized === '') {
    throw new DomainValidationException('Party code must not be blank');
  }
  return normalized;
}

function normalizeRequiredText(value: string, field: string): string {
  const normalized = value.trim();
  if (normalized === '') {
    throw new DomainValidationException(`Party ${field} must not be blank`);
  }
  return normalized;
}

function normalizeOptionalText(value: string | null | undefined): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  const normalized = value.trim();
  return normalized === '' ? null : normalized;
}

function normalizeCreditLimit(value: string | null | undefined): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  const amount = DecimalMath.of(value);
  if (!amount.isFinite() || amount.isNegative()) {
    throw new DomainValidationException('Credit limit must be a non-negative decimal', {
      value,
    });
  }
  return DecimalMath.toScaledString(amount, MONEY_SCALE);
}

@Injectable()
export class PartiesService {
  constructor(
    private readonly partiesRepository: PartiesRepository,
    @Inject(TRANSACTION_RUNNER) private readonly transactionRunner: TransactionRunner,
  ) {}

  async listParties(query: ListPartiesQueryDto = {}): Promise<ListPartiesResult> {
    const pageSize = query.limit ?? query.pageSize ?? DEFAULT_PAGE_SIZE;
    if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > MAX_PAGE_SIZE) {
      throw new DomainValidationException('Pagination limit must be between 1 and 100', {
        limit: pageSize,
      });
    }

    const page = query.page ?? 1;
    if (!Number.isInteger(page) || page < 1) {
      throw new DomainValidationException('Pagination page must be a positive integer', { page });
    }

    const offset = query.offset ?? (page - 1) * pageSize;
    if (!Number.isInteger(offset) || offset < 0) {
      throw new DomainValidationException('Pagination offset must be a non-negative integer', {
        offset,
      });
    }

    const effectivePage = query.offset === undefined ? page : Math.floor(offset / pageSize) + 1;
    const search = normalizeOptionalText(query.search) ?? undefined;
    const result = await this.partiesRepository.listParties({
      ...(query.type === undefined ? {} : { type: query.type }),
      ...(query.isActive === undefined ? {} : { isActive: query.isActive }),
      ...(search === undefined ? {} : { search }),
      limit: pageSize,
      offset,
    });

    return {
      items: result.items,
      total: result.total,
      page: effectivePage,
      pageSize,
    };
  }

  async createParty(dto: CreatePartyDto): Promise<PartyRecord> {
    return this.transactionRunner.run(async (tx: TransactionContext): Promise<PartyRecord> => {
      return this.partiesRepository.insertParty(
        {
          code: normalizeCode(dto.code),
          type: dto.type,
          name: normalizeRequiredText(dto.name, 'name'),
          phone: normalizeOptionalText(dto.phone),
          creditLimit: normalizeCreditLimit(dto.creditLimit),
          isActive: dto.isActive ?? true,
        },
        tx.client,
      );
    });
  }

  async getParty(id: string, client?: PoolClient): Promise<PartyRecord> {
    return this.findById(id, client);
  }

  async updateParty(id: string, dto: UpdatePartyDto): Promise<PartyRecord> {
    return this.transactionRunner.run(async (tx: TransactionContext): Promise<PartyRecord> => {
      const existing = await this.partiesRepository.lockForUpdate(id, tx.client);
      if (existing === null) {
        throw new EntityNotFoundException('Party', id);
      }

      const changes: PartyChanges = {};
      if (dto.code !== undefined) {
        changes.code = normalizeCode(dto.code);
      }
      if (dto.type !== undefined) {
        changes.type = dto.type;
      }
      if (dto.name !== undefined) {
        changes.name = normalizeRequiredText(dto.name, 'name');
      }
      if (dto.phone !== undefined) {
        changes.phone = normalizeOptionalText(dto.phone);
      }
      if (dto.creditLimit !== undefined) {
        changes.creditLimit = normalizeCreditLimit(dto.creditLimit);
      }
      if (dto.isActive !== undefined) {
        changes.isActive = dto.isActive;
      }

      if (Object.keys(changes).length === 0) {
        throw new DomainValidationException('At least one field must be provided for update');
      }

      return this.partiesRepository.updateParty(id, changes, tx.client);
    });
  }

  async findById(id: string, client?: PoolClient): Promise<PartyRecord> {
    const party = await this.partiesRepository.findById(id, client);
    if (party === null) {
      throw new EntityNotFoundException('Party', id);
    }
    return party;
  }

  async lockForUpdate(id: string, client?: PoolClient): Promise<PartyRecord> {
    const party = await this.partiesRepository.lockForUpdate(id, client);
    if (party === null) {
      throw new EntityNotFoundException('Party', id);
    }
    return party;
  }

  /**
   * Applies a signed delta to the party balance (receivable-positive) using
   * DecimalMath. The row is locked FOR UPDATE before the read-modify-write.
   * Callers that need the global lock order should lock the party first; the
   * repeated FOR UPDATE inside an existing transaction is a no-op.
   */
  async adjustBalance(id: string, delta: string, client?: PoolClient): Promise<PartyRecord> {
    const party = await this.lockForUpdate(id, client);
    const nextBalance = DecimalMath.toScaledString(
      DecimalMath.add(party.currentBalance, delta),
      MONEY_SCALE,
    );
    return this.partiesRepository.updateBalance(id, nextBalance, client);
  }

  async listBalanceSnapshots(client?: PoolClient): Promise<PartyBalanceSnapshot[]> {
    return this.partiesRepository.listReconciliationSnapshots(client);
  }
}
