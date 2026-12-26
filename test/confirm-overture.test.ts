import 'reflect-metadata';

import type { Server } from 'node:http';

import type { INestApplication, LoggerService } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Client } from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';

import { AppModule } from '../src/app.module.js';
import { GOOGLE_MAP_OPTIONS } from '../src/google-map/options.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { FakeGoogle, found, json, redirectTo } from './fake-google.js';

let app: INestApplication<Server>;
let prisma: PrismaService;
/** アプリを通さずに DB の中身を確かめるための接続 */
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
  // 同時に送るテストがあるため、リクエストごとに listen させず、先に起動しておく
  await app.listen(0, '127.0.0.1');
  prisma = app.get(PrismaService);
  sql = new Client({ connectionString: inject('databaseUrl') });
  await sql.connect();
});

afterAll(async () => {
  await sql?.end();
  await app?.close();
});

const overtureId = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const O1 = overtureId(1);
const O2 = overtureId(2);
/** O1 の店舗を、値を直さずに保存したときの内容 */
const PLACE_1 = { name: '架空食堂', address: '架空市 見本町1-2-3', latitude: 35.25, longitude: 135.5 };

beforeEach(async () => {
  await sql.query('TRUNCATE "SourceLink", "Restaurant", "LinkCandidate", "RestaurantLink", "OverturePlace"');
  await insertPlace(O1, { name: '架空食堂', locality: '架空市', address: '見本町1-2-3', latitude: 35.25, longitude: 135.5 });
  await insertPlace(O2, { name: '見本酒場', locality: null, address: null, latitude: 36.25, longitude: 136.5 });
  google.reset();
  logs = [];
});

interface Place {
  name: string;
  locality: string | null;
  address: string | null;
  latitude: number;
  longitude: number;
  missingSince?: string;
}

async function insertPlace(id: string, { name, locality, address, latitude, longitude, missingSince }: Place) {
  await sql.query(
    `INSERT INTO "OverturePlace" (id, name, "searchNames", locality, address, latitude, longitude, sources, "lastSeenRelease", "missingSince")
     VALUES ($1, $2, ARRAY[$2], $3, $4, $5, $6, '{meta}', '2026-12-16.0', $7)`,
    [id, name, locality, address, latitude, longitude, missingSince ?? null],
  );
}

const getLink = (id: string) => request(app.getHttpServer()).get(`/links/${id}`);
const confirm = (id: string, restaurants: unknown) =>
  request(app.getHttpServer()).post(`/links/${id}/confirm`).send({ restaurants });

const overture = (id: string, rest: { candidateId?: unknown; name?: unknown; address?: unknown } = {}) => ({
  type: 'overture',
  overtureId: id,
  ...rest,
});
const candidate = (candidateId: string) => ({ type: 'candidate', candidateId });

let postId = 1;
/** リンクを登録し、place ID ごとに候補を加える */
async function link(...placeIds: string[]): Promise<{ id: string; candidateIds: string[] }> {
  const { body } = await request(app.getHttpServer())
    .post('/links')
    .send({ url: `https://x.com/overture/status/${postId++}` })
    .expect(201);
  const candidateIds: string[] = [];
  for (const googlePlaceId of placeIds) {
    const { id } = await prisma.db.orm.public.LinkCandidate.create({
      sourceLinkId: body.id,
      googlePlaceId,
      confidence: null,
      source: 'SEARCH',
    });
    candidateIds.push(id);
  }
  return { id: body.id, candidateIds };
}

/** Overture の店舗を、必要なら Google の候補を添えて確認し、保存された店舗を返す */
async function save(id: string, googlePlaceId?: string, edits: { name?: string; address?: string } = {}) {
  const source = await link(...(googlePlaceId ? [googlePlaceId] : []));
  const { body } = await confirm(source.id, [overture(id, { candidateId: source.candidateIds[0], ...edits })]).expect(200);
  expect(body.restaurants).toHaveLength(1);
  return body.restaurants[0];
}

/** Google の候補だけを確認し、保存された店舗を返す */
async function saveCandidate(googlePlaceId: string) {
  const { id, candidateIds } = await link(googlePlaceId);
  return (await confirm(id, [candidate(candidateIds[0]!)]).expect(200)).body.restaurants[0];
}

const restaurants = async () =>
  (await sql.query<Record<string, unknown>>('SELECT * FROM "Restaurant" ORDER BY "createdAt", id')).rows;
const linkCount = async () => (await sql.query('SELECT 1 FROM "RestaurantLink"')).rowCount;
const conflictLogs = () => logs.filter((line) => line.includes('食い違い'));

async function expectNothingSaved(id: string) {
  expect(await restaurants()).toEqual([]);
  expect(await linkCount()).toBe(0);
  expect((await getLink(id)).body).toMatchObject({ status: 'NEEDS_CONFIRMATION', restaurants: [] });
}

describe('新しい店舗', () => {
  it('Overture の店名・住所・位置を写して保存する', async () => {
    const { id } = await link();
    const { body } = await confirm(id, [overture(O1.toUpperCase())]).expect(200);

    expect(body.status).toBe('CONFIRMED');
    expect(body.restaurants).toEqual([
      { id: expect.any(String), googlePlaceId: null, overtureId: O1, ...PLACE_1, confirmedAt: expect.stringMatching(/Z$/) },
    ]);
    expect(await restaurants()).toMatchObject([{ overtureId: O1, placeIdRefreshedAt: null, ...PLACE_1 }]);
    expect(conflictLogs()).toEqual([]);
  });

  it('候補を添えると、place ID と、その取得日時も入れる', async () => {
    const saved = await save(O1, 'place-1');
    expect(saved).toMatchObject({ googlePlaceId: 'place-1', overtureId: O1, ...PLACE_1 });

    const { rows } = await sql.query('SELECT "createdAt" FROM "LinkCandidate"');
    expect(await restaurants()).toMatchObject([{ placeIdRefreshedAt: rows[0].createdAt }]);
  });

  it('ユーザーが直した項目だけを、前後の空白を除いて使う', async () => {
    expect(await save(O1, undefined, { name: ' 架空食堂 本店\u3000' })).toMatchObject({ ...PLACE_1, name: '架空食堂 本店' });
    expect(await save(O2, undefined, { address: '見本市 9-9' })).toMatchObject({ name: '見本酒場', address: '見本市 9-9' });
  });

  it('name と address の null と空白だけの値は、省略と同じに扱う', async () => {
    const { id } = await link();
    const { body } = await confirm(id, [overture(O1, { candidateId: null, name: ' ', address: null })]).expect(200);
    expect(body.restaurants).toMatchObject([PLACE_1]);
  });

  it('住所がない店舗は、住所を空のまま保存する', async () => {
    expect(await save(O2)).toMatchObject({ name: '見本酒場', address: null, latitude: 36.25, longitude: 136.5 });
  });

  it('検索に出なくなった店舗でも、行が残っていれば保存できる', async () => {
    await sql.query(`UPDATE "OverturePlace" SET "missingSince" = '2026-12-16.0'`);
    expect(await save(O1)).toMatchObject(PLACE_1);
  });

  it('Overture・候補・手入力の店舗を、まとめて確認できる', async () => {
    const { id, candidateIds } = await link('place-1', 'place-2');
    const { body } = await confirm(id, [
      overture(O1, { candidateId: candidateIds[0]!.toUpperCase() }),
      { type: 'manual', name: '手入力の店' },
      candidate(candidateIds[1]!),
      overture(O2),
    ]).expect(200);
    expect(body.restaurants).toHaveLength(4);
    expect(body.restaurants).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ overtureId: O1, googlePlaceId: 'place-1' }),
        expect.objectContaining({ overtureId: null, googlePlaceId: null, name: '手入力の店', latitude: null }),
        expect.objectContaining({ overtureId: null, googlePlaceId: 'place-2', name: null }),
        expect.objectContaining({ overtureId: O2, googlePlaceId: null }),
      ]),
    );
  });
});

describe('overtureId が一致する店舗がある', () => {
  it('その店舗を使い、入力された店名でも、変わった Overture の値でも書き換えない', async () => {
    const first = await save(O1);
    const before = await restaurants();
    await sql.query(`UPDATE "OverturePlace" SET name = '改名後', latitude = 40`);

    expect((await save(O1, undefined, { name: '別の名前', address: '別の住所' })).id).toBe(first.id);
    expect(await restaurants()).toEqual(before);
    expect(await linkCount()).toBe(2);
  });

  it('googlePlaceId が空なら入れ、ほかの値は変えない', async () => {
    const first = await save(O1);
    const second = await save(O1, 'place-1', { name: '別の名前' });
    expect(second).toMatchObject({ id: first.id, googlePlaceId: 'place-1', ...PLACE_1 });
    expect(await restaurants()).toMatchObject([{ placeIdRefreshedAt: expect.any(Date) }]);
  });

  it('googlePlaceId が入っていれば、別の place ID でも置き換えない', async () => {
    const first = await save(O1, 'place-1');
    const before = await restaurants();
    expect((await save(O1, 'place-1')).id).toBe(first.id);
    expect((await save(O1, 'place-2')).id).toBe(first.id);
    expect(await restaurants()).toEqual(before);
    expect(conflictLogs()).toEqual([]);
  });
});

describe('googlePlaceId だけが一致する店舗がある', () => {
  it('その店舗を使い、overtureId と、空の店名・住所・位置を補う', async () => {
    const first = await saveCandidate('place-1');
    const [before] = await restaurants();
    expect(await save(O1, 'place-1')).toMatchObject({ id: first.id, googlePlaceId: 'place-1', overtureId: O1, ...PLACE_1 });
    expect(await restaurants()).toMatchObject([{ placeIdRefreshedAt: before!['placeIdRefreshedAt'] }]);
    expect(conflictLogs()).toEqual([]);
  });

  it('空の店名を補うときも、ユーザーが直した値を使う', async () => {
    await saveCandidate('place-1');
    expect(await save(O1, 'place-1', { name: '架空食堂 本店' })).toMatchObject({ ...PLACE_1, name: '架空食堂 本店' });
  });

  it('すでに入っている店名・住所・位置は置き換えない', async () => {
    await saveCandidate('place-1');
    await sql.query(`UPDATE "Restaurant" SET name = '元の店名', latitude = 1, longitude = 2`);
    expect(await save(O1, 'place-1', { name: '別の名前' })).toMatchObject({
      overtureId: O1,
      name: '元の店名',
      address: PLACE_1.address,
      latitude: 1,
      longitude: 2,
    });
  });

  it('別の overtureId が入っていれば、何も書き換えずに使い、件数を記録する', async () => {
    const first = await save(O2, 'place-1');
    const before = await restaurants();
    expect((await save(O1, 'place-1')).id).toBe(first.id);
    // 住所は空だが、別の店舗の値で補わない
    expect(before).toMatchObject([{ address: null }]);
    expect(await restaurants()).toEqual(before);
    expect(conflictLogs()).toEqual(['店舗の外部 ID の食い違い: separateRestaurants=0 differentOvertureId=1 LinksService']);
  });
});

it('overtureId と googlePlaceId が別々の店舗と一致したら、前者を使い、どちらも書き換えず、件数を記録する', async () => {
  const byOverture = await save(O1);
  const byGoogle = await saveCandidate('place-1');
  const before = await restaurants();

  expect((await save(O1, 'place-1')).id).toBe(byOverture.id);
  expect(byGoogle.id).not.toBe(byOverture.id);
  expect(await restaurants()).toEqual(before);
  expect(conflictLogs()).toEqual(['店舗の外部 ID の食い違い: separateRestaurants=1 differentOvertureId=0 LinksService']);
});

it('1 回の確認の別々の指定が同じ店舗に行き着いたら、紐付けを 1 件にまとめる', async () => {
  const first = await save(O1, 'place-1');
  const { id, candidateIds } = await link('place-1');
  const { body } = await confirm(id, [overture(O1), candidate(candidateIds[0]!)]).expect(200);
  expect(body.restaurants).toMatchObject([{ id: first.id }]);
  expect(await linkCount()).toBe(2);
});

describe('同時の確認', () => {
  /** Restaurant への書き込みを止めておき、すべての確認が待ってから、同時に進ませる */
  async function confirmTogether(requests: { id: string; restaurants: unknown[] }[]) {
    await sql.query('BEGIN');
    // 読み取りは止めない。ロックがなければ、どの確認も「既存の店舗はない」と判断する
    await sql.query('LOCK TABLE "Restaurant" IN EXCLUSIVE MODE');
    const pending = Promise.all(requests.map(({ id, restaurants }) => confirm(id, restaurants)));
    try {
      // pg_stat_activity はトランザクションの中では最初に見た値のまま変わらないので、pg_locks で数える
      const waiting = `SELECT 1 FROM pg_locks WHERE NOT granted
        AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`;
      await expect.poll(async () => (await sql.query(waiting)).rowCount, { timeout: 10_000 }).toBe(requests.length);
    } finally {
      await sql.query('COMMIT');
    }
    return pending;
  }

  it.each([
    ['overtureId だけ', undefined, undefined],
    ['両方が同じ place ID', 'place-1', 'place-1'],
    ['片方だけ place ID を持つ', undefined, 'place-1'],
  ])('同じ overtureId を同時に確認しても、店舗は 1 件になる: %s', async (_, ...placeIds) => {
    const requests: { id: string; restaurants: unknown[] }[] = [];
    for (const placeId of placeIds) {
      const { id, candidateIds } = await link(...(placeId ? [placeId] : []));
      requests.push({ id, restaurants: [overture(O1, { candidateId: candidateIds[0] })] });
    }
    const responses = await confirmTogether(requests);
    expect(responses.map((r) => r.status)).toEqual([200, 200]);
    expect(await restaurants()).toMatchObject([{ overtureId: O1, googlePlaceId: placeIds[1] ?? null }]);
    expect(await linkCount()).toBe(2);
  });

  it('同じ googlePlaceId を、別々の overtureId と、候補だけで同時に確認しても、店舗は 1 件になる', async () => {
    const requests: { id: string; restaurants: unknown[] }[] = [];
    for (const selected of [O1, O2, null]) {
      const { id, candidateIds } = await link('place-1');
      const [candidateId] = candidateIds;
      requests.push({ id, restaurants: [selected ? overture(selected, { candidateId }) : candidate(candidateId!)] });
    }
    const responses = await confirmTogether(requests);
    expect(responses.map((r) => r.status)).toEqual([200, 200, 200]);
    expect(await restaurants()).toMatchObject([{ googlePlaceId: 'place-1' }]);
    expect(await linkCount()).toBe(3);
  });

  it('複数の店舗を逆の順序で同時に確認しても、デッドロックしない', async () => {
    const requests: { id: string; restaurants: unknown[] }[] = [];
    for (let i = 0; i < 6; i++) {
      const { id, candidateIds } = await link('place-1', 'place-2');
      const items = [overture(O1, { candidateId: candidateIds[0] }), overture(O2, { candidateId: candidateIds[1] })];
      requests.push({ id, restaurants: i % 2 === 0 ? items : items.reverse() });
    }
    const responses = await Promise.all(requests.map(({ id, restaurants }) => confirm(id, restaurants)));
    expect(responses.map((r) => r.status)).toEqual(Array(6).fill(200));
    expect(await restaurants()).toHaveLength(2);
    expect(await linkCount()).toBe(12);
  });
});

describe('失敗', () => {
  it.each([overtureId(999), 'foo'])('OverturePlace になければ PLACE_NOT_FOUND で、何も保存しない: %s', async (unknown) => {
    const { id } = await link();
    const { body } = await confirm(id, [{ type: 'manual', name: 'A' }, overture(O1), overture(unknown)]).expect(422);
    expect(body).toEqual({ code: 'PLACE_NOT_FOUND', message: expect.any(String) });
    await expectNothingSaved(id);
  });

  it('このリンクの候補でなければ CANDIDATE_NOT_FOUND で、何も保存しない', async () => {
    const { id } = await link('place-1');
    const other = await link('place-2');
    for (const candidateId of [other.candidateIds[0], overtureId(999), 'foo']) {
      const { body } = await confirm(id, [overture(O1, { candidateId })]).expect(422);
      expect(body.code).toBe('CANDIDATE_NOT_FOUND');
      await expectNothingSaved(id);
    }
  });

  it.each<[string, (candidateId: string) => unknown[]]>([
    ['同じ overtureId を 2 回指定', () => [overture(O1), overture(O1.toUpperCase())]],
    ['同じ候補を 2 つの店舗に指定', (id) => [overture(O1, { candidateId: id }), overture(O2, { candidateId: id.toUpperCase() })]],
    ['同じ候補を overture と candidate に指定', (id) => [overture(O1, { candidateId: id }), candidate(id)]],
    ['overtureId がない', () => [{ type: 'overture' }]],
    ['overtureId が文字列でない', () => [{ type: 'overture', overtureId: 1 }]],
    ['candidateId が文字列でない', () => [overture(O1, { candidateId: 1 })]],
    ['name が 101 文字', () => [overture(O1, { name: 'あ'.repeat(101) })]],
    ['address が文字列でない', () => [overture(O1, { address: 1 })]],
  ])('INVALID_REQUEST: %s', async (_, build) => {
    const { id, candidateIds } = await link('place-1');
    const { body } = await confirm(id, build(candidateIds[0]!)).expect(400);
    expect(body).toEqual({ code: 'INVALID_REQUEST', message: expect.any(String) });
    await expectNothingSaved(id);
  });

  it('途中で失敗したら、既存の店舗に補った値も含めて、確認全体を取り消す', async () => {
    await saveCandidate('place-1');
    await save(O2, 'place-2');
    const before = await restaurants();
    const { id, candidateIds } = await link('place-1', 'place-2');
    await insertPlace(overtureId(3), { name: 'C', locality: null, address: null, latitude: 1, longitude: 1 });
    const items = [
      overture(O1, { candidateId: candidateIds[0] }),
      overture(overtureId(3), { candidateId: candidateIds[1] }),
    ];

    // 店舗への書き込みがすべて終わり、2 件目を紐付けるところで失敗させる
    await sql.query(`
      CREATE FUNCTION fail_last_link() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF (SELECT count(*) FROM "RestaurantLink") >= 3 THEN RAISE EXCEPTION 'injected failure'; END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER fail_last_link BEFORE INSERT ON "RestaurantLink" FOR EACH ROW EXECUTE FUNCTION fail_last_link();
    `);
    try {
      await confirm(id, items).expect(500);
    } finally {
      await sql.query('DROP FUNCTION fail_last_link CASCADE');
    }
    expect(await restaurants()).toEqual(before);
    expect(await linkCount()).toBe(2);
    // 取り消した確認の件数は記録しない
    expect(conflictLogs()).toEqual([]);

    await confirm(id, items).expect(200);
    expect(conflictLogs()).toHaveLength(1);
  });

  it('緯度と経度の片方だけは、DB の制約で保存できない', async () => {
    await save(O1);
    for (const column of ['latitude', 'longitude']) {
      await expect(sql.query(`UPDATE "Restaurant" SET ${column} = NULL`)).rejects.toMatchObject({
        constraint: expect.stringContaining('latitude_longitude_pair'),
      });
    }
  });
});

describe('GET /links/:id', () => {
  const DISPLAY = {
    displayName: { text: 'グーグル食堂' },
    formattedAddress: '東京都秘密区 1-2-3',
    googleMapsUri: 'https://maps.google.com/?cid=6356',
  };

  it('店名がある店舗は、Google に問い合わせず place を null にする', async () => {
    // 候補のないリンクから、place ID を持つ保存済みの店舗を選ぶ
    google.displays['place-1'] = json(DISPLAY);
    await save(O1, 'place-1');
    const { id } = await link();
    await confirm(id, [overture(O1)]).expect(200);

    const { body } = await getLink(id).expect(200);
    expect(body.restaurants).toMatchObject([{ googlePlaceId: 'place-1', ...PLACE_1, place: null }]);
    expect(google.requests).toEqual([]);
  });

  it('確認後は、店名がない店舗だけを Google から取得する', async () => {
    google.displays = { 'place-1': json(DISPLAY), 'place-2': json(DISPLAY) };
    const { id, candidateIds } = await link('place-1', 'place-2');
    await confirm(id, [overture(O1, { candidateId: candidateIds[0] }), candidate(candidateIds[1]!)]).expect(200);

    const { body } = await getLink(id).expect(200);
    const place = expect.objectContaining({ name: 'グーグル食堂' });
    expect(body.candidates).toMatchObject([{ place: null }, { place: null }]);
    expect(body.restaurants).toHaveLength(2);
    expect(body.restaurants).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ googlePlaceId: 'place-1', place: null }),
        expect.objectContaining({ googlePlaceId: 'place-2', place }),
      ]),
    );
    expect(google.requests.map(({ url }) => url.pathname)).toEqual(['/v1/places/place-2']);
  });

  it('Google の値と、URL から取り出した店名・位置が、DB とログに残らない', async () => {
    const short = 'https://maps.app.goo.gl/AbCd123';
    google.shortLinks[short] = redirectTo('https://www.google.com/maps/place/Himitsu+Shokudo/@35.6,139.7,17z/data=!3d35.6592!4d139.7243');
    google.search = found('place-1');
    google.displays['place-1'] = json(DISPLAY);
    // 店名のない店舗に補う場合と、食い違いを記録する場合の両方を通す
    await saveCandidate('place-1');
    const { body } = await request(app.getHttpServer()).post('/links').send({ url: short }).expect(201);
    await getLink(body.id).expect(200);
    await confirm(body.id, [overture(O1, { candidateId: body.candidates[0].id })]).expect(200);
    await getLink(body.id).expect(200);
    await save(O2, 'place-1');

    let saved = '';
    for (const table of ['SourceLink', 'LinkCandidate', 'Restaurant', 'RestaurantLink']) {
      saved += JSON.stringify((await sql.query(`SELECT * FROM "${table}"`)).rows);
    }
    const logged = logs.join('\n');
    expect(saved).toContain('架空食堂');
    expect(conflictLogs()).toHaveLength(1);
    for (const secret of ['Himitsu', 'グーグル食堂', '秘密区', '35.65', '139.72', 'google.com']) {
      expect(saved).not.toContain(secret);
      expect(logged).not.toContain(secret);
    }
    // 保存した店舗の店名・住所・位置とリンクも、ログには出さない
    for (const value of ['架空食堂', '見本', '35.25', '135.5', body.id, short]) expect(logged).not.toContain(value);
  });
});
