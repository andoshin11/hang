import { HttpException } from '@nestjs/common';

const ERRORS = {
  INVALID_REQUEST: { status: 400, message: 'リクエストの形式が正しくありません' },
  INVALID_URL: { status: 400, message: 'URL の形式が正しくありません' },
  LINK_NOT_FOUND: { status: 404, message: 'リンクが見つかりません' },
  NOT_FOUND: { status: 404, message: 'API が見つかりません' },
  LINK_NOT_READY: { status: 409, message: 'リンクを解析しています' },
  LINK_ALREADY_CONFIRMED: { status: 409, message: 'リンクは確認済みです' },
  UNSUPPORTED_URL: { status: 422, message: '対応していない URL です' },
  CANDIDATE_NOT_FOUND: { status: 422, message: '候補が見つかりません' },
  PLACE_NOT_FOUND: { status: 422, message: '店舗が見つかりません' },
  EMBED_NOT_SUPPORTED: { status: 422, message: '埋め込みに対応していないリンクです' },
  INTERNAL_ERROR: { status: 500, message: 'サーバーでエラーが発生しました' },
} as const;

export type ErrorCode = keyof typeof ERRORS;

export class ApiError extends HttpException {
  constructor(
    readonly code: ErrorCode,
    message: string = ERRORS[code].message,
  ) {
    super({ code, message }, ERRORS[code].status);
  }
}
