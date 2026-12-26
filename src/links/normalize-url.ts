import { ApiError } from '../errors.js';

const MAX_URL_LENGTH = 2048;

export type LinkProvider = 'GOOGLE_MAP' | 'X' | 'INSTAGRAM';

export interface NormalizedLink {
  provider: LinkProvider;
  originalUrl: string;
  normalizedUrl: string;
}

const GOOGLE_HOSTS = new Set(['www.google.com', 'google.com', 'www.google.co.jp', 'google.co.jp']);
const GOOGLE_MAPS_HOSTS = new Set(['maps.google.com', 'maps.google.co.jp']);
const X_HOSTS = new Set(['x.com', 'twitter.com'].flatMap((h) => [h, `www.${h}`, `mobile.${h}`]));
const INSTAGRAM_HOSTS = new Set(['www.instagram.com', 'instagram.com']);
/** Instagram が画面のパスに使う語。ユーザー名や投稿のコードとはみなさない */
const INSTAGRAM_RESERVED = new Set([
  'accounts',
  'audio',
  'direct',
  'explore',
  'p',
  'reel',
  'reels',
  'share',
  'stories',
  'tv',
]);

/** 残すクエリ。normalizedUrl に付ける順（名前順）に並べている */
const GOOGLE_QUERY_KEYS = ['api', 'cid', 'ftid', 'q', 'query', 'query_place_id'];

/** URL のサービスを判別し、同じ投稿・店舗の URL が同じ文字列になるようにそろえる */
export function normalizeUrl(input: string): NormalizedLink {
  const originalUrl = input.trim();
  const url = parseHttpUrl(originalUrl);

  const link = normalizeGoogleMap(url) ?? normalizeShortGoogleMap(url) ?? normalizeX(url) ?? normalizeInstagram(url);
  if (!link) throw new ApiError('UNSUPPORTED_URL');

  // 日本語などはパーセントエンコードで長くなる。長すぎる値は一意制約のインデックスに入らない
  if (link.normalizedUrl.length > MAX_URL_LENGTH) throw new ApiError('INVALID_URL', 'URL が長すぎます');
  return { ...link, originalUrl };
}

function parseHttpUrl(input: string): URL {
  if (input.length > MAX_URL_LENGTH) throw new ApiError('INVALID_URL', 'URL が長すぎます');

  // URL クラスは、途中の改行やタブ、既定のポート番号（:443 など）、空のユーザー情報を黙って取り除く。
  // 気付けるように、取り除かれる前の文字列で確かめる
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(input)) throw new ApiError('INVALID_URL');
  const authority = /^https?:[/\\]*([^/\\?#]*)/i.exec(input)?.[1];
  if (authority === undefined || !URL.canParse(input)) throw new ApiError('INVALID_URL');
  if (authority.includes('@') || /:\d*$/.test(authority)) {
    throw new ApiError('INVALID_URL', 'ユーザー情報やポート番号を含む URL は登録できません');
  }
  return new URL(input);
}

type Match = Omit<NormalizedLink, 'originalUrl'> | undefined;

function normalizeGoogleMap(url: URL): Match {
  const query = new URLSearchParams(
    GOOGLE_QUERY_KEYS.flatMap((key) => url.searchParams.getAll(key).map((value): [string, string] => [key, value])),
  );
  const has = (...keys: string[]) => keys.some((key) => query.get(key));

  let path: string | undefined;
  if (GOOGLE_MAPS_HOSTS.has(url.hostname)) {
    if (/^\/(maps\/?)?$/.test(url.pathname) && has('q', 'cid')) path = '/maps';
  } else if (GOOGLE_HOSTS.has(url.hostname)) {
    const [root, kind, ...rest] = pathSegments(url);
    if (root === 'maps' && kind === undefined) {
      if (has('q', 'cid')) path = '/maps';
    } else if (root === 'maps' && (kind === 'place' || kind === 'search')) {
      const target = rest.filter((segment) => !isMapViewport(segment));
      // /maps/search/?api=1&query=... のように、対象をクエリだけで指す形もある
      if (target.length > 0 || has('q', 'cid', 'query', 'query_place_id')) {
        path = `/maps/${kind}/${target.join('/')}`;
      }
    }
  }
  if (path === undefined) return undefined;

  const search = query.size > 0 ? `?${query.toString()}` : '';
  return { provider: 'GOOGLE_MAP', normalizedUrl: `https://www.google.com${path}${search}` };
}

/** 地図の表示位置を表す `@緯度,経度,縮尺`。店名が @ で始まる場合と区別するため、数値まで見る */
export function isMapViewport(segment: string): boolean {
  return /^(@|%40)-?\d+(\.\d+)?,-?\d+(\.\d+)?(,|$)/.test(segment);
}

/** 展開が必要な短縮 URL なら、そろえた URL を返す */
export function normalizeShortGoogleMap(url: URL): Match {
  const segments = pathSegments(url);
  let base: string;
  if (url.hostname === 'maps.app.goo.gl') {
    base = 'https://maps.app.goo.gl';
  } else if (url.hostname === 'goo.gl' && segments.shift() === 'maps') {
    base = 'https://goo.gl/maps';
  } else {
    return undefined;
  }
  const [code, ...rest] = segments;
  if (!isCode(code) || rest.length > 0) return undefined;
  return { provider: 'GOOGLE_MAP', normalizedUrl: `${base}/${code}` };
}

function normalizeX(url: URL): Match {
  if (!X_HOSTS.has(url.hostname)) return undefined;
  const id = /^\/(?:i\/web|\w+)\/status\/(\d+)(?:\/|$)/.exec(url.pathname)?.[1];
  return id === undefined ? undefined : { provider: 'X', normalizedUrl: `https://x.com/i/status/${id}` };
}

function normalizeInstagram(url: URL): Match {
  if (!INSTAGRAM_HOSTS.has(url.hostname)) return undefined;
  const match =
    /^\/(?:p|reels?|tv)\/([\w-]+)(?:\/|$)/.exec(url.pathname) ??
    /^\/([\w.]+)\/(?:p|reel)\/([\w-]+)(?:\/|$)/.exec(url.pathname);
  // ユーザー名（あるときだけ）と、投稿のコード
  const names = match?.slice(1) ?? [];
  const code = names.at(-1);
  // /share/p/{code} の {code} は投稿のコードではなく、/reels/audio/{id} は音源のページ
  if (code === undefined || names.some((name) => INSTAGRAM_RESERVED.has(name.toLowerCase()))) return undefined;
  return { provider: 'INSTAGRAM', normalizedUrl: `https://www.instagram.com/p/${code}/` };
}

export function pathSegments(url: URL): string[] {
  return url.pathname.split('/').filter((segment) => segment !== '');
}

function isCode(segment: string | undefined): segment is string {
  return segment !== undefined && /^[\w-]+$/.test(segment);
}
