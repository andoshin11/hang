import { Inject, Injectable, Logger } from '@nestjs/common';
import { and, or } from '@prisma/orm-postgres/orm-client';

import { ApiError } from '../errors.js';
import { GoogleMapService } from '../google-map/google-map.service.js';
import type { Tx } from '../prisma/db.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { findLink, type LinkDetailResponse, type LinkFilter, type LinkResponse } from './link-response.js';
import { normalizeUrl } from './normalize-url.js';
import type { RestaurantInput } from './requests.js';

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** PENDING のままこの時間を過ぎたら、途中で止まったとみなす。解析の上限（10 秒）より十分に長くする */
const STALE_AFTER_MS = 60_000;

@Injectable()
export class LinksService {
  private readonly logger = new Logger(LinksService.name);

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(GoogleMapService) private readonly googleMap: GoogleMapService,
  ) {}

  async register(input: string): Promise<{ link: LinkResponse; created: boolean }> {
    const { provider, originalUrl, normalizedUrl } = normalizeUrl(input);
    const { db } = this.prisma;

    const existing = await db.orm.public.SourceLink.where({ normalizedUrl }).select('id', 'originalUrl').first();
    if (existing) {
      const startedAt = provider === 'GOOGLE_MAP' ? await this.restart(existing.id) : undefined;
      if (startedAt) await this.resolve(existing.id, existing.originalUrl, startedAt);
      return { link: await this.read({ normalizedUrl }), created: false };
    }

    // 段階 2 で解析するのは Google Map だけ。ほかは解析せずに確認待ちにする
    const startedAt = provider === 'GOOGLE_MAP' ? new Date() : null;
    let created: { id: string } | undefined;
    try {
      created = await db.orm.public.SourceLink.select('id').create({
        provider,
        originalUrl,
        normalizedUrl,
        status: startedAt ? 'PENDING' : 'NEEDS_CONFIRMATION',
        resolveStartedAt: startedAt,
      });
    } catch (error) {
      // 同じ URL が同時に送られ、相手が先に登録した。解析も相手に任せる
      if (!isUniqueViolation(error, 'SourceLink_normalizedUrl_key')) throw error;
    }

    if (created && startedAt) await this.resolve(created.id, originalUrl, startedAt);
    return { link: await this.read({ normalizedUrl }), created: created !== undefined };
  }

  async get(id: string): Promise<LinkDetailResponse> {
    const link = UUID.test(id) ? await findLink(this.prisma.db, { id }) : null;
    if (!link) throw new ApiError('LINK_NOT_FOUND');

    // 確認後は候補と店舗が同じ place ID を持つ。取得は回数で課金されるため、1 回にまとめる
    const placeIds = new Set([...link.candidates, ...link.restaurants].map((item) => item.googlePlaceId));
    const places = new Map(
      await Promise.all(
        [...placeIds].map(async (placeId) => [placeId, placeId && (await this.googleMap.getPlace(placeId))] as const),
      ),
    );
    const withPlace = <T extends { googlePlaceId: string | null }>(item: T) => ({
      ...item,
      place: places.get(item.googlePlaceId) || null,
    });
    return {
      ...link,
      candidates: link.candidates.map(withPlace),
      restaurants: link.restaurants.map(withPlace),
    };
  }

  /**
   * 失敗したリンクと、途中で止まったリンクの解析をやり直せるようにし、開始日時を返す。
   * 条件の確認と更新を 1 つの UPDATE で行うため、同時に呼ばれても、やり直すのは片方だけになる
   */
  private async restart(id: string): Promise<Date | undefined> {
    const startedAt = new Date();
    const staleBefore = new Date(startedAt.getTime() - STALE_AFTER_MS);
    const updated = await this.prisma.db.orm.public.SourceLink.where({ id })
      .where((link) =>
        or(link.status.eq('FAILED'), and(link.status.eq('PENDING'), link.resolveStartedAt.lt(staleBefore))),
      )
      .updateAndCount({ status: 'PENDING', failureReason: null, resolveStartedAt: startedAt });
    return updated > 0 ? startedAt : undefined;
  }

  /** 外部と通信して候補を出し、結果を保存する。通信はトランザクションの外で行う */
  private async resolve(id: string, url: string, startedAt: Date): Promise<void> {
    const resolution = await this.googleMap.resolve(url);
    const failed = resolution.status === 'FAILED';
    if (failed) this.logger.warn(`リンクの解析に失敗しました: id=${id} reason=${resolution.failureReason}`);

    await this.prisma.db.transaction(async (tx) => {
      // その間に別の解析が始まっていたり、確認まで終わっていたりしたら、何も書き込まない
      const updated = await tx.orm.public.SourceLink.where({ id, status: 'PENDING', resolveStartedAt: startedAt })
        .updateAndCount({ status: resolution.status, failureReason: failed ? resolution.failureReason : null });
      if (updated === 0) return;

      await tx.orm.public.LinkCandidate.where({ sourceLinkId: id }).deleteAll();
      for (const candidate of failed ? [] : resolution.candidates) {
        await tx.orm.public.LinkCandidate.create({ sourceLinkId: id, ...candidate });
      }
    });
  }

  private async read(filter: LinkFilter): Promise<LinkResponse> {
    const link = await findLink(this.prisma.db, filter);
    if (!link) throw new Error('リンクを読み出せませんでした');
    return link;
  }

  async confirm(id: string, inputs: RestaurantInput[]): Promise<LinkResponse> {
    if (!UUID.test(id)) throw new ApiError('LINK_NOT_FOUND');

    return this.prisma.db.transaction(async (tx) => {
      await markAsConfirmed(tx, id);
      const restaurantIds = [
        ...(await saveCandidates(tx, id, inputs)),
        ...(await saveManualRestaurants(tx, inputs)),
      ];
      for (const restaurantId of restaurantIds) {
        await tx.orm.public.RestaurantLink.create({ restaurantId, sourceLinkId: id });
      }

      const link = await findLink(tx, { id });
      if (!link) throw new Error('確認したリンクを読み出せませんでした');
      return link;
    });
  }
}

/** 状態の確認と更新を 1 つの UPDATE で行う。同時に呼ばれても、更新できるのは片方だけになる */
async function markAsConfirmed(tx: Tx, id: string): Promise<void> {
  const updated = await tx.orm.public.SourceLink.where({ id })
    .where((link) => link.status.in(['NEEDS_CONFIRMATION', 'FAILED']))
    .updateAndCount({ status: 'CONFIRMED' });
  if (updated > 0) return;

  const link = await tx.orm.public.SourceLink.where({ id }).select('status').first();
  if (!link) throw new ApiError('LINK_NOT_FOUND');
  throw new ApiError(link.status === 'CONFIRMED' ? 'LINK_ALREADY_CONFIRMED' : 'LINK_NOT_READY');
}

async function saveCandidates(tx: Tx, sourceLinkId: string, inputs: RestaurantInput[]): Promise<string[]> {
  const ids = inputs.flatMap((input) => (input.type === 'candidate' ? [input.candidateId] : []));
  if (ids.length === 0) return [];
  if (!ids.every((id) => UUID.test(id))) throw new ApiError('CANDIDATE_NOT_FOUND');

  // 同じ店舗を含む別のリンクが同時に確認されてもデッドロックしないように、保存の順序をそろえる
  const candidates = await tx.orm.public.LinkCandidate.where({ sourceLinkId })
    .where((candidate) => candidate.id.in(ids))
    .orderBy((candidate) => candidate.googlePlaceId.asc())
    .all();
  if (candidates.length !== ids.length) throw new ApiError('CANDIDATE_NOT_FOUND');

  const restaurantIds: string[] = [];
  for (const { googlePlaceId, createdAt } of candidates) {
    // 同じ place ID の店舗があれば、何も変えずにその店舗を使う
    const restaurant = await tx.orm.public.Restaurant.select('id').upsert({
      create: { googlePlaceId, placeIdRefreshedAt: createdAt },
      update: {},
      conflictOn: ['googlePlaceId'],
    });
    restaurantIds.push(restaurant.id);
  }
  return restaurantIds;
}

async function saveManualRestaurants(tx: Tx, inputs: RestaurantInput[]): Promise<string[]> {
  const restaurantIds: string[] = [];
  for (const input of inputs) {
    if (input.type !== 'manual') continue;
    const restaurant = await tx.orm.public.Restaurant.select('id').create({
      name: input.name,
      address: input.address,
    });
    restaurantIds.push(restaurant.id);
  }
  return restaurantIds;
}

function isUniqueViolation(error: unknown, constraint: string): boolean {
  return (
    error instanceof Error &&
    'sqlState' in error &&
    error.sqlState === '23505' &&
    'constraint' in error &&
    error.constraint === constraint
  );
}
