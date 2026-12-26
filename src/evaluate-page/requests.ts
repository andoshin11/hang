import { ApiError } from '../errors.js';
import { parseConfirmRequest, type RestaurantInput } from '../links/requests.js';
import { UUID } from '../links/uuid.js';
import type { NameSource, Timing } from './records.js';

const MAX_COMMENT_LENGTH = 500;
/** 閉じずに置いたページの時間として、ありうる上限 */
const MAX_DURATION_MS = 30 * 24 * 60 * 60 * 1000;

const NAME_SOURCES: readonly unknown[] = ['TEXT', 'MEDIA', 'OPENED', 'UNKNOWN'] satisfies NameSource[];
const EMBED_FAILURES: readonly unknown[] = [
  // サーバーが Meta から受け取った結果
  'NOT_EMBEDDABLE',
  'TEMPORARILY_UNAVAILABLE',
  // 画面の側の失敗
  'NOT_RENDERED',
  'SCRIPT_UNAVAILABLE',
  'TIMEOUT',
  'REQUEST_FAILED',
];

export type Body = Record<string, unknown>;

export function parseBody(body: unknown): Body {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) throw new ApiError('INVALID_REQUEST');
  return body as Body;
}

export function parseEvaluator(body: Body): number {
  return parseInteger(body['evaluator'], 'evaluator', 1, 999);
}

export function parseUuid(body: Body, field: string): string {
  const value = body[field];
  if (typeof value !== 'string' || !UUID.test(value)) throw invalid(field);
  return value.toLowerCase();
}

export function parseEmbedResult(body: Body): { shown: boolean; reason: string | null; elapsedMs: number } {
  const { shown } = body;
  const reason = body['reason'] ?? null;
  if (typeof shown !== 'boolean') throw invalid('shown');
  if (shown ? reason !== null : !EMBED_FAILURES.includes(reason)) throw invalid('reason');
  return { shown, reason: reason as string | null, elapsedMs: parseDuration(body['elapsedMs'], 'elapsedMs') };
}

export function parseTiming(body: Body): Timing | null {
  // 投稿の表示が終わる前に保存した
  if (body['timing'] === null) return null;
  const timing = parseBody(body['timing']);
  const elapsedMs = parseDuration(timing['elapsedMs'], 'elapsedMs');
  return { elapsedMs, hiddenMs: parseInteger(timing['hiddenMs'], 'hiddenMs', 0, elapsedMs) };
}

/** 確認 API の検査をそのまま使い、そのうえで、評価で使う形（検索結果の店舗と、店名だけの手入力）に限る */
export function parseRestaurants(body: Body): RestaurantInput[] {
  const restaurants = parseConfirmRequest({ restaurants: body['restaurants'] });
  for (const item of restaurants) {
    const allowed =
      item.type === 'overture'
        ? item.candidateId === null && item.name === null && item.address === null
        : item.type === 'manual' && item.address === null;
    if (!allowed) throw invalid('restaurants');
  }
  return restaurants;
}

export function parseAnswer(body: Body): { nameFoundIn: NameSource; postSeen: boolean } {
  const { nameFoundIn, postSeen } = body;
  if (!NAME_SOURCES.includes(nameFoundIn)) throw invalid('nameFoundIn');
  if (typeof postSeen !== 'boolean') throw invalid('postSeen');
  return { nameFoundIn: nameFoundIn as NameSource, postSeen };
}

export function parseFinal(body: Body): { score: number; comment: string } {
  const comment = body['comment'] ?? '';
  if (typeof comment !== 'string') throw invalid('comment');
  const text = comment.trim();
  if ([...text].length > MAX_COMMENT_LENGTH) {
    throw new ApiError('INVALID_REQUEST', `一言は ${MAX_COMMENT_LENGTH} 文字までです`);
  }
  return { score: parseInteger(body['score'], 'score', 1, 5), comment: text };
}

function parseDuration(value: unknown, field: string): number {
  return parseInteger(value, field, 0, MAX_DURATION_MS);
}

function parseInteger(value: unknown, field: string, min: number, max: number): number {
  if (!Number.isInteger(value) || (value as number) < min || (value as number) > max) throw invalid(field);
  return value as number;
}

function invalid(field: string): ApiError {
  return new ApiError('INVALID_REQUEST', `${field} の形式が正しくありません`);
}
