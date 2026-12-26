#!/usr/bin/env -S node
import type { Contract as Start } from '../../snapshots/14f404cee0499bd66310116c78813c7fee0fbe5cbddee36d41d776a88b28d98d/contract';
import startContract from '../../snapshots/14f404cee0499bd66310116c78813c7fee0fbe5cbddee36d41d776a88b28d98d/contract.json' with { type: 'json' };
import type { Contract as End } from '../../snapshots/cef229f0d5abe6e3bb965411b0e15556a6d01b50f25639be9c35d3bd1a826c48/contract';
import endContract from '../../snapshots/cef229f0d5abe6e3bb965411b0e15556a6d01b50f25639be9c35d3bd1a826c48/contract.json' with { type: 'json' };
import {
  Migration,
  MigrationCLI,
  checkExpression,
  col,
  fn,
  lit,
  primaryKey,
  sql,
} from '@prisma/orm-postgres/migration';

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      this.createTable({
        schema: 'public',
        table: 'OvertureImport',
        columns: [
          col('addedCount', 'int4', { codecRef: { codecId: 'pg/int4@1' } }),
          col('changedCount', 'int4', { codecRef: { codecId: 'pg/int4@1' } }),
          col('failureReason', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('finishedAt', 'timestamptz(3)', {
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('id', 'uuid', { notNull: true, codecRef: { codecId: 'pg/uuid@1' } }),
          col('missingCount', 'int4', { codecRef: { codecId: 'pg/int4@1' } }),
          col('release', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('startedAt', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('status', 'text', {
            notNull: true,
            default: lit('RUNNING'),
            codecRef: { codecId: 'pg/text@1' },
          }),
          col('totalCount', 'int4', { codecRef: { codecId: 'pg/int4@1' } }),
        ],
        constraints: [
          primaryKey(['id']),
          checkExpression(
            'OvertureImport_status_check_a023d6b4',
            sql`"status" IN ('RUNNING', 'SUCCEEDED', 'FAILED')`,
          ),
        ],
      }),
      this.createTable({
        schema: 'public',
        table: 'OverturePlace',
        columns: [
          col('address', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('category', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('confidence', 'float8', { codecRef: { codecId: 'pg/float8@1' } }),
          col('id', 'uuid', { notNull: true, codecRef: { codecId: 'pg/uuid@1' } }),
          col('lastSeenRelease', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('latitude', 'float8', { notNull: true, codecRef: { codecId: 'pg/float8@1' } }),
          col('locality', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('longitude', 'float8', { notNull: true, codecRef: { codecId: 'pg/float8@1' } }),
          col('missingSince', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('name', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('operatingStatus', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('postcode', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('searchNames', 'text[]', {
            notNull: true,
            codecRef: { codecId: 'pg/text@1', many: true },
          }),
          col('sources', 'text[]', {
            notNull: true,
            codecRef: { codecId: 'pg/text@1', many: true },
          }),
        ],
        constraints: [
          primaryKey(['id']),
          checkExpression(
            'OverturePlace_searchNames_elem_not_null_3c46099e',
            sql`array_position("searchNames", NULL) IS NULL`,
          ),
          checkExpression(
            'OverturePlace_sources_elem_not_null_c1af8fa8',
            sql`array_position("sources", NULL) IS NULL`,
          ),
        ],
      }),
      this.createIndex({
        schema: 'public',
        table: 'OverturePlace',
        index: 'OverturePlace_latitude_longitude_idx_cf6c2b2c',
        columns: ['latitude', 'longitude'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'OverturePlace',
        index: 'OverturePlace_locality_idx_6d48c18b',
        columns: ['locality'],
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
