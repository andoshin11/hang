import 'reflect-metadata';

import { readFileSync } from 'node:fs';

import { createEvaluatePageApp, kindOf } from './app.js';
import { readAssignments, SetupError } from './cases.js';
import { evaluateDatabaseUrl, outsideRepository, portFrom } from './setup.js';

const USAGE = '使い方: npm run evaluate:page -- <入力の CSV> <記録のフォルダー>';

try {
  const [input, folder, ...rest] = process.argv.slice(2);
  if (!input || !folder || rest.length > 0) throw new SetupError(USAGE);
  const inputPath = outsideRepository(input, '入力の CSV');
  const recordFolder = outsideRepository(folder, '記録のフォルダー');
  const port = portFrom(process.env);
  // 普段のアプリと同じ処理が DATABASE_URL を読むため、このプロセスの中だけで差し替える
  process.env['DATABASE_URL'] = evaluateDatabaseUrl(process.env);

  const assignments = readAssignments(readFileSync(inputPath, 'utf8'));
  const app = await createEvaluatePageApp({
    assignments,
    recordFolder,
    allowedOrigins: [`http://127.0.0.1:${port}`, `http://localhost:${port}`],
    log: (line) => console.error(line),
  });
  app.enableShutdownHooks();
  await app.listen(port, '127.0.0.1');
  for (const [evaluator, cases] of assignments.evaluators) console.log(`担当者 ${evaluator}: ${cases.length} 件`);
  console.log(`http://127.0.0.1:${port} で待ち受けています。止めるときは Ctrl+C`);
} catch (error) {
  // 想定外のエラーの文面には、接続先などが入ることがある
  console.error(error instanceof SetupError ? error.message : `起動できませんでした（${kindOf(error)}）`);
  process.exit(1);
}
