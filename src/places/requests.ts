import { ApiError } from '../errors.js';
import { toSearchName } from '../overture/search-name.js';

const MAX_QUERY_LENGTH = 100;
const MAX_LOCALITY_LENGTH = 100;
const MIN_RADIUS_METERS = 100;
const MAX_RADIUS_METERS = 5_000;

export interface Near {
  latitude: number;
  longitude: number;
  radiusMeters: number;
}

export interface PlaceSearch {
  /** 検索用の形にそろえた検索語。省略したときと、そろえると空になるときは null */
  name: string | null;
  /** 店名か別名のどれかに、それぞれ含まれていてほしい語。name があれば 1 つ以上で、どれも name の一部 */
  terms: string[];
  near: Near | null;
  locality: string | null;
}

// エラーの応答には、検索語と位置を入れない。利用者の位置などが応答やログに残らないようにする
export function parseSearchRequest(body: unknown): PlaceSearch {
  if (!isObject(body)) throw new ApiError('INVALID_REQUEST');

  const query = parseText(body['query'], 'query', MAX_QUERY_LENGTH);
  const words = splitWords(query);
  const name = toSearchName(words.join(' ')) || null;
  const near = parseNear(body['near']);
  const locality = parseText(body['locality'], 'locality', MAX_LOCALITY_LENGTH) || null;

  if (near && locality) {
    throw new ApiError('INVALID_REQUEST', 'near と locality は同時に指定できません');
  }
  if (!name && !near) {
    throw new ApiError('INVALID_REQUEST', 'query か near を指定してください');
  }
  return { name, terms: name ? toTerms(words, name) : [], near, locality };
}

/**
 * 検索語を空白で区切る。
 *
 * 「゛」「´」などは、そろえると結合文字だけになり、記号として除かれない。
 * 「&」などと同じに扱うため、文字を含む語がほかにあれば、ここで除く。
 */
function splitWords(query: string): string[] {
  const words = query.split(/\p{White_Space}+/u);
  const names = words.map((word) => toSearchName(word));
  if (!names.some((name) => /[^\p{M}\p{P}\p{S}]/u.test(name))) return words;
  return words.filter((_, i) => !/^\p{M}+$/u.test(names[i]!));
}

/**
 * 語ごとに検索用の形にそろえる。
 *
 * 検索語全体をつなげた name に含まれる語だけを使う。こうすると、name が店名に続けて現れる店舗は、必ずすべての語を含む。
 * 記号だけの語（「bar & 食堂」の「&」）は、ほかの語があれば name から除かれているので、ここで外れる。
 * ほかの語に含まれる語（同じ語の繰り返しを含む）は、条件が重なるだけなので除く。
 */
function toTerms(words: readonly string[], name: string): string[] {
  const terms = [...new Set(words.map((word) => toSearchName(word)))]
    .filter((term) => term !== '' && name.includes(term))
    // 長い語ほど一致する店舗が少ないので、先に調べる
    .sort((a, b) => b.length - a.length);
  const distinct = terms.filter((term, i) => !terms.slice(0, i).some((longer) => longer.includes(term)));
  return distinct.length > 0 ? distinct : [name];
}

function parseNear(value: unknown): Near | null {
  if (value === undefined || value === null) return null;
  if (!isObject(value)) throw new ApiError('INVALID_REQUEST', 'near の形式が正しくありません');

  const latitude = value['latitude'];
  const longitude = value['longitude'];
  const radiusMeters = value['radiusMeters'];
  if (!isInRange(latitude, -90, 90) || !isInRange(longitude, -180, 180)) {
    throw new ApiError('INVALID_REQUEST', 'near の latitude は -90〜90、longitude は -180〜180 で指定してください');
  }
  if (!isInRange(radiusMeters, MIN_RADIUS_METERS, MAX_RADIUS_METERS)) {
    throw new ApiError(
      'INVALID_REQUEST',
      `near の radiusMeters は ${MIN_RADIUS_METERS}〜${MAX_RADIUS_METERS} で指定してください`,
    );
  }
  return { latitude, longitude, radiusMeters };
}

function isInRange(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;
}

/** 前後の空白を除いて返す。文字数は、絵文字なども 1 文字と数える */
function parseText(value: unknown, field: string, maxLength: number): string {
  if (value === undefined || value === null) return '';
  // Postgres の text 型は NUL を扱えない
  if (typeof value !== 'string' || value.includes('\0')) {
    throw new ApiError('INVALID_REQUEST', `${field} の形式が正しくありません`);
  }
  const text = value.trim();
  if ([...text].length > maxLength) {
    throw new ApiError('INVALID_REQUEST', `${field} は ${maxLength} 文字までです`);
  }
  return text;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
