import { type ArgumentsHost, Catch, type ExceptionFilter, Logger } from '@nestjs/common';
import { isStructuredError } from '@prisma/orm-postgres/runtime';
import type { Response } from 'express';

import { ApiError } from './errors.js';

/** どの失敗も `{ code, message }` の形で返す */
@Catch()
export class ApiErrorFilter implements ExceptionFilter {
  private readonly logger = new Logger(ApiErrorFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const error = toApiError(exception);
    if (error.code === 'INTERNAL_ERROR') {
      this.logger.error(describe(exception));
    }
    host.switchToHttp().getResponse<Response>().status(error.getStatus()).json(error.getResponse());
  }
}

/** ログに出す内容。DB のエラーの文面には、店名や URL など渡した値が入ることがあるため、文面を捨てる */
function describe(exception: unknown): unknown {
  if (!(exception instanceof Error)) return exception;
  if (!isDatabaseError(exception)) return exception.stack;

  const { name, message, stack = '' } = exception;
  const sqlState = 'sqlState' in exception && typeof exception.sqlState === 'string' ? exception.sqlState : 'なし';
  // スタックの先頭には文面が入る。文面は複数行のこともあるため、行数ではなく文面の終わりで切る
  const start = stack.indexOf(message);
  const frames = start < 0 ? [] : stack.slice(start + message.length).split('\n').slice(1);
  return [`DB のエラー: ${name}（SQLSTATE ${sqlState}）`, ...frames].join('\n');
}

/** クエリの失敗、接続の失敗、DB の値を読めない失敗のどれか。Prisma はクエリと接続の失敗のクラスを公開していないため、`kind` で見分ける */
export function isDatabaseError(error: Error): boolean {
  return ('kind' in error && (error.kind === 'sql_query' || error.kind === 'sql_connection')) || isStructuredError(error);
}

export function toApiError(exception: unknown): ApiError {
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
