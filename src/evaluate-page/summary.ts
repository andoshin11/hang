import { formatCsv } from '../evaluate/csv.js';
import { type CaseProgress, Progress } from './progress.js';
import type { LogEntry, NameSource } from './records.js';

const CASE_HEADER = [
  'ケースID',
  '担当者',
  'サービス',
  '状態',
  '埋め込みの表示',
  '表示できない理由',
  '表示までの時間（ms）',
  '埋め込みを読み込んだ回数',
  '投稿が見えたか（本人）',
  '開き直し',
  '保存までの時間（ms）',
  'うち隠れていた時間（ms）',
  '隠れていた時間を除く（ms）',
  '検索した回数',
  '検索した語',
  '検索結果の店舗の ID',
  '選んだ店舗の ID',
  '手入力した店名',
  '店名が分かった場所',
  '保存の記録を補った',
];
const EVALUATOR_HEADER = ['担当者', '担当の件数', '終えた件数', 'この手間なら使うか（1〜5）', '一言'];

const PROVIDERS = { INSTAGRAM: 'Instagram', X: 'X' };
const NAME_SOURCES: Record<NameSource, string> = {
  TEXT: '本文',
  MEDIA: '画像・動画',
  OPENED: 'Instagram・X で開いて',
  UNKNOWN: '分からなかった',
};

/** 記録を、評価するケース、練習、担当者ごとの最後の回答の 3 つの CSV にまとめる */
export function summarize(records: LogEntry[]): { cases: string; practice: string; evaluators: string } {
  const progress = new Progress(records);
  const all = progress.all();
  const cases = all.filter(({ scope }) => !scope.practice);
  const practice = all.filter(({ scope }) => scope.practice);

  const evaluators = [...new Set(cases.map(({ scope }) => scope.evaluator))].sort((a, b) => a - b);
  const answers = evaluators.map((evaluator) => {
    const own = cases.filter(({ scope }) => scope.evaluator === evaluator);
    const final = progress.finals.get(evaluator);
    return [evaluator, own.length, own.filter(({ answer }) => answer).length, final?.score ?? '', final?.comment ?? ''];
  });
  return {
    cases: toCsv([CASE_HEADER, ...cases.map(toRow)]),
    practice: toCsv([CASE_HEADER, ...practice.map(toRow)]),
    evaluators: toCsv([EVALUATOR_HEADER, ...answers]),
  };
}

function toRow(item: CaseProgress): (string | number)[] {
  const { scope, embeds, searches, saved, skipped, answer } = item;
  // 「再読み込み」で表示できたら、表示できたとみなす。できなければ、最後の理由を出す
  const embed = embeds.find(({ shown }) => shown) ?? embeds.at(-1);
  const timing = saved?.timing;
  const restaurants = saved?.restaurants ?? [];
  return [
    scope.caseId,
    scope.evaluator,
    PROVIDERS[scope.provider],
    saved ? '保存' : skipped ? 'とばした' : item.viewIds.size > 0 ? '途中' : '未着手',
    embed ? (embed.shown ? '表示できた' : '表示できない') : '',
    embed?.reason ?? '',
    embed?.elapsedMs ?? '',
    embeds.length,
    answer ? (answer.postSeen ? '見えた' : '見えない') : '',
    item.viewIds.size > 1 ? 'あり' : '',
    timing?.elapsedMs ?? '',
    timing?.hiddenMs ?? '',
    timing ? timing.elapsedMs - timing.hiddenMs : '',
    searches.length,
    // 1 行に 1 回分。2 つの列の行が対応する
    searches.map(({ query }) => oneLine(query)).join('\n'),
    searches.map(({ placeIds }) => placeIds.join(' ') || 'なし').join('\n'),
    restaurants.flatMap(({ overtureId }) => overtureId ?? []).join('\n'),
    restaurants.flatMap(({ overtureId, name }) => (overtureId === null && name !== null ? [oneLine(name)] : [])).join('\n'),
    answer ? NAME_SOURCES[answer.nameFoundIn] : '',
    saved?.recovered ? 'あり' : '',
  ];
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ');
}

/** Excel が文字化けしないように BOM を付け、入力された文字を数式として解釈させない */
function toCsv(rows: (string | number)[][]): string {
  return `\uFEFF${formatCsv(rows.map((row) => row.map(escapeFormula)))}`;
}

function escapeFormula(value: string | number): string | number {
  return typeof value === 'string' && /^\s*[=+\-@＝＋－＠]/.test(value) ? `'${value}` : value;
}
