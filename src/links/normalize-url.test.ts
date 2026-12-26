import { describe, expect, it } from 'vitest';

import { normalizeUrl } from './normalize-url.js';

const PLACE = '%E3%83%86%E3%82%B9%E3%83%88%E9%A3%9F%E5%A0%82';

describe('Google Map', () => {
  it.each([
    // 地図の表示位置と、対象外のクエリ、# 以降を除く
    [
      `https://www.google.com/maps/place/${PLACE}/@35.6595,139.7005,17z/data=!3m1!4b1?entry=ttu&hl=ja#x`,
      `https://www.google.com/maps/place/${PLACE}/data=!3m1!4b1`,
    ],
    ['https://www.google.com/maps/place/テスト食堂/@-35.6,139,17z', `https://www.google.com/maps/place/${PLACE}`],
    ['https://www.google.com/maps/place//@35.6,139.7,17z/data=!4m2', 'https://www.google.com/maps/place/data=!4m2'],
    // @ で始まる店名は残す
    ['https://www.google.com/maps/place/@cafe/@35.6,139.7,17z', 'https://www.google.com/maps/place/@cafe'],
    ['http://GOOGLE.co.jp/maps/search/ramen/@35.6,139.7,17z', 'https://www.google.com/maps/search/ramen'],
    ['https://www.google.co.jp/maps/place/Foo', 'https://www.google.com/maps/place/Foo'],
    // クエリは名前順に並べる
    [
      'https://google.com/maps/search/?query_place_id=ChIJabc&utm_source=x&query=a+b&api=1',
      'https://www.google.com/maps/search/?api=1&query=a+b&query_place_id=ChIJabc',
    ],
    ['https://www.google.com/maps?q=a%20b&z=15', 'https://www.google.com/maps?q=a+b'],
    ['https://www.google.com/maps/?cid=123', 'https://www.google.com/maps?cid=123'],
    ['https://maps.google.com/?cid=123&hl=ja', 'https://www.google.com/maps?cid=123'],
    ['https://maps.google.com?q=foo', 'https://www.google.com/maps?q=foo'],
    ['https://maps.google.com/maps?q=foo&hl=ja', 'https://www.google.com/maps?q=foo'],
    ['http://maps.google.com/maps/?cid=123', 'https://www.google.com/maps?cid=123'],
    ['https://maps.google.co.jp/?cid=123&hl=ja', 'https://www.google.com/maps?cid=123'],
    ['http://maps.google.co.jp/maps/?cid=123', 'https://www.google.com/maps?cid=123'],
    [
      'https://maps.google.co.jp/maps?q=テスト食堂 東京都架空区1-2-3&output=embed',
      `https://www.google.com/maps?q=${PLACE}+%E6%9D%B1%E4%BA%AC%E9%83%BD%E6%9E%B6%E7%A9%BA%E5%8C%BA1-2-3`,
    ],
    // 識別子は残す
    ['https://maps.google.com/?q=foo&ftid=0x1:0x2&entry=gps', 'https://www.google.com/maps?ftid=0x1%3A0x2&q=foo'],
    // 短縮 URL は展開せず、大文字・小文字も変えない
    ['https://maps.app.goo.gl/AbCd123?g_st=ic', 'https://maps.app.goo.gl/AbCd123'],
    ['http://goo.gl/maps/AbCd123/', 'https://goo.gl/maps/AbCd123'],
  ])('%s', (url, normalizedUrl) => {
    expect(normalizeUrl(url)).toEqual({ provider: 'GOOGLE_MAP', originalUrl: url, normalizedUrl });
  });
});

describe('X', () => {
  it.each([
    'https://x.com/example/status/1234567890?s=20',
    'http://www.x.com/example/status/1234567890/',
    'https://mobile.x.com/example/status/1234567890#m',
    'https://twitter.com/Example_1/status/1234567890/photo/1',
    'https://www.twitter.com/i/status/1234567890',
    'https://MOBILE.twitter.com/i/web/status/1234567890',
  ])('%s', (url) => {
    expect(normalizeUrl(url)).toMatchObject({
      provider: 'X',
      normalizedUrl: 'https://x.com/i/status/1234567890',
    });
  });
});

describe('Instagram', () => {
  it.each([
    'https://www.instagram.com/p/AbC-_1/?igsh=xyz',
    'http://instagram.com/p/AbC-_1',
    'https://www.instagram.com/reel/AbC-_1/',
    'https://www.instagram.com/reels/AbC-_1/',
    'https://www.instagram.com/tv/AbC-_1/?igsh=xyz',
    'https://instagram.com/tv/AbC-_1',
    'https://www.instagram.com/some.user_1/p/AbC-_1/',
    // 予約語を含むだけのユーザー名とコードは受け付ける
    'https://www.instagram.com/share.user/p/AbC-_1/',
    'https://www.instagram.com/explorer/reel/AbC-_1/',
    'https://www.instagram.com/some.user_1/reel/AbC-_1/photo/1',
  ])('%s', (url) => {
    expect(normalizeUrl(url)).toMatchObject({
      provider: 'INSTAGRAM',
      normalizedUrl: 'https://www.instagram.com/p/AbC-_1/',
    });
  });

  it('コードの大文字・小文字を区別する', () => {
    expect(normalizeUrl('https://www.instagram.com/p/abc').normalizedUrl).not.toBe(
      normalizeUrl('https://www.instagram.com/p/ABC').normalizedUrl,
    );
  });
});

it('前後の空白を除く', () => {
  expect(normalizeUrl(' https://x.com/a/status/1\n').originalUrl).toBe('https://x.com/a/status/1');
});

describe('対応外の URL は UNSUPPORTED_URL', () => {
  it.each([
    'https://example.com/',
    'https://x.com.example.com/a/status/1',
    'https://example.com/?u=https://x.com/a/status/1',
    'https://notx.com/a/status/1',
    'https://x.com./a/status/1',
    'https://x.com/example',
    'https://x.com/example/status/abc',
    'https://x.com/example/status/123abc',
    'https://www.instagram.com/some.user/',
    'https://www.instagram.com/stories/user/123/',
    'https://www.instagram.com/reels/audio/123/',
    'https://www.instagram.com/reels/Audio/123/',
    'https://www.instagram.com/reels/p/abc/',
    'https://www.instagram.com/p/reel/abc/',
    'https://www.instagram.com/Reels/p/abc/',
    'https://www.instagram.com/stories/p/abc/',
    'https://www.instagram.com/explore/p/abc/',
    'https://www.instagram.com/Explore/reel/abc/',
    'https://www.instagram.com/accounts/p/abc/',
    'https://www.instagram.com/direct/p/abc/',
    'https://www.instagram.com/tv/',
    'https://www.instagram.com/share/abc/',
    'https://www.instagram.com/share/p/abc/',
    'https://www.instagram.com/share/reel/abc/',
    'https://www.instagram.com/Share/p/abc/',
    'https://www.instagram.com/SHARE/reel/abc/',
    'https://m.instagram.com/p/abc/',
    'https://www.google.com/search?q=ramen',
    'https://www.google.com/maps',
    'https://www.google.com/maps?q=',
    'https://www.google.com/maps/@35.6,139.7,15z',
    'https://www.google.com/maps/place/@35.6,139.7,15z',
    'https://www.google.com/maps/dir/a/b',
    'https://www.google.com/MAPS/place/Foo',
    'https://www.google.fr/maps/place/Foo',
    'https://maps.google.com/',
    'https://maps.google.com/maps',
    'https://maps.google.com/maps?ll=35.6,139.7',
    'https://maps.google.com/maps/place/Foo',
    'https://maps.google.com/foo?q=foo',
    'https://maps.google.co.jp/',
    'https://maps.google.co.jp/maps?ll=35.6,139.7',
    'https://maps.google.co.jp/maps/place/Foo',
    'https://maps.google.co.jp.example.com/maps?q=foo',
    'https://notmaps.google.co.jp/maps?q=foo',
    'https://maps.app.goo.gl/',
    'https://maps.app.goo.gl/a/b',
    'https://goo.gl/abc',
  ])('%s', (url) => {
    expect(() => normalizeUrl(url)).toThrow(expect.objectContaining({ code: 'UNSUPPORTED_URL' }));
  });
});

describe('不正な URL は INVALID_URL', () => {
  it.each([
    '',
    'foo',
    'x.com/a/status/1',
    'https://',
    'ftp://x.com/a/status/1',
    'javascript:alert(1)',
    'https://user:pass@x.com/a/status/1',
    'https://@x.com/a/status/1',
    'https://x.com:8443/a/status/1',
    // 既定のポート番号でも、書かれていれば弾く
    'https://x.com:443/a/status/1',
    'http://x.com:80/a/status/1',
    'https:\\\\x.com:443/a/status/1',
    'https://x.com/a/sta\ntus/1',
    `https://x.com/a/status/1?${'a'.repeat(2048)}`,
    // 2,048 文字以内でも、パーセントエンコードすると超える
    `https://www.google.com/maps/place/${'店'.repeat(1000)}`,
  ])('%s', (url) => {
    expect(() => normalizeUrl(url)).toThrow(expect.objectContaining({ code: 'INVALID_URL' }));
  });

  it('2,048 文字ちょうどは受け付ける', () => {
    const url = 'https://x.com/a/status/1?'.padEnd(2048, 'a');
    expect(normalizeUrl(url).provider).toBe('X');
    expect(() => normalizeUrl(`${url}a`)).toThrow();
  });
});
