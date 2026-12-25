import { describe, expect, it } from 'vitest';

import { extractPlaceHints } from './extract.js';

const PLACE = '%E3%83%86%E3%82%B9%E3%83%88%E9%A3%9F%E5%A0%82';
const FEATURE_ID = { a: 0x60188b706264af7bn, b: 0x5836afbc4b21cb5dn };

it('店名、店の位置、識別子を取り出す。地図の表示中心は使わない', () => {
  const url = `https://www.google.com/maps/place/${PLACE}+A%2BB/@1.5,2.5,17z/data=!4m6!3m5!1s0x60188b706264af7b:0x5836afbc4b21cb5d!8m2!3d35.6592!4d-139.7243!16s?entry=tts`;
  expect(extractPlaceHints(url)).toEqual({
    name: 'テスト食堂 A+B',
    location: { latitude: 35.6592, longitude: -139.7243 },
    featureId: FEATURE_ID,
    placeId: undefined,
    cidOnly: false,
  });
});

describe('店名', () => {
  it.each([
    ['https://www.google.com/maps/place/A/?q=B&query=C', 'A'],
    ['https://www.google.com/maps/place/@cafe/@35.6,139.7,17z', '@cafe'],
    ['https://www.google.com/maps/place/50%/@35.6,139.7,17z', '50%'],
    ['https://www.google.com/maps/search/?api=1&q=B&query=C', 'C'],
    [`https://www.google.com/maps/search/${PLACE}+A%2BB/@35.6,139.7,17z/data=!3m1!4b1?query=C`, 'テスト食堂 A+B'],
    ['https://www.google.com/maps/search/@cafe', '@cafe'],
    ['https://www.google.com/maps/search/@35.6,139.7,17z?query=C', 'C'],
    ['https://www.google.com/maps/search//data=!4m2', undefined],
    ['https://maps.google.com/?q=B+b', 'B b'],
    ['https://www.google.com/maps/place//@35.6,139.7,17z/data=!4m2', undefined],
    ['https://www.google.com/maps/place//data=!4m2?q=B', 'B'],
    ['https://www.google.com/maps?q=%20&cid=1', undefined],
  ])('%s', (url, name) => {
    expect(extractPlaceHints(url).name).toBe(name);
  });
});

it('店の位置がなければ、地図の表示中心があっても位置なしにする', () => {
  expect(extractPlaceHints('https://www.google.com/maps/place/A/@35.6,139.7,17z').location).toBeUndefined();
  expect(extractPlaceHints('https://www.google.com/maps/search/A/@35.6,139.7,17z').location).toBeUndefined();
  expect(extractPlaceHints('https://www.google.com/maps/place/A/data=!3d91!4d0').location).toBeUndefined();
});

it('ftid と query_place_id を取り出す', () => {
  expect(
    extractPlaceHints('https://maps.google.com/?q=A&ftid=0x60188b706264af7b:0x5836afbc4b21cb5d').featureId,
  ).toEqual(FEATURE_ID);
  expect(extractPlaceHints('https://www.google.com/maps/search/?query_place_id=ChIJabc').placeId).toBe('ChIJabc');
});

it('エンコードされた data も読む', () => {
  expect(
    extractPlaceHints('https://www.google.com/maps/place/A/data=%214m2%211s0x60188b706264af7b%3A0x5836afbc4b21cb5d')
      .featureId,
  ).toEqual(FEATURE_ID);
});

it.each([
  ['https://maps.google.com/?cid=1', true],
  ['https://maps.google.com/maps?cid=1', true],
  ['https://www.google.com/maps?cid=1&q=A', false],
  ['https://www.google.com/maps?cid=1&ftid=0x1:0x2', false],
  ['https://www.google.com/maps?q=A', false],
])('cid だけの URL を見分ける: %s', (url, cidOnly) => {
  expect(extractPlaceHints(url).cidOnly).toBe(cidOnly);
});
