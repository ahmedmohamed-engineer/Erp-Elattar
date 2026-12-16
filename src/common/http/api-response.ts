export interface ApiError {
  code: string;
  message: string;
  details?: Record<string, unknown>;
}

export interface ApiResponseMeta {
  timestamp: string;
  requestId?: string;
}

export interface ApiResponse<T> {
  success: boolean;
  data: T | null;
  error: ApiError | null;
  meta: ApiResponseMeta;
}

export class ApiResponseFactory {
  static success<T>(data: T, meta: Partial<ApiResponseMeta> = {}): ApiResponse<T> {
    return {
      success: true,
      data,
      error: null,
      meta: {
        timestamp: new Date().toISOString(),
        ...meta,
      },
    };
  }

  static error(
    code: string,
    message: string,
    details?: Record<string, unknown>,
  ): ApiResponse<never> {
    return {
      success: false,
      data: null,
      error: { code, message, ...(details ? { details } : {}) },
      meta: { timestamp: new Date().toISOString() },
    };
  }
}
