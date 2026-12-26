import type { GoogleMapOptions } from './options.js';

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
export class GoogleMapFailure extends Error {
  constructor(readonly reason: FailureReason) {
    super(reason);
  }
}

const MAX_ATTEMPTS = 2;

/** `performance.now()` で表した、処理全体の締め切り */
export function deadlineOf({ totalTimeoutMs }: GoogleMapOptions): number {
  return performance.now() + totalTimeoutMs;
}

/**
 * 応答を `read` で読み取って返す。5xx、時間切れ、接続の失敗は 1 回だけ再試行する。
 * `read` が投げた GoogleMapFailure は、再試行しても変わらない失敗としてそのまま投げる
 */
export async function request<T>(
  options: GoogleMapOptions,
  deadline: number,
  url: string,
  init: RequestInit,
  read: (response: Response) => T | Promise<T>,
): Promise<T> {
  let reason: FailureReason = 'UPSTREAM_TIMEOUT';
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const remaining = deadline - performance.now();
    if (remaining <= 0) throw new GoogleMapFailure('UPSTREAM_TIMEOUT');

    // 締め切りに合わせたタイマーは、`performance.now()` で見た締め切りより少し早く動くことがある。
    // そのため残り時間を測り直さず、このタイマーで時間切れになったら再試行しない
    const untilDeadline = remaining <= options.requestTimeoutMs;
    const signal = AbortSignal.timeout(Math.ceil(Math.min(options.requestTimeoutMs, remaining)));
    try {
      const response = await options.fetch(url, { ...init, signal });
      if (response.status < 500) return await read(response);
      await response.body?.cancel();
      reason = 'UPSTREAM_ERROR';
    } catch (error) {
      if (error instanceof GoogleMapFailure) throw error;
      if (signal.aborted && untilDeadline) throw new GoogleMapFailure('UPSTREAM_TIMEOUT');
      reason = signal.aborted ? 'UPSTREAM_TIMEOUT' : 'UPSTREAM_ERROR';
    }
  }
  throw new GoogleMapFailure(reason);
}
