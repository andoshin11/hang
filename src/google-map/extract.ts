import { isMapViewport, pathSegments } from '../links/normalize-url.js';
import { type FeatureId, parseFeatureId } from './place-id.js';

export interface Location {
  latitude: number;
  longitude: number;
}

/** Google Map の URL から読み取れる情報。Google 由来の値を含むため、DB にもログにも残さない */
export interface PlaceHints {
  name?: string | undefined;
  location?: Location | undefined;
  featureId?: FeatureId | undefined;
  placeId?: string | undefined;
  /** 店舗を指す情報が `cid` しかない。自動では特定できない */
  cidOnly: boolean;
}

/** 店名の代わりに place ID を指定する `place_id:ChIJ...` */
const PLACE_ID_TERM = /^place_id:\s*(.*)$/i;

/** `35.6592,139.7243` か `loc:35.6592,139.7243` */
const DECIMAL_COORDINATES = /^(?:loc:)?\s*([-+]?\d+(?:\.\d+)?)\s*,\s*([-+]?\d+(?:\.\d+)?)$/i;
/** `35°39'33.1"N 139°43'27.5"E`。地図に立てたピンの URL では、店名の場所に入る */
const DMS_COORDINATES =
  /^\d+(?:\.\d+)?°(?:\d+(?:\.\d+)?['′](?:\d+(?:\.\d+)?["″])?)?\s*[NS][\s,]+\d+(?:\.\d+)?°(?:\d+(?:\.\d+)?['′](?:\d+(?:\.\d+)?["″])?)?\s*[EW]$/i;

export function extractPlaceHints(input: string): PlaceHints {
  const url = new URL(input);
  const segments = pathSegments(url).map(decode);
  const path = segments.join('/');
  const param = (key: string) => url.searchParams.get(key)?.trim() || undefined;

  // 店名が入る場所。優先する順に並べる
  const terms = [termInPath(url), param('query'), param('q')].filter((term) => term !== undefined);
  const name = terms.find((term) => !PLACE_ID_TERM.test(term) && !isCoordinates(term));
  const featureId = parseFeatureId(/!1s(0x[0-9a-f]+:0x[0-9a-f]+)/i.exec(path)?.[1] ?? param('ftid') ?? '');
  const placeId = param('query_place_id') ?? terms.map((term) => PLACE_ID_TERM.exec(term)?.[1]).find(Boolean);
  return {
    name,
    location: parseLocation(path),
    featureId,
    placeId,
    cidOnly: param('cid') !== undefined && !name && !featureId && !placeId,
  };
}

/** `/maps/place/` か `/maps/search/` の次の部分。店名がなく、地図の表示位置や `data=` が続く URL もある */
function termInPath(url: URL): string | undefined {
  const [root, kind, segment] = pathSegments(url);
  if (root !== 'maps' || (kind !== 'place' && kind !== 'search') || segment === undefined) return undefined;
  if (isMapViewport(segment) || segment.startsWith('data=')) return undefined;
  return decode(segment.replaceAll('+', ' ')).trim() || undefined;
}

/** 座標で検索すると、その場所とは無関係な店が返りうるため、店名とみなさない */
function isCoordinates(term: string): boolean {
  if (DMS_COORDINATES.test(term)) return true;
  const match = DECIMAL_COORDINATES.exec(term);
  return match !== null && isOnEarth({ latitude: Number(match[1]), longitude: Number(match[2]) });
}

function isOnEarth({ latitude, longitude }: Location): boolean {
  return Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180;
}

/** 店の位置。`@緯度,経度` は地図の表示中心で、店の位置とは異なるため使わない */
function parseLocation(path: string): Location | undefined {
  const match = /!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/.exec(path);
  if (!match) return undefined;
  const location = { latitude: Number(match[1]), longitude: Number(match[2]) };
  return isOnEarth(location) ? location : undefined;
}

function decode(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    // `%` の後が 16 進数でないなど、エンコードとして読めない
    return segment;
  }
}
