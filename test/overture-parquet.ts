import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { DuckDBInstance } from '@duckdb/node-api';

/** 架空の店舗。省略した項目には、取り込みの対象になる値が入る */
export interface FakePlace {
  id: string | null;
  name?: string | null;
  /** 言語ごとの店名 */
  common?: Record<string, string>;
  rules?: { variant: string; language: string | null; value: string }[];
  latitude?: number;
  longitude?: number;
  /** geometry を空にする */
  noPosition?: boolean;
  address?: { freeform?: string | null; locality?: string | null; postcode?: string | null; country?: string };
  hierarchy?: string[];
  confidence?: number | null;
  operatingStatus?: string | null;
  sources?: string[];
}

const COLUMNS = {
  id: 'VARCHAR',
  wkt: 'VARCHAR',
  confidence: 'DOUBLE',
  addresses: 'STRUCT(freeform VARCHAR, locality VARCHAR, postcode VARCHAR, region VARCHAR, country VARCHAR)[]',
  names:
    'STRUCT("primary" VARCHAR, common MAP(VARCHAR, VARCHAR), rules STRUCT(variant VARCHAR, "language" VARCHAR, "value" VARCHAR)[])',
  sources: 'STRUCT(property VARCHAR, dataset VARCHAR)[]',
  operating_status: 'VARCHAR',
  taxonomy: 'STRUCT("primary" VARCHAR, hierarchy VARCHAR[], alternates VARCHAR[])',
  bbox: 'STRUCT(xmin DOUBLE, xmax DOUBLE, ymin DOUBLE, ymax DOUBLE)',
};

function toRow(place: FakePlace) {
  const { latitude = 35.1234567, longitude = 135.1234567, hierarchy = ['food_and_drink', 'restaurant'] } = place;
  // 本物と同じく、bbox だけを float に丸める
  const [x, y] = [Math.fround(longitude), Math.fround(latitude)];
  return {
    id: place.id,
    wkt: place.noPosition ? null : `POINT (${longitude} ${latitude})`,
    confidence: place.confidence === undefined ? 0.9 : place.confidence,
    addresses: [{ freeform: 'テスト町1-2-3', locality: 'テスト市', postcode: '000-0000', country: 'JP', ...place.address }],
    names: {
      primary: place.name === undefined ? 'テスト食堂' : place.name,
      common: place.common ?? null,
      rules: place.rules ?? null,
    },
    sources: (place.sources ?? ['meta']).map((dataset) => ({ property: '', dataset })),
    operating_status: place.operatingStatus ?? null,
    taxonomy: { primary: hierarchy.at(-1), hierarchy },
    bbox: { xmin: x, xmax: x, ymin: y, ymax: y },
  };
}

/** Overture と同じ列を持つ小さな Parquet を作り、場所を返す */
export async function writeParquet(
  directory: string,
  name: string,
  places: FakePlace[],
  { without }: { without?: keyof typeof COLUMNS } = {},
): Promise<string> {
  const json = join(directory, `${name}.json`);
  const parquet = join(directory, `${name}.parquet`);
  writeFileSync(json, JSON.stringify(places.map(toRow)));

  const columns = Object.entries(COLUMNS)
    .map(([column, type]) => `${column}: '${type}'`)
    .join(', ');
  const instance = await DuckDBInstance.create(':memory:', { autoinstall_known_extensions: 'false' });
  try {
    const connection = await instance.connect();
    await connection.run(
      `COPY (
         SELECT * EXCLUDE (wkt${without ? `, ${without}` : ''}), wkt::GEOMETRY AS geometry
         FROM read_json('${json}', format = 'array', columns = {${columns}})
       ) TO '${parquet}' (FORMAT parquet)`,
    );
  } finally {
    instance.closeSync();
    rmSync(json);
  }
  return parquet;
}
