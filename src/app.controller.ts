import { Controller, Get } from '@nestjs/common';
import type { ApiResponse } from './common';

@Controller()
export class AppController {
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
