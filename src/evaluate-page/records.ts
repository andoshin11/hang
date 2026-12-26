import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, writeSync } from 'node:fs';
import { join } from 'node:path';

import type { PostProvider } from './cases.js';

const FILE_NAME = 'records.jsonl';

/** どの担当者の、どのケースの記録か */
export interface Scope {
  evaluator: number;
  caseId: string;
  provider: PostProvider;
  practice: boolean;
}

/** 投稿の表示（または、表示できないと分かった時点）からの時間 */
export interface Timing {
  elapsedMs: number;
  /** elapsedMs のうち、ページが隠れていた時間 */
  hiddenMs: number;
}

export type NameSource = 'TEXT' | 'MEDIA' | 'OPENED' | 'UNKNOWN';

export interface SavedRestaurant {
  /** 手入力した店舗では null */
  overtureId: string | null;
  /** 練習で検索結果から選んだ店舗では null */
  name: string | null;
}

/** 記録する内容。投稿の内容、投稿の URL、埋め込みの HTML、本名、IP アドレスは入れない */
export type Entry =
  | { type: 'consent'; evaluator: number }
  | ({ type: 'assigned'; linkId: string } & Scope)
  | ({ type: 'opened'; viewId: string } & Scope)
  | ({ type: 'embed'; viewId: string; opId: string; shown: boolean; reason: string | null; elapsedMs: number } & Scope)
  | ({ type: 'search'; viewId: string; opId: string; query: string; placeIds: string[] } & Scope)
  /** 保存の前に残す。保存の直後に落ちても、後で保存の記録を補えるようにする */
  | ({ type: 'saveRequested'; viewId: string; timing: Timing | null } & Scope)
  | ({ type: 'saved'; restaurants: SavedRestaurant[]; timing: Timing | null; recovered: boolean } & Scope)
  | ({ type: 'skipped'; viewId: string; timing: Timing | null } & Scope)
  | ({ type: 'answer'; nameFoundIn: NameSource; postSeen: boolean } & Scope)
  | { type: 'final'; evaluator: number; score: number; comment: string };

export type LogEntry = Entry & { at: string };

/** 記録を読む。書き込みの途中で落ちた行は読めないので、除いて件数を返す */
export function readRecords(folder: string): { records: LogEntry[]; brokenLines: number } {
  const records: LogEntry[] = [];
  let brokenLines = 0;
  for (const line of readFileSync(join(folder, FILE_NAME), 'utf8').split('\n')) {
    if (line === '') continue;
    try {
      records.push(JSON.parse(line) as LogEntry);
    } catch {
      brokenLines++;
    }
  }
  return { records, brokenLines };
}

/** 操作のたびに 1 行ずつ追記する。書き終えてから戻るので、途中で落ちても、それまでの記録は残る */
export class RecordFile {
  private readonly fd: number;
  /** 直前の行が途中で切れているかもしれない。続けて書くと次の行まで読めなくなるため、先に改行する */
  private broken = true;

  constructor(folder: string) {
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    this.fd = openSync(join(folder, FILE_NAME), 'a', 0o600);
  }

  append(entry: Entry): LogEntry {
    const record = { at: new Date().toISOString(), ...entry };
    const data = Buffer.from(`${this.broken ? '\n' : ''}${JSON.stringify(record)}\n`);
    this.broken = true;
    if (writeSync(this.fd, data) !== data.length) throw new Error('記録を書き終えられませんでした');
    fsyncSync(this.fd);
    this.broken = false;
    return record;
  }

  close(): void {
    closeSync(this.fd);
  }
}
