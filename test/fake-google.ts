import type { GoogleMapOptions } from '../src/google-map/options.js';

type Reply = (signal: AbortSignal) => Response | Promise<Response>;

export interface RecordedRequest {
  method: string;
  url: URL;
  headers: Headers;
  body: unknown;
  redirect: RequestInit['redirect'];
}

export const json = (body: unknown, status = 200): Reply => () => Response.json(body, { status });
export const status = (code: number): Reply => () => new Response('error', { status: code });
export const redirectTo = (location: string): Reply => () =>
  new Response('<html>', { status: 302, headers: { Location: location } });
export const found = (...ids: string[]): Reply => json(ids.length > 0 ? { places: ids.map((id) => ({ id })) } : {});

/** 応答せず、打ち切られるまで待つ */
export const hang: Reply = (signal) =>
  new Promise((_, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason as Error));
  });

export const disconnect: Reply = () => Promise.reject(new TypeError('fetch failed'));

/** 呼ばれるたびに次の応答を返す */
export function sequence(...replies: Reply[]): Reply {
  return (signal) => {
    const reply = replies.shift();
    if (!reply) throw new Error('用意した回数を超えて呼ばれました');
    return reply(signal);
  };
}

/** 外部との通信の代役。用意していない宛先への通信は記録したうえで失敗させる */
export class FakeGoogle {
  requests: RecordedRequest[] = [];
  /** 短縮 URL ごとの応答。なければ 404 */
  shortLinks: Record<string, Reply> = {};
  search: Reply = found();
  /** place ID ごとの照会（`id` だけの取得）の応答。なければ 404 */
  lookups: Record<string, Reply> = {};
  /** place ID ごとの表示用の取得の応答。なければ 404 */
  displays: Record<string, Reply> = {};

  readonly options: GoogleMapOptions = {
    apiKey: 'test-api-key',
    fetch: (input, init) => this.handle(new Request(input, init), init),
    requestTimeoutMs: 100,
    totalTimeoutMs: 1_000,
  };

  reset(): void {
    this.requests = [];
    this.shortLinks = {};
    this.search = found();
    this.lookups = {};
    this.displays = {};
  }

  addPlace(id: string): void {
    this.lookups[id] = json({ id });
  }

  /** 通信した宛先の一覧 */
  get hosts(): string[] {
    return this.requests.map(({ url }) => url.host);
  }

  get searches(): RecordedRequest[] {
    return this.requests.filter(({ url }) => url.pathname === '/v1/places:searchText');
  }

  private async handle(request: Request, init: RequestInit | undefined): Promise<Response> {
    const url = new URL(request.url);
    const body: unknown = request.method === 'POST' ? await request.json() : undefined;
    this.requests.push({ method: request.method, url, headers: request.headers, body, redirect: init?.redirect });
    return this.replyTo(url, request.headers.get('X-Goog-FieldMask'))(init!.signal!);
  }

  private replyTo(url: URL, fieldMask: string | null): Reply {
    if (['maps.app.goo.gl', 'goo.gl'].includes(url.host)) return this.shortLinks[url.href] ?? status(404);
    if (url.host !== 'places.googleapis.com') return disconnect;
    if (url.pathname === '/v1/places:searchText') return this.search;
    const id = url.pathname.replace('/v1/places/', '');
    return (fieldMask === 'id' ? this.lookups[id] : this.displays[id]) ?? status(404);
  }
}
