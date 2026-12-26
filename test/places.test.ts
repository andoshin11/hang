import 'reflect-metadata';

import type { Server } from 'node:http';

import type { INestApplication, LoggerService } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Client } from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';

import { AppModule } from '../src/app.module.js';
import { GOOGLE_MAP_OPTIONS } from '../src/google-map/options.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { toSearchNames } from '../src/overture/search-name.js';
import type { PlaceResponse } from '../src/places/places.service.js';
import { FakeGoogle } from './fake-google.js';

/** 架空の地点。店舗はこの周りに置く */
const ORIGIN = { latitude: 35.0, longitude: 135.0 };
/** 緯度 1 m あたりの度 */
const METER = 1 / 111_195;

let app: INestApplication<Server>;
let prisma: PrismaService;
let sql: Client;
const google = new FakeGoogle();
let logs: string[] = [];

const log = (...args: unknown[]) => void logs.push(args.map(String).join(' '));
const logger: LoggerService = { log, error: log, warn: log, debug: log, verbose: log, fatal: log };

beforeAll(async () => {
  process.env['DATABASE_URL'] = inject('databaseUrl');
  const module = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(GOOGLE_MAP_OPTIONS)
    .useValue(google.options)
    .compile();
  app = module.createNestApplication<INestApplication<Server>>({ logger });
  await app.init();
  prisma = app.get(PrismaService);
  sql = new Client({ connectionString: inject('databaseUrl') });
  await sql.connect();
});

afterAll(async () => {
  await sql?.end();
  await app?.close();
});

beforeEach(async () => {
  await sql.query('TRUNCATE "OverturePlace"');
  google.reset();
  logs = [];
});

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

interface Place {
  name: string;
  aliases?: string[];
  /** ORIGIN から北へ何 m か */
  north?: number;
  /** ORIGIN から東へ何 m か */
  east?: number;
  address?: string | null;
  locality?: string | null;
  category?: string | null;
  confidence?: number | null;
  operatingStatus?: string | null;
  missingSince?: string | null;
}

async function insert(n: number, place: Place): Promise<void> {
  await insertAll([[n, place]]);
}

/** 1 回の INSERT でまとめて入れる */
async function insertAll(places: [number, Place][]): Promise<void> {
  const columns = 11;
  const rows = places.map((_, row) => {
    const at = (column: number) => `$${row * columns + column}`;
    return `(${at(1)}, ${at(2)}, ${at(3)}, ${at(4)}, ${at(5)}, ${at(6)}, ${at(7)}, ${at(8)}, ${at(9)}, ${at(10)}, '{meta}', '2026-12-16.0', ${at(11)})`;
  });
  const values = places.flatMap(([n, place]) => {
    const { north = 0, east = 0 } = place;
    return [
      id(n),
      place.name,
      toSearchNames([place.name, ...(place.aliases ?? [])]),
      place.address ?? null,
      place.locality ?? null,
      ORIGIN.latitude + north * METER,
      ORIGIN.longitude + (east * METER) / Math.cos((ORIGIN.latitude * Math.PI) / 180),
      place.category === undefined ? 'restaurant' : place.category,
      place.confidence === undefined ? 0.5 : place.confidence,
      place.operatingStatus ?? null,
      place.missingSince ?? null,
    ];
  });
  await sql.query(
    `INSERT INTO "OverturePlace" (id, name, "searchNames", address, locality, latitude, longitude, category,
       confidence, "operatingStatus", sources, "lastSeenRelease", "missingSince")
     VALUES ${rows.join(', ')}`,
    values,
  );
}

const search = (body: unknown) => request(app.getHttpServer()).post('/places/search').send(body as object);
const near = (radiusMeters = 1_000) => ({ ...ORIGIN, radiusMeters });

/** 200 を確かめ、見つかった店舗を返す */
async function found(body: unknown): Promise<PlaceResponse[]> {
  const response = await search(body).expect(200);
  return (response.body as { places: PlaceResponse[] }).places;
}

async function names(body: unknown): Promise<string[]> {
  return (await found(body)).map((place) => place.name);
}

describe('店名の検索', () => {
  it('完全一致、前方一致、部分一致の順に並べ、同じ順位では confidence が高いものを先にする', async () => {
    await insert(1, { name: '本店テスト食堂', confidence: 0.9 });
    await insert(2, { name: 'テスト食堂 駅前店', confidence: 0.6 });
    await insert(3, { name: 'テスト食堂', confidence: 0.1 });
    await insert(4, { name: 'テスト食堂 本店', confidence: 0.8 });
    await insert(5, { name: '別の店' });

    expect(await names({ query: 'テスト食堂' })).toEqual(['テスト食堂', 'テスト食堂 本店', 'テスト食堂 駅前店', '本店テスト食堂']);
  });

  it('同じ順位と confidence では id の順にする', async () => {
    await insert(3, { name: 'テスト食堂', north: 300 });
    await insert(1, { name: 'テスト食堂', north: 600 });
    await insert(2, { name: 'テスト食堂', north: 900 });

    const places = await found({ query: 'テスト食堂' });
    expect(places.map((place) => place.id)).toEqual([id(1), id(2), id(3)]);
  });

  it('順位は、店名と別名のうち最もよく一致したもので決める', async () => {
    await insert(1, { name: 'TEST SHOKUDO テスト食堂', confidence: 0.9 });
    await insert(2, { name: 'Test Shokudo', aliases: ['テスト食堂'], confidence: 0.1 });

    expect(await names({ query: 'テスト食堂' })).toEqual(['Test Shokudo', 'TEST SHOKUDO テスト食堂']);
  });

  it('検索語は店名と同じ形にそろえて比べる', async () => {
    await insert(1, { name: 'Café ＴＥＳＴ・食堂' });

    expect(await names({ query: ' cafe' })).toEqual([]);
    expect(await names({ query: 'café test 食堂' })).toEqual(['Café ＴＥＳＴ・食堂']);
    expect(await names({ query: 'ｔｅｓｔ食' })).toEqual(['Café ＴＥＳＴ・食堂']);
  });

  it('別名の境目をまたいで一致させない', async () => {
    await insert(1, { name: 'あいう', aliases: ['えお'] });

    expect(await names({ query: 'うえ' })).toEqual([]);
    expect(await names({ query: 'えお' })).toEqual(['あいう']);
  });

  it.each(['%', '_', '\\'])('%s をワイルドカードとして扱わない', async (symbol) => {
    await insert(1, { name: 'テスト食堂' });
    await insert(2, { name: symbol });
    await insert(3, { name: symbol === '%' ? '_' : '%' });

    expect(await names({ query: symbol })).toEqual([symbol]);
  });

  it('0 件なら空の配列を返す', async () => {
    await insert(1, { name: 'テスト食堂' });

    expect((await search({ query: '見つからない店' }).expect(200)).body).toEqual({ places: [] });
  });

  it('20 件まで返す', async () => {
    await insertAll(Array.from({ length: 25 }, (_, i) => [i + 1, { name: `テスト食堂${i + 1}`, north: (i + 1) * 100 }]));

    expect(await names({ query: 'テスト食堂' })).toHaveLength(20);
  });

  it('locality は市区町村名の完全一致で絞る', async () => {
    await insert(1, { name: 'テスト食堂', locality: '架空区' });
    await insert(2, { name: 'テスト食堂', locality: '架空区北', north: 300 });
    await insert(3, { name: 'テスト食堂', locality: null, north: 600 });

    const places = await found({ query: 'テスト食堂', locality: ' 架空区 ' });
    expect(places.map((place) => place.id)).toEqual([id(1)]);
  });
});

describe('空白で区切った語の検索', () => {
  const NAME = 'Bar 架空町 風  東通り';

  it.each([
    ['店名と同じ語順', 'bar 架空町 風'],
    ['語順が違う', '風 架空町'],
    ['途中の語を省く', 'Bar 風'],
    ['全角の空白', '風　架空町'],
    ['連続する空白、タブ、改行', '  風 　\t 架空町\n東通り '],
    ['同じ語の繰り返し', '風 架空町 風'],
    ['ほかの語に含まれる語', '風 架空町 架空'],
    ['記号だけの語', '風 & 架空町 ★'],
    ['そろえると結合文字だけになる語', '風 ゛ 架空町 ´ ﾞ'],
    ['見えない文字だけの語', '風 \u200b 架空町'],
    ['語の中の記号と、大文字・全角', '「風」 ＢＡＲ・架空町'],
    ['空白なしでつなげる', '架空町風'],
  ])('すべての語を含む店舗を返す: %s', async (_, query) => {
    await insert(1, { name: NAME });
    await insert(2, { name: '別の店' });

    expect(await names({ query })).toEqual([NAME]);
  });

  it('一部の語だけを含む店舗は返さない', async () => {
    await insert(1, { name: 'Bar 架空町' });
    await insert(2, { name: '風 東通り' });
    await insert(3, { name: '架空町 風' });

    expect(await names({ query: '風 架空町' })).toEqual(['架空町 風']);
    expect(await names({ query: '風 架空町 見つからない' })).toEqual([]);
  });

  it('空白のない検索語は、続けて現れる店舗だけを返す', async () => {
    await insert(1, { name: NAME });

    expect(await names({ query: 'Bar風' })).toEqual([]);
  });

  it('語ごとに別の別名と一致してよいが、1 つの語は別名の境目をまたがない', async () => {
    await insert(1, { name: '架空町 風', aliases: ['Kaze Bar', '東通り'] });

    expect(await names({ query: 'kaze 架空町' })).toEqual(['架空町 風']);
    // 「風kaze」「bar東」は、つなげた別名の境目をまたぐ
    expect(await names({ query: '架空町 風kaze' })).toEqual([]);
    expect(await names({ query: 'bar東 架空町' })).toEqual([]);
  });

  it('つなげた検索語の完全一致、前方一致、部分一致の後に、語をすべて含むだけの店舗を並べる', async () => {
    await insert(1, { name: '風 架空町', confidence: 0.9 });
    await insert(2, { name: '元祖 架空町 風', confidence: 0.8 });
    await insert(3, { name: '架空町 風 本店', confidence: 0.7 });
    await insert(4, { name: '架空町 風', confidence: 0.1 });
    await insert(5, { name: '架空町 北の風', confidence: 0.95 });

    expect(await names({ query: '架空町 風' })).toEqual([
      '架空町 風',
      '架空町 風 本店',
      '元祖 架空町 風',
      '架空町 北の風',
      '風 架空町',
    ]);
  });

  it('語をすべて含むだけの店舗どうしは、near があれば近い順、なければ confidence、id の順に並べる', async () => {
    await insert(3, { name: '風 南 架空町', north: 100, confidence: 0.5 });
    await insert(2, { name: '風 北 架空町', north: 300, confidence: 0.5 });
    await insert(1, { name: '風 西 架空町', north: 200, confidence: 0.9 });
    await insert(4, { name: '風 東 架空町', north: 1_500 });

    const ids = async (body: unknown) => (await found(body)).map((place) => place.id);
    expect(await ids({ query: '架空町 風', near: near() })).toEqual([id(3), id(1), id(2)]);
    expect(await ids({ query: '架空町 風' })).toEqual([id(1), id(2), id(3), id(4)]);
  });

  it('locality と組み合わせる', async () => {
    await insert(1, { name: NAME, locality: '架空区' });
    await insert(2, { name: NAME, locality: '別の区', north: 300 });

    const places = await found({ query: '風 架空町', locality: '架空区' });
    expect(places.map((place) => place.id)).toEqual([id(1)]);
  });

  it('同じ店名の店舗は 1 件にまとめる。まとめる相手は、すべての語を含む店舗に限る', async () => {
    await insert(1, { name: '架空町 風', confidence: 0.5 });
    await insert(2, { name: '架空町・風', north: 30, confidence: 0.9 });
    // 店名は同じでも、別名の「本店」を持つのは 3 だけなので、「風 本店」では 4 にまとめない
    await insert(3, { name: '東の風', aliases: ['本店'], north: 500, confidence: 0.1 });
    await insert(4, { name: '東の風', north: 510, confidence: 0.9 });

    expect((await found({ query: '風 架空町', near: near() })).map((place) => place.id)).toEqual([id(2)]);
    expect((await found({ query: '風 本店', near: near() })).map((place) => place.id)).toEqual([id(3)]);
  });

  it('つなげた検索語が続けて現れる店舗を、語をすべて含むだけの店舗にまとめない', async () => {
    // 同じ店名で近くにある。完全一致の 1 より、語をすべて含むだけの 2 のほうが confidence が高い
    await insert(1, { name: '東の風', aliases: ['架空町 風'], confidence: 0.1 });
    await insert(2, { name: '東の風', aliases: ['架空町'], north: 10, confidence: 0.9 });
    // 1 が 2 にまとめられると、順位が下がって 20 件に入らなくなる
    await insertAll(
      Array.from({ length: 25 }, (_, i): [number, Place] => [i + 10, { name: `風${i} 架空町`, north: 200 + i * 20, confidence: 0.95 }]),
    );

    for (const body of [{ query: '架空町 風' }, { query: '架空町 風', near: near() }]) {
      const ids = (await found(body)).map((place) => place.id);
      expect(ids).toHaveLength(20);
      expect(ids[0]).toBe(id(1));
      expect(ids).not.toContain(id(2));
    }
  });

  it('つなげた検索語が続けて現れる店舗どうしは、順位が違っても confidence が高いほうにまとめる', async () => {
    await insert(1, { name: '東の風', aliases: ['架空町 風'], confidence: 0.1 });
    await insert(2, { name: '東の風', aliases: ['元祖 架空町 風'], north: 10, confidence: 0.9 });

    for (const query of ['架空町 風', '架空町風']) {
      expect((await found({ query })).map((place) => place.id)).toEqual([id(2)]);
    }
  });

  it('文字を含む語がなければ、結合文字だけの語でも探す', async () => {
    await insert(1, { name: '゛' });
    await insert(2, { name: '架空町 風' });

    expect(await names({ query: '゛ ゛' })).toEqual(['゛']);
  });

  it.each(['%', '_', '\\'])('語の中の %s をワイルドカードとして扱わない', async (symbol) => {
    // 記号は、記号だけの店名にしか残らない
    await insert(1, { name: `${symbol}☆` });
    await insert(2, { name: '★☆' });
    await insert(3, { name: '架空町 風' });

    expect(await names({ query: `☆ ${symbol}` })).toEqual([`${symbol}☆`]);
    // ほかの語があれば、記号だけの語は無視する
    expect(await names({ query: `風 ${symbol} 架空町` })).toEqual(['架空町 風']);
    expect(await names({ query: `風${symbol} 架${symbol}町` })).toEqual([]);
  });

  it('語が多くても、すべての語で絞る', async () => {
    const letters = Array.from({ length: 50 }, (_, i) => String.fromCodePoint(0x4e00 + i));
    await insert(1, { name: letters.join('') });
    await insert(2, { name: letters.slice(1).join('') });

    const places = await found({ query: letters.toReversed().join(' ') });
    expect(places.map((place) => place.id)).toEqual([id(1)]);
  });
});

describe('近くの検索', () => {
  it('同じ順位では近い順に並べ、距離を m で返す', async () => {
    await insert(1, { name: 'テスト食堂 遠い店', north: 800, confidence: 0.9 });
    await insert(2, { name: 'テスト食堂 近い店', east: 120 });
    await insert(3, { name: 'テスト食堂', north: 900 });

    const places = await found({ query: 'テスト食堂', near: near() });
    expect(places).toEqual([
      expect.objectContaining({ name: 'テスト食堂', distanceMeters: 900 }),
      expect.objectContaining({ name: 'テスト食堂 近い店', distanceMeters: 120 }),
      expect.objectContaining({ name: 'テスト食堂 遠い店', distanceMeters: 800 }),
    ]);
  });

  it('検索語がなければ、半径の中を近い順に返す', async () => {
    await insert(1, { name: 'テスト食堂', north: 300 });
    await insert(2, { name: '架空亭', east: -200 });
    await insert(3, { name: '遠くの店', north: 1_200 });

    expect(await names({ near: near() })).toEqual(['架空亭', 'テスト食堂']);
    expect(await names({ query: '　', near: near() })).toEqual(['架空亭', 'テスト食堂']);
  });

  it('半径は実際の距離で判定する。緯度経度の範囲の角は含めない', async () => {
    await insert(1, { name: '角の店', north: 800, east: 800 });
    await insert(2, { name: '中の店', north: 700, east: 700 });

    expect(await names({ near: near(1_000) })).toEqual(['中の店']);
  });

  it('検索語がなければ狭い半径から広げて探し、遠い店舗も近い順に返す', async () => {
    // 地点の近くには少ししかなく、残りは数 km 先にある
    await insertAll([
      [1, { name: '近くの店1', north: 100 }],
      [2, { name: '近くの店2', east: 300 }],
      ...Array.from({ length: 30 }, (_, i): [number, Place] => [i + 10, { name: `遠くの店${i}`, north: 1_000 + i * 120 }]),
    ]);

    const places = await found({ near: near(5_000) });
    expect(places.map((place) => place.name)).toEqual([
      '近くの店1',
      '近くの店2',
      ...Array.from({ length: 18 }, (_, i) => `遠くの店${i}`),
    ]);
    expect(places.map((place) => place.distanceMeters)).toEqual([...places.map((place) => place.distanceMeters)].sort((a, b) => a! - b!));
  });

  it('検索語がなくても、狭い半径の外にある同じ店名の店舗とまとめる', async () => {
    // 狭い半径の境目の内側に confidence の低い店舗、外側に高い店舗がある
    await insert(1, { name: 'テスト食堂', north: 490, confidence: 0.1 });
    await insert(2, { name: 'テスト食堂', north: 520, confidence: 0.9 });
    await insert(3, { name: '架空亭', north: 100 });

    const places = await found({ near: near(5_000) });
    expect(places.map((place) => place.id)).toEqual([id(3), id(2)]);
  });

  it('検索語がなければ、狭い半径に 20 件そろっていても、近い順の先頭を返す', async () => {
    await insertAll(Array.from({ length: 70 }, (_, i): [number, Place] => [i + 1, { name: `店${i}`, north: 400 - i * 5 }]));

    const places = await found({ near: near(5_000) });
    expect(places.map((place) => place.name)).toEqual(Array.from({ length: 20 }, (_, i) => `店${69 - i}`));
  });

  it('near がなければ距離で並べず、distanceMeters を null にする', async () => {
    await insert(1, { name: 'テスト食堂', north: 5_000, confidence: 0.9 });
    await insert(2, { name: 'テスト食堂', confidence: 0.1 });

    const places = await found({ query: 'テスト食堂' });
    expect(places.map((place) => [place.id, place.distanceMeters])).toEqual([
      [id(1), null],
      [id(2), null],
    ]);
  });
});

describe('検索に出す店舗', () => {
  it('なくなった店舗と閉店した店舗を出さず、休業中の店舗は営業状態を添えて出す', async () => {
    await insert(1, { name: 'テスト食堂 営業中' });
    await insert(2, { name: 'テスト食堂 消えた店', missingSince: '2026-12-16.0', north: 300 });
    await insert(3, { name: 'テスト食堂 閉店', operatingStatus: 'permanently_closed', north: 600 });
    await insert(4, { name: 'テスト食堂 休業中', operatingStatus: 'temporarily_closed', north: 900 });
    await insert(5, { name: 'テスト食堂 営業中表示', operatingStatus: 'open', north: 1_200 });

    const places = await found({ query: 'テスト食堂', near: near(2_000) });
    expect(places.map((place) => [place.name, place.operatingStatus])).toEqual([
      ['テスト食堂 営業中', null],
      ['テスト食堂 休業中', 'temporarily_closed'],
      ['テスト食堂 営業中表示', 'open'],
    ]);
  });

  it('応答の形', async () => {
    await insert(1, { name: 'テスト食堂', address: 'テスト町1-2-3', locality: '架空区', category: 'japanese_restaurant', east: 120 });

    expect((await search({ query: 'テスト食堂', near: near() }).expect(200)).body).toEqual({
      places: [
        {
          id: id(1),
          name: 'テスト食堂',
          address: '架空区 テスト町1-2-3',
          latitude: ORIGIN.latitude,
          longitude: expect.closeTo(ORIGIN.longitude + (120 * METER) / Math.cos((ORIGIN.latitude * Math.PI) / 180), 10),
          category: 'japanese_restaurant',
          distanceMeters: 120,
          operatingStatus: null,
        },
      ],
    });
  });

  it.each([
    ['架空区', 'テスト町1-2-3', '架空区 テスト町1-2-3'],
    ['架空区', '架空区テスト町1-2-3', '架空区テスト町1-2-3'],
    ['架空区', null, '架空区'],
    [null, 'テスト町1-2-3', 'テスト町1-2-3'],
    [null, null, null],
  ])('住所は市区町村と番地をつなげる: %s + %s', async (locality, address, expected) => {
    await insert(1, { name: 'テスト食堂', locality, address });

    const places = await found({ query: 'テスト食堂' });
    expect(places[0]?.address).toBe(expected);
  });
});

describe('重複の扱い', () => {
  it('同じ店名で 50 m 以内にあるものは 1 件にまとめ、confidence が最も高いものを出す', async () => {
    await insert(1, { name: 'テスト食堂', confidence: 0.5 });
    await insert(2, { name: 'テスト 食堂', north: 30, confidence: 0.9 });
    await insert(3, { name: 'テスト食堂!', east: 40, confidence: 0.7 });
    // 表記が違うもの、50 m を超えるものはまとめない
    await insert(4, { name: 'てすと食堂', north: 10 });
    await insert(5, { name: 'テスト食堂', north: -60 });

    const places = await found({ query: '食堂', near: near() });
    expect(places.map((place) => place.id).sort()).toEqual([id(2), id(4), id(5)]);
  });

  it('まとめてから 20 件に切る', async () => {
    // 各組は、confidence の低い 3 件が近くにあり、高い 1 件が少し遠い。近い順では、まとめられる店舗が先に来る
    const chain: [number, Place][] = [];
    for (let group = 0; group < 25; group++) {
      const north = group * 150;
      for (let i = 0; i < 3; i++) chain.push([group * 10 + i + 1, { name: 'チェーン店', north: north + i, confidence: 0.1 }]);
      chain.push([group * 10 + 9, { name: 'チェーン店', north: north + 20, confidence: 0.9 }]);
    }
    await insertAll(chain);

    const places = await found({ query: 'チェーン店', near: { ...ORIGIN, radiusMeters: 5_000 } });
    expect(places).toHaveLength(20);
    expect(places.map((place) => place.id)).toEqual(
      Array.from({ length: 20 }, (_, group) => id(group * 10 + 9)),
    );
  });
});

describe('リクエストの検査', () => {
  it.each([
    ['本文がない', undefined],
    ['配列', []],
    ['query も near もない', {}],
    ['locality だけ', { locality: '架空区' }],
    ['そろえると空になる query だけ', { query: ' 　\u200b' }],
    ['query が文字列ではない', { query: 123 }],
    ['query が 100 文字を超える', { query: 'あ'.repeat(101) }],
    ['query に NUL を含む', { query: 'テスト\0' }],
    ['near と locality を同時に指定', { query: 'テスト', near: near(), locality: '架空区' }],
    ['near がオブジェクトではない', { near: '35,135' }],
    ['半径がない', { near: ORIGIN }],
    ['半径が 100 m 未満', { near: near(99) }],
    ['半径が 5,000 m を超える', { near: near(5_001) }],
    ['緯度が範囲外', { near: { latitude: 90.5, longitude: 135, radiusMeters: 1_000 } }],
    ['経度が範囲外', { near: { latitude: 35, longitude: -180.5, radiusMeters: 1_000 } }],
    ['緯度が文字列', { near: { latitude: '35', longitude: 135, radiusMeters: 1_000 } }],
  ])('%s なら 400', async (_, body) => {
    const response = await search(body).expect(400);
    expect(response.body).toEqual({ code: 'INVALID_REQUEST', message: expect.any(String) });
  });

  it('query は 100 文字まで受け付ける', async () => {
    await search({ query: 'あ'.repeat(100) }).expect(200);
  });

  it('壊れた JSON なら 400', async () => {
    const response = await request(app.getHttpServer())
      .post('/places/search')
      .set('Content-Type', 'application/json')
      .send('{"query":');
    expect(response.status).toBe(400);
    expect(response.body.code).toBe('INVALID_REQUEST');
  });
});

describe('守ること', () => {
  const QUERY = '秘密の検索語';
  const POSITION = { latitude: 35.123456, longitude: 135.654321, radiusMeters: 1_234 };
  const secrets = [QUERY, '35.123456', '135.654321', '1234'];

  it('検索語と位置を、ログにもエラーの応答にも出さず、Google とも通信しない', async () => {
    await insert(1, { name: 'テスト食堂' });
    const responses = [
      await search({ query: QUERY }).expect(200),
      await search({ query: QUERY, near: POSITION }).expect(200),
      await search({ query: `${QUERY} 語`, near: POSITION }).expect(200),
      await search({ query: QUERY, near: { ...POSITION, radiusMeters: 99_999 } }).expect(400),
      await search({ query: QUERY.repeat(20), near: POSITION }).expect(400),
      await search({ query: QUERY, near: POSITION, locality: QUERY }).expect(400),
    ];

    // DB のエラーの文面に値が入っていても出さない
    const failure = Object.assign(new Error(`invalid input syntax: "${QUERY}" ${POSITION.latitude}`), { sqlState: '22P02' });
    const transaction = vi.spyOn(prisma.db, 'transaction').mockRejectedValueOnce(failure);
    try {
      responses.push(await search({ query: QUERY, near: POSITION }).expect(500));
    } finally {
      transaction.mockRestore();
    }
    expect(responses.at(-1)?.body).toEqual({ code: 'INTERNAL_ERROR', message: expect.any(String) });

    const logged = logs.join('\n');
    expect(logged).toContain('SQLSTATE 22P02');
    const errors = responses.slice(3).map((response) => JSON.stringify(response.body)).join('\n');
    for (const secret of secrets) {
      expect(logged).not.toContain(secret);
      expect(errors).not.toContain(secret);
    }
    expect(google.requests).toEqual([]);
  });
});
