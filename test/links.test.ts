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
import { FakeGoogle, found, hang, json, redirectTo, status } from './fake-google.js';

const UNKNOWN_ID = '019b5400-0000-7000-8000-000000000001';
const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

let app: INestApplication<Server>;
let prisma: PrismaService;
/** アプリを通さずに DB の中身を確かめるための接続 */
let sql: Client;
/** 外部へは通信せず、すべて代役が応答する */
const google = new FakeGoogle();
/** アプリが出したログ */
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

beforeEach(async () => {
  await sql.query('TRUNCATE "SourceLink", "Restaurant", "LinkCandidate", "RestaurantLink"');
  google.reset();
  logs = [];
});

const register = (url: unknown) => request(app.getHttpServer()).post('/links').send({ url });
const getLink = (id: string) => request(app.getHttpServer()).get(`/links/${id}`);
const confirm = (id: string, restaurants: unknown) =>
  request(app.getHttpServer()).post(`/links/${id}/confirm`).send({ restaurants });

const manual = (name: string, address?: string) => ({ type: 'manual', name, address });
const candidate = (candidateId: string) => ({ type: 'candidate', candidateId });

let postId = 1;
async function registerPost(): Promise<string> {
  const response = await register(`https://x.com/example/status/${postId++}`).expect(201);
  return response.body.id;
}

async function addCandidate(sourceLinkId: string, googlePlaceId: string, confidence: number | null = null) {
  return prisma.db.orm.public.LinkCandidate.create({ sourceLinkId, googlePlaceId, confidence, source: 'SEARCH' });
}

async function setStatus(id: string, status: 'PENDING' | 'FAILED', failureReason: string | null = null) {
  await sql.query('UPDATE "SourceLink" SET status = $2, "failureReason" = $3 WHERE id = $1', [id, status, failureReason]);
}

async function count(table: 'SourceLink' | 'Restaurant' | 'LinkCandidate' | 'RestaurantLink'): Promise<number> {
  const { rows } = await sql.query<{ count: number }>(`SELECT count(*)::int AS count FROM "${table}"`);
  return rows[0]!.count;
}

async function expectNothingSaved(id: string, status = 'NEEDS_CONFIRMATION') {
  expect(await count('Restaurant')).toBe(0);
  expect(await count('RestaurantLink')).toBe(0);
  expect((await getLink(id)).body).toMatchObject({ status, restaurants: [] });
}

describe('POST /links', () => {
  it('新しいリンクを確認待ちで登録し、201 を返す', async () => {
    const url = 'https://x.com/example/status/1234567890?s=20';
    const { body } = await register(url).expect(201);

    expect(body).toEqual({
      id: expect.stringMatching(UUID_V7),
      provider: 'X',
      originalUrl: url,
      normalizedUrl: 'https://x.com/i/status/1234567890',
      status: 'NEEDS_CONFIRMATION',
      failureReason: null,
      candidates: [],
      restaurants: [],
      createdAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/),
    });
  });

  it.each([
    ['GOOGLE_MAP', 'https://www.google.com/maps/place/Foo/@35.6,139.7,17z'],
    ['GOOGLE_MAP', 'https://maps.app.goo.gl/AbCd123'],
    ['X', 'https://twitter.com/example/status/1'],
    ['INSTAGRAM', 'https://www.instagram.com/reel/AbC/'],
  ])('%s の URL を判別する: %s', async (provider, url) => {
    const { body } = await register(url).expect(201);
    expect(body.provider).toBe(provider);
  });

  it('表記の違う同じ投稿の URL は、200 で登録済みのリンクを返す', async () => {
    const first = await register('https://x.com/example/status/1?s=20').expect(201);
    const second = await register('http://mobile.twitter.com/i/web/status/1/photo/1').expect(200);

    expect(second.body).toEqual(first.body);
    expect(await count('SourceLink')).toBe(1);
  });

  it('ホストだけが違う Google Map の URL は、200 で登録済みのリンクを返す', async () => {
    const query = 'maps?q=架空食堂 東京都架空区1-2-3';
    const first = await register(`https://maps.google.com/${query}`).expect(201);
    for (const host of ['maps.google.co.jp', 'www.google.com', 'www.google.co.jp']) {
      const { body } = await register(`https://${host}/${query}`).expect(200);
      expect(body).toEqual(first.body);
    }
    expect(await count('SourceLink')).toBe(1);
  });

  it('同じ URL が同時に送られても、リンクは 1 件になる', async () => {
    const responses = await Promise.all(
      Array.from({ length: 8 }, () => register('https://www.instagram.com/p/AbC/')),
    );

    expect(responses.map((r) => r.status).sort()).toEqual([...Array<number>(7).fill(200), 201]);
    expect(new Set(responses.map((r) => r.body.id)).size).toBe(1);
    expect(await count('SourceLink')).toBe(1);
  });

  it('登録が確実にぶつかっても、一意制約の違反を起こさない', async () => {
    // 読み取りだけを通すロックで、全員が「未登録」と判断してから、書き込みの手前で止まるようにする
    await sql.query('BEGIN; LOCK TABLE "SourceLink" IN SHARE MODE');
    const pending = Promise.all(Array.from({ length: 5 }, () => register('https://www.instagram.com/p/AbC/')));
    try {
      await vi.waitFor(async () => {
        const { rows } = await sql.query(
          `SELECT FROM pg_locks WHERE NOT granted AND relation = '"SourceLink"'::regclass`,
        );
        expect(rows).toHaveLength(5);
      }, 10_000);
    } finally {
      await sql.query('COMMIT');
    }

    // 違反が起きれば、想定外の DB エラーとして 500 になる
    const responses = await pending;
    expect(responses.map((r) => r.status).sort()).toEqual([200, 200, 200, 200, 201]);
    expect(new Set(responses.map((r) => r.body.id)).size).toBe(1);
    expect(await count('SourceLink')).toBe(1);
    expect(logs).toEqual([]);
  });

  it.each([
    [422, 'UNSUPPORTED_URL', 'https://x.com.example.com/a/status/1'],
    [400, 'INVALID_URL', 'foo'],
    [400, 'INVALID_URL', 'https://x.com:443/a/status/1'],
    [400, 'INVALID_REQUEST', undefined],
    [400, 'INVALID_REQUEST', 123],
  ])('%i %s: %s', async (status, code, url) => {
    const { body } = await register(url).expect(status);
    expect(body).toEqual({ code, message: expect.any(String) });
    expect(await count('SourceLink')).toBe(0);
  });

  it('JSON として読めない本文は INVALID_REQUEST', async () => {
    const { body } = await request(app.getHttpServer())
      .post('/links')
      .set('Content-Type', 'application/json')
      .send('{')
      .expect(400);
    expect(body).toEqual({ code: 'INVALID_REQUEST', message: expect.any(String) });
  });

  it('本文がなければ INVALID_REQUEST', async () => {
    const { body } = await request(app.getHttpServer()).post('/links').expect(400);
    expect(body.code).toBe('INVALID_REQUEST');
  });
});

describe('GET /links/:id', () => {
  it('候補も含めて、登録と同じ形で返す', async () => {
    const { body: link } = await register('https://x.com/example/status/1').expect(201);
    const { id } = await addCandidate(link.id, 'place-1', 0.5);

    const { body } = await getLink(link.id).expect(200);
    expect(body).toEqual({ ...link, candidates: [{ id, googlePlaceId: 'place-1', confidence: 0.5, place: null }] });
  });

  it('解析に失敗した理由を返す', async () => {
    const id = await registerPost();
    await setStatus(id, 'FAILED', 'timeout');
    expect((await getLink(id).expect(200)).body).toMatchObject({ status: 'FAILED', failureReason: 'timeout' });
  });

  it.each([UNKNOWN_ID, 'foo'])('リンクがなければ LINK_NOT_FOUND: %s', async (id) => {
    const { body } = await getLink(id).expect(404);
    expect(body).toEqual({ code: 'LINK_NOT_FOUND', message: expect.any(String) });
  });

  it('API がなければ NOT_FOUND', async () => {
    const { body } = await request(app.getHttpServer()).get('/foo').expect(404);
    expect(body).toEqual({ code: 'NOT_FOUND', message: expect.any(String) });
  });
});

describe('POST /links/:id/confirm', () => {
  it('手入力した店舗は、確認して初めて保存される', async () => {
    const id = await registerPost();
    await expectNothingSaved(id);

    const { body } = await confirm(id, [manual(' テスト食堂\u3000', ' 東京都渋谷区 ')]).expect(200);

    expect(body).toMatchObject({
      id,
      status: 'CONFIRMED',
      restaurants: [
        {
          id: expect.stringMatching(UUID_V7),
          googlePlaceId: null,
          overtureId: null,
          name: 'テスト食堂',
          address: '東京都渋谷区',
          latitude: null,
          longitude: null,
          confirmedAt: expect.stringMatching(/Z$/),
        },
      ],
    });
    expect((await getLink(id)).body).toEqual({ ...body, restaurants: [{ ...body.restaurants[0], place: null }] });
    expect(await count('Restaurant')).toBe(1);
  });

  it('1 つのリンクに、候補と手入力の店舗をまとめて紐付けられる', async () => {
    const id = await registerPost();
    const { id: candidateId } = await addCandidate(id, 'place-1');
    await addCandidate(id, 'place-2');

    const { body } = await confirm(id, [manual('A'), candidate(candidateId.toUpperCase()), manual('B', '')]).expect(200);

    expect(body.restaurants).toHaveLength(3);
    expect(body.restaurants).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'A', address: null, googlePlaceId: null }),
        expect.objectContaining({ name: 'B', address: null, googlePlaceId: null }),
        expect.objectContaining({ name: null, address: null, googlePlaceId: 'place-1' }),
      ]),
    );
    expect(await count('RestaurantLink')).toBe(3);
    // 選ばれなかった候補も、正解率の集計のために残す
    expect(body.candidates).toHaveLength(2);
  });

  it('候補から作った店舗には、候補の作成日時を place ID の取得日時として残す', async () => {
    const id = await registerPost();
    const { id: candidateId, createdAt } = await addCandidate(id, 'place-1');
    await confirm(id, [candidate(candidateId)]).expect(200);

    const { rows } = await sql.query('SELECT "placeIdRefreshedAt" FROM "Restaurant"');
    expect(rows).toEqual([{ placeIdRefreshedAt: createdAt }]);
  });

  it('別のリンクから同じ place ID の候補を選んでも、店舗は重複しない', async () => {
    const ids = [await registerPost(), await registerPost()];
    const restaurantIds: string[] = [];
    let before: unknown;
    for (const id of ids) {
      const { id: candidateId } = await addCandidate(id, 'place-1');
      const { body } = await confirm(id, [candidate(candidateId)]).expect(200);
      restaurantIds.push(body.restaurants[0].id);
      before ??= (await sql.query('SELECT * FROM "Restaurant"')).rows;
    }

    expect(restaurantIds[0]).toBe(restaurantIds[1]);
    // 既存の店舗は書き換えない
    expect((await sql.query('SELECT * FROM "Restaurant"')).rows).toEqual(before);
    expect(await count('RestaurantLink')).toBe(2);
  });

  it('同じ店舗を含む複数のリンクが同時に確認されても、店舗は重複しない', async () => {
    const requests: { id: string; restaurants: unknown[] }[] = [];
    for (let i = 0; i < 6; i++) {
      const id = await registerPost();
      // 候補の登録順と指定の順序がリンクごとに逆でも、デッドロックしない
      const order: { id: string }[] = [];
      for (const placeId of i % 2 === 0 ? ['place-a', 'place-b'] : ['place-b', 'place-a']) {
        order.push(await addCandidate(id, placeId));
      }
      requests.push({ id, restaurants: order.map((c) => candidate(c.id)) });
    }

    const responses = await Promise.all(requests.map(({ id, restaurants }) => confirm(id, restaurants)));

    expect(responses.map((r) => r.status)).toEqual(Array(6).fill(200));
    expect(await count('Restaurant')).toBe(2);
    expect(await count('RestaurantLink')).toBe(12);
  });

  it('同名の手入力の店舗は統合しない', async () => {
    const id = await registerPost();
    await confirm(id, [manual('A'), manual('A')]).expect(200);
    expect(await count('Restaurant')).toBe(2);
  });

  it('同時に呼ばれても、成功するのは 1 回だけで、店舗は二重に保存されない', async () => {
    const id = await registerPost();

    // 行をロックしておき、2 つの確認が両方とも UPDATE で待っている状態を作ってから、同時に進ませる
    await sql.query('BEGIN');
    await sql.query('SELECT 1 FROM "SourceLink" WHERE id = $1 FOR UPDATE', [id]);
    const pending = Promise.all([confirm(id, [manual('A')]), confirm(id, [manual('A')])]);
    try {
      await expect
        .poll(
          async () => {
            const { rows } = await sql.query<{ count: number }>(
              `SELECT count(*)::int AS count FROM pg_stat_activity
               WHERE datname = current_database() AND wait_event_type = 'Lock'`,
            );
            return rows[0]!.count;
          },
          { timeout: 10_000 },
        )
        .toBe(2);
    } finally {
      await sql.query('COMMIT');
    }
    const responses = await pending;

    expect(responses.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(responses.find((r) => r.status === 409)?.body.code).toBe('LINK_ALREADY_CONFIRMED');
    expect(await count('Restaurant')).toBe(1);
    expect(await count('RestaurantLink')).toBe(1);
  });

  it('FAILED のリンクは確認できる', async () => {
    const id = await registerPost();
    await setStatus(id, 'FAILED', 'timeout');
    expect((await confirm(id, [manual('A')]).expect(200)).body.status).toBe('CONFIRMED');
  });

  it('PENDING のリンクは LINK_NOT_READY', async () => {
    const id = await registerPost();
    await setStatus(id, 'PENDING');
    expect((await confirm(id, [manual('A')]).expect(409)).body.code).toBe('LINK_NOT_READY');
    await expectNothingSaved(id, 'PENDING');
  });

  it('確認済みのリンクは LINK_ALREADY_CONFIRMED', async () => {
    const id = await registerPost();
    await confirm(id, [manual('A')]).expect(200);
    expect((await confirm(id, [manual('B')]).expect(409)).body.code).toBe('LINK_ALREADY_CONFIRMED');
    expect(await count('Restaurant')).toBe(1);
  });

  it.each([UNKNOWN_ID, 'foo'])('リンクがなければ LINK_NOT_FOUND: %s', async (id) => {
    expect((await confirm(id, [manual('A')]).expect(404)).body.code).toBe('LINK_NOT_FOUND');
  });

  it('候補がない、または別のリンクの候補なら CANDIDATE_NOT_FOUND で、何も保存しない', async () => {
    const id = await registerPost();
    const own = await addCandidate(id, 'place-1');
    const other = await addCandidate(await registerPost(), 'place-2');

    for (const candidateId of [other.id, UNKNOWN_ID, 'foo']) {
      const { body } = await confirm(id, [manual('A'), candidate(own.id), candidate(candidateId)]).expect(422);
      expect(body.code).toBe('CANDIDATE_NOT_FOUND');
      await expectNothingSaved(id);
    }
  });

  it('店舗を保存した後に失敗しても、店舗も紐付けも残らない', async () => {
    const id = await registerPost();
    const { id: candidateId } = await addCandidate(id, 'place-1');

    // 2 件目の紐付けで失敗させる。それまでに状態の更新、店舗 2 件、紐付け 1 件が終わっている
    await sql.query(`
      CREATE FUNCTION fail_second_link() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF (SELECT count(*) FROM "RestaurantLink") >= 1 AND (SELECT count(*) FROM "Restaurant") = 2 THEN
          RAISE EXCEPTION 'injected failure';
        END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER fail_second_link BEFORE INSERT ON "RestaurantLink"
        FOR EACH ROW EXECUTE FUNCTION fail_second_link();
    `);
    try {
      const { body } = await confirm(id, [candidate(candidateId), manual('A')]).expect(500);
      expect(body).toEqual({ code: 'INTERNAL_ERROR', message: expect.any(String) });
    } finally {
      await sql.query('DROP FUNCTION fail_second_link CASCADE');
    }
    await expectNothingSaved(id);

    // 失敗の後でも、もう一度確認できる
    await confirm(id, [candidate(candidateId), manual('A')]).expect(200);
  });

  it.each<[string, unknown]>([
    ['restaurants がない', undefined],
    ['restaurants が配列でない', {}],
    ['restaurants が空', []],
    ['21 件', Array.from({ length: 21 }, () => manual('A'))],
    ['type が不明', [{ type: 'foo', name: 'A' }]],
    ['要素が null', [null]],
    ['name がない', [{ type: 'manual' }]],
    ['name が空白だけ', [manual(' \u3000')]],
    ['name が文字列でない', [{ type: 'manual', name: 1 }]],
    ['name が 101 文字', [manual('あ'.repeat(101))]],
    ['name に NUL を含む', [manual('A\0')]],
    ['address が 201 文字', [manual('A', 'あ'.repeat(201))]],
    ['candidateId がない', [{ type: 'candidate' }]],
    ['同じ候補を 2 回指定', [candidate(UNKNOWN_ID), candidate(UNKNOWN_ID.toUpperCase())]],
  ])('INVALID_REQUEST: %s', async (_, restaurants) => {
    const id = await registerPost();
    const { body } = await confirm(id, restaurants).expect(400);
    expect(body).toEqual({ code: 'INVALID_REQUEST', message: expect.any(String) });
    await expectNothingSaved(id);
  });

  it('上限ちょうどの件数と文字数は受け付ける', async () => {
    const id = await registerPost();
    const restaurants = Array.from({ length: 20 }, () => manual('🍜'.repeat(100), 'あ'.repeat(200)));
    expect((await confirm(id, restaurants).expect(200)).body.restaurants).toHaveLength(20);
  });
});

describe('Google Map の解析', () => {
  const SHORT = 'https://maps.app.goo.gl/AbCd123';
  const PLACE_ID = 'ChIJe69kYnCLGGARXcshS7yvNlg';
  const EXPANDED =
    'https://www.google.com/maps/place/Himitsu+Shokudo/@35.6,139.7,17z/data=!4m6!3m5!1s0x60188b706264af7b:0x5836afbc4b21cb5d!8m2!3d35.6592!4d139.7243';
  const DISPLAY = {
    displayName: { text: 'グーグル食堂' },
    formattedAddress: '東京都架空区 1-2-3',
    googleMapsUri: 'https://maps.google.com/?cid=6356',
  };
  const PLACE = {
    name: DISPLAY.displayName.text,
    address: DISPLAY.formattedAddress,
    googleMapsUri: DISPLAY.googleMapsUri,
  };

  /** 短縮 URL から 1 件に特定できる状態にする */
  function preparePlace() {
    google.shortLinks[SHORT] = redirectTo(EXPANDED);
    google.search = found(PLACE_ID);
    google.addPlace(PLACE_ID);
    google.displays[PLACE_ID] = json(DISPLAY);
  }

  /** 検索を止めておき、解析中の状態を作る。`release` で、用意した候補を返して再開させる */
  function holdSearch(...ids: string[]) {
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    google.search = async (signal) => {
      await released;
      return found(...ids)(signal);
    };
    return release;
  }

  const NAME_ONLY = 'https://www.google.com/maps/place/Foo';
  async function startHeldRegistration() {
    // 止めている間に、通信の時間切れにならないようにする
    google.options.requestTimeoutMs = 20_000;
    google.options.totalTimeoutMs = 20_000;
    const response = register(NAME_ONLY).then((r) => r);
    await expect.poll(() => google.searches.length).toBe(1);
    const { rows } = await sql.query<{ id: string }>('SELECT id FROM "SourceLink"');
    return { response, id: rows[0]!.id };
  }

  const agePending = (id: string, seconds: number) =>
    sql.query(
      `UPDATE "SourceLink" SET "resolveStartedAt" = "resolveStartedAt" - make_interval(secs => $2) WHERE id = $1`,
      [id, seconds],
    );

  const { requestTimeoutMs, totalTimeoutMs } = google.options;
  beforeEach(() => {
    Object.assign(google.options, { requestTimeoutMs, totalTimeoutMs });
  });

  it('短縮 URL から候補を 1 件に絞り、確認して保存できる', async () => {
    preparePlace();
    const { body } = await register(SHORT).expect(201);
    expect(body).toMatchObject({ originalUrl: SHORT, normalizedUrl: SHORT, status: 'NEEDS_CONFIRMATION' });
    // place は GET だけが返す
    expect(body.candidates).toEqual([{ id: expect.any(String), googlePlaceId: PLACE_ID, confidence: 0.95 }]);
    expect((await sql.query('SELECT source FROM "LinkCandidate"')).rows).toEqual([{ source: 'BOTH' }]);

    const { body: detail } = await getLink(body.id).expect(200);
    expect(detail.candidates).toEqual([{ ...body.candidates[0], place: PLACE }]);

    const { body: confirmed } = await confirm(body.id, [candidate(body.candidates[0].id)]).expect(200);
    expect(confirmed.restaurants).toEqual([
      {
        id: expect.any(String),
        googlePlaceId: PLACE_ID,
        overtureId: null,
        name: null,
        address: null,
        latitude: null,
        longitude: null,
        confirmedAt: expect.any(String),
      },
    ]);
    expect(confirmed.candidates[0]).not.toHaveProperty('place');

    // 確認後は、候補と店舗が同じ place ID でも、店舗の分だけ取得する
    google.requests = [];
    const { body: saved } = await getLink(body.id).expect(200);
    expect(saved.candidates).toEqual([{ ...body.candidates[0], place: null }]);
    expect(saved.restaurants).toEqual([{ ...confirmed.restaurants[0], place: PLACE }]);
    expect(google.requests).toHaveLength(1);
  });

  it('候補は confidence の高い順に返す', async () => {
    google.search = found('z', 'y', 'x');
    const { body } = await register(NAME_ONLY).expect(201);
    expect(body.candidates).toMatchObject([
      { googlePlaceId: 'z', confidence: 0.5 },
      { googlePlaceId: 'y', confidence: 0.3 },
      { googlePlaceId: 'x', confidence: 0.2 },
    ]);
  });

  it('表示用の取得に失敗した候補だけ place を null にして、200 を返す', async () => {
    google.search = found('a', 'b', 'c');
    google.displays = { a: status(429), b: json(DISPLAY), c: hang };
    const { body: link } = await register(NAME_ONLY).expect(201);
    const { body } = await getLink(link.id).expect(200);
    expect(body.candidates).toMatchObject([{ place: null }, { place: PLACE }, { place: null }]);
  });

  it('候補の店名は確認前だけ取得し、確認後は選ばなかった候補も含めて取得しない', async () => {
    google.search = found('a', 'b', 'c');
    google.displays = { a: json(DISPLAY), b: json(DISPLAY), c: json(DISPLAY) };
    const { body: link } = await register(NAME_ONLY).expect(201);
    const candidates = link.candidates as { id: string }[];
    expect(candidates).toHaveLength(3);

    google.requests = [];
    const { body: before } = await getLink(link.id).expect(200);
    expect(before.candidates).toEqual(candidates.map((item) => ({ ...item, place: PLACE })));
    expect(google.requests).toHaveLength(3);

    // 店名がない店舗の分だけ取得する
    await confirm(link.id, [candidate(candidates[1]!.id)]).expect(200);
    google.requests = [];
    const { body: after } = await getLink(link.id).expect(200);
    expect(after.candidates).toEqual(candidates.map((item) => ({ ...item, place: null })));
    expect(after.restaurants).toMatchObject([{ googlePlaceId: 'b', name: null, place: PLACE }]);
    expect(google.requests.map(({ url }) => url.pathname)).toEqual(['/v1/places/b']);
  });

  it('手入力で確認したリンクでは、候補があっても通信しない', async () => {
    google.search = found('a', 'b');
    const { body: link } = await register(NAME_ONLY).expect(201);
    await confirm(link.id, [manual('A')]).expect(200);

    google.requests = [];
    const { body } = await getLink(link.id).expect(200);
    expect(body.candidates).toMatchObject([{ place: null }, { place: null }]);
    expect(body.restaurants).toMatchObject([{ name: 'A', place: null }]);
    expect(google.requests).toEqual([]);
  });

  it('同じ店舗を指す別々のリンクを確認しても、店舗は 1 件になる', async () => {
    preparePlace();
    for (const url of [SHORT, EXPANDED, `https://www.google.com/maps/search/?api=1&query=A&query_place_id=${PLACE_ID}`]) {
      const { body } = await register(url).expect(201);
      await confirm(body.id, [candidate(body.candidates[0].id)]).expect(200);
    }
    expect(await count('SourceLink')).toBe(3);
    expect(await count('Restaurant')).toBe(1);
    expect(await count('RestaurantLink')).toBe(3);
  });

  it('cid だけの URL は候補 0 件で登録し、手入力で確認できる', async () => {
    const { body } = await register('https://maps.google.com/maps?cid=123').expect(201);
    expect(body).toMatchObject({
      normalizedUrl: 'https://www.google.com/maps?cid=123',
      status: 'NEEDS_CONFIRMATION',
      candidates: [],
    });
    expect(google.requests).toEqual([]);
    await confirm(body.id, [manual('A')]).expect(200);
  });

  it('Google Map 以外のリンクでは通信しない', async () => {
    await registerPost();
    expect(google.requests).toEqual([]);
  });

  it('解析に失敗しても 201 で理由を返し、手入力で確認できる', async () => {
    const { body } = await register(SHORT).expect(201);
    expect(body).toMatchObject({ status: 'FAILED', failureReason: 'SHORT_LINK_NOT_FOUND', candidates: [] });
    expect((await confirm(body.id, [manual('A')]).expect(200)).body.status).toBe('CONFIRMED');
  });

  it('失敗したリンクが再び送られたら解析をやり直し、候補を入れ替える', async () => {
    const { body: first } = await register(SHORT).expect(201);
    await addCandidate(first.id, 'old');
    preparePlace();

    const { body } = await register(SHORT).expect(200);
    expect(body).toMatchObject({ id: first.id, status: 'NEEDS_CONFIRMATION', failureReason: null });
    expect(body.candidates).toMatchObject([{ googlePlaceId: PLACE_ID }]);

    // 解析が終わったリンクはやり直さない
    google.requests = [];
    expect((await register(SHORT).expect(200)).body).toEqual(body);
    await confirm(body.id, [manual('A')]).expect(200);
    expect((await register(SHORT).expect(200)).body.status).toBe('CONFIRMED');
    expect(google.requests).toEqual([]);
  });

  it('失敗したリンクが同時に送られても、やり直しは 1 回だけになる', async () => {
    await register(SHORT).expect(201);
    preparePlace();
    google.requests = [];
    const responses = await Promise.all(Array.from({ length: 5 }, () => register(SHORT)));
    expect(responses.map((r) => r.status)).toEqual(Array(5).fill(200));
    expect(google.searches).toHaveLength(1);
    expect(await count('LinkCandidate')).toBe(1);
  });

  it('解析中は、確認を受け付けず、再送されても重ねて解析しない', async () => {
    const release = holdSearch('a');
    const { response, id } = await startHeldRegistration();
    expect((await confirm(id, [manual('A')]).expect(409)).body.code).toBe('LINK_NOT_READY');
    await agePending(id, 50);
    expect((await register(NAME_ONLY).expect(200)).body).toMatchObject({ id, status: 'PENDING' });
    expect(google.searches).toHaveLength(1);

    // 開始日時を元に戻し、最初の解析が結果を書き込めるようにする
    await agePending(id, -50);
    release();
    expect((await response).body).toMatchObject({ status: 'NEEDS_CONFIRMATION', candidates: [{ googlePlaceId: 'a' }] });
  });

  it.each([false, true])(
    '60 秒を過ぎた解析はやり直し、古い解析の結果で上書きしない（新しい結果を確認済み: %s）',
    async (confirmed) => {
      const release = holdSearch('old-1', 'old-2');
      const { response, id } = await startHeldRegistration();
      await agePending(id, 61);

      google.search = found('new');
      const { body } = await register(NAME_ONLY).expect(200);
      expect(body).toMatchObject({ id, status: 'NEEDS_CONFIRMATION', candidates: [{ googlePlaceId: 'new' }] });
      if (confirmed) await confirm(id, [candidate(body.candidates[0].id)]).expect(200);
      const before = (await getLink(id)).body;

      release();
      expect((await response).status).toBe(201);
      expect((await getLink(id)).body).toEqual(before);
      expect(before.candidates).toHaveLength(1);
      expect(before.status).toBe(confirmed ? 'CONFIRMED' : 'NEEDS_CONFIRMATION');
    },
  );

  it('新しい解析の途中に古い解析が終わっても、結果を書き込まない', async () => {
    const releaseOld = holdSearch('old');
    const { response, id } = await startHeldRegistration();
    await agePending(id, 61);
    const releaseNew = holdSearch('new');
    const second = register(NAME_ONLY).then((r) => r);
    await expect.poll(() => google.searches.length).toBe(2);

    releaseOld();
    expect((await response).body).toMatchObject({ status: 'PENDING', candidates: [] });
    releaseNew();
    expect((await second).body).toMatchObject({ id, candidates: [{ googlePlaceId: 'new' }] });
  });

  it('Google 由来の店名・住所・位置・展開後の URL と API キーが、DB とログに残らない', async () => {
    preparePlace();
    const { body } = await register(SHORT).expect(201);
    await getLink(body.id).expect(200);
    await confirm(body.id, [candidate(body.candidates[0].id)]).expect(200);
    await getLink(body.id).expect(200);

    // 失敗したときも残さない
    google.shortLinks['https://maps.app.goo.gl/failed'] = redirectTo(EXPANDED);
    google.search = () => new Response(JSON.stringify(DISPLAY).slice(1));
    google.lookups = { [PLACE_ID]: status(500) };
    google.displays[PLACE_ID] = () => new Response(JSON.stringify(DISPLAY).slice(1));
    const { body: failure } = await register('https://maps.app.goo.gl/failed').expect(201);
    expect(failure).toMatchObject({ status: 'FAILED', failureReason: 'UPSTREAM_ERROR' });
    expect((await getLink(body.id).expect(200)).body.restaurants[0].place).toBeNull();

    let saved = '';
    for (const table of ['SourceLink', 'LinkCandidate', 'Restaurant', 'RestaurantLink']) {
      saved += JSON.stringify((await sql.query(`SELECT * FROM "${table}"`)).rows);
    }
    const logged = logs.join('\n');
    expect(saved).toContain(PLACE_ID);
    expect(logged).toContain(`id=${failure.id} reason=UPSTREAM_ERROR`);
    for (const secret of ['Himitsu', 'グーグル食堂', '架空区', '35.65', '139.72', 'google.com', 'test-api-key']) {
      expect(saved).not.toContain(secret);
      expect(logged).not.toContain(secret);
    }
  });
});

it.each([undefined, ''])('GOOGLE_MAPS_API_KEY がなければ起動しない: %j', async (value) => {
  vi.stubEnv('GOOGLE_MAPS_API_KEY', value);
  try {
    await expect(Test.createTestingModule({ imports: [AppModule] }).compile()).rejects.toThrow('GOOGLE_MAPS_API_KEY');
  } finally {
    vi.unstubAllEnvs();
  }
});
