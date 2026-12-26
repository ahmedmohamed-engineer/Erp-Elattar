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
import { CreatePartyDto } from '../dto/create-party.dto';
import { ListPartiesQueryDto } from '../dto/list-parties-query.dto';
import { UpdatePartyDto } from '../dto/update-party.dto';
import type { PartyRecord } from '../parties.types';
import { PartiesService } from '../services/parties.service';

@Controller('parties')
@UseInterceptors(IdempotencyInterceptor)
export class PartiesController {
  constructor(private readonly partiesService: PartiesService) {}

  @Get()
  async listParties(@Query() query: ListPartiesQueryDto): Promise<ApiResponse<PartyRecord[]>> {
    const result = await this.partiesService.listParties(query);
    const totalPages = result.total === 0 ? 0 : Math.ceil(result.total / result.pageSize);
    return ApiResponseFactory.success<PartyRecord[]>(result.items, {
      pagination: {
        page: result.page,
        pageSize: result.pageSize,
        total: result.total,
        totalPages,
      },
    });
  }

  @Get(':partyId')
  async getParty(
    @Param('partyId', new ParseUUIDPipe()) partyId: string,
  ): Promise<ApiResponse<PartyRecord>> {
    const party = await this.partiesService.getParty(partyId);
    return ApiResponseFactory.success<PartyRecord>(party);
  }

  @Post()
  @UseGuards(IdempotencyGuard)
  @RequirePermission(PERMISSIONS.CATALOG_WRITE)
  @Idempotent()
  async createParty(@Body() dto: CreatePartyDto): Promise<ApiResponse<PartyRecord>> {
    const party = await this.partiesService.createParty(dto);
    return ApiResponseFactory.success<PartyRecord>(party);
  }

  @Patch(':partyId')
  @RequirePermission(PERMISSIONS.CATALOG_WRITE)
  async updateParty(
    @Param('partyId', new ParseUUIDPipe()) partyId: string,
    @Body() dto: UpdatePartyDto,
  ): Promise<ApiResponse<PartyRecord>> {
    const party = await this.partiesService.updateParty(partyId, dto);
    return ApiResponseFactory.success<PartyRecord>(party);
  }
}
