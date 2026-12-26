import { afterEach, describe, expect, it, vi } from 'vitest';

import { GoogleMapFailure, request } from './request.js';

const options = (requestTimeoutMs: number) => ({
  apiKey: 'test',
  fetch: vi.fn<typeof fetch>(),
  requestTimeoutMs,
  totalTimeoutMs: 0,
});

/** 打ち切られるまで応答しない通信。打ち切られた時点で、時計を `nowAtAbort` に進める */
function hangUntilAbort(clock: { now: number }, nowAtAbort: number): typeof fetch {
  return (_url, init) =>
    new Promise((_, reject) => {
      const signal = init?.signal as AbortSignal;
      signal.addEventListener('abort', () => {
        clock.now = nowAtAbort;
        reject(signal.reason as Error);
      });
    });
}

async function failureOf(promise: Promise<unknown>) {
  const error: unknown = await promise.catch((e: unknown) => e);
  expect(error).toBeInstanceOf(GoogleMapFailure);
  return (error as GoogleMapFailure).reason;
}

describe('時間切れの再試行', () => {
  const clock = { now: 0 };

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('締め切りに合わせたタイマーが締め切りより少し早く動いても、再試行しない', async () => {
    clock.now = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => clock.now);
    const opts = options(10_000);
    // タイマーは 20 ms 後に動くが、時計は締め切りの 0.5 ms 前までしか進んでいない
    opts.fetch.mockImplementation(hangUntilAbort(clock, 19.5));

    expect(await failureOf(request(opts, 20, 'https://example.test', {}, () => 'ok'))).toBe('UPSTREAM_TIMEOUT');
    expect(opts.fetch).toHaveBeenCalledTimes(1);
  });

  it('1 回ごとの制限による時間切れは、1 回だけ再試行する', async () => {
    clock.now = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => clock.now);
    const opts = options(10);
    opts.fetch.mockImplementation(hangUntilAbort(clock, 10));

    expect(await failureOf(request(opts, 10_000, 'https://example.test', {}, () => 'ok'))).toBe('UPSTREAM_TIMEOUT');
    expect(opts.fetch).toHaveBeenCalledTimes(2);
  });
});
