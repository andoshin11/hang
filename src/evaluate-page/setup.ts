import { existsSync, realpathSync } from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { SetupError } from './cases.js';

const REPOSITORY = realpathSync(fileURLToPath(new URL('../../', import.meta.url)));
const DEFAULT_PORT = 3100;

/** 評価専用の DB の接続先を返す。開発用の DB をうっかり使わないよう、専用の環境変数と DB 名を求める */
export function evaluateDatabaseUrl(env: NodeJS.ProcessEnv): string {
  const url = env['EVALUATE_DATABASE_URL'];
  if (!url) throw new SetupError('EVALUATE_DATABASE_URL に、評価専用の DB を設定してください。DATABASE_URL は使いません');
  if (!URL.canParse(url) || !new URL(url).pathname.endsWith('_evaluate')) {
    throw new SetupError('EVALUATE_DATABASE_URL の DB の名前は、_evaluate で終わらせてください');
  }
  return url;
}

export function portFrom(env: NodeJS.ProcessEnv): number {
  const port = Number(env['EVALUATE_PORT'] ?? DEFAULT_PORT);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new SetupError('EVALUATE_PORT が正しくありません');
  return port;
}

/** 実際のリンクや回答をコミットしないように、リポジトリの中の場所を断る */
export function outsideRepository(path: string, subject: string): string {
  const absolute = realPath(resolve(path));
  const inner = relative(REPOSITORY, absolute);
  if (inner === '' || (inner !== '..' && !inner.startsWith(`..${sep}`))) {
    throw new SetupError(`${subject}は、リポジトリの外に置いてください`);
  }
  return absolute;
}

/** まだないフォルダーでも、シンボリックリンクをたどった場所を返す */
function realPath(path: string): string {
  if (existsSync(path)) return realpathSync(path);
  return join(realPath(dirname(path)), basename(path));
}
