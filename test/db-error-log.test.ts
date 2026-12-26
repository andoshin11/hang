import type { Server } from 'node:http';
import { inspect } from 'node:util';

import type { INestApplication, LoggerService } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Client } from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, expect, inject, it } from 'vitest';

import { AppModule } from '../src/app.module.js';
import { GOOGLE_MAP_OPTIONS } from '../src/google-map/options.js';
import { FakeGoogle } from './fake-google.js';

let app: INestApplication<Server>;
let sql: Client;
let logs: string[] = [];

const log = (...args: unknown[]) => void logs.push(args.map((arg) => (typeof arg === 'string' ? arg : inspect(arg))).join(' '));
const logger: LoggerService = { log, error: log, warn: log, debug: log, verbose: log, fatal: log };

const NAME = 'ヒミツ食堂';
const ADDRESS = '架空区ヒミツ町987';
const URL = `https://www.google.com/maps/place/${encodeURIComponent(NAME)}/data=!3d35.987654!4d139.123987`;
const OVERTURE_ID = '11111111-1111-4111-8111-111111111111';
const SECRETS = ['ヒミツ', encodeURIComponent('ヒミツ'), '架空区', '35.987', '139.123', 'google.com'];

const MANUAL = { type: 'manual', name: NAME, address: ADDRESS };
const OVERTURE = { type: 'overture', overtureId: OVERTURE_ID };

beforeAll(async () => {
  process.env['DATABASE_URL'] = inject('databaseUrl');
  const module = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(GOOGLE_MAP_OPTIONS)
    .useValue(new FakeGoogle().options)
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
  await sql.query(
    `INSERT INTO "OverturePlace" (id, name, "searchNames", address, latitude, longitude, sources, "lastSeenRelease")
     VALUES ($1, $2, '{}', $3, 35.987654, 139.123987, '{}', 'test')`,
    [OVERTURE_ID, NAME, ADDRESS],
  );
  logs = [];
});

const register = (url: string) => request(app.getHttpServer()).post('/links').send({ url });

/** 書き込む値を整数に変換させ、値が文面に入るエラー（22P02）を Postgres に起こさせる */
async function withCastError(table: string, expression: string, run: () => Promise<void>): Promise<void> {
  await sql.query(`
    CREATE FUNCTION cast_error() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      PERFORM (${expression})::int;
      RETURN NEW;
    END $$;
    CREATE TRIGGER cast_error BEFORE INSERT OR UPDATE ON "${table}" FOR EACH ROW EXECUTE FUNCTION cast_error();
  `);
  try {
    await run();
  } finally {
    await sql.query('DROP FUNCTION cast_error CASCADE');
  }
}

function expectRedacted(summary: string) {
  const logged = logs.join('\n');
  expect(logged).toContain(summary);
  // 原因を追えるように、スタックの位置は残す
  expect(logged).toMatch(/\n {4}at /);
  for (const secret of SECRETS) expect(logged).not.toContain(secret);
}

it('登録の DB エラーで、URL をログに残さない', async () => {
  await withCastError('SourceLink', 'NEW."originalUrl"', async () => {
    await register(URL).expect(500);
  });
  expectRedacted('DB のエラー: SqlQueryError（SQLSTATE 22P02）');
});

it.each([
  ['手入力の店名', MANUAL, 'NEW.name'],
  ['手入力の住所', MANUAL, 'NEW.address'],
  ['Overture の店名', OVERTURE, 'NEW.name'],
  ['Overture の住所', OVERTURE, 'NEW.address'],
  ['Overture の位置', OVERTURE, `NEW.latitude || ',' || NEW.longitude`],
])('確認の DB エラーで、%sをログに残さない', async (_, restaurant, expression) => {
  const { body } = await register('https://x.com/example/status/1').expect(201);
  await withCastError('Restaurant', expression, async () => {
    await request(app.getHttpServer()).post(`/links/${body.id}/confirm`).send({ restaurants: [restaurant] }).expect(500);
  });
  expectRedacted('DB のエラー: SqlQueryError（SQLSTATE 22P02）');
});

it('表示で DB の値を読めないとき、その値をログに残さない', async () => {
  const { body } = await register('https://x.com/example/status/1').expect(201);
  await sql.query(`ALTER TABLE "SourceLink" ALTER "createdAt" DROP DEFAULT, ALTER "createdAt" TYPE text USING '${NAME} ${ADDRESS} ${URL}'`);
  try {
    await request(app.getHttpServer()).get(`/links/${body.id}`).expect(500);
  } finally {
    await sql.query(`
      ALTER TABLE "SourceLink" ALTER "createdAt" TYPE timestamptz USING now();
      ALTER TABLE "SourceLink" ALTER "createdAt" SET DEFAULT now();
    `);
  }
  expectRedacted('DB のエラー: StructuredError（SQLSTATE なし）');
});
