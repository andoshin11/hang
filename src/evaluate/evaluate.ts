import type { Resolution } from '../google-map/google-map.service.js';
import { normalizeUrl } from '../links/normalize-url.js';
import { formatCsv, parseCsv } from './csv.js';

export interface Case {
  id: string;
  url: string;
  /** Google Map にない店舗では空にする */
  expectedPlaceId: string;
}

export interface Evaluation {
  csv: string;
  summary: string;
}

const HEADER = [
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
];

/** 1 行目は見出しとして分ける。左の 3 列だけを読み、値は確かめない */
export function parseCases(text: string): { header: string[]; cases: Case[] } {
  const [header = [], ...rows] = parseCsv(text);
  const cases = rows.map((row) => {
    const [id = '', url = '', expectedPlaceId = ''] = row.map((value) => value.trim());
    return { id, url, expectedPlaceId };
  });
  return { header, cases };
}

export function readCases(text: string): Case[] {
  const { cases } = parseCases(text);
  if (cases.length === 0) throw new Error('評価するケースがありません。1 行目は見出しにしてください');
  for (const [index, { id, url }] of cases.entries()) {
    // URL は実データなので、メッセージに含めない
    if (!id || !isGoogleMapUrl(url)) {
      throw new Error(`${index + 1} 件目のケース（ID: ${id || 'なし'}）に、ケース ID か Google Map の URL がありません`);
    }
  }
  return cases;
}

/** 候補を出し、「結果」シートに貼る CSV と正解率を返す。店名・住所・位置・URL は出力しない */
export async function evaluate(
  cases: Case[],
  resolve: (url: string) => Promise<Resolution>,
  run: { date: string; version: string },
): Promise<Evaluation> {
  const rows: (string | number)[][] = [HEADER];
  const main = { total: 0, correct: 0, withoutAnswer: 0 };
  const cidOnly = { total: 0, correct: 0 };

  // 通信の時間が互いに影響しないように、1 件ずつ解析する
  for (const { id, url, expectedPlaceId } of cases) {
    const startedAt = performance.now();
    const resolution = await resolve(url);
    const elapsedMs = Math.round(performance.now() - startedAt);

    const failed = resolution.status === 'FAILED';
    const candidates = failed ? [] : resolution.candidates;
    const isCidOnly = !failed && resolution.cidOnly;
    const placeIds = candidates.map((candidate) => candidate.googlePlaceId);
    const rank = placeIds.indexOf(expectedPlaceId) + 1;

    if (isCidOnly) {
      cidOnly.total++;
      if (rank === 1) cidOnly.correct++;
    } else if (expectedPlaceId === '') {
      main.withoutAnswer++;
    } else {
      main.total++;
      if (rank === 1) main.correct++;
    }

    rows.push([
      run.date,
      run.version,
      id,
      expectedPlaceId,
      placeIds[0] ?? '',
      placeIds[1] ?? '',
      placeIds[2] ?? '',
      expectedPlaceId === '' ? '' : rank || '圏外',
      failed ? '取得失敗' : candidates.length === 0 ? '照合で見つからない' : '',
      elapsedMs,
      0,
      isCidOnly ? 'cid 別枠' : '評価',
      candidates[0]?.confidence ?? '',
      candidates[0]?.source ?? '',
      resolution.status,
      failed ? resolution.failureReason : '',
    ]);
  }

  const rate = main.total === 0 ? '対象なし' : `${((main.correct / main.total) * 100).toFixed(1)}%`;
  const summary = [
    `正解率（評価）: ${rate}（${main.correct} / ${main.total} 件）`,
    ...(main.withoutAnswer > 0 ? [`正解の place ID がないため正解率に含めない: ${main.withoutAnswer} 件`] : []),
    `cid 別枠: ${cidOnly.total} 件（うち候補の 1 件目が正解: ${cidOnly.correct} 件）`,
  ].join('\n');
  return { csv: formatCsv(rows), summary };
}

function isGoogleMapUrl(url: string): boolean {
  try {
    return normalizeUrl(url).provider === 'GOOGLE_MAP';
  } catch {
    return false;
  }
}
