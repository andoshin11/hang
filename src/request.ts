export interface RequestOptions {
  /** 外部への通信はすべてここを通る。テストでは代役に差し替える */
  fetch: typeof fetch;
  /** 1 回の通信を打ち切るまでの時間 */
  requestTimeoutMs: number;
  /** 再試行を含む処理全体を打ち切るまでの時間 */
  totalTimeoutMs: number;
}

export function defaultRequestOptions(): RequestOptions {
  return { fetch: globalThis.fetch, requestTimeoutMs: 3_000, totalTimeoutMs: 10_000 };
}

/** 再試行しても変わらない失敗。`request` の `read` が投げると、そのまま呼び出し元に届く */
export class FinalFailure extends Error {}

/**
 * 時間切れ、接続の失敗、5xx で、応答を読み取れなかったことを表す。
 * 元のエラーには URL や応答の本文が含まれうるため、`cause` にも入れない
 */
export class UpstreamFailure extends FinalFailure {
  constructor(
    readonly reason: 'UPSTREAM_TIMEOUT' | 'UPSTREAM_ERROR',
    /** 最後の応答が 5xx だったときの HTTP ステータス */
    readonly httpStatus?: number,
  ) {
    super(reason);
  }
}

const MAX_ATTEMPTS = 2;

/** `performance.now()` で表した、処理全体の締め切り */
export function deadlineOf({ totalTimeoutMs }: RequestOptions): number {
  return performance.now() + totalTimeoutMs;
}

/**
 * 応答を `read` で読み取って返す。5xx、時間切れ、接続の失敗は 1 回だけ再試行し、
 * それでも読み取れなければ UpstreamFailure を投げる
 */
export async function request<T>(
  options: RequestOptions,
  deadline: number,
  url: string,
  init: RequestInit,
  read: (response: Response) => T | Promise<T>,
): Promise<T> {
  let failure = new UpstreamFailure('UPSTREAM_TIMEOUT');
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const remaining = deadline - performance.now();
    if (remaining <= 0) throw new UpstreamFailure('UPSTREAM_TIMEOUT');

    // 締め切りに合わせたタイマーは、`performance.now()` で見た締め切りより少し早く動くことがある。
    // そのため残り時間を測り直さず、このタイマーで時間切れになったら再試行しない
    const untilDeadline = remaining <= options.requestTimeoutMs;
    const signal = AbortSignal.timeout(Math.ceil(Math.min(options.requestTimeoutMs, remaining)));
    try {
      const response = await options.fetch(url, { ...init, signal });
      if (response.status < 500) return await read(response);
      await response.body?.cancel();
      failure = new UpstreamFailure('UPSTREAM_ERROR', response.status);
    } catch (error) {
      if (error instanceof FinalFailure) throw error;
      if (signal.aborted && untilDeadline) throw new UpstreamFailure('UPSTREAM_TIMEOUT');
      failure = new UpstreamFailure(signal.aborted ? 'UPSTREAM_TIMEOUT' : 'UPSTREAM_ERROR');
    }
  }
  throw failure;
}
