import type { LogEntry, Scope } from './records.js';

type Of<T extends LogEntry['type']> = Extract<LogEntry, { type: T }>;

/** 1 人の担当者の、1 つのケースの記録をまとめたもの */
export interface CaseProgress {
  scope: Scope;
  linkId: string;
  /** 店を探している間に、このケースを開いたページ。2 つ以上なら、途中で開き直している */
  viewIds: Set<string>;
  embeds: Of<'embed'>[];
  searches: Of<'search'>[];
  saveRequested?: Of<'saveRequested'>;
  saved?: Of<'saved'>;
  skipped?: Of<'skipped'>;
  answer?: Of<'answer'>;
}

/** 記録を最初から順に当てはめて、今の状態を作る。サーバーの再開と、まとめの CSV の両方で使う */
export class Progress {
  readonly consented = new Set<number>();
  readonly finals = new Map<number, Of<'final'>>();
  private readonly cases = new Map<string, CaseProgress>();

  constructor(records: LogEntry[] = []) {
    for (const record of records) this.apply(record);
  }

  all(): CaseProgress[] {
    return [...this.cases.values()];
  }

  get(evaluator: number, caseId: string): CaseProgress | undefined {
    return this.cases.get(keyOf(evaluator, caseId));
  }

  apply(record: LogEntry): void {
    if (record.type === 'consent') {
      this.consented.add(record.evaluator);
      return;
    }
    if (record.type === 'final') {
      this.finals.set(record.evaluator, record);
      return;
    }
    if (record.type === 'assigned') {
      this.assign(record);
      return;
    }

    const item = this.get(record.evaluator, record.caseId);
    if (!item) throw new Error('担当の記録がないケースの記録があります');
    if ('viewId' in record) item.viewIds.add(record.viewId);
    switch (record.type) {
      case 'opened':
        break;
      case 'embed':
        item.embeds.push(record);
        break;
      case 'search':
        item.searches.push(record);
        break;
      case 'saveRequested':
        item.saveRequested = record;
        break;
      case 'saved':
        item.saved = record;
        break;
      case 'skipped':
        item.skipped = record;
        break;
      case 'answer':
        item.answer = record;
        break;
    }
  }

  private assign({ evaluator, caseId, provider, practice, linkId }: Of<'assigned'>): void {
    // 始める前に担当者を変えたケースは、前の担当から外す。始めた後は変えられない
    for (const [key, { scope }] of this.cases) {
      if (!practice && !scope.practice && scope.caseId === caseId) this.cases.delete(key);
    }
    this.cases.set(keyOf(evaluator, caseId), {
      scope: { evaluator, caseId, provider, practice },
      linkId,
      viewIds: new Set(),
      embeds: [],
      searches: [],
    });
  }
}

function keyOf(evaluator: number, caseId: string): string {
  return `${evaluator}/${caseId}`;
}
