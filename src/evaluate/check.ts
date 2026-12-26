import { extractPlaceHints } from '../google-map/extract.js';
import { normalizeShortGoogleMap, normalizeUrl } from '../links/normalize-url.js';
import { parseCases } from './evaluate.js';

export interface CheckResult {
  /** 直さないと、評価できないか、結果が正しくならない */
  errors: string[];
  /** 正しい場合もあるため、人が確かめる */
  warnings: string[];
  summary: string;
}

/** 店舗の place ID のほとんどが取る形。公式には長さも形も決まっていないため、外れても誤りとは言い切れない */
const USUAL_PLACE_ID = /^ChIJ[\w-]{23}$/;

/** 通信せずに、評価する前の CSV を検査する。URL は実データなので、メッセージに含めない */
export function checkCases(text: string): CheckResult {
  const { header, cases } = parseCases(text);
  const errors: string[] = [];
  const warnings: string[] = [];
  const counts = { answered: 0, withoutAnswer: 0, cidOnly: 0, short: 0 };
  const ids = new Map<string, string[]>();
  const urls = new Map<string, string[]>();
  const placeIds = new Map<string, string[]>();

  if (normalizeGoogleMapUrl(header[1]?.trim() ?? '') !== undefined) {
    errors.push('1 行目に URL があります。1 行目は見出しとして読み飛ばすため、見出しを加えてください');
  }
  if (cases.length === 0) errors.push('評価するケースがありません');

  for (const [index, { id, url, expectedPlaceId }] of cases.entries()) {
    const label = `${index + 1} 件目（ID: ${id || 'なし'}）`;
    if (!id) errors.push(`${label}: ケース ID がありません`);
    else add(ids, id, label);

    const normalizedUrl = normalizeGoogleMapUrl(url);
    if (normalizedUrl === undefined) errors.push(`${label}: Google Map の URL がないか、対応していない形です`);
    else add(urls, normalizedUrl, label);

    if (expectedPlaceId !== '') {
      add(placeIds, expectedPlaceId, label);
      if (!/^[\w-]+$/.test(expectedPlaceId)) {
        errors.push(`${label}: place ID に、英数字・「-」・「_」以外の文字があります`);
      } else if (!USUAL_PLACE_ID.test(expectedPlaceId)) {
        warnings.push(`${label}: place ID が、よくある形（ChIJ で始まる 27 文字）ではありません`);
      }
    }

    if (normalizedUrl === undefined) continue;
    if (normalizeShortGoogleMap(new URL(url))) counts.short++;
    if (extractPlaceHints(url).cidOnly) counts.cidOnly++;
    else if (expectedPlaceId === '') counts.withoutAnswer++;
    else counts.answered++;
  }

  errors.push(...duplicates(ids, 'ケース ID が'), ...duplicates(urls, 'URL（表記の違いを除く）が'));
  // 同じ店を別の形の URL で試すこともある
  warnings.push(...duplicates(placeIds, '正解の place ID が'));

  const summary = [
    `ケース: ${cases.length} 件`,
    `  正解率に含める: ${counts.answered} 件`,
    `  正解の place ID がないため正解率に含めない: ${counts.withoutAnswer} 件`,
    `  cid 別枠: ${counts.cidOnly} 件`,
    `短縮 URL: ${counts.short} 件（展開するまで中身が分からないため、評価すると cid 別枠に移ることがある）`,
  ].join('\n');
  return { errors, warnings, summary };
}

export function formatCheckResult({ errors, warnings, summary }: CheckResult): string {
  const section = (title: string, items: string[]) =>
    items.length > 0 ? [`${title}: ${items.length} 件`, ...items.map((item) => `- ${item}`), ''] : [];
  return [
    ...section('誤り', errors),
    ...section('確認が必要', warnings),
    summary,
    '',
    errors.length > 0 ? '誤りを直してから評価してください' : '誤りはありません',
  ].join('\n');
}

function add(groups: Map<string, string[]>, key: string, label: string): void {
  groups.set(key, [...(groups.get(key) ?? []), label]);
}

function duplicates(groups: Map<string, string[]>, subject: string): string[] {
  return [...groups.values()]
    .filter((labels) => labels.length > 1)
    .map((labels) => `${subject}重複しています: ${labels.join('、')}`);
}

function normalizeGoogleMapUrl(url: string): string | undefined {
  try {
    const link = normalizeUrl(url);
    return link.provider === 'GOOGLE_MAP' ? link.normalizedUrl : undefined;
  } catch {
    return undefined;
  }
}
