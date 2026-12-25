import { expect, it } from 'vitest';

import { FakeGoogle, found, json, redirectTo } from '../../test/fake-google.js';
import { GoogleMapService } from '../google-map/google-map.service.js';
import { parseCsv } from './csv.js';
import { evaluate, readCases } from './evaluate.js';

it('結果の CSV と、cid だけの URL を分けた正解率を出す', async () => {
  const google = new FakeGoogle();
  google.addPlace('ChIJone');
  google.search = found('b', 'c');
  google.shortLinks['https://maps.app.goo.gl/one'] = redirectTo(
    'https://www.google.com/maps/search/?api=1&query=%E6%9E%B6%E7%A9%BA&query_place_id=ChIJone',
  );
  google.shortLinks['https://maps.app.goo.gl/cid'] = redirectTo('https://maps.google.com/maps?cid=1');
  google.lookups['ChIJbroken'] = json({}, 503);

  const cases = readCases(
    [
      '\uFEFFケースID,URL,正解の place ID',
      'G01,https://maps.app.goo.gl/one,ChIJone',
      'G02,"https://www.google.com/maps/place/A,B",c',
      // place ID は大文字と小文字を区別する
      'G03,https://www.google.com/maps/place/C,B',
      'G04,https://maps.app.goo.gl/missing,ChIJone',
      'G05,https://www.google.com/maps/place//data=!4m2,ChIJone',
      'G06,https://www.google.com/maps/place/D,',
      'C01,https://maps.google.com/?cid=1,ChIJone',
      'C02,https://maps.app.goo.gl/cid,ChIJone',
      '',
    ].join('\r\n'),
  );
  const service = new GoogleMapService(google.options);
  const { csv, summary } = await evaluate(cases, (url) => service.resolve(url), {
    date: '2026-12-25',
    version: 'abc1234-dirty',
  });

  const [header, ...rows] = parseCsv(csv);
  expect(header).toEqual([
    '実行日',
    'バージョン',
    'ケースID',
    '正解の place ID',
    '候補1',
    '候補2',
    '候補3',
    '正解の順位',
    '失敗理由',
    '処理時間',
    '費用',
    '集計区分',
    '候補1の confidence',
    '候補1の source',
    'status',
    'failureReason',
  ]);
  const row = (...values: string[]) => [
    '2026-12-25',
    'abc1234-dirty',
    ...values.slice(0, 7),
    expect.stringMatching(/^\d+$/) as string,
    '0',
    ...values.slice(7),
  ];
  const OK = 'NEEDS_CONFIRMATION';
  expect(rows).toEqual([
    row('G01', 'ChIJone', 'ChIJone', 'b', 'c', '1', '', '評価', '0.7', 'URL_ID', OK, ''),
    row('G02', 'c', 'b', 'c', '', '2', '', '評価', '0.5', 'SEARCH', OK, ''),
    row('G03', 'B', 'b', 'c', '', '圏外', '', '評価', '0.5', 'SEARCH', OK, ''),
    row('G04', 'ChIJone', '', '', '', '圏外', '取得失敗', '評価', '', '', 'FAILED', 'SHORT_LINK_NOT_FOUND'),
    row('G05', 'ChIJone', '', '', '', '圏外', '照合で見つからない', '評価', '', '', OK, ''),
    row('G06', '', 'b', 'c', '', '', '', '評価', '0.5', 'SEARCH', OK, ''),
    row('C01', 'ChIJone', '', '', '', '圏外', '照合で見つからない', 'cid 別枠', '', '', OK, ''),
    row('C02', 'ChIJone', '', '', '', '圏外', '照合で見つからない', 'cid 別枠', '', '', OK, ''),
  ]);
  expect(summary.split('\n')).toEqual([
    '正解率（評価）: 20.0%（1 / 5 件）',
    '正解の place ID がないため正解率に含めない: 1 件',
    'cid 別枠: 2 件（うち候補の 1 件目が正解: 0 件）',
  ]);
  // 店名と URL は出力しない
  expect(csv).not.toMatch(/架空|%E6|https?:/);
});

it.each([
  ['ケースがない', 'ID,URL,place ID\n'],
  ['URL がない', 'ID,URL,place ID\nG01,,a'],
  ['Google Map の URL ではない', 'ID,URL,place ID\nG01,https://x.com/a/status/1,a'],
  ['ケース ID がない', 'ID,URL,place ID\n,https://maps.app.goo.gl/a,a'],
  ['引用符が閉じていない', 'ID,URL,place ID\nG01,"https://maps.app.goo.gl/a,a'],
])('入力が正しくなければ、通信する前に止める: %s', (_, text) => {
  expect(() => readCases(text)).toThrow();
});
