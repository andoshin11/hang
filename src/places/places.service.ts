import { Inject, Injectable } from '@nestjs/common';
import { param } from '@prisma/orm-postgres/runtime';

import { PrismaService } from '../prisma/prisma.service.js';
import type { Near, PlaceSearch } from './requests.js';

export interface PlaceResponse {
  id: string;
  name: string;
  address: string | null;
  latitude: number;
  longitude: number;
  category: string | null;
  distanceMeters: number | null;
  operatingStatus: string | null;
}

const MAX_RESULTS = 20;
/** まとめる前に取り出す件数。まとめて 20 件を下回ったら、増やして取り直す */
const FIRST_WINDOW = 60;
const WINDOW_GROWTH = 4;
/** 検索語がないときに、最初に見る半径（m）と、広げる倍率 */
const FIRST_RING_METERS = 500;
const RING_GROWTH = 4;
/** 同じ店名でこの距離以内にあるものは、1 件にまとめる */
const DUPLICATE_METERS = 50;
const EARTH_RADIUS_METERS = 6_371_008.8;
/** 緯度 1 度あたりの距離。範囲の絞り込みに使う。実際の距離は後で計算し直す */
const METERS_PER_DEGREE = (Math.PI * EARTH_RADIUS_METERS) / 180;

/**
 * 検索用の店名をつなげるときの区切り。toSearchName は制御文字を除くので、店名にも検索語にも現れない。
 * 区切りをまたいで、別名の末尾と次の別名の先頭に一致することはない。
 */
const SEPARATOR = '\u001f';

/** 数値のリテラルは整数と推論されるため、型を明示して渡す。SQL の側でも型を付ける（Postgres は文脈から型を推論する） */
const float = (value: number) => param(value, { codecId: 'pg/float8@1' });
const text = (value: string) => param(value, { codecId: 'pg/text@1' });

interface Bounds {
  minLatitude: number;
  maxLatitude: number;
  minLongitude: number;
  maxLongitude: number;
}

@Injectable()
export class PlacesService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  async search(search: PlaceSearch): Promise<PlaceResponse[]> {
    const { near } = search;
    // 検索語がなければ距離だけで並ぶ。狭い半径で window 件そろえば、それが半径全体でも近い順の先頭になるので、
    // 狭い半径から広げる。都心で半径を広く取ったときに、範囲の全件を読まずに済む
    let ring = near && !search.name ? Math.min(FIRST_RING_METERS, near.radiusMeters) : undefined;
    let window = FIRST_WINDOW;
    for (;;) {
      const rows = await this.query(search, window, ring);
      const visible = rows.filter((row) => !row.duplicate);
      if (visible.length >= MAX_RESULTS) return visible.slice(0, MAX_RESULTS).map(toResponse);
      if (rows.length === window) {
        window *= WINDOW_GROWTH;
      } else if (near && ring !== undefined && ring < near.radiusMeters) {
        ring = Math.min(ring * RING_GROWTH, near.radiusMeters);
      } else {
        // 取り出した件数が上限に届かず、半径全体を見ているので、条件に合う店舗をすべて見ている
        return visible.map(toResponse);
      }
    }
  }

  /**
   * 条件に合う店舗を順位の順に window 件取り出す。ring を指定すると、地点からその距離以内の店舗だけを取り出す。
   * 同じ店名で 50 m 以内に、同じ条件に合い、優先する店舗があるものには duplicate を付ける。
   * 検索語全体が続けて現れる店舗を、すべての語を含むだけの店舗より優先し、同じなら confidence が高いものを優先する。
   */
  private async query(search: PlaceSearch, window: number, ring?: number) {
    const { raw } = this.prisma.db;
    const { name, terms, near, locality } = search;
    const joined = joinedNames(raw);

    const distance = near ? distanceFrom(raw, near) : raw.sql`NULL::float8`.returns('pg/float8@1');
    // 店舗の一覧と、まとめる相手の店舗の両方に使う条件
    const filter = raw.sql`(p."missingSince" IS NULL
      AND p."operatingStatus" IS DISTINCT FROM 'permanently_closed'
      AND ${name ? containsTerms(raw, joined, terms) : TRUE(raw)}
      AND ${locality ? raw.sql`p.locality = ${text(locality)}::text`.returns('pg/bool@1') : TRUE(raw)}
      AND ${near ? raw.sql`${distance} <= ${float(near.radiusMeters)}::float8`.returns('pg/bool@1') : TRUE(raw)})`.returns(
      'pg/bool@1',
    );
    // 検索語全体をつなげた name で、店名と別名のうち最もよく一致したもので決める。完全一致、前方一致、部分一致の順。
    // その後に、すべての語を含むだけの店舗を置く
    // 語が name そのものなら、条件に合う店舗は必ず name を含むので、調べ直さない
    const containsName =
      name && terms[0] !== name
        ? raw.sql`strpos(${joined}, ${text(name)}::text) > 0`.returns('pg/bool@1')
        : TRUE(raw);
    const rank = name
      ? raw.sql`CASE
          WHEN strpos(${joined}, ${text(SEPARATOR + name + SEPARATOR)}::text) > 0 THEN 0
          WHEN strpos(${joined}, ${text(SEPARATOR + name)}::text) > 0 THEN 1
          WHEN ${containsName} THEN 2
          ELSE 3 END`.returns('pg/int4@1')
      : raw.sql`0`.returns('pg/int4@1');

    const latitudeSpan = DUPLICATE_METERS / METERS_PER_DEGREE;
    // まとめる相手は、候補の店舗の周りだけをインデックスで探す
    const plan = raw.sql`
      WITH candidates AS (
        SELECT p.id, p.name, p.address, p.locality, p.latitude, p.longitude, p.category, p."operatingStatus",
               coalesce(p.confidence, -1) AS confidence, p."searchNames"[1] AS "duplicateKey",
               ${rank} AS rank, ${distance} AS distance
        FROM "OverturePlace" p
        WHERE ${near ? withinBounds(raw, { ...near, radiusMeters: ring ?? near.radiusMeters }) : TRUE(raw)}
          AND ${near && ring !== undefined ? raw.sql`${distance} <= ${float(ring)}::float8`.returns('pg/bool@1') : TRUE(raw)}
          AND ${filter}
        ORDER BY rank, distance, confidence DESC, id
        LIMIT ${param(window, { codecId: 'pg/int4@1' })}::int4
      )
      SELECT c.id::text, c.name, c.address, c.locality, c.latitude, c.longitude, c.category, c."operatingStatus",
             c.distance,
             EXISTS (
               SELECT FROM "OverturePlace" p
               WHERE p.latitude BETWEEN c.latitude - ${float(latitudeSpan)}::float8 AND c.latitude + ${float(latitudeSpan)}::float8
                 AND p.longitude BETWEEN c.longitude - ${float(latitudeSpan)}::float8 / greatest(cos(radians(c.latitude)), 0.01)
                                     AND c.longitude + ${float(latitudeSpan)}::float8 / greatest(cos(radians(c.latitude)), 0.01)
                 AND p."searchNames"[1] = c."duplicateKey"
                 AND p.id <> c.id
                 AND ${distanceToCandidate(raw)} <= ${float(DUPLICATE_METERS)}::float8
                 AND ((${containsName}, coalesce(p.confidence, -1)) > (c.rank < 3, c.confidence)
                   OR ((${containsName}, coalesce(p.confidence, -1)) = (c.rank < 3, c.confidence) AND p.id < c.id))
                 AND ${filter}
             ) AS duplicate
      FROM candidates c
      ORDER BY c.rank, c.distance, c.confidence DESC, c.id`
      .returnsRow({
        id: 'pg/text@1',
        name: 'pg/text@1',
        address: { codecId: 'pg/text@1', nullable: true },
        locality: { codecId: 'pg/text@1', nullable: true },
        latitude: 'pg/float8@1',
        longitude: 'pg/float8@1',
        category: { codecId: 'pg/text@1', nullable: true },
        operatingStatus: { codecId: 'pg/text@1', nullable: true },
        distance: { codecId: 'pg/float8@1', nullable: true },
        duplicate: 'pg/bool@1',
      })
      .build();
    try {
      // 1 回の検索は短いので、JIT のコンパイル（数十 ms）が割に合わない。
      // 実データでは、JIT を切ったほうがどの検索も同じか速かった
      return await this.prisma.db.transaction(async (tx) => {
        await tx.execute(raw.sql`SET LOCAL jit = off`.affectedCount().build());
        return tx.query(plan);
      });
    } catch (error) {
      // DB のエラーの文面には、渡した値が入ることがある。検索語と位置をログに残さないよう、文面を捨てる。
      // cause に付けても、ログに出すときに値が漏れるので付けない
      const code = isObject(error) && typeof error['sqlState'] === 'string' ? error['sqlState'] : 'unknown';
      // eslint-disable-next-line preserve-caught-error -- 上の理由で、元のエラーを付けない
      throw new Error(`店舗の検索に失敗しました（SQLSTATE ${code}）`);
    }
  }
}

type Raw = PrismaService['db']['raw'];

function TRUE(raw: Raw) {
  return raw.sql`true`.returns('pg/bool@1');
}

/** p の店名と別名を、前後と間に区切りを入れてつなげる */
function joinedNames(raw: Raw) {
  return raw.sql`(${text(SEPARATOR)}::text || array_to_string(p."searchNames", ${text(SEPARATOR)}::text) || ${text(SEPARATOR)}::text)`.returns(
    'pg/text@1',
  );
}

/**
 * joined が、すべての語を含むか。語ごとに別の別名と一致してもよい。
 * 語は 1 つの値にまとめて渡す。語が増えても SQL は大きくならず、店名をつなげる計算も店舗ごとに 1 回で済む
 */
function containsTerms(raw: Raw, joined: ReturnType<typeof joinedNames>, terms: readonly string[]) {
  // % _ \ は、ワイルドカードではなくその文字として比べる
  const patterns = terms.map((term) => `%${term.replace(/[\\%_]/g, '\\$&')}%`).join(SEPARATOR);
  return raw.sql`${joined} LIKE ALL (string_to_array(${text(patterns)}::text, ${text(SEPARATOR)}::text))`.returns(
    'pg/bool@1',
  );
}

/** p の店舗から、指定した地点までの距離（m） */
function distanceFrom(raw: Raw, near: Near) {
  return raw.sql`(2 * ${float(EARTH_RADIUS_METERS)}::float8 * asin(sqrt(
    power(sin(radians(p.latitude - ${float(near.latitude)}::float8) / 2), 2)
    + cos(radians(${float(near.latitude)}::float8)) * cos(radians(p.latitude)) * power(sin(radians(p.longitude - ${float(near.longitude)}::float8) / 2), 2)
  )))`.returns('pg/float8@1');
}

/** p の店舗から、候補の店舗 c までの距離（m） */
function distanceToCandidate(raw: Raw) {
  return raw.sql`(2 * ${float(EARTH_RADIUS_METERS)}::float8 * asin(sqrt(
    power(sin(radians(p.latitude - c.latitude) / 2), 2)
    + cos(radians(c.latitude)) * cos(radians(p.latitude)) * power(sin(radians(p.longitude - c.longitude) / 2), 2)
  )))`.returns('pg/float8@1');
}

/** 半径を囲む緯度経度の範囲。インデックスで絞るために使い、半径の判定は実際の距離で行う */
function withinBounds(raw: Raw, near: Near) {
  const bounds = boundsOf(near);
  return raw.sql`(p.latitude BETWEEN ${float(bounds.minLatitude)}::float8 AND ${float(bounds.maxLatitude)}::float8
    AND p.longitude BETWEEN ${float(bounds.minLongitude)}::float8 AND ${float(bounds.maxLongitude)}::float8)`.returns(
    'pg/bool@1',
  );
}

function boundsOf({ latitude, longitude, radiusMeters }: Near): Bounds {
  const latitudeSpan = radiusMeters / METERS_PER_DEGREE;
  const minLatitude = latitude - latitudeSpan;
  const maxLatitude = latitude + latitudeSpan;
  const cos = Math.cos((Math.max(Math.abs(minLatitude), Math.abs(maxLatitude)) * Math.PI) / 180);
  const longitudeSpan = cos > 0 ? latitudeSpan / cos : Infinity;
  // 極の近くと、経度 180 度をまたぐ範囲では、経度で絞らない
  if (longitude - longitudeSpan < -180 || longitude + longitudeSpan > 180 || maxLatitude >= 90 || minLatitude <= -90) {
    return { minLatitude, maxLatitude, minLongitude: -180, maxLongitude: 180 };
  }
  return {
    minLatitude,
    maxLatitude,
    minLongitude: longitude - longitudeSpan,
    maxLongitude: longitude + longitudeSpan,
  };
}

interface Row {
  id: string;
  name: string;
  address: string | null;
  locality: string | null;
  latitude: number;
  longitude: number;
  category: string | null;
  operatingStatus: string | null;
  distance: number | null;
}

function toResponse(row: Row): PlaceResponse {
  return {
    id: row.id,
    name: row.name,
    address: joinAddress(row.locality, row.address),
    latitude: row.latitude,
    longitude: row.longitude,
    category: row.category,
    distanceMeters: row.distance === null ? null : Math.round(row.distance),
    operatingStatus: row.operatingStatus,
  };
}

/** 市区町村と番地をつなげる。番地の側に市区町村が入っていれば、つなげない */
export function joinAddress(locality: string | null, address: string | null): string | null {
  if (!locality) return address || null;
  if (!address) return locality;
  return address.includes(locality) ? address : `${locality} ${address}`;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}
