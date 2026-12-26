import type { Place } from '../google-map/places-client.js';
import type { Embed } from '../instagram/instagram.service.js';
import type { Db, Tx } from '../prisma/db.js';
import type { LinkProvider } from './normalize-url.js';

export type LinkStatus = 'PENDING' | 'NEEDS_CONFIRMATION' | 'CONFIRMED' | 'FAILED';

export interface LinkResponse {
  id: string;
  provider: LinkProvider;
  originalUrl: string;
  normalizedUrl: string;
  status: LinkStatus;
  failureReason: string | null;
  candidates: { id: string; googlePlaceId: string; confidence: number | null }[];
  restaurants: {
    id: string;
    googlePlaceId: string | null;
    overtureId: string | null;
    name: string | null;
    address: string | null;
    latitude: number | null;
    longitude: number | null;
    confirmedAt: string;
  }[];
  createdAt: string;
}

type WithPlace<T> = T & { place: Place | null };

/** 表示用の店名・住所を加えた形。`GET /links/:id` だけが返す */
export interface LinkDetailResponse extends LinkResponse {
  candidates: WithPlace<LinkResponse['candidates'][number]>[];
  restaurants: WithPlace<LinkResponse['restaurants'][number]>[];
}

/** `GET /links/:id/embed` の応答。表示できないときは `html` を null にして理由を入れる */
export type EmbedResponse = Pick<Embed, 'html' | 'reason'>;

export type LinkFilter = { id: string } | { normalizedUrl: string };

export async function findLink({ orm }: Pick<Db | Tx, 'orm'>, filter: LinkFilter): Promise<LinkResponse | null> {
  const link = await orm.public.SourceLink.where(filter)
    .include('candidates', (candidate) =>
      candidate
        .select('id', 'googlePlaceId', 'confidence')
        .orderBy([(c) => c.confidence.desc({ nulls: 'last' }), (c) => c.createdAt.asc(), (c) => c.id.asc()]),
    )
    .include('restaurants', (restaurantLink) =>
      restaurantLink
        .select('confirmedAt')
        .orderBy([(r) => r.confirmedAt.asc(), (r) => r.restaurantId.asc()])
        .include('restaurant', (restaurant) =>
          restaurant.select('id', 'googlePlaceId', 'overtureId', 'name', 'address', 'latitude', 'longitude'),
        ),
    )
    .first();
  if (!link) return null;

  return {
    id: link.id,
    provider: link.provider,
    originalUrl: link.originalUrl,
    normalizedUrl: link.normalizedUrl,
    status: link.status,
    failureReason: link.failureReason,
    candidates: link.candidates,
    restaurants: link.restaurants.map(({ confirmedAt, restaurant }) => ({
      // 外部キー制約があるため、店舗は必ずある
      ...restaurant!,
      confirmedAt: confirmedAt.toISOString(),
    })),
    createdAt: link.createdAt.toISOString(),
  };
}
