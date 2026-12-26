import type { TestingModule } from '@nestjs/testing';
import { Test } from '@nestjs/testing';
import type { PoolClient } from 'pg';
import {
  DomainValidationException,
  DuplicateResourceException,
  EntityNotFoundException,
} from '../../../common/exceptions/domain-exceptions';
import {
  TRANSACTION_RUNNER,
  type TransactionContext,
  type TransactionOptions,
  type TransactionRunner,
} from '../../../common/transactions/transaction-runner';
import type { PartyRecord } from '../parties.types';
import { PartiesRepository } from '../repositories/parties.repository';
import { PartiesService } from './parties.service';

class FakeTransactionRunner implements TransactionRunner {
  readonly client = { query: jest.fn() } as unknown as PoolClient;
  readonly contexts: TransactionContext[] = [];

  async run<T>(
    work: (tx: TransactionContext) => Promise<T>,
    _options?: TransactionOptions,
  ): Promise<T> {
    const context: TransactionContext = {
      id: `tx-${this.contexts.length + 1}`,
      client: this.client,
    };
    this.contexts.push(context);
    return work(context);
  }
}

type Mocked<T> = { [K in keyof T]: jest.Mock };

const partyId = '0b9c1e5a-1111-4111-8111-111111111111';
const now = new Date('2026-01-01T00:00:00.000Z');

const party: PartyRecord = {
  id: partyId,
  code: 'CUS-001',
  type: 'CUSTOMER',
  name: 'Customer One',
  phone: null,
  creditLimit: null,
  currentBalance: '0.0000',
  isActive: true,
  createdAt: now,
  updatedAt: now,
};

function createRepositoryMock(): Mocked<PartiesRepository> {
  return {
    findById: jest.fn(),
    listParties: jest.fn(),
    insertParty: jest.fn(),
    updateParty: jest.fn(),
    lockForUpdate: jest.fn(),
    updateBalance: jest.fn(),
    listReconciliationSnapshots: jest.fn(),
  };
}

describe('PartiesService', () => {
  let service: PartiesService;
  let repository: Mocked<PartiesRepository>;
  let transactionRunner: FakeTransactionRunner;

  beforeEach(async () => {
    repository = createRepositoryMock();
    transactionRunner = new FakeTransactionRunner();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        PartiesService,
        { provide: PartiesRepository, useValue: repository },
        { provide: TRANSACTION_RUNNER, useValue: transactionRunner },
      ],
    }).compile();

    service = module.get<PartiesService>(PartiesService);
  });

  describe('listParties', () => {
    it('applies defaults, trims search, and returns pagination details', async () => {
      repository.listParties.mockResolvedValue({ items: [party], total: 1 });

      const result = await service.listParties({ search: '  cus  ', type: 'CUSTOMER' });

      expect(repository.listParties).toHaveBeenCalledWith({
        type: 'CUSTOMER',
        search: 'cus',
        limit: 20,
        offset: 0,
      });
      expect(result).toEqual({ items: [party], total: 1, page: 1, pageSize: 20 });
    });

    it('supports page/limit, pageSize, and offset aliases', async () => {
      repository.listParties.mockResolvedValue({ items: [], total: 50 });

      await expect(service.listParties({ page: 3, limit: 10 })).resolves.toMatchObject({
        page: 3,
        pageSize: 10,
      });
      expect(repository.listParties).toHaveBeenLastCalledWith({ limit: 10, offset: 20 });

      await expect(service.listParties({ pageSize: 5 })).resolves.toMatchObject({
        page: 1,
        pageSize: 5,
      });
      expect(repository.listParties).toHaveBeenLastCalledWith({ limit: 5, offset: 0 });

      await expect(service.listParties({ offset: 12, limit: 5 })).resolves.toMatchObject({
        page: 3,
        pageSize: 5,
      });
      expect(repository.listParties).toHaveBeenLastCalledWith({ limit: 5, offset: 12 });
    });

    it('rejects invalid pagination values', async () => {
      await expect(service.listParties({ limit: 0 })).rejects.toBeInstanceOf(
        DomainValidationException,
      );
      await expect(service.listParties({ page: 0 })).rejects.toBeInstanceOf(
        DomainValidationException,
      );
      await expect(service.listParties({ offset: -1 })).rejects.toBeInstanceOf(
        DomainValidationException,
      );
      expect(repository.listParties).not.toHaveBeenCalled();
    });
  });

  describe('createParty', () => {
    const dto = {
      code: ' cus-001 ',
      type: 'CUSTOMER' as const,
      name: '  Customer One  ',
      phone: '  01000000001 ',
      creditLimit: '100.5',
    };

    it('normalizes fields and inserts inside a transaction', async () => {
      repository.insertParty.mockResolvedValue(party);

      const result = await service.createParty(dto);

      expect(transactionRunner.contexts).toHaveLength(1);
      expect(repository.insertParty).toHaveBeenCalledWith(
        {
          code: 'CUS-001',
          type: 'CUSTOMER',
          name: 'Customer One',
          phone: '01000000001',
          creditLimit: '100.5000',
          isActive: true,
        },
        transactionRunner.client,
      );
      expect(result).toBe(party);
    });

    it('normalizes blank optional values to null and accepts isActive false', async () => {
      repository.insertParty.mockResolvedValue({ ...party, isActive: false });

      await service.createParty({
        code: 'sup-1',
        type: 'SUPPLIER',
        name: 'Supplier',
        phone: '   ',
        creditLimit: null,
        isActive: false,
      });

      expect(repository.insertParty).toHaveBeenCalledWith(
        {
          code: 'SUP-1',
          type: 'SUPPLIER',
          name: 'Supplier',
          phone: null,
          creditLimit: null,
          isActive: false,
        },
        transactionRunner.client,
      );
    });

    it('rejects blank names and negative credit limits before writing', async () => {
      await expect(service.createParty({ ...dto, name: '   ' })).rejects.toBeInstanceOf(
        DomainValidationException,
      );
      await expect(service.createParty({ ...dto, creditLimit: '-1' })).rejects.toBeInstanceOf(
        DomainValidationException,
      );
      expect(repository.insertParty).not.toHaveBeenCalled();
    });

    it('propagates duplicate-code conflicts from the repository', async () => {
      repository.insertParty.mockRejectedValue(
        new DuplicateResourceException('Party', 'code', 'CUS-001'),
      );

      await expect(service.createParty(dto)).rejects.toBeInstanceOf(DuplicateResourceException);
    });
  });

  describe('getParty', () => {
    it('returns a party by id', async () => {
      repository.findById.mockResolvedValue(party);

      await expect(service.getParty(partyId)).resolves.toBe(party);
    });

    it('throws not found when the party does not exist', async () => {
      repository.findById.mockResolvedValue(null);

      await expect(service.getParty(partyId)).rejects.toBeInstanceOf(EntityNotFoundException);
    });
  });

  describe('updateParty', () => {
    it('updates metadata and soft-active state without touching current_balance', async () => {
      repository.lockForUpdate.mockResolvedValue(party);
      repository.updateParty.mockResolvedValue({
        ...party,
        name: 'Updated Name',
        phone: null,
        creditLimit: '250.0000',
        isActive: false,
      });

      const result = await service.updateParty(partyId, {
        name: ' Updated Name ',
        phone: null,
        creditLimit: '250',
        isActive: false,
      });

      expect(transactionRunner.contexts).toHaveLength(1);
      expect(repository.lockForUpdate).toHaveBeenCalledWith(partyId, transactionRunner.client);
      expect(repository.updateParty).toHaveBeenCalledWith(
        partyId,
        {
          name: 'Updated Name',
          phone: null,
          creditLimit: '250.0000',
          isActive: false,
        },
        transactionRunner.client,
      );
      expect(repository.updateBalance).not.toHaveBeenCalled();
      expect(result.isActive).toBe(false);
    });

    it('throws not found before updating', async () => {
      repository.lockForUpdate.mockResolvedValue(null);

      await expect(service.updateParty(partyId, { name: 'Updated' })).rejects.toBeInstanceOf(
        EntityNotFoundException,
      );
      expect(repository.updateParty).not.toHaveBeenCalled();
    });

    it('rejects empty updates and invalid values', async () => {
      repository.lockForUpdate.mockResolvedValue(party);

      await expect(service.updateParty(partyId, {})).rejects.toBeInstanceOf(
        DomainValidationException,
      );
      await expect(service.updateParty(partyId, { name: '   ' })).rejects.toBeInstanceOf(
        DomainValidationException,
      );
      await expect(service.updateParty(partyId, { creditLimit: '-5' })).rejects.toBeInstanceOf(
        DomainValidationException,
      );
      expect(repository.updateParty).not.toHaveBeenCalled();
    });

    it('propagates duplicate-code conflicts from the repository', async () => {
      repository.lockForUpdate.mockResolvedValue(party);
      repository.updateParty.mockRejectedValue(
        new DuplicateResourceException('Party', 'code', 'CUS-002'),
      );

      await expect(service.updateParty(partyId, { code: 'cus-002' })).rejects.toBeInstanceOf(
        DuplicateResourceException,
      );
      expect(repository.updateParty).toHaveBeenCalledWith(
        partyId,
        { code: 'CUS-002' },
        transactionRunner.client,
      );
    });
  });
});
