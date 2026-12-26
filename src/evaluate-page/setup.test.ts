import { mkdtempSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { evaluateDatabaseUrl, outsideRepository, portFrom } from './setup.js';

describe('評価専用の DB', () => {
  it.each([
    ['専用の変数がない', { DATABASE_URL: 'postgresql://u:himitsu@h/hang_evaluate' }],
    ['開発用の DB', { EVALUATE_DATABASE_URL: 'postgresql://u:himitsu@h/hang' }],
    ['URL でない', { EVALUATE_DATABASE_URL: 'himitsu' }],
  ])('%s: 接続情報を出さずに断る', (_, env) => {
    expect(() => evaluateDatabaseUrl(env)).toThrow(/^(?!.*himitsu).*EVALUATE_DATABASE_URL/);
  });

  it('名前が _evaluate で終わる DB を使う', () => {
    const url = 'postgresql://u:p@h/hang_evaluate';
    expect(evaluateDatabaseUrl({ EVALUATE_DATABASE_URL: url })).toBe(url);
  });
});

it('ポート番号を確かめる', () => {
  expect(portFrom({})).toBe(3100);
  expect(portFrom({ EVALUATE_PORT: '4000' })).toBe(4000);
  expect(() => portFrom({ EVALUATE_PORT: 'x' })).toThrow('EVALUATE_PORT');
});

it('リポジトリの中の場所を断る。まだないフォルダーと、シンボリックリンクの先も確かめる', () => {
  const outside = mkdtempSync(join(tmpdir(), 'hang-evaluate-'));
  symlinkSync(resolve('src'), join(outside, 'link'));
  for (const path of ['.', 'records', 'src/new/records', '..records', join(outside, 'link', 'records')]) {
    expect(() => outsideRepository(path, '記録のフォルダー')).toThrow('記録のフォルダーは、リポジトリの外に');
  }
  expect(outsideRepository(join(outside, 'a', 'b'), '記録')).toMatch(/a\/b$/);
});
