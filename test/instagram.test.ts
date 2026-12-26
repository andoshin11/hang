import 'reflect-metadata';

import type { Server } from 'node:http';

import type { INestApplication, LoggerService } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Client } from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';

import { AppModule } from '../src/app.module.js';
import { GOOGLE_MAP_OPTIONS } from '../src/google-map/options.js';
import { INSTAGRAM_OPTIONS } from '../src/instagram/instagram.service.js';
import { defaultRequestOptions, type RequestOptions } from '../src/request.js';
import { disconnect, FakeGoogle, hang, json, redirectTo, sequence, status } from './fake-google.js';

const UNKNOWN_ID = '019b5400-0000-7000-8000-000000000001';
const POST_URL = 'https://www.instagram.com/p/Kakuu-_1/';
/** 架空の投稿の埋め込み */
const HTML = `<blockquote class="instagram-media" data-instgrm-permalink="${POST_URL}">架空の投稿です</blockquote>\n`;
const ERROR_MESSAGE = '架空のエラーの文面';

const success = json({ html: HTML, provider_name: 'Instagram', type: 'rich', version: '1.0', width: 658 });
const metaError = (httpStatus: number, code: unknown) =>
  json({ error: { message: ERROR_MESSAGE, type: 'OAuthException', code, fbtrace_id: 'trace' } }, httpStatus);

let app: INestApplication<Server>;
/** アプリを通さずに DB の中身を確かめるための接続 */
let sql: Client;
const google = new FakeGoogle();
let logs: string[] = [];

/** Meta の代役。通信をすべて記録し、`reply` で応答する */
let reply = success;
let requests: { request: Request; redirect: RequestInit['redirect'] }[] = [];
const meta: RequestOptions = {
  fetch: async (input, init) => {
    requests.push({ request: new Request(input, init), redirect: init?.redirect });
    return reply(init!.signal!);
  },
  requestTimeoutMs: 100,
  totalTimeoutMs: 1_000,
};

const log = (...args: unknown[]) => void logs.push(args.map(String).join(' '));
const logger: LoggerService = { log, error: log, warn: log, debug: log, verbose: log, fatal: log };

beforeAll(async () => {
  process.env['DATABASE_URL'] = inject('databaseUrl');
  const module = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(GOOGLE_MAP_OPTIONS)
    .useValue(google.options)
    .overrideProvider(INSTAGRAM_OPTIONS)
    .useValue(meta)
    .compile();
  app = module.createNestApplication<INestApplication<Server>>({ logger });
  await app.listen(0, '127.0.0.1');
  sql = new Client({ connectionString: inject('databaseUrl') });
  await sql.connect();
});

afterAll(async () => {
  await sql?.end();
  await app?.close();
});

beforeEach(async () => {
  await sql.query('TRUNCATE "SourceLink", "Restaurant", "LinkCandidate", "RestaurantLink", "OverturePlace"');
  google.reset();
  reply = success;
  requests = [];
  logs = [];
});

const register = (url: string) => request(app.getHttpServer()).post('/links').send({ url });
const getLink = (id: string) => request(app.getHttpServer()).get(`/links/${id}`);
const getEmbed = (id: string) => request(app.getHttpServer()).get(`/links/${id}/embed`);
const confirm = (id: string, restaurants: unknown[]) =>
  request(app.getHttpServer()).post(`/links/${id}/confirm`).send({ restaurants });

async function registerPost(): Promise<string> {
  const { body } = await register(POST_URL).expect(201);
  return body.id;
}

async function dump(): Promise<string> {
  let saved = '';
  for (const table of ['SourceLink', 'LinkCandidate', 'Restaurant', 'RestaurantLink']) {
    saved += JSON.stringify((await sql.query(`SELECT * FROM "${table}"`)).rows);
  }
  return saved;
}

describe('POST /links', () => {
  it('/tv/{code} と /p/{code} を登録しても、リンクは 1 件になり、外部へ通信しない', async () => {
    const { body: first } = await register('https://www.instagram.com/tv/Kakuu-_1/?igsh=x').expect(201);
    expect(first).toMatchObject({ provider: 'INSTAGRAM', normalizedUrl: POST_URL, status: 'NEEDS_CONFIRMATION' });
    for (const url of [POST_URL, 'https://www.instagram.com/reel/Kakuu-_1/']) {
      expect((await register(url).expect(200)).body).toEqual(first);
    }

    expect((await sql.query('SELECT id FROM "SourceLink"')).rows).toHaveLength(1);
    expect(requests).toEqual([]);
    expect(google.requests).toEqual([]);
  });
});

describe('GET /links/:id/embed', () => {
  it('html を加工せずに返し、保存させない', async () => {
    const response = await getEmbed(await registerPost()).expect(200);
    expect(response.body).toEqual({ html: HTML, reason: null });
    expect(response.headers['cache-control']).toBe('no-store');
    expect(logs).toEqual([]);
  });

  it('graph.facebook.com だけに、正規化した URL を 1 回送る', async () => {
    const { body } = await register('https://instagram.com/reel/Kakuu-_1?igsh=x').expect(201);
    await getEmbed(body.id).expect(200);

    expect(requests).toHaveLength(1);
    const { request: sent, redirect } = requests[0]!;
    const url = new URL(sent.url);
    expect(sent.method).toBe('GET');
    expect(url.origin + url.pathname).toBe('https://graph.facebook.com/v27.0/instagram_oembed');
    // hidecaption とアクセストークンは付けない
    expect([...url.searchParams]).toEqual([
      ['url', POST_URL],
      ['omitscript', 'true'],
    ]);
    // API キーなどのヘッダーを付けない
    expect([...sent.headers]).toEqual([]);
    expect(redirect).toBe('manual');
    expect(google.requests).toEqual([]);
  });

  it('呼ばれるたびに取得する', async () => {
    const id = await registerPost();
    await getEmbed(id).expect(200);
    await getEmbed(id).expect(200);
    expect(requests).toHaveLength(2);
  });

  it.each([
    ['400 で code が 24', metaError(400, 24), 1, 'NOT_EMBEDDABLE', '400', '24'],
    ['400 で code が 100', metaError(400, 100), 1, 'NOT_EMBEDDABLE', '400', '100'],
    ['400 でほかの code', metaError(400, 4), 1, 'TEMPORARILY_UNAVAILABLE', '400', '4'],
    ['400 で code が文字列', metaError(400, ERROR_MESSAGE), 1, 'TEMPORARILY_UNAVAILABLE', '400', '-'],
    ['400 で JSON でない', status(400), 1, 'TEMPORARILY_UNAVAILABLE', '400', '-'],
    ['400 で error がない', json({}, 400), 1, 'TEMPORARILY_UNAVAILABLE', '400', '-'],
    ['400 で error が null', json({ error: null }, 400), 1, 'TEMPORARILY_UNAVAILABLE', '400', '-'],
    ['403 で code が 24', metaError(403, 24), 1, 'TEMPORARILY_UNAVAILABLE', '403', '24'],
    ['404 で code が 100', metaError(404, 100), 1, 'TEMPORARILY_UNAVAILABLE', '404', '100'],
    ['429', metaError(429, 4), 1, 'TEMPORARILY_UNAVAILABLE', '429', '4'],
    ['5xx が続く', metaError(503, 24), 2, 'TEMPORARILY_UNAVAILABLE', '503', '-'],
    ['時間切れが続く', hang, 2, 'TEMPORARILY_UNAVAILABLE', '-', '-'],
    ['接続の失敗が続く', disconnect, 2, 'TEMPORARILY_UNAVAILABLE', '-', '-'],
    ['転送', redirectTo(POST_URL), 1, 'TEMPORARILY_UNAVAILABLE', '302', '-'],
    ['JSON でない', () => new Response(HTML), 1, 'TEMPORARILY_UNAVAILABLE', '200', '-'],
    ['JSON が null', json(null), 1, 'TEMPORARILY_UNAVAILABLE', '200', '-'],
    ['html がない', json({ type: 'rich' }), 1, 'TEMPORARILY_UNAVAILABLE', '200', '-'],
    ['html が空', json({ html: '' }), 1, 'TEMPORARILY_UNAVAILABLE', '200', '-'],
    ['html が文字列でない', json({ html: [HTML] }), 1, 'TEMPORARILY_UNAVAILABLE', '200', '-'],
  ])('%s', async (_, failure, attempts, reason, httpStatus, code) => {
    const id = await registerPost();
    const before = (await getLink(id)).body;
    reply = failure;

    const response = await getEmbed(id).expect(200);

    expect(response.body).toEqual({ html: null, reason });
    expect(response.headers['cache-control']).toBe('no-store');
    expect(requests).toHaveLength(attempts);
    expect(logs).toEqual([
      expect.stringMatching(new RegExp(`: id=${id} reason=${reason} status=${httpStatus} code=${code} `)),
    ]);
    expect((await getLink(id)).body).toEqual(before);
  });

  it.each([
    ['5xx', status(500)],
    ['時間切れ', hang],
    ['接続の失敗', disconnect],
  ])('%s の後の再試行で成功すれば、埋め込みを返す', async (_, failure) => {
    const id = await registerPost();
    reply = sequence(failure, success);
    expect((await getEmbed(id).expect(200)).body).toEqual({ html: HTML, reason: null });
    expect(requests).toHaveLength(2);
  });

  it.each([UNKNOWN_ID, 'foo'])('リンクがなければ LINK_NOT_FOUND: %s', async (id) => {
    const { body } = await getEmbed(id).expect(404);
    expect(body).toEqual({ code: 'LINK_NOT_FOUND', message: expect.any(String) });
    expect(requests).toEqual([]);
  });

  it.each(['https://x.com/example/status/1', 'https://www.google.com/maps/place/Foo'])(
    'Instagram 以外のリンクは EMBED_NOT_SUPPORTED: %s',
    async (url) => {
      const { body: link } = await register(url).expect(201);
      const { body } = await getEmbed(link.id).expect(422);
      expect(body).toEqual({ code: 'EMBED_NOT_SUPPORTED', message: expect.any(String) });
      expect(requests).toEqual([]);
    },
  );

  it('確認済みのリンクでも取得できる', async () => {
    const id = await registerPost();
    await confirm(id, [{ type: 'manual', name: '架空食堂' }]).expect(200);
    expect((await getEmbed(id).expect(200)).body).toEqual({ html: HTML, reason: null });
    expect((await getLink(id)).body.status).toBe('CONFIRMED');
  });

  it.each([
    ['NOT_EMBEDDABLE', metaError(400, 24)],
    ['TEMPORARILY_UNAVAILABLE', disconnect],
  ])('%s の後も、店舗を検索し、複数の店舗を確認して保存できる', async (reason, failure) => {
    const overtureId = '00000000-0000-4000-8000-000000000001';
    await sql.query(
      `INSERT INTO "OverturePlace" (id, name, "searchNames", latitude, longitude, sources, "lastSeenRelease")
       VALUES ($1, '架空食堂', '{架空食堂}', 35.25, 135.5, '{meta}', '2026-12-16.0')`,
      [overtureId],
    );
    const id = await registerPost();
    reply = failure;
    expect((await getEmbed(id).expect(200)).body.reason).toBe(reason);

    const { body: found } = await request(app.getHttpServer())
      .post('/places/search')
      .send({ query: '架空食堂' })
      .expect(200);
    expect(found.places).toMatchObject([{ id: overtureId }]);

    const { body } = await confirm(id, [
      { type: 'overture', overtureId },
      { type: 'manual', name: '見本酒場' },
    ]).expect(200);
    expect(body.status).toBe('CONFIRMED');
    expect(body.restaurants).toHaveLength(2);
    expect(body.restaurants).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: '架空食堂', overtureId }),
        expect.objectContaining({ name: '見本酒場', overtureId: null }),
      ]),
    );
    expect((await sql.query('SELECT 1 FROM "RestaurantLink"')).rows).toHaveLength(2);
  });

  it('html、投稿の URL、エラーの文面が、ログと DB に残らない', async () => {
    const id = await registerPost();
    const before = await dump();
    const failure = new Error(`${ERROR_MESSAGE} ${POST_URL}`, { cause: HTML });
    for (const next of [
      success,
      metaError(400, 24),
      metaError(400, ERROR_MESSAGE),
      metaError(500, 1),
      () => new Response(HTML),
      json({ html: [HTML] }),
      redirectTo(POST_URL),
      // 通信処理の想定外の例外
      () => Promise.reject(failure),
      () => {
        throw failure;
      },
    ]) {
      reply = next;
      await getEmbed(id).expect(200);
    }

    // DB は、登録したときのまま変わらない。投稿の URL は、リンクの項目としてだけ残る
    expect(await dump()).toBe(before);
    expect(before).not.toContain('blockquote');
    const logged = logs.join('\n');
    expect(logs).toHaveLength(8);
    for (const secret of ['instagram.com', 'facebook.com', 'Kakuu', 'blockquote', '架空', 'trace']) {
      expect(logged).not.toContain(secret);
    }
  });
});

it('1 回の通信は 3 秒、全体は 10 秒で打ち切る', () => {
  expect(defaultRequestOptions()).toMatchObject({ requestTimeoutMs: 3_000, totalTimeoutMs: 10_000 });
});
