import { type ArgumentsHost, Logger } from '@nestjs/common';
import { afterEach, expect, it, vi } from 'vitest';

import { ApiErrorFilter } from './api-error.filter.js';

afterEach(() => void vi.restoreAllMocks());

function logged(exception: unknown): string {
  const error = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  const response = { status: () => response, json: () => response };
  new ApiErrorFilter().catch(exception, { switchToHttp: () => ({ getResponse: () => response }) } as unknown as ArgumentsHost);
  expect(error).toHaveBeenCalledOnce();
  return String(error.mock.calls[0]?.[0]);
}

const databaseError = (message: string, fields: object) => Object.assign(new Error(message), fields);

it('DB のエラーは、文面が複数行でも、SQLSTATE とスタックの位置だけを出す', () => {
  // 値に、スタックの行と同じ形の行が入っていても出さない
  const output = logged(databaseError('invalid: "秘密\n    at 秘密 (秘密.ts:1:1)\n秘密"', { kind: 'sql_query', sqlState: '22P02', detail: '秘密' }));
  expect(output).toMatch(/^DB のエラー: Error（SQLSTATE 22P02）\n {4}at /);
  expect(output).toContain('api-error.filter.test.ts');
  expect(output).not.toContain('秘密');
});

it('作った後に文面が変わり、スタックと合わないときは、スタックも出さない', () => {
  const error = databaseError('秘密', { kind: 'sql_query', sqlState: '22P02' });
  // スタックは、最初に読んだときに作られる
  expect(error.stack).toContain('秘密');
  error.message = '別の文面';
  expect(logged(error)).toBe('DB のエラー: Error（SQLSTATE 22P02）');
});

it('接続の失敗は、SQLSTATE がなくても文面を出さない', () => {
  const output = logged(databaseError('connect ECONNREFUSED 秘密', { kind: 'sql_connection' }));
  expect(output).toMatch(/^DB のエラー: Error（SQLSTATE なし）\n {4}at /);
  expect(output).not.toContain('秘密');
});

it('DB 以外の想定外のエラーは、原因が分かるように文面も出す', () => {
  expect(logged(new TypeError('x is not a function'))).toMatch(/^TypeError: x is not a function\n {4}at /);
});
