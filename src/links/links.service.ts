import { Inject, Injectable, Logger } from '@nestjs/common';
import { and, or } from '@prisma/orm-postgres/orm-client';

import { ApiError } from '../errors.js';
import { GoogleMapService } from '../google-map/google-map.service.js';
import { InstagramService } from '../instagram/instagram.service.js';
import type { Tx } from '../prisma/db.js';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  type EmbedResponse,
  findLink,
  type LinkDetailResponse,
  type LinkFilter,
  type LinkResponse,
} from './link-response.js';
import { normalizeUrl } from './normalize-url.js';
import type { RestaurantInput } from './requests.js';
import { saveRestaurants } from './save-restaurants.js';
import { UUID } from './uuid.js';

/** PENDING のままこの時間を過ぎたら、途中で止まったとみなす。解析の上限（10 秒）より十分に長くする */
const STALE_AFTER_MS = 60_000;

@Injectable()
export class LinksService {
  private readonly logger = new Logger(LinksService.name);

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(GoogleMapService) private readonly googleMap: GoogleMapService,
    @Inject(InstagramService) private readonly instagram: InstagramService,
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

    // 取得は回数で課金されるため、表示に要るものだけにする。確認後は候補を選び直さず、
    // 店名を自社の DB に持つ店舗はその店名を表示する
    const confirmed = link.status === 'CONFIRMED';
    const [candidates, restaurants] = await Promise.all([
      Promise.all(link.candidates.map((item) => this.withPlace(item, !confirmed))),
      Promise.all(link.restaurants.map((item) => this.withPlace(item, item.name === null))),
    ]);
    return { ...link, candidates, restaurants };
  }

  /** 投稿の埋め込みを返す。取得できなくても、リンクの状態は変えない */
  async getEmbed(id: string): Promise<EmbedResponse> {
    const link = UUID.test(id)
      ? await this.prisma.db.orm.public.SourceLink.where({ id }).select('id', 'provider', 'normalizedUrl').first()
      : null;
    if (!link) throw new ApiError('LINK_NOT_FOUND');
    if (link.provider !== 'INSTAGRAM') throw new ApiError('EMBED_NOT_SUPPORTED');

    const embed = await this.instagram.getEmbed(link.normalizedUrl);
    if (embed.reason !== null) {
      // 投稿の URL、応答の本文、エラーの文面は出さない
      this.logger.warn(
        `埋め込みを取得できませんでした: id=${link.id} reason=${embed.reason} status=${embed.httpStatus ?? '-'} code=${embed.metaCode ?? '-'}`,
      );
    }
    return { html: embed.html, reason: embed.reason };
  }

  private async withPlace<T extends { googlePlaceId: string | null }>(item: T, needed: boolean) {
    const place = needed && item.googlePlaceId ? await this.googleMap.getPlace(item.googlePlaceId) : null;
    return { ...item, place };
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

    const { link, conflicts } = await this.prisma.db.transaction(async (tx) => {
      await markAsConfirmed(tx, id);
      const { restaurantIds, conflicts } = await saveRestaurants(tx, id, inputs);
      for (const restaurantId of restaurantIds) {
        await tx.orm.public.RestaurantLink.create({ restaurantId, sourceLinkId: id });
      }

      const link = await findLink(tx, { id });
      if (!link) throw new Error('確認したリンクを読み出せませんでした');
      return { link, conflicts };
    });

    // 店舗の統合機能が要るかの判断に使う。取り消した確認を数えないよう、確定した後に出す。
    // 店名・住所・位置・リンクは出さない
    if (conflicts.separateRestaurants > 0 || conflicts.differentOvertureId > 0) {
      this.logger.log(
        `店舗の外部 ID の食い違い: separateRestaurants=${conflicts.separateRestaurants} differentOvertureId=${conflicts.differentOvertureId}`,
      );
    }
    return link;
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

function isUniqueViolation(error: unknown, constraint: string): boolean {
  return (
    error instanceof Error &&
    'sqlState' in error &&
    error.sqlState === '23505' &&
    'constraint' in error &&
    error.constraint === constraint
  );
}
