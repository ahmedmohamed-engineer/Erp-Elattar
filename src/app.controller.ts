import { Controller, Get } from '@nestjs/common';
import type { ApiResponse } from './common';
import { Public } from './common/auth/auth.decorators';

@Controller()
export class AppController {
  @Public()
  @Get('health')
  health(): ApiResponse<{ status: 'ok'; service: string }> {
    return {
      success: true,
      data: { status: 'ok', service: 'atara-erp' },
      error: null,
      meta: { timestamp: new Date().toISOString() },
    };
  }
}
