import { DuckDBInstance } from '@duckdb/node-api';

import { ImportError } from './import-error.js';
import { toSearchNames } from './search-name.js';

/** 作業用のテーブルに入れる 1 件。検査の前なので、欠けた値もありうる */
export interface ExtractedPlace {
  id: string | null;
  name: string | null;
  searchNames: string[];
  address: string | null;
  locality: string | null;
  postcode: string | null;
  latitude: number | null;
  longitude: number | null;
  category: string | null;
  confidence: number | null;
  operatingStatus: string | null;
  sources: string[];
}

type ExtractedRow = Omit<ExtractedPlace, 'searchNames'> & { names: (string | null)[] };

/** 日本を囲む範囲。読む量を減らすために使い、国は住所で判定する */
const JAPAN = { west: 122, east: 154.1, south: 20, north: 46 };

export const releaseUrl = (release: string) =>
  `s3://overturemaps-us-west-2/release/${release}/theme=places/type=place/*.parquet`;

const quote = (value: string) => `'${value.replaceAll("'", "''")}'`;

// 位置は geometry から取る。bbox は float に丸められていて、数 m ずれる。
// 座標を取り出す関数は拡張機能が要るため、文字列（POINT (経度 緯度)）にして読む
const extractSql = (source: string) => `
  WITH place AS (
    SELECT *, regexp_extract(geometry::VARCHAR, '^POINT \\((\\S+) (\\S+)\\)$', ['x', 'y']) AS point
    FROM read_parquet(${quote(source)})
    WHERE bbox.xmin BETWEEN ${JAPAN.west} AND ${JAPAN.east}
      AND bbox.ymin BETWEEN ${JAPAN.south} AND ${JAPAN.north}
      AND addresses[1].country = 'JP'
      AND taxonomy.hierarchy[1] = 'food_and_drink'
  )
  SELECT
    id,
    nullif(trim(names.primary), '') AS name,
    list_concat(
      [names.primary, names.common['ja'], names.common['en']],
      [rule.value FOR rule IN names.rules IF rule.language IS NULL OR rule.language IN ('ja', 'en')]
    ) AS names,
    nullif(trim(addresses[1].freeform), '') AS address,
    nullif(trim(addresses[1].locality), '') AS locality,
    nullif(trim(addresses[1].postcode), '') AS postcode,
    TRY_CAST(point.y AS DOUBLE) AS latitude,
    TRY_CAST(point.x AS DOUBLE) AS longitude,
    taxonomy.primary AS category,
    confidence,
    operating_status AS "operatingStatus",
    coalesce(list_sort(list_distinct([s.dataset FOR s IN sources])), []) AS sources
  FROM place`;

/** Overture の Parquet から日本の飲食店を取り出し、少しずつ返す */
export async function* extractPlaces(source: string): AsyncGenerator<ExtractedPlace[]> {
  const instance = await DuckDBInstance.create(':memory:', {
    // 手元のファイルを読むときに、拡張機能を取りに行かないようにする
    autoinstall_known_extensions: 'false',
    // 並び順を保つためのメモリを使わない
    preserve_insertion_order: 'false',
  });
  try {
    const connection = await instance.connect();
    if (source.startsWith('s3://')) {
      await connection.run("INSTALL httpfs; LOAD httpfs; SET s3_region = 'us-west-2'");
    }
    const result = await connection.stream(extractSql(source));
    for await (const rows of result.yieldRowObjectJs()) {
      yield (rows as unknown as ExtractedRow[]).map(({ names, ...place }) => ({
        ...place,
        searchNames: toSearchNames(names),
      }));
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes('Binder Error')) throw new ImportError(`必要な列がありません: ${message}`);
    if (message.includes('No files found')) {
      throw new ImportError('版が見つかりません。公開が終わっているか、指定が間違っています');
    }
    throw error;
  } finally {
    instance.closeSync();
  }
}
