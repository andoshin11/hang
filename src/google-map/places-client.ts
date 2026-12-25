import type { Location } from './extract.js';
import type { GoogleMapOptions } from './options.js';
import { GoogleMapFailure, request } from './request.js';

const BASE_URL = 'https://places.googleapis.com/v1';

// 項目を足すと料金の区分が上がることがある
const SEARCH_FIELDS = 'places.id';
const LOOKUP_FIELDS = 'id';
const DISPLAY_FIELDS = 'displayName,formattedAddress,googleMapsUri';

const PAGE_SIZE = 3;
const LANGUAGE_CODE = 'ja';
const REGION_CODE = 'JP';

/** 検索する範囲。店の位置から東西南北に約 200 m */
const SEARCH_RADIUS_METERS = 200;
const METERS_PER_DEGREE = 111_320;

/** 表示用の店舗情報。Google 由来の値なので、DB にもログにも残さない */
export interface Place {
  name: string;
  address: string;
  googleMapsUri: string;
}

export class PlacesClient {
  constructor(private readonly options: GoogleMapOptions) {}

  /** 店名で検索し、place ID を順位どおりに返す */
  async search(name: string, location: Location | undefined, deadline: number): Promise<string[]> {
    const body = {
      textQuery: name,
      pageSize: PAGE_SIZE,
      languageCode: LANGUAGE_CODE,
      regionCode: REGION_CODE,
      ...(location && { locationRestriction: { rectangle: rectangleAround(location) } }),
    };
    const init = {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    };
    const response = await this.call('/places:searchText', SEARCH_FIELDS, init, deadline);
    // 0 件のときは places がない
    const places = (response?.['places'] ?? []) as { id: string }[];
    return places.map(({ id }) => id);
  }

  /** place ID を照会し、応答に入っている place ID を返す。存在しなければ undefined を返す */
  async lookUp(placeId: string, deadline: number): Promise<string | undefined> {
    const response = await this.getPlace(placeId, LOOKUP_FIELDS, '', deadline);
    return response?.['id'] as string | undefined;
  }

  /** 表示用の店名・住所を取得する。月 5,000 回を超えると課金される */
  async getDisplay(placeId: string, deadline: number): Promise<Place | undefined> {
    const query = `?languageCode=${LANGUAGE_CODE}&regionCode=${REGION_CODE}`;
    const response = await this.getPlace(placeId, DISPLAY_FIELDS, query, deadline);
    const name = (response?.['displayName'] as { text?: string } | undefined)?.text;
    if (!response || !name) return undefined;
    // 値が空の項目は、応答に含まれない
    return {
      name,
      address: (response['formattedAddress'] as string | undefined) ?? '',
      googleMapsUri: (response['googleMapsUri'] as string | undefined) ?? '',
    };
  }

  private async getPlace(placeId: string, fields: string, query: string, deadline: number) {
    // place ID はユーザーが送った URL にも入っている。`..` などで別の API を呼ばせない
    if (!/^[\w-]+$/.test(placeId)) return undefined;
    return this.call(`/places/${placeId}${query}`, fields, {}, deadline);
  }

  /** 応答の本文を返す。対象の place ID がなければ undefined を返す */
  private call(path: string, fields: string, init: RequestInit, deadline: number) {
    const headers = { ...init.headers, 'X-Goog-Api-Key': this.options.apiKey, 'X-Goog-FieldMask': fields };
    // API キーを別のホストへ送らないように、転送には従わない
    const safeInit: RequestInit = { ...init, headers, redirect: 'error' };
    return request(this.options, deadline, `${BASE_URL}${path}`, safeInit, async (response) => {
      if (response.ok) return (await response.json()) as Record<string, unknown>;

      const body = await response.text();
      if (response.status === 429) throw new GoogleMapFailure('PLACES_QUOTA_EXCEEDED');
      // 無効な API キーには 401 や 403 ではなく 400 が返る
      if ([401, 403].includes(response.status) || body.includes('API_KEY_INVALID')) {
        throw new GoogleMapFailure('PLACES_AUTH_ERROR');
      }
      // 照会では、存在しない place ID に 404、place ID として読めない値に 400 が返る
      if (init.method !== 'POST' && [400, 404].includes(response.status)) return undefined;
      throw new GoogleMapFailure('UPSTREAM_ERROR');
    });
  }
}

function rectangleAround({ latitude, longitude }: Location) {
  const latitudeDelta = SEARCH_RADIUS_METERS / METERS_PER_DEGREE;
  // 極の近くでも 0 で割らないようにする
  const longitudeDelta = latitudeDelta / Math.max(Math.cos((latitude * Math.PI) / 180), 0.01);
  return {
    low: {
      latitude: Math.max(latitude - latitudeDelta, -90),
      longitude: Math.max(longitude - longitudeDelta, -180),
    },
    high: {
      latitude: Math.min(latitude + latitudeDelta, 90),
      longitude: Math.min(longitude + longitudeDelta, 180),
    },
  };
}
