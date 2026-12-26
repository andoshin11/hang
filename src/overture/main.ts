import { parseArgs } from 'node:util';

import { importOverture } from './import.js';

async function main(args: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { force: { type: 'boolean', default: false } },
  });
  const [release, ...rest] = positionals;
  if (!release || rest.length > 0) throw new Error('使い方: npm run overture:import -- <版> [--force]');
  const databaseUrl = process.env['DATABASE_URL'];
  if (!databaseUrl) throw new Error('DATABASE_URL が設定されていません');

  const startedAt = performance.now();
  const seconds = () => ((performance.now() - startedAt) / 1000).toFixed(1);
  const { added, changed, missing, total } = await importOverture({
    databaseUrl,
    release,
    force: values.force,
    log: (message) => console.log(`[${seconds()} 秒] ${message}`),
  });
  console.log(
    `[${seconds()} 秒] 取り込みました: 合計 ${total} 件（追加 ${added}、変更 ${changed}、消失 ${missing}）`,
  );
}

try {
  await main(process.argv.slice(2));
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
