import { ApiError } from '../errors.js';

const MAX_RESTAURANTS = 20;
const MAX_NAME_LENGTH = 100;
const MAX_ADDRESS_LENGTH = 200;

export interface CandidateSelection {
  type: 'candidate';
  candidateId: string;
}

export interface ManualRestaurant {
  type: 'manual';
  name: string;
  address: string | null;
}

/** 検索 API の結果から選んだ店舗 */
export interface OvertureSelection {
  type: 'overture';
  overtureId: string;
  /** ユーザーが同じ店だと確かめた Google の候補 */
  candidateId: string | null;
  /** ユーザーが直した店名・住所。直していなければ null */
  name: string | null;
  address: string | null;
}

export type RestaurantInput = CandidateSelection | ManualRestaurant | OvertureSelection;

export function parseRegisterRequest(body: unknown): { url: string } {
  if (!isObject(body) || typeof body['url'] !== 'string') {
    throw new ApiError('INVALID_REQUEST', 'url は必須です');
  }
  return { url: body['url'] };
}

export function parseConfirmRequest(body: unknown): RestaurantInput[] {
  const items = isObject(body) ? body['restaurants'] : undefined;
  if (!Array.isArray(items) || items.length === 0 || items.length > MAX_RESTAURANTS) {
    throw new ApiError('INVALID_REQUEST', `restaurants は 1〜${MAX_RESTAURANTS} 件で指定してください`);
  }

  const restaurants = items.map(parseRestaurant);
  if (hasDuplicate(candidateIdsOf(restaurants))) {
    throw new ApiError('INVALID_REQUEST', '同じ候補が 2 回指定されています');
  }
  if (hasDuplicate(restaurants.flatMap((r) => (r.type === 'overture' ? [r.overtureId] : [])))) {
    throw new ApiError('INVALID_REQUEST', '同じ店舗が 2 回指定されています');
  }
  return restaurants;
}

/** 指定された候補の ID。候補だけを選んだものと、Overture の店舗に添えたものの両方 */
export function candidateIdsOf(inputs: RestaurantInput[]): string[] {
  return inputs.flatMap((input) => (input.type !== 'manual' && input.candidateId !== null ? [input.candidateId] : []));
}

function hasDuplicate(ids: string[]): boolean {
  return new Set(ids).size !== ids.length;
}

function parseRestaurant(item: unknown): RestaurantInput {
  if (isObject(item) && item['type'] === 'candidate') {
    return { type: 'candidate', candidateId: parseId(item['candidateId'], 'candidateId') };
  }
  if (isObject(item) && item['type'] === 'overture') {
    const candidateId = item['candidateId'] ?? null;
    return {
      type: 'overture',
      overtureId: parseId(item['overtureId'], 'overtureId'),
      candidateId: candidateId === null ? null : parseId(candidateId, 'candidateId'),
      name: parseText(item['name'], 'name', MAX_NAME_LENGTH) || null,
      address: parseText(item['address'], 'address', MAX_ADDRESS_LENGTH) || null,
    };
  }
  if (isObject(item) && item['type'] === 'manual') {
    const name = parseText(item['name'], 'name', MAX_NAME_LENGTH);
    if (!name) throw new ApiError('INVALID_REQUEST', 'name は必須です');
    return {
      type: 'manual',
      name,
      address: parseText(item['address'], 'address', MAX_ADDRESS_LENGTH) || null,
    };
  }
  throw new ApiError('INVALID_REQUEST', 'type は candidate、manual、overture のどれかを指定してください');
}

/** UUID は大文字でも同じ値を指すため、重複を見つけられるようにそろえる */
function parseId(value: unknown, field: string): string {
  if (typeof value !== 'string') throw new ApiError('INVALID_REQUEST', `${field} は必須です`);
  return value.toLowerCase();
}

/** 前後の空白を除いて返す。文字数は、絵文字なども 1 文字と数える */
function parseText(value: unknown, field: string, maxLength: number): string {
  if (value === undefined || value === null) return '';
  // Postgres の text 型は NUL を保存できない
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
  return typeof value === 'object' && value !== null;
}
