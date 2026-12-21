import { Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { DecimalMath } from '../../../common/decimal.math';
import type { PartyBalanceSnapshot } from '../../../common/reconciliation/reconciliation.types';
import { EntityNotFoundException } from '../../../common/exceptions/domain-exceptions';
import { PartiesRepository } from '../repositories/parties.repository';
import type { PartyRecord } from '../parties.types';

const MONEY_SCALE = 4;

@Injectable()
export class PartiesService {
  constructor(private readonly partiesRepository: PartiesRepository) {}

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
