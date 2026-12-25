export interface GoogleMapOptions {
  apiKey: string;
  /** 外部への通信はすべてここを通る。テストでは代役に差し替える */
  fetch: typeof fetch;
  /** 1 回の通信を打ち切るまでの時間 */
  requestTimeoutMs: number;
  /** 解析全体を打ち切るまでの時間 */
  totalTimeoutMs: number;
}

/** NestJS で GoogleMapOptions を受け渡すための目印 */
export const GOOGLE_MAP_OPTIONS = Symbol('GOOGLE_MAP_OPTIONS');

export function googleMapOptionsFromEnv(): GoogleMapOptions {
  const apiKey = process.env['GOOGLE_MAPS_API_KEY'];
  if (!apiKey) throw new Error('GOOGLE_MAPS_API_KEY が設定されていません');
  return { apiKey, fetch: globalThis.fetch, requestTimeoutMs: 3_000, totalTimeoutMs: 10_000 };
}
