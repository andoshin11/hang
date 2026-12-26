import { param } from '@prisma/orm-postgres/runtime';

import { ApiError } from '../errors.js';
import { joinAddress } from '../places/places.service.js';
import type { Tx } from '../prisma/db.js';
import { candidateIdsOf, type OvertureSelection, type RestaurantInput } from './requests.js';
import { UUID } from './uuid.js';

/** 外部 ID が食い違った件数 */
export interface Conflicts {
  /** overtureId と googlePlaceId が、それぞれ別の店舗と一致した */
  separateRestaurants: number;
  /** googlePlaceId だけが一致し、その店舗に別の overtureId が入っていた */
  differentOvertureId: number;
}

interface Candidate {
  id: string;
  googlePlaceId: string;
  createdAt: Date;
}

/** 店名・住所・位置。値は、ユーザーの入力値か Overture の値に限る */
interface Details {
  name: string;
  address: string | null;
  latitude: number;
  longitude: number;
}

/** 確認された店舗を保存し、リンクと紐付ける店舗の ID を重複なく返す */
export async function saveRestaurants(
  tx: Tx,
  sourceLinkId: string,
  inputs: RestaurantInput[],
): Promise<{ restaurantIds: string[]; conflicts: Conflicts }> {
  const candidates = await findCandidates(tx, sourceLinkId, candidateIdsOf(inputs));
  const selections = inputs.filter((input) => input.type === 'overture');
  const places = await findPlaces(tx, selections);
  await lockExternalIds(tx, [
    ...selections.map(({ overtureId }) => `overture:${overtureId}`),
    ...[...candidates.values()].map(({ googlePlaceId }) => `google:${googlePlaceId}`),
  ]);

  // 別々に指定された店舗が、保存済みの同じ店舗に行き着くことがある。紐付けは 1 件にまとめる
  const restaurantIds = new Set<string>();
  const conflicts: Conflicts = { separateRestaurants: 0, differentOvertureId: 0 };
  const selectedIds = new Set(inputs.flatMap((input) => (input.type === 'candidate' ? [input.candidateId] : [])));
  for (const candidate of candidates.values()) {
    if (selectedIds.has(candidate.id)) restaurantIds.add(await saveCandidate(tx, candidate));
  }
  for (const input of inputs) {
    if (input.type !== 'manual') continue;
    const { name, address } = input;
    const restaurant = await tx.orm.public.Restaurant.select('id').create({ name, address });
    restaurantIds.add(restaurant.id);
  }
  for (const { overtureId, candidateId, name, address } of selections) {
    const place = places.get(overtureId)!;
    const details = { ...place, name: name ?? place.name, address: address ?? place.address };
    const candidate = candidateId === null ? undefined : candidates.get(candidateId)!;
    restaurantIds.add(await saveOverturePlace(tx, overtureId, details, candidate, conflicts));
  }
  return { restaurantIds: [...restaurantIds], conflicts };
}

/** 指定された候補を ID ごとに返す。1 件でも、このリンクの候補でなければ失敗にする */
async function findCandidates(tx: Tx, sourceLinkId: string, ids: string[]): Promise<Map<string, Candidate>> {
  if (ids.length === 0) return new Map();
  if (!ids.every((id) => UUID.test(id))) throw new ApiError('CANDIDATE_NOT_FOUND');

  const candidates = await tx.orm.public.LinkCandidate.where({ sourceLinkId })
    .where((candidate) => candidate.id.in(ids))
    .select('id', 'googlePlaceId', 'createdAt')
    .orderBy((candidate) => candidate.googlePlaceId.asc())
    .all();
  if (candidates.length !== ids.length) throw new ApiError('CANDIDATE_NOT_FOUND');
  return new Map(candidates.map((candidate) => [candidate.id, candidate]));
}

/** 指定された Overture の店舗を ID ごとに返す。検索に出なくなった店舗（missingSince）も、行があれば使える */
async function findPlaces(tx: Tx, selections: OvertureSelection[]): Promise<Map<string, Details>> {
  const ids = selections.map(({ overtureId }) => overtureId);
  if (ids.length === 0) return new Map();
  if (!ids.every((id) => UUID.test(id))) throw new ApiError('PLACE_NOT_FOUND');

  const places = await tx.orm.public.OverturePlace.where((place) => place.id.in(ids))
    .select('id', 'name', 'address', 'locality', 'latitude', 'longitude')
    .all();
  if (places.length !== ids.length) throw new ApiError('PLACE_NOT_FOUND');
  return new Map(
    places.map(({ id, name, address, locality, latitude, longitude }) => [
      id,
      { name, address: joinAddress(locality, address), latitude, longitude },
    ]),
  );
}

/**
 * 同じ外部 ID を使う確認を、トランザクションが終わるまで 1 つずつ進める。
 * overtureId と googlePlaceId の両方で既存の店舗を探してから書き込むため、一意制約だけでは、
 * 同時の確認の片方が失敗する。店舗への書き込みの前に、すべてのロックを決まった順に取るので、デッドロックしない
 */
async function lockExternalIds(tx: Tx, keys: string[]): Promise<void> {
  if (keys.length === 0) return;
  const { raw } = tx;
  // ハッシュが衝突しても順序が崩れないよう、ハッシュの順に取る
  await tx.execute(
    raw.sql`SELECT pg_advisory_xact_lock(locks.key) FROM (
      SELECT DISTINCT hashtextextended(ids.id, 0) AS key
      FROM json_array_elements_text(${param(JSON.stringify(keys), { codecId: 'pg/text@1' })}::text::json) AS ids(id)
      ORDER BY key
    ) AS locks`
      .affectedCount()
      .build(),
  );
}

async function saveCandidate(tx: Tx, { googlePlaceId, createdAt }: Candidate): Promise<string> {
  // 同じ place ID の店舗があれば、何も変えずにその店舗を使う
  const restaurant = await tx.orm.public.Restaurant.select('id').upsert({
    create: { googlePlaceId, placeIdRefreshedAt: createdAt },
    update: {},
    conflictOn: ['googlePlaceId'],
  });
  return restaurant.id;
}

/** 既存の店舗を overtureId、googlePlaceId の順に探し、なければ作る。すでに入っている値は置き換えない */
async function saveOverturePlace(
  tx: Tx,
  overtureId: string,
  details: Details,
  candidate: Candidate | undefined,
  conflicts: Conflicts,
): Promise<string> {
  const { Restaurant } = tx.orm.public;
  const googleId = candidate && { googlePlaceId: candidate.googlePlaceId, placeIdRefreshedAt: candidate.createdAt };
  const byOverture = await Restaurant.where({ overtureId }).select('id', 'googlePlaceId').first();
  const byGoogle = candidate && (await Restaurant.where({ googlePlaceId: candidate.googlePlaceId }).first());

  if (byOverture) {
    if (byGoogle && byGoogle.id !== byOverture.id) {
      conflicts.separateRestaurants += 1;
    } else if (googleId && byOverture.googlePlaceId === null) {
      await Restaurant.where({ id: byOverture.id }).updateAndCount(googleId);
    }
    return byOverture.id;
  }

  if (byGoogle) {
    if (byGoogle.overtureId !== null) {
      conflicts.differentOvertureId += 1;
      return byGoogle.id;
    }
    await Restaurant.where({ id: byGoogle.id }).updateAndCount({
      overtureId,
      name: byGoogle.name ?? details.name,
      address: byGoogle.address ?? details.address,
      // 位置は組で持つので、片方だけが空になることはない
      latitude: byGoogle.latitude ?? details.latitude,
      longitude: byGoogle.longitude ?? details.longitude,
    });
    return byGoogle.id;
  }

  const created = await Restaurant.select('id').create({ overtureId, ...googleId, ...details });
  return created.id;
}
