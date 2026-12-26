import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

import { GoogleMapService } from '../google-map/google-map.service.js';
import { googleMapOptionsFromEnv } from '../google-map/options.js';
import { checkCases, formatCheckResult } from './check.js';
import { evaluate, readCases } from './evaluate.js';

const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8' }).trim();

const USAGE = `使い方:
  npm run evaluate -- <入力の CSV> <出力の CSV>
  npm run evaluate -- --check <入力の CSV>  （通信せずに入力だけを検査する）`;

async function main(args: string[]): Promise<void> {
  if (args.includes('--check')) {
    const [input, ...rest] = args.filter((arg) => arg !== '--check');
    if (!input || rest.length > 0) throw new Error(USAGE);
    const result = checkCases(readFileSync(input, 'utf8'));
    console.log(formatCheckResult(result));
    if (result.errors.length > 0) process.exitCode = 1;
    return;
  }

  const [input, output] = args;
  if (!input || !output) throw new Error(USAGE);
  if (existsSync(output)) throw new Error('出力先のファイルがすでにあります');
  const cases = readCases(readFileSync(input, 'utf8'));

  const googleMap = new GoogleMapService(googleMapOptionsFromEnv());
  const { csv, summary } = await evaluate(cases, (url) => googleMap.resolve(url), {
    // sv-SE は YYYY-MM-DD の形になる
    date: new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Tokyo' }),
    version: `${git('rev-parse', '--short', 'HEAD')}${git('status', '--porcelain') ? '-dirty' : ''}`,
  });
  writeFileSync(output, csv, { flag: 'wx' });
  console.log(summary);
}

try {
  await main(process.argv.slice(2));
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
