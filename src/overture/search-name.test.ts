import { describe, expect, it } from 'vitest';

import { toSearchName, toSearchNames } from './search-name.js';

describe('toSearchName', () => {
  it.each([
    ['全角の英数字と空白', 'ＴＥＳＴ　食堂　２号店', 'test食堂2号店'],
    ['半角カナ', 'ﾃｽﾄｼｮｸﾄﾞｳ', 'テストショクドウ'],
    ['記号', 'Test & Co. テスト・食堂（本店）〜夜〜', 'testcoテスト食堂本店夜'],
    ['長音は記号ではない', 'テストコーヒー', 'テストコーヒー'],
    ['結合文字の濁点', 'テスト\u30db\u3099ー', 'テストボー'],
    ['異体字セレクターとゼロ幅スペース', '葛\u{e0100}城\u200bテスト', '葛城テスト'],
    ['ほかの言語の文字', 'Café Ünï 카페', 'caféünï카페'],
    ['絵文字', '🍜テスト軒', 'テスト軒'],
  ])('%s', (_, name, expected) => {
    expect(toSearchName(name)).toBe(expected);
  });

  it('記号だけの店名は、空白だけを除く', () => {
    expect(toSearchName(' ☆ ＆ ☆ ')).toBe('☆&☆');
  });

  it('空白だけなら空文字になる', () => {
    expect(toSearchName(' 　\t')).toBe('');
  });

  it('そろえた後の店名をもう一度そろえても変わらない', () => {
    for (const name of ['Test & Co. テスト', '☆＆☆', 'ﾃｽﾄ㈱']) {
      expect(toSearchName(toSearchName(name))).toBe(toSearchName(name));
    }
  });
});

describe('toSearchNames', () => {
  it('同じ形になる別名と、空の別名を除く', () => {
    expect(toSearchNames(['テスト食堂', 'テスト 食堂', null, ' ', 'Test Diner'])).toEqual(['テスト食堂', 'testdiner']);
  });
});
