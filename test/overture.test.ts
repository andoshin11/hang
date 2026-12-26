import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Client } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';

import { compareReleases, importOverture } from '../src/overture/import.js';
import { writeParquet, type FakePlace } from './overture-parquet.js';

const NOV = '2026-11-18.0';
const DEC = '2026-12-16.0';
const JAN = '2027-01-20.0';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const place = (n: number, rest: Partial<FakePlace> = {}): FakePlace => ({ id: id(n), name: `テスト食堂${n}`, ...rest });
/** from から to までの店舗 */
const places = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => place(from + i));

let directory: string;
let sql: Client;
let files = 0;

beforeAll(async () => {
  directory = mkdtempSync(join(tmpdir(), 'hang-overture-'));
  sql = new Client({ connectionString: inject('databaseUrl') });
  await sql.connect();
});

afterAll(async () => {
  await sql?.end();
  rmSync(directory, { recursive: true, force: true });
});

beforeEach(async () => {
  await sql.query('TRUNCATE "OverturePlace", "OvertureImport"');
});

async function run(release: string, content: FakePlace[], options: { force?: boolean } = {}) {
  const source = await writeParquet(directory, `places-${files++}`, content);
  return importOverture({ databaseUrl: inject('databaseUrl'), release, source, ...options });
}

/** xmin は行を書き換えるたびに変わるので、書き込みが起きたかも比べられる */
async function snapshot() {
  const { rows } = await sql.query('SELECT xmin::text, * FROM "OverturePlace" ORDER BY id');
  return rows;
}

async function getPlace(n: number) {
  const { rows } = await sql.query('SELECT * FROM "OverturePlace" WHERE id = $1', [id(n)]);
  return rows[0];
}

/** 取り込みの記録。順番は決まっていない（時計が戻ると、id や日時の順は実行した順と変わる） */
async function getImports() {
  const { rows } = await sql.query('SELECT * FROM "OvertureImport"');
  return rows;
}

/** 取り込みが失敗し、前回のデータが残り、理由が記録されることを確かめる */
async function expectAborted(attempt: () => Promise<unknown>, reason: string | RegExp) {
  const before = await snapshot();
  const importsBefore = await getImports();
  await expect(attempt()).rejects.toThrow(reason);
  expect(await snapshot()).toEqual(before);

  const ids = new Set(importsBefore.map((record) => record.id));
  expect((await getImports()).filter((record) => !ids.has(record.id))).toEqual([
    expect.objectContaining({
      status: 'FAILED',
      finishedAt: expect.any(Date),
      totalCount: null,
      failureReason: typeof reason === 'string' ? expect.stringContaining(reason) : expect.stringMatching(reason),
    }),
  ]);
}

describe('取り出し', () => {
  it('Overture の値を写し、英語と日本語の別名を検索用の店名に入れる', async () => {
    await run(DEC, [
      place(1, {
        name: ' テスト食堂　本店 ',
        common: { ja: 'テスト食堂 本店', en: 'Test Diner', ko: '테스트' },
        rules: [
          { variant: 'short', language: null, value: 'テショ' },
          { variant: 'alternate', language: 'en', value: 'T-Diner' },
          { variant: 'alternate', language: 'zh', value: '测试' },
        ],
        latitude: 35.123456789,
        longitude: 135.987654321,
        hierarchy: ['food_and_drink', 'restaurant', 'ramen_restaurant'],
        confidence: 0.77,
        operatingStatus: 'temporarily_closed',
        sources: ['meta', 'Overture', 'Foursquare', 'meta'],
      }),
    ]);

    expect(await getPlace(1)).toEqual({
      id: id(1),
      name: 'テスト食堂　本店',
      searchNames: ['テスト食堂本店', 'testdiner', 'テショ', 'tdiner'],
      address: 'テスト町1-2-3',
      locality: 'テスト市',
      postcode: '000-0000',
      latitude: 35.123456789,
      longitude: 135.987654321,
      category: 'ramen_restaurant',
      confidence: 0.77,
      operatingStatus: 'temporarily_closed',
      sources: ['Foursquare', 'Overture', 'meta'],
      lastSeenRelease: DEC,
      missingSince: null,
    });
  });

  it('任意の項目がなくても取り込む', async () => {
    await run(DEC, [
      place(1, { address: { freeform: null, locality: ' ', postcode: null }, confidence: null, sources: [] }),
    ]);

    expect(await getPlace(1)).toMatchObject({
      searchNames: ['テスト食堂1'],
      address: null,
      locality: null,
      postcode: null,
      confidence: null,
      operatingStatus: null,
      sources: [],
    });
  });

  it('日本の飲食店だけを取り込む', async () => {
    const result = await run(DEC, [
      place(1),
      place(2, { address: { country: 'KR' } }),
      place(3, { hierarchy: ['shopping', 'food_and_drink'] }),
      place(4, { latitude: 51.5, longitude: -0.1 }),
    ]);

    expect(result.total).toBe(1);
    expect(await snapshot()).toMatchObject([{ id: id(1) }]);
  });
});

describe('月次更新', () => {
  it('追加・変更・消失・復活を反映し、件数を記録する', async () => {
    expect(await run(NOV, places(1, 20))).toMatchObject({ added: 20, changed: 0, missing: 0, total: 20 });

    // 1 がなくなり、2 の内容が変わり、21 が増える
    const december = [place(2, { name: 'テスト食堂 改' }), ...places(3, 21)];
    expect(await run(DEC, december)).toMatchObject({ added: 1, changed: 1, missing: 1, total: 20 });
    expect(await getPlace(1)).toMatchObject({ name: 'テスト食堂1', lastSeenRelease: NOV, missingSince: DEC });
    expect(await getPlace(2)).toMatchObject({ name: 'テスト食堂 改', searchNames: ['テスト食堂改'], lastSeenRelease: DEC });
    expect(await getPlace(3)).toMatchObject({ lastSeenRelease: DEC, missingSince: null });
    expect(await getPlace(21)).toMatchObject({ lastSeenRelease: DEC, missingSince: null });
    expect((await getImports()).find(({ release }) => release === DEC)).toMatchObject({
      status: 'SUCCEEDED',
      addedCount: 1,
      changedCount: 1,
      missingCount: 1,
      totalCount: 20,
      failureReason: null,
    });

    // 1 が戻り、21 がなくなる
    expect(await run(JAN, [place(1), ...december.slice(0, -1)])).toMatchObject({
      added: 1,
      changed: 0,
      missing: 1,
      total: 20,
    });
    expect(await getPlace(1)).toMatchObject({ lastSeenRelease: JAN, missingSince: null });
    expect(await getPlace(21)).toMatchObject({ lastSeenRelease: DEC, missingSince: JAN });
  });

  it('なくなったままの ID は、最初になくなった版を残す', async () => {
    await run(NOV, places(1, 20));
    await run(DEC, places(2, 20));

    expect(await run(JAN, places(2, 20))).toMatchObject({ missing: 0, total: 19 });
    expect(await getPlace(1)).toMatchObject({ missingSince: DEC });
  });

  it('同じ版をもう一度取り込んでも、1 行も書き換えない', async () => {
    await run(NOV, places(1, 20));
    await run(DEC, places(2, 21));
    const before = await snapshot();

    expect(await run(DEC, places(2, 21))).toMatchObject({ added: 0, changed: 0, missing: 0, total: 20 });
    expect(await snapshot()).toEqual(before);
  });
});

describe('内容の検査', () => {
  beforeEach(async () => {
    await run(NOV, places(1, 20));
  });

  it.each<[string, FakePlace, string]>([
    ['ID がない', place(21, { id: null }), 'ID がないか、UUID ではない店舗が 1 件'],
    ['ID が UUID ではない', place(21, { id: 'not-a-uuid' }), 'ID がないか、UUID ではない店舗が 1 件'],
    ['ID が重複している', place(1), 'ID の重複が 1 件'],
    ['店名がない', place(21, { name: null }), '店名がない店舗が 1 件'],
    ['店名が空白だけ', place(21, { name: ' ' }), '店名がない店舗が 1 件'],
    ['位置がない', place(21, { noPosition: true }), '位置がない店舗が 1 件'],
  ])('%s店舗があれば、--force でも中止する', async (_, broken, reason) => {
    await expectAborted(() => run(DEC, [...places(1, 20), broken], { force: true }), reason);
  });

  it('必要な列がなければ中止する', async () => {
    const source = await writeParquet(directory, 'without-taxonomy', places(1, 20), { without: 'taxonomy' });
    await expectAborted(
      () => importOverture({ databaseUrl: inject('databaseUrl'), release: DEC, source, force: true }),
      '必要な列がありません',
    );
  });

  it('0 件なら、--force でも中止する', async () => {
    await expectAborted(() => run(DEC, [], { force: true }), '対象の店舗が 0 件です');
  });

  it('版が見つからなければ中止する', async () => {
    const source = join(directory, 'none-*.parquet');
    await expectAborted(
      () => importOverture({ databaseUrl: inject('databaseUrl'), release: DEC, source }),
      '版が見つかりません',
    );
  });
});

describe('件数の検査', () => {
  beforeEach(async () => {
    await run(NOV, places(1, 20));
  });

  it('件数が 10% 減ったら中止し、--force なら取り込む', async () => {
    await expectAborted(() => run(DEC, places(1, 18)), '件数が 20 件から 18 件に減ります（10.0%）');

    const result = await run(DEC, places(1, 18), { force: true });
    expect(result).toMatchObject({ missing: 2, total: 18 });
    expect(result.warnings).toHaveLength(2);
  });

  it('件数が同じでも、前回の ID の 10% がなくなったら中止する', async () => {
    await expectAborted(() => run(DEC, places(3, 22)), /^前回あった ID のうち 2 件がなくなります（10.0%）/);
  });

  it('減り方が 10% 未満なら取り込む', async () => {
    expect(await run(DEC, places(1, 19))).toMatchObject({ missing: 1, total: 19, warnings: [] });
  });

  it('30% 増えたら、警告して取り込む', async () => {
    expect((await run(DEC, places(1, 26))).warnings).toEqual(['件数が 20 件から 26 件に増えます（30.0%）']);
  });

  it('増え方が 30% 未満なら警告しない', async () => {
    expect((await run(DEC, places(1, 25))).warnings).toEqual([]);
  });

  it('前回は、なくなった ID を除いて数える', async () => {
    await run(DEC, places(1, 10), { force: true });
    expect(await run(JAN, places(1, 10))).toMatchObject({ total: 10, warnings: [] });
  });
});

describe('版', () => {
  it('前回より古い版は、--force がなければ取り込まない', async () => {
    await run(DEC, places(1, 20));
    await expectAborted(() => run(NOV, places(1, 20)), '前回の 2026-12-16.0 より古い版です');

    await run(NOV, places(1, 20), { force: true });
    expect(await getPlace(1)).toMatchObject({ lastSeenRelease: NOV });
  });

  it('日付、番号の順に比べる', () => {
    expect(['2026-12-16.10', '2026-12-16.2', '2026-11-18.0'].sort(compareReleases)).toEqual([
      '2026-11-18.0',
      '2026-12-16.2',
      '2026-12-16.10',
    ]);
  });

  it.each(['', 'latest', '2026-12-16', "2026-12-16.0/*'"])('版の形でない %j は、記録も残さず弾く', async (release) => {
    await expect(run(release, places(1, 1))).rejects.toThrow('版は 2026-12-16.0 の形で指定してください');
    expect(await getImports()).toEqual([]);
  });
});

it('知らない提供元が見つかったら、警告して取り込む', async () => {
  const { warnings, total } = await run(DEC, [
    place(1, { sources: ['meta', 'TestSourceB'] }),
    place(2, { sources: ['TestSourceA'] }),
  ]);

  expect(total).toBe(2);
  expect(warnings).toEqual(['新しい提供元があります: TestSourceA、TestSourceB。出典の表示を直してください']);
});

describe('途中での失敗', () => {
  it('反映の途中で失敗したら、前回のデータがすべて残る', async () => {
    await run(NOV, places(1, 20));
    // 更新と消失の記録が終わった後の、追加で失敗させる
    await sql.query(`
      CREATE FUNCTION fail_import() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'テスト用の失敗'; END $$;
      CREATE TRIGGER fail_import BEFORE INSERT ON "OverturePlace" FOR EACH ROW EXECUTE FUNCTION fail_import()`);
    const december = [place(2, { name: 'テスト食堂 改' }), ...places(3, 21)];
    try {
      await expectAborted(() => run(DEC, december), 'テスト用の失敗');
    } finally {
      await sql.query('DROP FUNCTION fail_import CASCADE');
    }

    expect(await run(DEC, december)).toMatchObject({ added: 1, changed: 1, missing: 1, total: 20 });
  });

  it('強制終了で RUNNING のまま残った記録は、次の取り込みで FAILED にする', async () => {
    await sql.query(`INSERT INTO "OvertureImport" (id, release) VALUES (uuidv7(), $1)`, [NOV]);
    await run(DEC, places(1, 1));

    const { rows } = await sql.query('SELECT release, status, "failureReason" FROM "OvertureImport" ORDER BY release');
    expect(rows).toEqual([
      { release: NOV, status: 'FAILED', failureReason: '途中で止まりました' },
      { release: DEC, status: 'SUCCEEDED', failureReason: null },
    ]);
  });
});

it('取り込みの途中に、別の取り込みを始められない', async () => {
  // テーブルをロックして、1 つ目を途中で待たせる
  await sql.query('BEGIN; LOCK TABLE "OverturePlace"');
  const first = run(DEC, places(1, 20));
  try {
    await vi.waitFor(
      async () => {
        const { rows } = await sql.query(
          `SELECT FROM pg_locks WHERE relation = '"OverturePlace"'::regclass AND NOT granted`,
        );
        expect(rows).toHaveLength(1);
      },
      { timeout: 15_000 },
    );
    await expect(run(JAN, places(1, 20))).rejects.toThrow('別の取り込みが動いています');
  } finally {
    await sql.query('COMMIT');
  }

  expect(await first).toMatchObject({ total: 20 });
  const { rows } = await sql.query('SELECT release, status FROM "OvertureImport"');
  expect(rows).toEqual([{ release: DEC, status: 'SUCCEEDED' }]);
});
