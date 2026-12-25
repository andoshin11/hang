import { type ArgumentsHost, Catch, type ExceptionFilter, Logger } from '@nestjs/common';
import type { Response } from 'express';

import { ApiError } from './errors.js';

/** どの失敗も `{ code, message }` の形で返す */
@Catch()
export class ApiErrorFilter implements ExceptionFilter {
  private readonly logger = new Logger(ApiErrorFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const error = toApiError(exception);
    if (error.code === 'INTERNAL_ERROR') {
      this.logger.error(exception instanceof Error ? exception.stack : exception);
    }
    host.switchToHttp().getResponse<Response>().status(error.getStatus()).json(error.getResponse());
  }
}

function toApiError(exception: unknown): ApiError {
  if (exception instanceof ApiError) return exception;

  const status = httpStatusOf(exception);
  if (status === 404) return new ApiError('NOT_FOUND');
  // JSON の構文エラー、本文のサイズ超過、未対応の文字コードなど、本文の解析で起きた失敗
  if (status !== undefined && status >= 400 && status < 500) return new ApiError('INVALID_REQUEST');
  return new ApiError('INTERNAL_ERROR');
}

/** NestJS の HttpException と、Express の body-parser が投げるエラーはどちらも `status` を持つ */
function httpStatusOf(exception: unknown): number | undefined {
  if (typeof exception !== 'object' || exception === null || !('status' in exception)) return undefined;
  return typeof exception.status === 'number' ? exception.status : undefined;
}
