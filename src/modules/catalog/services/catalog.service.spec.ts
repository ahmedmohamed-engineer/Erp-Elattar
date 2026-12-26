import type { TestingModule } from '@nestjs/testing';
import { Test } from '@nestjs/testing';
import type { PoolClient } from 'pg';
import {
  DomainValidationException,
  DuplicateResourceException,
  EntityNotFoundException,
  UomConversionException,
} from '../../../common/exceptions/domain-exceptions';
import {
  TRANSACTION_RUNNER,
  type TransactionContext,
  type TransactionOptions,
  type TransactionRunner,
} from '../../../common/transactions/transaction-runner';
import type { CategoryRecord, ItemRecord, ItemUomRecord, UomRecord } from '../catalog.types';
import { CatalogRepository } from '../repositories/catalog.repository';
import { CatalogService } from './catalog.service';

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
    const result = await work(context);
    return result;
  }
}

type Mocked<T> = { [K in keyof T]: jest.Mock };

const category: CategoryRecord = {
  id: '0b9c1e5a-1111-4111-8111-111111111111',
  parentId: null,
  code: 'CAT-1',
  nameAr: 'فئة',
  nameEn: null,
  isActive: true,
  createdAt: new Date('2026-01-01T00:00:00.000Z'),
  updatedAt: new Date('2026-01-01T00:00:00.000Z'),
};

const massUom: UomRecord = {
  id: '0b9c1e5a-2222-4222-8222-222222222222',
  code: 'G',
  nameAr: 'جرام',
  nameEn: 'Gram',
  dimension: 'MASS',
  isActive: true,
  createdAt: new Date('2026-01-01T00:00:00.000Z'),
  updatedAt: new Date('2026-01-01T00:00:00.000Z'),
};

const volumeUom: UomRecord = {
  ...massUom,
  id: '0b9c1e5a-3333-4333-8333-333333333333',
  code: 'ML',
  nameAr: 'مل',
  nameEn: 'Milliliter',
  dimension: 'VOLUME',
};

const item: ItemRecord = {
  id: '0b9c1e5a-4444-4444-8444-444444444444',
  categoryId: category.id,
  baseUomId: massUom.id,
  sku: 'SKU-1',
  nameAr: 'صنف',
  nameEn: null,
  itemType: 'STOCKED',
  minStockAlert: null,
  isActive: true,
  createdAt: new Date('2026-01-01T00:00:00.000Z'),
  updatedAt: new Date('2026-01-01T00:00:00.000Z'),
};

const itemUom: ItemUomRecord = {
  id: '0b9c1e5a-5555-4555-8555-555555555555',
  itemId: item.id,
  uomId: massUom.id,
  conversionFactor: '1.0000000000',
  barcode: null,
  retailPrice: null,
  wholesalePrice: null,
  isBase: true,
  createdAt: new Date('2026-01-01T00:00:00.000Z'),
  updatedAt: new Date('2026-01-01T00:00:00.000Z'),
};

function createRepositoryMock(): Mocked<CatalogRepository> {
  return {
    findCategoryById: jest.fn(),
    lockCategoryForUpdate: jest.fn(),
    listCategories: jest.fn(),
    findCategoryConflict: jest.fn(),
    wouldCreateCategoryCycle: jest.fn(),
    updateCategory: jest.fn(),
    findUomById: jest.fn(),
    lockUomForUpdate: jest.fn(),
    listUoms: jest.fn(),
    findUomConflict: jest.fn(),
    isUomReferenced: jest.fn(),
    updateUom: jest.fn(),
    findItemById: jest.fn(),
    listItems: jest.fn(),
    lockItemForUpdate: jest.fn(),
    updateItem: jest.fn(),
    hasStockMovements: jest.fn(),
    findItemUomByItemAndUom: jest.fn(),
    findItemUomById: jest.fn(),
    insertCategory: jest.fn(),
    insertUom: jest.fn(),
    insertItem: jest.fn(),
    insertItemUom: jest.fn(),
  };
}

describe('CatalogService', () => {
  let service: CatalogService;
  let repository: Mocked<CatalogRepository>;
  let transactionRunner: FakeTransactionRunner;

  beforeEach(async () => {
    repository = createRepositoryMock();
    transactionRunner = new FakeTransactionRunner();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        CatalogService,
        { provide: CatalogRepository, useValue: repository },
        { provide: TRANSACTION_RUNNER, useValue: transactionRunner },
      ],
    }).compile();

    service = module.get<CatalogService>(CatalogService);
  });

  describe('createItem', () => {
    const dto = {
      categoryId: category.id,
      baseUomId: massUom.id,
      sku: ' sku-1 ',
      nameAr: 'صنف',
      itemType: 'STOCKED' as const,
      minStockAlert: '1.5',
    };

    beforeEach(() => {
      repository.findCategoryById.mockResolvedValue(category);
      repository.findUomById.mockResolvedValue(massUom);
      repository.insertItem.mockResolvedValue(item);
      repository.insertItemUom.mockResolvedValue(itemUom);
    });

    it('creates the item and its base UoM row inside one transaction', async () => {
      const result = await service.createItem(dto);

      expect(transactionRunner.contexts).toHaveLength(1);
      expect(repository.insertItem).toHaveBeenCalledWith(
        {
          categoryId: category.id,
          baseUomId: massUom.id,
          sku: 'SKU-1',
          nameAr: 'صنف',
          nameEn: null,
          itemType: 'STOCKED',
          minStockAlert: '1.500000',
        },
        transactionRunner.client,
      );
      expect(repository.insertItemUom).toHaveBeenCalledWith(
        {
          itemId: item.id,
          uomId: massUom.id,
          conversionFactor: '1.0000000000',
          barcode: null,
          retailPrice: null,
          wholesalePrice: null,
          isBase: true,
        },
        transactionRunner.client,
      );
      expect(result).toBe(item);
    });

    it('rejects an unknown category before writing anything', async () => {
      repository.findCategoryById.mockResolvedValue(null);

      await expect(service.createItem(dto)).rejects.toBeInstanceOf(EntityNotFoundException);
      expect(repository.insertItem).not.toHaveBeenCalled();
      expect(repository.insertItemUom).not.toHaveBeenCalled();
    });

    it('rejects an unknown base UoM before writing anything', async () => {
      repository.findUomById.mockResolvedValue(null);

      await expect(service.createItem(dto)).rejects.toBeInstanceOf(EntityNotFoundException);
      expect(repository.insertItem).not.toHaveBeenCalled();
    });

    it('rejects a negative min stock alert', async () => {
      await expect(service.createItem({ ...dto, minStockAlert: '-1' })).rejects.toThrow(
        'Quantity must not be negative',
      );
      expect(repository.insertItem).not.toHaveBeenCalled();
    });

    it('propagates repository failures so the transaction rolls back', async () => {
      repository.insertItem.mockRejectedValue(
        new DuplicateResourceException('Item', 'items_sku_key', 'SKU-1'),
      );

      await expect(service.createItem(dto)).rejects.toBeInstanceOf(DuplicateResourceException);
    });
  });

  describe('addItemUom', () => {
    const dto = { uomId: massUom.id, conversionFactor: '1000', retailPrice: '12.34567' };

    beforeEach(() => {
      repository.findItemById.mockResolvedValue(item);
      repository.findUomById.mockResolvedValue(massUom);
      repository.insertItemUom.mockResolvedValue(itemUom);
    });

    it('normalizes prices with DecimalMath and validates the factor', async () => {
      await service.addItemUom(item.id, dto);

      expect(repository.insertItemUom).toHaveBeenCalledWith(
        {
          itemId: item.id,
          uomId: massUom.id,
          conversionFactor: '1000.0000000000',
          barcode: null,
          retailPrice: '12.3457',
          wholesalePrice: null,
          isBase: false,
        },
        transactionRunner.client,
      );
    });

    it('rejects a UoM from another dimension', async () => {
      repository.findUomById.mockImplementation((id: string) =>
        Promise.resolve(id === volumeUom.id ? volumeUom : massUom),
      );

      await expect(
        service.addItemUom(item.id, { ...dto, uomId: volumeUom.id }),
      ).rejects.toBeInstanceOf(UomConversionException);
      expect(repository.insertItemUom).not.toHaveBeenCalled();
    });

    it('rejects a non-positive conversion factor', async () => {
      await expect(
        service.addItemUom(item.id, { ...dto, conversionFactor: '0' }),
      ).rejects.toBeInstanceOf(UomConversionException);
      expect(repository.insertItemUom).not.toHaveBeenCalled();
    });

    it('rejects a negative retail price', async () => {
      await expect(
        service.addItemUom(item.id, { ...dto, retailPrice: '-0.01' }),
      ).rejects.toBeInstanceOf(DomainValidationException);
      expect(repository.insertItemUom).not.toHaveBeenCalled();
    });

    it('rejects an inactive alternative UoM', async () => {
      repository.findUomById.mockImplementation((id: string) =>
        Promise.resolve(id === volumeUom.id ? { ...volumeUom, isActive: false } : massUom),
      );

      await expect(
        service.addItemUom(item.id, { ...dto, uomId: volumeUom.id }),
      ).rejects.toBeInstanceOf(DomainValidationException);
      expect(repository.insertItemUom).not.toHaveBeenCalled();
    });

    it('rejects adding an alternative UoM when the base UoM is inactive', async () => {
      repository.findUomById.mockResolvedValue({ ...massUom, isActive: false });

      await expect(service.addItemUom(item.id, dto)).rejects.toBeInstanceOf(
        DomainValidationException,
      );
      expect(repository.insertItemUom).not.toHaveBeenCalled();
    });
  });

  describe('getConversionFactor', () => {
    const altItemUom: ItemUomRecord = {
      ...itemUom,
      id: '0b9c1e5a-6666-4666-8666-666666666666',
      uomId: volumeUom.id,
      conversionFactor: '1000.0000000000',
      isBase: false,
    };

    beforeEach(() => {
      repository.findItemById.mockResolvedValue(item);
    });

    it('resolves the conversion by item_uoms.id', async () => {
      repository.findItemUomById.mockResolvedValue(altItemUom);

      await expect(service.getConversionFactor(item.id, altItemUom.id)).resolves.toBe(
        '1000.0000000000',
      );
      expect(repository.findItemUomById).toHaveBeenCalledWith(item.id, altItemUom.id, undefined);
      expect(repository.findItemUomByItemAndUom).not.toHaveBeenCalled();
    });

    it('rejects an item UoM that is not configured for the item', async () => {
      repository.findItemUomById.mockResolvedValue(null);

      await expect(service.getConversionFactor(item.id, altItemUom.id)).rejects.toBeInstanceOf(
        UomConversionException,
      );
    });

    it('resolves inventory conversions by UoM id', async () => {
      await expect(service.getConversionFactorByUom(item.id, item.baseUomId)).resolves.toBe('1');

      repository.findItemUomByItemAndUom.mockResolvedValue(altItemUom);
      await expect(service.getConversionFactorByUom(item.id, volumeUom.id)).resolves.toBe(
        '1000.0000000000',
      );
    });
  });

  describe('listItems', () => {
    it('applies filters and pagination defaults', async () => {
      repository.listItems.mockResolvedValue({ items: [item], total: 1 });

      const result = await service.listItems({
        categoryId: category.id,
        itemType: 'STOCKED',
        isActive: true,
        search: '  sku  ',
      });

      expect(repository.listItems).toHaveBeenCalledWith({
        categoryId: category.id,
        itemType: 'STOCKED',
        isActive: true,
        search: 'sku',
        limit: 20,
        offset: 0,
      });
      expect(result).toEqual({ items: [item], total: 1, page: 1, pageSize: 20 });
    });

    it('normalizes explicit offset into page metadata', async () => {
      repository.listItems.mockResolvedValue({ items: [], total: 0 });

      const result = await service.listItems({ limit: 10, offset: 20 });

      expect(result.page).toBe(3);
      expect(result.pageSize).toBe(10);
      expect(repository.listItems).toHaveBeenCalledWith({ limit: 10, offset: 20 });
    });

    it('rejects an out-of-range page size', async () => {
      await expect(service.listItems({ limit: 101 })).rejects.toBeInstanceOf(
        DomainValidationException,
      );
      expect(repository.listItems).not.toHaveBeenCalled();
    });
  });

  describe('updateItem', () => {
    beforeEach(() => {
      repository.lockItemForUpdate.mockResolvedValue(item);
      repository.findCategoryById.mockResolvedValue(category);
      repository.hasStockMovements.mockResolvedValue(false);
      repository.updateItem.mockResolvedValue(item);
    });

    it('updates metadata and clears nullable fields', async () => {
      const result = await service.updateItem(item.id, {
        sku: ' new-sku ',
        nameAr: ' اسم جديد ',
        nameEn: null,
        minStockAlert: null,
        isActive: false,
      });

      expect(repository.updateItem).toHaveBeenCalledWith(
        item.id,
        {
          sku: 'NEW-SKU',
          nameAr: 'اسم جديد',
          nameEn: null,
          minStockAlert: null,
          isActive: false,
        },
        transactionRunner.client,
      );
      expect(result).toBe(item);
    });

    it('rejects changing the base UoM or SKU after stock movements', async () => {
      await expect(service.updateItem(item.id, { baseUomId: volumeUom.id })).rejects.toBeInstanceOf(
        DomainValidationException,
      );
      expect(repository.updateItem).not.toHaveBeenCalled();

      repository.hasStockMovements.mockResolvedValue(true);
      await expect(service.updateItem(item.id, { sku: 'NEW-SKU' })).rejects.toBeInstanceOf(
        DomainValidationException,
      );
      expect(repository.updateItem).not.toHaveBeenCalled();
    });

    it('rejects an empty update and an unknown category', async () => {
      await expect(service.updateItem(item.id, {})).rejects.toBeInstanceOf(
        DomainValidationException,
      );

      repository.findCategoryById.mockResolvedValue(null);
      await expect(service.updateItem(item.id, { categoryId: category.id })).rejects.toBeInstanceOf(
        DomainValidationException,
      );
      await expect(
        service.updateItem(item.id, {
          categoryId: '0b9c1e5a-9999-4999-8999-999999999999',
        }),
      ).rejects.toBeInstanceOf(EntityNotFoundException);
    });
  });

  describe('createUom', () => {
    const dto = {
      code: ' kg ',
      nameAr: '  كيلوغرام  ',
      nameEn: ' Kilogram ',
      dimension: 'MASS' as const,
    };

    beforeEach(() => {
      repository.findUomConflict.mockResolvedValue(null);
      repository.insertUom.mockResolvedValue(massUom);
    });

    it('normalizes input and inserts a unit of measure', async () => {
      const result = await service.createUom(dto);

      expect(repository.findUomConflict).toHaveBeenCalledWith(
        { code: 'KG', nameAr: 'كيلوغرام', nameEn: 'Kilogram' },
        transactionRunner.client,
      );
      expect(repository.insertUom).toHaveBeenCalledWith(
        {
          code: 'KG',
          nameAr: 'كيلوغرام',
          nameEn: 'Kilogram',
          dimension: 'MASS',
        },
        transactionRunner.client,
      );
      expect(result).toBe(massUom);
    });

    it('rejects blank names, blank codes, and duplicate conflicts', async () => {
      await expect(service.createUom({ ...dto, nameAr: '   ' })).rejects.toBeInstanceOf(
        DomainValidationException,
      );
      await expect(service.createUom({ ...dto, code: '   ' })).rejects.toBeInstanceOf(
        DomainValidationException,
      );
      expect(repository.insertUom).not.toHaveBeenCalled();

      repository.findUomConflict.mockResolvedValue({ field: 'code', value: 'KG' });
      await expect(service.createUom(dto)).rejects.toBeInstanceOf(DuplicateResourceException);
      expect(repository.insertUom).not.toHaveBeenCalled();
    });

    it('propagates repository failures', async () => {
      repository.insertUom.mockRejectedValue(
        new DuplicateResourceException('Unit of measure', 'units_of_measure_code_key', 'KG'),
      );

      await expect(service.createUom(dto)).rejects.toBeInstanceOf(DuplicateResourceException);
    });
  });

  describe('listUoms', () => {
    it('applies filters, normalizes query values, and returns pagination details', async () => {
      repository.listUoms.mockResolvedValue({ items: [massUom], total: 1 });

      const result = await service.listUoms({
        code: ' kg ',
        dimension: 'MASS',
        isActive: true,
        search: '  gram  ',
      });

      expect(repository.listUoms).toHaveBeenCalledWith({
        code: 'KG',
        dimension: 'MASS',
        isActive: true,
        search: 'gram',
        limit: 20,
        offset: 0,
      });
      expect(result).toEqual({ items: [massUom], total: 1, page: 1, pageSize: 20 });
    });

    it('normalizes explicit offset and rejects invalid pagination', async () => {
      repository.listUoms.mockResolvedValue({ items: [], total: 0 });

      await expect(service.listUoms({ limit: 10, offset: 20 })).resolves.toMatchObject({
        page: 3,
        pageSize: 10,
      });
      await expect(service.listUoms({ limit: 101 })).rejects.toBeInstanceOf(
        DomainValidationException,
      );
    });
  });

  describe('getUom', () => {
    it('returns a unit of measure or throws when missing', async () => {
      repository.findUomById.mockResolvedValueOnce(massUom);
      await expect(service.getUom(massUom.id)).resolves.toBe(massUom);

      repository.findUomById.mockResolvedValueOnce(null);
      await expect(service.getUom(massUom.id)).rejects.toBeInstanceOf(EntityNotFoundException);
    });
  });

  describe('updateUom', () => {
    beforeEach(() => {
      repository.lockUomForUpdate.mockResolvedValue(massUom);
      repository.findUomConflict.mockResolvedValue(null);
      repository.isUomReferenced.mockResolvedValue(false);
      repository.updateUom.mockResolvedValue(massUom);
    });

    it('normalizes metadata and allows dimension changes for unreferenced units', async () => {
      await service.updateUom(massUom.id, {
        code: ' kg-2 ',
        nameAr: '  كيلوغرام جديد  ',
        nameEn: null,
        dimension: 'VOLUME',
        isActive: false,
      });

      expect(repository.isUomReferenced).toHaveBeenCalledWith(massUom.id, transactionRunner.client);
      expect(repository.updateUom).toHaveBeenCalledWith(
        massUom.id,
        {
          code: 'KG-2',
          nameAr: 'كيلوغرام جديد',
          nameEn: null,
          dimension: 'VOLUME',
          isActive: false,
        },
        transactionRunner.client,
      );
      expect(repository.findUomConflict).toHaveBeenCalledWith(
        { code: 'KG-2', nameAr: 'كيلوغرام جديد', nameEn: null, excludeId: massUom.id },
        transactionRunner.client,
      );
    });

    it('rejects dimension changes while the unit is referenced by items', async () => {
      repository.isUomReferenced.mockResolvedValue(true);

      await expect(service.updateUom(massUom.id, { dimension: 'VOLUME' })).rejects.toBeInstanceOf(
        DomainValidationException,
      );
      expect(repository.updateUom).not.toHaveBeenCalled();
    });

    it('allows soft deactivation of referenced units without changing dimension', async () => {
      repository.isUomReferenced.mockResolvedValue(true);

      await service.updateUom(massUom.id, { isActive: false });

      expect(repository.isUomReferenced).not.toHaveBeenCalled();
      expect(repository.updateUom).toHaveBeenCalledWith(
        massUom.id,
        { isActive: false },
        transactionRunner.client,
      );
    });

    it('rejects empty updates, duplicates, and unknown units', async () => {
      await expect(service.updateUom(massUom.id, {})).rejects.toBeInstanceOf(
        DomainValidationException,
      );

      repository.findUomConflict.mockResolvedValue({ field: 'code', value: 'KG' });
      await expect(service.updateUom(massUom.id, { code: 'kg' })).rejects.toBeInstanceOf(
        DuplicateResourceException,
      );
      expect(repository.updateUom).not.toHaveBeenCalled();

      repository.lockUomForUpdate.mockResolvedValue(null);
      await expect(service.updateUom(massUom.id, { nameAr: 'كيلوغرام' })).rejects.toBeInstanceOf(
        EntityNotFoundException,
      );
    });
  });

  describe('createCategory', () => {
    const dto = { code: ' cat-2 ', nameAr: '  فئة 2  ', nameEn: ' Category Two ' };

    beforeEach(() => {
      repository.findCategoryConflict.mockResolvedValue(null);
      repository.insertCategory.mockResolvedValue(category);
    });

    it('normalizes input and inserts a root category', async () => {
      const result = await service.createCategory(dto);

      expect(repository.findCategoryById).not.toHaveBeenCalled();
      expect(repository.findCategoryConflict).toHaveBeenCalledWith(
        { code: 'CAT-2', nameAr: 'فئة 2', nameEn: 'Category Two' },
        transactionRunner.client,
      );
      expect(repository.insertCategory).toHaveBeenCalledWith(
        { parentId: null, code: 'CAT-2', nameAr: 'فئة 2', nameEn: 'Category Two' },
        transactionRunner.client,
      );
      expect(result).toBe(category);
    });

    it('validates the parent before inserting', async () => {
      repository.findCategoryById.mockResolvedValue(category);

      await service.createCategory({ ...dto, parentId: category.id });

      expect(repository.findCategoryById).toHaveBeenCalledWith(
        category.id,
        transactionRunner.client,
      );
      expect(repository.insertCategory).toHaveBeenCalledWith(
        expect.objectContaining({ parentId: category.id }),
        transactionRunner.client,
      );
    });

    it('rejects an unknown parent category', async () => {
      repository.findCategoryById.mockResolvedValue(null);

      await expect(
        service.createCategory({ parentId: category.id, code: 'cat-2', nameAr: 'فئة 2' }),
      ).rejects.toBeInstanceOf(EntityNotFoundException);
      expect(repository.insertCategory).not.toHaveBeenCalled();
    });

    it('rejects blank names and duplicate code or name conflicts', async () => {
      await expect(service.createCategory({ ...dto, nameAr: '   ' })).rejects.toBeInstanceOf(
        DomainValidationException,
      );
      expect(repository.insertCategory).not.toHaveBeenCalled();

      repository.findCategoryConflict.mockResolvedValue({ field: 'nameAr', value: 'فئة 2' });
      await expect(service.createCategory(dto)).rejects.toBeInstanceOf(DuplicateResourceException);
      expect(repository.insertCategory).not.toHaveBeenCalled();
    });
  });

  describe('listCategories', () => {
    it('applies filters, normalizes query values, and returns pagination details', async () => {
      repository.listCategories.mockResolvedValue({ items: [category], total: 1 });

      const result = await service.listCategories({
        parentId: category.id,
        code: ' cat-1 ',
        isActive: true,
        search: '  category ',
      });

      expect(repository.listCategories).toHaveBeenCalledWith({
        parentId: category.id,
        code: 'CAT-1',
        isActive: true,
        search: 'category',
        limit: 20,
        offset: 0,
      });
      expect(result).toEqual({ items: [category], total: 1, page: 1, pageSize: 20 });
    });

    it('normalizes explicit offset and rejects invalid pagination', async () => {
      repository.listCategories.mockResolvedValue({ items: [], total: 0 });

      await expect(service.listCategories({ limit: 10, offset: 20 })).resolves.toMatchObject({
        page: 3,
        pageSize: 10,
      });
      await expect(service.listCategories({ limit: 101 })).rejects.toBeInstanceOf(
        DomainValidationException,
      );
    });
  });

  describe('getCategory', () => {
    it('returns a category or throws when missing', async () => {
      repository.findCategoryById.mockResolvedValueOnce(category);
      await expect(service.getCategory(category.id)).resolves.toBe(category);

      repository.findCategoryById.mockResolvedValueOnce(null);
      await expect(service.getCategory(category.id)).rejects.toBeInstanceOf(
        EntityNotFoundException,
      );
    });
  });

  describe('updateCategory', () => {
    beforeEach(() => {
      repository.lockCategoryForUpdate.mockResolvedValue(category);
      repository.findCategoryConflict.mockResolvedValue(null);
      repository.updateCategory.mockResolvedValue(category);
      repository.wouldCreateCategoryCycle.mockResolvedValue(false);
    });

    it('normalizes metadata and soft active updates', async () => {
      await service.updateCategory(category.id, {
        code: ' cat-9 ',
        nameAr: '  فئة جديدة  ',
        nameEn: null,
        isActive: false,
      });

      expect(repository.updateCategory).toHaveBeenCalledWith(
        category.id,
        { code: 'CAT-9', nameAr: 'فئة جديدة', nameEn: null, isActive: false },
        transactionRunner.client,
      );
      expect(repository.findCategoryConflict).toHaveBeenCalledWith(
        { code: 'CAT-9', nameAr: 'فئة جديدة', nameEn: null, excludeId: category.id },
        transactionRunner.client,
      );
    });

    it('validates parent existence, self-parenting, and cycles', async () => {
      await expect(
        service.updateCategory(category.id, { parentId: category.id }),
      ).rejects.toBeInstanceOf(DomainValidationException);

      repository.findCategoryById.mockResolvedValueOnce(category);
      repository.wouldCreateCategoryCycle.mockResolvedValueOnce(true);
      await expect(
        service.updateCategory(category.id, { parentId: massUom.id }),
      ).rejects.toBeInstanceOf(DomainValidationException);
      expect(repository.updateCategory).not.toHaveBeenCalled();

      repository.findCategoryById.mockResolvedValueOnce(null);
      await expect(
        service.updateCategory(category.id, { parentId: massUom.id }),
      ).rejects.toBeInstanceOf(EntityNotFoundException);
    });

    it('rejects empty updates, duplicates, and unknown categories', async () => {
      await expect(service.updateCategory(category.id, {})).rejects.toBeInstanceOf(
        DomainValidationException,
      );

      repository.findCategoryConflict.mockResolvedValue({ field: 'code', value: 'CAT-1' });
      await expect(service.updateCategory(category.id, { code: 'CAT-1' })).rejects.toBeInstanceOf(
        DuplicateResourceException,
      );

      repository.lockCategoryForUpdate.mockResolvedValue(null);
      await expect(service.updateCategory(category.id, { nameAr: 'فئة' })).rejects.toBeInstanceOf(
        EntityNotFoundException,
      );
    });
  });
});
