import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { RequirePermission } from '../../../common/auth/auth.decorators';
import { PERMISSIONS } from '../../../common/auth/permissions';
import { ApiResponseFactory, type ApiResponse } from '../../../common/http/api-response';
import { IdempotencyGuard } from '../../../common/idempotency/idempotency.guard';
import { IdempotencyInterceptor } from '../../../common/idempotency/idempotency.interceptor';
import { Idempotent } from '../../../common/idempotency/idempotent.decorator';
import type { CategoryRecord, ItemRecord, ItemUomRecord, UomRecord } from '../catalog.types';
import { CreateCategoryDto } from '../dto/create-category.dto';
import { CreateItemUomDto } from '../dto/create-item-uom.dto';
import { CreateItemDto } from '../dto/create-item.dto';
import { CreateUomDto } from '../dto/create-uom.dto';
import { ListItemsQueryDto } from '../dto/list-items-query.dto';
import { UpdateItemDto } from '../dto/update-item.dto';
import { CatalogService } from '../services/catalog.service';

@Controller('catalog')
@UseInterceptors(IdempotencyInterceptor)
export class CatalogController {
  constructor(private readonly catalogService: CatalogService) {}

  @Post('categories')
  @RequirePermission(PERMISSIONS.CATALOG_WRITE)
  async createCategory(@Body() dto: CreateCategoryDto): Promise<ApiResponse<CategoryRecord>> {
    const category: CategoryRecord = await this.catalogService.createCategory(dto);
    return ApiResponseFactory.success<CategoryRecord>(category);
  }

  @Post('uoms')
  @RequirePermission(PERMISSIONS.CATALOG_WRITE)
  async createUom(@Body() dto: CreateUomDto): Promise<ApiResponse<UomRecord>> {
    const uom: UomRecord = await this.catalogService.createUom(dto);
    return ApiResponseFactory.success<UomRecord>(uom);
  }

  @Post('items')
  @UseGuards(IdempotencyGuard)
  @RequirePermission(PERMISSIONS.CATALOG_WRITE)
  @Idempotent()
  async createItem(@Body() dto: CreateItemDto): Promise<ApiResponse<ItemRecord>> {
    const item: ItemRecord = await this.catalogService.createItem(dto);
    return ApiResponseFactory.success<ItemRecord>(item);
  }

  @Get('items')
  async listItems(@Query() query: ListItemsQueryDto): Promise<ApiResponse<ItemRecord[]>> {
    const result = await this.catalogService.listItems(query);
    const totalPages = result.total === 0 ? 0 : Math.ceil(result.total / result.pageSize);
    return ApiResponseFactory.success<ItemRecord[]>(result.items, {
      pagination: {
        page: result.page,
        pageSize: result.pageSize,
        total: result.total,
        totalPages,
      },
    });
  }

  @Post('items/:itemId/uoms')
  @RequirePermission(PERMISSIONS.CATALOG_WRITE)
  async addItemUom(
    @Param('itemId', new ParseUUIDPipe()) itemId: string,
    @Body() dto: CreateItemUomDto,
  ): Promise<ApiResponse<ItemUomRecord>> {
    const itemUom: ItemUomRecord = await this.catalogService.addItemUom(itemId, dto);
    return ApiResponseFactory.success<ItemUomRecord>(itemUom);
  }

  @Get('items/:itemId')
  async getItem(
    @Param('itemId', new ParseUUIDPipe()) itemId: string,
  ): Promise<ApiResponse<ItemRecord>> {
    const item: ItemRecord = await this.catalogService.getItem(itemId);
    return ApiResponseFactory.success<ItemRecord>(item);
  }

  @Patch('items/:itemId')
  @RequirePermission(PERMISSIONS.CATALOG_WRITE)
  async updateItem(
    @Param('itemId', new ParseUUIDPipe()) itemId: string,
    @Body() dto: UpdateItemDto,
  ): Promise<ApiResponse<ItemRecord>> {
    const item: ItemRecord = await this.catalogService.updateItem(itemId, dto);
    return ApiResponseFactory.success<ItemRecord>(item);
  }
}
