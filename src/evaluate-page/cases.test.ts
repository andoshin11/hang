import { describe, expect, it } from 'vitest';

import { readAssignments, SetupError } from './cases.js';

const HEADER = 'ケースID,URL,正解,担当者,送った人';
const PRACTICE = 'P01,https://x.com/example/status/9,,練習,';
const csv = (...rows: string[]) => ['\uFEFF' + HEADER, PRACTICE, ...rows].join('\r\n');

function errorsOf(text: string): string {
  try {
    readAssignments(text);
  } catch (error) {
    if (error instanceof SetupError) return error.message;
    throw error;
  }
  throw new Error('誤りになりませんでした');
}

it('担当者ごとに CSV の順で分け、正解の列を捨てる', () => {
  const { practice, evaluators } = readAssignments(
    csv(
      'I02,https://www.instagram.com/reel/Kakuu/?igsh=x,ひみつの正解,2,1',
      'X01,https://twitter.com/example/status/12345678901234567890,ひみつの正解,1,',
      'I01,https://www.instagram.com/p/Mihon/,ひみつの正解,2,3,メモ',
    ),
  );
  expect(practice).toMatchObject({ id: 'P01', provider: 'X' });
  expect([...evaluators.keys()]).toEqual([1, 2]);
  expect(evaluators.get(2)!.map(({ id }) => id)).toEqual(['I02', 'I01']);
  expect(evaluators.get(2)![0]).toEqual({
    id: 'I02',
    provider: 'INSTAGRAM',
    url: 'https://www.instagram.com/reel/Kakuu/?igsh=x',
    normalizedUrl: 'https://www.instagram.com/p/Kakuu/',
  });
  expect(evaluators.get(1)![0]!.normalizedUrl).toBe('https://x.com/i/status/12345678901234567890');
  expect(JSON.stringify([practice, ...evaluators.values()])).not.toContain('ひみつ');
});

it('送った人の列は省ける', () => {
  const text = `ケースID,URL,正解,担当者\nP,https://x.com/a/status/1,,練習\nA,https://x.com/a/status/2,,1`;
  expect(readAssignments(text).evaluators.get(1)).toHaveLength(1);
});

describe('誤りを行番号付きで知らせる', () => {
  it.each([
    ['URL がない', 'A,,,1', 'URL がありません'],
    ['URL でない', 'A,himitsu,,1', 'URL の形式が正しくありません'],
    ['対応していない URL', 'A,https://example.com/himitsu,,1', '対応していない URL です'],
    ['Google Map の URL', 'A,https://www.google.com/maps/place/himitsu,,1', 'Instagram と X 以外の URL です'],
    ['ケース ID がない', ',https://x.com/a/status/1,,1', 'ケース ID がありません'],
    ['ケース ID が数式の形', '=A1,https://x.com/a/status/1,,1', 'ケース ID は、英数字で始まる'],
    ['担当者がない', 'A,https://x.com/a/status/1,,', '担当者の番号がありません'],
    ['担当者が名前', 'A,https://x.com/a/status/1,,ひみつ,', '担当者は、1〜999 の番号か'],
    ['送った人が名前', 'A,https://x.com/a/status/1,,1,ひみつ', '送った人は、1〜999 の番号に'],
    ['担当者と送った人が同じ', 'A,https://x.com/a/status/1,,1,1', '担当者が、リンクを送った人と同じです'],
  ])('%s', (_, row, message) => {
    const errors = errorsOf(csv(row));
    expect(errors).toContain(`- 3 行目: ${message}`);
    // 実データの URL や名前を画面に出さない
    expect(errors).not.toMatch(/himitsu|ひみつ|x\.com/);
  });

  it('重複をまとめて知らせる。空の行や、値の中の改行があっても、ファイルの行番号になる', () => {
    const errors = errorsOf(
      csv(
        'A,https://x.com/a/status/1,"複数行の\nメモ",1',
        '',
        'A,https://www.instagram.com/p/Kakuu/,,1',
        'B,https://twitter.com/i/web/status/1?s=20,,2',
        'C,https://x.com/example/status/9,,2',
      ),
    );
    expect(errors.split('\n').slice(1)).toEqual([
      '- 3、6 行目: ケース ID が重複しています',
      '- 2、8 行目: URL（表記の違いを除く）が重複しています',
      '- 3、7 行目: URL（表記の違いを除く）が重複しています',
    ]);
  });

  it.each([
    ['見出しがない', 'P,https://x.com/a/status/1,,練習\nA,https://x.com/a/status/2,,1', '1 行目: 4 列目の見出し'],
    ['5 列目が別の列', `${HEADER.replace('送った人', 'メモ')}\n${PRACTICE}`, '1 行目: 5 列目の見出し'],
    ['ケースがない', HEADER, '評価するケースがありません'],
    ['練習だけ', `${HEADER}\n${PRACTICE}`, '担当者のいるケースがありません'],
    ['練習がない', `${HEADER}\nA,https://x.com/a/status/1,,1`, '1 件だけ入れてください（今は 0 件）'],
    ['練習が 2 件', csv('A,https://x.com/a/status/1,,1', 'Q,https://x.com/a/status/2,,練習'), '（今は 2 件）'],
  ])('%s', (_, text, message) => {
    expect(errorsOf(text)).toContain(message);
  });
});
