import { normalizeShortGoogleMap, normalizeUrl } from '../links/normalize-url.js';
import type { GoogleMapOptions } from './options.js';
import { GoogleMapFailure, request } from './request.js';

const MAX_REDIRECTS = 3;

/**
 * 短縮 URL を Google Map の URL に展開する。短縮 URL でなければ、そのまま返す。
 * 通信するのは短縮 URL のホストだけで、転送先のページは取得しない。
 * 戻り値は店名と位置を含むため、DB にもログにも残さない
 */
export async function expandShortLink(options: GoogleMapOptions, deadline: number, input: string): Promise<string> {
  let url = input;
  for (let redirects = 0; ; redirects++) {
    const shortUrl = normalizeShortGoogleMap(new URL(url))?.normalizedUrl;
    if (shortUrl === undefined) return url;
    if (redirects === MAX_REDIRECTS) throw new GoogleMapFailure('SHORT_LINK_UNRESOLVED');
    url = await request(options, deadline, shortUrl, { redirect: 'manual' }, async (response) => {
      await response.body?.cancel();
      return readLocation(response, shortUrl);
    });
  }
}

function readLocation(response: Response, base: string): string {
  if (response.status === 404) throw new GoogleMapFailure('SHORT_LINK_NOT_FOUND');
  if (response.status >= 400) throw new GoogleMapFailure('UPSTREAM_ERROR');

  const location = response.headers.get('Location');
  if (location === null || !URL.canParse(location, base)) throw new GoogleMapFailure('SHORT_LINK_UNRESOLVED');
  // ポート番号などの検査を通すため、絶対 URL は元の文字列のまま渡す
  const target = URL.canParse(location) ? location : new URL(location, base).href;
  if (!isGoogleMapUrl(target)) throw new GoogleMapFailure('SHORT_LINK_UNRESOLVED');
  return target;
}

function isGoogleMapUrl(url: string): boolean {
  try {
    return normalizeUrl(url).provider === 'GOOGLE_MAP';
  } catch {
    return false;
  }
}
