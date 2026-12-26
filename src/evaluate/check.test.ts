import { expect, it } from 'vitest';

import { checkCases, formatCheckResult } from './check.js';

const HEADER = 'ケースID,URL,正解の place ID,メモ';
/** 正しい形の架空の place ID */
const placeId = (n: number) => `ChIJ${String(n).padStart(23, 'x')}`;
const check = (...rows: string[]) => checkCases([HEADER, ...rows].join('\n'));

it('正しい入力では誤りを出さず、集計区分ごとに数える', () => {
  const result = check(
    `G01,https://maps.app.goo.gl/one,${placeId(1)},iPhone`,
    `G02,"https://www.google.com/maps/place/A,B",${placeId(2)}`,
    `P01,"https://maps.google.com/?q=35.6,139.7",`,
    `C01,https://maps.google.com/?cid=1,${placeId(3)}`,
    'C02,https://maps.google.com/?cid=2,',
  );
  expect(result).toMatchObject({ errors: [], warnings: [] });
  expect(result.summary.split('\n')).toEqual([
    'ケース: 5 件',
    '  正解率に含める: 2 件',
    '  正解の place ID がないため正解率に含めない: 1 件',
    '  cid 別枠: 2 件',
    '短縮 URL: 1 件（展開するまで中身が分からないため、評価すると cid 別枠に移ることがある）',
  ]);
  expect(formatCheckResult(result)).toMatch(/誤りはありません$/);
});

it('ケース ID、URL、place ID の重複を見つける', () => {
  const { errors, warnings } = check(
    `G01,https://maps.app.goo.gl/one,${placeId(1)}`,
    `G01,https://maps.app.goo.gl/two,${placeId(2)}`,
    // 表記が違っても、正規化すると同じ URL
    `G03,http://maps.app.goo.gl/one?g_st=ic,${placeId(3)}`,
    `G04,https://maps.app.goo.gl/four,${placeId(1)}`,
    // 短縮 URL のコードは大文字と小文字を区別する
    `G05,https://maps.app.goo.gl/ONE,${placeId(5)}`,
    // place ID が空のケースどうしは重複ではない
    'P01,https://www.google.com/maps/place/A,',
    'P02,https://www.google.com/maps/place/B,',
  );
  expect(errors).toEqual([
    'ケース ID が重複しています: 1 件目（ID: G01）、2 件目（ID: G01）',
    'URL（表記の違いを除く）が重複しています: 1 件目（ID: G01）、3 件目（ID: G03）',
  ]);
  expect(warnings).toEqual(['正解の place ID が重複しています: 1 件目（ID: G01）、4 件目（ID: G04）']);
});

it.each([
  ['URL を貼った', 'https://example.com/', 'error'],
  ['空白が混ざっている', `${placeId(1).slice(0, 10)} ${placeId(1).slice(10)}`, 'error'],
  ['全角文字がある', `${placeId(1).slice(0, -1)}Ａ`, 'error'],
  ['途中で切れている', placeId(1).slice(0, -1), 'warning'],
  ['余分な文字がある', `${placeId(1)}x`, 'warning'],
  ['ChIJ で始まらない', `GhIJ${placeId(1).slice(4)}`, 'warning'],
])('place ID の形式を確かめる: %s', (_, id, level) => {
  const { errors, warnings } = check(`G01,https://maps.app.goo.gl/one,${id}`);
  expect(errors).toHaveLength(level === 'error' ? 1 : 0);
  expect(warnings).toHaveLength(level === 'warning' ? 1 : 0);
});

it('誤りは最初の 1 件で止めず、すべて出す。URL は出力しない', () => {
  const result = check(',https://maps.app.goo.gl/secret,', 'G02,,', 'G03,https://x.com/secret/status/1,');
  expect(result.errors).toEqual([
    '1 件目（ID: なし）: ケース ID がありません',
    '2 件目（ID: G02）: Google Map の URL がないか、対応していない形です',
    '3 件目（ID: G03）: Google Map の URL がないか、対応していない形です',
  ]);
  const output = formatCheckResult(result);
  expect(output).toMatch(/^誤り: 3 件\n/);
  expect(output).toMatch(/誤りを直してから評価してください$/);
  expect(output).not.toMatch(/secret|https?:/);
});

it('見出しがなければ、1 件目が読み飛ばされることを知らせる', () => {
  const { errors } = checkCases(`G01,https://maps.app.goo.gl/one,${placeId(1)}\nG02,https://maps.app.goo.gl/two,`);
  expect(errors).toEqual([expect.stringContaining('見出しを加えてください')]);
});

it.each(['', HEADER])('ケースがなければ誤りにする: %j', (text) => {
  expect(checkCases(text).errors).toEqual(['評価するケースがありません']);
});
