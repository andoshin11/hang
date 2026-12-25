import 'reflect-metadata';

import type { Server } from 'node:http';

import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Client } from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';

import { AppModule } from '../src/app.module.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

const UNKNOWN_ID = '019b5400-0000-7000-8000-000000000001';
const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

let app: INestApplication<Server>;
let prisma: PrismaService;
/** アプリを通さずに DB の中身を確かめるための接続 */
let sql: Client;

beforeAll(async () => {
  process.env['DATABASE_URL'] = inject('databaseUrl');
  const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = module.createNestApplication<INestApplication<Server>>({ logger: false });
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
  return prisma.db.orm.public.LinkCandidate.create({ sourceLinkId, googlePlaceId, confidence });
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

  it('同じ URL が同時に送られても、リンクは 1 件になる', async () => {
    const responses = await Promise.all(
      Array.from({ length: 8 }, () => register('https://www.instagram.com/p/AbC/')),
    );

    expect(responses.map((r) => r.status).sort()).toEqual([...Array<number>(7).fill(200), 201]);
    expect(new Set(responses.map((r) => r.body.id)).size).toBe(1);
    expect(await count('SourceLink')).toBe(1);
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
    const { body: link } = await register('https://maps.app.goo.gl/AbCd123').expect(201);
    const { id } = await addCandidate(link.id, 'place-1', 0.5);

    const { body } = await getLink(link.id).expect(200);
    expect(body).toEqual({ ...link, candidates: [{ id, googlePlaceId: 'place-1', confidence: 0.5 }] });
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
          name: 'テスト食堂',
          address: '東京都渋谷区',
          confirmedAt: expect.stringMatching(/Z$/),
        },
      ],
    });
    expect((await getLink(id)).body).toEqual(body);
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
