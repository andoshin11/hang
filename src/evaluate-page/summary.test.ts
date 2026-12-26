import { appendFileSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, it } from 'vitest';

import { parseCsv } from '../evaluate/csv.js';
import { type Entry, readRecords, RecordFile } from './records.js';
import { summarize } from './summary.js';

const scope = { evaluator: 1, caseId: 'I01', provider: 'INSTAGRAM' as const, practice: false };
const practice = { evaluator: 1, caseId: 'P01', provider: 'X' as const, practice: true };
const linkId = 'link';

const toRows = (csv: string) => {
  const [header = [], ...rows] = parseCsv(csv);
  return rows.map((row) => Object.fromEntries(header.map((name, i) => [name, row[i]])));
};

function write(...entries: Entry[]) {
  const folder = mkdtempSync(join(tmpdir(), 'hang-evaluate-'));
  const file = new RecordFile(folder);
  for (const entry of entries) file.append(entry);
  file.close();
  return folder;
}

it('1 ケースを 1 行にまとめ、練習を分ける', () => {
  const folder = write(
    { type: 'assigned', ...practice, linkId },
    { type: 'assigned', ...scope, linkId },
    { type: 'assigned', ...scope, caseId: 'I02', linkId },
    { type: 'assigned', ...scope, caseId: 'I03', evaluator: 2, linkId },
    { type: 'consent', evaluator: 1 },
    { type: 'opened', ...practice, viewId: 'a' },
    { type: 'saved', ...practice, restaurants: [{ overtureId: null, name: '練習食堂' }], timing: null, recovered: false },
    { type: 'opened', ...scope, viewId: 'a' },
    { type: 'embed', ...scope, viewId: 'a', opId: '1', shown: false, reason: 'TIMEOUT', elapsedMs: 10_000 },
    { type: 'embed', ...scope, viewId: 'a', opId: '2', shown: true, reason: null, elapsedMs: 800 },
    { type: 'search', ...scope, viewId: 'a', opId: '3', query: '架空\n食堂', placeIds: [] },
    { type: 'opened', ...scope, viewId: 'b' },
    { type: 'search', ...scope, viewId: 'b', opId: '4', query: '架空', placeIds: ['p1', 'p2'] },
    { type: 'saveRequested', ...scope, viewId: 'b', timing: { elapsedMs: 9_000, hiddenMs: 4_000 } },
    {
      type: 'saved',
      ...scope,
      restaurants: [
        { overtureId: 'p2', name: '架空食堂' },
        { overtureId: null, name: '見本酒場' },
      ],
      timing: { elapsedMs: 9_100, hiddenMs: 4_000 },
      recovered: false,
    },
    { type: 'answer', ...scope, nameFoundIn: 'MEDIA', postSeen: true },
    { type: 'opened', ...scope, caseId: 'I02', viewId: 'b' },
    { type: 'skipped', ...scope, caseId: 'I02', viewId: 'b', timing: { elapsedMs: 1, hiddenMs: 0 } },
    { type: 'final', evaluator: 1, score: 4, comment: 'ひとこと' },
  );
  const { cases, practice: practices, evaluators } = summarize(readRecords(folder).records);

  const rows = toRows(cases);
  expect(rows.map((row) => [row['ケースID'], row['状態']])).toEqual([
    ['I01', '保存'],
    ['I02', 'とばした'],
    ['I03', '未着手'],
  ]);
  expect(rows[0]).toEqual({
    ケースID: 'I01',
    担当者: '1',
    サービス: 'Instagram',
    状態: '保存',
    埋め込みの表示: '表示できた',
    表示できない理由: '',
    '表示までの時間（ms）': '800',
    埋め込みを読み込んだ回数: '2',
    '投稿が見えたか（本人）': '見えた',
    開き直し: 'あり',
    '保存までの時間（ms）': '9100',
    'うち隠れていた時間（ms）': '4000',
    '隠れていた時間を除く（ms）': '5100',
    検索した回数: '2',
    検索した語: '架空 食堂\n架空',
    '検索結果の店舗の ID': 'なし\np1 p2',
    '選んだ店舗の ID': 'p2',
    手入力した店名: '見本酒場',
    店名が分かった場所: '画像・動画',
    保存の記録を補った: '',
  });
  expect(rows[1]).toMatchObject({ 開き直し: '', '保存までの時間（ms）': '' });
  expect(toRows(practices)).toMatchObject([{ ケースID: 'P01', 手入力した店名: '練習食堂' }]);
  expect(parseCsv(evaluators).slice(1)).toEqual([
    ['1', '2', '1', '4', 'ひとこと'],
    ['2', '1', '0', '', ''],
  ]);
});

it.each(['=1+1', '+1', '-1', '@SUM(A1)', '\t=1+1', '＝1+1'])('数式として解釈される入力を、文字にする: %j', (text) => {
  const { cases, evaluators } = summarize(
    readRecords(
      write(
        { type: 'assigned', ...scope, linkId },
        { type: 'search', ...scope, viewId: 'a', opId: '1', query: text, placeIds: [] },
        { type: 'saved', ...scope, restaurants: [{ overtureId: null, name: text }], timing: null, recovered: false },
        { type: 'final', evaluator: 1, score: 1, comment: text },
      ),
    ).records,
  );
  const [row] = toRows(cases);
  expect(row!['検索した語']).toMatch(/^'/);
  expect(row!['手入力した店名']).toMatch(/^'/);
  expect(toRows(evaluators)[0]!['一言']).toBe(`'${text}`);
});

it('書き込みの途中で落ちても、それまでの記録と、その後の記録を読める', () => {
  const folder = write({ type: 'consent', evaluator: 1 });
  appendFileSync(join(folder, 'records.jsonl'), '{"type":"cons');
  const file = new RecordFile(folder);
  file.append({ type: 'consent', evaluator: 2 });
  file.close();

  const { records, brokenLines } = readRecords(folder);
  expect(records).toMatchObject([{ evaluator: 1 }, { evaluator: 2 }]);
  expect(brokenLines).toBe(1);
  expect(readFileSync(join(folder, 'records.jsonl'), 'utf8')).toMatch(/\n$/);
});
