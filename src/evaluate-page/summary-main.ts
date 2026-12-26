import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { SetupError } from './cases.js';
import { readRecords } from './records.js';
import { outsideRepository } from './setup.js';
import { summarize } from './summary.js';

const USAGE = '使い方: npm run evaluate:summary -- <記録のフォルダー> <まとめの出力先のフォルダー>';

try {
  const [input, output, ...rest] = process.argv.slice(2);
  if (!input || !output || rest.length > 0) throw new SetupError(USAGE);
  const folder = outsideRepository(output, 'まとめの出力先');

  const { records, brokenLines } = readRecords(input);
  if (brokenLines > 0) console.error(`途中で切れて読めない行を ${brokenLines} 行除きました`);
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  for (const [name, csv] of Object.entries(summarize(records))) {
    // 手で直したまとめを消さないように、上書きしない
    writeFileSync(join(folder, `${name}.csv`), csv, { flag: 'wx', mode: 0o600 });
    console.log(`${name}.csv を書き出しました`);
  }
} catch (error) {
  const exists = error instanceof Error && 'code' in error && error.code === 'EEXIST';
  console.error(exists ? '出力先のフォルダーに、まとめがすでにあります' : error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
