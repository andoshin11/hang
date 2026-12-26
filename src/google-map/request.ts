import { FinalFailure, request as sendRequest, UpstreamFailure } from '../request.js';

export type FailureReason =
  | 'SHORT_LINK_NOT_FOUND'
  | 'SHORT_LINK_UNRESOLVED'
  | 'UPSTREAM_TIMEOUT'
  | 'UPSTREAM_ERROR'
  | 'PLACES_QUOTA_EXCEEDED'
  | 'PLACES_AUTH_ERROR';

/**
 * 通信などの問題で、処理を終えられなかったことを表す。
 * 元のエラーには URL や応答の本文が含まれうるため、理由だけを持たせ、`cause` にも入れない
 */
export class GoogleMapFailure extends FinalFailure {
  constructor(readonly reason: FailureReason) {
    super(reason);
  }
}

/** 共通の通信処理を呼び、通信の失敗も GoogleMapFailure で投げる */
export async function request<T>(...args: Parameters<typeof sendRequest<T>>): Promise<T> {
  try {
    return await sendRequest(...args);
  } catch (error) {
    throw error instanceof UpstreamFailure ? new GoogleMapFailure(error.reason) : error;
  }
}
