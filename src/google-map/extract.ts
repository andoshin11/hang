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

export function extractPlaceHints(input: string): PlaceHints {
  const url = new URL(input);
  const segments = pathSegments(url).map(decode);
  const path = segments.join('/');
  const param = (key: string) => url.searchParams.get(key)?.trim() || undefined;

  const name = nameInPath(url) ?? param('query') ?? param('q');
  const featureId = parseFeatureId(/!1s(0x[0-9a-f]+:0x[0-9a-f]+)/i.exec(path)?.[1] ?? param('ftid') ?? '');
  const placeId = param('query_place_id');
  return {
    name,
    location: parseLocation(path),
    featureId,
    placeId,
    cidOnly: param('cid') !== undefined && !name && !featureId && !placeId,
  };
}

/** `/maps/place/` か `/maps/search/` の次の部分。店名がなく、地図の表示位置や `data=` が続く URL もある */
function nameInPath(url: URL): string | undefined {
  const [root, kind, segment] = pathSegments(url);
  if (root !== 'maps' || (kind !== 'place' && kind !== 'search') || segment === undefined) return undefined;
  if (isMapViewport(segment) || segment.startsWith('data=')) return undefined;
  return decode(segment.replaceAll('+', ' ')).trim() || undefined;
}

/** 店の位置。`@緯度,経度` は地図の表示中心で、店の位置とは異なるため使わない */
function parseLocation(path: string): Location | undefined {
  const match = /!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/.exec(path);
  if (!match) return undefined;
  const location = { latitude: Number(match[1]), longitude: Number(match[2]) };
  return Math.abs(location.latitude) <= 90 && Math.abs(location.longitude) <= 180 ? location : undefined;
}

function decode(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    // `%` の後が 16 進数でないなど、エンコードとして読めない
    return segment;
  }
}
