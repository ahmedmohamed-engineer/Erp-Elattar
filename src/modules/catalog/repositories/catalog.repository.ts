import { Injectable } from '@nestjs/common';
import type { PoolClient, QueryResult, QueryResultRow } from 'pg';
import { DatabaseService } from '../../../database/database.service';
import {
  DomainValidationException,
  DuplicateResourceException,
  InvalidReferenceException,
} from '../../../common/exceptions/domain-exceptions';
import type {
  CategoryRecord,
  ItemRecord,
  ItemType,
  ItemUomRecord,
  UomDimension,
  UomRecord,
} from '../catalog.types';

export interface NewCategory {
  parentId: string | null;
  code: string;
  nameAr: string;
  nameEn: string | null;
}

export interface CategoryChanges {
  parentId?: string | null;
  code?: string;
  nameAr?: string;
  nameEn?: string | null;
  isActive?: boolean;
}

export interface ListCategoriesFilter {
  parentId?: string;
  code?: string;
  isActive?: boolean;
  search?: string;
  limit: number;
  offset: number;
}

export interface CategoryPage {
  items: CategoryRecord[];
  total: number;
}

export interface CategoryConflictFilter {
  code?: string;
  nameAr?: string;
  nameEn?: string | null;
  excludeId?: string;
}

export interface CategoryConflict {
  field: 'code' | 'nameAr' | 'nameEn';
  value: string;
}

export interface NewUom {
  code: string;
  nameAr: string;
  nameEn: string | null;
  dimension: UomDimension;
}

export interface UomChanges {
  code?: string;
  nameAr?: string;
  nameEn?: string | null;
  dimension?: UomDimension;
  isActive?: boolean;
}

export interface ListUomsFilter {
  code?: string;
  dimension?: UomDimension;
  isActive?: boolean;
  search?: string;
  limit: number;
  offset: number;
}

export interface UomPage {
  items: UomRecord[];
  total: number;
}

export interface UomConflictFilter {
  code?: string;
  nameAr?: string;
  nameEn?: string | null;
  excludeId?: string;
}

export interface UomConflict {
  field: 'code' | 'nameAr' | 'nameEn';
  value: string;
}

export interface NewItem {
  categoryId: string;
  baseUomId: string;
  sku: string;
  nameAr: string;
  nameEn: string | null;
  itemType: ItemType;
  minStockAlert: string | null;
}

export interface ItemChanges {
  categoryId?: string;
  sku?: string;
  nameAr?: string;
  nameEn?: string | null;
  itemType?: ItemType;
  minStockAlert?: string | null;
  isActive?: boolean;
}

export interface ListItemsFilter {
  categoryId?: string;
  baseUomId?: string;
  itemType?: ItemType;
  isActive?: boolean;
  search?: string;
  limit: number;
  offset: number;
}

export interface ItemPage {
  items: ItemRecord[];
  total: number;
}

export interface NewItemUom {
  itemId: string;
  uomId: string;
  conversionFactor: string;
  barcode: string | null;
  retailPrice: string | null;
  wholesalePrice: string | null;
  isBase: boolean;
}

interface CategoryRow extends QueryResultRow {
  id: string;
  parent_id: string | null;
  code: string;
  name_ar: string;
  name_en: string | null;
  is_active: boolean;
  created_at: Date;
  updated_at: Date;
}

interface UomRow extends QueryResultRow {
  id: string;
  code: string;
  name_ar: string;
  name_en: string | null;
  dimension: UomDimension;
  is_active: boolean;
  created_at: Date;
  updated_at: Date;
}

interface ItemRow extends QueryResultRow {
  id: string;
  category_id: string;
  base_uom_id: string;
  sku: string;
  name_ar: string;
  name_en: string | null;
  item_type: ItemType;
  min_stock_alert: string | null;
  is_active: boolean;
  created_at: Date;
  updated_at: Date;
}

interface ItemUomRow extends QueryResultRow {
  id: string;
  item_id: string;
  uom_id: string;
  conversion_factor: string;
  barcode: string | null;
  retail_price: string | null;
  wholesale_price: string | null;
  is_base: boolean;
  created_at: Date;
  updated_at: Date;
}

interface CountRow extends QueryResultRow {
  total: number;
}

interface ExistsRow extends QueryResultRow {
  exists: boolean;
}

interface PostgresError {
  code: string;
  constraint?: string;
  detail?: string;
}

function isPostgresError(error: unknown): error is PostgresError {
  if (typeof error !== 'object' || error === null || !('code' in error)) {
    return false;
  }
  return typeof error.code === 'string';
}

function mapCategory(row: CategoryRow): CategoryRecord {
  return {
    id: row.id,
    parentId: row.parent_id,
    code: row.code,
    nameAr: row.name_ar,
    nameEn: row.name_en,
    isActive: row.is_active,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapUom(row: UomRow): UomRecord {
  return {
    id: row.id,
    code: row.code,
    nameAr: row.name_ar,
    nameEn: row.name_en,
    dimension: row.dimension,
    isActive: row.is_active,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapItem(row: ItemRow): ItemRecord {
  return {
    id: row.id,
    categoryId: row.category_id,
    baseUomId: row.base_uom_id,
    sku: row.sku,
    nameAr: row.name_ar,
    nameEn: row.name_en,
    itemType: row.item_type,
    minStockAlert: row.min_stock_alert,
    isActive: row.is_active,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapItemUom(row: ItemUomRow): ItemUomRecord {
  return {
    id: row.id,
    itemId: row.item_id,
    uomId: row.uom_id,
    conversionFactor: row.conversion_factor,
    barcode: row.barcode,
    retailPrice: row.retail_price,
    wholesalePrice: row.wholesale_price,
    isBase: row.is_base,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

@Injectable()
export class CatalogRepository {
  constructor(private readonly databaseService: DatabaseService) {}

  async findCategoryById(id: string, client?: PoolClient): Promise<CategoryRecord | null> {
    const result = await this.runQuery<CategoryRow>(
      `SELECT id, parent_id, code, name_ar, name_en, is_active, created_at, updated_at
         FROM categories
        WHERE id = $1`,
      [id],
      client,
    );
    const row = result.rows[0];
    return row === undefined ? null : mapCategory(row);
  }

  async lockCategoryForUpdate(id: string, client?: PoolClient): Promise<CategoryRecord | null> {
    const result = await this.runQuery<CategoryRow>(
      `SELECT id, parent_id, code, name_ar, name_en, is_active, created_at, updated_at
         FROM categories
        WHERE id = $1
        FOR UPDATE`,
      [id],
      client,
    );
    const row = result.rows[0];
    return row === undefined ? null : mapCategory(row);
  }

  async listCategories(filter: ListCategoriesFilter, client?: PoolClient): Promise<CategoryPage> {
    const conditions: string[] = [];
    const values: unknown[] = [];

    if (filter.parentId !== undefined) {
      values.push(filter.parentId);
      conditions.push(`parent_id = $${values.length}`);
    }
    if (filter.code !== undefined) {
      values.push(filter.code);
      conditions.push(`code = $${values.length}`);
    }
    if (filter.isActive !== undefined) {
      values.push(filter.isActive);
      conditions.push(`is_active = $${values.length}`);
    }
    if (filter.search !== undefined && filter.search.trim() !== '') {
      const escaped = filter.search.trim().replace(/[\\%_]/g, '\\$&');
      values.push(`%${escaped}%`);
      conditions.push(
        `(code ILIKE $${values.length} ESCAPE '\\' OR name_ar ILIKE $${values.length} ESCAPE '\\' OR COALESCE(name_en, '') ILIKE $${values.length} ESCAPE '\\')`,
      );
    }

    const whereClause = conditions.length === 0 ? '' : `WHERE ${conditions.join(' AND ')}`;
    const countResult = await this.runQuery<CountRow>(
      `SELECT count(*)::int AS total FROM categories ${whereClause}`,
      values,
      client,
    );
    const total = countResult.rows[0]?.total ?? 0;

    const listValues = [...values, filter.limit, filter.offset];
    const limitParam = values.length + 1;
    const offsetParam = values.length + 2;
    const result = await this.runQuery<CategoryRow>(
      `SELECT id, parent_id, code, name_ar, name_en, is_active, created_at, updated_at
         FROM categories
         ${whereClause}
        ORDER BY code, id
        LIMIT $${limitParam} OFFSET $${offsetParam}`,
      listValues,
      client,
    );

    return {
      items: result.rows.map(mapCategory),
      total,
    };
  }

  async findCategoryConflict(
    filter: CategoryConflictFilter,
    client?: PoolClient,
  ): Promise<CategoryConflict | null> {
    const conditions: string[] = [];
    const values: unknown[] = [];

    if (filter.code !== undefined) {
      values.push(filter.code);
      conditions.push(`code = $${values.length}`);
    }
    if (filter.nameAr !== undefined) {
      values.push(filter.nameAr);
      conditions.push(`lower(btrim(name_ar)) = lower(btrim($${values.length}))`);
    }
    if (filter.nameEn !== undefined && filter.nameEn !== null) {
      values.push(filter.nameEn);
      conditions.push(
        `name_en IS NOT NULL AND lower(btrim(name_en)) = lower(btrim($${values.length}))`,
      );
    }
    if (conditions.length === 0) {
      return null;
    }

    const excludeClause = filter.excludeId === undefined ? '' : `AND id <> $${values.length + 1}`;
    if (filter.excludeId !== undefined) {
      values.push(filter.excludeId);
    }
    const result = await this.runQuery<CategoryRow>(
      `SELECT id, parent_id, code, name_ar, name_en, is_active, created_at, updated_at
         FROM categories
        WHERE (${conditions.join(' OR ')}) ${excludeClause}
        ORDER BY created_at, id`,
      values,
      client,
    );

    const rows = result.rows;
    if (filter.code !== undefined) {
      const row = rows.find((candidate) => candidate.code === filter.code);
      if (row !== undefined) {
        return { field: 'code', value: filter.code };
      }
    }
    if (filter.nameAr !== undefined) {
      const normalized = filter.nameAr.toLowerCase();
      const row = rows.find((candidate) => candidate.name_ar.trim().toLowerCase() === normalized);
      if (row !== undefined) {
        return { field: 'nameAr', value: filter.nameAr };
      }
    }
    if (filter.nameEn !== undefined && filter.nameEn !== null) {
      const normalized = filter.nameEn.toLowerCase();
      const row = rows.find(
        (candidate) =>
          candidate.name_en !== null && candidate.name_en.trim().toLowerCase() === normalized,
      );
      if (row !== undefined) {
        return { field: 'nameEn', value: filter.nameEn };
      }
    }
    return null;
  }

  async wouldCreateCategoryCycle(
    categoryId: string,
    parentId: string,
    client?: PoolClient,
  ): Promise<boolean> {
    const result = await this.runQuery<ExistsRow>(
      `WITH RECURSIVE descendants AS (
         SELECT id FROM categories WHERE parent_id = $1
         UNION
         SELECT c.id
           FROM categories c
           JOIN descendants d ON c.parent_id = d.id
       )
       SELECT EXISTS (SELECT 1 FROM descendants WHERE id = $2) AS exists`,
      [categoryId, parentId],
      client,
    );
    return result.rows[0]?.exists ?? false;
  }

  async updateCategory(
    id: string,
    changes: CategoryChanges,
    client?: PoolClient,
  ): Promise<CategoryRecord> {
    const assignments: string[] = [];
    const values: unknown[] = [];

    if (changes.parentId !== undefined) {
      values.push(changes.parentId);
      assignments.push(`parent_id = $${values.length}`);
    }
    if (changes.code !== undefined) {
      values.push(changes.code);
      assignments.push(`code = $${values.length}`);
    }
    if (changes.nameAr !== undefined) {
      values.push(changes.nameAr);
      assignments.push(`name_ar = $${values.length}`);
    }
    if (changes.nameEn !== undefined) {
      values.push(changes.nameEn);
      assignments.push(`name_en = $${values.length}`);
    }
    if (changes.isActive !== undefined) {
      values.push(changes.isActive);
      assignments.push(`is_active = $${values.length}`);
    }

    if (assignments.length === 0) {
      throw new DomainValidationException('At least one field must be provided for update');
    }

    values.push(id);
    const idParam = values.length;

    try {
      const result = await this.runQuery<CategoryRow>(
        `UPDATE categories
            SET ${assignments.join(', ')}, updated_at = now()
          WHERE id = $${idParam}
          RETURNING id, parent_id, code, name_ar, name_en, is_active, created_at, updated_at`,
        values,
        client,
      );
      const row = result.rows[0];
      if (row === undefined) {
        throw new Error('categories UPDATE returned no row');
      }
      return mapCategory(row);
    } catch (error: unknown) {
      this.rethrowMapped(
        error,
        'Category',
        changes.code === undefined ? undefined : 'code',
        changes.code ?? '',
      );
    }
  }

  async findUomById(id: string, client?: PoolClient): Promise<UomRecord | null> {
    const result = await this.runQuery<UomRow>(
      `SELECT id, code, name_ar, name_en, dimension, is_active, created_at, updated_at
         FROM units_of_measure
        WHERE id = $1`,
      [id],
      client,
    );
    const row = result.rows[0];
    return row === undefined ? null : mapUom(row);
  }

  async lockUomForUpdate(id: string, client?: PoolClient): Promise<UomRecord | null> {
    const result = await this.runQuery<UomRow>(
      `SELECT id, code, name_ar, name_en, dimension, is_active, created_at, updated_at
         FROM units_of_measure
        WHERE id = $1
        FOR UPDATE`,
      [id],
      client,
    );
    const row = result.rows[0];
    return row === undefined ? null : mapUom(row);
  }

  async listUoms(filter: ListUomsFilter, client?: PoolClient): Promise<UomPage> {
    const conditions: string[] = [];
    const values: unknown[] = [];

    if (filter.code !== undefined) {
      values.push(filter.code);
      conditions.push(`code = $${values.length}`);
    }
    if (filter.dimension !== undefined) {
      values.push(filter.dimension);
      conditions.push(`dimension = $${values.length}::uom_dimension`);
    }
    if (filter.isActive !== undefined) {
      values.push(filter.isActive);
      conditions.push(`is_active = $${values.length}`);
    }
    if (filter.search !== undefined && filter.search.trim() !== '') {
      const escaped = filter.search.trim().replace(/[\\%_]/g, '\\$&');
      values.push(`%${escaped}%`);
      conditions.push(
        `(code ILIKE $${values.length} ESCAPE '\\' OR name_ar ILIKE $${values.length} ESCAPE '\\' OR COALESCE(name_en, '') ILIKE $${values.length} ESCAPE '\\')`,
      );
    }

    const whereClause = conditions.length === 0 ? '' : `WHERE ${conditions.join(' AND ')}`;
    const countResult = await this.runQuery<CountRow>(
      `SELECT count(*)::int AS total FROM units_of_measure ${whereClause}`,
      values,
      client,
    );
    const total = countResult.rows[0]?.total ?? 0;

    const listValues = [...values, filter.limit, filter.offset];
    const limitParam = values.length + 1;
    const offsetParam = values.length + 2;
    const result = await this.runQuery<UomRow>(
      `SELECT id, code, name_ar, name_en, dimension, is_active, created_at, updated_at
         FROM units_of_measure
         ${whereClause}
        ORDER BY code, id
        LIMIT $${limitParam} OFFSET $${offsetParam}`,
      listValues,
      client,
    );

    return {
      items: result.rows.map(mapUom),
      total,
    };
  }

  async findUomConflict(
    filter: UomConflictFilter,
    client?: PoolClient,
  ): Promise<UomConflict | null> {
    const conditions: string[] = [];
    const values: unknown[] = [];

    if (filter.code !== undefined) {
      values.push(filter.code);
      conditions.push(`code = $${values.length}`);
    }
    if (filter.nameAr !== undefined) {
      values.push(filter.nameAr);
      conditions.push(`lower(btrim(name_ar)) = lower(btrim($${values.length}))`);
    }
    if (filter.nameEn !== undefined && filter.nameEn !== null) {
      values.push(filter.nameEn);
      conditions.push(
        `name_en IS NOT NULL AND lower(btrim(name_en)) = lower(btrim($${values.length}))`,
      );
    }
    if (conditions.length === 0) {
      return null;
    }

    const excludeClause = filter.excludeId === undefined ? '' : `AND id <> $${values.length + 1}`;
    if (filter.excludeId !== undefined) {
      values.push(filter.excludeId);
    }
    const result = await this.runQuery<UomRow>(
      `SELECT id, code, name_ar, name_en, dimension, is_active, created_at, updated_at
         FROM units_of_measure
        WHERE (${conditions.join(' OR ')}) ${excludeClause}
        ORDER BY created_at, id`,
      values,
      client,
    );

    const rows = result.rows;
    if (filter.code !== undefined) {
      const row = rows.find((candidate) => candidate.code === filter.code);
      if (row !== undefined) {
        return { field: 'code', value: filter.code };
      }
    }
    if (filter.nameAr !== undefined) {
      const normalized = filter.nameAr.toLowerCase();
      const row = rows.find((candidate) => candidate.name_ar.trim().toLowerCase() === normalized);
      if (row !== undefined) {
        return { field: 'nameAr', value: filter.nameAr };
      }
    }
    if (filter.nameEn !== undefined && filter.nameEn !== null) {
      const normalized = filter.nameEn.toLowerCase();
      const row = rows.find(
        (candidate) =>
          candidate.name_en !== null && candidate.name_en.trim().toLowerCase() === normalized,
      );
      if (row !== undefined) {
        return { field: 'nameEn', value: filter.nameEn };
      }
    }
    return null;
  }

  async isUomReferenced(id: string, client?: PoolClient): Promise<boolean> {
    const result = await this.runQuery<ExistsRow>(
      `SELECT (
         EXISTS (SELECT 1 FROM items WHERE base_uom_id = $1)
         OR EXISTS (SELECT 1 FROM item_uoms WHERE uom_id = $1)
         OR EXISTS (SELECT 1 FROM opening_balance_stock_lines WHERE uom_id = $1)
         OR EXISTS (SELECT 1 FROM repack_order_lines WHERE uom_id = $1)
       ) AS exists`,
      [id],
      client,
    );
    return result.rows[0]?.exists ?? false;
  }

  async findItemById(id: string, client?: PoolClient): Promise<ItemRecord | null> {
    const result = await this.runQuery<ItemRow>(
      `SELECT id, category_id, base_uom_id, sku, name_ar, name_en, item_type,
              min_stock_alert, is_active, created_at, updated_at
         FROM items
        WHERE id = $1`,
      [id],
      client,
    );
    const row = result.rows[0];
    return row === undefined ? null : mapItem(row);
  }

  async listItems(filter: ListItemsFilter, client?: PoolClient): Promise<ItemPage> {
    const conditions: string[] = [];
    const values: unknown[] = [];

    if (filter.categoryId !== undefined) {
      values.push(filter.categoryId);
      conditions.push(`category_id = $${values.length}`);
    }
    if (filter.baseUomId !== undefined) {
      values.push(filter.baseUomId);
      conditions.push(`base_uom_id = $${values.length}`);
    }
    if (filter.itemType !== undefined) {
      values.push(filter.itemType);
      conditions.push(`item_type = $${values.length}::item_type`);
    }
    if (filter.isActive !== undefined) {
      values.push(filter.isActive);
      conditions.push(`is_active = $${values.length}`);
    }
    if (filter.search !== undefined && filter.search.trim() !== '') {
      const escaped = filter.search.trim().replace(/[\\%_]/g, '\\$&');
      values.push(`%${escaped}%`);
      conditions.push(
        `(sku ILIKE $${values.length} ESCAPE '\\' OR name_ar ILIKE $${values.length} ESCAPE '\\' OR COALESCE(name_en, '') ILIKE $${values.length} ESCAPE '\\')`,
      );
    }

    const whereClause = conditions.length === 0 ? '' : `WHERE ${conditions.join(' AND ')}`;
    const countResult = await this.runQuery<CountRow>(
      `SELECT count(*)::int AS total FROM items ${whereClause}`,
      values,
      client,
    );
    const total = countResult.rows[0]?.total ?? 0;

    const listValues = [...values, filter.limit, filter.offset];
    const limitParam = values.length + 1;
    const offsetParam = values.length + 2;
    const result = await this.runQuery<ItemRow>(
      `SELECT id, category_id, base_uom_id, sku, name_ar, name_en, item_type,
              min_stock_alert, is_active, created_at, updated_at
         FROM items
         ${whereClause}
        ORDER BY created_at, id
        LIMIT $${limitParam} OFFSET $${offsetParam}`,
      listValues,
      client,
    );

    return {
      items: result.rows.map(mapItem),
      total,
    };
  }

  async lockItemForUpdate(id: string, client?: PoolClient): Promise<ItemRecord | null> {
    const result = await this.runQuery<ItemRow>(
      `SELECT id, category_id, base_uom_id, sku, name_ar, name_en, item_type,
              min_stock_alert, is_active, created_at, updated_at
         FROM items
        WHERE id = $1
        FOR UPDATE`,
      [id],
      client,
    );
    const row = result.rows[0];
    return row === undefined ? null : mapItem(row);
  }

  async findItemUomByItemAndUom(
    itemId: string,
    uomId: string,
    client?: PoolClient,
  ): Promise<ItemUomRecord | null> {
    const result = await this.runQuery<ItemUomRow>(
      `SELECT id, item_id, uom_id, conversion_factor, barcode, retail_price,
              wholesale_price, is_base, created_at, updated_at
         FROM item_uoms
        WHERE item_id = $1 AND uom_id = $2`,
      [itemId, uomId],
      client,
    );
    const row = result.rows[0];
    return row === undefined ? null : mapItemUom(row);
  }

  async findItemUomById(
    itemId: string,
    itemUomId: string,
    client?: PoolClient,
  ): Promise<ItemUomRecord | null> {
    const result = await this.runQuery<ItemUomRow>(
      `SELECT id, item_id, uom_id, conversion_factor, barcode, retail_price,
              wholesale_price, is_base, created_at, updated_at
         FROM item_uoms
        WHERE item_id = $1 AND id = $2`,
      [itemId, itemUomId],
      client,
    );
    const row = result.rows[0];
    return row === undefined ? null : mapItemUom(row);
  }

  async updateItem(id: string, changes: ItemChanges, client?: PoolClient): Promise<ItemRecord> {
    const assignments: string[] = [];
    const values: unknown[] = [];

    if (changes.categoryId !== undefined) {
      values.push(changes.categoryId);
      assignments.push(`category_id = $${values.length}`);
    }
    if (changes.sku !== undefined) {
      values.push(changes.sku);
      assignments.push(`sku = $${values.length}`);
    }
    if (changes.nameAr !== undefined) {
      values.push(changes.nameAr);
      assignments.push(`name_ar = $${values.length}`);
    }
    if (changes.nameEn !== undefined) {
      values.push(changes.nameEn);
      assignments.push(`name_en = $${values.length}`);
    }
    if (changes.itemType !== undefined) {
      values.push(changes.itemType);
      assignments.push(`item_type = $${values.length}`);
    }
    if (changes.minStockAlert !== undefined) {
      values.push(changes.minStockAlert);
      assignments.push(`min_stock_alert = $${values.length}`);
    }
    if (changes.isActive !== undefined) {
      values.push(changes.isActive);
      assignments.push(`is_active = $${values.length}`);
    }

    if (assignments.length === 0) {
      throw new DomainValidationException('At least one field must be provided for update');
    }

    values.push(id);
    const idParam = values.length;
    assignments.push('updated_at = now()');

    try {
      const result = await this.runQuery<ItemRow>(
        `UPDATE items
            SET ${assignments.join(', ')}
          WHERE id = $${idParam}
          RETURNING id, category_id, base_uom_id, sku, name_ar, name_en, item_type,
                    min_stock_alert, is_active, created_at, updated_at`,
        values,
        client,
      );
      const row = result.rows[0];
      if (row === undefined) {
        throw new Error('items UPDATE returned no row');
      }
      return mapItem(row);
    } catch (error: unknown) {
      this.rethrowMapped(error, 'Item', 'sku', changes.sku ?? '');
    }
  }

  async hasStockMovements(itemId: string, client?: PoolClient): Promise<boolean> {
    const result = await this.runQuery<ExistsRow>(
      `SELECT EXISTS (SELECT 1 FROM stock_movements WHERE item_id = $1) AS exists`,
      [itemId],
      client,
    );
    return result.rows[0]?.exists ?? false;
  }

  async insertCategory(input: NewCategory, client?: PoolClient): Promise<CategoryRecord> {
    try {
      const result = await this.runQuery<CategoryRow>(
        `INSERT INTO categories (parent_id, code, name_ar, name_en)
         VALUES ($1, $2, $3, $4)
         RETURNING id, parent_id, code, name_ar, name_en, is_active, created_at, updated_at`,
        [input.parentId, input.code, input.nameAr, input.nameEn],
        client,
      );
      const row = result.rows[0];
      if (row === undefined) {
        throw new Error('categories INSERT returned no row');
      }
      return mapCategory(row);
    } catch (error: unknown) {
      this.rethrowMapped(error, 'Category', 'code', input.code);
    }
  }

  async insertUom(input: NewUom, client?: PoolClient): Promise<UomRecord> {
    try {
      const result = await this.runQuery<UomRow>(
        `INSERT INTO units_of_measure (code, name_ar, name_en, dimension)
         VALUES ($1, $2, $3, $4)
         RETURNING id, code, name_ar, name_en, dimension, is_active, created_at, updated_at`,
        [input.code, input.nameAr, input.nameEn, input.dimension],
        client,
      );
      const row = result.rows[0];
      if (row === undefined) {
        throw new Error('units_of_measure INSERT returned no row');
      }
      return mapUom(row);
    } catch (error: unknown) {
      this.rethrowMapped(error, 'Unit of measure', 'code', input.code);
    }
  }

  async updateUom(id: string, changes: UomChanges, client?: PoolClient): Promise<UomRecord> {
    const assignments: string[] = [];
    const values: unknown[] = [];

    if (changes.code !== undefined) {
      values.push(changes.code);
      assignments.push(`code = $${values.length}`);
    }
    if (changes.nameAr !== undefined) {
      values.push(changes.nameAr);
      assignments.push(`name_ar = $${values.length}`);
    }
    if (changes.nameEn !== undefined) {
      values.push(changes.nameEn);
      assignments.push(`name_en = $${values.length}`);
    }
    if (changes.dimension !== undefined) {
      values.push(changes.dimension);
      assignments.push(`dimension = $${values.length}::uom_dimension`);
    }
    if (changes.isActive !== undefined) {
      values.push(changes.isActive);
      assignments.push(`is_active = $${values.length}`);
    }

    if (assignments.length === 0) {
      throw new DomainValidationException('At least one field must be provided for update');
    }

    values.push(id);
    const idParam = values.length;

    try {
      const result = await this.runQuery<UomRow>(
        `UPDATE units_of_measure
            SET ${assignments.join(', ')}, updated_at = now()
          WHERE id = $${idParam}
          RETURNING id, code, name_ar, name_en, dimension, is_active, created_at, updated_at`,
        values,
        client,
      );
      const row = result.rows[0];
      if (row === undefined) {
        throw new Error('units_of_measure UPDATE returned no row');
      }
      return mapUom(row);
    } catch (error: unknown) {
      this.rethrowMapped(
        error,
        'Unit of measure',
        changes.code === undefined ? undefined : 'code',
        changes.code ?? '',
      );
    }
  }

  async insertItem(input: NewItem, client: PoolClient): Promise<ItemRecord> {
    try {
      const result = await this.runQuery<ItemRow>(
        `INSERT INTO items (category_id, base_uom_id, sku, name_ar, name_en, item_type, min_stock_alert)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING id, category_id, base_uom_id, sku, name_ar, name_en, item_type,
                   min_stock_alert, is_active, created_at, updated_at`,
        [
          input.categoryId,
          input.baseUomId,
          input.sku,
          input.nameAr,
          input.nameEn,
          input.itemType,
          input.minStockAlert,
        ],
        client,
      );
      const row = result.rows[0];
      if (row === undefined) {
        throw new Error('items INSERT returned no row');
      }
      return mapItem(row);
    } catch (error: unknown) {
      this.rethrowMapped(error, 'Item', 'sku', input.sku);
    }
  }

  async insertItemUom(input: NewItemUom, client: PoolClient): Promise<ItemUomRecord> {
    try {
      const result = await this.runQuery<ItemUomRow>(
        `INSERT INTO item_uoms (item_id, uom_id, conversion_factor, barcode, retail_price, wholesale_price, is_base)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING id, item_id, uom_id, conversion_factor, barcode, retail_price,
                   wholesale_price, is_base, created_at, updated_at`,
        [
          input.itemId,
          input.uomId,
          input.conversionFactor,
          input.barcode,
          input.retailPrice,
          input.wholesalePrice,
          input.isBase,
        ],
        client,
      );
      const row = result.rows[0];
      if (row === undefined) {
        throw new Error('item_uoms INSERT returned no row');
      }
      return mapItemUom(row);
    } catch (error: unknown) {
      this.rethrowMapped(error, 'Item UoM', 'barcode', input.barcode ?? '');
    }
  }

  private runQuery<T extends QueryResultRow>(
    text: string,
    values: readonly unknown[],
    client?: PoolClient,
  ): Promise<QueryResult<T>> {
    return client === undefined
      ? this.databaseService.query<T>(text, [...values])
      : client.query<T>(text, [...values]);
  }

  private rethrowMapped(error: unknown, resource: string, field?: string, value = ''): never {
    if (isPostgresError(error)) {
      switch (error.code) {
        case '23505':
          throw new DuplicateResourceException(
            resource,
            field ?? 'code',
            value === '' ? (error.detail ?? 'duplicate value') : value,
          );
        case '23503':
          throw new InvalidReferenceException(`${resource}: referenced record does not exist`, {
            constraint: error.constraint,
          });
        case '23514':
          throw new DomainValidationException(`${resource}: database check constraint violated`, {
            constraint: error.constraint,
          });
        default:
          break;
      }
    }
    throw error;
  }
}
