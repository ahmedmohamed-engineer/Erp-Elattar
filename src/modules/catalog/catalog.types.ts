export type UomDimension = 'MASS' | 'VOLUME' | 'COUNT' | 'LENGTH';

export type ItemType = 'STOCKED' | 'NON_STOCKED' | 'SERVICE';

export interface CategoryRecord {
  id: string;
  parentId: string | null;
  code: string;
  nameAr: string;
  nameEn: string | null;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface UomRecord {
  id: string;
  code: string;
  nameAr: string;
  nameEn: string | null;
  dimension: UomDimension;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface ItemRecord {
  id: string;
  categoryId: string;
  baseUomId: string;
  sku: string;
  nameAr: string;
  nameEn: string | null;
  itemType: ItemType;
  minStockAlert: string | null;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface ItemUomRecord {
  id: string;
  itemId: string;
  uomId: string;
  conversionFactor: string;
  barcode: string | null;
  retailPrice: string | null;
  wholesalePrice: string | null;
  isBase: boolean;
  createdAt: Date;
  updatedAt: Date;
}
