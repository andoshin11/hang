#!/usr/bin/env -S node
import type { Contract as End } from '../../snapshots/b82bea68e58346410c48079e6d95988fdd4ff039f6553f6af8ff3e5da067eb3d/contract';
import endContract from '../../snapshots/b82bea68e58346410c48079e6d95988fdd4ff039f6553f6af8ff3e5da067eb3d/contract.json' with { type: 'json' };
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

export default class M extends Migration<never, End> {
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      this.createSchema({ schema: 'public' }),
      this.createTable({
        schema: 'public',
        table: 'LinkCandidate',
        columns: [
          col('confidence', 'float8', { codecRef: { codecId: 'pg/float8@1' } }),
          col('createdAt', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('googlePlaceId', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('id', 'uuid', { notNull: true, codecRef: { codecId: 'pg/uuid@1' } }),
          col('sourceLinkId', 'uuid', { notNull: true, codecRef: { codecId: 'pg/uuid@1' } }),
        ],
        constraints: [primaryKey(['id'])],
      }),
      this.createTable({
        schema: 'public',
        table: 'Restaurant',
        columns: [
          col('address', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('createdAt', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('googlePlaceId', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('id', 'uuid', { notNull: true, codecRef: { codecId: 'pg/uuid@1' } }),
          col('name', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('placeIdRefreshedAt', 'timestamptz(3)', {
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('updatedAt', 'timestamptz(3)', {
            notNull: true,
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
        ],
        constraints: [
          primaryKey(['id']),
          checkExpression(
            'restaurant_place_id_or_name_8682f9f6',
            sql`"googlePlaceId" IS NOT NULL OR (name IS NOT NULL AND btrim(name) <> '')`,
          ),
        ],
      }),
      this.createTable({
        schema: 'public',
        table: 'RestaurantLink',
        columns: [
          col('confirmedAt', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('restaurantId', 'uuid', { notNull: true, codecRef: { codecId: 'pg/uuid@1' } }),
          col('sourceLinkId', 'uuid', { notNull: true, codecRef: { codecId: 'pg/uuid@1' } }),
        ],
        constraints: [primaryKey(['restaurantId', 'sourceLinkId'])],
      }),
      this.createTable({
        schema: 'public',
        table: 'SourceLink',
        columns: [
          col('createdAt', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('failureReason', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('id', 'uuid', { notNull: true, codecRef: { codecId: 'pg/uuid@1' } }),
          col('normalizedUrl', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('originalUrl', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('provider', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('status', 'text', {
            notNull: true,
            default: lit('PENDING'),
            codecRef: { codecId: 'pg/text@1' },
          }),
          col('updatedAt', 'timestamptz(3)', {
            notNull: true,
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
        ],
        constraints: [
          primaryKey(['id']),
          checkExpression(
            'SourceLink_provider_check_e8b149c4',
            sql`"provider" IN ('GOOGLE_MAP', 'X', 'INSTAGRAM')`,
          ),
          checkExpression(
            'SourceLink_status_check_03daae51',
            sql`"status" IN ('PENDING', 'NEEDS_CONFIRMATION', 'CONFIRMED', 'FAILED')`,
          ),
        ],
      }),
      this.addUnique({
        schema: 'public',
        table: 'LinkCandidate',
        constraint: 'LinkCandidate_sourceLinkId_googlePlaceId_key',
        columns: ['sourceLinkId', 'googlePlaceId'],
      }),
      this.addUnique({
        schema: 'public',
        table: 'Restaurant',
        constraint: 'Restaurant_googlePlaceId_key',
        columns: ['googlePlaceId'],
      }),
      this.addUnique({
        schema: 'public',
        table: 'SourceLink',
        constraint: 'SourceLink_normalizedUrl_key',
        columns: ['normalizedUrl'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'LinkCandidate',
        index: 'LinkCandidate_sourceLinkId_idx_cdde3ca4',
        columns: ['sourceLinkId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'RestaurantLink',
        index: 'RestaurantLink_restaurantId_idx_cf3ee7d0',
        columns: ['restaurantId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'RestaurantLink',
        index: 'RestaurantLink_sourceLinkId_idx_cdde3ca4',
        columns: ['sourceLinkId'],
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'LinkCandidate',
        foreignKey: {
          name: 'LinkCandidate_sourceLinkId_fkey',
          columns: ['sourceLinkId'],
          references: { schema: 'public', table: 'SourceLink', columns: ['id'] },
          onDelete: 'cascade',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'RestaurantLink',
        foreignKey: {
          name: 'RestaurantLink_restaurantId_fkey',
          columns: ['restaurantId'],
          references: { schema: 'public', table: 'Restaurant', columns: ['id'] },
          onDelete: 'restrict',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'RestaurantLink',
        foreignKey: {
          name: 'RestaurantLink_sourceLinkId_fkey',
          columns: ['sourceLinkId'],
          references: { schema: 'public', table: 'SourceLink', columns: ['id'] },
          onDelete: 'cascade',
        },
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
