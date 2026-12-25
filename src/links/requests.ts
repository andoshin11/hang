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

export type RestaurantInput = CandidateSelection | ManualRestaurant;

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
  const candidateIds = restaurants.flatMap((r) => (r.type === 'candidate' ? [r.candidateId] : []));
  if (new Set(candidateIds).size !== candidateIds.length) {
    throw new ApiError('INVALID_REQUEST', '同じ候補が 2 回指定されています');
  }
  return restaurants;
}

function parseRestaurant(item: unknown): RestaurantInput {
  if (isObject(item) && item['type'] === 'candidate') {
    if (typeof item['candidateId'] !== 'string') {
      throw new ApiError('INVALID_REQUEST', 'candidateId は必須です');
    }
    // UUID は大文字でも同じ値を指すため、重複を見つけられるようにそろえる
    return { type: 'candidate', candidateId: item['candidateId'].toLowerCase() };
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
  throw new ApiError('INVALID_REQUEST', 'type は candidate か manual を指定してください');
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
