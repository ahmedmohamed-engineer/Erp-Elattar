import { Inject, Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { DecimalMath } from '../../../common/decimal.math';
import {
  DomainValidationException,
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
import type { CategoryRecord, ItemRecord, ItemUomRecord, UomRecord } from '../catalog.types';
import type { CreateCategoryDto } from '../dto/create-category.dto';
import type { CreateItemUomDto } from '../dto/create-item-uom.dto';
import type { CreateItemDto } from '../dto/create-item.dto';
import type { CreateUomDto } from '../dto/create-uom.dto';
import { CatalogRepository } from '../repositories/catalog.repository';

const QUANTITY_SCALE = 6;
const MONEY_SCALE = 4;
const CONVERSION_FACTOR_SCALE = 10;

function normalizeCode(value: string): string {
  return value.trim().toUpperCase();
}

function normalizeOptionalText(value: string | undefined): string | null {
  if (value === undefined) {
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

@Injectable()
export class CatalogService {
  constructor(
    private readonly catalogRepository: CatalogRepository,
    @Inject(TRANSACTION_RUNNER) private readonly transactionRunner: TransactionRunner,
  ) {}

  async createCategory(dto: CreateCategoryDto): Promise<CategoryRecord> {
    return this.transactionRunner.run(async (tx: TransactionContext): Promise<CategoryRecord> => {
      if (dto.parentId !== undefined) {
        const parent = await this.catalogRepository.findCategoryById(dto.parentId, tx.client);
        if (parent === null) {
          throw new EntityNotFoundException('Category', dto.parentId);
        }
      }

      return this.catalogRepository.insertCategory(
        {
          parentId: dto.parentId ?? null,
          code: normalizeCode(dto.code),
          nameAr: dto.nameAr.trim(),
          nameEn: normalizeOptionalText(dto.nameEn),
        },
        tx.client,
      );
    });
  }

  async createUom(dto: CreateUomDto): Promise<UomRecord> {
    return this.transactionRunner.run(async (tx: TransactionContext): Promise<UomRecord> => {
      return this.catalogRepository.insertUom(
        {
          code: normalizeCode(dto.code),
          nameAr: dto.nameAr.trim(),
          nameEn: normalizeOptionalText(dto.nameEn),
          dimension: dto.dimension,
        },
        tx.client,
      );
    });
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

      const uom = await this.catalogRepository.findUomById(dto.uomId, tx.client);
      if (uom === null) {
        throw new EntityNotFoundException('Unit of measure', dto.uomId);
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
