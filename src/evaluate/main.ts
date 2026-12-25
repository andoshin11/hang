import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

import { GoogleMapService } from '../google-map/google-map.service.js';
import { googleMapOptionsFromEnv } from '../google-map/options.js';
import { evaluate, readCases } from './evaluate.js';

const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8' }).trim();

async function main([input, output]: string[]): Promise<void> {
  if (!input || !output) throw new Error('使い方: npm run evaluate -- <入力の CSV> <出力の CSV>');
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
