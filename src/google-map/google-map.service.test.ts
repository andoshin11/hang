import { beforeEach, describe, expect, it } from 'vitest';

import { disconnect, FakeGoogle, found, hang, json, redirectTo, sequence, status } from '../../test/fake-google.js';
import { GoogleMapService } from './google-map.service.js';

const SHORT = 'https://maps.app.goo.gl/AbCd123';
const FEATURE_ID = '0x60188b706264af7b:0x5836afbc4b21cb5d';
const PLACE_ID = 'ChIJe69kYnCLGGARXcshS7yvNlg';
const DATA = `data=!4m6!3m5!1s${FEATURE_ID}!8m2!3d35.6592!4d139.7243`;
/** 店名、位置、識別子がそろった URL */
const FULL = `https://www.google.com/maps/place/Foo/@35.6,139.7,17z/${DATA}`;

let google: FakeGoogle;
const resolve = (url: string, options = {}) => new GoogleMapService({ ...google.options, ...options }).resolve(url);
const failed = (failureReason: string) => ({ status: 'FAILED', failureReason });

beforeEach(() => {
  google = new FakeGoogle();
});

describe('候補の決め方', () => {
  const candidate = (googlePlaceId: string, confidence: number, source: string) => ({
    googlePlaceId,
    confidence,
    source,
  });

  it('URL の ID と検索 1 位が一致したら、その 1 件だけにする', async () => {
    google.addPlace(PLACE_ID);
    google.search = found(PLACE_ID, 'b', 'c');
    expect(await resolve(FULL)).toEqual({
      status: 'NEEDS_CONFIRMATION',
      candidates: [candidate(PLACE_ID, 0.95, 'BOTH')],
      cidOnly: false,
    });
  });

  it.each([
    ['2 位', ['a', PLACE_ID, 'c']],
    ['3 位', ['a', 'c', PLACE_ID]],
  ])('URL の ID が検索の %s にあれば、1 件目にして残りを続ける', async (_, ids) => {
    google.addPlace(PLACE_ID);
    google.search = found(...ids);
    expect(await resolve(FULL)).toMatchObject({
      candidates: [candidate(PLACE_ID, 0.8, 'BOTH'), candidate('a', 0.3, 'SEARCH'), candidate('c', 0.2, 'SEARCH')],
    });
  });

  it('URL の ID が検索結果になければ、1 件目にして検索結果を 2 件まで続ける', async () => {
    google.addPlace(PLACE_ID);
    google.search = found('a', 'b', 'c');
    expect(await resolve(FULL)).toMatchObject({
      candidates: [candidate(PLACE_ID, 0.7, 'URL_ID'), candidate('a', 0.3, 'SEARCH'), candidate('b', 0.2, 'SEARCH')],
    });
  });

  it('URL の ID がなければ、検索結果を順に並べる', async () => {
    google.search = found('a', 'b', 'c');
    expect(await resolve('https://www.google.com/maps/place/Foo')).toMatchObject({
      candidates: [candidate('a', 0.5, 'SEARCH'), candidate('b', 0.3, 'SEARCH'), candidate('c', 0.2, 'SEARCH')],
    });
  });

  it('どちらもなければ 0 件にし、失敗にはしない', async () => {
    expect(await resolve(FULL)).toEqual({ status: 'NEEDS_CONFIRMATION', candidates: [], cidOnly: false });
  });

  it('検索結果に同じ place ID が重なっていても、候補は重ならない', async () => {
    google.search = found('a', 'a', 'b');
    expect(await resolve('https://www.google.com/maps/place/Foo')).toMatchObject({
      candidates: [{ googlePlaceId: 'a' }, { googlePlaceId: 'b' }],
    });
  });

  it('照会の応答に入っている place ID を使う', async () => {
    google.lookups[PLACE_ID] = json({ id: 'moved' });
    google.search = found('moved');
    expect(await resolve(FULL)).toMatchObject({ candidates: [candidate('moved', 0.95, 'BOTH')] });
  });

  it('query_place_id を、計算した place ID より優先する', async () => {
    google.addPlace(PLACE_ID);
    google.addPlace('given');
    const url = `https://www.google.com/maps/search/?api=1&query_place_id=given&ftid=${FEATURE_ID}`;
    expect(await resolve(url)).toMatchObject({ candidates: [candidate('given', 0.7, 'URL_ID')] });

    // 存在しなければ、計算した place ID を使う
    delete google.lookups['given'];
    expect(await resolve(url)).toMatchObject({ candidates: [candidate(PLACE_ID, 0.7, 'URL_ID')] });
  });

  it.each(['https://maps.google.com/?cid=1', 'https://maps.google.com/maps?cid=1'])(
    'cid だけの URL は、通信せずに 0 件にする: %s',
    async (url) => {
      expect(await resolve(url)).toEqual({ status: 'NEEDS_CONFIRMATION', candidates: [], cidOnly: true });
      expect(google.requests).toEqual([]);
    },
  );
});

describe('Places API の呼び出し', () => {
  it('検索は ID だけを、店の位置の周りに限って取得する', async () => {
    await resolve(FULL);
    const [search] = google.searches;
    expect(search).toMatchObject({
      method: 'POST',
      body: { textQuery: 'Foo', pageSize: 3, languageCode: 'ja', regionCode: 'JP' },
      redirect: 'error',
    });
    expect(search!.url.href).toBe('https://places.googleapis.com/v1/places:searchText');
    expect(search!.headers.get('X-Goog-FieldMask')).toBe('places.id');
    expect(search!.headers.get('X-Goog-Api-Key')).toBe('test-api-key');

    const { low, high } = (search!.body as { locationRestriction: { rectangle: Record<string, Record<string, number>> } })
      .locationRestriction.rectangle;
    expect(low!['latitude']).toBeCloseTo(35.6574, 4);
    expect(low!['longitude']).toBeCloseTo(139.7221, 4);
    expect(high!['latitude']).toBeCloseTo(35.661, 4);
    expect(high!['longitude']).toBeCloseTo(139.7265, 4);
  });

  it.each(['place', 'search'])('位置が取れなければ、範囲を指定せずに検索する: /maps/%s/', async (kind) => {
    google.search = found('a');
    expect(await resolve(`https://www.google.com/maps/${kind}/Foo+Bar/@35.6,139.7,17z`)).toMatchObject({
      candidates: [{ googlePlaceId: 'a', confidence: 0.5, source: 'SEARCH' }],
    });
    expect(google.searches[0]!.body).toMatchObject({ textQuery: 'Foo Bar' });
    expect(google.searches[0]!.body).not.toHaveProperty('locationRestriction');
  });

  it('店名が取れなければ検索しない', async () => {
    google.addPlace(PLACE_ID);
    expect(await resolve(`https://www.google.com/maps/place//${DATA}`)).toMatchObject({
      candidates: [{ googlePlaceId: PLACE_ID, confidence: 0.7 }],
    });
    expect(google.searches).toEqual([]);
  });

  it('座標だけの URL は、通信せずに 0 件にする', async () => {
    expect(await resolve('https://maps.google.com/?q=35.6592,139.7243')).toEqual({
      status: 'NEEDS_CONFIRMATION',
      candidates: [],
      cidOnly: false,
    });
    expect(google.requests).toEqual([]);
  });

  it('place_id: の値は検索せず、place ID として照会する', async () => {
    google.addPlace(PLACE_ID);
    expect(await resolve(`https://www.google.com/maps/place/?q=place_id:${PLACE_ID}`)).toMatchObject({
      candidates: [{ googlePlaceId: PLACE_ID, confidence: 0.7, source: 'URL_ID' }],
    });
    expect(google.requests.map(({ url }) => url.pathname)).toEqual([`/v1/places/${PLACE_ID}`]);
  });

  it('照会は ID だけを取得する', async () => {
    await resolve(FULL);
    const lookup = google.requests.find(({ method }) => method === 'GET');
    expect(lookup!.url.href).toBe(`https://places.googleapis.com/v1/places/${PLACE_ID}`);
    expect(lookup!.headers.get('X-Goog-FieldMask')).toBe('id');
    expect(lookup!.redirect).toBe('error');
  });

  it.each(['..', '../places:searchText', 'a?b', 'a b'])('place ID として不正な値では通信しない: %s', async (id) => {
    await resolve(`https://www.google.com/maps/search/?api=1&query_place_id=${encodeURIComponent(id)}`);
    expect(google.requests).toEqual([]);
  });

  it('place ID として読めない値に返る 400 は、該当なしとして扱う', async () => {
    google.lookups['bad'] = json({ error: { status: 'INVALID_ARGUMENT' } }, 400);
    expect(await resolve('https://www.google.com/maps/search/?api=1&query_place_id=bad')).toMatchObject({
      status: 'NEEDS_CONFIRMATION',
      candidates: [],
    });
  });

  it('表示用の取得で求める項目を増やさない', async () => {
    google.displays['a'] = json({
      displayName: { text: '店名', languageCode: 'ja' },
      formattedAddress: '住所',
      googleMapsUri: 'https://maps.google.com/?cid=1',
    });
    expect(await new GoogleMapService(google.options).getPlace('a')).toEqual({
      name: '店名',
      address: '住所',
      googleMapsUri: 'https://maps.google.com/?cid=1',
    });
    expect(google.requests).toHaveLength(1);
    expect(google.requests[0]!.url.href).toBe('https://places.googleapis.com/v1/places/a?languageCode=ja&regionCode=JP');
    expect(google.requests[0]!.headers.get('X-Goog-FieldMask')).toBe('displayName,formattedAddress,googleMapsUri');
  });
});

describe('短縮 URL の展開', () => {
  beforeEach(() => {
    google.addPlace(PLACE_ID);
    google.search = found(PLACE_ID);
  });

  it('転送先を読み、Google Map のページは取得しない', async () => {
    google.shortLinks[SHORT] = redirectTo(FULL);
    expect(await resolve(`${SHORT}?g_st=ic`)).toMatchObject({ candidates: [{ googlePlaceId: PLACE_ID }] });
    expect(google.requests[0]).toMatchObject({ method: 'GET', redirect: 'manual' });
    expect(google.requests[0]!.headers.has('X-Goog-Api-Key')).toBe(false);
    expect(google.hosts).toEqual(['maps.app.goo.gl', 'places.googleapis.com', 'places.googleapis.com']);
  });

  it.each([
    'https://maps.google.com/maps?q=Foo',
    `https://maps.google.com/?q=Foo&ftid=${FEATURE_ID}`,
    'https://maps.google.co.jp/maps?q=Foo',
  ])('転送先として受け付ける: %s', async (url) => {
    google.shortLinks[SHORT] = redirectTo(url);
    expect(await resolve(SHORT)).toMatchObject({ candidates: [{ googlePlaceId: PLACE_ID }] });
    expect(google.searches[0]!.body).toMatchObject({ textQuery: 'Foo' });
  });

  it('cid だけの URL に展開されたら 0 件にする', async () => {
    google.shortLinks[SHORT] = redirectTo('https://maps.google.com/maps?cid=1');
    expect(await resolve(SHORT)).toEqual({ status: 'NEEDS_CONFIRMATION', candidates: [], cidOnly: true });
  });

  it('短縮 URL が続いても 3 回までは展開する', async () => {
    google.shortLinks['https://goo.gl/maps/a'] = redirectTo('https://maps.app.goo.gl/b');
    google.shortLinks['https://maps.app.goo.gl/b'] = redirectTo('/c');
    google.shortLinks['https://maps.app.goo.gl/c'] = redirectTo(FULL);
    expect(await resolve('http://goo.gl/maps/a')).toMatchObject({ candidates: [{ googlePlaceId: PLACE_ID }] });

    google.requests = [];
    google.shortLinks['https://maps.app.goo.gl/c'] = redirectTo('/a');
    expect(await resolve('https://goo.gl/maps/a')).toEqual(failed('SHORT_LINK_UNRESOLVED'));
    expect(google.requests).toHaveLength(3);
  });

  it.each([
    'https://example.com/maps/place/Foo',
    'http://169.254.169.254/latest/meta-data',
    'https://www.google.com.example.com/maps/place/Foo',
    'https://maps.google.co.jp.example.com/maps?q=Foo',
    'https://www.google.com:8443/maps/place/Foo',
    'https://user@maps.app.goo.gl/b',
    'https://goo.gl/b',
    'https://consent.google.com/m?continue=https://www.google.com/maps/place/Foo',
    'https://www.google.com/search?q=Foo',
    'https://x.com/a/status/1',
    'file:///etc/passwd',
  ])('許可していない転送先へは通信しない: %s', async (location) => {
    google.shortLinks[SHORT] = redirectTo(location);
    expect(await resolve(SHORT)).toEqual(failed('SHORT_LINK_UNRESOLVED'));
    expect(google.hosts).toEqual(['maps.app.goo.gl']);
  });

  it.each([
    [404, 'SHORT_LINK_NOT_FOUND', 1],
    [200, 'SHORT_LINK_UNRESOLVED', 1],
    [429, 'UPSTREAM_ERROR', 1],
    [503, 'UPSTREAM_ERROR', 2],
  ])('短縮 URL が %i を返したら %s', async (code, reason, count) => {
    google.shortLinks[SHORT] = status(code);
    expect(await resolve(SHORT)).toEqual(failed(reason));
    expect(google.requests).toHaveLength(count);
  });
});

describe('失敗と再試行', () => {
  const NAME_ONLY = 'https://www.google.com/maps/place/Foo';

  it.each([
    ['503', status(503)],
    ['時間切れ', hang],
    ['接続の失敗', disconnect],
  ])('%s は 1 回だけ再試行する', async (_, failure) => {
    google.search = sequence(failure, found('a'));
    expect(await resolve(NAME_ONLY)).toMatchObject({ candidates: [{ googlePlaceId: 'a' }] });

    google.requests = [];
    google.search = failure;
    expect(await resolve(NAME_ONLY)).toEqual(failed(failure === hang ? 'UPSTREAM_TIMEOUT' : 'UPSTREAM_ERROR'));
    expect(google.requests).toHaveLength(2);
  });

  it.each([
    ['PLACES_QUOTA_EXCEEDED', status(429)],
    ['PLACES_AUTH_ERROR', status(401)],
    ['PLACES_AUTH_ERROR', status(403)],
    ['PLACES_AUTH_ERROR', json({ error: { details: [{ reason: 'API_KEY_INVALID' }] } }, 400)],
    ['UPSTREAM_ERROR', status(400)],
  ])('%s は再試行しない', async (reason, reply) => {
    google.search = reply;
    expect(await resolve(NAME_ONLY)).toEqual(failed(reason));
    expect(google.requests).toHaveLength(1);
  });

  it('照会でも、無効な API キーは該当なしにしない', async () => {
    google.lookups['a'] = json({ error: { details: [{ reason: 'API_KEY_INVALID' }] } }, 400);
    const url = 'https://www.google.com/maps/search/?api=1&query_place_id=a';
    expect(await resolve(url)).toEqual(failed('PLACES_AUTH_ERROR'));
  });

  it('応答を JSON として読めなければ UPSTREAM_ERROR', async () => {
    google.search = () => new Response('<html>');
    expect(await resolve(NAME_ONLY)).toEqual(failed('UPSTREAM_ERROR'));
  });

  it('検索だけが失敗したら、照会の結果で候補を決める', async () => {
    google.search = status(429);
    google.addPlace(PLACE_ID);
    expect(await resolve(FULL)).toMatchObject({ candidates: [{ googlePlaceId: PLACE_ID, confidence: 0.7 }] });

    // 照会の候補が 0 件なら失敗にする
    delete google.lookups[PLACE_ID];
    expect(await resolve(FULL)).toEqual(failed('PLACES_QUOTA_EXCEEDED'));
  });

  it('照会だけが失敗したら、検索の結果で候補を決める', async () => {
    google.lookups[PLACE_ID] = hang;
    google.search = found('a');
    expect(await resolve(FULL)).toMatchObject({ candidates: [{ googlePlaceId: 'a', confidence: 0.5 }] });

    google.search = found();
    expect(await resolve(FULL)).toEqual(failed('UPSTREAM_TIMEOUT'));
  });

  it('1 回ごとの制限内でも、全体の時間を超えたら打ち切る', async () => {
    google.shortLinks[SHORT] = hang;
    const startedAt = performance.now();
    const options = { requestTimeoutMs: 10_000, totalTimeoutMs: 100 };
    expect(await resolve(SHORT, options)).toEqual(failed('UPSTREAM_TIMEOUT'));
    expect(performance.now() - startedAt).toBeLessThan(5_000);
    // 残り時間がないため、再試行もしない
    expect(google.requests).toHaveLength(1);
  });
});
