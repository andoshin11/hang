#!/usr/bin/env -S node
import type { Contract as Start } from '../../snapshots/cef229f0d5abe6e3bb965411b0e15556a6d01b50f25639be9c35d3bd1a826c48/contract';
import startContract from '../../snapshots/cef229f0d5abe6e3bb965411b0e15556a6d01b50f25639be9c35d3bd1a826c48/contract.json' with { type: 'json' };
import type { Contract as End } from '../../snapshots/d0c8843ad0c76706a32c934abf461dd92e2113a5b3a52b3e50ca6bf1d33b86b8/contract';
import endContract from '../../snapshots/d0c8843ad0c76706a32c934abf461dd92e2113a5b3a52b3e50ca6bf1d33b86b8/contract.json' with { type: 'json' };
import { Migration, MigrationCLI, col, sql } from '@prisma/orm-postgres/migration';

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      this.addColumn({
        schema: 'public',
        table: 'Restaurant',
        column: col('latitude', 'float8', { codecRef: { codecId: 'pg/float8@1' } }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'Restaurant',
        column: col('longitude', 'float8', { codecRef: { codecId: 'pg/float8@1' } }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'Restaurant',
        column: col('overtureId', 'uuid', { codecRef: { codecId: 'pg/uuid@1' } }),
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'Restaurant',
        constraint: 'restaurant_latitude_longitude_pair_5072a0f2',
        expression: sql`(latitude IS NULL) = (longitude IS NULL)`,
      }),
      this.addUnique({
        schema: 'public',
        table: 'Restaurant',
        constraint: 'Restaurant_overtureId_key',
        columns: ['overtureId'],
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
