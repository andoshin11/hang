import { Inject, Injectable } from '@nestjs/common';

import { ApiError } from '../errors.js';
import type { Tx } from '../prisma/db.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { findLink, type LinkResponse } from './link-response.js';
import { normalizeUrl } from './normalize-url.js';
import type { RestaurantInput } from './requests.js';

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

@Injectable()
export class LinksService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  async register(input: string): Promise<{ link: LinkResponse; created: boolean }> {
    const { provider, originalUrl, normalizedUrl } = normalizeUrl(input);
    const { db } = this.prisma;

    const existing = await findLink(db, { normalizedUrl });
    if (existing) return { link: existing, created: false };

    let created = true;
    try {
      // 段階 1 には解析処理がないため、PENDING を経ずに確認待ちで登録する
      await db.orm.public.SourceLink.create({
        provider,
        originalUrl,
        normalizedUrl,
        status: 'NEEDS_CONFIRMATION',
      });
    } catch (error) {
      // 同じ URL が同時に送られ、相手が先に登録した
      if (!isUniqueViolation(error, 'SourceLink_normalizedUrl_key')) throw error;
      created = false;
    }

    const link = await findLink(db, { normalizedUrl });
    if (!link) throw new Error('登録したリンクを読み出せませんでした');
    return { link, created };
  }

  async get(id: string): Promise<LinkResponse> {
    const link = UUID.test(id) ? await findLink(this.prisma.db, { id }) : null;
    if (!link) throw new ApiError('LINK_NOT_FOUND');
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
