import 'dotenv/config';

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import { Client, escapeIdentifier } from 'pg';
import type { TestProject } from 'vitest/node';

declare module 'vitest' {
  export interface ProvidedContext {
    databaseUrl: string;
  }
}

/** テスト用の DB を作り直し、コミットされているマイグレーションを適用する */
export default async function setup(project: TestProject): Promise<void> {
  const url = process.env['TEST_DATABASE_URL'];
  if (!url) throw new Error('TEST_DATABASE_URL が設定されていません。.env.example を .env にコピーしてください');

  const database = new URL(url).pathname.slice(1);
  if (!database.endsWith('_test')) {
    throw new Error('TEST_DATABASE_URL の DB は作り直されるため、名前を _test で終わらせてください');
  }

  const adminUrl = new URL(url);
  adminUrl.pathname = '/postgres';
  const admin = new Client({ connectionString: adminUrl.href });
  await admin.connect();
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${escapeIdentifier(database)} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${escapeIdentifier(database)}`);
  } finally {
    await admin.end();
  }

  // --no-advance-ref: 開発用 DB の位置を記録する migrations/app/refs/db.json を書き換えない
  await promisify(execFile)('npx', ['prisma', 'db', 'migrate', '--no-advance-ref'], {
    env: { ...process.env, DATABASE_URL: url },
  });

  project.provide('databaseUrl', url);
}
