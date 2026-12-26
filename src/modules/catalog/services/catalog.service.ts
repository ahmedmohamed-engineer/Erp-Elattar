import { Inject, Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { DecimalMath } from '../../../common/decimal.math';
import {
  DomainValidationException,
  DuplicateResourceException,
  EntityNotFoundException,
  InvalidQuantityException,
  UomConversionException,
} from '../../../common/exceptions/domain-exceptions';
import {
  TRANSACTION_RUNNER,
  type TransactionContext,
  type TransactionRunner,
} from '../../../common/transactions/transaction-runner';
import { UomConversionService } from '../../../common/uom/uom-conversion.service';
import type {
  CategoryRecord,
  ItemRecord,
  ItemUomRecord,
  UomDimension,
  UomRecord,
} from '../catalog.types';
import type { CreateCategoryDto } from '../dto/create-category.dto';
import type { CreateItemUomDto } from '../dto/create-item-uom.dto';
import type { CreateItemDto } from '../dto/create-item.dto';
import type { CreateUomDto } from '../dto/create-uom.dto';
import type { ListCategoriesQueryDto } from '../dto/list-categories-query.dto';
import type { ListItemsQueryDto } from '../dto/list-items-query.dto';
import type { ListUomsQueryDto } from '../dto/list-uoms-query.dto';
import type { UpdateCategoryDto } from '../dto/update-category.dto';
import type { UpdateItemDto } from '../dto/update-item.dto';
import type { UpdateUomDto } from '../dto/update-uom.dto';
import type {
  CategoryChanges,
  CategoryPage,
  ItemChanges,
  ItemPage,
  UomChanges,
  UomPage,
} from '../repositories/catalog.repository';
import { CatalogRepository } from '../repositories/catalog.repository';

const QUANTITY_SCALE = 6;
const MONEY_SCALE = 4;
const CONVERSION_FACTOR_SCALE = 10;
const DEFAULT_PAGE_SIZE = 20;
const MAX_PAGE_SIZE = 100;
const UOM_DIMENSIONS: readonly UomDimension[] = ['MASS', 'VOLUME', 'COUNT', 'LENGTH'];

function normalizeCode(value: string): string {
  return value.trim().toUpperCase();
}

function normalizeUomCode(value: string): string {
  const normalized = normalizeCode(value);
  if (normalized === '') {
    throw new DomainValidationException('Unit of measure code must not be blank');
  }
  return normalized;
}

function normalizeUomName(value: string): string {
  const normalized = value.trim();
  if (normalized === '') {
    throw new DomainValidationException('Unit of measure nameAr must not be blank');
  }
  return normalized;
}

function normalizeUomDimension(value: UomDimension): UomDimension {
  if (!UOM_DIMENSIONS.includes(value)) {
    throw new DomainValidationException('Unit of measure dimension is invalid', {
      dimension: value,
    });
  }
  return value;
}

function normalizeCategoryCode(value: string): string {
  const normalized = normalizeCode(value);
  if (normalized === '') {
    throw new DomainValidationException('Category code must not be blank');
  }
  return normalized;
}

function normalizeCategoryName(value: string, field: string): string {
  const normalized = value.trim();
  if (normalized === '') {
    throw new DomainValidationException(`Category ${field} must not be blank`);
  }
  return normalized;
}

function normalizeOptionalText(value: string | null | undefined): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

function normalizeQuantity(value: string): string {
  const quantity = DecimalMath.of(value);
  if (quantity.isNegative()) {
    throw new InvalidQuantityException('Quantity must not be negative', { value });
  }
  return DecimalMath.toScaledString(quantity, QUANTITY_SCALE);
}

function normalizeConversionFactor(value: string): string {
  const factor = DecimalMath.of(value);
  if (!factor.gt(0)) {
    throw new UomConversionException('Conversion factor must be positive', { value });
  }
  return DecimalMath.toScaledString(factor, CONVERSION_FACTOR_SCALE);
}

function normalizeMoney(value: string): string {
  const amount = DecimalMath.of(value);
  if (amount.isNegative()) {
    throw new DomainValidationException('Monetary amount must not be negative', { value });
  }
  return DecimalMath.toScaledString(amount, MONEY_SCALE);
}

function normalizeOptionalMinStockAlert(value: string | null | undefined): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  if (value.trim() === '') {
    throw new DomainValidationException('Minimum stock alert must be a non-negative decimal', {
      value,
    });
  }
  const quantity = DecimalMath.of(value);
  if (!quantity.isFinite() || quantity.isNegative()) {
    throw new DomainValidationException('Minimum stock alert must be a non-negative decimal', {
      value,
    });
  }
  return DecimalMath.toScaledString(quantity, QUANTITY_SCALE);
}

function normalizeRequiredText(value: string, field: string): string {
  const normalized = value.trim();
  if (normalized === '') {
    throw new DomainValidationException(`Item ${field} must not be blank`);
  }
  return normalized;
}

export interface ListItemsResult extends ItemPage {
  page: number;
  pageSize: number;
}

export interface ListCategoriesResult extends CategoryPage {
  page: number;
  pageSize: number;
}

export interface ListUomsResult extends UomPage {
  page: number;
  pageSize: number;
}

@Injectable()
export class CatalogService {
  constructor(
    private readonly catalogRepository: CatalogRepository,
    @Inject(TRANSACTION_RUNNER) private readonly transactionRunner: TransactionRunner,
  ) {}

  async listCategories(query: ListCategoriesQueryDto = {}): Promise<ListCategoriesResult> {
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
    const code = query.code === undefined ? undefined : normalizeCategoryCode(query.code);
    const result = await this.catalogRepository.listCategories({
      ...(query.parentId === undefined ? {} : { parentId: query.parentId }),
      ...(code === undefined ? {} : { code }),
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

  async listItems(query: ListItemsQueryDto = {}): Promise<ListItemsResult> {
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
    const result = await this.catalogRepository.listItems({
      ...(query.categoryId === undefined ? {} : { categoryId: query.categoryId }),
      ...(query.baseUomId === undefined ? {} : { baseUomId: query.baseUomId }),
      ...(query.itemType === undefined ? {} : { itemType: query.itemType }),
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

  async listUoms(query: ListUomsQueryDto = {}): Promise<ListUomsResult> {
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
    const code = query.code === undefined ? undefined : normalizeUomCode(query.code);
    const result = await this.catalogRepository.listUoms({
      ...(code === undefined ? {} : { code }),
      ...(query.dimension === undefined
        ? {}
        : { dimension: normalizeUomDimension(query.dimension) }),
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

  async createCategory(dto: CreateCategoryDto): Promise<CategoryRecord> {
    return this.transactionRunner.run(async (tx: TransactionContext): Promise<CategoryRecord> => {
      const input = {
        parentId: dto.parentId ?? null,
        code: normalizeCategoryCode(dto.code),
        nameAr: normalizeCategoryName(dto.nameAr, 'nameAr'),
        nameEn: normalizeOptionalText(dto.nameEn),
      };

      if (input.parentId !== null) {
        const parent = await this.catalogRepository.findCategoryById(input.parentId, tx.client);
        if (parent === null) {
          throw new EntityNotFoundException('Category', input.parentId);
        }
      }

      await this.assertCategoryUnique(
        {
          code: input.code,
          nameAr: input.nameAr,
          nameEn: input.nameEn,
        },
        tx.client,
      );

      return this.catalogRepository.insertCategory(input, tx.client);
    });
  }

  async getCategory(id: string, client?: PoolClient): Promise<CategoryRecord> {
    const category = await this.catalogRepository.findCategoryById(id, client);
    if (category === null) {
      throw new EntityNotFoundException('Category', id);
    }
    return category;
  }

  async updateCategory(id: string, dto: UpdateCategoryDto): Promise<CategoryRecord> {
    return this.transactionRunner.run(async (tx: TransactionContext): Promise<CategoryRecord> => {
      const existing = await this.catalogRepository.lockCategoryForUpdate(id, tx.client);
      if (existing === null) {
        throw new EntityNotFoundException('Category', id);
      }

      const changes: CategoryChanges = {};

      if (dto.parentId !== undefined && dto.parentId !== existing.parentId) {
        if (dto.parentId !== null) {
          if (dto.parentId === id) {
            throw new DomainValidationException('Category cannot be its own parent', {
              categoryId: id,
            });
          }
          const parent = await this.catalogRepository.findCategoryById(dto.parentId, tx.client);
          if (parent === null) {
            throw new EntityNotFoundException('Category', dto.parentId);
          }
          const createsCycle = await this.catalogRepository.wouldCreateCategoryCycle(
            id,
            dto.parentId,
            tx.client,
          );
          if (createsCycle) {
            throw new DomainValidationException('Category hierarchy must not contain a cycle', {
              categoryId: id,
              parentId: dto.parentId,
            });
          }
        }
        changes.parentId = dto.parentId;
      }

      if (dto.code !== undefined) {
        changes.code = normalizeCategoryCode(dto.code);
      }
      if (dto.nameAr !== undefined) {
        changes.nameAr = normalizeCategoryName(dto.nameAr, 'nameAr');
      }
      if (dto.nameEn !== undefined) {
        changes.nameEn = normalizeOptionalText(dto.nameEn);
      }
      if (dto.isActive !== undefined) {
        changes.isActive = dto.isActive;
      }

      if (Object.keys(changes).length === 0) {
        throw new DomainValidationException('At least one field must be provided for update');
      }

      await this.assertCategoryUnique(
        {
          ...(changes.code === undefined ? {} : { code: changes.code }),
          ...(changes.nameAr === undefined ? {} : { nameAr: changes.nameAr }),
          ...(changes.nameEn === undefined ? {} : { nameEn: changes.nameEn }),
          excludeId: id,
        },
        tx.client,
      );

      return this.catalogRepository.updateCategory(id, changes, tx.client);
    });
  }

  private async assertCategoryUnique(
    filter: {
      code?: string;
      nameAr?: string;
      nameEn?: string | null;
      excludeId?: string;
    },
    client: PoolClient,
  ): Promise<void> {
    const conflict = await this.catalogRepository.findCategoryConflict(filter, client);
    if (conflict !== null && conflict !== undefined) {
      throw new DuplicateResourceException('Category', conflict.field, conflict.value);
    }
  }

  async createUom(dto: CreateUomDto): Promise<UomRecord> {
    return this.transactionRunner.run(async (tx: TransactionContext): Promise<UomRecord> => {
      const input = {
        code: normalizeUomCode(dto.code),
        nameAr: normalizeUomName(dto.nameAr),
        nameEn: normalizeOptionalText(dto.nameEn),
        dimension: normalizeUomDimension(dto.dimension),
      };

      await this.assertUomUnique(
        {
          code: input.code,
          nameAr: input.nameAr,
          nameEn: input.nameEn,
        },
        tx.client,
      );

      return this.catalogRepository.insertUom(input, tx.client);
    });
  }

  async getUom(id: string, client?: PoolClient): Promise<UomRecord> {
    const uom = await this.catalogRepository.findUomById(id, client);
    if (uom === null) {
      throw new EntityNotFoundException('Unit of measure', id);
    }
    return uom;
  }

  async updateUom(id: string, dto: UpdateUomDto): Promise<UomRecord> {
    return this.transactionRunner.run(async (tx: TransactionContext): Promise<UomRecord> => {
      const existing = await this.catalogRepository.lockUomForUpdate(id, tx.client);
      if (existing === null) {
        throw new EntityNotFoundException('Unit of measure', id);
      }

      const changes: UomChanges = {};

      if (dto.code !== undefined) {
        changes.code = normalizeUomCode(dto.code);
      }
      if (dto.nameAr !== undefined) {
        changes.nameAr = normalizeUomName(dto.nameAr);
      }
      if (dto.nameEn !== undefined) {
        changes.nameEn = normalizeOptionalText(dto.nameEn);
      }
      if (dto.dimension !== undefined) {
        const dimension = normalizeUomDimension(dto.dimension);
        if (dimension !== existing.dimension) {
          const referenced = await this.catalogRepository.isUomReferenced(id, tx.client);
          if (referenced) {
            throw new DomainValidationException(
              'Unit of measure dimension cannot be changed while referenced by items',
              { uomId: id, dimension },
            );
          }
        }
        changes.dimension = dimension;
      }
      if (dto.isActive !== undefined) {
        changes.isActive = dto.isActive;
      }

      if (Object.keys(changes).length === 0) {
        throw new DomainValidationException('At least one field must be provided for update');
      }

      await this.assertUomUnique(
        {
          ...(changes.code === undefined ? {} : { code: changes.code }),
          ...(changes.nameAr === undefined ? {} : { nameAr: changes.nameAr }),
          ...(changes.nameEn === undefined ? {} : { nameEn: changes.nameEn }),
          excludeId: id,
        },
        tx.client,
      );

      return this.catalogRepository.updateUom(id, changes, tx.client);
    });
  }

  private async assertUomUnique(
    filter: {
      code?: string;
      nameAr?: string;
      nameEn?: string | null;
      excludeId?: string;
    },
    client: PoolClient,
  ): Promise<void> {
    const conflict = await this.catalogRepository.findUomConflict(filter, client);
    if (conflict !== null && conflict !== undefined) {
      throw new DuplicateResourceException('Unit of measure', conflict.field, conflict.value);
    }
  }

  async createItem(dto: CreateItemDto): Promise<ItemRecord> {
    return this.transactionRunner.run(async (tx: TransactionContext): Promise<ItemRecord> => {
      const category = await this.catalogRepository.findCategoryById(dto.categoryId, tx.client);
      if (category === null) {
        throw new EntityNotFoundException('Category', dto.categoryId);
      }

      const baseUom = await this.catalogRepository.findUomById(dto.baseUomId, tx.client);
      if (baseUom === null) {
        throw new EntityNotFoundException('Unit of measure', dto.baseUomId);
      }
      if (!baseUom.isActive) {
        throw new DomainValidationException('Base unit of measure is inactive', {
          baseUomId: baseUom.id,
        });
      }

      const item = await this.catalogRepository.insertItem(
        {
          categoryId: dto.categoryId,
          baseUomId: dto.baseUomId,
          sku: normalizeCode(dto.sku),
          nameAr: dto.nameAr.trim(),
          nameEn: normalizeOptionalText(dto.nameEn),
          itemType: dto.itemType,
          minStockAlert:
            dto.minStockAlert === undefined ? null : normalizeQuantity(dto.minStockAlert),
        },
        tx.client,
      );

      await this.catalogRepository.insertItemUom(
        {
          itemId: item.id,
          uomId: baseUom.id,
          conversionFactor: DecimalMath.toScaledString('1', CONVERSION_FACTOR_SCALE),
          barcode: null,
          retailPrice: null,
          wholesalePrice: null,
          isBase: true,
        },
        tx.client,
      );

      return item;
    });
  }

  async addItemUom(itemId: string, dto: CreateItemUomDto): Promise<ItemUomRecord> {
    return this.transactionRunner.run(async (tx: TransactionContext): Promise<ItemUomRecord> => {
      const item = await this.catalogRepository.findItemById(itemId, tx.client);
      if (item === null) {
        throw new EntityNotFoundException('Item', itemId);
      }

      const baseUom = await this.catalogRepository.findUomById(item.baseUomId, tx.client);
      if (baseUom === null) {
        throw new EntityNotFoundException('Unit of measure', item.baseUomId);
      }
      if (!baseUom.isActive) {
        throw new DomainValidationException('Base unit of measure is inactive', {
          baseUomId: baseUom.id,
        });
      }

      const uom = await this.catalogRepository.findUomById(dto.uomId, tx.client);
      if (uom === null) {
        throw new EntityNotFoundException('Unit of measure', dto.uomId);
      }
      if (!uom.isActive) {
        throw new DomainValidationException('Unit of measure is inactive', {
          uomId: uom.id,
        });
      }

      if (uom.dimension !== baseUom.dimension) {
        throw new UomConversionException(
          `Unit ${uom.code} (${uom.dimension}) is incompatible with base UoM ${baseUom.code} (${baseUom.dimension})`,
          { itemId, uomId: uom.id, baseUomId: baseUom.id },
        );
      }

      const conversionFactor = normalizeConversionFactor(dto.conversionFactor);
      UomConversionService.convert('1', conversionFactor, 'TO_BASE');

      return this.catalogRepository.insertItemUom(
        {
          itemId: item.id,
          uomId: uom.id,
          conversionFactor,
          barcode: normalizeOptionalText(dto.barcode),
          retailPrice: dto.retailPrice === undefined ? null : normalizeMoney(dto.retailPrice),
          wholesalePrice:
            dto.wholesalePrice === undefined ? null : normalizeMoney(dto.wholesalePrice),
          isBase: false,
        },
        tx.client,
      );
    });
  }

  async updateItem(id: string, dto: UpdateItemDto): Promise<ItemRecord> {
    return this.transactionRunner.run(async (tx: TransactionContext): Promise<ItemRecord> => {
      const existing = await this.catalogRepository.lockItemForUpdate(id, tx.client);
      if (existing === null) {
        throw new EntityNotFoundException('Item', id);
      }

      if (dto.baseUomId !== undefined && dto.baseUomId !== existing.baseUomId) {
        throw new DomainValidationException(
          'Base unit of measure cannot be changed after item creation',
          { itemId: id, baseUomId: dto.baseUomId },
        );
      }

      const changes: ItemChanges = {};

      if (dto.categoryId !== undefined && dto.categoryId !== existing.categoryId) {
        const category = await this.catalogRepository.findCategoryById(dto.categoryId, tx.client);
        if (category === null) {
          throw new EntityNotFoundException('Category', dto.categoryId);
        }
        changes.categoryId = dto.categoryId;
      }

      if (dto.sku !== undefined) {
        const sku = normalizeCode(dto.sku);
        if (sku !== existing.sku) {
          if (await this.catalogRepository.hasStockMovements(id, tx.client)) {
            throw new DomainValidationException(
              'Item SKU cannot be changed after stock movements exist',
              { itemId: id },
            );
          }
          changes.sku = sku;
        }
      }

      if (dto.nameAr !== undefined) {
        changes.nameAr = normalizeRequiredText(dto.nameAr, 'nameAr');
      }

      if (dto.nameEn !== undefined) {
        changes.nameEn = normalizeOptionalText(dto.nameEn);
      }

      if (dto.itemType !== undefined) {
        changes.itemType = dto.itemType;
      }

      if (dto.minStockAlert !== undefined) {
        changes.minStockAlert = normalizeOptionalMinStockAlert(dto.minStockAlert);
      }

      if (dto.isActive !== undefined) {
        changes.isActive = dto.isActive;
      }

      if (Object.keys(changes).length === 0) {
        throw new DomainValidationException('At least one field must be provided for update');
      }

      return this.catalogRepository.updateItem(id, changes, tx.client);
    });
  }

  async getItem(id: string, client?: PoolClient): Promise<ItemRecord> {
    const item = await this.catalogRepository.findItemById(id, client);
    if (item === null) {
      throw new EntityNotFoundException('Item', id);
    }
    return item;
  }

  async getConversionFactor(
    itemId: string,
    itemUomId: string,
    client?: PoolClient,
  ): Promise<string> {
    await this.getItem(itemId, client);
    const itemUom = await this.catalogRepository.findItemUomById(itemId, itemUomId, client);
    if (itemUom === null) {
      throw new UomConversionException(
        `Unit of measure ${itemUomId} is not configured for item ${itemId}`,
        { itemId, itemUomId },
      );
    }

    return itemUom.conversionFactor;
  }

  async getConversionFactorByUom(
    itemId: string,
    uomId: string,
    client?: PoolClient,
  ): Promise<string> {
    const item = await this.getItem(itemId, client);
    if (uomId === item.baseUomId) {
      return '1';
    }

    const itemUom = await this.catalogRepository.findItemUomByItemAndUom(itemId, uomId, client);
    if (itemUom === null) {
      throw new UomConversionException(
        `Unit of measure ${uomId} is not configured for item ${itemId}`,
        { itemId, uomId },
      );
    }

    return itemUom.conversionFactor;
  }
}
