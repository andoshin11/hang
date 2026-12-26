import { Client } from 'pg';

import { extractPlaces, releaseUrl, type ExtractedPlace } from './extract.js';
import { ImportError } from './import-error.js';

export interface ImportOptions {
  databaseUrl: string;
  release: string;
  /** 件数の検査と、古い版の拒否を外す */
  force?: boolean;
  /** Parquet の場所。省略すると、公開されている S3 から読む */
  source?: string;
  log?: (message: string) => void;
}

export interface ImportCounts {
  /** 新しい ID と、なくなった後に戻った ID */
  added: number;
  /** 内容が変わった ID */
  changed: number;
  /** この版でなくなった ID */
  missing: number;
  /** この版にある ID */
  total: number;
}

export interface ImportResult extends ImportCounts {
  warnings: string[];
}

/** 前回より、この割合（%）以上減るか、ID がなくなったら中止する */
const MAX_LOSS_PERCENT = 10;
/** 前回より、この割合（%）以上増えたら警告する */
const GROWTH_WARNING_PERCENT = 30;

/** 出典のページに載せる提供元。ここにないものが見つかったら、ページを直してから加える */
const KNOWN_SOURCES = [
  'AllThePlaces',
  'Foursquare',
  'meta',
  'Microsoft',
  'Overture',
  'Overture-signals',
  'PinMeTo',
  'Uberall',
];

/** ほかの用途のロックと重ならないように決めた、任意の値 */
const LOCK_KEY = 5_704_112_026;
const INSERT_BATCH_SIZE = 5_000;

/** 作業用のテーブルの列。id と位置は、検査で理由を示せるように、ここでは制約を付けない */
const STAGING_COLUMNS = `
  id text, name text, "searchNames" text[], address text, locality text, postcode text,
  latitude float8, longitude float8, category text, confidence float8, "operatingStatus" text, sources text[]`;

/** Overture の内容を写す列 */
const CONTENT_COLUMNS = [
  'name',
  'searchNames',
  'address',
  'locality',
  'postcode',
  'latitude',
  'longitude',
  'category',
  'confidence',
  'operatingStatus',
  'sources',
].map((column) => `"${column}"`);

const contentOf = (table: string) => CONTENT_COLUMNS.map((column) => `${table}.${column}`).join(', ');

/** 版は「2026-12-16.0」の形。日付、同じ日の中の番号の順に比べる */
export function compareReleases(a: string, b: string): number {
  const [dateA = '', numberA] = a.split('.');
  const [dateB = '', numberB] = b.split('.');
  if (dateA !== dateB) return dateA < dateB ? -1 : 1;
  return Number(numberA) - Number(numberB);
}

/** 指定した版の日本の飲食店を OverturePlace に反映する。失敗したら、前回のデータを残す */
export async function importOverture(options: ImportOptions): Promise<ImportResult> {
  const { release } = options;
  if (!/^\d{4}-\d{2}-\d{2}\.\d+$/.test(release)) {
    throw new ImportError('版は 2026-12-16.0 の形で指定してください');
  }

  const client = new Client({ connectionString: options.databaseUrl });
  // 接続が切れたことは、実行中のクエリの失敗で分かる。受け取らないとプロセスごと落ちる
  client.on('error', () => {});
  await client.connect();
  try {
    // ロックと作業用のテーブルは接続に結び付くので、強制終了しても残らない。
    // 実行中のクエリが終わるのを待たずに消えるよう、接続が切れたかを定期的に確かめさせる
    await client.query("SET client_connection_check_interval = '2s'");
    const lock = await client.query<{ locked: boolean }>('SELECT pg_try_advisory_lock($1) AS locked', [LOCK_KEY]);
    if (!lock.rows[0]?.locked) throw new ImportError('別の取り込みが動いています');

    const importId = await recordStart(client, release);
    try {
      return await run(client, importId, options);
    } catch (error) {
      await recordFailure(client, importId, error);
      throw error;
    }
  } finally {
    await client.end();
  }
}

async function recordStart(client: Client, release: string): Promise<string> {
  // ロックを取れたので、RUNNING のままの記録は、強制終了などで結果を書けなかったもの
  await client.query(
    `UPDATE "OvertureImport" SET status = 'FAILED', "finishedAt" = now(), "failureReason" = '途中で止まりました'
     WHERE status = 'RUNNING'`,
  );
  const { rows } = await client.query<{ id: string }>(
    `INSERT INTO "OvertureImport" (id, release) VALUES (uuidv7(), $1) RETURNING id`,
    [release],
  );
  return rows[0]!.id;
}

async function recordFailure(client: Client, importId: string, error: unknown): Promise<void> {
  const reason = error instanceof Error ? error.message : String(error);
  try {
    await client.query('ROLLBACK');
    await client.query(
      `UPDATE "OvertureImport" SET status = 'FAILED', "finishedAt" = now(), "failureReason" = $2 WHERE id = $1`,
      [importId, reason],
    );
  } catch {
    // 接続が切れたときは書けない。元の失敗を伝えるほうを優先し、記録は次の取り込みで直す
  }
}

async function run(client: Client, importId: string, options: ImportOptions): Promise<ImportResult> {
  const { release, force = false, source = releaseUrl(options.release), log = () => {} } = options;

  const { rows } = await client.query<{ release: string }>(
    `SELECT release FROM "OvertureImport" WHERE status = 'SUCCEEDED' ORDER BY "finishedAt" DESC LIMIT 1`,
  );
  const previous = rows[0]?.release;
  if (!force && previous && compareReleases(release, previous) < 0) {
    throw new ImportError(`前回の ${previous} より古い版です。取り込むには --force を付けてください`);
  }

  log(`${release} を読み込んでいます`);
  await loadStaging(client, source);
  await checkRows(client);

  log('前回のデータと比べています');
  const counts = await compare(client);
  const warnings = [...checkCounts(counts, force), ...(await findUnknownSources(client))];
  for (const warning of warnings) log(`警告: ${warning}`);

  log('反映しています');
  await client.query('BEGIN');
  await apply(client, release);
  await client.query(
    `UPDATE "OvertureImport"
     SET status = 'SUCCEEDED', "finishedAt" = clock_timestamp(),
       "addedCount" = $2, "changedCount" = $3, "missingCount" = $4, "totalCount" = $5
     WHERE id = $1`,
    [importId, counts.added, counts.changed, counts.missing, counts.total],
  );
  await client.query('COMMIT');

  return { ...counts, warnings };
}

async function loadStaging(client: Client, source: string): Promise<void> {
  await client.query(`CREATE TEMP TABLE staging (${STAGING_COLUMNS})`);

  const insert = (places: ExtractedPlace[]) =>
    client.query(`INSERT INTO staging SELECT * FROM json_to_recordset($1) AS place (${STAGING_COLUMNS})`, [
      JSON.stringify(places),
    ]);
  let batch: ExtractedPlace[] = [];
  for await (const places of extractPlaces(source)) {
    batch.push(...places);
    if (batch.length >= INSERT_BATCH_SIZE) {
      await insert(batch);
      batch = [];
    }
  }
  if (batch.length > 0) await insert(batch);

  // 一時テーブルには自動で統計が作られず、件数を見誤って遅い結合が選ばれることがある
  await client.query('ANALYZE staging');
}

/** 1 件ずつの内容の検査。--force でも外せない */
async function checkRows(client: Client): Promise<void> {
  const { rows } = await client.query<Record<'total' | 'invalidId' | 'duplicated' | 'noName' | 'noPosition', number>>(`
    SELECT
      count(*)::int AS total,
      (count(*) FILTER (WHERE id IS NULL OR NOT pg_input_is_valid(id, 'uuid')))::int AS "invalidId",
      (count(id) - count(DISTINCT lower(id)))::int AS duplicated,
      (count(*) FILTER (WHERE name IS NULL))::int AS "noName",
      (count(*) FILTER (WHERE latitude IS NULL OR longitude IS NULL))::int AS "noPosition"
    FROM staging`);
  const { total, invalidId, duplicated, noName, noPosition } = rows[0]!;

  if (total === 0) throw new ImportError('対象の店舗が 0 件です');
  const problems = [
    invalidId > 0 && `ID がないか、UUID ではない店舗が ${invalidId} 件`,
    duplicated > 0 && `ID の重複が ${duplicated} 件`,
    noName > 0 && `店名がない店舗が ${noName} 件`,
    noPosition > 0 && `位置がない店舗が ${noPosition} 件`,
  ].filter((problem) => problem !== false);
  if (problems.length > 0) throw new ImportError(`データに問題があります: ${problems.join('、')}`);

  // 以降の結合で OverturePlace のインデックスと型をそろえる
  await client.query('ALTER TABLE staging ALTER COLUMN id TYPE uuid USING id::uuid');
  await client.query('ANALYZE staging');
}

/** 反映したときの件数を、反映の前に数える。OverturePlace に書き込むのはロックを持つこの処理だけなので、ずれない */
async function compare(client: Client): Promise<ImportCounts> {
  const { rows } = await client.query<ImportCounts>(`
    SELECT
      (count(*) FILTER (WHERE s.id IS NOT NULL AND (p.id IS NULL OR p."missingSince" IS NOT NULL)))::int AS added,
      (count(*) FILTER (
        WHERE s.id IS NOT NULL AND p.id IS NOT NULL AND p."missingSince" IS NULL
          AND (${contentOf('p')}) IS DISTINCT FROM (${contentOf('s')})
      ))::int AS changed,
      (count(*) FILTER (WHERE s.id IS NULL AND p."missingSince" IS NULL))::int AS missing,
      count(s.id)::int AS total
    FROM staging s FULL JOIN "OverturePlace" p ON p.id = s.id`);
  return rows[0]!;
}

/** 前回の件数と比べる検査。中止するか、警告を返す */
function checkCounts({ added, missing, total }: ImportCounts, force: boolean): string[] {
  const before = total - added + missing;
  if (before === 0) return [];

  const warnings: string[] = [];
  const percent = (count: number) => `${((count / before) * 100).toFixed(1)}%`;
  const reached = (count: number, limit: number) => count * 100 >= before * limit;

  const losses = [
    reached(before - total, MAX_LOSS_PERCENT) &&
      `件数が ${before} 件から ${total} 件に減ります（${percent(before - total)}）`,
    reached(missing, MAX_LOSS_PERCENT) && `前回あった ID のうち ${missing} 件がなくなります（${percent(missing)}）`,
  ].filter((loss) => loss !== false);
  if (losses.length > 0 && !force) {
    throw new ImportError(`${losses.join('。')}。正しい差だと確かめたら、--force を付けて取り込んでください`);
  }
  warnings.push(...losses);

  if (reached(total - before, GROWTH_WARNING_PERCENT)) {
    warnings.push(`件数が ${before} 件から ${total} 件に増えます（${percent(total - before)}）`);
  }
  return warnings;
}

async function findUnknownSources(client: Client): Promise<string[]> {
  const { rows } = await client.query<{ source: string }>(
    `SELECT DISTINCT source FROM staging, unnest(sources) AS source WHERE source <> ALL ($1) ORDER BY source`,
    [KNOWN_SOURCES],
  );
  if (rows.length === 0) return [];
  return [`新しい提供元があります: ${rows.map(({ source }) => source).join('、')}。出典の表示を直してください`];
}

async function apply(client: Client, release: string): Promise<void> {
  const columns = CONTENT_COLUMNS.join(', ');

  // 同じ版を取り込み直したときに書き込みが起きないよう、違う行だけを更新する
  await client.query(
    `UPDATE "OverturePlace" p
     SET (${columns}, "lastSeenRelease", "missingSince") = ROW (${contentOf('s')}, $1, NULL)
     FROM staging s
     WHERE p.id = s.id
       AND (${contentOf('p')}, p."lastSeenRelease", p."missingSince")
         IS DISTINCT FROM (${contentOf('s')}, $1::text, NULL::text)`,
    [release],
  );
  await client.query(
    `UPDATE "OverturePlace" p SET "missingSince" = $1
     WHERE p."missingSince" IS NULL AND NOT EXISTS (SELECT FROM staging s WHERE s.id = p.id)`,
    [release],
  );
  await client.query(
    `INSERT INTO "OverturePlace" (id, ${columns}, "lastSeenRelease")
     SELECT s.id, ${contentOf('s')}, $1 FROM staging s
     WHERE NOT EXISTS (SELECT FROM "OverturePlace" p WHERE p.id = s.id)`,
    [release],
  );
}
