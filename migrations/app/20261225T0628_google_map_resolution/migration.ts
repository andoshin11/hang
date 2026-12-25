#!/usr/bin/env -S node
import type { Contract as End } from '../../snapshots/14f404cee0499bd66310116c78813c7fee0fbe5cbddee36d41d776a88b28d98d/contract';
import endContract from '../../snapshots/14f404cee0499bd66310116c78813c7fee0fbe5cbddee36d41d776a88b28d98d/contract.json' with { type: 'json' };
import type { Contract as Start } from '../../snapshots/b82bea68e58346410c48079e6d95988fdd4ff039f6553f6af8ff3e5da067eb3d/contract';
import startContract from '../../snapshots/b82bea68e58346410c48079e6d95988fdd4ff039f6553f6af8ff3e5da067eb3d/contract.json' with { type: 'json' };
import { Migration, MigrationCLI, col, sql } from '@prisma/orm-postgres/migration';

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      this.addColumn({
        schema: 'public',
        table: 'SourceLink',
        column: col('resolveStartedAt', 'timestamptz(3)', {
          codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
        }),
      }),
      this.addRequiredColumnToEmptyTable({
        schema: 'public',
        table: 'LinkCandidate',
        column: 'source',
        type: 'text',
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'LinkCandidate',
        constraint: 'LinkCandidate_source_check_810ff1bf',
        expression: sql`"source" IN ('URL_ID', 'SEARCH', 'BOTH')`,
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
