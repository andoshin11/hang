import 'reflect-metadata';

import { randomUUID } from 'node:crypto';
import { appendFileSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { NestExpressApplication } from '@nestjs/platform-express';
import { Client } from 'pg';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';

import { createEvaluatePageApp } from '../src/evaluate-page/app.js';
import { readAssignments } from '../src/evaluate-page/cases.js';
import { type LogEntry, readRecords } from '../src/evaluate-page/records.js';
import type { RequestOptions } from '../src/request.js';
import { json } from './fake-google.js';

const ORIGIN = 'http://127.0.0.1:3100';
const HTML = '<blockquote class="instagram-media">架空の投稿の本文</blockquote>';
const CSV = [
  'ケースID,URL,正解,担当者,送った人',
  'P01,https://x.com/example/status/9,ひみつの正解,練習,',
  'I01,https://www.instagram.com/p/Kakuu/,ひみつの正解,1,2',
  'X01,https://x.com/example/status/12345678901234567890,ひみつの正解,1,',
  'I02,https://www.instagram.com/p/Mihon/,ひみつの正解,2,',
].join('\n');
const PLACE_IDS = ['00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002'];
const VIEW = randomUUID();
const TIMING = { elapsedMs: 5_000, hiddenMs: 1_000 };
const MANUAL = { type: 'manual', name: '見本酒場' };

let app: NestExpressApplication;
let sql: Client;
let folder: string;
let logs: string[];
/** アプリが標準出力と標準エラーに直接出したもの */
let printed: string[];
let metaRequests: string[];
let reply = json({ html: HTML });

const meta: RequestOptions = {
  fetch: async (input, init) => {
    metaRequests.push(new Request(input).url);
    return reply(init!.signal!);
  },
  requestTimeoutMs: 100,
  totalTimeoutMs: 1_000,
};

beforeAll(async () => {
  process.env['DATABASE_URL'] = inject('databaseUrl');
  sql = new Client({ connectionString: inject('databaseUrl') });
  await sql.connect();
});

afterAll(() => sql?.end());

beforeEach(async () => {
  await sql.query('TRUNCATE "SourceLink", "Restaurant", "LinkCandidate", "RestaurantLink", "OverturePlace"');
  await sql.query(
    `INSERT INTO "OverturePlace" (id, name, "searchNames", address, latitude, longitude, confidence, sources, "lastSeenRelease")
     VALUES ($1, '架空食堂', '{架空食堂}', '架空町1', 35, 135, 0.9, '{meta}', 'test'),
            ($2, '架空食堂 別館', '{架空食堂別館}', NULL, 36, 135, 0.8, '{meta}', 'test')`,
    PLACE_IDS,
  );
  folder = mkdtempSync(join(tmpdir(), 'hang-evaluate-'));
  logs = [];
  printed = [];
  metaRequests = [];
  reply = json({ html: HTML });
  for (const stream of [process.stdout, process.stderr]) {
    vi.spyOn(stream, 'write').mockImplementation((chunk) => printed.push(String(chunk)) > 0);
  }
  await start();
});

afterEach(async () => {
  await app?.close();
  vi.restoreAllMocks();
});

async function start(csv = CSV): Promise<void> {
  app = await createEvaluatePageApp(
    { assignments: readAssignments(csv), recordFolder: folder, allowedOrigins: [ORIGIN], log: (line) => logs.push(line) },
    meta,
  );
}

async function restart(csv = CSV): Promise<void> {
  await app.close();
  await start(csv);
}

const get = (path: string) => request(app.getHttpServer()).get(path).set('Host', '127.0.0.1:3100');
const post = (path: string, body: object = {}) =>
  request(app.getHttpServer())
    .post(`/api/${path}`)
    .set('Host', '127.0.0.1:3100')
    .set('Origin', ORIGIN)
    .send({ evaluator: 1, viewId: VIEW, timing: TIMING, ...body });
const search = (caseId: string, query: string, opId: string = randomUUID()) => post('search', { caseId, query, opId });
const save = (caseId: string, restaurants: unknown[], body = {}) => post('save', { caseId, restaurants, ...body });
const answer = (caseId: string, body = {}) => post('answer', { caseId, nameFoundIn: 'TEXT', postSeen: true, ...body });

const records = () => readRecords(folder).records;
const recordsOf = <T extends LogEntry['type']>(type: T) =>
  records().filter((r): r is Extract<LogEntry, { type: T }> => r.type === type);
const count = async (table: string) => (await sql.query(`SELECT 1 FROM "${table}"`)).rowCount;

/** 同意し、練習を終えて、最初のケースまで進める */
async function finishPractice(evaluator = 1): Promise<void> {
  await post('consent', { evaluator }).expect(200);
  await save('P01', [MANUAL], { evaluator }).expect(200);
  await answer('P01', { evaluator }).expect(200);
}

describe('評価の流れ', () => {
  it('同意、練習、複数の店の保存、とばす、最後の回答まで進む', async () => {
    expect((await get('/api/evaluators').expect(200)).body).toEqual({ evaluators: [1, 2] });
    const { body: practice } = await post('consent').expect(200);
    expect(practice).toEqual({
      kind: 'case',
      case: { caseId: 'P01', provider: 'X', practice: true, postUrl: 'https://x.com/i/status/9' },
      position: 0,
      total: 2,
    });
    // 練習は DB に保存しない
    const { body: practiced } = await save('P01', [{ type: 'overture', overtureId: PLACE_IDS[0] }, MANUAL]).expect(200);
    expect(practiced).toMatchObject({ kind: 'question', saved: [{ name: null }, { name: '見本酒場' }] });
    expect(await count('Restaurant')).toBe(0);

    const { body: first } = await answer('P01').expect(200);
    expect(first).toMatchObject({ kind: 'case', case: { caseId: 'I01', provider: 'INSTAGRAM' }, position: 1, total: 2 });

    expect((await post('open', { caseId: 'I01' }).expect(200)).body).toEqual({ html: HTML, reason: null });
    const { body: found } = await search('I01', ' 架空 食堂 ').expect(200);
    expect(found).toEqual({
      places: [
        { id: PLACE_IDS[0], name: '架空食堂', address: '架空町1' },
        { id: PLACE_IDS[1], name: '架空食堂 別館', address: null },
      ],
    });
    const { body: saved } = await save('I01', [...PLACE_IDS.map((overtureId) => ({ type: 'overture', overtureId })), MANUAL]);
    expect(saved).toMatchObject({ kind: 'question', case: { caseId: 'I01' } });
    expect(saved.saved).toHaveLength(3);
    expect(saved.saved).toEqual(expect.arrayContaining(['架空食堂', '架空食堂 別館', '見本酒場'].map((name) => ({ name }))));
    expect(await count('RestaurantLink')).toBe(3);

    expect((await answer('I01').expect(200)).body).toMatchObject({ kind: 'case', case: { caseId: 'X01' }, position: 2 });
    expect((await post('open', { caseId: 'X01' }).expect(200)).body).toEqual({ html: null, reason: null });
    expect((await post('final', { score: 5 })).status).toBe(400);
    expect((await post('skip', { caseId: 'X01' }).expect(200)).body).toMatchObject({ kind: 'question', saved: null });
    expect((await answer('X01', { nameFoundIn: 'UNKNOWN', postSeen: false }).expect(200)).body).toEqual({ kind: 'final' });
    expect((await post('final', { score: 4, comment: ' よい ' }).expect(200)).body).toEqual({ kind: 'done' });

    expect(recordsOf('search')).toMatchObject([
      { evaluator: 1, caseId: 'I01', provider: 'INSTAGRAM', practice: false, query: '架空 食堂', placeIds: PLACE_IDS },
    ]);
    expect(recordsOf('saved').map((r) => [r.caseId, r.practice, r.recovered])).toEqual([
      ['P01', true, false],
      ['I01', false, false],
    ]);
    const timing = recordsOf('saved')[1]?.timing;
    expect(timing!.elapsedMs).toBeGreaterThanOrEqual(5_000);
    expect(timing!.elapsedMs).toBeLessThan(15_000);
    expect(timing!.hiddenMs).toBe(1_000);
    expect(recordsOf('final')).toMatchObject([{ evaluator: 1, score: 4, comment: 'よい' }]);
    // Meta とだけ、Instagram のケースを開いたときに 1 回通信する
    expect(metaRequests).toHaveLength(1);
    expect(metaRequests[0]).toMatch(/^https:\/\/graph\.facebook\.com\//);
    // 途中で断った、早すぎる最後の回答だけがログに出る
    expect(logs).toEqual(['case=- error=INVALID_REQUEST']);
  });

  it('埋め込みを取得できなくても、検索と保存ができる', async () => {
    await finishPractice();
    reply = json({ error: { code: 24 } }, 400);
    expect((await post('open', { caseId: 'I01' }).expect(200)).body).toEqual({ html: null, reason: 'NOT_EMBEDDABLE' });
    const result = { caseId: 'I01', opId: randomUUID(), shown: false, reason: 'NOT_EMBEDDABLE', elapsedMs: 120 };
    await post('embed-result', result).expect(204);
    await post('embed-result', result).expect(204);
    expect(recordsOf('embed')).toMatchObject([{ shown: false, reason: 'NOT_EMBEDDABLE', elapsedMs: 120 }]);
    await search('I01', '架空').expect(200);
    await save('I01', [MANUAL]).expect(200);
    expect(logs).toEqual(['case=I01 embed=NOT_EMBEDDABLE']);
  });
});

describe('開き直しと、二重の操作', () => {
  it('サーバーを起動し直しても、続きから始められる', async () => {
    await finishPractice();
    await post('open', { caseId: 'I01' }).expect(200);
    await restart();
    expect((await post('state').expect(200)).body).toMatchObject({ kind: 'case', case: { caseId: 'I01' } });
    await post('open', { caseId: 'I01', viewId: randomUUID() }).expect(200);
    expect(new Set(recordsOf('opened').map((r) => r.viewId)).size).toBe(2);

    await save('I01', [MANUAL]).expect(200);
    await restart();
    // 保存した後に閉じたら、質問から始める
    expect((await post('state').expect(200)).body).toMatchObject({ kind: 'question', saved: [{ name: '見本酒場' }] });
    expect(recordsOf('assigned')).toHaveLength(5);
  });

  it('同時や、応答が失われた後にもう一度送っても、最初の結果のまま先へ進む', async () => {
    await finishPractice();
    const responses = await Promise.all([save('I01', [MANUAL]), save('I01', [{ ...MANUAL, name: '別の店' }])]);
    responses.push(await save('I01', [MANUAL]), await post('skip', { caseId: 'I01' }));
    for (const { status, body } of responses) {
      expect(status).toBe(200);
      expect(body).toEqual(responses[0].body);
    }
    expect(await count('Restaurant')).toBe(1);
    expect(recordsOf('saved').filter((r) => !r.practice)).toHaveLength(1);
    expect(recordsOf('skipped')).toEqual([]);

    const [one, two] = [await answer('I01'), await answer('I01', { nameFoundIn: 'MEDIA' })];
    expect(two.body).toEqual(one.body);
    expect(recordsOf('answer').filter((r) => r.caseId === 'I01')).toMatchObject([{ nameFoundIn: 'TEXT' }]);
    // 終えたケースの検索は断る。画面は今の続きに合わせる
    expect((await search('I01', '架空')).status).toBe(409);
  });

  it('同じ検索の再送は、1 回と数える', async () => {
    await finishPractice();
    const opId = randomUUID();
    await search('I01', '架空', opId).expect(200);
    expect((await search('I01', '架空', opId).expect(200)).body.places).toHaveLength(2);
    expect(recordsOf('search')).toHaveLength(1);
  });

  /** DB への保存が済み、記録する前に落ちた状態にする */
  async function dropSavedRecord(): Promise<void> {
    await app.close();
    const path = join(folder, 'records.jsonl');
    const lines = readFileSync(path, 'utf8').split('\n');
    writeFileSync(path, lines.filter((line) => !(line.includes('"saved"') && line.includes('I01'))).join('\n'));
  }

  it('DB への保存だけが済んで落ちたら、起動したときに記録を補う', async () => {
    await finishPractice();
    await save('I01', [MANUAL]).expect(200);
    await dropSavedRecord();
    await start();
    expect((await post('state').expect(200)).body).toMatchObject({ kind: 'question', saved: [{ name: '見本酒場' }] });
    expect(recordsOf('saved').at(-1)).toMatchObject({ caseId: 'I01', recovered: true, timing: { hiddenMs: 1_000 } });
  });

  it('保存の直後に記録できなくても、もう一度送れば先へ進む', async () => {
    await finishPractice();
    const { RecordFile } = await import('../src/evaluate-page/records.js');
    // eslint-disable-next-line @typescript-eslint/unbound-method
    const append = RecordFile.prototype.append;
    const spy = vi.spyOn(RecordFile.prototype, 'append').mockImplementation(function (this: InstanceType<typeof RecordFile>, entry) {
      if (entry.type === 'saved') throw new Error('架空の書き込みの失敗');
      return append.call(this, entry);
    });
    await save('I01', [MANUAL]).expect(500);
    spy.mockRestore();
    expect(logs).toEqual(['case=I01 error=INTERNAL_ERROR cause=Error']);
    expect((await save('I01', [{ ...MANUAL, name: '別の店' }]).expect(200)).body).toMatchObject({
      kind: 'question',
      saved: [{ name: '見本酒場' }],
    });
    expect(recordsOf('saved').at(-1)).toMatchObject({ recovered: true });
    expect(await count('Restaurant')).toBe(1);
  });
});

describe('起動時の食い違い', () => {
  it('記録のない保存済みのケースがあれば、起動を止める', async () => {
    await finishPractice();
    await save('I01', [MANUAL]).expect(200);
    await app.close();
    folder = mkdtempSync(join(tmpdir(), 'hang-evaluate-'));
    await expect(start()).rejects.toThrow('ケース I01: 評価用の DB では保存済みですが、記録がありません');
  });

  it('始めたケースの URL、担当者、DB が前と違えば、起動を止める', async () => {
    await finishPractice();
    await post('open', { caseId: 'I01' }).expect(200);
    await app.close();
    const changed = 'ケース I01: すでに記録があります';
    await expect(start(CSV.replace('/p/Kakuu/', '/p/Betsu/'))).rejects.toThrow(changed);
    await expect(start(CSV.replace('ひみつの正解,1,2', 'ひみつの正解,3,'))).rejects.toThrow(changed);
    await sql.query('TRUNCATE "SourceLink" CASCADE');
    await expect(start()).rejects.toThrow('ケース P01: すでに記録があります');
  });

  it('始める前のケースなら、担当者を変えられる', async () => {
    await restart(CSV.replace('ひみつの正解,1,2', 'ひみつの正解,3,'));
    expect((await get('/api/evaluators')).body).toEqual({ evaluators: [1, 2, 3] });
  });
});

describe('断る操作', () => {
  it('同意の前と、担当外のケースと、いない担当者', async () => {
    for (const path of ['state', 'open', 'search', 'save', 'skip', 'answer', 'final']) {
      expect((await post(path, { caseId: 'I01', score: 3 })).body.message).toBe('先に同意してください');
    }
    await post('consent').expect(200);
    for (const caseId of ['I02', 'I99', undefined, { a: 1 }]) {
      for (const path of ['open', 'embed-result', 'search', 'save', 'skip', 'answer']) {
        expect((await post(path, { caseId })).status).toBe(404);
      }
    }
    expect((await post('consent', { evaluator: 9 })).status).toBe(404);
    expect((await post('consent', { evaluator: '1' })).status).toBe(400);
    expect(metaRequests).toEqual([]);
    expect(await count('Restaurant')).toBe(0);
  });

  it('普段の API と、リンクの登録は呼べない', async () => {
    for (const path of ['/links', '/places/search', '/api/links']) {
      const response = await request(app.getHttpServer())
        .post(path)
        .set('Host', '127.0.0.1:3100')
        .set('Origin', ORIGIN)
        .send({ url: 'https://maps.app.goo.gl/x' });
      expect(response.status).toBe(404);
    }
    const { rows } = await sql.query('SELECT id FROM "SourceLink"');
    expect(rows).toHaveLength(4);
    for (const { id } of rows) expect((await get(`/links/${id}`)).status).toBe(404);
  });

  it('別のサイトと、別のホスト名からの操作', async () => {
    const send = (host: string, origin?: string) => {
      const sent = request(app.getHttpServer()).post('/api/consent').set('Host', host).send({ evaluator: 1 });
      return origin === undefined ? sent : sent.set('Origin', origin);
    };
    expect((await send('127.0.0.1:3100')).status).toBe(403);
    expect((await send('127.0.0.1:3100', 'https://example.com')).status).toBe(403);
    expect((await send('127.0.0.1:3100', 'null')).status).toBe(403);
    expect((await send('example.com:3100', ORIGIN)).status).toBe(403);
    expect((await get('/').set('Host', 'example.com')).status).toBe(403);
    expect(recordsOf('consent')).toEqual([]);

    const { headers } = await get('/').expect(200);
    expect(headers['access-control-allow-origin']).toBeUndefined();
    expect(headers['content-security-policy']).toContain("frame-ancestors 'none'");
  });

  it('形の違う入力と、大きすぎる入力', async () => {
    await finishPractice();
    const candidateId = randomUUID();
    const invalid = [
      save('I01', []),
      save('I01', [{ type: 'candidate', candidateId }]),
      save('I01', [{ type: 'overture', overtureId: PLACE_IDS[0], candidateId }]),
      save('I01', [{ type: 'overture', overtureId: PLACE_IDS[0], name: '別名' }]),
      save('I01', [{ ...MANUAL, name: 'あ'.repeat(101) }]),
      save('I01', Array(21).fill(MANUAL)),
      save('I01', [MANUAL], { timing: { elapsedMs: 1, hiddenMs: 2 } }),
      save('I01', [MANUAL], { timing: undefined }),
      save('I01', [MANUAL], { viewId: 'x' }),
      search('I01', ''),
      search('I01', 'あ'.repeat(101)),
      search('I01', '架空', 'x'),
      post('embed-result', { caseId: 'I01', opId: randomUUID(), shown: false, reason: '自由な文', elapsedMs: 1 }),
      post('embed-result', { caseId: 'I01', opId: randomUUID(), shown: true, elapsedMs: -1 }),
      answer('I01'),
      answer('P01', { nameFoundIn: 'toString' }),
      save('I01', [MANUAL], { padding: 'x'.repeat(40_000) }),
    ];
    for (const response of await Promise.all(invalid)) {
      expect(response.status).toBe(400);
      expect(response.body.code).toBe('INVALID_REQUEST');
    }
    const missing = await save('I01', [{ type: 'overture', overtureId: randomUUID() }]);
    expect([missing.status, missing.body.code]).toEqual([422, 'PLACE_NOT_FOUND']);
    // 失敗した後も、選び直して保存できる
    await save('I01', [MANUAL]).expect(200);
  });
});

it('正解、投稿の内容、URL、入力した値を、渡してはいけない所に渡さない', async () => {
  const bodies: string[] = [];
  const keep = async (sent: request.Test) => void bodies.push((await sent).text);
  for (const path of ['/', '/app.js', '/style.css', '/api/evaluators']) await keep(get(path));
  await keep(post('consent'));
  await keep(save('P01', [MANUAL]));
  await keep(answer('P01'));
  await keep(post('open', { caseId: 'I01' }).set('X-Forwarded-For', '203.0.113.7'));
  await keep(search('I01', 'ヒミツの検索語'));
  // DB のエラーの文面に、入力した店名が入る状況
  await sql.query(`
    CREATE FUNCTION cast_error() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM NEW.name::int; RETURN NEW; END $$;
    CREATE TRIGGER cast_error BEFORE INSERT ON "Restaurant" FOR EACH ROW EXECUTE FUNCTION cast_error();`);
  try {
    await save('I01', [{ type: 'manual', name: 'ヒミツの店' }]).expect(500);
  } finally {
    await sql.query('DROP FUNCTION cast_error CASCADE');
  }
  await keep(save('I01', [{ type: 'manual', name: 'ヒミツの店' }]));
  await keep(answer('I01'));

  expect(bodies.join('\n')).not.toContain('ひみつの正解');
  const recorded = readFileSync(join(folder, 'records.jsonl'), 'utf8');
  expect(recorded).toContain('ヒミツの検索語');
  for (const secret of ['ひみつの正解', '架空の投稿', 'blockquote', 'instagram.com', 'x.com', 'Kakuu', '127.0.0.1', '203.0.113']) {
    expect(recorded).not.toContain(secret);
  }
  expect(logs).toEqual(['case=I01 error=INTERNAL_ERROR cause=Database:SqlQueryError(22P02)']);
  expect(printed).toEqual([]);
});

it('途中で切れた記録があっても、除いて起動する', async () => {
  await finishPractice();
  await app.close();
  appendFileSync(join(folder, 'records.jsonl'), '{"type":"sea');
  await start();
  expect((await post('state').expect(200)).body).toMatchObject({ case: { caseId: 'I01' } });
  expect(logs).toEqual([expect.stringContaining('読めない行が 1 行')]);
});
